import { AudioEngine } from '../audio/AudioEngine';
import { InputManager } from '../input/InputManager';
import { JoyConManager } from '../input/JoyConManager';
import {
  ActionType,
  CoinData,
  DtwMatchResult,
  GamePhase,
  GestureSnapshot,
  HudSnapshot,
  ImuSample,
  JoyConStatus,
  LANE_X,
  Lane,
  MotionLabel,
  MotionSource,
  ObstacleData,
  PopupEvent,
  PunchSide,
  TrackingMode,
} from '../types';
import {
  dualImuToVector,
  MotionPatternMatcher,
  poseMetricsToVector,
} from '../vision/MotionPatternMatcher';
import { PoseTracker } from '../vision/PoseTracker';
import { resolveCollisions } from './CollisionSystem';
import { SceneManager } from './SceneManager';
import { generateObstacleRow, getZoneForDistance, nextRowGap } from './trackPatterns';

const BEST_SCORE_KEY = 'subway_dash_fp_best_score';
const MAX_LIVES = 3;
const BASE_SPEED = 8.2;
const MAX_SPEED = 18.0;
const GRAVITY = 19.0;
const JUMP_VELOCITY = 11.2;
const PUNCH_WINDOW_SEC = 0.45;
const INVULN_SEC = 1.35;

export interface GameEngineCallbacks {
  onHudUpdate: (hud: HudSnapshot) => void;
  onPopup: (popup: PopupEvent) => void;
  onDamageFlash: () => void;
  onGesturePreview: (snapshot: GestureSnapshot) => void;
  onCameraStatus: (state: 'idle' | 'loading' | 'ready' | 'error', message: string) => void;
  onJoyConStatus?: (status: JoyConStatus) => void;
  onJoyConAction?: (text: string, side?: PunchSide) => void;
  onDtwMatch?: (match: DtwMatchResult, source: MotionSource) => void;
}

export class GameEngine {
  private readonly scene: SceneManager;
  private readonly audio: AudioEngine;
  private readonly input: InputManager;
  private readonly tracker: PoseTracker;
  private readonly joyCon: JoyConManager;
  private readonly matcher: MotionPatternMatcher;
  private readonly callbacks: GameEngineCallbacks;

  private phase: GamePhase = 'menu';
  private mode: TrackingMode = 'keyboard';
  private lane: Lane = 0;
  private feetY = 0;
  private velY = 0;
  private speed = BASE_SPEED;
  private speedMultiplier = 1.0;
  private debugMode = false;
  private debugHits = 0;
  private distance = 0;
  private score = 0;
  private bestScore = 0;
  private isNewRecord = false;
  private coinsCollected = 0;
  private smashedCount = 0;
  private combo = 1;
  private comboTimer = 0;
  private lives = MAX_LIVES;
  private punchTimer = 0;
  private lastPunchSide: PunchSide = 'right';
  private invulnTimer = 0;
  private runPhase = 0;
  private elapsedSec = 0;
  private nextSpawnDistance = 26;
  private nextEntityId = 1;
  private nextPopupId = 1;
  private cameraStatusText = 'Klávesnice aktivní';
  private modalOpen = false;
  private latestImu: Record<PunchSide, ImuSample | null> = { left: null, right: null };
  private lastImuFusionMs = 0;
  private joyConDuckHeld: Record<PunchSide, boolean> = { left: false, right: false };
  private dtwDuckTimer = 0;
  private recordingTimer: number | null = null;
  private lastDtwEmitMs = 0;

  private obstacles: ObstacleData[] = [];
  private coins: CoinData[] = [];
  private rafId: number | null = null;
  private lastFrameMs = 0;
  private hudEmitAccum = 0;

  constructor(scene: SceneManager, audio: AudioEngine, callbacks: GameEngineCallbacks) {
    this.scene = scene;
    this.audio = audio;
    this.callbacks = callbacks;

    this.matcher = new MotionPatternMatcher();
    this.matcher.loadFromStorage();

    try {
      const saved = window.localStorage.getItem(BEST_SCORE_KEY);
      if (saved) this.bestScore = Math.max(0, Number.parseInt(saved, 10) || 0);
    } catch {
      this.bestScore = 0;
    }

    this.input = new InputManager({
      onLaneTarget: (lane) => {
        if (this.phase !== 'playing') return;
        this.lane = lane;
        this.audio.playDodge();
      },
      onJumpRequest: () => {
        if (this.phase !== 'playing') return;
        this.tryJump();
      },
      onPunch: (side) => {
        if (this.phase !== 'playing') return;
        this.triggerPunch(side);
      },
      onRecalibrate: () => {
        if (this.mode !== 'keyboard' && (this.phase === 'playing' || this.phase === 'paused' || this.phase === 'calibrating')) {
          this.startCalibrationPhase();
        }
      },
      onTogglePause: () => {
        if (this.phase === 'playing') this.setPhase('paused');
        else if (this.phase === 'paused') this.setPhase('playing');
      },
      onToggleDebug: () => {
        this.toggleDebugMode();
      },
      onSpeedStep: (delta) => {
        if (this.debugMode) {
          this.adjustSpeedMultiplier(delta);
        }
      },
    });
    this.input.attach();

    this.joyCon = new JoyConManager({
      onStatusChange: (status) => {
        this.callbacks.onJoyConStatus?.(status);
        this.emitHud();
      },
      onImuSample: (sample) => {
        this.latestImu[sample.side] = sample;
        const otherSide: PunchSide = sample.side === 'left' ? 'right' : 'left';
        const other = this.latestImu[otherSide];
        if (other && sample.timestampMs - other.timestampMs > 220) {
          this.latestImu[otherSide] = null;
        }

        // Fuse both hands into a steady ~60 Hz 12D stream so L/R packets never interleave at 120 Hz
        let latestMatch: DtwMatchResult | null = null;
        if (sample.timestampMs - this.lastImuFusionMs >= 15) {
          this.lastImuFusionMs = sample.timestampMs;
          const vec = dualImuToVector(this.latestImu.left, this.latestImu.right);
          if (this.matcher.isRecording()) {
            this.matcher.pushRecordingFrame(vec);
          }
          const match = this.matcher.pushLiveFrame(vec, 'joycon', sample.timestampMs);
          latestMatch = match;
          if (this.phase === 'playing' && match.triggeredAction) {
            this.dispatchMotionAction(match.triggeredAction);
            this.callbacks.onJoyConAction?.(
              `✨ DTW: ${match.triggeredAction} (${Math.round(match.confidence * 100)}%)`,
              match.triggeredAction === 'PUNCH_LEFT'
                ? 'left'
                : match.triggeredAction === 'PUNCH_RIGHT'
                  ? 'right'
                  : undefined,
            );
          }
        }

        if (sample.timestampMs - this.lastDtwEmitMs > 50) {
          this.lastDtwEmitMs = sample.timestampMs;
          if (latestMatch) {
            this.callbacks.onDtwMatch?.(latestMatch, 'joycon');
          }
          this.callbacks.onJoyConStatus?.(this.joyCon.getStatus());
        }
      },
      onBuiltinPunch: (side, peakG) => {
        const text =
          side === 'left'
            ? `🥊 LEVÁ RÁNA (${peakG.toFixed(1)} G)`
            : `🥊 PRAVÁ RÁNA (${peakG.toFixed(1)} G)`;
        this.callbacks.onJoyConAction?.(text, side);

        if (this.phase === 'menu' || this.phase === 'calibrating') {
          this.joyCon.rumbleConfirm();
          return;
        }

        // Skip built-in punch for a side if user actively trained DTW patterns for it
        const label: MotionLabel = side === 'left' ? 'PUNCH_LEFT' : 'PUNCH_RIGHT';
        if (this.matcher.isEnabled() && this.matcher.hasTrainedLabel(label, 'joycon')) {
          return;
        }
        if (this.phase === 'playing') {
          this.triggerPunch(side);
        }
      },
      onPauseOrStartButton: () => {
        if (this.modalOpen) return;
        this.callbacks.onJoyConAction?.('⏯ PAUZA / START');
        if (this.phase === 'playing') this.setPhase('paused');
        else if (this.phase === 'paused') this.setPhase('playing');
        else if (this.phase === 'menu' || this.phase === 'calibrating' || this.phase === 'gameover') {
          this.startRun();
        }
      },
      onConfirmOrJumpButton: () => {
        if (this.modalOpen) return;
        this.callbacks.onJoyConAction?.('⬆ SKOK / POTVRZENÍ');
        if (this.phase === 'playing') {
          this.tryJump();
        } else if (this.phase === 'menu' || this.phase === 'gameover' || this.phase === 'calibrating') {
          this.startRun();
        } else if (this.phase === 'paused') {
          this.setPhase('playing');
        }
      },
      onDuckHold: (side, held) => {
        const wasHeld = this.joyConDuckHeld.left || this.joyConDuckHeld.right;
        this.joyConDuckHeld[side] = held;
        const nowHeld = this.joyConDuckHeld.left || this.joyConDuckHeld.right;
        if (nowHeld && !wasHeld) {
          this.callbacks.onJoyConAction?.('⬇ PODŘEP');
        }
        this.input.setExternalDuckHeld(nowHeld || this.dtwDuckTimer > 0);
      },
      onLaneButton: (laneDir) => {
        if (this.modalOpen) return;
        this.callbacks.onJoyConAction?.(laneDir < 0 ? '⬅ PRUH VLEVO' : '➡ PRUH VPRAVO');
        if (this.phase !== 'playing') return;
        const next = Math.max(-1, Math.min(1, this.lane + laneDir)) as Lane;
        if (next !== this.lane) {
          this.lane = next;
          this.audio.playDodge();
        }
      },
    });

    this.tracker = new PoseTracker(
      {
        onGesture: (snap) => {
          this.callbacks.onGesturePreview(snap);

          // Feed camera metrics into DTW when no Joy-Con is connected
          if (snap.debugMetrics && !this.joyCon.hasAnyConnected()) {
            const vec = poseMetricsToVector(snap.debugMetrics);
            if (this.matcher.isRecording()) {
              this.matcher.pushRecordingFrame(vec);
            }
            const match = this.matcher.pushLiveFrame(vec, 'camera', performance.now());
            this.callbacks.onDtwMatch?.(match, 'camera');
            if (this.phase === 'playing' && match.triggeredAction) {
              this.dispatchMotionAction(match.triggeredAction);
            }
          }

          if (this.phase === 'playing' && this.mode !== 'keyboard') {
            this.input.applyGestureSnapshot(snap, true, {
              suppressLeftPunch: this.joyCon.hasSideConnected('left'),
              suppressRightPunch: this.joyCon.hasSideConnected('right'),
            });
          }
        },
        onStatusChange: (state, msg) => {
          this.cameraStatusText = msg;
          this.callbacks.onCameraStatus(state, msg);
          this.emitHud();
        },
      },
      'seated',
    );
  }

  getTracker(): PoseTracker {
    return this.tracker;
  }

  getPhase(): GamePhase {
    return this.phase;
  }

  getMode(): TrackingMode {
    return this.mode;
  }

  startLoop(): void {
    if (this.rafId !== null) return;
    this.lastFrameMs = performance.now();
    this.seedInitialSceneryRun();
    this.emitHud();

    const loop = (nowMs: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (nowMs - this.lastFrameMs) / 1000));
      this.lastFrameMs = nowMs;
      this.update(dt, nowMs);
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  async selectMode(mode: TrackingMode): Promise<void> {
    this.mode = mode;
    this.audio.unlock();

    if (mode === 'keyboard') {
      this.tracker.stop();
      this.cameraStatusText = 'Klávesnice aktivní';
      if (this.phase === 'calibrating') {
        this.setPhase('menu');
      }
      this.emitHud();
      return;
    }

    this.tracker.setMode(mode);
    const ok = await this.tracker.start();
    if (ok) {
      this.startCalibrationPhase();
    } else {
      this.emitHud();
    }
  }

  startCalibrationPhase(): void {
    if (this.mode === 'keyboard') return;
    this.setPhase('calibrating');
    this.tracker.startCalibration();
  }

  startRun(): void {
    this.audio.unlock();
    this.lane = 0;
    this.feetY = 0;
    this.velY = 0;
    this.speed = BASE_SPEED * this.speedMultiplier;
    this.distance = 0;
    this.score = 0;
    this.isNewRecord = false;
    this.coinsCollected = 0;
    this.smashedCount = 0;
    this.debugHits = 0;
    this.combo = 1;
    this.comboTimer = 0;
    this.lives = MAX_LIVES;
    this.punchTimer = 0;
    this.invulnTimer = 0;
    this.runPhase = 0;
    this.obstacles = [];
    this.coins = [];
    this.nextSpawnDistance = 28;
    this.input.reset();
    this.scene.resetWorld();

    // Seed initial ahead rows immediately so player sees trains, crates & coins right away
    this.spawnAheadUpTo(180);
    this.setPhase('playing');
    this.emitHud();
  }

  toggleDebugMode(): boolean {
    this.debugMode = !this.debugMode;
    this.emitHud();
    return this.debugMode;
  }

  setDebugMode(enabled: boolean): void {
    this.debugMode = enabled;
    this.emitHud();
  }

  adjustSpeedMultiplier(delta: number): void {
    const next = Math.round((this.speedMultiplier + delta) * 100) / 100;
    this.speedMultiplier = Math.max(0.5, Math.min(1.8, next));
    this.emitHud();
  }

  playUiConfirm(): void {
    this.audio.unlock();
    this.audio.playCoin(3);
    this.joyCon.rumbleConfirm();
  }

  async connectJoyCon(): Promise<boolean> {
    this.audio.unlock();
    const ok = await this.joyCon.connect();
    this.emitHud();
    return ok;
  }

  getJoyConStatus(): JoyConStatus {
    return this.joyCon.getStatus();
  }

  getMotionMatcher(): MotionPatternMatcher {
    return this.matcher;
  }

  getActiveMotionSource(): MotionSource {
    return this.joyCon.hasAnyConnected() ? 'joycon' : 'camera';
  }

  setModalOpen(open: boolean): void {
    this.modalOpen = open;
  }

  setDtwEnabled(enabled: boolean): void {
    this.matcher.setEnabled(enabled);
    this.emitHud();
  }

  clearPatternLabel(label: MotionLabel): void {
    this.matcher.removeTemplatesForLabel(label);
    this.emitHud();
  }

  exportMotionProfile(): string {
    return this.matcher.serializeProfile();
  }

  importMotionProfile(json: string): boolean {
    const ok = this.matcher.deserializeProfile(json);
    this.emitHud();
    return ok;
  }

  /**
   * Timed 1-2-3 guided recording of a personal motion pattern (prep → capture → save).
   */
  startPatternCapture(
    label: MotionLabel,
    onStage: (stage: 'prep' | 'recording' | 'done' | 'failed', remainingMs: number) => void,
  ): void {
    if (this.recordingTimer !== null) {
      window.clearInterval(this.recordingTimer);
      this.recordingTimer = null;
    }
    this.matcher.cancelRecording();

    const source = this.getActiveMotionSource();
    const prepMs = 850;
    const captureMs = label === 'IDLE' ? 2200 : 1200;
    const startMs = performance.now();
    let recordingStarted = false;

    this.audio.unlock();
    onStage('prep', prepMs);

    this.recordingTimer = window.setInterval(() => {
      const elapsed = performance.now() - startMs;
      if (elapsed < prepMs) {
        onStage('prep', Math.max(0, prepMs - elapsed));
        return;
      }

      if (!recordingStarted) {
        recordingStarted = true;
        this.matcher.startRecording(label, source);
        this.joyCon.rumbleConfirm();
        this.audio.playDodge();
      }

      const recElapsed = elapsed - prepMs;
      if (recElapsed < captureMs) {
        onStage('recording', Math.max(0, captureMs - recElapsed));
        return;
      }

      if (this.recordingTimer !== null) {
        window.clearInterval(this.recordingTimer);
        this.recordingTimer = null;
      }
      const saved = this.matcher.finishRecording();
      if (saved) {
        this.audio.playCoin(5);
        this.joyCon.rumbleSmash();
        onStage('done', 0);
      } else {
        onStage('failed', 0);
      }
      this.emitHud();
    }, 60);
  }

  private dispatchMotionAction(action: ActionType): void {
    switch (action) {
      case 'PUNCH_LEFT':
        this.triggerPunch('left');
        break;
      case 'PUNCH_RIGHT':
        this.triggerPunch('right');
        break;
      case 'JUMP':
        this.tryJump();
        break;
      case 'DUCK':
        this.dtwDuckTimer = 0.65;
        this.input.setExternalDuckHeld(true);
        break;
      default:
        break;
    }
  }

  resume(): void {
    if (this.phase === 'paused') {
      this.setPhase('playing');
    }
  }

  pause(): void {
    if (this.phase === 'playing') {
      this.setPhase('paused');
    }
  }

  returnToMenu(): void {
    this.setPhase('menu');
    this.emitHud();
  }

  toggleMute(): boolean {
    this.audio.unlock();
    const muted = this.audio.toggleMute();
    this.emitHud();
    return muted;
  }

  private setPhase(phase: GamePhase): void {
    this.phase = phase;
    this.input.setGameplayEnabled(phase === 'playing');
    this.emitHud();
  }

  private tryJump(): void {
    if (this.feetY <= 0.04) {
      this.velY = JUMP_VELOCITY;
      this.feetY = 0.05;
      this.input.consumeJumpBuffer();
      this.audio.playJump();
    }
  }

  private triggerPunch(side: PunchSide): void {
    this.punchTimer = PUNCH_WINDOW_SEC;
    this.lastPunchSide = side;
    this.scene.triggerPunch(side);
    this.audio.playPunchSwing();
  }

  private seedInitialSceneryRun(): void {
    this.obstacles = [];
    this.coins = [];
    this.nextSpawnDistance = 28;
    this.spawnAheadUpTo(170);
  }

  private spawnAheadUpTo(maxAheadDist: number): void {
    while (this.nextSpawnDistance < maxAheadDist) {
      const z = -(this.nextSpawnDistance - this.distance);
      const row = generateObstacleRow(this.nextSpawnDistance);

      for (const spec of row.obstacles) {
        this.obstacles.push({
          id: this.nextEntityId++,
          type: spec.type,
          lane: spec.lane,
          z,
          length: spec.length,
          speed: spec.speed,
          variant: spec.variant,
          smashed: false,
          hitPlayer: false,
        });
      }

      for (const coin of row.coins) {
        this.coins.push({
          id: this.nextEntityId++,
          lane: coin.lane,
          z: z + coin.zOffset,
          y: coin.y,
          collected: false,
        });
      }

      this.nextSpawnDistance += nextRowGap(this.speed);
    }
  }

  private update(dt: number, nowMs: number): void {
    this.elapsedSec += dt;

    // Always run camera tracker when active (menu, calibrating, playing)
    if (this.mode !== 'keyboard' && this.tracker.isRunning()) {
      this.tracker.tick(nowMs);
    }

    if (this.phase === 'paused') {
      return;
    }

    if (this.phase === 'menu' || this.phase === 'calibrating' || this.phase === 'gameover') {
      // Atmospheric live attract-mode glide down the sunlit metro tracks!
      const attractSpeed = this.phase === 'gameover' ? 0 : 9.5;
      const scroll = attractSpeed * dt;
      if (scroll > 0) {
        this.distance += scroll;
        this.runPhase += dt * 4.5;
        this.scene.updateChunks(scroll, this.distance);
        this.advanceEntities(scroll, dt);
        this.spawnAheadUpTo(this.distance + 210);
      }
      this.scene.syncObstacles(this.obstacles);
      this.scene.syncCoins(this.coins, this.elapsedSec);
      this.scene.particles.update(dt, attractSpeed);
      this.scene.updateCamera(
        dt,
        Math.sin(this.elapsedSec * 0.45) * 1.1,
        0,
        false,
        attractSpeed,
        this.runPhase,
        false,
      );
      this.scene.render();
      return;
    }

    // Active gameplay update
    this.input.tick(dt);

    // Gentle square-root speed progression from 8.2 → 18 m/s × debug multiplier
    const rawTarget = Math.min(MAX_SPEED, BASE_SPEED + Math.sqrt(this.distance) * 0.16);
    const targetSpeed = rawTarget * this.speedMultiplier;
    this.speed += (targetSpeed - this.speed) * Math.min(1, dt * 1.8);

    const scroll = this.speed * dt;
    this.distance += scroll;
    this.score += Math.round(scroll * this.combo * 0.9);
    this.runPhase += dt * (6.2 + (this.speed - BASE_SPEED) * 0.25);

    // Combo decay
    if (this.combo > 1) {
      this.comboTimer -= dt;
      if (this.comboTimer <= 0) {
        this.combo = 1;
      }
    }

    if (this.punchTimer > 0) this.punchTimer = Math.max(0, this.punchTimer - dt);
    if (this.invulnTimer > 0) this.invulnTimer = Math.max(0, this.invulnTimer - dt);

    // Jump physics + buffered jump on landing
    if (this.feetY > 0 || this.velY > 0) {
      this.velY -= GRAVITY * dt;
      this.feetY += this.velY * dt;
      if (this.feetY <= 0) {
        this.feetY = 0;
        this.velY = 0;
        if (this.input.hasBufferedJump()) {
          this.tryJump();
        }
      }
    }

    const isDucking = this.input.isDucking();
    this.scene.updateChunks(scroll, this.distance);
    this.advanceEntities(scroll, dt);
    this.spawnAheadUpTo(this.distance + 220);

    // Update camera BEFORE collision check so player X matches smooth lane spring
    this.scene.updateCamera(
      dt,
      LANE_X[this.lane],
      this.feetY,
      isDucking,
      this.speed,
      this.runPhase,
      true,
    );

    // Collision resolution
    const outcome = resolveCollisions(
      {
        lane: this.lane,
        x: this.scene.getPlayerX(),
        feetY: this.feetY,
        isDucking,
        punchTimer: this.punchTimer,
        invulnTimer: this.invulnTimer,
      },
      this.obstacles,
      this.coins,
    );

    // Process smashed breakable crates
    if (outcome.smashedIds.length > 0) {
      for (const id of outcome.smashedIds) {
        const obs = this.obstacles.find((o) => o.id === id);
        if (obs) {
          this.scene.particles.spawnCrateSmash(LANE_X[obs.lane], 0, obs.z);
        }
        this.smashedCount += 1;
        this.combo = Math.min(8, this.combo + 1);
        this.comboTimer = 5.5;
        const pts = 150 * this.combo;
        this.score += pts;
        this.audio.playSmash();
        this.joyCon.rumbleSmash(this.lastPunchSide);
        this.scene.addShake(0.55);
        this.emitPopup(
          this.combo >= 3 ? `BUM! +${pts}  x${this.combo}` : `BUM! +${pts}`,
          this.combo >= 3 ? 'combo' : 'smash',
        );
      }
    }

    // Process collected coins
    if (outcome.collectedCoinIds.length > 0) {
      for (const id of outcome.collectedCoinIds) {
        const coin = this.coins.find((c) => c.id === id);
        if (coin) {
          this.scene.particles.spawnCoinBurst(LANE_X[coin.lane], coin.y, coin.z);
        }
        this.coinsCollected += 1;
        this.score += 25 * this.combo;
        this.audio.playCoin(this.combo);
        this.joyCon.rumbleCoin();
      }
    }

    // Process damage (or absorb cleanly in Debug God Mode!)
    if (outcome.tookDamage) {
      for (const id of outcome.hitObstacleIds) {
        const obs = this.obstacles.find((o) => o.id === id);
        if (obs && obs.type === 'BREAKABLE') {
          this.scene.particles.spawnCrateSmash(LANE_X[obs.lane], 0, obs.z);
        }
      }
      this.joyCon.rumbleHit();
      if (this.debugMode) {
        this.debugHits += outcome.damageCount;
        this.invulnTimer = 0.8;
        this.scene.addShake(0.35);
        this.audio.playHit();
        this.emitPopup('ZÁSAH (DEBUG)', 'dodge');
      } else {
        this.lives = Math.max(0, this.lives - outcome.damageCount);
        this.combo = 1;
        this.comboTimer = 0;
        this.invulnTimer = INVULN_SEC;
        this.scene.addShake(0.95);
        this.audio.playHit();
        this.callbacks.onDamageFlash();
        this.emitPopup('AU! POZOR!', 'damage');

        if (this.lives <= 0) {
          this.handleGameOver();
        }
      }
    }

    if (this.dtwDuckTimer > 0) {
      this.dtwDuckTimer = Math.max(0, this.dtwDuckTimer - dt);
      if (this.dtwDuckTimer <= 0 && !this.joyConDuckHeld.left && !this.joyConDuckHeld.right) {
        this.input.setExternalDuckHeld(false);
      }
    }

    // Live new record celebration (only outside debugMode so real highscores stay fair)
    if (!this.debugMode && this.score > this.bestScore && this.bestScore > 0 && !this.isNewRecord) {
      this.isNewRecord = true;
      this.emitPopup('NOVÝ REKORD!', 'record');
    }

    this.scene.syncObstacles(this.obstacles);
    this.scene.syncCoins(this.coins, this.elapsedSec);
    this.scene.particles.update(dt, this.speed);
    this.scene.render();

    this.hudEmitAccum += dt;
    if (this.hudEmitAccum >= 0.08) {
      this.hudEmitAccum = 0;
      this.emitHud();
    }
  }

  private advanceEntities(scroll: number, dt: number): void {
    for (let i = this.obstacles.length - 1; i >= 0; i -= 1) {
      const obs = this.obstacles[i];
      obs.z += scroll + obs.speed * dt;
      if (obs.z > 24 || (obs.smashed && obs.z > 4)) {
        this.obstacles.splice(i, 1);
      }
    }
    for (let i = this.coins.length - 1; i >= 0; i -= 1) {
      const coin = this.coins[i];
      coin.z += scroll;
      if (coin.z > 10 || coin.collected) {
        this.coins.splice(i, 1);
      }
    }
  }

  private handleGameOver(): void {
    if (!this.debugMode && this.score > this.bestScore) {
      this.bestScore = this.score;
      this.isNewRecord = true;
      try {
        window.localStorage.setItem(BEST_SCORE_KEY, String(this.bestScore));
      } catch {
        // ignore storage restrictions
      }
    }
    this.audio.playGameOver();
    this.setPhase('gameover');
  }

  private emitPopup(text: string, tone: PopupEvent['tone']): void {
    this.callbacks.onPopup({
      id: this.nextPopupId++,
      text,
      tone,
      timestampMs: performance.now(),
    });
  }

  private emitHud(): void {
    const jc = this.joyCon.getStatus();
    this.callbacks.onHudUpdate({
      phase: this.phase,
      mode: this.mode,
      distance: Math.floor(this.distance),
      score: this.score,
      bestScore: this.debugMode ? this.bestScore : Math.max(this.bestScore, this.score),
      isNewRecord: this.isNewRecord,
      coins: this.coinsCollected,
      smashed: this.smashedCount,
      combo: this.combo,
      lives: this.lives,
      maxLives: MAX_LIVES,
      speed: this.speed,
      speedMultiplier: this.speedMultiplier,
      debugMode: this.debugMode,
      debugHits: this.debugHits,
      zone: getZoneForDistance(this.distance),
      lane: this.lane,
      isDucking: this.input.isDucking(),
      isJumping: this.feetY > 0.05,
      muted: this.audio.isMuted(),
      cameraActive: this.tracker.isRunning(),
      cameraStatusText: this.cameraStatusText,
      joyConLeft: jc.leftConnected,
      joyConRight: jc.rightConnected,
      joyConStatusText: jc.statusText,
      dtwEnabled: this.matcher.isEnabled(),
      dtwTemplateCount: this.matcher.getTemplateCount(),
    });
  }

  dispose(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.recordingTimer !== null) {
      window.clearInterval(this.recordingTimer);
      this.recordingTimer = null;
    }
    this.input.detach();
    this.tracker.dispose();
    this.joyCon.dispose();
  }
}
