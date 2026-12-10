import { describe, expect, it } from 'vitest';
import {
  createOrbitTablePose,
  CUSHION_CLOTH_WIDTH_M,
  projectTable3D,
  RAIL_TOP_HEIGHT_M,
  solveTablePoseAutoOrient,
  solveTablePoseFromCorners,
  tableQuadAtHeight,
  unprojectPixelToHeight,
  type TableCameraPose,
} from './ar-pose';
import { detectBallsInCameraFrame } from './ar-spotter';
import { detectTableCornersAuto, type ImagePoint, type QuadCorners } from './table-scanner';
import {
  alignCornerLabels,
  coverSourceRect,
  scaleQuad,
  snapCornerToDetected,
} from './ar-camera';
import { simulateShot, speedFineToMps } from './billiards-physics';
import { TABLE_SIZES } from './table-spec';
import type { TableSizeId } from '@/types/tangent';

type Rgb = [number, number, number];

interface SceneBall {
  u: number;
  v: number;
  rgb: Rgb;
}

const CLOTH: Rgb = [28, 122, 74];
const CUSHION: Rgb = [24, 108, 66];
const WOOD: Rgb = [112, 68, 34];
const FLOOR: Rgb = [58, 56, 60];
const DECOY_WOOD: Rgb = [176, 104, 44];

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
  opts: { yShift?: number; decoyFromY?: number } = {}
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(W * H * 4);
  const bw = pose.bedWidthM;
  const bh = pose.bedHeightM;
  const R = pose.ballRadiusM;
  const c = CUSHION_CLOTH_WIDTH_M;
  const wood = 0.11;
  const yShift = opts.yShift ?? 0;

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

        if (topInBed && groundInBed) rgb = CLOTH;
        else if (topInCloth) rgb = CUSHION; // cushion top, or its face seen over the near rail
        else if (topInWood) rgb = WOOD;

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
              const shade = 0.82 + 0.18 * Math.sqrt(1 - d2 / (R * R));
              rgb = [b.rgb[0] * shade, b.rgb[1] * shade, b.rgb[2] * shade];
              break;
            }
          }
        }
      }
      const i = (y * W + x) * 4;
      out[i] = rgb[0];
      out[i + 1] = rgb[1];
      out[i + 2] = rgb[2];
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

describe('AR camera helpers', () => {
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
