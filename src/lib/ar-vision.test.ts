import { describe, expect, it } from 'vitest';
import {
  canonicalHalfTurn,
  createOrbitTablePose,
  halfTurnCorners,
  CUSHION_CLOTH_WIDTH_M,
  projectTable3D,
  RAIL_TOP_HEIGHT_M,
  solveTablePoseAutoOrient,
  solveTablePoseFromCorners,
  tableQuadAtHeight,
  unprojectPixelToHeight,
  type TableCameraPose,
} from './ar-pose';
import {
  detectBallsInCameraFrame,
  layoutFitsBetterHalfTurned,
  measureBallHighlights,
  measureClothExposure,
  squareUpWarpedPhoto,
  trackCameraBalls,
  verifyTargetsByDetection,
  type BallSpotTrackMemory,
} from './ar-spotter';
import {
  balancePixel,
  detectTableCornersAuto,
  warpPixelsPerspective,
  type ImagePoint,
  type QuadCorners,
} from './table-scanner';
import {
  alignCornerLabels,
  applyCameraSetting,
  cameraStep,
  cameraViewAspect,
  coverSourceRect,
  readCameraCapabilities,
  requestCameraResolution,
  requestNativeCameraFrame,
  scaleQuad,
  snapCornerToDetected,
} from './ar-camera';
import { simulateShot, speedFineToMps } from './billiards-physics';
import { TABLE_SIZES } from './table-spec';
import type { PlacedBall, TableSizeId } from '@/types/tangent';

type Rgb = [number, number, number];

interface SceneBall {
  u: number;
  v: number;
  rgb: Rgb;
  /** Striped ball: `rgb` is the band, the two caps are this colour */
  capRgb?: Rgb;
  /** Which way the stripe's axis points (table x, y, up). Default: along the long rail. */
  axis?: [number, number, number];
  /** Solid ball: direction its white number circle faces (table x, y, up) */
  numberDir?: [number, number, number];
}

const CLOTH: Rgb = [28, 122, 74];
const CUSHION: Rgb = [24, 108, 66];
const WOOD: Rgb = [112, 68, 34];
const FLOOR: Rgb = [58, 56, 60];
const DECOY_WOOD: Rgb = [176, 104, 44];
const POCKET: Rgb = [16, 16, 18];

/** Where the cloth visibly ends on top of the rails: the corners a colour detector really sees. */
function clothEdgeCorners(pose: TableCameraPose): QuadCorners {
  const du = CUSHION_CLOTH_WIDTH_M / pose.bedWidthM;
  const dv = CUSHION_CLOTH_WIDTH_M / pose.bedHeightM;
  return [
    projectTable3D(pose, -du, -dv, RAIL_TOP_HEIGHT_M),
    projectTable3D(pose, 1 + du, -dv, RAIL_TOP_HEIGHT_M),
    projectTable3D(pose, 1 + du, 1 + dv, RAIL_TOP_HEIGHT_M),
    projectTable3D(pose, -du, 1 + dv, RAIL_TOP_HEIGHT_M),
  ].map((p) => ({ x: p.x, y: p.y })) as QuadCorners;
}

/**
 * Ray-traced synthetic photo of a real table: slate, raised cloth-covered cushions, wooden rails
 * and true spheres. `yShift` slides the table up the frame; `decoy` fills the bottom of the photo
 * (including its centre) with a big saturated wooden panel, like the side of a bar table.
 */
function renderTableScene(
  pose: TableCameraPose,
  W: number,
  H: number,
  balls: SceneBall[],
  opts: {
    yShift?: number;
    decoyFromY?: number;
    pockets?: boolean;
    gain?: number;
    /** Cloth colour, when not the default green */
    cloth?: Rgb;
    /** Radius of the pocket mouths (m) */
    pocketR?: number;
    /**
     * Pool-hall lighting: one hard lamp overhead in a dark room. The underside of every
     * ball goes nearly black and each ball throws a black shadow on the cloth towards the camera.
     */
    hardLight?: boolean;
  } = {}
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(W * H * 4);
  const bw = pose.bedWidthM;
  const bh = pose.bedHeightM;
  const R = pose.ballRadiusM;
  const c = CUSHION_CLOTH_WIDTH_M;
  const wood = 0.11;
  const yShift = opts.yShift ?? 0;
  const gain = opts.gain ?? 1;
  // Pocket mouths cut into the cushion line: 4 corners and the middle of both long rails.
  const pocketR = opts.pocketR ?? 0.062;
  const clothRgb: Rgb = opts.cloth ?? CLOTH;
  const cushionRgb: Rgb = opts.cloth
    ? [opts.cloth[0] * 0.86, opts.cloth[1] * 0.88, opts.cloth[2] * 0.88]
    : CUSHION;
  // Direction from the table to the lamp
  const lampLen = Math.hypot(0.15, -0.4, 1);
  const lamp: [number, number, number] = [0.15 / lampLen, -0.4 / lampLen, 1 / lampLen];
  const pockets: Array<[number, number]> = opts.pockets
    ? [
        [-c * 0.4, -c * 0.4],
        [bw + c * 0.4, -c * 0.4],
        [bw + c * 0.4, bh + c * 0.4],
        [-c * 0.4, bh + c * 0.4],
        [bw / 2, -c * 0.75],
        [bw / 2, bh + c * 0.75],
      ]
    : [];

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const py = y + yShift;
      let rgb: Rgb = FLOOR;
      if (opts.decoyFromY !== undefined && y >= opts.decoyFromY) rgb = DECOY_WOOD;

      const g = unprojectPixelToHeight(pose, x + 0.5, py + 0.5, 0);
      const t = unprojectPixelToHeight(pose, x + 0.5, py + 0.5, RAIL_TOP_HEIGHT_M);
      if (g && t) {
        const gx = g.u * bw;
        const gy = g.v * bh;
        const tx = t.u * bw;
        const ty = t.v * bh;
        const topInBed = tx >= 0 && tx <= bw && ty >= 0 && ty <= bh;
        const groundInBed = gx >= 0 && gx <= bw && gy >= 0 && gy <= bh;
        const topInCloth = tx >= -c && tx <= bw + c && ty >= -c && ty <= bh + c;
        const topInWood =
          tx >= -c - wood && tx <= bw + c + wood && ty >= -c - wood && ty <= bh + c + wood;

        if (topInBed && groundInBed) {
          rgb = clothRgb;
          if (opts.hardLight) {
            // Hard shadow: is a ball between this bit of cloth and the lamp?
            for (const b of balls) {
              const sx = b.u * bw - gx;
              const sy = b.v * bh - gy;
              const alongLamp = sx * lamp[0] + sy * lamp[1] + R * lamp[2];
              if (alongLamp > 0 && sx * sx + sy * sy + R * R - alongLamp * alongLamp < R * R) {
                rgb = [clothRgb[0] * 0.06, clothRgb[1] * 0.04, clothRgb[2] * 0.04];
                break;
              }
            }
          }
        } else if (topInCloth) rgb = cushionRgb; // cushion top, or its face seen over the near rail
        else if (topInWood) rgb = WOOD;

        for (const [px0, py0] of pockets) {
          if (Math.hypot(tx - px0, ty - py0) < pocketR) rgb = POCKET;
        }

        if (topInBed || groundInBed) {
          // True sphere test: distance from each ball centre to this pixel's camera ray.
          const dx = tx - gx;
          const dy = ty - gy;
          const dz = RAIL_TOP_HEIGHT_M;
          const dLen = Math.hypot(dx, dy, dz);
          for (const b of balls) {
            const ox = b.u * bw - gx;
            const oy = b.v * bh - gy;
            const oz = R;
            const along = (ox * dx + oy * dy + oz * dz) / dLen;
            const d2 = ox * ox + oy * oy + oz * oz - along * along;
            if (d2 < R * R) {
              // Simple top-lit shading so the lower rim is darker, like a real ball.
              let shade = 0.82 + 0.18 * Math.sqrt(1 - d2 / (R * R));
              let base = b.rgb;
              if (b.capRgb || b.numberDir || opts.hardLight) {
                // Surface normal where this ray meets the ball. The ray runs from the cloth up
                // towards the camera, so the side the camera sees is the FAR crossing.
                const hit = along + Math.sqrt(R * R - d2);
                const n: [number, number, number] = [
                  ((dx / dLen) * hit - ox) / R,
                  ((dy / dLen) * hit - oy) / R,
                  ((dz / dLen) * hit - oz) / R,
                ];
                const dot = (a: [number, number, number]) => {
                  const len = Math.hypot(a[0], a[1], a[2]);
                  return (n[0] * a[0] + n[1] * a[1] + n[2] * a[2]) / len;
                };
                // The band is half the ball wide; a number circle is about 0.4 of its diameter.
                if (b.capRgb && Math.abs(dot(b.axis ?? [1, 0, 0])) > 0.5) base = b.capRgb;
                if (b.numberDir && dot(b.numberDir) > 0.92) base = [236, 232, 214];
                // Lit from the lamp's side; the underside only catches a little bounce
                if (opts.hardLight) shade = 0.1 + 0.9 * Math.max(0, Math.min(1, dot(lamp) * 1.1 + 0.45));
              }
              rgb = [base[0] * shade, base[1] * shade, base[2] * shade];
              break;
            }
          }
        }
      }
      const i = (y * W + x) * 4;
      out[i] = rgb[0] * gain;
      out[i + 1] = rgb[1] * gain;
      out[i + 2] = rgb[2] * gain;
      out[i + 3] = 255;
    }
  }
  return out;
}

function maxCornerDistance(a: QuadCorners, b: QuadCorners): number {
  // Label-independent: every corner of `a` must sit on some corner of `b`.
  let worst = 0;
  for (const p of a) {
    let best = Infinity;
    for (const q of b) best = Math.min(best, Math.hypot(p.x - q.x, p.y - q.y));
    worst = Math.max(worst, best);
  }
  return worst;
}

describe('AR vision: cloth-edge pose', () => {
  const W = 960;
  const H = 540;
  const size: TableSizeId = '7ft';
  const truth = createOrbitTablePose(size, W, H, {
    azimuthDeg: 16,
    elevationDeg: 30,
    distanceM: 2.9,
  });

  it('recovers the playing surface from corners that mark where the cloth ends on the rails', () => {
    const seen = clothEdgeCorners(truth);
    const solved = solveTablePoseFromCorners(seen, W, H, size, undefined, 'cloth-edge');
    expect(solved).not.toBeNull();

    // The playing surface (slate) and the ball-centre plane both land where they really are.
    for (const z of [0, truth.ballRadiusM]) {
      const got = tableQuadAtHeight(solved!, z)!;
      const want = tableQuadAtHeight(truth, z)!;
      for (let i = 0; i < 4; i++) {
        expect(Math.hypot(got[i].x - want[i].x, got[i].y - want[i].y)).toBeLessThan(2.5);
      }
    }

    // Treating the same corners as the playing surface is off by a whole cushion: the bug that
    // made every ball land in the wrong place.
    const naive = solveTablePoseFromCorners(seen, W, H, size)!;
    const naiveQuad = tableQuadAtHeight(naive, 0)!;
    const wantQuad = tableQuadAtHeight(truth, 0)!;
    let naiveWorst = 0;
    for (let i = 0; i < 4; i++) {
      naiveWorst = Math.max(
        naiveWorst,
        Math.hypot(naiveQuad[i].x - wantQuad[i].x, naiveQuad[i].y - wantQuad[i].y)
      );
    }
    expect(naiveWorst).toBeGreaterThan(8);
  });

  it('works out which sides are the long rails no matter how the corners were labelled', () => {
    const seen = clothEdgeCorners(truth);
    const mislabelled: QuadCorners = [seen[1], seen[2], seen[3], seen[0]];

    const kept = solveTablePoseAutoOrient(seen, W, H, size, 'cloth-edge')!;
    expect(kept.rotated).toBe(false);

    const fixed = solveTablePoseAutoOrient(mislabelled, W, H, size, 'cloth-edge')!;
    expect(fixed.rotated).toBe(true);
    // After the fix, side [0]->[1] is a long rail again (it matches a long side of the truth).
    const longSideTruth = Math.hypot(seen[1].x - seen[0].x, seen[1].y - seen[0].y);
    const farLongSideTruth = Math.hypot(seen[2].x - seen[3].x, seen[2].y - seen[3].y);
    const side = Math.hypot(
      fixed.corners[1].x - fixed.corners[0].x,
      fixed.corners[1].y - fixed.corners[0].y
    );
    expect(
      Math.min(Math.abs(side - longSideTruth), Math.abs(side - farLongSideTruth))
    ).toBeLessThan(1e-6);
    expect(fixed.pose.reprojectionErrPx).toBeLessThan(3);
  });
});

describe('AR vision: finding the table and the balls in a camera frame', () => {
  const W = 640;
  const H = 400;
  const size: TableSizeId = '7ft';
  const truth = createOrbitTablePose(size, W, H, {
    azimuthDeg: 12,
    elevationDeg: 32,
    distanceM: 3.0,
  });

  const balls: Array<SceneBall & { name: string }> = [
    { name: 'cue', u: 0.24, v: 0.62, rgb: [238, 234, 220] },
    { name: '8', u: 0.52, v: 0.44, rgb: [22, 22, 24] },
    { name: 'yellow', u: 0.71, v: 0.3, rgb: [240, 196, 28] },
    { name: 'red', u: 0.8, v: 0.72, rgb: [206, 36, 40] },
    { name: 'blue', u: 0.4, v: 0.2, rgb: [36, 70, 190] },
    { name: 'orange', u: 0.14, v: 0.24, rgb: [236, 118, 26] },
  ];

  it('locks onto the cloth, not a big wooden panel filling the middle of the photo', () => {
    // Table pushed to the top of the frame; a saturated wood panel covers the photo centre.
    const far = createOrbitTablePose(size, W, H, {
      azimuthDeg: 12,
      elevationDeg: 32,
      distanceM: 3.6,
    });
    const yShift = 110;
    const pixels = renderTableScene(far, W, H, [], { yShift, decoyFromY: 190 });
    const centre = (Math.floor(H / 2) * W + Math.floor(W / 2)) * 4;
    expect(pixels[centre]).toBe(DECOY_WOOD[0]); // the photo centre really is wood

    const auto = detectTableCornersAuto(pixels, W, H);
    const want = clothEdgeCorners(far).map((p) => ({ x: p.x, y: p.y - yShift })) as QuadCorners;
    expect(auto.autoDetected).toBe(true);
    expect(auto.clipped).toBeFalsy();
    expect(maxCornerDistance(auto.corners, want)).toBeLessThan(7);
  });

  it('finds a wide table in portrait even when most of the frame is outside the table', () => {
    const width = 480;
    const height = 853;
    const portrait = createOrbitTablePose('8ft', width, height, {
      azimuthDeg: 0,
      elevationDeg: 20,
      distanceM: 3.2,
      focalPx: 465,
    });
    const pixels = renderTableScene(portrait, width, height, balls, { pockets: true });
    const auto = detectTableCornersAuto(pixels, width, height);
    expect(auto.autoDetected).toBe(true);
    expect(auto.areaFrac).toBeLessThan(0.08);
    expect(maxCornerDistance(auto.corners, clothEdgeCorners(portrait))).toBeLessThan(9);
  });

  it('refuses to lock when the table runs off the edge of the frame', () => {
    // Slide the table so its near rail is cut off by the bottom of the photo.
    const pixels = renderTableScene(truth, W, H, [], { yShift: -150 });
    const auto = detectTableCornersAuto(pixels, W, H);
    expect(auto.clipped).toBe(true);
    expect(auto.autoDetected).toBe(false);
  });

  it('places every ball within half a ball width from a standing camera angle', () => {
    const pixels = renderTableScene(truth, W, H, balls);
    const auto = detectTableCornersAuto(pixels, W, H);
    expect(auto.autoDetected).toBe(true);

    const oriented = solveTablePoseAutoOrient(auto.corners, W, H, size, 'cloth-edge')!;
    expect(oriented).not.toBeNull();
    const found = detectBallsInCameraFrame(pixels, W, H, oriented.pose);
    expect(found.length).toBe(balls.length);

    const spec = TABLE_SIZES[size];
    const halfBall = spec.ballDiameterM * 0.5;
    // The detector may label the table end-for-end (a 180 degree turn is the same table).
    const errFor = (flip: boolean) =>
      balls.map((b) => {
        const bu = flip ? 1 - b.u : b.u;
        const bv = flip ? 1 - b.v : b.v;
        let best = Infinity;
        for (const f of found) {
          best = Math.min(
            best,
            Math.hypot((f.u - bu) * spec.bedWidthM, (f.v - bv) * spec.bedHeightM)
          );
        }
        return best;
      });
    const asIs = errFor(false);
    const flipped = errFor(true);
    const errs = Math.max(...asIs) <= Math.max(...flipped) ? asIs : flipped;
    for (const e of errs) expect(e).toBeLessThan(halfBall);

    expect(found.filter((f) => f.ballType === 'cue').length).toBe(1);
    expect(found.filter((f) => f.ballType === '8').length).toBe(1);
  });
});

describe('AR vision: a table too big to fit in the frame', () => {
  const W = 640;
  const H = 400;
  const size: TableSizeId = '7ft';
  // Standing close in a tight room: both near corners are outside the picture.
  const close = createOrbitTablePose(size, W, H, {
    azimuthDeg: 3,
    elevationDeg: 38,
    distanceM: 1.9,
    focalPx: 500,
  });
  const balls: Array<SceneBall & { name: string }> = [
    { name: 'cue', u: 0.3, v: 0.6, rgb: [238, 234, 220] },
    { name: '8', u: 0.55, v: 0.4, rgb: [22, 22, 24] },
    { name: 'yellow', u: 0.7, v: 0.3, rgb: [240, 196, 28] },
    { name: 'red', u: 0.62, v: 0.72, rgb: [206, 36, 40] },
  ];

  it('locks from the cushion edges it can see, even with corners outside the picture', () => {
    const want = clothEdgeCorners(close);
    const outside = want.filter((p) => p.x < 0 || p.x > W || p.y < 0 || p.y > H).length;
    expect(outside).toBe(2); // the scene really is clipped

    const pixels = renderTableScene(close, W, H, balls, { pockets: true });
    const auto = detectTableCornersAuto(pixels, W, H);
    expect(auto.partial).toBe(true);
    expect(auto.autoDetected).toBe(true);
    expect(maxCornerDistance(auto.corners, want)).toBeLessThan(6);

    const oriented = solveTablePoseAutoOrient(
      auto.corners,
      W,
      H,
      size,
      'cloth-edge',
      auto.longRailEdge
    )!;
    expect(oriented.pose.reprojectionErrPx).toBeLessThan(3);
    const found = detectBallsInCameraFrame(pixels, W, H, oriented.pose);
    expect(found.length).toBe(balls.length);
    const spec = TABLE_SIZES[size];
    for (const b of balls) {
      let best = Infinity;
      for (const f of found) {
        for (const flip of [false, true]) {
          const bu = flip ? 1 - b.u : b.u;
          const bv = flip ? 1 - b.v : b.v;
          best = Math.min(
            best,
            Math.hypot((f.u - bu) * spec.bedWidthM, (f.v - bv) * spec.bedHeightM)
          );
        }
      }
      expect(best).toBeLessThan(spec.ballDiameterM * 0.5);
    }
  });

  it('uses the side pockets to tell the long rails from the short ones', () => {
    const pixels = renderTableScene(close, W, H, [], { pockets: true });
    const auto = detectTableCornersAuto(pixels, W, H);
    expect(auto.longRailEdge).toBeDefined();

    // Whatever corner the detector started from, the answer is the same table.
    const quarter: QuadCorners = [
      auto.corners[1],
      auto.corners[2],
      auto.corners[3],
      auto.corners[0],
    ];
    const hintForQuarter = auto.longRailEdge === 0 ? 1 : 0;
    const a = solveTablePoseAutoOrient(auto.corners, W, H, size, 'cloth-edge', auto.longRailEdge)!;
    const b = solveTablePoseAutoOrient(quarter, W, H, size, 'cloth-edge', hintForQuarter)!;
    for (let i = 0; i < 4; i++) {
      expect(Math.hypot(a.corners[i].x - b.corners[i].x, a.corners[i].y - b.corners[i].y)).toBe(0);
    }
    // And the long side really is the one that runs across the picture.
    const side01 = Math.hypot(a.corners[1].x - a.corners[0].x, a.corners[1].y - a.corners[0].y);
    const side12 = Math.hypot(a.corners[2].x - a.corners[1].x, a.corners[2].y - a.corners[1].y);
    expect(side01).toBeGreaterThan(side12 * 1.5);
  });

  it('labels a table the same way round every time', () => {
    const seen = clothEdgeCorners(close);
    const turned = halfTurnCorners(seen);
    expect(halfTurnCorners(turned)).toEqual(seen);
    expect(canonicalHalfTurn(turned)).toEqual(canonicalHalfTurn(seen));
  });
});

describe('AR vision: naming the balls by colour', () => {
  const W = 800;
  const H = 500;
  const size: TableSizeId = '7ft';
  const pose = createOrbitTablePose(size, W, H, {
    azimuthDeg: 10,
    elevationDeg: 36,
    distanceM: 2.9,
  });
  const WHITE: Rgb = [236, 232, 214];

  function namesFor(
    set: Array<SceneBall & { want: string }>,
    gain: number
  ): Array<{ want: string; got: string | null }> {
    const pixels = renderTableScene(pose, W, H, set, { gain });
    const auto = detectTableCornersAuto(pixels, W, H);
    const oriented = solveTablePoseAutoOrient(auto.corners, W, H, size, 'cloth-edge')!;
    const found = detectBallsInCameraFrame(pixels, W, H, oriented.pose);
    const spec = TABLE_SIZES[size];
    const near = (flip: boolean) =>
      set.map((b) => {
        const bu = flip ? 1 - b.u : b.u;
        const bv = flip ? 1 - b.v : b.v;
        let best: { d: number; type: string | null } = { d: spec.ballDiameterM, type: null };
        for (const f of found) {
          const d = Math.hypot((f.u - bu) * spec.bedWidthM, (f.v - bv) * spec.bedHeightM);
          if (d < best.d) best = { d, type: f.ballType };
        }
        return { want: b.want, got: best.type };
      });
    const asIs = near(false);
    const flipped = near(true);
    const hits = (r: typeof asIs) => r.filter((x) => x.got !== null).length;
    return hits(asIs) >= hits(flipped) ? asIs : flipped;
  }

  // The user's own set: TV colours (pink 4, tan 7) with a cream cue ball.
  const tvSet: Array<SceneBall & { want: string }> = [
    { want: 'cue', u: 0.22, v: 0.62, rgb: [238, 230, 204] },
    { want: '1', u: 0.36, v: 0.3, rgb: [240, 198, 30] },
    { want: '3', u: 0.5, v: 0.68, rgb: [212, 38, 52] },
    { want: '4', u: 0.6, v: 0.34, rgb: [240, 138, 150] },
    { want: '5', u: 0.72, v: 0.6, rgb: [240, 118, 28] },
    { want: '7', u: 0.82, v: 0.3, rgb: [176, 122, 66] },
    { want: '8', u: 0.44, v: 0.48, rgb: [22, 22, 24] },
  ];

  it('names a TV-colour set correctly in dim, normal and bright light', () => {
    for (const gain of [0.55, 1, 1.22]) {
      for (const r of namesFor(tvSet, gain)) {
        expect(`${gain}: ${r.want} -> ${r.got}`).toBe(`${gain}: ${r.want} -> ${r.want}`);
      }
    }
  });

  it('names a traditional set (purple 4, burgundy 7)', () => {
    const set: Array<SceneBall & { want: string }> = [
      { want: 'cue', u: 0.22, v: 0.62, rgb: [240, 238, 228] },
      { want: '1', u: 0.36, v: 0.3, rgb: [240, 198, 30] },
      { want: '2', u: 0.5, v: 0.68, rgb: [30, 64, 180] },
      { want: '3', u: 0.6, v: 0.34, rgb: [214, 36, 40] },
      { want: '4', u: 0.72, v: 0.6, rgb: [98, 50, 150] },
      { want: '5', u: 0.82, v: 0.3, rgb: [240, 118, 28] },
      { want: '7', u: 0.3, v: 0.8, rgb: [128, 30, 44] },
      { want: '8', u: 0.44, v: 0.48, rgb: [22, 22, 24] },
    ];
    for (const r of namesFor(set, 1)) {
      expect(`${r.want} -> ${r.got}`).toBe(`${r.want} -> ${r.want}`);
    }
  });

  it('tells stripes from solids of the same colour, whichever way the balls face', () => {
    // Towards the camera (it stands on the near long rail, looking up the table and down).
    const facing: [number, number, number] = [0.17, 0.78, 0.6];
    const set: Array<SceneBall & { want: string }> = [
      { want: 'cue', u: 0.22, v: 0.62, rgb: [240, 238, 228] },
      // Solids: number circle straight at the camera, and off to one side
      { want: '1', u: 0.36, v: 0.3, rgb: [240, 198, 30], numberDir: facing },
      { want: '3', u: 0.6, v: 0.34, rgb: [214, 36, 40], numberDir: [1, 0.5, 0.4] },
      { want: '2', u: 0.3, v: 0.82, rgb: [30, 64, 180], numberDir: [-0.6, 0.6, 0.5] },
      // Stripes: band towards the camera, a cap towards the camera, and in between
      { want: '9', u: 0.5, v: 0.68, rgb: [240, 198, 30], capRgb: WHITE },
      { want: '11', u: 0.72, v: 0.6, rgb: [214, 36, 40], capRgb: WHITE, axis: facing },
      { want: '10', u: 0.82, v: 0.3, rgb: [30, 64, 180], capRgb: WHITE, axis: [1, 0.9, 0.5] },
      { want: '13', u: 0.14, v: 0.3, rgb: [240, 118, 28], capRgb: WHITE, axis: [0.3, 0.2, 1] },
      { want: '8', u: 0.44, v: 0.48, rgb: [22, 22, 24] },
    ];
    for (const r of namesFor(set, 1)) {
      expect(`${r.want} -> ${r.got}`).toBe(`${r.want} -> ${r.want}`);
    }
  });
});

describe('AR vision: a dim pool hall with a traditional set', () => {
  const W = 960;
  const H = 540;
  const size: TableSizeId = '7ft';
  const spec = TABLE_SIZES[size];
  // Standing at the near long rail, phone held low: the view the app really gets
  const pose = createOrbitTablePose(size, W, H, {
    azimuthDeg: 6,
    elevationDeg: 27,
    distanceM: 2.7,
  });
  const TEAL: Rgb = [70, 160, 165];
  const WHITE: Rgb = [240, 238, 228];
  const toCamera: [number, number, number] = [0.1, 0.88, 0.46];
  const hall = { cloth: TEAL, pockets: true, pocketR: 0.1, hardLight: true };

  function detect(balls: SceneBall[]) {
    const pixels = renderTableScene(pose, W, H, balls, hall);
    return detectBallsInCameraFrame(pixels, W, H, pose);
  }
  function nameAt(found: ReturnType<typeof detect>, b: SceneBall): string | null {
    let best: { d: number; type: string | null } = { d: spec.ballDiameterM, type: null };
    for (const f of found) {
      const d = Math.hypot((f.u - b.u) * spec.bedWidthM, (f.v - b.v) * spec.bedHeightM);
      if (d < best.d) best = { d, type: f.ballType };
    }
    return best.type;
  }

  // Dark balls as they look in that light: the body is far darker than the white on it
  const table: Array<SceneBall & { want: string }> = [
    { want: '1', u: 0.43, v: 0.32, rgb: [240, 198, 30] },
    { want: '2', u: 0.81, v: 0.82, rgb: [26, 52, 140] },
    { want: '3', u: 0.29, v: 0.7, rgb: [214, 36, 40] },
    // Purple 4 with its white number circle straight at the camera
    { want: '4', u: 0.6, v: 0.66, rgb: [58, 34, 96], numberDir: toCamera },
    { want: '5', u: 0.24, v: 0.2, rgb: [240, 118, 28] },
    { want: '6', u: 0.52, v: 0.5, rgb: [22, 70, 52] },
    { want: '8', u: 0.36, v: 0.52, rgb: [14, 16, 18] },
    { want: '10', u: 0.36, v: 0.12, rgb: [26, 52, 140], capRgb: WHITE },
    { want: '11', u: 0.14, v: 0.42, rgb: [214, 36, 40], capRgb: WHITE },
    // Green 14 with a white cap at the camera: white, with a dark band down one side
    { want: '14', u: 0.18, v: 0.6, rgb: [22, 70, 52], capRgb: WHITE, axis: [0.75, 0.6, 0.3] },
    { want: '12', u: 0.9, v: 0.6, rgb: [58, 34, 96], capRgb: WHITE, axis: [1, 0.3, 0.2] },
  ];

  it('finds the balls and nothing else: no pockets, no shadows', () => {
    const found = detect(table);
    const names = found.map((f) => f.ballType).sort();
    expect(found.length, `found ${names.join(',')}`).toBe(table.length);
    // ...and each one where it really is, to half a ball width, shadow or no shadow
    for (const b of table) {
      let nearest = Infinity;
      for (const f of found) {
        nearest = Math.min(
          nearest,
          Math.hypot((f.u - b.u) * spec.bedWidthM, (f.v - b.v) * spec.bedHeightM)
        );
      }
      expect(nearest, `ball ${b.want} is off by ${(nearest * 1000).toFixed(0)} mm`).toBeLessThan(
        spec.ballDiameterM / 2
      );
    }
  });

  it('names dark balls by their body, not by the white spot or cap facing the camera', () => {
    const found = detect(table);
    for (const b of table) {
      expect(`${b.want} -> ${nameAt(found, b)}`).toBe(`${b.want} -> ${b.want}`);
    }
  });

  it('calls nothing the cue ball when the cue ball is not on the table', () => {
    const found = detect(table);
    expect(found.filter((f) => f.ballType === 'cue')).toHaveLength(0);
  });

  it('still finds the cue ball when it is there', () => {
    const withCue = [...table, { want: 'cue', u: 0.7, v: 0.3, rgb: WHITE }];
    const found = detect(withCue);
    for (const b of withCue) {
      expect(`${b.want} -> ${nameAt(found, b)}`).toBe(`${b.want} -> ${b.want}`);
    }
  });

  it('finds a green ball on blue-green cloth, where it is nearly the colour of a shadow', () => {
    // Colours measured from a real photo the app missed the 6 in
    const cloth: Rgb = [61, 142, 143];
    const balls: SceneBall[] = [
      { u: 0.3, v: 0.4, rgb: [240, 238, 228] },
      { u: 0.62, v: 0.55, rgb: [52, 120, 95] },
    ];
    const pixels = renderTableScene(pose, W, H, balls, { cloth, pockets: true });
    const found = detectBallsInCameraFrame(pixels, W, H, pose);
    expect(found).toHaveLength(2);
    expect(nameAt(found, balls[1])).toMatch(/^(6|14)$/);
  });

  it('never reports more balls than a set holds', () => {
    // 18 things on the cloth (two of them stray chalk-coloured discs): 16 names at most, no repeats
    const colours: Rgb[] = [
      [240, 198, 30], [26, 52, 140], [214, 36, 40], [58, 34, 96], [240, 118, 28], [22, 70, 52],
      [128, 30, 44],
    ];
    const many: SceneBall[] = [{ u: 0.5, v: 0.5, rgb: WHITE }, { u: 0.5, v: 0.3, rgb: [14, 16, 18] }];
    colours.forEach((rgb, i) => {
      many.push({ u: 0.1 + i * 0.12, v: 0.15, rgb });
      many.push({ u: 0.1 + i * 0.12, v: 0.8, rgb, capRgb: WHITE });
    });
    many.push({ u: 0.3, v: 0.48, rgb: [60, 110, 200] }, { u: 0.75, v: 0.5, rgb: [60, 110, 200] });
    const found = detect(many);
    expect(found.length).toBeLessThanOrEqual(16);
    const names = found.map((f) => f.ballType);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('AR: placing balls for a drill', () => {
  const W = 800;
  const H = 500;
  const size: TableSizeId = '7ft';
  const pose = createOrbitTablePose(size, W, H, {
    azimuthDeg: 10,
    elevationDeg: 36,
    distanceM: 2.9,
  });
  const spec = TABLE_SIZES[size];
  const onTable: SceneBall[] = [
    { u: 0.25, v: 0.6, rgb: [238, 234, 220] },
    { u: 0.55, v: 0.4, rgb: [206, 36, 40] },
    // 10 cm short of where the drill wants it
    { u: 0.75 - 0.1 / spec.bedWidthM, v: 0.3, rgb: [240, 196, 28] },
  ];
  const targets: PlacedBall[] = [
    { id: 'a', ballType: 'cue', u: 0.25, v: 0.6 },
    { id: 'b', ballType: '3', u: 0.55, v: 0.4 },
    { id: 'c', ballType: '1', u: 0.75, v: 0.3 },
    { id: 'd', ballType: '8', u: 0.4, v: 0.8 }, // nothing placed yet
  ];
  const pixels = renderTableScene(pose, W, H, onTable);

  it('locks balls that are on their spots, measures one on its way, and reports the empty spot', () => {
    const memory = new Map<string, BallSpotTrackMemory>();
    let result = verifyTargetsByDetection(pixels, W, H, pose, targets, { previousMemory: memory });
    for (const b of result.balls) memory.set(b.ballId, b.nextMemory);
    expect(result.lockedCount).toBe(0); // one frame is never enough: no flicker locks

    result = verifyTargetsByDetection(pixels, W, H, pose, targets, { previousMemory: memory });
    const by = new Map(result.balls.map((b) => [b.ballId, b]));
    expect(by.get('a')!.status).toBe('locked');
    expect(by.get('a')!.justLocked).toBe(true);
    expect(by.get('b')!.status).toBe('locked');

    const homing = by.get('c')!;
    expect(homing.status).toBe('close');
    expect(homing.errorMm!).toBeGreaterThan(80);
    expect(homing.errorMm!).toBeLessThan(120);
    expect(homing.nudgeText).toMatch(/"/); // distance in inches for the on-screen hint

    expect(by.get('d')!.status).toBe('missing');
    expect(result.lockedCount).toBe(2);
    expect(result.allLocked).toBe(false);
  });

  it('keeps a locked ball locked while a hand briefly covers it', () => {
    const memory = new Map<string, BallSpotTrackMemory>();
    for (let i = 0; i < 2; i++) {
      const r = verifyTargetsByDetection(pixels, W, H, pose, targets, { previousMemory: memory });
      for (const b of r.balls) memory.set(b.ballId, b.nextMemory);
    }
    const hidden = verifyTargetsByDetection(pixels, W, H, pose, targets, {
      previousMemory: memory,
      detections: [],
    });
    expect(hidden.balls.find((b) => b.ballId === 'a')!.status).toBe('locked');
  });

  it('notices when the saved layout is the other way round on the real table', () => {
    const real = onTable.map((b) => ({ u: b.u, v: b.v }));
    const turned = real.map((b) => ({ u: 1 - b.u, v: 1 - b.v }));
    expect(layoutFitsBetterHalfTurned(turned, real, pose)).toBe(true);
    expect(layoutFitsBetterHalfTurned(real, real, pose)).toBe(false);
  });
});

describe('AR: squared-up photo and exposure', () => {
  const W = 800;
  const H = 500;
  const size: TableSizeId = '7ft';
  const pose = createOrbitTablePose(size, W, H, {
    azimuthDeg: 10,
    elevationDeg: 30,
    distanceM: 2.9,
  });
  const red: SceneBall = { u: 0.5, v: 0.5, rgb: [206, 36, 40] };

  it('turns the smeared ball in the flattened photo back into a round ball', () => {
    const pixels = renderTableScene(pose, W, H, [red]);
    const ww = 800;
    const wh = 400;
    const quad = tableQuadAtHeight(pose, pose.ballRadiusM)!;
    const warped = warpPixelsPerspective(pixels, W, H, quad, ww, wh)!;
    const redCount = (img: Uint8ClampedArray) => {
      let n = 0;
      for (let i = 0; i < img.length; i += 4) if (img[i] > 140 && img[i + 1] < 90) n++;
      return n;
    };
    const rPx = (pose.ballRadiusM / pose.bedWidthM) * ww;
    const discArea = Math.PI * rPx * rPx;

    const before = redCount(warped);
    expect(before).toBeGreaterThan(discArea * 1.5); // flattening stretches the ball

    squareUpWarpedPhoto(pixels, W, H, pose, warped, ww, wh, [red]);
    const after = redCount(warped);
    expect(after).toBeGreaterThan(discArea * 0.6);
    expect(after).toBeLessThan(discArea * 1.25);
    // The ball is still exactly where it sits on the table.
    const c = (Math.round(0.5 * wh) * ww + Math.round(0.5 * ww)) * 4;
    expect(warped[c]).toBeGreaterThan(140);
    expect(warped[c + 1]).toBeLessThan(90);
  });

  it('measures how brightly the cloth is exposed', () => {
    const normal = measureClothExposure(renderTableScene(pose, W, H, []), W, H, pose)!;
    expect(normal.median).toBeGreaterThan(0.4);
    expect(normal.median).toBeLessThan(0.55);
    expect(normal.clipped).toBe(0);

    const blown = measureClothExposure(renderTableScene(pose, W, H, [], { gain: 2.2 }), W, H, pose)!;
    expect(blown.median).toBeGreaterThan(0.95);
    expect(blown.clipped).toBeGreaterThan(0.9);
  });

  it('measures how much of the balls is blown out, whatever the cloth is doing', () => {
    const balls: SceneBall[] = [
      { u: 0.3, v: 0.4, rgb: [244, 242, 236] },
      { u: 0.62, v: 0.55, rgb: [240, 200, 30] },
      red,
    ];
    expect(measureBallHighlights(renderTableScene(pose, W, H, balls), W, H, pose, [])).toBeNull();

    // A good exposure: only the lamp's glint on each ball touches the ceiling
    const fine = measureBallHighlights(renderTableScene(pose, W, H, balls), W, H, pose, balls)!;
    expect(fine).toBeLessThan(0.2);

    // A lamp over a table in a dark room: the cloth is still in range while the balls burn out
    const pixels = renderTableScene(pose, W, H, balls, { gain: 1.45 });
    expect(measureClothExposure(pixels, W, H, pose)!.clipped).toBeLessThan(0.06);
    expect(measureBallHighlights(pixels, W, H, pose, balls)!).toBeGreaterThan(0.3);
  });
});

describe('AR camera helpers', () => {
  it('keeps the camera upright when the phone and video rotate at different times', () => {
    const wide = 1029 / 726;
    const tall = 602 / 853;
    expect(cameraViewAspect(wide, 360, 604)).toBeCloseTo(1 / wide);
    expect(cameraViewAspect(tall, 700, 312)).toBeCloseTo(1 / tall);
    expect(cameraViewAspect(tall, 360, 604)).toBe(tall);
    expect(cameraViewAspect(wide, 700, 312)).toBe(wide);

    const aspect = cameraViewAspect(tall, 700, 312);
    const crop = coverSourceRect(602, 853, 480 * aspect, 480);
    expect(crop.sw).toBeCloseTo(602);
    expect(crop.sh + 2 * crop.sy).toBeCloseTo(853);
    expect(crop.sw / crop.sh).toBeCloseTo(aspect);
  });

  it('can release a stuck camera crop without forcing its height or requiring native modes', async () => {
    const requests: MediaTrackConstraints[] = [];
    const track = {
      applyConstraints: async (constraints: MediaTrackConstraints) => {
        requests.push(constraints);
        throw new Error('No native mode');
      },
    } as unknown as MediaStreamTrack;
    await requestNativeCameraFrame(track);
    expect(requests).toEqual([{ width: { ideal: 1920 }, resizeMode: { exact: 'none' } }]);
  });

  it('keeps resolution requests on the same sensor axes when phone settings rotate', async () => {
    let size = { width: 1080, height: 1920 };
    const requests: MediaTrackConstraints[] = [];
    const track = {
      getSettings: () => size,
      applyConstraints: async (c: MediaTrackConstraints) => { requests.push(c); },
    } as unknown as MediaStreamTrack;
    await requestCameraResolution(track, 3840, 2160);
    size = { width: 3840, height: 2160 };
    await requestCameraResolution(track, 1920, 1080);
    expect(requests).toMatchObject([
      { width: { ideal: 3840 }, height: { ideal: 2160 }, resizeMode: { ideal: 'none' } },
      { width: { ideal: 1920 }, height: { ideal: 1080 }, resizeMode: { ideal: 'none' } },
    ]);
  });

  it('keeps ultra-wide zoom and white balance together, separate from video resolution', async () => {
    let constraints: MediaTrackConstraints = { width: { ideal: 1920 } };
    const track = {
      getCapabilities: () => ({
        zoom: { min: 0.6, max: 5, step: 0.1 },
        whiteBalanceMode: ['manual', 'continuous'],
        colorTemperature: { min: 2500, max: 8000, step: 100 },
      }),
      getConstraints: () => constraints,
      applyConstraints: async (next: MediaTrackConstraints) => { constraints = next; },
    } as unknown as MediaStreamTrack;
    const { capabilities } = readCameraCapabilities(track);
    expect(cameraStep(capabilities.zoom!, 0.32)).toBe(0.6);
    expect(capabilities.temperature?.step).toBe(100);
    await applyCameraSetting(track, 'zoom', 0.6);
    await applyCameraSetting(track, 'temperature', 4500);
    expect(constraints).toEqual({ advanced: [{ zoom: 0.6, whiteBalanceMode: 'manual', colorTemperature: 4500 }] });
    await applyCameraSetting(track, 'temperature', null);
    expect(constraints).toEqual({ advanced: [{ zoom: 0.6, whiteBalanceMode: 'continuous' }] });
  });

  it('crops the video to fill the screen and zooms about the centre', () => {
    // 1920x1080 video in a tall phone view: full height, centre strip.
    const tall = coverSourceRect(1920, 1080, 400, 800);
    expect(tall.sh).toBeCloseTo(1080);
    expect(tall.sw).toBeCloseTo(540);
    expect(tall.sx).toBeCloseTo(690);
    expect(tall.sy).toBeCloseTo(0);

    const zoomed = coverSourceRect(1920, 1080, 400, 800, 2);
    expect(zoomed.sw).toBeCloseTo(270);
    expect(zoomed.sh).toBeCloseTo(540);
    expect(zoomed.sx + zoomed.sw / 2).toBeCloseTo(960);
    expect(zoomed.sy + zoomed.sh / 2).toBeCloseTo(540);

    // Zoom below 1 is ignored rather than showing black bars.
    expect(coverSourceRect(1920, 1080, 400, 800, 0.5)).toEqual(tall);
  });

  it('keeps each corner on the same pocket when the detector relabels the quad', () => {
    const prev: QuadCorners = [
      { x: 100, y: 100 },
      { x: 500, y: 110 },
      { x: 560, y: 300 },
      { x: 60, y: 290 },
    ];
    const jitter = (p: ImagePoint): ImagePoint => ({ x: p.x + 3, y: p.y - 2 });
    const halfTurn: QuadCorners = [jitter(prev[2]), jitter(prev[3]), jitter(prev[0]), jitter(prev[1])];
    const aligned = alignCornerLabels(prev, halfTurn);
    for (let i = 0; i < 4; i++) {
      expect(Math.hypot(aligned[i].x - prev[i].x, aligned[i].y - prev[i].y)).toBeLessThan(5);
    }

    // A quarter turn is only undone when asked: by default long rails must stay long.
    const quarter: QuadCorners = [prev[1], prev[2], prev[3], prev[0]];
    expect(alignCornerLabels(prev, quarter, true)).toEqual(prev);
    expect(alignCornerLabels(prev, quarter)).not.toEqual(prev);
  });

  it('snaps a dragged corner to the detected pocket corner only when it is close', () => {
    const detected: QuadCorners = [
      { x: 100, y: 100 },
      { x: 500, y: 110 },
      { x: 560, y: 300 },
      { x: 60, y: 290 },
    ];
    const near = snapCornerToDetected({ x: 512, y: 96 }, detected, 40);
    expect(near.snapped).toBe(true);
    expect(near.point).toEqual({ x: 500, y: 110 });

    const far = snapCornerToDetected({ x: 300, y: 200 }, detected, 40);
    expect(far.snapped).toBe(false);
    expect(far.point).toEqual({ x: 300, y: 200 });

    expect(snapCornerToDetected({ x: 1, y: 2 }, null, 40).snapped).toBe(false);
    expect(scaleQuad(detected, 2)[2]).toEqual({ x: 1120, y: 600 });
  });
});

describe('cue elevation, masse and fine shot speed', () => {
  const lone = [{ id: 'cue', ballType: 'cue' as const, u: 0.15, v: 0.5 }];
  const shoot = (tipX: number, elevationDeg: number | undefined, speedFine?: number) =>
    simulateShot({
      balls: lone,
      aimTargetFelt: { u: 0.9, v: 0.5 },
      cueTip: { tipX, tipY: 0, speed: 2, speedFine, elevationDeg, enabled: true },
      tableSizeId: '9ft',
      tableBrandId: 'brunswick',
    });
  /** Largest sideways drift (in metres, + = to the shooter's right) before the first cushion. */
  const maxSwerve = (res: ReturnType<typeof shoot>) => {
    const spec = TABLE_SIZES['9ft'];
    const trail = res.trails.find((t) => t.ballId === 'cue')!.points;
    let worst = 0;
    for (const p of trail) {
      if (p.u > 0.93) break;
      const d = (p.v - 0.5) * spec.bedHeightM;
      if (Math.abs(d) > Math.abs(worst)) worst = d;
    }
    return worst;
  };

  it('speed slider values between the 5 detents interpolate smoothly', () => {
    expect(speedFineToMps(2.5)).toBeCloseTo((speedFineToMps(2) + speedFineToMps(3)) / 2, 6);
    let prev = 0;
    for (let s = 1; s <= 5.0001; s += 0.1) {
      const v = speedFineToMps(s);
      expect(v).toBeGreaterThan(prev);
      prev = v;
    }
    expect(speedFineToMps(0)).toBe(speedFineToMps(1));
    expect(speedFineToMps(9)).toBe(speedFineToMps(5));
  });

  it('a level cue with side spin runs nearly straight; an elevated cue curves toward the spin', () => {
    const level = maxSwerve(shoot(0.4, undefined));
    const masseRight = maxSwerve(shoot(0.4, 60));
    const masseLeft = maxSwerve(shoot(-0.4, 60));

    // Default elevation: at most a couple of ball widths of drift over the length of a 9ft table.
    expect(Math.abs(level)).toBeLessThan(0.06);
    expect(masseRight).toBeGreaterThan(0.12); // right english + elevation bends right (+v here)
    expect(masseLeft).toBeLessThan(-0.12);
    expect(Math.abs(masseRight)).toBeGreaterThan(Math.abs(level) * 3);
  });

  it('jacking up the cue costs forward distance, and centre ball never curves', () => {
    const travelled = (res: ReturnType<typeof shoot>) => {
      const pts = res.trails.find((t) => t.ballId === 'cue')!.points;
      let d = 0;
      for (let i = 1; i < pts.length; i++) {
        d += Math.hypot(pts[i].u - pts[i - 1].u, (pts[i].v - pts[i - 1].v) * 0.5);
      }
      return d;
    };
    expect(travelled(shoot(0, 65, 2))).toBeLessThan(travelled(shoot(0, 5, 2)) * 0.75);
    expect(Math.abs(maxSwerve(shoot(0, 65)))).toBeLessThan(0.005);
  });
});

describe('AR vision: a lone 15-ball and identity-aware homing', () => {
  const W = 800;
  const H = 500;
  const size: TableSizeId = '7ft';
  const pose = createOrbitTablePose(size, W, H, { azimuthDeg: 10, elevationDeg: 36, distanceM: 2.9 });
  const spec = TABLE_SIZES[size];
  const WHITE: Rgb = [236, 232, 214];
  const MAROON: Rgb = [128, 30, 44];
  const TV_TAN: Rgb = [176, 122, 66];
  const AXES: Array<[number, number, number]> = [
    [1, 0, 0], // band across the top
    [0, 1, 0], // a cap roughly at the camera
    [0.17, 0.78, 0.6], // a cap straight at the camera
    [0.3, 0.2, 1], // a cap straight up
    [1, 0.9, 0.5], // in between
  ];
  const nearest = (found: ReturnType<typeof detectBallsInCameraFrame>, u: number, v: number) => {
    let best: (typeof found)[number] | null = null;
    let bestD = spec.ballDiameterM;
    for (const f of found) {
      const d = Math.hypot((f.u - u) * spec.bedWidthM, (f.v - v) * spec.bedHeightM);
      if (d < bestD) {
        bestD = d;
        best = f;
      }
    }
    return best;
  };

  it('names a 15 sitting alone on the cloth as the 15 (never the cue ball or the 8), any way up, any light', () => {
    for (const band of [MAROON, TV_TAN]) {
      for (const axis of AXES) {
        for (const gain of [0.6, 1, 1.2]) {
          const pixels = renderTableScene(pose, W, H, [{ u: 0.62, v: 0.4, rgb: band, capRgb: WHITE, axis }], { gain });
          const found = detectBallsInCameraFrame(pixels, W, H, pose);
          const f = nearest(found, 0.62, 0.4);
          const tag = `band ${band.join('/')} axis ${axis.join(',')} gain ${gain}`;
          expect(f, tag).not.toBeNull();
          expect(`${tag}: ${f!.ballType}`).toBe(`${tag}: 15`);
          // Full identity costs come with every detection
          expect(f!.typeCosts?.['15']).toBe(0);
          expect(f!.typeCosts!.cue!, tag).toBeGreaterThan(55);
          expect(f!.typeCosts!['8']!, tag).toBeGreaterThan(55);
          expect(f!.isStripeLikelihood!, tag).toBeGreaterThan(0.5);
        }
      }
    }
  });

  it('homes the real 15 onto the 15 spot from across the table, with distance and direction', () => {
    const pixels = renderTableScene(pose, W, H, [
      { u: 0.2, v: 0.72, rgb: MAROON, capRgb: WHITE, axis: [1, 0.9, 0.5] },
    ]);
    const targets: PlacedBall[] = [{ id: 't15', ballType: '15', u: 0.8, v: 0.3 }];
    const res = verifyTargetsByDetection(pixels, W, H, pose, targets);
    const b = res.balls[0];
    // About 1.3 m away: far beyond the plain proximity range, tracked by identity
    expect(b.errorMm!).toBeGreaterThan(1000);
    expect(b.status).toBe('close');
    expect(b.detectedFelt).not.toBeNull();
    expect(b.nudgeText).toMatch(/^15 [←→↑↓↖↗↘↙] \d+\.\d"$/);
    expect(res.lockedCount).toBe(0);

    // A plain {u, v} detection that far away is not linked to the spot (legacy behaviour)
    const legacy = verifyTargetsByDetection(pixels, W, H, pose, targets, {
      detections: [{ u: 0.2, v: 0.72 }],
    });
    expect(legacy.balls[0].status).toBe('missing');

    // The 15 rolled onto its spot locks (two steady frames)
    const onSpot = renderTableScene(pose, W, H, [
      { u: 0.8, v: 0.3, rgb: MAROON, capRgb: WHITE, axis: [1, 0.9, 0.5] },
    ]);
    const memory = new Map<string, BallSpotTrackMemory>();
    let r = verifyTargetsByDetection(onSpot, W, H, pose, targets, { previousMemory: memory });
    for (const x of r.balls) memory.set(x.ballId, x.nextMemory);
    r = verifyTargetsByDetection(onSpot, W, H, pose, targets, { previousMemory: memory });
    expect(r.balls[0].status).toBe('locked');
    expect(r.balls[0].justLocked).toBe(true);
    expect(r.lockedCount).toBe(1);
  });

  it('prefers the real 15 across the table over a different ball sitting nearer the spot', () => {
    const pixels = renderTableScene(pose, W, H, [
      { u: 0.2, v: 0.72, rgb: MAROON, capRgb: WHITE, axis: [0.3, 0.2, 1] },
      // A yellow 1 about 15 cm from the 15's spot
      { u: 0.8 - 0.15 / spec.bedWidthM, v: 0.3, rgb: [240, 198, 30] },
    ]);
    const res = verifyTargetsByDetection(pixels, W, H, pose, [
      { id: 't15', ballType: '15', u: 0.8, v: 0.3 },
    ]);
    const b = res.balls[0];
    expect(b.status).toBe('close');
    expect(b.detectedFelt!.u).toBeLessThan(0.4);
  });

  it('flags the wrong ball on the 15 spot and never counts it as locked', () => {
    const targets: PlacedBall[] = [{ id: 't15', ballType: '15', u: 0.6, v: 0.45 }];
    for (const [wrong, label] of [
      [{ u: 0.6, v: 0.45, rgb: [22, 22, 24] as Rgb }, '8'],
      [{ u: 0.6, v: 0.45, rgb: [240, 238, 228] as Rgb }, 'Cue'],
    ] as const) {
      const pixels = renderTableScene(pose, W, H, [wrong]);
      const memory = new Map<string, BallSpotTrackMemory>();
      for (let frame = 0; frame < 3; frame++) {
        const res = verifyTargetsByDetection(pixels, W, H, pose, targets, {
          previousMemory: memory,
        });
        for (const x of res.balls) memory.set(x.ballId, x.nextMemory);
        const b = res.balls[0];
        expect(b.status).toBe('wrong-ball');
        expect(b.justLocked).toBe(false);
        expect(b.colorWarning).toBe(`Found ${label} · place 15 here`);
        expect(res.lockedCount).toBe(0);
        expect(res.allLocked).toBe(false);
      }
    }
  });

  it('matches a quick solid to any low ball but rejects a stripe on that spot', () => {
    const pixels = new Uint8ClampedArray(W * H * 4);
    const targets: PlacedBall[] = [{ id: 'low', ballType: '1', groupOnly: true, u: 0.5, v: 0.5 }];
    const check = (ballType: '7' | '15') =>
      verifyTargetsByDetection(pixels, W, H, pose, targets, {
        detections: [{ u: 0.5, v: 0.5, ballType }], requiredLockFrames: 1,
      }).balls[0].status;
    expect(check('7')).toBe('locked');
    expect(check('15')).toBe('wrong-ball');
  });

  it('keeps touching balls separate and never counts two hits from one camera frame', () => {
    const left = { u: 0.3, v: 0.4, ballType: '2' as const, isStripeLikelihood: 0.38 };
    const right = { u: left.u + spec.ballDiameterM / spec.bedWidthM, v: 0.4, ballType: '8' as const };
    const first = trackCameraBalls([], [left, right], pose);
    expect(first.map(b => b.hits)).toEqual([1, 1]);
    expect(trackCameraBalls(first, [], pose)).toHaveLength(0);
    const second = trackCameraBalls(first, [right, left], pose);
    expect(second.map(b => b.hits)).toEqual([2, 2]);
    expect(second[0].u).toBeCloseTo(right.u);
    expect(second[1].u).toBeCloseTo(left.u);
    expect(second[1].isStripeLikelihood).toBe(0.38);
  });

  it('guides any real stripe across the table and accepts a close 2/10 read at the cushion', () => {
    const target: PlacedBall = { id: 'high', ballType: '9', groupOnly: true, u: 0.2, v: 0.96 };
    const pixels = new Uint8ClampedArray(W * H * 4);
    const memory = new Map<string, BallSpotTrackMemory>();
    const frame = (detections: Parameters<typeof trackCameraBalls>[1]) => {
      const result = verifyTargetsByDetection(pixels, W, H, pose, [target], { detections, previousMemory: memory });
      memory.set(target.id, result.balls[0].nextMemory);
      return result.balls[0];
    };
    const stripe = { u: 0.7, v: target.v, ballType: '10' as const };
    const neighbour = { u: target.u + spec.ballDiameterM / spec.bedWidthM, v: target.v, ballType: '8' as const };
    expect(frame([neighbour]).status).toBe('missing');
    expect(frame([neighbour, stripe]).detectedType).toBe('10');

    // The same blue ball at the rail reads 2 with the 10 only seven points behind at live size.
    const blue = { u: target.u, v: target.v, ballType: '2' as const, isStripeLikelihood: 0.4, typeCosts: { '2': 0, '10': 7 } };
    expect(frame([blue]).status).toBe('close');
    expect(frame([blue]).justLocked).toBe(true);
    const solid = { ...blue, isStripeLikelihood: 0, typeCosts: { '2': 0, '10': 34 } };
    expect(frame([solid]).status).toBe('locked');
    expect(frame([solid]).status).toBe('wrong-ball');
    expect(frame([{ ...blue, ballType: 'cue' }]).status).toBe('wrong-ball');
  });

  it('keeps a user-confirmed identity only while that ball stays on the spot', () => {
    const target: PlacedBall = { id: 'blue', ballType: '10', u: 0.3, v: 0.7 };
    const seen = { u: target.u, v: target.v, ballType: '6' as const };
    const pixels = new Uint8ClampedArray(W * H * 4);
    const memory = new Map<string, BallSpotTrackMemory>();
    const frame = (detections: typeof seen[]) => {
      const result = verifyTargetsByDetection(pixels, W, H, pose, [target], { detections, previousMemory: memory });
      memory.set(target.id, result.balls[0].nextMemory);
      return result.balls[0];
    };
    const rejected = frame([seen]);
    expect(rejected.status).toBe('wrong-ball');
    memory.set(target.id, { ...rejected.nextMemory, confirmedByUser: true });
    expect(frame([seen]).justLocked).toBe(true);
    expect(frame([seen]).status).toBe('locked');
    expect(frame([]).nextMemory.confirmedByUser).toBeFalsy();
    expect(frame([seen]).status).toBe('wrong-ball');
    memory.set(target.id, { ...rejected.nextMemory, confirmedByUser: true });
    expect(frame([{ ...seen, u: 0.5 }]).justLocked).toBe(false);
  });

  it('accepts a 39 mm offset in relaxed mode and keeps guiding in league mode', () => {
    const targets: PlacedBall[] = [{ id: 'c', ballType: 'cue', u: 0.5, v: 0.5 }];
    const pixels = new Uint8ClampedArray(W * H * 4);
    const check = (toleranceId: 'easy' | 'league') =>
      verifyTargetsByDetection(pixels, W, H, pose, targets, {
        detections: [{ u: 0.5 + 0.039 / pose.bedWidthM, v: 0.5, ballType: 'cue' }],
        toleranceId,
        requiredLockFrames: 1,
      }).balls[0].status;
    expect(check('easy')).toBe('locked');
    expect(check('league')).toBe('close');
  });

  it('treats a same-colour ball as a soft match and plain {u, v} detections as compatible', () => {
    const targets: PlacedBall[] = [{ id: 't15', ballType: '15', u: 0.6, v: 0.45 }];
    // Detector unsure between 7 and 15 (glancing angle): close enough to count
    const soft = verifyTargetsByDetection(new Uint8ClampedArray(W * H * 4), W, H, pose, targets, {
      detections: [{ u: 0.6, v: 0.45, ballType: '7', typeCosts: { '7': 0, '15': 22, '8': 90 } }],
      requiredLockFrames: 1,
    });
    expect(soft.balls[0].status).toBe('locked');
    // ...but a ball whose costs say "clearly not a 15" is the wrong ball
    const hard = verifyTargetsByDetection(new Uint8ClampedArray(W * H * 4), W, H, pose, targets, {
      detections: [{ u: 0.6, v: 0.45, ballType: '1', typeCosts: { '1': 0, '15': 70 } }],
      requiredLockFrames: 1,
    });
    expect(hard.balls[0].status).toBe('wrong-ball');
    expect(hard.balls[0].colorWarning).toBe('Found 1 · place 15 here');
    // Legacy position-only detections behave exactly as before
    const legacy = verifyTargetsByDetection(new Uint8ClampedArray(W * H * 4), W, H, pose, targets, {
      detections: [{ u: 0.6, v: 0.45 }],
      requiredLockFrames: 1,
    });
    expect(legacy.balls[0].status).toBe('locked');
  });
});

describe('AR vision: pictures whose balls are not regulation size', () => {
  const W = 960;
  const H = 540;
  const size: TableSizeId = '7ft';
  const pose = createOrbitTablePose(size, W, H, {
    azimuthDeg: 16,
    elevationDeg: 30,
    distanceM: 2.9,
  });
  const spec = TABLE_SIZES[size];

  const balls: Array<SceneBall & { name: string }> = [
    { name: 'cue', u: 0.24, v: 0.62, rgb: [238, 234, 220] },
    { name: '8', u: 0.52, v: 0.44, rgb: [22, 22, 24] },
    { name: 'yellow', u: 0.71, v: 0.3, rgb: [240, 196, 28] },
    { name: 'red', u: 0.8, v: 0.72, rgb: [206, 36, 40] },
    { name: 'blue', u: 0.4, v: 0.2, rgb: [36, 70, 190] },
    { name: 'orange', u: 0.14, v: 0.24, rgb: [236, 118, 26] },
    { name: 'purple', u: 0.6, v: 0.78, rgb: [104, 48, 150] },
  ];

  function typeNear(found: ReturnType<typeof detectBallsInCameraFrame>, b: SceneBall, reachM: number) {
    let best: { d: number; type: string | null } = { d: reachM, type: null };
    for (const f of found) {
      const d = Math.hypot((f.u - b.u) * spec.bedWidthM, (f.v - b.v) * spec.bedHeightM);
      if (d < best.d) best = { d, type: f.ballType };
    }
    return best.type;
  }

  it('finds each ball once when a game screenshot draws them far bigger than real balls', () => {
    // The same table with balls 1.7x too big, as pool games and diagrams draw them. Sized as
    // regulation balls every one of them used to come back as two or three.
    const drawn = { ...pose, ballRadiusM: pose.ballRadiusM * 1.7 };
    const pixels = renderTableScene(drawn, W, H, balls);
    const debug: { ballScale?: number } = {};
    const found = detectBallsInCameraFrame(pixels, W, H, pose, 0.52, debug);

    expect(debug.ballScale).toBeGreaterThan(1.4);
    expect(debug.ballScale).toBeLessThan(2);
    expect(found.length).toBe(balls.length);
    for (const b of balls) {
      expect(typeNear(found, b, spec.ballDiameterM * 1.5), b.name).not.toBeNull();
    }
    expect(typeNear(found, balls[0], spec.ballDiameterM * 1.5)).toBe('cue');
    expect(typeNear(found, balls[1], spec.ballDiameterM * 1.5)).toBe('8');
  });

  it('leaves real, regulation-size balls measured exactly as before', () => {
    const pixels = renderTableScene(pose, W, H, balls);
    const debug: { ballScale?: number } = {};
    const found = detectBallsInCameraFrame(pixels, W, H, pose, 0.52, debug);
    expect(debug.ballScale).toBe(1);
    expect(found.length).toBe(balls.length);
  });

  it('names two balls of one colour as a solid and its stripe, not as two different colours', () => {
    // Too small in the picture to show which red has the white caps: still a 3 and an 11,
    // never a red and "the nearest other colour".
    const set: SceneBall[] = [
      balls[0],
      balls[2],
      balls[4],
      balls[5],
      { u: 0.8, v: 0.72, rgb: [206, 36, 40] },
      { u: 0.3, v: 0.3, rgb: [206, 36, 40] },
    ];
    const found = detectBallsInCameraFrame(renderTableScene(pose, W, H, set), W, H, pose);
    expect(found.length).toBe(set.length);
    const reds = [typeNear(found, set[4], spec.ballDiameterM), typeNear(found, set[5], spec.ballDiameterM)];
    expect(reds.sort()).toEqual(['11', '3']);
  });

  it('knows an 8-ball whose number circle and gloss hide most of its black', () => {
    // Game graphics: a black ball that mirrors the cloth (so it is dark cloth colour, like a
    // shadow), a white number circle half the ball wide and a grey sheen over its top left.
    const mirror: Rgb = [CLOTH[0] * 0.36, CLOTH[1] * 0.36, CLOTH[2] * 0.36];
    const eight: SceneBall = { u: 0.52, v: 0.44, rgb: mirror };
    const set: SceneBall[] = [balls[0], eight, balls[2], balls[3], balls[4], balls[5]];
    const drawn = { ...pose, ballRadiusM: pose.ballRadiusM * 1.7 };
    const pixels = renderTableScene(drawn, W, H, set);
    const c = projectTable3D(drawn, eight.u, eight.v, drawn.ballRadiusM);
    const r = (drawn.K.fx * drawn.ballRadiusM) / c.zCam;
    for (let y = Math.floor(c.y - r); y <= Math.ceil(c.y + r); y++) {
      for (let x = Math.floor(c.x - r); x <= Math.ceil(c.x + r); x++) {
        const d = Math.hypot(x - c.x, y - c.y);
        if (d > r * 0.92) continue;
        const onPlate = d <= r * 0.5;
        const onSheen = Math.hypot(x - (c.x - r * 0.4), y - (c.y - r * 0.4)) <= r * 0.45;
        if (!onPlate && !onSheen) continue;
        const i = (y * W + x) * 4;
        pixels[i] = onPlate ? 232 : 118;
        pixels[i + 1] = onPlate ? 232 : 122;
        pixels[i + 2] = onPlate ? 236 : 130;
      }
    }
    const found = detectBallsInCameraFrame(pixels, W, H, pose);
    expect(found.length).toBe(set.length);
    expect(typeNear(found, eight, spec.ballDiameterM * 1.5)).toBe('8');
    expect(typeNear(found, balls[0], spec.ballDiameterM * 1.5)).toBe('cue');
  });

  it('ignores pool cue sticks lying across the table instead of turning them into fake balls', () => {
    const pixels = renderTableScene(pose, W, H, balls);
    // Draw a realistic tapered cue stick (bright maple shaft + dark ebony butt) across open cloth
    const p0 = projectTable3D(pose, 0.54, 0.12, 0);
    const p1 = projectTable3D(pose, 0.96, 0.18, 0);
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const len = Math.hypot(dx, dy);
    const ux = dx / len;
    const uy = dy / len;
    const nx = -uy;
    const ny = ux;
    for (let s = 0; s <= len; s += 0.5) {
      const t = s / len;
      const halfW = 1.8 + t * 3.8; // tapers from slim tip to thick butt
      const rgb: Rgb = t < 0.65 ? [232, 212, 168] : [36, 22, 18];
      for (let off = -halfW; off <= halfW; off += 0.5) {
        const x = Math.round(p0.x + ux * s + nx * off);
        const y = Math.round(p0.y + uy * s + ny * off);
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        const i = (y * W + x) * 4;
        pixels[i] = rgb[0];
        pixels[i + 1] = rgb[1];
        pixels[i + 2] = rgb[2];
      }
    }
    const found = detectBallsInCameraFrame(pixels, W, H, pose);
    // Exactly the real balls — zero fake balls detected along the cue stick!
    expect(found.length).toBe(balls.length);
  });

  it('distinguishes solid green 6 from stripe green 14 on green cloth', () => {
    const greenCloth: Rgb = [52, 148, 72];
    const greenSet: SceneBall[] = [
      { u: 0.18, v: 0.5, rgb: [242, 240, 232] }, // cue
      { u: 0.34, v: 0.32, rgb: [232, 198, 36] }, // 1 yellow
      { u: 0.48, v: 0.62, rgb: [12, 126, 98], numberDir: [0, 0, 1] }, // 6 solid emerald green
      { u: 0.66, v: 0.42, rgb: [12, 126, 98], capRgb: [242, 240, 232] }, // 14 stripe emerald green
      { u: 0.8, v: 0.7, rgb: [204, 38, 42] }, // 3 red
    ];
    const pixels = renderTableScene(pose, W, H, greenSet, { cloth: greenCloth });
    const found = detectBallsInCameraFrame(pixels, W, H, pose);
    expect(found.length).toBe(greenSet.length);
    expect(typeNear(found, greenSet[2], spec.ballDiameterM * 1.4)).toBe('6');
    expect(typeNear(found, greenSet[3], spec.ballDiameterM * 1.4)).toBe('14');
  });

  it('finds cue ball, TV pink/tan, stripes, and dark green 6-ball under warm 2700K pool lights on teal cloth', () => {
    // Models a real Valley bar box with teal-green cloth under warm tungsten overhead lamps
    // (blue channel suppressed ~35%, so white reads warm cream and TV pink shifts warm!)
    const tealCloth: Rgb = [42, 138, 134];
    const warmLight = (rgb: Rgb): Rgb => [
      Math.min(255, Math.round(rgb[0] * 1.0)),
      Math.min(255, Math.round(rgb[1] * 0.91)),
      Math.min(255, Math.round(rgb[2] * 0.66)),
    ];
    const warmWhite = warmLight([245, 245, 245]);
    const set: SceneBall[] = [
      { u: 0.52, v: 0.74, rgb: warmWhite }, // warm cream cue ball
      { u: 0.31, v: 0.16, rgb: warmLight([235, 118, 152]), capRgb: warmWhite }, // 12 TV pink stripe
      { u: 0.44, v: 0.36, rgb: warmLight([236, 116, 26]), capRgb: warmWhite }, // 13 orange stripe
      { u: 0.53, v: 0.4, rgb: [20, 22, 22], numberDir: [0, 0, 1] }, // 8-ball
      { u: 0.74, v: 0.5, rgb: warmLight([176, 128, 72]) }, // 7 TV tan
      { u: 0.38, v: 0.76, rgb: warmLight([232, 22, 142]) }, // 3 TV crimson solid (as real TV-set photos measure it, in sRGB)
      { u: 0.26, v: 0.76, rgb: warmLight([240, 200, 32]), capRgb: warmWhite }, // 9 yellow stripe
      { u: 0.72, v: 0.68, rgb: [14, 58, 54], numberDir: [0, 0, 1] }, // 6 dark green on teal cloth
    ];
    const pixels = renderTableScene(pose, W, H, set, { cloth: tealCloth });
    const found = detectBallsInCameraFrame(pixels, W, H, pose);
    expect(found.length).toBe(set.length);
    expect(typeNear(found, set[0], spec.ballDiameterM * 1.4)).toBe('cue');
    expect(typeNear(found, set[3], spec.ballDiameterM * 1.4)).toBe('8');
    expect(typeNear(found, set[5], spec.ballDiameterM * 1.4)).toBe('3');
    expect(typeNear(found, set[6], spec.ballDiameterM * 1.4)).toBe('9');
    expect(typeNear(found, set[7], spec.ballDiameterM * 1.4)).toBe('6');
  });

  it('stays accurate across common lighting conditions: warm 2700K (with/without cue), cool 6500K fluorescent, and dim bar light', () => {
    const baseBalls: Array<SceneBall & { expected: string }> = [
      { expected: 'cue', u: 0.2, v: 0.55, rgb: [244, 242, 238] },
      { expected: '1', u: 0.34, v: 0.25, rgb: [240, 200, 30] },
      { expected: '2', u: 0.48, v: 0.72, rgb: [34, 72, 196] },
      { expected: '3', u: 0.62, v: 0.3, rgb: [208, 38, 42] },
      { expected: '6', u: 0.74, v: 0.68, rgb: [18, 134, 78], numberDir: [0, 0, 1] },
      { expected: '8', u: 0.52, v: 0.46, rgb: [22, 22, 24], numberDir: [0, 0, 1] },
      { expected: '9', u: 0.84, v: 0.36, rgb: [240, 200, 30], capRgb: [244, 242, 238] },
    ];
    const conditions: Array<{ name: string; gain: [number, number, number]; dropCue?: boolean }> = [
      { name: 'warm-2700K', gain: [1.0, 0.9, 0.68] },
      { name: 'warm-2700K-no-cue', gain: [1.0, 0.9, 0.68], dropCue: true },
      { name: 'cool-6500K-fluorescent', gain: [0.76, 0.94, 1.0] },
      { name: 'dim-bar-light', gain: [0.58, 0.54, 0.44] },
    ];
    for (const cond of conditions) {
      const tint = (rgb: Rgb): Rgb => [
        Math.min(255, Math.round(rgb[0] * cond.gain[0])),
        Math.min(255, Math.round(rgb[1] * cond.gain[1])),
        Math.min(255, Math.round(rgb[2] * cond.gain[2])),
      ];
      const active = (cond.dropCue ? baseBalls.slice(1) : baseBalls).map((b) => ({
        ...b,
        rgb: tint(b.rgb),
        capRgb: b.capRgb ? tint(b.capRgb) : undefined,
      }));
      const pixels = renderTableScene(pose, W, H, active, { cloth: tint([28, 118, 162]) });
      const found = detectBallsInCameraFrame(pixels, W, H, pose);
      expect(found.length, cond.name).toBe(active.length);
      for (const b of active) {
        expect(typeNear(found, b, spec.ballDiameterM * 1.4), `${cond.name} -> ${b.expected}`).toBe(
          b.expected
        );
      }
    }
  });

  it('separates warm-lit stripes (9, 12 TV pink, 15 TV tan) from solids (1, 4, 7) and rejects pocket/cast shadows at high sensitivity', () => {
    const tealCloth: Rgb = [32, 134, 128];
    const warm = (rgb: Rgb): Rgb => [
      Math.min(255, Math.round(rgb[0] * 1.0)),
      Math.min(255, Math.round(rgb[1] * 0.9)),
      Math.min(255, Math.round(rgb[2] * 0.65)),
    ];
    const cream = warm([245, 244, 240]);
    const set: Array<SceneBall & { expected: string }> = [
      { expected: 'cue', u: 0.52, v: 0.74, rgb: cream },
      { expected: '1', u: 0.16, v: 0.34, rgb: warm([242, 198, 28]), numberDir: [0, 0.65, 0.76] },
      { expected: '9', u: 0.25, v: 0.76, rgb: warm([242, 198, 28]), capRgb: cream, axis: [0.35, 0.75, 0.55] },
      { expected: '4', u: 0.64, v: 0.22, rgb: warm([242, 126, 152]), numberDir: [0, 0.65, 0.76] },
      { expected: '12', u: 0.31, v: 0.16, rgb: warm([242, 126, 152]), capRgb: cream, axis: [0.5, 0.7, 0.5] },
      { expected: '5', u: 0.21, v: pose.ballRadiusM / pose.bedHeightM, rgb: warm([238, 83, 28]) },
      { expected: '7', u: 0.84, v: 0.28, rgb: warm([178, 124, 68]), numberDir: [0, 0.65, 0.76] },
      { expected: '15', u: 0.74, v: 0.52, rgb: warm([178, 124, 68]), capRgb: cream, axis: [0.4, 0.75, 0.5] },
      { expected: '8', u: 0.53, v: 0.4, rgb: [18, 20, 22], numberDir: [0, 0.65, 0.76] },
      { expected: '6', u: 0.72, v: 0.72, rgb: [16, 68, 56], numberDir: [0, 0.65, 0.76] },
    ];
    const pixels = renderTableScene(pose, W, H, set, {
      cloth: tealCloth,
      pockets: true,
      pocketR: 0.085,
      hardLight: true,
    });
    for (const sensitivity of [0.5, 0.85]) {
      const found = detectBallsInCameraFrame(pixels, W, H, pose, sensitivity);
      expect(found.length, `sens=${sensitivity}`).toBe(set.length);
      for (const b of set) {
        expect(
          typeNear(found, b, spec.ballDiameterM * 0.9),
          `sens=${sensitivity} -> ${b.expected}`
        ).toBe(b.expected);
      }
    }
  });
});

describe('AR vision: white balance takes out the lamp, and only the lamp', () => {
  // A lamp under which white keeps 60% of its red in blue
  const gains: [number, number, number] = [1, 1.08, 0.94 / 0.6];

  it('turns lamp-lit white neutral', () => {
    const [r, g, b] = balancePixel(230, 208, 138, gains);
    expect(r).toBe(230);
    expect(b / r).toBeGreaterThan(0.92);
    expect(g / r).toBeGreaterThan(0.92);
  });

  it('leaves alone what the cloth lights: the underside of a white ball, a black ball', () => {
    // With the whole correction these turn blue: a cue ball named the 10, an 8-ball named the 2
    expect(balancePixel(96, 150, 142, gains)).toEqual([96, 150, 142]);
    expect(balancePixel(28, 40, 36, gains)).toEqual([28, 40, 36]);
  });

  it('corrects in proportion to the warmth a pixel shows', () => {
    // Half as warm as the lamp-lit white (blue at 80% of red): half the correction
    const [, , b] = balancePixel(200, 180, 160, gains);
    expect(b).toBeCloseTo(160 * (1 + (gains[2] - 1) / 2), 3);
    // Paint warmer than the white itself (a yellow 1) gets all of it and no more
    expect(balancePixel(240, 190, 20, gains)[2]).toBeCloseTo(20 * gains[2], 3);
  });
});
