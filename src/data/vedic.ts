import { CuratedPOI, HydroIndex } from "../types";

interface VedicEntry {
  match: RegExp;
  basinMatch?: RegExp;
  vedicName: string;
}

const VEDIC_NAME_RULES: VedicEntry[] = [
  { match: /^indus river$/i, vedicName: "Sindhu" },
  { match: /^jhelum$/i, vedicName: "Vitasta (Jhelum)" },
  { match: /^chenab$/i, vedicName: "Askini (Chenab)" },
  { match: /^ravi$/i, vedicName: "Parushni (Ravi)" },
  { match: /^beas river$/i, vedicName: "Vipasha (Beas)" },
  { match: /^satluj river$/i, vedicName: "Shutudri (Sutlej)" },
  { match: /^ghaggh?ar$/i, vedicName: "Sarasvati (Ghaggar)" },
  { match: /^saraswati nadi$/i, vedicName: "Sarasvati" },
  { match: /^markanda$/i, vedicName: "Aruna (Markanda)" },
  { match: /^ganga river$/i, vedicName: "Ganga (Jahnavi)" },
  { match: /^bhagirathi$/i, vedicName: "Bhagirathi" },
  { match: /^alaknanda$/i, vedicName: "Alaknanda" },
  { match: /^yamuna river$/i, vedicName: "Yamuna (Kalindi)" },
  { match: /^chambal river$/i, vedicName: "Charmanvati (Chambal)" },
  { match: /^sipra or kshipra$/i, vedicName: "Kshipra" },
  { match: /^banas river$/i, vedicName: "Parnasha (Banas)" },
  { match: /^betwa river$/i, vedicName: "Vetravati (Betwa)" },
  { match: /^ken$/i, vedicName: "Shuktimati (Ken)" },
  { match: /^sone river$/i, vedicName: "Shona / Hiranyavaha" },
  { match: /^ghaghara river$/i, vedicName: "Sarayu (Ghaghara)" },
  { match: /^gandak river$/i, vedicName: "Sadanira (Gandak)" },
  { match: /^gomati river$/i, vedicName: "Gomati" },
  { match: /^ramganga river$/i, vedicName: "Rathaspa (Ramganga)" },
  { match: /^kosi river$/i, vedicName: "Kausiki (Kosi)" },
  { match: /^zaskar or sura$/i, vedicName: "Zanskar" },
  { match: /^luni river$/i, vedicName: "Lavanavati (Luni)" },
  { match: /^brahmaputra river$/i, vedicName: "Lauhitya (Brahmaputra)" },
  { match: /^dihang\/siang river$/i, vedicName: "Lauhitya / Siang" },
  { match: /^narmada river$/i, vedicName: "Reva (Narmada)" },
  { match: /^tapi river$/i, vedicName: "Tapati (Tapi)" },
  { match: /^godavari river$/i, vedicName: "Godavari (Gautami)" },
  { match: /^krishna river$/i, vedicName: "Krishnavena (Krishna)" },
  { match: /^cauvery river$/i, vedicName: "Kaveri" },
  { match: /^mahanadi river$/i, vedicName: "Chitrotpala (Mahanadi)" },
  { match: /^sabarmati$/i, vedicName: "Shvabhramati (Sabarmati)" },
  { match: /^mahi river$/i, vedicName: "Mahati (Mahi)" },
  { match: /^sahibi \/ sabi$/i, vedicName: "Drishadvati (Sahibi)" },
];

export function getDisplayRiverName(
  nwicName: string,
  vedicMode: boolean,
  basin?: string
): string {
  if (!vedicMode) return nwicName;
  const trimmed = nwicName.trim();
  for (const rule of VEDIC_NAME_RULES) {
    if (rule.match.test(trimmed) && (!rule.basinMatch || rule.basinMatch.test(basin || ""))) {
      return rule.vedicName;
    }
  }
  return nwicName;
}

/**
 * Formats a clean Vedic / Classical river heading without nested or duplicated parentheticals.
 * e.g. ("Indus River", "Sindhu") -> "Sindhu (Indus)"
 *      ("Jhelum", "Vitasta (Jhelum)") -> "Vitasta (Jhelum)"
 *      ("Ganga River", "Ganga (Jahnavi)") -> "Ganga (Jahnavi)"
 */
export function formatVedicTitle(modernName: string, ancientOrVedic?: string): string {
  const baseModern = modernName
    .replace(/\s*\([^)]*\)\s*/g, " ")
    .replace(/\s+River$/i, "")
    .trim();
  const rawAncient = (ancientOrVedic || "").trim();
  if (!rawAncient) return modernName;

  // Pick the primary classical term (before any slash or parenthetical)
  const cleanAncient = rawAncient.replace(/\s*\([^)]*\)/g, "").trim();
  if (!cleanAncient) return modernName;

  if (cleanAncient.toLowerCase().includes(baseModern.toLowerCase())) {
    // Already contains the modern name (e.g. "Ganga / Jahnavi" or "Vitasta (Jhelum)")
    return rawAncient.includes("(") ? rawAncient : cleanAncient;
  }
  if (rawAncient.includes("(")) {
    return `${cleanAncient} (${baseModern})`;
  }
  return `${cleanAncient} (${baseModern})`;
}

/**
 * Rigvedic Sarasvati–Ghaggar–Hakra–Nara paleochannel path
 * (Adi Badri / Siwaliks -> Kurukshetra -> Kalibangan -> Cholistan -> Nara / Rann of Kutch)
 */
export const SARASWATI_PALEO_CHANNEL = new Float64Array([
  77.31, 30.43,
  77.08, 30.18,
  76.62, 30.08,
  76.12, 29.88,
  75.56, 29.68,
  74.98, 29.58,
  74.64, 29.53,
  74.13, 29.47,
  73.55, 29.22,
  72.65, 29.05,
  71.85, 28.88,
  71.30, 28.75,
  70.52, 27.95,
  69.75, 26.80,
  69.35, 25.55,
  69.25, 24.35,
]);

export function buildIVCSites(hydroIndex: HydroIndex): CuratedPOI[] {
  const rivers = Object.values(hydroIndex.rivers);
  const findKey = (re: RegExp) => rivers.find((r) => re.test(r.name))?.key || null;
  const ghaggarKey = findKey(/^ghaggh?ar$/i);
  const indusKey = findKey(/^indus river$/i);
  const raviKey = findKey(/^ravi$/i);
  const satlujKey = findKey(/^satluj river$/i);
  const sabarmatiKey = findKey(/^sabarmati$/i);
  const yamunaKey = findKey(/^yamuna river$/i);
  const luniKey = findKey(/^luni river$/i);

  const raw: Array<Omit<CuratedPOI, "category">> = [
    {
      id: "ivc_rakhigarhi",
      name: "Rakhigarhi",
      lon: 76.1136,
      lat: 29.2906,
      state: "Haryana",
      riverHint: "Drishadvati–Sarasvati Paleochannel",
      riverKey: ghaggarKey,
      subtitle: "Largest known IVC metropolis (~350 ha), Hisar",
    },
    {
      id: "ivc_kalibangan",
      name: "Kalibangan",
      lon: 74.1303,
      lat: 29.4744,
      state: "Rajasthan",
      riverHint: "Ghaggar–Sarasvati",
      riverKey: ghaggarKey,
      subtitle: "Early/Mature Harappan ploughed field & fire altars",
    },
    {
      id: "ivc_banawali",
      name: "Banawali",
      lon: 75.3917,
      lat: 29.5978,
      state: "Haryana",
      riverHint: "Ghaggar–Sarasvati",
      riverKey: ghaggarKey,
      subtitle: "Pre- & Mature Harappan fortified town, Fatehabad",
    },
    {
      id: "ivc_bhirrana",
      name: "Bhirrana",
      lon: 75.5486,
      lat: 29.5522,
      state: "Haryana",
      riverHint: "Ghaggar–Sarasvati",
      riverKey: ghaggarKey,
      subtitle: "Oldest known Hakra/Harappan occupation (~7th–5th millennium BCE)",
    },
    {
      id: "ivc_harappa",
      name: "Harappa",
      lon: 72.8667,
      lat: 30.629,
      state: "Punjab (Pakistan)",
      riverHint: "Parushni (Ravi)",
      riverKey: raviKey,
      subtitle: "Type site of the Indus Valley Civilization on old Ravi bed",
    },
    {
      id: "ivc_mohenjodaro",
      name: "Mohenjo-daro",
      lon: 68.1386,
      lat: 27.3242,
      state: "Sindh (Pakistan)",
      riverHint: "Sindhu (Indus)",
      riverKey: indusKey,
      subtitle: "UNESCO World Heritage Harappan citadel & Great Bath",
    },
    {
      id: "ivc_lothal",
      name: "Lothal",
      lon: 72.2494,
      lat: 22.5214,
      state: "Gujarat",
      riverHint: "Bhogavo–Sabarmati",
      riverKey: sabarmatiKey,
      subtitle: "Ancient Harappan tidal dockyard near Gulf of Khambhat",
    },
    {
      id: "ivc_dholavira",
      name: "Dholavira",
      lon: 70.2131,
      lat: 23.8867,
      state: "Gujarat",
      riverHint: "Luni / Khadir Bet (Rann of Kutch)",
      riverKey: luniKey,
      subtitle: "UNESCO World Heritage Harappan city & cascading water reservoirs",
    },
    {
      id: "ivc_ropar",
      name: "Ropar (Rupnagar)",
      lon: 76.5269,
      lat: 30.9686,
      state: "Punjab",
      riverHint: "Shutudri (Sutlej)",
      riverKey: satlujKey,
      subtitle: "First excavated Harappan site in independent India (Sutlej bank)",
    },
    {
      id: "ivc_alamgirpur",
      name: "Alamgirpur",
      lon: 77.4567,
      lat: 29.0056,
      state: "Uttar Pradesh",
      riverHint: "Hindon (Yamuna)",
      riverKey: yamunaKey,
      subtitle: "Easternmost Mature/Late Harappan settlement in Ganga-Yamuna Doab",
    },
  ];

  return raw.map((item) => ({ ...item, category: "ivc" as const }));
}
