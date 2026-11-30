import { feature } from "topojson-client";
import type { Topology, GeometryCollection } from "topojson-specification";
import {
  BBox,
  BasinFeature,
  CityEntry,
  DamSlim,
  DistrictFeature,
  GlacialLake,
  HydroIndex,
  InterBasinLink,
  Lod1BasinIndexEntry,
  Lod1Feature,
  MajorRiverFeature,
  RamsarExtraRaw,
  RamsarSite,
  RiverEntity,
  StartupDataBundle,
  StateFeature,
  TransboundaryExtension,
} from "../types";
import { buildCuratedPOIs } from "./curatedPOIs";

const STATE_NAME_FIX: Record<string, string> = {
  AR: "Arunachal Pradesh",
  DH: "Dadra & Nagar Haveli and Daman & Diu",
  AN: "Andaman & Nicobar Islands",
};

function cleanStateName(raw: unknown, code?: string): string {
  if (code && STATE_NAME_FIX[code]) return STATE_NAME_FIX[code];
  const s = String(raw || "").trim().replace(/\s+UT$/i, "");
  if (/^arunanchal/i.test(s)) return "Arunachal Pradesh";
  if (/havelli/i.test(s)) return "Dadra & Nagar Haveli and Daman & Diu";
  if (/andaman & nicobar island$/i.test(s)) return "Andaman & Nicobar Islands";
  return s;
}

const STATE_SUFFIX_LIST = [
  "andhra pradesh",
  "arunachal pradesh",
  "himachal pradesh",
  "madhya pradesh",
  "uttar pradesh",
  "jammu & kashmir",
  "west bengal",
  "tamil nadu",
  "uttarakhand",
  "maharashtra",
  "chhattisgarh",
  "jharkhand",
  "karnataka",
  "rajasthan",
  "telangana",
  "meghalaya",
  "puducherry",
  "chandigarh",
  "lakshadweep",
  "gujarat",
  "haryana",
  "manipur",
  "mizoram",
  "nagaland",
  "tripura",
  "ladakh",
  "odisha",
  "punjab",
  "kerala",
  "sikkim",
  "bihar",
  "assam",
  "goa",
];

/**
 * Fixes Bharatmaps Parivesh concatenated district-state artifacts such as:
 * "Uttara Kannadakarnataka" -> "Uttara Kannada"
 * "Indoremadhya Pradesh" -> "Indore"
 * "South Goagoa" -> "South Goa"
 * "West tripura" -> "West Tripura"
 */
export function sanitizeRamsarDistrict(rawDistrict: unknown, rawState?: unknown): string {
  let d = String(rawDistrict || "").replace(/\s+/g, " ").trim();
  if (!d) return "";

  const stateClean = cleanStateName(rawState);
  const candidates = stateClean
    ? [stateClean.toLowerCase(), ...STATE_SUFFIX_LIST]
    : STATE_SUFFIX_LIST;

  for (const stLower of candidates) {
    if (!stLower) continue;
    const idx = d.toLowerCase().lastIndexOf(stLower);
    if (idx > 0 && idx + stLower.length === d.length) {
      const prefix = d.slice(0, idx).replace(/[-,\s]+$/g, "").trim();
      if (!prefix) continue;
      // Preserve directional district names like "West Tripura" or "South Goa"
      if (/^(north|south|east|west|upper|lower|central|middle)$/i.test(prefix)) {
        const capState = stLower.replace(/\b\w/g, (c) => c.toUpperCase());
        d = `${prefix} ${capState}`;
      } else {
        d = prefix;
      }
      break;
    }
  }
  return d;
}

function flattenRing(coords: number[][]): Float64Array {
  const arr = new Float64Array(coords.length * 2);
  for (let i = 0; i < coords.length; i++) {
    arr[i * 2] = coords[i][0];
    arr[i * 2 + 1] = coords[i][1];
  }
  return arr;
}

function computeBBoxFromFlat(arrays: Float64Array[]): BBox {
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  for (let a = 0; a < arrays.length; a++) {
    const pts = arrays[a];
    for (let i = 0; i < pts.length; i += 2) {
      const lon = pts[i];
      const lat = pts[i + 1];
      if (lon < minLon) minLon = lon;
      if (lat < minLat) minLat = lat;
      if (lon > maxLon) maxLon = lon;
      if (lat > maxLat) maxLat = lat;
    }
  }
  return [minLon, minLat, maxLon, maxLat];
}

function extractPolygonRings(
  geom: GeoJSON.Polygon | GeoJSON.MultiPolygon
): Float64Array[] {
  const rings: Float64Array[] = [];
  if (geom.type === "Polygon") {
    for (const r of geom.coordinates) rings.push(flattenRing(r));
  } else if (geom.type === "MultiPolygon") {
    for (const poly of geom.coordinates) {
      for (const r of poly) rings.push(flattenRing(r));
    }
  }
  return rings;
}

function extractLineParts(
  geom: GeoJSON.LineString | GeoJSON.MultiLineString
): Float64Array[] {
  const parts: Float64Array[] = [];
  if (geom.type === "LineString") {
    parts.push(flattenRing(geom.coordinates));
  } else if (geom.type === "MultiLineString") {
    for (const line of geom.coordinates) {
      parts.push(flattenRing(line));
    }
  }
  return parts;
}

function ringSignedAreaCentroid(ring: Float64Array): { area: number; lon: number; lat: number } {
  let area = 0;
  let cx = 0;
  let cy = 0;
  const n = ring.length;
  for (let i = 0; i < n - 2; i += 2) {
    const x0 = ring[i];
    const y0 = ring[i + 1];
    const x1 = ring[i + 2];
    const y1 = ring[i + 3];
    const cross = x0 * y1 - x1 * y0;
    area += cross;
    cx += (x0 + x1) * cross;
    cy += (y0 + y1) * cross;
  }
  area *= 0.5;
  if (Math.abs(area) < 1e-12) {
    let sx = 0;
    let sy = 0;
    const count = Math.max(1, n / 2);
    for (let i = 0; i < n; i += 2) {
      sx += ring[i];
      sy += ring[i + 1];
    }
    return { area: 0, lon: sx / count, lat: sy / count };
  }
  return { area: Math.abs(area), lon: cx / (6 * area), lat: cy / (6 * area) };
}

function bestCentroid(rings: Float64Array[], bbox: BBox): [number, number] {
  let best = { area: -1, lon: (bbox[0] + bbox[2]) * 0.5, lat: (bbox[1] + bbox[3]) * 0.5 };
  for (const r of rings) {
    const c = ringSignedAreaCentroid(r);
    if (c.area > best.area) best = c;
  }
  return [best.lon, best.lat];
}

function makeCircleFlatRing(lon: number, lat: number, radiusDeg = 0.045, steps = 20): Float64Array {
  const arr = new Float64Array((steps + 1) * 2);
  const cosLat = Math.max(0.3, Math.cos((lat * Math.PI) / 180));
  for (let i = 0; i <= steps; i++) {
    const ang = (i / steps) * Math.PI * 2;
    arr[i * 2] = lon + (Math.cos(ang) * radiusDeg) / cosLat;
    arr[i * 2 + 1] = lat + Math.sin(ang) * radiusDeg;
  }
  return arr;
}

export function normalizeRamsarKey(name: string): string {
  const s = String(name || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
  if (s.includes("surinsar") && s.includes("mansar")) return "surinsar-mansar lakes";
  return s;
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

export class HydroMapLoader {
  private districtsPromise: Promise<DistrictFeature[]> | null = null;
  private damsPromise: Promise<DamSlim[]> | null = null;
  private glacialPromise: Promise<GlacialLake[]> | null = null;
  private lod1IndexPromise: Promise<Lod1BasinIndexEntry[]> | null = null;
  private lod1Chunks = new Map<string, Lod1Feature[]>();
  private lod1InFlight = new Map<string, Promise<Lod1Feature[]>>();
  private onToast?: (msg: string) => void;

  constructor(onToast?: (msg: string) => void) {
    this.onToast = onToast;
  }

  setToastHandler(fn: (msg: string) => void): void {
    this.onToast = fn;
  }

  async loadStartup(
    onProgress?: (loaded: number, total: number, label: string) => void
  ): Promise<StartupDataBundle> {
    const total = 9;
    let loaded = 0;
    const step = async <T>(label: string, fn: () => Promise<T>): Promise<T> => {
      const val = await fn();
      loaded++;
      onProgress?.(loaded, total, label);
      return val;
    };

    onProgress?.(0, total, "Loading official Survey of India & NWIC maps...");

    const [
      statesTopo,
      basinsTopo,
      riversTopo,
      ramsarTopo,
      ramsarExtra,
      linksTopo,
      hydroIndex,
      transboundaryRaw,
      cities,
    ] = await Promise.all([
      step("Survey of India States", () => fetchJson<Topology>("./maps/states.topo.json")),
      step("CWC River Basins", () => fetchJson<Topology>("./maps/basins.topo.json")),
      step("NWIC Major Rivers", () => fetchJson<Topology>("./maps/rivers_major.topo.json")),
      step("Ramsar Wetlands", () => fetchJson<Topology>("./maps/ramsar.topo.json")),
      step("2024–2026 Ramsar Additions", () => fetchJson<RamsarExtraRaw[]>("./data/ramsar_extra.json")),
      step("NWDA Inter-Basin Links", () => fetchJson<Topology>("./maps/interbasin_links.topo.json")),
      step("Hydrological DAG Index", () => fetchJson<HydroIndex>("./data/hydro_index.json")),
      step("Transboundary Extensions", () =>
        fetchJson<Array<Omit<TransboundaryExtension, "pts" | "bbox">>>(
          "./data/transboundary_extensions.json"
        )
      ),
      step("Indian Cities Gazetteer", () => fetchJson<CityEntry[]>("./data/cities.json")),
    ]);

    // Decode States (36)
    const statesKey = Object.keys(statesTopo.objects)[0];
    const statesFc = feature(
      statesTopo,
      statesTopo.objects[statesKey] as GeometryCollection
    ) as GeoJSON.FeatureCollection;
    const states: StateFeature[] = statesFc.features.map((f) => {
      const props = (f.properties || {}) as Record<string, unknown>;
      const code = String(props.state || "");
      const rings = extractPolygonRings(f.geometry as GeoJSON.Polygon | GeoJSON.MultiPolygon);
      const bbox = computeBBoxFromFlat(rings);
      return {
        code,
        name: cleanStateName(props.state_name, code),
        rings,
        bbox,
        centroid: bestCentroid(rings, bbox),
      };
    });

    // Decode Basins (25)
    const basinsKey = Object.keys(basinsTopo.objects)[0];
    const basinsFc = feature(
      basinsTopo,
      basinsTopo.objects[basinsKey] as GeometryCollection
    ) as GeoJSON.FeatureCollection;
    const basins: BasinFeature[] = basinsFc.features.map((f, idx) => {
      const props = (f.properties || {}) as Record<string, unknown>;
      const rings = extractPolygonRings(f.geometry as GeoJSON.Polygon | GeoJSON.MultiPolygon);
      const bbox = computeBBoxFromFlat(rings);
      return {
        bacode: String(props.bacode || idx),
        name: String(props.ba_name || props.ba_code || "Unknown Basin").trim(),
        areaSqKm: props.area_sqkm != null ? Number(props.area_sqkm) : null,
        statesText: props.state ? String(props.state) : null,
        rings,
        bbox,
        centroid: bestCentroid(rings, bbox),
        colorIndex: idx % 8,
      };
    });

    // Build reverse lookup featureIndex -> RiverEntity
    const riversByFeatureIndex = new Map<number, RiverEntity>();
    for (const entity of Object.values(hydroIndex.rivers)) {
      for (const fi of entity.featureIndices) {
        riversByFeatureIndex.set(fi, entity);
      }
    }

    // Decode Major Rivers (1,967 features)
    const riversKey = Object.keys(riversTopo.objects)[0];
    const riversFc = feature(
      riversTopo,
      riversTopo.objects[riversKey] as GeometryCollection
    ) as GeoJSON.FeatureCollection;
    const majorRivers: MajorRiverFeature[] = riversFc.features.map((f, idx) => {
      const props = (f.properties || {}) as Record<string, unknown>;
      const entity = riversByFeatureIndex.get(idx);
      const parts = extractLineParts(f.geometry as GeoJSON.LineString | GeoJSON.MultiLineString);
      const bbox = computeBBoxFromFlat(parts);
      const lengthKm = entity?.totalLengthKm ?? (Number(props.length_km) || 0);
      const strokeWeight = Math.max(0.8, Math.min(3.3, 0.7 + Math.log10(Math.max(10, lengthKm)) * 0.72));
      return {
        featureIndex: idx,
        riverKey: entity?.key || `feature_${idx}`,
        name: entity?.name || String(props.rivname || "Unnamed Stream"),
        basin: entity?.basin || String(props.ba_name || "Unknown"),
        subBasin: entity?.subBasin ?? (props.sub_basin ? String(props.sub_basin) : null),
        lengthKm,
        parts,
        bbox,
        strokeWeight,
      };
    });

    // Decode & merge Ramsar Wetlands (80 polygons in topo + 23 additions = 103 sites)
    const ramsarKey = Object.keys(ramsarTopo.objects)[0];
    const ramsarFc = feature(
      ramsarTopo,
      ramsarTopo.objects[ramsarKey] as GeometryCollection
    ) as GeoJSON.FeatureCollection;

    const ramsarByNorm = new Map<string, RamsarSite>();
    ramsarFc.features.forEach((f, idx) => {
      const props = (f.properties || {}) as Record<string, unknown>;
      const rawName = String(props.name || `Ramsar Site ${idx + 1}`).trim();
      const normName = normalizeRamsarKey(rawName);
      const rings = extractPolygonRings(f.geometry as GeoJSON.Polygon | GeoJSON.MultiPolygon);
      const areaM2 = Number(props["st_area(shape)"] ?? props.st_area_sh ?? 0);
      const areaHa = areaM2 > 0 ? Math.round(areaM2 / 10000) : null;

      const existing = ramsarByNorm.get(normName);
      if (existing) {
        existing.rings.push(...rings);
        existing.bbox = computeBBoxFromFlat(existing.rings);
        existing.centroid = bestCentroid(existing.rings, existing.bbox);
        if (normName === "surinsar-mansar lakes") existing.name = "Surinsar-Mansar Lakes";
      } else {
        const bbox = computeBBoxFromFlat(rings);
        ramsarByNorm.set(normName, {
          id: `ramsar_base_${props.objectid ?? idx}`,
          name: normName === "surinsar-mansar lakes" ? "Surinsar-Mansar Lakes" : rawName,
          normName,
          state: cleanStateName(props.state),
          district: sanitizeRamsarDistrict(props.district, props.state),
          areaHa,
          centroid: bestCentroid(rings, bbox),
          rings,
          bbox,
          isRecentAddition: false,
        });
      }
    });

    for (const ext of ramsarExtra) {
      const normName = normalizeRamsarKey(ext.name);
      if (ramsarByNorm.has(normName)) continue;
      // Visual radius scaled gently by log(areaHa) for crisp footprint on map
      const rDeg = Math.max(0.025, Math.min(0.075, 0.02 + Math.log10(Math.max(20, ext.areaHa)) * 0.011));
      const ring = makeCircleFlatRing(ext.lon, ext.lat, rDeg);
      const rings = [ring];
      ramsarByNorm.set(normName, {
        id: `ramsar_extra_${ext.siteNo}`,
        name: ext.name,
        normName,
        state: cleanStateName(ext.state),
        district: ext.district,
        areaHa: ext.areaHa,
        centroid: [ext.lon, ext.lat],
        rings,
        bbox: computeBBoxFromFlat(rings),
        isRecentAddition: true,
        announced: ext.announced,
      });
    }
    const ramsarSites = [...ramsarByNorm.values()];

    // Decode Inter-Basin Links (30)
    const linksKey = Object.keys(linksTopo.objects)[0];
    const linksFc = feature(
      linksTopo,
      linksTopo.objects[linksKey] as GeometryCollection
    ) as GeoJSON.FeatureCollection;
    const interBasinLinks: InterBasinLink[] = linksFc.features.map((f, idx) => {
      const props = (f.properties || {}) as Record<string, unknown>;
      const parts = extractLineParts(f.geometry as GeoJSON.LineString | GeoJSON.MultiLineString);
      const bbox = computeBBoxFromFlat(parts);
      const first = parts[0];
      const midIdx = first && first.length >= 2 ? Math.floor(first.length / 4) * 2 : 0;
      const midpoint: [number, number] =
        first && first.length >= 2 ? [first[midIdx], first[midIdx + 1]] : [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2];
      return {
        id: `link_${props.objectid ?? idx}`,
        name: String(props.link_name || `Link ${idx + 1}`).trim(),
        component: String(props.component || "").trim(),
        lengthKm: Number(((Number(props.shape_length) || 0) / 1000).toFixed(1)),
        parts,
        bbox,
        midpoint,
      };
    });

    // Decode Transboundary Extensions
    const transboundary: TransboundaryExtension[] = transboundaryRaw.map((t) => {
      const pts = flattenRing(t.coords);
      return {
        ...t,
        pts,
        bbox: computeBBoxFromFlat([pts]),
      };
    });

    const pois = buildCuratedPOIs(hydroIndex);

    return {
      states,
      basins,
      majorRivers,
      riversByFeatureIndex,
      hydroIndex,
      ramsarSites,
      interBasinLinks,
      transboundary,
      cities,
      pois,
    };
  }

  loadDistricts(silent = true): Promise<DistrictFeature[]> {
    if (!this.districtsPromise) {
      if (!silent) this.onToast?.("Loading 733 Survey of India districts...");
      this.districtsPromise = fetchJson<Topology>("./maps/districts.topo.json").then((topo) => {
        const key = Object.keys(topo.objects)[0];
        const fc = feature(topo, topo.objects[key] as GeometryCollection) as GeoJSON.FeatureCollection;
        return fc.features.map((f, idx) => {
          const props = (f.properties || {}) as Record<string, unknown>;
          const rings = extractPolygonRings(f.geometry as GeoJSON.Polygon | GeoJSON.MultiPolygon);
          const bbox = computeBBoxFromFlat(rings);
          const sc = String(props.state || "");
          return {
            dtcode: String(props.dtcode || idx),
            district: String(props.district || "").trim(),
            stateCode: sc,
            state: cleanStateName(props.state_name, sc),
            rings,
            bbox,
            centroid: bestCentroid(rings, bbox),
          };
        });
      });
    }
    return this.districtsPromise;
  }

  loadDams(): Promise<DamSlim[]> {
    if (!this.damsPromise) {
      this.onToast?.("Loading 5,600 CWC Dams...");
      this.damsPromise = fetchJson<DamSlim[]>("./maps/dams_slim.json");
    }
    return this.damsPromise;
  }

  loadGlacialLakes(): Promise<GlacialLake[]> {
    if (!this.glacialPromise) {
      this.onToast?.("Loading 522 Himalayan Glacial Lakes...");
      this.glacialPromise = fetchJson<Topology>("./maps/glacial_lakes.topo.json").then((topo) => {
        const key = Object.keys(topo.objects)[0];
        const fc = feature(topo, topo.objects[key] as GeometryCollection) as GeoJSON.FeatureCollection;
        return fc.features.map((f, idx) => {
          const props = (f.properties || {}) as Record<string, unknown>;
          const rings = extractPolygonRings(f.geometry as GeoJSON.Polygon | GeoJSON.MultiPolygon);
          const bbox = computeBBoxFromFlat(rings);
          const lakeId = String(props.lake_id || props.objectid || idx);
          return {
            id: `glacial_${lakeId}`,
            name: props.name ? String(props.name).trim() : `Glacial Lake ${lakeId}`,
            state: cleanStateName(props.state),
            basin: String(props.basin || "Himalayan"),
            riverCatchment: String(props.river_catc || "").trim(),
            elevationM: props.srtm_eleva != null ? Number(props.srtm_eleva) : null,
            areaHa: props.wsa_ha != null ? Number(props.wsa_ha) : null,
            centroid: bestCentroid(rings, bbox),
            rings,
            bbox,
          };
        });
      });
    }
    return this.glacialPromise;
  }

  loadLod1Index(): Promise<Lod1BasinIndexEntry[]> {
    if (!this.lod1IndexPromise) {
      this.lod1IndexPromise = fetchJson<Lod1BasinIndexEntry[]>("./maps/lod1_basins/index.json");
    }
    return this.lod1IndexPromise;
  }

  getCachedLod1Chunk(slug: string): Lod1Feature[] | undefined {
    return this.lod1Chunks.get(slug);
  }

  loadLod1Chunk(chunkMeta: Lod1BasinIndexEntry): Promise<Lod1Feature[]> {
    const cached = this.lod1Chunks.get(chunkMeta.slug);
    if (cached) {
      // Refresh LRU order
      this.lod1Chunks.delete(chunkMeta.slug);
      this.lod1Chunks.set(chunkMeta.slug, cached);
      return Promise.resolve(cached);
    }

    const existingPromise = this.lod1InFlight.get(chunkMeta.slug);
    if (existingPromise) return existingPromise;

    this.onToast?.(`Loading ${chunkMeta.subBasin || chunkMeta.basinName} minor streams...`);
    const p = fetchJson<Topology>(`./maps/lod1_basins/${chunkMeta.file}`)
      .then((topo) => {
        const key = Object.keys(topo.objects)[0];
        const fc = feature(topo, topo.objects[key] as GeometryCollection) as GeoJSON.FeatureCollection;
        const feats: Lod1Feature[] = fc.features.map((f, idx) => {
          const props = (f.properties || {}) as Record<string, unknown>;
          const parts = extractLineParts(f.geometry as GeoJSON.LineString | GeoJSON.MultiLineString);
          const bbox = computeBBoxFromFlat(parts);
          const first = parts[0];
          const midIdx = first && first.length >= 2 ? Math.floor(first.length / 4) * 2 : 0;
          const midpoint: [number, number] =
            first && first.length >= 2
              ? [first[midIdx], first[midIdx + 1]]
              : [(bbox[0] + bbox[2]) * 0.5, (bbox[1] + bbox[3]) * 0.5];
          const uid = props.UID_River ? String(props.UID_River) : String(idx);
          return {
            id: `lod1_${chunkMeta.slug}_${uid}_${idx}`,
            name: String(props.rivname || "Unnamed Stream").trim(),
            basin: String(props.ba_name || chunkMeta.basinName).trim(),
            subBasin: props.sub_basin ? String(props.sub_basin).trim() : chunkMeta.subBasin,
            lengthKm: Number((Number(props.length_km) || 0).toFixed(2)),
            confluence: props.Confluence ? String(props.Confluence).trim() : null,
            parts,
            bbox,
            midpoint,
          };
        });

        // Bounded LRU cache (max 14 chunks in memory for Snapdragon 680 4GB devices)
        if (this.lod1Chunks.size >= 14) {
          const oldestKey = this.lod1Chunks.keys().next().value;
          if (oldestKey) this.lod1Chunks.delete(oldestKey);
        }
        this.lod1Chunks.set(chunkMeta.slug, feats);
        this.lod1InFlight.delete(chunkMeta.slug);
        return feats;
      })
      .catch((err) => {
        this.lod1InFlight.delete(chunkMeta.slug);
        throw err;
      });

    this.lod1InFlight.set(chunkMeta.slug, p);
    return p;
  }
}
