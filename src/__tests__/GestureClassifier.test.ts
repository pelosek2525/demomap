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

function calibrate(clf: GestureClassifier, startMs = 0): number {
  clf.startCalibration(startMs);
  let t = startMs;
  for (let i = 0; i < 30; i += 1) {
    t += 60;
    clf.processFrame({
      landmarks: makeNeutralLandmarks(),
      worldLandmarks: makeNeutralLandmarks(),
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

  it('mirrors X axis and uses hysteresis when dodging lanes (seated)', () => {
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

    // Move slightly back inside enter threshold but outside exit threshold -> should STAY in lane 1 (hysteresis)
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

  it('supports standing mode dodging, jump with cooldown, and crouch', () => {
    const clf = new GestureClassifier('standing');
    let t = calibrate(clf);

    // Jump upward (shoulders rise sharply)
    let sawJump = false;
    for (let i = 0; i < 4; i += 1) {
      t += 33;
      const s = clf.processFrame({
        landmarks: makeNeutralLandmarks({
          [POSE_LANDMARK.NOSE]: { y: 0.16 },
          [POSE_LANDMARK.LEFT_SHOULDER]: { y: 0.32 },
          [POSE_LANDMARK.RIGHT_SHOULDER]: { y: 0.32 },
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
        [POSE_LANDMARK.NOSE]: { y: 0.14 },
        [POSE_LANDMARK.LEFT_SHOULDER]: { y: 0.30 },
        [POSE_LANDMARK.RIGHT_SHOULDER]: { y: 0.30 },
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

  it('detects left and right punches from forward depth snap and arm extension', () => {
    const clf = new GestureClassifier('seated');
    let t = calibrate(clf);

    // Snap RIGHT arm forward (negative Z toward camera, straight elbow)
    let punchedRight = false;
    for (let i = 0; i < 5; i += 1) {
      t += 33;
      const z = -0.06 * (i + 1);
      const frame: PoseFrame = {
        landmarks: makeNeutralLandmarks({
          [POSE_LANDMARK.RIGHT_ELBOW]: { x: 0.40, y: 0.45, z: z * 0.5 },
          [POSE_LANDMARK.RIGHT_WRIST]: { x: 0.40, y: 0.45, z },
        }),
        worldLandmarks: makeNeutralLandmarks({
          [POSE_LANDMARK.RIGHT_SHOULDER]: { x: -0.18, y: 0.0, z: 0 },
          [POSE_LANDMARK.RIGHT_ELBOW]: { x: -0.18, y: 0.0, z: z * 0.5 },
          [POSE_LANDMARK.RIGHT_WRIST]: { x: -0.18, y: 0.0, z },
        }),
        timestampMs: t,
      };
      const s = clf.processFrame(frame);
      if (s.events.some((e) => e.type === 'PUNCH_RIGHT')) punchedRight = true;
    }
    expect(punchedRight).toBe(true);

    // Snap LEFT arm forward
    let punchedLeft = false;
    for (let i = 0; i < 5; i += 1) {
      t += 33;
      const z = -0.06 * (i + 1);
      const frame: PoseFrame = {
        landmarks: makeNeutralLandmarks({
          [POSE_LANDMARK.LEFT_ELBOW]: { x: 0.60, y: 0.45, z: z * 0.5 },
          [POSE_LANDMARK.LEFT_WRIST]: { x: 0.60, y: 0.45, z },
        }),
        worldLandmarks: makeNeutralLandmarks({
          [POSE_LANDMARK.LEFT_SHOULDER]: { x: 0.18, y: 0.0, z: 0 },
          [POSE_LANDMARK.LEFT_ELBOW]: { x: 0.18, y: 0.0, z: z * 0.5 },
          [POSE_LANDMARK.LEFT_WRIST]: { x: 0.18, y: 0.0, z },
        }),
        timestampMs: t,
      };
      const s = clf.processFrame(frame);
      if (s.events.some((e) => e.type === 'PUNCH_LEFT')) punchedLeft = true;
    }
    expect(punchedLeft).toBe(true);
  });
});
