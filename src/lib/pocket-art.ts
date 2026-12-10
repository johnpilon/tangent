import { useEffect, useState } from 'react';
import type { TableSizeId } from '@/types/tangent';
import { TABLE_ARTWORK } from './table-spec';

/**
 * Pocket shapes that differ from the stock (8ft / 9ft) table artwork:
 *
 *  - 'bar'      7ft bar box: the cushions stop shorter of every pocket, so the mouths are drawn
 *               as wide as the physics already plays them (the balls are bigger on a 7ft, so
 *               the stock mouths looked tight).
 *  - 'snooker'  12ft snooker: the cushion ends are rounded and run further into the pocket,
 *               leaving the narrow curved jaws of a snooker table instead of pool's flat facings.
 *
 * The table is two raster layers (cloth + cushions under wood rails + pocket holes), so each
 * variant is a third, mostly transparent image painted over both: new cushion ends cloned from
 * the cushion itself, or the bed cloth that shows once a cushion end is cut back. Every pixel in
 * it comes from the cloth layer, so it takes the same cloth-colour filter.
 */
export type PocketArtVariant = 'bar' | 'snooker';

export function pocketArtVariantFor(tableSizeId: TableSizeId): PocketArtVariant | null {
  if (tableSizeId === '7ft') return 'bar';
  if (tableSizeId === '12ft-snooker') return 'snooker';
  return null;
}

/**
 * One cushion end. (nx, ny) is where its nose line meets the pocket facing in the artwork,
 * (dx, dy) runs along the rail toward the pocket, (ox, oy) from the nose back into the rail and
 * `depth` is the cushion's thickness there. Measured off the artwork, which is not quite
 * symmetric (the near rail is drawn a little deeper than the far one).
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
}

const JAWS: readonly Jaw[] = [
  { kind: 'corner', nx: 164, ny: 117, dx: -1, dy: 0, ox: 0, oy: -1, depth: 29 },
  { kind: 'corner', nx: 116, ny: 173, dx: 0, dy: -1, ox: -1, oy: 0, depth: 31 },
  { kind: 'corner', nx: 1517, ny: 118, dx: 1, dy: 0, ox: 0, oy: -1, depth: 29 },
  { kind: 'corner', nx: 1568, ny: 172, dx: 0, dy: -1, ox: 1, oy: 0, depth: 31 },
  { kind: 'corner', nx: 116, ny: 754, dx: 0, dy: 1, ox: -1, oy: 0, depth: 31 },
  { kind: 'corner', nx: 169, ny: 810, dx: -1, dy: 0, ox: 0, oy: 1, depth: 30 },
  { kind: 'corner', nx: 1511, ny: 810, dx: 1, dy: 0, ox: 0, oy: 1, depth: 30 },
  { kind: 'corner', nx: 1568, ny: 757, dx: 0, dy: 1, ox: 1, oy: 0, depth: 31 },
  { kind: 'side', nx: 798, ny: 117, dx: 1, dy: 0, ox: 0, oy: -1, depth: 29 },
  { kind: 'side', nx: 886, ny: 118, dx: -1, dy: 0, ox: 0, oy: -1, depth: 29 },
  { kind: 'side', nx: 798, ny: 810, dx: 1, dy: 0, ox: 0, oy: 1, depth: 30 },
  { kind: 'side', nx: 886, ny: 810, dx: -1, dy: 0, ox: 0, oy: 1, depth: 30 },
];

/** How far the stock facing leans toward the pocket per pixel of cushion depth */
const STOCK_FACING_SLOPE = { corner: 1, side: 0.14 } as const;

/** Bar box: artwork pixels cut off each cushion end, along the rail */
export const BAR_CUT_PX = { corner: 14, side: 8 } as const;
/** Snooker: how far each nose runs on toward the pocket before it starts to curve away */
export const SNOOKER_RUN_PX = { corner: 10, side: 2 } as const;
/** Snooker: radius of the rounded cushion end */
export const SNOOKER_ROUND_PX = { corner: 30, side: 20 } as const;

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

function paintBarJaw(ctx: Ctx, cloth: CanvasImageSource, j: Jaw): void {
  const cut = BAR_CUT_PX[j.kind];
  const lean = STOCK_FACING_SLOPE[j.kind];
  const back = j.depth;
  // The sliver of cushion between the new facing and the old one
  const sliver: Array<[number, number]> = [
    at(j, -cut, -0.5),
    at(j, 1.5, -0.5),
    at(j, lean * back + 1.5, back),
    at(j, lean * back - cut, back),
  ];
  // With the cushion end gone the bed cloth shows through: clone it from just inside the nose
  const reach = j.depth + 14;
  trace(ctx, sliver);
  cloneCloth(ctx, cloth, j.ox * reach, j.oy * reach);
  // In the shade of the rail, falling away toward the pocket
  trace(ctx, sliver);
  const [sx, sy] = at(j, 0, 0);
  const [ex, ey] = at(j, 0, back);
  const shade = ctx.createLinearGradient(sx, sy, ex, ey);
  shade.addColorStop(0, 'rgba(0, 0, 0, 0.26)');
  shade.addColorStop(1, 'rgba(0, 0, 0, 0.6)');
  ctx.fillStyle = shade;
  ctx.fill();
  // The new facing: a crisp dark edge on the shortened cushion
  ctx.beginPath();
  ctx.moveTo(...at(j, -cut, 0));
  ctx.lineTo(...at(j, lean * j.depth - cut, j.depth));
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)';
  ctx.stroke();
}

function paintSnookerJaw(out: Ctx, scratch: Ctx, cloth: CanvasImageSource, j: Jaw): void {
  const ctx = scratch;
  ctx.clearRect(0, 0, TABLE_ARTWORK.width, TABLE_ARTWORK.height);
  const run = SNOOKER_RUN_PX[j.kind];
  const round = Math.min(SNOOKER_ROUND_PX[j.kind], j.depth);
  const back = j.depth;
  // Overlap back onto the existing cushion and fade in over it, so no seam shows
  const lead = 34;
  const feather = 26;
  const outline = () => {
    ctx.beginPath();
    ctx.moveTo(...at(j, -lead, 0));
    ctx.lineTo(...at(j, run, 0));
    ctx.arcTo(...at(j, run + round, 0), ...at(j, run + round, round), round);
    ctx.lineTo(...at(j, run + round, back));
    ctx.lineTo(...at(j, -lead, back));
    ctx.closePath();
  };
  // Soft shadow the rounded end throws onto the pocket-mouth cloth
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
  ctx.shadowBlur = 7;
  ctx.shadowOffsetX = j.dx * 1.5 - j.ox * 1.5;
  ctx.shadowOffsetY = j.dy * 1.5 - j.oy * 1.5;
  // Only the new end casts it: the stretch that overlaps the old cushion already has its own
  trace(ctx, [at(j, -3, -60), at(j, 120, -60), at(j, 120, 120), at(j, -3, 120)]);
  ctx.clip();
  outline();
  ctx.fillStyle = '#0d3a22';
  ctx.fill();
  ctx.restore();
  // The cushion itself, cloned from a clean stretch further up the same rail
  const reach = 76;
  outline();
  cloneCloth(ctx, cloth, j.dx * reach, j.dy * reach);
  // Roll the end over: darker toward the curved edge, then a fine outline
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
  ctx.lineWidth = 9;
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.2)';
  ctx.stroke();
  curve();
  ctx.lineWidth = 4;
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.22)';
  ctx.stroke();
  ctx.restore();
  curve();
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)';
  ctx.stroke();
  // Feather the join, then lay the finished jaw onto the overlay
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

/** Cut the wood, the castings and the pocket holes back out of the overlay (they sit on top) */
function punchOutRails(ctx: Ctx, rails: CanvasImageSource): void {
  const { width, height } = TABLE_ARTWORK;
  const mask = document.createElement('canvas');
  mask.width = width;
  mask.height = height;
  const mctx = mask.getContext('2d');
  if (!mctx) return;
  mctx.drawImage(rails, 0, 0);
  const px = mctx.getImageData(0, 0, width, height);
  // Only solid rail pixels count: its soft shadows must not ghost the old cushion end back in
  for (let i = 3; i < px.data.length; i += 4) px.data[i] = px.data[i] > 150 ? 255 : 0;
  mctx.putImageData(px, 0, 0);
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
    if (variant === 'bar') paintBarJaw(ctx, cloth, jaw);
    else paintSnookerJaw(ctx, scratch, cloth, jaw);
  }
  // A bar box keeps its pocket holes where they are; snooker cushions run out over them
  if (variant === 'bar') punchOutRails(ctx, rails);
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
