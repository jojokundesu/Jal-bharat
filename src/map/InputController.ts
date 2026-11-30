import { CanvasMap } from "./CanvasMap";
import { HitCandidate } from "../types";

export interface InputControllerCallbacks {
  onDisambiguate?: (sx: number, sy: number, candidates: HitCandidate[]) => void;
  onDismissPopup?: () => void;
  onTapIntercept?: (sx: number, sy: number, candidates: HitCandidate[]) => boolean;
}

interface ActivePointer {
  x: number;
  y: number;
}

export class InputController {
  private el: HTMLElement;
  private map: CanvasMap;
  private callbacks: InputControllerCallbacks;

  private pointers = new Map<number, ActivePointer>();
  private dragStart: { x: number; y: number; time: number } | null = null;
  private dragged = false;

  private lastPanSample: { x: number; y: number; time: number } | null = null;
  private velX = 0;
  private velY = 0;
  private inertiaRaf: number | null = null;

  private lastPinchDist = 0;
  private lastPinchMid: { x: number; y: number } | null = null;
  private lastTap: { x: number; y: number; time: number } | null = null;

  constructor(el: HTMLElement, map: CanvasMap, callbacks: InputControllerCallbacks = {}) {
    this.el = el;
    this.map = map;
    this.callbacks = callbacks;

    this.el.style.touchAction = "none";
    this.el.addEventListener("pointerdown", this.onPointerDown);
    this.el.addEventListener("pointermove", this.onPointerMove);
    this.el.addEventListener("pointerup", this.onPointerUp);
    this.el.addEventListener("pointercancel", this.onPointerUp);
    this.el.addEventListener("wheel", this.onWheel, { passive: false });
  }

  destroy(): void {
    this.stopInertia();
    this.el.removeEventListener("pointerdown", this.onPointerDown);
    this.el.removeEventListener("pointermove", this.onPointerMove);
    this.el.removeEventListener("pointerup", this.onPointerUp);
    this.el.removeEventListener("pointercancel", this.onPointerUp);
    this.el.removeEventListener("wheel", this.onWheel);
  }

  private localXY(e: PointerEvent | WheelEvent): { x: number; y: number } {
    const rect = this.el.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  private stopInertia(): void {
    if (this.inertiaRaf !== null) {
      cancelAnimationFrame(this.inertiaRaf);
      this.inertiaRaf = null;
    }
    this.velX = 0;
    this.velY = 0;
  }

  private onPointerDown = (e: PointerEvent): void => {
    this.stopInertia();
    try {
      this.el.setPointerCapture(e.pointerId);
    } catch {
      // ignore if unsupported in synthetic tests
    }
    const pt = this.localXY(e);
    this.pointers.set(e.pointerId, pt);

    if (this.pointers.size === 1) {
      this.dragStart = { x: pt.x, y: pt.y, time: performance.now() };
      this.dragged = false;
      this.lastPanSample = { x: pt.x, y: pt.y, time: performance.now() };
      this.velX = 0;
      this.velY = 0;
    } else if (this.pointers.size === 2) {
      this.dragged = true;
      this.map.setInteracting(true);
      const [a, b] = [...this.pointers.values()];
      this.lastPinchDist = Math.hypot(b.x - a.x, b.y - a.y);
      this.lastPinchMid = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
    }
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.pointers.has(e.pointerId)) return;
    const pt = this.localXY(e);
    const prev = this.pointers.get(e.pointerId)!;
    this.pointers.set(e.pointerId, pt);

    if (this.pointers.size === 1) {
      const dx = pt.x - prev.x;
      const dy = pt.y - prev.y;
      if (this.dragStart && Math.hypot(pt.x - this.dragStart.x, pt.y - this.dragStart.y) > 6) {
        if (!this.dragged) {
          this.dragged = true;
          this.callbacks.onDismissPopup?.();
          this.map.setInteracting(true);
        }
      }
      if (this.dragged) {
        this.map.panBy(dx, dy);
        const now = performance.now();
        if (this.lastPanSample) {
          const dt = Math.max(8, now - this.lastPanSample.time);
          const vx = ((pt.x - this.lastPanSample.x) / dt) * 16;
          const vy = ((pt.y - this.lastPanSample.y) / dt) * 16;
          this.velX = this.velX * 0.45 + vx * 0.55;
          this.velY = this.velY * 0.45 + vy * 0.55;
        }
        this.lastPanSample = { x: pt.x, y: pt.y, time: now };
      }
    } else if (this.pointers.size >= 2) {
      const [a, b] = [...this.pointers.values()];
      const dist = Math.hypot(b.x - a.x, b.y - a.y);
      const mid = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
      if (this.lastPinchMid) {
        this.map.panBy(mid.x - this.lastPinchMid.x, mid.y - this.lastPinchMid.y);
      }
      if (this.lastPinchDist > 8 && dist > 8) {
        const ratio = dist / this.lastPinchDist;
        if (Math.abs(ratio - 1) > 0.002) {
          this.map.zoomAt(ratio, mid.x, mid.y);
        }
      }
      this.lastPinchDist = dist;
      this.lastPinchMid = mid;
    }
  };

  private onPointerUp = (e: PointerEvent): void => {
    const pt = this.localXY(e);
    this.pointers.delete(e.pointerId);

    if (this.pointers.size === 1) {
      const [rem] = [...this.pointers.values()];
      this.lastPanSample = { x: rem.x, y: rem.y, time: performance.now() };
      return;
    }

    if (this.pointers.size === 0) {
      if (this.dragged) {
        this.startInertia();
        this.dragStart = null;
        return;
      }

      this.map.setInteracting(false);
      const now = performance.now();
      if (
        this.lastTap &&
        now - this.lastTap.time < 280 &&
        Math.hypot(pt.x - this.lastTap.x, pt.y - this.lastTap.y) < 24
      ) {
        this.lastTap = null;
        this.callbacks.onDismissPopup?.();
        this.map.zoomAt(1.85, pt.x, pt.y);
        return;
      }

      this.lastTap = { x: pt.x, y: pt.y, time: now };
      this.handleTap(pt.x, pt.y);
    }
  };

  private startInertia(): void {
    const speed = Math.hypot(this.velX, this.velY);
    if (speed < 0.8) {
      this.map.setInteracting(false);
      return;
    }
    const tick = () => {
      this.velX *= 0.91;
      this.velY *= 0.91;
      if (Math.hypot(this.velX, this.velY) < 0.35) {
        this.inertiaRaf = null;
        this.map.setInteracting(false);
        return;
      }
      this.map.panBy(this.velX, this.velY);
      this.inertiaRaf = requestAnimationFrame(tick);
    };
    this.inertiaRaf = requestAnimationFrame(tick);
  }

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    this.callbacks.onDismissPopup?.();
    const pt = this.localXY(e);
    const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
    this.map.zoomAt(factor, pt.x, pt.y);
  };

  private handleTap(sx: number, sy: number): void {
    this.callbacks.onDismissPopup?.();
    const res = this.map.hitTest(sx, sy, 20);
    if (this.callbacks.onTapIntercept?.(sx, sy, res.candidates)) {
      return;
    }
    if (res.zoomCluster) {
      this.map.flyToBounds(res.zoomCluster.bbox, 52, 0.04);
      return;
    }
    if (res.candidates.length === 0) {
      this.map.selectTarget(null);
      return;
    }

    const bestDist = res.candidates[0].distPx;
    const nearHits = res.candidates.filter((c) => c.distPx - bestDist <= 8).slice(0, 5);
    if (nearHits.length >= 2) {
      this.callbacks.onDisambiguate?.(sx, sy, nearHits);
      return;
    }
    this.map.selectTarget(res.candidates[0].target);
  }
}
