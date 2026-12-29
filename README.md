# Subway Dash FP (v2.0.0)

3D nekonečný runner z první osoby ve stylu *Subway Surfers*, s **hybridním ovládáním**: **Nintendo Switch Joy-Con (WebHID, 60 Hz IMU + HD Rumble)**, **osobním trenérem vlastních pohybů (DTW)**, **webkamerou (Google MediaPipe `PoseLandmarker`)** i záložní **klávesnicí / myší**.

## Co verze 2.0 přináší

- **Nintendo Switch Joy-Con přes WebHID (`joy-con-webhid`):**
  - 60 Hz lineární akcelerace s gravitační kompenzací (nezávislá na natočení ovladače v ruce) pro okamžité a spolehlivé rány pěstí.
  - Fyzická tlačítka z dálky (`+` / `-` / `Home` / `Capture` pauza i start, `A` / `X` / `SR` / `SL` / `ZR` / `ZL` / `↑` skok i potvrzení, `B` / `Y` / `L` / `R` / `↓` držení podřepu, páčka / D-pad změna pruhu).
  - **HD Rumble haptika** při rozbití bedny, sebrání žetonu, nárazu i potvrzení.
  - **Hybridní hraní:** Joy-Cony obstarají ultra-rychlé údery, tlačítka a haptiku, zatímco webkamera dál pohodlně hlídá úhyby do stran (`STOJÍM` / `SEDÍM`).
  - Vyžaduje **Chrome nebo Edge** (macOS / Windows) na `localhost` nebo HTTPS — Safari a Firefox WebHID nepodporují.
- **Moje pohyby — osobní trenér vzorů (DTW):**
  - Čistě TypeScriptový engine **Dynamic Time Warping** s Sakoe-Chiba pásem (`src/vision/MotionPatternMatcher.ts`).
  - Naučí se tvoje vlastní gesta a švihy (`LEVÁ RÁNA`, `PRAVÁ RÁNA`, `SKOK`, `PODŘEP`) plus negativní vzor `KLID / ÚHYBY`, který výrazně snižuje falešné spouštění.
  - Funguje automaticky z Joy-Con IMU (pokud je připojen) nebo z dat webkamery.
  - Vzory se ukládají do `localStorage` s možností **Export / Import JSON** (záloha nebo sdílení profilu mezi počítači).

## Další funkce hry

- **3D grafika a PBR textury:** 10 modelů `.glb` generovaných v Blenderu 4.0 (`scripts/blender/build_assets.py`) a 7 WebP PBR texturových trojic (`albedo`, Sobel `normal`, `roughness` přes `scripts/textures/process_textures.py`). Všechny hotové runtime assety jsou uložené v `public/assets/`, takže ke spuštění není potřeba Blender.
- **Snímání kamerou v prohlížeči:** `PoseLandmarker` sleduje 33 bodů lidské kostry 100 % lokálně přes WASM + WebGL GPU akceleraci (s automatickým fallbackem na CPU). Součástí je 1,5s kalibrace výchozí pozice, EMA vyhlazení, hystereze pruhů, živý náhled kostry i 3-úrovňová detekce pěstí (`world Z`, `image Z` a rychlý 2D jab/hák) bez závislosti na viditelnosti lokte.
- **Ovládání na dálku gesty:** V menu, kalibraci, pauze i Game Over funguje vzdušný kurzor rukou (**namiř a 1 s podrž** pro klik na tlačítko). Během hry stačí podržet **ruce do `X` nebo rozpažit do `T` (1 s)** pro pauzu.
- **Debug mód bez smrti:** Přepínač `DEBUG MÓD (BEZ SMRTI)` v menu, tlačítko `DBG` v HUD nebo klávesa `G` / `F2`. Zobrazuje `∞ BEZ SMRTI`, počítadlo zásahů, živé ovládání rychlosti (`− / +` nebo `[` / `]`) a live telemetrii gest, **Joy-Con G-force** i **DTW shodu (%)**.
- **Nekonečná mapa metra:** Recyklace 30m segmentů ve 3 střídajících se zónách (otevřené kolejiště, tunel metra, městský viadukt) s garantovaně průchozími řadami překážek, protijedoucími vlaky, rozbitelnými bednami a žetony.
- **Arkádové UI bez Tailwindu:** Ručně psané CSS (`src/styles/game-ui.css`) s fonty `Rubik` a `Fredoka`, lesklými 3D tlačítky, šikmými bannery, komiksovými popupy a kompaktním hledáčkem webkamery (PiP).
- **Procedurální audio:** Syntetické zvukové efekty přes Web Audio API (úhyb, skok, úder, tříštění bedny, cinknutí žetonu podle komba, náraz).

## Připojení Nintendo Switch Joy-Con (macOS + Chrome/Edge)

1. Na Macu otevři **Nastavení systému → Bluetooth**.
2. Na boční liště Joy-Conu (mezi `SL` a `SR`) podrž malé černé tlačítko **Sync**, dokud nezačnou zelené LED jezdit sem a tam.
3. Spáruj **Joy-Con (L)** a/nebo **Joy-Con (P)** v macOS Bluetooth (funguje i s jedním, ideálně s oběma).
4. Otevři hru v **Chrome** nebo **Edge** na `http://localhost:5173`.
5. V hlavním menu klikni na **PŘIPOJIT JOY-CON**, vyber ovladač v dialogu WebHID a potvrď. Při úspěchu ovladač krátce zavibruje.

## Trénink vlastních pohybů (DTW)

1. V hlavním menu klikni na **MOJE POHYBY**.
2. U každé akce (`LEVÁ RÁNA`, `PRAVÁ RÁNA`, `SKOK`, `PODŘEP`) nahraj **3–5 opakování** přesně tak, jak chceš hrát.
3. Nahraj také několik vzorů **KLID / ÚHYBY** (běžné dýchání, pohyb do stran bez úderu), aby DTW vědělo, co *nemá* spouštět akci.
4. Přepni **DTW: ZAP** (vzory se automaticky ukládají do prohlížeče; tlačítky **EXPORT JSON** / **IMPORT JSON** je můžeš zálohovat).

## Ovládání

| Akce | Joy-Con (WebHID) | Stojím (1,5–2,5 m) | Sedím (u stolu) | Klávesnice / Myš |
| :--- | :--- | :--- | :--- | :--- |
| Úhyb do stran | Páčka / D-pad (nebo kombinace s kamerou) | Úkrok vlevo / střed / vpravo | Náklon hlavy a trupu | `A` / `D` nebo `←` / `→` |
| Skok | `A` / `X` / `SR` / `SL` / `ZR` / `ZL` / `↑` (nebo DTW) | Výskok | Zvednutí hlavy nebo obou rukou | `W` / `↑` / `Space` |
| Podřep / skluz | Držet `B` / `Y` / `L` / `R` / `↓` (nebo DTW) | Dřep | Sklon hlavy/trupu | `S` / `↓` |
| Rána (rozbíjí bedny) | Švih Joy-Conem (`≥ 1,35 G`, i mimo kameru) nebo DTW | Výpad rukou vpřed / 2D jab | Výpad rukou ke kameře / 2D jab | `J` / `K` / `F` nebo klik myší |
| Pauza / Start | `+` / `-` / `Home` / `Capture` | Ruce do `X` nebo `T` (1 s) | Ruce do `X` nebo `T` (1 s) | `P` / `Esc` |
| Ovládání tlačítek na dálku | `A` / `+` / `-` | Vzdušný kurzor rukou (1 s) | Vzdušný kurzor rukou (1 s) | Myš |
| Debug mód bez smrti | — | — | — | `G` / `F2` (`[` / `]` rychlost) |
| Rekalibrace | — | — | — | `C` |

## Lokální spuštění

```bash
git pull
npm install
npm run dev
```

Otevři **Chrome** nebo **Edge** na `http://localhost:5173`. Při `npm install`, `npm run dev` i `npm run build` se automaticky zkopírují WASM soubory MediaPipe do `public/mediapipe/wasm/`.

## Testy a build

```bash
npm test          # Vitest unit testy (GestureClassifier, MotionPatternMatcher, trackPatterns, CollisionSystem)
npm run typecheck # TypeScript kontrola bez emitování
npm run build     # Produkční build do dist/
```