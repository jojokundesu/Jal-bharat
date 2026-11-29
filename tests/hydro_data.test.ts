import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import * as topojson from "topojson-client";
import { normalizeRamsarName } from "../scripts/build_hydro_assets.mjs";

const ROOT = process.cwd();
const MAPS_DIR = path.join(ROOT, "public", "maps");
const DATA_DIR = path.join(ROOT, "public", "data");
const LOD1_DIR = path.join(MAPS_DIR, "lod1_basins");

interface DamSlim {
  id: number | string;
  n: string;
  st: string;
  dt: string;
  bc: number | string;
  lon: number;
  lat: number;
  ty?: string;
  h?: number;
  l?: number;
  yr?: number;
  s?: string;
  sz?: number;
  ag?: string;
}

interface RiverEntity {
  key: string;
  name: string;
  basin: string;
  subBasin: string | null;
  featureIndices: number[];
  bbox: [number, number, number, number];
  totalLengthKm: number;
  labelPoint: [number, number];
  originText: string | null;
  confluenceText: string | null;
  states: string[];
  districts: string[];
  dtcodes: string[];
  parentKey: string | null;
  childrenKeys: string[];
  rootKey: string;
  bank: "left" | "right" | null;
  spine: [number, number][];
}

interface HydroIndex {
  generatedAt: string;
  totalRivers: number;
  totalFeatures: number;
  cyclesDetected: number;
  northIndiaAudit: Array<{
    river: string;
    nwicName: string;
    basin: string;
    source: string;
    features: number;
    lengthKm: number;
  }>;
  rivers: Record<string, RiverEntity>;
}

interface TransboundaryExtension {
  id: string;
  riverKey: string;
  rootRiverKey: string;
  riverName: string;
  segmentType: "upstream_origin" | "downstream_mouth";
  foreignName: string;
  region: string;
  endpointLabel: string;
  borderCrossing: string;
  roughLengthKm: number;
  roughNotes: string;
  coords: [number, number][];
}

interface RamsarExtra {
  indiaNo: number;
  siteNo: number;
  name: string;
  district: string;
  state: string;
  lon: number;
  lat: number;
  areaHa: number;
  announced: string;
}

interface CityEntry {
  name: string;
  state: string;
  lon: number;
  lat: number;
  tier: 1 | 2;
  riverHint: string;
}

const hydroIndex: HydroIndex = JSON.parse(
  fs.readFileSync(path.join(DATA_DIR, "hydro_index.json"), "utf8")
);

describe("Jal-Bharat Stage 3A: Pre-computed GIS & Hydrological Runtime Assets", () => {
  it("preserves all existing Stage 2 files in public/maps/ intact", () => {
    const existingFiles = [
      "states.topo.json",
      "districts.topo.json",
      "basins.topo.json",
      "rivers_lod0.topo.json",
      "rivers_lod1.topo.json",
      "ramsar.topo.json",
      "dams.geo.json",
      "glacial_lakes.topo.json",
      "interbasin_links.topo.json",
      "river_polygons.topo.json",
      "districts_lgd_districts.topo.json",
      "manifest.json",
    ];
    for (const file of existingFiles) {
      const fullPath = path.join(MAPS_DIR, file);
      expect(fs.existsSync(fullPath), `Expected Stage 2 file ${file} to remain intact`).toBe(true);
      expect(fs.statSync(fullPath).size).toBeGreaterThan(100);
    }
  });

  it("dams_slim.json meets <= 0.85 MB budget, preserves all 5,600 dams, and strips null/empty fields", () => {
    const filePath = path.join(MAPS_DIR, "dams_slim.json");
    const bytes = fs.statSync(filePath).size;
    expect(bytes).toBeLessThanOrEqual(0.85 * 1024 * 1024);
    expect(bytes).toBeLessThanOrEqual(0.85 * 1_000_000);

    const dams: DamSlim[] = JSON.parse(fs.readFileSync(filePath, "utf8"));
    expect(dams.length).toBe(5600);

    const allowedKeys = new Set([
      "id",
      "n",
      "st",
      "dt",
      "bc",
      "ty",
      "h",
      "l",
      "yr",
      "s",
      "sz",
      "ag",
      "lon",
      "lat",
    ]);

    for (const d of dams) {
      expect(d.id).toBeTruthy();
      expect(typeof d.n).toBe("string");
      expect(d.n.length).toBeGreaterThan(0);
      expect(typeof d.st).toBe("string");
      expect(d.st.length).toBeGreaterThan(0);
      expect(typeof d.dt).toBe("string");
      expect(d.dt.length).toBeGreaterThan(0);
      expect(d.bc).not.toBeUndefined();
      expect(d.lon).toBeGreaterThanOrEqual(68.0);
      expect(d.lon).toBeLessThanOrEqual(97.5);
      expect(d.lat).toBeGreaterThanOrEqual(6.5);
      expect(d.lat).toBeLessThanOrEqual(37.5);

      for (const [k, v] of Object.entries(d)) {
        expect(allowedKeys.has(k), `Unexpected key '${k}' in dam ${d.id}`).toBe(true);
        expect(v, `Null/empty value on '${k}' in dam ${d.id}`).not.toBeNull();
        expect(v).not.toBe("");
      }
    }
  });

  it("rivers_major.topo.json meets <= 2.2 MB budget, preserves features, and orients major stems downstream", () => {
    const filePath = path.join(MAPS_DIR, "rivers_major.topo.json");
    const bytes = fs.statSync(filePath).size;
    expect(bytes).toBeLessThanOrEqual(2.2 * 1024 * 1024);
    expect(bytes).toBeLessThanOrEqual(2.2 * 1_000_000);

    const topo = JSON.parse(fs.readFileSync(filePath, "utf8"));
    const objKey = Object.keys(topo.objects)[0];
    expect(objKey).toBe("River_Network");
    const fc = topojson.feature(topo, topo.objects[objKey]) as unknown as GeoJSON.FeatureCollection;
    expect(fc.features.length).toBeGreaterThanOrEqual(1967);

    const checkStemOrientation = (nameRe: RegExp, fn: (start: number[], end: number[]) => boolean) => {
      const f = fc.features.find((x) => nameRe.test(String(x.properties?.rivname || "")));
      expect(f, `Missing ${nameRe} in rivers_major.topo.json`).toBeDefined();
      const geom = f!.geometry as GeoJSON.LineString | GeoJSON.MultiLineString;
      const parts = geom.type === "LineString" ? [geom.coordinates] : geom.coordinates;
      const start = parts[0][0];
      const end = parts[parts.length - 1][parts[parts.length - 1].length - 1];
      expect(fn(start, end), `Unexpected orientation for ${nameRe}: ${start} -> ${end}`).toBe(true);
    };

    // Ganga flows W->E (78.6 -> 88.0), Yamuna flows N/W->S/E (78.45 -> 81.89)
    checkStemOrientation(/^Ganga River$/, (s, e) => s[0] < 80 && e[0] > 87);
    checkStemOrientation(/^Yamuna River$/, (s, e) => s[1] > 30 && e[1] < 26);
    // Indus & Sutlej flow E->W
    checkStemOrientation(/^Indus River$/, (s, e) => s[0] > 79 && e[0] < 74.5);
    checkStemOrientation(/^Satluj River$/, (s, e) => s[0] > 78 && e[0] < 74.5);
    // Brahmaputra flows E->W in Assam (95.0 -> 89.8)
    checkStemOrientation(/^Brahmaputra River$/, (s, e) => s[0] > 94.5 && e[0] < 90.5);
  });

  it("lod1_basins/*.topo.json + index.json cover all 30,395 LOD1 features with every chunk <= 1.5 MB", () => {
    const indexPath = path.join(LOD1_DIR, "index.json");
    expect(fs.existsSync(indexPath)).toBe(true);

    const chunks = JSON.parse(fs.readFileSync(indexPath, "utf8")) as Array<{
      slug: string;
      basinName: string;
      subBasin: string | null;
      file: string;
      features: number;
      sizeKB: number;
      bbox: [number, number, number, number];
    }>;

    expect(chunks.length).toBeGreaterThanOrEqual(23);

    const allowedLod1Props = new Set([
      "rivname",
      "ba_name",
      "sub_basin",
      "length_km",
      "Confluence",
      "state_al",
      "UID_River",
    ]);

    let totalFeatures = 0;
    for (const chunk of chunks) {
      const chunkPath = path.join(LOD1_DIR, chunk.file);
      expect(fs.existsSync(chunkPath), `Missing LOD1 chunk ${chunk.file}`).toBe(true);
      const bytes = fs.statSync(chunkPath).size;
      expect(bytes).toBeLessThanOrEqual(1.5 * 1024 * 1024);
      expect(bytes).toBeLessThanOrEqual(1.5 * 1_000_000);
      expect(chunk.features).toBeGreaterThan(0);
      expect(chunk.bbox).toHaveLength(4);

      const topo = JSON.parse(fs.readFileSync(chunkPath, "utf8"));
      const objKey = Object.keys(topo.objects)[0];
      const geoms = topo.objects[objKey].geometries;
      expect(geoms.length).toBe(chunk.features);
      for (const g of geoms) {
        for (const k of Object.keys(g.properties || {})) {
          expect(allowedLod1Props.has(k), `Unexpected LOD1 property '${k}' in ${chunk.file}`).toBe(true);
        }
      }
      totalFeatures += geoms.length;
    }

    expect(totalFeatures).toBe(30395);
  });

  it("hydro_index.json has 0 DAG cycles, valid metadata, and passes all 24 North/NW priority rivers", () => {
    const rivers = Object.values(hydroIndex.rivers);
    expect(hydroIndex.cyclesDetected).toBe(0);
    expect(rivers.length).toBe(hydroIndex.totalRivers);
    expect(rivers.length).toBeGreaterThan(1500);

    // Independent DFS cycle verification + referential integrity
    const state = new Map<string, number>(); // 0=unvisited, 1=visiting, 2=done
    let cycles = 0;
    const visit = (key: string) => {
      const st = state.get(key) || 0;
      if (st === 1) {
        cycles++;
        return;
      }
      if (st === 2) return;
      state.set(key, 1);
      const r = hydroIndex.rivers[key];
      for (const ck of r.childrenKeys) {
        expect(hydroIndex.rivers[ck], `Missing child '${ck}' of '${key}'`).toBeDefined();
        expect(hydroIndex.rivers[ck].parentKey).toBe(key);
        visit(ck);
      }
      state.set(key, 2);
    };
    for (const r of rivers) {
      if (r.parentKey) {
        expect(hydroIndex.rivers[r.parentKey], `Missing parent '${r.parentKey}'`).toBeDefined();
        expect(hydroIndex.rivers[r.parentKey].childrenKeys).toContain(r.key);
      }
      expect(hydroIndex.rivers[r.rootKey], `Missing rootKey '${r.rootKey}'`).toBeDefined();
      expect(hydroIndex.rivers[r.rootKey].parentKey).toBeNull();
      expect(r.spine.length).toBeGreaterThanOrEqual(2);
      expect(r.featureIndices.length).toBeGreaterThanOrEqual(1);
      expect(r.states.length).toBeGreaterThanOrEqual(1);
      expect(r.districts.length).toBeGreaterThanOrEqual(1);
      expect(r.states.some((s) => /arunanchal|havelli/i.test(s))).toBe(false);
      visit(r.key);
    }
    expect(cycles).toBe(0);

    // All 24 North & Northwest India Priority Rivers present in audit + hydro_index
    expect(hydroIndex.northIndiaAudit).toHaveLength(24);
    for (const row of hydroIndex.northIndiaAudit) {
      expect(row.source).not.toBe("MISSING");
      expect(row.features).toBeGreaterThanOrEqual(1);
      expect(row.lengthKm).toBeGreaterThan(100);
    }

    const findRiver = (nameRe: RegExp, basinRe: RegExp = /.*/) =>
      rivers.find((r) => nameRe.test(r.name) && basinRe.test(r.basin));

    const priorityChecks: Array<[RegExp, RegExp]> = [
      [/^ganga river$/i, /^ganga$/i],
      [/^bhagirathi$/i, /^ganga$/i],
      [/^alaknanda$/i, /^ganga$/i],
      [/^yamuna river$/i, /^ganga$/i],
      [/^chambal river$/i, /^ganga$/i],
      [/^sipra or kshipra$/i, /^ganga$/i],
      [/^banas river$/i, /^ganga$/i],
      [/^betwa river$/i, /^ganga$/i],
      [/^ken$/i, /^ganga$/i],
      [/^sone river$/i, /^ganga$/i],
      [/^ghaghara river$/i, /^ganga$/i],
      [/^gandak river$/i, /^ganga$/i],
      [/^gomati river$/i, /^ganga$/i],
      [/^ramganga river$/i, /^ganga$/i],
      [/^kosi river$/i, /^ganga$/i],
      [/^indus river$/i, /indus/i],
      [/^zaskar or sura$/i, /indus/i],
      [/^jhelum$/i, /indus/i],
      [/^chenab$/i, /indus/i],
      [/^ravi$/i, /indus/i],
      [/^beas river$/i, /indus/i],
      [/^satluj river$/i, /indus/i],
      [/^ghaggh?ar$/i, /indus/i],
      [/^luni river$/i, /luni/i],
    ];
    for (const [nr, br] of priorityChecks) {
      const r = findRiver(nr, br);
      expect(r, `Missing priority river ${nr}`).toBeDefined();
      expect(r!.spine.length).toBeGreaterThanOrEqual(20);
      expect(r!.featureIndices.length).toBeGreaterThanOrEqual(1);
    }

    // Verify major Indian rivers & authoritative DAG structure
    const ganga = findRiver(/^ganga river$/i, /^ganga$/i)!;
    const chambal = findRiver(/^chambal river$/i, /^ganga$/i)!;
    const indus = findRiver(/^indus river$/i, /indus/i)!;
    const satluj = findRiver(/^satluj river$/i, /indus/i)!;
    const beas = findRiver(/^beas river$/i, /indus/i)!;
    const brahmaputra = findRiver(/^brahmaputra river$/i, /brahmaputra/i)!;
    const dihang = findRiver(/^dihang\/siang/i, /brahmaputra/i)!;
    const krishna = findRiver(/^krishna river$/i, /krishna/i)!;
    const tungabhadra = findRiver(/^tungabhadra river$/i, /krishna/i)!;

    expect(chambal.rootKey).toBe(ganga.key);
    expect(beas.parentKey).toBe(satluj.key);
    expect(beas.rootKey).toBe(indus.key);
    expect(dihang.parentKey).toBe(brahmaputra.key);
    expect(tungabhadra.parentKey).toBe(krishna.key);

    // Verify downstream spine flow directions on benchmark rivers
    expect(ganga.spine[0][0]).toBeLessThan(80);
    expect(ganga.spine[ganga.spine.length - 1][0]).toBeGreaterThan(87);
    expect(indus.spine[0][0]).toBeGreaterThan(79);
    expect(indus.spine[indus.spine.length - 1][0]).toBeLessThan(74.5);
    expect(zanskarStartEndCheck(findRiver(/^zaskar or sura$/i, /indus/i)!)).toBe(true);
    expect(brahmaputra.spine[0][0]).toBeGreaterThan(94);
    expect(brahmaputra.spine[brahmaputra.spine.length - 1][0]).toBeLessThan(90.5);
  });

  it("transboundary_extensions.json links valid riverKeys and snaps cleanly to NWIC endpoints", () => {
    const filePath = path.join(DATA_DIR, "transboundary_extensions.json");
    const extensions: TransboundaryExtension[] = JSON.parse(fs.readFileSync(filePath, "utf8"));
    expect(extensions.length).toBeGreaterThanOrEqual(16);

    const bytes = fs.statSync(filePath).size;
    expect(bytes).toBeGreaterThan(10 * 1024);
    expect(bytes).toBeLessThan(80 * 1024);

    for (const ext of extensions) {
      const river = hydroIndex.rivers[ext.riverKey];
      expect(river, `Invalid riverKey '${ext.riverKey}' on ${ext.id}`).toBeDefined();
      expect(hydroIndex.rivers[ext.rootRiverKey]).toBeDefined();
      expect(["upstream_origin", "downstream_mouth"]).toContain(ext.segmentType);
      expect(ext.coords.length).toBeGreaterThanOrEqual(2);

      for (const [lon, lat] of ext.coords) {
        expect(Number.isFinite(lon)).toBe(true);
        expect(Number.isFinite(lat)).toBe(true);
        expect(lon).toBeGreaterThanOrEqual(65);
        expect(lon).toBeLessThanOrEqual(100);
        expect(lat).toBeGreaterThanOrEqual(18);
        expect(lat).toBeLessThanOrEqual(40);
      }

      // Snap check: upstream_origin's last point must snap to spine[0]; downstream_mouth's first to spine[last]
      const sp = river.spine;
      const borderPt =
        ext.segmentType === "upstream_origin" ? ext.coords[ext.coords.length - 1] : ext.coords[0];
      const expectedAnchor = ext.segmentType === "upstream_origin" ? sp[0] : sp[sp.length - 1];
      const snapDist = Math.hypot(
        borderPt[0] - expectedAnchor[0],
        borderPt[1] - expectedAnchor[1]
      );
      expect(snapDist, `Snap gap too large on ${ext.id}`).toBeLessThan(0.002);
    }

    const joinedIds = extensions.map((e) => e.id).join(" ");
    for (const required of [
      "indus",
      "sutlej",
      "chenab",
      "jhelum",
      "ravi",
      "ghaghara",
      "kosi",
      "gandak",
      "sharda",
      "ganga",
      "brahmaputra",
      "teesta",
      "lohit",
      "subansiri",
      "manas",
      "ghaggar",
    ]) {
      expect(joinedIds).toContain(required);
    }
  });

  it("ramsar.topo.json + ramsar_extra.json yield exactly 103 unique Ramsar sites with 0 duplicates", () => {
    const ramsarTopo = JSON.parse(fs.readFileSync(path.join(MAPS_DIR, "ramsar.topo.json"), "utf8"));
    const objKey = Object.keys(ramsarTopo.objects)[0];
    const baseNames = ramsarTopo.objects[objKey].geometries.map((g: { properties: { name: string } }) =>
      normalizeRamsarName(g.properties.name)
    );
    const baseUnique = new Set(baseNames);
    expect(baseUnique.size).toBe(80);

    const extra: RamsarExtra[] = JSON.parse(
      fs.readFileSync(path.join(DATA_DIR, "ramsar_extra.json"), "utf8")
    );
    expect(extra.length).toBe(23);

    const combined = new Set(baseUnique);
    for (const site of extra) {
      const norm = normalizeRamsarName(site.name);
      expect(combined.has(norm), `Duplicate Ramsar site '${site.name}'`).toBe(false);
      combined.add(norm);
      expect(site.lon).toBeGreaterThanOrEqual(68.0);
      expect(site.lon).toBeLessThanOrEqual(97.5);
      expect(site.lat).toBeGreaterThanOrEqual(6.5);
      expect(site.lat).toBeLessThanOrEqual(37.5);
      expect(site.areaHa).toBeGreaterThan(0);
    }

    expect(combined.size).toBe(103);

    // Ensure all 9 newest 2025-2026 sites mentioned in prompt are present
    const extraNames = new Set(extra.map((e) => e.name));
    for (const expected of [
      "Sukhna Wetland",
      "Sauj Jheel",
      "Glaw Lake",
      "Jai Prakash Narayan Bird Sanctuary (Surha Tal)",
      "Shekha Jheel Bird Sanctuary",
      "Patna Bird Sanctuary",
      "Chhari-Dhand",
      "Kopra Jalashay",
      "Siliserh Lake",
    ]) {
      expect(extraNames.has(expected), `Missing newest Ramsar site: ${expected}`).toBe(true);
    }
  });

  it("cities.json contains >= 200 valid Indian cities with tier 1 & tier 2 coverage", () => {
    const filePath = path.join(DATA_DIR, "cities.json");
    const bytes = fs.statSync(filePath).size;
    expect(bytes).toBeGreaterThan(20 * 1024);
    expect(bytes).toBeLessThan(65 * 1024);

    const cities: CityEntry[] = JSON.parse(fs.readFileSync(filePath, "utf8"));
    expect(cities.length).toBeGreaterThanOrEqual(200);

    const tier1 = cities.filter((c) => c.tier === 1);
    const tier2 = cities.filter((c) => c.tier === 2);
    expect(tier1.length).toBeGreaterThanOrEqual(35);
    expect(tier2.length).toBeGreaterThanOrEqual(165);

    const seen = new Set<string>();
    for (const c of cities) {
      expect(c.name.length).toBeGreaterThan(0);
      expect(c.state.length).toBeGreaterThan(0);
      expect(c.riverHint.length).toBeGreaterThan(0);
      expect([1, 2]).toContain(c.tier);
      expect(c.lon).toBeGreaterThanOrEqual(68.0);
      expect(c.lon).toBeLessThanOrEqual(97.5);
      expect(c.lat).toBeGreaterThanOrEqual(6.5);
      expect(c.lat).toBeLessThanOrEqual(37.5);
      const key = `${c.name.toLowerCase()}||${c.state.toLowerCase()}`;
      expect(seen.has(key), `Duplicate city: ${c.name}, ${c.state}`).toBe(false);
      seen.add(key);
    }
  });
});

function zanskarStartEndCheck(zanskar: RiverEntity): boolean {
  // Padum (approx 76.94, 33.52) -> Nimmu Indus confluence (approx 77.33, 34.17)
  return zanskar.spine[0][1] < 33.8 && zanskar.spine[zanskar.spine.length - 1][1] > 34.0;
}
