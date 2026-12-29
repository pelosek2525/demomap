import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const srcDir = path.join(rootDir, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
const destDir = path.join(rootDir, 'public', 'mediapipe', 'wasm');

if (!fs.existsSync(srcDir)) {
  console.warn('[copy-wasm] MediaPipe wasm directory not found yet:', srcDir);
  process.exit(0);
}

fs.mkdirSync(destDir, { recursive: true });
const entries = fs.readdirSync(srcDir);
let copied = 0;

for (const entry of entries) {
  const from = path.join(srcDir, entry);
  const to = path.join(destDir, entry);
  if (fs.statSync(from).isFile()) {
    fs.copyFileSync(from, to);
    copied += 1;
  }
}

console.log(`[copy-wasm] Copied ${copied} MediaPipe WASM files to public/mediapipe/wasm`);
