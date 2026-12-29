import { GestureSnapshot, Lane, PunchSide } from '../types';

export interface InputCallbacks {
  onLaneTarget: (lane: Lane, source: 'keyboard' | 'camera') => void;
  onJumpRequest: () => void;
  onPunch: (side: PunchSide) => void;
  onRecalibrate: () => void;
  onTogglePause: () => void;
  onToggleDebug: () => void;
  onSpeedStep: (delta: number) => void;
}

export class InputManager {
  private readonly callbacks: InputCallbacks;
  private targetLane: Lane = 0;
  private keyDuckHeld = false;
  private cameraDuckHeld = false;
  private externalDuckHeld = false;
  private slideMinTimer = 0;
  private jumpBufferTimer = 0;
  private alternatePunchSide: PunchSide = 'right';
  private enabled = false;

  private readonly onKeyDownBound: (e: KeyboardEvent) => void;
  private readonly onKeyUpBound: (e: KeyboardEvent) => void;
  private readonly onMouseDownBound: (e: MouseEvent) => void;

  constructor(callbacks: InputCallbacks) {
    this.callbacks = callbacks;
    this.onKeyDownBound = this.handleKeyDown.bind(this);
    this.onKeyUpBound = this.handleKeyUp.bind(this);
    this.onMouseDownBound = this.handleMouseDown.bind(this);
  }

  attach(): void {
    window.addEventListener('keydown', this.onKeyDownBound);
    window.addEventListener('keyup', this.onKeyUpBound);
    window.addEventListener('mousedown', this.onMouseDownBound);
  }

  detach(): void {
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('mousedown', this.onMouseDownBound);
  }

  setGameplayEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.keyDuckHeld = false;
      this.cameraDuckHeld = false;
      this.externalDuckHeld = false;
      this.slideMinTimer = 0;
      this.jumpBufferTimer = 0;
    }
  }

  setExternalDuckHeld(held: boolean): void {
    this.externalDuckHeld = held;
  }

  reset(): void {
    this.targetLane = 0;
    this.keyDuckHeld = false;
    this.cameraDuckHeld = false;
    this.externalDuckHeld = false;
    this.slideMinTimer = 0;
    this.jumpBufferTimer = 0;
  }

  tick(dt: number): void {
    if (this.slideMinTimer > 0) this.slideMinTimer = Math.max(0, this.slideMinTimer - dt);
    if (this.jumpBufferTimer > 0) this.jumpBufferTimer = Math.max(0, this.jumpBufferTimer - dt);
  }

  isDucking(): boolean {
    return this.keyDuckHeld || this.cameraDuckHeld || this.externalDuckHeld || this.slideMinTimer > 0;
  }

  hasBufferedJump(): boolean {
    return this.jumpBufferTimer > 0;
  }

  consumeJumpBuffer(): void {
    this.jumpBufferTimer = 0;
  }

  applyGestureSnapshot(
    snapshot: GestureSnapshot,
    allowLaneControl: boolean,
    options?: { suppressLeftPunch?: boolean; suppressRightPunch?: boolean },
  ): void {
    if (!this.enabled || !snapshot.hasPose) return;

    this.cameraDuckHeld = snapshot.isDucking;
    if (allowLaneControl && snapshot.lane !== this.targetLane) {
      this.targetLane = snapshot.lane;
      this.callbacks.onLaneTarget(snapshot.lane, 'camera');
    }

    for (const ev of snapshot.events) {
      switch (ev.type) {
        case 'JUMP':
          this.jumpBufferTimer = 0.28;
          this.callbacks.onJumpRequest();
          break;
        case 'PUNCH_LEFT':
          if (!options?.suppressLeftPunch) {
            this.callbacks.onPunch('left');
          }
          break;
        case 'PUNCH_RIGHT':
          if (!options?.suppressRightPunch) {
            this.callbacks.onPunch('right');
          }
          break;
        case 'PAUSE_GESTURE':
          this.callbacks.onTogglePause();
          break;
        default:
          break;
      }
    }
  }

  private shiftLane(delta: -1 | 1): void {
    const next = Math.max(-1, Math.min(1, this.targetLane + delta)) as Lane;
    if (next !== this.targetLane) {
      this.targetLane = next;
      this.callbacks.onLaneTarget(next, 'keyboard');
    }
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (e.code === 'KeyP' || e.code === 'Escape') {
      this.callbacks.onTogglePause();
      return;
    }
    if (e.code === 'KeyC') {
      this.callbacks.onRecalibrate();
      return;
    }
    if (e.code === 'KeyG' || e.code === 'F2') {
      e.preventDefault();
      this.callbacks.onToggleDebug();
      return;
    }
    if (e.code === 'BracketLeft') {
      this.callbacks.onSpeedStep(-0.15);
      return;
    }
    if (e.code === 'BracketRight') {
      this.callbacks.onSpeedStep(0.15);
      return;
    }

    if (!this.enabled) return;

    if (
      e.code === 'ArrowLeft' ||
      e.code === 'ArrowRight' ||
      e.code === 'ArrowUp' ||
      e.code === 'ArrowDown' ||
      e.code === 'Space'
    ) {
      e.preventDefault();
    }

    if (e.repeat) return;

    switch (e.code) {
      case 'ArrowLeft':
      case 'KeyA':
        this.shiftLane(-1);
        break;
      case 'ArrowRight':
      case 'KeyD':
        this.shiftLane(1);
        break;
      case 'ArrowUp':
      case 'KeyW':
      case 'Space':
        this.jumpBufferTimer = 0.28;
        this.slideMinTimer = 0;
        this.callbacks.onJumpRequest();
        break;
      case 'ArrowDown':
      case 'KeyS':
        this.keyDuckHeld = true;
        this.slideMinTimer = 0.65;
        break;
      case 'KeyJ':
        this.callbacks.onPunch('left');
        break;
      case 'KeyK':
        this.callbacks.onPunch('right');
        break;
      case 'KeyF':
        this.alternatePunchSide = this.alternatePunchSide === 'left' ? 'right' : 'left';
        this.callbacks.onPunch(this.alternatePunchSide);
        break;
      default:
        break;
    }
  }

  private handleKeyUp(e: KeyboardEvent): void {
    if (e.code === 'ArrowDown' || e.code === 'KeyS') {
      this.keyDuckHeld = false;
    }
  }

  private handleMouseDown(e: MouseEvent): void {
    if (!this.enabled) return;
    // Ignore clicks on HUD buttons / overlays
    const target = e.target as HTMLElement | null;
    if (target && target.closest('button, .overlay-card, .cam-pip, .hud-top')) {
      return;
    }
    if (e.button === 0) {
      this.alternatePunchSide = this.alternatePunchSide === 'left' ? 'right' : 'left';
      this.callbacks.onPunch(this.alternatePunchSide);
    } else if (e.button === 2) {
      this.callbacks.onPunch('right');
    }
  }
}
