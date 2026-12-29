import {
  connectJoyCon,
  connectedJoyCons,
  CompleteJoyConDataPacket,
  GeneralController,
  JoyConLeft,
  JoyConRight,
} from 'joy-con-webhid';
import { ImuSample, JoyConStatus, Lane, PunchSide } from '../types';

type AnyJoyCon = JoyConLeft | JoyConRight | GeneralController;

interface DeviceRuntime {
  side: PunchSide;
  joyCon: AnyJoyCon;
  gravityX: number;
  gravityY: number;
  gravityZ: number;
  gravityInit: boolean;
  armed: boolean;
  lastPunchAt: number;
  prevPausePressed: boolean;
  prevJumpPressed: boolean;
  prevLaneDir: Lane;
  lastAccMag: number;
  rumbleTimeout: number | null;
}

export interface JoyConCallbacks {
  onStatusChange: (status: JoyConStatus) => void;
  onImuSample: (sample: ImuSample) => void;
  onBuiltinPunch: (side: PunchSide) => void;
  onPauseOrStartButton: () => void;
  onConfirmOrJumpButton: () => void;
  onDuckHold: (side: PunchSide, held: boolean) => void;
  onLaneButton: (lane: Lane) => void;
}

// Tuned for joy-con-webhid acceleration in Gs (1.0 = Earth gravity)
const PUNCH_TRIGGER_G = 1.65;
const PUNCH_REARM_G = 0.85;
const PUNCH_COOLDOWN_MS = 280;
const GRAVITY_EMA = 0.08;

export class JoyConManager {
  private readonly callbacks: JoyConCallbacks;
  private readonly devices = new Map<number, DeviceRuntime>();
  private statusText = 'Joy-Con nepřipojen';
  private pollTimer: number | null = null;

  constructor(callbacks: JoyConCallbacks) {
    this.callbacks = callbacks;
    if (this.isSupported()) {
      const hid = (navigator as unknown as { hid?: EventTarget }).hid;
      hid?.addEventListener('disconnect', () => {
        this.syncConnectedDevices();
      });
    } else {
      this.statusText = 'WebHID vyžaduje Chrome / Edge';
    }
  }

  isSupported(): boolean {
    return typeof navigator !== 'undefined' && 'hid' in navigator;
  }

  getStatus(): JoyConStatus {
    let leftConnected = false;
    let rightConnected = false;
    let leftAccMag = 0;
    let rightAccMag = 0;

    for (const rt of this.devices.values()) {
      if (rt.side === 'left') {
        leftConnected = true;
        leftAccMag = rt.lastAccMag;
      } else {
        rightConnected = true;
        rightAccMag = rt.lastAccMag;
      }
    }

    return {
      supported: this.isSupported(),
      leftConnected,
      rightConnected,
      statusText: this.statusText,
      leftAccMag,
      rightAccMag,
    };
  }

  hasAnyConnected(): boolean {
    return this.devices.size > 0;
  }

  async connect(): Promise<boolean> {
    if (!this.isSupported()) {
      this.statusText = 'WebHID vyžaduje Chrome / Edge (macOS/Win)';
      this.emitStatus();
      return false;
    }

    try {
      this.statusText = 'Vyber Joy-Con v okně prohlížeče…';
      this.emitStatus();
      await connectJoyCon();
      await this.syncConnectedDevices();
      this.ensurePollLoop();
      return this.devices.size > 0;
    } catch (err) {
      console.warn('[JoyConManager] connect error:', err);
      this.statusText = 'Připojení Joy-Conu zrušeno';
      this.emitStatus();
      return false;
    }
  }

  private ensurePollLoop(): void {
    if (this.pollTimer !== null) return;
    this.pollTimer = window.setInterval(() => {
      void this.syncConnectedDevices();
    }, 2500);
  }

  private async syncConnectedDevices(): Promise<void> {
    // Drop disconnected devices
    for (const [id, rt] of this.devices.entries()) {
      if (!connectedJoyCons.has(id) || !rt.joyCon.device.opened) {
        if (!connectedJoyCons.has(id)) {
          this.devices.delete(id);
        }
      }
    }

    for (const [id, joyCon] of connectedJoyCons.entries()) {
      if (joyCon.eventListenerAttached && this.devices.has(id)) {
        continue;
      }

      const side: PunchSide =
        joyCon instanceof JoyConLeft || joyCon.device.productId === 0x2006
          ? 'left'
          : 'right';

      try {
        if (!joyCon.device.opened) {
          await joyCon.open();
        }
        await joyCon.enableStandardFullMode();
        await joyCon.enableIMUMode();
        await joyCon.enableVibration();
      } catch (err) {
        console.warn('[JoyConManager] Failed to init Joy-Con:', err);
        continue;
      }

      const rt: DeviceRuntime = {
        side,
        joyCon,
        gravityX: 0,
        gravityY: 0,
        gravityZ: 0,
        gravityInit: false,
        armed: true,
        lastPunchAt: -10_000,
        prevPausePressed: false,
        prevJumpPressed: false,
        prevLaneDir: 0,
        lastAccMag: 0,
        rumbleTimeout: null,
      };
      this.devices.set(id, rt);

      joyCon.addEventListener('hidinput', (evt: Event) => {
        const detail = (evt as CustomEvent<Partial<CompleteJoyConDataPacket>>).detail;
        this.handlePacket(rt, detail);
      });
      joyCon.eventListenerAttached = true;

      // Crisp pairing rumble pulse
      void this.pulseRumble(rt, 280, 560, 0.35, 95);
    }

    this.refreshStatusText();
    this.emitStatus();
  }

  private handlePacket(rt: DeviceRuntime, detail: Partial<CompleteJoyConDataPacket>): void {
    const nowMs = performance.now();

    // 1. IMU linear acceleration (high-pass gravity subtraction -> orientation independent!)
    const acc = detail.actualAccelerometer;
    const gyro = detail.actualGyroscope?.rps;
    if (acc && typeof acc.x === 'number') {
      if (!rt.gravityInit) {
        rt.gravityX = acc.x;
        rt.gravityY = acc.y;
        rt.gravityZ = acc.z;
        rt.gravityInit = true;
      } else {
        rt.gravityX += (acc.x - rt.gravityX) * GRAVITY_EMA;
        rt.gravityY += (acc.y - rt.gravityY) * GRAVITY_EMA;
        rt.gravityZ += (acc.z - rt.gravityZ) * GRAVITY_EMA;
      }

      const ax = acc.x - rt.gravityX;
      const ay = acc.y - rt.gravityY;
      const az = acc.z - rt.gravityZ;
      const gx = gyro?.x ?? 0;
      const gy = gyro?.y ?? 0;
      const gz = gyro?.z ?? 0;
      const mag = Math.hypot(ax, ay, az);
      rt.lastAccMag = mag;

      this.callbacks.onImuSample({
        side: rt.side,
        ax,
        ay,
        az,
        gx,
        gy,
        gz,
        timestampMs: nowMs,
      });

      // Zero-config built-in punch detection (re-arms once acceleration drops)
      const cooldownOk = nowMs - rt.lastPunchAt >= PUNCH_COOLDOWN_MS;
      if (mag < PUNCH_REARM_G && cooldownOk) {
        rt.armed = true;
      }
      if (mag >= PUNCH_TRIGGER_G && rt.armed && cooldownOk) {
        rt.armed = false;
        rt.lastPunchAt = nowMs;
        this.callbacks.onBuiltinPunch(rt.side);
      }
    }

    // 2. Physical remote buttons (super reliable pause/start/jump/duck from across the room!)
    const btn = detail.buttonStatus;
    if (btn && typeof btn === 'object') {
      const pausePressed = Boolean(btn.plus || btn.minus || btn.home || btn.capture);
      if (pausePressed && !rt.prevPausePressed) {
        this.callbacks.onPauseOrStartButton();
      }
      rt.prevPausePressed = pausePressed;

      const jumpPressed = Boolean(btn.a || btn.x || btn.sr || btn.sl || btn.zr || btn.zl || btn.up);
      if (jumpPressed && !rt.prevJumpPressed) {
        this.callbacks.onConfirmOrJumpButton();
      }
      rt.prevJumpPressed = jumpPressed;

      const duckHeld = Boolean(btn.b || btn.y || btn.l || btn.r || btn.down);
      this.callbacks.onDuckHold(rt.side, duckHeld);

      // Optional analog stick / D-pad lane shifting
      const stickH = Number.parseFloat(
        (rt.side === 'left' ? detail.analogStickLeft?.horizontal : detail.analogStickRight?.horizontal) ??
          detail.analogStick?.horizontal ??
          '0',
      );
      let dir: Lane = 0;
      if (btn.left || stickH < -0.65) dir = -1;
      else if (btn.right || stickH > 0.65) dir = 1;

      if (dir !== 0 && dir !== rt.prevLaneDir) {
        this.callbacks.onLaneButton(dir);
      }
      rt.prevLaneDir = dir;
    }
  }

  private refreshStatusText(): void {
    const s = this.getStatus();
    if (s.leftConnected && s.rightConnected) {
      this.statusText = 'Joy-Con L + P připojen!';
    } else if (s.leftConnected) {
      this.statusText = 'Joy-Con L připojen (můžeš přidat i P)';
    } else if (s.rightConnected) {
      this.statusText = 'Joy-Con P připojen (můžeš přidat i L)';
    } else if (this.isSupported()) {
      this.statusText = 'Joy-Con nepřipojen';
    }
  }

  private emitStatus(): void {
    this.callbacks.onStatusChange(this.getStatus());
  }

  private async pulseRumble(
    rt: DeviceRuntime,
    lowFreq: number,
    highFreq: number,
    amplitude: number,
    durationMs: number,
  ): Promise<void> {
    if (rt.rumbleTimeout !== null) {
      window.clearTimeout(rt.rumbleTimeout);
      rt.rumbleTimeout = null;
    }
    try {
      await rt.joyCon.rumble(lowFreq, highFreq, amplitude);
      rt.rumbleTimeout = window.setTimeout(() => {
        rt.rumbleTimeout = null;
        void rt.joyCon.rumble(0, 0, 0).catch(() => {});
      }, durationMs);
    } catch {
      // ignore rumble errors on closing devices
    }
  }

  rumbleSmash(side?: PunchSide): void {
    for (const rt of this.devices.values()) {
      if (!side || rt.side === side) {
        void this.pulseRumble(rt, 180, 420, 0.72, 130);
      }
    }
  }

  rumbleCoin(): void {
    for (const rt of this.devices.values()) {
      void this.pulseRumble(rt, 420, 920, 0.22, 45);
    }
  }

  rumbleHit(): void {
    for (const rt of this.devices.values()) {
      void this.pulseRumble(rt, 90, 210, 0.85, 210);
    }
  }

  rumbleConfirm(): void {
    for (const rt of this.devices.values()) {
      void this.pulseRumble(rt, 320, 680, 0.35, 70);
    }
  }

  dispose(): void {
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    for (const rt of this.devices.values()) {
      if (rt.rumbleTimeout !== null) {
        window.clearTimeout(rt.rumbleTimeout);
      }
      void rt.joyCon.rumble(0, 0, 0).catch(() => {});
    }
    this.devices.clear();
  }
}
