export type ThemeId = "daylight" | "neon";

export type BBox = [minLon: number, minLat: number, maxLon: number, maxLat: number];

export interface CameraState {
  centerLon: number;
  centerLat: number;
  /** Pixels per longitude degree (in Web Mercator projection) */
  scale: number;
}

export interface LayerToggles {
  ramsar: boolean;
  dams: boolean;
  glacial: boolean;
  links: boolean;
  cities: boolean;
  basins: boolean;
  minorStreams: boolean;
  transboundary: boolean;
  fullSystem: boolean;
  vedicMode: boolean;
  flowMode: boolean;
}

export interface StateFeature {
  code: string;
  name: string;
  rings: Float64Array[];
  bbox: BBox;
  centroid: [number, number];
}

export interface DistrictFeature {
  dtcode: string;
  district: string;
  state: string;
  stateCode: string;
  rings: Float64Array[];
  bbox: BBox;
  centroid: [number, number];
}

export interface BasinFeature {
  bacode: string;
  name: string;
  areaSqKm: number | null;
  statesText: string | null;
  rings: Float64Array[];
  bbox: BBox;
  centroid: [number, number];
  colorIndex: number;
}

export interface MajorRiverFeature {
  featureIndex: number;
  riverKey: string;
  name: string;
  basin: string;
  subBasin: string | null;
  lengthKm: number;
  parts: Float64Array[];
  bbox: BBox;
  strokeWeight: number;
}

export interface RiverEntity {
  key: string;
  name: string;
  basin: string;
  subBasin: string | null;
  featureIndices: number[];
  bbox: BBox;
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

export interface HydroIndex {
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

export interface TransboundaryExtension {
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
  pts: Float64Array;
  bbox: BBox;
}

export interface RamsarSite {
  id: string;
  name: string;
  normName: string;
  state: string;
  district: string;
  areaHa: number | null;
  centroid: [number, number];
  rings: Float64Array[];
  bbox: BBox;
  isRecentAddition: boolean;
  announced?: string;
}

export interface RamsarExtraRaw {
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

export interface GlacialLake {
  id: string;
  name: string;
  state: string;
  basin: string;
  riverCatchment: string;
  elevationM: number | null;
  areaHa: number | null;
  centroid: [number, number];
  rings: Float64Array[];
  bbox: BBox;
}

export interface InterBasinLink {
  id: string;
  name: string;
  component: string;
  lengthKm: number;
  parts: Float64Array[];
  bbox: BBox;
  midpoint: [number, number];
}

export interface DamSlim {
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

export interface DamCluster {
  count: number;
  lon: number;
  lat: number;
  sx: number;
  sy: number;
  bbox: BBox;
  dams: DamSlim[];
}

export interface CityEntry {
  name: string;
  state: string;
  lon: number;
  lat: number;
  tier: 1 | 2;
  riverHint: string;
}

export interface Lod1BasinIndexEntry {
  slug: string;
  basinName: string;
  subBasin: string | null;
  file: string;
  features: number;
  sizeKB: number;
  bbox: BBox;
}

export interface Lod1Feature {
  id: string;
  name: string;
  basin: string;
  subBasin: string | null;
  lengthKm: number;
  confluence: string | null;
  parts: Float64Array[];
  bbox: BBox;
  midpoint: [number, number];
}

export type POICategory = "glacier" | "confluence" | "sacred" | "waterfall" | "ivc";

export interface CuratedPOI {
  id: string;
  name: string;
  category: POICategory;
  lon: number;
  lat: number;
  state: string;
  riverHint: string;
  riverKey: string | null;
  subtitle: string;
}

export interface RiverCascade {
  selectedKey: string;
  selected: Set<string>;
  upstream: Set<string>;
  downstream: Set<string>;
  system: Set<string>;
  allActive: Set<string>;
}

export interface StartupDataBundle {
  states: StateFeature[];
  basins: BasinFeature[];
  majorRivers: MajorRiverFeature[];
  riversByFeatureIndex: Map<number, RiverEntity>;
  hydroIndex: HydroIndex;
  ramsarSites: RamsarSite[];
  interBasinLinks: InterBasinLink[];
  transboundary: TransboundaryExtension[];
  cities: CityEntry[];
  pois: CuratedPOI[];
}

export type SelectionTarget =
  | { kind: "river"; river: RiverEntity; transboundaryHits: TransboundaryExtension[] }
  | { kind: "transboundary"; ext: TransboundaryExtension; river: RiverEntity | null }
  | { kind: "minor_stream"; stream: Lod1Feature; linkedParent: RiverEntity | null }
  | { kind: "dam"; dam: DamSlim }
  | { kind: "ramsar"; site: RamsarSite }
  | { kind: "glacial_lake"; lake: GlacialLake }
  | { kind: "interbasin_link"; link: InterBasinLink }
  | { kind: "basin"; basin: BasinFeature }
  | { kind: "poi"; poi: CuratedPOI; river: RiverEntity | null }
  | { kind: "city"; city: CityEntry };

export interface HitCandidate {
  id: string;
  label: string;
  sublabel: string;
  distPx: number;
  target: SelectionTarget;
}

// ============================================================================
// Stage 3C Locked Tier-1 Pack, Glossary, Spotlight & Study Contracts
// (Stages 3D-1 & 3D-2 follow these exact schemas)
// ============================================================================

export interface ExamVault {
  oneLiners: string[];
  mnemonic: string;
  trap: string;
  quiz: {
    q: string;
    opts: string[];
    ans: number;
    exp: string;
  };
}

export interface RiverDossierSections {
  etymology: string;
  geography: string;
  spotlight: string;
  people: string;
  sacred: string;
  history: string;
  politics: string;
  biodiversity: string;
  engineering: string;
  stories: string;
  exam: ExamVault;
}

export interface RiverMilestone {
  p: number;
  elev: number;
  title: string;
  desc: string;
}

export interface Tier1River {
  id: string;
  hydroKey: string;
  matchNames: string[];
  name: string;
  ancient: string;
  basin: string;
  type: string;
  lengthKm: number;
  lengthDisplay: string;
  basinAreaDisplay: string;
  origin: string;
  mouth: string;
  transboundarySummary?: string;
  tags: string[];
  milestones: RiverMilestone[];
  dossier: RiverDossierSections;
  links: {
    lat: number;
    lng: number;
    ytQuery: string;
  };
  sources: string[];
}

export type PoiKind =
  | "lake"
  | "ramsar"
  | "sacred"
  | "dam"
  | "glacier"
  | "waterfall"
  | "stepwell"
  | "canal";

export interface Tier1Poi {
  id: string;
  matchRamsarName?: string;
  kind: PoiKind;
  name: string;
  ancient: string;
  riverKey?: string;
  state: string;
  coords: [number, number];
  badge: string;
  scaleDisplay: string;
  origin: string;
  summary: string;
  dossier: {
    etymology: string;
    geography: string;
    spotlight: string;
    people: string;
    sacred: string;
    history: string;
    exam: ExamVault;
  };
  links: {
    lat: number;
    lng: number;
    ytQuery: string;
  };
  sources: string[];
}

export interface Tier1Pack {
  packId: string;
  title: string;
  lastVerified: string;
  rivers: Tier1River[];
  pois: Tier1Poi[];
}

export interface PacksIndexFile {
  version: string;
  packs: Array<{
    packId: string;
    title: string;
    file: string;
  }>;
}

export interface GlossaryTerm {
  title: string;
  simple: string;
  example: string;
}

export interface GlossaryFile {
  terms: Record<string, GlossaryTerm>;
}

export interface SpotlightEntry {
  cat: string;
  title: string;
  summary: string;
  fact: string;
  mapQuery: string | null;
  mapTarget?: string | null;
}

export interface SpotlightsFile {
  entries: Record<string, SpotlightEntry>;
  aliases: Record<string, string>;
}
