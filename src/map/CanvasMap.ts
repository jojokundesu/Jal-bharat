import { PALETTES, ThemePalette } from "../theme/palettes";
import { getDisplayRiverName, SARASWATI_PALEO_CHANNEL } from "../data/vedic";
import {
  BBox,
  CameraState,
  CuratedPOI,
  DamCluster,
  DamSlim,
  DistrictFeature,
  GlacialLake,
  HitCandidate,
  LayerToggles,
  Lod1BasinIndexEntry,
  Lod1Feature,
  MajorRiverFeature,
  RamsarSite,
  RiverCascade,
  RiverEntity,
  SelectionTarget,
  StartupDataBundle,
  ThemeId,
  TransboundaryExtension,
} from "../types";
import {
  bboxesIntersect,
  clampCamera,
  clusterDams,
  computeRiverCascade,
  DEFAULT_CAMERA,
  fitCameraToBBox,
  getViewportBBox,
  interpolateSpinePoint,
  kmPerLonDegAtLat,
  mercatorY,
  minScreenDistanceToParts,
  pointInBBox,
  pointInFlatRings,
  projectLonLat,
  unprojectScreen,
} from "./geo";
import { HydroMapLoader } from "../data/mapLoader";

interface LabelBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface DropMarkerState {
  riverKey: string;
  pct: number;
}

interface CameraAnimation {
  from: CameraState;
  to: CameraState;
  startMs: number;
  durationMs: number;
}

export interface CanvasMapCallbacks {
  onSelect?: (target: SelectionTarget | null, cascade: RiverCascade | null) => void;
  onCameraChange?: (cam: CameraState) => void;
  onLoadingToast?: (msg: string | null) => void;
}

export class CanvasMap {
  private baseCanvas: HTMLCanvasElement;
  private dynCanvas: HTMLCanvasElement;
  private baseCtx: CanvasRenderingContext2D;
  private dynCtx: CanvasRenderingContext2D;

  private data: StartupDataBundle;
  private loader: HydroMapLoader;
  private callbacks: CanvasMapCallbacks;

  private districts: DistrictFeature[] = [];
  private dams: DamSlim[] = [];
  private glacialLakes: GlacialLake[] = [];
  private lod1Index: Lod1BasinIndexEntry[] = [];
  private lod1LoadedSlugs = new Map<string, Lod1Feature[]>();
  private lod1Requested = new Set<string>();

  private viewW = 360;
  private viewH = 800;
  private dpr = 1;
  private interacting = false;

  private cam: CameraState = { ...DEFAULT_CAMERA };
  private camAnim: CameraAnimation | null = null;
  private themeId: ThemeId = "daylight";
  private toggles: LayerToggles = {
    ramsar: true,
    dams: false,
    glacial: false,
    links: false,
    cities: true,
    basins: false,
    minorStreams: true,
    transboundary: true,
    fullSystem: true,
    vedicMode: false,
  };

  private selection: SelectionTarget | null = null;
  private cascade: RiverCascade | null = null;
  private highlightedDistrictCodes = new Set<string>();
  private highlightedDistrictNames = new Set<string>();
  private highlightedStates = new Set<string>();
  private linkedRamsarIds = new Set<string>();
  private linkedPoiIds = new Set<string>();

  private visibleDamClusters: DamCluster[] = [];
  private visibleDamSingles: Array<{ dam: DamSlim; sx: number; sy: number }> = [];
  private dropState: DropMarkerState | null = null;

  private baseDirty = true;
  private dynDirty = true;
  private rafId: number | null = null;
  private districtsInitTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;
  private flowPhase = 0;
  private lastFrameMs = 0;
  private labelsHidden = false;

  // Reusable projection buffers for zero GC per vertex
  private readonly tmpOccupied: LabelBox[] = [];

  constructor(
    baseCanvas: HTMLCanvasElement,
    dynCanvas: HTMLCanvasElement,
    data: StartupDataBundle,
    loader: HydroMapLoader,
    callbacks: CanvasMapCallbacks = {}
  ) {
    this.baseCanvas = baseCanvas;
    this.dynCanvas = dynCanvas;
    const bCtx = baseCanvas.getContext("2d");
    const dCtx = dynCanvas.getContext("2d");
    if (!bCtx || !dCtx) {
      throw new Error("2D canvas context unavailable");
    }
    this.baseCtx = bCtx;
    this.dynCtx = dCtx;
    this.data = data;
    this.loader = loader;
    this.callbacks = callbacks;

    this.resize(baseCanvas.clientWidth || 360, baseCanvas.clientHeight || 800);
    this.resetView(false);
    this.scheduleRender();

    // Silently pre-load Survey of India districts right after first paint
    this.districtsInitTimer = setTimeout(() => {
      this.districtsInitTimer = null;
      if (!this.destroyed) void this.ensureDistricts(true);
    }, 350);
  }

  destroy(): void {
    this.destroyed = true;
    if (this.districtsInitTimer !== null) {
      clearTimeout(this.districtsInitTimer);
      this.districtsInitTimer = null;
    }
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  getCamera(): CameraState {
    return { ...this.cam };
  }

  getSize(): { width: number; height: number } {
    return { width: this.viewW, height: this.viewH };
  }

  getToggles(): LayerToggles {
    return { ...this.toggles };
  }

  getTheme(): ThemeId {
    return this.themeId;
  }

  getSelection(): { target: SelectionTarget | null; cascade: RiverCascade | null } {
    return { target: this.selection, cascade: this.cascade };
  }

  getPalette(): ThemePalette {
    return PALETTES[this.themeId];
  }

  resize(width: number, height: number): void {
    this.viewW = Math.max(100, Math.floor(width));
    this.viewH = Math.max(100, Math.floor(height));
    this.applyCanvasResolution();
    this.cam = clampCamera(this.cam, this.viewW, this.viewH);
    this.baseDirty = true;
    this.dynDirty = true;
    this.scheduleRender();
  }

  setInteracting(active: boolean): void {
    if (this.interacting === active) return;
    this.interacting = active;
    this.applyCanvasResolution();
    this.baseDirty = true;
    this.dynDirty = true;
    this.scheduleRender();
  }

  private applyCanvasResolution(): void {
    const rawDpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    this.dpr = this.interacting ? Math.min(rawDpr, 1.25) : Math.min(rawDpr, 2);
    const pxW = Math.round(this.viewW * this.dpr);
    const pxH = Math.round(this.viewH * this.dpr);
    if (this.baseCanvas.width !== pxW || this.baseCanvas.height !== pxH) {
      this.baseCanvas.width = pxW;
      this.baseCanvas.height = pxH;
    }
    if (this.dynCanvas.width !== pxW || this.dynCanvas.height !== pxH) {
      this.dynCanvas.width = pxW;
      this.dynCanvas.height = pxH;
    }
  }

  setTheme(theme: ThemeId): void {
    if (this.themeId === theme) return;
    this.themeId = theme;
    this.baseDirty = true;
    this.dynDirty = true;
    this.scheduleRender();
  }

  setLabelsHidden(hidden: boolean): void {
    if (this.labelsHidden === hidden) return;
    this.labelsHidden = hidden;
    this.dynDirty = true;
    this.scheduleRender();
  }

  getDams(): DamSlim[] {
    return this.dams;
  }

  getGlacialLakes(): GlacialLake[] {
    return this.glacialLakes;
  }

  setToggle<K extends keyof LayerToggles>(key: K, value: LayerToggles[K]): void {
    this.toggles[key] = value;
    if (key === "basins" || key === "vedicMode") {
      this.baseDirty = true;
    }
    if (key === "fullSystem" && this.cascade) {
      this.recomputeCascade(this.cascade.selectedKey);
    }
    if (key === "dams" && value) void this.ensureDams();
    if (key === "glacial" && value) void this.ensureGlacialLakes();
    if (key === "minorStreams" && value) void this.maybeLoadVisibleLod1();
    this.dynDirty = true;
    this.scheduleRender();
  }

  setCamera(nextCam: CameraState, notify = true): void {
    this.camAnim = null;
    this.cam = clampCamera(nextCam, this.viewW, this.viewH);
    this.baseDirty = true;
    this.dynDirty = true;
    if (notify) this.callbacks.onCameraChange?.(this.cam);
    if (this.toggles.minorStreams && this.cam.scale >= 70) {
      void this.maybeLoadVisibleLod1();
    }
    if (this.cam.scale >= 38 && !this.districts.length) {
      void this.ensureDistricts(true);
    }
    this.scheduleRender();
  }

  panBy(dxPx: number, dyPx: number): void {
    const newLon = this.cam.centerLon - dxPx / this.cam.scale;
    const newMy = mercatorY(this.cam.centerLat) + dyPx / this.cam.scale;
    const clampedMy = Math.max(-75, Math.min(75, newMy));
    const lat = (360 / Math.PI) * Math.atan(Math.exp((clampedMy * Math.PI) / 180)) - 90;
    this.setCamera({ centerLon: newLon, centerLat: lat, scale: this.cam.scale });
  }

  zoomAt(factor: number, sx: number, sy: number): void {
    const [lonBefore, latBefore] = unprojectScreen(sx, sy, this.cam, this.viewW, this.viewH);
    const nextScale = clampCamera(
      { ...this.cam, scale: this.cam.scale * factor },
      this.viewW,
      this.viewH
    ).scale;

    const myBefore = mercatorY(latBefore);
    const nextLon = lonBefore - (sx - this.viewW * 0.5) / nextScale;
    const nextMy = myBefore + (sy - this.viewH * 0.5) / nextScale;
    const nextLat = (360 / Math.PI) * Math.atan(Math.exp((nextMy * Math.PI) / 180)) - 90;
    this.setCamera({ centerLon: nextLon, centerLat: nextLat, scale: nextScale });
  }

  resetView(animate = true): void {
    const indiaBBox: BBox = [67.8, 7.2, 97.4, 36.8];
    const target = fitCameraToBBox(indiaBBox, this.viewW, this.viewH, 16, 0.03);
    if (animate) {
      this.flyToCamera(target, 320);
    } else {
      this.setCamera(target);
    }
  }

  flyToBounds(bbox: BBox, paddingPx = 46, upperBiasRatio = 0.08): void {
    const target = fitCameraToBBox(bbox, this.viewW, this.viewH, paddingPx, upperBiasRatio);
    this.flyToCamera(target, 380);
  }

  flyToPoint(lon: number, lat: number, minScale = 75): void {
    const target = clampCamera(
      {
        centerLon: lon,
        centerLat: lat - 0.08 * (this.viewH / Math.max(this.cam.scale, minScale)),
        scale: Math.max(this.cam.scale, minScale),
      },
      this.viewW,
      this.viewH
    );
    this.flyToCamera(target, 340);
  }

  private flyToCamera(to: CameraState, durationMs = 340): void {
    this.camAnim = {
      from: { ...this.cam },
      to: clampCamera(to, this.viewW, this.viewH),
      startMs: performance.now(),
      durationMs,
    };
    this.scheduleRender();
  }

  unproject(sx: number, sy: number): [number, number] {
    return unprojectScreen(sx, sy, this.cam, this.viewW, this.viewH);
  }

  setDropProgress(riverKey: string | null, pct: number): void {
    if (!riverKey) {
      this.dropState = null;
    } else {
      this.dropState = { riverKey, pct: Math.max(0, Math.min(100, pct)) };
    }
    this.dynDirty = true;
    this.scheduleRender();
  }

  selectRiverByKey(riverKey: string, flyTo = true): RiverEntity | null {
    const river = this.data.hydroIndex.rivers[riverKey];
    if (!river) return null;
    const tbHits = this.data.transboundary.filter(
      (t) => t.riverKey === river.key || t.rootRiverKey === river.rootKey
    );
    this.applySelection({ kind: "river", river, transboundaryHits: tbHits }, river.key);
    if (flyTo) {
      // Include linked transboundary bounds subtly if it's the direct river extension
      const directTb = this.data.transboundary.filter((t) => t.riverKey === river.key);
      let box: BBox = [...river.bbox];
      for (const tb of directTb) {
        box = [
          Math.min(box[0], tb.bbox[0]),
          Math.min(box[1], tb.bbox[1]),
          Math.max(box[2], tb.bbox[2]),
          Math.max(box[3], tb.bbox[3]),
        ];
      }
      this.flyToBounds(box, 42, 0.08);
    }
    return river;
  }

  selectTarget(target: SelectionTarget | null): void {
    if (!target) {
      this.applySelection(null, null);
      return;
    }
    switch (target.kind) {
      case "river":
        this.applySelection(target, target.river.key);
        break;
      case "transboundary":
        this.applySelection(target, target.river?.key || target.ext.riverKey);
        break;
      case "poi":
        this.applySelection(target, target.poi.riverKey);
        break;
      case "minor_stream":
        this.applySelection(target, target.linkedParent?.key || null);
        break;
      default:
        this.applySelection(target, null);
        break;
    }
  }

  private applySelection(target: SelectionTarget | null, riverKey: string | null): void {
    this.selection = target;
    this.highlightedDistrictCodes.clear();
    this.highlightedDistrictNames.clear();
    this.highlightedStates.clear();
    this.linkedRamsarIds.clear();
    this.linkedPoiIds.clear();

    if (riverKey) {
      this.recomputeCascade(riverKey);
      void this.ensureDistricts(true);
    } else {
      this.cascade = null;
    }

    this.baseDirty = true;
    this.dynDirty = true;
    this.scheduleRender();
    this.callbacks.onSelect?.(this.selection, this.cascade);
  }

  private recomputeCascade(riverKey: string): void {
    this.cascade = computeRiverCascade(riverKey, this.data.hydroIndex, this.toggles.fullSystem);
    this.highlightedDistrictCodes.clear();
    this.highlightedDistrictNames.clear();
    this.highlightedStates.clear();
    this.linkedRamsarIds.clear();
    this.linkedPoiIds.clear();

    if (!this.cascade) return;

    const selected = this.data.hydroIndex.rivers[riverKey];
    if (selected) {
      for (const dt of selected.dtcodes) this.highlightedDistrictCodes.add(dt);
      for (const dn of selected.districts) this.highlightedDistrictNames.add(dn.toLowerCase());
      for (const st of selected.states) this.highlightedStates.add(st.toLowerCase());
    }

    // Surface nearby linked Tier-1 POIs + Ramsar sites along active cascade!
    for (const poi of this.data.pois) {
      if (poi.riverKey && this.cascade.allActive.has(poi.riverKey)) {
        this.linkedPoiIds.add(poi.id);
      }
    }

    // Link Ramsar wetlands proximate to any active river in the cascade (<= 0.14 deg of spine)
    const activeEntities = [...this.cascade.allActive]
      .map((k) => this.data.hydroIndex.rivers[k])
      .filter(Boolean);
    for (const site of this.data.ramsarSites) {
      const [lon, lat] = site.centroid;
      let matched = false;
      for (let i = 0; i < activeEntities.length && !matched; i++) {
        const ent = activeEntities[i];
        const pad = 0.16;
        if (
          lon < ent.bbox[0] - pad ||
          lon > ent.bbox[2] + pad ||
          lat < ent.bbox[1] - pad ||
          lat > ent.bbox[3] + pad
        ) {
          continue;
        }
        for (let s = 0; s < ent.spine.length; s++) {
          const sp = ent.spine[s];
          if (Math.hypot(lon - sp[0], lat - sp[1]) <= 0.16) {
            matched = true;
            break;
          }
        }
      }
      if (matched) this.linkedRamsarIds.add(site.id);
    }
  }

  // Lazy loaders
  private async ensureDistricts(silent: boolean): Promise<void> {
    if (this.districts.length) return;
    try {
      this.districts = await this.loader.loadDistricts(silent);
      this.baseDirty = true;
      this.dynDirty = true;
      this.scheduleRender();
    } catch {
      // ignore non-critical background error; retried next time
    }
  }

  private async ensureDams(): Promise<void> {
    if (this.dams.length) return;
    try {
      this.dams = await this.loader.loadDams();
      this.dynDirty = true;
      this.scheduleRender();
      this.callbacks.onLoadingToast?.(null);
    } catch {
      this.callbacks.onLoadingToast?.("Failed to load dams dataset");
    }
  }

  private async ensureGlacialLakes(): Promise<void> {
    if (this.glacialLakes.length) return;
    try {
      this.glacialLakes = await this.loader.loadGlacialLakes();
      this.dynDirty = true;
      this.scheduleRender();
      this.callbacks.onLoadingToast?.(null);
    } catch {
      this.callbacks.onLoadingToast?.("Failed to load glacial lakes");
    }
  }

  private async maybeLoadVisibleLod1(): Promise<void> {
    if (!this.toggles.minorStreams || this.cam.scale < 70) return;
    try {
      if (!this.lod1Index.length) {
        this.lod1Index = await this.loader.loadLod1Index();
      }
      const viewBox = getViewportBBox(this.cam, this.viewW, this.viewH, 40);
      const intersecting = this.lod1Index.filter((c) => bboxesIntersect(c.bbox, viewBox));
      // Cap concurrent chunk fetches to 3 nearest/smallest viewport chunks
      const toFetch = intersecting
        .filter((c) => !this.lod1LoadedSlugs.has(c.slug) && !this.lod1Requested.has(c.slug))
        .slice(0, 3);
      for (const chunk of toFetch) {
        this.lod1Requested.add(chunk.slug);
        void this.loader
          .loadLod1Chunk(chunk)
          .then((feats) => {
            this.lod1LoadedSlugs.set(chunk.slug, feats);
            this.dynDirty = true;
            this.scheduleRender();
            this.callbacks.onLoadingToast?.(null);
          })
          .catch(() => {
            this.lod1Requested.delete(chunk.slug);
          });
      }
    } catch {
      // ignore if index fetch temporarily unavailable
    }
  }

  /**
   * Exact geometric hit-testing (20px touch halo) across all visible layers.
   * Returns an optional dam cluster to zoom into, or sorted hit candidates.
   */
  hitTest(
    tx: number,
    ty: number,
    haloPx = 20
  ): { zoomCluster?: DamCluster; candidates: HitCandidate[] } {
    // 1. Check visible Dam Cluster badges first so tapping a cluster smoothly expands it
    if (this.toggles.dams) {
      for (const cl of this.visibleDamClusters) {
        if (Math.hypot(tx - cl.sx, ty - cl.sy) <= 22) {
          return { zoomCluster: cl, candidates: [] };
        }
      }
    }

    const candidates: HitCandidate[] = [];
    const [tapLon, tapLat] = unprojectScreen(tx, ty, this.cam, this.viewW, this.viewH);

    // 2. Point features: POIs (active surfaced or Vedic IVC), Dams, Cities
    const showAllPois = this.cam.scale >= 30;
    for (const poi of this.data.pois) {
      if (poi.category === "ivc" && !this.toggles.vedicMode) continue;
      const surfaced = this.linkedPoiIds.has(poi.id);
      if (!surfaced && !showAllPois && poi.category !== "ivc") continue;
      const [px, py] = projectLonLat(poi.lon, poi.lat, this.cam, this.viewW, this.viewH);
      const d = Math.hypot(tx - px, ty - py);
      if (d <= haloPx) {
        candidates.push({
          id: poi.id,
          label: poi.name,
          sublabel: `${poi.category.toUpperCase()} · ${poi.riverHint}`,
          distPx: d * 0.85,
          target: {
            kind: "poi",
            poi,
            river: poi.riverKey ? this.data.hydroIndex.rivers[poi.riverKey] || null : null,
          },
        });
      }
    }

    if (this.toggles.dams) {
      for (const s of this.visibleDamSingles) {
        const d = Math.hypot(tx - s.sx, ty - s.sy);
        if (d <= haloPx) {
          candidates.push({
            id: `dam_${s.dam.id}`,
            label: s.dam.n,
            sublabel: `Dam · ${s.dam.dt}, ${s.dam.st}`,
            distPx: d * 0.9,
            target: { kind: "dam", dam: s.dam },
          });
        }
      }
    }

    // 3. Ramsar Wetlands (polygons + recent circles)
    if (this.toggles.ramsar || this.linkedRamsarIds.size > 0) {
      for (const site of this.data.ramsarSites) {
        if (!this.toggles.ramsar && !this.linkedRamsarIds.has(site.id)) continue;
        const [cx, cy] = projectLonLat(
          site.centroid[0],
          site.centroid[1],
          this.cam,
          this.viewW,
          this.viewH
        );
        const dCenter = Math.hypot(tx - cx, ty - cy);
        const inside = pointInBBox(tapLon, tapLat, site.bbox) && pointInFlatRings(tapLon, tapLat, site.rings);
        if (inside || dCenter <= haloPx) {
          candidates.push({
            id: site.id,
            label: site.name,
            sublabel: `Ramsar Wetland · ${site.state}`,
            distPx: inside ? 2 : dCenter,
            target: { kind: "ramsar", site },
          });
        }
      }
    }

    // 4. Glacial Lakes
    if (this.toggles.glacial && this.glacialLakes.length) {
      for (const lake of this.glacialLakes) {
        const [cx, cy] = projectLonLat(
          lake.centroid[0],
          lake.centroid[1],
          this.cam,
          this.viewW,
          this.viewH
        );
        const dCenter = Math.hypot(tx - cx, ty - cy);
        if (dCenter <= haloPx || (pointInBBox(tapLon, tapLat, lake.bbox) && pointInFlatRings(tapLon, tapLat, lake.rings))) {
          candidates.push({
            id: lake.id,
            label: lake.name,
            sublabel: `Glacial Lake · ${lake.elevationM ? `${lake.elevationM} m` : lake.state}`,
            distPx: dCenter,
            target: { kind: "glacial_lake", lake },
          });
        }
      }
    }

    // 5. Major Rivers (deduplicated by riverKey)
    const viewBox = getViewportBBox(this.cam, this.viewW, this.viewH, haloPx + 12);
    const seenRiverKeys = new Map<string, HitCandidate>();
    for (const feat of this.data.majorRivers) {
      if (!bboxesIntersect(feat.bbox, viewBox)) continue;
      const d = minScreenDistanceToParts(tx, ty, feat.parts, this.cam, this.viewW, this.viewH);
      if (d <= haloPx) {
        const entity = this.data.riversByFeatureIndex.get(feat.featureIndex);
        if (!entity) continue;
        const dispName = getDisplayRiverName(entity.name, this.toggles.vedicMode, entity.basin);
        const prev = seenRiverKeys.get(entity.key);
        if (!prev || d < prev.distPx) {
          const tbHits = this.data.transboundary.filter(
            (t) => t.riverKey === entity.key || t.rootRiverKey === entity.rootKey
          );
          seenRiverKeys.set(entity.key, {
            id: `river_${entity.key}`,
            label: dispName,
            sublabel: `${entity.basin} · ${Math.round(entity.totalLengthKm)} km`,
            distPx: d,
            target: { kind: "river", river: entity, transboundaryHits: tbHits },
          });
        }
      }
    }
    for (const c of seenRiverKeys.values()) candidates.push(c);

    // 6. Transboundary Dashed Extensions
    if (this.toggles.transboundary) {
      for (const ext of this.data.transboundary) {
        if (!bboxesIntersect(ext.bbox, viewBox)) continue;
        const d = minScreenDistanceToParts(tx, ty, [ext.pts], this.cam, this.viewW, this.viewH);
        if (d <= haloPx) {
          const river = this.data.hydroIndex.rivers[ext.riverKey] || null;
          candidates.push({
            id: `tb_${ext.id}`,
            label: `${ext.foreignName} (${ext.riverName})`,
            sublabel: `${ext.segmentType === "upstream_origin" ? "Origin" : "Mouth"} · ${ext.region}`,
            distPx: d + 1.5,
            target: { kind: "transboundary", ext, river },
          });
        }
      }
    }

    // 7. Loaded LOD1 Minor Streams (tappable when visible!)
    if (this.toggles.minorStreams && this.cam.scale >= 70) {
      for (const feats of this.lod1LoadedSlugs.values()) {
        for (const st of feats) {
          if (!bboxesIntersect(st.bbox, viewBox)) continue;
          const d = minScreenDistanceToParts(tx, ty, st.parts, this.cam, this.viewW, this.viewH);
          if (d <= haloPx) {
            const linkedParent =
              Object.values(this.data.hydroIndex.rivers).find(
                (r) =>
                  r.basin.toLowerCase() === st.basin.toLowerCase() &&
                  (r.name.toLowerCase() === st.name.toLowerCase() ||
                    (st.confluence && r.name.toLowerCase() === st.confluence.toLowerCase()))
              ) || null;
            candidates.push({
              id: st.id,
              label: st.name,
              sublabel: `Minor Stream · ${st.subBasin || st.basin} (${st.lengthKm} km)`,
              distPx: d + 2,
              target: { kind: "minor_stream", stream: st, linkedParent },
            });
          }
        }
      }
    }

    // 8. NWDA Inter-Basin Links
    if (this.toggles.links) {
      for (const lk of this.data.interBasinLinks) {
        if (!bboxesIntersect(lk.bbox, viewBox)) continue;
        const d = minScreenDistanceToParts(tx, ty, lk.parts, this.cam, this.viewW, this.viewH);
        if (d <= haloPx) {
          candidates.push({
            id: lk.id,
            label: lk.name,
            sublabel: `NWDA Link · ${lk.component} (${lk.lengthKm} km)`,
            distPx: d + 2.5,
            target: { kind: "interbasin_link", link: lk },
          });
        }
      }
    }

    // 9. Cities (when visible at zoom)
    if (this.toggles.cities && this.cam.scale >= 22) {
      for (const city of this.data.cities) {
        if (city.tier === 2 && this.cam.scale < 62) continue;
        if (!pointInBBox(city.lon, city.lat, viewBox)) continue;
        const [cx, cy] = projectLonLat(city.lon, city.lat, this.cam, this.viewW, this.viewH);
        const d = Math.hypot(tx - cx, ty - cy);
        if (d <= haloPx * 0.8) {
          candidates.push({
            id: `city_${city.name}_${city.state}`,
            label: city.name,
            sublabel: `${city.state} · River: ${city.riverHint}`,
            distPx: d + 3,
            target: { kind: "city", city },
          });
        }
      }
    }

    // 10. Basins (when Basins overlay is ON & nothing closer hit)
    if (this.toggles.basins && candidates.length === 0) {
      for (const b of this.data.basins) {
        if (pointInBBox(tapLon, tapLat, b.bbox) && pointInFlatRings(tapLon, tapLat, b.rings)) {
          candidates.push({
            id: `basin_${b.bacode}`,
            label: `${b.name} Basin`,
            sublabel: b.areaSqKm ? `CWC Basin · ${b.areaSqKm.toLocaleString()} sq km` : "CWC Basin",
            distPx: 14,
            target: { kind: "basin", basin: b },
          });
          break;
        }
      }
    }

    candidates.sort((a, b) => a.distPx - b.distPx);
    return { candidates };
  }

  // -------------------------------------------------------------------------
  // Render Scheduler & Dual-Layer Pipeline
  // -------------------------------------------------------------------------

  private scheduleRender(): void {
    if (this.destroyed || this.rafId !== null) return;
    if (typeof requestAnimationFrame !== "function") return;
    this.rafId = requestAnimationFrame(this.onFrame);
  }

  private onFrame = (nowMs: number): void => {
    this.rafId = null;
    if (this.destroyed) return;
    const dt = this.lastFrameMs ? Math.min(0.05, (nowMs - this.lastFrameMs) / 1000) : 0.016;
    this.lastFrameMs = nowMs;

    // Advance camera animation if active
    if (this.camAnim) {
      const elapsed = nowMs - this.camAnim.startMs;
      const rawT = Math.min(1, elapsed / this.camAnim.durationMs);
      const ease = 1 - Math.pow(1 - rawT, 3);
      this.cam = {
        centerLon: this.camAnim.from.centerLon + (this.camAnim.to.centerLon - this.camAnim.from.centerLon) * ease,
        centerLat: this.camAnim.from.centerLat + (this.camAnim.to.centerLat - this.camAnim.from.centerLat) * ease,
        scale: this.camAnim.from.scale + (this.camAnim.to.scale - this.camAnim.from.scale) * ease,
      };
      this.baseDirty = true;
      this.dynDirty = true;
      if (rawT >= 1) {
        this.camAnim = null;
        this.callbacks.onCameraChange?.(this.cam);
        if (this.toggles.minorStreams && this.cam.scale >= 70) void this.maybeLoadVisibleLod1();
      }
    }

    // Advance downstream pulse phase when a cascade or drop animation is active
    const animatingPulses = this.cascade !== null || this.dropState !== null;
    if (animatingPulses) {
      this.flowPhase = (this.flowPhase + dt * 0.45) % 1;
      this.dynDirty = true;
    }

    if (this.baseDirty) {
      this.renderBaseLayer();
      this.baseDirty = false;
    }
    if (this.dynDirty) {
      this.renderDynamicLayer();
      this.dynDirty = false;
    }

    if (this.camAnim !== null || animatingPulses) {
      this.scheduleRender();
    }
  };

  /** Force an immediate synchronous render (useful for deterministic headless tests) */
  renderNow(): void {
    if (this.baseDirty) {
      this.renderBaseLayer();
      this.baseDirty = false;
    }
    if (this.dynDirty) {
      this.renderDynamicLayer();
      this.dynDirty = false;
    }
  }

  private traceFlatPolygon(ctx: CanvasRenderingContext2D, rings: Float64Array[], camMy: number): void {
    const halfW = this.viewW * 0.5;
    const halfH = this.viewH * 0.5;
    const scale = this.cam.scale;
    const cLon = this.cam.centerLon;

    ctx.beginPath();
    for (let r = 0; r < rings.length; r++) {
      const pts = rings[r];
      if (pts.length < 6) continue;
      ctx.moveTo(
        halfW + (pts[0] - cLon) * scale,
        halfH - (mercatorY(pts[1]) - camMy) * scale
      );
      for (let i = 2; i < pts.length; i += 2) {
        ctx.lineTo(
          halfW + (pts[i] - cLon) * scale,
          halfH - (mercatorY(pts[i + 1]) - camMy) * scale
        );
      }
      ctx.closePath();
    }
  }

  private strokeFlatParts(ctx: CanvasRenderingContext2D, parts: Float64Array[], camMy: number): void {
    const halfW = this.viewW * 0.5;
    const halfH = this.viewH * 0.5;
    const scale = this.cam.scale;
    const cLon = this.cam.centerLon;

    ctx.beginPath();
    for (let p = 0; p < parts.length; p++) {
      const pts = parts[p];
      if (pts.length < 4) continue;
      ctx.moveTo(
        halfW + (pts[0] - cLon) * scale,
        halfH - (mercatorY(pts[1]) - camMy) * scale
      );
      for (let i = 2; i < pts.length; i += 2) {
        ctx.lineTo(
          halfW + (pts[i] - cLon) * scale,
          halfH - (mercatorY(pts[i + 1]) - camMy) * scale
        );
      }
    }
    ctx.stroke();
  }

  // -------------------------------------------------------------------------
  // Layer 1: Cached Base Layer (Ocean, Graticule, States, Basins, Districts)
  // -------------------------------------------------------------------------

  private renderBaseLayer(): void {
    const ctx = this.baseCtx;
    const pal = this.getPalette();
    const w = this.viewW;
    const h = this.viewH;
    const camMy = mercatorY(this.cam.centerLat);
    const viewBox = getViewportBBox(this.cam, w, h, 30);

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // 1. Ocean Radial Gradient
    const grad = ctx.createRadialGradient(w * 0.5, h * 0.45, 20, w * 0.5, h * 0.5, Math.max(w, h) * 0.85);
    grad.addColorStop(0, pal.oceanInner);
    grad.addColorStop(1, pal.oceanOuter);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // 2. Subtle Lat/Lon Graticule
    const stepDeg = this.cam.scale >= 60 ? 2 : 5;
    ctx.strokeStyle = pal.graticule;
    ctx.lineWidth = 1;
    ctx.beginPath();
    const startLon = Math.floor(viewBox[0] / stepDeg) * stepDeg;
    const endLon = Math.ceil(viewBox[2] / stepDeg) * stepDeg;
    for (let lon = startLon; lon <= endLon; lon += stepDeg) {
      const sx = w * 0.5 + (lon - this.cam.centerLon) * this.cam.scale;
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, h);
    }
    const startLat = Math.max(-60, Math.floor(viewBox[1] / stepDeg) * stepDeg);
    const endLat = Math.min(75, Math.ceil(viewBox[3] / stepDeg) * stepDeg);
    for (let lat = startLat; lat <= endLat; lat += stepDeg) {
      const sy = h * 0.5 - (mercatorY(lat) - camMy) * this.cam.scale;
      ctx.moveTo(0, sy);
      ctx.lineTo(w, sy);
    }
    ctx.stroke();

    // 3. Official 36 Survey of India States
    for (let i = 0; i < this.data.states.length; i++) {
      const st = this.data.states[i];
      if (!bboxesIntersect(st.bbox, viewBox)) continue;
      this.traceFlatPolygon(ctx, st.rings, camMy);
      const isHighlighted = this.highlightedStates.has(st.name.toLowerCase());
      ctx.fillStyle = isHighlighted ? pal.stateHighlightFill : pal.landFill;
      ctx.fill("evenodd");
      ctx.strokeStyle = isHighlighted ? pal.stateHighlightStroke : pal.stateBorder;
      ctx.lineWidth = isHighlighted ? 1.4 : 0.95;
      ctx.stroke();
    }

    // 4. Optional 25 CWC Basins translucent fill + boundary
    if (this.toggles.basins) {
      for (let i = 0; i < this.data.basins.length; i++) {
        const b = this.data.basins[i];
        if (!bboxesIntersect(b.bbox, viewBox)) continue;
        this.traceFlatPolygon(ctx, b.rings, camMy);
        const isSelectedBasin =
          this.selection?.kind === "basin" && this.selection.basin.bacode === b.bacode;
        ctx.fillStyle = pal.basinPalette[b.colorIndex];
        ctx.fill("evenodd");
        ctx.strokeStyle = isSelectedBasin ? pal.cascadeSelected : "rgba(70,95,125,0.35)";
        ctx.lineWidth = isSelectedBasin ? 2 : 0.9;
        ctx.stroke();
      }
    }

    // 5. Official 733 Survey of India Districts
    if (this.districts.length > 0 && (this.cam.scale >= 34 || this.highlightedDistrictCodes.size > 0 || this.highlightedDistrictNames.size > 0)) {
      const drawAllBorders = this.cam.scale >= 34;
      for (let i = 0; i < this.districts.length; i++) {
        const dt = this.districts[i];
        if (!bboxesIntersect(dt.bbox, viewBox)) continue;
        const isLit =
          this.highlightedDistrictCodes.has(dt.dtcode) ||
          this.highlightedDistrictNames.has(dt.district.toLowerCase());
        if (!drawAllBorders && !isLit) continue;
        this.traceFlatPolygon(ctx, dt.rings, camMy);
        if (isLit) {
          ctx.fillStyle = pal.districtHighlightFill;
          ctx.fill("evenodd");
          ctx.strokeStyle = pal.districtHighlightStroke;
          ctx.lineWidth = 1.1;
          ctx.stroke();
        } else {
          ctx.strokeStyle = pal.districtBorder;
          ctx.lineWidth = 0.55;
          ctx.stroke();
        }
      }
    }

    // 6. Compass Rose (below top bar) & Dynamic Scale Bar (clears selection bar when open)
    this.drawCompassRose(ctx, pal, w - 28, 122);
    this.drawScaleBar(ctx, pal, 16, this.selection ? h - 108 : h - 20);

    ctx.restore();
  }

  private drawCompassRose(ctx: CanvasRenderingContext2D, pal: ThemePalette, cx: number, cy: number): void {
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, 15, 0, Math.PI * 2);
    ctx.fillStyle = pal.compassBg;
    ctx.fill();
    ctx.strokeStyle = pal.compassStroke;
    ctx.lineWidth = 1;
    ctx.stroke();

    // North arrow
    ctx.beginPath();
    ctx.moveTo(cx, cy - 10);
    ctx.lineTo(cx - 3.5, cy);
    ctx.lineTo(cx + 3.5, cy);
    ctx.closePath();
    ctx.fillStyle = pal.compassAccent;
    ctx.fill();

    // South arrow
    ctx.beginPath();
    ctx.moveTo(cx, cy + 10);
    ctx.lineTo(cx - 3.5, cy);
    ctx.lineTo(cx + 3.5, cy);
    ctx.closePath();
    ctx.fillStyle = pal.compassStroke;
    ctx.fill();

    ctx.font = "700 8px Inter, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = pal.compassAccent;
    ctx.fillText("N", cx, cy - 18);
    ctx.restore();
  }

  private drawScaleBar(ctx: CanvasRenderingContext2D, pal: ThemePalette, x: number, y: number): void {
    const kmPerDeg = kmPerLonDegAtLat(this.cam.centerLat);
    const kmPerPx = kmPerDeg / this.cam.scale;
    const targetKm = kmPerPx * 82;
    const steps = [5, 10, 20, 50, 100, 200, 300, 500, 1000];
    let chosenKm = 100;
    for (const s of steps) {
      if (s <= targetKm * 1.25) chosenKm = s;
    }
    const barPx = Math.max(28, Math.min(110, chosenKm / kmPerPx));

    ctx.save();
    ctx.fillStyle = pal.scaleBarBg;
    if (typeof ctx.roundRect === "function") {
      ctx.beginPath();
      ctx.roundRect(x - 4, y - 16, barPx + 10, 20, 4);
      ctx.fill();
    } else {
      ctx.fillRect(x - 4, y - 16, barPx + 10, 20);
    }

    ctx.strokeStyle = pal.scaleBarStroke;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x, y - 4);
    ctx.lineTo(x, y);
    ctx.lineTo(x + barPx, y);
    ctx.lineTo(x + barPx, y - 4);
    ctx.stroke();

    ctx.font = "600 10px Inter, system-ui, sans-serif";
    ctx.fillStyle = pal.scaleBarText;
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    ctx.fillText(`${chosenKm} km`, x + 2, y - 3);
    ctx.restore();
  }

  // -------------------------------------------------------------------------
  // Layer 2: 60 FPS Dynamic Layer (Rivers, Cascade, Pulses, Overlays, Labels)
  // -------------------------------------------------------------------------

  private renderDynamicLayer(): void {
    const ctx = this.dynCtx;
    const pal = this.getPalette();
    const w = this.viewW;
    const h = this.viewH;
    const camMy = mercatorY(this.cam.centerLat);
    const viewBox = getViewportBBox(this.cam, w, h, 36);
    const zoomFactor = Math.max(0.85, Math.min(2.1, Math.sqrt(this.cam.scale / 14)));
    const hasCascade = this.cascade !== null;

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    // 1. Loaded LOD1 Minor Streams (deep zoom)
    if (this.toggles.minorStreams && this.cam.scale >= 70 && this.lod1LoadedSlugs.size > 0) {
      ctx.strokeStyle = hasCascade ? pal.riverDimmed : pal.riverMinor;
      ctx.lineWidth = 0.85;
      for (const feats of this.lod1LoadedSlugs.values()) {
        for (let i = 0; i < feats.length; i++) {
          const st = feats[i];
          if (!bboxesIntersect(st.bbox, viewBox)) continue;
          this.strokeFlatParts(ctx, st.parts, camMy);
        }
      }
      if (this.selection?.kind === "minor_stream") {
        ctx.strokeStyle = pal.cascadeSelected;
        ctx.lineWidth = 3;
        this.strokeFlatParts(ctx, this.selection.stream.parts, camMy);
      }
    }

    // 2. Vedic Ghaggar–Saraswati Paleochannel (dashed golden path)
    if (this.toggles.vedicMode) {
      ctx.save();
      ctx.setLineDash([7, 5]);
      ctx.strokeStyle = pal.vedicSaraswati;
      ctx.lineWidth = 2.6;
      this.strokeFlatParts(ctx, [SARASWATI_PALEO_CHANNEL], camMy);
      ctx.restore();
    }

    // 3. NWDA Inter-Basin Links (violet dashed corridors)
    if (this.toggles.links) {
      ctx.save();
      ctx.setLineDash([6, 4]);
      for (let i = 0; i < this.data.interBasinLinks.length; i++) {
        const lk = this.data.interBasinLinks[i];
        if (!bboxesIntersect(lk.bbox, viewBox)) continue;
        const isSel = this.selection?.kind === "interbasin_link" && this.selection.link.id === lk.id;
        ctx.strokeStyle = isSel ? pal.cascadeSelected : pal.linkLine;
        ctx.lineWidth = isSel ? 3.2 : 1.7;
        this.strokeFlatParts(ctx, lk.parts, camMy);
      }
      ctx.restore();
    }

    // 4. Transboundary Dashed Continuations (outside-India origins & mouths)
    if (this.toggles.transboundary) {
      ctx.save();
      ctx.setLineDash([6, 5]);
      for (let i = 0; i < this.data.transboundary.length; i++) {
        const ext = this.data.transboundary[i];
        if (!bboxesIntersect(ext.bbox, viewBox)) continue;
        const isActive =
          (this.selection?.kind === "transboundary" && this.selection.ext.id === ext.id) ||
          Boolean(this.cascade && this.cascade.allActive.has(ext.riverKey));
        ctx.strokeStyle = isActive ? pal.transboundaryActive : pal.transboundaryMuted;
        ctx.lineWidth = isActive ? 2.8 * zoomFactor : 1.55;
        this.strokeFlatParts(ctx, [ext.pts], camMy);

        // Endpoint circle marker when active
        if (isActive) {
          const endPt =
            ext.segmentType === "upstream_origin"
              ? [ext.pts[0], ext.pts[1]]
              : [ext.pts[ext.pts.length - 2], ext.pts[ext.pts.length - 1]];
          const [ex, ey] = projectLonLat(endPt[0], endPt[1], this.cam, w, h);
          ctx.save();
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.arc(ex, ey, 4.2, 0, Math.PI * 2);
          ctx.fillStyle = pal.transboundaryActive;
          ctx.fill();
          ctx.strokeStyle = "#ffffff";
          ctx.lineWidth = 1.4;
          ctx.stroke();
          ctx.restore();
        }
      }
      ctx.restore();
    }

    // 5. Major Rivers (base non-cascade pass, then 4-tier cascade pass on top)
    const cascadeFeatures: Array<{ feat: MajorRiverFeature; tier: 1 | 2 | 3 | 4 }> = [];
    for (let i = 0; i < this.data.majorRivers.length; i++) {
      const f = this.data.majorRivers[i];
      if (!bboxesIntersect(f.bbox, viewBox)) continue;

      if (this.cascade) {
        if (this.cascade.selected.has(f.riverKey)) {
          cascadeFeatures.push({ feat: f, tier: 1 });
          continue;
        }
        if (this.cascade.upstream.has(f.riverKey)) {
          cascadeFeatures.push({ feat: f, tier: 2 });
          continue;
        }
        if (this.cascade.downstream.has(f.riverKey)) {
          cascadeFeatures.push({ feat: f, tier: 3 });
          continue;
        }
        if (this.cascade.system.has(f.riverKey)) {
          cascadeFeatures.push({ feat: f, tier: 4 });
          continue;
        }
      }

      ctx.strokeStyle = hasCascade ? pal.riverDimmed : pal.riverBase;
      ctx.lineWidth = f.strokeWeight * zoomFactor * (hasCascade ? 0.72 : 1);
      this.strokeFlatParts(ctx, f.parts, camMy);
    }

    // Render 4-tier cascade back-to-front: 4 (system) -> 3 (downstream) -> 2 (upstream) -> 1 (selected)
    if (cascadeFeatures.length > 0) {
      cascadeFeatures.sort((a, b) => b.tier - a.tier);
      for (let i = 0; i < cascadeFeatures.length; i++) {
        const { feat, tier } = cascadeFeatures[i];
        if (tier === 4) {
          ctx.strokeStyle = pal.cascadeSystem;
          ctx.lineWidth = Math.max(1.6, feat.strokeWeight * zoomFactor * 1.1);
        } else if (tier === 3) {
          ctx.strokeStyle = pal.cascadeDownstream;
          ctx.lineWidth = Math.max(2.6, feat.strokeWeight * zoomFactor * 1.45);
        } else if (tier === 2) {
          ctx.strokeStyle = pal.cascadeUpstream;
          ctx.lineWidth = Math.max(2.3, feat.strokeWeight * zoomFactor * 1.3);
        } else {
          ctx.strokeStyle = pal.cascadeSelected;
          ctx.lineWidth = Math.max(3.6, feat.strokeWeight * zoomFactor * 1.75);
        }
        this.strokeFlatParts(ctx, feat.parts, camMy);
      }

      // Animated downstream water-flow pulse dots along active spines (Tiers 1, 2, 3)
      this.drawFlowPulses(ctx, pal, camMy);
    }

    // 6. Glacial Lakes (when toggle ON)
    if (this.toggles.glacial && this.glacialLakes.length > 0) {
      for (let i = 0; i < this.glacialLakes.length; i++) {
        const lake = this.glacialLakes[i];
        if (!bboxesIntersect(lake.bbox, viewBox)) continue;
        this.traceFlatPolygon(ctx, lake.rings, camMy);
        ctx.fillStyle = pal.glacialFill;
        ctx.fill("evenodd");
        ctx.strokeStyle = pal.glacialStroke;
        ctx.lineWidth = 1;
        ctx.stroke();
        const [gx, gy] = projectLonLat(lake.centroid[0], lake.centroid[1], this.cam, w, h);
        ctx.beginPath();
        ctx.arc(gx, gy, 2.4, 0, Math.PI * 2);
        ctx.fillStyle = pal.glacialStroke;
        ctx.fill();
      }
    }

    // 7. Ramsar Wetlands (all 103 sites if toggle ON, PLUS auto-surfaced linked sites!)
    for (let i = 0; i < this.data.ramsarSites.length; i++) {
      const site = this.data.ramsarSites[i];
      const surfaced = this.linkedRamsarIds.has(site.id);
      if (!this.toggles.ramsar && !surfaced) continue;
      if (!bboxesIntersect(site.bbox, viewBox)) continue;

      this.traceFlatPolygon(ctx, site.rings, camMy);
      const isSelected = this.selection?.kind === "ramsar" && this.selection.site.id === site.id;
      ctx.fillStyle = pal.ramsarFill;
      ctx.fill("evenodd");
      ctx.strokeStyle = isSelected || surfaced ? pal.ramsarActive : pal.ramsarStroke;
      ctx.lineWidth = isSelected || surfaced ? 1.8 : 1.05;
      ctx.stroke();

      const [rx, ry] = projectLonLat(site.centroid[0], site.centroid[1], this.cam, w, h);
      ctx.beginPath();
      ctx.arc(rx, ry, surfaced || isSelected ? 4.4 : 2.9, 0, Math.PI * 2);
      ctx.fillStyle = surfaced || isSelected ? pal.ramsarActive : pal.ramsarStroke;
      ctx.fill();
      if (surfaced || isSelected) {
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
    }

    // 8. CWC Dams (44px screen-grid clustering + single pins at deep zoom)
    this.visibleDamClusters = [];
    this.visibleDamSingles = [];
    if (this.toggles.dams && this.dams.length > 0) {
      const { clusters, singles } = clusterDams(this.dams, this.cam, w, h, 44, 140);
      this.visibleDamClusters = clusters;
      this.visibleDamSingles = singles;

      // Singles
      for (let i = 0; i < singles.length; i++) {
        const s = singles[i];
        const isSel = this.selection?.kind === "dam" && this.selection.dam.id === s.dam.id;
        ctx.beginPath();
        ctx.moveTo(s.sx, s.sy - (isSel ? 6 : 4.2));
        ctx.lineTo(s.sx - (isSel ? 5 : 3.6), s.sy + (isSel ? 4 : 3));
        ctx.lineTo(s.sx + (isSel ? 5 : 3.6), s.sy + (isSel ? 4 : 3));
        ctx.closePath();
        ctx.fillStyle = isSel ? pal.cascadeSelected : pal.damDot;
        ctx.fill();
        ctx.strokeStyle = pal.damStroke;
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      // Cluster badges
      ctx.font = "700 10px Inter, system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (let i = 0; i < clusters.length; i++) {
        const cl = clusters[i];
        const r = Math.min(18, 9.5 + Math.log10(cl.count) * 4.5);
        ctx.beginPath();
        ctx.arc(cl.sx, cl.sy, r, 0, Math.PI * 2);
        ctx.fillStyle = pal.damClusterBg;
        ctx.fill();
        ctx.strokeStyle = pal.damClusterBorder;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.fillStyle = pal.damClusterText;
        ctx.fillText(String(cl.count), cl.sx, cl.sy + 0.5);
      }
    }

    // 9. Curated POIs (auto-surfaced along cascade, or visible at regional zoom, or IVC sites in Vedic mode)
    for (let i = 0; i < this.data.pois.length; i++) {
      const poi = this.data.pois[i];
      if (poi.category === "ivc" && !this.toggles.vedicMode) continue;
      const surfaced = this.linkedPoiIds.has(poi.id);
      const isSelected = this.selection?.kind === "poi" && this.selection.poi.id === poi.id;
      const visibleAtZoom = this.cam.scale >= 30 || poi.category === "ivc";
      if (!surfaced && !isSelected && !visibleAtZoom) continue;
      if (!pointInBBox(poi.lon, poi.lat, viewBox)) continue;

      const [px, py] = projectLonLat(poi.lon, poi.lat, this.cam, w, h);
      const radius = surfaced || isSelected ? 5.2 : 3.6;
      ctx.beginPath();
      if (poi.category === "ivc") {
        // Diamond icon for Indus Valley Civilization sites
        ctx.moveTo(px, py - radius - 1);
        ctx.lineTo(px + radius + 1, py);
        ctx.lineTo(px, py + radius + 1);
        ctx.lineTo(px - radius - 1, py);
        ctx.closePath();
      } else {
        ctx.arc(px, py, radius, 0, Math.PI * 2);
      }
      ctx.fillStyle = pal.poiColors[poi.category];
      ctx.fill();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = surfaced || isSelected ? 1.8 : 1.1;
      ctx.stroke();
    }

    // 10. Zoom-Tiered Cities (dots)
    if (this.toggles.cities && this.cam.scale >= 22) {
      for (let i = 0; i < this.data.cities.length; i++) {
        const c = this.data.cities[i];
        if (c.tier === 2 && this.cam.scale < 62) continue;
        if (!pointInBBox(c.lon, c.lat, viewBox)) continue;
        const [cx, cy] = projectLonLat(c.lon, c.lat, this.cam, w, h);
        ctx.beginPath();
        ctx.arc(cx, cy, c.tier === 1 ? 3.1 : 2.2, 0, Math.PI * 2);
        ctx.fillStyle = c.tier === 1 ? pal.cityDotTier1 : pal.cityDotTier2;
        ctx.fill();
        ctx.strokeStyle = pal.labelRiverHalo;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }

    // 11. "Follow the Drop" Animated Marker
    if (this.dropState) {
      const ent = this.data.hydroIndex.rivers[this.dropState.riverKey];
      const pt = ent ? interpolateSpinePoint(ent.spine, this.dropState.pct) : null;
      if (pt) {
        const [dx, dy] = projectLonLat(pt[0], pt[1], this.cam, w, h);
        const pulseR = 9 + Math.sin(this.flowPhase * Math.PI * 2) * 3;
        ctx.beginPath();
        ctx.arc(dx, dy, pulseR, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(6, 182, 212, 0.28)";
        ctx.fill();

        ctx.beginPath();
        ctx.arc(dx, dy, 5.5, 0, Math.PI * 2);
        ctx.fillStyle = pal.dropMarkerFill;
        ctx.fill();
        ctx.strokeStyle = pal.dropMarkerStroke;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }

    // 12. Priority-Sorted Collision-Free Labels
    this.drawLabels(ctx, pal, viewBox);

    ctx.restore();
  }

  private drawFlowPulses(ctx: CanvasRenderingContext2D, pal: ThemePalette, camMy: number): void {
    if (!this.cascade) return;
    const halfW = this.viewW * 0.5;
    const halfH = this.viewH * 0.5;
    const scale = this.cam.scale;
    const cLon = this.cam.centerLon;

    ctx.fillStyle = pal.pulseDot;
    const drawKeys = [
      ...this.cascade.selected,
      ...this.cascade.upstream,
      ...this.cascade.downstream,
    ];
    for (let kIdx = 0; kIdx < drawKeys.length && kIdx < 45; kIdx++) {
      const ent = this.data.hydroIndex.rivers[drawKeys[kIdx]];
      if (!ent || ent.spine.length < 2) continue;
      for (let p = 0; p < 3; p++) {
        const pct = ((this.flowPhase + p / 3 + (kIdx % 5) * 0.07) % 1) * 100;
        const pt = interpolateSpinePoint(ent.spine, pct);
        if (!pt) continue;
        const sx = halfW + (pt[0] - cLon) * scale;
        const sy = halfH - (mercatorY(pt[1]) - camMy) * scale;
        if (sx < -10 || sx > this.viewW + 10 || sy < -10 || sy > this.viewH + 10) continue;
        ctx.beginPath();
        ctx.arc(sx, sy, this.cascade.selected.has(ent.key) ? 2.8 : 2.1, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  private drawLabels(ctx: CanvasRenderingContext2D, pal: ThemePalette, viewBox: BBox): void {
    if (this.labelsHidden) return;
    const occupied = this.tmpOccupied;
    occupied.length = 0;
    const w = this.viewW;
    const h = this.viewH;

    const tryLabel = (
      text: string,
      sx: number,
      sy: number,
      font: string,
      color: string,
      halo: string,
      padX = 5,
      padY = 3
    ): boolean => {
      if (sx < 12 || sx > w - 12 || sy < 16 || sy > h - 16) return false;
      ctx.font = font;
      const metrics = ctx.measureText(text);
      const tw = metrics.width || text.length * 6;
      const th = 12;
      const box: LabelBox = {
        x0: sx - tw * 0.5 - padX,
        y0: sy - th * 0.5 - padY,
        x1: sx + tw * 0.5 + padX,
        y1: sy + th * 0.5 + padY,
      };
      if (box.x0 < 4 || box.x1 > w - 4 || box.y0 < 4 || box.y1 > h - 4) return false;
      for (let i = 0; i < occupied.length; i++) {
        const o = occupied[i];
        if (box.x1 >= o.x0 && box.x0 <= o.x1 && box.y1 >= o.y0 && box.y0 <= o.y1) {
          return false;
        }
      }
      occupied.push(box);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.lineWidth = 3;
      ctx.strokeStyle = halo;
      ctx.strokeText(text, sx, sy);
      ctx.fillStyle = color;
      ctx.fillText(text, sx, sy);
      return true;
    };

    // Priority 1: Selected & cascade rivers + active transboundary endpoint labels
    if (this.cascade) {
      const sel = this.data.hydroIndex.rivers[this.cascade.selectedKey];
      if (sel) {
        const [sx, sy] = projectLonLat(sel.labelPoint[0], sel.labelPoint[1], this.cam, w, h);
        tryLabel(
          getDisplayRiverName(sel.name, this.toggles.vedicMode, sel.basin),
          sx,
          sy - 10,
          "700 12px Merriweather, Georgia, serif",
          pal.labelCascade,
          pal.labelRiverHalo
        );
      }

      if (this.toggles.transboundary) {
        for (const ext of this.data.transboundary) {
          if (!this.cascade.allActive.has(ext.riverKey)) continue;
          const endPt =
            ext.segmentType === "upstream_origin"
              ? [ext.pts[0], ext.pts[1]]
              : [ext.pts[ext.pts.length - 2], ext.pts[ext.pts.length - 1]];
          const [ex, ey] = projectLonLat(endPt[0], endPt[1], this.cam, w, h);
          tryLabel(
            `${ext.foreignName} (${ext.segmentType === "upstream_origin" ? "Origin" : "Mouth"})`,
            ex,
            ey - 10,
            "600 10px Inter, system-ui, sans-serif",
            pal.transboundaryActive,
            pal.labelRiverHalo
          );
        }
      }

      const cascadeList = [...this.cascade.downstream, ...this.cascade.upstream]
        .map((k) => this.data.hydroIndex.rivers[k])
        .filter(Boolean)
        .sort((a, b) => b.totalLengthKm - a.totalLengthKm)
        .slice(0, 12);
      for (const r of cascadeList) {
        if (!pointInBBox(r.labelPoint[0], r.labelPoint[1], viewBox)) continue;
        const [sx, sy] = projectLonLat(r.labelPoint[0], r.labelPoint[1], this.cam, w, h);
        tryLabel(
          getDisplayRiverName(r.name, this.toggles.vedicMode, r.basin),
          sx,
          sy - 8,
          "600 10.5px Merriweather, Georgia, serif",
          pal.labelRiver,
          pal.labelRiverHalo
        );
      }
    }

    // Priority 2: Active / Surfaced Ramsar Sites & Linked POIs / IVC sites
    for (const poi of this.data.pois) {
      const surfaced = this.linkedPoiIds.has(poi.id) || (poi.category === "ivc" && this.toggles.vedicMode);
      if (!surfaced && this.cam.scale < 42) continue;
      if (!pointInBBox(poi.lon, poi.lat, viewBox)) continue;
      const [px, py] = projectLonLat(poi.lon, poi.lat, this.cam, w, h);
      tryLabel(
        poi.name,
        px,
        py - 11,
        "600 10px Inter, system-ui, sans-serif",
        pal.labelPoi,
        pal.labelRiverHalo
      );
    }

    for (const site of this.data.ramsarSites) {
      const surfaced = this.linkedRamsarIds.has(site.id);
      if (!surfaced && !(this.toggles.ramsar && this.cam.scale >= 38)) continue;
      if (!pointInBBox(site.centroid[0], site.centroid[1], viewBox)) continue;
      const [rx, ry] = projectLonLat(site.centroid[0], site.centroid[1], this.cam, w, h);
      tryLabel(
        site.name,
        rx,
        ry - 10,
        "600 9.5px Inter, system-ui, sans-serif",
        pal.ramsarActive,
        pal.labelRiverHalo
      );
    }

    // Priority 3: Major Rivers in viewport (longest first)
    const minLenKm = this.cam.scale < 22 ? 420 : this.cam.scale < 50 ? 180 : 60;
    const riverCands = Object.values(this.data.hydroIndex.rivers)
      .filter((r) => r.totalLengthKm >= minLenKm && pointInBBox(r.labelPoint[0], r.labelPoint[1], viewBox))
      .sort((a, b) => b.totalLengthKm - a.totalLengthKm)
      .slice(0, 32);

    for (const r of riverCands) {
      const [rx, ry] = projectLonLat(r.labelPoint[0], r.labelPoint[1], this.cam, w, h);
      tryLabel(
        getDisplayRiverName(r.name, this.toggles.vedicMode, r.basin),
        rx,
        ry - 7,
        "italic 600 10px Merriweather, Georgia, serif",
        pal.labelRiver,
        pal.labelRiverHalo
      );
    }

    // Priority 4: Zoom-Tiered Cities
    if (this.toggles.cities && this.cam.scale >= 22) {
      for (const c of this.data.cities) {
        if (c.tier === 2 && this.cam.scale < 62) continue;
        if (!pointInBBox(c.lon, c.lat, viewBox)) continue;
        const [cx, cy] = projectLonLat(c.lon, c.lat, this.cam, w, h);
        tryLabel(
          c.name,
          cx,
          cy + 10,
          c.tier === 1 ? "600 10.5px Inter, system-ui, sans-serif" : "500 9.5px Inter, system-ui, sans-serif",
          pal.labelCity,
          pal.labelRiverHalo
        );
      }
    }

    // Priority 5: State labels & highlighted Districts
    for (const st of this.data.states) {
      if (!pointInBBox(st.centroid[0], st.centroid[1], viewBox)) continue;
      const [sx, sy] = projectLonLat(st.centroid[0], st.centroid[1], this.cam, w, h);
      tryLabel(
        st.name.toUpperCase(),
        sx,
        sy,
        "700 9px Inter, system-ui, sans-serif",
        pal.labelState,
        pal.labelStateHalo,
        8,
        6
      );
    }

    if (this.cam.scale >= 44 && (this.highlightedDistrictCodes.size > 0 || this.highlightedDistrictNames.size > 0)) {
      for (const dt of this.districts) {
        const isLit =
          this.highlightedDistrictCodes.has(dt.dtcode) ||
          this.highlightedDistrictNames.has(dt.district.toLowerCase());
        if (!isLit || !pointInBBox(dt.centroid[0], dt.centroid[1], viewBox)) continue;
        const [dx, dy] = projectLonLat(dt.centroid[0], dt.centroid[1], this.cam, w, h);
        tryLabel(
          dt.district,
          dx,
          dy,
          "500 8.5px Inter, system-ui, sans-serif",
          pal.labelDistrict,
          pal.labelStateHalo
        );
      }
    }
  }
}
