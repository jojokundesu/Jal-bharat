import { Capacitor } from "@capacitor/core";
import { App as CapApp } from "@capacitor/app";

export interface HistoryLayer {
  id: string;
  onClose: () => void;
}

/**
 * Stack-based Android hardware Back button (`popstate` + Capacitor native `backButton`) controller.
 * Push order determines LIFO close priority:
 * e.g. Expanded Sheet -> Search -> Comparator -> Gloss Popup.
 */
export class HistoryNav {
  private stack: HistoryLayer[] = [];
  private boundOnPop: () => void;
  private capCleanup: (() => void) | null = null;

  constructor() {
    this.boundOnPop = () => {
      const top = this.stack.pop();
      if (top) {
        top.onClose();
      }
    };
    window.addEventListener("popstate", this.boundOnPop);

    if (Capacitor.isNativePlatform()) {
      void CapApp.addListener("backButton", () => {
        const top = this.stack.pop();
        if (top) {
          top.onClose();
        } else {
          void CapApp.minimizeApp();
        }
      }).then((handle) => {
        this.capCleanup = () => {
          void handle.remove();
        };
      });
    }
  }

  pushLayer(id: string, onClose: () => void): void {
    const existingIdx = this.stack.findIndex((l) => l.id === id);
    if (existingIdx >= 0) {
      this.stack[existingIdx].onClose = onClose;
      return;
    }
    this.stack.push({ id, onClose });
    try {
      window.history.pushState({ jalLayer: id, depth: this.stack.length }, "");
    } catch {
      // Ignore in restricted sandbox origins
    }
  }

  removeLayer(id: string): void {
    const idx = this.stack.findIndex((l) => l.id === id);
    if (idx < 0) return;
    this.stack.splice(idx, 1);
    try {
      const top = this.stack[this.stack.length - 1];
      window.history.replaceState(
        { jalLayer: top?.id ?? null, depth: this.stack.length },
        ""
      );
    } catch {
      // Ignore
    }
  }

  hasLayer(id: string): boolean {
    return this.stack.some((l) => l.id === id);
  }

  getDepth(): number {
    return this.stack.length;
  }

  destroy(): void {
    window.removeEventListener("popstate", this.boundOnPop);
    if (this.capCleanup) {
      this.capCleanup();
      this.capCleanup = null;
    }
    this.stack = [];
  }
}
