import {
  CuratedPOI,
  GlossaryFile,
  PacksIndexFile,
  RiverEntity,
  SpotlightsFile,
  Tier1Pack,
  Tier1Poi,
  Tier1River,
} from "../types";

export interface ContentPackBundle {
  packs: Tier1Pack[];
  rivers: Tier1River[];
  pois: Tier1Poi[];
  glossary: GlossaryFile;
  spotlights: SpotlightsFile;
  riverByHydroKey: Map<string, Tier1River>;
  riverByMatchName: Map<string, Tier1River>;
  poiById: Map<string, Tier1Poi>;
  poiByRamsarNorm: Map<string, Tier1Poi>;
  poisByRiverKey: Map<string, Tier1Poi[]>;
}

async function fetchJsonSafe<T>(url: string, fallback: T): Promise<T> {
  try {
    const res = await fetch(url);
    if (!res.ok) return fallback;
    return (await res.json()) as T;
  } catch {
    return fallback;
  }
}

export async function loadContentPacks(): Promise<ContentPackBundle> {
  const [indexFile, glossary, spotlights] = await Promise.all([
    fetchJsonSafe<PacksIndexFile>("./data/packs/index.json", { version: "1", packs: [] }),
    fetchJsonSafe<GlossaryFile>("./data/glossary.json", { terms: {} }),
    fetchJsonSafe<SpotlightsFile>("./data/spotlights.json", { entries: {}, aliases: {} }),
  ]);

  const packFiles = await Promise.all(
    indexFile.packs.map((p) =>
      fetchJsonSafe<Tier1Pack | null>(`./data/packs/${p.file}`, null)
    )
  );

  const packs = packFiles.filter((p): p is Tier1Pack => Boolean(p));
  const rivers: Tier1River[] = [];
  const pois: Tier1Poi[] = [];

  const riverByHydroKey = new Map<string, Tier1River>();
  const riverByMatchName = new Map<string, Tier1River>();
  const poiById = new Map<string, Tier1Poi>();
  const poiByRamsarNorm = new Map<string, Tier1Poi>();
  const poisByRiverKey = new Map<string, Tier1Poi[]>();

  for (const pack of packs) {
    for (const r of pack.rivers || []) {
      rivers.push(r);
      if (r.hydroKey) riverByHydroKey.set(r.hydroKey, r);
      riverByMatchName.set(r.name.toLowerCase(), r);
      for (const mn of r.matchNames || []) {
        riverByMatchName.set(mn.toLowerCase(), r);
      }
    }
    for (const p of pack.pois || []) {
      pois.push(p);
      poiById.set(p.id, p);
      if (p.matchRamsarName) {
        poiByRamsarNorm.set(p.matchRamsarName.toLowerCase().trim(), p);
      }
      if (p.riverKey) {
        const arr = poisByRiverKey.get(p.riverKey) || [];
        arr.push(p);
        poisByRiverKey.set(p.riverKey, arr);
      }
    }
  }

  return {
    packs,
    rivers,
    pois,
    glossary,
    spotlights,
    riverByHydroKey,
    riverByMatchName,
    poiById,
    poiByRamsarNorm,
    poisByRiverKey,
  };
}

export function resolveTier1River(
  bundle: ContentPackBundle,
  entity: RiverEntity
): Tier1River | null {
  const byKey = bundle.riverByHydroKey.get(entity.key);
  if (byKey) return byKey;
  const byName = bundle.riverByMatchName.get(entity.name.toLowerCase());
  if (byName) return byName;
  return null;
}

export function resolveTier1PoiForRamsar(
  bundle: ContentPackBundle,
  siteName: string
): Tier1Poi | null {
  return bundle.poiByRamsarNorm.get(siteName.toLowerCase().trim()) || null;
}

export function resolveTier1PoiForCurated(
  bundle: ContentPackBundle,
  poi: CuratedPOI
): Tier1Poi | null {
  const exact = bundle.poiById.get(poi.id);
  if (exact) return exact;
  for (const p of bundle.pois) {
    if (
      p.name.toLowerCase() === poi.name.toLowerCase() ||
      poi.name.toLowerCase().includes(p.name.toLowerCase().replace(/\s*\([^)]*\)/g, ""))
    ) {
      return p;
    }
  }
  return null;
}
