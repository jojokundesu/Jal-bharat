import { HydroMapLoader } from "./data/mapLoader";
import { ContentPackBundle, loadContentPacks } from "./data/packLoader";
import { CanvasMap } from "./map/CanvasMap";
import { InputController } from "./map/InputController";
import {
  HitCandidate,
  LayerToggles,
  SelectionTarget,
  StartupDataBundle,
  ThemeId,
} from "./types";
import { BottomSheet } from "./ui/BottomSheet";
import { RiverComparator } from "./ui/Comparator";
import { DossierRenderer } from "./ui/DossierRenderer";
import { HistoryNav } from "./ui/HistoryNav";
import { QuizArena } from "./ui/QuizArena";
import { GlossPopupController, RichTextEngine } from "./ui/RichText";
import { SearchMatch, SmartSearch } from "./ui/Search";
import { StudyStore } from "./ui/StudyStore";

export interface JalBharatController {
  map: CanvasMap;
  loader: HydroMapLoader;
  data: StartupDataBundle;
  packs: ContentPackBundle;
  study: StudyStore;
  sheet: BottomSheet;
  historyNav: HistoryNav;
  search: SmartSearch;
  comparator: RiverComparator;
  quiz: QuizArena;
  selectRiver: (nameOrKey: string, flyTo?: boolean) => boolean;
  setDropProgress: (riverKey: string | null, pct: number) => void;
  getStats: () => {
    totalRivers: number;
    totalRamsar: number;
    totalCities: number;
    totalTransboundary: number;
    cascadeCount: number;
    theme: ThemeId;
    toggles: LayerToggles;
  };
  destroy: () => void;
}

declare global {
  interface Window {
    __jalBharat?: JalBharatController;
    __JAL_BHARAT_NO_AUTO_BOOT__?: boolean;
  }
}

function esc(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export async function bootJalBharat(): Promise<JalBharatController> {
  const baseCanvas = document.getElementById("baseCanvas") as HTMLCanvasElement;
  const dynCanvas = document.getElementById("dynCanvas") as HTMLCanvasElement;
  const mapStage = document.getElementById("mapStage") as HTMLElement;

  const searchInput = document.getElementById("searchInput") as HTMLInputElement;
  const clearSearchBtn = document.getElementById("clearSearchBtn") as HTMLButtonElement;
  const searchDropdown = document.getElementById("searchDropdown") as HTMLElement;

  const compareBtn = document.getElementById("compareBtn") as HTMLButtonElement;
  const backupBtn = document.getElementById("backupBtn") as HTMLButtonElement;
  const themeToggleBtn = document.getElementById("themeToggleBtn") as HTMLButtonElement;
  const resetViewBtn = document.getElementById("resetViewBtn") as HTMLButtonElement;
  const examModeBtn = document.getElementById("examModeBtn") as HTMLButtonElement;
  const quizArenaBtn = document.getElementById("quizArenaBtn") as HTMLButtonElement;
  const cascadeBar = document.getElementById("cascadeBar") as HTMLElement;
  const quizArenaBar = document.getElementById("quizArenaBar") as HTMLElement;
  const disambigPopup = document.getElementById("disambigPopup") as HTMLElement;

  const bottomSheetEl = document.getElementById("bottomSheet") as HTMLElement;
  const sheetHandle = document.getElementById("sheetHandle") as HTMLElement;
  const sheetHeader = document.getElementById("sheetHeader") as HTMLElement;
  const sheetCycleBtn = document.getElementById("sheetCycleBtn") as HTMLButtonElement;
  const sheetCloseBtn = document.getElementById("sheetCloseBtn") as HTMLButtonElement;
  const sheetScroll = document.getElementById("sheetScroll") as HTMLElement;
  const sheetBody = document.getElementById("sheetBody") as HTMLElement;

  const glossPopupEl = document.getElementById("glossPopup") as HTMLElement;
  const comparatorModal = document.getElementById("comparatorModal") as HTMLElement;
  const backupModal = document.getElementById("backupModal") as HTMLElement;
  const loadingToast = document.getElementById("loadingToast") as HTMLElement;

  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  const showToast = (msg: string | null) => {
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    if (!msg) {
      loadingToast.hidden = true;
      loadingToast.textContent = "";
      return;
    }
    loadingToast.textContent = msg;
    loadingToast.hidden = false;
    toastTimer = setTimeout(() => {
      loadingToast.hidden = true;
    }, 2800);
  };

  showToast("Loading official India hydrology atlas...");

  const loader = new HydroMapLoader((msg) => showToast(msg));
  const [data, packs] = await Promise.all([loader.loadStartup(), loadContentPacks()]);
  showToast(null);

  const historyNav = new HistoryNav();
  const study = new StudyStore();
  const richText = new RichTextEngine(packs.glossary, packs.spotlights);

  let currentTheme: ThemeId = "daylight";
  let examMode = false;
  let vedicMode = false;
  let currentSelection: SelectionTarget | null = null;

  const hideDisambig = () => {
    disambigPopup.hidden = true;
    disambigPopup.innerHTML = "";
  };

  const sheet = new BottomSheet({
    sheetEl: bottomSheetEl,
    handleEl: sheetHandle,
    cycleBtn: sheetCycleBtn,
    scrollEl: sheetScroll,
    historyNav,
  });

  const renderCascadeBreadcrumb = (riverKey: string | null) => {
    if (!riverKey || !data.hydroIndex.rivers[riverKey]) {
      cascadeBar.hidden = true;
      cascadeBar.innerHTML = "";
      return;
    }
    const chain: string[] = [];
    const seen = new Set<string>();
    let curr: string | null = riverKey;
    while (curr && !seen.has(curr) && chain.length < 8) {
      seen.add(curr);
      chain.push(curr);
      curr = data.hydroIndex.rivers[curr]?.parentKey || null;
    }

    if (chain.length <= 1) {
      const r = data.hydroIndex.rivers[chain[0]];
      cascadeBar.innerHTML = `<button type="button" class="crumb-btn is-current" data-crumb-key="${esc(
        r.key
      )}">${esc(r.name)} (Mainstem)</button>`;
      cascadeBar.hidden = false;
    } else {
      cascadeBar.innerHTML = chain
        .map((k, idx) => {
          const r = data.hydroIndex.rivers[k];
          if (!r) return "";
          const cls = idx === 0 ? "crumb-btn is-current" : "crumb-btn";
          return `<button type="button" class="${cls}" data-crumb-key="${esc(r.key)}">${esc(
            r.name
          )}</button>`;
        })
        .filter(Boolean)
        .join(`<span class="crumb-arrow">→</span>`);
      cascadeBar.hidden = false;
    }

    cascadeBar.querySelectorAll<HTMLButtonElement>("[data-crumb-key]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.crumbKey;
        if (key) selectRiverByKey(key, true);
      });
    });
  };

  const map = new CanvasMap(baseCanvas, dynCanvas, data, loader, {
    onLoadingToast: showToast,
    onSelect: (sel) => {
      currentSelection = sel;
      if (!sel) {
        sheet.setDetent("closed");
        renderCascadeBreadcrumb(null);
        return;
      }
      renderActiveDossier(sel);
    },
  });

  const dossierRenderer = new DossierRenderer({
    startup: data,
    packs,
    richText,
    study,
    actions: {
      onSelectRiverKey: (key) => selectRiverByKey(key, true),
      onSelectRamsarId: (id) => selectRamsarById(id, true),
      onSelectPoiId: (id) => selectPoiById(id, true),
      onCompareRiver: (key) => comparator.open(key),
      onDropScrub: (riverKey, pct) => map.setDropProgress(riverKey, pct),
      onToast: (msg) => showToast(msg),
    },
  });

  const renderActiveDossier = (sel: SelectionTarget) => {
    dossierRenderer.render(sel, { examMode, vedicMode }, sheetHeader, sheetBody);
    if (sheet.getDetent() === "closed") {
      sheet.setDetent("peek");
    }
    if (sel.kind === "river") {
      renderCascadeBreadcrumb(sel.river.key);
    } else if (sel.kind === "transboundary" && sel.river) {
      renderCascadeBreadcrumb(sel.river.key);
    } else if (sel.kind === "minor_stream" && sel.linkedParent) {
      renderCascadeBreadcrumb(sel.linkedParent.key);
    } else if (sel.kind === "poi" && sel.river) {
      renderCascadeBreadcrumb(sel.river.key);
    } else {
      renderCascadeBreadcrumb(null);
    }
  };

  const selectRiverByKey = (riverKey: string, expandHalf = false) => {
    const river = map.selectRiverByKey(riverKey, true);
    if (!river) return false;
    if (expandHalf) sheet.setDetent("half");
    return true;
  };

  const selectRiverByNameOrKey = (nameOrKey: string, flyTo = true): boolean => {
    const exactKey = data.hydroIndex.rivers[nameOrKey];
    if (exactKey) {
      map.selectRiverByKey(exactKey.key, flyTo);
      return true;
    }
    const low = nameOrKey.trim().toLowerCase();
    const allRivers = Object.values(data.hydroIndex.rivers);
    const exactMatch = allRivers.find((r) => r.name.toLowerCase() === low);
    const match =
      exactMatch ||
      allRivers.find((r) => r.name.toLowerCase().startsWith(low)) ||
      allRivers.find((r) => r.name.toLowerCase().includes(low));
    if (!match) return false;
    map.selectRiverByKey(match.key, flyTo);
    return true;
  };

  const selectRamsarById = (ramsarId: string, expandHalf = false) => {
    const site = data.ramsarSites.find((s) => s.id === ramsarId);
    if (!site) return;
    map.selectTarget({ kind: "ramsar", site });
    map.flyToPoint(site.centroid[0], site.centroid[1], 75);
    if (expandHalf) sheet.setDetent("half");
  };

  const selectPoiById = (poiId: string, expandHalf = false) => {
    const poi = data.pois.find((p) => p.id === poiId);
    if (poi) {
      const river = poi.riverKey ? data.hydroIndex.rivers[poi.riverKey] || null : null;
      map.selectTarget({ kind: "poi", poi, river });
      map.flyToPoint(poi.lon, poi.lat, 85);
      if (expandHalf) sheet.setDetent("half");
      return;
    }
    const t1Poi = packs.poiById.get(poiId);
    if (t1Poi) {
      if (t1Poi.matchRamsarName) {
        const rSite = data.ramsarSites.find(
          (r) => r.name.toLowerCase() === t1Poi.matchRamsarName!.toLowerCase()
        );
        if (rSite) {
          selectRamsarById(rSite.id, expandHalf);
          return;
        }
      }
      const river = t1Poi.riverKey ? data.hydroIndex.rivers[t1Poi.riverKey] || null : null;
      const synthPoi = {
        id: t1Poi.id,
        name: t1Poi.name,
        category:
          t1Poi.kind === "glacier"
            ? ("glacier" as const)
            : t1Poi.kind === "waterfall"
              ? ("waterfall" as const)
              : ("sacred" as const),
        lon: t1Poi.coords[0],
        lat: t1Poi.coords[1],
        state: t1Poi.state,
        riverHint: river?.name || t1Poi.badge,
        riverKey: t1Poi.riverKey || null,
        subtitle: t1Poi.badge,
      };
      map.selectTarget({ kind: "poi", poi: synthPoi, river });
      map.flyToPoint(synthPoi.lon, synthPoi.lat, 85);
      if (expandHalf) sheet.setDetent("half");
    }
  };

  const glossPopup = new GlossPopupController({
    popupEl: glossPopupEl,
    richText,
    historyNav,
    onViewOnMap: (targetId) => {
      if (data.hydroIndex.rivers[targetId]) {
        selectRiverByKey(targetId, false);
        sheet.setDetent("peek");
      } else {
        const packRiver = packs.rivers.find((r) => r.id === targetId);
        if (packRiver && data.hydroIndex.rivers[packRiver.hydroKey]) {
          selectRiverByKey(packRiver.hydroKey, false);
          sheet.setDetent("peek");
        } else {
          selectPoiById(targetId, false);
          sheet.setDetent("peek");
        }
      }
    },
  });

  const comparator = new RiverComparator({
    modalEl: comparatorModal,
    startup: data,
    packs,
    historyNav,
    onJumpRiver: (key) => selectRiverByKey(key, true),
  });

  const quiz = new QuizArena({
    barEl: quizArenaBar,
    startup: data,
    historyNav,
    study,
    onToggleLabels: (hidden) => map.setLabelsHidden(hidden),
    onRevealTarget: (q) => {
      if (q.kind === "river" && q.targetKey && data.hydroIndex.rivers[q.targetKey]) {
        map.selectRiverByKey(q.targetKey, true);
      } else if (q.kind === "ramsar" && q.targetRamsarId) {
        const s = data.ramsarSites.find((x) => x.id === q.targetRamsarId);
        if (s) {
          map.selectTarget({ kind: "ramsar", site: s });
          map.flyToPoint(s.centroid[0], s.centroid[1], 65);
        }
      }
    },
    onExitQuiz: () => {
      quizArenaBtn.classList.remove("is-active");
      quizArenaBtn.setAttribute("aria-pressed", "false");
    },
  });

  const handleSearchPick = (match: SearchMatch) => {
    const p = match.payload;
    if (p.type === "river") {
      selectRiverByKey(p.riverKey, true);
    } else if (p.type === "transboundary") {
      const river = data.hydroIndex.rivers[p.ext.riverKey] || null;
      map.selectTarget({ kind: "transboundary", ext: p.ext, river });
      map.flyToBounds(p.ext.bbox, 55, 0.14);
      sheet.setDetent("half");
    } else if (p.type === "ramsar") {
      selectRamsarById(p.site.id, true);
    } else if (p.type === "poi") {
      selectPoiById(p.poiId, true);
    } else if (p.type === "dam") {
      map.setToggle("dams", true);
      document.querySelector('[data-toggle="dams"]')?.classList.add("is-active");
      map.selectTarget({ kind: "dam", dam: p.dam });
      map.flyToPoint(p.dam.lon, p.dam.lat, 85);
      sheet.setDetent("half");
    } else if (p.type === "glacial") {
      map.setToggle("glacial", true);
      document.querySelector('[data-toggle="glacial"]')?.classList.add("is-active");
      map.selectTarget({ kind: "glacial_lake", lake: p.lake });
      map.flyToPoint(p.lake.centroid[0], p.lake.centroid[1], 85);
      sheet.setDetent("half");
    } else if (p.type === "link") {
      map.setToggle("links", true);
      document.querySelector('[data-toggle="links"]')?.classList.add("is-active");
      map.selectTarget({ kind: "interbasin_link", link: p.link });
      map.flyToBounds(p.link.bbox, 55, 0.14);
      sheet.setDetent("half");
    } else if (p.type === "city") {
      map.selectTarget({ kind: "city", city: p.city });
      map.flyToPoint(p.city.lon, p.city.lat, 75);
      sheet.setDetent("half");
    } else if (p.type === "spotlight") {
      glossPopup.openSpotlight(p.key);
    }
  };

  const search = new SmartSearch({
    inputEl: searchInput,
    clearBtn: clearSearchBtn,
    dropdownEl: searchDropdown,
    startup: data,
    packs,
    historyNav,
    getDams: () => map.getDams(),
    getGlacial: () => map.getGlacialLakes(),
    onPick: handleSearchPick,
  });

  // ResizeObserver for crisp Canvas sizing
  const resize = () => {
    const rect = mapStage.getBoundingClientRect();
    map.resize(rect.width || window.innerWidth || 360, rect.height || window.innerHeight || 800);
  };
  resize();
  map.resetView(false);
  map.renderNow();

  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
  ro?.observe(mapStage);
  window.addEventListener("resize", resize);

  const showDisambiguation = (sx: number, sy: number, candidates: HitCandidate[]) => {
    disambigPopup.innerHTML = `<div class="disambig-title">Nearby Features</div>`;
    for (const c of candidates) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "disambig-item";
      btn.innerHTML = `<strong>${esc(c.label)}</strong><span>${esc(c.sublabel)}</span>`;
      btn.addEventListener("click", () => {
        hideDisambig();
        map.selectTarget(c.target);
        if (c.target.kind === "river") map.flyToBounds(c.target.river.bbox, 52, 0.14);
      });
      disambigPopup.appendChild(btn);
    }
    const maxW = mapStage.clientWidth || 360;
    const maxH = mapStage.clientHeight || 800;
    const left = Math.max(10, Math.min(maxW - 246, sx - 110));
    const top = Math.max(106, Math.min(maxH - 220, sy + 12));
    disambigPopup.style.left = `${left}px`;
    disambigPopup.style.top = `${top}px`;
    disambigPopup.hidden = false;
  };

  const inputCtrl = new InputController(dynCanvas, map, {
    onDismissPopup: hideDisambig,
    onDisambiguate: (sx, sy, candidates) => showDisambiguation(sx, sy, candidates),
    onTapIntercept: (sx, sy, candidates) => {
      if (!quiz.isActive()) return false;
      const lonLat = map.unproject(sx, sy);
      return quiz.handleMapTap(candidates, lonLat);
    },
  });

  // Top HUD controls
  resetViewBtn.addEventListener("click", () => {
    hideDisambig();
    map.resetView(true);
  });

  themeToggleBtn.addEventListener("click", () => {
    currentTheme = currentTheme === "daylight" ? "neon" : "daylight";
    document.documentElement.setAttribute("data-theme", currentTheme);
    themeToggleBtn.textContent = currentTheme === "daylight" ? "☾" : "☀";
    map.setTheme(currentTheme);
  });

  compareBtn.addEventListener("click", () => {
    const activeKey =
      currentSelection?.kind === "river" ? currentSelection.river.key : undefined;
    comparator.open(activeKey);
  });

  examModeBtn.addEventListener("click", () => {
    examMode = !examMode;
    examModeBtn.classList.toggle("is-active", examMode);
    examModeBtn.setAttribute("aria-pressed", String(examMode));
    if (currentSelection) renderActiveDossier(currentSelection);
    showToast(examMode ? "Exam Mode ON: Exam Vault pinned" : "Storytelling Mode restored");
  });

  quizArenaBtn.addEventListener("click", () => {
    if (quiz.isActive()) {
      quiz.stop(true);
    } else {
      sheet.setDetent("closed");
      quizArenaBtn.classList.add("is-active");
      quizArenaBtn.setAttribute("aria-pressed", "true");
      quiz.start();
    }
  });

  sheetCloseBtn.addEventListener("click", () => {
    map.selectTarget(null);
    sheet.setDetent("closed");
  });

  // Layer Toggle Pills
  const toggleBtns = document.querySelectorAll<HTMLButtonElement>("[data-toggle]");
  toggleBtns.forEach((btn) => {
    const key = btn.dataset.toggle as keyof LayerToggles;
    btn.addEventListener("click", () => {
      const next = !btn.classList.contains("is-active");
      btn.classList.toggle("is-active", next);
      btn.setAttribute("aria-pressed", String(next));
      map.setToggle(key, next);
      if (key === "vedicMode") {
        vedicMode = next;
        if (currentSelection) renderActiveDossier(currentSelection);
      }
    });
  });

  // Study Progress & JSON Backup Modal
  const openBackupModal = () => {
    const stats = study.getQuizStats();
    const masteredCount = study.getMasteredCount();
    const acc = stats.played ? Math.round((stats.correct / stats.played) * 100) : 0;
    backupModal.innerHTML = `
      <div class="cmp-dialog" role="dialog" aria-label="Study progress and backup">
        <div class="cmp-head">
          <h2>📚 Study Progress & Backup</h2>
          <button type="button" class="cmp-close" data-bk-close>×</button>
        </div>
        <div class="stat-strip" style="margin-bottom:10px">
          <div class="stat-pill"><span class="st-k">Mastered Topics</span><span class="st-v">${masteredCount}</span></div>
          <div class="stat-pill"><span class="st-k">Quiz Accuracy</span><span class="st-v">${acc}% (${stats.correct}/${stats.played})</span></div>
          <div class="stat-pill"><span class="st-k">Best Streak</span><span class="st-v">${stats.bestStreak}</span></div>
          <div class="stat-pill"><span class="st-k">Storage</span><span class="st-v">Offline LocalStorage</span></div>
        </div>
        <div class="action-row" style="margin-bottom:10px">
          <button type="button" class="act-btn is-on" data-bk-download>⬇ Export Backup JSON</button>
          <button type="button" class="act-btn" data-bk-copy>📋 Copy Backup JSON</button>
        </div>
        <label class="cmp-pick">
          <span>Restore from Backup JSON:</span>
          <textarea id="bkPasteBox" class="study-note-input" rows="4" placeholder='Paste Jal-Bharat backup JSON here...'></textarea>
        </label>
        <div class="cmp-footer">
          <button type="button" class="cmp-jump" data-bk-restore>Import & Restore</button>
        </div>
      </div>
    `;
    const closeBk = (fromUi = true) => {
      backupModal.hidden = true;
      if (fromUi) historyNav.removeLayer("backupModal");
    };
    backupModal.hidden = false;
    historyNav.pushLayer("backupModal", () => closeBk(false));
    backupModal.querySelector("[data-bk-close]")?.addEventListener("click", () => closeBk(true));
    backupModal.querySelector("[data-bk-copy]")?.addEventListener("click", () => {
      const json = study.exportBackup();
      if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(json);
      showToast("Backup JSON copied!");
    });
    backupModal.querySelector("[data-bk-download]")?.addEventListener("click", () => {
      const blob = new Blob([study.exportBackup()], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `jal-bharat-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    });
    backupModal.querySelector("[data-bk-restore]")?.addEventListener("click", () => {
      const raw = (backupModal.querySelector("#bkPasteBox") as HTMLTextAreaElement)?.value || "";
      const res = study.importBackup(raw);
      if (res.ok) {
        closeBk(true);
        if (currentSelection) renderActiveDossier(currentSelection);
        showToast(`Restored ${res.importedCount} study entries!`);
      } else {
        showToast(res.error || "Invalid backup JSON");
      }
    });
  };
  backupBtn.addEventListener("click", openBackupModal);

  const controller: JalBharatController = {
    map,
    loader,
    data,
    packs,
    study,
    sheet,
    historyNav,
    search,
    comparator,
    quiz,
    selectRiver: selectRiverByNameOrKey,
    setDropProgress: (k, p) => map.setDropProgress(k, p),
    getStats: () => ({
      totalRivers: Object.keys(data.hydroIndex.rivers).length,
      totalRamsar: data.ramsarSites.length,
      totalCities: data.cities.length,
      totalTransboundary: data.transboundary.length,
      cascadeCount: map.getSelection().cascade?.allActive.size || 0,
      theme: map.getTheme(),
      toggles: map.getToggles(),
    }),
    destroy: () => {
      ro?.disconnect();
      window.removeEventListener("resize", resize);
      inputCtrl.destroy();
      map.destroy();
      glossPopup.destroy();
      historyNav.destroy();
    },
  };
  window.__jalBharat = controller;
  return controller;
}

// Offline PWA Service Worker Registration with User-Controlled Update Toast
function registerServiceWorker(): void {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("./sw.js")
      .then((reg) => {
        const showUpdate = (worker: ServiceWorker) => {
          const banner = document.getElementById("swUpdateBanner");
          if (!banner) return;
          banner.hidden = false;
          banner.addEventListener(
            "click",
            () => {
              worker.postMessage({ type: "SKIP_WAITING" });
              window.location.reload();
            },
            { once: true }
          );
        };

        if (reg.waiting) showUpdate(reg.waiting);
        reg.addEventListener("updatefound", () => {
          const nw = reg.installing;
          if (!nw) return;
          nw.addEventListener("statechange", () => {
            if (nw.state === "installed" && navigator.serviceWorker.controller) {
              showUpdate(nw);
            }
          });
        });
      })
      .catch(() => {
        // Ignore SW errors in restricted HTTP contexts
      });
  });
}

if (typeof window !== "undefined" && !window.__JAL_BHARAT_NO_AUTO_BOOT__) {
  registerServiceWorker();
  void bootJalBharat();
}
