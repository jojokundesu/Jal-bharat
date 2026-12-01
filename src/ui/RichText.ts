import { GlossaryFile, SpotlightsFile } from "../types";
import { HistoryNav } from "./HistoryNav";
import { ICONS } from "./icons";

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeDashes(str: string): string {
  return str.replace(/[\u2013\u2014-]/g, "-");
}

interface LookupEntry {
  kind: "gloss" | "spot";
  canonicalKey: string;
  matchText: string;
}

export class RichTextEngine {
  private glossary: GlossaryFile;
  private spotlights: SpotlightsFile;
  private lookupByNorm = new Map<string, LookupEntry>();
  private combinedRegex: RegExp | null = null;

  constructor(glossary: GlossaryFile, spotlights: SpotlightsFile) {
    this.glossary = glossary;
    this.spotlights = spotlights;
    this.buildMatcher();
  }

  private buildMatcher(): void {
    const allEntries: LookupEntry[] = [];

    for (const [key, entry] of Object.entries(this.spotlights.entries || {})) {
      allEntries.push({ kind: "spot", canonicalKey: key, matchText: key });
      void entry;
    }

    for (const [alias, targetKey] of Object.entries(this.spotlights.aliases || {})) {
      if (this.spotlights.entries?.[targetKey]) {
        allEntries.push({ kind: "spot", canonicalKey: targetKey, matchText: alias });
      }
    }

    for (const key of Object.keys(this.glossary.terms || {})) {
      allEntries.push({ kind: "gloss", canonicalKey: key, matchText: key });
      if (/^(?:tributary|distributary|estuary)$/i.test(key)) {
        allEntries.push({
          kind: "gloss",
          canonicalKey: key,
          matchText: `${key.slice(0, -1)}ies`,
        });
      } else if (
        key.length >= 4 &&
        !/s$/i.test(key) &&
        !/(?:ic|al|ed|ine|ish|ous|ary|ant|ent|ive|age|off|tion)$/i.test(key)
      ) {
        allEntries.push({ kind: "gloss", canonicalKey: key, matchText: `${key}s` });
      }
      if (key.toLowerCase() === "meander") {
        allEntries.push({ kind: "gloss", canonicalKey: key, matchText: "meandering" });
      }
    }

    // Sort longest-first; spotlight entries take precedence over identical glossary key
    allEntries.sort((a, b) => {
      const lenDiff = b.matchText.length - a.matchText.length;
      if (lenDiff !== 0) return lenDiff;
      if (a.kind !== b.kind) return a.kind === "spot" ? -1 : 1;
      return a.matchText.localeCompare(b.matchText);
    });

    const patternParts: string[] = [];
    for (const item of allEntries) {
      const norm = normalizeDashes(item.matchText).toLowerCase();
      if (!norm) continue;
      if (!this.lookupByNorm.has(norm)) {
        this.lookupByNorm.set(norm, item);
        // Allow ASCII hyphen, en-dash, or em-dash wherever a dash appears
        const escaped = escapeRegExp(norm).replace(/\\?-/g, "[\\u2013\\u2014-]");
        patternParts.push(escaped);
      }
    }

    if (patternParts.length > 0) {
      this.combinedRegex = new RegExp(
        `(?<![A-Za-z0-9])(${patternParts.join("|")})(?![A-Za-z0-9])`,
        "gi"
      );
    }
  }

  render(rawText: string): string {
    if (!rawText) return "";
    // 1. Escape raw HTML and convert **bold** / *italic* cleanly
    let html = escapeHtml(rawText)
      .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\*([^*\n]+)\*/g, "<em>$1</em>");

    if (!this.combinedRegex) return html;

    // 2. Single-pass highlight ONLY over plain text outside HTML tags
    const regex = this.combinedRegex;
    return html
      .split(/(<[^>]+>)/g)
      .map((chunk) => {
        if (!chunk || chunk.startsWith("<")) return chunk;
        return chunk.replace(regex, (matched) => {
          const norm = normalizeDashes(matched).toLowerCase();
          const hit = this.lookupByNorm.get(norm);
          if (!hit) return matched;
          if (hit.kind === "spot") {
            return `<span role="button" tabindex="0" class="entity-gloss" data-spot-key="${escapeHtml(
              hit.canonicalKey
            )}">${matched}</span>`;
          }
          return `<span role="button" tabindex="0" class="term-gloss" data-gloss-key="${escapeHtml(
            hit.canonicalKey
          )}">${matched}</span>`;
        });
      })
      .join("");
  }

  getGlossaryTerm(key: string) {
    return this.glossary.terms?.[key] || null;
  }

  getSpotlightEntry(key: string) {
    return this.spotlights.entries?.[key] || null;
  }
}

export class GlossPopupController {
  private popupEl: HTMLElement;
  private richText: RichTextEngine;
  private historyNav: HistoryNav;
  private onViewOnMap: (targetId: string) => void;
  private activeOpen = false;
  private boundClick: (e: Event) => void;
  private boundKey: (e: KeyboardEvent) => void;

  constructor(opts: {
    popupEl: HTMLElement;
    richText: RichTextEngine;
    historyNav: HistoryNav;
    onViewOnMap: (targetId: string) => void;
  }) {
    this.popupEl = opts.popupEl;
    this.richText = opts.richText;
    this.historyNav = opts.historyNav;
    this.onViewOnMap = opts.onViewOnMap;

    this.boundClick = (e: Event) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      const closeBtn = target.closest("[data-gloss-close]");
      if (closeBtn) {
        this.close(true);
        return;
      }

      const jumpBtn = target.closest<HTMLElement>("[data-gloss-jump]");
      if (jumpBtn) {
        const dest = jumpBtn.dataset.glossJump;
        this.close(true);
        if (dest) this.onViewOnMap(dest);
        return;
      }

      const glossEl = target.closest<HTMLElement>(".term-gloss");
      if (glossEl && glossEl.dataset.glossKey) {
        e.stopPropagation();
        this.openGlossary(glossEl.dataset.glossKey);
        return;
      }

      const spotEl = target.closest<HTMLElement>(".entity-gloss");
      if (spotEl && spotEl.dataset.spotKey) {
        e.stopPropagation();
        this.openSpotlight(spotEl.dataset.spotKey);
      }
    };

    this.boundKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && this.activeOpen) {
        this.close(true);
        return;
      }
      if (e.key === "Enter" || e.key === " ") {
        const target = e.target as HTMLElement | null;
        if (target?.classList.contains("term-gloss") || target?.classList.contains("entity-gloss")) {
          e.preventDefault();
          target.click();
        }
      }
    };

    document.addEventListener("click", this.boundClick);
    document.addEventListener("keydown", this.boundKey);
  }

  openGlossary(key: string): void {
    const term = this.richText.getGlossaryTerm(key);
    if (!term) return;
    this.popupEl.innerHTML = `
      <div class="gloss-card gloss-card--term" role="dialog" aria-label="${escapeHtml(term.title)}">
        <div class="gloss-head">
          <span class="gloss-badge gloss-badge--term">Hydrology Term</span>
          <button type="button" class="gloss-close" data-gloss-close aria-label="Close">×</button>
        </div>
        <h3 class="gloss-title">${escapeHtml(term.title)}</h3>
        <p class="gloss-body">${escapeHtml(term.simple)}</p>
        <div class="gloss-fact"><strong>Indian Example:</strong> ${escapeHtml(term.example)}</div>
      </div>
    `;
    this.show();
  }

  openSpotlight(key: string): void {
    const spot = this.richText.getSpotlightEntry(key);
    if (!spot) return;
    const gmapsUrl = spot.mapQuery
      ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(spot.mapQuery)}`
      : null;

    this.popupEl.innerHTML = `
      <div class="gloss-card gloss-card--spot" role="dialog" aria-label="${escapeHtml(spot.title)}">
        <div class="gloss-head">
          <span class="gloss-badge gloss-badge--spot">${escapeHtml(spot.cat)}</span>
          <button type="button" class="gloss-close" data-gloss-close aria-label="Close">×</button>
        </div>
        <h3 class="gloss-title">${escapeHtml(spot.title)}</h3>
        <p class="gloss-body">${escapeHtml(spot.summary)}</p>
        <div class="gloss-fact"><strong>Key Fact:</strong> ${escapeHtml(spot.fact)}</div>
        ${
          spot.mapTarget || gmapsUrl
            ? `<div class="gloss-actions">
                ${
                  spot.mapTarget
                    ? `<button type="button" class="btn-gloss-primary" data-gloss-jump="${escapeHtml(
                        spot.mapTarget
                      )}">${ICONS.pin} View on Map</button>`
                    : ""
                }
                ${
                  gmapsUrl
                    ? `<a class="btn-gloss-link" href="${gmapsUrl}" target="_blank" rel="noopener noreferrer">Google Maps ↗</a>`
                    : ""
                }
              </div>`
            : ""
        }
      </div>
    `;
    this.show();
  }

  private show(): void {
    this.popupEl.hidden = false;
    this.activeOpen = true;
    this.historyNav.pushLayer("glossPopup", () => this.close(false));
  }

  close(fromUi = false): void {
    if (!this.activeOpen && this.popupEl.hidden) return;
    this.popupEl.hidden = true;
    this.activeOpen = false;
    if (fromUi) {
      this.historyNav.removeLayer("glossPopup");
    }
  }

  isOpen(): boolean {
    return this.activeOpen;
  }

  destroy(): void {
    document.removeEventListener("click", this.boundClick);
    document.removeEventListener("keydown", this.boundKey);
  }
}
