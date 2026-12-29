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
  warmupPackets: number;
  lastPunchAt: number;
  prevPausePressed: boolean;
  prevJumpPressed: boolean;
  prevLaneDir: Lane;
  lastAccMag: number;
  rumbleTimeout: number | null;
}

export interface ExtractedImuData {
  samples: Array<{ ax: number; ay: number; az: number }>; // real Gs (1..3 sub-samples)
  meanAcc: { x: number; y: number; z: number }; // real Gs
  gyroRads: { x: number; y: number; z: number }; // real rad/s
}

// joy-con-webhid's ne()/Rt() helpers multiply the 3-sample average by 5e-3 * 3 = 0.015,
// making actualAccelerometer & actualGyroscope 66.7x too small!
const JOYCON_LIB_BAD_SCALE = 0.015;
const DEG_TO_RAD = Math.PI / 180;

/**
 * Extracts true-scale accelerometer (in Gs) and gyroscope (in rad/s) data
 * directly from raw Joy-Con sub-samples, falling back to unscaling actual* fields.
 */
export function extractImuFromPacket(
  detail: Partial<CompleteJoyConDataPacket>,
): ExtractedImuData | null {
  const samples: Array<{ ax: number; ay: number; az: number }> = [];

  if (Array.isArray(detail.accelerometers) && detail.accelerometers.length > 0) {
    for (const s of detail.accelerometers) {
      const ax = s?.x?.acc;
      const ay = s?.y?.acc;
      const az = s?.z?.acc;
      if (
        typeof ax === 'number' &&
        typeof ay === 'number' &&
        typeof az === 'number' &&
        Number.isFinite(ax) &&
        Number.isFinite(ay) &&
        Number.isFinite(az)
      ) {
        samples.push({ ax, ay, az });
      }
    }
  }

  if (samples.length === 0) {
    const acc = detail.actualAccelerometer;
    if (
      acc &&
      typeof acc.x === 'number' &&
      typeof acc.y === 'number' &&
      typeof acc.z === 'number' &&
      Number.isFinite(acc.x) &&
      Number.isFinite(acc.y) &&
      Number.isFinite(acc.z)
    ) {
      samples.push({
        ax: acc.x / JOYCON_LIB_BAD_SCALE,
        ay: acc.y / JOYCON_LIB_BAD_SCALE,
        az: acc.z / JOYCON_LIB_BAD_SCALE,
      });
    }
  }

  if (samples.length === 0) {
    return null;
  }

  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (const s of samples) {
    sx += s.ax;
    sy += s.ay;
    sz += s.az;
  }
  const invN = 1 / samples.length;
  const meanAcc = { x: sx * invN, y: sy * invN, z: sz * invN };

  let gx = 0;
  let gy = 0;
  let gz = 0;
  let gyroCount = 0;

  if (Array.isArray(detail.gyroscopes) && detail.gyroscopes.length > 0) {
    for (const g of detail.gyroscopes) {
      const dx = g?.[0]?.dps;
      const dy = g?.[1]?.dps;
      const dz = g?.[2]?.dps;
      if (
        typeof dx === 'number' &&
        typeof dy === 'number' &&
        typeof dz === 'number' &&
        Number.isFinite(dx) &&
        Number.isFinite(dy) &&
        Number.isFinite(dz)
      ) {
        gx += dx * DEG_TO_RAD;
        gy += dy * DEG_TO_RAD;
        gz += dz * DEG_TO_RAD;
        gyroCount += 1;
      }
    }
  }

  if (gyroCount > 0) {
    gx /= gyroCount;
    gy /= gyroCount;
    gz /= gyroCount;
  } else {
    const dps = detail.actualGyroscope?.dps;
    if (
      dps &&
      typeof dps.x === 'number' &&
      typeof dps.y === 'number' &&
      typeof dps.z === 'number' &&
      Number.isFinite(dps.x) &&
      Number.isFinite(dps.y) &&
      Number.isFinite(dps.z)
    ) {
      gx = (dps.x / JOYCON_LIB_BAD_SCALE) * DEG_TO_RAD;
      gy = (dps.y / JOYCON_LIB_BAD_SCALE) * DEG_TO_RAD;
      gz = (dps.z / JOYCON_LIB_BAD_SCALE) * DEG_TO_RAD;
    }
  }

  return {
    samples,
    meanAcc,
    gyroRads: { x: gx, y: gy, z: gz },
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface JoyConCallbacks {
  onStatusChange: (status: JoyConStatus) => void;
  onImuSample: (sample: ImuSample) => void;
  onBuiltinPunch: (side: PunchSide, peakG: number) => void;
  onPauseOrStartButton: () => void;
  onConfirmOrJumpButton: () => void;
  onDuckHold: (side: PunchSide, held: boolean) => void;
  onLaneButton: (lane: Lane) => void;
}

// Tuned for TRUE linear acceleration in Gs (1.0 G = Earth gravity)
export const PUNCH_TRIGGER_G = 1.35;
const PUNCH_REARM_G = 0.65;
const PUNCH_COOLDOWN_MS = 240;
const GRAVITY_EMA = 0.06;
const WARMUP_PACKETS = 12;

export class JoyConManager {
  private readonly callbacks: JoyConCallbacks;
  private readonly devices = new Map<number, DeviceRuntime>();
  private statusText = 'Joy-Con nepřipojen';
  private pollTimer: number | null = null;
  private startupTimers: number[] = [];

  constructor(callbacks: JoyConCallbacks) {
    this.callbacks = callbacks;
    if (this.isSupported()) {
      const hid = (navigator as unknown as { hid?: EventTarget }).hid;
      hid?.addEventListener('disconnect', () => {
        this.syncConnectedDevices();
      });
      if (typeof window !== 'undefined') {
        this.startupTimers.push(
          window.setTimeout(() => void this.syncConnectedDevices(), 450),
          window.setTimeout(() => void this.syncConnectedDevices(), 1400),
        );
        this.ensurePollLoop();
      }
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

  hasSideConnected(side: PunchSide): boolean {
    for (const rt of this.devices.values()) {
      if (rt.side === side) return true;
    }
    return false;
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
    if (this.pollTimer !== null || typeof window === 'undefined') return;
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
          await delay(40);
        }
        // Space subcommands slightly so macOS Bluetooth Joy-Cons don't drop IMU/vibration init
        await joyCon.enableStandardFullMode();
        await delay(55);
        await joyCon.enableIMUMode();
        await delay(55);
        await joyCon.enableVibration();
        await delay(55);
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
        warmupPackets: 0,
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

    // 1. True-scale IMU linear acceleration (high-pass gravity subtraction -> orientation independent!)
    const imu = extractImuFromPacket(detail);
    if (imu) {
      const { samples, meanAcc, gyroRads } = imu;

      if (!rt.gravityInit) {
        rt.gravityX = meanAcc.x;
        rt.gravityY = meanAcc.y;
        rt.gravityZ = meanAcc.z;
        rt.gravityInit = true;
      } else {
        rt.gravityX += (meanAcc.x - rt.gravityX) * GRAVITY_EMA;
        rt.gravityY += (meanAcc.y - rt.gravityY) * GRAVITY_EMA;
        rt.gravityZ += (meanAcc.z - rt.gravityZ) * GRAVITY_EMA;
      }
      rt.warmupPackets += 1;

      // Peak linear G across all 3 sub-samples in this 60 Hz packet catches crisp 5ms snaps
      let peakMag = 0;
      for (const s of samples) {
        const mag = Math.hypot(
          s.ax - rt.gravityX,
          s.ay - rt.gravityY,
          s.az - rt.gravityZ,
        );
        if (mag > peakMag) peakMag = mag;
      }

      // Smooth peak decay strictly for live UI meter readability
      rt.lastAccMag = Math.max(peakMag, rt.lastAccMag * 0.82);

      const ax = meanAcc.x - rt.gravityX;
      const ay = meanAcc.y - rt.gravityY;
      const az = meanAcc.z - rt.gravityZ;

      this.callbacks.onImuSample({
        side: rt.side,
        ax,
        ay,
        az,
        gx: gyroRads.x,
        gy: gyroRads.y,
        gz: gyroRads.z,
        timestampMs: nowMs,
      });

      // Zero-config built-in punch detection (waits for gravity warmup, re-arms once accel drops)
      if (rt.warmupPackets >= WARMUP_PACKETS) {
        const cooldownOk = nowMs - rt.lastPunchAt >= PUNCH_COOLDOWN_MS;
        if (peakMag < PUNCH_REARM_G && cooldownOk) {
          rt.armed = true;
        }
        if (peakMag >= PUNCH_TRIGGER_G && rt.armed && cooldownOk) {
          rt.armed = false;
          rt.lastPunchAt = nowMs;
          this.callbacks.onBuiltinPunch(rt.side, peakMag);
        }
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
    for (const t of this.startupTimers) {
      window.clearTimeout(t);
    }
    this.startupTimers = [];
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
