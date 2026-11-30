import { HistoryNav } from "./HistoryNav";

export type SheetDetent = "closed" | "peek" | "half" | "full";

export class BottomSheet {
  private el: HTMLElement;
  private handleEl: HTMLElement;
  private cycleBtn: HTMLButtonElement;
  private scrollEl: HTMLElement;
  private historyNav: HistoryNav;

  private detent: SheetDetent = "closed";
  private onDetentChange?: (d: SheetDetent) => void;

  private dragging = false;
  private dragStartY = 0;
  private startTranslatePx = 0;
  private lastTranslatePx = 0;
  private dragMoved = false;

  constructor(opts: {
    sheetEl: HTMLElement;
    handleEl: HTMLElement;
    cycleBtn: HTMLButtonElement;
    scrollEl: HTMLElement;
    historyNav: HistoryNav;
    onDetentChange?: (d: SheetDetent) => void;
  }) {
    this.el = opts.sheetEl;
    this.handleEl = opts.handleEl;
    this.cycleBtn = opts.cycleBtn;
    this.scrollEl = opts.scrollEl;
    this.historyNav = opts.historyNav;
    this.onDetentChange = opts.onDetentChange;

    this.cycleBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.cycleDetent();
    });

    this.bindHandleDrag();
    this.applyDetent("closed", false);
  }

  getDetent(): SheetDetent {
    return this.detent;
  }

  setDetent(next: SheetDetent, fromBack = false): void {
    this.applyDetent(next, !fromBack);
  }

  cycleDetent(): void {
    if (this.detent === "peek" || this.detent === "closed") {
      this.setDetent("half");
    } else if (this.detent === "half") {
      this.setDetent("full");
    } else {
      this.setDetent("peek");
    }
  }

  private getHeightPx(): number {
    return this.el.offsetHeight || window.innerHeight || 800;
  }

  private getTargetTranslatePx(detent: SheetDetent): number {
    const h = this.getHeightPx();
    switch (detent) {
      case "closed":
        return h + 24;
      case "peek":
        return Math.max(120, h - 112);
      case "half":
        return Math.round(h * 0.46);
      case "full":
        return 58;
    }
  }

  private applyDetent(next: SheetDetent, updateHistory: boolean): void {
    this.detent = next;
    this.el.dataset.detent = next;
    this.el.style.transition = "";

    if (next === "closed") {
      this.el.style.transform = "translateY(108%)";
      this.el.setAttribute("aria-hidden", "true");
    } else if (next === "peek") {
      this.el.style.transform = "translateY(calc(100% - 112px))";
      this.el.setAttribute("aria-hidden", "false");
    } else if (next === "half") {
      this.el.style.transform = "translateY(46%)";
      this.el.setAttribute("aria-hidden", "false");
    } else {
      this.el.style.transform = "translateY(58px)";
      this.el.setAttribute("aria-hidden", "false");
    }

    if (next === "peek" || next === "closed") {
      this.cycleBtn.textContent = "Read ↑";
      this.cycleBtn.setAttribute("aria-label", "Expand dossier to half screen");
    } else if (next === "half") {
      this.cycleBtn.textContent = "Full ↑";
      this.cycleBtn.setAttribute("aria-label", "Expand dossier to full screen");
    } else {
      this.cycleBtn.textContent = "Map ↓";
      this.cycleBtn.setAttribute("aria-label", "Collapse dossier to map peek");
    }

    if (next === "half" || next === "full") {
      this.historyNav.pushLayer("sheetExpanded", () => {
        this.applyDetent("peek", false);
      });
    } else if (updateHistory) {
      this.historyNav.removeLayer("sheetExpanded");
    }

    if (next === "peek") {
      this.scrollEl.scrollTop = 0;
    }

    this.onDetentChange?.(next);
  }

  private bindHandleDrag(): void {
    const onDown = (e: PointerEvent) => {
      if (this.detent === "closed") return;
      this.dragging = true;
      this.dragMoved = false;
      this.dragStartY = e.clientY;
      this.startTranslatePx = this.getTargetTranslatePx(this.detent);
      this.lastTranslatePx = this.startTranslatePx;
      this.el.style.transition = "none";
      try {
        this.handleEl.setPointerCapture(e.pointerId);
      } catch {
        // ignore in synthetic environments
      }
    };

    const onMove = (e: PointerEvent) => {
      if (!this.dragging) return;
      const dy = e.clientY - this.dragStartY;
      if (Math.abs(dy) > 4) this.dragMoved = true;
      const h = this.getHeightPx();
      const clamped = Math.max(58, Math.min(h - 90, this.startTranslatePx + dy));
      this.lastTranslatePx = clamped;
      this.el.style.transform = `translateY(${Math.round(clamped)}px)`;
    };

    const onUp = (e: PointerEvent) => {
      if (!this.dragging) return;
      this.dragging = false;
      try {
        this.handleEl.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      this.el.style.transition = "";

      if (!this.dragMoved) {
        this.cycleDetent();
        return;
      }

      const candidates: SheetDetent[] = ["full", "half", "peek"];
      let best: SheetDetent = "peek";
      let bestDist = Infinity;
      for (const d of candidates) {
        const dist = Math.abs(this.lastTranslatePx - this.getTargetTranslatePx(d));
        if (dist < bestDist) {
          bestDist = dist;
          best = d;
        }
      }
      this.setDetent(best);
    };

    this.handleEl.addEventListener("pointerdown", onDown);
    this.handleEl.addEventListener("pointermove", onMove);
    this.handleEl.addEventListener("pointerup", onUp);
    this.handleEl.addEventListener("pointercancel", onUp);
  }
}
