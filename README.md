# Tangent — Pool Shot Lab

**Live App (PWA):** [https://johnpilon.github.io/tangent/](https://johnpilon.github.io/tangent/)

A mobile-first, zero-backend pool & billiards shot diagrammer, 3D-spin physics Shot Lab, on-device computer-vision table scanner, and **Live 3D AR Ball Spotter** — built in pure TypeScript + React (~126 KB gzipped, zero heavy 3D/CV dependencies).

---

## Highlights

- **Full-Bleed Mobile-First UX + Magic Radial Command Wheel (`✦`):**
  - Edge-to-edge portrait table on phones with auto-fading glass HUD while interacting and 1-tap **Focus Mode**.
  - **Radial Command Wheel:** tap to spring-fan open **AR Spot**, **Scan**, **Drills**, **Spin**, **Table Style**, and **Save** — or **press, drag, and flick-release** in one fluid thumb gesture.
  - **2.5× Live Optical Precision Magnifier Loupe:** dragging any ball floats a 2.5× optical loupe above your fingertip with hairline crosshairs, neighboring balls, and live diamond coordinates (`D 4.0 × 2.0`).
- **Live 3D AR Ball Spotter (`AR Spot`):**
  - Projects any saved shot or drill onto a real physical pool table using **3D camera pose estimation (`solvePnP`)** with **$Z = +R$ ball-height parallax correction**.
  - **Real-Time Green-Ring Verification:** detects physical balls as you place them, displays live amber directional nudges (`← 0.9"`), ignores cast felt shadows & hand occlusion, and locks each ring **glowing green** with a subtle chime & haptic pulse once spotted within tolerance (`±½ ball` League, `±¼ ball` Drill, or `±8 mm` Pro).
  - **Map & Shoot:** point the camera at a table, tap **Map Table**, and the real layout becomes a virtual one ready to aim and shoot in the Shot Lab. The frame freezes so the result can be checked: tap a ball to rename or remove it, tap bare cloth to add one, drag a corner and it snaps to the pocket.
  - **Camera-vision table lock (default on every phone):** finds the cloth by colour, fits the four cushion lines, solves a true 3D pose that accounts for the raised cushions, and finds balls directly in the camera image. Built-in zoom, exposure and torch controls (hardware where the browser exposes them, digital otherwise).
  - **Android Chrome Walk-Up 6-DoF (`WebXR`, beta):** optional world-tracked mode for Spot / Drill. It cannot read camera pixels on every phone, so snapshots always use the camera-vision lock.
  - **Interactive 3D AR Simulator:** test the live pixel CV engine & orbit the 3D table from any desktop or phone away from a table.
- **On-Device Camera Photo Scanner (`Scan`):**
  - Automatic 4-corner rail line-intersection detection (handles skewed angles & pocket cutouts) + 2.5× magnifying corner loupe fallback.
  - Cloth-agnostic ball detection, automatic virtual cushion/felt color matching, cinematic **Real ↔ Virtual** crossfade, and **Before/After Drill Grading** in physical inches & ball-widths.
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
- `npm run test` — Run the unit tests (3D-spin physics incl. cue elevation & massé, homography, 3D pose & parallax, table/ball detection on ray-traced scenes, AR ball verification, drills)
- `npm run build` — Production build to `dist/`
