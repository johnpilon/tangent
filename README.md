# Tangent — Pool Shot Lab

A mobile-first pool & billiards shot diagrammer, play-by-play studio, and drill coach.

## Features (Phase 1)
- **Clean Empty Table + Virtual Rack**: Drag any ball (`Cue`, `1–15`) up onto the felt with rigid-body sliding physics, or drag/erase balls back into the rack.
- **Full Shot Diagramming Studio**:
  - **Object Shot Arrows** & **Multi-Rail Cue Paths** (drag for straight arrow or tap waypoints for multi-cushion banks/shape)
  - **Curved Follow / Draw Paths** with draggable Bézier bend handles
  - **Ghost Ball & 90° Tangent Line Helper** with live cut-angle calculation
  - **Green Target Landing Zones** & **Red Scratch / Danger Zones**
  - **Freehand Chalk Pen**, **Text Callouts**, **Eraser**, and **Ball/Pocket Magnetic Snapping**
- **Cue-Ball Contact (English) & Speed Widget**: Set tip contact position and shot speed (1–5) per frame.
- **Play-by-Play Multi-Frame Scenes**: Chain `Shot 1 → Shot 2 → Shot 3` to break down full run-outs.
- **Customizable Table & Balls**: Switch cloth colors (*Classic Green, Tournament Blue, Electric Blue, Burgundy, Shark Grey, Camel*) with real texture/rail preservation, physical table size scaling (*7ft / 8ft / 9ft*), ball styles (*Classic Aramith, Pro-Cup TV, Diagram Flat*), and an 8×4 diamond reference grid.
- **Curated Coaching Drills**: Geometrically accurate drills (*Stop Shot Ladder, Mighty X, Progressive Cut Angles, Wagon Wheel, Cross-Side Bank, 3-Ball Corner Run-Out*) with toggleable guide overlays, target zones, spin guidance, and Make/Miss streak tracking.
- **Local-First Saving, Shareable URLs & High-Res PNG Export**.

## Quick Start

```bash
npm install
npm run dev
```

Open [http://localhost:5173](http://localhost:5173) (or use the Network URL printed by Vite to open directly on your phone over Wi-Fi!).

## Scripts
- `npm run dev` — Start local dev server (LAN-accessible via `--host`)
- `npm run check` — TypeScript strict type check
- `npm run test` — Run geometry, physics placement, and drill unit tests
- `npm run build` — Production build to `dist/`
