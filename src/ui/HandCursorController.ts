import { HandPointerState } from '../types';

const DWELL_DURATION_MS = 1000;
const CLICK_COOLDOWN_MS = 750;
const RING_CIRCUMFERENCE = 2 * Math.PI * 22;

/**
 * Hands-free virtual Air Hand Cursor allowing players standing/sitting away from
 * the keyboard to hover & dwell-click any visible arcade button (Menu, Calibration,
 * Pause, Game Over) just by pointing a raised hand!
 */
export class HandCursorController {
  private readonly cursorEl: HTMLElement;
  private readonly ringEl: SVGCircleElement;
  private readonly onClickSound: () => void;

  private enabled = false;
  private hoveredBtn: HTMLButtonElement | null = null;
  private dwellMs = 0;
  private cooldownUntilMs = 0;
  private lastTickMs = 0;

  constructor(cursorEl: HTMLElement, ringEl: SVGCircleElement, onClickSound: () => void) {
    this.cursorEl = cursorEl;
    this.ringEl = ringEl;
    this.onClickSound = onClickSound;
    this.ringEl.style.strokeDasharray = String(RING_CIRCUMFERENCE);
    this.ringEl.style.strokeDashoffset = String(RING_CIRCUMFERENCE);
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.hide();
    }
  }

  hide(): void {
    this.cursorEl.classList.add('hidden');
    this.clearHover();
    this.dwellMs = 0;
  }

  update(pointer: HandPointerState, nowMs: number): void {
    if (!this.enabled || !pointer.active) {
      this.hide();
      this.lastTickMs = nowMs;
      return;
    }

    const dtMs = this.lastTickMs > 0 ? Math.min(120, Math.max(0, nowMs - this.lastTickMs)) : 33;
    this.lastTickMs = nowMs;

    const px = Math.round(pointer.x * window.innerWidth);
    const py = Math.round(pointer.y * window.innerHeight);

    this.cursorEl.classList.remove('hidden');
    this.cursorEl.style.transform = `translate(${px}px, ${py}px)`;

    // Find topmost interactive button under the virtual cursor
    const stack = document.elementsFromPoint(px, py);
    let targetBtn: HTMLButtonElement | null = null;
    for (const el of stack) {
      if (el instanceof HTMLButtonElement && !el.disabled) {
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          targetBtn = el;
          break;
        }
      }
      const closest = el.closest?.('button:not(:disabled)') as HTMLButtonElement | null;
      if (closest) {
        const rect = closest.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          targetBtn = closest;
          break;
        }
      }
    }

    if (nowMs < this.cooldownUntilMs) {
      this.clearHover();
      this.dwellMs = 0;
      this.setRingProgress(0);
      return;
    }

    if (!targetBtn) {
      this.clearHover();
      this.dwellMs = Math.max(0, this.dwellMs - dtMs * 2);
      this.setRingProgress(this.dwellMs / DWELL_DURATION_MS);
      return;
    }

    if (targetBtn !== this.hoveredBtn) {
      this.clearHover();
      this.hoveredBtn = targetBtn;
      this.hoveredBtn.classList.add('is-hand-hover');
      this.dwellMs = 0;
    }

    this.dwellMs = Math.min(DWELL_DURATION_MS, this.dwellMs + dtMs);
    this.setRingProgress(this.dwellMs / DWELL_DURATION_MS);

    if (this.dwellMs >= DWELL_DURATION_MS) {
      const btn = this.hoveredBtn;
      this.clearHover();
      this.dwellMs = 0;
      this.cooldownUntilMs = nowMs + CLICK_COOLDOWN_MS;
      this.setRingProgress(0);
      this.cursorEl.classList.add('is-clicked');
      window.setTimeout(() => this.cursorEl.classList.remove('is-clicked'), 240);
      this.onClickSound();
      btn.click();
    }
  }

  private clearHover(): void {
    if (this.hoveredBtn) {
      this.hoveredBtn.classList.remove('is-hand-hover');
      this.hoveredBtn = null;
    }
  }

  private setRingProgress(progress: number): void {
    const p = Math.max(0, Math.min(1, progress));
    this.ringEl.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - p));
  }
}
