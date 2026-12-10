# Tangent — Pool Shot Lab

**Live App (PWA):** [https://johnpilon.github.io/tangent/](https://johnpilon.github.io/tangent/)

A mobile-first, zero-backend pool & billiards shot diagrammer, 3D-spin physics Shot Lab, on-device computer-vision table scanner, and **Live 3D AR Ball Spotter** — built in pure TypeScript + React (~126 KB gzipped, zero heavy 3D/CV dependencies).

---

## Highlights

- **Full-Bleed Mobile-First UX + Magic Radial Command Wheel (`✦`):**
  - Edge-to-edge portrait table on phones with auto-fading glass HUD while interacting and 1-tap **Focus Mode**.
  - **Radial Command Wheel:** tap to spring-fan open **AR Spot**, **Scan**, **Drills**, **Spin**, **Table Style**, and **Save** — or **press, drag, and flick-release** in one fluid thumb gesture.
  - **Behaves like an app:** the Android Back button closes the open panel, view or mode instead of leaving; pop-ups close when you tap away; a **Full screen** button hides the browser bars; works offline after the first visit (installable from *Add to Home Screen*).
  - **Phone held sideways:** the Shot Lab controls move into the bottom row so nothing covers the table.
  - **2.5× Live Optical Precision Magnifier Loupe:** dragging any ball floats a 2.5× optical loupe above your fingertip with hairline crosshairs, neighboring balls, and live diamond coordinates (`D 4.0 × 2.0`).
- **Live 3D AR Ball Spotter (`AR Spot`):**
  - Projects any saved shot or drill onto a real physical pool table using **3D camera pose estimation (`solvePnP`)** with **$Z = +R$ ball-height parallax correction**.
  - **Homing ring for ball placement:** every ball on the table is found each frame and paired with the nearest target. A ring centred on the target shrinks as the ball closes in (amber → green, with quickening ticks and a `← 0.9"` nudge), then locks with a burst, chime & haptic pulse once within tolerance (`±½ ball` League, `±¼ ball` Drill, or `±8 mm` Pro). A table looks the same from either end, so a layout that comes up end-for-end is turned round automatically.
  - **Map & Shoot:** point the camera at a table, tap **Map Table**, and the real layout becomes a virtual one ready to aim and shoot in the Shot Lab. The frame freezes so the result can be checked: tap a ball to rename or remove it, tap bare cloth to add one, drag a corner and it snaps to the pocket.
  - **Camera-vision table lock (default on every phone):** finds the cloth by colour, fits the four cushion lines, solves a true 3D pose that accounts for the raised cushions, and finds balls directly in the camera image. Works when the table does not fit in the frame: as long as part of all four cushions is visible, the corners are worked out from the cushion lines even when they fall outside the picture, and the side pockets tell the long rails from the short ones. Lighting is metered on the cloth and corrected automatically (tap **Light** for manual); **Zoom** chip and pinch-to-zoom; torch where the phone has one.
  - **Ball naming by colour:** the whole table is named at once (darkest = 8, least colourful = cue, the rest matched to numbers for the smallest total mismatch), relative to the other balls so dim and bright rooms give the same answer. Knows both traditional sets (purple 4/12, burgundy 7/15) and TV sets (pink 4/12, tan 7/15), and tells stripes from solids by where the white sits on the ball. Numbers are not read: identity comes from colour alone.
  - **Android Chrome Walk-Up 6-DoF (`WebXR`, beta):** optional world-tracked mode for Spot / Drill. It cannot read camera pixels on every phone, so snapshots always use the camera-vision lock.
  - **Interactive 3D AR Simulator:** test the live pixel CV engine & orbit the 3D table from any desktop or phone away from a table.
- **On-Device Camera Photo Scanner (`Scan`):**
  - Automatic 4-corner rail line-intersection detection (handles skewed angles & pocket cutouts) + 2.5× magnifying corner loupe fallback.
  - Cloth-agnostic ball detection, automatic virtual cushion/felt color matching, cinematic **Real ↔ Virtual** crossfade over a squared-up photo (balls redrawn round where they sit instead of smeared by the flattening), and **Before/After Drill Grading** in physical inches & ball-widths.
- **Real 3D-Spin Physics Shot Lab (`Shoot`):**
  - Pure-TypeScript 480 Hz physics solver modeling sliding→rolling friction, topspin follow curves, stun, draw, 4-rail sidespin (English), squirt, collision-induced throw, and pocket drops.
  - **Cue elevation** (level → jacked-up massé) and a continuous, colour-coded **speed slider** that snaps to the 5 classic speeds.
  - Live trajectory preview, 60fps forward/reverse replay scrubber (`0.25×` / `0.5×` / `1×`), and synthesized **Web Audio phenolic click, cushion thud, and pocket-drop sound effects**.
- **Full Diagramming Studio & Curated Coaching Drills:**
  - Shot arrows, multi-rail cue paths, curved Bézier paths, ghost ball + 90° tangent line & cut-angle badge, target/danger zones, freehand chalk, text callouts, multi-frame play-by-play scenes, shareable URL links, and high-res PNG export.
  - **Table Styles:** *Brunswick Gold Crown*, *Diamond Pro-Am*, *Olhausen Classic* · **6 Cloth Colors** · **7ft / 8ft / 9ft / 12ft Snooker** · **3 Ball Styles**.

---

## Quick Start

```bash
npm install
npm run dev
```

Open [http://localhost:5173](http://localhost:5173) — or install the live HTTPS PWA directly on iPhone / Android via *Add to Home Screen*.

## Scripts
- `npm run dev` — Start local dev server (LAN-accessible via `--host`)
- `npm run check` — Strict TypeScript check (`tsc --noEmit`)
- `npm run test` — Run the unit tests (3D-spin physics incl. cue elevation & massé, homography, 3D pose & parallax, table/ball detection on ray-traced scenes incl. tables that overflow the frame, ball naming for TV and traditional sets, stripes vs solids, drill placement, Back-button handling, drills)
- `npm run build` — Production build to `dist/`
