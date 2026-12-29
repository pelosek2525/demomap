import { describe, expect, it } from 'vitest';
import { NormalizedLandmark, POSE_LANDMARK, PoseFrame } from '../types';
import { GestureClassifier } from '../vision/GestureClassifier';

function makeNeutralLandmarks(overrides: Partial<Record<number, Partial<NormalizedLandmark>>> = {}): NormalizedLandmark[] {
  const lm: NormalizedLandmark[] = Array.from({ length: 33 }, () => ({
    x: 0.5,
    y: 0.5,
    z: 0,
    visibility: 0.95,
  }));
  // Neutral person centered at x=0.5, shoulders at x=0.4/0.6 (sw=0.2), y=0.45
  lm[POSE_LANDMARK.NOSE] = { x: 0.5, y: 0.30, z: -0.1, visibility: 0.98 };
  lm[POSE_LANDMARK.LEFT_SHOULDER] = { x: 0.60, y: 0.45, z: 0, visibility: 0.98 };
  lm[POSE_LANDMARK.RIGHT_SHOULDER] = { x: 0.40, y: 0.45, z: 0, visibility: 0.98 };
  lm[POSE_LANDMARK.LEFT_ELBOW] = { x: 0.66, y: 0.60, z: 0.02, visibility: 0.95 };
  lm[POSE_LANDMARK.RIGHT_ELBOW] = { x: 0.34, y: 0.60, z: 0.02, visibility: 0.95 };
  lm[POSE_LANDMARK.LEFT_WRIST] = { x: 0.66, y: 0.72, z: 0.04, visibility: 0.95 };
  lm[POSE_LANDMARK.RIGHT_WRIST] = { x: 0.34, y: 0.72, z: 0.04, visibility: 0.95 };
  lm[POSE_LANDMARK.LEFT_HIP] = { x: 0.57, y: 0.75, z: 0, visibility: 0.95 };
  lm[POSE_LANDMARK.RIGHT_HIP] = { x: 0.43, y: 0.75, z: 0, visibility: 0.95 };

  for (const [idxStr, patch] of Object.entries(overrides)) {
    const idx = Number(idxStr);
    lm[idx] = { ...lm[idx], ...patch };
  }
  return lm;
}

function calibrate(clf: GestureClassifier, startMs = 0, overrides: Partial<Record<number, Partial<NormalizedLandmark>>> = {}): number {
  clf.startCalibration(startMs);
  let t = startMs;
  for (let i = 0; i < 30; i += 1) {
    t += 60;
    clf.processFrame({
      landmarks: makeNeutralLandmarks(overrides),
      worldLandmarks: makeNeutralLandmarks(overrides),
      timestampMs: t,
    });
  }
  return t;
}

describe('GestureClassifier', () => {
  it('calibrates neutral posture accurately', () => {
    const clf = new GestureClassifier('seated');
    calibrate(clf);
    expect(clf.isCalibrated()).toBe(true);
    expect(clf.isCalibrating()).toBe(false);
    const prof = clf.getProfile();
    expect(prof).not.toBeNull();
    expect(prof!.shoulderWidth).toBeCloseTo(0.2, 2);
    expect(prof!.neutralCenterX).toBeCloseTo(0.5, 2);
  });

  it('mirrors X axis and preserves hysteresis when dodging lanes (seated)', () => {
    const clf = new GestureClassifier('seated');
    let t = calibrate(clf);

    // Physical move RIGHT in raw camera appears at smaller raw X (mirroredX > 0.5)
    let snap = null;
    for (let i = 0; i < 6; i += 1) {
      t += 33;
      snap = clf.processFrame({
        landmarks: makeNeutralLandmarks({
          [POSE_LANDMARK.NOSE]: { x: 0.40 },
          [POSE_LANDMARK.LEFT_SHOULDER]: { x: 0.50 },
          [POSE_LANDMARK.RIGHT_SHOULDER]: { x: 0.30 },
        }),
        timestampMs: t,
      });
    }
    expect(snap!.lane).toBe(1);

    // Stay in lane 1 inside hysteresis deadzone
    for (let i = 0; i < 6; i += 1) {
      t += 33;
      snap = clf.processFrame({
        landmarks: makeNeutralLandmarks({
          [POSE_LANDMARK.NOSE]: { x: 0.46 },
          [POSE_LANDMARK.LEFT_SHOULDER]: { x: 0.56 },
          [POSE_LANDMARK.RIGHT_SHOULDER]: { x: 0.36 },
        }),
        timestampMs: t,
      });
    }
    expect(snap!.lane).toBe(1);

    // Return close to center -> returns to lane 0
    for (let i = 0; i < 10; i += 1) {
      t += 33;
      snap = clf.processFrame({
        landmarks: makeNeutralLandmarks(),
        timestampMs: t,
      });
    }
    expect(snap!.lane).toBe(0);
  });

  it('supports easy standing jump apex without velocity trap, cooldown, and crouch', () => {
    const clf = new GestureClassifier('standing');
    let t = calibrate(clf);

    // Jump apex held slightly above neutral (heightGain > 0.15 * sw = 0.03)
    let sawJump = false;
    for (let i = 0; i < 6; i += 1) {
      t += 33;
      const s = clf.processFrame({
        landmarks: makeNeutralLandmarks({
          [POSE_LANDMARK.NOSE]: { y: 0.25 },
          [POSE_LANDMARK.LEFT_SHOULDER]: { y: 0.40 },
          [POSE_LANDMARK.RIGHT_SHOULDER]: { y: 0.40 },
        }),
        timestampMs: t,
      });
      if (s.events.some((e) => e.type === 'JUMP')) sawJump = true;
    }
    expect(sawJump).toBe(true);

    // Second jump immediately inside cooldown should NOT fire again
    t += 50;
    const cooled = clf.processFrame({
      landmarks: makeNeutralLandmarks({
        [POSE_LANDMARK.NOSE]: { y: 0.20 },
        [POSE_LANDMARK.LEFT_SHOULDER]: { y: 0.35 },
        [POSE_LANDMARK.RIGHT_SHOULDER]: { y: 0.35 },
      }),
      timestampMs: t,
    });
    expect(cooled.events.some((e) => e.type === 'JUMP')).toBe(false);

    // Crouch / duck down
    let duckSnap = null;
    for (let i = 0; i < 8; i += 1) {
      t += 33;
      duckSnap = clf.processFrame({
        landmarks: makeNeutralLandmarks({
          [POSE_LANDMARK.NOSE]: { y: 0.44 },
          [POSE_LANDMARK.LEFT_SHOULDER]: { y: 0.58 },
          [POSE_LANDMARK.RIGHT_SHOULDER]: { y: 0.58 },
        }),
        timestampMs: t,
      });
    }
    expect(duckSnap!.isDucking).toBe(true);
  });

  it('triggers seated jump when both hands are raised above the nose', () => {
    const clf = new GestureClassifier('seated');
    let t = calibrate(clf);
    let jumped = false;
    for (let i = 0; i < 6; i += 1) {
      t += 33;
      const s = clf.processFrame({
        landmarks: makeNeutralLandmarks({
          [POSE_LANDMARK.LEFT_WRIST]: { y: 0.18 },
          [POSE_LANDMARK.RIGHT_WRIST]: { y: 0.18 },
        }),
        timestampMs: t,
      });
      if (s.events.some((e) => e.type === 'JUMP')) jumped = true;
    }
    expect(jumped).toBe(true);
  });

  it('detects punches even when elbow is occluded (low visibility) and with desk-calibrated baseline', () => {
    const clf = new GestureClassifier('seated');
    // Calibrate with hands resting slightly forward on a desk (z=-0.05)
    let t = calibrate(clf, 0, {
      [POSE_LANDMARK.LEFT_WRIST]: { y: 0.56, z: -0.05 },
      [POSE_LANDMARK.RIGHT_WRIST]: { y: 0.56, z: -0.05 },
    });

    // Snap RIGHT arm forward in world Z while elbow visibility is only 0.05 (occluded!)
    let punchedRight = false;
    for (let i = 0; i < 4; i += 1) {
      t += 33;
      const z = -0.10 * (i + 1);
      const frame: PoseFrame = {
        landmarks: makeNeutralLandmarks({
          [POSE_LANDMARK.RIGHT_ELBOW]: { x: 0.40, y: 0.48, z: z * 0.5, visibility: 0.05 },
          [POSE_LANDMARK.RIGHT_WRIST]: { x: 0.40, y: 0.48, z, visibility: 0.85 },
        }),
        worldLandmarks: makeNeutralLandmarks({
          [POSE_LANDMARK.RIGHT_SHOULDER]: { x: -0.18, y: 0.0, z: 0 },
          [POSE_LANDMARK.RIGHT_ELBOW]: { x: -0.18, y: 0.0, z: z * 0.5, visibility: 0.05 },
          [POSE_LANDMARK.RIGHT_WRIST]: { x: -0.18, y: 0.0, z, visibility: 0.85 },
        }),
        timestampMs: t,
      };
      const s = clf.processFrame(frame);
      if (s.events.some((e) => e.type === 'PUNCH_RIGHT')) punchedRight = true;
    }
    expect(punchedRight).toBe(true);
  });

  it('detects fast 2D jab/hook punch even without Z depth change', () => {
    const clf = new GestureClassifier('seated');
    let t = calibrate(clf);

    // Quick upward/sideways jab in 2D image coordinates at chest height
    let punchedLeft = false;
    const xs = [0.66, 0.60, 0.54, 0.48];
    const ys = [0.56, 0.50, 0.44, 0.42];
    for (let i = 0; i < xs.length; i += 1) {
      t += 33;
      const s = clf.processFrame({
        landmarks: makeNeutralLandmarks({
          [POSE_LANDMARK.LEFT_WRIST]: { x: xs[i], y: ys[i], z: 0.0 },
        }),
        timestampMs: t,
      });
      if (s.events.some((e) => e.type === 'PUNCH_LEFT')) punchedLeft = true;
    }
    expect(punchedLeft).toBe(true);
  });

  it('emits PAUSE_GESTURE after holding crossed-arms X or T-pose for 1s and exposes Air Hand Pointer', () => {
    const clf = new GestureClassifier('standing');
    let t = calibrate(clf);

    // Hold crossed arms X over chest for ~1.1s
    let pausedX = false;
    for (let i = 0; i < 36; i += 1) {
      t += 35;
      const s = clf.processFrame({
        landmarks: makeNeutralLandmarks({
          [POSE_LANDMARK.LEFT_WRIST]: { x: 0.50, y: 0.48, visibility: 0.9 },
          [POSE_LANDMARK.RIGHT_WRIST]: { x: 0.51, y: 0.49, visibility: 0.9 },
        }),
        timestampMs: t,
      });
      if (s.events.some((e) => e.type === 'PAUSE_GESTURE')) pausedX = true;
      expect(s.pointer.active).toBe(true);
    }
    expect(pausedX).toBe(true);

    // Cooldown expires, now test T-pose
    t += 2000;
    let pausedT = false;
    for (let i = 0; i < 36; i += 1) {
      t += 35;
      const s = clf.processFrame({
        landmarks: makeNeutralLandmarks({
          [POSE_LANDMARK.LEFT_WRIST]: { x: 0.85, y: 0.45, visibility: 0.9 },
          [POSE_LANDMARK.RIGHT_WRIST]: { x: 0.15, y: 0.45, visibility: 0.9 },
        }),
        timestampMs: t,
      });
      if (s.events.some((e) => e.type === 'PAUSE_GESTURE')) pausedT = true;
    }
    expect(pausedT).toBe(true);
  });
});
