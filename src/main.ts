import "./style.css";
import { HydroMapLoader } from "./data/mapLoader";
import { getDisplayRiverName } from "./data/vedic";
import { CanvasMap } from "./map/CanvasMap";
import { InputController } from "./map/InputController";
import {
  HitCandidate,
  LayerToggles,
  RiverCascade,
  SelectionTarget,
  StartupDataBundle,
  ThemeId,
} from "./types";

declare global {
  interface Window {
    __jalBharat?: {
      map: CanvasMap;
      data: StartupDataBundle;
      selectRiver: (nameOrKey: string, flyTo?: boolean) => boolean;
      setDropProgress: (riverKey: string | null, pct: number) => void;
      getStats: () => {
        totalRivers: number;
        totalRamsar: number;
        totalCities: number;
        totalTransboundary: number;
        theme: ThemeId;
        toggles: LayerToggles;
        selectedKind: string | null;
        selectedRiverKey: string | null;
        cascadeCount: number;
      };
    };
  }
}

export async function bootJalBharat(): Promise<void> {
  const mapContainer = document.getElementById("mapContainer");
  const baseCanvas = document.getElementById("baseCanvas") as HTMLCanvasElement | null;
  const dynCanvas = document.getElementById("dynCanvas") as HTMLCanvasElement | null;
  const startupOverlay = document.getElementById("startupOverlay");
  const startupText = document.getElementById("startupText");
  const startupProgressBar = document.getElementById("startupProgressBar");
  const loadingToast = document.getElementById("loadingToast");
  const disambigPopup = document.getElementById("disambigPopup");
  const selectionBar = document.getElementById("selectionBar");

  if (!mapContainer || !baseCanvas || !dynCanvas) {
    throw new Error("Missing required map canvas DOM elements");
  }

  let toastTimer: number | null = null;
  const showToast = (msg: string | null) => {
    if (!loadingToast) return;
    if (toastTimer !== null) {
      window.clearTimeout(toastTimer);
      toastTimer = null;
    }
    if (!msg) {
      loadingToast.classList.add("hidden");
      loadingToast.textContent = "";
      return;
    }
    loadingToast.textContent = msg;
    loadingToast.classList.remove("hidden");
    toastTimer = window.setTimeout(() => {
      loadingToast.classList.add("hidden");
    }, 2600);
  };

  const loader = new HydroMapLoader(showToast);
  const data = await loader.loadStartup((loaded, total, label) => {
    const pct = Math.round((loaded / total) * 100);
    if (startupProgressBar) startupProgressBar.style.width = `${pct}%`;
    if (startupText) startupText.textContent = `Loading official Survey of India & NWIC maps... (${label})`;
  });

  const renderSelectionBar = (target: SelectionTarget | null, cascade: RiverCascade | null) => {
    if (!selectionBar) return;
    if (!target) {
      selectionBar.classList.add("hidden");
      selectionBar.innerHTML = "";
      return;
    }

    const vedic = map.getToggles().vedicMode;
    let title = "";
    let badge = "";
    let meta = "";
    let tbNote = "";

    if (target.kind === "river") {
      const r = target.river;
      title = getDisplayRiverName(r.name, vedic, r.basin);
      badge = `${r.basin} · ${Math.round(r.totalLengthKm)} km`;
      const upCnt = cascade ? cascade.upstream.size : 0;
      const downChain = cascade
        ? [...cascade.downstream]
            .map((k) => data.hydroIndex.rivers[k]?.name)
            .filter(Boolean)
            .join(" → ")
        : "";
      const downPart = downChain ? `Downstream: ${downChain}` : "Terminal stem to sea/sink";
      meta = `${r.states.join(", ")} · ${r.districts.length} districts · ${upCnt} upstream tributaries · ${downPart}`;
      if (target.transboundaryHits.length > 0) {
        tbNote = target.transboundaryHits
          .map(
            (tb) =>
              `Transboundary ${tb.segmentType === "upstream_origin" ? "Origin" : "Mouth"}: ${tb.foreignName} (${tb.endpointLabel})`
          )
          .join(" | ");
      }
    } else if (target.kind === "transboundary") {
      const ext = target.ext;
      title = `${ext.foreignName} (${ext.riverName})`;
      badge = ext.segmentType === "upstream_origin" ? "Upstream Origin" : "Downstream Mouth";
      meta = `${ext.region} · Crossing: ${ext.borderCrossing} · ~${ext.roughLengthKm} km`;
      tbNote = `${ext.endpointLabel} — ${ext.roughNotes}`;
    } else if (target.kind === "minor_stream") {
      const st = target.stream;
      title = st.name;
      badge = `LOD1 Stream · ${st.lengthKm} km`;
      meta = `${st.subBasin || st.basin}${st.confluence ? ` · Joins ${st.confluence}` : ""}`;
    } else if (target.kind === "dam") {
      const d = target.dam;
      title = d.n;
      badge = `CWC Dam · ${d.st}`;
      meta = `District: ${d.dt}${d.h ? ` · Height ${d.h}m` : ""}${d.yr ? ` · Built ${d.yr}` : ""}${d.ag ? ` · ${d.ag}` : ""}`;
    } else if (target.kind === "ramsar") {
      const s = target.site;
      title = s.name;
      badge = s.isRecentAddition ? "Ramsar Site (2024–26)" : "Ramsar Wetland";
      meta = `${s.state}${s.district ? `, ${s.district}` : ""}${s.areaHa ? ` · ${s.areaHa.toLocaleString()} ha` : ""}`;
    } else if (target.kind === "glacial_lake") {
      const g = target.lake;
      title = g.name;
      badge = `Glacial Lake · ${g.basin}`;
      meta = `${g.state}${g.elevationM ? ` · ${g.elevationM} m` : ""}${g.areaHa ? ` · ${g.areaHa} ha` : ""}`;
    } else if (target.kind === "interbasin_link") {
      const l = target.link;
      title = l.name;
      badge = `NWDA Link · ${l.lengthKm} km`;
      meta = l.component;
    } else if (target.kind === "basin") {
      const b = target.basin;
      title = `${b.name} Basin`;
      badge = `CWC Basin #${b.bacode}`;
      meta = `${b.areaSqKm ? `${b.areaSqKm.toLocaleString()} sq km · ` : ""}${b.statesText || ""}`;
    } else if (target.kind === "poi") {
      const p = target.poi;
      title = p.name;
      badge = p.category.toUpperCase();
      meta = `${p.state} · ${p.riverHint} — ${p.subtitle}`;
    } else if (target.kind === "city") {
      const c = target.city;
      title = c.name;
      badge = `Tier ${c.tier} City`;
      meta = `${c.state} · River: ${c.riverHint}`;
    }

    selectionBar.innerHTML = "";
    const header = document.createElement("div");
    header.className = "sel-header";
    const titleEl = document.createElement("div");
    titleEl.className = "sel-title";
    titleEl.textContent = title;
    const rightWrap = document.createElement("div");
    rightWrap.style.display = "flex";
    rightWrap.style.alignItems = "center";
    rightWrap.style.gap = "6px";
    const badgeEl = document.createElement("span");
    badgeEl.className = "sel-badge";
    badgeEl.textContent = badge;
    const closeBtn = document.createElement("button");
    closeBtn.className = "sel-close";
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "Clear selection");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", () => map.selectTarget(null));
    rightWrap.append(badgeEl, closeBtn);
    header.append(titleEl, rightWrap);

    const metaEl = document.createElement("div");
    metaEl.className = "sel-meta";
    metaEl.textContent = meta;

    selectionBar.append(header, metaEl);
    if (tbNote) {
      const tbEl = document.createElement("div");
      tbEl.className = "sel-tb";
      tbEl.textContent = tbNote;
      selectionBar.append(tbEl);
    }
    selectionBar.classList.remove("hidden");
  };

  const hideDisambigPopup = () => {
    if (!disambigPopup) return;
    disambigPopup.classList.add("hidden");
    disambigPopup.innerHTML = "";
  };

  const showDisambigPopup = (sx: number, sy: number, candidates: HitCandidate[]) => {
    if (!disambigPopup) return;
    disambigPopup.innerHTML = "";
    const heading = document.createElement("div");
    heading.className = "popup-title";
    heading.textContent = "Confluence / Nearby Features";
    disambigPopup.append(heading);

    for (const c of candidates) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "popup-item";
      const strong = document.createElement("strong");
      strong.textContent = c.label;
      const sub = document.createElement("span");
      sub.textContent = c.sublabel;
      btn.append(strong, sub);
      btn.addEventListener("click", () => {
        hideDisambigPopup();
        map.selectTarget(c.target);
      });
      disambigPopup.append(btn);
    }

    const { width, height } = map.getSize();
    const left = Math.max(8, Math.min(width - 230, sx - 90));
    const top = Math.max(104, Math.min(height - 190, sy - 20));
    disambigPopup.style.left = `${left}px`;
    disambigPopup.style.top = `${top}px`;
    disambigPopup.classList.remove("hidden");
  };

  const map = new CanvasMap(baseCanvas, dynCanvas, data, loader, {
    onSelect: (target, cascade) => renderSelectionBar(target, cascade),
    onLoadingToast: showToast,
  });

  const input = new InputController(dynCanvas, map, {
    onDisambiguate: showDisambigPopup,
    onDismissPopup: hideDisambigPopup,
  });

  // ResizeObserver for crisp layout across orientation / mobile URL bar changes
  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        map.resize(entry.contentRect.width, entry.contentRect.height);
      }
    });
    ro.observe(mapContainer);
  }

  // Wire Theme, Vedic, Full System, Zoom & Layer Toggles
  const btnTheme = document.getElementById("btnTheme");
  const btnVedic = document.getElementById("btnVedic");
  const btnFullSystem = document.getElementById("btnFullSystem");
  const btnZoomIn = document.getElementById("btnZoomIn");
  const btnZoomOut = document.getElementById("btnZoomOut");
  const btnReset = document.getElementById("btnReset");

  btnTheme?.addEventListener("click", () => {
    const next: ThemeId = map.getTheme() === "daylight" ? "neon" : "daylight";
    document.documentElement.setAttribute("data-theme", next);
    map.setTheme(next);
    btnTheme.textContent = next === "neon" ? "Daylight" : "Dark Neon";
    btnTheme.classList.toggle("active", next === "neon");
    btnTheme.setAttribute("aria-pressed", String(next === "neon"));
  });

  btnVedic?.addEventListener("click", () => {
    const next = !map.getToggles().vedicMode;
    map.setToggle("vedicMode", next);
    btnVedic.classList.toggle("active", next);
    btnVedic.setAttribute("aria-pressed", String(next));
    const { target, cascade } = map.getSelection();
    renderSelectionBar(target, cascade);
  });

  btnFullSystem?.addEventListener("click", () => {
    const next = !map.getToggles().fullSystem;
    map.setToggle("fullSystem", next);
    btnFullSystem.classList.toggle("active", next);
    btnFullSystem.setAttribute("aria-pressed", String(next));
    const { target, cascade } = map.getSelection();
    renderSelectionBar(target, cascade);
  });

  btnZoomIn?.addEventListener("click", () => {
    const { width, height } = map.getSize();
    map.zoomAt(1.5, width * 0.5, height * 0.5);
  });
  btnZoomOut?.addEventListener("click", () => {
    const { width, height } = map.getSize();
    map.zoomAt(1 / 1.5, width * 0.5, height * 0.5);
  });
  btnReset?.addEventListener("click", () => map.resetView(true));

  document.querySelectorAll<HTMLButtonElement>(".layer-chip[data-layer]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const layer = btn.dataset.layer as keyof LayerToggles;
      const next = !map.getToggles()[layer];
      map.setToggle(layer, next);
      btn.classList.toggle("active", next);
      btn.setAttribute("aria-pressed", String(next));
    });
  });

  // Expose debug/E2E hook
  window.__jalBharat = {
    map,
    data,
    selectRiver: (nameOrKey: string, flyTo = true) => {
      if (data.hydroIndex.rivers[nameOrKey]) {
        return Boolean(map.selectRiverByKey(nameOrKey, flyTo));
      }
      const lower = nameOrKey.toLowerCase();
      const hits = Object.values(data.hydroIndex.rivers).filter(
        (r) => r.name.toLowerCase() === lower || r.name.toLowerCase().includes(lower)
      );
      hits.sort((a, b) => b.totalLengthKm - a.totalLengthKm);
      if (!hits.length) return false;
      return Boolean(map.selectRiverByKey(hits[0].key, flyTo));
    },
    setDropProgress: (riverKey: string | null, pct: number) => map.setDropProgress(riverKey, pct),
    getStats: () => {
      const { target, cascade } = map.getSelection();
      return {
        totalRivers: data.hydroIndex.totalRivers,
        totalRamsar: data.ramsarSites.length,
        totalCities: data.cities.length,
        totalTransboundary: data.transboundary.length,
        theme: map.getTheme(),
        toggles: map.getToggles(),
        selectedKind: target?.kind || null,
        selectedRiverKey: cascade?.selectedKey || null,
        cascadeCount: cascade ? cascade.allActive.size : 0,
      };
    },
  };

  map.renderNow();
  startupOverlay?.classList.add("hidden");
  void input;
}

if (typeof window !== "undefined" && !("__JAL_BHARAT_NO_AUTO_BOOT__" in window)) {
  void bootJalBharat();
}
