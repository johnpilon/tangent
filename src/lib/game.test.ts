import { expect, it } from 'vitest';
import { freeBall, reviewScan } from './game';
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
