import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import {
  copyFile,
  mkdir,
  open,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

const execFileAsync = promisify(execFile);
const root = process.cwd();
const rawDir = path.join(root, "raw_gis");
const workDir = path.join(rawDir, "_work");
const outputDir = path.join(root, "public", "maps");
const cleanTimeoutMs = 10 * 60 * 1000;
const indiaBounds = { xmin: 66, ymin: 5, xmax: 99, ymax: 39 };
const resumedGuardrailFiles = new Set(
  (process.env.MAPS_RESUME_GUARDRAIL_FILES ?? "").split(",").filter(Boolean),
);

const recipes = {
  states: {
    file: "states.topo.json",
    simplify: 12,
    clean: true,
    quantization: 1e5,
    precision: 0.0001,
  },
  districts: {
    file: "districts.topo.json",
    simplify: 8,
    clean: true,
    quantization: 1e5,
    precision: 0.0001,
  },
  basins: {
    file: "basins.topo.json",
    simplify: 10,
    clean: true,
    quantization: 1e5,
    precision: 0.0001,
  },
  river_polygons: {
    file: "river_polygons.topo.json",
    simplify: 6,
    filterIslands: true,
    quantization: 1e4,
    precision: 0.001,
  },
  ramsar: {
    file: "ramsar.topo.json",
    simplify: 15,
    clean: true,
    quantization: 1e5,
    precision: 0.0001,
  },
  dams: { file: "dams.geo.json", precision: 0.0001 },
  reservoirs: {
    file: "reservoirs.topo.json",
    simplify: 10,
    clean: true,
    quantization: 1e5,
    precision: 0.0001,
  },
  glacial_lakes: {
    file: "glacial_lakes.topo.json",
    simplify: 15,
    quantization: 1e5,
    precision: 0.0001,
  },
  rivers_lod0: {
    file: "rivers_lod0.topo.json",
    simplify: 6,
    quantization: 1e4,
    precision: 0.001,
  },
  rivers_lod1: {
    file: "rivers_lod1.topo.json",
    simplify: 12,
    quantization: 1e5,
    precision: 0.0005,
  },
  interbasin_links: {
    file: "interbasin_links.topo.json",
    simplify: 15,
    quantization: 1e5,
    precision: 0.0001,
  },
};

function log(message) {
  console.log(`[compress-maps] ${message}`);
}

async function run(command, args, { timeout = cleanTimeoutMs } = {}) {
  try {
    const result = await execFileAsync(command, args, {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      timeout,
    });
    return { stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  } catch (error) {
    const details = [error.stdout, error.stderr, error.message]
      .filter(Boolean)
      .join("\n");
    const wrapped = new Error(`${command} ${args.join(" ")} failed:\n${details}`);
    wrapped.code = error.code;
    wrapped.killed = error.killed;
    throw wrapped;
  }
}

function isIgnoredPath(relativePath) {
  return relativePath
    .split(path.sep)
    .some((part) => part === "__MACOSX" || part.startsWith("._") || part.startsWith("."));
}

async function isZip(file) {
  const handle = await open(file, "r");
  try {
    const signature = Buffer.alloc(4);
    const { bytesRead } = await handle.read(signature, 0, signature.length, 0);
    return bytesRead === 4
      && signature[0] === 0x50
      && signature[1] === 0x4b
      && [0x03, 0x05, 0x07].includes(signature[2])
      && [0x04, 0x06, 0x08].includes(signature[3]);
  } finally {
    await handle.close();
  }
}

async function safeExtract(zipFile, destination) {
  const listing = await run("unzip", ["-Z1", zipFile]);
  const entries = listing.stdout.split(/\r?\n/).filter(Boolean);
  for (const entry of entries) {
    const normalized = entry.replaceAll("\\", "/");
    if (
      normalized.startsWith("/")
      || normalized.split("/").some((part) => part === "..")
    ) {
      throw new Error(`Unsafe path in archive ${zipFile}: ${entry}`);
    }
  }
  await mkdir(destination, { recursive: true });
  await run("unzip", ["-o", "-q", zipFile, "-d", destination]);
}

async function extractAllZips(directory, relativeDirectory = "") {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === "__MACOSX" || entry.name.startsWith("._") || entry.name.startsWith(".")) {
      continue;
    }
    const fullPath = path.join(directory, entry.name);
    const relativePath = path.join(relativeDirectory, entry.name);
    if (entry.isDirectory()) {
      await extractAllZips(fullPath, relativePath);
      continue;
    }
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".zip")) continue;
    if (!(await isZip(fullPath))) continue;

    const zipBase = path.basename(entry.name, path.extname(entry.name));
    const nestedTarget = path.join(directory, zipBase);
    if (path.resolve(nestedTarget) === path.resolve(fullPath)) {
      throw new Error(`Refusing to extract archive over itself: ${fullPath}`);
    }
    log(`Extracting ${path.relative(rawDir, fullPath)}`);
    await safeExtract(fullPath, nestedTarget);
    await extractAllZips(nestedTarget, path.join(relativeDirectory, zipBase));
  }
}

async function listFiles(directory, relativeDirectory = "") {
  const found = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === "__MACOSX" || entry.name.startsWith("._") || entry.name.startsWith(".")) {
      continue;
    }
    const fullPath = path.join(directory, entry.name);
    const relativePath = path.join(relativeDirectory, entry.name);
    if (entry.isDirectory()) {
      found.push(...await listFiles(fullPath, relativePath));
    } else if (entry.isFile() && !isIgnoredPath(relativePath)) {
      found.push({ fullPath, relativePath });
    }
  }
  return found;
}

async function prepareWorkDirectory() {
  await rm(workDir, { recursive: true, force: true });
  await mkdir(workDir, { recursive: true });
  const loose = await readdir(rawDir, { withFileTypes: true });
  for (const entry of loose) {
    if (!entry.isFile() || entry.name.startsWith("._") || entry.name.startsWith(".")) continue;
    const source = path.join(rawDir, entry.name);
    const extension = path.extname(entry.name).toLowerCase();
    if ([".geojson", ".json"].includes(extension)) {
      await copyFile(source, path.join(workDir, entry.name));
      continue;
    }
    if (extension === ".zip" && !(await isZip(source))) {
      const sample = (await readFile(source, { encoding: "utf8" })).trimStart();
      if (sample.startsWith("{") || sample.startsWith("[")) {
        const baseName = path.basename(entry.name, extension);
        const outputName = baseName.toLowerCase().endsWith(".geojson")
          ? baseName
          : `${baseName}.geojson`;
        await copyFile(source, path.join(workDir, outputName));
        log(`${entry.name} is GeoJSON text, not a ZIP; copied as ${outputName}`);
      }
    }
  }

  for (const entry of loose) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".zip")) continue;
    const archive = path.join(rawDir, entry.name);
    if (!(await isZip(archive))) continue;
    const destination = path.join(workDir, path.basename(entry.name, path.extname(entry.name)));
    log(`Extracting ${entry.name}`);
    await safeExtract(archive, destination);
    await extractAllZips(destination, path.basename(destination));
  }
}

function parseInfo(text, source) {
  const type = text.match(/^\s*Type:\s*(.+)$/mi)?.[1]?.trim().toLowerCase();
  const records = Number(text.match(/^\s*Records:\s*([\d,]+)/mi)?.[1]?.replaceAll(",", ""));
  const boundsText = text.match(/^\s*Bounds:\s*(.+)$/mi)?.[1];
  const bounds = boundsText?.split(",").map(Number);
  const bbox = bounds?.length === 4 && bounds.every(Number.isFinite)
    ? { xmin: bounds[0], ymin: bounds[1], xmax: bounds[2], ymax: bounds[3] }
    : null;
  const crs = text.match(/^\s*CRS:\s*(.+)$/mi)?.[1]?.trim() ?? null;
  const columns = [];
  let inAttributeTable = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*Attribute data\s*$/i.test(line)) {
      inAttributeTable = true;
      continue;
    }
    if (!inAttributeTable) continue;
    const field = line.match(/^\s*(.*?)\s*\|/);
    if (!field) continue;
    const name = field[1].trim();
    if (name && name !== "Field" && !/^[-+]+$/.test(name) && !columns.includes(name)) {
      columns.push(name);
    }
  }
  if (!type || !Number.isFinite(records) || !bbox) {
    throw new Error(`Could not parse Mapshaper inspection output for ${source}:\n${text}`);
  }
  return { geometryType: type, features: records, bbox, crs, columns };
}

async function inspect(file) {
  log(`Inspecting ${path.relative(root, file)}`);
  const result = await run("npx", ["mapshaper", file, "-info"]);
  const details = parseInfo(`${result.stdout}\n${result.stderr}`, file);
  log(`  ${details.geometryType}, ${details.features} features, ${details.columns.length} columns`);
  return details;
}

function classify(file, geometryType) {
  const name = path.basename(file).toLowerCase();
  if (name.includes("sub") && name.includes("dist")) return null;
  if (name.includes("inter") || name.includes("transfer") || name.includes("link")) {
    return "interbasin_links";
  }
  if (name.includes("ramsar")) return "ramsar";
  if (name.includes("glacial")) return "glacial_lakes";
  if (name.includes("reservoir") && geometryType.includes("polygon")) return "reservoirs";
  if (name.includes("dam") || geometryType.includes("point")) return "dams";
  if (name.includes("river") && geometryType.includes("polygon")) return "river_polygons";
  if (name.includes("river") && /(polyline|line|string)/.test(geometryType)) return "rivers";
  if (name.includes("state") && geometryType.includes("polygon")) return "states";
  if (name.includes("dist") && geometryType.includes("polygon")) return "districts";
  if (name.includes("basin") && geometryType.includes("polygon")) return "basins";
  return null;
}

function indiaLonLat(bbox) {
  return bbox.xmin >= indiaBounds.xmin
    && bbox.ymin >= indiaBounds.ymin
    && bbox.xmax <= indiaBounds.xmax
    && bbox.ymax <= indiaBounds.ymax;
}

function findFields(columns, mode) {
  const selected = columns.filter((column) => {
    const field = column.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (mode === "overview") {
      return /name|river|basin|order|strahler|stream|type|class|length|^len|objectid|fid|uid/.test(field)
        || field === "id";
    }
    return /name|river|basin|state|district|order|strahler|stream|type|class|length|^len|objectid|fid|uid/.test(field)
      || field === "id";
  });
  return selected;
}

function fieldFor(columns, regexes) {
  for (const regex of regexes) {
    const field = columns.find((column) => regex.test(column.toLowerCase()));
    if (field) return field;
  }
}

function riverOverviewFilters(info) {
  const lengthKmField = fieldFor(info.columns, [/length.*km/i, /km.*length/i]);
  if (lengthKmField) {
    return [50, 100, 250, 500, 1000].map((threshold) => `${lengthKmField} >= ${threshold}`);
  }
  const orderField = fieldFor(info.columns, [/order/, /strahler/, /stream/]);
  if (orderField) {
    return [5, 6, 7, 8].map((threshold) => `${orderField} >= ${threshold}`);
  }
  const lengthField = fieldFor(info.columns, [/length/, /^len/]);
  if (lengthField) {
    return [50000, 100000, 250000, 500000, 1000000]
      .map((threshold) => `${lengthField} >= ${threshold}`);
  }
  const nameField = fieldFor(info.columns, [/^rivname$/, /river.*name/, /^name$/, /name$/]);
  if (nameField) {
    const safeField = /^[A-Za-z_$][\w$]*$/.test(nameField) ? nameField : `\`${nameField.replaceAll("`", "\\`")}\``;
    return [`${safeField} != null && String(${safeField}).trim() != ''`];
  }
  return [null];
}

function outputArgs(kind, info, recipe, options) {
  const args = ["mapshaper", options.source];
  if (options.reproject) {
    args.push("-proj");
    if (options.initCrs) args.push(`init=${options.initCrs}`);
    args.push("wgs84");
  }
  if (options.filterExpression) args.push("-filter", options.filterExpression);
  if (options.columns?.length) args.push("-filter-fields", options.columns.join(","));
  if (recipe.clean && options.clean) args.push("-clean");
  if (recipe.filterIslands) args.push("-filter-islands", "min-area=2km2");
  if (recipe.simplify) {
    args.push("-simplify", `${options.simplify}%`, "visvalingam", "keep-shapes");
  }
  if (kind === "dams") {
    args.push("-o", options.output, "format=geojson", `precision=${recipe.precision}`);
  } else {
    args.push(
      "-o",
      options.output,
      "format=topojson",
      `quantization=${recipe.quantization}`,
      `precision=${recipe.precision}`,
    );
  }
  return args;
}

async function runCompression(kind, info, recipe, source, output, options) {
  const args = outputArgs(kind, info, recipe, { ...options, source, output });
  try {
    await run("npx", args, { timeout: options.clean ? cleanTimeoutMs : 0 });
  } catch (error) {
    if (!recipe.clean || !options.clean) throw error;
    log(`-clean failed for ${path.basename(source)}; retrying without -clean`);
    const retryOptions = { ...options, clean: false };
    const retryArgs = outputArgs(kind, info, recipe, { ...retryOptions, source, output });
    await run("npx", retryArgs, { timeout: 0 });
    return { cleanFallback: true };
  }
  return { cleanFallback: false };
}

async function inspectOutput(file) {
  const parsed = JSON.parse(await readFile(file, "utf8"));
  let features;
  let sampleProperties = {};
  if (parsed.type === "Topology") {
    const geometryCollections = Object.values(parsed.objects ?? {})
      .filter((object) => object.type === "GeometryCollection");
    features = geometryCollections.reduce((sum, object) => sum + object.geometries.length, 0);
    const sample = geometryCollections.flatMap((object) => object.geometries)
      .find((geometry) => geometry.properties && Object.keys(geometry.properties).length);
    sampleProperties = sample?.properties ?? {};
  } else if (parsed.type === "FeatureCollection") {
    features = parsed.features.length;
    const sample = parsed.features.find((feature) => feature.properties);
    sampleProperties = sample?.properties ?? {};
  } else {
    throw new Error(`Unexpected JSON map type in ${file}: ${parsed.type}`);
  }
  return { parsed, features, sampleProperties, bbox: outputBounds(parsed) };
}

function truncateProperties(properties) {
  return Object.fromEntries(Object.entries(properties).map(([key, value]) => {
    if (typeof value === "string" && value.length > 80) return [key, `${value.slice(0, 77)}...`];
    if (Array.isArray(value) || (value && typeof value === "object")) {
      const text = JSON.stringify(value);
      return [key, text.length > 80 ? `${text.slice(0, 77)}...` : value];
    }
    return [key, value];
  }));
}

function outputBounds(parsed) {
  let xmin = Infinity;
  let ymin = Infinity;
  let xmax = -Infinity;
  let ymax = -Infinity;
  const addPoint = (x, y) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    xmin = Math.min(xmin, x);
    ymin = Math.min(ymin, y);
    xmax = Math.max(xmax, x);
    ymax = Math.max(ymax, y);
  };

  if (parsed.type === "Topology") {
    const transform = parsed.transform;
    for (const arc of parsed.arcs ?? []) {
      let x = 0;
      let y = 0;
      for (const point of arc) {
        x += point[0];
        y += point[1];
        addPoint(
          transform ? x * transform.scale[0] + transform.translate[0] : x,
          transform ? y * transform.scale[1] + transform.translate[1] : y,
        );
      }
    }
  } else {
    const visit = (value) => {
      if (!Array.isArray(value)) return;
      if (value.length >= 2 && Number.isFinite(value[0]) && Number.isFinite(value[1])) {
        addPoint(value[0], value[1]);
        return;
      }
      for (const child of value) visit(child);
    };
    for (const feature of parsed.features ?? []) visit(feature.geometry?.coordinates);
  }

  return Number.isFinite(xmin) ? { xmin, ymin, xmax, ymax } : null;
}

function originalSourcePath(source) {
  const relative = path.relative(workDir, source);
  const parts = relative.split(path.sep);
  if (parts.length > 1) return path.join("raw_gis", `${parts[0]}.zip`);
  const loosePath = path.join(rawDir, parts[0]);
  return path.relative(root, existsSync(loosePath) ? loosePath : `${loosePath}.zip`);
}

function compactFieldSet(columns) {
  return columns.filter((column) => {
    const normalized = column.toLowerCase().replace(/[^a-z0-9]/g, "");
    return /name|river|basin|state|district|order|strahler|stream|type|class|length|area|status|id|objectid|fid|uid/.test(normalized);
  });
}

function minimalFieldSet(columns, kind) {
  if (kind === "river_polygons") {
    return columns.filter((column) =>
      /^(id|objectid|fid)$/i.test(column)
      || /^(rivname|rivername|name)$/i.test(column)
      || /area/i.test(column)
    );
  }
  return compactFieldSet(columns);
}

function simplifySteps(base) {
  return [...new Set([
    base,
    Math.min(base, 8),
    Math.min(base, 5),
    Math.min(base, 3),
    1,
    0.5,
    0.25,
    0.1,
  ])]
    .filter((value) => value > 0);
}

async function compressLayer(kind, info, source, outputFile, options = {}) {
  const recipe = recipes[kind];
  const output = path.join(outputDir, outputFile);
  const limit = kind === "rivers_lod0" ? 2.5 * 1024 * 1024 : 10 * 1024 * 1024;
  const baseSimplify = options.simplify ?? recipe.simplify;
  const compactColumns = compactFieldSet(info.columns);
  const minimalColumns = minimalFieldSet(info.columns, kind);
  const fieldAttempts = options.keepOnly
    ? [options.keepOnly, compactColumns, minimalColumns]
    : [null, compactColumns, minimalColumns];
  let exceededLimit = false;
  let hadCleanFallback = false;
  const filterExpressions = options.filterExpressions ?? [options.filterExpression];

  if (process.argv.includes("--resume")) {
    try {
      const currentSize = (await stat(output)).size;
      if (currentSize <= limit) {
        const validated = await inspectOutput(output);
        if (validated.features < 1) throw new Error(`${outputFile} contains no features`);
        log(`Reusing validated ${outputFile} (${(currentSize / 1024 / 1024).toFixed(2)} MB)`);
        return {
          output,
          size: currentSize,
          features: validated.features,
          sampleProperties: truncateProperties(validated.sampleProperties),
          bbox: validated.bbox,
          simplify: baseSimplify,
          columns: info.columns,
          hadCleanFallback: false,
          reprojected: !indiaLonLat(info.bbox),
          guardrailHit: resumedGuardrailFiles.has(outputFile),
        };
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }

  for (const filterExpression of filterExpressions) {
    const attemptedFieldSets = new Set();
    for (let stage = 0; stage < fieldAttempts.length; stage++) {
      const columns = fieldAttempts[stage];
      const fieldSetKey = columns ? JSON.stringify(columns) : "all";
      if (attemptedFieldSets.has(fieldSetKey)) continue;
      attemptedFieldSets.add(fieldSetKey);
      if (columns && columns.length === info.columns.length) continue;
      const simplifications = !recipe.simplify
        ? [undefined]
        : stage === 0
          ? [baseSimplify]
          : simplifySteps(baseSimplify);
      for (const simplify of simplifications) {
        await rm(output, { force: true });
        const result = await runCompression(kind, info, recipe, source, output, {
          reproject: !indiaLonLat(info.bbox),
          initCrs: info.crs?.includes("[unknown]") ? options.fallbackCrs : null,
          filterExpression,
          columns,
          simplify,
          clean: Boolean(recipe.clean),
        });
        hadCleanFallback ||= result.cleanFallback;
        const currentSize = (await stat(output)).size;
        log(`${outputFile}: ${(currentSize / 1024 / 1024).toFixed(2)} MB${columns ? " (reduced fields)" : ""}${simplify ? ` at ${simplify}%` : ""}${filterExpression ? `; filter ${filterExpression}` : ""}`);
        if (currentSize <= limit) {
          const validated = await inspectOutput(output);
          if (validated.features < 1) throw new Error(`${outputFile} contains no features`);
          return {
            output,
            size: currentSize,
            features: validated.features,
            sampleProperties: truncateProperties(validated.sampleProperties),
            bbox: validated.bbox,
            simplify,
            columns: columns ?? info.columns,
            hadCleanFallback,
            reprojected: !indiaLonLat(info.bbox),
            guardrailHit: exceededLimit || simplify !== baseSimplify || filterExpression !== filterExpressions[0],
          };
        }
        exceededLimit = true;
        if (!recipe.simplify) break;
      }
    }
  }
  throw new Error(`${outputFile} remains over the ${limit / 1024 / 1024} MB limit after compression retries`);
}

function sourcePriority(kind, source) {
  const name = path.basename(source).toLowerCase();
  if ((kind === "states" || kind === "districts") && name.includes("nwic")) return 0;
  return 1;
}

function uniqueOutputName(kind, source, used) {
  const recipe = recipes[kind];
  if (!recipe) return recipe;
  if (!used.has(recipe.file)) {
    used.add(recipe.file);
    return recipe.file;
  }
  const extension = recipe.file.endsWith(".topo.json") ? ".topo.json" : path.extname(recipe.file);
  const stem = recipe.file.slice(0, -extension.length);
  const suffix = path.basename(source, path.extname(source))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
  let candidate = `${stem}_${suffix}${extension}`;
  let index = 2;
  while (used.has(candidate)) candidate = `${stem}_${suffix}_${index++}${extension}`;
  used.add(candidate);
  return candidate;
}

async function main() {
  await mkdir(outputDir, { recursive: true });
  await prepareWorkDirectory();
  const files = await listFiles(workDir);
  const vectors = files.filter(({ fullPath, relativePath }) => {
    const extension = path.extname(fullPath).toLowerCase();
    const basename = path.basename(fullPath).toLowerCase();
    return [".shp", ".geojson", ".json"].includes(extension)
      && !isIgnoredPath(relativePath)
      && !["package.json", "manifest.json"].includes(basename);
  });
  if (!vectors.length) throw new Error("No supported GIS vector files were found in raw_gis/");

  const layers = [];
  for (const { fullPath } of vectors) {
    const info = await inspect(fullPath);
    const kind = classify(fullPath, info.geometryType);
    if (kind) layers.push({ kind, source: fullPath, info });
    else log(`Skipping unclassified vector ${path.relative(rawDir, fullPath)} (${info.geometryType})`);
  }
  if (!layers.length) throw new Error("No vector files matched the configured map layer types");
  const fallbackCrs = layers.find(({ info }) =>
    info.crs && !info.crs.includes("[unknown]") && !/longlat|latlong/i.test(info.crs)
  )?.info.crs;
  for (const layer of layers) {
    if (!indiaLonLat(layer.info.bbox) && layer.info.crs?.includes("[unknown]") && !fallbackCrs) {
      throw new Error(`Unknown source CRS and no projected GIS reference layer is available for ${layer.source}`);
    }
    layer.fallbackCrs = fallbackCrs;
  }

  layers.sort((a, b) => sourcePriority(a.kind, a.source) - sourcePriority(b.kind, b.source));
  const usedOutputs = new Set();
  const manifestLayers = [];
  let riverReprojected = null;
  let sizeGuardrailHits = [];

  for (const layer of layers) {
    if (layer.kind === "rivers") {
      riverReprojected = !indiaLonLat(layer.info.bbox);
      const lod0Filters = layer.info.features > 4000 ? riverOverviewFilters(layer.info) : [null];
      if (layer.info.features > 4000 && lod0Filters[0] === null) {
        log("River LOD0 has over 4,000 features but no useful name/order/length field; retaining full network before simplification");
      }
      const overviewFields = layer.info.features > 4000
        ? findFields(layer.info.columns, "overview")
        : compactFieldSet(layer.info.columns);
      const lod0 = await compressLayer("rivers_lod0", layer.info, layer.source, "rivers_lod0.topo.json", {
        simplify: 6,
        filterExpressions: lod0Filters,
        keepOnly: overviewFields,
        fallbackCrs: layer.fallbackCrs,
      });
      manifestLayers.push(makeManifestLayer(
        "rivers_lod0",
        "rivers_lod0.topo.json",
        layer.source,
        layer.info,
        lod0,
      ));
      if (lod0.guardrailHit) sizeGuardrailHits.push("rivers_lod0");

      const detail = await compressLayer("rivers_lod1", layer.info, layer.source, "rivers_lod1.topo.json", {
        simplify: 12,
        keepOnly: findFields(layer.info.columns, "detail"),
        fallbackCrs: layer.fallbackCrs,
      });
      manifestLayers.push(makeManifestLayer(
        "rivers_lod1",
        "rivers_lod1.topo.json",
        layer.source,
        layer.info,
        detail,
      ));
      if (detail.guardrailHit) sizeGuardrailHits.push("rivers_lod1.topo.json");
      continue;
    }

    const file = uniqueOutputName(layer.kind, layer.source, usedOutputs);
    const result = await compressLayer(layer.kind, layer.info, layer.source, file, {
      fallbackCrs: layer.fallbackCrs,
    });
    const manifestKind = file === recipes[layer.kind].file
      ? layer.kind
      : `${layer.kind}_${path.basename(layer.source, path.extname(layer.source)).toLowerCase().replace(/[^a-z0-9]+/g, "_")}`;
    manifestLayers.push(makeManifestLayer(manifestKind, file, layer.source, layer.info, result));
    if (result.guardrailHit) sizeGuardrailHits.push(file);
  }

  const outputNames = new Set(manifestLayers.map((layer) => layer.file));
  const actualFiles = (await readdir(outputDir)).filter((name) => name !== "manifest.json");
  if (actualFiles.some((name) => !outputNames.has(name))) {
    throw new Error(`Unexpected files in ${outputDir}: ${actualFiles.filter((name) => !outputNames.has(name)).join(", ")}`);
  }

  let totalBytes = 0;
  for (const layer of manifestLayers) {
    const fullPath = path.join(outputDir, layer.file);
    const content = await readFile(fullPath, "utf8");
    const validated = await inspectOutput(fullPath);
    if (!validated.features) throw new Error(`${layer.file} has no features`);
    const bytes = Buffer.byteLength(content);
    if (bytes > 20 * 1024 * 1024) throw new Error(`${layer.file} exceeds 20 MB`);
    totalBytes += bytes;
    layer.sizeKB = Number((bytes / 1024).toFixed(2));
    layer.sizeMB = Number((bytes / 1024 / 1024).toFixed(3));
    layer.bbox = validated.bbox ?? layer.bbox;
  }

  const manifest = {
    generatedAt: new Date().toISOString(),
    totalSizeMB: Number((totalBytes / 1024 / 1024).toFixed(3)),
    layers: manifestLayers,
  };
  await writeFile(path.join(outputDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  await rm(workDir, { recursive: true, force: true });

  log(`Completed ${manifestLayers.length} map outputs (${manifest.totalSizeMB} MB total)`);
  log(`River Shapefile reprojection: ${riverReprojected === null ? "no river layer found" : riverReprojected ? "yes" : "no"}`);
  log(`Size guardrail tightened: ${sizeGuardrailHits.length ? sizeGuardrailHits.join(", ") : "none"}`);
}

function makeManifestLayer(kind, file, source, info, result) {
  return {
    kind,
    file,
    source: originalSourcePath(source),
    geometryType: info.geometryType,
    features: result.features,
    sizeKB: Number((result.size / 1024).toFixed(2)),
    sizeMB: Number((result.size / 1024 / 1024).toFixed(3)),
    bbox: result.bbox ?? info.bbox,
    columns: result.columns,
    sampleProperties: result.sampleProperties,
  };
}

main().catch((error) => {
  console.error(`[compress-maps] ERROR: ${error.stack ?? error.message}`);
  process.exitCode = 1;
});
