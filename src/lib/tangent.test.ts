import { describe, expect, it } from 'vitest';
import { isNewerBuildId } from './app-shell';
import {
  diamond,
  feltToTablePx,
  getBallRadiusPx,
  getPlayableBoundsPx,
  TABLE_ARTWORK,
  TABLE_SIZES,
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
import { generateSnookerRack, scatterBalls } from './ball-placement';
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
import {
  checkWalletCardScale,
  computeWebXrTableFrame,
  computeWebXrTableFrameAuto,
  computeWebXrTableFrameFrom4WorldCorners,
  createOrbitTablePose,
  projectBallAR,
  projectTable3D,
  projectWorldPointWithMat4,
  smoothTrackingCorners,
  solveTablePoseFromCorners,
  tableToWebXrWorld,
  unprojectPixelToHeight,
  unprojectWebXrPixelToPlane,
  WALLET_CARD_SPEC,
  webXrWorldToTable,
} from './ar-pose';
import {
  isBallForegroundPixel,
  verifyTargetBallsInFrame,
  verifyWebXrBallsInFrame,
  type BallSpotTrackMemory,
} from './ar-spotter';
import { multiplyMat4ColMajor } from './webxr-ar';
import type { CueTipState, PlacedBall, TableSizeId } from '@/types/tangent';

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
  it('places ghost ball exactly 2*R behind object ball (true meters) with a perpendicular tangent line', () => {
    const obj = diamond(5, 2);
    const target = TABLE_ARTWORK.pockets[2].aimFelt; // top-right
    const cue = diamond(2, 2);
    const g = computeGhostBallGeometry(obj, target, '8ft', cue);
    const spec = TABLE_SIZES['8ft'];
    // Artwork pixels -> physical meters on the bed (the felt artwork is not exactly 2:1)
    const toM = (p: { x: number; y: number }) => {
      const f = tablePxToFelt(p);
      return { x: f.u * spec.bedWidthM, y: f.v * spec.bedHeightM };
    };
    const o = toM(g.objectPx);
    const gh = toM(g.ghostPx);
    const tg = toM(g.targetPx);
    const ta = toM(g.tangentA);
    const tb = toM(g.tangentB);

    // Distance between object ball and ghost ball must be exactly one ball diameter
    expect(Math.hypot(o.x - gh.x, o.y - gh.y)).toBeCloseTo(spec.ballDiameterM, 4);

    // Tangent line must be strictly orthogonal (dot product == 0) to object->pocket vector
    const ox = tg.x - o.x;
    const oy = tg.y - o.y;
    const tx = tb.x - ta.x;
    const ty = tb.y - ta.y;
    const dot = (ox * tx + oy * ty) / (Math.hypot(ox, oy) * Math.hypot(tx, ty));
    expect(Math.abs(dot)).toBeLessThan(1e-4);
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

  /** How far (in metres) each object ball of a rack ended up from where it started */
  const breakTravel = (tableSizeId: TableSizeId, speed: 1 | 5) => {
    const spec = TABLE_SIZES[tableSizeId];
    const rack = generateEightBallRack(tableSizeId);
    const objects = rack.filter((b) => b.ballType !== 'cue');
    const apex = [...objects].sort((p, q) => p.u - q.u)[0];
    const res = simulateShot({
      balls: rack,
      aimTargetFelt: { u: apex.u, v: apex.v },
      cueTip: { tipX: 0, tipY: 0, speed, enabled: true },
      tableSizeId,
      tableBrandId: 'brunswick',
    });
    const travel = objects.map((b) => {
      const end = res.finalBalls.find((f) => f.id === b.id);
      // A pocketed ball has left the table: count it as having gone half a table
      if (!end) return spec.bedWidthM / 2;
      return Math.hypot((end.u - b.u) * spec.bedWidthM, (end.v - b.v) * spec.bedHeightM);
    });
    return { travel, spec, res };
  };

  it('a full-power break scatters the whole rack', () => {
    for (const size of ['7ft', '9ft'] as const) {
      const { travel, spec } = breakTravel(size, 5);
      const moved = travel.filter((d) => d > spec.ballDiameterM * 2).length;
      const mean = travel.reduce((sum, d) => sum + d, 0) / travel.length;
      expect(moved).toBeGreaterThanOrEqual(13);
      expect(mean).toBeGreaterThan(0.45);
    }
  });

  it('a touch-speed hit barely disturbs a rack', () => {
    const { travel, spec } = breakTravel('7ft', 1);
    expect(travel.filter((d) => d > spec.ballDiameterM * 2).length).toBeLessThanOrEqual(2);
  });

  it('a ball driven into two touching balls sends them apart evenly', () => {
    const spec = TABLE_SIZES['9ft'];
    const r = spec.ballDiameterM / 2;
    const at = (id: string, ballType: PlacedBall['ballType'], x: number, y: number): PlacedBall => ({
      id,
      ballType,
      u: x / spec.bedWidthM,
      v: 0.5 + y / spec.bedHeightM,
    });
    // The middle ball rests against both of the others; the cue ball hits it dead straight
    const backX = 1.3 + Math.sqrt(3) * r;
    const res = simulateShot({
      balls: [at('cue', 'cue', 0.7, 0), at('mid', '1', 1.3, 0), at('up', '2', backX, -r), at('down', '3', backX, r)],
      aimTargetFelt: { u: 1.3 / spec.bedWidthM, v: 0.5 },
      cueTip: { tipX: 0, tipY: 0, speed: 3, enabled: true },
      tableSizeId: '9ft',
      tableBrandId: 'brunswick',
    });
    const up = res.finalBalls.find((b) => b.id === 'up');
    const down = res.finalBalls.find((b) => b.id === 'down');
    // Either both drop or both stay, and they finish as mirror images across the table's long axis
    expect(Boolean(up)).toBe(Boolean(down));
    if (up && down) {
      expect(Math.abs(up.u - down.u)).toBeLessThan(0.03);
      expect(Math.abs(up.v + down.v - 1)).toBeLessThan(0.03);
      expect(down.v - up.v).toBeGreaterThan(0.1);
    }
  });

  it('a rail never hands a ball more speed than it arrived with', () => {
    const spec = TABLE_SIZES['7ft'];
    let seed = 12345;
    const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
    let railHits = 0;
    let worstCentre = 0;
    let worstSpin = 0;
    for (let trial = 0; trial < 160; trial++) {
      const u = 0.15 + rnd() * 0.7;
      const v = 0.15 + rnd() * 0.7;
      const angle = rnd() * Math.PI * 2;
      const tipX = trial % 2 ? 0 : (rnd() - 0.5) * 1.2;
      const res = simulateShot({
        balls: [{ id: 'cue', ballType: 'cue', u, v }],
        aimTargetFelt: { u: u + Math.cos(angle) * 0.2, v: v + Math.sin(angle) * 0.4 },
        cueTip: { tipX, tipY: 0, speed: 5, enabled: true },
        tableSizeId: '7ft',
        tableBrandId: 'brunswick',
      });
      const dropT = res.pocketed.length ? res.pocketed[0].t : Infinity;
      const f = res.frames;
      const speed: number[] = [0];
      const dir: Array<[number, number]> = [[0, 0]];
      for (let k = 1; k < f.length; k++) {
        const dt = f[k].t - f[k - 1].t;
        const vx = ((f[k].balls[0].u - f[k - 1].balls[0].u) * spec.bedWidthM) / dt;
        const vy = ((f[k].balls[0].v - f[k - 1].balls[0].v) * spec.bedHeightM) / dt;
        speed.push(Math.hypot(vx, vy));
        dir.push([vx, vy]);
      }
      for (let k = 8; k < f.length - 7; k++) {
        const turned =
          Math.sign(dir[k][0]) !== Math.sign(dir[k - 1][0]) ||
          Math.sign(dir[k][1]) !== Math.sign(dir[k - 1][1]);
        if (!turned || speed[k - 2] < 0.2 || f[k].t > dropT - 0.3) continue;
        railHits++;
        const gain = Math.max(...speed.slice(k + 2, k + 7)) / Math.max(...speed.slice(k - 6, k - 1));
        if (tipX === 0) worstCentre = Math.max(worstCentre, gain);
        else worstSpin = Math.max(worstSpin, gain);
      }
    }
    expect(railHits).toBeGreaterThan(300);
    // Hit dead centre, every rail costs speed
    expect(worstCentre).toBeLessThanOrEqual(1.0);
    // ...and running english keeps a ball lively without the rubber adding real speed (the few
    // percent of slack is the ball's own roll catching up in the frames after the rebound)
    expect(worstSpin).toBeLessThan(1.1);
  });

  /** Lone cue ball fired from the table centre: distinct cushion hits and metres travelled */
  const loneBallRun = (
    size: '7ft' | '9ft',
    cloth: 'fast' | 'medium' | 'slow',
    angle: number,
    cueTip: CueTipState
  ) => {
    const spec = TABLE_SIZES[size];
    const res = simulateShot({
      balls: [{ id: 'cue', ballType: 'cue', u: 0.5, v: 0.5 }],
      aimTargetFelt: { u: 0.5 + Math.cos(angle) * 0.2, v: 0.5 + Math.sin(angle) * 0.4 },
      cueTip,
      tableSizeId: size,
      tableBrandId: 'brunswick',
      clothSpeedId: cloth,
      maxSeconds: 40,
    });
    const dropT = res.pocketed.length ? res.pocketed[0].t : Infinity;
    let rails = 0;
    let last = -1;
    for (const e of res.soundEvents ?? []) {
      if (e.kind !== 'cushion' || e.t > dropT) continue;
      if (e.t - last > 0.04) rails++;
      last = e.t;
    }
    let metres = 0;
    const f = res.frames;
    for (let k = 1; k < f.length; k++) {
      metres += Math.hypot(
        (f[k].balls[0].u - f[k - 1].balls[0].u) * spec.bedWidthM,
        (f[k].balls[0].v - f[k - 1].balls[0].v) * spec.bedHeightM
      );
    }
    return { rails, metres, lengths: metres / spec.bedWidthM, settled: res.settled };
  };

  it('a break-speed ball up and down a 9ft table dies after about five lengths', () => {
    const tip: CueTipState = { tipX: 0, tipY: 0, speed: 5, enabled: true };
    const fast = loneBallRun('9ft', 'fast', 0.004, tip);
    const medium = loneBallRun('9ft', 'medium', 0.004, tip);
    const slow = loneBallRun('9ft', 'slow', 0.004, tip);
    expect(fast.lengths).toBeGreaterThan(4.6);
    expect(fast.lengths).toBeLessThan(6.4);
    expect(medium.lengths).toBeLessThan(fast.lengths);
    expect(slow.lengths).toBeLessThan(medium.lengths);
    expect(slow.lengths).toBeGreaterThan(3);
    expect(slow.lengths).toBeLessThan(4.5);
    // The first cushion of a smash eats far more than a soft one does
    const lag = loneBallRun('9ft', 'fast', 0.004, { tipX: 0, tipY: 0, speed: 2, enabled: true });
    expect(lag.lengths).toBeGreaterThan(1.2);
  });

  it('nothing laps a slow bar table, whatever the angle or the English', () => {
    let worstRails = 0;
    let worstMetres = 0;
    let totalRails = 0;
    let shots = 0;
    for (let i = 0; i < 48; i++) {
      const angle = (i / 48) * Math.PI * 2 + 0.013;
      for (const tipX of [-0.6, 0, 0.6]) {
        const run = loneBallRun('7ft', 'slow', angle, { tipX, tipY: 0, speed: 5, enabled: true });
        expect(run.settled).toBe(true);
        worstRails = Math.max(worstRails, run.rails);
        worstMetres = Math.max(worstMetres, run.metres);
        totalRails += run.rails;
        shots++;
      }
    }
    // Full power with running English reaches eight cushions only by rattling a corner
    expect(worstRails).toBeLessThanOrEqual(8);
    expect(totalRails / shots).toBeLessThan(5.6);
    expect(worstMetres).toBeLessThan(9);
  });

  it('a jacked-up masse cannot be struck at break power', () => {
    let worstRails = 0;
    for (let i = 0; i < 24; i++) {
      const angle = (i / 24) * Math.PI * 2 + 0.013;
      const run = loneBallRun('7ft', 'slow', angle, {
        tipX: 0.5,
        tipY: 0,
        speed: 5,
        enabled: true,
        shotMode: 'masse',
        elevationDeg: 58,
      });
      worstRails = Math.max(worstRails, run.rails);
    }
    expect(worstRails).toBeLessThanOrEqual(6);
  });

  it('randomize scatters exactly the balls it is given, apart and on the cloth', () => {
    const types: PlacedBall['ballType'][] = ['cue', '1', '8', '9', '15'];
    for (const size of ['7ft', '9ft'] as const) {
      const spec = TABLE_SIZES[size];
      for (let round = 0; round < 20; round++) {
        const balls = scatterBalls(size, types);
        expect(balls.map((b) => b.ballType)).toEqual(types);
        for (const b of balls) {
          expect(b.u).toBeGreaterThan(0);
          expect(b.u).toBeLessThan(1);
          expect(b.v).toBeGreaterThan(0);
          expect(b.v).toBeLessThan(1);
        }
        for (let i = 0; i < balls.length; i++) {
          for (let j = i + 1; j < balls.length; j++) {
            const d = Math.hypot(
              (balls[i].u - balls[j].u) * spec.bedWidthM,
              (balls[i].v - balls[j].v) * spec.bedHeightM
            );
            expect(d).toBeGreaterThan(spec.ballDiameterM);
          }
        }
      }
    }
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

describe('Phase 5: Live 3D AR Pose, Ball-Height Parallax & Real-Time Spot Verification', () => {
  it('solves 3D camera pose from 4 corners and eliminates 2.25-inch ball-height parallax', () => {
    const W = 800;
    const H = 520;
    const truthPose = createOrbitTablePose('8ft', W, H, {
      azimuthDeg: 18,
      elevationDeg: 34,
      distanceM: 2.6,
    });

    const corners: QuadCorners = [
      projectTable3D(truthPose, 0, 0, 0),
      projectTable3D(truthPose, 1, 0, 0),
      projectTable3D(truthPose, 1, 1, 0),
      projectTable3D(truthPose, 0, 1, 0),
    ].map((p) => ({ x: p.x, y: p.y })) as QuadCorners;

    const solved = solveTablePoseFromCorners(corners, W, H, '8ft');
    expect(solved).not.toBeNull();
    expect(solved!.reprojectionErrPx).toBeLessThan(1.5);
    expect(solved!.cameraElevationDeg).toBeGreaterThan(22);
    expect(solved!.cameraElevationDeg).toBeLessThan(48);

    // Exact closed-form round-trip at Z = +R (ball sphere center height)
    const testU = 0.62;
    const testV = 0.31;
    const proj = projectBallAR(solved!, testU, testV);
    expect(proj.parallaxShiftPx).toBeGreaterThan(3.5);

    const exact = unprojectPixelToHeight(
      solved!,
      proj.sphereCenter.x,
      proj.sphereCenter.y,
      solved!.ballRadiusM
    );
    expect(exact).not.toBeNull();
    expect(Math.abs(exact!.u - testU)).toBeLessThan(1e-5);
    expect(Math.abs(exact!.v - testV)).toBeLessThan(1e-5);

    // Confirm naive flat Z=0 unprojection suffers >20mm parallax error on an oblique camera!
    const naiveFlat = unprojectPixelToHeight(
      solved!,
      proj.sphereCenter.x,
      proj.sphereCenter.y,
      0
    );
    const naiveErrMm =
      Math.hypot(
        (naiveFlat!.u - testU) * solved!.bedWidthM,
        (naiveFlat!.v - testV) * solved!.bedHeightM
      ) * 1000;
    expect(naiveErrMm).toBeGreaterThan(20);
  });

  it('verifies physical balls in real time: GREEN lock, AMBER nudge, MISSING, OCCLUDED & shadow rejection', () => {
    const W = 800;
    const H = 520;
    const pose = createOrbitTablePose('8ft', W, H, {
      azimuthDeg: 10,
      elevationDeg: 38,
    });

    const targets: PlacedBall[] = [
      { id: 't-cue', ballType: 'cue', u: 0.28, v: 0.54 },
      { id: 't-1', ballType: '1', u: 0.58, v: 0.36 },
      { id: 't-8', ballType: '8', u: 0.72, v: 0.68 },
    ];

    const makeFrame = (
      placed: Array<{ u: number; v: number; rgb: [number, number, number] }>,
      handOverTarget?: { u: number; v: number }
    ) => {
      const buf = new Uint8ClampedArray(W * H * 4);
      // Paint Tournament Blue cloth everywhere
      for (let i = 0; i < W * H; i++) {
        buf[i * 4] = 25;
        buf[i * 4 + 1] = 85;
        buf[i * 4 + 2] = 141;
        buf[i * 4 + 3] = 255;
      }

      const paintDisc = (cx: number, cy: number, r: number, rgb: [number, number, number]) => {
        for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(H - 1, Math.ceil(cy + r)); y++) {
          for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(W - 1, Math.ceil(cx + r)); x++) {
            if ((x - cx) * (x - cx) + (y - cy) * (y - cy) <= r * r) {
              const idx = (y * W + x) * 4;
              buf[idx] = rgb[0];
              buf[idx + 1] = rgb[1];
              buf[idx + 2] = rgb[2];
            }
          }
        }
      };

      // Paint cast drop shadow at Z=0 AND 3D sphere at Z=+R for each physical ball
      for (const b of placed) {
        const bp = projectBallAR(pose, b.u, b.v);
        // Cast drop shadow (55% darkened Tournament Blue -> MUST be rejected!)
        paintDisc(bp.feltCenter.x + 4, bp.feltCenter.y + 4, bp.radiusPx * 1.05, [14, 47, 78]);
        // Physical 3D ball sphere at Z = +R
        paintDisc(bp.sphereCenter.x, bp.sphereCenter.y, bp.radiusPx, b.rgb);
      }

      if (handOverTarget) {
        const hp = projectBallAR(pose, handOverTarget.u, handOverTarget.v);
        paintDisc(hp.sphereCenter.x, hp.sphereCenter.y, hp.radiusPx * 3.8, [205, 158, 128]);
      }

      return buf;
    };

    // Cue placed dead-on (3mm off), 1-ball placed ~68mm off (~1.2 ball widths), 8-ball missing!
    const offsetU = 0.068 / pose.bedWidthM;
    const frame1 = makeFrame([
      { u: 0.28 + 0.003 / pose.bedWidthM, v: 0.54, rgb: [246, 242, 232] },
      { u: 0.58 - offsetU, v: 0.36, rgb: [245, 196, 0] },
    ]);

    const res1 = verifyTargetBallsInFrame(frame1, W, H, pose, targets, {
      toleranceId: 'league',
      requiredLockFrames: 1,
    });

    const cue = res1.balls.find((b) => b.ballId === 't-cue')!;
    const one = res1.balls.find((b) => b.ballId === 't-1')!;
    const eight = res1.balls.find((b) => b.ballId === 't-8')!;

    expect(cue.status).toBe('locked');
    expect(cue.justLocked).toBe(true);
    expect(cue.errorMm!).toBeLessThan(10);

    expect(one.status).toBe('close');
    expect(one.errorMm!).toBeGreaterThan(50);
    expect(one.errorMm!).toBeLessThan(85);
    expect(one.nudgeDxPx).toBeGreaterThan(8); // points right toward target!

    expect(eight.status).toBe('missing');
    expect(res1.lockedCount).toBe(1);
    expect(res1.allLocked).toBe(false);

    // Shadow-rejection sanity check: 55% darkened Tournament Blue felt is NOT foreground,
    // while black 8-ball IS foreground!
    expect(isBallForegroundPixel(14, 47, 78, res1.cloth)).toBe(false);
    expect(isBallForegroundPixel(18, 18, 22, res1.cloth)).toBe(true);

    // Hand-occlusion guard: placing a hand over locked Cue ball reports 'occluded'
    // while preserving its locked memory cleanly!
    const mem = new Map<string, BallSpotTrackMemory>(
      res1.balls.map((b) => [b.ballId, b.nextMemory])
    );
    const frameOccluded = makeFrame(
      [{ u: 0.28, v: 0.54, rgb: [246, 242, 232] }],
      { u: 0.28, v: 0.54 }
    );
    const resOcc = verifyTargetBallsInFrame(frameOccluded, W, H, pose, targets, {
      toleranceId: 'league',
      previousMemory: mem,
    });
    const cueOcc = resOcc.balls.find((b) => b.ballId === 't-cue')!;
    expect(cueOcc.status).toBe('occluded');
    expect(cueOcc.nextMemory.locked).toBe(true);
  });

  it('anchors 6-DoF WebXR 3D table frame from 2 rail corners and verifies wallet-card scale', () => {
    // 2 corners along an 8ft short rail (1.1176 m) in WebXR Y-up meters
    const frame = computeWebXrTableFrame(
      { x: 0, y: 0.78, z: -1.5 },
      { x: 0, y: 0.78, z: -1.5 + 1.1176 },
      'short-rail',
      '8ft',
      false
    );
    expect(frame).not.toBeNull();
    expect(frame!.scaleMatchPct).toBe(100);
    expect(frame!.suggestedTableSizeId).toBe('8ft');

    // Orthogonal horizontal axes
    const dotUV = frame!.uAxis.x * frame!.vAxis.x + frame!.uAxis.z * frame!.vAxis.z;
    expect(Math.abs(dotUV)).toBeLessThan(1e-6);

    const centerWorld = tableToWebXrWorld(frame!, 0.5, 0.5, frame!.ballRadiusM);
    expect(centerWorld.y).toBeCloseTo(0.78 + frame!.ballRadiusM, 5);

    // Identity * projection matrix check
    const id = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const prod = multiplyMat4ColMajor(id, id);
    expect(prod[0]).toBe(1);
    expect(prod[15]).toBe(1);
    const projOrigin = projectWorldPointWithMat4({ x: 0, y: 0, z: 0 }, id, 800, 600);
    expect(projOrigin.visible).toBe(true);
    expect(projOrigin.x).toBeCloseTo(400, 3);
    expect(projOrigin.y).toBeCloseTo(300, 3);

    // Optional Wallet-Card Scale Sanity Check (85.6 mm standard ISO ID-1 card)
    const pose = createOrbitTablePose('9ft', 800, 520, { azimuthDeg: 15, elevationDeg: 40 });
    const pA = projectTable3D(pose, 0.4, 0.5, 0);
    const pB = projectTable3D(
      pose,
      0.4 + WALLET_CARD_SPEC.widthM / pose.bedWidthM,
      0.5,
      0
    );
    const check = checkWalletCardScale(pose, { x: pA.x, y: pA.y }, { x: pB.x, y: pB.y });
    expect(check).not.toBeNull();
    expect(check!.measuredMm).toBeCloseTo(85.6, 0);
    expect(check!.accuracyPct).toBe(100);
  });

  it('auto-infers WebXR Short vs Long rail, unprojects 4 auto-corners, verifies close-up teal green rings & never freezes tracker', () => {
    // 1. Auto Short Rail vs Long Rail inference (no manual toggle needed!)
    const shortAuto = computeWebXrTableFrameAuto(
      { x: 0, y: 0.8, z: 0 },
      { x: 0, y: 0.8, z: 1.12 },
      '9ft'
    );
    expect(shortAuto).not.toBeNull();
    expect(shortAuto!.inferredRailMode).toBe('short-rail');
    expect(shortAuto!.tableSizeId).toBe('8ft');

    const longAuto = computeWebXrTableFrameAuto(
      { x: 0, y: 0.8, z: 0 },
      { x: 2.22, y: 0.8, z: 0 },
      '7ft'
    );
    expect(longAuto).not.toBeNull();
    expect(longAuto!.inferredRailMode).toBe('long-rail');
    expect(longAuto!.tableSizeId).toBe('8ft');

    // 2. 4-corner auto-detected horizontal plane frame
    const auto4 = computeWebXrTableFrameFrom4WorldCorners(
      [
        { x: 0, y: 0.8, z: 0 },
        { x: 2.24, y: 0.8, z: 0 },
        { x: 2.24, y: 0.8, z: 1.12 },
        { x: 0, y: 0.8, z: 1.12 },
      ],
      '8ft'
    );
    expect(auto4).not.toBeNull();
    expect(auto4!.scaleMatchPct).toBe(100);

    // 3. Exact WebXR ray-to-plane unprojection + live close-up GREEN lock on teal cloth + off-screen persistence!
    // Camera at (0.6, 1.55, 0.56) looking straight down (-Y) with simple perspective projection
    const near = 0.05;
    const far = 10;
    const f = 1.4;
    const proj = new Float32Array([
      f, 0, 0, 0,
      0, f, 0, 0,
      0, 0, -(far + near) / (far - near), -1,
      0, 0, -(2 * far * near) / (far - near), 0,
    ]);
    // Camera looking straight down: x_cam = +X_world, y_cam = -Z_world, z_cam = +Y_world (so -z_cam looks down!)
    const camPos = { x: 0.65, y: 1.55, z: 0.56 };
    const viewMat = new Float32Array([
      1, 0, 0, 0,
      0, 0, -1, 0,
      0, 1, 0, 0,
      camPos.x, camPos.y, camPos.z, 1,
    ]);
    // Inverse of rigid viewMat
    const invView = new Float32Array([
      1, 0, 0, 0,
      0, 0, 1, 0,
      0, -1, 0, 0,
      -camPos.x, camPos.z, -camPos.y, 1,
    ]);
    const viewProj = multiplyMat4ColMajor(proj, invView);

    const W = 360;
    const H = 360;
    const target1: PlacedBall = { id: 'xr-8', ballType: '8', u: 0.29, v: 0.5 }; // right under camera!
    const target2: PlacedBall = { id: 'xr-cue', ballType: 'cue', u: 0.92, v: 0.5 }; // off-screen!

    const wPt = tableToWebXrWorld(auto4!, target1.u, target1.v, auto4!.ballRadiusM);
    const sp = projectWorldPointWithMat4(wPt, viewProj, W, H);
    expect(sp.visible).toBe(true);

    // Exact ray-plane round-trip
    const unproj = unprojectWebXrPixelToPlane(
      sp.x,
      sp.y,
      W,
      H,
      viewMat,
      proj,
      auto4!.origin.y + auto4!.ballRadiusM
    );
    expect(unproj).not.toBeNull();
    const feltBack = webXrWorldToTable(auto4!, unproj!);
    expect(feltBack.u).toBeCloseTo(target1.u, 3);
    expect(feltBack.v).toBeCloseTo(target1.v, 3);

    // Paint teal felt (matching real table!) + physical black 8-ball dead-center on target1
    const buf = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < W * H; i++) {
      buf[i * 4] = 20; buf[i * 4 + 1] = 165; buf[i * 4 + 2] = 152; buf[i * 4 + 3] = 255;
    }
    const rPx = 12;
    for (let y = Math.floor(sp.y - rPx); y <= Math.ceil(sp.y + rPx); y++) {
      for (let x = Math.floor(sp.x - rPx); x <= Math.ceil(sp.x + rPx); x++) {
        if ((x - sp.x) ** 2 + (y - sp.y) ** 2 <= rPx * rPx) {
          const idx = (y * W + x) * 4;
          buf[idx] = 18; buf[idx + 1] = 18; buf[idx + 2] = 22;
        }
      }
    }

    // Pre-mark off-screen Cue ball as already locked -> MUST stay locked when walking away!
    const prevMem = new Map<string, BallSpotTrackMemory>([
      ['xr-cue', { locked: true, inRangeFrames: 3, missingFrames: 0 }],
    ]);
    const res = verifyWebXrBallsInFrame(
      buf,
      W,
      H,
      auto4!,
      viewMat,
      proj,
      viewProj,
      [target1, target2],
      { toleranceId: 'league', previousMemory: prevMem, requiredLockFrames: 1 }
    );
    expect(res.balls.find((b) => b.ballId === 'xr-8')!.status).toBe('locked');
    expect(res.balls.find((b) => b.ballId === 'xr-cue')!.status).toBe('locked');
    expect(res.allLocked).toBe(true);

    // 4. Non-freezing corner tracker recovers smoothly on real camera motion (2nd consecutive jump)
    const qA: QuadCorners = [
      { x: 100, y: 100 }, { x: 300, y: 100 }, { x: 300, y: 240 }, { x: 100, y: 240 },
    ];
    const qMoved: QuadCorners = [
      { x: 240, y: 180 }, { x: 440, y: 180 }, { x: 440, y: 320 }, { x: 240, y: 320 },
    ];
    const jump1 = smoothTrackingCorners(qA, qMoved, 480, 480, 0.34, 0.2, 0);
    expect(jump1.jumped).toBe(true); // 1st transient glitch rejected
    const jump2 = smoothTrackingCorners(qA, qMoved, 480, 480, 0.34, 0.2, 1);
    expect(jump2.jumped).toBe(false); // 2nd consecutive frame relocks smoothly!
    expect(jump2.relocked).toBe(true);
    expect(jump2.corners[0].x).toBe(240);
  });
});

describe('cloth speed presets', () => {
  const lag = (clothSpeedId: 'fast' | 'medium' | 'slow') =>
    simulateShot({
      balls: [{ id: 'cue', ballType: 'cue', u: 0.1, v: 0.5 }],
      aimTargetFelt: { u: 0.9, v: 0.5 },
      cueTip: { tipX: 0, tipY: 0, speed: 1, enabled: true },
      tableSizeId: '9ft',
      tableBrandId: 'brunswick',
      clothSpeedId,
    });

  it('the same stroke rolls furthest on fast cloth and shortest on slow cloth', () => {
    const spec = TABLE_SIZES['9ft'];
    const dist = (r: ReturnType<typeof lag>) => (r.finalBalls[0].u - 0.1) * spec.bedWidthM;
    const fast = lag('fast');
    const medium = lag('medium');
    const slow = lag('slow');
    for (const r of [fast, medium, slow]) {
      expect(r.settled).toBe(true);
      expect(r.pocketed).toHaveLength(0);
    }
    expect(dist(fast)).toBeGreaterThan(dist(medium) * 1.2);
    expect(dist(medium)).toBeGreaterThan(dist(slow) * 1.2);
    // Default cloth is medium
    const dflt = simulateShot({
      balls: [{ id: 'cue', ballType: 'cue', u: 0.1, v: 0.5 }],
      aimTargetFelt: { u: 0.9, v: 0.5 },
      cueTip: { tipX: 0, tipY: 0, speed: 1, enabled: true },
      tableSizeId: '9ft',
      tableBrandId: 'brunswick',
    });
    expect(dflt.finalBalls[0].u).toBeCloseTo(medium.finalBalls[0].u, 5);
  });

  it('slow cloth grabs draw spin sooner: the same draw shot pulls back less', () => {
    const drawBack = (clothSpeedId: 'fast' | 'slow') => {
      const r = simulateShot({
        balls: [
          { id: 'cue', ballType: 'cue', u: 0.3, v: 0.5 },
          { id: 'o', ballType: '1', u: 0.6, v: 0.5 },
        ],
        aimTargetFelt: { u: 0.6, v: 0.5 },
        cueTip: { tipX: 0, tipY: -0.5, speed: 3, enabled: true },
        tableSizeId: '9ft',
        tableBrandId: 'brunswick',
        clothSpeedId,
      });
      return 0.6 - r.finalBalls.find((b) => b.id === 'cue')!.u;
    };
    expect(drawBack('fast')).toBeGreaterThan(drawBack('slow') + 0.03);
  });
});

describe('true 3D jump shots', () => {
  const spec = TABLE_SIZES['8ft'];
  const jumpTip = (speedFine: number, elevationDeg: number) => ({
    tipX: 0,
    tipY: 0,
    speed: Math.round(speedFine) as 3 | 4,
    speedFine,
    elevationDeg,
    shotMode: 'jump' as const,
    enabled: true,
  });

  it('a 45 degree jump stroke lifts the cue ball 6.5-9.5 cm and lands it about half a metre on', () => {
    const res = simulateShot({
      balls: [{ id: 'cue', ballType: 'cue', u: 0.3, v: 0.5 }],
      aimTargetFelt: { u: 0.8, v: 0.5 },
      cueTip: jumpTip(3.6, 45),
      tableSizeId: '8ft',
      tableBrandId: 'brunswick',
    });
    expect(res.peakHeightM!).toBeGreaterThan(0.065);
    expect(res.peakHeightM!).toBeLessThan(0.095);
    expect(res.soundEvents![0].kind).toBe('jump-cue');
    expect(res.soundEvents!.some((e) => e.kind === 'slate-bounce')).toBe(true);
    const firstLanding = res.landingPoints![0];
    const flight = (firstLanding.u - 0.3) * spec.bedWidthM;
    expect(flight).toBeGreaterThan(0.45);
    expect(flight).toBeLessThan(0.65);
    // The flight is in the keyframes and trail
    expect(res.frames.some((f) => (f.balls[0].z ?? 0) > 0.05)).toBe(true);
    expect(res.trails[0].points.some((p) => (p.z ?? 0) > 0.05)).toBe(true);
    expect(res.jumpedOffTable).toBe(false);
  });

  it('a level stroke never leaves the cloth, even in jump mode below the jump angle', () => {
    for (const cueTip of [
      { tipX: 0, tipY: 0, speed: 4 as const, elevationDeg: 45, enabled: true },
      { ...jumpTip(4, 8) },
    ]) {
      const res = simulateShot({
        balls: [{ id: 'cue', ballType: 'cue', u: 0.3, v: 0.5 }],
        aimTargetFelt: { u: 0.8, v: 0.5 },
        cueTip,
        tableSizeId: '8ft',
        tableBrandId: 'brunswick',
      });
      expect(res.peakHeightM).toBe(0);
      expect(res.landingPoints).toHaveLength(0);
    }
  });

  it('clears a ball blocking the line and strikes the object ball beyond it', () => {
    const blocker = 0.3 + 0.25 / spec.bedWidthM;
    const res = simulateShot({
      balls: [
        { id: 'cue', ballType: 'cue', u: 0.3, v: 0.5 },
        { id: 'blk', ballType: '8', u: blocker, v: 0.5 },
        { id: 'tgt', ballType: '1', u: 0.3 + 0.75 / spec.bedWidthM, v: 0.5 },
      ],
      aimTargetFelt: { u: 0.8, v: 0.5 },
      cueTip: jumpTip(3.6, 45),
      tableSizeId: '8ft',
      tableBrandId: 'brunswick',
    });
    expect(res.clearedBallIds).toContain('blk');
    expect(res.clippedBallIds).not.toContain('blk');
    expect(res.firstContactBallId).toBe('tgt');
  });

  it('a jump too close to the blocker clips it on the way up', () => {
    const res = simulateShot({
      balls: [
        { id: 'cue', ballType: 'cue', u: 0.3, v: 0.5 },
        { id: 'blk', ballType: '8', u: 0.3 + 0.08 / spec.bedWidthM, v: 0.5 },
      ],
      aimTargetFelt: { u: 0.8, v: 0.5 },
      cueTip: jumpTip(3.6, 45),
      tableSizeId: '8ft',
      tableBrandId: 'brunswick',
    });
    expect(res.firstContactBallId).toBe('blk');
    expect(res.clippedBallIds).toContain('blk');
    expect(res.clearedBallIds).not.toContain('blk');
  });

  it('a big jump into a nearby rail sails off the table: a foul', () => {
    const res = simulateShot({
      balls: [{ id: 'cue', ballType: 'cue', u: 0.9, v: 0.5 }],
      aimTargetFelt: { u: 1, v: 0.5 },
      cueTip: jumpTip(4.5, 50),
      tableSizeId: '8ft',
      tableBrandId: 'brunswick',
    });
    expect(res.jumpedOffTable).toBe(true);
    expect(res.scratched).toBe(true);
    expect(res.finalBalls).toHaveLength(0);
    expect(res.soundEvents!.some((e) => e.kind === 'rail-foul')).toBe(true);
    expect(res.frames[res.frames.length - 1].balls[0].offTable).toBe(true);
  });
});

describe('metric aiming, pockets and spin transfer', () => {
  const spec = TABLE_SIZES['8ft'];
  const W = spec.bedWidthM;
  const H = spec.bedHeightM;
  const R = spec.ballDiameterM / 2;

  it('aiming at the ghost ball pockets cuts from straight-in to 70 degrees', () => {
    const obj = { u: 0.75, v: 0.3 };
    const pocket = TABLE_ARTWORK.pockets[2].aimFelt; // top-right
    const ghost = tablePxToFelt(computeGhostBallGeometry(obj, pocket, '8ft').ghostPx);
    const lineAngle = Math.atan2((pocket.v - obj.v) * H, (pocket.u - obj.u) * W);
    for (const cut of [0, 30, 45, 60, 70]) {
      const a = lineAngle + (cut * Math.PI) / 180;
      const cue = {
        u: (ghost.u * W - Math.cos(a) * 0.5) / W,
        v: (ghost.v * H - Math.sin(a) * 0.5) / H,
      };
      const res = simulateShot({
        balls: [
          { id: 'cue', ballType: 'cue', ...cue },
          { id: 'o', ballType: '1', ...obj },
        ],
        aimTargetFelt: ghost,
        cueTip: { tipX: 0, tipY: 0, speed: 3, elevationDeg: 0, enabled: true },
        tableSizeId: '8ft',
        tableBrandId: 'brunswick',
      });
      expect(`${cut}: ${res.pocketed.find((p) => p.id === 'o')?.pocketId}`).toBe(`${cut}: top-right`);
    }
  });

  it('a bar box takes a wider ball than an 8ft or 9ft, and snooker jaws are the tightest', () => {
    // Roll a lone ball from the middle of the table at a corner pocket, aimed a little further
    // off its centre each time, and count how many of those lines still drop.
    const accepted = (size: TableSizeId) => {
      const t = TABLE_SIZES[size];
      const pocket = TABLE_ARTWORK.pockets[2].aimFelt; // top-right
      const lineX = (pocket.u - 0.5) * t.bedWidthM;
      const lineY = (pocket.v - 0.5) * t.bedHeightM;
      const len = Math.hypot(lineX, lineY);
      let drops = 0;
      for (let offMm = -70; offMm <= 70; offMm += 2) {
        const off = offMm / 1000;
        const res = simulateShot({
          balls: [{ id: 'cue', ballType: 'cue', u: 0.5, v: 0.5 }],
          aimTargetFelt: {
            u: pocket.u + ((-lineY / len) * off) / t.bedWidthM,
            v: pocket.v + ((lineX / len) * off) / t.bedHeightM,
          },
          cueTip: { tipX: 0, tipY: 0, speed: 2, enabled: true },
          tableSizeId: size,
          tableBrandId: 'brunswick',
        });
        if (res.pocketed.some((b) => b.pocketId === 'top-right')) drops++;
      }
      return drops;
    };
    const bar = accepted('7ft');
    const eight = accepted('8ft');
    const nine = accepted('9ft');
    const snooker = accepted('12ft-snooker');
    expect(bar).toBeGreaterThan(eight);
    expect(eight).toBeGreaterThanOrEqual(nine);
    expect(nine).toBeGreaterThan(snooker);
    expect(snooker).toBeGreaterThan(0);
  });

  it('a snooker ball aimed at the heart of any pocket drops', () => {
    for (const pocket of TABLE_ARTWORK.pockets) {
      const res = simulateShot({
        balls: [{ id: 'cue', ballType: 'cue', u: 0.5, v: pocket.aimFelt.v < 0.5 ? 0.62 : 0.38 }],
        aimTargetFelt: pocket.aimFelt,
        cueTip: { tipX: 0, tipY: 0, speed: 3, enabled: true },
        tableSizeId: '12ft-snooker',
        tableBrandId: 'brunswick',
      });
      expect(`${pocket.id}: ${res.pocketed.length}`).toBe(`${pocket.id}: 1`);
    }
  });

  it('a ball rolling along a long rail runs straight past the side pocket', () => {
    for (const v of [R / H, 1 - R / H]) {
      for (const speedFine of [1, 1.3, 2, 3]) {
        const res = simulateShot({
          balls: [{ id: 'cue', ballType: 'cue', u: 0.3, v }],
          aimTargetFelt: { u: 0.9, v },
          cueTip: { tipX: 0, tipY: 0, speed: 2, speedFine, enabled: true },
          tableSizeId: '8ft',
          tableBrandId: 'brunswick',
        });
        expect(res.pocketed.filter((p) => p.pocketId.endsWith('middle'))).toHaveLength(0);
      }
    }
  });

  it('drops balls aimed into every pocket and never strands one in a pocket mouth', () => {
    const pockets = TABLE_ARTWORK.pockets;
    let dropped = 0;
    for (const p of pockets) {
      for (const speedFine of [1, 1.4, 2.5]) {
        for (const off of [-0.02, 0, 0.02]) {
          // Start 60 cm out from the pocket's aim point on a line through the table centre
          const dx = (0.5 - p.aimFelt.u) * W;
          const dy = (0.5 - p.aimFelt.v) * H;
          const len = Math.hypot(dx, dy);
          const start = {
            u: p.aimFelt.u + ((dx / len) * 0.6 - (dy / len) * off) / W,
            v: p.aimFelt.v + ((dy / len) * 0.6 + (dx / len) * off) / H,
          };
          const res = simulateShot({
            balls: [{ id: 'cue', ballType: 'cue', ...start }],
            aimTargetFelt: { u: p.aimFelt.u - (dy / len) * off / W, v: p.aimFelt.v + (dx / len) * off / H },
            cueTip: { tipX: 0, tipY: 0, speed: 2, speedFine, enabled: true },
            tableSizeId: '8ft',
            tableBrandId: 'brunswick',
          });
          if (off === 0) {
            expect(`${p.id} @ ${speedFine}: ${res.pocketed[0]?.pocketId}`).toBe(`${p.id} @ ${speedFine}: ${p.id}`);
          }
          if (res.pocketed.length) dropped++;
          // Whatever happens, nothing rests with its centre past a cushion line
          for (const b of res.finalBalls) {
            expect(b.u * W).toBeGreaterThanOrEqual(R - 1e-4);
            expect(b.u * W).toBeLessThanOrEqual(W - R + 1e-4);
            expect(b.v * H).toBeGreaterThanOrEqual(R - 1e-4);
            expect(b.v * H).toBeLessThanOrEqual(H - R + 1e-4);
          }
        }
      }
    }
    expect(dropped).toBeGreaterThanOrEqual(pockets.length * 3);
  });

  it('right english squirts the cue ball a little left of the aim line, even at touch speed', () => {
    for (const speed of [1, 3] as const) {
      const res = simulateShot({
        balls: [{ id: 'cue', ballType: 'cue', u: 0.2, v: 0.5 }],
        aimTargetFelt: { u: 0.8, v: 0.5 },
        cueTip: { tipX: 0.6, tipY: 0, speed, elevationDeg: 0, enabled: true },
        tableSizeId: '8ft',
        tableBrandId: 'brunswick',
        maxSeconds: 0.2,
      });
      const f = res.frames[res.frames.length - 1].balls[0];
      // Heading +u: "left" of the shooter is up the screen (smaller v)
      expect(f.v).toBeLessThan(0.5 - 0.001);
    }
  });

  it('outside english cancels cut-induced throw and inside english adds to it', () => {
    const throwAngle = (tipX: number, cutDeg: number) => {
      const th = (cutDeg * Math.PI) / 180;
      const cx = 0.8;
      const cy = 0.5;
      const gx = cx + 0.03;
      const ox = gx + 2 * R * Math.cos(th);
      const oy = cy + 2 * R * Math.sin(th);
      const sq = 0.024 * tipX; // aim through the squirt so the contact is the same
      const res = simulateShot({
        balls: [
          { id: 'cue', ballType: 'cue', u: cx / W, v: cy / H },
          { id: 'o', ballType: '1', u: ox / W, v: oy / H },
        ],
        aimTargetFelt: { u: (cx + Math.cos(sq) * 0.03) / W, v: (cy + Math.sin(sq) * 0.03) / H },
        cueTip: { tipX, tipY: 0, speed: 2, elevationDeg: 0, enabled: true },
        tableSizeId: '8ft',
        tableBrandId: 'brunswick',
        maxSeconds: 0.6,
      });
      const o = res.frames[res.frames.length - 1].balls.find((b) => b.id === 'o')!;
      return (Math.atan2(o.v * H - oy, o.u * W - ox) * 180) / Math.PI - cutDeg;
    };
    // Stun half-ball cut: thrown a couple of degrees toward the cue ball's line
    const none30 = throwAngle(0, 30);
    expect(none30).toBeLessThan(-1.5);
    expect(none30).toBeGreaterThan(-4);
    // Left english here is outside english: it gears the balls and removes the throw
    expect(throwAngle(-0.35, 30)).toBeGreaterThan(none30 + 1.5);
    // On a thin-angle (nearly straight) cut, inside english throws the object ball further
    const none10 = throwAngle(0, 10);
    expect(throwAngle(0.35, 10)).toBeLessThan(none10 - 0.3);
  });

  it('keeps balls the physics left frozen to a cushion or each other exactly where they are', () => {
    const touching: PlacedBall[] = [
      { id: 'a', ballType: '1', u: R / W, v: 0.4 },
      { id: 'b', ballType: '2', u: 0.5, v: R / H },
      { id: 'c', ballType: '3', u: 0.5, v: (R + 2 * R) / H },
      { id: 'd', ballType: '4', u: 0.3, v: 0.6 },
      { id: 'e', ballType: '5', u: 0.3 + (2 * R) / W, v: 0.6 },
    ];
    const kept = sanitizeAllBalls(touching, '8ft');
    expect(kept).toEqual(touching);
  });
});

describe('built-in drills on the physics engine', () => {
  const ghostAimFor = (stepBalls: PlacedBall[]) => {
    const obj = stepBalls.find((b) => b.ballType !== 'cue')!;
    return { u: obj.u, v: obj.v };
  };

  it('Stop Shot Ladder: every rung pockets the 1-ball and stops in the green zone without scratching', () => {
    const drill = BUILT_IN_DRILLS.find((d) => d.id === 'stop-shot-ladder')!;
    drill.steps.forEach((step) => {
      const res = simulateShot({
        balls: step.balls,
        aimTargetFelt: ghostAimFor(step.balls),
        cueTip: step.cueTip,
        tableSizeId: '8ft',
        tableBrandId: 'brunswick',
        clothSpeedId: 'medium',
      });
      expect(res.scratched, step.label).toBe(false);
      expect(res.pocketed.map((p) => p.ballType), step.label).toEqual(['1']);
      const grade = gradeDrillOutcome(res.finalBalls, step, '8ft');
      expect(grade.passed, `${step.label}: ${grade.title}`).toBe(true);
    });
  });

  it('Mighty X: dead stop and straight draw stay on the table; follow-in is graded as made', () => {
    const drill = BUILT_IN_DRILLS.find((d) => d.id === 'mighty-x')!;
    drill.steps.forEach((step) => {
      const res = simulateShot({
        balls: step.balls,
        aimTargetFelt: ghostAimFor(step.balls),
        cueTip: step.cueTip,
        tableSizeId: '8ft',
        tableBrandId: 'brunswick',
      });
      expect(res.pocketed.some((p) => p.ballType === '1'), step.label).toBe(true);
      expect(res.scratched, step.label).toBe(Boolean(step.expectCueScratch));
      const grade = gradeDrillOutcome(res.finalBalls, step, '8ft');
      expect(grade.passed, `${step.label}: ${grade.title}`).toBe(true);
    });
    const followIn = drill.steps.find((s) => s.expectCueScratch)!;
    expect(followIn.label).toMatch(/Follow In/);
    const g = gradeDrillOutcome([], followIn, '8ft');
    expect(g.passed).toBe(true);
    expect(g.verdict).toBe('perfect');
    expect(g.title).toBe('Follow-In Made!');
    // ...while the same empty table on a normal drill is still a scratch
    expect(gradeDrillOutcome([], drill.steps[0], '8ft').verdict).toBe('scratch');
  });

  it('no built-in drill shot scratches unless the drill asks for it', () => {
    const unexpectedScratches: string[] = [];
    for (const drill of BUILT_IN_DRILLS) {
      for (const step of drill.steps) {
        if (step.expectCueScratch) continue;
        const cue = step.balls.find((b) => b.ballType === 'cue');
        const obj = step.balls.find((b) => b.ballType !== 'cue')!;
        const ghost = step.guideAnnotations.find((a) => a.type === 'ghost');
        const cueLine = cue
          ? step.guideAnnotations.find(
              (a) =>
                a.type === 'line' &&
                Math.hypot(a.points[0].u - cue.u, a.points[0].v - cue.v) < 1e-3
            )
          : undefined;
        const objLine = step.guideAnnotations.find(
          (a) =>
            a.type === 'line' &&
            step.balls.some(
              (b) => b.ballType !== 'cue' && Math.hypot(a.points[0].u - b.u, a.points[0].v - b.v) < 1e-3
            )
        );
        const linedObj =
          objLine && objLine.type === 'line'
            ? step.balls.find(
                (b) =>
                  b.ballType !== 'cue' &&
                  Math.hypot(objLine.points[0].u - b.u, objLine.points[0].v - b.v) < 1e-3
              ) ?? obj
            : obj;

        const aim =
          ghost && ghost.type === 'ghost'
            ? tablePxToFelt(computeGhostBallGeometry(ghost.objectPos, ghost.targetPos, '8ft').ghostPx)
            : step.cueTip.shotMode === 'jump' &&
                cueLine &&
                cueLine.type === 'line' &&
                cueLine.points.length >= 2
              ? cueLine.points[1]
              : objLine && objLine.type === 'line'
                ? tablePxToFelt(computeGhostBallGeometry(linedObj, objLine.points[1], '8ft').ghostPx)
                : cueLine && cueLine.type === 'line' && cueLine.points.length >= 2
                  ? cueLine.points[1]
                  : { u: obj.u, v: obj.v };
        const res = simulateShot({
          balls: step.balls,
          aimTargetFelt: aim,
          cueTip: step.cueTip,
          tableSizeId: '8ft',
          tableBrandId: 'brunswick',
        });
        if (res.scratched) {
          unexpectedScratches.push(`${drill.name} / ${step.label}`);
        }
      }
    }
    expect(unexpectedScratches).toEqual([]);
  });

  it('has 17+ valid non-overlapping in-bounds drills across all 3 difficulty levels', () => {
    const spec = TABLE_SIZES['8ft'];
    expect(BUILT_IN_DRILLS.length).toBeGreaterThanOrEqual(17);
    const ids = new Set(BUILT_IN_DRILLS.map((d) => d.id));
    expect(ids.size).toBe(BUILT_IN_DRILLS.length);
    for (const diff of ['beginner', 'intermediate', 'advanced'] as const) {
      expect(BUILT_IN_DRILLS.filter((d) => d.difficulty === diff).length).toBeGreaterThanOrEqual(4);
    }

    for (const drill of BUILT_IN_DRILLS) {
      expect(drill.steps.length, drill.name).toBeGreaterThanOrEqual(1);
      for (const step of drill.steps) {
        for (const b of step.balls) {
          expect(b.u, `${drill.name} / ${step.label} / ${b.id} u`).toBeGreaterThan(0.02);
          expect(b.u, `${drill.name} / ${step.label} / ${b.id} u`).toBeLessThan(0.98);
          expect(b.v, `${drill.name} / ${step.label} / ${b.id} v`).toBeGreaterThan(0.04);
          expect(b.v, `${drill.name} / ${step.label} / ${b.id} v`).toBeLessThan(0.96);
        }
        for (let i = 0; i < step.balls.length; i++) {
          for (let j = i + 1; j < step.balls.length; j++) {
            const a = step.balls[i];
            const b = step.balls[j];
            const distM = Math.hypot(
              (a.u - b.u) * spec.bedWidthM,
              (a.v - b.v) * spec.bedHeightM
            );
            expect(
              distM,
              `${drill.name} / ${step.label}: overlap between ${a.id} and ${b.id}`
            ).toBeGreaterThanOrEqual(spec.ballDiameterM * 0.99);
          }
        }
      }
    }
  });

  it('Jump Over Obstacle drill clears blocking balls cleanly in 3D without clipping', () => {
    const drill = BUILT_IN_DRILLS.find((d) => d.id === 'jump-over-obstacle')!;
    expect(drill).toBeDefined();
    expect(drill.steps).toHaveLength(2);

    const step1 = drill.steps[0];
    const obj1 = step1.balls.find((b) => b.id === 'jm1-1')!;
    const res1 = simulateShot({
      balls: step1.balls,
      aimTargetFelt: { u: obj1.u, v: obj1.v },
      cueTip: step1.cueTip,
      tableSizeId: '8ft',
      tableBrandId: 'brunswick',
    });
    expect(res1.peakHeightM!).toBeGreaterThan(0.055);
    expect(res1.clearedBallIds).toContain('jm1-8');
    expect(res1.clippedBallIds).not.toContain('jm1-8');
    expect(res1.jumpedOffTable).toBe(false);

    const step2 = drill.steps[1];
    const obj2 = step2.balls.find((b) => b.id === 'jm2-9')!;
    const res2 = simulateShot({
      balls: step2.balls,
      aimTargetFelt: { u: obj2.u, v: obj2.v },
      cueTip: step2.cueTip,
      tableSizeId: '8ft',
      tableBrandId: 'brunswick',
    });
    expect(res2.peakHeightM!).toBeGreaterThan(0.055);
    expect(res2.clearedBallIds).toContain('jm2-7');
    expect(res2.clippedBallIds).not.toContain('jm2-7');
    expect(res2.jumpedOffTable).toBe(false);
  });
});

describe('App update checker build comparison', () => {
  it('flags a newer build only when current and remote build IDs are non-empty and differ', () => {
    expect(isNewerBuildId('abc1234-1', 'def5678-2')).toBe(true);
    expect(isNewerBuildId('abc1234-1', 'abc1234-1')).toBe(false);
    expect(isNewerBuildId('abc1234-1', '  abc1234-1  ')).toBe(false);
    expect(isNewerBuildId('abc1234-1', '')).toBe(false);
    expect(isNewerBuildId('abc1234-1', null)).toBe(false);
    expect(isNewerBuildId(undefined, 'def5678-2')).toBe(false);
  });
});
