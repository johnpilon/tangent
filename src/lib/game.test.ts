import { expect, it } from 'vitest';
import { ballName, freeBall, rackBalls, reviewScan } from './game';
import { getBallColor } from './table-spec';
import type { PlacedBall } from '@/types/tangent';

it('keeps a distinct slot for each unnumbered ball and respects exact numbers', () => {
  const balls: PlacedBall[] = [{ id: '5', ballType: '5', u: 0, v: 0 }];
  for (const expected of ['1', '2', '3', '4', '6', '7']) {
    const type = freeBall('solid', balls)!;
    expect(type).toBe(expected);
    balls.push({ id: type, ballType: type, groupOnly: true, u: 0, v: 0 });
  }
  expect(freeBall('solid', balls)).toBeUndefined();
  expect(freeBall('stripe', balls)).toBe('9');
});

it('only resolves ambiguous numbers when the game and all alternatives allow a group', () => {
  const ball = { ballType: '5' as const, alternatives: ['7' as const], needsReview: true };
  expect(reviewScan([ball], '8-ball')[0]).toMatchObject({ groupOnly: true, needsReview: false });
  expect(reviewScan([ball], '9-ball')[0].needsReview).toBe(true);
  expect(reviewScan([{...ball, alternatives:['13']}], '8-ball')[0].needsReview).toBe(true);
  expect(reviewScan([{ballType:'10'}], '9-ball')[0].needsReview).toBe(true);
});

it('racks the balls each game is played with', () => {
  expect(rackBalls('8-ball')).toHaveLength(16);
  expect(rackBalls('custom')).toEqual(rackBalls('8-ball'));
  expect(rackBalls('9-ball')).toEqual(['cue', '1', '2', '3', '4', '5', '6', '7', '8', '9']);
  expect(rackBalls('10-ball').at(-1)).toBe('10');
  expect(rackBalls('snooker')).toEqual(['cue', 'red', 'yellow', 'green', 'brown', 'blue', 'pink', 'black']);
  // Plain red belongs to snooker alone, and no pool rack offers a solid or stripe placeholder.
  for (const game of ['8-ball', '9-ball', '10-ball', 'custom'] as const)
    expect(rackBalls(game).some(t => ['red', 'solid', 'stripe'].includes(t))).toBe(false);
  expect([ballName('cue'), ballName('8'), ballName('red'), ballName('pink')])
    .toEqual(['the cue ball', 'the 8 ball', 'a red', 'the pink']);
});

it('keeps the TV pairs together and limits the snooker rack to 15 reds', () => {
  for (const [low, high] of [['4', '12'], ['7', '15']] as const) {
    expect(getBallColor(low, 'tv-pro')).toBe(getBallColor(high, 'tv-pro'));
    expect(getBallColor(high, 'tv-pro')).not.toBe(getBallColor(high, 'classic'));
  }
  expect(getBallColor('4', 'tv-pro')).toBe('#E566A6');
  const reds = Array.from({ length: 15 }, (_, index) => ({
    id: String(index), ballType: 'red' as const, u: 0, v: 0,
  }));
  expect(freeBall('red', reds.slice(1))).toBe('red');
  expect(freeBall('red', reds)).toBeUndefined();
});
