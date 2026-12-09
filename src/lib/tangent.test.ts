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
import {
  applyHomography,
  computeHomography,
  detectBallsFromWarpedPixels,
  detectClothColorPreset,
  detectTableCornersAuto,
  gradeDrillOutcome,
  WARP_HEIGHT,
  WARP_WIDTH,
  warpPixelsPerspective,
  type QuadCorners,
} from './table-scanner';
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

describe('table scanner: homography, ball detection & drill grading', () => {
  it('computes exact 3x3 homography mapping skewed quad corners to top-down rectangle', () => {
    const skewed: QuadCorners = [
      { x: 140, y: 120 },
      { x: 780, y: 100 },
      { x: 890, y: 520 },
      { x: 60, y: 540 },
    ];
    const rect: QuadCorners = [
      { x: 0, y: 0 },
      { x: WARP_WIDTH, y: 0 },
      { x: WARP_WIDTH, y: WARP_HEIGHT },
      { x: 0, y: WARP_HEIGHT },
    ];
    const H = computeHomography(skewed, rect)!;
    expect(H).not.toBeNull();
    skewed.forEach((pt, idx) => {
      const mapped = applyHomography(H, pt);
      expect(mapped.x).toBeCloseTo(rect[idx].x, 3);
      expect(mapped.y).toBeCloseTo(rect[idx].y, 3);
    });
  });

  it('detects & classifies cue, yellow solid, red solid, and 8-ball on warped cloth buffer', () => {
    const W = WARP_WIDTH;
    const H = WARP_HEIGHT;
    const buf = new Uint8ClampedArray(W * H * 4);
    // Fill tournament-blue cloth background
    for (let i = 0; i < W * H; i++) {
      buf[i * 4] = 24;
      buf[i * 4 + 1] = 88;
      buf[i * 4 + 2] = 148;
      buf[i * 4 + 3] = 255;
    }

    const drawBall = (u: number, v: number, r: number, rgb: [number, number, number]) => {
      const cx = u * W;
      const cy = v * H;
      for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
        for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
          if (x < 0 || x >= W || y < 0 || y >= H) continue;
          if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) {
            const idx = (y * W + x) * 4;
            buf[idx] = rgb[0];
            buf[idx + 1] = rgb[1];
            buf[idx + 2] = rgb[2];
          }
        }
      }
    };

    // Paint 4 distinct balls (cue, yellow 1, red 3, black 8)
    drawBall(0.25, 0.5, 10.5, [248, 245, 236]); // Cue
    drawBall(0.55, 0.35, 10.5, [245, 198, 10]); // 1 Yellow
    drawBall(0.7, 0.65, 10.5, [216, 32, 32]); // 3 Red
    drawBall(0.42, 0.72, 10.5, [18, 18, 22]); // 8 Black

    // Round-trip through perspective warp identity to exercise warpPixelsPerspective
    const warped = warpPixelsPerspective(
      buf,
      W,
      H,
      [
        { x: 0, y: 0 },
        { x: W - 1, y: 0 },
        { x: W - 1, y: H - 1 },
        { x: 0, y: H - 1 },
      ],
      W,
      H
    )!;
    expect(warped).not.toBeNull();

    const detected = detectBallsFromWarpedPixels(warped, W, H, '8ft', 0.5);
    expect(detected.length).toBe(4);
    const cue = detected.find((b) => b.ballType === 'cue');
    const eight = detected.find((b) => b.ballType === '8');
    const yellow = detected.find((b) => b.ballType === '1');
    const red = detected.find((b) => b.ballType === '3');
    expect(cue).toBeDefined();
    expect(eight).toBeDefined();
    expect(yellow).toBeDefined();
    expect(red).toBeDefined();
    expect(Math.hypot(cue!.u - 0.25, cue!.v - 0.5)).toBeLessThan(0.02);
  });

  it('grades a Before/After drill scan accurately in physical inches & ball-widths', () => {
    const stopDrillStep = BUILT_IN_DRILLS[0].steps[0]; // Stop Shot Ladder Step 1 (1-ball at ~0.74, 0.26)
    const targetZone = stopDrillStep.guideAnnotations.find((a) => a.type === 'zone')!;
    if (targetZone.type !== 'zone') throw new Error('Expected zone');

    // Case 1: 1-ball pocketed & cue ball stopped dead-center inside target zone
    const perfect = gradeDrillOutcome(
      [{ id: 'c', ballType: 'cue', u: targetZone.center.u, v: targetZone.center.v }],
      stopDrillStep,
      '8ft'
    );
    expect(perfect.verdict).toBe('perfect');
    expect(perfect.passed).toBe(true);
    expect(perfect.distanceInches).toBe(0);

    // Case 2: 1-ball pocketed but cue ball rolled way off position
    const offTarget = gradeDrillOutcome(
      [{ id: 'c', ballType: 'cue', u: 0.2, v: 0.8 }],
      stopDrillStep,
      '8ft'
    );
    expect(offTarget.verdict).toBe('miss');
    expect(offTarget.passed).toBe(false);
    expect(offTarget.distanceInches!).toBeGreaterThan(20);

    // Case 3: Scratched (no cue ball on table)
    const scratch = gradeDrillOutcome([], stopDrillStep, '8ft');
    expect(scratch.verdict).toBe('scratch');
    expect(scratch.passed).toBe(false);
  });

  it('automatically finds all 4 inner corners on a skewed, tilted table even with pocket notches & clutter', () => {
    const W = 480;
    const H = 320;
    const buf = new Uint8ClampedArray(W * H * 4);
    // Dark brown floor background
    for (let i = 0; i < W * H; i++) {
      buf[i * 4] = 35;
      buf[i * 4 + 1] = 24;
      buf[i * 4 + 2] = 18;
      buf[i * 4 + 3] = 255;
    }

    // Skewed + rotated trapezoid with known ground-truth corners
    const truth: QuadCorners = [
      { x: 96, y: 74 },  // TL
      { x: 392, y: 58 }, // TR
      { x: 434, y: 248 }, // BR
      { x: 52, y: 266 }, // BL
    ];

    const pointInQuad = (px: number, py: number, q: QuadCorners) => {
      for (let i = 0; i < 4; i++) {
        const a = q[i];
        const b = q[(i + 1) % 4];
        const cross = (b.x - a.x) * (py - a.y) - (b.y - a.y) * (px - a.x);
        if (cross < 0) return false;
      }
      return true;
    };

    // Paint green felt inside trapezoid + cut out dark corner & side pocket notches + random background clutter
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const idx = (y * W + x) * 4;
        if (pointInQuad(x, y, truth)) {
          // Cut circular corner pocket notches so corners have no green pixels!
          const inPocket = truth.some((c) => Math.hypot(x - c.x, y - c.y) < 12);
          if (inPocket) {
            buf[idx] = 8; buf[idx + 1] = 8; buf[idx + 2] = 10;
          } else {
            buf[idx] = 16; buf[idx + 1] = 105; buf[idx + 2] = 52;
          }
        } else if (x < 28 && y < 28) {
          // Disconnected green sign in background corner (must be ignored!)
          buf[idx] = 16; buf[idx + 1] = 105; buf[idx + 2] = 52;
        }
      }
    }

    const res = detectTableCornersAuto(buf, W, H);
    expect(res.autoDetected).toBe(true);
    expect(res.confidence).toBeGreaterThan(0.65);

    // Every auto-detected corner should recover the exact corner-pocket intersection within 6px!
    for (let i = 0; i < 4; i++) {
      const err = Math.hypot(res.corners[i].x - truth[i].x, res.corners[i].y - truth[i].y);
      expect(err).toBeLessThan(6.5);
    }
  });

  it('auto-matches real table cloth colors to the closest Tangent preset', () => {
    const makeCloth = (r: number, g: number, b: number) => {
      const buf = new Uint8ClampedArray(120 * 60 * 4);
      for (let i = 0; i < 120 * 60; i++) {
        buf[i * 4] = r; buf[i * 4 + 1] = g; buf[i * 4 + 2] = b; buf[i * 4 + 3] = 255;
      }
      return detectClothColorPreset(buf, 120, 60);
    };

    expect(makeCloth(14, 96, 48)).toBe('classic-green');
    expect(makeCloth(26, 86, 146)).toBe('tournament-blue');
    expect(makeCloth(108, 32, 48)).toBe('burgundy');
    expect(makeCloth(84, 88, 92)).toBe('shark-grey');
    expect(makeCloth(142, 108, 72)).toBe('camel');
  });
});
