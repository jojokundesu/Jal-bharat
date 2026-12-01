import { HistoryNav } from "./HistoryNav";

export type SheetDetent = "closed" | "peek" | "half" | "full";

const DETENT_PCT: Record<SheetDetent, number> = {
  closed: 108,
  peek: 76,
  half: 38,
  full: 8,
};

export class BottomSheet {
  private sheetEl: HTMLElement;
  private handleEl: HTMLElement;
  private cycleBtn: HTMLButtonElement;
  private scrollEl: HTMLElement;
  private historyNav: HistoryNav;
  private onUserDismiss?: () => void;
  private detent: SheetDetent = "closed";

  private dragging = false;
  private pointerId: number | null = null;
  private startY = 0;
  private startTime = 0;
  private startPct = 108;
  private dragMoved = false;

  constructor(opts: {
    sheetEl: HTMLElement;
    handleEl: HTMLElement;
    cycleBtn: HTMLButtonElement;
    scrollEl: HTMLElement;
    historyNav: HistoryNav;
    onUserDismiss?: () => void;
  }) {
    this.sheetEl = opts.sheetEl;
    this.handleEl = opts.handleEl;
    this.cycleBtn = opts.cycleBtn;
    this.scrollEl = opts.scrollEl;
    this.historyNav = opts.historyNav;
    this.onUserDismiss = opts.onUserDismiss;

    this.bindHandleDrag();
    this.cycleBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.cycleDetent();
    });
    this.applyDetent("closed", false);
  }

  getDetent(): SheetDetent {
    return this.detent;
  }

  setDetent(next: SheetDetent, fromBack = false): void {
    this.applyDetent(next, fromBack);
  }

  cycleDetent(): void {
    if (this.detent === "peek") this.applyDetent("half", false);
    else if (this.detent === "half") this.applyDetent("full", false);
    else if (this.detent === "full") this.applyDetent("peek", false);
  }

  private applyDetent(next: SheetDetent, fromBack: boolean): void {
    this.detent = next;
    this.sheetEl.dataset.detent = next;
    this.sheetEl.setAttribute("aria-hidden", String(next === "closed"));
    const pct = DETENT_PCT[next];
    this.sheetEl.style.transition =
      "transform 240ms cubic-bezier(0.22, 1, 0.36, 1), visibility 0s linear " +
      (next === "closed" ? "220ms" : "0s");
    this.sheetEl.style.transform = `translateY(${pct}%)`;

    if (next === "peek") {
      this.cycleBtn.textContent = "Read ↑";
    } else if (next === "half") {
      this.cycleBtn.textContent = "Full ↑";
    } else if (next === "full") {
      this.cycleBtn.textContent = "Peek ↓";
    }

    if (next === "half" || next === "full") {
      this.historyNav.pushLayer("sheetExpand", () => {
        this.applyDetent("peek", true);
      });
    } else if (!fromBack) {
      this.historyNav.removeLayer("sheetExpand");
    }

    if (next === "closed") {
      this.scrollEl.scrollTop = 0;
    }
  }

  private bindHandleDrag(): void {
    const onDown = (e: PointerEvent) => {
      if (this.detent === "closed") return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("button, a, input, select, textarea, .sheet-ctrl-btns")) {
        return;
      }
      this.dragging = true;
      this.pointerId = e.pointerId;
      this.dragMoved = false;
      this.startY = e.clientY;
      this.startTime = performance.now();
      this.startPct = DETENT_PCT[this.detent];
      this.sheetEl.style.transition = "none";
      try {
        this.handleEl.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic pointer events in JSDOM
      }
    };

    const onMove = (e: PointerEvent) => {
      if (!this.dragging || (this.pointerId !== null && e.pointerId !== this.pointerId)) return;
      const dy = e.clientY - this.startY;
      if (Math.abs(dy) > 6) this.dragMoved = true;
      const vh = Math.max(320, window.innerHeight || 800);
      const deltaPct = (dy / vh) * 100;
      const curPct = Math.max(6, Math.min(104, this.startPct + deltaPct));
      this.sheetEl.style.transform = `translateY(${curPct}%)`;
    };

    const finishDrag = (e: PointerEvent, cancelled: boolean) => {
      if (!this.dragging || (this.pointerId !== null && e.pointerId !== this.pointerId)) return;
      this.dragging = false;
      this.pointerId = null;
      try {
        this.handleEl.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }

      if (cancelled) {
        this.applyDetent(this.detent, false);
        return;
      }

      const dy = e.clientY - this.startY;
      const elapsed = Math.max(1, performance.now() - this.startTime);

      if (!this.dragMoved) {
        this.cycleDetent();
        return;
      }

      // Fast flick gesture support
      if (Math.abs(dy) >= 44 && elapsed < 260) {
        if (dy < 0) {
          // Flick up
          const next: SheetDetent =
            this.detent === "peek" ? "half" : "full";
          this.applyDetent(next, false);
          return;
        } else {
          // Flick down
          if (this.detent === "full") {
            this.applyDetent("half", false);
            return;
          }
          if (this.detent === "half") {
            this.applyDetent("peek", false);
            return;
          }
          if (this.detent === "peek" && dy >= 64) {
            this.applyDetent("closed", false);
            this.onUserDismiss?.();
            return;
          }
        }
      }

      const vh = Math.max(320, window.innerHeight || 800);
      const curPct = this.startPct + (dy / vh) * 100;

      if (curPct > 90) {
        this.applyDetent("closed", false);
        this.onUserDismiss?.();
      } else if (curPct < 23) {
        this.applyDetent("full", false);
      } else if (curPct < 58) {
        this.applyDetent("half", false);
      } else {
        this.applyDetent("peek", false);
      }
    };

    this.handleEl.addEventListener("pointerdown", onDown);
    this.handleEl.addEventListener("pointermove", onMove);
    this.handleEl.addEventListener("pointerup", (e) => finishDrag(e, false));
    this.handleEl.addEventListener("pointercancel", (e) => finishDrag(e, true));
  }
}
