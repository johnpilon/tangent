import type { BallType, Game, PlacedBall } from '@/types/tangent';

export const games = {
  '8-ball': '8-Ball', '9-ball': '9-Ball', '10-ball': '10-Ball', snooker: 'Snooker', custom: 'Custom',
} satisfies Record<Game, string>;

export type Pick = BallType | 'solid' | 'stripe';
const pool: BallType[] = ['cue','1','2','3','4','5','6','7','8','9','10','11','12','13','14','15'];
const snooker: BallType[] = ['cue','red','yellow','green','brown','blue','pink','black'];
export function palette(game: Game): Pick[] {
  if (game === 'snooker') return snooker;
  if (game === '8-ball') return ['cue','solid','stripe','8'];
  return pool.slice(0, game === '9-ball' ? 10 : game === '10-ball' ? 11 : 16);
}

export function groupOf(t: BallType): Pick {
  return +t >= 1 && +t < 8 ? 'solid' : +t > 8 ? 'stripe' : t;
}

export function freeBall(pick: Pick, balls: PlacedBall[]): BallType | undefined {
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
    if ((game === '9-ball' || game === '10-ball') && !palette(game).includes(b.ballType))
      return { ...b, needsReview: true };
    return b;
  });
}

export function tapFeedback() {
  if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) navigator.vibrate?.(9);
}
