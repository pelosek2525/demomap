import { GameEngine } from '../game/GameEngine';
import { GestureSnapshot, HudSnapshot, PopupEvent, TrackingMode } from '../types';
import { HandCursorController } from './HandCursorController';

function must<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing required element #${id}`);
  return el as T;
}

const HEART_SVG = `
<svg class="heart-icon" viewBox="0 0 32 32" aria-hidden="true">
  <path
    d="M16 28s-11-6.9-11-15.2C5 8.1 8.4 5 12.2 5c2.2 0 3.2 1.1 3.8 2.2C16.6 6.1 17.6 5 19.8 5 23.6 5 27 8.1 27 12.8 27 21.1 16 28 16 28z"
    fill="#ff4757"
    stroke="#132238"
    stroke-width="3"
    stroke-linejoin="round"
  />
  <path d="M9.5 11.5c0-2 1.4-3.4 3.2-3.4" stroke="#ff9ca6" stroke-width="2.2" stroke-linecap="round" fill="none" />
</svg>`;

const PAUSE_RING_CIRC = 2 * Math.PI * 36;

export class UIController {
  private readonly engine: GameEngine;
  private readonly handCursor: HandCursorController;

  private readonly loadingOverlay = must<HTMLDivElement>('loading-overlay');
  private readonly loadingCaption = must<HTMLDivElement>('loading-caption');
  private readonly menuOverlay = must<HTMLDivElement>('menu-overlay');
  private readonly calibOverlay = must<HTMLDivElement>('calib-overlay');
  private readonly pauseOverlay = must<HTMLDivElement>('pause-overlay');
  private readonly gameoverOverlay = must<HTMLDivElement>('gameover-overlay');
  private readonly hud = must<HTMLDivElement>('hud');
  private readonly damageFlash = must<HTMLDivElement>('damage-flash');
  private readonly popupLayer = must<HTMLDivElement>('popup-layer');

  private readonly hudScore = must<HTMLSpanElement>('hud-score');
  private readonly hudCombo = must<HTMLSpanElement>('hud-combo');
  private readonly hudCoins = must<HTMLSpanElement>('hud-coins');
  private readonly hudDist = must<HTMLSpanElement>('hud-dist');
  private readonly heartsRow = must<HTMLDivElement>('hearts-row');
  private readonly godmodeBadge = must<HTMLDivElement>('godmode-badge');
  private readonly controlsStrip = must<HTMLDivElement>('controls-strip');
  private readonly camPauseHint = must<HTMLDivElement>('cam-pause-hint');
  private readonly btnHudCalib = must<HTMLButtonElement>('btn-hud-calib');
  private readonly btnHudDebug = must<HTMLButtonElement>('btn-hud-debug');
  private readonly btnMenuDebug = must<HTMLButtonElement>('btn-menu-debug');
  private readonly iconSoundOn = must<HTMLElement>('icon-sound-on');
  private readonly iconSoundOff = must<HTMLElement>('icon-sound-off');

  private readonly debugPanel = must<HTMLElement>('debug-panel');
  private readonly dbgHits = must<HTMLSpanElement>('dbg-hits');
  private readonly dbgSpeed = must<HTMLSpanElement>('dbg-speed');
  private readonly dbgBarLane = must<HTMLDivElement>('dbg-bar-lane');
  private readonly dbgBarJump = must<HTMLDivElement>('dbg-bar-jump');
  private readonly dbgBarPunchL = must<HTMLDivElement>('dbg-bar-punch-l');
  private readonly dbgBarPunchR = must<HTMLDivElement>('dbg-bar-punch-r');
  private readonly dbgLast = must<HTMLDivElement>('dbg-last');

  private readonly pauseHoldRing = must<HTMLDivElement>('pause-hold-ring');
  private readonly pauseHoldFg = document.getElementById('pause-hold-fg') as SVGCircleElement | null;

  private readonly menuCamStatus = must<HTMLDivElement>('menu-cam-status');
  private readonly menuBest = must<HTMLDivElement>('menu-best');
  private readonly menuRemoteHint = must<HTMLDivElement>('menu-remote-hint');
  private readonly pauseRemoteHint = must<HTMLDivElement>('pause-remote-hint');
  private readonly goRemoteHint = must<HTMLDivElement>('go-remote-hint');
  private readonly modeButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.mode-btn'));

  private readonly calibCanvas = must<HTMLCanvasElement>('calib-cam-canvas');
  private readonly hudCamCanvas = must<HTMLCanvasElement>('hud-cam-canvas');
  private readonly camPip = must<HTMLDivElement>('cam-pip');
  private readonly camPipFrame = must<HTMLDivElement>('cam-pip-frame');
  private readonly btnPipToggle = must<HTMLButtonElement>('btn-pip-toggle');

  private readonly calibProgFill = must<HTMLDivElement>('calib-prog-fill');
  private readonly calibHint = must<HTMLDivElement>('calib-hint');
  private readonly calibModeTag = must<HTMLDivElement>('calib-mode-tag');
  private readonly calibTip = must<HTMLDivElement>('calib-tip');
  private readonly calibPunchL = must<HTMLDivElement>('calib-punch-l');
  private readonly calibPunchR = must<HTMLDivElement>('calib-punch-r');

  private readonly stampLeft = must<HTMLDivElement>('stamp-left');
  private readonly stampRight = must<HTMLDivElement>('stamp-right');
  private readonly stampJump = must<HTMLDivElement>('stamp-jump');
  private readonly stampDuck = must<HTMLDivElement>('stamp-duck');
  private readonly stampPunch = must<HTMLDivElement>('stamp-punch');

  private readonly btnPauseCalib = must<HTMLButtonElement>('btn-pause-calib');
  private readonly btnGoCalib = must<HTMLButtonElement>('btn-go-calib');
  private readonly goRecordBadge = must<HTMLDivElement>('go-record-badge');
  private readonly goScore = must<HTMLDivElement>('go-score');
  private readonly goDist = must<HTMLDivElement>('go-dist');
  private readonly goCoins = must<HTMLDivElement>('go-coins');
  private readonly goSmashed = must<HTMLDivElement>('go-smashed');
  private readonly goBest = must<HTMLDivElement>('go-best');

  private prevLives = 3;
  private pipCollapsed = false;
  private currentPhase: HudSnapshot['phase'] = 'menu';
  private currentMode: TrackingMode = 'keyboard';
  private currentDebugMode = false;

  constructor(engine: GameEngine) {
    this.engine = engine;
    const cursorEl = must<HTMLDivElement>('hand-cursor');
    const ringEl = document.getElementById('hand-cursor-ring') as unknown as SVGCircleElement;
    this.handCursor = new HandCursorController(cursorEl, ringEl, () => {
      this.engine.playUiConfirm();
    });
    if (this.pauseHoldFg) {
      this.pauseHoldFg.style.strokeDasharray = String(PAUSE_RING_CIRC);
      this.pauseHoldFg.style.strokeDashoffset = String(PAUSE_RING_CIRC);
    }
    this.bindEvents();
  }

  setLoadingStatus(text: string): void {
    this.loadingCaption.textContent = text;
  }

  finishLoading(): void {
    this.loadingOverlay.classList.add('hidden');
    this.menuOverlay.classList.remove('hidden');
  }

  private bindEvents(): void {
    for (const btn of this.modeButtons) {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.mode as TrackingMode;
        this.highlightMode(mode);
        this.clearStamps();
        void this.engine.selectMode(mode);
      });
    }

    this.btnMenuDebug.addEventListener('click', () => {
      this.engine.toggleDebugMode();
    });

    this.btnHudDebug.addEventListener('click', () => {
      this.engine.toggleDebugMode();
    });

    must<HTMLButtonElement>('btn-spd-down').addEventListener('click', () => {
      this.engine.adjustSpeedMultiplier(-0.15);
    });

    must<HTMLButtonElement>('btn-spd-up').addEventListener('click', () => {
      this.engine.adjustSpeedMultiplier(0.15);
    });

    must<HTMLButtonElement>('btn-play').addEventListener('click', () => {
      if (this.engine.getMode() === 'keyboard') {
        this.engine.startRun();
      } else {
        this.engine.startCalibrationPhase();
      }
    });

    must<HTMLButtonElement>('btn-recalib').addEventListener('click', () => {
      this.clearStamps();
      this.engine.startCalibrationPhase();
    });

    must<HTMLButtonElement>('btn-calib-start').addEventListener('click', () => {
      this.engine.startRun();
    });

    must<HTMLButtonElement>('btn-calib-back').addEventListener('click', () => {
      this.engine.returnToMenu();
    });

    must<HTMLButtonElement>('btn-pause').addEventListener('click', () => {
      this.engine.pause();
    });

    must<HTMLButtonElement>('btn-mute').addEventListener('click', () => {
      this.engine.toggleMute();
    });

    this.btnHudCalib.addEventListener('click', () => {
      this.clearStamps();
      this.engine.startCalibrationPhase();
    });

    must<HTMLButtonElement>('btn-resume').addEventListener('click', () => {
      this.engine.resume();
    });

    this.btnPauseCalib.addEventListener('click', () => {
      this.clearStamps();
      this.engine.startCalibrationPhase();
    });

    must<HTMLButtonElement>('btn-pause-restart').addEventListener('click', () => {
      this.engine.startRun();
    });

    must<HTMLButtonElement>('btn-pause-menu').addEventListener('click', () => {
      this.engine.returnToMenu();
    });

    must<HTMLButtonElement>('btn-retry').addEventListener('click', () => {
      this.engine.startRun();
    });

    this.btnGoCalib.addEventListener('click', () => {
      this.clearStamps();
      this.engine.startCalibrationPhase();
    });

    must<HTMLButtonElement>('btn-go-menu').addEventListener('click', () => {
      this.engine.returnToMenu();
    });

    this.btnPipToggle.addEventListener('click', () => {
      this.pipCollapsed = !this.pipCollapsed;
      this.camPipFrame.classList.toggle('hidden', this.pipCollapsed);
      this.btnPipToggle.textContent = this.pipCollapsed ? '+' : '−';
    });
  }

  private highlightMode(mode: TrackingMode): void {
    for (const btn of this.modeButtons) {
      btn.classList.toggle('is-selected', btn.dataset.mode === mode);
    }
  }

  private clearStamps(): void {
    this.stampLeft.classList.remove('is-ok');
    this.stampRight.classList.remove('is-ok');
    this.stampJump.classList.remove('is-ok');
    this.stampDuck.classList.remove('is-ok');
    this.stampPunch.classList.remove('is-ok');
  }

  updateHud(hud: HudSnapshot): void {
    this.currentPhase = hud.phase;
    this.currentMode = hud.mode;
    this.currentDebugMode = hud.debugMode;
    this.highlightMode(hud.mode);

    const isMenu = hud.phase === 'menu';
    const isCalib = hud.phase === 'calibrating';
    const isPlaying = hud.phase === 'playing';
    const isPaused = hud.phase === 'paused';
    const isGameOver = hud.phase === 'gameover';

    this.menuOverlay.classList.toggle('hidden', !isMenu);
    this.calibOverlay.classList.toggle('hidden', !isCalib);
    this.pauseOverlay.classList.toggle('hidden', !isPaused);
    this.gameoverOverlay.classList.toggle('hidden', !isGameOver);
    this.hud.classList.toggle('hidden', !(isPlaying || isPaused));

    // Attach MediaPipe skeleton overlay to whichever canvas is currently visible
    const tracker = this.engine.getTracker();
    if (isCalib) {
      tracker.setOutputCanvas(this.calibCanvas);
    } else if ((isPlaying || isPaused) && hud.mode !== 'keyboard') {
      tracker.setOutputCanvas(this.hudCamCanvas);
    } else {
      tracker.setOutputCanvas(null);
    }

    const usingCam = hud.mode !== 'keyboard';
    const remoteReady = usingCam && hud.cameraActive;
    // Enable virtual Air Hand Cursor on ALL non-playing screens when camera is active
    this.handCursor.setEnabled(remoteReady && !isPlaying);

    this.camPip.classList.toggle('hidden', !usingCam);
    this.btnHudCalib.classList.toggle('hidden', !usingCam);
    this.btnPauseCalib.classList.toggle('hidden', !usingCam);
    this.btnGoCalib.classList.toggle('hidden', !usingCam);
    this.controlsStrip.classList.toggle('hidden', remoteReady);
    this.camPauseHint.classList.toggle('hidden', !(remoteReady && isPlaying));
    this.menuRemoteHint.classList.toggle('hidden', !remoteReady);
    this.pauseRemoteHint.classList.toggle('hidden', !remoteReady);
    this.goRemoteHint.classList.toggle('hidden', !remoteReady);

    if (!isPlaying) {
      this.pauseHoldRing.classList.add('hidden');
    }

    // Debug Mode styling & toggles
    this.btnMenuDebug.classList.toggle('is-debug-on', hud.debugMode);
    this.btnMenuDebug.innerHTML = `<span>DEBUG MÓD (BEZ SMRTI): ${hud.debugMode ? 'ZAP' : 'VYP'}</span>`;
    this.btnHudDebug.classList.toggle('is-debug-on', hud.debugMode);
    this.heartsRow.classList.toggle('hidden', hud.debugMode);
    this.godmodeBadge.classList.toggle('hidden', !hud.debugMode);
    this.debugPanel.classList.toggle('hidden', !hud.debugMode);

    this.dbgHits.textContent = `ZÁSAHY: ${hud.debugHits}`;
    this.dbgSpeed.textContent = `${hud.speed.toFixed(1)} m/s (${hud.speedMultiplier.toFixed(2).replace(/\.00$/, '.0')}×)`;

    // Calibration mode copy
    this.calibModeTag.textContent = hud.mode === 'standing' ? 'REŽIM: STOJÍM' : 'REŽIM: SEDÍM';
    this.calibTip.textContent =
      hud.mode === 'standing'
        ? 'Ustup 1,5–2,5 m od kamery. Krok = úhyb, výskok = skok, dřep = podřep, výpad rukou = rána.'
        : 'Seď rovně u stolu. Náklon = úhyb, zvednutí rukou = skok, sklon = podřep, výpad rukou = rána.';

    // Menu status & best score
    this.menuCamStatus.textContent =
      hud.mode === 'keyboard'
        ? 'Klávesnice aktivní — šipky/WASD + F/klik pro ránu'
        : hud.cameraStatusText;
    this.menuBest.textContent = `REKORD: ${hud.bestScore.toLocaleString('cs-CZ')}`;

    // HUD counters
    this.hudScore.textContent = String(hud.score).padStart(6, '0');
    this.hudCombo.textContent = `x${hud.combo}`;
    this.hudCombo.classList.toggle('is-hot', hud.combo >= 3);
    this.hudCoins.textContent = String(hud.coins);
    this.hudDist.textContent = `${hud.distance} m`;

    // Sound icon
    this.iconSoundOn.classList.toggle('hidden', hud.muted);
    this.iconSoundOff.classList.toggle('hidden', !hud.muted);

    // Sculpted hearts
    if (this.heartsRow.childElementCount !== hud.maxLives) {
      this.heartsRow.innerHTML = Array.from({ length: hud.maxLives }, () => HEART_SVG).join('');
    }
    const heartEls = this.heartsRow.querySelectorAll('.heart-icon');
    heartEls.forEach((el, i) => {
      el.classList.toggle('is-lost', i >= hud.lives);
      if (hud.lives < this.prevLives && i === hud.lives) {
        el.classList.remove('is-pop');
        void (el as HTMLElement).getBoundingClientRect();
        el.classList.add('is-pop');
      }
    });
    this.prevLives = hud.lives;

    // Game Over stats
    if (isGameOver) {
      this.goRecordBadge.classList.toggle('hidden', !hud.isNewRecord);
      this.goScore.textContent = hud.score.toLocaleString('cs-CZ');
      this.goDist.textContent = `${hud.distance} m`;
      this.goCoins.textContent = String(hud.coins);
      this.goSmashed.textContent = String(hud.smashed);
      this.goBest.textContent = hud.bestScore.toLocaleString('cs-CZ');
    }
  }

  updateCalibrationPreview(snap: GestureSnapshot): void {
    const nowMs = performance.now();

    // Update floating Air Hand Cursor whenever camera is active & not mid-run
    if (this.currentMode !== 'keyboard' && this.currentPhase !== 'playing') {
      this.handCursor.update(snap.pointer, nowMs);
    } else {
      this.handCursor.hide();
    }

    // Update Pause Hold Ring during gameplay (T-pose or crossed arms X)
    if (this.currentPhase === 'playing' && snap.pauseHoldProgress > 0.08) {
      this.pauseHoldRing.classList.remove('hidden');
      if (this.pauseHoldFg) {
        this.pauseHoldFg.style.strokeDashoffset = String(PAUSE_RING_CIRC * (1 - snap.pauseHoldProgress));
      }
    } else {
      this.pauseHoldRing.classList.add('hidden');
    }

    // Update Debug Telemetry gesture meters
    const dm = snap.debugMetrics;
    if (dm) {
      const lp = Math.min(100, Math.round(dm.leftPunchScore * 100));
      const rp = Math.min(100, Math.round(dm.rightPunchScore * 100));
      this.calibPunchL.style.width = `${lp}%`;
      this.calibPunchR.style.width = `${rp}%`;

      if (this.currentDebugMode) {
        // Lane centered bar: -1..+1 -> 0..100%
        const lanePct = Math.max(0, Math.min(100, 50 + snap.normalizedOffsetX * 35));
        this.dbgBarLane.style.width = `${Math.abs(lanePct - 50) * 2}%`;
        this.dbgBarLane.style.marginLeft = lanePct < 50 ? `${lanePct}%` : '50%';
        const jumpPct = Math.max(0, Math.min(100, Math.round((dm.jumpGainNorm / 0.18) * 100)));
        this.dbgBarJump.style.width = `${jumpPct}%`;
        this.dbgBarPunchL.style.width = `${lp}%`;
        this.dbgBarPunchR.style.width = `${rp}%`;
        this.dbgLast.textContent = `AKCE: ${snap.lastAction ?? '—'}`;
      }
    }

    if (this.currentPhase !== 'calibrating') return;

    const pct = Math.round(snap.calibrationProgress * 100);
    this.calibProgFill.style.width = `${pct}%`;

    if (!snap.hasPose) {
      this.calibHint.textContent = 'Stoupni si nebo sedni do záběru kamery…';
      return;
    }

    if (snap.isCalibrating) {
      this.calibHint.textContent = `Kalibruji výchozí pozici… ${pct} %`;
      return;
    }

    this.calibHint.textContent = 'Hotovo! Otestuj pohyby a klikni BĚŽET!';

    if (snap.lane === -1) this.stampLeft.classList.add('is-ok');
    if (snap.lane === 1) this.stampRight.classList.add('is-ok');
    if (snap.isDucking) this.stampDuck.classList.add('is-ok');

    for (const ev of snap.events) {
      if (ev.type === 'JUMP') this.stampJump.classList.add('is-ok');
      if (ev.type === 'PUNCH_LEFT' || ev.type === 'PUNCH_RIGHT') {
        this.stampPunch.classList.add('is-ok');
      }
    }
  }

  showPopup(popup: PopupEvent): void {
    const el = document.createElement('div');
    el.className = `action-popup popup-${popup.tone}`;
    el.textContent = popup.text;
    this.popupLayer.appendChild(el);
    window.setTimeout(() => el.remove(), 880);
  }

  flashDamage(): void {
    this.damageFlash.classList.add('is-flashing');
    window.setTimeout(() => this.damageFlash.classList.remove('is-flashing'), 220);
  }
}
