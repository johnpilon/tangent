import type { BallType, Game, PlacedBall } from '@/types/tangent';

export const games = {
  '8-ball': '8-Ball', '9-ball': '9-Ball', '10-ball': '10-Ball', snooker: 'Snooker', custom: 'Custom',
} satisfies Record<Game, string>;

export type Pick = BallType | 'solid' | 'stripe';
const pool: BallType[] = ['cue','1','2','3','4','5','6','7','8','9','10','11','12','13','14','15'];
const snooker: BallType[] = ['cue','red','yellow','green','brown','blue','pink','black'];
/** Every ball the game is played with, in the order the editor's rack shows them. */
export function rackBalls(game: Game): BallType[] {
  if (game === 'snooker') return snooker;
  return pool.slice(0, game === '9-ball' ? 10 : game === '10-ball' ? 11 : 16);
}

/** How a ball is named in a sentence: "the cue ball", "the 5 ball", "a red", "the pink". */
export function ballName(t: BallType) {
  return t === 'cue' ? 'the cue ball' : +t ? `the ${t} ball` : t === 'red' ? 'a red' : `the ${t}`;
}

export function groupOf(t: BallType): Pick {
  return +t >= 1 && +t < 8 ? 'solid' : +t > 8 ? 'stripe' : t;
}

export function freeBall(pick: Pick, balls: readonly PlacedBall[]): BallType | undefined {
  if (pick === 'red') return balls.filter(b => b.ballType === 'red').length < 15 ? 'red' : undefined;
  if (pick === 'solid' || pick === 'stripe') {
    return pool.find(t => groupOf(t) === pick && !balls.some(b => b.ballType === t));
  }
  return balls.some(b => b.ballType === pick) ? undefined : pick;
}

export function pickLabel(pick: Pick) {
  return pick[0].toUpperCase() + pick.slice(1);
}

export function reviewScan<T extends { ballType: BallType; needsReview?: boolean; alternatives?: BallType[] }>(
  balls: T[], game: Game
): (T & { groupOnly?: boolean; needsReview?: boolean })[] {
  return balls.map(b => {
    // A doubtful number can still give a reliable high/low in eight-ball.
    const group = groupOf(b.ballType);
    if (game === '8-ball' && b.needsReview && (group === 'solid' || group === 'stripe') &&
        b.alternatives?.length && b.alternatives.every(t => groupOf(t) === group)) {
      return { ...b, groupOnly: true, needsReview: false };
    }
    if ((game === '9-ball' || game === '10-ball') && !rackBalls(game).includes(b.ballType))
      return { ...b, needsReview: true };
    return b;
  });
}

/**
 * A quick flick leaves Chrome coasting, and it swallows the next tap to stop the coast: the first
 * press on Undo after flicking a ball away did nothing. For surfaces that never scroll.
 */
export function stopFling(el: HTMLElement | null) {
  if (!el) return;
  const stop = (e: TouchEvent) => { if (e.cancelable) e.preventDefault(); };
  el.addEventListener('touchmove', stop, { passive: false });
  return () => el.removeEventListener('touchmove', stop);
}

export function tapFeedback() {
  if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) navigator.vibrate?.(9);
}
