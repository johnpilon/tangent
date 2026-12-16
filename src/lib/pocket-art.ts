import { useEffect, useState } from 'react';
import type { TableSizeId } from '@/types/tangent';
import { TABLE_ARTWORK } from './table-spec';

/**
 * Pocket shapes that differ from the stock (8ft / 9ft) table artwork:
 *
 *  - 'bar'      7ft bar box: the cushions stop shorter of every pocket, so the mouths are drawn
 *               as wide as the physics already plays them (balls are bigger on a 7ft, so stock
 *               mouths looked tight). The stock artwork is smoothly warped along each rail so
 *               every cushion end keeps its own bevel, highlight and shadows; only the solid
 *               wood, metal and pocket holes are cut out, so they stay on top untouched.
 *  - 'snooker'  12ft snooker: the cushion ends are rounded and run smoothly into the pocket mouth,
 *               leaving the narrow curved jaws of a snooker table while staying strictly inside
 *               the wood rails and brushed-nickel pocket castings.
 */
export type PocketArtVariant = 'bar' | 'snooker';

export function pocketArtVariantFor(tableSizeId: TableSizeId): PocketArtVariant | null {
  if (tableSizeId === '7ft') return 'bar';
  if (tableSizeId === '12ft-snooker') return 'snooker';
  return null;
}

/**
 * One cushion end, measured directly off brunswick-cloth.png & brunswick-rails.png:
 *  - (nx, ny) is where the cushion nose line meets the pocket facing
 *  - (dx, dy) runs along the rail toward the pocket
 *  - (ox, oy) runs from the nose back into the wood rail
 *  - `depth`  is the cushion cloth thickness (nose to wood rail)
 *  - `slope`  is how far the stock facing leans toward the pocket per pixel of cushion depth
 *  - `shadow` is how far the cushion's cast drop shadow extends onto the bed cloth
 */
export interface Jaw {
  kind: 'corner' | 'side';
  nx: number;
  ny: number;
  dx: number;
  dy: number;
  ox: number;
  oy: number;
  depth: number;
  slope: number;
  shadow: number;
}

export const JAWS: readonly Jaw[] = [
  // Top long rail (wood ends at y=87, cushion y=88..117, cast shadow y=118..134)
  { kind: 'corner', nx: 162, ny: 117, dx: -1, dy: 0, ox: 0, oy: -1, depth: 29, slope: 0.93, shadow: 16 },
  { kind: 'corner', nx: 1521, ny: 117, dx: 1, dy: 0, ox: 0, oy: -1, depth: 29, slope: 0.97, shadow: 16 },
  { kind: 'side', nx: 798, ny: 117, dx: 1, dy: 0, ox: 0, oy: -1, depth: 29, slope: 0.11, shadow: 16 },
  { kind: 'side', nx: 886, ny: 117, dx: -1, dy: 0, ox: 0, oy: -1, depth: 29, slope: 0.04, shadow: 16 },
  // Bottom long rail (cushion y=810..839, wood starts at y=840, minimal bed shadow)
  { kind: 'corner', nx: 164, ny: 810, dx: -1, dy: 0, ox: 0, oy: 1, depth: 30, slope: 0.90, shadow: 3 },
  { kind: 'corner', nx: 1521, ny: 810, dx: 1, dy: 0, ox: 0, oy: 1, depth: 30, slope: 0.93, shadow: 3 },
  { kind: 'side', nx: 800, ny: 810, dx: 1, dy: 0, ox: 0, oy: 1, depth: 30, slope: 0.07, shadow: 3 },
  { kind: 'side', nx: 886, ny: 810, dx: -1, dy: 0, ox: 0, oy: 1, depth: 30, slope: 0.04, shadow: 3 },
  // Left short rail (wood ends at x=84, cushion x=85..116, cast shadow x=117..130)
  { kind: 'corner', nx: 116, ny: 169, dx: 0, dy: -1, ox: -1, oy: 0, depth: 31, slope: 0.84, shadow: 14 },
  { kind: 'corner', nx: 116, ny: 756, dx: 0, dy: 1, ox: -1, oy: 0, depth: 31, slope: 0.90, shadow: 14 },
  // Right short rail (cast shadow x=1562..1567, cushion x=1568..1599, wood starts at x=1600)
  { kind: 'corner', nx: 1568, ny: 171, dx: 0, dy: -1, ox: 1, oy: 0, depth: 31, slope: 0.84, shadow: 6 },
  { kind: 'corner', nx: 1568, ny: 754, dx: 0, dy: 1, ox: 1, oy: 0, depth: 31, slope: 0.90, shadow: 6 },
];

/** Bar box: artwork pixels each cushion end is shortened back from the pocket */
export const BAR_CUT_PX = { corner: 12, side: 7 } as const;
/** Snooker: how far each nose runs on toward the pocket before curving away */
export const SNOOKER_RUN_PX = { corner: 7, side: 1 } as const;
/** Snooker: radius of the rounded cushion end */
export const SNOOKER_ROUND_PX = { corner: 26, side: 18 } as const;

type Ctx = CanvasRenderingContext2D;

function at(j: Jaw, s: number, t: number): [number, number] {
  return [j.nx + j.dx * s + j.ox * t, j.ny + j.dy * s + j.oy * t];
}

function trace(ctx: Ctx, pts: Array<[number, number]>): void {
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.closePath();
}

/** Draw the cloth layer shifted by (shiftX, shiftY), visible only through the current path */
function cloneCloth(ctx: Ctx, cloth: CanvasImageSource, shiftX: number, shiftY: number): void {
  ctx.save();
  ctx.clip();
  ctx.drawImage(cloth, shiftX, shiftY);
  ctx.restore();
}

/** Bar box warp: how the along-rail shift fades in and out around each jaw (artwork px) */
export const BAR_WARP = {
  /** Shift is full from this far behind the new nose... */
  hold: { corner: 22, side: 22 },
  /** ...and eases in over this much more cushion behind that (cushion is uniform, so invisible) */
  easeIn: { corner: 24, side: 24 },
  /** Shift stays full this far past the new facing, so the whole bevel & nose move as one */
  margin: { corner: 2, side: 2 },
  /** Then eases out across the pocket mouth, or sooner where the pocket hole is nearer */
  easeOut: { corner: 30, side: 18 },
  /** Below the cast shadow the shift eases out over this much bed cloth */
  bedFade: 10,
} as const;

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const k = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return k * k * (3 - 2 * k);
}

/** Where the stock facing crosses a row `t` px into the rail (0 below the nose line) */
function stockFacingS(j: Jaw, t: number): number {
  return j.slope * Math.min(Math.max(t, 0), j.depth);
}

/**
 * Bar box warp for one artwork pixel, in jaw coordinates: `s` runs along the rail toward the pocket
 * from the stock nose, `t` from the nose line into the rail. `holeS` is where the stock cloth's
 * pocket hole starts along that row (null when it is out of reach).
 *
 * Returns the `s` to sample the stock artwork at, or null where the artwork is left untouched.
 * The mapping is continuous and never runs backwards, so it cannot open a seam: the cushion end,
 * its facing bevel and cast shadow slide back by the full cut, the cushion behind eases into it,
 * and the pocket mouth is stretched to meet the untouched hole edge.
 */
export function barSourceS(j: Jaw, s: number, t: number, holeS: number | null): number | null {
  const kind = j.kind;
  const cut = BAR_CUT_PX[kind];
  const across = smoothstep(-j.shadow - BAR_WARP.bedFade, -j.shadow, t);
  if (across <= 0) return null;
  const newFacing = stockFacingS(j, t) - cut;
  const u = s - newFacing;
  const hold = BAR_WARP.hold[kind];
  const margin = BAR_WARP.margin[kind];
  let along: number;
  if (u < -hold) {
    along = smoothstep(-hold - BAR_WARP.easeIn[kind], -hold, u);
  } else if (u <= margin) {
    along = 1;
  } else {
    // Ease out across the mouth, finishing at the hole edge if that comes first
    const reach = holeS === null ? Infinity : holeS - newFacing - margin;
    const span = Math.min(BAR_WARP.easeOut[kind], reach);
    if (span <= 0) return null;
    const k = (u - margin) / span;
    // Smooth where there is room; a straight ramp where the hole is close keeps the warp monotonic
    along = span >= 1.5 * cut ? 1 - smoothstep(0, 1, k) : 1 - Math.min(1, Math.max(0, k));
  }
  const w = along * across;
  if (w <= 0) return null;
  const from = s + cut * w;
  // Never reach into the hole: where a cushion ran right up to it, its edge is extended instead
  return holeS === null ? from : Math.min(from, holeS - 1);
}

/** Rows either side blended in where the mouth is stretched hardest */
const BAR_BLUR_ROWS = 3;
/** Stretch (source px per artwork px) below which that blending starts */
const BAR_BLUR_BELOW = 0.7;

/** Rails pixels that are soft dark shading (casting shadows, hole rims), not solid wood or metal */
function isRailShade(r: number, g: number, b: number, a: number): boolean {
  return a > 0 && a < 240 && Math.max(r, g, b) < 48 && r <= g + 6;
}

interface BarSources {
  /** Stock cloth with the rails' soft shading laid over it: what the warp moves */
  art: Uint8ClampedArray;
  /** Alpha of the solid rails (wood, metal, pocket holes) that stay put above the overlay */
  solid: Uint8ClampedArray;
  width: number;
  height: number;
}

function barSources(cloth: ImageData, rails: ImageData): BarSources {
  const { width, height } = cloth;
  const art = new Uint8ClampedArray(cloth.data);
  const solid = new Uint8ClampedArray(width * height);
  const c = cloth.data;
  const r = rails.data;
  for (let p = 0, i = 0; p < solid.length; p++, i += 4) {
    const ra = r[i + 3];
    if (ra === 0) continue;
    if (!isRailShade(r[i], r[i + 1], r[i + 2], ra)) {
      solid[p] = ra;
      continue;
    }
    // Shading over cloth, composited so it travels with the cushion it falls on
    const sa = ra / 255;
    const ca = c[i + 3] / 255;
    const oa = sa + ca * (1 - sa);
    if (oa <= 0) continue;
    for (let k = 0; k < 3; k++) art[i + k] = (r[i + k] * sa + c[i + k] * ca * (1 - sa)) / oa;
    art[i + 3] = oa * 255;
  }
  return { art, solid, width, height };
}

/**
 * 7ft Bar Box jaw.
 *
 * The stock artwork is warped along the rail (see `barSourceS`) so each cushion end, with its
 * own bevel, highlight and shadows, sits `cut` px further from the pocket. Every pixel is the stock
 * artwork's own colour and shading, the warp eases in and out in both directions, and only the
 * solid rails are cut away, so no edge, lighter patch or dark notch can show.
 */
function paintBarJaw(out: ImageData, src: BarSources, j: Jaw): void {
  const { width, height, art, solid } = src;
  const dst = out.data;
  const cut = BAR_CUT_PX[j.kind];
  const sMin = Math.floor(-cut - BAR_WARP.hold[j.kind] - BAR_WARP.easeIn[j.kind]) - 1;
  const sMax = Math.ceil(j.slope * j.depth - cut + BAR_WARP.margin[j.kind] + BAR_WARP.easeOut[j.kind]) + 1;
  const tMin = Math.floor(-j.shadow - BAR_WARP.bedFade) - 1;
  const tMax = j.depth + 2;
  // Rails are axis-aligned: d and o are unit axis vectors
  const px = (s: number, t: number) => j.nx + j.dx * s + j.ox * t;
  const py = (s: number, t: number) => j.ny + j.dy * s + j.oy * t;
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height;
  const alphaAt = (x: number, y: number) => art[(y * width + x) * 4 + 3];

  // Each row's mapping first (it depends on where that row meets the pocket hole)
  const rows = new Map<number, { holeS: number | null }>();
  for (let t = tMin - BAR_BLUR_ROWS; t <= tMax + BAR_BLUR_ROWS; t++) {
    let holeS: number | null = null;
    // Search from just behind the new nose for where this row's cloth runs into the hole
    for (let s = Math.floor(stockFacingS(j, t) - cut - 2); s <= sMax + 40; s++) {
      const x = px(s, t);
      const y = py(s, t);
      if (!inside(x, y)) break;
      if (alphaAt(x, y) < 128) {
        holeS = s;
        break;
      }
    }
    rows.set(t, { holeS });
  }

  const rgba = [0, 0, 0, 0];
  /** Premultiplied sample of the artwork at `from` along row `t`; adds into rgba with `weight` */
  const sample = (from: number, t: number, weight: number): void => {
    const s0 = Math.floor(from);
    const f = from - s0;
    const x0 = px(s0, t);
    const y0 = py(s0, t);
    const x1 = px(s0 + 1, t);
    const y1 = py(s0 + 1, t);
    if (!inside(x0, y0) || !inside(x1, y1)) return;
    const i0 = (y0 * width + x0) * 4;
    const i1 = (y1 * width + x1) * 4;
    const w0 = (art[i0 + 3] / 255) * (1 - f) * weight;
    const w1 = (art[i1 + 3] / 255) * f * weight;
    for (let k = 0; k < 3; k++) rgba[k] += art[i0 + k] * w0 + art[i1 + k] * w1;
    rgba[3] += w0 + w1;
  };

  for (let t = tMin; t <= tMax; t++) {
    const { holeS } = rows.get(t)!;
    for (let s = sMin; s <= sMax; s++) {
      const x = px(s, t);
      const y = py(s, t);
      if (!inside(x, y)) continue;
      const from = barSourceS(j, s, t, holeS);
      if (from === null) continue;
      rgba[0] = rgba[1] = rgba[2] = rgba[3] = 0;
      sample(from, t, 1);
      const a = rgba[3];
      // Where a thin sliver of the mouth is stretched wide its felt grain would smear into
      // streaks along the rail, so soften it across neighbouring rows by how much it stretches
      const before = barSourceS(j, s - 0.5, t, holeS) ?? from - 0.5;
      const after = barSourceS(j, s + 0.5, t, holeS) ?? from + 0.5;
      const squeeze = 1 - Math.min(1, Math.max(0, (after - before) / BAR_BLUR_BELOW));
      const reach = squeeze * BAR_BLUR_ROWS;
      for (let dt = 1; dt <= Math.ceil(reach); dt++) {
        const weight = Math.max(0, 1 - (dt - 1) / Math.max(reach, 1e-6)) * squeeze;
        for (const nt of [t - dt, t + dt]) {
          const row = rows.get(nt);
          const nFrom = row ? barSourceS(j, s, nt, row.holeS) : null;
          if (nFrom !== null) sample(nFrom, nt, weight);
        }
      }
      const p = y * width + x;
      const o = p * 4;
      // Solid rails stay on top, untouched
      const keep = a * (1 - solid[p] / 255);
      if (a <= 0 || keep <= 0 || rgba[3] <= 0) {
        dst[o] = dst[o + 1] = dst[o + 2] = dst[o + 3] = 0;
        continue;
      }
      for (let k = 0; k < 3; k++) dst[o + k] = rgba[k] / rgba[3];
      dst[o + 3] = keep * 255;
    }
  }
}

/**
 * 12ft Snooker jaw:
 * Extends each cushion smoothly into a rounded snooker horn cloned from the exact same rail's
 * cloth, with soft bevel shading and a feathered seam.
 */
function paintSnookerJaw(out: Ctx, scratch: Ctx, cloth: CanvasImageSource, j: Jaw): void {
  const ctx = scratch;
  ctx.clearRect(0, 0, TABLE_ARTWORK.width, TABLE_ARTWORK.height);
  const run = SNOOKER_RUN_PX[j.kind];
  const round = Math.min(SNOOKER_ROUND_PX[j.kind], j.depth - 1);
  const back = j.depth;
  const lead = 32;
  const feather = 22;

  const outline = () => {
    ctx.beginPath();
    ctx.moveTo(...at(j, -lead, 0));
    ctx.lineTo(...at(j, run, 0));
    ctx.arcTo(...at(j, run + round, 0), ...at(j, run + round, round), round);
    ctx.lineTo(...at(j, run + round, back));
    ctx.lineTo(...at(j, -lead, back));
    ctx.closePath();
  };

  // Soft shadow cast by the rounded horn onto the pocket-mouth cloth
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.5)';
  ctx.shadowBlur = 6;
  ctx.shadowOffsetX = j.dx * 1.4 - j.ox * 1.4;
  ctx.shadowOffsetY = j.dy * 1.4 - j.oy * 1.4;
  trace(ctx, [at(j, -2, -40), at(j, 90, -40), at(j, 90, 90), at(j, -2, 90)]);
  ctx.clip();
  outline();
  ctx.fillStyle = '#0b351e';
  ctx.fill();
  ctx.restore();

  // Clone the cushion itself from a clean stretch further back on the same rail
  const reach = 68;
  outline();
  cloneCloth(ctx, cloth, j.dx * reach, j.dy * reach);

  // Subtle curved bevel roll-off along the rounded snooker horn
  const curve = () => {
    ctx.beginPath();
    ctx.moveTo(...at(j, run, 0));
    ctx.arcTo(...at(j, run + round, 0), ...at(j, run + round, round), round);
    ctx.lineTo(...at(j, run + round, back));
  };
  ctx.save();
  outline();
  ctx.clip();
  curve();
  ctx.lineWidth = 7;
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.18)';
  ctx.stroke();
  curve();
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.24)';
  ctx.stroke();
  ctx.restore();

  curve();
  ctx.lineWidth = 1.1;
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)';
  ctx.stroke();

  // Feather the join cleanly back into the stock cushion
  const [fx0, fy0] = at(j, -lead, 0);
  const [fx1, fy1] = at(j, -lead + feather, 0);
  const fade = ctx.createLinearGradient(fx0, fy0, fx1, fy1);
  fade.addColorStop(0, 'rgba(0, 0, 0, 0)');
  fade.addColorStop(1, 'rgba(0, 0, 0, 1)');
  ctx.save();
  ctx.globalCompositeOperation = 'destination-in';
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, TABLE_ARTWORK.width, TABLE_ARTWORK.height);
  ctx.restore();

  out.drawImage(ctx.canvas, 0, 0);
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('pocket art: table image failed to load'));
    img.src = src;
  });
}

/**
 * Smoothly cut out the wood rails and metal pocket castings from the snooker overlay using full
 * anti-aliased alpha so nothing ever hangs over a rail.
 *
 * We keep the deep black pocket drop (`r+g+b <= 42`) open so the rounded snooker
 * cushion horns curve naturally into the pocket mouth while never overlapping wood or metal.
 */
function punchOutRails(ctx: Ctx, rails: CanvasImageSource, keepPocketBlack: boolean): void {
  const { width, height } = TABLE_ARTWORK;
  const mask = document.createElement('canvas');
  mask.width = width;
  mask.height = height;
  const mctx = mask.getContext('2d');
  if (!mctx) return;
  mctx.drawImage(rails, 0, 0);

  if (keepPocketBlack) {
    const px = mctx.getImageData(0, 0, width, height);
    const d = px.data;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] === 0) continue;
      // Wood rails & brushed metal castings are bright; pocket leather holes are near-black
      const lum = d[i] + d[i + 1] + d[i + 2];
      if (lum <= 42) d[i + 3] = 0;
    }
    mctx.putImageData(px, 0, 0);
  }

  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.drawImage(mask, 0, 0);
  ctx.restore();
}

async function buildPocketOverlay(
  clothSrc: string,
  railsSrc: string,
  variant: PocketArtVariant
): Promise<string> {
  const [cloth, rails] = await Promise.all([loadImage(clothSrc), loadImage(railsSrc)]);
  const canvas = document.createElement('canvas');
  canvas.width = TABLE_ARTWORK.width;
  canvas.height = TABLE_ARTWORK.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('pocket art: no 2d canvas');
  const scratchCanvas = document.createElement('canvas');
  scratchCanvas.width = TABLE_ARTWORK.width;
  scratchCanvas.height = TABLE_ARTWORK.height;
  const scratch = scratchCanvas.getContext('2d');
  if (!scratch) throw new Error('pocket art: no 2d canvas');

  if (variant === 'bar') {
    // Bar box warps the stock cloth (plus the rails' soft shading) and cuts out the solid rails
    // itself, pixel by pixel
    const { width, height } = TABLE_ARTWORK;
    scratch.drawImage(cloth, 0, 0);
    const clothPx = scratch.getImageData(0, 0, width, height);
    scratch.clearRect(0, 0, width, height);
    scratch.drawImage(rails, 0, 0);
    const railsPx = scratch.getImageData(0, 0, width, height);
    scratch.clearRect(0, 0, width, height);
    const sources = barSources(clothPx, railsPx);
    const outPx = ctx.createImageData(width, height);
    for (const jaw of JAWS) paintBarJaw(outPx, sources, jaw);
    ctx.putImageData(outPx, 0, 0);
  } else {
    for (const jaw of JAWS) paintSnookerJaw(ctx, scratch, cloth, jaw);
    // Snooker masks wood & metal castings, keeping the pocket drop open for the rounded horns
    punchOutRails(ctx, rails, true);
  }

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  return blob ? URL.createObjectURL(blob) : canvas.toDataURL('image/png');
}

const overlayCache = new Map<string, Promise<string>>();

/** Overlay image URL for a pocket variant (built once per variant, then reused) */
export function getPocketOverlayUrl(
  clothSrc: string,
  railsSrc: string,
  variant: PocketArtVariant
): Promise<string> {
  const key = `${variant}|${clothSrc}|${railsSrc}`;
  let pending = overlayCache.get(key);
  if (!pending) {
    pending = buildPocketOverlay(clothSrc, railsSrc, variant);
    pending.catch(() => overlayCache.delete(key));
    overlayCache.set(key, pending);
  }
  return pending;
}

/** The pocket overlay for a table size, or null (stock artwork, or still being painted) */
export function usePocketOverlay(
  clothSrc: string,
  railsSrc: string,
  tableSizeId: TableSizeId
): string | null {
  const variant = pocketArtVariantFor(tableSizeId);
  const [state, setState] = useState<{ variant: PocketArtVariant; url: string } | null>(null);
  useEffect(() => {
    if (!variant) return;
    let live = true;
    getPocketOverlayUrl(clothSrc, railsSrc, variant)
      .then((url) => {
        if (live) setState({ variant, url });
      })
      .catch(() => {
        // Stock pockets are a fine fallback
      });
    return () => {
      live = false;
    };
  }, [clothSrc, railsSrc, variant]);
  return variant && state?.variant === variant ? state.url : null;
}
