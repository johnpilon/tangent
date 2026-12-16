import type { CueSpeed, CueTipState, TablePoint } from '@/types/tangent';

// Screen pixels, independent of table size and pinch zoom. Leave a forgiving
// patch at the starting point where the player can put the cue back down.
const DRAG_SLOP = 7;
const MIN_PULL = 16;
const FULL_PULL = 136;

export type CuePull = { distance: number; speedFine: number | null };
export type CueIntent = 'pending' | 'steer' | 'pull';

function edgeDistance(start: TablePoint, x: number, y: number, width: number, height: number) {
  const room = (at: number, dir: number, size: number) =>
    dir > 0 ? (size - at) / dir : dir < 0 ? -at / dir : Infinity;
  return Math.min(room(start.x, x, width), room(start.y, y, height));
}

/** Freeze the tip-to-butt direction at pickup. Shorten the throw near a screen edge. */
export function cueAxis(aim: TablePoint, portrait: boolean, start: TablePoint, width: number, height: number) {
  const x = portrait ? -aim.y : -aim.x;
  const y = portrait ? aim.x : -aim.y;
  const space = edgeDistance(start, x, y, width, height);
  return { x, y, range: Math.max(56, Math.min(FULL_PULL, space - 14)) };
}

/** Keep the tip visible when the cue ball is close to the rail. */
export function cueTipGap(
  center: TablePoint, aim: TablePoint, table: { width: number; height: number },
  restGap: number, pullPx: number, unitsPerPx: number
) {
  const free = edgeDistance(center, -aim.x, -aim.y, table.width, table.height) - restGap;
  return restGap + pullPx * Math.min(unitsPerPx, Math.max(0, free * 0.8) / FULL_PULL);
}

export function sampleCueDrag(
  axis: ReturnType<typeof cueAxis>,
  intent: CueIntent,
  dx: number,
  dy: number
): { intent: 'pending' | 'steer' } | { intent: 'pull'; pull: CuePull } {
  const along = dx * axis.x + dy * axis.y;
  if (intent === 'pending') {
    if (Math.hypot(dx, dy) < DRAG_SLOP) return { intent: 'pending' };
    // Choose once. A sideways adjustment must never turn into a shot on lift-off.
    const across = Math.abs(dx * axis.y - dy * axis.x);
    intent = along > 1.35 * across ? 'pull' : 'steer';
  }
  if (intent === 'steer') return { intent };
  const distance = Math.max(0, Math.min(along, axis.range));
  const fraction = (distance - MIN_PULL) / (axis.range - MIN_PULL);
  const speedFine = fraction < 0 ? null : 1 + Math.round(fraction * 80) / 20;
  return { intent, pull: { distance, speedFine } };
}

export function withCuePower(tip: CueTipState, speedFine: number): CueTipState {
  return { ...tip, speed: Math.round(speedFine) as CueSpeed, speedFine, enabled: true };
}
