import type { ImagePoint, QuadCorners } from './table-scanner';

/**
 * Phone camera controls for the live AR view.
 *
 * Browsers expose real lens controls (optical/sensor zoom, exposure compensation, torch) through
 * `MediaStreamTrack.getCapabilities()` on most Android phones and newer iPhones. Where a control
 * is missing we fall back to a digital crop (zoom) or leave it out (exposure), so the same UI
 * works everywhere.
 */

export interface CameraRange {
  min: number;
  max: number;
  step: number;
}

export interface CameraCapabilities {
  /** Hardware zoom range (values below 1 mean the ultra-wide lens is reachable) */
  zoom: CameraRange | null;
  /** Exposure compensation in EV stops */
  exposure: CameraRange | null;
  /** Manual colour temperature in kelvin, with a way back to auto */
  temperature: CameraRange | null;
  torch: boolean;
}

export interface CameraSettings {
  /** Hardware zoom when supported, otherwise the digital crop factor (>= 1) */
  zoom: number;
  exposure: number;
  temperature: number | null;
  torch: boolean;
}

export const NO_CAMERA_CAPABILITIES: CameraCapabilities = {
  zoom: null,
  exposure: null,
  temperature: null,
  torch: false,
};

/** Digital zoom range used when the lens cannot zoom itself */
export const DIGITAL_ZOOM_RANGE: CameraRange = { min: 1, max: 3, step: 0.05 };

export function cameraStep(range: CameraRange, value: number): number {
  const steps = Math.round((value - range.min) / range.step);
  return Number(Math.max(range.min, Math.min(range.max, range.min + steps * range.step)).toFixed(4));
}

interface RawRange {
  min?: number;
  max?: number;
  step?: number;
}

function toRange(raw: unknown): CameraRange | null {
  const r = raw as RawRange | undefined;
  if (!r || typeof r.min !== 'number' || typeof r.max !== 'number' || !(r.max > r.min)) {
    return null;
  }
  return { min: r.min, max: r.max, step: typeof r.step === 'number' && r.step > 0 ? r.step : 0.1 };
}

export function readCameraCapabilities(track: MediaStreamTrack | null | undefined): {
  capabilities: CameraCapabilities;
  settings: CameraSettings;
} {
  const fallback = {
    capabilities: NO_CAMERA_CAPABILITIES,
    settings: { zoom: 1, exposure: 0, torch: false, temperature: null },
  };
  if (!track || typeof track.getCapabilities !== 'function') return fallback;
  try {
    const caps = track.getCapabilities() as Record<string, unknown>;
    const current = (track.getSettings?.() ?? {}) as Record<string, unknown>;
    const zoom = toRange(caps.zoom);
    const exposure = toRange(caps.exposureCompensation);
    const modes = caps.whiteBalanceMode;
    const temperature = Array.isArray(modes) && modes.includes('manual') && modes.includes('continuous')
      ? toRange(caps.colorTemperature) : null;
    const torch = caps.torch === true || (Array.isArray(caps.torch) && caps.torch.includes(true));
    return {
      capabilities: { zoom, exposure, torch, temperature },
      settings: {
        zoom: zoom && typeof current.zoom === 'number' ? current.zoom : 1,
        exposure:
          exposure && typeof current.exposureCompensation === 'number'
            ? current.exposureCompensation
            : 0,
        torch: current.torch === true,
        temperature: temperature && current.whiteBalanceMode === 'manual' &&
          typeof current.colorTemperature === 'number' ? current.colorTemperature : null,
      },
    };
  } catch {
    return fallback;
  }
}

/** Push one hardware setting to the camera. Resolves false when the device refuses it. */
export async function applyCameraSetting(
  track: MediaStreamTrack | null | undefined,
  setting: keyof CameraSettings,
  value: number | boolean | null
): Promise<boolean> {
  if (!track || typeof track.applyConstraints !== 'function') return false;
  try {
    const key = setting === 'exposure' ? 'exposureCompensation' :
      setting === 'temperature' ? 'colorTemperature' : setting;
    const controls: Record<string, unknown> = { [key]: value };
    if (setting === 'temperature') {
      controls.whiteBalanceMode = value === null ? 'continuous' : 'manual';
    }
    // Chromium rejects image controls mixed with stream dimensions. Keep lens
    // controls together so automatic exposure doesn't undo a pinch or manual WB.
    const advanced = Object.assign({}, ...(track.getConstraints?.().advanced ?? []), controls);
    if (setting === 'temperature' && value === null) delete advanced.colorTemperature;
    await track.applyConstraints({ advanced: [advanced] });
    // Advanced constraints can be silently ignored.
    const actual = (track.getSettings?.() ?? {}) as Record<string, unknown>;
    if (setting === 'temperature' && actual.whiteBalanceMode && actual.whiteBalanceMode !== controls.whiteBalanceMode) return false;
    const observed = actual[key];
    return observed === undefined || value === null || observed === value ||
      (typeof observed === 'number' && typeof value === 'number' && Math.abs(observed - value) < 0.001);
  } catch {
    return false;
  }
}

// Constraints use the camera's primary axes. getSettings() and videoWidth/Height
// may already be rotated for a portrait phone. Swapping the request to match
// them would crop the sensor in the opposite direction until the next restart.
export function cameraResolution(width: number, height: number) {
  return {
    width: { ideal: width },
    height: { ideal: height },
    resizeMode: { ideal: 'none' },
  };
}

/**
 * The browser already presents the scene upright, even when its frame shape lags
 * behind a phone rotation. Keep the whole frame when it agrees with the screen.
 * Otherwise use a centred crop in the screen's orientation, never rotate the pixels.
 */
export function cameraViewAspect(videoAspect: number, viewWidth: number, viewHeight: number): number {
  const opposite = (videoAspect - 1) * (viewWidth - viewHeight) < 0;
  return opposite ? 1 / videoAspect : videoAspect;
}

/** Release a stuck sensor crop without switching lenses or asking for a new stream. */
export async function requestNativeCameraFrame(track: MediaStreamTrack): Promise<void> {
  try {
    // No height or aspect constraint. Let the camera choose a native mode.
    const native = { width: { ideal: 1920 }, resizeMode: { exact: 'none' } };
    await track.applyConstraints(native);
  } catch {
    // Some cameras only expose cropped modes. The centred view still works.
  }
}

/**
 * Ask a camera that is already running for a different picture size, on the lens it is using.
 * (Asking for 4K when the stream is opened can make the browser pick another lens that happens
 * to offer it.) The camera settles on the nearest size it has. Resolves false if it refuses.
 */
export async function requestCameraResolution(
  track: MediaStreamTrack | null | undefined,
  width: number,
  height: number
): Promise<boolean> {
  if (!track || typeof track.applyConstraints !== 'function') return false;
  try {
    const caps = (track.getCapabilities?.() ?? {}) as { width?: { max?: number } };
    const current = track.getSettings?.() ?? {};
    const longSide = Math.max(current.width ?? 0, current.height ?? 0);
    // Nothing sharper to be had than what is already streaming
    if (width > longSide && typeof caps.width?.max === 'number' && caps.width.max <= longSide) return false;
    await track.applyConstraints(cameraResolution(width, height));
    return true;
  } catch {
    return false;
  }
}

/**
 * Source rectangle of the video that fills a W x H view ("cover" fit), optionally cropped in
 * further by a digital zoom factor. Use as drawImage(video, sx, sy, sw, sh, 0, 0, W, H).
 */
export function coverSourceRect(
  videoW: number,
  videoH: number,
  viewW: number,
  viewH: number,
  digitalZoom: number = 1
): { sx: number; sy: number; sw: number; sh: number } {
  const z = Math.max(1, digitalZoom);
  const viewAspect = viewW / viewH;
  let sw = videoW;
  let sh = videoW / viewAspect;
  if (sh > videoH) {
    sh = videoH;
    sw = videoH * viewAspect;
  }
  sw /= z;
  sh /= z;
  return { sx: (videoW - sw) * 0.5, sy: (videoH - sh) * 0.5, sw, sh };
}

/**
 * The detector labels corners afresh every frame. Rotate the new quad's labelling so each corner
 * keeps following the same physical pocket as the previous frame. `allowQuarterTurns` = false
 * keeps long rails long (only the 180-degree relabelling is considered).
 */
export function alignCornerLabels(
  prev: QuadCorners,
  next: QuadCorners,
  allowQuarterTurns: boolean = false
): QuadCorners {
  let best = next;
  let bestCost = Infinity;
  for (let shift = 0; shift < 4; shift += allowQuarterTurns ? 1 : 2) {
    const cand: QuadCorners = [
      next[shift % 4],
      next[(shift + 1) % 4],
      next[(shift + 2) % 4],
      next[(shift + 3) % 4],
    ];
    let cost = 0;
    for (let i = 0; i < 4; i++) cost += Math.hypot(cand[i].x - prev[i].x, cand[i].y - prev[i].y);
    if (cost < bestCost) {
      bestCost = cost;
      best = cand;
    }
  }
  return best;
}

/**
 * Pocket snap: if a hand-dragged corner ends up near a corner the detector found (where the two
 * cushion lines actually meet), use the detected one. The pocket mouth is 4-6" of nothing, so a
 * finger can never place this point as well as the two straight cushion edges can.
 */
export function snapCornerToDetected(
  dragged: ImagePoint,
  detected: QuadCorners | null,
  maxDistPx: number
): { point: ImagePoint; snapped: boolean } {
  if (!detected) return { point: dragged, snapped: false };
  let best: ImagePoint | null = null;
  let bestDist = maxDistPx;
  for (const c of detected) {
    const d = Math.hypot(c.x - dragged.x, c.y - dragged.y);
    if (d <= bestDist) {
      bestDist = d;
      best = c;
    }
  }
  return best ? { point: { x: best.x, y: best.y }, snapped: true } : { point: dragged, snapped: false };
}

export function scaleQuad(q: QuadCorners, k: number): QuadCorners {
  return [
    { x: q[0].x * k, y: q[0].y * k },
    { x: q[1].x * k, y: q[1].y * k },
    { x: q[2].x * k, y: q[2].y * k },
    { x: q[3].x * k, y: q[3].y * k },
  ];
}
