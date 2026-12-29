import {
  ActionType,
  DtwMatchResult,
  GestureDebugMetrics,
  ImuSample,
  MotionLabel,
  MotionProfile,
  MotionSource,
  MotionTemplate,
} from '../types';

export const MOTION_PROFILE_KEY = 'subway_dash_fp_motion_profile_v2';
export const RESAMPLE_LEN = 16;
export const MOTION_LABELS: readonly MotionLabel[] = [
  'PUNCH_LEFT',
  'PUNCH_RIGHT',
  'JUMP',
  'DUCK',
  'IDLE',
];

const ACTION_COOLDOWN_MS: Record<MotionLabel, number> = {
  PUNCH_LEFT: 320,
  PUNCH_RIGHT: 320,
  JUMP: 520,
  DUCK: 450,
  IDLE: 0,
};

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function emptyScores(): Record<MotionLabel, number> {
  return {
    PUNCH_LEFT: 0,
    PUNCH_RIGHT: 0,
    JUMP: 0,
    DUCK: 0,
    IDLE: 0,
  };
}

export function dualImuToVector(left: ImuSample | null, right: ImuSample | null): number[] {
  const gScale = 0.18;
  return [
    left ? left.ax : 0,
    left ? left.ay : 0,
    left ? left.az : 0,
    left ? left.gx * gScale : 0,
    left ? left.gy * gScale : 0,
    left ? left.gz * gScale : 0,
    right ? right.ax : 0,
    right ? right.ay : 0,
    right ? right.az : 0,
    right ? right.gx * gScale : 0,
    right ? right.gy * gScale : 0,
    right ? right.gz * gScale : 0,
  ];
}

export function imuSampleToVector(s: ImuSample): number[] {
  return s.side === 'left' ? dualImuToVector(s, null) : dualImuToVector(null, s);
}

export function poseMetricsToVector(m: GestureDebugMetrics): number[] {
  return [
    m.offsetXNorm,
    m.jumpGainNorm * 3.0,
    m.duckGainNorm * 3.0,
    m.leftWorldRelZ * 2.0,
    m.rightWorldRelZ * 2.0,
    m.leftPunchScore,
    m.rightPunchScore,
  ];
}

function rmsRange(vec: number[], start: number, end: number): number {
  const len = Math.max(0, end - start);
  if (len === 0) return 0;
  let sum = 0;
  for (let i = start; i < end; i += 1) {
    sum += vec[i] * vec[i];
  }
  return Math.sqrt(sum / len);
}

export function frameEnergy(vec: number[]): number {
  if (vec.length === 0) return 0;
  // On 12D dual-hand IMU vectors, take the stronger hand so an idle hand never dilutes a punch
  if (vec.length === 12) {
    return Math.max(rmsRange(vec, 0, 6), rmsRange(vec, 6, 12));
  }
  return rmsRange(vec, 0, vec.length);
}

export function windowEnergy(frames: number[][]): number {
  if (frames.length === 0) return 0;
  let sum = 0;
  for (const f of frames) {
    sum += frameEnergy(f);
  }
  return sum / frames.length;
}

export function euclideanDistance(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return Math.sqrt(sum);
}

/**
 * Linearly resamples a variable-length multi-dimensional sequence to a fixed frame count.
 */
export function resampleFrames(frames: number[][], targetLen = RESAMPLE_LEN): number[][] {
  if (frames.length === 0) return [];
  if (frames.length === 1) {
    return Array.from({ length: targetLen }, () => [...frames[0]]);
  }
  const dims = frames[0].length;
  const out: number[][] = [];
  const lastIdx = frames.length - 1;

  for (let i = 0; i < targetLen; i += 1) {
    const pos = (i / Math.max(1, targetLen - 1)) * lastIdx;
    const lo = Math.floor(pos);
    const hi = Math.min(lastIdx, lo + 1);
    const t = pos - lo;
    const vec = new Array<number>(dims);
    for (let d = 0; d < dims; d += 1) {
      vec[d] = frames[lo][d] * (1 - t) + frames[hi][d] * t;
    }
    out.push(vec);
  }
  return out;
}

/**
 * Fast Sakoe-Chiba banded Dynamic Time Warping distance normalized by sequence length.
 */
export function bandedDtwDistance(seqA: number[][], seqB: number[][], band = 3): number {
  const n = seqA.length;
  const m = seqB.length;
  if (n === 0 || m === 0) return Infinity;
  const w = Math.max(band, Math.abs(n - m));

  const dp: Float64Array[] = Array.from({ length: n + 1 }, () => {
    const row = new Float64Array(m + 1);
    row.fill(Infinity);
    return row;
  });
  dp[0][0] = 0;

  for (let i = 1; i <= n; i += 1) {
    const jStart = Math.max(1, i - w);
    const jEnd = Math.min(m, i + w);
    for (let j = jStart; j <= jEnd; j += 1) {
      const cost = euclideanDistance(seqA[i - 1], seqB[j - 1]);
      const bestPrev = Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
      dp[i][j] = cost + bestPrev;
    }
  }

  return dp[n][m] / Math.max(n, m);
}

interface RecordingSession {
  label: MotionLabel;
  source: MotionSource;
  frames: number[][];
}

interface TimedFrame {
  vec: number[];
  t: number;
}

export class MotionPatternMatcher {
  private templates: MotionTemplate[] = [];
  private enabled = false;
  private recording: RecordingSession | null = null;
  private liveBuffers: Record<MotionSource, TimedFrame[]> = {
    joycon: [],
    camera: [],
  };
  private lastTriggerAt: Record<MotionLabel, number> = {
    PUNCH_LEFT: -10_000,
    PUNCH_RIGHT: -10_000,
    JUMP: -10_000,
    DUCK: -10_000,
    IDLE: -10_000,
  };
  private nextId = 1;

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.saveToStorage();
  }

  getTemplates(source?: MotionSource): MotionTemplate[] {
    return source ? this.templates.filter((t) => t.source === source) : [...this.templates];
  }

  getTemplateCount(label?: MotionLabel, source?: MotionSource): number {
    return this.templates.filter((t) => {
      if (label && t.label !== label) return false;
      if (source && t.source !== source) return false;
      return true;
    }).length;
  }

  hasTrainedLabel(label: MotionLabel, source: MotionSource): boolean {
    return this.getTemplateCount(label, source) > 0;
  }

  isRecording(): boolean {
    return this.recording !== null;
  }

  startRecording(label: MotionLabel, source: MotionSource): void {
    this.recording = { label, source, frames: [] };
  }

  pushRecordingFrame(vec: number[]): void {
    if (!this.recording) return;
    this.recording.frames.push([...vec]);
  }

  cancelRecording(): void {
    this.recording = null;
  }

  finishRecording(): MotionTemplate | null {
    const rec = this.recording;
    this.recording = null;
    if (!rec || rec.frames.length < 6) return null;

    let frames = rec.frames;
    // Trim quiet leading/trailing padding on active actions so templates align tightly
    if (rec.label !== 'IDLE') {
      const energies = frames.map(frameEnergy);
      const peak = Math.max(...energies);
      const thr = Math.max(0.12, peak * 0.22);
      let start = 0;
      let end = frames.length - 1;
      while (start < end && energies[start] < thr) start += 1;
      while (end > start && energies[end] < thr) end -= 1;
      if (end - start >= 4) {
        frames = frames.slice(start, end + 1);
      }
    }

    const resampled = resampleFrames(frames, RESAMPLE_LEN);
    const tpl: MotionTemplate = {
      id: `tpl_${Date.now()}_${this.nextId++}`,
      label: rec.label,
      source: rec.source,
      frames: resampled,
      createdAt: Date.now(),
    };
    this.templates.push(tpl);
    this.saveToStorage();
    return tpl;
  }

  removeTemplatesForLabel(label: MotionLabel, source?: MotionSource): void {
    this.templates = this.templates.filter((t) => {
      if (t.label !== label) return true;
      if (source && t.source !== source) return true;
      return false;
    });
    this.saveToStorage();
  }

  clearAll(): void {
    this.templates = [];
    this.enabled = false;
    this.saveToStorage();
  }

  pushLiveFrame(vec: number[], source: MotionSource, nowMs: number, windowMs = 360): DtwMatchResult {
    const buf = this.liveBuffers[source];
    buf.push({ vec, t: nowMs });
    while (buf.length > 0 && nowMs - buf[0].t > windowMs) {
      buf.shift();
    }
    // Keep at most 28 recent frames to stay <1ms
    if (buf.length > 28) {
      buf.splice(0, buf.length - 28);
    }

    if (buf.length < 5) {
      return {
        label: null,
        confidence: 0,
        scores: emptyScores(),
        energy: windowEnergy(buf.map((f) => f.vec)),
        triggeredAction: null,
      };
    }

    return this.classifyWindow(
      buf.map((f) => f.vec),
      source,
      nowMs,
    );
  }

  classifyWindow(windowFrames: number[][], source: MotionSource, nowMs: number): DtwMatchResult {
    const scores = emptyScores();
    const energy = windowEnergy(windowFrames);
    const sourceTemplates = this.templates.filter((t) => t.source === source);

    if (sourceTemplates.length === 0 || windowFrames.length < 4) {
      return { label: null, confidence: 0, scores, energy, triggeredAction: null };
    }

    const energyFloor = source === 'joycon' ? 0.35 : 0.08;
    const maxAcceptDist = source === 'joycon' ? 3.2 : 2.1;

    const query = resampleFrames(windowFrames, RESAMPLE_LEN);
    const distsByLabel: Partial<Record<MotionLabel, number[]>> = {};

    for (const tpl of sourceTemplates) {
      const dist = bandedDtwDistance(query, tpl.frames, 3);
      if (!distsByLabel[tpl.label]) distsByLabel[tpl.label] = [];
      distsByLabel[tpl.label]!.push(dist);
    }

    let bestLabel: MotionLabel | null = null;
    let bestDist = Infinity;
    let idleDist = Infinity;

    for (const label of MOTION_LABELS) {
      const list = distsByLabel[label];
      if (!list || list.length === 0) continue;
      list.sort((a, b) => a - b);
      // Average best 2 matches when available for rock-solid generalization
      const scoreDist = list.length >= 2 ? (list[0] + list[1]) * 0.5 : list[0];
      scores[label] = clamp(1 - scoreDist / (maxAcceptDist * 1.45), 0, 1);

      if (label === 'IDLE') {
        idleDist = scoreDist;
        continue;
      }
      if (scoreDist < bestDist) {
        bestDist = scoreDist;
        bestLabel = label;
      }
    }

    if (energy < energyFloor || bestLabel === null) {
      return { label: 'IDLE', confidence: scores.IDLE, scores, energy, triggeredAction: null };
    }

    // Must beat IDLE negative class by a clear margin if IDLE templates were recorded
    const beatsIdle = !Number.isFinite(idleDist) || bestDist < idleDist * 0.85;
    const meetsThreshold = bestDist <= maxAcceptDist;
    const confidence = scores[bestLabel];

    let triggeredAction: ActionType | null = null;
    if (this.enabled && beatsIdle && meetsThreshold) {
      const cooldown = ACTION_COOLDOWN_MS[bestLabel];
      if (nowMs - this.lastTriggerAt[bestLabel] >= cooldown) {
        this.lastTriggerAt[bestLabel] = nowMs;
        triggeredAction = bestLabel;
      }
    }

    return {
      label: beatsIdle && meetsThreshold ? bestLabel : 'IDLE',
      confidence,
      scores,
      energy,
      triggeredAction,
    };
  }

  serializeProfile(): string {
    const profile: MotionProfile = {
      version: 2,
      enabled: this.enabled,
      templates: this.templates,
    };
    return JSON.stringify(profile, null, 2);
  }

  deserializeProfile(json: string): boolean {
    try {
      const parsed = JSON.parse(json) as Partial<MotionProfile>;
      if (parsed.version !== 2 || !Array.isArray(parsed.templates)) return false;

      const validTemplates: MotionTemplate[] = [];
      for (const item of parsed.templates) {
        const expectedDim = item?.source === 'joycon' ? 12 : 7;
        if (
          !item ||
          typeof item.id !== 'string' ||
          !MOTION_LABELS.includes(item.label as MotionLabel) ||
          (item.source !== 'joycon' && item.source !== 'camera') ||
          !Array.isArray(item.frames) ||
          item.frames.length < 2 ||
          !Array.isArray(item.frames[0]) ||
          item.frames[0].length !== expectedDim
        ) {
          continue;
        }
        validTemplates.push({
          id: item.id,
          label: item.label as MotionLabel,
          source: item.source,
          frames: item.frames,
          createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now(),
        });
      }

      this.templates = validTemplates;
      this.enabled = Boolean(parsed.enabled) && validTemplates.length > 0;
      this.saveToStorage();
      return true;
    } catch {
      return false;
    }
  }

  loadFromStorage(): void {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return;
      const raw = window.localStorage.getItem(MOTION_PROFILE_KEY);
      if (raw) this.deserializeProfile(raw);
    } catch {
      // ignore storage errors
    }
  }

  saveToStorage(): void {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return;
      window.localStorage.setItem(MOTION_PROFILE_KEY, this.serializeProfile());
    } catch {
      // ignore storage errors
    }
  }
}
