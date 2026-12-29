import { describe, expect, it } from 'vitest';
import {
  bandedDtwDistance,
  dualImuToVector,
  imuSampleToVector,
  MotionPatternMatcher,
  resampleFrames,
} from '../vision/MotionPatternMatcher';

function makePunchLeftSequence(length = 12, scale = 1.0): number[][] {
  return Array.from({ length }, (_, i) => {
    const t = i / Math.max(1, length - 1);
    const pulse = Math.sin(t * Math.PI) * 3.0 * scale;
    return imuSampleToVector({
      side: 'left',
      ax: pulse,
      ay: 0.2 * pulse,
      az: 0.4 * pulse,
      gx: 1.0 * pulse,
      gy: 0,
      gz: 0,
      timestampMs: i * 16,
    });
  });
}

function makePunchRightSequence(length = 12, scale = 1.0): number[][] {
  return Array.from({ length }, (_, i) => {
    const t = i / Math.max(1, length - 1);
    const pulse = Math.sin(t * Math.PI) * 3.0 * scale;
    return imuSampleToVector({
      side: 'right',
      ax: -pulse,
      ay: 0.2 * pulse,
      az: 0.4 * pulse,
      gx: -1.0 * pulse,
      gy: 0,
      gz: 0,
      timestampMs: i * 16,
    });
  });
}

function makeJumpSequence(length = 14): number[][] {
  return Array.from({ length }, (_, i) => {
    const t = i / Math.max(1, length - 1);
    const ay = Math.sin(t * Math.PI * 2) * 3.4;
    return imuSampleToVector({
      side: 'right',
      ax: 0,
      ay,
      az: 0.1,
      gx: 0,
      gy: 0.5,
      gz: 0,
      timestampMs: i * 16,
    });
  });
}

function makeIdleSequence(length = 14): number[][] {
  return Array.from({ length }, (_, i) =>
    imuSampleToVector({
      side: 'right',
      ax: Math.sin(i * 0.4) * 0.3,
      ay: Math.cos(i * 0.3) * 0.25,
      az: 0.1,
      gx: 0.1,
      gy: 0.1,
      gz: 0,
      timestampMs: i * 16,
    }),
  );
}

function recordPattern(matcher: MotionPatternMatcher, label: 'PUNCH_LEFT' | 'PUNCH_RIGHT' | 'JUMP' | 'IDLE', frames: number[][]): void {
  matcher.startRecording(label, 'joycon');
  for (const f of frames) matcher.pushRecordingFrame(f);
  const tpl = matcher.finishRecording();
  expect(tpl).not.toBeNull();
}

describe('MotionPatternMatcher (DTW)', () => {
  it('resamples sequences cleanly to fixed length', () => {
    const raw = [[0, 1], [10, 5], [20, 9]];
    const res = resampleFrames(raw, 16);
    expect(res).toHaveLength(16);
    expect(res[0]).toEqual([0, 1]);
    expect(res[15]).toEqual([20, 9]);
  });

  it('gives 0 distance for identical sequences and small distance for time-warped copies', () => {
    const a = resampleFrames(makePunchLeftSequence(10, 1.0), 16);
    const b = resampleFrames(makePunchLeftSequence(16, 1.05), 16);
    const c = resampleFrames(makePunchRightSequence(12, 1.0), 16);

    expect(bandedDtwDistance(a, a)).toBeCloseTo(0, 5);
    expect(bandedDtwDistance(a, b)).toBeLessThan(0.5);
    expect(bandedDtwDistance(a, c)).toBeGreaterThan(2.5);
  });

  it('matches time-warped personal motions and rejects IDLE sidesteps', () => {
    const matcher = new MotionPatternMatcher();
    recordPattern(matcher, 'PUNCH_LEFT', makePunchLeftSequence(10, 0.95));
    recordPattern(matcher, 'PUNCH_LEFT', makePunchLeftSequence(14, 1.08));
    recordPattern(matcher, 'PUNCH_RIGHT', makePunchRightSequence(10, 1.0));
    recordPattern(matcher, 'PUNCH_RIGHT', makePunchRightSequence(13, 1.05));
    recordPattern(matcher, 'JUMP', makeJumpSequence(12));
    recordPattern(matcher, 'JUMP', makeJumpSequence(16));
    recordPattern(matcher, 'IDLE', makeIdleSequence(16));
    matcher.setEnabled(true);

    const punchLRes = matcher.classifyWindow(makePunchLeftSequence(18, 1.02), 'joycon', 1000);
    expect(punchLRes.triggeredAction).toBe('PUNCH_LEFT');
    expect(punchLRes.confidence).toBeGreaterThan(0.6);

    const punchRRes = matcher.classifyWindow(makePunchRightSequence(9, 0.96), 'joycon', 1500);
    expect(punchRRes.triggeredAction).toBe('PUNCH_RIGHT');

    const jumpRes = matcher.classifyWindow(makeJumpSequence(14), 'joycon', 2100);
    expect(jumpRes.triggeredAction).toBe('JUMP');

    const idleRes = matcher.classifyWindow(makeIdleSequence(14), 'joycon', 2700);
    expect(idleRes.triggeredAction).toBeNull();
  });

  it('matches dual-hand fused left punch even while right hand stays idle', () => {
    const matcher = new MotionPatternMatcher();
    recordPattern(matcher, 'PUNCH_LEFT', makePunchLeftSequence(12, 1.0));
    matcher.setEnabled(true);

    const dualSeq = Array.from({ length: 14 }, (_, i) => {
      const t = i / 13;
      const pulse = Math.sin(t * Math.PI) * 3.0;
      return dualImuToVector(
        { side: 'left', ax: pulse, ay: 0.2 * pulse, az: 0.4 * pulse, gx: pulse, gy: 0, gz: 0, timestampMs: i * 16 },
        { side: 'right', ax: 0.05, ay: -0.04, az: 0.02, gx: 0.01, gy: 0, gz: 0, timestampMs: i * 16 },
      );
    });

    const res = matcher.classifyWindow(dualSeq, 'joycon', 1000);
    expect(res.triggeredAction).toBe('PUNCH_LEFT');
    expect(res.energy).toBeGreaterThan(0.35);
  });

  it('round-trips JSON profile export/import, rejects malformed JSON, and discards stale 7D joycon templates', () => {
    const matcher = new MotionPatternMatcher();
    recordPattern(matcher, 'PUNCH_LEFT', makePunchLeftSequence(12));
    matcher.setEnabled(true);

    const json = matcher.serializeProfile();
    const fresh = new MotionPatternMatcher();
    expect(fresh.deserializeProfile(json)).toBe(true);
    expect(fresh.isEnabled()).toBe(true);
    expect(fresh.getTemplateCount('PUNCH_LEFT', 'joycon')).toBe(1);

    const stale7D = JSON.stringify({
      version: 2,
      enabled: true,
      templates: [
        {
          id: 'old_7d',
          label: 'PUNCH_LEFT',
          source: 'joycon',
          frames: [
            [0, 0, 0, 0, 0, 0, -1.5],
            [1, 0, 0, 0, 0, 0, -1.5],
          ],
          createdAt: Date.now(),
        },
      ],
    });
    expect(fresh.deserializeProfile(stale7D)).toBe(true);
    expect(fresh.getTemplateCount('PUNCH_LEFT', 'joycon')).toBe(0);
    expect(fresh.isEnabled()).toBe(false);

    expect(fresh.deserializeProfile('not json')).toBe(false);
    expect(fresh.deserializeProfile(JSON.stringify({ version: 1, templates: [] }))).toBe(false);
  });
});
