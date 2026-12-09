import { describe, expect, it } from 'vitest';
import {
  diamond,
  feltToTablePx,
  getBallRadiusPx,
  getPlayableBoundsPx,
  TABLE_ARTWORK,
  tablePxToFelt,
} from './table-spec';
import {
  generateEightBallRack,
  generateNineBallRack,
  generateTenBallRack,
  isValidTablePointPx,
  resolveDraggedBallPx,
  sanitizeAllBalls,
} from './ball-placement';
import { computeGhostBallGeometry } from './geometry';
import { BUILT_IN_DRILLS } from './drills';
import { decodeShareHash, encodeShareHash } from './storage';
import type { TableSizeId } from '@/types/tangent';

describe('table-spec coordinates', () => {
  it('round-trips felt <-> table pixels accurately', () => {
    const pt = diamond(2, 3);
    const px = feltToTablePx(pt);
    const back = tablePxToFelt(px);
    expect(back.u).toBeCloseTo(pt.u, 4);
    expect(back.v).toBeCloseTo(pt.v, 4);
  });

  it('scales ball radius physically across 7ft > 8ft > 9ft', () => {
    expect(getBallRadiusPx('7ft')).toBeGreaterThan(getBallRadiusPx('8ft'));
    expect(getBallRadiusPx('8ft')).toBeGreaterThan(getBallRadiusPx('9ft'));
  });
});

describe('ball-placement physics', () => {
  it('clamps dragged balls strictly inside cushions and prevents ball overlap', () => {
    const size: TableSizeId = '8ft';
    const bounds = getPlayableBoundsPx(size);
    const obstacle = feltToTablePx(diamond(4, 2));

    // Try dragging right on top of obstacle
    const resolved = resolveDraggedBallPx(
      { x: obstacle.x - 100, y: obstacle.y },
      { x: obstacle.x, y: obstacle.y },
      [obstacle],
      size
    );
    expect(Math.hypot(resolved.x - obstacle.x, resolved.y - obstacle.y)).toBeGreaterThanOrEqual(
      bounds.ballDiameter - 0.01
    );

    // Try dragging off the left rail
    const clamped = resolveDraggedBallPx(
      { x: 400, y: 400 },
      { x: -50, y: 400 },
      [],
      size
    );
    expect(clamped.x).toBeGreaterThanOrEqual(bounds.left - 0.01);
  });

  it('generates valid non-overlapping 8-ball, 9-ball, and 10-ball racks', () => {
    for (const size of ['7ft', '8ft', '9ft'] as TableSizeId[]) {
      for (const rack of [
        generateEightBallRack(size),
        generateNineBallRack(size),
        generateTenBallRack(size),
      ]) {
        const pxPts = rack.map((b) => feltToTablePx({ u: b.u, v: b.v }));
        for (let i = 0; i < pxPts.length; i++) {
          const others = pxPts.filter((_, idx) => idx !== i);
          expect(isValidTablePointPx(pxPts[i], others, size)).toBe(true);
        }
      }
    }
  });
});

describe('ghost ball & 90-degree tangent geometry', () => {
  it('places ghost ball exactly 2*R behind object ball and perpendicular tangent line', () => {
    const obj = diamond(5, 2);
    const target = TABLE_ARTWORK.pockets[2].aimFelt; // top-right
    const cue = diamond(2, 2);
    const g = computeGhostBallGeometry(obj, target, '8ft', cue);
    const r = getBallRadiusPx('8ft');

    // Distance between object ball and ghost ball must be exactly 2*R
    const dGhost = Math.hypot(g.objectPx.x - g.ghostPx.x, g.objectPx.y - g.ghostPx.y);
    expect(dGhost).toBeCloseTo(r * 2, 2);

    // Tangent line must be strictly orthogonal (dot product == 0) to object->pocket vector
    const ox = g.targetPx.x - g.objectPx.x;
    const oy = g.targetPx.y - g.objectPx.y;
    const tx = g.tangentB.x - g.tangentA.x;
    const ty = g.tangentB.y - g.tangentA.y;
    const dot = (ox * tx + oy * ty) / (Math.hypot(ox, oy) * Math.hypot(tx, ty));
    expect(Math.abs(dot)).toBeLessThan(1e-5);
    expect(g.cutAngleDeg).not.toBeNull();
  });
});

describe('built-in coaching drills', () => {
  it('all drill steps have valid non-overlapping ball placements across all table sizes', () => {
    for (const size of ['7ft', '8ft', '9ft'] as TableSizeId[]) {
      for (const drill of BUILT_IN_DRILLS) {
        for (const step of drill.steps) {
          const sanitized = sanitizeAllBalls(step.balls, size);
          expect(sanitized.length).toBe(step.balls.length);
          const pxPts = sanitized.map((b) => feltToTablePx({ u: b.u, v: b.v }));
          for (let i = 0; i < pxPts.length; i++) {
            const others = pxPts.filter((_, idx) => idx !== i);
            expect(isValidTablePointPx(pxPts[i], others, size)).toBe(true);
          }
        }
      }
    }
  });
});

describe('share link encoding', () => {
  it('round-trips diagram state cleanly through URL hash', () => {
    const hash = encodeShareHash({
      title: 'League 8-Ball',
      frames: [
        {
          id: 'f1',
          label: 'Shot 1',
          balls: [{ id: 'c1', ballType: 'cue', u: 0.25, v: 0.5 }],
          annotations: [],
          cueTip: { tipX: 0.2, tipY: -0.3, speed: 3, enabled: true },
        },
      ],
      tableSizeId: '8ft',
      clothColorId: 'tournament-blue',
      ballStyleId: 'tv-pro',
    });
    const decoded = decodeShareHash(hash);
    expect(decoded?.title).toBe('League 8-Ball');
    expect(decoded?.clothColorId).toBe('tournament-blue');
    expect(decoded?.frames[0].balls[0].ballType).toBe('cue');
  });
});
