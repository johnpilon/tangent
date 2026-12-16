import { describe, expect, it } from 'vitest';
import { cueAxis, cueTipGap, sampleCueDrag, withCuePower } from './cue-stroke';

const center = { x: 200, y: 300 };
const aim = { x: 1, y: 0 };
const back = cueAxis(aim, false, center, 400, 600);

describe('cue gestures', () => {
  it('ignores a tap and locks sideways or forward drags to steering', () => {
    expect(sampleCueDrag(back, 'pending', -4, 3).intent).toBe('pending');
    expect(sampleCueDrag(back, 'pending', 32, 0).intent).toBe('steer');
    const turn = sampleCueDrag(back, 'pending', -9, 16);
    expect(turn.intent).toBe('steer');
    expect(sampleCueDrag(back, turn.intent, -130, 0).intent).toBe('steer');
  });

  it('uses only travel along the original cue and cancels when returned', () => {
    const start = sampleCueDrag(back, 'pending', -12, 0);
    expect(start).toMatchObject({ intent: 'pull', pull: { speedFine: null } });
    for (const [dx, speedFine] of [[-16, 1], [-76, 3], [-200, 5], [-10, null], [20, null]] as const) {
      expect(sampleCueDrag(back, start.intent, dx, 90)).toMatchObject({ pull: { speedFine } });
    }
  });

  it('keeps the same power for a diagonal stroke after rotating the phone', () => {
    const diagonal = { x: 0.6, y: 0.8 };
    const landscape = cueAxis(diagonal, false, center, 400, 600);
    const portrait = cueAxis(diagonal, true, center, 400, 600);
    const left = sampleCueDrag(landscape, 'pending', -60, -80);
    const down = sampleCueDrag(portrait, 'pending', -80, 60);
    expect(down).toEqual(left);
    expect(down).toMatchObject({ intent: 'pull', pull: { speedFine: 3.8 } });
  });

  it('allows a full stroke near the screen edge while keeping the tip on the table', () => {
    const near = { x: 80, y: 100 };
    const axis = cueAxis(aim, false, near, 400, 600);
    expect(sampleCueDrag(axis, 'pending', -70, 0)).toMatchObject({ pull: { speedFine: 5 } });
    const gap = cueTipGap(near, aim, { width: 400, height: 600 }, 30, 136, 2);
    expect(gap).toBeGreaterThan(30);
    expect(gap).toBeLessThan(near.x);
  });

  it('preserves the spin and elevation and leaves the original slider setting intact', () => {
    const tip = { speed: 2, enabled: true, tipX: 0.4, tipY: -0.2, elevationDeg: 45, shotMode: 'jump' } as const;
    expect(withCuePower(tip, 4.6)).toEqual({ ...tip, speed: 5, speedFine: 4.6 });
    expect(tip.speed).toBe(2);
  });
});
