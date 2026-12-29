# Subway Dash FP

3D nekonečný runner z první osoby ve stylu *Subway Surfers*, ovládaný webkamerou pomocí **Google MediaPipe (`@mediapipe/tasks-vision` `PoseLandmarker`)** — s podporou režimu **ve stoje**, **vsedě u stolu** i záložní **klávesnice / myši**.

## Co demo obsahuje

- **3D grafika a PBR textury:** 10 modelů `.glb` generovaných v Blenderu 4.0 (`scripts/blender/build_assets.py`) a 7 WebP PBR texturových trojic (`albedo`, Sobel `normal`, `roughness` přes `scripts/textures/process_textures.py`). Všechny hotové runtime assety jsou uložené v `public/assets/`, takže ke spuštění není potřeba Blender.
- **Snímání kamerou v prohlížeči:** `PoseLandmarker` sleduje 33 bodů lidské kostry 100 % lokálně přes WASM + WebGL GPU akceleraci (s automatickým fallbackem na CPU). Součástí je 1,5s kalibrace výchozí pozice, EMA vyhlazení, hystereze pruhů, živý náhled kostry i 3-úrovňová detekce pěstí (`world Z`, `image Z` a rychlý 2D jab/hák) bez závislosti na viditelnosti lokte.
- **Ovládání na dálku gesty:** V menu, kalibraci, pauze i Game Over funguje vzdušný kurzor rukou (**namiř a 1 s podrž** pro klik na tlačítko). Během hry stačí podržet **ruce do `X` nebo rozpažit do `T` (1 s)** pro pauzu.
- **Debug mód bez smrti:** Přepínač `DEBUG MÓD (BEZ SMRTI)` v menu, tlačítko `DBG` v HUD nebo klávesa `G` / `F2`. Zobrazuje `∞ BEZ SMRTI`, počítadlo zásahů, živé ovládání rychlosti (`− / +` nebo `[` / `]`) a live telemetrii gest (`PRUH`, `SKOK`, `LEVÁ PĚST`, `PRAVÁ PĚST`).
- **Nekonečná mapa metra:** Recyklace 30m segmentů ve 3 střídajících se zónách (otevřené kolejiště, tunel metra, městský viadukt) s garantovaně průchozími řadami překážek, protijedoucími vlaky, rozbitelnými bednami a žetony.
- **Arkádové UI bez Tailwindu:** Ručně psané CSS (`src/styles/game-ui.css`) s fonty `Rubik` a `Fredoka`, lesklými 3D tlačítky, šikmými bannery, komiksovými popupy a kompaktním hledáčkem webkamery (PiP).
- **Procedurální audio:** Syntetické zvukové efekty přes Web Audio API (úhyb, skok, úder, tříštění bedny, cinknutí žetonu podle komba, náraz).

## Ovládání

| Akce | Stojím (1,5–2,5 m) | Sedím (u stolu) | Klávesnice / Myš |
| :--- | :--- | :--- | :--- |
| Úhyb do stran | Úkrok vlevo / střed / vpravo | Náklon hlavy a trupu | `A` / `D` nebo `←` / `→` |
| Skok | Výskok | Zvednutí hlavy nebo obou rukou | `W` / `↑` / `Space` |
| Podřep / skluz | Dřep | Sklon hlavy/trupu | `S` / `↓` |
| Rána (rozbíjí bedny) | Výpad rukou vpřed / 2D jab | Výpad rukou ke kameře / 2D jab | `J` / `K` / `F` nebo klik myší |
| Pauza | Ruce do `X` nebo `T` (1 s) | Ruce do `X` nebo `T` (1 s) | `P` / `Esc` |
| Ovládání tlačítek na dálku | Vzdušný kurzor rukou (1 s) | Vzdušný kurzor rukou (1 s) | Myš |
| Debug mód bez smrti | — | — | `G` / `F2` (`[` / `]` rychlost) |
| Rekalibrace | — | — | `C` |

## Lokální spuštění

```bash
npm install
npm run dev
```

Otevři prohlížeč na `http://localhost:5173`. Při `npm install`, `npm run dev` i `npm run build` se automaticky zkopírují WASM soubory MediaPipe do `public/mediapipe/wasm/`.

## Testy a build

```bash
npm test          # Vitest unit testy (GestureClassifier, trackPatterns, CollisionSystem)
npm run typecheck # TypeScript kontrola bez emitování
npm run build     # Produkční build do dist/
```