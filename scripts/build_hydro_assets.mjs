import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as topojson from "topojson-client";
import { topology } from "topojson-server";

const ROOT = process.cwd();
const MAPS_DIR = path.join(ROOT, "public", "maps");
const DATA_DIR = path.join(ROOT, "public", "data");
const LOD1_DIR = path.join(MAPS_DIR, "lod1_basins");

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(LOD1_DIR, { recursive: true });

// ---------------------------------------------------------------------------
// Generic Geometry & Utility Helpers
// ---------------------------------------------------------------------------

function slugify(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function distDeg(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function pointToSegmentDistSq(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    const px = p[0] - a[0];
    const py = p[1] - a[1];
    return px * px + py * py;
  }
  let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const projX = a[0] + t * dx;
  const projY = a[1] + t * dy;
  const rx = p[0] - projX;
  const ry = p[1] - projY;
  return rx * rx + ry * ry;
}

function pointToPolylineDist(p, pts) {
  let minSq = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const dSq = pointToSegmentDistSq(p, pts[i - 1], pts[i]);
    if (dSq < minSq) minSq = dSq;
  }
  if (pts.length === 1) {
    minSq = (p[0] - pts[0][0]) ** 2 + (p[1] - pts[0][1]) ** 2;
  }
  return Math.sqrt(minSq);
}

function pointToPartsDist(p, parts) {
  let min = Infinity;
  for (const pts of parts) {
    const d = pointToPolylineDist(p, pts);
    if (d < min) min = d;
  }
  return min;
}

function polylineDegLength(pts) {
  let len = 0;
  for (let i = 1; i < pts.length; i++) {
    len += distDeg(pts[i - 1], pts[i]);
  }
  return len;
}

function computeBbox(parts) {
  let xmin = Infinity;
  let ymin = Infinity;
  let xmax = -Infinity;
  let ymax = -Infinity;
  for (const part of parts) {
    for (const [x, y] of part) {
      if (x < xmin) xmin = x;
      if (x > xmax) xmax = x;
      if (y < ymin) ymin = y;
      if (y > ymax) ymax = y;
    }
  }
  return [
    Number(xmin.toFixed(4)),
    Number(ymin.toFixed(4)),
    Number(xmax.toFixed(4)),
    Number(ymax.toFixed(4)),
  ];
}

function bboxGap(a, b) {
  const dx = Math.max(0, a[0] - b[2], b[0] - a[2]);
  const dy = Math.max(0, a[1] - b[3], b[1] - a[3]);
  return Math.hypot(dx, dy);
}

function bboxContainsPoint(bbox, pt, pad = 0) {
  return (
    pt[0] >= bbox[0] - pad &&
    pt[0] <= bbox[2] + pad &&
    pt[1] >= bbox[1] - pad &&
    pt[1] <= bbox[3] + pad
  );
}

function pointInRing(pt, ring) {
  const [x, y] = pt;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-15) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInPolygonRings(pt, rings) {
  if (!rings.length || !pointInRing(pt, rings[0])) return false;
  for (let i = 1; i < rings.length; i++) {
    if (pointInRing(pt, rings[i])) return false;
  }
  return true;
}

function pointInGeometry(pt, geom) {
  if (!geom) return false;
  if (geom.type === "Polygon") {
    return pointInPolygonRings(pt, geom.coordinates);
  }
  if (geom.type === "MultiPolygon") {
    for (const poly of geom.coordinates) {
      if (pointInPolygonRings(pt, poly)) return true;
    }
  }
  return false;
}

// Ramer-Douglas-Peucker simplification + cap to target maxPoints (20..36)
function rdp(pts, eps) {
  if (pts.length <= 2) return pts;
  let maxDist = 0;
  let idx = 0;
  const first = pts[0];
  const last = pts[pts.length - 1];
  for (let i = 1; i < pts.length - 1; i++) {
    const d = Math.sqrt(pointToSegmentDistSq(pts[i], first, last));
    if (d > maxDist) {
      maxDist = d;
      idx = i;
    }
  }
  if (maxDist > eps) {
    const left = rdp(pts.slice(0, idx + 1), eps);
    const right = rdp(pts.slice(idx), eps);
    return left.slice(0, -1).concat(right);
  }
  return [first, last];
}

function resampleToRange(pts, minPts = 20, maxPts = 36) {
  if (pts.length < 2) return pts.map((p) => [Number(p[0].toFixed(4)), Number(p[1].toFixed(4))]);
  // Deduplicate adjacent identical vertices
  const clean = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    if (distDeg(pts[i], clean[clean.length - 1]) > 1e-5) {
      clean.push(pts[i]);
    }
  }
  if (clean.length < 2) clean.push(pts[pts.length - 1]);

  let simplified = clean;
  if (simplified.length > maxPts) {
    // Binary search RDP epsilon to land in [minPts, maxPts]
    let lo = 0.0001;
    let hi = 0.5;
    for (let iter = 0; iter < 18; iter++) {
      const mid = (lo + hi) / 2;
      const cand = rdp(clean, mid);
      if (cand.length > maxPts) lo = mid;
      else hi = mid;
    }
    simplified = rdp(clean, hi);
  }

  // If still fewer than minPts and total path length is meaningful, densify along arc length
  const totalLen = polylineDegLength(simplified);
  if (simplified.length < minPts && totalLen > 0.02) {
    const targetCount = Math.min(maxPts, Math.max(minPts, Math.round(totalLen * 12)));
    const cum = [0];
    for (let i = 1; i < simplified.length; i++) {
      cum.push(cum[i - 1] + distDeg(simplified[i - 1], simplified[i]));
    }
    const resampled = [simplified[0]];
    for (let k = 1; k < targetCount - 1; k++) {
      const target = (k / (targetCount - 1)) * totalLen;
      let seg = 0;
      while (seg < cum.length - 2 && cum[seg + 1] < target) seg++;
      const segLen = cum[seg + 1] - cum[seg];
      const t = segLen > 0 ? (target - cum[seg]) / segLen : 0;
      resampled.push([
        simplified[seg][0] + t * (simplified[seg + 1][0] - simplified[seg][0]),
        simplified[seg][1] + t * (simplified[seg + 1][1] - simplified[seg][1]),
      ]);
    }
    resampled.push(simplified[simplified.length - 1]);
    simplified = resampled;
  }

  return simplified.map((p) => [Number(p[0].toFixed(4)), Number(p[1].toFixed(4))]);
}

// ---------------------------------------------------------------------------
// State Normalization
// ---------------------------------------------------------------------------

const STATE_NAME_FIX = {
  AN: "Andaman & Nicobar Islands",
  AP: "Andhra Pradesh",
  AR: "Arunachal Pradesh",
  AS: "Assam",
  BR: "Bihar",
  CG: "Chhattisgarh",
  CH: "Chandigarh",
  DH: "Dadra & Nagar Haveli and Daman & Diu",
  DL: "Delhi",
  GA: "Goa",
  GJ: "Gujarat",
  HP: "Himachal Pradesh",
  HR: "Haryana",
  JH: "Jharkhand",
  JK: "Jammu & Kashmir",
  KA: "Karnataka",
  KL: "Kerala",
  LD: "Lakshadweep",
  LK: "Ladakh",
  MH: "Maharashtra",
  ML: "Meghalaya",
  MN: "Manipur",
  MP: "Madhya Pradesh",
  MZ: "Mizoram",
  NL: "Nagaland",
  OD: "Odisha",
  PB: "Punjab",
  PY: "Puducherry",
  RJ: "Rajasthan",
  SK: "Sikkim",
  TN: "Tamil Nadu",
  TR: "Tripura",
  TS: "Telangana",
  UK: "Uttarakhand",
  UP: "Uttar Pradesh",
  WB: "West Bengal",
};

function normalizeStateName(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const low = s.toLowerCase();
  if (low.includes("arunanchal") || low.includes("arunachal")) return "Arunachal Pradesh";
  if (low.includes("andaman")) return "Andaman & Nicobar Islands";
  if (low.includes("dadra") || low.includes("daman")) return "Dadra & Nagar Haveli and Daman & Diu";
  if (low.includes("jammu")) return "Jammu & Kashmir";
  if (low.includes("orissa") || low === "odisha") return "Odisha";
  if (low === "uttaranchal" || low === "uttarakhand") return "Uttarakhand";
  if (low === "chattisgarh" || low === "chhattisgarh") return "Chhattisgarh";
  if (low === "pondicherry" || low === "puducherry") return "Puducherry";
  return s;
}

// ---------------------------------------------------------------------------
// Step 1: dams_slim.json
// ---------------------------------------------------------------------------

function buildDamsSlim() {
  console.log("1. Building public/maps/dams_slim.json...");
  const raw = JSON.parse(fs.readFileSync(path.join(MAPS_DIR, "dams.geo.json"), "utf8"));

  const szMap = {
    "Seismic Zone-II": 2,
    "Seismic Zone-III": 3,
    "Seismic Zone-IV": 4,
    "Seismic Zone-V": 5,
  };

  const numRound = (v, d = 0) => {
    if (v === null || v === undefined) return undefined;
    const s = String(v).trim();
    if (!s) return undefined;
    const n = Number(s);
    if (!Number.isFinite(n) || n <= 0) return undefined;
    return d === 0 ? Math.round(n) : Number(n.toFixed(d));
  };

  const cleanAg = (rawAg, stateCode) => {
    if (!rawAg) return undefined;
    let s = String(rawAg).replace(/\s+/g, " ").trim();
    if (!s) return undefined;
    if (/National Water Development Agency/i.test(s)) return "NWDA";
    if (/Gujarat Engineering Research Institute/i.test(s)) return "GERI";
    if (/WRD,?\s*GOM|Maharashtra Water Resources/i.test(s)) return stateCode === "MH" ? "WRD" : "WRD-MH";
    if (/WRD,?\s*Govt\.?\s*of\s*MP|Madhya Pradesh Water Resources/i.test(s)) return stateCode === "MP" ? "WRD" : "WRD-MP";
    if (/Govt\.?\s*of\s*Guj/i.test(s)) return stateCode === "GJ" ? "WRD" : "WRD-GJ";
    if (/WRD,?\s*Govt\.?\s*of\s*Rajasthan|Rajasthan Water Resources/i.test(s)) return stateCode === "RJ" ? "WRD" : "WRD-RJ";
    if (/WRD,?\s*Govt\.?\s*of\s*Odisha|Odisha Water Resources/i.test(s)) return stateCode === "OD" ? "WRD" : "WRD-OD";
    if (/WRD,?\s*C,?\s*Garh|Chhattisgarh Water Resources/i.test(s)) return stateCode === "CG" ? "WRD" : "WRD-CG";
    if (/Irrigation Dept\.?,?\s*Govt\.?\s*of\s*UP|Uttar Pradesh Irrigation/i.test(s)) return "ID-UP";
    if (/Andhra Pradesh Water Resources/i.test(s)) return stateCode === "AP" ? "WRD" : "WRD-AP";
    if (/Telangana Irrigation/i.test(s)) return "ICAD-TS";
    if (/Irrg\.?\s*&\s*CAD/i.test(s)) return "ICAD";
    if (/WRD-TamilNadu/i.test(s)) return stateCode === "TN" ? "WRD" : "WRD-TN";
    if (/Water Resources Department,?\s*Govt\.?\s*of\s*Bihar/i.test(s)) return stateCode === "BR" ? "WRD" : "WRD-BR";
    if (/WRD,?\s*Jharkhand/i.test(s)) return stateCode === "JH" ? "WRD" : "WRD-JH";
    if (/I&W Dept\.?,?\s*Govt\.?\s*Of\s*West Bengal/i.test(s)) return "IW-WB";
    if (/^Irrigation department$/i.test(s)) return "Irrig";
    s = s
      .replace(/Water Resources Department/gi, "WRD")
      .replace(/Water Resources Dept\.?/gi, "WRD")
      .replace(/Irrigation\s*(?:and|&)\s*Flood\s*Control\s*Dept\.?/gi, "IFC")
      .replace(/Irrigation\s*Department/gi, "Irrig")
      .replace(/Department/gi, "Dept")
      .replace(/Corporation/gi, "Corp")
      .replace(/Development/gi, "Dev")
      .replace(/Authority/gi, "Auth")
      .replace(/Electricity/gi, "Elec")
      .replace(/Limited/gi, "Ltd")
      .replace(/,?\s*Govt\.?\s*(?:of)?\s*/gi, " ")
      .replace(/\s+/g, " ")
      .replace(/[-,\s]+$/g, "")
      .trim();
    return s || undefined;
  };

  const statusCode = (rawStatus) => {
    if (!rawStatus) return undefined;
    const s = String(rawStatus).trim().toLowerCase();
    if (s === "completed" || s === "constructed") return "C";
    if (s === "under construction") return "U";
    if (s === "proposed") return "P";
    return String(rawStatus).trim();
  };

  const slim = raw.features.map((f) => {
    const p = f.properties || {};
    const [lon, lat] = f.geometry.coordinates;
    const o = {
      id: p.objectid,
      n: String(p.dm_name || "").replace(/\s+/g, " ").trim(),
      lon: Number(lon.toFixed(4)),
      lat: Number(lat.toFixed(4)),
    };

    const sz = p.dm_ses_zone
      ? szMap[String(p.dm_ses_zone).trim()] ??
        String(p.dm_ses_zone).replace(/^Seismic Zone-/i, "").trim()
      : undefined;
    const ty = p.dm_type ? String(p.dm_type).replace(/\s*\+\s*/g, "+").trim() : undefined;
    const bcRaw = p.bacode ? String(p.bacode).trim() : undefined;
    const bc = bcRaw && /^\d+$/.test(bcRaw) ? Number(bcRaw) : bcRaw;
    const yrRaw = p.dm_cmp_yr ? String(p.dm_cmp_yr).trim() : "";
    const yr = /^\d{4}$/.test(yrRaw) && Number(yrRaw) >= 1000 ? Number(yrRaw) : undefined;
    const h = numRound(p.dm_height, 0);

    const fields = [
      ["st", p.state],
      ["dt", p.dtcode ? String(p.dtcode).replace(/\s+/g, " ").trim() : undefined],
      ["bc", bc],
      ["ty", ty],
      ["h", h],
      ["l", numRound(p.dm_length, 0)],
      ["yr", yr],
      ["s", statusCode(p.dm_status)],
      ["sz", sz],
      ["ag", cleanAg(p.dm_oper_main_age, p.state)],
    ];

    for (const [k, v] of fields) {
      if (v !== null && v !== undefined && String(v).trim() !== "") {
        o[k] = typeof v === "string" ? v.trim() : v;
      }
    }
    return o;
  });

  const outPath = path.join(MAPS_DIR, "dams_slim.json");
  const json = JSON.stringify(slim);
  fs.writeFileSync(outPath, json);
  const bytes = Buffer.byteLength(json);
  console.log(
    `   Wrote ${slim.length} dams -> ${(bytes / 1024).toFixed(1)} KB (${(bytes / 1024 / 1024).toFixed(3)} MiB / ${(bytes / 1e6).toFixed(3)} MB)`
  );
  if (bytes > 0.85 * 1024 * 1024) {
    throw new Error(`dams_slim.json exceeds 0.85 MB: ${bytes} bytes`);
  }
  return { count: slim.length, bytes };
}

// ---------------------------------------------------------------------------
// Step 3: Per-basin minor stream chunks (lod1_basins)
// ---------------------------------------------------------------------------

const BASIN_SLUG_MAP = {
  ganga: "ganga",
  "indus (up to border)": "indus",
  brahmaputra: "brahmaputra",
  godavari: "godavari",
  krishna: "krishna",
  cauvery: "cauvery",
  mahanadi: "mahanadi",
  narmada: "narmada",
  tapi: "tapi",
  mahi: "mahi",
  sabarmati: "sabarmati",
  "barak and others": "barak",
  "brahmani and baitarni": "brahmani_baitarni",
  pennar: "pennar",
  subernarekha: "subernarekha",
  "west flowing rivers from tadri to kanyakumari": "west_flowing_tadri_kanyakumari",
  "west flowing rivers of kutch and saurashtra including luni": "west_flowing_kutch_luni",
  "east flowing rivers between pennar and kanyakumari": "east_flowing_pennar_kanyakumari",
  "west flowing rivers from tapi to tadri": "west_flowing_tapi_tadri",
  "east flowing rivers between mahanadi and pennar": "east_flowing_mahanadi_pennar",
  "drainage area of andaman & nicobar islands": "andaman_nicobar",
  "minor rivers draining into myanmar and bangladesh": "myanmar_bangladesh_minor",
  "area of inland drainage in rajasthan": "rajasthan_inland",
};

function basinSlug(baName) {
  const key = String(baName || "").trim().toLowerCase();
  return BASIN_SLUG_MAP[key] || slugify(baName) || "unknown";
}

function buildLod1BasinChunks(lod1Features) {
  console.log("3. Building public/maps/lod1_basins/*.topo.json...");
  // Clean existing files in lod1_basins
  for (const f of fs.readdirSync(LOD1_DIR)) {
    fs.rmSync(path.join(LOD1_DIR, f), { force: true });
  }

  const keepProps = (p) => {
    const out = {};
    for (const k of [
      "rivname",
      "ba_name",
      "sub_basin",
      "length_km",
      "Confluence",
      "state_al",
      "UID_River",
    ]) {
      if (p[k] !== null && p[k] !== undefined && String(p[k]).trim() !== "") {
        out[k] = k === "length_km" ? Number(Number(p[k]).toFixed(2)) : p[k];
      }
    }
    return out;
  };

  const byBasin = new Map();
  for (const f of lod1Features) {
    const ba = f.properties.ba_name || "Unknown";
    if (!byBasin.has(ba)) byBasin.set(ba, []);
    byBasin.get(ba).push({
      type: "Feature",
      geometry: f.geometry,
      properties: keepProps(f.properties),
    });
  }

  const MAX_CHUNK_BYTES = 1.45 * 1024 * 1024;
  const index = [];

  function writeChunk(slug, basinName, subBasin, file, feats) {
    let topo = topology(
      { River_Network: { type: "FeatureCollection", features: feats } },
      1e5
    );
    let json = JSON.stringify(topo);
    if (Buffer.byteLength(json) > MAX_CHUNK_BYTES) {
      topo = topology(
        { River_Network: { type: "FeatureCollection", features: feats } },
        1e4
      );
      json = JSON.stringify(topo);
    }
    const bytes = Buffer.byteLength(json);
    if (bytes > 1.5 * 1024 * 1024) {
      throw new Error(`Chunk ${file} exceeds 1.5 MB: ${bytes} bytes`);
    }
    fs.writeFileSync(path.join(LOD1_DIR, file), json);

    const partsList = feats.flatMap((ft) =>
      ft.geometry.type === "LineString"
        ? [ft.geometry.coordinates]
        : ft.geometry.coordinates
    );
    const bbox = computeBbox(partsList);
    index.push({
      slug,
      basinName,
      subBasin,
      file,
      features: feats.length,
      sizeKB: Number((bytes / 1024).toFixed(2)),
      bbox,
    });
  }

  for (const [baName, feats] of byBasin) {
    const slug = basinSlug(baName);
    const testTopo = JSON.stringify(
      topology({ River_Network: { type: "FeatureCollection", features: feats } }, 1e5)
    );
    if (Buffer.byteLength(testTopo) <= MAX_CHUNK_BYTES) {
      writeChunk(slug, baName, null, `${slug}.topo.json`, feats);
    } else {
      // Split by sub_basin
      const bySub = new Map();
      for (const f of feats) {
        const sub = f.properties.sub_basin || "Other";
        if (!bySub.has(sub)) bySub.set(sub, []);
        bySub.get(sub).push(f);
      }
      for (const [sub, subFeats] of bySub) {
        const subSlug = slugify(sub) || "other";
        writeChunk(slug, baName, sub, `${slug}__${subSlug}.topo.json`, subFeats);
      }
    }
  }

  index.sort((a, b) => b.features - a.features);
  fs.writeFileSync(path.join(LOD1_DIR, "index.json"), JSON.stringify(index, null, 2));
  const maxKB = Math.max(...index.map((x) => x.sizeKB));
  const totalFeats = index.reduce((s, x) => s + x.features, 0);
  console.log(
    `   Wrote ${index.length} LOD1 chunks (${totalFeats} features, max chunk ${maxKB} KB <= 1536 KB)`
  );
  return index;
}

// ---------------------------------------------------------------------------
// Step 2 & 4: Priority Completeness, Chaining, DAG, Orientation, Spatial Index
// ---------------------------------------------------------------------------

const PRIORITY_NORTH_NW_RIVERS = [
  { label: "Ganga/Ganges", pattern: /^(ganga river|ganges?)$/i, basin: /ganga/i },
  { label: "Bhagirathi", pattern: /^bhagirathi$/i, basin: /ganga/i, subBasin: /above ramganga/i },
  { label: "Alaknanda", pattern: /^alaknanda$/i, basin: /ganga/i },
  { label: "Yamuna/Jamuna", pattern: /^yamuna river$/i, basin: /ganga/i },
  { label: "Chambal", pattern: /^chambal river$/i, basin: /ganga/i },
  { label: "Shipra/Kshipra", pattern: /^sipra or kshipra$/i, basin: /ganga/i },
  { label: "Banas", pattern: /^banas river$/i, basin: /ganga/i },
  { label: "Betwa", pattern: /^betwa river$/i, basin: /ganga/i },
  { label: "Ken", pattern: /^ken$/i, basin: /ganga/i },
  { label: "Son/Sone", pattern: /^sone? river$/i, basin: /ganga/i },
  { label: "Ghaghara/Ghaghra/Saryu", pattern: /^ghaghara river$/i, basin: /ganga/i },
  { label: "Gandak", pattern: /^gandak river$/i, basin: /ganga/i },
  { label: "Gomti/Gomati", pattern: /^gomati river$/i, basin: /ganga/i },
  { label: "Ramganga", pattern: /^ramganga river$/i, basin: /ganga/i },
  { label: "Kosi/Koshi", pattern: /^kosi river$/i, basin: /ganga/i },
  { label: "Indus/Sindhu", pattern: /^indus river$/i, basin: /indus/i },
  { label: "Zanskar/Zaskar", pattern: /^zaskar or sura$/i, basin: /indus/i },
  { label: "Jhelum/Jhelam", pattern: /^jhelum$/i, basin: /indus/i },
  { label: "Chenab", pattern: /^chenab$/i, basin: /indus/i },
  { label: "Ravi", pattern: /^ravi$/i, basin: /indus/i },
  { label: "Beas", pattern: /^beas river$/i, basin: /indus/i },
  { label: "Sutlej/Satluj", pattern: /^satluj river$/i, basin: /indus/i },
  { label: "Ghaggar", pattern: /^ghaggh?ar$/i, basin: /indus/i },
  { label: "Luni", pattern: /^luni river$/i, basin: /luni/i },
];

const MAJOR_OTHER_RIVERS = [
  { label: "Brahmaputra", pattern: /^brahmaputra river$/i, basin: /brahmaputra/i },
  { label: "Narmada", pattern: /^narmada river$/i, basin: /narmada/i },
  { label: "Tapi", pattern: /^tapi river$/i, basin: /tapi/i },
  { label: "Godavari", pattern: /^godavari river$/i, basin: /godavari/i },
  { label: "Krishna", pattern: /^krishna river$/i, basin: /krishna/i },
  { label: "Cauvery/Kaveri", pattern: /^cauvery river$/i, basin: /cauvery/i },
  { label: "Mahanadi", pattern: /^mahanadi river$/i, basin: /mahanadi/i },
  { label: "Mahi", pattern: /^mahi river$/i, basin: /^mahi$/i },
  { label: "Sabarmati", pattern: /^sabarmati$/i, basin: /sabarmati/i },
  { label: "Damodar", pattern: /^damodar river$/i, basin: /ganga/i },
  { label: "Hooghly", pattern: /^hooghly river$/i, basin: /ganga/i },
  { label: "Tungabhadra", pattern: /^tungabhadra river$/i, basin: /krishna/i },
  { label: "Periyar", pattern: /^periyar river$/i, basin: /tadri to kanyakumari/i },
  { label: "Teesta", pattern: /^teesta$/i, basin: /brahmaputra/i },
];

// Graph-based segment chaining to extract a continuous spine + endpoint pair from MultiLineString parts
function buildRiverChain(parts) {
  const validParts = parts.filter((p) => Array.isArray(p) && p.length >= 2);
  if (!validParts.length) return { chain: [], endpoints: [] };
  if (validParts.length === 1) {
    const pts = validParts[0];
    return { chain: pts, endpoints: [pts[0], pts[pts.length - 1]] };
  }

  // Snap endpoints within tolerance 0.004 deg (~400m)
  const nodes = [];
  const SNAP = 0.004;
  function getNode(pt) {
    for (let i = 0; i < nodes.length; i++) {
      if (distDeg(pt, nodes[i].pt) <= SNAP) return i;
    }
    const id = nodes.length;
    nodes.push({ pt, adj: [] });
    return id;
  }

  const edges = [];
  for (let i = 0; i < validParts.length; i++) {
    const pts = validParts[i];
    const u = getNode(pts[0]);
    const v = getNode(pts[pts.length - 1]);
    if (u === v) continue; // skip self-loop braid islands for main thread
    const len = polylineDegLength(pts);
    const edgeIdx = edges.length;
    edges.push({ u, v, pts, len });
    nodes[u].adj.push({ to: v, edgeIdx, reverse: false, len });
    nodes[v].adj.push({ to: u, edgeIdx, reverse: true, len });
  }

  // Fallback if all parts were tiny self-loops
  if (!edges.length) {
    const longest = validParts.reduce((a, b) =>
      polylineDegLength(b) > polylineDegLength(a) ? b : a
    );
    return { chain: longest, endpoints: [longest[0], longest[longest.length - 1]] };
  }

  // Find connected components of nodes
  const compId = new Array(nodes.length).fill(-1);
  const comps = [];
  for (let i = 0; i < nodes.length; i++) {
    if (compId[i] !== -1 || nodes[i].adj.length === 0) continue;
    const queue = [i];
    compId[i] = comps.length;
    const compNodes = [];
    while (queue.length) {
      const cur = queue.shift();
      compNodes.push(cur);
      for (const e of nodes[cur].adj) {
        if (compId[e.to] === -1) {
          compId[e.to] = comps.length;
          queue.push(e.to);
        }
      }
    }
    comps.push(compNodes);
  }

  // Helper: shortest path (in deg length) between any two nodes in a component via Dijkstra,
  // or two-pass BFS/Dijkstra diameter to find the true extreme endpoints of a component!
  function dijkstraFrom(start) {
    const dist = new Map([[start, 0]]);
    const prev = new Map();
    const visited = new Set();
    const pq = [[0, start]];
    while (pq.length) {
      pq.sort((a, b) => a[0] - b[0]);
      const [d, u] = pq.shift();
      if (visited.has(u)) continue;
      visited.add(u);
      for (const e of nodes[u].adj) {
        const nd = d + e.len;
        if (nd < (dist.get(e.to) ?? Infinity)) {
          dist.set(e.to, nd);
          prev.set(e.to, { from: u, edgeIdx: e.edgeIdx, reverse: e.reverse });
          pq.push([nd, e.to]);
        }
      }
    }
    return { dist, prev };
  }

  function extractComponentPath(compNodes) {
    if (compNodes.length === 1) return [nodes[compNodes[0]].pt];
    // Pick degree-1 node if available to start diameter search
    const deg1 = compNodes.filter((n) => nodes[n].adj.length === 1);
    const seed = deg1.length ? deg1[0] : compNodes[0];
    const pass1 = dijkstraFrom(seed);
    let endA = seed;
    let max1 = -1;
    for (const [n, d] of pass1.dist) {
      if (d > max1) {
        max1 = d;
        endA = n;
      }
    }
    const pass2 = dijkstraFrom(endA);
    let endB = endA;
    let max2 = -1;
    for (const [n, d] of pass2.dist) {
      if (d > max2) {
        max2 = d;
        endB = n;
      }
    }
    // Reconstruct path endA -> endB
    const edgeSteps = [];
    let cur = endB;
    while (cur !== endA && pass2.prev.has(cur)) {
      const step = pass2.prev.get(cur);
      edgeSteps.push(step);
      cur = step.from;
    }
    edgeSteps.reverse();
    const pts = [];
    for (const step of edgeSteps) {
      const ePts = step.reverse ? [...edges[step.edgeIdx].pts].reverse() : edges[step.edgeIdx].pts;
      if (!pts.length) pts.push(...ePts);
      else pts.push(...ePts.slice(1));
    }
    return pts;
  }

  // Extract main path for each component and stitch across small reservoir gaps if multiple components exist
  const compPaths = comps.map(extractComponentPath).filter((p) => p.length >= 2);
  if (!compPaths.length) {
    const longest = validParts.reduce((a, b) =>
      polylineDegLength(b) > polylineDegLength(a) ? b : a
    );
    return { chain: longest, endpoints: [longest[0], longest[longest.length - 1]] };
  }

  // Sort components by path length descending, stitch iteratively at closest endpoints
  compPaths.sort((a, b) => polylineDegLength(b) - polylineDegLength(a));
  let merged = compPaths[0];
  const remaining = compPaths.slice(1);
  while (remaining.length) {
    const mStart = merged[0];
    const mEnd = merged[merged.length - 1];
    let bestIdx = 0;
    let bestDist = Infinity;
    let bestMode = "end-start";
    for (let i = 0; i < remaining.length; i++) {
      const c = remaining[i];
      const cStart = c[0];
      const cEnd = c[c.length - 1];
      const opts = [
        ["end-start", distDeg(mEnd, cStart)],
        ["end-end", distDeg(mEnd, cEnd)],
        ["start-end", distDeg(mStart, cEnd)],
        ["start-start", distDeg(mStart, cStart)],
      ];
      for (const [mode, d] of opts) {
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
          bestMode = mode;
        }
      }
    }
    const next = remaining.splice(bestIdx, 1)[0];
    // Bridge gaps up to 1.2 deg (~130km); otherwise discard outlier fragment from spine
    if (bestDist > 1.2) continue;
    if (bestMode === "end-start") merged = merged.concat(next);
    else if (bestMode === "end-end") merged = merged.concat([...next].reverse());
    else if (bestMode === "start-end") merged = next.concat(merged);
    else merged = [...next].reverse().concat(merged);
  }

  return { chain: merged, endpoints: [merged[0], merged[merged.length - 1]] };
}

// Known mouth anchor coordinates [lon, lat] for major independent stems / distributaries
const KNOWN_MOUTH_ANCHORS = [
  { name: /^ganga river$/i, basin: /ganga/i, mouth: [88.14, 24.56] },
  { name: /^ganga or padma$/i, basin: /ganga/i, mouth: [88.94, 24.14] },
  { name: /^hooghly river$/i, basin: /ganga/i, mouth: [87.91, 21.62] },
  { name: /^bhagirathi$/i, basin: /ganga/i, subBasin: /ganga lower/i, mouth: [88.38, 23.41] },
  { name: /^brahmaputra river$/i, basin: /brahmaputra/i, mouth: [89.85, 25.72] },
  { name: /^dihang\/siang river$/i, basin: /brahmaputra/i, mouth: [95.06, 27.55] },
  { name: /^indus river$/i, basin: /indus/i, mouth: [73.77, 35.52] },
  { name: /^satluj river$/i, basin: /indus/i, mouth: [73.97, 30.47] },
  { name: /^chenab$/i, basin: /indus/i, mouth: [74.52, 32.76] },
  { name: /^jhelum$/i, basin: /indus/i, mouth: [73.44, 34.34] },
  { name: /^ravi$/i, basin: /indus/i, mouth: [74.75, 31.94] },
  { name: /^ghaggh?ar$/i, basin: /indus/i, mouth: [74.64, 29.53] },
  { name: /^luni river$/i, basin: /luni/i, mouth: [71.28, 24.68] },
  { name: /^narmada river$/i, basin: /narmada/i, mouth: [72.84, 21.67] },
  { name: /^tapi river$/i, basin: /tapi/i, mouth: [72.72, 21.14] },
  { name: /^mahi river$/i, basin: /^mahi$/i, mouth: [72.82, 22.24] },
  { name: /^sabarmati$/i, basin: /sabarmati/i, mouth: [72.44, 22.56] },
  { name: /^godavari river$/i, basin: /godavari/i, mouth: [82.26, 16.64] },
  { name: /^krishna river$/i, basin: /krishna/i, mouth: [80.83, 15.71] },
  { name: /^cauvery river$/i, basin: /cauvery/i, mouth: [79.85, 11.14] },
  { name: /^mahanadi river$/i, basin: /mahanadi/i, mouth: [86.65, 20.30] },
  { name: /^subernarekha$/i, basin: /subernarekha/i, mouth: [87.35, 21.56] },
  { name: /^periyar river$/i, basin: /tadri to kanyakumari/i, mouth: [76.16, 10.18] },
  { name: /^teesta$/i, basin: /brahmaputra/i, mouth: [88.98, 26.25] },
];

function orientByBasinFlow(chain, basin) {
  if (chain.length < 2) return chain;
  const a = chain[0];
  const b = chain[chain.length - 1];
  const ba = String(basin || "").toLowerCase();
  // West-flowing coastal / Arabian Sea / Indus rivers flow West (-lon)
  if (
    ba.includes("indus") ||
    ba.includes("west flowing") ||
    ba.includes("narmada") ||
    ba.includes("tapi") ||
    ba.includes("mahi") ||
    ba.includes("sabarmati")
  ) {
    return a[0] >= b[0] ? chain : [...chain].reverse();
  }
  // East-flowing Peninsular & Ganga & East coast rivers flow East (+lon)
  if (
    ba.includes("east flowing") ||
    ba.includes("mahanadi") ||
    ba.includes("godavari") ||
    ba.includes("krishna") ||
    ba.includes("cauvery") ||
    ba.includes("pennar") ||
    ba.includes("subernarekha") ||
    ba.includes("brahmani") ||
    ba.includes("ganga")
  ) {
    return b[0] >= a[0] ? chain : [...chain].reverse();
  }
  // Brahmaputra / Barak / Myanmar-Bangladesh: generally flow SW/S/W toward Bay of Bengal
  if (ba.includes("brahmaputra") || ba.includes("barak") || ba.includes("minor rivers")) {
    return a[0] + a[1] >= b[0] + b[1] ? chain : [...chain].reverse();
  }
  return chain;
}

// Project point onto spine fraction t in [0, 1]
function projectOntoSpine(pt, spine) {
  let bestT = 0;
  let bestDistSq = Infinity;
  const n = spine.length;
  if (n < 2) return 0;
  for (let i = 1; i < n; i++) {
    const a = spine[i - 1];
    const b = spine[i];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const lenSq = dx * dx + dy * dy;
    let u = lenSq > 0 ? ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / lenSq : 0;
    if (u < 0) u = 0;
    else if (u > 1) u = 1;
    const px = a[0] + u * dx;
    const py = a[1] + u * dy;
    const dSq = (pt[0] - px) ** 2 + (pt[1] - py) ** 2;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestT = (i - 1 + u) / (n - 1);
    }
  }
  return bestT;
}

function buildRiversAndHydroIndex(lod0Features, lod1Features) {
  console.log("2 & 4. Building rivers_major.topo.json + hydro_index.json...");

  // Build quick lookup from LOD1 for state_al & missing check
  const lod1ByOid = new Map();
  for (const f of lod1Features) {
    const oid = f.properties.OBJECTID;
    if (oid != null) lod1ByOid.set(oid, f);
  }

  // Check completeness of all 24 priority North/NW + 14 major Indian rivers
  const majorFeatures = lod0Features.map((f) => ({
    type: "Feature",
    geometry: f.geometry,
    properties: { ...f.properties },
  }));
  const existingOids = new Set(majorFeatures.map((f) => f.properties.OBJECTID));

  const northIndiaAudit = [];
  for (const spec of [...PRIORITY_NORTH_NW_RIVERS, ...MAJOR_OTHER_RIVERS]) {
    const matches0 = majorFeatures.filter(
      (f) =>
        spec.pattern.test((f.properties.rivname || "").trim()) &&
        spec.basin.test(f.properties.ba_name || "") &&
        (!spec.subBasin || spec.subBasin.test(f.properties.sub_basin || ""))
    );
    let source = "LOD0";
    if (matches0.length === 0) {
      // Search LOD1 and supplement
      const matches1 = lod1Features.filter(
        (f) =>
          !existingOids.has(f.properties.OBJECTID) &&
          spec.pattern.test((f.properties.rivname || "").trim()) &&
          spec.basin.test(f.properties.ba_name || "") &&
          (!spec.subBasin || spec.subBasin.test(f.properties.sub_basin || ""))
      );
      if (matches1.length > 0) {
        for (const mf of matches1) {
          majorFeatures.push({
            type: "Feature",
            geometry: mf.geometry,
            properties: { ...mf.properties },
          });
          existingOids.add(mf.properties.OBJECTID);
        }
        source = `LOD1_MERGED(+${matches1.length})`;
      } else {
        source = "MISSING";
      }
    }
    const finalMatches = majorFeatures.filter(
      (f) =>
        spec.pattern.test((f.properties.rivname || "").trim()) &&
        spec.basin.test(f.properties.ba_name || "") &&
        (!spec.subBasin || spec.subBasin.test(f.properties.sub_basin || ""))
    );
    const totalKm = finalMatches.reduce((s, f) => s + (Number(f.properties.length_km) || 0), 0);
    if (PRIORITY_NORTH_NW_RIVERS.includes(spec)) {
      northIndiaAudit.push({
        river: spec.label,
        nwicName: finalMatches[0]?.properties.rivname || "NOT_FOUND",
        basin: finalMatches[0]?.properties.ba_name || "-",
        source,
        features: finalMatches.length,
        lengthKm: Number(totalKm.toFixed(1)),
      });
    }
  }

  // Load states.topo.json & districts.topo.json for spatial PIP indexing
  const statesTopo = JSON.parse(fs.readFileSync(path.join(MAPS_DIR, "states.topo.json"), "utf8"));
  const statesObjKey = Object.keys(statesTopo.objects)[0];
  const statesGeo = topojson.feature(statesTopo, statesTopo.objects[statesObjKey]).features.map(
    (f) => {
      const code = f.properties.state;
      const name = STATE_NAME_FIX[code] || normalizeStateName(f.properties.state_name);
      const pts =
        f.geometry.type === "Polygon"
          ? f.geometry.coordinates
          : f.geometry.coordinates.flat(1);
      return {
        code,
        name,
        geometry: f.geometry,
        bbox: computeBbox(pts),
      };
    }
  );

  const distTopo = JSON.parse(fs.readFileSync(path.join(MAPS_DIR, "districts.topo.json"), "utf8"));
  const distObjKey = Object.keys(distTopo.objects)[0];
  const distGeo = topojson.feature(distTopo, distTopo.objects[distObjKey]).features.map((f) => {
    const pts =
      f.geometry.type === "Polygon" ? f.geometry.coordinates : f.geometry.coordinates.flat(1);
    return {
      district: String(f.properties.district || "").trim(),
      dtcode: String(f.properties.dtcode || "").trim(),
      state: STATE_NAME_FIX[f.properties.state] || normalizeStateName(f.properties.state_name),
      geometry: f.geometry,
      bbox: computeBbox(pts),
    };
  });

  // Group features into river entities
  // Merge features sharing normalized (rivname + ba_name) ONLY when spatially cohesive (<= 0.85 deg gap)
  // and keep unnamed/null/unknown separate as unnamed_<OBJECTID>.
  const candidateBuckets = new Map();
  const unnamedEntities = [];

  majorFeatures.forEach((f, idx) => {
    const rawName = (f.properties.rivname || "").trim();
    const isUnnamed = !rawName || /^(unnamed|unknown|n\/?a)$/i.test(rawName);
    if (isUnnamed) {
      unnamedEntities.push({ features: [{ f, idx }], isUnnamed: true });
      return;
    }
    const ba = (f.properties.ba_name || "Unknown").trim();
    const normKey = `${rawName.toLowerCase()}||${ba.toLowerCase()}`;
    if (!candidateBuckets.has(normKey)) candidateBuckets.set(normKey, []);
    candidateBuckets.get(normKey).push({ f, idx });
  });

  // Cluster spatially within each candidate bucket so distant homonyms (e.g. UK Bhagirathi vs WB Bhagirathi) stay separate
  const rawGroups = [];
  for (const items of candidateBuckets.values()) {
    const clusters = [];
    for (const item of items) {
      const parts =
        item.f.geometry.type === "LineString"
          ? [item.f.geometry.coordinates]
          : item.f.geometry.coordinates;
      const box = computeBbox(parts);
      const sub = (item.f.properties.sub_basin || "").trim().toLowerCase();

      let matchedCluster = null;
      for (const cl of clusters) {
        const sameSub = cl.subBasins.has(sub);
        const gap = bboxGap(cl.bbox, box);
        if ((sameSub && gap <= 1.2) || gap <= 0.45) {
          matchedCluster = cl;
          break;
        }
      }
      if (matchedCluster) {
        matchedCluster.items.push(item);
        matchedCluster.subBasins.add(sub);
        matchedCluster.bbox = [
          Math.min(matchedCluster.bbox[0], box[0]),
          Math.min(matchedCluster.bbox[1], box[1]),
          Math.max(matchedCluster.bbox[2], box[2]),
          Math.max(matchedCluster.bbox[3], box[3]),
        ];
      } else {
        clusters.push({ items: [item], subBasins: new Set([sub]), bbox: box });
      }
    }
    // Sort clusters by priority (e.g. Himalayan Bhagirathi over Bengal distributary) then total length descending
    clusters.sort((a, b) => {
      const aUkr = a.items.some(
        (it) =>
          /^bhagirathi$/i.test(it.f.properties.rivname || "") &&
          /above ramganga/i.test(it.f.properties.sub_basin || "")
      );
      const bUkr = b.items.some(
        (it) =>
          /^bhagirathi$/i.test(it.f.properties.rivname || "") &&
          /above ramganga/i.test(it.f.properties.sub_basin || "")
      );
      if (aUkr !== bUkr) return aUkr ? -1 : 1;
      const la = a.items.reduce((s, it) => s + (Number(it.f.properties.length_km) || 0), 0);
      const lb = b.items.reduce((s, it) => s + (Number(it.f.properties.length_km) || 0), 0);
      return lb - la;
    });
    clusters.forEach((cl, ci) => {
      rawGroups.push({ items: cl.items, isUnnamed: false, clusterIndex: ci });
    });
  }
  for (const u of unnamedEntities) {
    rawGroups.push({ items: u.features, isUnnamed: true, clusterIndex: 0 });
  }

  // Build river entities with unique keys
  const usedKeys = new Set();
  const entities = [];
  const entityByKey = new Map();

  for (const grp of rawGroups) {
    const items = grp.items;
    const primary = items.reduce((a, b) =>
      (Number(b.f.properties.length_km) || 0) > (Number(a.f.properties.length_km) || 0) ? b : a
    );
    const props = primary.f.properties;
    const ba = (props.ba_name || "Unknown").trim();
    const sub = (props.sub_basin || "").trim() || null;

    let displayName;
    let baseKey;
    if (grp.isUnnamed) {
      const oid = props.OBJECTID ?? primary.idx;
      displayName = `Unnamed Stream (${sub || ba})`;
      baseKey = `unnamed_${oid}`;
    } else {
      displayName = String(props.rivname).trim();
      const bSlug = basinSlug(ba);
      const rSlug = slugify(displayName);
      baseKey = `${rSlug}__${bSlug}`;
      if (grp.clusterIndex > 0) {
        const subSlug = slugify(sub || String(grp.clusterIndex + 1));
        baseKey = `${rSlug}_${subSlug}__${bSlug}`;
      }
    }

    let key = baseKey;
    let suffix = 2;
    while (usedKeys.has(key)) {
      key = `${baseKey}_${suffix++}`;
    }
    usedKeys.add(key);

    // Gather all parts across all features in this entity
    const allParts = [];
    for (const it of items) {
      const g = it.f.geometry;
      if (g.type === "LineString") allParts.push(g.coordinates);
      else if (g.type === "MultiLineString") allParts.push(...g.coordinates);
    }

    const { chain, endpoints } = buildRiverChain(allParts);
    const bbox = computeBbox(allParts);
    const totalLengthKm = Number(
      items.reduce((s, it) => s + (Number(it.f.properties.length_km) || 0), 0).toFixed(2)
    );

    // Sample vertices along all parts for state & district PIP
    const samplePts = [];
    for (const part of allParts) {
      const step = Math.max(1, Math.floor(part.length / 12));
      for (let i = 0; i < part.length; i += step) {
        samplePts.push(part[i]);
      }
      samplePts.push(part[part.length - 1]);
    }

    const stateSet = new Set();
    const distMap = new Map();

    for (const pt of samplePts) {
      for (const st of statesGeo) {
        if (bboxContainsPoint(st.bbox, pt) && pointInGeometry(pt, st.geometry)) {
          stateSet.add(st.name);
        }
      }
      for (const dt of distGeo) {
        if (bboxContainsPoint(dt.bbox, pt) && pointInGeometry(pt, dt.geometry)) {
          distMap.set(dt.dtcode, dt.district);
        }
      }
    }

    // Fallback: combine NWIC text fields if present (st_loc_ste, en_loc_ste, st_loc_dst, en_loc_dst, state_al)
    for (const it of items) {
      const p = it.f.properties;
      const lod1Match = p.OBJECTID != null ? lod1ByOid.get(p.OBJECTID) : null;
      const stateAl = p.state_al || lod1Match?.properties?.state_al;
      if (stateSet.size === 0 && stateAl) {
        for (const rawS of String(stateAl).split(",")) {
          const norm = normalizeStateName(rawS);
          if (norm) stateSet.add(norm);
        }
      }
      for (const fld of [p.st_loc_ste, p.en_loc_ste]) {
        if (fld) {
          const norm = normalizeStateName(fld);
          if (norm) stateSet.add(norm);
        }
      }
      for (const dfld of [p.st_loc_dst, p.en_loc_dst]) {
        if (dfld && String(dfld).trim()) {
          const dName = String(dfld).trim();
          const match = distGeo.find(
            (d) => d.district.toLowerCase() === dName.toLowerCase()
          );
          if (match) distMap.set(match.dtcode, match.district);
        }
      }
    }

    // Valid st_pt / en_pt if present
    let stPt = null;
    let enPt = null;
    if (
      Number.isFinite(Number(props.st_pt_long)) &&
      Number.isFinite(Number(props.st_pt_lat))
    ) {
      stPt = [Number(props.st_pt_long), Number(props.st_pt_lat)];
    }
    if (
      Number.isFinite(Number(props.en_pt_long)) &&
      Number.isFinite(Number(props.en_pt_lat))
    ) {
      enPt = [Number(props.en_pt_long), Number(props.en_pt_lat)];
    }

    const entity = {
      key,
      name: displayName,
      basin: ba,
      subBasin: sub,
      featureIndices: items.map((it) => it.idx),
      bbox,
      totalLengthKm,
      labelPoint: [
        Number(chain[Math.floor(chain.length / 2)][0].toFixed(4)),
        Number(chain[Math.floor(chain.length / 2)][1].toFixed(4)),
      ],
      originText: props.origin ? String(props.origin).trim() : null,
      confluenceText: props.Confluence ? String(props.Confluence).trim() : null,
      states: [...stateSet].sort(),
      districts: [...distMap.values()].sort(),
      dtcodes: [...distMap.keys()].sort(),
      parentKey: null,
      childrenKeys: [],
      rootKey: key,
      bank: null,
      spine: [],
      // internal working metadata
      _chain: chain,
      _endpoints: endpoints,
      _allParts: allParts,
      _stPt: stPt,
      _enPt: enPt,
      _isDistributary: false,
      _isUnnamed: grp.isUnnamed,
    };

    entities.push(entity);
    entityByKey.set(key, entity);
  }

  // Helper to locate river entity dynamically by pattern + basin + optional subBasin
  function findEntity(nameRe, basinRe, subRe = null) {
    const cands = entities.filter(
      (e) =>
        !e._isUnnamed &&
        nameRe.test(e.name) &&
        basinRe.test(e.basin) &&
        (!subRe || subRe.test(e.subBasin || ""))
    );
    if (!cands.length) return null;
    cands.sort((a, b) => b.totalLengthKm - a.totalLengthKm);
    return cands[0];
  }

  // Cycle-check helper before setting parent
  function wouldCreateCycle(childKey, parentKey) {
    if (childKey === parentKey) return true;
    let cur = parentKey;
    const seen = new Set([childKey]);
    while (cur) {
      if (seen.has(cur)) return true;
      seen.add(cur);
      cur = entityByKey.get(cur)?.parentKey || null;
    }
    return false;
  }

  function linkParent(child, parent, bank = null, isDistributary = false) {
    if (!child || !parent || child.key === parent.key) return false;
    if (wouldCreateCycle(child.key, parent.key)) return false;
    child.parentKey = parent.key;
    if (bank) child.bank = bank;
    if (isDistributary) child._isDistributary = true;
    return true;
  }

  // Step 4(a): Authoritative Indian Hydrological DAG links
  const ganga = findEntity(/^ganga river$/i, /^ganga$/i);
  const gangaPadma = findEntity(/^ganga or padma$/i, /^ganga$/i);
  const bhagirathiUK = findEntity(/^bhagirathi$/i, /^ganga$/i, /above ramganga/i);
  const bhagirathiWB = findEntity(/^bhagirathi$/i, /^ganga$/i, /ganga lower/i);
  const alaknanda = findEntity(/^alaknanda$/i, /^ganga$/i);
  const yamuna = findEntity(/^yamuna river$/i, /^ganga$/i);
  const chambal = findEntity(/^chambal river$/i, /^ganga$/i);
  const shipra = findEntity(/^sipra or kshipra$/i, /^ganga$/i);
  const banasGanga = findEntity(/^banas river$/i, /^ganga$/i, /^banas$/i);
  const kaliSindh = findEntity(/^kali sindh$/i, /^ganga$/i);
  const parbatiChambal = findEntity(/^parbati$/i, /^ganga$/i, /kali sindh/i);
  const sindhGanga = findEntity(/^sind river$/i, /^ganga$/i);
  const betwa = findEntity(/^betwa river$/i, /^ganga$/i);
  const ken = findEntity(/^ken$/i, /^ganga$/i);
  const tonsYamuna = findEntity(/^tons$/i, /^ganga$/i, /yamuna upper/i);
  const tonsGanga = findEntity(/^tons$/i, /^ganga$/i, /^tons$/i);
  const hindon = findEntity(/^hindon$/i, /^ganga$/i);
  const son = findEntity(/^sone river$/i, /^ganga$/i);
  const rihand = findEntity(/^rihand$/i, /^ganga$/i);
  const northKoel = findEntity(/^north koel$/i, /^ganga$/i);
  const banasSon = findEntity(/^banas$/i, /^ganga$/i, /^sone$/i);
  const punpun = findEntity(/^punpun$/i, /^ganga$/i);
  const ramganga = findEntity(/^ramganga river$/i, /^ganga$/i);
  const kosiUK = findEntity(/^kosi$/i, /^ganga$/i, /ramganga/i);
  const gomti = findEntity(/^gomati river$/i, /^ganga$/i);
  const ghaghara = findEntity(/^ghaghara river$/i, /^ganga$/i);
  const sharda = findEntity(/^sharda or kali river$/i, /^ganga$/i);
  const rapti = findEntity(/^rapti river$/i, /^ganga$/i);
  const gandak = findEntity(/^gandak river$/i, /^ganga$/i);
  const burhiGandak = findEntity(/^burhi gandak$/i, /^ganga$/i);
  const kosi = findEntity(/^kosi river$/i, /^ganga$/i, /^kosi$/i);
  const mahananda = findEntity(/^mahananda$/i, /^ganga$/i);
  const hooghly = findEntity(/^hooghly river$/i, /^ganga$/i);
  const damodar = findEntity(/^damodar river$/i, /^ganga$/i);
  const ajay = findEntity(/^ajay$/i, /^ganga$/i);
  const rehar = findEntity(/^rehar$/i, /^ganga$/i);
  const newaj = findEntity(/^newaj$/i, /^ganga$/i);

  linkParent(bhagirathiUK, ganga, "right");
  linkParent(alaknanda, ganga, "left");
  linkParent(yamuna, ganga, "right");
  linkParent(son, ganga, "right");
  linkParent(punpun, ganga, "right");
  linkParent(ramganga, ganga, "left");
  linkParent(kosiUK, ramganga, "left");
  linkParent(gomti, ganga, "left");
  linkParent(ghaghara, ganga, "left");
  linkParent(sharda, ghaghara, "right");
  linkParent(rapti, ghaghara, "left");
  linkParent(gandak, ganga, "left");
  linkParent(burhiGandak, ganga, "left");
  linkParent(kosi, ganga, "left");
  linkParent(mahananda, ganga, "left");
  linkParent(tonsGanga, ganga, "right");
  linkParent(gangaPadma, ganga, null, true);
  linkParent(bhagirathiWB, ganga, null, true);
  linkParent(hooghly, bhagirathiWB || ganga, null, true);
  linkParent(damodar, hooghly || ganga, "right");
  linkParent(ajay, bhagirathiWB || hooghly || ganga, "right");

  linkParent(chambal, yamuna, "right");
  linkParent(sindhGanga, yamuna, "right");
  linkParent(betwa, yamuna, "right");
  linkParent(ken, yamuna, "right");
  linkParent(tonsYamuna, yamuna, "right");
  linkParent(hindon, yamuna, "left");
  linkParent(shipra, chambal, "right");
  linkParent(banasGanga, chambal, "left");
  linkParent(kaliSindh, chambal, "right");
  linkParent(parbatiChambal, chambal, "right");
  linkParent(newaj, parbatiChambal, "right");
  linkParent(rihand, son, "right");
  linkParent(rehar, rihand, "right");
  linkParent(northKoel, son, "right");
  linkParent(banasSon, son, "right");

  // Indus system
  const indus = findEntity(/^indus river$/i, /indus/i);
  const zanskar = findEntity(/^zaskar or sura$/i, /indus/i);
  const tsarap = findEntity(/^tsarap chu$/i, /indus/i);
  const shyok = findEntity(/^shyok river$/i, /indus/i);
  const nubra = findEntity(/^nubra/i, /indus/i);
  const gilgit = findEntity(/^gilgit$/i, /indus/i);
  const chenab = findEntity(/^chenab$/i, /indus/i);
  const tawi = findEntity(/^tawi$/i, /indus/i);
  const jhelum = findEntity(/^jhelum$/i, /indus/i);
  const ravi = findEntity(/^ravi$/i, /indus/i);
  const satluj = findEntity(/^satluj river$/i, /indus/i);
  const beas = findEntity(/^beas river$/i, /indus/i);
  const ghaggar = findEntity(/^ghaggh?ar$/i, /indus/i);
  const markandaIndus = findEntity(/^markanda$/i, /indus/i, /ghaghar/i);
  const saraswatiIndus = findEntity(/^saraswati nadi$/i, /indus/i, /ghaghar/i);

  linkParent(zanskar, indus, "left");
  linkParent(tsarap, zanskar, "right");
  linkParent(shyok, indus, "right");
  linkParent(nubra, shyok, "right");
  linkParent(gilgit, indus, "right");
  linkParent(chenab, indus, "left");
  linkParent(tawi, chenab, "left");
  linkParent(jhelum, chenab, "right");
  linkParent(ravi, chenab, "left");
  linkParent(satluj, chenab, "left");
  linkParent(beas, satluj, "right");
  linkParent(markandaIndus, ghaggar, "left");
  linkParent(saraswatiIndus, ghaggar, "left");

  // Brahmaputra system
  const brahmaputra = findEntity(/^brahmaputra river$/i, /brahmaputra/i);
  const dihang = findEntity(/^dihang\/siang/i, /brahmaputra/i);
  const lohit = findEntity(/^lohit\/tellu$/i, /brahmaputra/i);
  const dibang = findEntity(/^dibang$/i, /brahmaputra/i);
  const subansiri = findEntity(/^subansiri$/i, /brahmaputra/i);
  const kameng = findEntity(/^kameng$/i, /brahmaputra/i);
  const manas = findEntity(/^manas$/i, /brahmaputra/i);
  const bekiManas = findEntity(/^beki\/mora manas$/i, /brahmaputra/i);
  const jaldhaka = findEntity(/^jaldhaka$/i, /brahmaputra/i);
  const raidak = findEntity(/^raidak$/i, /brahmaputra/i);
  const teesta = findEntity(/^teesta$/i, /brahmaputra/i);
  const kopili = findEntity(/^kopili$/i, /brahmaputra/i);

  linkParent(dihang, brahmaputra, null);
  linkParent(lohit, brahmaputra, "left");
  linkParent(dibang, brahmaputra, "right");
  linkParent(subansiri, brahmaputra, "right");
  linkParent(kameng, brahmaputra, "right");
  linkParent(manas, brahmaputra, "right");
  linkParent(bekiManas, brahmaputra, "right");
  linkParent(raidak, brahmaputra, "right");
  linkParent(jaldhaka, brahmaputra, "right");
  linkParent(teesta, brahmaputra, "right");
  linkParent(kopili, brahmaputra, "left");

  // Godavari system
  const godavari = findEntity(/^godavari river$/i, /godavari/i);
  const pravara = findEntity(/^pravara$/i, /godavari/i);
  const purnaGod = findEntity(/^purna$/i, /godavari/i);
  const manjra = findEntity(/^manjra river$/i, /godavari/i);
  const pranhita = findEntity(/^pranhitha$/i, /godavari/i);
  const wardha = findEntity(/^wardha river$/i, /godavari/i);
  const penganga = findEntity(/^penganga river$/i, /godavari/i);
  const wainganga = findEntity(/^wainganga river$/i, /godavari/i);
  const indravati = findEntity(/^indravati river$/i, /godavari/i);
  const sabari = findEntity(/^kolab \/ sabari$/i, /godavari/i);

  linkParent(pravara, godavari, "right");
  linkParent(purnaGod, godavari, "left");
  linkParent(manjra, godavari, "right");
  linkParent(pranhita, godavari, "left");
  linkParent(wardha, pranhita, "right");
  linkParent(penganga, wardha, "right");
  linkParent(wainganga, pranhita, "left");
  linkParent(indravati, godavari, "left");
  linkParent(sabari, godavari, "left");

  // Krishna system
  const krishna = findEntity(/^krishna river$/i, /krishna/i);
  const koyna = findEntity(/^koyna$/i, /krishna/i);
  const bhima = findEntity(/^bhima river$/i, /krishna/i);
  const ghatprabha = findEntity(/^ghatprabha$/i, /krishna/i);
  const malprabha = findEntity(/^malprabha$/i, /krishna/i);
  const tungabhadra = findEntity(/^tungabhadra river$/i, /krishna/i);
  const musi = findEntity(/^musi$/i, /krishna/i);

  linkParent(koyna, krishna, "right");
  linkParent(bhima, krishna, "left");
  linkParent(ghatprabha, krishna, "right");
  linkParent(malprabha, krishna, "right");
  linkParent(tungabhadra, krishna, "right");
  linkParent(musi, krishna, "left");

  // Cauvery system
  const cauvery = findEntity(/^cauvery river$/i, /cauvery/i);
  const hemavathi = findEntity(/^hemavathi$/i, /cauvery/i);
  const kabini = findEntity(/^kabini or kapila$/i, /cauvery/i);
  const bhavani = findEntity(/^bhavani$/i, /cauvery/i);
  const amaravati = findEntity(/^amaravati$/i, /cauvery/i);

  linkParent(hemavathi, cauvery, "left");
  linkParent(kabini, cauvery, "right");
  linkParent(bhavani, cauvery, "right");
  linkParent(amaravati, cauvery, "right");

  // Mahanadi system
  const mahanadi = findEntity(/^mahanadi river$/i, /mahanadi/i);
  const seonath = findEntity(/^seonath$/i, /mahanadi/i);
  const hasdeo = findEntity(/^hasdeo or heshto$/i, /mahanadi/i);
  const mand = findEntity(/^mand$/i, /mahanadi/i);
  const ib = findEntity(/^ib$/i, /mahanadi/i);
  const ong = findEntity(/^ong$/i, /mahanadi/i);
  const tel = findEntity(/^tel$/i, /mahanadi/i);

  linkParent(seonath, mahanadi, "left");
  linkParent(hasdeo, mahanadi, "left");
  linkParent(mand, mahanadi, "left");
  linkParent(ib, mahanadi, "left");
  linkParent(ong, mahanadi, "right");
  linkParent(tel, mahanadi, "right");

  // Tapi Purna
  const tapi = findEntity(/^tapi river$/i, /tapi/i);
  const purnaTapi = findEntity(/^purna$/i, /tapi/i);
  linkParent(purnaTapi, tapi, "left");

  // Protected root mainstems that must NEVER get accidentally attached as tributaries to anything else
  const protectedRoots = new Set(
    [
      ganga,
      indus,
      brahmaputra,
      godavari,
      krishna,
      cauvery,
      mahanadi,
      findEntity(/^narmada river$/i, /narmada/i),
      tapi,
      findEntity(/^mahi river$/i, /^mahi$/i),
      findEntity(/^sabarmati$/i, /sabarmati/i),
      findEntity(/^luni river$/i, /luni/i),
      ghaggar,
      findEntity(/^subernarekha$/i, /subernarekha/i),
      findEntity(/^periyar river$/i, /tadri to kanyakumari/i),
    ]
      .filter(Boolean)
      .map((e) => e.key)
  );

  // Step 4(b): Infer remaining parentKey via Confluence match or endpoint-to-segment distance <= 0.08 deg
  const byBasinEntities = new Map();
  for (const e of entities) {
    const b = e.basin.toLowerCase();
    if (!byBasinEntities.has(b)) byBasinEntities.set(b, []);
    byBasinEntities.get(b).push(e);
  }

  for (const child of entities) {
    if (child.parentKey || protectedRoots.has(child.key)) continue;
    const basinCands = byBasinEntities.get(child.basin.toLowerCase()) || [];

    // 1. Try Confluence string match within same basin
    if (child.confluenceText) {
      const confLow = child.confluenceText.toLowerCase();
      const confMatch = basinCands.find(
        (p) =>
          p.key !== child.key &&
          p.totalLengthKm > child.totalLengthKm &&
          (p.name.toLowerCase() === confLow ||
            confLow.includes(p.name.toLowerCase().replace(/ river$/i, "")))
      );
      if (confMatch && linkParent(child, confMatch)) continue;
    }

    // 2. Spatial fallback: endpoint-to-segment distance <= 0.08 deg where parent.totalLengthKm > child.totalLengthKm
    let bestParent = null;
    let bestDist = 0.08;
    const [epA, epB] = child._endpoints;
    for (const cand of basinCands) {
      if (cand.key === child.key) continue;
      if (cand.totalLengthKm <= child.totalLengthKm) continue;
      if (bboxGap(child.bbox, cand.bbox) > 0.09) continue;
      const dA = pointToPartsDist(epA, cand._allParts);
      const dB = pointToPartsDist(epB, cand._allParts);
      const d = Math.min(dA, dB);
      if (d <= bestDist && !wouldCreateCycle(child.key, cand.key)) {
        bestDist = d;
        bestParent = cand;
      }
    }
    if (bestParent) {
      linkParent(child, bestParent);
    }
  }

  // Populate childrenKeys & rootKey, and verify 0 cycles via DFS
  for (const e of entities) {
    e.childrenKeys = [];
  }
  for (const e of entities) {
    if (e.parentKey) {
      const p = entityByKey.get(e.parentKey);
      if (p) p.childrenKeys.push(e.key);
    }
  }

  // DFS cycle detection across entire forest
  const visitState = new Map(); // 0=unvisited, 1=visiting, 2=done
  let cyclesDetected = 0;
  function dfsCheck(k) {
    const st = visitState.get(k) || 0;
    if (st === 1) {
      cyclesDetected++;
      return;
    }
    if (st === 2) return;
    visitState.set(k, 1);
    const node = entityByKey.get(k);
    for (const ck of node.childrenKeys) {
      dfsCheck(ck);
    }
    visitState.set(k, 2);
  }
  for (const e of entities) dfsCheck(e.key);
  if (cyclesDetected > 0) {
    throw new Error(`DAG cycle detection failed: ${cyclesDetected} cycles found!`);
  }

  // Compute rootKey for every entity
  for (const e of entities) {
    let cur = e;
    while (cur.parentKey && entityByKey.get(cur.parentKey)) {
      cur = entityByKey.get(cur.parentKey);
    }
    e.rootKey = cur.key;
  }

  // Top-down downstream orientation (roots -> children -> grandchildren...)
  function orientEntityChain(entity) {
    let chain = entity._chain;
    if (chain.length < 2) {
      entity.spine = resampleToRange(chain, 2, 36);
      return;
    }
    const startPt = chain[0];
    const endPt = chain[chain.length - 1];

    // 1. Valid explicit NWIC st_pt / en_pt
    if (entity._stPt && entity._enPt) {
      const dStartToSt = distDeg(startPt, entity._stPt);
      const dStartToEn = distDeg(startPt, entity._enPt);
      if (dStartToEn < dStartToSt) {
        chain = [...chain].reverse();
      }
    } else {
      // 2. Known mouth anchor for mainstems/distributaries
      const anchor = KNOWN_MOUTH_ANCHORS.find(
        (a) =>
          a.name.test(entity.name) &&
          a.basin.test(entity.basin) &&
          (!a.subBasin || a.subBasin.test(entity.subBasin || ""))
      );
      if (anchor) {
        if (distDeg(startPt, anchor.mouth) < distDeg(endPt, anchor.mouth)) {
          chain = [...chain].reverse();
        }
      } else if (entity.parentKey) {
        const parent = entityByKey.get(entity.parentKey);
        const dStartP = pointToPartsDist(startPt, parent._allParts);
        const dEndP = pointToPartsDist(endPt, parent._allParts);
        if (entity._isDistributary) {
          // Distributary flows FROM parent (start closer to parent)
          if (dEndP < dStartP) chain = [...chain].reverse();
        } else {
          // Tributary flows INTO parent (end closer to parent)
          if (dStartP < dEndP) chain = [...chain].reverse();
        }
      } else {
        chain = orientByBasinFlow(chain, entity.basin);
      }
    }

    entity._chain = chain;
    entity.spine = resampleToRange(chain, 20, 36);
    const midIdx = Math.floor(entity.spine.length / 2);
    entity.labelPoint = entity.spine[midIdx];
  }

  // BFS top-down from all root nodes
  const bfsQueue = entities.filter((e) => !e.parentKey);
  const oriented = new Set();
  while (bfsQueue.length) {
    const cur = bfsQueue.shift();
    if (oriented.has(cur.key)) continue;
    oriented.add(cur.key);
    orientEntityChain(cur);
    for (const ck of cur.childrenKeys) {
      const child = entityByKey.get(ck);
      if (child) bfsQueue.push(child);
    }
  }

  // Compute bank ("left" | "right") for inferred tributaries that don't have one yet
  for (const e of entities) {
    if (!e.parentKey || e.bank || e._isDistributary) continue;
    const parent = entityByKey.get(e.parentKey);
    if (!parent || parent.spine.length < 2 || e.spine.length < 2) continue;
    const mouth = e.spine[e.spine.length - 1];
    const approachPt = e.spine[Math.max(0, e.spine.length - 3)];
    const t = projectOntoSpine(mouth, parent.spine);
    const idx = Math.min(parent.spine.length - 2, Math.floor(t * (parent.spine.length - 1)));
    const vx = parent.spine[idx + 1][0] - parent.spine[idx][0];
    const vy = parent.spine[idx + 1][1] - parent.spine[idx][1];
    const ux = approachPt[0] - mouth[0];
    const uy = approachPt[1] - mouth[1];
    const cross = vx * uy - vy * ux;
    if (Math.abs(cross) > 1e-6) {
      e.bank = cross > 0 ? "left" : "right";
    }
  }

  // Fill readable confluenceText fallback when missing
  for (const e of entities) {
    if (!e.confluenceText && e.parentKey) {
      const p = entityByKey.get(e.parentKey);
      if (p) e.confluenceText = e._isDistributary ? `Distributary of ${p.name}` : `Joins ${p.name}`;
    }
  }

  // Re-orient & re-order every segment in majorFeatures downstream (source -> mouth)!
  for (const e of entities) {
    const spine = e.spine;
    if (spine.length < 2) continue;
    for (const fIdx of e.featureIndices) {
      const feat = majorFeatures[fIdx];
      const p = feat.properties;
      const hasValidStEn =
        Number.isFinite(Number(p.st_pt_long)) &&
        Number.isFinite(Number(p.st_pt_lat)) &&
        Number.isFinite(Number(p.en_pt_long)) &&
        Number.isFinite(Number(p.en_pt_lat));

      if (feat.geometry.type === "LineString") {
        const coords = feat.geometry.coordinates;
        if (coords.length >= 2) {
          let reverse = false;
          if (hasValidStEn) {
            const st = [Number(p.st_pt_long), Number(p.st_pt_lat)];
            const en = [Number(p.en_pt_long), Number(p.en_pt_lat)];
            if (distDeg(coords[0], en) < distDeg(coords[0], st)) reverse = true;
          } else {
            const t0 = projectOntoSpine(coords[0], spine);
            const t1 = projectOntoSpine(coords[coords.length - 1], spine);
            if (t0 > t1) reverse = true;
          }
          if (reverse) feat.geometry.coordinates = [...coords].reverse();
        }
      } else if (feat.geometry.type === "MultiLineString") {
        const orientedParts = feat.geometry.coordinates.map((coords) => {
          if (coords.length < 2) return { coords, tAvg: 0 };
          const t0 = projectOntoSpine(coords[0], spine);
          const t1 = projectOntoSpine(coords[coords.length - 1], spine);
          const fixed = t0 > t1 ? [...coords].reverse() : coords;
          return { coords: fixed, tAvg: (t0 + t1) / 2 };
        });
        orientedParts.sort((a, b) => a.tAvg - b.tAvg);
        feat.geometry.coordinates = orientedParts.map((op) => op.coords);
      }
    }
  }

  // Write rivers_major.topo.json (<= 2.2 MB)
  let majorTopo = topology(
    { River_Network: { type: "FeatureCollection", features: majorFeatures } },
    1e5
  );
  let majorJson = JSON.stringify(majorTopo);
  if (Buffer.byteLength(majorJson) > 2.15 * 1024 * 1024) {
    majorTopo = topology(
      { River_Network: { type: "FeatureCollection", features: majorFeatures } },
      1e4
    );
    majorJson = JSON.stringify(majorTopo);
  }
  const majorBytes = Buffer.byteLength(majorJson);
  fs.writeFileSync(path.join(MAPS_DIR, "rivers_major.topo.json"), majorJson);
  console.log(
    `   Wrote rivers_major.topo.json (${majorFeatures.length} features) -> ${(majorBytes / 1024 / 1024).toFixed(3)} MiB / ${(majorBytes / 1e6).toFixed(3)} MB`
  );
  if (majorBytes > 2.2 * 1024 * 1024) {
    throw new Error(`rivers_major.topo.json exceeds 2.2 MB: ${majorBytes} bytes`);
  }

  // Strip internal _ fields and emit hydro_index.json
  const riversDict = {};
  for (const e of entities) {
    const clean = {
      key: e.key,
      name: e.name,
      basin: e.basin,
      subBasin: e.subBasin,
      featureIndices: e.featureIndices,
      bbox: e.bbox,
      totalLengthKm: e.totalLengthKm,
      labelPoint: e.labelPoint,
      originText: e.originText,
      confluenceText: e.confluenceText,
      states: e.states,
      districts: e.districts,
      dtcodes: e.dtcodes,
      parentKey: e.parentKey,
      childrenKeys: e.childrenKeys,
      rootKey: e.rootKey,
      bank: e.bank,
      spine: e.spine,
    };
    riversDict[e.key] = clean;
  }

  const hydroIndex = {
    generatedAt: new Date().toISOString(),
    totalRivers: entities.length,
    totalFeatures: majorFeatures.length,
    cyclesDetected,
    northIndiaAudit,
    rivers: riversDict,
  };

  const hydroJson = JSON.stringify(hydroIndex);
  fs.writeFileSync(path.join(DATA_DIR, "hydro_index.json"), hydroJson);
  console.log(
    `   Wrote hydro_index.json (${entities.length} rivers, 0 cycles) -> ${(Buffer.byteLength(hydroJson) / 1024 / 1024).toFixed(3)} MiB`
  );

  return { hydroIndex, majorBytes, entities };
}

// ---------------------------------------------------------------------------
// Step 5: Transboundary Outside-India River Extensions
// ---------------------------------------------------------------------------

function buildTransboundaryExtensions(hydroIndex) {
  console.log("5. Building public/data/transboundary_extensions.json...");
  const allRivers = Object.values(hydroIndex.rivers);

  function mustFindRiver(nameRe, basinRe = /.*/, subRe = null) {
    const hits = allRivers.filter(
      (r) =>
        nameRe.test(r.name) &&
        basinRe.test(r.basin) &&
        (!subRe || subRe.test(r.subBasin || ""))
    );
    if (!hits.length) throw new Error(`Missing river for transboundary snap: ${nameRe}`);
    hits.sort((a, b) => b.totalLengthKm - a.totalLengthKm);
    return hits[0];
  }

  const indus = mustFindRiver(/^indus river$/i, /indus/i);
  const satluj = mustFindRiver(/^satluj river$/i, /indus/i);
  const chenab = mustFindRiver(/^chenab$/i, /indus/i);
  const jhelum = mustFindRiver(/^jhelum$/i, /indus/i);
  const ravi = mustFindRiver(/^ravi$/i, /indus/i);
  const ghaggar = mustFindRiver(/^ghaggh?ar$/i, /indus/i);
  const ghaghara = mustFindRiver(/^ghaghara river$/i, /ganga/i);
  const sharda = mustFindRiver(/^sharda or kali river$/i, /ganga/i);
  const gandak = mustFindRiver(/^gandak river$/i, /ganga/i);
  const kosi = mustFindRiver(/^kosi river$/i, /ganga/i, /^kosi$/i);
  const gangaPadma = mustFindRiver(/^ganga or padma$/i, /ganga/i);
  const rapti = mustFindRiver(/^rapti river$/i, /ganga/i);
  const mahananda = mustFindRiver(/^mahananda$/i, /ganga/i);
  const dihang = mustFindRiver(/^dihang\/siang/i, /brahmaputra/i);
  const brahmaputra = mustFindRiver(/^brahmaputra river$/i, /brahmaputra/i);
  const teesta = mustFindRiver(/^teesta$/i, /brahmaputra/i);
  const lohit = mustFindRiver(/^lohit\/tellu$/i, /brahmaputra/i);
  const subansiri = mustFindRiver(/^subansiri$/i, /brahmaputra/i);
  const manas = mustFindRiver(/^manas$/i, /brahmaputra/i);

  // Smooth intermediate waypoints via Chaikin corner-cutting (preserving start & end)
  function smoothPath(pts, passes = 2) {
    let cur = pts;
    for (let p = 0; p < passes; p++) {
      if (cur.length < 3) break;
      const next = [cur[0]];
      for (let i = 0; i < cur.length - 1; i++) {
        const a = cur[i];
        const b = cur[i + 1];
        if (i > 0) next.push([0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]]);
        if (i < cur.length - 2) next.push([0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]]);
      }
      next.push(cur[cur.length - 1]);
      cur = next;
    }
    return cur;
  }

  // Snap either last coordinate (upstream_origin) or first coordinate (downstream_mouth)
  // to the nearest endpoint on the river's NWIC spine!
  function snapCoords(river, rawCoords, segmentType) {
    const spine = river.spine;
    const candidates = [spine[0], spine[spine.length - 1]];
    const anchor = segmentType === "upstream_origin" ? rawCoords[rawCoords.length - 1] : rawCoords[0];
    const snapPt =
      distDeg(anchor, candidates[0]) <= distDeg(anchor, candidates[1])
        ? candidates[0]
        : candidates[1];
    const smoothed = smoothPath(rawCoords, 2);
    const coords = smoothed.map((p) => [Number(p[0].toFixed(4)), Number(p[1].toFixed(4))]);
    if (segmentType === "upstream_origin") {
      coords[coords.length - 1] = [Number(snapPt[0].toFixed(4)), Number(snapPt[1].toFixed(4))];
    } else {
      coords[0] = [Number(snapPt[0].toFixed(4)), Number(snapPt[1].toFixed(4))];
    }
    return coords;
  }

  const specs = [
    {
      id: "indus_tibet_upstream",
      river: indus,
      riverName: "Indus (Sindhu)",
      segmentType: "upstream_origin",
      foreignName: "Singi Khamban (Lion's Mouth)",
      region: "Tibet Autonomous Region, China",
      endpointLabel: "Bokhar Chu Glacier near Mt. Kailash (~5,182 m)",
      borderCrossing: "Demchok, Ladakh",
      roughLengthKm: 320,
      roughNotes: "Rises from Bokhar Chu glacier north of Lake Mansarovar and enters Ladakh near Demchok.",
      rawCoords: [
        [81.32, 31.26],
        [80.82, 31.52],
        [80.35, 31.88],
        [79.96, 32.30],
        [79.54, 32.64],
      ],
    },
    {
      id: "indus_pakistan_downstream",
      river: indus,
      riverName: "Indus (Sindhu)",
      segmentType: "downstream_mouth",
      foreignName: "Sindhu / Abasin",
      region: "Pakistan (KP, Punjab, Sindh)",
      endpointLabel: "Indus Delta, Arabian Sea (near Karachi/Keti Bandar)",
      borderCrossing: "Chilas / Diamer Exit",
      roughLengthKm: 1980,
      roughNotes: "Exits Gilgit-Baltistan past Nanga Parbat toward Tarbela, Attock, Mithankot (Panjnad), Sukkur, and the Arabian Sea.",
      rawCoords: [
        [73.77, 35.52],
        [72.88, 35.12],
        [72.65, 34.08],
        [72.24, 33.89],
        [71.56, 32.96],
        [70.91, 31.83],
        [70.48, 28.95],
        [68.86, 27.71],
        [68.37, 25.39],
        [67.45, 24.05],
      ],
    },
    {
      id: "sutlej_tibet_upstream",
      river: satluj,
      riverName: "Sutlej (Satluj)",
      segmentType: "upstream_origin",
      foreignName: "Langchen Khambab (Elephant's Mouth)",
      region: "Tibet Autonomous Region, China",
      endpointLabel: "Lake Rakshastal near Mt. Kailash (~4,572 m)",
      borderCrossing: "Shipki La, Himachal Pradesh",
      roughLengthKm: 340,
      roughNotes: "Originates from Lake Rakshastal, carves the Zanda (Tholing) Canyon across Ngari, and enters India at Shipki La.",
      rawCoords: [
        [81.23, 30.69],
        [80.68, 30.92],
        [80.12, 31.26],
        [79.67, 31.48],
        [79.15, 31.72],
        [78.74, 31.84],
      ],
    },
    {
      id: "sutlej_pakistan_downstream",
      river: satluj,
      riverName: "Sutlej (Satluj)",
      segmentType: "downstream_mouth",
      foreignName: "Sutlej / Panjnad",
      region: "Punjab, Pakistan",
      endpointLabel: "Panjnad Confluence with Chenab & Mithankot Indus",
      borderCrossing: "Sulemanki / Firozpur Exit",
      roughLengthKm: 420,
      roughNotes: "Flows southwest past Bahawalpur to join the Chenab at Uch Sharif (Panjnad) before joining the Indus at Mithankot.",
      rawCoords: [
        [73.97, 30.47],
        [73.32, 30.18],
        [72.52, 29.88],
        [71.68, 29.43],
        [71.03, 29.35],
        [70.48, 28.95],
      ],
    },
    {
      id: "chenab_pakistan_downstream",
      river: chenab,
      riverName: "Chenab",
      segmentType: "downstream_mouth",
      foreignName: "Chenab / Panjnad",
      region: "Punjab, Pakistan",
      endpointLabel: "Panjnad Confluence (Uch Sharif)",
      borderCrossing: "Akhnoor / Marala Exit",
      roughLengthKm: 520,
      roughNotes: "Collects the Jhelum at Trimmu and the Ravi near Ahmadpur Sial before joining the Sutlej at Panjnad.",
      rawCoords: [
        [74.52, 32.76],
        [74.08, 32.51],
        [73.24, 31.84],
        [72.15, 31.14],
        [71.83, 30.62],
        [71.36, 30.12],
        [71.03, 29.35],
      ],
    },
    {
      id: "jhelum_pakistan_downstream",
      river: jhelum,
      riverName: "Jhelum",
      segmentType: "downstream_mouth",
      foreignName: "Jhelum",
      region: "Azad Kashmir & Punjab, Pakistan",
      endpointLabel: "Trimmu Confluence with Chenab",
      borderCrossing: "Uri / Chakothi Exit",
      roughLengthKm: 430,
      roughNotes: "Exits Uri gorge toward Muzaffarabad, Mangla Reservoir, and joins the Chenab at Trimmu.",
      rawCoords: [
        [73.44, 34.34],
        [73.47, 34.20],
        [73.65, 33.14],
        [73.12, 32.63],
        [72.62, 32.06],
        [72.15, 31.14],
      ],
    },
    {
      id: "ravi_pakistan_downstream",
      river: ravi,
      riverName: "Ravi",
      segmentType: "downstream_mouth",
      foreignName: "Ravi",
      region: "Punjab, Pakistan",
      endpointLabel: "Confluence with Chenab near Ahmadpur Sial",
      borderCrossing: "Dera Baba Nanak / Amritsar Exit",
      roughLengthKm: 410,
      roughNotes: "Flows past Lahore, Balloki, and Sidhnai before joining the Chenab upstream of Multan.",
      rawCoords: [
        [74.75, 31.94],
        [74.31, 31.60],
        [73.86, 31.22],
        [72.88, 30.76],
        [72.16, 30.58],
        [71.83, 30.62],
      ],
    },
    {
      id: "ghaghara_tibet_nepal_upstream",
      river: ghaghara,
      riverName: "Ghaghara",
      segmentType: "upstream_origin",
      foreignName: "Karnali (Mapchachungo)",
      region: "Tibet (China) & Western Nepal",
      endpointLabel: "Mapchachungo Glacier near Mansarovar",
      borderCrossing: "Chisapani / Katerniaghat (UP)",
      roughLengthKm: 510,
      roughNotes: "Rises at Mapchachungo glacier in Tibet, cuts through western Nepal as the Karnali, and enters UP near Chisapani.",
      rawCoords: [
        [81.00, 30.52],
        [81.28, 30.15],
        [81.65, 29.75],
        [81.60, 29.15],
        [81.28, 28.65],
        [81.03, 28.42],
      ],
    },
    {
      id: "kosi_tibet_nepal_upstream",
      river: kosi,
      riverName: "Kosi",
      segmentType: "upstream_origin",
      foreignName: "Arun / Saptakoshi",
      region: "Tibet (China) & Eastern Nepal",
      endpointLabel: "Arun Headwaters North of Mt. Everest (Tibet)",
      borderCrossing: "Chatara / Bhimnagar (Bihar)",
      roughLengthKm: 460,
      roughNotes: "Arun headstream rises north of Everest in Tibet, traverses the Everest-Makalu gorge into Tribeni (Saptakoshi), and enters Bihar.",
      rawCoords: [
        [87.15, 28.45],
        [87.35, 27.95],
        [87.32, 27.42],
        [87.16, 26.92],
        [87.05, 26.75],
        [86.97, 26.59],
      ],
    },
    {
      id: "gandak_nepal_upstream",
      river: gandak,
      riverName: "Gandak",
      segmentType: "upstream_origin",
      foreignName: "Kali Gandaki / Narayani",
      region: "Mustang / Central Nepal",
      endpointLabel: "Mustang Headwaters (Kali Gandaki Gorge)",
      borderCrossing: "Triveni / Valmikinagar (Bihar)",
      roughLengthKm: 360,
      roughNotes: "Rises near the Nepal-Tibet border in Mustang, flows between Dhaulagiri and Annapurna, and enters Bihar at Valmikinagar.",
      rawCoords: [
        [83.95, 29.25],
        [83.75, 28.75],
        [83.62, 28.25],
        [83.92, 27.85],
        [84.42, 27.70],
        [83.97, 27.18],
      ],
    },
    {
      id: "sharda_kalapani_upstream",
      river: sharda,
      riverName: "Sharda (Kali)",
      segmentType: "upstream_origin",
      foreignName: "Mahakali",
      region: "Uttarakhand–Nepal Border (Kalapani–Lipulekh)",
      endpointLabel: "Kalapani Springs near Lipulekh Pass",
      borderCrossing: "Kalapani–Tanakpur Border Stretch",
      roughLengthKm: 65,
      roughNotes: "Rises at Kalapani near Lipulekh along the Indo-Nepal Himalayan border before joining the Ghaghara in Uttar Pradesh.",
      rawCoords: [
        [80.93, 30.22],
        [80.90, 30.18],
        [80.87, 30.13],
      ],
    },
    {
      id: "ganga_padma_bangladesh_downstream",
      river: gangaPadma,
      riverName: "Ganga (Padma)",
      segmentType: "downstream_mouth",
      foreignName: "Padma",
      region: "Bangladesh",
      endpointLabel: "Meghna Estuary, Bay of Bengal",
      borderCrossing: "Jalangi / Rajshahi Exit",
      roughLengthKm: 340,
      roughNotes: "Enters Bangladesh as the Padma, joins the Jamuna (Brahmaputra) at Goalundo and the Meghna at Chandpur before entering the Bay of Bengal.",
      rawCoords: [
        [88.94, 24.14],
        [89.42, 23.95],
        [89.79, 23.82],
        [90.28, 23.48],
        [90.64, 23.22],
        [90.65, 22.35],
      ],
    },
    {
      id: "brahmaputra_tibet_upstream",
      river: dihang,
      riverName: "Brahmaputra (Siang / Yarlung Tsangpo)",
      segmentType: "upstream_origin",
      foreignName: "Yarlung Tsangpo",
      region: "Tibet Autonomous Region, China",
      endpointLabel: "Angsi Glacier near Mansarovar (~5,210 m)",
      borderCrossing: "Gelling, Arunachal Pradesh",
      roughLengthKm: 1680,
      roughNotes: "Flows 1,600+ km eastward across southern Tibet past Shigatse & Lhasa, loops around Namcha Barwa (world's deepest canyon), and enters India at Gelling.",
      rawCoords: [
        [82.10, 30.25],
        [84.25, 29.72],
        [86.80, 29.36],
        [88.88, 29.31],
        [90.85, 29.35],
        [92.80, 29.15],
        [94.35, 29.38],
        [95.05, 29.75],
        [95.18, 29.42],
        [95.02, 29.13],
      ],
    },
    {
      id: "brahmaputra_bangladesh_downstream",
      river: brahmaputra,
      riverName: "Brahmaputra (Jamuna)",
      segmentType: "downstream_mouth",
      foreignName: "Jamuna",
      region: "Bangladesh",
      endpointLabel: "Goalundo Padma Confluence & Meghna Bay of Bengal",
      borderCrossing: "Dhubri, Assam Exit",
      roughLengthKm: 390,
      roughNotes: "Turns south at Dhubri into Bangladesh as the Jamuna, joins the Padma at Goalundo and discharges through the Meghna Estuary.",
      rawCoords: [
        [89.85, 25.72],
        [89.71, 25.32],
        [89.77, 24.65],
        [89.79, 23.82],
        [90.28, 23.48],
        [90.64, 23.22],
        [90.65, 22.35],
      ],
    },
    {
      id: "teesta_bangladesh_downstream",
      river: teesta,
      riverName: "Teesta",
      segmentType: "downstream_mouth",
      foreignName: "Teesta",
      region: "Rangpur Division, Bangladesh",
      endpointLabel: "Jamuna (Brahmaputra) Confluence near Chilmari",
      borderCrossing: "Mekhliganj / Haldibari Exit (WB)",
      roughLengthKm: 120,
      roughNotes: "Exits northern West Bengal into Rangpur and joins the Jamuna (Brahmaputra) south of Kurigram.",
      rawCoords: [
        [88.98, 26.26],
        [89.24, 25.92],
        [89.56, 25.66],
        [89.71, 25.52],
      ],
    },
    {
      id: "lohit_tibet_upstream",
      river: lohit,
      riverName: "Lohit",
      segmentType: "upstream_origin",
      foreignName: "Zayü Chu (Zayu Qu)",
      region: "Eastern Tibet Autonomous Region, China",
      endpointLabel: "Kangri Garpo Range, Zayü Valley",
      borderCrossing: "Kibithu, Arunachal Pradesh",
      roughLengthKm: 185,
      roughNotes: "Rises in eastern Tibet's Zayü range and crosses into Arunachal Pradesh at Kibithu.",
      rawCoords: [
        [97.25, 29.35],
        [97.18, 28.88],
        [97.08, 28.50],
        [97.04, 28.23],
      ],
    },
    {
      id: "subansiri_tibet_upstream",
      river: subansiri,
      riverName: "Subansiri",
      segmentType: "upstream_origin",
      foreignName: "Chayul Chu / Nyê Qu",
      region: "Southern Tibet Autonomous Region, China",
      endpointLabel: "Tibetan Plateau (Lhünzê / Chayul Valley)",
      borderCrossing: "Upper Subansiri, Arunachal Pradesh",
      roughLengthKm: 160,
      roughNotes: "Originates on the Tibetan plateau and cuts south through the Eastern Himalayas into Arunachal Pradesh.",
      rawCoords: [
        [92.45, 28.72],
        [92.82, 28.60],
        [93.19, 28.44],
      ],
    },
    {
      id: "manas_bhutan_upstream",
      river: manas,
      riverName: "Manas",
      segmentType: "upstream_origin",
      foreignName: "Drangme Chhu / Mangde Chhu",
      region: "Eastern & Central Bhutan",
      endpointLabel: "Eastern Bhutan Himalayan Valleys",
      borderCrossing: "Royal Manas / Panbang (Assam)",
      roughLengthKm: 240,
      roughNotes: "Bhutan's largest river system (Drangme, Mangde & Bumthang Chhu), entering Assam through Manas National Park.",
      rawCoords: [
        [91.45, 27.55],
        [91.18, 27.20],
        [90.96, 26.78],
      ],
    },
    {
      id: "ghaggar_hakra_paleochannel",
      river: ghaggar,
      riverName: "Ghaggar–Hakra",
      segmentType: "downstream_mouth",
      foreignName: "Hakra / Wahinda Paleochannel",
      region: "Cholistan Desert, Punjab, Pakistan",
      endpointLabel: "Cholistan Paleochannel near Derawar Fort",
      borderCrossing: "Anupgarh / Fort Abbas Border",
      roughLengthKm: 360,
      roughNotes: "Seasonal/paleo-channel continuation of the Ghaggar into the Cholistan Desert as the Hakra–Wahinda course.",
      rawCoords: [
        [74.64, 29.53],
        [73.55, 29.22],
        [72.65, 29.05],
        [71.85, 28.88],
        [71.30, 28.75],
      ],
    },
    {
      id: "rapti_nepal_upstream",
      river: rapti,
      riverName: "West Rapti",
      segmentType: "upstream_origin",
      foreignName: "West Rapti (Paschimi Rapti)",
      region: "Mid-Western Nepal (Rukum–Banke)",
      endpointLabel: "Mahabharat & Siwalik Headwaters, Rukum",
      borderCrossing: "Nepalgunj / Rupaidiha Border (UP)",
      roughLengthKm: 255,
      roughNotes: "Rises in mid-western Nepal near Rukum, drains Dang-Deukhuri and Banke valleys, and enters UP near Shravasti.",
      rawCoords: [
        [82.82, 28.48],
        [82.65, 28.12],
        [82.35, 27.95],
        [82.05, 27.93],
        [81.80, 27.91],
      ],
    },
    {
      id: "mahananda_bangladesh_downstream",
      river: mahananda,
      riverName: "Mahananda",
      segmentType: "downstream_mouth",
      foreignName: "Mahananda",
      region: "Chapai Nawabganj, Bangladesh",
      endpointLabel: "Padma (Ganga) Confluence at Godagari",
      borderCrossing: "Malda / Chapai Nawabganj Exit (WB)",
      roughLengthKm: 65,
      roughNotes: "Exits Malda district in West Bengal through Chapai Nawabganj before joining the Padma at Godagari.",
      rawCoords: [
        [88.26, 24.87],
        [88.28, 24.68],
        [88.31, 24.48],
        [88.33, 24.46],
      ],
    },
  ];

  const extensions = specs.map((sp) => ({
    id: sp.id,
    riverKey: sp.river.key,
    rootRiverKey: sp.river.rootKey,
    riverName: sp.riverName,
    segmentType: sp.segmentType,
    foreignName: sp.foreignName,
    region: sp.region,
    endpointLabel: sp.endpointLabel,
    borderCrossing: sp.borderCrossing,
    roughLengthKm: sp.roughLengthKm,
    roughNotes: sp.roughNotes,
    coords: snapCoords(sp.river, sp.rawCoords, sp.segmentType),
  }));

  const outPath = path.join(DATA_DIR, "transboundary_extensions.json");
  const json = JSON.stringify(extensions, null, 2);
  fs.writeFileSync(outPath, json);
  console.log(
    `   Wrote ${extensions.length} transboundary extensions -> ${(Buffer.byteLength(json) / 1024).toFixed(1)} KB`
  );
  return extensions;
}

// ---------------------------------------------------------------------------
// Step 6: Complete 103 Ramsar Sites Supplement (ramsar_extra.json)
// ---------------------------------------------------------------------------

export function normalizeRamsarName(name) {
  const s = String(name || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
  // Surinsar-Mansar Lakes appears as two features in Bharatmaps ramsar.topo.json
  if (s.includes("surinsar") && s.includes("mansar")) return "surinsar-mansar lakes";
  return s;
}

function buildRamsarExtra() {
  console.log("6. Building public/data/ramsar_extra.json...");
  const ramsarTopo = JSON.parse(fs.readFileSync(path.join(MAPS_DIR, "ramsar.topo.json"), "utf8"));
  const objKey = Object.keys(ramsarTopo.objects)[0];
  const existingGeoms = ramsarTopo.objects[objKey].geometries;
  const existingNormalized = new Set(existingGeoms.map((g) => normalizeRamsarName(g.properties.name)));

  // All 23 official Indian Ramsar sites designated after the 80 sites in Bharatmaps ramsar.topo.json:
  // #81-94 (2024-Oct 2025, coordinates/area verified from RSIS) + #95-103 (Dec 2025-Oct 2026 PIB list)
  const verifiedAdditions = [
    {
      indiaNo: 81,
      siteNo: 2545,
      name: "Nagi Bird Sanctuary",
      district: "Jamui",
      state: "Bihar",
      lon: 86.408,
      lat: 24.817,
      areaHa: 206,
      announced: "2024-06-05",
    },
    {
      indiaNo: 82,
      siteNo: 2546,
      name: "Nakti Bird Sanctuary",
      district: "Jamui",
      state: "Bihar",
      lon: 86.447,
      lat: 24.847,
      areaHa: 333,
      announced: "2024-06-05",
    },
    {
      indiaNo: 83,
      siteNo: 2547,
      name: "Tawa Reservoir",
      district: "Narmadapuram",
      state: "Madhya Pradesh",
      lon: 78.0,
      lat: 22.513,
      areaHa: 20050,
      announced: "2024-08-14",
    },
    {
      indiaNo: 84,
      siteNo: 2548,
      name: "Kazhuveli Bird Sanctuary",
      district: "Villupuram",
      state: "Tamil Nadu",
      lon: 79.861,
      lat: 12.11,
      areaHa: 5152,
      announced: "2024-08-14",
    },
    {
      indiaNo: 85,
      siteNo: 2549,
      name: "Nanjarayan Bird Sanctuary",
      district: "Tiruppur",
      state: "Tamil Nadu",
      lon: 77.386,
      lat: 11.134,
      areaHa: 126,
      announced: "2024-08-14",
    },
    {
      indiaNo: 86,
      siteNo: 2559,
      name: "Udhwa Lake Bird Sanctuary",
      district: "Sahibganj",
      state: "Jharkhand",
      lon: 87.81,
      lat: 24.995,
      areaHa: 936,
      announced: "2025-01-30",
    },
    {
      indiaNo: 87,
      siteNo: 2560,
      name: "Khecheopalri Wetland",
      district: "Gyalshing",
      state: "Sikkim",
      lon: 88.184,
      lat: 27.352,
      areaHa: 172,
      announced: "2025-01-30",
    },
    {
      indiaNo: 88,
      siteNo: 2561,
      name: "Sakkarakottai Bird Sanctuary",
      district: "Ramanathapuram",
      state: "Tamil Nadu",
      lon: 78.823,
      lat: 9.339,
      areaHa: 230,
      announced: "2025-01-30",
    },
    {
      indiaNo: 89,
      siteNo: 2562,
      name: "Therthangal Bird Sanctuary",
      district: "Ramanathapuram",
      state: "Tamil Nadu",
      lon: 78.771,
      lat: 9.459,
      areaHa: 29,
      announced: "2025-01-30",
    },
    {
      indiaNo: 90,
      siteNo: 2567,
      name: "Menar Wetland Complex",
      district: "Udaipur",
      state: "Rajasthan",
      lon: 74.098,
      lat: 24.598,
      areaHa: 463,
      announced: "2025-06-04",
    },
    {
      indiaNo: 91,
      siteNo: 2568,
      name: "Khichan Wetland",
      district: "Phalodi",
      state: "Rajasthan",
      lon: 72.417,
      lat: 27.141,
      areaHa: 54,
      announced: "2025-06-04",
    },
    {
      indiaNo: 92,
      siteNo: 2576,
      name: "Gokul Jalashay",
      district: "Buxar",
      state: "Bihar",
      lon: 84.291,
      lat: 25.626,
      areaHa: 448,
      announced: "2025-09-26",
    },
    {
      indiaNo: 93,
      siteNo: 2577,
      name: "Udaipur Jheel",
      district: "West Champaran",
      state: "Bihar",
      lon: 84.437,
      lat: 26.797,
      areaHa: 319,
      announced: "2025-09-26",
    },
    {
      indiaNo: 94,
      siteNo: 2579,
      name: "Gogabeel Lake",
      district: "Katihar",
      state: "Bihar",
      lon: 87.693,
      lat: 25.374,
      areaHa: 87,
      announced: "2025-10-30",
    },
    {
      indiaNo: 95,
      siteNo: 2581,
      name: "Siliserh Lake",
      district: "Alwar",
      state: "Rajasthan",
      lon: 76.535,
      lat: 27.523,
      areaHa: 700,
      announced: "2025-12-12",
    },
    {
      indiaNo: 96,
      siteNo: 2583,
      name: "Kopra Jalashay",
      district: "Bilaspur",
      state: "Chhattisgarh",
      lon: 82.067,
      lat: 22.075,
      areaHa: 150,
      announced: "2025-12-12",
    },
    {
      indiaNo: 97,
      siteNo: 2588,
      name: "Chhari-Dhand",
      district: "Kutch",
      state: "Gujarat",
      lon: 69.315,
      lat: 23.596,
      areaHa: 22700,
      announced: "2026-01-30",
    },
    {
      indiaNo: 98,
      siteNo: 2589,
      name: "Patna Bird Sanctuary",
      district: "Etah",
      state: "Uttar Pradesh",
      lon: 78.753,
      lat: 27.547,
      areaHa: 109,
      announced: "2026-01-30",
    },
    {
      indiaNo: 99,
      siteNo: 2594,
      name: "Shekha Jheel Bird Sanctuary",
      district: "Aligarh",
      state: "Uttar Pradesh",
      lon: 78.204,
      lat: 27.855,
      areaHa: 25,
      announced: "2026-04-21",
    },
    {
      indiaNo: 100,
      siteNo: 2595,
      name: "Jai Prakash Narayan Bird Sanctuary (Surha Tal)",
      district: "Ballia",
      state: "Uttar Pradesh",
      lon: 84.19,
      lat: 25.84,
      areaHa: 3432,
      announced: "2026-06-05",
    },
    {
      indiaNo: 101,
      siteNo: 2597,
      name: "Glaw Lake",
      district: "Lohit",
      state: "Arunachal Pradesh",
      lon: 96.44,
      lat: 27.69,
      areaHa: 800,
      announced: "2026-08-03",
    },
    {
      indiaNo: 102,
      siteNo: 2602,
      name: "Sukhna Wetland",
      district: "Chandigarh",
      state: "Chandigarh",
      lon: 76.818,
      lat: 30.742,
      areaHa: 300,
      announced: "2026-10-15",
    },
    {
      indiaNo: 103,
      siteNo: 2603,
      name: "Sauj Jheel",
      district: "Mainpuri",
      state: "Uttar Pradesh",
      lon: 79.13,
      lat: 27.04,
      areaHa: 280,
      announced: "2026-10-15",
    },
  ];

  const extra = verifiedAdditions.filter(
    (s) => !existingNormalized.has(normalizeRamsarName(s.name))
  );

  const combinedUnique = new Set([
    ...existingNormalized,
    ...extra.map((s) => normalizeRamsarName(s.name)),
  ]);

  const outPath = path.join(DATA_DIR, "ramsar_extra.json");
  const json = JSON.stringify(extra, null, 2);
  fs.writeFileSync(outPath, json);
  console.log(
    `   Existing unique Ramsar sites in ramsar.topo.json: ${existingNormalized.size}, extra added: ${extra.length}, combined total: ${combinedUnique.size}`
  );
  return { existing: existingNormalized.size, added: extra.length, combined: combinedUnique.size };
}

// ---------------------------------------------------------------------------
// Step 7: Zoom-Tiered Indian Cities Dataset (cities.json)
// ---------------------------------------------------------------------------

function buildCities() {
  console.log("7. Building public/data/cities.json...");
  // Tier 1 (~42): National capital, all state/UT capitals & Tier-1 metros
  // Tier 2 (~190): Riverfront cities, sacred towns & key district HQs across all states
  const CITIES = [
    // Tier 1: Metros & All State/UT Capitals
    ["Delhi", "Delhi", 77.209, 28.6139, 1, "Yamuna"],
    ["Mumbai", "Maharashtra", 72.8777, 19.076, 1, "Mithi"],
    ["Kolkata", "West Bengal", 88.3639, 22.5726, 1, "Hooghly"],
    ["Chennai", "Tamil Nadu", 80.2707, 13.0827, 1, "Cooum / Adyar"],
    ["Bengaluru", "Karnataka", 77.5946, 12.9716, 1, "Vrishabhavathi"],
    ["Hyderabad", "Telangana", 78.4867, 17.385, 1, "Musi"],
    ["Ahmedabad", "Gujarat", 72.5714, 23.0225, 1, "Sabarmati"],
    ["Pune", "Maharashtra", 73.8567, 18.5204, 1, "Mula-Mutha"],
    ["Jaipur", "Rajasthan", 75.7873, 26.9124, 1, "Amanishah"],
    ["Lucknow", "Uttar Pradesh", 80.9462, 26.8467, 1, "Gomti"],
    ["Patna", "Bihar", 85.1376, 25.5941, 1, "Ganga"],
    ["Bhopal", "Madhya Pradesh", 77.4126, 23.2599, 1, "Betwa Basin"],
    ["Indore", "Madhya Pradesh", 75.8577, 22.7196, 1, "Khan / Saraswati"],
    ["Nagpur", "Maharashtra", 79.0882, 21.1458, 1, "Nag"],
    ["Chandigarh", "Chandigarh", 76.7794, 30.7333, 1, "Ghaggar Basin"],
    ["Srinagar", "Jammu & Kashmir", 74.7973, 34.0837, 1, "Jhelum"],
    ["Jammu", "Jammu & Kashmir", 74.857, 32.7266, 1, "Tawi"],
    ["Leh", "Ladakh", 77.5771, 34.1526, 1, "Indus"],
    ["Shimla", "Himachal Pradesh", 77.1734, 31.1048, 1, "Sutlej Basin"],
    ["Dehradun", "Uttarakhand", 78.0322, 30.3165, 1, "Asan / Song"],
    ["Gandhinagar", "Gujarat", 72.6369, 23.2156, 1, "Sabarmati"],
    ["Raipur", "Chhattisgarh", 81.6296, 21.2514, 1, "Kharun / Mahanadi"],
    ["Ranchi", "Jharkhand", 85.3096, 23.3441, 1, "Subernarekha"],
    ["Bhubaneswar", "Odisha", 85.8245, 20.2961, 1, "Kuakhai / Mahanadi"],
    ["Thiruvananthapuram", "Kerala", 76.9366, 8.5241, 1, "Karamana"],
    ["Panaji", "Goa", 73.8278, 15.4909, 1, "Mandovi"],
    ["Amaravati", "Andhra Pradesh", 80.515, 16.5131, 1, "Krishna"],
    ["Visakhapatnam", "Andhra Pradesh", 83.2185, 17.6868, 1, "Gosthani Basin"],
    ["Puducherry", "Puducherry", 79.8083, 11.9416, 1, "Gingee / Ponnaiyar"],
    ["Guwahati", "Assam", 91.7362, 26.1445, 1, "Brahmaputra"],
    ["Dispur", "Assam", 91.7898, 26.1433, 1, "Brahmaputra"],
    ["Itanagar", "Arunachal Pradesh", 93.6053, 27.0844, 1, "Dikrong"],
    ["Shillong", "Meghalaya", 91.8933, 25.5788, 1, "Umiam"],
    ["Kohima", "Nagaland", 94.1086, 25.6751, 1, "Dzukou / Dhansiri"],
    ["Imphal", "Manipur", 93.9368, 24.817, 1, "Imphal / Manipur"],
    ["Aizawl", "Mizoram", 92.7176, 23.7271, 1, "Tlawng"],
    ["Agartala", "Tripura", 91.2868, 23.8315, 1, "Haora"],
    ["Gangtok", "Sikkim", 88.6138, 27.3314, 1, "Teesta"],
    ["Silvassa", "Dadra & Nagar Haveli and Daman & Diu", 73.0169, 20.2763, 1, "Daman Ganga"],
    ["Daman", "Dadra & Nagar Haveli and Daman & Diu", 72.8328, 20.3974, 1, "Daman Ganga"],
    ["Port Blair", "Andaman & Nicobar Islands", 92.7265, 11.6234, 1, "Coastal"],
    ["Kavaratti", "Lakshadweep", 72.6369, 10.5669, 1, "Atoll"],

    // Tier 2: Riverfront cities, sacred towns & key district HQs
    // Uttarakhand & Ganga Headwaters
    ["Haridwar", "Uttarakhand", 78.1642, 29.9457, 2, "Ganga"],
    ["Rishikesh", "Uttarakhand", 78.2676, 30.0869, 2, "Ganga"],
    ["Devprayag", "Uttarakhand", 78.5989, 30.1463, 2, "Bhagirathi–Alaknanda"],
    ["Rudraprayag", "Uttarakhand", 78.9811, 30.2844, 2, "Alaknanda–Mandakini"],
    ["Karnaprayag", "Uttarakhand", 79.2189, 30.2586, 2, "Alaknanda–Pindar"],
    ["Joshimath", "Uttarakhand", 79.566, 30.5506, 2, "Alaknanda–Dhauliganga"],
    ["Badrinath", "Uttarakhand", 79.4912, 30.7433, 2, "Alaknanda"],
    ["Uttarkashi", "Uttarakhand", 78.4354, 30.7268, 2, "Bhagirathi"],
    ["Gangotri", "Uttarakhand", 78.9398, 30.9947, 2, "Bhagirathi"],
    ["Tehri", "Uttarakhand", 78.4803, 30.3753, 2, "Bhagirathi"],
    ["Roorkee", "Uttarakhand", 77.888, 29.8543, 2, "Solani"],
    ["Haldwani", "Uttarakhand", 79.5129, 29.2183, 2, "Gaula"],
    ["Nainital", "Uttarakhand", 79.4636, 29.3919, 2, "Kosi / Gaula Basin"],
    ["Tanakpur", "Uttarakhand", 80.1112, 29.0722, 2, "Sharda (Kali)"],
    ["Pithoragarh", "Uttarakhand", 80.2182, 29.5829, 2, "Ramganga East / Kali"],

    // Jammu & Kashmir, Ladakh, Himachal Pradesh
    ["Kargil", "Ladakh", 76.1349, 34.5539, 2, "Suru"],
    ["Padum", "Ladakh", 76.8758, 33.4659, 2, "Zanskar"],
    ["Anantnag", "Jammu & Kashmir", 75.1541, 33.7311, 2, "Jhelum"],
    ["Baramulla", "Jammu & Kashmir", 74.3436, 34.209, 2, "Jhelum"],
    ["Udhampur", "Jammu & Kashmir", 75.1416, 32.916, 2, "Tawi"],
    ["Akhnoor", "Jammu & Kashmir", 74.7358, 32.897, 2, "Chenab"],
    ["Kishtwar", "Jammu & Kashmir", 75.7667, 33.3133, 2, "Chenab"],
    ["Manali", "Himachal Pradesh", 77.1892, 32.2432, 2, "Beas"],
    ["Kullu", "Himachal Pradesh", 77.1095, 31.9592, 2, "Beas"],
    ["Mandi", "Himachal Pradesh", 76.9318, 31.7087, 2, "Beas"],
    ["Dharamshala", "Himachal Pradesh", 76.3234, 32.219, 2, "Beas Basin"],
    ["Chamba", "Himachal Pradesh", 76.1258, 32.5534, 2, "Ravi"],
    ["Bilaspur (HP)", "Himachal Pradesh", 76.7626, 31.3401, 2, "Sutlej"],
    ["Rampur Bushahr", "Himachal Pradesh", 77.6302, 31.4494, 2, "Sutlej"],
    ["Paonta Sahib", "Himachal Pradesh", 77.6197, 30.4384, 2, "Yamuna"],

    // Punjab, Haryana, Delhi
    ["Amritsar", "Punjab", 74.8723, 31.634, 2, "Ravi–Beas Doab"],
    ["Ludhiana", "Punjab", 75.8573, 30.901, 2, "Sutlej"],
    ["Jalandhar", "Punjab", 75.5762, 31.326, 2, "Beas–Sutlej Doab"],
    ["Patiala", "Punjab", 76.3869, 30.3398, 2, "Ghaggar Basin"],
    ["Pathankot", "Punjab", 75.6421, 32.2643, 2, "Ravi / Chakki"],
    ["Firozpur", "Punjab", 74.6131, 30.9257, 2, "Sutlej"],
    ["Rupnagar", "Punjab", 76.5267, 30.9664, 2, "Sutlej"],
    ["Bathinda", "Punjab", 74.9455, 30.211, 2, "Ghaggar–Sutlej Basin"],
    ["Kurukshetra", "Haryana", 76.8783, 29.9695, 2, "Saraswati / Markanda"],
    ["Panipat", "Haryana", 76.9635, 29.3909, 2, "Yamuna"],
    ["Rohtak", "Haryana", 76.6066, 28.8955, 2, "Indus–Ganga Divide"],
    ["Hisar", "Haryana", 75.7217, 29.1492, 2, "Ghaggar–Drishadvati"],
    ["Sirsa", "Haryana", 75.0255, 29.5321, 2, "Ghaggar"],
    ["Gohana", "Haryana", 76.7016, 29.1387, 2, "Yamuna–Ghaggar Doab"],
    ["Karnal", "Haryana", 76.9905, 29.6857, 2, "Yamuna"],
    ["Ambala", "Haryana", 76.7767, 30.3782, 2, "Tangri / Ghaggar"],
    ["Panchkula", "Haryana", 76.8537, 30.6942, 2, "Ghaggar"],
    ["Sonipat", "Haryana", 77.0151, 28.9931, 2, "Yamuna"],
    ["Gurugram", "Haryana", 77.0266, 28.4595, 2, "Sahibi"],
    ["Faridabad", "Haryana", 77.3178, 28.4089, 2, "Yamuna"],

    // Uttar Pradesh
    ["Varanasi", "Uttar Pradesh", 82.9739, 25.3176, 2, "Ganga"],
    ["Prayagraj", "Uttar Pradesh", 81.8463, 25.4358, 2, "Ganga–Yamuna Sangam"],
    ["Ayodhya", "Uttar Pradesh", 82.1998, 26.7922, 2, "Saryu (Ghaghara)"],
    ["Mathura", "Uttar Pradesh", 77.6737, 27.4924, 2, "Yamuna"],
    ["Agra", "Uttar Pradesh", 78.0081, 27.1767, 2, "Yamuna"],
    ["Kanpur", "Uttar Pradesh", 80.3319, 26.4499, 2, "Ganga"],
    ["Meerut", "Uttar Pradesh", 77.7064, 28.9845, 2, "Kali / Hindon"],
    ["Ghaziabad", "Uttar Pradesh", 77.4538, 28.6692, 2, "Hindon"],
    ["Noida", "Uttar Pradesh", 77.391, 28.5355, 2, "Yamuna / Hindon"],
    ["Saharanpur", "Uttar Pradesh", 77.546, 29.968, 2, "Hindon / Yamuna"],
    ["Moradabad", "Uttar Pradesh", 78.7733, 28.8386, 2, "Ramganga"],
    ["Bareilly", "Uttar Pradesh", 79.4304, 28.367, 2, "Ramganga"],
    ["Aligarh", "Uttar Pradesh", 78.088, 27.8974, 2, "Ganga–Yamuna Doab"],
    ["Etawah", "Uttar Pradesh", 79.0193, 26.7855, 2, "Yamuna / Chambal"],
    ["Jhansi", "Uttar Pradesh", 78.5685, 25.4484, 2, "Betwa"],
    ["Banda", "Uttar Pradesh", 80.338, 25.4755, 2, "Ken"],
    ["Chitrakoot", "Uttar Pradesh", 80.892, 25.207, 2, "Mandakini (Ganga)"],
    ["Mirzapur", "Uttar Pradesh", 82.5644, 25.1337, 2, "Ganga"],
    ["Ballia", "Uttar Pradesh", 84.1487, 25.758, 2, "Ganga–Ghaghara"],
    ["Gorakhpur", "Uttar Pradesh", 83.3732, 26.7606, 2, "Rapti"],
    ["Jaunpur", "Uttar Pradesh", 82.6837, 25.7464, 2, "Gomti"],
    ["Sultanpur", "Uttar Pradesh", 82.0727, 26.2648, 2, "Gomti"],
    ["Bahraich", "Uttar Pradesh", 81.5944, 27.5742, 2, "Ghaghara / Sarju"],
    ["Farrukhabad", "Uttar Pradesh", 79.5804, 27.3906, 2, "Ganga–Ramganga"],
    ["Bijnor", "Uttar Pradesh", 78.1367, 29.3724, 2, "Ganga"],

    // Rajasthan
    ["Kota", "Rajasthan", 75.8648, 25.2138, 2, "Chambal"],
    ["Ajmer", "Rajasthan", 74.6399, 26.4499, 2, "Luni / Banas"],
    ["Jodhpur", "Rajasthan", 73.0243, 26.2389, 2, "Luni Basin"],
    ["Bikaner", "Rajasthan", 73.3119, 28.0229, 2, "Thar Inland"],
    ["Udaipur", "Rajasthan", 73.7125, 24.5854, 2, "Berach (Banas)"],
    ["Jaisalmer", "Rajasthan", 70.9083, 26.9157, 2, "Kakni / Thar"],
    ["Alwar", "Rajasthan", 76.6346, 27.553, 2, "Ruparel / Sabi"],
    ["Bharatpur", "Rajasthan", 77.49, 27.2152, 2, "Banganga / Gambhir"],
    ["Dholpur", "Rajasthan", 77.8908, 26.7025, 2, "Chambal"],
    ["Sawai Madhopur", "Rajasthan", 76.366, 26.0218, 2, "Banas–Chambal"],
    ["Chittorgarh", "Rajasthan", 74.623, 24.8887, 2, "Berach / Gambhiri"],
    ["Pali", "Rajasthan", 73.3234, 25.7711, 2, "Bandi / Luni"],
    ["Barmer", "Rajasthan", 71.3967, 25.7521, 2, "Luni"],
    ["Hanumangarh", "Rajasthan", 74.3294, 29.5815, 2, "Ghaggar"],
    ["Sikar", "Rajasthan", 75.1398, 27.6094, 2, "Kantli"],
    ["Banswara", "Rajasthan", 74.4424, 23.5468, 2, "Mahi"],

    // Bihar & Jharkhand
    ["Gaya", "Bihar", 85.0002, 24.7914, 2, "Phalgu (Punpun)"],
    ["Bhagalpur", "Bihar", 86.9842, 25.2425, 2, "Ganga"],
    ["Muzaffarpur", "Bihar", 85.391, 26.1209, 2, "Burhi Gandak"],
    ["Darbhanga", "Bihar", 85.8918, 26.1542, 2, "Bagmati / Kamla"],
    ["Purnia", "Bihar", 87.4753, 25.7771, 2, "Kosi / Mahananda"],
    ["Katihar", "Bihar", 87.5719, 25.552, 2, "Ganga–Kosi–Mahananda"],
    ["Begusarai", "Bihar", 86.1272, 25.4182, 2, "Ganga–Burhi Gandak"],
    ["Munger", "Bihar", 86.4734, 25.3708, 2, "Ganga"],
    ["Buxar", "Bihar", 83.9777, 25.5647, 2, "Ganga–Karmnasha"],
    ["Chhapra", "Bihar", 84.7499, 25.7796, 2, "Ganga–Ghaghara"],
    ["Hajipur", "Bihar", 85.2094, 25.6892, 2, "Ganga–Gandak"],
    ["Supaul", "Bihar", 86.605, 26.1243, 2, "Kosi"],
    ["Jamshedpur", "Jharkhand", 86.2029, 22.8046, 2, "Subernarekha–Kharkai"],
    ["Dhanbad", "Jharkhand", 86.4304, 23.7957, 2, "Damodar–Barakar"],
    ["Bokaro", "Jharkhand", 86.1511, 23.6693, 2, "Damodar"],
    ["Hazaribagh", "Jharkhand", 85.3637, 23.9925, 2, "Damodar / Barakar"],
    ["Deoghar", "Jharkhand", 86.691, 24.4852, 2, "Ajay / Mayurakshi"],
    ["Sahibganj", "Jharkhand", 87.6305, 25.2435, 2, "Ganga"],

    // West Bengal & Odisha & Chhattisgarh
    ["Siliguri", "West Bengal", 88.3953, 26.7271, 2, "Mahananda–Teesta"],
    ["Jalpaiguri", "West Bengal", 88.7196, 26.5435, 2, "Teesta"],
    ["Malda", "West Bengal", 88.1411, 25.0108, 2, "Mahananda–Ganga"],
    ["Baharampur", "West Bengal", 88.251, 24.0983, 2, "Bhagirathi–Hooghly"],
    ["Nabadwip", "West Bengal", 88.3653, 23.4058, 2, "Bhagirathi–Jalangi"],
    ["Howrah", "West Bengal", 88.3104, 22.5958, 2, "Hooghly"],
    ["Durgapur", "West Bengal", 87.3119, 23.5204, 2, "Damodar"],
    ["Asansol", "West Bengal", 86.9661, 23.6889, 2, "Damodar–Ajay"],
    ["Haldia", "West Bengal", 88.0698, 22.0667, 2, "Hooghly–Haldia"],
    ["Cooch Behar", "West Bengal", 89.4459, 26.3452, 2, "Torsa"],
    ["Cuttack", "Odisha", 85.883, 20.4625, 2, "Mahanadi–Kathajodi"],
    ["Sambalpur", "Odisha", 83.9812, 21.4669, 2, "Mahanadi"],
    ["Rourkela", "Odisha", 84.8536, 22.2604, 2, "Brahmani (Sankh–Koel)"],
    ["Puri", "Odisha", 85.8312, 19.8135, 2, "Mahanadi Delta"],
    ["Berhampur", "Odisha", 84.7941, 19.315, 2, "Rushikulya"],
    ["Balasore", "Odisha", 86.9335, 21.4934, 2, "Budhabalanga / Subernarekha"],
    ["Koraput", "Odisha", 82.712, 18.8135, 2, "Kolab (Sabari)"],
    ["Bilaspur", "Chhattisgarh", 82.1409, 22.0797, 2, "Arpa / Seonath"],
    ["Durg", "Chhattisgarh", 81.2849, 21.1904, 2, "Seonath"],
    ["Korba", "Chhattisgarh", 82.7501, 22.3595, 2, "Hasdeo"],
    ["Raigarh", "Chhattisgarh", 83.395, 21.8974, 2, "Kelo / Mahanadi"],
    ["Jagdalpur", "Chhattisgarh", 82.012, 19.0748, 2, "Indravati"],

    // Madhya Pradesh
    ["Ujjain", "Madhya Pradesh", 75.7849, 23.1765, 2, "Shipra"],
    ["Jabalpur", "Madhya Pradesh", 79.9864, 23.1815, 2, "Narmada"],
    ["Gwalior", "Madhya Pradesh", 78.1828, 26.2183, 2, "Sindh–Chambal Basin"],
    ["Narmadapuram", "Madhya Pradesh", 77.727, 22.747, 2, "Narmada"],
    ["Maheshwar", "Madhya Pradesh", 75.588, 22.177, 2, "Narmada"],
    ["Omkareshwar", "Madhya Pradesh", 76.1489, 22.2454, 2, "Narmada"],
    ["Amarkantak", "Madhya Pradesh", 81.7532, 22.6758, 2, "Narmada & Son Source"],
    ["Mandla", "Madhya Pradesh", 80.3714, 22.5988, 2, "Narmada"],
    ["Orchha", "Madhya Pradesh", 78.641, 25.3519, 2, "Betwa"],
    ["Sagar", "Madhya Pradesh", 78.7378, 23.8388, 2, "Dhasan / Betwa"],
    ["Rewa", "Madhya Pradesh", 81.3037, 24.5362, 2, "Tons (Tamsa)"],
    ["Satna", "Madhya Pradesh", 80.8322, 24.6005, 2, "Tons (Tamsa)"],
    ["Mandsaur", "Madhya Pradesh", 75.0699, 24.0768, 2, "Shivna (Chambal)"],
    ["Khandwa", "Madhya Pradesh", 76.3498, 21.8314, 2, "Narmada–Tapi Divide"],
    ["Burhanpur", "Madhya Pradesh", 76.2294, 21.3104, 2, "Tapi"],

    // Gujarat
    ["Surat", "Gujarat", 72.8311, 21.1702, 2, "Tapi"],
    ["Bharuch", "Gujarat", 72.9959, 21.7051, 2, "Narmada"],
    ["Vadodara", "Gujarat", 73.1812, 22.3072, 2, "Vishwamitri / Mahi"],
    ["Rajkot", "Gujarat", 70.8022, 22.3039, 2, "Aji"],
    ["Bhavnagar", "Gujarat", 72.1519, 21.7645, 2, "Gulf of Khambhat"],
    ["Jamnagar", "Gujarat", 70.0577, 22.4707, 2, "Rangmati / Nagmati"],
    ["Bhuj", "Gujarat", 69.6669, 23.242, 2, "Kutch Drainage"],
    ["Patan", "Gujarat", 72.1266, 23.8493, 2, "Saraswati (Gujarat)"],
    ["Junagadh", "Gujarat", 70.4579, 21.5222, 2, "Ozat / Bhadar"],
    ["Navsari", "Gujarat", 72.927, 20.9467, 2, "Purna (Gujarat)"],
    ["Anand", "Gujarat", 72.9289, 22.5645, 2, "Mahi–Sabarmati Doab"],

    // Maharashtra & Goa
    ["Nashik", "Maharashtra", 73.7898, 19.9975, 2, "Godavari"],
    ["Nanded", "Maharashtra", 77.321, 19.1383, 2, "Godavari"],
    ["Chhatrapati Sambhajinagar", "Maharashtra", 75.3433, 19.8762, 2, "Godavari Basin"],
    ["Kolhapur", "Maharashtra", 74.2433, 16.705, 2, "Panchganga (Krishna)"],
    ["Sangli", "Maharashtra", 74.5815, 16.8524, 2, "Krishna"],
    ["Satara", "Maharashtra", 74.0183, 17.6805, 2, "Krishna–Venna"],
    ["Solapur", "Maharashtra", 75.9064, 17.6599, 2, "Sina (Bhima)"],
    ["Pandharpur", "Maharashtra", 75.3236, 17.6746, 2, "Bhima (Chandrabhaga)"],
    ["Ahilyanagar", "Maharashtra", 74.748, 19.0948, 2, "Sina / Pravara"],
    ["Jalgaon", "Maharashtra", 75.5626, 21.0077, 2, "Girna / Tapi"],
    ["Akola", "Maharashtra", 77.0082, 20.7002, 2, "Morna / Purna (Tapi)"],
    ["Amravati", "Maharashtra", 77.7796, 20.932, 2, "Wardha / Purna Basin"],
    ["Chandrapur", "Maharashtra", 79.2961, 19.9615, 2, "Wardha–Iraí"],
    ["Thane", "Maharashtra", 72.9781, 19.2183, 2, "Ulhas"],
    ["Ratnagiri", "Maharashtra", 73.312, 16.9902, 2, "Kajali"],
    ["Margao", "Goa", 73.9581, 15.2832, 2, "Sal / Zuari"],

    // Telangana & Andhra Pradesh
    ["Warangal", "Telangana", 79.5941, 17.9689, 2, "Godavari–Krishna Divide"],
    ["Nizamabad", "Telangana", 78.0941, 18.6725, 2, "Godavari–Manjra"],
    ["Karimnagar", "Telangana", 79.1288, 18.4386, 2, "Manair (Godavari)"],
    ["Khammam", "Telangana", 80.1514, 17.2473, 2, "Munneru (Krishna)"],
    ["Bhadrachalam", "Telangana", 80.8936, 17.6688, 2, "Godavari"],
    ["Mahbubnagar", "Telangana", 77.9899, 16.7488, 2, "Krishna Basin"],
    ["Vijayawada", "Andhra Pradesh", 80.648, 16.5062, 2, "Krishna"],
    ["Rajahmundry", "Andhra Pradesh", 81.804, 17.0005, 2, "Godavari"],
    ["Kurnool", "Andhra Pradesh", 78.0373, 15.8281, 2, "Tungabhadra"],
    ["Nellore", "Andhra Pradesh", 79.9865, 14.4426, 2, "Pennar"],
    ["Tirupati", "Andhra Pradesh", 79.4192, 13.6288, 2, "Swarnamukhi"],
    ["Guntur", "Andhra Pradesh", 80.4365, 16.3067, 2, "Krishna Delta"],
    ["Kakinada", "Andhra Pradesh", 82.2475, 16.9891, 2, "Godavari Delta"],
    ["Srikakulam", "Andhra Pradesh", 83.8938, 18.2949, 2, "Nagavali"],
    ["Kadapa", "Andhra Pradesh", 78.8242, 14.4673, 2, "Pennar"],

    // Karnataka
    ["Mysuru", "Karnataka", 76.6394, 12.2958, 2, "Cauvery–Kabini"],
    ["Mangaluru", "Karnataka", 74.856, 12.9141, 2, "Netravati–Gurupura"],
    ["Hubballi", "Karnataka", 75.124, 15.3647, 2, "Malaprabha Basin"],
    ["Belagavi", "Karnataka", 74.4977, 15.8497, 2, "Ghataprabha–Markandeya"],
    ["Shivamogga", "Karnataka", 75.5681, 13.9299, 2, "Tunga"],
    ["Hampi", "Karnataka", 76.46, 15.335, 2, "Tungabhadra"],
    ["Kalaburagi", "Karnataka", 76.8343, 17.3297, 2, "Bhima"],
    ["Raichur", "Karnataka", 77.3439, 16.212, 2, "Krishna–Tungabhadra Doab"],
    ["Mandya", "Karnataka", 76.8951, 12.5218, 2, "Cauvery"],
    ["Madikeri", "Karnataka", 75.7382, 12.4244, 2, "Cauvery Headwaters"],
    ["Karwar", "Karnataka", 74.124, 14.8136, 2, "Kali (Karnataka)"],
    ["Vijayapura", "Karnataka", 75.71, 16.8302, 2, "Krishna–Bhima"],

    // Tamil Nadu & Kerala
    ["Madurai", "Tamil Nadu", 78.1198, 9.9252, 2, "Vaigai"],
    ["Tiruchirappalli", "Tamil Nadu", 78.7047, 10.7905, 2, "Cauvery"],
    ["Coimbatore", "Tamil Nadu", 76.9558, 11.0168, 2, "Noyyal"],
    ["Salem", "Tamil Nadu", 78.146, 11.6643, 2, "Thirumanimutharu (Cauvery)"],
    ["Erode", "Tamil Nadu", 77.7172, 11.341, 2, "Cauvery–Bhavani"],
    ["Thanjavur", "Tamil Nadu", 79.1378, 10.787, 2, "Cauvery Delta"],
    ["Kumbakonam", "Tamil Nadu", 79.3845, 10.9602, 2, "Cauvery–Arasalar"],
    ["Vellore", "Tamil Nadu", 79.1325, 12.9165, 2, "Palar"],
    ["Tirunelveli", "Tamil Nadu", 77.7567, 8.7139, 2, "Thamirabarani"],
    ["Thoothukudi", "Tamil Nadu", 78.1348, 8.7642, 2, "Thamirabarani Delta"],
    ["Kanniyakumari", "Tamil Nadu", 77.5385, 8.0883, 2, "Indian Ocean Tip"],
    ["Rameswaram", "Tamil Nadu", 79.3129, 9.2876, 2, "Palk Strait"],
    ["Karur", "Tamil Nadu", 78.0766, 10.9601, 2, "Amaravati"],
    ["Kochi", "Kerala", 76.2673, 9.9312, 2, "Periyar"],
    ["Kozhikode", "Kerala", 75.7804, 11.2588, 2, "Kallayi / Chaliyar"],
    ["Thrissur", "Kerala", 76.2144, 10.5276, 2, "Karuvannur"],
    ["Kollam", "Kerala", 76.6141, 8.8932, 2, "Kallada / Ashtamudi"],
    ["Alappuzha", "Kerala", 76.3388, 9.4981, 2, "Pamba / Vembanad"],
    ["Kottayam", "Kerala", 76.5222, 9.5916, 2, "Meenachil"],
    ["Palakkad", "Kerala", 76.6548, 10.7867, 2, "Bharathappuzha"],

    // Northeast India
    ["Dibrugarh", "Assam", 94.912, 27.4728, 2, "Brahmaputra"],
    ["Jorhat", "Assam", 94.2167, 26.7509, 2, "Brahmaputra–Bhogdoi"],
    ["Tezpur", "Assam", 92.7926, 26.6528, 2, "Brahmaputra–Jia Bharali"],
    ["Silchar", "Assam", 92.7789, 24.8333, 2, "Barak"],
    ["Dhubri", "Assam", 89.9856, 26.0207, 2, "Brahmaputra"],
    ["Sivasagar", "Assam", 94.642, 26.9826, 2, "Dikhow"],
    ["Pasighat", "Arunachal Pradesh", 95.3267, 28.0619, 2, "Siang (Brahmaputra)"],
    ["Tezu", "Arunachal Pradesh", 96.1645, 27.9163, 2, "Lohit"],
    ["Tawang", "Arunachal Pradesh", 91.8594, 27.5861, 2, "Tawang Chu"],
    ["Dimapur", "Nagaland", 93.7266, 25.9091, 2, "Dhansiri"],
    ["Tura", "Meghalaya", 90.2036, 25.5141, 2, "Garo Hills"],
    ["Lunglei", "Mizoram", 92.7382, 22.888, 2, "Chhimtuipui"],
  ];

  const cities = CITIES.map(([name, state, lon, lat, tier, riverHint]) => ({
    name,
    state,
    lon: Number(lon.toFixed(4)),
    lat: Number(lat.toFixed(4)),
    tier,
    riverHint,
  }));

  const outPath = path.join(DATA_DIR, "cities.json");
  const json = JSON.stringify(cities, null, 2);
  fs.writeFileSync(outPath, json);
  console.log(
    `   Wrote ${cities.length} cities (tier1=${cities.filter((c) => c.tier === 1).length}, tier2=${cities.filter((c) => c.tier === 2).length}) -> ${(Buffer.byteLength(json) / 1024).toFixed(1)} KB`
  );
  return cities;
}

// ---------------------------------------------------------------------------
// Main Execution
// ---------------------------------------------------------------------------

function main() {
  const t0 = Date.now();
  buildDamsSlim();

  const lod0Topo = JSON.parse(fs.readFileSync(path.join(MAPS_DIR, "rivers_lod0.topo.json"), "utf8"));
  const lod0Obj = Object.keys(lod0Topo.objects)[0];
  const lod0Features = topojson.feature(lod0Topo, lod0Topo.objects[lod0Obj]).features;

  const lod1Topo = JSON.parse(fs.readFileSync(path.join(MAPS_DIR, "rivers_lod1.topo.json"), "utf8"));
  const lod1Obj = Object.keys(lod1Topo.objects)[0];
  const lod1Features = topojson.feature(lod1Topo, lod1Topo.objects[lod1Obj]).features;

  const { hydroIndex } = buildRiversAndHydroIndex(lod0Features, lod1Features);
  buildLod1BasinChunks(lod1Features);
  buildTransboundaryExtensions(hydroIndex);
  buildRamsarExtra();
  buildCities();

  console.log("\n=== NORTH / NW INDIA PRIORITY AUDIT ===");
  console.table(hydroIndex.northIndiaAudit);
  console.log(`\nAll 7 Jal-Bharat Stage 3A assets built in ${((Date.now() - t0) / 1000).toFixed(2)}s!`);
}

const __filename = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  main();
}
