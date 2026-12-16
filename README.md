# Tangent

[Open Tangent](https://johnpilon.github.io/tangent/)

Sketch a pool shot from memory, share it with a teammate and set it up again on another table. Drawing, simulation and photo analysis run on your device.

## At the table

- **Balls** shows the rack for your selected game. Tap the felt to place the highlighted ball, starting with the cue ball. Tap another ball in the rack to place it next, or drag it straight onto the table. Drag a ball to move it, drag it back onto the rack to take it off, or tap it to change it. **Rack** sets up or clears the whole table.
- **Draw** brings back your last pen. Slide up from Draw to choose a tool in one motion, or tap Draw again for colours, paths and snapping. Tap a line to select it, then drag it. To move a ball or a line without leaving Draw, press and hold until the ring closes.
- **Undo** and **Redo** sit at the two ends of the tool row.
- **Menu** opens the wheel. Tap a labelled ball or slide from the centre button and release to choose. Open My shots to save, or Add shot to keep building a sequence. Back closes the current layer. Tap outside a popup to dismiss it.
- **Scan** offers Live camera, Take photo and Choose photo. Include all four corners and check the markings before importing. Camera and lens controls depend on what the device exposes to the browser.
  - On Android, install Tangent through Chrome to open an image directly from Gallery or Google Photos using **Share → Tangent**. This skips the browser's file picker.
  - On iPhone, tap **Choose photo → Photo Library** in Safari.
- **Shoot** lets you try the shot with speed, spin and cue elevation. Tap to aim or drag the cue sideways. Pull the cue back to set power and release to shoot. Slide it back to where you started to cancel. The power slider and **Shoot** button also work when there's little room behind the cue.
- **Set up** guides you in reproducing a layout on a real table. Open **Ball** to tap or drag targets from the game rack, then tap **Done**. A green check means the ball is in place. If the camera sees a different ball at the right spot, tap **Confirm** to accept the one you selected. Use **Diamonds** for one ball at a time when tracking is difficult. Changing table sizes preserves positions relative to the rail diamonds, subject to ball clearance.
- **Share** sends an image of the current shot or an editable link for the full sequence. Compatible browsers can also record a short video tracing drawn paths. Save edits to an incoming link in My shots if you want to keep them.

## Project onto a table

For screen mirroring, connect the phone to the display using its normal mirroring controls. In Tangent choose **Menu → Project**. Drag the four handles to the inside corners of the cushions and tap **Project**. Tap the display to align again, hide paths or black out the image. Alignment is saved in the display browser.

To keep your phone controls off the projector, use the optional laptop companion.

1. Connect the laptop to the projector and put the phone and laptop on the same trusted private Wi-Fi. In this folder run `npm install` once, then `npm run projector`.
2. Open the printed display address on the laptop. Put that window on the projector, enter fullscreen and align the four handles.
3. Scan the terminal QR code with your phone. If there are several, choose the address on the same Wi-Fi network. Draw or import a photo and tap **Go live**. Tap **Black out** to clear the display.
4. Press **Ctrl+C** on the laptop to stop the companion. Each start generates a fresh session link.

The controller uses a separate local copy of Tangent over unencrypted HTTP. Use only on a trusted network and keep the QR code private. The companion relays the current layout and markings in memory. Photos stay on the phone. If the browser blocks the live camera, use **Scan → Choose photo**. To bring in a saved shot, use **Share → Copy interactive link** in the installed app, then paste it into **Menu → More** on the controller.

## Quick Start

```bash
npm install
npm run dev
```

Open [http://localhost:5173](http://localhost:5173) — or install the live HTTPS PWA directly on iPhone / Android via *Add to Home Screen*.

## Scripts
- `npm run projector` — Build and start the optional local display companion
- `npm run dev` — Start local dev server (LAN-accessible via `--host`)
- `npm run check` — Strict TypeScript check (`tsc --noEmit`)
- `npm run test` — Run the unit tests (3D-spin physics incl. cue elevation & massé, homography, 3D pose & parallax, table/ball detection on ray-traced scenes incl. tables that overflow the frame, ball naming for TV and traditional sets, stripes vs solids, drill placement, Back-button handling, drills)
- `npm run build` — Production build to `dist/`
