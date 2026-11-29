import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  bboxesIntersect,
  clampCamera,
  clusterDams,
  computeRiverCascade,
  fitCameraToBBox,
  getViewportBBox,
  interpolateSpinePoint,
  minScreenDistanceToParts,
  pointInBBox,
  pointInFlatRings,
  pointToSegmentDistSq,
  projectLonLat,
  unprojectScreen,
} from "../src/map/geo";
import { getDisplayRiverName } from "../src/data/vedic";
import { CameraState, DamSlim, HydroIndex } from "../src/types";

const ROOT = process.cwd();
const hydroIndex: HydroIndex = JSON.parse(
  fs.readFileSync(path.join(ROOT, "public", "data", "hydro_index.json"), "utf8")
);
const dams: DamSlim[] = JSON.parse(
  fs.readFileSync(path.join(ROOT, "public", "maps", "dams_slim.json"), "utf8")
);

describe("Jal-Bharat Stage 3B: Map Math, Projection, Culling, Clustering & Cascade", () => {
  it("projects and unprojects lon/lat coordinates with < 1e-9 deg round-trip error", () => {
    const cam: CameraState = { centerLon: 82.6, centerLat: 22.6, scale: 18.5 };
    const samples: Array<[number, number]> = [
      [77.209, 28.6139], // Delhi
      [77.5771, 34.1526], // Leh
      [77.54, 8.08], // Kanyakumari
      [97.04, 28.23], // Kibithu
      [68.96, 22.24], // Dwarka
      [81.32, 31.26], // Tibet Bokhar Chu
      [90.65, 22.35], // Meghna Estuary
    ];
    for (const [lon, lat] of samples) {
      const [sx, sy] = projectLonLat(lon, lat, cam, 360, 800);
      const [lon2, lat2] = unprojectScreen(sx, sy, cam, 360, 800);
      expect(Math.abs(lon2 - lon)).toBeLessThan(1e-9);
      expect(Math.abs(lat2 - lat)).toBeLessThan(1e-9);
    }
  });

  it("supports expanded transboundary pan bounds (lon 64..100, lat 5..39) and rejects out-of-bounds drift", () => {
    // Valid Tibet / Pakistan / Bangladesh camera positions must not be clamped back inside India
    const tibetCam = clampCamera({ centerLon: 94.5, centerLat: 29.5, scale: 28 }, 360, 800);
    expect(tibetCam.centerLon).toBeCloseTo(94.5, 4);
    expect(tibetCam.centerLat).toBeCloseTo(29.5, 4);

    const pakCam = clampCamera({ centerLon: 67.5, centerLat: 25.0, scale: 28 }, 360, 800);
    expect(pakCam.centerLon).toBeCloseTo(67.5, 4);
    expect(pakCam.centerLat).toBeCloseTo(25.0, 4);

    // Extreme coordinates outside [64..100, 5..39] are clamped
    const extremeLow = clampCamera({ centerLon: 40, centerLat: -10, scale: 2 }, 360, 800);
    expect(extremeLow.centerLon).toBe(64);
    expect(extremeLow.centerLat).toBe(5);
    expect(extremeLow.scale).toBeGreaterThanOrEqual(360 / 38);

    const extremeHigh = clampCamera({ centerLon: 120, centerLat: 55, scale: 5000 }, 360, 800);
    expect(extremeHigh.centerLon).toBe(100);
    expect(extremeHigh.centerLat).toBe(39);
    expect(extremeHigh.scale).toBe(1800);
  });

  it("performs accurate viewport frustum culling and fitCameraToBBox", () => {
    const cam = fitCameraToBBox([75, 8.2, 77.6, 12.2], 360, 800, 24, 0.04);
    const viewBox = getViewportBBox(cam, 360, 800, 0);
    expect(bboxesIntersect(viewBox, [75.8, 9.5, 76.8, 10.8])).toBe(true); // Kerala / Periyar visible
    expect(bboxesIntersect(viewBox, [78, 25, 84, 30])).toBe(false); // Ganga plain culled
    expect(pointInBBox(76.2, 10.1, viewBox)).toBe(true);
    expect(pointInBBox(77.2, 28.6, viewBox)).toBe(false);
  });

  it("computes exact geometric segment and polygon hit distances", () => {
    expect(pointToSegmentDistSq(5, 3, 0, 0, 10, 0)).toBe(9);
    expect(pointToSegmentDistSq(14, 3, 0, 0, 10, 0)).toBe(25);

    const cam: CameraState = { centerLon: 80, centerLat: 25, scale: 20 };
    const line = new Float64Array([78, 25, 82, 25]);
    const [sx, sy] = projectLonLat(80, 25, cam, 360, 800);
    expect(minScreenDistanceToParts(sx, sy + 7, [line], cam, 360, 800)).toBeCloseTo(7, 4);
    expect(minScreenDistanceToParts(sx, sy + 28, [line], cam, 360, 800)).toBeCloseTo(28, 4);

    const square = new Float64Array([75, 20, 80, 20, 80, 25, 75, 25, 75, 20]);
    expect(pointInFlatRings(77.5, 22.5, [square])).toBe(true);
    expect(pointInFlatRings(82.5, 22.5, [square])).toBe(false);
  });

  it("clusters 5,600 CWC dams at low/medium zoom and expands to individual dams at deep zoom", () => {
    const overviewCam: CameraState = { centerLon: 79.0, centerLat: 21.0, scale: 12 };
    const low = clusterDams(dams, overviewCam, 360, 800, 44, 140);
    expect(low.clusters.length).toBeGreaterThan(20);
    const clusteredTotal =
      low.clusters.reduce((s, c) => s + c.count, 0) + low.singles.length;
    expect(clusteredTotal).toBe(5600);

    // Deep zoom around Maharashtra (> 140 px/deg) turns off clustering cleanly
    const deepCam: CameraState = { centerLon: 74.5, centerLat: 19.0, scale: 180 };
    const deep = clusterDams(dams, deepCam, 360, 800, 44, 140);
    expect(deep.clusters.length).toBe(0);
    expect(deep.singles.length).toBeGreaterThan(0);
  });

  it("builds accurate 4-tier DAG cascades including tributaries, downstream paths, and distributaries", () => {
    const rivers = Object.values(hydroIndex.rivers);
    const beas = rivers.find((r) => /^beas river$/i.test(r.name) && /indus/i.test(r.basin))!;
    const satluj = rivers.find((r) => /^satluj river$/i.test(r.name) && /indus/i.test(r.basin))!;
    const chenab = rivers.find((r) => /^chenab$/i.test(r.name) && /indus/i.test(r.basin))!;
    const indus = rivers.find((r) => /^indus river$/i.test(r.name) && /indus/i.test(r.basin))!;
    const jhelum = rivers.find((r) => /^jhelum$/i.test(r.name) && /indus/i.test(r.basin))!;

    const beasCascade = computeRiverCascade(beas.key, hydroIndex, true)!;
    expect(beasCascade.selected.has(beas.key)).toBe(true);
    expect(beasCascade.downstream.has(satluj.key)).toBe(true);
    expect(beasCascade.downstream.has(chenab.key)).toBe(true);
    expect(beasCascade.downstream.has(indus.key)).toBe(true);
    expect(beasCascade.system.has(jhelum.key)).toBe(true);

    // When fullSystem is OFF, system siblings are excluded while upstream/downstream stay
    const partialCascade = computeRiverCascade(beas.key, hydroIndex, false)!;
    expect(partialCascade.system.size).toBe(0);
    expect(partialCascade.downstream.has(indus.key)).toBe(true);

    // On Ganga, Padma & Hooghly are downstream distributaries, while Yamuna & Chambal are upstream tributaries
    const ganga = rivers.find((r) => /^ganga river$/i.test(r.name) && /^ganga$/i.test(r.basin))!;
    const yamuna = rivers.find((r) => /^yamuna river$/i.test(r.name) && /^ganga$/i.test(r.basin))!;
    const chambal = rivers.find((r) => /^chambal river$/i.test(r.name) && /^ganga$/i.test(r.basin))!;
    const hooghly = rivers.find((r) => /^hooghly river$/i.test(r.name) && /^ganga$/i.test(r.basin))!;
    const gangaCascade = computeRiverCascade(ganga.key, hydroIndex, true)!;
    expect(gangaCascade.upstream.has(yamuna.key)).toBe(true);
    expect(gangaCascade.upstream.has(chambal.key)).toBe(true);
    expect(gangaCascade.downstream.has(hooghly.key)).toBe(true);
  });

  it("supports Vedic/Classical river names and Follow-the-Drop spine interpolation", () => {
    expect(getDisplayRiverName("Indus River", true)).toBe("Sindhu");
    expect(getDisplayRiverName("Jhelum", true)).toBe("Vitasta (Jhelum)");
    expect(getDisplayRiverName("Satluj River", true)).toBe("Shutudri (Sutlej)");
    expect(getDisplayRiverName("Ghagghar", true)).toBe("Sarasvati (Ghaggar)");
    expect(getDisplayRiverName("Indus River", false)).toBe("Indus River");

    const ganga = Object.values(hydroIndex.rivers).find(
      (r) => /^ganga river$/i.test(r.name) && /^ganga$/i.test(r.basin)
    )!;
    const p0 = interpolateSpinePoint(ganga.spine, 0)!;
    const p50 = interpolateSpinePoint(ganga.spine, 50)!;
    const p100 = interpolateSpinePoint(ganga.spine, 100)!;
    expect(p0[0]).toBeCloseTo(ganga.spine[0][0], 4);
    expect(p100[0]).toBeCloseTo(ganga.spine[ganga.spine.length - 1][0], 4);
    expect(p50[0]).toBeGreaterThan(p0[0]);
    expect(p50[0]).toBeLessThan(p100[0]);
  });
});
