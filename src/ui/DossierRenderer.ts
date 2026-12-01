import {
  BasinFeature,
  CityEntry,
  CuratedPOI,
  DamSlim,
  ExamVault,
  GlacialLake,
  InterBasinLink,
  Lod1Feature,
  RamsarSite,
  RiverEntity,
  RiverMilestone,
  SelectionTarget,
  StartupDataBundle,
  Tier1Poi,
  Tier1River,
  TransboundaryExtension,
} from "../types";
import {
  ContentPackBundle,
  resolveTier1PoiForCurated,
  resolveTier1PoiForRamsar,
  resolveTier1River,
} from "../data/packLoader";
import { formatVedicTitle, getDisplayRiverName } from "../data/vedic";
import { ICONS } from "./icons";
import { RichTextEngine } from "./RichText";
import { StudyStore } from "./StudyStore";

function esc(str: unknown): string {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtNum(n: number | null | undefined, suffix = ""): string {
  if (n == null || !Number.isFinite(n)) return "N/A";
  return `${n.toLocaleString("en-IN")}${suffix}`;
}

const DAM_TYPE_MAP: Record<string, string> = {
  TE: "Earthen Dam",
  PG: "Concrete / Masonry Gravity Dam",
  ER: "Rockfill Dam",
  CB: "Concrete Buttress Dam",
  VA: "Concrete Arch Dam",
  MV: "Multi-Arch Dam",
  BM: "Barrage / Masonry Weir",
  OT: "Other / Composite Dam",
  "TE/PG": "Composite Earth & Gravity Dam",
  "PG/TE": "Composite Gravity & Earth Dam",
  "TE/ER": "Earth-cum-Rockfill Dam",
  "ER/TE": "Rockfill-cum-Earthen Dam",
};

export function decodeDamType(raw?: string): string {
  if (!raw) return "Dam / Hydraulic Structure";
  const clean = raw.trim().toUpperCase();
  if (DAM_TYPE_MAP[clean]) return `${DAM_TYPE_MAP[clean]} (${clean})`;
  if (clean.includes("/") || clean.includes(",")) {
    const parts = clean
      .split(/[/,]/)
      .map((p) => DAM_TYPE_MAP[p.trim()] || p.trim());
    return `${parts.join(" + ")} (${clean})`;
  }
  return clean;
}

export interface DossierActions {
  onSelectRiverKey: (riverKey: string) => void;
  onSelectRamsarId: (ramsarId: string) => void;
  onSelectPoiId: (poiId: string) => void;
  onCompareRiver: (riverKey: string) => void;
  onDropScrub: (riverKey: string, pct: number) => void;
  onToast: (msg: string) => void;
}

export class DossierRenderer {
  private startup: StartupDataBundle;
  private packs: ContentPackBundle;
  private richText: RichTextEngine;
  private study: StudyStore;
  private actions: DossierActions;

  constructor(opts: {
    startup: StartupDataBundle;
    packs: ContentPackBundle;
    richText: RichTextEngine;
    study: StudyStore;
    actions: DossierActions;
  }) {
    this.startup = opts.startup;
    this.packs = opts.packs;
    this.richText = opts.richText;
    this.study = opts.study;
    this.actions = opts.actions;
  }

  getStudyId(target: SelectionTarget): string {
    switch (target.kind) {
      case "river":
        return `river:${target.river.key}`;
      case "transboundary":
        return `tb:${target.ext.id}`;
      case "minor_stream":
        return `lod1:${target.stream.id}`;
      case "dam":
        return `dam:${target.dam.id}`;
      case "ramsar":
        return `ramsar:${target.site.id}`;
      case "glacial_lake":
        return `glacial:${target.lake.id}`;
      case "interbasin_link":
        return `link:${target.link.id}`;
      case "basin":
        return `basin:${target.basin.bacode}`;
      case "poi":
        return `poi:${target.poi.id}`;
      case "city":
        return `city:${target.city.name}`;
    }
  }

  render(
    target: SelectionTarget,
    opts: { examMode: boolean; vedicMode: boolean },
    headerEl: HTMLElement,
    bodyEl: HTMLElement
  ): void {
    const studyId = this.getStudyId(target);

    if (target.kind === "river") {
      const tier1 = resolveTier1River(this.packs, target.river);
      if (tier1) {
        this.renderTier1River(
          target.river,
          tier1,
          target.transboundaryHits,
          studyId,
          opts,
          headerEl,
          bodyEl
        );
      } else {
        this.renderTier2River(
          target.river,
          target.transboundaryHits,
          studyId,
          opts,
          headerEl,
          bodyEl
        );
      }
      return;
    }

    if (target.kind === "ramsar") {
      const tier1Poi = resolveTier1PoiForRamsar(this.packs, target.site.name);
      if (tier1Poi) {
        this.renderTier1Poi(tier1Poi, studyId, opts, headerEl, bodyEl, target.site);
      } else {
        this.renderTier2Ramsar(target.site, studyId, headerEl, bodyEl);
      }
      return;
    }

    if (target.kind === "poi") {
      const tier1Poi = resolveTier1PoiForCurated(this.packs, target.poi);
      if (tier1Poi) {
        this.renderTier1Poi(tier1Poi, studyId, opts, headerEl, bodyEl);
      } else {
        this.renderTier2Poi(target.poi, target.river, studyId, headerEl, bodyEl);
      }
      return;
    }

    if (target.kind === "transboundary") {
      if (target.river) {
        const tier1 = resolveTier1River(this.packs, target.river);
        const tbHits = this.startup.transboundary.filter(
          (t) => t.riverKey === target.river!.key || t.rootRiverKey === target.river!.rootKey
        );
        if (tier1) {
          this.renderTier1River(target.river, tier1, tbHits, `river:${target.river.key}`, opts, headerEl, bodyEl, target.ext);
          return;
        }
        this.renderTier2River(target.river, tbHits, `river:${target.river.key}`, opts, headerEl, bodyEl, target.ext);
        return;
      }
      this.renderTransboundaryOnly(target.ext, studyId, headerEl, bodyEl);
      return;
    }

    if (target.kind === "minor_stream") {
      this.renderTier2MinorStream(target.stream, target.linkedParent, studyId, headerEl, bodyEl);
      return;
    }

    if (target.kind === "dam") {
      this.renderTier2Dam(target.dam, studyId, headerEl, bodyEl);
      return;
    }

    if (target.kind === "glacial_lake") {
      this.renderTier2Glacial(target.lake, studyId, headerEl, bodyEl);
      return;
    }

    if (target.kind === "interbasin_link") {
      this.renderTier2InterBasin(target.link, studyId, headerEl, bodyEl);
      return;
    }

    if (target.kind === "basin") {
      this.renderTier2Basin(target.basin, studyId, headerEl, bodyEl);
      return;
    }

    if (target.kind === "city") {
      this.renderTier2City(target.city, studyId, headerEl, bodyEl);
    }
  }

  private renderHeader(
    headerEl: HTMLElement,
    title: string,
    subtitle: string,
    badge: string,
    studyId: string
  ): void {
    const mastered = this.study.isMastered(studyId);
    headerEl.innerHTML = `
      <div class="sheet-title-wrap">
        <div class="sheet-badge-row">
          <span class="sheet-badge">${esc(badge)}</span>
          ${mastered ? `<span class="mastered-pill">✓ Mastered</span>` : ""}
        </div>
        <h2 class="sheet-title">${esc(title)}</h2>
        <div class="sheet-subtitle">${esc(subtitle)}</div>
      </div>
    `;
  }

  private renderActionRow(opts: {
    studyId: string;
    lat: number;
    lng: number;
    ytQuery: string;
    compareRiverKey?: string;
    copyText?: string;
  }): string {
    const mastered = this.study.isMastered(opts.studyId);
    const bookmarked = this.study.isBookmarked(opts.studyId);
    const gmUrl = `https://www.google.com/maps/search/?api=1&query=${opts.lat.toFixed(4)},${opts.lng.toFixed(4)}`;
    const ytUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(opts.ytQuery)}`;

    return `
      <div class="action-row" data-study-id="${esc(opts.studyId)}">
        <button type="button" class="act-btn ${mastered ? "is-on" : ""}" data-act="master">
          ${mastered ? "✓ Mastered" : "○ Mark Mastered"}
        </button>
        <button type="button" class="act-btn ${bookmarked ? "is-on" : ""}" data-act="bookmark">
          ${bookmarked ? "★ Saved" : "☆ Save"}
        </button>
        ${
          opts.compareRiverKey
            ? `<button type="button" class="act-btn" data-act="compare" data-river-key="${esc(
                opts.compareRiverKey
              )}">${ICONS.compare} Compare</button>`
            : ""
        }
        ${
          opts.copyText
            ? `<button type="button" class="act-btn" data-act="copy">${ICONS.copy} Copy Notes</button>`
            : ""
        }
        <a class="act-btn act-link" href="${gmUrl}" target="_blank" rel="noopener noreferrer">Google Maps ↗</a>
        <a class="act-btn act-link" href="${ytUrl}" target="_blank" rel="noopener noreferrer">YouTube ↗</a>
      </div>
    `;
  }

  private renderNoteSection(studyId: string): string {
    const current = this.study.getNote(studyId);
    return `
      <section class="dossier-card note-card">
        <h3 class="sec-heading">${ICONS.note} Personal Study Note</h3>
        <textarea class="study-note-input" rows="2" placeholder="Add your own UPSC/geography note for quick revision...">${esc(
          current
        )}</textarea>
        <div class="note-meta">Saved automatically offline on this device.</div>
      </section>
    `;
  }

  private renderTransboundaryCard(
    hits: TransboundaryExtension[],
    extraSummary?: string
  ): string {
    if (!hits.length && !extraSummary) return "";
    return `
      <section class="dossier-card tb-card">
        <h3 class="sec-heading">${ICONS.globe} Outside-India Origin & Journey</h3>
        ${extraSummary ? `<p class="dossier-prose">${this.richText.render(extraSummary)}</p>` : ""}
        ${hits
          .map(
            (ext) => `
          <div class="tb-seg">
            <div class="tb-seg-head">
              <strong>${esc(ext.foreignName)}</strong>
              <span class="tb-tag">${
                ext.segmentType === "upstream_origin" ? "Upstream Outside India" : "Downstream Outside India"
              } · ${esc(ext.region)}</span>
            </div>
            <div class="tb-meta">
              <span><strong>Endpoint:</strong> ${esc(ext.endpointLabel)}</span> ·
              <span><strong>Crossing:</strong> ${esc(ext.borderCrossing)}</span> ·
              <span><strong>Approx outside India:</strong> ~${fmtNum(ext.roughLengthKm, " km")}</span>
            </div>
            <p class="tb-notes">${this.richText.render(ext.roughNotes)}</p>
          </div>
        `
          )
          .join("")}
      </section>
    `;
  }

  private renderSparklineAndScrubber(
    hydroKey: string,
    milestones: RiverMilestone[]
  ): string {
    if (!milestones.length) return "";
    const sorted = [...milestones].sort((a, b) => a.p - b.p);
    const maxElev = Math.max(...sorted.map((m) => m.elev), 100);
    const minElev = Math.min(...sorted.map((m) => m.elev), 0);
    const span = Math.max(1, maxElev - minElev);

    const W = 320;
    const H = 96;
    const padX = 16;
    const padTop = 18;
    const padBot = 20;
    const plotW = W - padX * 2;
    const plotH = H - padTop - padBot;

    const coords = sorted.map((m) => {
      const x = padX + (m.p / 100) * plotW;
      const y = padTop + (1 - (m.elev - minElev) / span) * plotH;
      return { x, y, m };
    });

    const linePath = coords
      .map((c, idx) => `${idx === 0 ? "M" : "L"}${c.x.toFixed(1)},${c.y.toFixed(1)}`)
      .join(" ");
    const areaPath = `${linePath} L${coords[coords.length - 1].x.toFixed(1)},${(
      H - padBot
    ).toFixed(1)} L${coords[0].x.toFixed(1)},${(H - padBot).toFixed(1)} Z`;

    return `
      <section class="dossier-card spark-card" data-drop-river="${esc(hydroKey)}">
        <div class="spark-head">
          <h3 class="sec-heading">${ICONS.drop} Follow-the-Drop Elevation Profile</h3>
          <span class="spark-pct-badge" data-drop-pct-label>0% · ${fmtNum(sorted[0].elev, " m")}</span>
        </div>
        <svg class="elev-svg" viewBox="0 0 ${W} ${H}" width="100%" aria-label="River elevation sparkline">
          <defs>
            <linearGradient id="elevFill_${esc(hydroKey)}" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="var(--accent)" stop-opacity="0.34"/>
              <stop offset="100%" stop-color="var(--accent)" stop-opacity="0.03"/>
            </linearGradient>
          </defs>
          <path d="${areaPath}" fill="url(#elevFill_${esc(hydroKey)})"/>
          <path d="${linePath}" fill="none" stroke="var(--accent)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
          <line data-drop-line x1="${coords[0].x.toFixed(1)}" y1="${padTop - 4}" x2="${coords[0].x.toFixed(
      1
    )}" y2="${H - padBot + 2}" stroke="#f97316" stroke-width="1.6" stroke-dasharray="3 2"/>
          ${coords
            .map(
              (c, idx) => `
            <circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="3.4" fill="var(--surface)" stroke="var(--accent)" stroke-width="2"/>
            ${
              idx === 0 || idx === coords.length - 1
                ? `<text x="${
                    idx === 0 ? c.x + 2 : c.x - 2
                  }" y="${Math.max(11, c.y - 6).toFixed(1)}" text-anchor="${
                    idx === 0 ? "start" : "end"
                  }" class="elev-svg-label">${fmtNum(c.m.elev, " m")}</text>`
                : ""
            }
          `
            )
            .join("")}
          <text x="${padX}" y="${H - 4}" class="elev-svg-axis">Source (0%)</text>
          <text x="${W - padX}" y="${H - 4}" text-anchor="end" class="elev-svg-axis">Mouth (100%)</text>
        </svg>
        <input type="range" class="drop-scrubber" min="0" max="100" step="1" value="0" aria-label="Follow the drop along river course"/>
        <div class="milestone-chips">
          ${sorted
            .map(
              (m, idx) => `
            <button type="button" class="ms-chip ${idx === 0 ? "is-active" : ""}" data-ms-idx="${idx}" data-ms-pct="${
                m.p
              }">
              ${esc(m.title)} (${fmtNum(m.elev, "m")})
            </button>`
            )
            .join("")}
        </div>
        <div class="ms-active-card" data-ms-card>
          <strong>${esc(sorted[0].title)}</strong> — ${fmtNum(sorted[0].elev, " m")}:
          <span>${this.richText.render(sorted[0].desc)}</span>
        </div>
      </section>
    `;
  }

  private renderNetworkSection(entity: RiverEntity, vedicMode: boolean): string {
    const parent = entity.parentKey ? this.startup.hydroIndex.rivers[entity.parentKey] : null;
    const children = entity.childrenKeys
      .map((k) => this.startup.hydroIndex.rivers[k])
      .filter(Boolean)
      .sort((a, b) => b.totalLengthKm - a.totalLengthKm);

    const linkedPois = this.startup.pois.filter((p) => p.riverKey === entity.key);
    const linkedRamsar = this.startup.ramsarSites.filter((site) => {
      const [lon, lat] = site.centroid;
      if (
        lon < entity.bbox[0] - 0.16 ||
        lon > entity.bbox[2] + 0.16 ||
        lat < entity.bbox[1] - 0.16 ||
        lat > entity.bbox[3] + 0.16
      ) {
        return false;
      }
      return entity.spine.some((sp) => Math.hypot(lon - sp[0], lat - sp[1]) <= 0.16);
    });

    const isDistributary = Boolean(
      entity.confluenceText && /^distributary/i.test(entity.confluenceText.trim())
    );

    return `
      <section class="dossier-card">
        <h3 class="sec-heading">1. Connected River Network & Territory</h3>
        ${
          parent
            ? `<div class="net-row">
                <span class="net-label">${isDistributary ? "Distributary of:" : "Joins Parent:"}</span>
                <button type="button" class="net-chip net-chip--parent" data-jump-river="${esc(parent.key)}">
                  ↗ ${esc(getDisplayRiverName(parent.name, vedicMode, parent.basin))} (${Math.round(
                parent.totalLengthKm
              )} km)
                </button>
              </div>`
            : `<div class="net-row"><span class="net-label">System Role:</span> <strong>Mainstem Trunk River</strong></div>`
        }
        ${
          children.length
            ? `<div class="net-row">
                <span class="net-label">Major Tributaries / Branches (${children.length}):</span>
                <div class="chip-wrap">
                  ${children
                    .slice(0, 14)
                    .map(
                      (c) => `
                    <button type="button" class="net-chip" data-jump-river="${esc(c.key)}">
                      ${esc(getDisplayRiverName(c.name, vedicMode, c.basin))} · ${Math.round(
                        c.totalLengthKm
                      )} km
                    </button>`
                    )
                    .join("")}
                </div>
              </div>`
            : ""
        }
        ${
          linkedPois.length || linkedRamsar.length
            ? `<div class="net-row">
                <span class="net-label">Key Sites Along Course:</span>
                <div class="chip-wrap">
                  ${linkedPois
                    .map(
                      (p) => `
                    <button type="button" class="net-chip net-chip--poi" data-jump-poi="${esc(p.id)}">
                      ${ICONS.pin} ${esc(p.name)}
                    </button>`
                    )
                    .join("")}
                  ${linkedRamsar
                    .map(
                      (r) => `
                    <button type="button" class="net-chip net-chip--ramsar" data-jump-ramsar="${esc(
                      r.id
                    )}">
                      ${ICONS.leaf} ${esc(r.name)} (Ramsar)
                    </button>`
                    )
                    .join("")}
                </div>
              </div>`
            : ""
        }
        <div class="net-row">
          <span class="net-label">States Traversed (${entity.states.length}):</span>
          <span>${esc(entity.states.join(", ") || "N/A")}</span>
        </div>
        ${
          entity.districts.length
            ? `<details class="dist-details">
                <summary>Districts Traversed (${entity.districts.length})</summary>
                <div class="dist-list">${esc(entity.districts.join(", "))}</div>
              </details>`
            : ""
        }
      </section>
    `;
  }

  private renderExamVault(exam: ExamVault, vaultId: string): string {
    return `
      <section class="dossier-card exam-vault-card" data-vault-id="${esc(vaultId)}">
        <div class="vault-head">
          <h3 class="sec-heading">12. ${ICONS.target} Competitive Exam Vault</h3>
          <span class="vault-tag">UPSC / State PSC / SSC</span>
        </div>
        <ul class="vault-liners">
          ${exam.oneLiners.map((line) => `<li>${this.richText.render(line)}</li>`).join("")}
        </ul>
        <div class="vault-box vault-mnemonic">
          <strong>Memory Mnemonic:</strong> ${this.richText.render(exam.mnemonic)}
        </div>
        <div class="vault-box vault-trap">
          <strong>${ICONS.alert} Exam Trap:</strong> ${this.richText.render(exam.trap)}
        </div>
        <div class="micro-quiz" data-ans="${exam.quiz.ans}">
          <div class="mq-q"><strong>Quick Check:</strong> ${this.richText.render(exam.quiz.q)}</div>
          <div class="mq-opts">
            ${exam.quiz.opts
              .map(
                (opt, idx) => `
              <button type="button" class="mq-opt" data-opt-idx="${idx}">${esc(opt)}</button>
            `
              )
              .join("")}
          </div>
          <div class="mq-exp" hidden>${this.richText.render(exam.quiz.exp)}</div>
        </div>
      </section>
    `;
  }

  private renderTier1River(
    entity: RiverEntity,
    tier1: Tier1River,
    tbHits: TransboundaryExtension[],
    studyId: string,
    opts: { examMode: boolean; vedicMode: boolean },
    headerEl: HTMLElement,
    bodyEl: HTMLElement,
    focusTb?: TransboundaryExtension
  ): void {
    const title = opts.vedicMode
      ? formatVedicTitle(tier1.name, tier1.ancient)
      : tier1.name;
    this.renderHeader(
      headerEl,
      title,
      `${tier1.basin} · ${tier1.lengthDisplay}`,
      `Tier-1 River · Ancient: ${tier1.ancient}`,
      studyId
    );

    const copyText = [
      `${tier1.name} (${tier1.ancient}) — ${tier1.basin}`,
      `Length: ${tier1.lengthDisplay} | Origin: ${tier1.origin} | Mouth: ${tier1.mouth}`,
      "",
      ...tier1.dossier.exam.oneLiners.map((l) => `• ${l}`),
      `Mnemonic: ${tier1.dossier.exam.mnemonic}`,
      `Trap: ${tier1.dossier.exam.trap}`,
    ].join("\n");

    const sections: Array<[string, string]> = [
      ["2. Etymology & Ancient Heritage", tier1.dossier.etymology],
      ["3. Physical Geography & Course", tier1.dossier.geography],
      ["4. Hydrological Spotlight", tier1.dossier.spotlight],
      ["5. People, Economy & Canals", tier1.dossier.people],
      ["6. Sacred Ghats & Cultural Reverence", tier1.dossier.sacred],
      ["7. Historical Kingdoms & Corridors", tier1.dossier.history],
      ["8. Treaties, Policy & Politics", tier1.dossier.politics],
      ["9. Ecology & Flagship Biodiversity", tier1.dossier.biodiversity],
      ["10. Dams, Barrages & Engineering", tier1.dossier.engineering],
      ["11. Legends & Stories", tier1.dossier.stories],
    ];

    const examHtml = this.renderExamVault(tier1.dossier.exam, studyId);

    const storyHtml = sections
      .map(
        ([heading, content]) => `
      <section class="dossier-card story-sec">
        <h3 class="sec-heading">${esc(heading)}</h3>
        <p class="dossier-prose">${this.richText.render(content)}</p>
      </section>
    `
      )
      .join("");

    const statStrip = `
      <div class="stat-strip">
        <div class="stat-pill"><span class="st-k">Length</span><span class="st-v">${esc(
          tier1.lengthDisplay
        )}</span></div>
        <div class="stat-pill"><span class="st-k">Basin Area</span><span class="st-v">${esc(
          tier1.basinAreaDisplay
        )}</span></div>
        <div class="stat-pill"><span class="st-k">Origin</span><span class="st-v">${esc(
          tier1.origin
        )}</span></div>
        <div class="stat-pill"><span class="st-k">Mouth / Outfall</span><span class="st-v">${esc(
          tier1.mouth
        )}</span></div>
      </div>
    `;

    const actionHtml = this.renderActionRow({
      studyId,
      lat: tier1.links.lat,
      lng: tier1.links.lng,
      ytQuery: tier1.links.ytQuery,
      compareRiverKey: entity.key,
      copyText,
    });

    const focusNote = focusTb
      ? `<div class="tb-focus-banner">Viewing transboundary segment: <strong>${esc(
          focusTb.foreignName
        )}</strong> (${esc(focusTb.region)})</div>`
      : "";

    const bodyHtml = opts.examMode
      ? `
        ${focusNote}
        ${statStrip}
        ${actionHtml}
        ${examHtml}
        ${this.renderTransboundaryCard(tbHits, tier1.transboundarySummary)}
        ${this.renderNetworkSection(entity, opts.vedicMode)}
        ${this.renderSparklineAndScrubber(entity.key, tier1.milestones)}
        <details class="exam-collapse-story">
          <summary>Show Full 10-Section Storytelling Dossier</summary>
          ${storyHtml}
        </details>
        ${this.renderNoteSection(studyId)}
        <div class="sources-strip"><strong>Official Sources:</strong> ${tier1.sources
          .map((s) => `<span class="src-chip">${esc(s)}</span>`)
          .join("")}</div>
      `
      : `
        ${focusNote}
        ${statStrip}
        ${actionHtml}
        ${this.renderSparklineAndScrubber(entity.key, tier1.milestones)}
        ${this.renderTransboundaryCard(tbHits, tier1.transboundarySummary)}
        ${this.renderNetworkSection(entity, opts.vedicMode)}
        ${storyHtml}
        ${examHtml}
        ${this.renderNoteSection(studyId)}
        <div class="sources-strip"><strong>Official Sources:</strong> ${tier1.sources
          .map((s) => `<span class="src-chip">${esc(s)}</span>`)
          .join("")}</div>
      `;

    bodyEl.innerHTML = bodyHtml;
    this.wireInteractions(bodyEl, copyText, tier1.milestones);
  }

  private renderTier2River(
    entity: RiverEntity,
    tbHits: TransboundaryExtension[],
    studyId: string,
    opts: { examMode: boolean; vedicMode: boolean },
    headerEl: HTMLElement,
    bodyEl: HTMLElement,
    focusTb?: TransboundaryExtension
  ): void {
    const vedicName = getDisplayRiverName(entity.name, true, entity.basin);
    const title = opts.vedicMode
      ? formatVedicTitle(entity.name, vedicName !== entity.name ? vedicName : undefined)
      : entity.name;

    this.renderHeader(
      headerEl,
      title,
      `${entity.basin}${entity.subBasin ? ` · ${entity.subBasin}` : ""} · ${Math.round(
        entity.totalLengthKm
      ).toLocaleString("en-IN")} km`,
      "Official NWIC River Dossier (Tier-2)",
      studyId
    );

    const copyText = [
      `${entity.name} — ${entity.basin}`,
      `Length in India (NWIC): ${Math.round(entity.totalLengthKm)} km`,
      `Origin: ${entity.originText || "See basin network"}`,
      `Confluence / Outfall: ${entity.confluenceText || "Mainstem"}`,
      `States: ${entity.states.join(", ")}`,
    ].join("\n");

    bodyEl.innerHTML = `
      ${
        focusTb
          ? `<div class="tb-focus-banner">Viewing transboundary segment: <strong>${esc(
              focusTb.foreignName
            )}</strong> (${esc(focusTb.region)})</div>`
          : ""
      }
      <div class="stat-strip">
        <div class="stat-pill"><span class="st-k">India Length</span><span class="st-v">${fmtNum(
          Math.round(entity.totalLengthKm),
          " km"
        )}</span></div>
        <div class="stat-pill"><span class="st-k">Basin</span><span class="st-v">${esc(
          entity.basin
        )}</span></div>
        <div class="stat-pill"><span class="st-k">Origin</span><span class="st-v">${esc(
          entity.originText || "NWIC Mapped Headwater"
        )}</span></div>
        <div class="stat-pill"><span class="st-k">Confluence / Mouth</span><span class="st-v">${esc(
          entity.confluenceText || "Mainstem Outfall"
        )}</span></div>
      </div>
      ${this.renderActionRow({
        studyId,
        lat: entity.labelPoint[1],
        lng: entity.labelPoint[0],
        ytQuery: `${entity.name} river ${entity.basin} geography`,
        compareRiverKey: entity.key,
        copyText,
      })}
      ${this.renderTransboundaryCard(tbHits)}
      ${this.renderNetworkSection(entity, opts.vedicMode)}
      <section class="dossier-card">
        <h3 class="sec-heading">Hydrological Summary</h3>
        <p class="dossier-prose">
          <strong>${esc(entity.name)}</strong> flows across <strong>${esc(
      entity.states.join(", ") || "India"
    )}</strong> within the <strong>${esc(entity.basin)}</strong>${
      entity.subBasin ? ` (${esc(entity.subBasin)})` : ""
    }. Tap any parent river, tributary, or Ramsar wetland chip above to trace the full river cascade.
        </p>
      </section>
      ${this.renderNoteSection(studyId)}
      <div class="sources-strip"><strong>Official Sources:</strong> <span class="src-chip">CWC–NWIC River Network</span><span class="src-chip">LGD Administrative States/Districts</span></div>
    `;

    this.wireInteractions(bodyEl, copyText);
  }

  private renderTier1Poi(
    poi: Tier1Poi,
    studyId: string,
    opts: { examMode: boolean; vedicMode: boolean },
    headerEl: HTMLElement,
    bodyEl: HTMLElement,
    ramsarSite?: RamsarSite
  ): void {
    this.renderHeader(
      headerEl,
      poi.name,
      `${poi.state} · ${poi.scaleDisplay}`,
      poi.badge,
      studyId
    );

    const linkedRiver = poi.riverKey ? this.startup.hydroIndex.rivers[poi.riverKey] : null;
    const copyText = [
      `${poi.name} (${poi.ancient}) — ${poi.state}`,
      poi.summary,
      ...poi.dossier.exam.oneLiners.map((l) => `• ${l}`),
    ].join("\n");

    const sections: Array<[string, string]> = [
      ["Etymology & Heritage", poi.dossier.etymology],
      ["Geography & Hydrology", poi.dossier.geography],
      ["Key Spotlight", poi.dossier.spotlight],
      ["People & Livelihoods", poi.dossier.people],
      ["Sacred & Cultural Context", poi.dossier.sacred],
      ["History & Governance", poi.dossier.history],
    ];

    const storyHtml = sections
      .map(
        ([h, txt]) => `
      <section class="dossier-card story-sec">
        <h3 class="sec-heading">${esc(h)}</h3>
        <p class="dossier-prose">${this.richText.render(txt)}</p>
      </section>
    `
      )
      .join("");

    const examHtml = this.renderExamVault(poi.dossier.exam, studyId);

    bodyEl.innerHTML = `
      <div class="stat-strip">
        <div class="stat-pill"><span class="st-k">Ancient Name</span><span class="st-v">${esc(
          poi.ancient
        )}</span></div>
        <div class="stat-pill"><span class="st-k">Scale</span><span class="st-v">${esc(
          poi.scaleDisplay
        )}</span></div>
        <div class="stat-pill"><span class="st-k">Origin / Formation</span><span class="st-v">${esc(
          poi.origin
        )}</span></div>
        ${
          ramsarSite?.district
            ? `<div class="stat-pill"><span class="st-k">District</span><span class="st-v">${esc(
                ramsarSite.district
              )}</span></div>`
            : ""
        }
      </div>
      ${this.renderActionRow({
        studyId,
        lat: poi.links.lat,
        lng: poi.links.lng,
        ytQuery: poi.links.ytQuery,
        copyText,
      })}
      ${
        linkedRiver
          ? `<section class="dossier-card">
              <div class="net-row">
                <span class="net-label">Connected River:</span>
                <button type="button" class="net-chip net-chip--parent" data-jump-river="${esc(
                  linkedRiver.key
                )}">
                  ${ICONS.wave} ${esc(
                    getDisplayRiverName(linkedRiver.name, opts.vedicMode, linkedRiver.basin)
                  )} (${Math.round(linkedRiver.totalLengthKm)} km)
                </button>
              </div>
            </section>`
          : ""
      }
      <section class="dossier-card">
        <p class="dossier-prose">${this.richText.render(poi.summary)}</p>
      </section>
      ${opts.examMode ? `${examHtml}${storyHtml}` : `${storyHtml}${examHtml}`}
      ${this.renderNoteSection(studyId)}
      <div class="sources-strip"><strong>Official Sources:</strong> ${poi.sources
        .map((s) => `<span class="src-chip">${esc(s)}</span>`)
        .join("")}</div>
    `;

    this.wireInteractions(bodyEl, copyText);
  }

  private renderTier2Ramsar(
    site: RamsarSite,
    studyId: string,
    headerEl: HTMLElement,
    bodyEl: HTMLElement
  ): void {
    this.renderHeader(
      headerEl,
      site.name,
      `${site.district ? `${site.district}, ` : ""}${site.state}`,
      site.isRecentAddition ? "Ramsar Wetland · 2024–2026 Addition" : "Ramsar Wetland of International Importance",
      studyId
    );
    bodyEl.innerHTML = `
      <div class="stat-strip">
        <div class="stat-pill"><span class="st-k">State / UT</span><span class="st-v">${esc(
          site.state
        )}</span></div>
        <div class="stat-pill"><span class="st-k">District</span><span class="st-v">${esc(
          site.district || "Multi-district / Coastal"
        )}</span></div>
        <div class="stat-pill"><span class="st-k">Area</span><span class="st-v">${fmtNum(
          site.areaHa,
          " ha"
        )}</span></div>
        ${
          site.announced
            ? `<div class="stat-pill"><span class="st-k">Designated</span><span class="st-v">${esc(
                site.announced
              )}</span></div>`
            : ""
        }
      </div>
      ${this.renderActionRow({
        studyId,
        lat: site.centroid[1],
        lng: site.centroid[0],
        ytQuery: `${site.name} Ramsar wetland ${site.state}`,
      })}
      <section class="dossier-card">
        <h3 class="sec-heading">Wetland Protection Profile</h3>
        <p class="dossier-prose">
          <strong>${esc(site.name)}</strong> is one of India's 103 recognized Ramsar Wetlands${
      site.district ? ` situated in <strong>${esc(site.district)}</strong> district of` : " located in"
    } <strong>${esc(
      site.state
    )}</strong>. Designated under the 1971 Ramsar Convention for biodiversity, migratory birds, flood retention, and wise community use.
        </p>
      </section>
      ${this.renderNoteSection(studyId)}
      <div class="sources-strip"><strong>Official Sources:</strong> <span class="src-chip">MoEFCC Parivesh</span><span class="src-chip">Ramsar Sites Information Service (RSIS)</span></div>
    `;
    this.wireInteractions(bodyEl);
  }

  private renderTier2Dam(
    dam: DamSlim,
    studyId: string,
    headerEl: HTMLElement,
    bodyEl: HTMLElement
  ): void {
    const damType = decodeDamType(dam.ty);
    this.renderHeader(
      headerEl,
      dam.n,
      `${dam.dt ? `${dam.dt}, ` : ""}${dam.st}`,
      `CWC Dam · ${damType}`,
      studyId
    );
    bodyEl.innerHTML = `
      <div class="stat-strip">
        <div class="stat-pill"><span class="st-k">Structure Type</span><span class="st-v">${esc(
          damType
        )}</span></div>
        <div class="stat-pill"><span class="st-k">Max Height</span><span class="st-v">${fmtNum(
          dam.h,
          " m"
        )}</span></div>
        <div class="stat-pill"><span class="st-k">Crest Length</span><span class="st-v">${fmtNum(
          dam.l,
          " m"
        )}</span></div>
        <div class="stat-pill"><span class="st-k">Completed</span><span class="st-v">${
          dam.yr ? esc(dam.yr) : esc(dam.s || "N/A")
        }</span></div>
      </div>
      ${this.renderActionRow({
        studyId,
        lat: dam.lat,
        lng: dam.lon,
        ytQuery: `${dam.n} dam ${dam.st}`,
      })}
      <section class="dossier-card">
        <h3 class="sec-heading">Engineering & Administrative Record</h3>
        <p class="dossier-prose">
          Located in <strong>${esc(dam.dt || "District N/A")}</strong>, <strong>${esc(
      dam.st
    )}</strong> (Basin Code ${esc(dam.bc)}).${
      dam.ag ? ` Operated / managed by <strong>${esc(dam.ag)}</strong>.` : ""
    }${dam.sz ? ` Seismic Zone: <strong>Zone ${esc(dam.sz)}</strong>.` : ""}${
      dam.s ? ` Current Status: <strong>${esc(dam.s)}</strong>.` : ""
    }
        </p>
      </section>
      ${this.renderNoteSection(studyId)}
      <div class="sources-strip"><strong>Official Sources:</strong> <span class="src-chip">CWC National Register of Large Dams (NRLD)</span><span class="src-chip">NWIC</span></div>
    `;
    this.wireInteractions(bodyEl);
  }

  private renderTier2Glacial(
    lake: GlacialLake,
    studyId: string,
    headerEl: HTMLElement,
    bodyEl: HTMLElement
  ): void {
    this.renderHeader(
      headerEl,
      lake.name,
      `${lake.state} · ${lake.basin}`,
      "High-Altitude Glacial Lake (ISRO–NRSC)",
      studyId
    );
    bodyEl.innerHTML = `
      <div class="stat-strip">
        <div class="stat-pill"><span class="st-k">Elevation</span><span class="st-v">${fmtNum(
          lake.elevationM,
          " m"
        )}</span></div>
        <div class="stat-pill"><span class="st-k">Water Spread</span><span class="st-v">${fmtNum(
          lake.areaHa,
          " ha"
        )}</span></div>
        <div class="stat-pill"><span class="st-k">Catchment</span><span class="st-v">${esc(
          lake.riverCatchment || "Himalayan Sub-basin"
        )}</span></div>
        <div class="stat-pill"><span class="st-k">State / UT</span><span class="st-v">${esc(
          lake.state
        )}</span></div>
      </div>
      ${this.renderActionRow({
        studyId,
        lat: lake.centroid[1],
        lng: lake.centroid[0],
        ytQuery: `${lake.name} glacial lake ${lake.state}`,
      })}
      <section class="dossier-card">
        <h3 class="sec-heading">Cryosphere & GLOF Monitoring Note</h3>
        <p class="dossier-prose">
          Tracked under the <strong>ISRO–NRSC & CWC Glacial Lake Inventory</strong> within the <strong>${esc(
            lake.basin
          )}</strong> (${esc(
      lake.riverCatchment
    )} catchment). High-altitude glacial lakes serve both as perennial meltwater buffers and key sites for Glacial Lake Outburst Flood (GLOF) early warning.
        </p>
      </section>
      ${this.renderNoteSection(studyId)}
      <div class="sources-strip"><strong>Official Sources:</strong> <span class="src-chip">ISRO–NRSC</span><span class="src-chip">CWC Cryosphere Inventory</span></div>
    `;
    this.wireInteractions(bodyEl);
  }

  private renderTier2MinorStream(
    stream: Lod1Feature,
    parent: RiverEntity | null,
    studyId: string,
    headerEl: HTMLElement,
    bodyEl: HTMLElement
  ): void {
    this.renderHeader(
      headerEl,
      stream.name,
      `${stream.basin}${stream.subBasin ? ` · ${stream.subBasin}` : ""} · ${Math.round(
        stream.lengthKm
      )} km`,
      "LOD1 Basin Tributary Stream",
      studyId
    );
    bodyEl.innerHTML = `
      <div class="stat-strip">
        <div class="stat-pill"><span class="st-k">Length</span><span class="st-v">${fmtNum(
          Math.round(stream.lengthKm),
          " km"
        )}</span></div>
        <div class="stat-pill"><span class="st-k">Basin</span><span class="st-v">${esc(
          stream.basin
        )}</span></div>
        <div class="stat-pill"><span class="st-k">Sub-Basin</span><span class="st-v">${esc(
          stream.subBasin || "N/A"
        )}</span></div>
        <div class="stat-pill"><span class="st-k">Confluence</span><span class="st-v">${esc(
          stream.confluence || "Local Drainage Network"
        )}</span></div>
      </div>
      ${this.renderActionRow({
        studyId,
        lat: stream.midpoint[1],
        lng: stream.midpoint[0],
        ytQuery: `${stream.name} ${stream.basin} river`,
      })}
      ${
        parent
          ? `<section class="dossier-card">
              <div class="net-row">
                <span class="net-label">Parent Major River:</span>
                <button type="button" class="net-chip net-chip--parent" data-jump-river="${esc(
                  parent.key
                )}">
                  ↗ ${esc(parent.name)} (${Math.round(parent.totalLengthKm)} km)
                </button>
              </div>
            </section>`
          : ""
      }
      ${this.renderNoteSection(studyId)}
      <div class="sources-strip"><strong>Official Sources:</strong> <span class="src-chip">CWC–NWIC LOD1 Stream Network</span></div>
    `;
    this.wireInteractions(bodyEl);
  }

  private renderTier2InterBasin(
    link: InterBasinLink,
    studyId: string,
    headerEl: HTMLElement,
    bodyEl: HTMLElement
  ): void {
    this.renderHeader(
      headerEl,
      link.name,
      `${link.component} Component · ${Math.round(link.lengthKm)} km`,
      "NWDA Inter-Basin River Link",
      studyId
    );
    bodyEl.innerHTML = `
      <div class="stat-strip">
        <div class="stat-pill"><span class="st-k">Component</span><span class="st-v">${esc(
          link.component
        )}</span></div>
        <div class="stat-pill"><span class="st-k">Link Length</span><span class="st-v">${fmtNum(
          Math.round(link.lengthKm),
          " km"
        )}</span></div>
      </div>
      ${this.renderActionRow({
        studyId,
        lat: link.midpoint[1],
        lng: link.midpoint[0],
        ytQuery: `${link.name} NWDA river interlinking`,
      })}
      <section class="dossier-card">
        <h3 class="sec-heading">National Perspective Plan (NPP) Transfer Link</h3>
        <p class="dossier-prose">
          Part of the 30 priority river-interlinking corridors identified by the <strong>National Water Development Agency (NWDA)</strong> under the ${esc(
            link.component
          )} component to balance flood-surplus and drought-prone watersheds.
        </p>
      </section>
      ${this.renderNoteSection(studyId)}
      <div class="sources-strip"><strong>Official Sources:</strong> <span class="src-chip">NWDA Inter-Basin Transfer Links</span></div>
    `;
    this.wireInteractions(bodyEl);
  }

  private renderTier2Basin(
    basin: BasinFeature,
    studyId: string,
    headerEl: HTMLElement,
    bodyEl: HTMLElement
  ): void {
    this.renderHeader(
      headerEl,
      basin.name,
      `CWC Basin #${basin.bacode} · ${fmtNum(basin.areaSqKm, " sq km")}`,
      "Official CWC River Basin",
      studyId
    );
    bodyEl.innerHTML = `
      <div class="stat-strip">
        <div class="stat-pill"><span class="st-k">CWC Code</span><span class="st-v">${esc(
          basin.bacode
        )}</span></div>
        <div class="stat-pill"><span class="st-k">Catchment Area</span><span class="st-v">${fmtNum(
          basin.areaSqKm,
          " sq km"
        )}</span></div>
        ${
          basin.statesText
            ? `<div class="stat-pill"><span class="st-k">States</span><span class="st-v">${esc(
                basin.statesText
              )}</span></div>`
            : ""
        }
      </div>
      ${this.renderActionRow({
        studyId,
        lat: basin.centroid[1],
        lng: basin.centroid[0],
        ytQuery: `${basin.name} river basin India CWC`,
      })}
      ${this.renderNoteSection(studyId)}
      <div class="sources-strip"><strong>Official Sources:</strong> <span class="src-chip">CWC–WRIS Basin Atlas (25 Basins)</span></div>
    `;
    this.wireInteractions(bodyEl);
  }

  private renderTier2Poi(
    poi: CuratedPOI,
    river: RiverEntity | null,
    studyId: string,
    headerEl: HTMLElement,
    bodyEl: HTMLElement
  ): void {
    this.renderHeader(
      headerEl,
      poi.name,
      `${poi.state} · ${poi.riverHint}`,
      `Curated ${poi.category.toUpperCase()} Site`,
      studyId
    );
    bodyEl.innerHTML = `
      <div class="stat-strip">
        <div class="stat-pill"><span class="st-k">Category</span><span class="st-v">${esc(
          poi.category.toUpperCase()
        )}</span></div>
        <div class="stat-pill"><span class="st-k">State / UT</span><span class="st-v">${esc(
          poi.state
        )}</span></div>
        <div class="stat-pill"><span class="st-k">River System</span><span class="st-v">${esc(
          poi.riverHint
        )}</span></div>
      </div>
      ${this.renderActionRow({
        studyId,
        lat: poi.lat,
        lng: poi.lon,
        ytQuery: `${poi.name} ${poi.riverHint}`,
      })}
      ${
        river
          ? `<section class="dossier-card">
              <div class="net-row">
                <span class="net-label">Parent / Linked River:</span>
                <button type="button" class="net-chip net-chip--parent" data-jump-river="${esc(
                  river.key
                )}">
                  ${ICONS.wave} ${esc(river.name)} (${Math.round(river.totalLengthKm)} km)
                </button>
              </div>
            </section>`
          : ""
      }
      <section class="dossier-card">
        <p class="dossier-prose">${this.richText.render(poi.subtitle)}</p>
      </section>
      ${this.renderNoteSection(studyId)}
    `;
    this.wireInteractions(bodyEl);
  }

  private renderTier2City(
    city: CityEntry,
    studyId: string,
    headerEl: HTMLElement,
    bodyEl: HTMLElement
  ): void {
    this.renderHeader(
      headerEl,
      city.name,
      `${city.state} · Riverfront: ${city.riverHint}`,
      city.tier === 1 ? "Major River City" : "Historic / Regional River City",
      studyId
    );
    bodyEl.innerHTML = `
      <div class="stat-strip">
        <div class="stat-pill"><span class="st-k">State / UT</span><span class="st-v">${esc(
          city.state
        )}</span></div>
        <div class="stat-pill"><span class="st-k">River Context</span><span class="st-v">${esc(
          city.riverHint
        )}</span></div>
      </div>
      ${this.renderActionRow({
        studyId,
        lat: city.lat,
        lng: city.lon,
        ytQuery: `${city.name} riverfront ${city.riverHint}`,
      })}
      ${this.renderNoteSection(studyId)}
    `;
    this.wireInteractions(bodyEl);
  }

  private renderTransboundaryOnly(
    ext: TransboundaryExtension,
    studyId: string,
    headerEl: HTMLElement,
    bodyEl: HTMLElement
  ): void {
    this.renderHeader(
      headerEl,
      ext.foreignName,
      `${ext.region} · ${ext.riverName}`,
      "Transboundary River Extension",
      studyId
    );
    bodyEl.innerHTML = `
      ${this.renderTransboundaryCard([ext])}
      ${this.renderNoteSection(studyId)}
    `;
    this.wireInteractions(bodyEl);
  }

  private wireInteractions(
    bodyEl: HTMLElement,
    copyText?: string,
    milestones?: RiverMilestone[]
  ): void {
    // Jump buttons (river / ramsar / poi)
    bodyEl.querySelectorAll<HTMLElement>("[data-jump-river]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.jumpRiver;
        if (key) this.actions.onSelectRiverKey(key);
      });
    });
    bodyEl.querySelectorAll<HTMLElement>("[data-jump-ramsar]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.jumpRamsar;
        if (id) this.actions.onSelectRamsarId(id);
      });
    });
    bodyEl.querySelectorAll<HTMLElement>("[data-jump-poi]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.jumpPoi;
        if (id) this.actions.onSelectPoiId(id);
      });
    });

    // Action row buttons
    const actRow = bodyEl.querySelector<HTMLElement>(".action-row");
    const studyId = actRow?.dataset.studyId;
    if (actRow && studyId) {
      actRow.querySelectorAll<HTMLButtonElement>("[data-act]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const act = btn.dataset.act;
          if (act === "master") {
            const next = this.study.toggleMastered(studyId);
            btn.classList.toggle("is-on", next);
            btn.textContent = next ? "✓ Mastered" : "○ Mark Mastered";
            this.actions.onToast(next ? "Marked as mastered!" : "Removed from mastered");
          } else if (act === "bookmark") {
            const next = this.study.toggleBookmark(studyId);
            btn.classList.toggle("is-on", next);
            btn.textContent = next ? "★ Saved" : "☆ Save";
          } else if (act === "compare" && btn.dataset.riverKey) {
            this.actions.onCompareRiver(btn.dataset.riverKey);
          } else if (act === "copy" && copyText) {
            if (navigator.clipboard?.writeText) {
              void navigator.clipboard.writeText(copyText);
            }
            this.actions.onToast("Exam notes copied!");
          }
        });
      });
    }

    // Personal study note auto-save
    const noteInput = bodyEl.querySelector<HTMLTextAreaElement>(".study-note-input");
    if (noteInput && studyId) {
      noteInput.addEventListener("input", () => {
        this.study.setNote(studyId, noteInput.value);
      });
    }

    // Follow-the-Drop scrubber + milestones
    const sparkCard = bodyEl.querySelector<HTMLElement>("[data-drop-river]");
    if (sparkCard && milestones?.length) {
      const riverKey = sparkCard.dataset.dropRiver!;
      const slider = sparkCard.querySelector<HTMLInputElement>(".drop-scrubber");
      const pctLabel = sparkCard.querySelector<HTMLElement>("[data-drop-pct-label]");
      const dropLine = sparkCard.querySelector<SVGLineElement>("[data-drop-line]");
      const msCard = sparkCard.querySelector<HTMLElement>("[data-ms-card]");
      const msBtns = sparkCard.querySelectorAll<HTMLButtonElement>("[data-ms-idx]");
      const sorted = [...milestones].sort((a, b) => a.p - b.p);

      const updateDropUi = (pct: number) => {
        const clamped = Math.max(0, Math.min(100, pct));
        // Find nearest milestone
        let bestIdx = 0;
        let bestDiff = Infinity;
        sorted.forEach((m, idx) => {
          const d = Math.abs(m.p - clamped);
          if (d < bestDiff) {
            bestDiff = d;
            bestIdx = idx;
          }
        });
        const m = sorted[bestIdx];
        if (pctLabel) {
          pctLabel.textContent = `${Math.round(clamped)}% · ${fmtNum(m.elev, " m")}`;
        }
        if (dropLine) {
          const x = 16 + (clamped / 100) * (320 - 32);
          dropLine.setAttribute("x1", x.toFixed(1));
          dropLine.setAttribute("x2", x.toFixed(1));
        }
        msBtns.forEach((b, idx) => b.classList.toggle("is-active", idx === bestIdx));
        if (msCard) {
          msCard.innerHTML = `<strong>${esc(m.title)}</strong> — ${fmtNum(
            m.elev,
            " m"
          )}: <span>${this.richText.render(m.desc)}</span>`;
        }
        this.actions.onDropScrub(riverKey, clamped);
      };

      slider?.addEventListener("input", () => {
        updateDropUi(Number(slider.value));
      });
      msBtns.forEach((b) => {
        b.addEventListener("click", () => {
          const pct = Number(b.dataset.msPct || 0);
          if (slider) slider.value = String(pct);
          updateDropUi(pct);
        });
      });
    }

    // 1-Tap Micro-Quiz
    const quizBox = bodyEl.querySelector<HTMLElement>(".micro-quiz");
    if (quizBox) {
      const ans = Number(quizBox.dataset.ans);
      const opts = quizBox.querySelectorAll<HTMLButtonElement>(".mq-opt");
      const exp = quizBox.querySelector<HTMLElement>(".mq-exp");
      opts.forEach((btn) => {
        btn.addEventListener("click", () => {
          const chosen = Number(btn.dataset.optIdx);
          opts.forEach((b, i) => {
            b.disabled = true;
            if (i === ans) b.classList.add("is-correct");
            else if (i === chosen) b.classList.add("is-wrong");
          });
          if (exp) exp.hidden = false;
          this.study.recordQuizAttempt(chosen === ans, chosen === ans ? 1 : 0);
        });
      });
    }
  }
}
