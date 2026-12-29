import {
  ActionType,
  CalibrationProfile,
  GestureEvent,
  GestureSnapshot,
  Lane,
  NormalizedLandmark,
  POSE_LANDMARK,
  PoseFrame,
  TrackingMode,
} from '../types';

export interface GestureConfig {
  emaAlpha: number;
  calibrationMinSamples: number;
  calibrationDurationMs: number;
  jumpCooldownMs: number;
  punchCooldownMs: number;
  standingLaneEnter: number;
  standingLaneExit: number;
  seatedLaneEnter: number;
  seatedLaneExit: number;
  standingJumpThreshold: number;
  standingJumpVelocity: number;
  seatedJumpThreshold: number;
  standingDuckThreshold: number;
  seatedDuckThreshold: number;
  punchDepthVelocityThreshold: number;
  punchExtensionAngleDeg: number;
}

export const DEFAULT_GESTURE_CONFIG: GestureConfig = {
  emaAlpha: 0.38,
  calibrationMinSamples: 10,
  calibrationDurationMs: 1500,
  jumpCooldownMs: 550,
  punchCooldownMs: 360,
  standingLaneEnter: 0.46,
  standingLaneExit: 0.23,
  seatedLaneEnter: 0.28,
  seatedLaneExit: 0.14,
  standingJumpThreshold: 0.24,
  standingJumpVelocity: 0.16,
  seatedJumpThreshold: 0.18,
  standingDuckThreshold: 0.30,
  seatedDuckThreshold: 0.22,
  punchDepthVelocityThreshold: -0.9, // meters/sec toward camera (negative Z delta)
  punchExtensionAngleDeg: 132,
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

interface SmoothedState {
  centerX: number;
  shoulderY: number;
  noseY: number;
  shoulderWidth: number;
  leftWristRelZ: number;
  rightWristRelZ: number;
  leftWristX: number;
  rightWristX: number;
  leftWristY: number;
  rightWristY: number;
  timestampMs: number;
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

export class GestureClassifier {
  private mode: Exclude<TrackingMode, 'keyboard'> = 'seated';
  private readonly cfg: GestureConfig;
  private profile: CalibrationProfile | null = null;
  private calAcc: CalibrationAccumulator | null = null;

  private smoothed: SmoothedState | null = null;
  private prevShoulderY: number | null = null;
  private prevLeftWristRelZ: number | null = null;
  private prevRightWristRelZ: number | null = null;
  private prevLeftWristX: number | null = null;
  private prevRightWristX: number | null = null;
  private prevTimestampMs: number | null = null;

  private currentLane: Lane = 0;
  private lastJumpAt = -10_000;
  private lastLeftPunchAt = -10_000;
  private lastRightPunchAt = -10_000;
  private lastAction: ActionType | null = null;
  private lastActionAt = -10_000;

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
    this.prevLeftWristRelZ = null;
    this.prevRightWristRelZ = null;
    this.prevLeftWristX = null;
    this.prevRightWristX = null;
    this.prevTimestampMs = null;
    this.currentLane = 0;
  }

  private extractMetrics(frame: PoseFrame): SmoothedState | null {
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
      leftWristX: lWrist ? mirrorX(lWrist.x) : lsX,
      rightWristX: rWrist ? mirrorX(rWrist.x) : rsX,
      leftWristY: lWrist ? lWrist.y : lShoulder.y,
      rightWristY: rWrist ? rWrist.y : rShoulder.y,
      timestampMs: frame.timestampMs,
    };
  }

  private smooth(raw: SmoothedState): SmoothedState {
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
      leftWristX: this.smoothed.leftWristX * inv + raw.leftWristX * a,
      rightWristX: this.smoothed.rightWristX * inv + raw.rightWristX * a,
      leftWristY: this.smoothed.leftWristY * inv + raw.leftWristY * a,
      rightWristY: this.smoothed.rightWristY * inv + raw.rightWristY * a,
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

  /**
   * Process a single PoseFrame and return current gesture state + discrete events.
   */
  processFrame(frame: PoseFrame | null): GestureSnapshot {
    const events: GestureEvent[] = [];

    if (!frame || frame.landmarks.length < 25) {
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
      };
    }

    const raw = this.extractMetrics(frame);
    if (!raw) {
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
      };
    }

    const lShoulder = frame.landmarks[POSE_LANDMARK.LEFT_SHOULDER];
    const rShoulder = frame.landmarks[POSE_LANDMARK.RIGHT_SHOULDER];
    const confidence = clamp(
      ((lShoulder.visibility ?? 0.9) + (rShoulder.visibility ?? 0.9)) * 0.5,
      0,
      1,
    );

    const s = this.smooth(raw);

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
      const done = elapsed >= this.cfg.calibrationDurationMs && this.calAcc.count >= this.cfg.calibrationMinSamples;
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

    const dtSec = this.prevTimestampMs !== null
      ? Math.max(0.008, (s.timestampMs - this.prevTimestampMs) / 1000)
      : 1 / 30;
    const sw = this.profile.shoulderWidth;
    const offsetXNorm = (s.centerX - this.profile.neutralCenterX) / sw;

    // 1. Lane detection with hysteresis (prevents jitter between lanes)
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

    // 2. Duck / crouch detection (sustained state)
    const isDucking = this.mode === 'standing'
      ? (s.shoulderY - this.profile.neutralShoulderY) > this.cfg.standingDuckThreshold * sw
      : (s.noseY - this.profile.neutralNoseY) > this.cfg.seatedDuckThreshold * sw;

    // 3. Jump detection (with cooldown)
    const shoulderVelY = this.prevShoulderY !== null ? (s.shoulderY - this.prevShoulderY) / dtSec : 0;
    const canJump = s.timestampMs - this.lastJumpAt >= this.cfg.jumpCooldownMs;
    if (canJump && !isDucking) {
      let triggeredJump = false;
      if (this.mode === 'standing') {
        const heightGain = this.profile.neutralShoulderY - s.shoulderY;
        triggeredJump =
          heightGain > this.cfg.standingJumpThreshold * sw &&
          shoulderVelY < -this.cfg.standingJumpVelocity * sw;
      } else {
        const noseGain = this.profile.neutralNoseY - s.noseY;
        const lWrist = frame.landmarks[POSE_LANDMARK.LEFT_WRIST];
        const rWrist = frame.landmarks[POSE_LANDMARK.RIGHT_WRIST];
        const bothHandsUp =
          isVisible(lWrist, 0.35) &&
          isVisible(rWrist, 0.35) &&
          s.leftWristY < s.noseY - 0.05 * sw &&
          s.rightWristY < s.noseY - 0.05 * sw;
        triggeredJump = noseGain > this.cfg.seatedJumpThreshold * sw || bothHandsUp;
      }
      if (triggeredJump) {
        this.lastJumpAt = s.timestampMs;
        this.emit(events, 'JUMP', s.timestampMs);
      }
    }

    // 4. Punch detection (left & right hands independently)
    // In mirrored view, MediaPipe LEFT/RIGHT indices stay anatomically fixed on the person.
    // Because the video is mirrored like looking in a mirror, a player's physical right arm
    // is rendered on the right side of the canvas and corresponds to RIGHT_WRIST in BlazePose.
    this.detectPunchSide(
      'left',
      frame,
      s,
      dtSec,
      sw,
      events,
      POSE_LANDMARK.LEFT_SHOULDER,
      POSE_LANDMARK.LEFT_ELBOW,
      POSE_LANDMARK.LEFT_WRIST,
      s.leftWristRelZ,
      this.prevLeftWristRelZ,
      this.profile.leftWristRelZ,
      s.leftWristX,
      this.prevLeftWristX,
    );

    this.detectPunchSide(
      'right',
      frame,
      s,
      dtSec,
      sw,
      events,
      POSE_LANDMARK.RIGHT_SHOULDER,
      POSE_LANDMARK.RIGHT_ELBOW,
      POSE_LANDMARK.RIGHT_WRIST,
      s.rightWristRelZ,
      this.prevRightWristRelZ,
      this.profile.rightWristRelZ,
      s.rightWristX,
      this.prevRightWristX,
    );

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
    };
  }

  private detectPunchSide(
    side: 'left' | 'right',
    frame: PoseFrame,
    s: SmoothedState,
    dtSec: number,
    sw: number,
    events: GestureEvent[],
    shoulderIdx: number,
    elbowIdx: number,
    wristIdx: number,
    currRelZ: number,
    prevRelZ: number | null,
    neutralRelZ: number,
    currWristX: number,
    prevWristX: number | null,
  ): void {
    const lastAt = side === 'left' ? this.lastLeftPunchAt : this.lastRightPunchAt;
    if (s.timestampMs - lastAt < this.cfg.punchCooldownMs) return;

    const lm = frame.landmarks;
    const wl = frame.worldLandmarks && frame.worldLandmarks.length > wristIdx ? frame.worldLandmarks : lm;
    const shoulder = lm[shoulderIdx];
    const elbow = lm[elbowIdx];
    const wrist = lm[wristIdx];
    if (!isVisible(shoulder, 0.35) || !isVisible(elbow, 0.3) || !isVisible(wrist, 0.3)) return;

    // Require wrist roughly between chest and head height (avoid hip swings / walking arms)
    const wristNearPunchZone = wrist.y < shoulder.y + sw * 0.65 && wrist.y > s.noseY - sw * 0.55;
    if (!wristNearPunchZone) return;

    const angle = computeJointAngleDeg(wl[shoulderIdx], wl[elbowIdx], wl[wristIdx]);
    const depthVel = prevRelZ !== null ? (currRelZ - prevRelZ) / dtSec : 0;
    const forwardReach = neutralRelZ - currRelZ;
    const wristLatSpeed = prevWristX !== null ? Math.abs(currWristX - prevWristX) / dtSec : 0;

    // Trigger when arm snaps forward in depth OR straightens sharply with forward extension
    const sharpForwardThrust =
      depthVel < this.cfg.punchDepthVelocityThreshold &&
      forwardReach > 0.08 &&
      angle >= this.cfg.punchExtensionAngleDeg - 15;

    const clearExtendedPunch =
      angle >= this.cfg.punchExtensionAngleDeg + 14 &&
      forwardReach > 0.14 &&
      wristLatSpeed < 2.2;

    if (sharpForwardThrust || clearExtendedPunch) {
      if (side === 'left') this.lastLeftPunchAt = s.timestampMs;
      else this.lastRightPunchAt = s.timestampMs;
      this.emit(events, side === 'left' ? 'PUNCH_LEFT' : 'PUNCH_RIGHT', s.timestampMs, undefined, clamp(forwardReach * 3, 0.6, 1.4));
    }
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

  private updatePrevState(s: SmoothedState): void {
    this.prevShoulderY = s.shoulderY;
    this.prevLeftWristRelZ = s.leftWristRelZ;
    this.prevRightWristRelZ = s.rightWristRelZ;
    this.prevLeftWristX = s.leftWristX;
    this.prevRightWristX = s.rightWristX;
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
