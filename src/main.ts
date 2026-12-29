import './styles/game-ui.css';
import { AudioEngine } from './audio/AudioEngine';
import { AssetManager } from './game/AssetManager';
import { GameEngine } from './game/GameEngine';
import { SceneManager } from './game/SceneManager';
import { UIController } from './ui/UIController';

async function bootstrap(): Promise<void> {
  const mount = document.getElementById('canvas-mount');
  if (!mount) throw new Error('Missing #canvas-mount');

  const loadingCaption = document.getElementById('loading-caption');
  const setStatus = (txt: string) => {
    if (loadingCaption) loadingCaption.textContent = txt;
  };

  setStatus('Načítám Blender modely a PBR textury…');
  const assets = new AssetManager();
  await assets.loadAll(4);

  setStatus('Startuji 3D metro…');
  const scene = new SceneManager(mount, assets);
  const audio = new AudioEngine();

  let ui: UIController | null = null;
  const engine = new GameEngine(scene, audio, {
    onHudUpdate: (hud) => ui?.updateHud(hud),
    onPopup: (popup) => ui?.showPopup(popup),
    onDamageFlash: () => ui?.flashDamage(),
    onGesturePreview: (snap) => ui?.updateCalibrationPreview(snap),
    onCameraStatus: (_state, msg) => {
      const statusEl = document.getElementById('menu-cam-status');
      if (statusEl) statusEl.textContent = msg;
    },
    onJoyConStatus: (status) => ui?.updateJoyConTelemetry(status),
    onJoyConAction: (text, side) => ui?.notifyJoyConAction(text, side),
    onDtwMatch: (match, source) => ui?.updateDtwTelemetry(match, source),
  });

  ui = new UIController(engine);
  ui.finishLoading();
  engine.startLoop();

  // Clean up resources on unload
  window.addEventListener('beforeunload', () => {
    engine.dispose();
    scene.dispose();
  });

  // Prevent context menu over 3D viewport (right click punches right!)
  mount.addEventListener('contextmenu', (e) => e.preventDefault());
}

bootstrap().catch((err) => {
  console.error('[Subway Dash FP] Boot error:', err);
  const caption = document.getElementById('loading-caption');
  if (caption) {
    caption.textContent = 'Chyba při načítání 3D scény — obnov stránku.';
  }
});
