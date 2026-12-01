import { BBox, HitCandidate, RiverEntity, StartupDataBundle } from "../types";
import { HistoryNav } from "./HistoryNav";
import { ICONS } from "./icons";
import { StudyStore } from "./StudyStore";

interface QuizQuestion {
  id: string;
  kind: "river" | "ramsar";
  prompt: string;
  hint: string;
  targetName: string;
  targetKey?: string;
  targetRamsarId?: string;
  bbox: BBox;
  point: [number, number];
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export class QuizArena {
  private barEl: HTMLElement;
  private startup: StartupDataBundle;
  private historyNav: HistoryNav;
  private study: StudyStore;
  private onToggleLabels: (hidden: boolean) => void;
  private onRevealTarget: (q: QuizQuestion) => void;
  private onExitQuiz: () => void;

  private active = false;
  private questions: QuizQuestion[] = [];
  private qIdx = 0;
  private score = 0;
  private streak = 0;
  private hintShown = false;
  private answeredCurrent = false;

  constructor(opts: {
    barEl: HTMLElement;
    startup: StartupDataBundle;
    historyNav: HistoryNav;
    study: StudyStore;
    onToggleLabels: (hidden: boolean) => void;
    onRevealTarget: (q: QuizQuestion) => void;
    onExitQuiz: () => void;
  }) {
    this.barEl = opts.barEl;
    this.startup = opts.startup;
    this.historyNav = opts.historyNav;
    this.study = opts.study;
    this.onToggleLabels = opts.onToggleLabels;
    this.onRevealTarget = opts.onRevealTarget;
    this.onExitQuiz = opts.onExitQuiz;

    this.questions = this.buildPool();
  }

  private buildPool(): QuizQuestion[] {
    const majorKeys = [
      "ganga_river__ganga",
      "satluj_river__indus",
      "yamuna_river__ganga",
      "indus_river__indus",
      "brahmaputra_river__brahmaputra",
      "narmada_river__narmada",
      "godavari_river__godavari",
      "krishna_river__krishna",
      "cauvery_river__cauvery",
      "mahanadi_river__mahanadi",
      "chambal_river__ganga",
      "jhelum__indus",
      "tapi_river__tapi",
    ];
    const pool: QuizQuestion[] = [];

    for (const k of majorKeys) {
      const r: RiverEntity | undefined = this.startup.hydroIndex.rivers[k];
      if (!r) continue;
      pool.push({
        id: `qz_${r.key}`,
        kind: "river",
        prompt: `Tap the ${r.name} on the map!`,
        hint: `Flows in ${r.basin} across ${r.states.slice(0, 3).join(", ")} (~${Math.round(
          r.totalLengthKm
        )} km).`,
        targetName: r.name,
        targetKey: r.key,
        bbox: r.bbox,
        point: r.labelPoint,
      });
    }

    const featuredRamsar = ["Wular Lake", "Chilika Lake", "Sambhar Lake", "Loktak Lake", "Vembanad"];
    for (const rName of featuredRamsar) {
      const site = this.startup.ramsarSites.find((s) =>
        s.name.toLowerCase().includes(rName.toLowerCase())
      );
      if (!site) continue;
      pool.push({
        id: `qz_${site.id}`,
        kind: "ramsar",
        prompt: `Tap Ramsar Wetland: ${site.name}!`,
        hint: `Located in ${site.district ? `${site.district}, ` : ""}${site.state}.`,
        targetName: site.name,
        targetRamsarId: site.id,
        bbox: site.bbox,
        point: site.centroid,
      });
    }

    return pool;
  }

  isActive(): boolean {
    return this.active;
  }

  start(): void {
    this.active = true;
    this.score = 0;
    this.streak = 0;
    this.qIdx = 0;
    this.hintShown = false;
    this.answeredCurrent = false;
    this.onToggleLabels(true);
    this.render("Labels hidden — tap directly on its course or site.");
    this.barEl.hidden = false;
    this.historyNav.pushLayer("quizArena", () => this.stop(false));
  }

  stop(fromUi = true): void {
    if (!this.active) return;
    this.active = false;
    this.barEl.hidden = true;
    this.onToggleLabels(false);
    if (fromUi) this.historyNav.removeLayer("quizArena");
    this.onExitQuiz();
  }

  handleMapTap(candidates: HitCandidate[], lonLat: [number, number]): boolean {
    if (!this.active) return false;
    const q = this.questions[this.qIdx % this.questions.length];
    if (!q || this.answeredCurrent) return true;

    let hit = false;
    for (const c of candidates) {
      if (q.kind === "river" && c.target.kind === "river") {
        if (c.target.river.key === q.targetKey || c.target.river.rootKey === q.targetKey) {
          hit = true;
          break;
        }
      }
      if (q.kind === "ramsar" && c.target.kind === "ramsar") {
        if (c.target.site.id === q.targetRamsarId) {
          hit = true;
          break;
        }
      }
    }

    if (!hit && q.kind === "ramsar") {
      // Generous geographic tolerance (~0.8 deg) for small wetlands from India-wide view
      if (Math.hypot(lonLat[0] - q.point[0], lonLat[1] - q.point[1]) <= 0.8) {
        hit = true;
      }
    }

    if (hit) {
      this.score += 10;
      this.streak += 1;
      this.answeredCurrent = true;
      this.study.recordQuizAttempt(true, this.streak);
      this.onRevealTarget(q);
      this.render(`✓ Correct! Found ${q.targetName} (+10 pts, Streak ${this.streak})`);
    } else {
      const nearestLabel = candidates[0]?.label || "open terrain";
      this.streak = 0;
      this.study.recordQuizAttempt(false, 0);
      this.render(`Missed — you tapped ${nearestLabel}. Try again or tap Reveal!`);
    }
    return true;
  }

  private nextQuestion(): void {
    this.qIdx = (this.qIdx + 1) % this.questions.length;
    this.hintShown = false;
    this.answeredCurrent = false;
    this.render("Labels hidden — tap directly on its course or site.");
  }

  private render(statusMsg: string): void {
    const q = this.questions[this.qIdx % this.questions.length];
    if (!q) return;
    this.barEl.innerHTML = `
      <div class="qz-card">
        <div class="qz-top">
          <span class="qz-badge">${ICONS.target} Map Pinpoint Quiz</span>
          <span class="qz-score">Score: <strong>${this.score}</strong> · Streak: <strong>${
      this.streak
    }</strong></span>
          <button type="button" class="qz-exit" data-qz-exit aria-label="Exit Quiz">Exit ×</button>
        </div>
        <div class="qz-prompt">${esc(q.prompt)}</div>
        ${this.hintShown ? `<div class="qz-hint">${ICONS.bulb} <span>${esc(q.hint)}</span></div>` : ""}
        <div class="qz-feedback">${esc(statusMsg)}</div>
        <div class="qz-actions">
          <button type="button" class="qz-btn" data-qz-hint>Hint</button>
          <button type="button" class="qz-btn" data-qz-reveal>Reveal</button>
          <button type="button" class="qz-btn qz-btn-primary" data-qz-next>Next →</button>
        </div>
      </div>
    `;

    this.barEl.querySelector("[data-qz-exit]")?.addEventListener("click", () => this.stop(true));
    this.barEl.querySelector("[data-qz-hint]")?.addEventListener("click", () => {
      this.hintShown = true;
      this.render(statusMsg);
    });
    this.barEl.querySelector("[data-qz-reveal]")?.addEventListener("click", () => {
      this.answeredCurrent = true;
      this.streak = 0;
      this.onRevealTarget(q);
      this.render(`Highlighted ${q.targetName} on the map.`);
    });
    this.barEl.querySelector("[data-qz-next]")?.addEventListener("click", () => {
      this.nextQuestion();
    });
  }
}
