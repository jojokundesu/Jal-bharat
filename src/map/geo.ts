import {
  BBox,
  CameraState,
  DamCluster,
  DamSlim,
  HydroIndex,
  RiverCascade,
} from "../types";

export const RAD_TO_DEG = 180 / Math.PI;
export const DEG_TO_RAD = Math.PI / 180;

/** Expanded transboundary pan bounds: covers Tibet/China, Nepal, Bhutan, Pakistan, Bangladesh */
export const INDIA_PAN_BOUNDS: BBox = [64, 5, 100, 39];

export const DEFAULT_CAMERA: CameraState = {
  centerLon: 82.6,
  centerLat: 22.6,
  scale: 13.5,
};

export function mercatorY(lat: number): number {
  const clamped = Math.max(-85, Math.min(85, lat));
  return RAD_TO_DEG * Math.log(Math.tan(Math.PI / 4 + (clamped * DEG_TO_RAD) / 2));
}

export function inverseMercatorY(y: number): number {
  return 2 * RAD_TO_DEG * Math.atan(Math.exp(y * DEG_TO_RAD)) - 90;
}

/** Project [lon, lat] -> screen [x, y] */
export function projectLonLat(
  lon: number,
  lat: number,
  cam: CameraState,
  viewW: number,
  viewH: number
): [number, number] {
  const sx = viewW * 0.5 + (lon - cam.centerLon) * cam.scale;
  const sy = viewH * 0.5 - (mercatorY(lat) - mercatorY(cam.centerLat)) * cam.scale;
  return [sx, sy];
}

/** Unproject screen [x, y] -> [lon, lat] */
export function unprojectScreen(
  sx: number,
  sy: number,
  cam: CameraState,
  viewW: number,
  viewH: number
): [number, number] {
  const lon = cam.centerLon + (sx - viewW * 0.5) / cam.scale;
  const my = mercatorY(cam.centerLat) - (sy - viewH * 0.5) / cam.scale;
  const lat = inverseMercatorY(my);
  return [lon, lat];
}

export function minScaleForViewport(viewW: number, viewH: number): number {
  const wScale = viewW / 38;
  const hScale = viewH / 38;
  return Math.max(6, Math.min(wScale, hScale));
}

export function fitCameraToBBox(
  bbox: BBox,
  viewW: number,
  viewH: number,
  paddingPx = 36,
  upperBiasRatio = 0
): CameraState {
  const [minLon, minLat, maxLon, maxLat] = bbox;
  const lonSpan = Math.max(0.25, maxLon - minLon);
  const myMin = mercatorY(minLat);
  const myMax = mercatorY(maxLat);
  const mySpan = Math.max(0.25, myMax - myMin);

  const availW = Math.max(120, viewW - paddingPx * 2);
  const availH = Math.max(120, viewH - paddingPx * 2);
  const scale = Math.max(
    minScaleForViewport(viewW, viewH),
    Math.min(1800, Math.min(availW / lonSpan, availH / mySpan))
  );

  const centerLon = (minLon + maxLon) * 0.5;
  const midMy = (myMin + myMax) * 0.5 - upperBiasRatio * (viewH / scale);
  const centerLat = inverseMercatorY(midMy);

  return clampCamera({ centerLon, centerLat, scale }, viewW, viewH);
}

export function clampCamera(
  cam: CameraState,
  viewW: number,
  viewH: number
): CameraState {
  const minScale = minScaleForViewport(viewW, viewH);
  const scale = Math.max(minScale, Math.min(1800, cam.scale));
  const centerLon = Math.max(INDIA_PAN_BOUNDS[0], Math.min(INDIA_PAN_BOUNDS[2], cam.centerLon));
  const centerLat = Math.max(INDIA_PAN_BOUNDS[1], Math.min(INDIA_PAN_BOUNDS[3], cam.centerLat));
  return { centerLon, centerLat, scale };
}

export function getViewportBBox(
  cam: CameraState,
  viewW: number,
  viewH: number,
  padPx = 24
): BBox {
  const [minLon, maxLat] = unprojectScreen(-padPx, -padPx, cam, viewW, viewH);
  const [maxLon, minLat] = unprojectScreen(viewW + padPx, viewH + padPx, cam, viewW, viewH);
  return [minLon, minLat, maxLon, maxLat];
}

export function bboxesIntersect(a: BBox, b: BBox): boolean {
  return a[2] >= b[0] && a[0] <= b[2] && a[3] >= b[1] && a[1] <= b[3];
}

export function pointInBBox(lon: number, lat: number, b: BBox): boolean {
  return lon >= b[0] && lon <= b[2] && lat >= b[1] && lat <= b[3];
}

export function pointToSegmentDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 0) {
    const ux = px - ax;
    const uy = py - ay;
    return ux * ux + uy * uy;
  }
  let t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  const ex = px - cx;
  const ey = py - cy;
  return ex * ex + ey * ey;
}

/** Minimum screen-space distance (px) from tap (tx, ty) to flat Float64Array line parts */
export function minScreenDistanceToParts(
  tx: number,
  ty: number,
  parts: Float64Array[],
  cam: CameraState,
  viewW: number,
  viewH: number
): number {
  const halfW = viewW * 0.5;
  const halfH = viewH * 0.5;
  const camMy = mercatorY(cam.centerLat);
  const scale = cam.scale;
  const cLon = cam.centerLon;

  let bestSq = Infinity;
  for (let p = 0; p < parts.length; p++) {
    const pts = parts[p];
    if (pts.length < 4) continue;
    let prevX = halfW + (pts[0] - cLon) * scale;
    let prevY = halfH - (mercatorY(pts[1]) - camMy) * scale;
    for (let i = 2; i < pts.length; i += 2) {
      const curX = halfW + (pts[i] - cLon) * scale;
      const curY = halfH - (mercatorY(pts[i + 1]) - camMy) * scale;
      // Fast segment bbox reject (44px margin)
      if (
        !(
          (prevX < tx - 44 && curX < tx - 44) ||
          (prevX > tx + 44 && curX > tx + 44) ||
          (prevY < ty - 44 && curY < ty - 44) ||
          (prevY > ty + 44 && curY > ty + 44)
        )
      ) {
        const dSq = pointToSegmentDistSq(tx, ty, prevX, prevY, curX, curY);
        if (dSq < bestSq) bestSq = dSq;
      }
      prevX = curX;
      prevY = curY;
    }
  }
  return Math.sqrt(bestSq);
}

export function pointInRingFlat(lon: number, lat: number, ring: Float64Array): boolean {
  let inside = false;
  const n = ring.length;
  for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
    const xi = ring[i];
    const yi = ring[i + 1];
    const xj = ring[j];
    const yj = ring[j + 1];
    const intersect =
      yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi || 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function pointInFlatRings(lon: number, lat: number, rings: Float64Array[]): boolean {
  for (let r = 0; r < rings.length; r++) {
    if (pointInRingFlat(lon, lat, rings[r])) return true;
  }
  return false;
}

/**
 * Fast 44px screen-grid dam clustering for 5,600 CWC dams.
 * Returns clusters (count >= 2 at low/medium zoom) and individual singles.
 */
export function clusterDams(
  dams: DamSlim[],
  cam: CameraState,
  viewW: number,
  viewH: number,
  cellSizePx = 44,
  disableClusteringScale = 140
): { clusters: DamCluster[]; singles: Array<{ dam: DamSlim; sx: number; sy: number }> } {
  const viewBBox = getViewportBBox(cam, viewW, viewH, 32);
  const halfW = viewW * 0.5;
  const halfH = viewH * 0.5;
  const camMy = mercatorY(cam.centerLat);
  const scale = cam.scale;
  const cLon = cam.centerLon;

  if (scale >= disableClusteringScale) {
    const singles: Array<{ dam: DamSlim; sx: number; sy: number }> = [];
    for (let i = 0; i < dams.length; i++) {
      const d = dams[i];
      if (!pointInBBox(d.lon, d.lat, viewBBox)) continue;
      const sx = halfW + (d.lon - cLon) * scale;
      const sy = halfH - (mercatorY(d.lat) - camMy) * scale;
      singles.push({ dam: d, sx, sy });
    }
    return { clusters: [], singles };
  }

  const buckets = new Map<string, DamSlim[]>();
  for (let i = 0; i < dams.length; i++) {
    const d = dams[i];
    if (!pointInBBox(d.lon, d.lat, viewBBox)) continue;
    const sx = halfW + (d.lon - cLon) * scale;
    const sy = halfH - (mercatorY(d.lat) - camMy) * scale;
    const cx = Math.floor(sx / cellSizePx);
    const cy = Math.floor(sy / cellSizePx);
    const key = `${cx}_${cy}`;
    let arr = buckets.get(key);
    if (!arr) {
      arr = [];
      buckets.set(key, arr);
    }
    arr.push(d);
  }

  const clusters: DamCluster[] = [];
  const singles: Array<{ dam: DamSlim; sx: number; sy: number }> = [];

  for (const list of buckets.values()) {
    if (list.length === 1) {
      const d = list[0];
      singles.push({
        dam: d,
        sx: halfW + (d.lon - cLon) * scale,
        sy: halfH - (mercatorY(d.lat) - camMy) * scale,
      });
    } else {
      let sumLon = 0;
      let sumLat = 0;
      let minLon = Infinity;
      let minLat = Infinity;
      let maxLon = -Infinity;
      let maxLat = -Infinity;
      for (let i = 0; i < list.length; i++) {
        const d = list[i];
        sumLon += d.lon;
        sumLat += d.lat;
        if (d.lon < minLon) minLon = d.lon;
        if (d.lat < minLat) minLat = d.lat;
        if (d.lon > maxLon) maxLon = d.lon;
        if (d.lat > maxLat) maxLat = d.lat;
      }
      const lon = sumLon / list.length;
      const lat = sumLat / list.length;
      clusters.push({
        count: list.length,
        lon,
        lat,
        sx: halfW + (lon - cLon) * scale,
        sy: halfH - (mercatorY(lat) - camMy) * scale,
        bbox: [minLon, minLat, maxLon, maxLat],
        dams: list,
      });
    }
  }

  return { clusters, singles };
}

function isDistributary(riverKey: string, hydroIndex: HydroIndex): boolean {
  const r = hydroIndex.rivers[riverKey];
  if (!r) return false;
  return Boolean(r.confluenceText && /^distributary of/i.test(r.confluenceText));
}

/**
 * 4-Tier Hydrological Cascade Calculation from hydro_index.json DAG:
 * 1) selected: tapped river
 * 2) upstream: recursive upstream tributaries feeding into selected
 * 3) downstream: downstream path to ocean / inland sink (plus distributaries when flowing out)
 * 4) system: remaining connected rivers sharing the same rootKey
 */
export function computeRiverCascade(
  riverKey: string,
  hydroIndex: HydroIndex,
  includeFullSystem = true
): RiverCascade | null {
  const start = hydroIndex.rivers[riverKey];
  if (!start) return null;

  const selected = new Set<string>([riverKey]);
  const upstream = new Set<string>();
  const downstream = new Set<string>();
  const system = new Set<string>();

  // Helper: collect recursive upstream feeders (excluding distributary outflows)
  const collectUpstream = (key: string, into: Set<string>, skipSelf = true) => {
    const queue = [key];
    const visited = new Set<string>();
    while (queue.length) {
      const k = queue.shift()!;
      if (visited.has(k)) continue;
      visited.add(k);
      if (!skipSelf || k !== key) {
        if (!selected.has(k) && !downstream.has(k)) into.add(k);
      }
      const node = hydroIndex.rivers[k];
      if (!node) continue;
      for (const ck of node.childrenKeys) {
        if (!isDistributary(ck, hydroIndex)) {
          queue.push(ck);
        }
      }
      // If current node is itself a distributary (e.g. Hooghly -> Bhagirathi Lower -> Ganga),
      // its parent is an upstream feeder!
      if (isDistributary(k, hydroIndex) && node.parentKey) {
        queue.push(node.parentKey);
      }
    }
  };

  // Helper: collect downstream path (walking parentKey for tributaries, or distributary outflows)
  const collectDownstream = () => {
    // Walk parent chain while NOT stepping onto an upstream feeder of a distributary
    let cur = start;
    const seen = new Set<string>([riverKey]);
    while (cur.parentKey && !isDistributary(cur.key, hydroIndex)) {
      const p = hydroIndex.rivers[cur.parentKey];
      if (!p || seen.has(p.key)) break;
      seen.add(p.key);
      downstream.add(p.key);
      cur = p;
    }

    // Collect distributaries branching downstream off selected or its downstream terminal stem
    const distQueue = [riverKey, ...downstream];
    while (distQueue.length) {
      const dk = distQueue.shift()!;
      const node = hydroIndex.rivers[dk];
      if (!node) continue;
      for (const ck of node.childrenKeys) {
        if (isDistributary(ck, hydroIndex) && !selected.has(ck) && !downstream.has(ck)) {
          downstream.add(ck);
          distQueue.push(ck);
        }
      }
    }
  };

  collectDownstream();
  collectUpstream(riverKey, upstream, true);

  if (includeFullSystem) {
    const rootKey = start.rootKey;
    for (const r of Object.values(hydroIndex.rivers)) {
      if (
        r.rootKey === rootKey &&
        !selected.has(r.key) &&
        !upstream.has(r.key) &&
        !downstream.has(r.key)
      ) {
        system.add(r.key);
      }
    }
  }

  const allActive = new Set<string>([
    ...selected,
    ...upstream,
    ...downstream,
    ...system,
  ]);

  return {
    selectedKey: riverKey,
    selected,
    upstream,
    downstream,
    system,
    allActive,
  };
}

/** Interpolate [lon, lat] at pct in [0, 100] along a river spine */
export function interpolateSpinePoint(
  spine: [number, number][],
  pct: number
): [number, number] | null {
  if (!spine.length) return null;
  if (spine.length === 1) return spine[0];
  const clamped = Math.max(0, Math.min(100, pct)) / 100;

  let totalLen = 0;
  const segLens: number[] = [];
  for (let i = 1; i < spine.length; i++) {
    const l = Math.hypot(spine[i][0] - spine[i - 1][0], spine[i][1] - spine[i - 1][1]);
    segLens.push(l);
    totalLen += l;
  }
  if (totalLen <= 0) return spine[0];

  const target = clamped * totalLen;
  let acc = 0;
  for (let i = 0; i < segLens.length; i++) {
    const l = segLens[i];
    if (acc + l >= target) {
      const t = l > 0 ? (target - acc) / l : 0;
      const a = spine[i];
      const b = spine[i + 1];
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }
    acc += l;
  }
  return spine[spine.length - 1];
}

/** Kilometers per degree of longitude at given latitude */
export function kmPerLonDegAtLat(lat: number): number {
  return 111.32 * Math.cos(lat * DEG_TO_RAD);
}
