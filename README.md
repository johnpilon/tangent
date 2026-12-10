# Tangent — Pool Shot Lab

**Live App (PWA):** [https://johnpilon.github.io/tangent/](https://johnpilon.github.io/tangent/)

A mobile-first, zero-backend pool & billiards shot diagrammer, 3D-spin physics Shot Lab, on-device computer-vision table scanner, and **Live 3D AR Ball Spotter** — built in pure TypeScript + React (~126 KB gzipped, zero heavy 3D/CV dependencies).

---

## Highlights

- **Full-Bleed Mobile-First UX + Twin-Thumb Radial Command Discs (`ToolRadialDisc` + `RadialNavWheel`):**
  - Edge-to-edge portrait table on phones with zero felt-blocking draw bars, auto-fading glass HUD while interacting, and 1-tap **Focus Mode**.
  - **Left-Thumb Radial Tool Disc:** tap or **press, drag, and flick-release** to pick **Shot Arrow**, **Cue Path**, **Curve**, **Tangent / Ghost Ball**, **Zones**, **Chalk**, **Label**, or **Eraser**, with an orbital color & stroke-style arc that remembers your active ink and a floating selection pill (`Flip Arc`, `Color`, `Style`, `Delete`) whenever a markup is tapped.
  - **Right-Thumb Studio Radial Wheel (`✦`):** spring-fans open **AR**, **Photo Scan**, **Drills**, **Spin**, **Table & Cloth Speed**, **Save**, and **`+ Shot`** multi-frame sequencing.
  - **Frustration-Free Collapsible Drill Pill:** drills load with an ultra-slim `36px` floating pill—tapping expands coaching & step-ladder cards that close immediately when you tap anywhere on the table, exiting keeps your balls on the felt, and virtual Shot Lab attempts auto-grade on completion.
  - **2.5× Live Optical Precision Magnifier Loupe:** dragging any ball floats a 2.5× optical loupe above your fingertip with hairline crosshairs, neighboring balls, and live diamond coordinates (`D 4.0 × 2.0`).
- **Live 3D AR Ball Spotter (`AR Spot`) & Identity-Aware 3D Homing Beacon:**
  - Projects any saved shot, virtual setup (all 16 pool balls `Cue` + `1–15` or Snooker colors), or drill onto a real physical pool table using **3D camera pose estimation (`solvePnP`)** with **$Z = +R$ ball-height parallax correction**.
  - **Identity-Aware Full-Table 3D Homing Beacon:** tracks each ball's color & stripe identity across the table (even a lone **15-ball**!), drawing a shrinking 3D perspective radar ring on the cloth and animated directional homing chevrons (`15 → 3.2"`) with quickening sonar ticks & haptics until it bursts green on lock—while alerting with a pulsing rose `✕` & warning tone if the wrong ball is placed on a target spot.
  - **1-Tap `⚡ Map & Shoot` (Live AR & Photo Scanner):** snap or freeze a real table, touch up any ball or corner with a 2.5× auto-flipping corner loupe, and jump straight into the virtual Shot Lab ready to aim and fire.
- **True 3D-Spin & 3D Jump Shot Physics Lab (`Shoot`):**
  - Pure-TypeScript 480 Hz true-scale metric solver modeling **Cloth Speed presets** (*Fast Tournament Worsted*, *Medium Club*, *Slow Bar Woolen*), pocket jaws & drop shelves, speed-independent squirt, Alciatore collision/spin-induced throw, sliding→rolling curves, massé swerve, and **True 3D Jump Shots** (`Normal` | `⚡ Jump` | `🌀 Massé`).
  - **Gaming-Grade 2.5D Jump Visuals:** shorter phenolic jump cue, separating ground drop-shadow, overhead perspective ball lift & scale, lifted 3D parabolic flight arc with apex height badge (`↑ 1.4 balls`), `CLEAR ✓` / `CLIP!` obstacle halos, `FOUL · OFF TABLE` rail-clearance detection, landing shockwave ripples, and synthesized **Web Audio phenolic jump-crack, slate-landing bounce, ball click, cushion thud, and pocket rattle SFX**.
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
