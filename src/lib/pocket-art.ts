import { useEffect, useState } from 'react';
import type { TableSizeId } from '@/types/tangent';
import { TABLE_ARTWORK } from './table-spec';

/**
 * Pocket shapes that differ from the stock (8ft / 9ft) table artwork:
 *
 *  - 'bar'      7ft bar box: the cushions stop shorter of every pocket, so the mouths are drawn
 *               as wide as the physics already plays them (balls are bigger on a 7ft, so stock
 *               mouths looked tight). The original cushion bevel & shadow are shifted back cleanly
 *               and masked against the wood rails & pocket castings with full anti-aliased alpha.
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
interface Jaw {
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

const JAWS: readonly Jaw[] = [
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

/**
 * 7ft Bar Box jaw:
 * 1. Replaces the removed cushion sliver AND its orphaned bed drop-shadow with matching nearby
 *    bed cloth gently shaded toward the pocket throat.
 * 2. Clones the authentic stock cushion end shifted back by `-cut` pixels along the rail so the
 *    new shortened jaw keeps the exact original Brunswick bevel, highlight, and colour!
 */
function paintBarJaw(out: Ctx, scratch: Ctx, cloth: CanvasImageSource, j: Jaw): void {
  const cut = BAR_CUT_PX[j.kind];
  const back = j.depth;
  const topS = j.slope * back;

  // Step 1: Cover the cut-back cushion sliver + its cast drop shadow with authentic bed cloth
  const throat: Array<[number, number]> = [
    at(j, -cut - 2, -j.shadow),
    at(j, 3, -j.shadow),
    at(j, 3, 0),
    at(j, topS + 4, back),
    at(j, topS - cut - 1, back),
    at(j, -cut - 2, 0),
  ];
  // Sample clean bed cloth just inside the shadow line so colour & felt grain match 100%
  const sampleReach = j.depth + j.shadow + 14;
  trace(out, throat);
  cloneCloth(out, cloth, j.ox * sampleReach, j.oy * sampleReach);

  // Subtle ambient shade deeper in the pocket throat (matches the natural rail-to-pocket falloff)
  trace(out, throat);
  const [sx, sy] = at(j, 0, -j.shadow * 0.4);
  const [ex, ey] = at(j, 0, back);
  const shade = out.createLinearGradient(sx, sy, ex, ey);
  shade.addColorStop(0, 'rgba(0, 0, 0, 0.04)');
  shade.addColorStop(0.5, 'rgba(0, 0, 0, 0.22)');
  shade.addColorStop(1, 'rgba(0, 0, 0, 0.48)');
  out.fillStyle = shade;
  out.fill();

  // Step 2: Shift the authentic stock cushion end (including its facing bevel & nose shadow)
  // back by -cut pixels along the rail, feathered cleanly onto the existing cushion.
  scratch.clearRect(0, 0, TABLE_ARTWORK.width, TABLE_ARTWORK.height);
  const lead = 34;
  const feather = 18;
  const jawPoly: Array<[number, number]> = [
    at(j, -cut - lead, -j.shadow),
    at(j, -cut + 1.5, -j.shadow),
    at(j, -cut + 1.5, 0),
    at(j, topS - cut + 1.5, back),
    at(j, -cut - lead, back),
  ];
  trace(scratch, jawPoly);
  cloneCloth(scratch, cloth, -j.dx * cut, -j.dy * cut);

  // Feather the back join so no seam ever appears on the cushion
  const [fx0, fy0] = at(j, -cut - lead, 0);
  const [fx1, fy1] = at(j, -cut - lead + feather, 0);
  const fade = scratch.createLinearGradient(fx0, fy0, fx1, fy1);
  fade.addColorStop(0, 'rgba(0, 0, 0, 0)');
  fade.addColorStop(1, 'rgba(0, 0, 0, 1)');
  scratch.save();
  scratch.globalCompositeOperation = 'destination-in';
  scratch.fillStyle = fade;
  scratch.fillRect(0, 0, TABLE_ARTWORK.width, TABLE_ARTWORK.height);
  scratch.restore();

  out.drawImage(scratch.canvas, 0, 0);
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
 * Smoothly cut out the wood rails, metal pocket castings, and (for bar box) the deep pocket holes
 * from the overlay using full anti-aliased alpha so nothing ever hangs over a rail or pocket!
 *
 * For snooker, we keep the deep black pocket drop (`r+g+b <= 42`) open so the rounded snooker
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

  for (const jaw of JAWS) {
    if (variant === 'bar') paintBarJaw(ctx, scratch, cloth, jaw);
    else paintSnookerJaw(ctx, scratch, cloth, jaw);
  }
  // Bar box masks out the entire rails + pocket holes cleanly; snooker masks wood & metal castings
  punchOutRails(ctx, rails, variant === 'snooker');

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
