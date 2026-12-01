import { HitCandidate } from "../types";
import { CanvasMap } from "./CanvasMap";

export interface InputCallbacks {
  onDisambiguate?: (sx: number, sy: number, candidates: HitCandidate[]) => void;
  onDismissPopup?: () => void;
  /** Return true if tap was consumed (e.g. by QuizArena). */
  onTapIntercept?: (sx: number, sy: number, candidates: HitCandidate[]) => boolean;
}

interface ActivePointer {
  id: number;
  x: number;
  y: number;
  startX: number;
  startY: number;
}

export class InputController {
  private el: HTMLElement;
  private map: CanvasMap;
  private callbacks: InputCallbacks;
  private pointers = new Map<number, ActivePointer>();
  private lastPinchDist = 0;
  private lastPinchMid: [number, number] = [0, 0];
  private dragged = false;
  private wasMultiTouch = false;
  private lastTapTime = 0;
  private lastTapX = 0;
  private lastTapY = 0;

  private boundDown: (e: PointerEvent) => void;
  private boundMove: (e: PointerEvent) => void;
  private boundUp: (e: PointerEvent) => void;
  private boundCancel: (e: PointerEvent) => void;
  private boundWheel: (e: WheelEvent) => void;

  constructor(el: HTMLElement, map: CanvasMap, callbacks: InputCallbacks = {}) {
    this.el = el;
    this.map = map;
    this.callbacks = callbacks;

    this.boundDown = (e) => this.onPointerDown(e);
    this.boundMove = (e) => this.onPointerMove(e);
    this.boundUp = (e) => this.onPointerUp(e);
    this.boundCancel = (e) => this.onPointerCancel(e);
    this.boundWheel = (e) => this.onWheel(e);

    this.el.addEventListener("pointerdown", this.boundDown);
    this.el.addEventListener("pointermove", this.boundMove);
    this.el.addEventListener("pointerup", this.boundUp);
    this.el.addEventListener("pointercancel", this.boundCancel);
    this.el.addEventListener("wheel", this.boundWheel, { passive: false });
  }

  private localCoords(clientX: number, clientY: number): [number, number] {
    const rect = this.el.getBoundingClientRect();
    return [clientX - rect.left, clientY - rect.top];
  }

  private onPointerDown(e: PointerEvent): void {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    try {
      this.el.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic events in tests may not register an active pointerId
    }
    const [x, y] = this.localCoords(e.clientX, e.clientY);
    this.pointers.set(e.pointerId, { id: e.pointerId, x, y, startX: x, startY: y });

    if (this.pointers.size === 1) {
      this.dragged = false;
      this.wasMultiTouch = false;
    } else if (this.pointers.size >= 2) {
      this.dragged = true;
      this.wasMultiTouch = true;
      this.map.setInteracting(true);
      this.callbacks.onDismissPopup?.();
      const [p1, p2] = [...this.pointers.values()];
      this.lastPinchDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      this.lastPinchMid = [(p1.x + p2.x) * 0.5, (p1.y + p2.y) * 0.5];
    }
  }

  private onPointerMove(e: PointerEvent): void {
    const ptr = this.pointers.get(e.pointerId);
    if (!ptr) return;
    const [nx, ny] = this.localCoords(e.clientX, e.clientY);

    if (this.pointers.size === 1 && !this.wasMultiTouch) {
      const dx = nx - ptr.x;
      const dy = ny - ptr.y;
      if (Math.hypot(nx - ptr.startX, ny - ptr.startY) > 6) {
        if (!this.dragged) {
          this.dragged = true;
          this.map.setInteracting(true);
          this.callbacks.onDismissPopup?.();
        }
      }
      if (this.dragged && (dx !== 0 || dy !== 0)) {
        this.map.panBy(dx, dy);
      }
      ptr.x = nx;
      ptr.y = ny;
    } else if (this.pointers.size >= 2) {
      ptr.x = nx;
      ptr.y = ny;
      const [p1, p2] = [...this.pointers.values()];
      const dist = Math.max(8, Math.hypot(p2.x - p1.x, p2.y - p1.y));
      const mid: [number, number] = [(p1.x + p2.x) * 0.5, (p1.y + p2.y) * 0.5];

      const panDx = mid[0] - this.lastPinchMid[0];
      const panDy = mid[1] - this.lastPinchMid[1];
      if (panDx !== 0 || panDy !== 0) {
        this.map.panBy(panDx, panDy);
      }
      if (this.lastPinchDist > 8) {
        const factor = dist / this.lastPinchDist;
        if (Math.abs(factor - 1) > 0.002) {
          this.map.zoomAt(factor, mid[0], mid[1]);
        }
      }
      this.lastPinchDist = dist;
      this.lastPinchMid = mid;
    } else {
      // Single remaining finger after pinch: keep baseline synced without jumping
      ptr.x = nx;
      ptr.y = ny;
    }
  }

  private releaseCapture(pointerId: number): void {
    try {
      if (this.el.hasPointerCapture(pointerId)) {
        this.el.releasePointerCapture(pointerId);
      }
    } catch {
      // Ignore
    }
  }

  private syncRemainingFingerBaseline(): void {
    if (this.pointers.size === 1) {
      const rem = [...this.pointers.values()][0];
      rem.startX = rem.x;
      rem.startY = rem.y;
    } else if (this.pointers.size === 0) {
      this.lastPinchDist = 0;
      this.map.setInteracting(false);
    }
  }

  private onPointerCancel(e: PointerEvent): void {
    this.pointers.delete(e.pointerId);
    this.releaseCapture(e.pointerId);
    this.syncRemainingFingerBaseline();
  }

  private onPointerUp(e: PointerEvent): void {
    const ptr = this.pointers.get(e.pointerId);
    this.pointers.delete(e.pointerId);
    this.releaseCapture(e.pointerId);

    if (this.pointers.size > 0) {
      this.syncRemainingFingerBaseline();
      return;
    }

    this.map.setInteracting(false);
    const shouldTap = Boolean(ptr) && !this.dragged && !this.wasMultiTouch;
    this.wasMultiTouch = false;
    this.lastPinchDist = 0;

    if (!ptr || !shouldTap) return;

    const now = performance.now();
    const isDoubleTap =
      now - this.lastTapTime < 280 &&
      Math.hypot(ptr.x - this.lastTapX, ptr.y - this.lastTapY) < 26;

    if (isDoubleTap) {
      this.lastTapTime = 0;
      this.callbacks.onDismissPopup?.();
      this.map.zoomAt(1.85, ptr.x, ptr.y);
      return;
    }

    this.lastTapTime = now;
    this.lastTapX = ptr.x;
    this.lastTapY = ptr.y;
    this.handleTap(ptr.x, ptr.y);
  }

  private handleTap(sx: number, sy: number): void {
    this.callbacks.onDismissPopup?.();
    const { zoomCluster, candidates } = this.map.hitTest(sx, sy, 20);

    if (zoomCluster) {
      this.map.flyToBounds(zoomCluster.bbox, 54, 0.06);
      return;
    }

    if (this.callbacks.onTapIntercept?.(sx, sy, candidates)) {
      return;
    }

    if (candidates.length === 0) {
      this.map.selectTarget(null);
      return;
    }

    if (candidates.length === 1) {
      const only = candidates[0];
      this.map.selectTarget(only.target);
      if (only.target.kind === "river" && this.map.getCamera().scale < 18) {
        this.map.flyToBounds(only.target.river.bbox, 44, 0.1);
      }
      return;
    }

    // At India/regional overview scales (< 24 px/deg), if a primary trunk river (>= 400 km)
    // or pinpoint POI/Ramsar clearly dominates secondary hits, select it directly on first tap.
    const scale = this.map.getCamera().scale;
    const first = candidates[0];
    const second = candidates[1];
    if (scale < 24 && first && second) {
      if (first.target.kind !== "river" && first.distPx <= 8) {
        this.map.selectTarget(first.target);
        return;
      }
      if (first.target.kind === "river") {
        const len1 = first.target.river.totalLengthKm;
        const len2 = second.target.kind === "river" ? second.target.river.totalLengthKm : 0;
        if (len1 >= 400 && (len2 === 0 || len1 >= len2 * 1.9) && first.distPx <= 16) {
          this.map.selectTarget(first.target);
          if (scale < 18) {
            this.map.flyToBounds(first.target.river.bbox, 44, 0.1);
          }
          return;
        }
      }
    }

    if (this.callbacks.onDisambiguate) {
      this.callbacks.onDisambiguate(sx, sy, candidates.slice(0, 6));
    } else {
      this.map.selectTarget(first.target);
    }
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    this.callbacks.onDismissPopup?.();
    const [sx, sy] = this.localCoords(e.clientX, e.clientY);
    const factor = Math.exp(-e.deltaY * 0.0018);
    this.map.zoomAt(factor, sx, sy);
  }

  destroy(): void {
    this.el.removeEventListener("pointerdown", this.boundDown);
    this.el.removeEventListener("pointermove", this.boundMove);
    this.el.removeEventListener("pointerup", this.boundUp);
    this.el.removeEventListener("pointercancel", this.boundCancel);
    this.el.removeEventListener("wheel", this.boundWheel);
  }
}
