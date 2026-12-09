# Tangent — Pool Shot Lab

A mobile-first pool & billiards shot diagrammer, real-physics shot lab, play-by-play studio, and drill coach.

## Features
- **Clean Empty Table + Virtual Rack**: Drag any ball (`Cue`, `1–15`, or Snooker `15 Reds + Colors`) up onto the felt with rigid-body sliding physics, or drag/erase balls back into the rack.
- **Real 3D-Spin Physics Shot Lab (`Shoot` mode)**:
  - Models sliding-to-rolling cloth friction, topspin follow curves, draw backspin, sidespin (English) off all 4 cushions, squirt, collision-induced throw, and pocket drops.
  - **Live Trajectory Preview**: Aim smoothly anywhere on the table and watch follow/draw curves and rail rebounds bend live as you move the cue-ball contact dot or change speed (1–5).
  - **Replay & Forward/Reverse Scrubber**: Hit **SHOOT** to watch 60fps playback, toggle Slow-Mo (`0.25×` / `0.5×` / `1×`), scrub forward & reverse with your thumb, **Re-Aim**, **Keep** final positions, or **+ Next Shot** to chain a full run-out!
- **Full Shot Diagramming Studio**:
  - **Shot Arrows**, **Multi-Rail Cue Paths** (drag or tap bounce waypoints), **Curved Bézier Paths** with draggable bend handles, **Ghost Ball & 90° Tangent Line** with live cut-angle badge, **Green Target / Red Danger Zones**, **Freehand Chalk**, **Text Labels**, and **Eraser**.
  - Mobile-boosted typography & stroke readability for dim pool halls, pinch-to-zoom & pan, portrait/landscape rotation, and full Undo/Redo.
- **Customizable Table Styles, Sizes & Games**:
  - **Table Styles**: *Brunswick Gold Crown*, *Diamond Pro-Am* (tighter pro-cut pockets & lively rails), *Olhausen Classic*
  - **Cloth Colors**: *Classic Green, Tournament Blue, Electric Blue, Burgundy, Shark Grey, Camel* (preserves real cloth texture & untouched wood rails)
  - **Sizes & Games**: *7ft Bar Box, 8ft League, 9ft Pro Pool, 12ft Championship Snooker* (with authentic Baulk line, "D", 6 spots & 22-ball Snooker rack)
  - **Ball Styles**: *Classic Aramith, Pro-Cup TV (measles cue), Diagram Flat*
- **Curated Coaching Drills**: Geometrically sound drills (*Stop Shot Ladder, Mighty X, Progressive Cut Angles, Wagon Wheel Control, Cross-Side Bank, 3-Ball Corner Run-Out*) with toggleable visual guides, target zones, spin guidance, Make/Miss streak tracking — and you can even test-shoot any drill directly in **Shoot** mode!
- **Local-First Saving, Shareable URLs & High-Res PNG Export**.

## Quick Start

```bash
npm install
npm run dev
```

Open [http://localhost:5173](http://localhost:5173) (or open Vite’s **Network** URL directly on your phone over Wi-Fi and *Add to Home Screen* as a PWA).

## Scripts
- `npm run dev` — Start local dev server (LAN-accessible via `--host`)
- `npm run check` — TypeScript strict type check
- `npm run test` — Run 3D-spin physics, geometry, and rack unit tests
- `npm run build` — Production build to `dist/`
