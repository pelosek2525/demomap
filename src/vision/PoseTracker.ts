import {
  DrawingUtils,
  FilesetResolver,
  NormalizedLandmark as MpLandmark,
  PoseLandmarker,
} from '@mediapipe/tasks-vision';
import {
  ActionType,
  GestureSnapshot,
  POSE_LANDMARK,
  PoseFrame,
  TrackingMode,
} from '../types';
import { GestureClassifier } from './GestureClassifier';

const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

export type CameraState = 'idle' | 'loading' | 'ready' | 'error';

export interface PoseTrackerCallbacks {
  onGesture: (snapshot: GestureSnapshot) => void;
  onStatusChange: (state: CameraState, message: string) => void;
}

export class PoseTracker {
  private landmarker: PoseLandmarker | null = null;
  private stream: MediaStream | null = null;
  private video: HTMLVideoElement;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private drawingUtils: DrawingUtils | null = null;

  private readonly classifier: GestureClassifier;
  private readonly callbacks: PoseTrackerCallbacks;

  private running = false;
  private state: CameraState = 'idle';
  private lastVideoTime = -1;
  private lastTimestampMs = 0;
  private delegateUsed: 'GPU' | 'CPU' = 'GPU';
  private lastSnapshot: GestureSnapshot | null = null;
  private flashAction: { type: ActionType; until: number } | null = null;

  constructor(callbacks: PoseTrackerCallbacks, mode: Exclude<TrackingMode, 'keyboard'> = 'seated') {
    this.callbacks = callbacks;
    this.classifier = new GestureClassifier(mode);
    this.video = document.createElement('video');
    this.video.playsInline = true;
    this.video.muted = true;
    this.video.autoplay = true;
  }

  getClassifier(): GestureClassifier {
    return this.classifier;
  }

  getState(): CameraState {
    return this.state;
  }

  getDelegate(): 'GPU' | 'CPU' {
    return this.delegateUsed;
  }

  isRunning(): boolean {
    return this.running && this.state === 'ready';
  }

  setMode(mode: Exclude<TrackingMode, 'keyboard'>): void {
    this.classifier.setMode(mode);
  }

  setOutputCanvas(canvas: HTMLCanvasElement | null): void {
    this.canvas = canvas;
    if (canvas) {
      this.ctx = canvas.getContext('2d');
      this.drawingUtils = this.ctx ? new DrawingUtils(this.ctx) : null;
    } else {
      this.ctx = null;
      this.drawingUtils = null;
    }
  }

  startCalibration(): void {
    this.classifier.startCalibration(performance.now());
  }

  private setStatus(state: CameraState, message: string): void {
    this.state = state;
    this.callbacks.onStatusChange(state, message);
  }

  async start(): Promise<boolean> {
    if (this.running && this.state === 'ready') return true;
    this.setStatus('loading', 'Připojuji kameru…');

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.setStatus('error', 'Prohlížeč nepodporuje webkameru.');
      return false;
    }

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 640 },
          height: { ideal: 480 },
          facingMode: 'user',
        },
        audio: false,
      });
      this.video.srcObject = this.stream;
      await this.video.play();
    } catch (err) {
      const msg = err instanceof Error && err.name === 'NotAllowedError'
        ? 'Přístup ke kameře byl zamítnut.'
        : 'Webkameru se nepodařilo spustit.';
      this.setStatus('error', msg);
      return false;
    }

    this.setStatus('loading', 'Načítám MediaPipe kostru…');

    if (!this.landmarker) {
      try {
        const vision = await FilesetResolver.forVisionTasks('/mediapipe/wasm');
        try {
          this.landmarker = await PoseLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath: MODEL_URL,
              delegate: 'GPU',
            },
            runningMode: 'VIDEO',
            numPoses: 1,
            minPoseDetectionConfidence: 0.5,
            minPosePresenceConfidence: 0.5,
            minTrackingConfidence: 0.5,
          });
          this.delegateUsed = 'GPU';
        } catch {
          // Graceful fallback to CPU XNNPACK delegate
          this.landmarker = await PoseLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath: MODEL_URL,
              delegate: 'CPU',
            },
            runningMode: 'VIDEO',
            numPoses: 1,
            minPoseDetectionConfidence: 0.5,
            minPosePresenceConfidence: 0.5,
            minTrackingConfidence: 0.5,
          });
          this.delegateUsed = 'CPU';
        }
      } catch (err) {
        console.error('[PoseTracker] MediaPipe init failed:', err);
        this.stopStream();
        this.setStatus('error', 'Nepodařilo se načíst MediaPipe model.');
        return false;
      }
    }

    this.running = true;
    this.lastVideoTime = -1;
    this.setStatus('ready', `Kamera aktivní (${this.delegateUsed})`);
    return true;
  }

  private stopStream(): void {
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    this.video.srcObject = null;
  }

  stop(): void {
    this.running = false;
    this.stopStream();
    this.setStatus('idle', 'Kamera vypnuta');
  }

  dispose(): void {
    this.stop();
    if (this.landmarker) {
      this.landmarker.close();
      this.landmarker = null;
    }
  }

  /**
   * Call once per animation frame; processes webcam only when a fresh video frame arrives.
   */
  tick(nowMs: number): void {
    if (!this.running || !this.landmarker || this.video.readyState < 2) {
      return;
    }

    const currentTime = this.video.currentTime;
    if (currentTime === this.lastVideoTime) {
      return;
    }
    this.lastVideoTime = currentTime;

    const timestampMs = Math.max(nowMs, this.lastTimestampMs + 1);
    this.lastTimestampMs = timestampMs;

    let result;
    try {
      result = this.landmarker.detectForVideo(this.video, timestampMs);
    } catch {
      return;
    }

    const landmarks = result.landmarks?.[0];
    const worldLandmarks = result.worldLandmarks?.[0];
    const frame: PoseFrame | null = landmarks
      ? { landmarks, worldLandmarks, timestampMs }
      : null;

    const snapshot = this.classifier.processFrame(frame);
    this.lastSnapshot = snapshot;

    if (snapshot.events.length > 0) {
      this.flashAction = {
        type: snapshot.events[snapshot.events.length - 1].type,
        until: timestampMs + 420,
      };
    }

    this.drawOverlay(landmarks ?? null, snapshot, timestampMs);
    this.callbacks.onGesture(snapshot);
  }

  getLastSnapshot(): GestureSnapshot | null {
    return this.lastSnapshot;
  }

  private drawOverlay(
    landmarks: MpLandmark[] | null,
    snapshot: GestureSnapshot,
    nowMs: number,
  ): void {
    const canvas = this.canvas;
    const ctx = this.ctx;
    if (!canvas || !ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.save();
    ctx.clearRect(0, 0, w, h);

    // Draw mirrored webcam feed
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(this.video, 0, 0, w, h);

    // Slight dark tint so skeleton pops cleanly
    ctx.fillStyle = 'rgba(12, 24, 42, 0.22)';
    ctx.fillRect(0, 0, w, h);

    // Draw MediaPipe 33-point skeleton in mirrored canvas space
    if (landmarks && this.drawingUtils) {
      this.drawingUtils.drawConnectors(landmarks, PoseLandmarker.POSE_CONNECTIONS, {
        color: '#53E8FF',
        lineWidth: 2.5,
      });
      this.drawingUtils.drawLandmarks(landmarks, {
        color: '#FFC800',
        fillColor: '#132238',
        radius: 3.2,
        lineWidth: 1.5,
      });

      // Highlight wrists when punching
      const leftWrist = landmarks[POSE_LANDMARK.LEFT_WRIST];
      const rightWrist = landmarks[POSE_LANDMARK.RIGHT_WRIST];
      const punchLeft = this.flashAction && nowMs < this.flashAction.until && this.flashAction.type === 'PUNCH_LEFT';
      const punchRight = this.flashAction && nowMs < this.flashAction.until && this.flashAction.type === 'PUNCH_RIGHT';

      if (punchLeft && leftWrist) {
        ctx.beginPath();
        ctx.arc(leftWrist.x * w, leftWrist.y * h, 14, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 86, 48, 0.72)';
        ctx.fill();
        ctx.strokeStyle = '#FFC800';
        ctx.lineWidth = 3;
        ctx.stroke();
      }
      if (punchRight && rightWrist) {
        ctx.beginPath();
        ctx.arc(rightWrist.x * w, rightWrist.y * h, 14, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 86, 48, 0.72)';
        ctx.fill();
        ctx.strokeStyle = '#FFC800';
        ctx.lineWidth = 3;
        ctx.stroke();
      }
    }

    ctx.restore();

    // Draw non-mirrored UI guide lines on top (3 lanes + calibration line)
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.setLineDash([5, 5]);
    ctx.lineWidth = 1.5;
    for (const ratio of [0.33, 0.67]) {
      ctx.beginPath();
      ctx.moveTo(w * ratio, 0);
      ctx.lineTo(w * ratio, h);
      ctx.stroke();
    }

    // Highlight active lane column gently
    const laneIdx = snapshot.lane + 1; // 0, 1, 2
    ctx.fillStyle = 'rgba(83, 214, 43, 0.16)';
    ctx.fillRect((w / 3) * laneIdx, 0, w / 3, h);

    // Calibration horizontal baseline reference
    const profile = this.classifier.getProfile();
    if (profile) {
      const y = (profile.mode === 'standing' ? profile.neutralShoulderY : profile.neutralNoseY) * h;
      ctx.strokeStyle = 'rgba(255, 200, 0, 0.75)';
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    // Action badge drawn crisply inside viewfinder
    if (this.flashAction && nowMs < this.flashAction.until) {
      const labelMap: Record<ActionType, string> = {
        LANE_LEFT: '← VLEVO',
        LANE_RIGHT: 'VPRAVO →',
        JUMP: '↑ SKOK!',
        DUCK: '↓ PODŘEP',
        PUNCH_LEFT: '👊 LEVÁ!',
        PUNCH_RIGHT: '👊 PRAVÁ!',
        PAUSE_GESTURE: '⏸ PAUZA!',
      };
      ctx.fillStyle = '#FFC800';
      ctx.strokeStyle = '#132238';
      ctx.lineWidth = 3;
      ctx.font = '900 18px Rubik, sans-serif';
      ctx.textAlign = 'center';
      ctx.strokeText(labelMap[this.flashAction.type], w * 0.5, 28);
      ctx.fillText(labelMap[this.flashAction.type], w * 0.5, 28);
    }

    ctx.restore();
  }
}
