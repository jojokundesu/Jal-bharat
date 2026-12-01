import { RiverEntity, StartupDataBundle } from "../types";
import { ContentPackBundle, resolveTier1River } from "../data/packLoader";
import { HistoryNav } from "./HistoryNav";
import { ICONS } from "./icons";

function esc(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export class RiverComparator {
  private modalEl: HTMLElement;
  private startup: StartupDataBundle;
  private packs: ContentPackBundle;
  private historyNav: HistoryNav;
  private sortedRivers: RiverEntity[];
  private keyA = "ganga_river__ganga";
  private keyB = "satluj_river__indus";
  private isOpen = false;
  private onJumpRiver: (key: string) => void;

  constructor(opts: {
    modalEl: HTMLElement;
    startup: StartupDataBundle;
    packs: ContentPackBundle;
    historyNav: HistoryNav;
    onJumpRiver: (key: string) => void;
  }) {
    this.modalEl = opts.modalEl;
    this.startup = opts.startup;
    this.packs = opts.packs;
    this.historyNav = opts.historyNav;
    this.onJumpRiver = opts.onJumpRiver;

    this.sortedRivers = Object.values(this.startup.hydroIndex.rivers)
      .filter((r) => r.totalLengthKm >= 50)
      .sort((a, b) => b.totalLengthKm - a.totalLengthKm);

    if (!this.startup.hydroIndex.rivers[this.keyA] && this.sortedRivers[0]) {
      this.keyA = this.sortedRivers[0].key;
    }
    if (!this.startup.hydroIndex.rivers[this.keyB] && this.sortedRivers[1]) {
      this.keyB = this.sortedRivers[1].key;
    }
  }

  open(preselectKeyA?: string): void {
    if (preselectKeyA && this.startup.hydroIndex.rivers[preselectKeyA]) {
      this.keyA = preselectKeyA;
      if (this.keyB === this.keyA) {
        const alt = this.sortedRivers.find((r) => r.key !== this.keyA);
        if (alt) this.keyB = alt.key;
      }
    }
    this.render();
    this.modalEl.hidden = false;
    this.isOpen = true;
    this.historyNav.pushLayer("comparatorModal", () => this.close(false));
  }

  close(fromUi = false): void {
    if (!this.isOpen && this.modalEl.hidden) return;
    this.modalEl.hidden = true;
    this.isOpen = false;
    if (fromUi) this.historyNav.removeLayer("comparatorModal");
  }

  private render(): void {
    const a = this.startup.hydroIndex.rivers[this.keyA] || this.sortedRivers[0];
    const b = this.startup.hydroIndex.rivers[this.keyB] || this.sortedRivers[1];
    if (!a || !b) return;

    const t1A = resolveTier1River(this.packs, a);
    const t1B = resolveTier1River(this.packs, b);

    const lenA = Math.round(t1A?.lengthKm ?? a.totalLengthKm);
    const lenB = Math.round(t1B?.lengthKm ?? b.totalLengthKm);
    const maxLen = Math.max(lenA, lenB, 1);

    const tbA = this.startup.transboundary.filter(
      (t) => t.riverKey === a.key || t.rootRiverKey === a.rootKey
    );
    const tbB = this.startup.transboundary.filter(
      (t) => t.riverKey === b.key || t.rootRiverKey === b.rootKey
    );

    const optionsHtml = (selectedKey: string) =>
      this.sortedRivers
        .slice(0, 180)
        .map((r) => {
          const t1 = resolveTier1River(this.packs, r);
          const dispKm = Math.round(t1?.lengthKm ?? r.totalLengthKm);
          return `<option value="${esc(r.key)}" ${
            r.key === selectedKey ? "selected" : ""
          }>${esc(r.name)} (${dispKm.toLocaleString("en-IN")} km)</option>`;
        })
        .join("");

    const uniqRegionsA = [...new Set(tbA.map((x) => x.region))];
    const uniqRegionsB = [...new Set(tbB.map((x) => x.region))];

    this.modalEl.innerHTML = `
      <div class="cmp-dialog" role="dialog" aria-label="Compare two Indian rivers">
        <div class="cmp-head">
          <h2>${ICONS.compare} River Comparator</h2>
          <button type="button" class="cmp-close" data-cmp-close aria-label="Close comparator">×</button>
        </div>
        <div class="cmp-pickers">
          <label class="cmp-pick">
            <span>River A</span>
            <select id="cmpSelectA">${optionsHtml(a.key)}</select>
          </label>
          <label class="cmp-pick">
            <span>River B</span>
            <select id="cmpSelectB">${optionsHtml(b.key)}</select>
          </label>
        </div>
        <div class="cmp-bars">
          <div class="cmp-bar-row">
            <div class="cmp-bar-label"><strong>${esc(a.name)}</strong><span>${lenA.toLocaleString(
      "en-IN"
    )} km</span></div>
            <div class="cmp-track"><div class="cmp-fill cmp-fill-a" style="width:${Math.round(
              (lenA / maxLen) * 100
            )}%"></div></div>
          </div>
          <div class="cmp-bar-row">
            <div class="cmp-bar-label"><strong>${esc(b.name)}</strong><span>${lenB.toLocaleString(
      "en-IN"
    )} km</span></div>
            <div class="cmp-track"><div class="cmp-fill cmp-fill-b" style="width:${Math.round(
              (lenB / maxLen) * 100
            )}%"></div></div>
          </div>
        </div>
        <div class="cmp-table-wrap">
          <table class="cmp-table">
            <thead>
              <tr><th>Metric</th><th>${esc(a.name)}</th><th>${esc(b.name)}</th></tr>
            </thead>
            <tbody>
              <tr><td>Ancient / Vedic</td><td>${esc(t1A?.ancient || "—")}</td><td>${esc(
      t1B?.ancient || "—"
    )}</td></tr>
              <tr><td>CWC Basin</td><td>${esc(a.basin)}</td><td>${esc(b.basin)}</td></tr>
              <tr><td>Mapped NWIC Channels</td><td>${Math.round(a.totalLengthKm).toLocaleString(
                "en-IN"
              )} km</td><td>${Math.round(b.totalLengthKm).toLocaleString("en-IN")} km</td></tr>
              <tr><td>States in India</td><td>${a.states.length} (${esc(
      a.states.slice(0, 3).join(", ")
    )})</td><td>${b.states.length} (${esc(b.states.slice(0, 3).join(", "))})</td></tr>
              <tr><td>Districts</td><td>${a.districts.length}</td><td>${b.districts.length}</td></tr>
              <tr><td>Tributaries</td><td>${a.childrenKeys.length}</td><td>${b.childrenKeys.length}</td></tr>
              <tr><td>Origin</td><td>${esc(t1A?.origin || a.originText || "NWIC Headwater")}</td><td>${esc(
      t1B?.origin || b.originText || "NWIC Headwater"
    )}</td></tr>
              <tr><td>Transboundary</td><td>${
                uniqRegionsA.length ? `Yes (${esc(uniqRegionsA.join("; "))})` : "Domestic"
              }</td><td>${
      uniqRegionsB.length ? `Yes (${esc(uniqRegionsB.join("; "))})` : "Domestic"
    }</td></tr>
            </tbody>
          </table>
        </div>
        <div class="cmp-footer">
          <button type="button" class="cmp-jump" data-cmp-jump="${esc(a.key)}">Open ${esc(
      a.name
    )} Map</button>
          <button type="button" class="cmp-jump" data-cmp-jump="${esc(b.key)}">Open ${esc(
      b.name
    )} Map</button>
        </div>
      </div>
    `;

    this.modalEl.querySelector("[data-cmp-close]")?.addEventListener("click", () => this.close(true));
    this.modalEl.querySelector("#cmpSelectA")?.addEventListener("change", (e) => {
      this.keyA = (e.target as HTMLSelectElement).value;
      this.render();
    });
    this.modalEl.querySelector("#cmpSelectB")?.addEventListener("change", (e) => {
      this.keyB = (e.target as HTMLSelectElement).value;
      this.render();
    });
    this.modalEl.querySelectorAll<HTMLButtonElement>("[data-cmp-jump]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.cmpJump;
        this.close(true);
        if (key) this.onJumpRiver(key);
      });
    });
    this.modalEl.addEventListener(
      "click",
      (e) => {
        if (e.target === this.modalEl) this.close(true);
      },
      { once: true }
    );
  }
}
