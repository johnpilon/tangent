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
import { simulateShot } from './billiards-physics';
import { generateSnookerRack } from './ball-placement';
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

describe('3D-spin billiards physics engine', () => {
  // Straight-in diagonal shot aimed cleanly into the top-right corner pocket (1-ball drops, no rebound kiss)
  const diagCornerBalls = [
    { id: 'cue', ballType: 'cue' as const, u: 0.45, v: 0.55 },
    { id: 'obj1', ballType: '1' as const, u: 0.72, v: 0.28 },
  ];

  it('straight-in stop shot pockets 1-ball and freezes cue ball near impact', () => {
    const res = simulateShot({
      balls: diagCornerBalls,
      aimTargetFelt: { u: 0.72, v: 0.28 },
      cueTip: { tipX: 0, tipY: -0.25, speed: 3, enabled: true },
      tableSizeId: '8ft',
      tableBrandId: 'brunswick',
    });
    expect(res.pocketed.some((p) => p.id === 'obj1')).toBe(true);
    const cueFinal = res.finalBalls.find((b) => b.id === 'cue')!;
    // Cue ball stops very close to the 1-ball's impact spot (0.72, 0.28)
    expect(Math.hypot(cueFinal.u - 0.72, cueFinal.v - 0.28)).toBeLessThan(0.11);
  });

  it('straight-in high follow rolls cue ball forward past impact into or near corner', () => {
    const res = simulateShot({
      balls: diagCornerBalls,
      aimTargetFelt: { u: 0.72, v: 0.28 },
      cueTip: { tipX: 0, tipY: 0.65, speed: 3, enabled: true },
      tableSizeId: '8ft',
      tableBrandId: 'brunswick',
    });
    expect(res.pocketed.some((p) => p.id === 'obj1')).toBe(true);
    // High follow either follows right into the corner pocket (scratched) or stops well past (0.72, 0.28)
    const cueFinal = res.finalBalls.find((b) => b.id === 'cue');
    expect(res.scratched || (cueFinal !== undefined && cueFinal.u > 0.82)).toBe(true);
  });

  it('straight-in low draw pulls cue ball cleanly backward past starting position (even into bottom-left pocket!)', () => {
    const res = simulateShot({
      balls: diagCornerBalls,
      aimTargetFelt: { u: 0.72, v: 0.28 },
      cueTip: { tipX: 0, tipY: -0.68, speed: 4, enabled: true },
      tableSizeId: '8ft',
      tableBrandId: 'brunswick',
    });
    expect(res.pocketed.some((p) => p.id === 'obj1')).toBe(true);
    const drewIntoBL = res.pocketed.some((p) => p.id === 'cue' && p.pocketId === 'bottom-left');
    const cueFinal = res.finalBalls.find((b) => b.id === 'cue');
    expect(drewIntoBL || (cueFinal !== undefined && cueFinal.u < 0.45 && cueFinal.v > 0.55)).toBe(true);
  });

  it('cut shot follow/stun/draw separates cue ball into 3 distinct lanes', () => {
    // 25-deg cut: cue at (0.35, 0.52), 1-ball at (0.65, 0.40) aimed slightly below center to cut up-right
    const cutBalls = [
      { id: 'cue', ballType: 'cue' as const, u: 0.35, v: 0.52 },
      { id: 'obj1', ballType: '1' as const, u: 0.65, v: 0.4 },
    ];
    const aim = { u: 0.635, v: 0.42 };
    const follow = simulateShot({
      balls: cutBalls,
      aimTargetFelt: aim,
      cueTip: { tipX: 0, tipY: 0.55, speed: 2, enabled: true },
      tableSizeId: '8ft',
      tableBrandId: 'brunswick',
    });
    const stun = simulateShot({
      balls: cutBalls,
      aimTargetFelt: aim,
      cueTip: { tipX: 0, tipY: -0.22, speed: 2, enabled: true },
      tableSizeId: '8ft',
      tableBrandId: 'brunswick',
    });
    const draw = simulateShot({
      balls: cutBalls,
      aimTargetFelt: aim,
      cueTip: { tipX: 0, tipY: -0.62, speed: 2, enabled: true },
      tableSizeId: '8ft',
      tableBrandId: 'brunswick',
    });

    const fCue = follow.finalBalls.find((b) => b.id === 'cue')!;
    const sCue = stun.finalBalls.find((b) => b.id === 'cue')!;
    const dCue = draw.finalBalls.find((b) => b.id === 'cue')!;
    // Follow curves forward (+u) past stun, and draw hooks backward (-u) behind stun
    expect(fCue.u).toBeGreaterThan(sCue.u + 0.04);
    expect(sCue.u).toBeGreaterThan(dCue.u + 0.04);
  });

  it('right English rebounds visibly further right off top rail than center ball', () => {
    // Shoot straight up into top rail at u=0.35 (well away from top-middle side pocket at u=0.5)
    const singleCue = [{ id: 'cue', ballType: 'cue' as const, u: 0.35, v: 0.7 }];
    const center = simulateShot({
      balls: singleCue,
      aimTargetFelt: { u: 0.35, v: 0.0 },
      cueTip: { tipX: 0, tipY: 0, speed: 3, enabled: true },
      tableSizeId: '8ft',
      tableBrandId: 'brunswick',
    });
    const rightEnglish = simulateShot({
      balls: singleCue,
      aimTargetFelt: { u: 0.35, v: 0.0 },
      cueTip: { tipX: 0.65, tipY: 0, speed: 3, enabled: true },
      tableSizeId: '8ft',
      tableBrandId: 'brunswick',
    });
    const centerCue = center.finalBalls.find((b) => b.id === 'cue')!;
    const englishCue = rightEnglish.finalBalls.find((b) => b.id === 'cue')!;
    expect(englishCue.u).toBeGreaterThan(centerCue.u + 0.06);
  });

  it('pockets a clean straight-in corner shot', () => {
    const cornerSetup = [
      { id: 'cue', ballType: 'cue' as const, u: 0.5, v: 0.5 },
      { id: 'obj1', ballType: '1' as const, u: 0.75, v: 0.25 },
    ];
    const res = simulateShot({
      balls: cornerSetup,
      aimTargetFelt: { u: 0.75, v: 0.25 },
      cueTip: { tipX: 0, tipY: -0.2, speed: 3, enabled: true },
      tableSizeId: '8ft',
      tableBrandId: 'brunswick',
    });
    expect(res.pocketed.some((p) => p.id === 'obj1' && p.pocketId === 'top-right')).toBe(true);
    expect(res.scratched).toBe(false);
  });

  it('generates valid 22-ball Snooker rack on 12ft table', () => {
    const rack = generateSnookerRack();
    expect(rack.length).toBe(22);
    expect(rack.filter((b) => b.ballType === 'red').length).toBe(15);
  });
});
