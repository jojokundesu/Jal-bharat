import { ThemeId } from "../types";

export interface ThemePalette {
  id: ThemeId;
  oceanInner: string;
  oceanOuter: string;
  graticule: string;
  landFill: string;
  landStroke: string;
  stateFillHover: string;
  stateBorder: string;
  stateHighlightFill: string;
  stateHighlightStroke: string;
  districtBorder: string;
  districtHighlightFill: string;
  districtHighlightStroke: string;
  basinPalette: string[];
  riverBase: string;
  riverMinor: string;
  riverDimmed: string;
  cascadeSelected: string;
  cascadeUpstream: string;
  cascadeDownstream: string;
  cascadeSystem: string;
  pulseDot: string;
  transboundaryMuted: string;
  transboundaryActive: string;
  vedicSaraswati: string;
  ramsarFill: string;
  ramsarStroke: string;
  ramsarActive: string;
  damDot: string;
  damStroke: string;
  damClusterBg: string;
  damClusterBorder: string;
  damClusterText: string;
  glacialFill: string;
  glacialStroke: string;
  linkLine: string;
  poiColors: {
    glacier: string;
    confluence: string;
    sacred: string;
    waterfall: string;
    ivc: string;
  };
  cityDotTier1: string;
  cityDotTier2: string;
  labelRiver: string;
  labelRiverHalo: string;
  labelCascade: string;
  labelCity: string;
  labelState: string;
  labelStateHalo: string;
  labelDistrict: string;
  labelPoi: string;
  scaleBarBg: string;
  scaleBarStroke: string;
  scaleBarText: string;
  compassBg: string;
  compassStroke: string;
  compassAccent: string;
  dropMarkerFill: string;
  dropMarkerStroke: string;
}

export const PALETTES: Record<ThemeId, ThemePalette> = {
  daylight: {
    id: "daylight",
    oceanInner: "#d9eaf2",
    oceanOuter: "#bfd7e5",
    graticule: "rgba(56, 98, 128, 0.14)",
    landFill: "#f5efde",
    landStroke: "#8e8368",
    stateFillHover: "#efe6ce",
    stateBorder: "rgba(116, 103, 76, 0.58)",
    stateHighlightFill: "rgba(216, 179, 102, 0.14)",
    stateHighlightStroke: "rgba(154, 102, 32, 0.65)",
    districtBorder: "rgba(130, 118, 92, 0.28)",
    districtHighlightFill: "rgba(16, 145, 168, 0.14)",
    districtHighlightStroke: "rgba(12, 110, 132, 0.55)",
    basinPalette: [
      "rgba(59, 130, 246, 0.11)",
      "rgba(16, 185, 129, 0.11)",
      "rgba(245, 158, 11, 0.11)",
      "rgba(139, 92, 246, 0.11)",
      "rgba(236, 72, 153, 0.10)",
      "rgba(20, 184, 166, 0.11)",
      "rgba(249, 115, 22, 0.10)",
      "rgba(99, 102, 241, 0.11)",
    ],
    riverBase: "#1d5fa7",
    riverMinor: "rgba(44, 107, 168, 0.62)",
    riverDimmed: "rgba(38, 86, 140, 0.24)",
    cascadeSelected: "#0891b2",
    cascadeUpstream: "#1d4ed8",
    cascadeDownstream: "#d97706",
    cascadeSystem: "#0d9488",
    pulseDot: "#ffffff",
    transboundaryMuted: "rgba(42, 92, 138, 0.50)",
    transboundaryActive: "#0f766e",
    vedicSaraswati: "#b45309",
    ramsarFill: "rgba(5, 150, 105, 0.28)",
    ramsarStroke: "#047857",
    ramsarActive: "#065f46",
    damDot: "#b91c1c",
    damStroke: "#ffffff",
    damClusterBg: "#b91c1c",
    damClusterBorder: "#fef2f2",
    damClusterText: "#ffffff",
    glacialFill: "rgba(14, 165, 233, 0.42)",
    glacialStroke: "#0369a1",
    linkLine: "#7c3aed",
    poiColors: {
      glacier: "#0284c7",
      confluence: "#0d9488",
      sacred: "#c2410c",
      waterfall: "#2563eb",
      ivc: "#92400e",
    },
    cityDotTier1: "#1f2937",
    cityDotTier2: "#4b5563",
    labelRiver: "#144174",
    labelRiverHalo: "rgba(245, 239, 222, 0.90)",
    labelCascade: "#0b3c49",
    labelCity: "#1e293b",
    labelState: "rgba(74, 63, 45, 0.72)",
    labelStateHalo: "rgba(245, 239, 222, 0.85)",
    labelDistrict: "rgba(55, 65, 81, 0.76)",
    labelPoi: "#431407",
    scaleBarBg: "rgba(255, 251, 240, 0.86)",
    scaleBarStroke: "#3f382a",
    scaleBarText: "#272219",
    compassBg: "rgba(255, 251, 240, 0.88)",
    compassStroke: "#5d523d",
    compassAccent: "#b91c1c",
    dropMarkerFill: "#06b6d4",
    dropMarkerStroke: "#083344",
  },

  neon: {
    id: "neon",
    oceanInner: "#0b1a2e",
    oceanOuter: "#050b16",
    graticule: "rgba(56, 189, 248, 0.11)",
    landFill: "#101b2d",
    landStroke: "#3b5274",
    stateFillHover: "#152339",
    stateBorder: "rgba(100, 130, 175, 0.42)",
    stateHighlightFill: "rgba(56, 189, 248, 0.10)",
    stateHighlightStroke: "rgba(125, 211, 252, 0.65)",
    districtBorder: "rgba(85, 114, 158, 0.25)",
    districtHighlightFill: "rgba(34, 211, 238, 0.13)",
    districtHighlightStroke: "rgba(34, 211, 238, 0.58)",
    basinPalette: [
      "rgba(56, 189, 248, 0.12)",
      "rgba(52, 211, 153, 0.12)",
      "rgba(251, 191, 36, 0.11)",
      "rgba(167, 139, 250, 0.12)",
      "rgba(244, 114, 182, 0.11)",
      "rgba(45, 212, 191, 0.12)",
      "rgba(251, 146, 60, 0.11)",
      "rgba(129, 140, 248, 0.12)",
    ],
    riverBase: "#38bdf8",
    riverMinor: "rgba(56, 189, 248, 0.56)",
    riverDimmed: "rgba(56, 189, 248, 0.20)",
    cascadeSelected: "#22d3ee",
    cascadeUpstream: "#60a5fa",
    cascadeDownstream: "#fbbf24",
    cascadeSystem: "#2dd4bf",
    pulseDot: "#ffffff",
    transboundaryMuted: "rgba(125, 211, 252, 0.48)",
    transboundaryActive: "#2dd4bf",
    vedicSaraswati: "#fbbf24",
    ramsarFill: "rgba(52, 211, 153, 0.30)",
    ramsarStroke: "#34d399",
    ramsarActive: "#6ee7b7",
    damDot: "#fb7185",
    damStroke: "#090f1a",
    damClusterBg: "#e11d48",
    damClusterBorder: "#ffe4e6",
    damClusterText: "#ffffff",
    glacialFill: "rgba(103, 232, 249, 0.45)",
    glacialStroke: "#67e8f9",
    linkLine: "#c084fc",
    poiColors: {
      glacier: "#67e8f9",
      confluence: "#2dd4bf",
      sacred: "#fb923c",
      waterfall: "#60a5fa",
      ivc: "#fbbf24",
    },
    cityDotTier1: "#e2e8f0",
    cityDotTier2: "#94a3b8",
    labelRiver: "#7dd3fc",
    labelRiverHalo: "rgba(9, 17, 30, 0.90)",
    labelCascade: "#f8fafc",
    labelCity: "#e2e8f0",
    labelState: "rgba(148, 173, 206, 0.68)",
    labelStateHalo: "rgba(9, 17, 30, 0.85)",
    labelDistrict: "rgba(148, 210, 232, 0.80)",
    labelPoi: "#fde68a",
    scaleBarBg: "rgba(10, 19, 34, 0.85)",
    scaleBarStroke: "#94a3b8",
    scaleBarText: "#e2e8f0",
    compassBg: "rgba(10, 19, 34, 0.88)",
    compassStroke: "#64748b",
    compassAccent: "#fb7185",
    dropMarkerFill: "#22d3ee",
    dropMarkerStroke: "#ffffff",
  },
};
