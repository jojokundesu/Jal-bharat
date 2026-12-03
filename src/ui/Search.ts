import {
  CityEntry,
  DamSlim,
  GlacialLake,
  InterBasinLink,
  RamsarSite,
  RiverEntity,
  StartupDataBundle,
  TransboundaryExtension,
} from "../types";
import { ContentPackBundle } from "../data/packLoader";
import { getDisplayRiverName } from "../data/vedic";
import { HistoryNav } from "./HistoryNav";

export interface SearchMatch {
  id: string;
  kind:
    | "river"
    | "transboundary"
    | "ramsar"
    | "poi"
    | "dam"
    | "glacial"
    | "link"
    | "city"
    | "spotlight";
  title: string;
  subtitle: string;
  badge: string;
  score: number;
  payload:
    | { type: "river"; riverKey: string }
    | { type: "transboundary"; ext: TransboundaryExtension }
    | { type: "ramsar"; site: RamsarSite }
    | { type: "poi"; poiId: string }
    | { type: "dam"; dam: DamSlim }
    | { type: "glacial"; lake: GlacialLake }
    | { type: "link"; link: InterBasinLink }
    | { type: "city"; city: CityEntry }
    | { type: "spotlight"; key: string };
}

function esc(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export class SmartSearch {
  private inputEl: HTMLInputElement;
  private clearBtn: HTMLButtonElement;
  private dropdownEl: HTMLElement;
  private startup: StartupDataBundle;
  private packs: ContentPackBundle;
  private historyNav: HistoryNav;
  private getDams: () => DamSlim[];
  private getGlacial: () => GlacialLake[];
  private onPick: (match: SearchMatch) => void;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private open = false;
  private lastMatches: SearchMatch[] = [];

  constructor(opts: {
    inputEl: HTMLInputElement;
    clearBtn: HTMLButtonElement;
    dropdownEl: HTMLElement;
    startup: StartupDataBundle;
    packs: ContentPackBundle;
    historyNav: HistoryNav;
    getDams: () => DamSlim[];
    getGlacial: () => GlacialLake[];
    onPick: (match: SearchMatch) => void;
  }) {
    this.inputEl = opts.inputEl;
    this.clearBtn = opts.clearBtn;
    this.dropdownEl = opts.dropdownEl;
    this.startup = opts.startup;
    this.packs = opts.packs;
    this.historyNav = opts.historyNav;
    this.getDams = opts.getDams;
    this.getGlacial = opts.getGlacial;
    this.onPick = opts.onPick;

    this.inputEl.addEventListener("input", () => {
      const q = this.inputEl.value;
      this.clearBtn.hidden = !q.length;
      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = null;
      }
      this.runQuery(q);
    });

    this.inputEl.addEventListener("focus", () => {
      if (this.inputEl.value.trim().length >= 2) {
        this.runQuery(this.inputEl.value);
      }
    });

    this.clearBtn.addEventListener("click", () => {
      this.inputEl.value = "";
      this.clearBtn.hidden = true;
      this.close(true);
      this.inputEl.focus();
    });

    document.addEventListener("click", (e) => {
      if (!this.open) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (target === this.inputEl || this.dropdownEl.contains(target) || target === this.clearBtn) {
        return;
      }
      this.close(true);
    });
  }

  runQuery(raw: string): SearchMatch[] {
    const q = raw.trim().toLowerCase();
    if (q.length < 2) {
      this.close(true);
      return [];
    }

    const matches: SearchMatch[] = [];

    // 1. Rivers (hydro_index + Vedic names + Tier-1 tags + states/districts)
    for (const r of Object.values(this.startup.hydroIndex.rivers) as RiverEntity[]) {
      const nameL = r.name.toLowerCase();
      const vedic = getDisplayRiverName(r.name, true, r.basin).toLowerCase();
      const tier1 = this.packs.riverByHydroKey.get(r.key);
      let score = 0;

      if (nameL === q || vedic === q) score = 120;
      else if (nameL.startsWith(q) || vedic.startsWith(q)) score = 98;
      else if (nameL.includes(q) || vedic.includes(q)) score = 78;
      else if (tier1?.ancient.toLowerCase().includes(q)) score = 84;
      else if (tier1?.tags.some((t) => t.toLowerCase().includes(q))) score = 64;
      else if (r.basin.toLowerCase().includes(q)) score = 46;
      else if (r.states.some((s) => s.toLowerCase().includes(q))) score = 40;
      else if (r.districts.some((d) => d.toLowerCase().includes(q))) score = 36;

      if (score > 0) {
        // Prefer longer / Tier-1 rivers on tie
        score += Math.min(22, Math.log10(Math.max(10, r.totalLengthKm)) * 6);
        if (tier1) score += 14;
        matches.push({
          id: `sr_${r.key}`,
          kind: "river",
          title: tier1 ? `${r.name} (${tier1.ancient})` : r.name,
          subtitle: `${r.basin} · ${Math.round(r.totalLengthKm).toLocaleString("en-IN")} km · ${r.states
            .slice(0, 3)
            .join(", ")}`,
          badge: tier1 ? "Tier-1 River" : "River",
          score,
          payload: { type: "river", riverKey: r.key },
        });
      }
    }

    // 2. Transboundary Foreign Names, Regions & Border Crossings
    for (const tb of this.startup.transboundary) {
      const hay = `${tb.foreignName} ${tb.region} ${tb.endpointLabel} ${tb.borderCrossing} ${tb.riverName}`.toLowerCase();
      if (hay.includes(q)) {
        const starts = tb.foreignName.toLowerCase().startsWith(q);
        matches.push({
          id: `stb_${tb.id}`,
          kind: "transboundary",
          title: `${tb.foreignName} -> ${tb.riverName}`,
          subtitle: `${tb.region} · Crossing: ${tb.borderCrossing}`,
          badge: "Transboundary",
          score: starts ? 115 : 88,
          payload: { type: "transboundary", ext: tb },
        });
      }
    }

    // 3. 103 Ramsar Wetlands
    for (const site of this.startup.ramsarSites) {
      const hay = `${site.name} ${site.state} ${site.district}`.toLowerCase();
      if (hay.includes(q)) {
        const starts = site.name.toLowerCase().startsWith(q);
        matches.push({
          id: `sram_${site.id}`,
          kind: "ramsar",
          title: site.name,
          subtitle: `${site.district ? `${site.district}, ` : ""}${site.state}${
            site.areaHa ? ` · ${site.areaHa.toLocaleString("en-IN")} ha` : ""
          }`,
          badge: "Ramsar",
          score: starts ? 105 : 74,
          payload: { type: "ramsar", site },
        });
      }
    }

    // 4. Curated POIs & Tier-1 Pack POIs
    const seenPoiIds = new Set<string>();
    for (const poi of this.startup.pois) {
      seenPoiIds.add(poi.id);
      const hay = `${poi.name} ${poi.riverHint} ${poi.state} ${poi.subtitle}`.toLowerCase();
      if (hay.includes(q)) {
        matches.push({
          id: `spoi_${poi.id}`,
          kind: "poi",
          title: poi.name,
          subtitle: `${poi.category.toUpperCase()} · ${poi.state} · ${poi.riverHint}`,
          badge: poi.category,
          score: poi.name.toLowerCase().startsWith(q) ? 102 : 70,
          payload: { type: "poi", poiId: poi.id },
        });
      }
    }

    for (const t1Poi of this.packs.pois) {
      if (seenPoiIds.has(t1Poi.id) || t1Poi.matchRamsarName) continue;
      const hay = `${t1Poi.name} ${t1Poi.ancient} ${t1Poi.state} ${t1Poi.badge}`.toLowerCase();
      if (hay.includes(q)) {
        matches.push({
          id: `st1poi_${t1Poi.id}`,
          kind: "poi",
          title: t1Poi.name,
          subtitle: `TIER-1 ${t1Poi.kind.toUpperCase()} · ${t1Poi.state}`,
          badge: t1Poi.kind,
          score: t1Poi.name.toLowerCase().startsWith(q) ? 106 : 76,
          payload: { type: "poi", poiId: t1Poi.id },
        });
      }
    }

    // 5. NWDA Inter-Basin Links
    for (const link of this.startup.interBasinLinks) {
      if (link.name.toLowerCase().includes(q)) {
        matches.push({
          id: `slnk_${link.id}`,
          kind: "link",
          title: link.name,
          subtitle: `${link.component} Link · ${Math.round(link.lengthKm)} km`,
          badge: "NWDA Link",
          score: link.name.toLowerCase().startsWith(q) ? 95 : 68,
          payload: { type: "link", link },
        });
      }
    }

    // 6. Cities
    for (const city of this.startup.cities) {
      if (
        city.name.toLowerCase().includes(q) ||
        city.riverHint.toLowerCase().includes(q)
      ) {
        matches.push({
          id: `scty_${city.name}_${city.state}`,
          kind: "city",
          title: city.name,
          subtitle: `${city.state} · River: ${city.riverHint}`,
          badge: "City",
          score: city.name.toLowerCase().startsWith(q) ? 90 : 58,
          payload: { type: "city", city },
        });
      }
    }

    // 7. Loaded Dams & Glacial Lakes
    for (const dam of this.getDams()) {
      if (dam.n.toLowerCase().includes(q) || dam.dt.toLowerCase().includes(q)) {
        matches.push({
          id: `sdam_${dam.id}`,
          kind: "dam",
          title: dam.n,
          subtitle: `${dam.dt ? `${dam.dt}, ` : ""}${dam.st}${dam.h ? ` · ${dam.h} m` : ""}`,
          badge: "Dam",
          score: dam.n.toLowerCase().startsWith(q) ? 94 : 62,
          payload: { type: "dam", dam },
        });
      }
    }

    for (const lake of this.getGlacial()) {
      if (lake.name.toLowerCase().includes(q) || lake.riverCatchment.toLowerCase().includes(q)) {
        matches.push({
          id: `sgla_${lake.id}`,
          kind: "glacial",
          title: lake.name,
          subtitle: `${lake.state} · ${lake.basin}`,
          badge: "Glacial Lake",
          score: lake.name.toLowerCase().startsWith(q) ? 92 : 60,
          payload: { type: "glacial", lake },
        });
      }
    }

    // 8. Spotlights
    for (const [k, entry] of Object.entries(this.packs.spotlights.entries || {})) {
      if (k.toLowerCase().includes(q) || entry.title.toLowerCase().includes(q)) {
        matches.push({
          id: `sspot_${k}`,
          kind: "spotlight",
          title: entry.title,
          subtitle: `${entry.cat} · ${entry.summary.slice(0, 68)}...`,
          badge: "Spotlight",
          score: k.toLowerCase().startsWith(q) ? 89 : 55,
          payload: { type: "spotlight", key: k },
        });
      }
    }

    matches.sort((a, b) => b.score - a.score);
    const top = matches.slice(0, 18);
    this.lastMatches = top;
    this.renderResults(top, raw);
    return top;
  }

  private renderResults(items: SearchMatch[], rawQuery: string): void {
    if (!items.length) {
      this.dropdownEl.innerHTML = `<div class="sr-empty">No water body or site found for "${esc(
        rawQuery.trim()
      )}". Try Ganga, Sutlej, Wular, Yarlung, or Shipki La.</div>`;
    } else {
      this.dropdownEl.innerHTML = items
        .map(
          (item, idx) => `
        <button type="button" class="sr-item" data-sr-idx="${idx}">
          <div class="sr-main">
            <span class="sr-title">${esc(item.title)}</span>
            <span class="sr-sub">${esc(item.subtitle)}</span>
          </div>
          <span class="sr-badge sr-badge--${esc(item.kind)}">${esc(item.badge)}</span>
        </button>`
        )
        .join("");

      this.dropdownEl.querySelectorAll<HTMLButtonElement>(".sr-item").forEach((btn) => {
        btn.addEventListener("click", () => {
          const idx = Number(btn.dataset.srIdx);
          const picked = this.lastMatches[idx];
          this.close(true);
          this.inputEl.blur();
          if (picked) this.onPick(picked);
        });
      });
    }

    this.dropdownEl.hidden = false;
    if (!this.open) {
      this.open = true;
      this.historyNav.pushLayer("searchDropdown", () => this.close(false));
    }
  }

  close(fromUi = false): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.open && this.dropdownEl.hidden) return;
    this.dropdownEl.hidden = true;
    this.open = false;
    if (fromUi) this.historyNav.removeLayer("searchDropdown");
  }
}
