import {
  ActionType,
  CalibrationProfile,
  GestureDebugMetrics,
  GestureEvent,
  GestureSnapshot,
  HandPointerState,
  Lane,
  NormalizedLandmark,
  POSE_LANDMARK,
  PoseFrame,
  PunchSide,
  TrackingMode,
} from '../types';

export interface GestureConfig {
  emaAlpha: number;
  wristEmaAlpha: number;
  restBaselineAlpha: number;
  pointerEmaAlpha: number;
  calibrationMinSamples: number;
  calibrationDurationMs: number;
  jumpCooldownMs: number;
  punchCooldownMs: number;
  pauseHoldMs: number;
  pauseCooldownMs: number;
  // Sideways lane thresholds (preserved verbatim — user confirmed these work well!)
  standingLaneEnter: number;
  standingLaneExit: number;
  seatedLaneEnter: number;
  seatedLaneExit: number;
  // Forgiving jump thresholds
  standingJumpThreshold: number;
  standingJumpLowThreshold: number;
  standingJumpVelocity: number;
  seatedJumpThreshold: number;
  seatedJumpLowThreshold: number;
  seatedJumpVelocity: number;
  // Duck thresholds
  standingDuckThreshold: number;
  seatedDuckThreshold: number;
}

export const DEFAULT_GESTURE_CONFIG: GestureConfig = {
  emaAlpha: 0.38,
  wristEmaAlpha: 0.72,
  restBaselineAlpha: 0.04,
  pointerEmaAlpha: 0.28,
  calibrationMinSamples: 10,
  calibrationDurationMs: 1500,
  jumpCooldownMs: 520,
  punchCooldownMs: 320,
  pauseHoldMs: 1000,
  pauseCooldownMs: 1800,
  standingLaneEnter: 0.46,
  standingLaneExit: 0.23,
  seatedLaneEnter: 0.28,
  seatedLaneExit: 0.14,
  standingJumpThreshold: 0.15,
  standingJumpLowThreshold: 0.07,
  standingJumpVelocity: 0.40,
  seatedJumpThreshold: 0.12,
  seatedJumpLowThreshold: 0.06,
  seatedJumpVelocity: 0.32,
  standingDuckThreshold: 0.30,
  seatedDuckThreshold: 0.22,
};

const INACTIVE_POINTER: HandPointerState = {
  active: false,
  x: 0.5,
  y: 0.5,
  side: 'right',
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function mirrorX(rawX: number): number {
  return 1 - rawX;
}

function isVisible(lm: NormalizedLandmark | undefined, minVis = 0.35): lm is NormalizedLandmark {
  if (!lm) return false;
  if (lm.visibility === undefined) return true;
  return lm.visibility >= minVis;
}

export function computeJointAngleDeg(
  a: NormalizedLandmark,
  b: NormalizedLandmark,
  c: NormalizedLandmark,
): number {
  const bax = a.x - b.x;
  const bay = a.y - b.y;
  const baz = (a.z ?? 0) - (b.z ?? 0);
  const bcx = c.x - b.x;
  const bcy = c.y - b.y;
  const bcz = (c.z ?? 0) - (b.z ?? 0);

  const magBA = Math.hypot(bax, bay, baz);
  const magBC = Math.hypot(bcx, bcy, bcz);
  if (magBA < 1e-6 || magBC < 1e-6) return 0;

  const cosAngle = clamp((bax * bcx + bay * bcy + baz * bcz) / (magBA * magBC), -1, 1);
  return (Math.acos(cosAngle) * 180) / Math.PI;
}

interface TorsoSmoothed {
  centerX: number;
  shoulderY: number;
  noseY: number;
  shoulderWidth: number;
  leftWristRelZ: number;
  rightWristRelZ: number;
  timestampMs: number;
}

interface WristFastState {
  initialized: boolean;
  wRelZ: number | null;
  iRelZ: number;
  x: number;
  y: number;
  prevWRelZ: number | null;
  prevIRelZ: number;
  prevX: number | null;
  prevY: number | null;
  restWRelZ: number | null;
  restIRelZ: number;
  armed: boolean;
  lastPunchAt: number;
  score: number;
  vis: number;
}

interface CalibrationAccumulator {
  startedAtMs: number;
  centerXSum: number;
  shoulderYSum: number;
  noseYSum: number;
  shoulderWidthSum: number;
  leftWristRelZSum: number;
  rightWristRelZSum: number;
  count: number;
}

function makeWristState(): WristFastState {
  return {
    initialized: false,
    wRelZ: null,
    iRelZ: 0,
    x: 0.5,
    y: 0.6,
    prevWRelZ: null,
    prevIRelZ: 0,
    prevX: null,
    prevY: null,
    restWRelZ: null,
    restIRelZ: 0,
    armed: true,
    lastPunchAt: -10_000,
    score: 0,
    vis: 0,
  };
}

export class GestureClassifier {
  private mode: Exclude<TrackingMode, 'keyboard'> = 'seated';
  private readonly cfg: GestureConfig;
  private profile: CalibrationProfile | null = null;
  private calAcc: CalibrationAccumulator | null = null;

  private smoothed: TorsoSmoothed | null = null;
  private prevShoulderY: number | null = null;
  private prevNoseY: number | null = null;
  private prevTimestampMs: number | null = null;

  private leftWrist: WristFastState = makeWristState();
  private rightWrist: WristFastState = makeWristState();

  private currentLane: Lane = 0;
  private lastJumpAt = -10_000;
  private lastAction: ActionType | null = null;
  private lastActionAt = -10_000;

  // Remote pause hold state (T-pose or crossed-arms X)
  private pauseHoldMs = 0;
  private lastPauseAt = -10_000;

  // Air hand pointer smoothed state
  private pointerX = 0.5;
  private pointerY = 0.5;
  private pointerSide: PunchSide = 'right';
  private pointerActive = false;

  constructor(mode: Exclude<TrackingMode, 'keyboard'> = 'seated', cfg: Partial<GestureConfig> = {}) {
    this.mode = mode;
    this.cfg = { ...DEFAULT_GESTURE_CONFIG, ...cfg };
  }

  setMode(mode: Exclude<TrackingMode, 'keyboard'>): void {
    if (this.mode !== mode) {
      this.mode = mode;
      this.resetTrackingState();
      this.profile = null;
    }
  }

  getMode(): Exclude<TrackingMode, 'keyboard'> {
    return this.mode;
  }

  getProfile(): CalibrationProfile | null {
    return this.profile;
  }

  isCalibrated(): boolean {
    return this.profile !== null;
  }

  isCalibrating(): boolean {
    return this.calAcc !== null;
  }

  startCalibration(nowMs: number): void {
    this.calAcc = {
      startedAtMs: nowMs,
      centerXSum: 0,
      shoulderYSum: 0,
      noseYSum: 0,
      shoulderWidthSum: 0,
      leftWristRelZSum: 0,
      rightWristRelZSum: 0,
      count: 0,
    };
    this.profile = null;
    this.resetTrackingState();
  }

  cancelCalibration(): void {
    this.calAcc = null;
  }

  private resetTrackingState(): void {
    this.smoothed = null;
    this.prevShoulderY = null;
    this.prevNoseY = null;
    this.prevTimestampMs = null;
    this.leftWrist = makeWristState();
    this.rightWrist = makeWristState();
    this.currentLane = 0;
    this.pauseHoldMs = 0;
    this.pointerActive = false;
  }

  private extractTorsoMetrics(frame: PoseFrame): TorsoSmoothed | null {
    const lm = frame.landmarks;
    if (lm.length < 25) return null;

    const lShoulder = lm[POSE_LANDMARK.LEFT_SHOULDER];
    const rShoulder = lm[POSE_LANDMARK.RIGHT_SHOULDER];
    const nose = lm[POSE_LANDMARK.NOSE];
    if (!isVisible(lShoulder, 0.25) || !isVisible(rShoulder, 0.25) || !isVisible(nose, 0.2)) {
      return null;
    }

    const lsX = mirrorX(lShoulder.x);
    const rsX = mirrorX(rShoulder.x);
    const shoulderMidX = (lsX + rsX) * 0.5;
    const shoulderY = (lShoulder.y + rShoulder.y) * 0.5;
    const shoulderWidth = Math.max(0.08, Math.abs(rsX - lsX));
    const noseMX = mirrorX(nose.x);

    let centerX = shoulderMidX;
    if (this.mode === 'standing') {
      const lHip = lm[POSE_LANDMARK.LEFT_HIP];
      const rHip = lm[POSE_LANDMARK.RIGHT_HIP];
      if (isVisible(lHip, 0.3) && isVisible(rHip, 0.3)) {
        const hipMidX = (mirrorX(lHip.x) + mirrorX(rHip.x)) * 0.5;
        centerX = shoulderMidX * 0.65 + hipMidX * 0.35;
      }
    } else {
      centerX = noseMX * 0.58 + shoulderMidX * 0.42;
    }

    const wl = frame.worldLandmarks && frame.worldLandmarks.length >= 25 ? frame.worldLandmarks : null;
    const lWrist = lm[POSE_LANDMARK.LEFT_WRIST];
    const rWrist = lm[POSE_LANDMARK.RIGHT_WRIST];

    const leftWristRelZ = wl
      ? (wl[POSE_LANDMARK.LEFT_WRIST]?.z ?? 0) - (wl[POSE_LANDMARK.LEFT_SHOULDER]?.z ?? 0)
      : (lWrist?.z ?? 0) - lShoulder.z;
    const rightWristRelZ = wl
      ? (wl[POSE_LANDMARK.RIGHT_WRIST]?.z ?? 0) - (wl[POSE_LANDMARK.RIGHT_SHOULDER]?.z ?? 0)
      : (rWrist?.z ?? 0) - rShoulder.z;

    return {
      centerX,
      shoulderY,
      noseY: nose.y,
      shoulderWidth,
      leftWristRelZ,
      rightWristRelZ,
      timestampMs: frame.timestampMs,
    };
  }

  private smoothTorso(raw: TorsoSmoothed): TorsoSmoothed {
    if (!this.smoothed) {
      this.smoothed = { ...raw };
      return this.smoothed;
    }
    const a = this.cfg.emaAlpha;
    const inv = 1 - a;
    this.smoothed = {
      centerX: this.smoothed.centerX * inv + raw.centerX * a,
      shoulderY: this.smoothed.shoulderY * inv + raw.shoulderY * a,
      noseY: this.smoothed.noseY * inv + raw.noseY * a,
      shoulderWidth: this.smoothed.shoulderWidth * inv + raw.shoulderWidth * a,
      leftWristRelZ: this.smoothed.leftWristRelZ * inv + raw.leftWristRelZ * a,
      rightWristRelZ: this.smoothed.rightWristRelZ * inv + raw.rightWristRelZ * a,
      timestampMs: raw.timestampMs,
    };
    return this.smoothed;
  }

  private finishCalibration(): void {
    if (!this.calAcc || this.calAcc.count === 0) return;
    const n = this.calAcc.count;
    this.profile = {
      mode: this.mode,
      neutralCenterX: this.calAcc.centerXSum / n,
      neutralShoulderY: this.calAcc.shoulderYSum / n,
      neutralNoseY: this.calAcc.noseYSum / n,
      shoulderWidth: Math.max(0.08, this.calAcc.shoulderWidthSum / n),
      leftWristRelZ: this.calAcc.leftWristRelZSum / n,
      rightWristRelZ: this.calAcc.rightWristRelZSum / n,
      sampleCount: n,
    };
    this.calAcc = null;
    this.currentLane = 0;
  }

  processFrame(frame: PoseFrame | null): GestureSnapshot {
    const events: GestureEvent[] = [];

    if (!frame || frame.landmarks.length < 25) {
      this.pauseHoldMs = Math.max(0, this.pauseHoldMs - 120);
      this.pointerActive = false;
      return {
        hasPose: false,
        confidence: 0,
        lane: this.currentLane,
        isDucking: false,
        isCalibrating: this.calAcc !== null,
        calibrationProgress: this.getCalibrationProgress(frame?.timestampMs ?? 0),
        isCalibrated: this.profile !== null,
        lastAction: this.lastAction,
        lastActionAt: this.lastActionAt,
        events,
        normalizedOffsetX: 0,
        pauseHoldProgress: clamp(this.pauseHoldMs / this.cfg.pauseHoldMs, 0, 1),
        pointer: INACTIVE_POINTER,
      };
    }

    const raw = this.extractTorsoMetrics(frame);
    if (!raw) {
      this.pauseHoldMs = Math.max(0, this.pauseHoldMs - 120);
      this.pointerActive = false;
      return {
        hasPose: false,
        confidence: 0.15,
        lane: this.currentLane,
        isDucking: false,
        isCalibrating: this.calAcc !== null,
        calibrationProgress: this.getCalibrationProgress(frame.timestampMs),
        isCalibrated: this.profile !== null,
        lastAction: this.lastAction,
        lastActionAt: this.lastActionAt,
        events,
        normalizedOffsetX: 0,
        pauseHoldProgress: clamp(this.pauseHoldMs / this.cfg.pauseHoldMs, 0, 1),
        pointer: INACTIVE_POINTER,
      };
    }

    const lShoulder = frame.landmarks[POSE_LANDMARK.LEFT_SHOULDER];
    const rShoulder = frame.landmarks[POSE_LANDMARK.RIGHT_SHOULDER];
    const confidence = clamp(
      ((lShoulder.visibility ?? 0.9) + (rShoulder.visibility ?? 0.9)) * 0.5,
      0,
      1,
    );

    const s = this.smoothTorso(raw);
    const dtSec = this.prevTimestampMs !== null
      ? Math.max(0.008, Math.min(0.25, (s.timestampMs - this.prevTimestampMs) / 1000))
      : 1 / 30;
    const dtMs = dtSec * 1000;

    // Update fast wrist states early so calibration finishes with clean live pointers too
    this.updateFastWrist(this.leftWrist, frame, POSE_LANDMARK.LEFT_SHOULDER, POSE_LANDMARK.LEFT_WRIST, s.shoulderWidth);
    this.updateFastWrist(this.rightWrist, frame, POSE_LANDMARK.RIGHT_SHOULDER, POSE_LANDMARK.RIGHT_WRIST, s.shoulderWidth);

    // Update Air Hand Pointer regardless of calibration state so hands-free menus always feel instant!
    const pointer = this.updateAirPointer(s.shoulderY, s.shoulderWidth);

    // Calibration accumulation
    if (this.calAcc) {
      this.calAcc.centerXSum += s.centerX;
      this.calAcc.shoulderYSum += s.shoulderY;
      this.calAcc.noseYSum += s.noseY;
      this.calAcc.shoulderWidthSum += s.shoulderWidth;
      this.calAcc.leftWristRelZSum += s.leftWristRelZ;
      this.calAcc.rightWristRelZSum += s.rightWristRelZ;
      this.calAcc.count += 1;

      const elapsed = frame.timestampMs - this.calAcc.startedAtMs;
      const done =
        elapsed >= this.cfg.calibrationDurationMs &&
        this.calAcc.count >= this.cfg.calibrationMinSamples;
      if (done) {
        this.finishCalibration();
      } else {
        this.updatePrevState(s);
        return {
          hasPose: true,
          confidence,
          lane: 0,
          isDucking: false,
          isCalibrating: true,
          calibrationProgress: clamp(
            Math.min(
              elapsed / this.cfg.calibrationDurationMs,
              this.calAcc.count / this.cfg.calibrationMinSamples,
            ),
            0,
            0.99,
          ),
          isCalibrated: false,
          lastAction: this.lastAction,
          lastActionAt: this.lastActionAt,
          events,
          normalizedOffsetX: 0,
          pauseHoldProgress: 0,
          pointer,
        };
      }
    }

    // Auto-seed default neutral profile if never calibrated explicitly
    if (!this.profile) {
      this.profile = {
        mode: this.mode,
        neutralCenterX: s.centerX,
        neutralShoulderY: s.shoulderY,
        neutralNoseY: s.noseY,
        shoulderWidth: s.shoulderWidth,
        leftWristRelZ: s.leftWristRelZ,
        rightWristRelZ: s.rightWristRelZ,
        sampleCount: 1,
      };
    }

    const sw = this.profile.shoulderWidth;
    const offsetXNorm = (s.centerX - this.profile.neutralCenterX) / sw;

    // 1. Lane detection with hysteresis (UNCHANGED — confirmed working well!)
    const enterThr = this.mode === 'standing' ? this.cfg.standingLaneEnter : this.cfg.seatedLaneEnter;
    const exitThr = this.mode === 'standing' ? this.cfg.standingLaneExit : this.cfg.seatedLaneExit;
    const prevLane = this.currentLane;
    let nextLane: Lane = prevLane;

    if (prevLane === 0) {
      if (offsetXNorm <= -enterThr) nextLane = -1;
      else if (offsetXNorm >= enterThr) nextLane = 1;
    } else if (prevLane === -1) {
      if (offsetXNorm >= enterThr) nextLane = 1;
      else if (offsetXNorm >= -exitThr) nextLane = 0;
    } else {
      if (offsetXNorm <= -enterThr) nextLane = -1;
      else if (offsetXNorm <= exitThr) nextLane = 0;
    }

    if (nextLane !== prevLane) {
      const eventType: ActionType = nextLane < prevLane ? 'LANE_LEFT' : 'LANE_RIGHT';
      this.currentLane = nextLane;
      this.emit(events, eventType, s.timestampMs, nextLane);
    }

    // 2. Remote PAUSE gesture (hold Crossed Arms X OR T-Pose for 1.0s)
    const isPausePose = this.checkPausePose(frame, s.shoulderY, s.noseY, sw);
    if (isPausePose) {
      this.pauseHoldMs = Math.min(this.cfg.pauseHoldMs, this.pauseHoldMs + dtMs);
      if (
        this.pauseHoldMs >= this.cfg.pauseHoldMs &&
        s.timestampMs - this.lastPauseAt >= this.cfg.pauseCooldownMs
      ) {
        this.lastPauseAt = s.timestampMs;
        this.pauseHoldMs = 0;
        this.emit(events, 'PAUSE_GESTURE', s.timestampMs);
      }
    } else {
      this.pauseHoldMs = Math.max(0, this.pauseHoldMs - dtMs * 2.5);
    }
    const pauseHoldProgress = clamp(this.pauseHoldMs / this.cfg.pauseHoldMs, 0, 1);

    // 3. Duck / crouch detection (sustained state)
    const duckGainNorm = this.mode === 'standing'
      ? (s.shoulderY - this.profile.neutralShoulderY) / sw
      : (s.noseY - this.profile.neutralNoseY) / sw;
    const isDucking = this.mode === 'standing'
      ? duckGainNorm > this.cfg.standingDuckThreshold
      : duckGainNorm > this.cfg.seatedDuckThreshold;

    // 4. Forgiving Jump detection (removed strict standing velocity AND-trap!)
    const shoulderVelY = this.prevShoulderY !== null ? (s.shoulderY - this.prevShoulderY) / dtSec : 0;
    const noseVelY = this.prevNoseY !== null ? (s.noseY - this.prevNoseY) / dtSec : 0;
    const jumpGainNorm = this.mode === 'standing'
      ? (this.profile.neutralShoulderY - s.shoulderY) / sw
      : (this.profile.neutralNoseY - s.noseY) / sw;

    const lWristLm = frame.landmarks[POSE_LANDMARK.LEFT_WRIST];
    const rWristLm = frame.landmarks[POSE_LANDMARK.RIGHT_WRIST];
    const bothHandsAboveNose =
      !isPausePose &&
      isVisible(lWristLm, 0.30) &&
      isVisible(rWristLm, 0.30) &&
      lWristLm.y < s.noseY &&
      rWristLm.y < s.noseY;

    const canJump = s.timestampMs - this.lastJumpAt >= this.cfg.jumpCooldownMs;
    if (canJump && !isDucking && !isPausePose) {
      let triggeredJump = false;
      if (this.mode === 'standing') {
        triggeredJump =
          jumpGainNorm > this.cfg.standingJumpThreshold ||
          (jumpGainNorm > this.cfg.standingJumpLowThreshold &&
            shoulderVelY < -this.cfg.standingJumpVelocity * sw);
      } else {
        triggeredJump =
          jumpGainNorm > this.cfg.seatedJumpThreshold ||
          (jumpGainNorm > this.cfg.seatedJumpLowThreshold &&
            noseVelY < -this.cfg.seatedJumpVelocity * sw) ||
          bothHandsAboveNose;
      }
      if (triggeredJump) {
        this.lastJumpAt = s.timestampMs;
        this.emit(events, 'JUMP', s.timestampMs);
      }
    }

    // 5. Overhauled Punch detection (works reliably on real monocular webcams!)
    const blockPunches = bothHandsAboveNose || isPausePose;
    this.detectPunchSide(
      'left',
      this.leftWrist,
      s.shoulderY,
      s.noseY,
      sw,
      dtSec,
      s.timestampMs,
      blockPunches,
      events,
    );
    this.detectPunchSide(
      'right',
      this.rightWrist,
      s.shoulderY,
      s.noseY,
      sw,
      dtSec,
      s.timestampMs,
      blockPunches,
      events,
    );

    const debugMetrics: GestureDebugMetrics = {
      offsetXNorm,
      jumpGainNorm,
      duckGainNorm,
      leftWorldRelZ: this.leftWrist.wRelZ ?? this.leftWrist.iRelZ,
      rightWorldRelZ: this.rightWrist.wRelZ ?? this.rightWrist.iRelZ,
      leftPunchScore: this.leftWrist.score,
      rightPunchScore: this.rightWrist.score,
      leftWristVis: this.leftWrist.vis,
      rightWristVis: this.rightWrist.vis,
    };

    this.updatePrevState(s);

    return {
      hasPose: true,
      confidence,
      lane: this.currentLane,
      isDucking,
      isCalibrating: false,
      calibrationProgress: 1,
      isCalibrated: true,
      lastAction: this.lastAction,
      lastActionAt: this.lastActionAt,
      events,
      normalizedOffsetX: clamp(offsetXNorm / enterThr, -1.5, 1.5),
      pauseHoldProgress,
      pointer,
      debugMetrics,
    };
  }

  private updateFastWrist(
    ws: WristFastState,
    frame: PoseFrame,
    shoulderIdx: number,
    wristIdx: number,
    sw: number,
  ): void {
    const lm = frame.landmarks;
    const shoulder = lm[shoulderIdx];
    const wrist = lm[wristIdx];
    ws.vis = wrist?.visibility ?? 0.9;

    if (!shoulder || !wrist) return;

    const rawX = mirrorX(wrist.x);
    const rawY = wrist.y;
    const rawIRelZ = (wrist.z - shoulder.z) / sw;

    const wl = frame.worldLandmarks && frame.worldLandmarks.length > wristIdx ? frame.worldLandmarks : null;
    const rawWRelZ = wl ? wl[wristIdx].z - wl[shoulderIdx].z : null;

    if (!ws.initialized) {
      ws.initialized = true;
      ws.x = rawX;
      ws.y = rawY;
      ws.prevX = rawX;
      ws.prevY = rawY;
      ws.iRelZ = rawIRelZ;
      ws.prevIRelZ = rawIRelZ;
      ws.wRelZ = rawWRelZ;
      ws.prevWRelZ = rawWRelZ;
      ws.restIRelZ = rawIRelZ;
      ws.restWRelZ = rawWRelZ;
      return;
    }

    ws.prevWRelZ = ws.wRelZ;
    ws.prevIRelZ = ws.iRelZ;
    ws.prevX = ws.x;
    ws.prevY = ws.y;

    const a = this.cfg.wristEmaAlpha;
    const inv = 1 - a;
    ws.x = ws.x * inv + rawX * a;
    ws.y = ws.y * inv + rawY * a;
    ws.iRelZ = ws.iRelZ * inv + rawIRelZ * a;
    if (rawWRelZ !== null) {
      ws.wRelZ = ws.wRelZ !== null ? ws.wRelZ * inv + rawWRelZ * a : rawWRelZ;
      if (ws.restWRelZ === null) ws.restWRelZ = ws.wRelZ;
    } else {
      ws.wRelZ = null;
    }
  }

  private detectPunchSide(
    side: PunchSide,
    ws: WristFastState,
    shoulderY: number,
    noseY: number,
    sw: number,
    dtSec: number,
    timestampMs: number,
    blocked: boolean,
    events: GestureEvent[],
  ): void {
    // Only require wrist visibility — NEVER gate on elbow (monocular cameras occlude elbows during straight punches!)
    if (ws.vis < 0.22) {
      ws.score = 0;
      return;
    }

    // Generous vertical punch zone (waist-up through slightly above head)
    const inStrikeZone = ws.y < shoulderY + sw * 1.05 && ws.y > noseY - sw * 0.75;
    if (!inStrikeZone || blocked) {
      ws.score = 0;
      ws.armed = true;
      return;
    }

    const wRelZVel = ws.wRelZ !== null && ws.prevWRelZ !== null ? (ws.wRelZ - ws.prevWRelZ) / dtSec : 0;
    const iRelZVel = ws.prevIRelZ !== null ? (ws.iRelZ - ws.prevIRelZ) / dtSec : 0;
    const speed2D =
      ws.prevX !== null && ws.prevY !== null
        ? Math.hypot(ws.x - ws.prevX, ws.y - ws.prevY) / dtSec
        : 0;

    const wDrop = ws.wRelZ !== null && ws.restWRelZ !== null ? ws.restWRelZ - ws.wRelZ : 0;
    const iDrop = ws.restIRelZ - ws.iRelZ;

    // 3 independent webcam-reliable punch signatures
    const triggerWorldZ =
      ws.wRelZ !== null && ws.wRelZ < -0.22 && (wRelZVel < -0.30 || wDrop > 0.10);
    const triggerImageZ =
      ws.iRelZ < -0.34 && (iRelZVel < -0.50 || iDrop > 0.18);
    const trigger2DSpeed =
      speed2D > 1.65 * sw && ws.y < shoulderY + sw * 0.70;

    // Compute normalized 0..1.5 live punch meter score for Calibration & Debug Mode
    const worldScore = ws.wRelZ !== null ? clamp((-ws.wRelZ) / 0.24, 0, 1.3) : 0;
    const imageScore = clamp((-ws.iRelZ) / 0.36, 0, 1.3);
    const speedScore = clamp(speed2D / (1.65 * sw), 0, 1.5);
    ws.score = Math.max(worldScore * 0.85, imageScore * 0.8, speedScore);

    // Re-arm hysteresis once fist eases back OR cooldown passes
    const retracted = (ws.wRelZ === null || ws.wRelZ > -0.18) && ws.iRelZ > -0.28 && speed2D < 1.1 * sw;
    const cooldownOk = timestampMs - ws.lastPunchAt >= this.cfg.punchCooldownMs;
    if (retracted && cooldownOk) {
      ws.armed = true;
    }

    const fired = (triggerWorldZ || triggerImageZ || trigger2DSpeed) && cooldownOk && ws.armed;
    if (fired) {
      ws.lastPunchAt = timestampMs;
      ws.armed = false;
      ws.score = 1.4;
      const strength = clamp(Math.max(wDrop * 4, iDrop * 2.5, speedScore), 0.7, 1.5);
      this.emit(events, side === 'left' ? 'PUNCH_LEFT' : 'PUNCH_RIGHT', timestampMs, undefined, strength);
    } else if (!triggerWorldZ && !triggerImageZ && !trigger2DSpeed) {
      // Slow rolling rest baseline (only adapts while hand is at rest!)
      const b = this.cfg.restBaselineAlpha;
      const invB = 1 - b;
      ws.restIRelZ = ws.restIRelZ * invB + ws.iRelZ * b;
      if (ws.wRelZ !== null) {
        ws.restWRelZ = ws.restWRelZ !== null ? ws.restWRelZ * invB + ws.wRelZ * b : ws.wRelZ;
      }
    }
  }

  private checkPausePose(frame: PoseFrame, shoulderY: number, noseY: number, sw: number): boolean {
    const lWrist = frame.landmarks[POSE_LANDMARK.LEFT_WRIST];
    const rWrist = frame.landmarks[POSE_LANDMARK.RIGHT_WRIST];
    if (!isVisible(lWrist, 0.25) || !isVisible(rWrist, 0.25)) return false;

    const lx = mirrorX(lWrist.x);
    const rx = mirrorX(rWrist.x);
    const ly = lWrist.y;
    const ry = rWrist.y;
    const wristDist = Math.hypot(lx - rx, ly - ry);
    const avgY = (ly + ry) * 0.5;

    // Crossed Arms (X over chest)
    const isCrossedX =
      wristDist < 0.45 * sw &&
      avgY > noseY &&
      avgY < shoulderY + 0.65 * sw;

    // T-Pose (both arms stretched wide at shoulder height)
    const isTPose =
      Math.abs(rx - lx) > 2.25 * sw &&
      Math.abs(ly - shoulderY) < 0.55 * sw &&
      Math.abs(ry - shoulderY) < 0.55 * sw;

    return isCrossedX || isTPose;
  }

  private updateAirPointer(shoulderY: number, sw: number): HandPointerState {
    const thresholdY = shoulderY + 0.55 * sw;
    const leftUp = this.leftWrist.vis >= 0.30 && this.leftWrist.y < thresholdY;
    const rightUp = this.rightWrist.vis >= 0.30 && this.rightWrist.y < thresholdY;

    if (!leftUp && !rightUp) {
      this.pointerActive = false;
      return {
        active: false,
        x: this.pointerX,
        y: this.pointerY,
        side: this.pointerSide,
      };
    }

    let chosenSide: PunchSide;
    if (leftUp && !rightUp) chosenSide = 'left';
    else if (rightUp && !leftUp) chosenSide = 'right';
    else {
      // Both raised: prefer higher hand with slight stickiness to prevent cursor jumping
      const margin = 0.04;
      if (this.pointerSide === 'left') {
        chosenSide = this.rightWrist.y + margin < this.leftWrist.y ? 'right' : 'left';
      } else {
        chosenSide = this.leftWrist.y + margin < this.rightWrist.y ? 'left' : 'right';
      }
    }

    const active = chosenSide === 'left' ? this.leftWrist : this.rightWrist;
    // Map ergonomic hand zone [0.18..0.82] x [0.16..0.76] to full viewport [0.02..0.98]
    const targetX = clamp((active.x - 0.18) / (0.82 - 0.18), 0.02, 0.98);
    const targetY = clamp((active.y - 0.16) / (0.76 - 0.16), 0.02, 0.98);

    if (!this.pointerActive) {
      this.pointerX = targetX;
      this.pointerY = targetY;
    } else {
      const a = this.cfg.pointerEmaAlpha;
      const inv = 1 - a;
      this.pointerX = this.pointerX * inv + targetX * a;
      this.pointerY = this.pointerY * inv + targetY * a;
    }

    this.pointerActive = true;
    this.pointerSide = chosenSide;
    return {
      active: true,
      x: this.pointerX,
      y: this.pointerY,
      side: chosenSide,
    };
  }

  private emit(
    events: GestureEvent[],
    type: ActionType,
    timestampMs: number,
    lane?: Lane,
    strength?: number,
  ): void {
    this.lastAction = type;
    this.lastActionAt = timestampMs;
    events.push({ type, timestampMs, lane, strength });
  }

  private updatePrevState(s: TorsoSmoothed): void {
    this.prevShoulderY = s.shoulderY;
    this.prevNoseY = s.noseY;
    this.prevTimestampMs = s.timestampMs;
  }

  private getCalibrationProgress(nowMs: number): number {
    if (!this.calAcc) return this.profile ? 1 : 0;
    const elapsed = Math.max(0, nowMs - this.calAcc.startedAtMs);
    return clamp(
      Math.min(
        elapsed / this.cfg.calibrationDurationMs,
        this.calAcc.count / this.cfg.calibrationMinSamples,
      ),
      0,
      0.99,
    );
  }
}
