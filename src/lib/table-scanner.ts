import type {
  BallType,
  ClothColorId,
  DrillStep,
  FeltPoint,
  PlacedBall,
  TableSizeId,
  ZoneAnnotation,
} from '@/types/tangent';
import { TABLE_SIZES } from './table-spec';

export interface ImagePoint {
  x: number;
  y: number;
}

export type QuadCorners = [ImagePoint, ImagePoint, ImagePoint, ImagePoint]; // TL, TR, BR, BL

export interface AutoCornerResult {
  corners: QuadCorners;
  confidence: number; // 0..1
  autoDetected: boolean;
  /** The cloth outline runs off the edge of the photo, so the whole table is not in frame */
  clipped?: boolean;
  /** Cloth colour the winning outline was segmented with */
  clothRgb?: [number, number, number];
  fillRatio?: number;
  /** Outline area as a fraction of the photo */
  areaFrac?: number;
}
export type Matrix3x3 = [
  number, number, number,
  number, number, number,
  number, number, number,
];

export interface DetectedBall {
  id: string;
  ballType: BallType;
  u: number;
  v: number;
  confidence: number;
  meanRgb: [number, number, number];
}

export interface DrillScanGrade {
  verdict: 'perfect' | 'in-zone' | 'close' | 'miss' | 'scratch';
  title: string;
  detail: string;
  distanceInches: number | null;
  distanceBallWidths: number | null;
  objectBallPocketed: boolean;
  cueBallFound: boolean;
  cueFelt: FeltPoint | null;
  targetCenter: FeltPoint | null;
  passed: boolean;
}

export const WARP_WIDTH = 800;
export const WARP_HEIGHT = 400;

// ---------- 3x3 Projective Homography Solver (Gaussian Elimination w/ Partial Pivoting) ----------

function solveLinear8(A: number[][], b: number[]): number[] | null {
  const n = 8;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > maxAbs) {
        maxAbs = v;
        pivotRow = r;
      }
    }
    if (maxAbs < 1e-10) return null;

    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }

    const pivot = M[col][col];
    for (let c = col; c <= n; c++) M[col][c] /= pivot;

    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      if (Math.abs(factor) < 1e-12) continue;
      for (let c = col; c <= n; c++) {
        M[r][c] -= factor * M[col][c];
      }
    }
  }

  return M.map((row) => row[n]);
}

/**
 * Compute exact 3x3 homography mapping 4 source points -> 4 destination points.
 * For image warping, pass src = dstRectCorners and dst = photoQuadCorners to get the inverse map!
 */
export function computeHomography(src: QuadCorners, dst: QuadCorners): Matrix3x3 | null {
  const A: number[][] = [];
  const b: number[] = [];

  for (let i = 0; i < 4; i++) {
    const x = src[i].x;
    const y = src[i].y;
    const u = dst[i].x;
    const v = dst[i].y;

    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }

  const h = solveLinear8(A, b);
  if (!h) return null;
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

export function applyHomography(H: Matrix3x3, pt: ImagePoint): ImagePoint {
  const w = H[6] * pt.x + H[7] * pt.y + H[8];
  const invW = Math.abs(w) > 1e-9 ? 1 / w : 1;
  return {
    x: (H[0] * pt.x + H[1] * pt.y + H[2]) * invW,
    y: (H[3] * pt.x + H[4] * pt.y + H[5]) * invW,
  };
}

/**
 * Inverse-warps a skewed pool table photo into an exact top-down orthographic rectangle
 * using bilinear interpolation (runs directly on RGBA pixel buffers, zero dependencies).
 */
export function warpPixelsPerspective(
  srcPixels: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  photoCorners: QuadCorners,
  dstW: number = WARP_WIDTH,
  dstH: number = WARP_HEIGHT
): Uint8ClampedArray | null {
  const dstRect: QuadCorners = [
    { x: 0, y: 0 },
    { x: dstW - 1, y: 0 },
    { x: dstW - 1, y: dstH - 1 },
    { x: 0, y: dstH - 1 },
  ];

  // Map destination overhead pixel -> source photo pixel
  const Hinv = computeHomography(dstRect, photoCorners);
  if (!Hinv) return null;

  const out = new Uint8ClampedArray(dstW * dstH * 4);
  const h0 = Hinv[0], h1 = Hinv[1], h2 = Hinv[2];
  const h3 = Hinv[3], h4 = Hinv[4], h5 = Hinv[5];
  const h6 = Hinv[6], h7 = Hinv[7], h8 = Hinv[8];

  for (let y = 0; y < dstH; y++) {
    const rowBaseX = h1 * y + h2;
    const rowBaseY = h4 * y + h5;
    const rowBaseW = h7 * y + h8;

    for (let x = 0; x < dstW; x++) {
      const w = h6 * x + rowBaseW;
      const sx = (h0 * x + rowBaseX) / w;
      const sy = (h3 * x + rowBaseY) / w;

      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const outIdx = (y * dstW + x) * 4;

      if (x0 < 0 || y0 < 0 || x0 >= srcW - 1 || y0 >= srcH - 1) {
        const cx = Math.max(0, Math.min(srcW - 1, Math.round(sx)));
        const cy = Math.max(0, Math.min(srcH - 1, Math.round(sy)));
        const sIdx = (cy * srcW + cx) * 4;
        out[outIdx] = srcPixels[sIdx];
        out[outIdx + 1] = srcPixels[sIdx + 1];
        out[outIdx + 2] = srcPixels[sIdx + 2];
        out[outIdx + 3] = 255;
        continue;
      }

      const fx = sx - x0;
      const fy = sy - y0;
      const fx1 = 1 - fx;
      const fy1 = 1 - fy;

      const w00 = fx1 * fy1;
      const w10 = fx * fy1;
      const w01 = fx1 * fy;
      const w11 = fx * fy;

      const i00 = (y0 * srcW + x0) * 4;
      const i10 = i00 + 4;
      const i01 = i00 + srcW * 4;
      const i11 = i01 + 4;

      out[outIdx] = Math.round(
        srcPixels[i00] * w00 + srcPixels[i10] * w10 + srcPixels[i01] * w01 + srcPixels[i11] * w11
      );
      out[outIdx + 1] = Math.round(
        srcPixels[i00 + 1] * w00 +
          srcPixels[i10 + 1] * w10 +
          srcPixels[i01 + 1] * w01 +
          srcPixels[i11 + 1] * w11
      );
      out[outIdx + 2] = Math.round(
        srcPixels[i00 + 2] * w00 +
          srcPixels[i10 + 2] * w10 +
          srcPixels[i01 + 2] * w01 +
          srcPixels[i11 + 2] * w11
      );
      out[outIdx + 3] = 255;
    }
  }

  return out;
}

// ---------- Color Helpers (RGB -> HSV & Perceptual Distance) ----------

function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d > 1e-5) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max > 1e-5 ? d / max : 0;
  return [h, s, max];
}

function hueDiff(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[sorted.length >> 1];
}

// ---------- High-Precision Automatic 4-Corner Detector (Hull + Line Intersection) ----------

function cross2D(o: ImagePoint, a: ImagePoint, b: ImagePoint): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

/** Andrew's Monotone Chain 2D Convex Hull in CCW order */
function convexHull(points: readonly ImagePoint[]): ImagePoint[] {
  if (points.length <= 3) return [...points];
  const sorted = [...points].sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
  const lower: ImagePoint[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross2D(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: ImagePoint[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross2D(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

function quadAreaOf(q: QuadCorners): number {
  return (
    0.5 *
    Math.abs(
      q[0].x * q[1].y + q[1].x * q[2].y + q[2].x * q[3].y + q[3].x * q[0].y -
        (q[0].y * q[1].x + q[1].y * q[2].x + q[2].y * q[3].x + q[3].y * q[0].x)
    )
  );
}

/** Find maximum-area inscribed quadrilateral on a convex polygon via coordinate ascent */
function maxAreaQuadOnHull(hull: readonly ImagePoint[]): QuadCorners {
  const n = hull.length;
  if (n <= 4) {
    return [hull[0], hull[1 % n], hull[2 % n], hull[3 % n]];
  }

  let bestIdx: [number, number, number, number] = [
    0,
    Math.floor(n / 4),
    Math.floor(n / 2),
    Math.floor((3 * n) / 4),
  ];
  let bestArea = quadAreaOf([hull[bestIdx[0]], hull[bestIdx[1]], hull[bestIdx[2]], hull[bestIdx[3]]]);

  // Multi-start coordinate ascent over 4 ordered vertices on the hull (exact for convex polygons)
  const starts = Math.min(8, n);
  for (let s = 0; s < starts; s++) {
    const offset = Math.floor((s * n) / starts);
    const idx: [number, number, number, number] = [
      offset % n,
      (offset + Math.floor(n / 4)) % n,
      (offset + Math.floor(n / 2)) % n,
      (offset + Math.floor((3 * n) / 4)) % n,
    ];

    for (let iter = 0; iter < 12; iter++) {
      let improved = false;
      for (let slot = 0; slot < 4; slot++) {
        let localBest = idx[slot];
        let localArea = quadAreaOf([hull[idx[0]], hull[idx[1]], hull[idx[2]], hull[idx[3]]]);
        for (let cand = 0; cand < n; cand++) {
          if (cand === idx[(slot + 1) % 4] || cand === idx[(slot + 2) % 4] || cand === idx[(slot + 3) % 4]) {
            continue;
          }
          const trial: [number, number, number, number] = [...idx];
          trial[slot] = cand;
          const area = quadAreaOf([hull[trial[0]], hull[trial[1]], hull[trial[2]], hull[trial[3]]]);
          if (area > localArea + 1e-3) {
            localArea = area;
            localBest = cand;
          }
        }
        if (localBest !== idx[slot]) {
          idx[slot] = localBest;
          improved = true;
        }
      }
      if (!improved) break;
    }

    const finalArea = quadAreaOf([hull[idx[0]], hull[idx[1]], hull[idx[2]], hull[idx[3]]]);
    if (finalArea > bestArea) {
      bestArea = finalArea;
      bestIdx = [...idx];
    }
  }

  // Keep vertices sorted in cyclic hull order
  const ordered = [...bestIdx].sort((a, b) => a - b);
  return [hull[ordered[0]], hull[ordered[1]], hull[ordered[2]], hull[ordered[3]]];
}

interface Line2D {
  /** Normalized line equation: nx * x + ny * y + d = 0 with nx^2 + ny^2 = 1 */
  nx: number;
  ny: number;
  d: number;
}

function lineFromTwoPoints(a: ImagePoint, b: ImagePoint): Line2D {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  return { nx, ny, d: -(nx * a.x + ny * a.y) };
}

/** 2D Total Least Squares (PCA) straight-line fit with 1 outlier-rejection pass */
function fitLineRobust(pts: readonly ImagePoint[], fallback: Line2D): Line2D {
  const fitOnce = (subset: readonly ImagePoint[]): Line2D | null => {
    if (subset.length < 6) return null;
    let mx = 0, my = 0;
    for (const p of subset) { mx += p.x; my += p.y; }
    mx /= subset.length;
    my /= subset.length;

    let sxx = 0, sxy = 0, syy = 0;
    for (const p of subset) {
      const dx = p.x - mx;
      const dy = p.y - my;
      sxx += dx * dx;
      sxy += dx * dy;
      syy += dy * dy;
    }
    // Smallest eigenvector of 2x2 covariance matrix gives exact unit normal (nx, ny)
    const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    // Principal axis along theta; normal is theta + pi/2
    const nx = -Math.sin(theta);
    const ny = Math.cos(theta);
    return { nx, ny, d: -(nx * mx + ny * my) };
  };

  const first = fitOnce(pts);
  if (!first) return fallback;

  // Reject boundary points perturbed by balls touching a cushion (> 2.2px residual)
  const inliers = pts.filter((p) => Math.abs(first.nx * p.x + first.ny * p.y + first.d) <= 2.2);
  return fitOnce(inliers) ?? first;
}

function intersectLines(l1: Line2D, l2: Line2D): ImagePoint | null {
  const det = l1.nx * l2.ny - l1.ny * l2.nx;
  if (Math.abs(det) < 1e-5) return null;
  return {
    x: (l1.ny * l2.d - l2.ny * l1.d) / det,
    y: (l2.nx * l1.d - l1.nx * l2.d) / det,
  };
}

/** Order 4 arbitrary corners consistently as [TL, TR, BR, BL] (clockwise in Y-down image coords) */
function orderQuadClockwise(pts: QuadCorners): QuadCorners {
  const cx = (pts[0].x + pts[1].x + pts[2].x + pts[3].x) / 4;
  const cy = (pts[0].y + pts[1].y + pts[2].y + pts[3].y) / 4;

  // Sort clockwise in Y-down coordinates (increasing atan2)
  const sorted = [...pts].sort(
    (a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx)
  );

  // Rotate so top-left corner (smallest x + y) is index 0
  let tlIdx = 0;
  let minSum = Infinity;
  for (let i = 0; i < 4; i++) {
    const s = sorted[i].x + sorted[i].y;
    if (s < minSum) {
      minSum = s;
      tlIdx = i;
    }
  }
  const cw: QuadCorners = [
    sorted[tlIdx],
    sorted[(tlIdx + 1) % 4],
    sorted[(tlIdx + 2) % 4],
    sorted[(tlIdx + 3) % 4],
  ];

  // If photographed vertically from an end rail (side edges much longer than top/bottom),
  // rotate so the long table rails always align to the horizontal 2:1 bed!
  const topLen = Math.hypot(cw[1].x - cw[0].x, cw[1].y - cw[0].y);
  const botLen = Math.hypot(cw[2].x - cw[3].x, cw[2].y - cw[3].y);
  const leftLen = Math.hypot(cw[3].x - cw[0].x, cw[3].y - cw[0].y);
  const rightLen = Math.hypot(cw[2].x - cw[1].x, cw[2].y - cw[1].y);
  const avgHoriz = (topLen + botLen) / 2;
  const avgVert = (leftLen + rightLen) / 2;

  if (avgVert > avgHoriz * 1.18) {
    return [cw[3], cw[0], cw[1], cw[2]];
  }
  return cw;
}

/**
 * Automatic high-precision 4-corner detector for skewed/rotated pool table photos:
 * 1. Multi-patch medoid cloth color estimation (immune to balls in the center)
 * 2. Largest central connected cloth region (ignores background clutter)
 * 3. Exact 2D convex hull + max-area quadrilateral
 * 4. Robust straight-line fitting along the 4 cushion edges (skipping corner & side pocket cutouts)
 *    and intersecting the 4 lines to recover the exact inner corner pocket intersections!
 */
function detectCornersForCloth(
  pixels: Uint8ClampedArray,
  w: number,
  h: number,
  forcedClothRgb?: [number, number, number]
): AutoCornerResult {
  const fallback: QuadCorners = [
    { x: w * 0.16, y: h * 0.2 },
    { x: w * 0.84, y: h * 0.2 },
    { x: w * 0.9, y: h * 0.82 },
    { x: w * 0.1, y: h * 0.82 },
  ];

  // Work on a compact grid (~260px wide) for <10ms execution even on huge mobile photos
  const scale = Math.min(1, 260 / Math.max(w, h));
  const gw = Math.max(64, Math.round(w * scale));
  const gh = Math.max(48, Math.round(h * scale));
  const invScaleX = w / gw;
  const invScaleY = h / gh;

  const sampleRgb = (gx: number, gy: number): [number, number, number] => {
    const sx = Math.min(w - 1, Math.floor(gx * invScaleX));
    const sy = Math.min(h - 1, Math.floor(gy * invScaleY));
    const i = (sy * w + sx) * 4;
    return [pixels[i], pixels[i + 1], pixels[i + 2]];
  };

  // 1. Multi-patch medoid cloth color estimation across 3x3 central patches
  const patchColors: Array<[number, number, number]> = [];
  for (let py = 0; py < 3; py++) {
    for (let px = 0; px < 3; px++) {
      const cx0 = Math.floor(gw * (0.26 + px * 0.16));
      const cx1 = Math.floor(gw * (0.42 + px * 0.16));
      const cy0 = Math.floor(gh * (0.26 + py * 0.16));
      const cy1 = Math.floor(gh * (0.42 + py * 0.16));
      const rs: number[] = [];
      const gs: number[] = [];
      const bs: number[] = [];
      for (let y = cy0; y < cy1; y += 2) {
        for (let x = cx0; x < cx1; x += 2) {
          const [r, g, b] = sampleRgb(x, y);
          rs.push(r);
          gs.push(g);
          bs.push(b);
        }
      }
      if (rs.length > 0) {
        patchColors.push([median(rs), median(gs), median(bs)]);
      }
    }
  }
  if (patchColors.length === 0) {
    return { corners: fallback, confidence: 0, autoDetected: false };
  }

  // Pick medoid patch (most representative cloth color, unaffected by cue ball or 8-ball!)
  let clothRgb = patchColors[0];
  let bestMedoidDist = Infinity;
  for (let i = 0; i < patchColors.length; i++) {
    let sum = 0;
    for (let j = 0; j < patchColors.length; j++) {
      sum += Math.hypot(
        patchColors[i][0] - patchColors[j][0],
        patchColors[i][1] - patchColors[j][1],
        patchColors[i][2] - patchColors[j][2]
      );
    }
    if (sum < bestMedoidDist) {
      bestMedoidDist = sum;
      clothRgb = patchColors[i];
    }
  }
  if (forcedClothRgb) clothRgb = forcedClothRgb;
  const [clothH, clothS, clothV] = rgbToHsv(clothRgb[0], clothRgb[1], clothRgb[2]);

  // 2. Build binary cloth mask
  const mask = new Uint8Array(gw * gh);
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      const [r, g, b] = sampleRgb(x, y);
      const [ph, ps, pv] = rgbToHsv(r, g, b);
      const isCloth =
        clothS > 0.18
          ? hueDiff(ph, clothH) < 26 &&
            ps > Math.max(0.12, clothS * 0.42) &&
            pv > Math.max(0.1, clothV * 0.32) &&
            pv < Math.min(0.98, clothV * 1.65)
          : Math.hypot(r - clothRgb[0], g - clothRgb[1], b - clothRgb[2]) < 38;
      if (isCloth) mask[y * gw + x] = 1;
    }
  }

  // 3. Keep ONLY the largest connected component overlapping the center of the photo
  const compId = new Int32Array(gw * gh);
  const queue = new Int32Array(gw * gh);
  let nextId = 1;
  let bestComp = 0;
  let bestCompSize = 0;

  for (let y = 1; y < gh - 1; y++) {
    for (let x = 1; x < gw - 1; x++) {
      const idx = y * gw + x;
      if (!mask[idx] || compId[idx] !== 0) continue;

      const cid = nextId++;
      let head = 0, tail = 0;
      queue[tail++] = idx;
      compId[idx] = cid;
      let count = 0;
      let minX = x, maxX = x, minY = y, maxY = y;

      while (head < tail) {
        const cur = queue[head++];
        count++;
        const cx = cur % gw;
        const cy = (cur - cx) / gw;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        if (cx > 0 && mask[cur - 1] && !compId[cur - 1]) { compId[cur - 1] = cid; queue[tail++] = cur - 1; }
        if (cx < gw - 1 && mask[cur + 1] && !compId[cur + 1]) { compId[cur + 1] = cid; queue[tail++] = cur + 1; }
        if (cy > 0 && mask[cur - gw] && !compId[cur - gw]) { compId[cur - gw] = cid; queue[tail++] = cur - gw; }
        if (cy < gh - 1 && mask[cur + gw] && !compId[cur + gw]) { compId[cur + gw] = cid; queue[tail++] = cur + gw; }
      }

      const overlapsCenter =
        maxX > gw * 0.3 && minX < gw * 0.7 && maxY > gh * 0.3 && minY < gh * 0.7;
      if (overlapsCenter && count > bestCompSize) {
        bestCompSize = count;
        bestComp = cid;
      }
    }
  }

  if (bestComp === 0 || bestCompSize < gw * gh * 0.08) {
    return { corners: fallback, confidence: 0.15, autoDetected: false };
  }

  // 4. Extract outer boundary points of the largest cloth component
  const boundary: ImagePoint[] = [];
  for (let y = 1; y < gh - 1; y++) {
    for (let x = 1; x < gw - 1; x++) {
      const idx = y * gw + x;
      if (compId[idx] !== bestComp) continue;
      if (
        compId[idx - 1] !== bestComp ||
        compId[idx + 1] !== bestComp ||
        compId[idx - gw] !== bestComp ||
        compId[idx + gw] !== bestComp
      ) {
        boundary.push({ x, y });
      }
    }
  }

  if (boundary.length < 24) {
    return { corners: fallback, confidence: 0.2, autoDetected: false };
  }

  // 5. Convex hull + exact max-area quadrilateral
  const hull = convexHull(boundary);
  const approxQuad = maxAreaQuadOnHull(hull);
  const approxArea = quadAreaOf(approxQuad);
  if (approxArea < gw * gh * 0.08) {
    return { corners: fallback, confidence: 0.2, autoDetected: false };
  }

  // 6. Fit 4 robust cushion edge lines along straight middle stretches (ignoring corner & side pocket cutouts!)
  const quadCx =
    (approxQuad[0].x + approxQuad[1].x + approxQuad[2].x + approxQuad[3].x) / 4;
  const quadCy =
    (approxQuad[0].y + approxQuad[1].y + approxQuad[2].y + approxQuad[3].y) / 4;
  const diag = Math.hypot(gw, gh);
  const edgeLines: Line2D[] = [];
  let totalEdgeInliers = 0;

  for (let e = 0; e < 4; e++) {
    const a = approxQuad[e];
    const b = approxQuad[(e + 1) % 4];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const rawLine = lineFromTwoPoints(a, b);
    // Orient normal to point OUTWARD (away from table centroid) so real cushion pixels lie >= -2.5px outward
    const midX = (a.x + b.x) / 2;
    const midY = (a.y + b.y) / 2;
    const sign = rawLine.nx * (midX - quadCx) + rawLine.ny * (midY - quadCy) >= 0 ? 1 : -1;
    const fallbackLine: Line2D = {
      nx: rawLine.nx * sign,
      ny: rawLine.ny * sign,
      d: rawLine.d * sign,
    };

    const maxOutward = Math.max(10, diag * 0.055);
    const edgePts: ImagePoint[] = [];

    for (let i = 0; i < boundary.length; i++) {
      const p = boundary[i];
      const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / (len * len);
      // Skip corner pocket cutouts near ends (0..0.14 & 0.86..1.0) and side-pocket dip near middle (0.44..0.56)
      if (t < 0.14 || t > 0.86) continue;
      if (t > 0.44 && t < 0.56) continue;
      // Positive = outward toward true rail past notched hull chord
      const signedOutward = fallbackLine.nx * p.x + fallbackLine.ny * p.y + fallbackLine.d;
      if (signedOutward >= -3.0 && signedOutward <= maxOutward) {
        edgePts.push(p);
      }
    }

    totalEdgeInliers += edgePts.length;
    edgeLines.push(fitLineRobust(edgePts, fallbackLine));
  }

  // Intersect adjacent cushion lines to recover true corner-pocket intersections!
  const refinedGrid: ImagePoint[] = [];
  for (let i = 0; i < 4; i++) {
    const prevLine = edgeLines[(i + 3) % 4];
    const currLine = edgeLines[i];
    const inter = intersectLines(prevLine, currLine);
    const hullPt = approxQuad[i];

    if (
      inter &&
      Math.hypot(inter.x - hullPt.x, inter.y - hullPt.y) <= diag * 0.12 &&
      inter.x >= -gw * 0.05 &&
      inter.x <= gw * 1.05 &&
      inter.y >= -gh * 0.05 &&
      inter.y <= gh * 1.05
    ) {
      refinedGrid.push({
        x: Math.max(0, Math.min(gw - 1, inter.x)),
        y: Math.max(0, Math.min(gh - 1, inter.y)),
      });
    } else {
      refinedGrid.push(hullPt);
    }
  }

  // Scale back to full photo coordinates & order cleanly [TL, TR, BR, BL]
  const fullCorners: QuadCorners = [
    { x: refinedGrid[0].x * invScaleX, y: refinedGrid[0].y * invScaleY },
    { x: refinedGrid[1].x * invScaleX, y: refinedGrid[1].y * invScaleY },
    { x: refinedGrid[2].x * invScaleX, y: refinedGrid[2].y * invScaleY },
    { x: refinedGrid[3].x * invScaleX, y: refinedGrid[3].y * invScaleY },
  ];

  const ordered = orderQuadClockwise(fullCorners);
  const fillRatio = Math.min(1, bestCompSize / Math.max(1, approxArea));
  const inlierCoverage = Math.min(1, totalEdgeInliers / Math.max(40, boundary.length * 0.45));
  const confidence = Number((0.45 * fillRatio + 0.55 * inlierCoverage).toFixed(2));

  // A table that runs off the photo leaves its cloth outline glued to the frame border:
  // the fitted "corners" are then the frame edge, not the pockets.
  let borderPts = 0;
  for (let i = 0; i < boundary.length; i++) {
    const p = boundary[i];
    if (p.x <= 1 || p.y <= 1 || p.x >= gw - 2 || p.y >= gh - 2) borderPts++;
  }
  // Cloth pixels sitting on the outermost ring of the frame: the region continues past the photo.
  let frameTouch = 0;
  for (let x = 0; x < gw; x++) {
    if (compId[x] === bestComp) frameTouch++;
    if (compId[(gh - 1) * gw + x] === bestComp) frameTouch++;
  }
  for (let y = 1; y < gh - 1; y++) {
    if (compId[y * gw] === bestComp) frameTouch++;
    if (compId[y * gw + gw - 1] === bestComp) frameTouch++;
  }
  let cornersOnBorder = 0;
  for (const c of ordered) {
    if (c.x <= w * 0.015 || c.y <= h * 0.015 || c.x >= w * 0.985 || c.y >= h * 0.985) {
      cornersOnBorder++;
    }
  }
  const clipped =
    borderPts > boundary.length * 0.1 ||
    frameTouch > boundary.length * 0.1 ||
    cornersOnBorder >= 2;

  return {
    corners: ordered,
    confidence,
    autoDetected: confidence >= 0.55 && !clipped,
    clipped,
    clothRgb,
    fillRatio,
    areaFrac: approxArea / (gw * gh),
  };
}

/** How plausible a colour is as billiard cloth (vs. wood rails, floors, walls). */
function clothHuePrior(rgb: [number, number, number]): number {
  const [hDeg, sat] = rgbToHsv(rgb[0], rgb[1], rgb[2]);
  if (sat < 0.16) return 0.62; // grey / washed out: possible (shark grey) but usually floor or wall
  if (hDeg >= 65 && hDeg <= 265) return 1; // greens, teals, blues
  if (hDeg > 265 && hDeg < 345) return 0.85; // purple / wine
  if (hDeg >= 345 || hDeg < 12) return 0.8; // red / burgundy
  return 0.5; // orange / tan / brown: almost always the wood, occasionally camel cloth
}

/**
 * Automatic high-precision 4-corner detector for skewed/rotated pool table photos.
 *
 * The cloth colour is NOT assumed to sit in the middle of the photo: on a real table shot from
 * a standing position the centre of the frame is often the wooden side panel. Instead the
 * dominant saturated hues of the whole photo (plus the centre medoid) each get a full
 * mask -> largest region -> hull quad -> cushion line fit, and the candidate that forms the
 * cleanest solid quadrilateral in a cloth-like colour wins.
 *
 * The returned corners are where the CLOTH ends (outer edge of the cushion cloth), because
 * cushions wear the same cloth as the bed. Use `solveTablePoseFromCorners(..., 'cloth-edge')`
 * to convert that into playing-surface coordinates.
 */
export function detectTableCornersAuto(
  pixels: Uint8ClampedArray,
  w: number,
  h: number,
  hintClothRgb?: [number, number, number] | null
): AutoCornerResult {
  const candidates: Array<[number, number, number] | undefined> = [undefined];
  if (hintClothRgb) candidates.push(hintClothRgb);

  // Dominant saturated hues across the whole frame
  const step = Math.max(1, Math.floor(Math.max(w, h) / 200));
  const BINS = 36;
  const hist = new Float32Array(BINS);
  const sums: Array<[number, number, number, number]> = [];
  for (let i = 0; i < BINS; i++) sums.push([0, 0, 0, 0]);
  for (let y = 0; y < h; y += step) {
    for (let x = 0; x < w; x += step) {
      const i = (y * w + x) * 4;
      const r = pixels[i];
      const g = pixels[i + 1];
      const b = pixels[i + 2];
      const [hd, sat, val] = rgbToHsv(r, g, b);
      if (sat < 0.24 || val < 0.14) continue;
      const bin = Math.min(BINS - 1, Math.floor(hd / (360 / BINS)));
      hist[bin] += 1;
      const acc = sums[bin];
      acc[0] += r;
      acc[1] += g;
      acc[2] += b;
      acc[3] += 1;
    }
  }
  const used = new Uint8Array(BINS);
  for (let k = 0; k < 3; k++) {
    let best = -1;
    let bestCount = 0;
    for (let i = 0; i < BINS; i++) {
      if (used[i]) continue;
      if (hist[i] > bestCount) {
        bestCount = hist[i];
        best = i;
      }
    }
    if (best < 0 || bestCount < 40) break;
    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;
    for (let d = -1; d <= 1; d++) {
      const acc = sums[(best + d + BINS) % BINS];
      r += acc[0];
      g += acc[1];
      b += acc[2];
      n += acc[3];
    }
    for (let d = -2; d <= 2; d++) used[(best + d + BINS) % BINS] = 1;
    if (n > 0) candidates.push([r / n, g / n, b / n]);
  }

  let bestResult: AutoCornerResult | null = null;
  let bestScore = -1;
  for (const cand of candidates) {
    const res = detectCornersForCloth(pixels, w, h, cand);
    if (!res.clothRgb) {
      if (!bestResult) bestResult = res;
      continue;
    }
    const sizeTerm = Math.min(1, (res.areaFrac ?? 0) / 0.14);
    const score =
      res.confidence *
      clothHuePrior(res.clothRgb) *
      (0.55 + 0.45 * sizeTerm) *
      (res.clipped ? 0.8 : 1);
    if (score > bestScore) {
      bestScore = score;
      bestResult = res;
    }
  }
  return bestResult ?? detectCornersForCloth(pixels, w, h);
}

export function estimateTableCorners(
  pixels: Uint8ClampedArray,
  w: number,
  h: number
): QuadCorners {
  return detectTableCornersAuto(pixels, w, h).corners;
}

// ---------- Automatic Cloth Color Matching (Syncs Virtual Cushions & Felt to Real Photo!) ----------

const CLOTH_PRESET_HSV: ReadonlyArray<{ id: ClothColorId; h: number; s: number; v: number }> = [
  { id: 'classic-green', h: 145, s: 0.85, v: 0.36 },
  { id: 'tournament-blue', h: 211, s: 0.78, v: 0.54 },
  { id: 'electric-blue', h: 214, s: 0.84, v: 0.72 },
  { id: 'burgundy', h: 345, s: 0.68, v: 0.42 },
  { id: 'shark-grey', h: 215, s: 0.08, v: 0.35 },
  { id: 'camel', h: 29, s: 0.48, v: 0.54 },
];

/**
 * Classify the dominant cloth color on the warped overhead real table photo into the
 * closest Tangent cloth preset so virtual cushions & felt seamlessly match the real photo!
 */
export function detectClothColorPreset(
  warpedPixels: Uint8ClampedArray,
  w: number,
  h: number
): ClothColorId {
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  const stepX = Math.max(4, Math.floor(w / 80));
  const stepY = Math.max(4, Math.floor(h / 40));

  for (let y = Math.floor(h * 0.12); y < Math.floor(h * 0.88); y += stepY) {
    for (let x = Math.floor(w * 0.12); x < Math.floor(w * 0.88); x += stepX) {
      const i = (y * w + x) * 4;
      rs.push(warpedPixels[i]);
      gs.push(warpedPixels[i + 1]);
      bs.push(warpedPixels[i + 2]);
    }
  }

  const mr = median(rs);
  const mg = median(gs);
  const mb = median(bs);
  const [ch, cs, cv] = rgbToHsv(mr, mg, mb);

  if (cs < 0.16) return 'shark-grey';

  let bestId: ClothColorId = 'classic-green';
  let bestScore = Infinity;

  for (const preset of CLOTH_PRESET_HSV) {
    if (preset.id === 'shark-grey') continue;
    const score =
      hueDiff(ch, preset.h) * 1.45 +
      Math.abs(cs - preset.s) * 45 +
      Math.abs(cv - preset.v) * 60;
    if (score < bestScore) {
      bestScore = score;
      bestId = preset.id;
    }
  }

  return bestId;
}

// ---------- Adaptive Ball Detector & Classifier on Warped Overhead Felt ----------

interface ColorPrototype {
  solid: BallType;
  stripe?: BallType;
  h: number;
  s: number;
  v: number;
}

const POOL_COLOR_PROTOS: readonly ColorPrototype[] = [
  { solid: '1', stripe: '9', h: 48, s: 0.92, v: 0.95 }, // Yellow
  { solid: '2', stripe: '10', h: 215, s: 0.9, v: 0.68 }, // Royal Blue
  { solid: '3', stripe: '11', h: 2, s: 0.88, v: 0.84 }, // Red
  { solid: '4', stripe: '12', h: 278, s: 0.72, v: 0.48 }, // Purple
  { solid: '5', stripe: '13', h: 20, s: 0.92, v: 0.95 }, // Orange
  { solid: '6', stripe: '14', h: 146, s: 0.86, v: 0.46 }, // Green
  { solid: '7', stripe: '15', h: 354, s: 0.8, v: 0.46 }, // Maroon / Burgundy
];

const SNOOKER_COLOR_PROTOS: ReadonlyArray<{ type: BallType; h: number; s: number; v: number }> = [
  { type: 'red', h: 2, s: 0.88, v: 0.78 },
  { type: 'yellow', h: 49, s: 0.92, v: 0.95 },
  { type: 'green', h: 145, s: 0.85, v: 0.45 },
  { type: 'brown', h: 24, s: 0.76, v: 0.48 },
  { type: 'blue', h: 214, s: 0.88, v: 0.7 },
  { type: 'pink', h: 334, s: 0.54, v: 0.92 },
];

export interface RawCandidate {
  cx: number;
  cy: number;
  area: number;
  score: number;
  meanRgb: [number, number, number];
  whiteRatio: number;
  darkRatio: number;
  colorH: number;
  colorS: number;
  colorV: number;
  colorCount: number;
  /** Fraction of the disc that is a saturated colour (not white, not black) */
  colorRatio: number;
}

/** Cloth colour sample used by the ball/cloth pixel test */
export interface ClothSample {
  r: number;
  g: number;
  b: number;
  h: number;
  s: number;
  v: number;
}

/**
 * True when a pixel is something sitting ON the cloth (a ball) rather than cloth itself.
 * Lambertian shadow-aware: drop shadows preserve cloth chromaticity while attenuating
 * luminance, so they stay "cloth"; near-black 8-balls (very dark, low sat) stay "ball".
 */
export function isBallPixelVsCloth(
  r: number,
  g: number,
  b: number,
  cloth: ClothSample,
  rgbThresh: number,
  hueThresh: number
): boolean {
  const rgbDist = Math.hypot(r - cloth.r, g - cloth.g, b - cloth.b);
  if (rgbDist < rgbThresh) return false;

  const [ph, ps, pv] = rgbToHsv(r, g, b);
  const clothNorm2 = cloth.r * cloth.r + cloth.g * cloth.g + cloth.b * cloth.b;
  let isClothShadow =
    cloth.s > 0.18 &&
    ps > 0.18 &&
    hueDiff(ph, cloth.h) < hueThresh &&
    pv < cloth.v &&
    pv > cloth.v * 0.28;
  if (!isClothShadow && clothNorm2 > 100 && pv > 0.14) {
    const k = (r * cloth.r + g * cloth.g + b * cloth.b) / clothNorm2;
    // k < 1: cloth in shadow. k > 1: the same cloth under a brighter patch of lamp light.
    if (k >= 0.26 && k <= 1.45) {
      const resid = Math.hypot(r - k * cloth.r, g - k * cloth.g, b - k * cloth.b);
      if (resid < 19 && (cloth.s < 0.18 || hueDiff(ph, cloth.h) < Math.max(22, hueThresh))) {
        isClothShadow = true;
      }
    }
  }
  return !isClothShadow;
}

/** Median cloth colour of a list of RGB samples */
export function clothSampleFromRgbLists(rs: number[], gs: number[], bs: number[]): ClothSample {
  const mr = median(rs);
  const mg = median(gs);
  const mb = median(bs);
  const [mh, ms, mv] = rgbToHsv(mr, mg, mb);
  return { r: mr, g: mg, b: mb, h: mh, s: ms, v: mv };
}

/** Colour statistics of the disc where a ball is believed to sit (any image space). */
export function inspectBallDisc(
pixels: Uint8ClampedArray,
w: number,
h: number,
cx: number,
cy: number,
radius: number,
area: number,
expectedArea: number
): RawCandidate | null {
  const rScan = Math.max(3, Math.floor(radius * 0.84));
  let sumR = 0, sumG = 0, sumB = 0, total = 0;
  let whiteCount = 0;
  let darkCount = 0;
  let colorSin = 0, colorCos = 0, colorS = 0, colorV = 0, colorCount = 0;

  for (let dy = -rScan; dy <= rScan; dy++) {
    const py = Math.round(cy + dy);
    if (py < 0 || py >= h) continue;
    for (let dx = -rScan; dx <= rScan; dx++) {
      if (dx * dx + dy * dy > rScan * rScan) continue;
      const px = Math.round(cx + dx);
      if (px < 0 || px >= w) continue;
      const pIdx = (py * w + px) * 4;
      const r = pixels[pIdx];
      const g = pixels[pIdx + 1];
      const b = pixels[pIdx + 2];
      sumR += r;
      sumG += g;
      sumB += b;
      total++;

      const [ph, ps, pv] = rgbToHsv(r, g, b);
      if (pv > 0.72 && ps < 0.24) {
        whiteCount++;
      } else if (pv < 0.2 || (pv < 0.23 && ps < 0.45)) {
        // Very dark pixels count as black whatever their hue: a black ball mirrors the cloth
        darkCount++;
      } else if (ps >= 0.24 && pv >= 0.22) {
        const rad = (ph * Math.PI) / 180;
        colorCos += Math.cos(rad);
        colorSin += Math.sin(rad);
        colorS += ps;
        colorV += pv;
        colorCount++;
      }
    }
  }

  if (total < 12) return null;
  let colorH = (Math.atan2(colorSin, colorCos) * 180) / Math.PI;
  if (colorH < 0) colorH += 360;

  return {
    cx,
    cy,
    area,
    score: Math.min(1, area / expectedArea),
    meanRgb: [Math.round(sumR / total), Math.round(sumG / total), Math.round(sumB / total)],
    whiteRatio: whiteCount / total,
    darkRatio: darkCount / total,
    colorH,
    colorS: colorCount > 0 ? colorS / colorCount : 0,
    colorV: colorCount > 0 ? colorV / colorCount : 0,
    colorCount,
    colorRatio: colorCount / total,
  };
}

/**
 * Name each detected ball (unique assignment in Pool; multi-red in Snooker).
 * `toUv` turns a candidate's image position into normalized table coordinates.
 */
export function classifyBallCandidates(
  kept: readonly RawCandidate[],
  isSnooker: boolean,
  toUv: (c: RawCandidate) => { u: number; v: number }
): DetectedBall[] {
  const results: DetectedBall[] = [];
  const usedPoolTypes = new Set<BallType>();

  // Identify Cue Ball first (highest pure-white coverage with low chroma)
  let cueIdx = -1;
  let bestCueScore = 0.56;
  kept.forEach((c, i) => {
    const score = c.whiteRatio - c.colorS * 0.45 - c.darkRatio * 0.5;
    if (score > bestCueScore) {
      bestCueScore = score;
      cueIdx = i;
    }
  });

  // A cue ball under warm bar lighting reads cream, not white: fall back to "the palest ball"
  if (cueIdx < 0) {
    let palest = 0.3;
    kept.forEach((c, i) => {
      const mx = Math.max(c.meanRgb[0], c.meanRgb[1], c.meanRgb[2]);
      const mn = Math.min(c.meanRgb[0], c.meanRgb[1], c.meanRgb[2]);
      const meanSat = mx > 0 ? (mx - mn) / mx : 0;
      if (mx > 150 && c.whiteRatio > 0.12 && c.darkRatio < 0.1 && meanSat < palest) {
        palest = meanSat;
        cueIdx = i;
        bestCueScore = 0.62;
      }
    });
  }

  const isBlackBall = (c: RawCandidate) =>
    (c.darkRatio > 0.45 && c.colorRatio < 0.25) || (c.darkRatio > 0.2 && c.colorRatio < 0.1);

  if (cueIdx >= 0) {
    const c = kept[cueIdx];
    usedPoolTypes.add('cue');
    results.push({
      id: `scan-cue-${Date.now()}`,
      ballType: 'cue',
      u: Number(toUv(c).u.toFixed(4)),
      v: Number(toUv(c).v.toFixed(4)),
      confidence: Math.min(0.99, Math.max(0.6, bestCueScore)),
      meanRgb: c.meanRgb,
    });
  }

  kept.forEach((c, i) => {
    if (i === cueIdx) return;
    let ballType: BallType;
    let conf = 0.78;

    if (isSnooker) {
      if (isBlackBall(c)) {
        ballType = 'black';
        conf = 0.9;
      } else {
        let bestProto = SNOOKER_COLOR_PROTOS[0];
        let bestDist = Infinity;
        for (const p of SNOOKER_COLOR_PROTOS) {
          const d = hueDiff(c.colorH, p.h) * 1.2 + Math.abs(c.colorS - p.s) * 45 + Math.abs(c.colorV - p.v) * 65;
          if (d < bestDist) {
            bestDist = d;
            bestProto = p;
          }
        }
        ballType = bestProto.type;
        conf = Math.max(0.55, Math.min(0.95, 1 - bestDist / 160));
      }
    } else {
      // Pool ball classification (8-ball, solids 1-7, stripes 9-15)
      if (isBlackBall(c) && !usedPoolTypes.has('8')) {
        ballType = '8';
        conf = 0.92;
      } else {
        const isStripe = c.whiteRatio >= 0.34;
        const ranked = [...POOL_COLOR_PROTOS]
          .map((p) => ({
            proto: p,
            dist:
              hueDiff(c.colorH, p.h) * 1.3 +
              Math.abs(c.colorS - p.s) * 40 +
              Math.abs(c.colorV - p.v) * 55,
          }))
          .sort((a, b) => a.dist - b.dist);

        let chosen: BallType | null = null;
        for (const entry of ranked) {
          const primary = isStripe && entry.proto.stripe ? entry.proto.stripe : entry.proto.solid;
          const secondary = isStripe ? entry.proto.solid : entry.proto.stripe;
          if (!usedPoolTypes.has(primary)) {
            chosen = primary;
            conf = Math.max(0.55, Math.min(0.95, 1 - entry.dist / 160));
            break;
          }
          if (secondary && !usedPoolTypes.has(secondary)) {
            chosen = secondary;
            conf = Math.max(0.5, Math.min(0.88, 1 - entry.dist / 180));
            break;
          }
        }

        if (!chosen) {
          const fallbackPool: BallType[] = [
            '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15',
          ];
          chosen = fallbackPool.find((t) => !usedPoolTypes.has(t)) ?? '1';
          conf = 0.5;
        }
        ballType = chosen;
      }
      usedPoolTypes.add(ballType);
    }

    results.push({
      id: `scan-${ballType}-${i}-${Date.now()}`,
      ballType,
      u: Number(toUv(c).u.toFixed(4)),
      v: Number(toUv(c).v.toFixed(4)),
      confidence: Number(conf.toFixed(2)),
      meanRgb: c.meanRgb,
    });
  });

  return results;
}

/**
 * Detect & classify all balls on a perspective-rectified overhead table canvas.
 * Handles any cloth color, uneven pool-hall overhead lighting, and tight ball clusters.
 */
export function detectBallsFromWarpedPixels(
  pixels: Uint8ClampedArray,
  w: number,
  h: number,
  tableSizeId: TableSizeId,
  sensitivity: number = 0.5 // 0 (strict) .. 1 (sensitive)
): DetectedBall[] {
  const spec = TABLE_SIZES[tableSizeId];
  const expectedR = (spec.ballDiameterM / 2 / spec.bedWidthM) * w;
  const minR = Math.max(4, expectedR * 0.65);
  const maxR = expectedR * 1.48;
  const expectedArea = Math.PI * expectedR * expectedR;

  // 1. Estimate local cloth color in a 4x2 tile grid (adapts to overhead lamp brightness gradients!)
  const tilesX = 4;
  const tilesY = 2;
  const tileCloth: Array<{ r: number; g: number; b: number; h: number; s: number; v: number }> = [];

  for (let ty = 0; ty < tilesY; ty++) {
    for (let tx = 0; tx < tilesX; tx++) {
      const x0 = Math.floor((tx / tilesX) * w);
      const x1 = Math.floor(((tx + 1) / tilesX) * w);
      const y0 = Math.floor((ty / tilesY) * h);
      const y1 = Math.floor(((ty + 1) / tilesY) * h);
      const rs: number[] = [];
      const gs: number[] = [];
      const bs: number[] = [];
      for (let y = y0 + 12; y < y1 - 12; y += 5) {
        for (let x = x0 + 12; x < x1 - 12; x += 5) {
          const i = (y * w + x) * 4;
          rs.push(pixels[i]);
          gs.push(pixels[i + 1]);
          bs.push(pixels[i + 2]);
        }
      }
      const mr = median(rs);
      const mg = median(gs);
      const mb = median(bs);
      const [mh, ms, mv] = rgbToHsv(mr, mg, mb);
      tileCloth.push({ r: mr, g: mg, b: mb, h: mh, s: ms, v: mv });
    }
  }

  // 2. Build foreground mask (pixels significantly different from local cloth, excluding pocket cutouts)
  const pocketCutouts = [
    { x: 0, y: 0, r: expectedR * 2.1 },
    { x: w * 0.5, y: 0, r: expectedR * 1.9 },
    { x: w, y: 0, r: expectedR * 2.1 },
    { x: 0, y: h, r: expectedR * 2.1 },
    { x: w * 0.5, y: h, r: expectedR * 1.9 },
    { x: w, y: h, r: expectedR * 2.1 },
  ];

  // Lower threshold = more sensitive
  const rgbThresh = 54 - sensitivity * 24; // 54 (strict) -> 30 (sensitive)
  const hueThresh = 28 - sensitivity * 10;

  const fg = new Uint8Array(w * h);
  const borderPad = Math.max(3, Math.floor(expectedR * 0.35));

  for (let y = borderPad; y < h - borderPad; y++) {
    const ty = Math.min(tilesY - 1, Math.floor((y / h) * tilesY));
    for (let x = borderPad; x < w - borderPad; x++) {
      // Skip pocket holes
      let inPocket = false;
      for (let p = 0; p < pocketCutouts.length; p++) {
        const pc = pocketCutouts[p];
        const dx = x - pc.x;
        const dy = y - pc.y;
        if (dx * dx + dy * dy < pc.r * pc.r) {
          inPocket = true;
          break;
        }
      }
      if (inPocket) continue;

      const tx = Math.min(tilesX - 1, Math.floor((x / w) * tilesX));
      const cloth = tileCloth[ty * tilesX + tx];
      const idx = (y * w + x) * 4;
      const r = pixels[idx];
      const g = pixels[idx + 1];
      const b = pixels[idx + 2];

      if (isBallPixelVsCloth(r, g, b, cloth, rgbThresh, hueThresh)) {
        fg[y * w + x] = 1;
      }
    }
  }

  // 3. Light morphological clean (3x3 erosion + dilation removes 1px specular dust)
  const clean = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x;
      if (!fg[idx]) continue;
      let neighbors = 0;
      if (fg[idx - 1]) neighbors++;
      if (fg[idx + 1]) neighbors++;
      if (fg[idx - w]) neighbors++;
      if (fg[idx + w]) neighbors++;
      if (neighbors >= 3) clean[idx] = 1;
    }
  }

  // 4. Connected components + multi-ball peak splitting for touching balls
  const visited = new Uint8Array(w * h);
  const candidates: RawCandidate[] = [];
  const queue = new Int32Array(w * h);

  const inspectCircle = (cx: number, cy: number, radius: number, area: number) =>
    inspectBallDisc(pixels, w, h, cx, cy, radius, area, expectedArea);

  for (let y = borderPad; y < h - borderPad; y++) {
    for (let x = borderPad; x < w - borderPad; x++) {
      const startIdx = y * w + x;
      if (!clean[startIdx] || visited[startIdx]) continue;

      let head = 0;
      let tail = 0;
      queue[tail++] = startIdx;
      visited[startIdx] = 1;

      let sumX = 0, sumY = 0;
      let minX = x, maxX = x, minY = y, maxY = y;
      const compPts: number[] = [];

      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % w;
        const cy = (cur - cx) / w;
        compPts.push(cur);
        sumX += cx;
        sumY += cy;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        const n1 = cur - 1;
        const n2 = cur + 1;
        const n3 = cur - w;
        const n4 = cur + w;
        if (cx > 0 && clean[n1] && !visited[n1]) { visited[n1] = 1; queue[tail++] = n1; }
        if (cx < w - 1 && clean[n2] && !visited[n2]) { visited[n2] = 1; queue[tail++] = n2; }
        if (cy > 0 && clean[n3] && !visited[n3]) { visited[n3] = 1; queue[tail++] = n3; }
        if (cy < h - 1 && clean[n4] && !visited[n4]) { visited[n4] = 1; queue[tail++] = n4; }
      }

      const area = compPts.length;
      if (area < expectedArea * 0.32) continue; // Too small (noise/chalk speck)
      if (area > expectedArea * 18) continue; // Huge artifact (cue stick / player arm)

      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      const aspect = Math.max(bw, bh) / Math.max(1, Math.min(bw, bh));

      // Single isolated ball blob: blend centroid with bbox center to avoid stripe/shadow pull
      if (area <= expectedArea * 1.75 && bw <= maxR * 2.5 && bh <= maxR * 2.5 && aspect < 1.85) {
        const cx = (sumX / area) * 0.55 + ((minX + maxX) * 0.5) * 0.45;
        const cy = (sumY / area) * 0.55 + ((minY + maxY) * 0.5) * 0.45;
        const estR = Math.max(minR, Math.min(maxR, Math.sqrt(area / Math.PI)));
        const cand = inspectCircle(cx, cy, estR, area);
        if (cand) candidates.push(cand);
      } else {
        // Multi-ball touching cluster: greedy circular peak extraction
        const clusterMask = new Set<number>(compPts);
        const stepGrid = Math.max(2, Math.floor(expectedR * 0.35));
        const maxPeaks = Math.min(16, Math.ceil(area / (expectedArea * 0.65)));

        for (let k = 0; k < maxPeaks; k++) {
          let bestX = -1, bestY = -1, bestFill = 0;
          const rCheck = Math.floor(expectedR * 0.85);

          for (let py = minY + Math.floor(minR); py <= maxY - Math.floor(minR); py += stepGrid) {
            for (let px = minX + Math.floor(minR); px <= maxX - Math.floor(minR); px += stepGrid) {
              if (!clusterMask.has(py * w + px)) continue;
              let hits = 0;
              let total = 0;
              for (let dy = -rCheck; dy <= rCheck; dy += 2) {
                for (let dx = -rCheck; dx <= rCheck; dx += 2) {
                  if (dx * dx + dy * dy > rCheck * rCheck) continue;
                  total++;
                  if (clusterMask.has((py + dy) * w + (px + dx))) hits++;
                }
              }
              const fill = total > 0 ? hits / total : 0;
              if (fill > bestFill) {
                bestFill = fill;
                bestX = px;
                bestY = py;
              }
            }
          }

          if (bestFill < 0.55 || bestX < 0) break;
          const cand = inspectCircle(bestX, bestY, expectedR, expectedArea * bestFill);
          if (cand) candidates.push(cand);

          // Erase claimed ball footprint from cluster mask
          const clearR = Math.ceil(expectedR * 1.35);
          for (let dy = -clearR; dy <= clearR; dy++) {
            for (let dx = -clearR; dx <= clearR; dx++) {
              if (dx * dx + dy * dy <= clearR * clearR) {
                clusterMask.delete((bestY + dy) * w + (bestX + dx));
              }
            }
          }
        }
      }
    }
  }

  // Non-maximum suppression: ensure no two detected centers are closer than 1.65 * expectedR
  candidates.sort((a, b) => b.score - a.score);
  const kept: RawCandidate[] = [];
  const minSep = expectedR * 1.65;
  for (const c of candidates) {
    if (kept.every((k) => Math.hypot(c.cx - k.cx, c.cy - k.cy) >= minSep)) {
      kept.push(c);
    }
  }

  // 5. Classify detected balls cleanly (unique assignment in Pool; multi-red in Snooker)
  return classifyBallCandidates(kept, Boolean(spec.isSnooker), (c) => ({ u: c.cx / w, v: c.cy / h }));
}

// ---------- Before / After Drill Outcome Grader ----------

export function gradeDrillOutcome(
  scannedBalls: readonly PlacedBall[],
  step: DrillStep,
  tableSizeId: TableSizeId
): DrillScanGrade {
  const spec = TABLE_SIZES[tableSizeId];
  const cueBall = scannedBalls.find((b) => b.ballType === 'cue') ?? null;

  // Target object ball(s) from the drill step
  const stepObjTypes = step.balls.filter((b) => b.ballType !== 'cue').map((b) => b.ballType);
  const firstTargetType = stepObjTypes[0];
  const objectBallPocketed = firstTargetType
    ? !scannedBalls.some((b) => b.ballType === firstTargetType)
    : true;

  // Find target landing zone & any danger zone in the drill step's guide annotations
  const targetZone = step.guideAnnotations.find(
    (a): a is ZoneAnnotation => a.type === 'zone' && a.variant === 'target'
  );
  const dangerZone = step.guideAnnotations.find(
    (a): a is ZoneAnnotation => a.type === 'zone' && a.variant === 'danger'
  );

  if (!cueBall) {
    return {
      verdict: 'scratch',
      title: 'Scratch Detected',
      detail: 'No cue ball found on the table after the shot.',
      distanceInches: null,
      distanceBallWidths: null,
      objectBallPocketed,
      cueBallFound: false,
      cueFelt: null,
      targetCenter: targetZone ? targetZone.center : null,
      passed: false,
    };
  }

  const cueFelt: FeltPoint = { u: cueBall.u, v: cueBall.v };

  if (dangerZone) {
    const dNorm =
      ((cueBall.u - dangerZone.center.u) / Math.max(0.01, dangerZone.rx)) ** 2 +
      ((cueBall.v - dangerZone.center.v) / Math.max(0.01, dangerZone.ry)) ** 2;
    if (dNorm <= 1) {
      return {
        verdict: 'miss',
        title: 'In Danger Zone',
        detail: `Cue ball finished inside "${dangerZone.label || 'Danger Zone'}".`,
        distanceInches: null,
        distanceBallWidths: null,
        objectBallPocketed,
        cueBallFound: true,
        cueFelt,
        targetCenter: targetZone ? targetZone.center : null,
        passed: false,
      };
    }
  }

  if (!targetZone) {
    return {
      verdict: objectBallPocketed ? 'in-zone' : 'miss',
      title: objectBallPocketed ? 'Shot Made!' : 'Object Ball Still on Table',
      detail: objectBallPocketed
        ? 'Target object ball was pocketed cleanly.'
        : 'Target object ball was still detected on the felt.',
      distanceInches: null,
      distanceBallWidths: null,
      objectBallPocketed,
      cueBallFound: true,
      cueFelt,
      targetCenter: null,
      passed: objectBallPocketed,
    };
  }

  // Exact physical distance in meters -> inches and ball-widths!
  const dxM = (cueBall.u - targetZone.center.u) * spec.bedWidthM;
  const dyM = (cueBall.v - targetZone.center.v) * spec.bedHeightM;
  const distM = Math.hypot(dxM, dyM);
  const distInches = Number((distM / 0.0254).toFixed(1));
  const distBallWidths = Number((distM / spec.ballDiameterM).toFixed(1));

  const rxM = targetZone.rx * spec.bedWidthM;
  const ryM = targetZone.ry * spec.bedHeightM;
  const normEllip = (dxM / Math.max(0.01, rxM)) ** 2 + (dyM / Math.max(0.01, ryM)) ** 2;

  if (!objectBallPocketed) {
    return {
      verdict: 'miss',
      title: 'Missed Object Ball',
      detail: `Cue ball landed ${distInches}" (${distBallWidths} ball widths) from target center, but the ${firstTargetType}-ball stayed on the table.`,
      distanceInches: distInches,
      distanceBallWidths: distBallWidths,
      objectBallPocketed: false,
      cueBallFound: true,
      cueFelt,
      targetCenter: targetZone.center,
      passed: false,
    };
  }

  if (normEllip <= 0.32) {
    return {
      verdict: 'perfect',
      title: 'Bullseye · Perfect Shape!',
      detail: `Pocketed the ${firstTargetType}-ball and parked the cue ball ${distInches}" (${distBallWidths} balls) from dead center!`,
      distanceInches: distInches,
      distanceBallWidths: distBallWidths,
      objectBallPocketed: true,
      cueBallFound: true,
      cueFelt,
      targetCenter: targetZone.center,
      passed: true,
    };
  }

  if (normEllip <= 1.05) {
    return {
      verdict: 'in-zone',
      title: 'Great Shot · Inside Target Zone',
      detail: `Pocketed the ${firstTargetType}-ball and landed inside ${targetZone.label || 'the target zone'} (${distInches}" from center).`,
      distanceInches: distInches,
      distanceBallWidths: distBallWidths,
      objectBallPocketed: true,
      cueBallFound: true,
      cueFelt,
      targetCenter: targetZone.center,
      passed: true,
    };
  }

  if (normEllip <= 2.4) {
    return {
      verdict: 'close',
      title: 'Close · Slightly Outside Zone',
      detail: `Pocketed the ${firstTargetType}-ball, cue ball finished ${distInches}" (${distBallWidths} balls) from target center.`,
      distanceInches: distInches,
      distanceBallWidths: distBallWidths,
      objectBallPocketed: true,
      cueBallFound: true,
      cueFelt,
      targetCenter: targetZone.center,
      passed: false,
    };
  }

  return {
    verdict: 'miss',
    title: 'Off Position',
    detail: `Pocketed the ${firstTargetType}-ball, but cue ball rolled ${distInches}" (${distBallWidths} balls) away from target.`,
    distanceInches: distInches,
    distanceBallWidths: distBallWidths,
    objectBallPocketed: true,
    cueBallFound: true,
    cueFelt,
    targetCenter: targetZone.center,
    passed: false,
  };
}

// ---------- Synthetic Realistic Skewed Demo Table Photo Generator ----------

/**
 * Generates a realistic skewed perspective photo of a pool table (simulating standing
 * beside a league table holding your phone at an angle) so users can test the full
 * homography warp, ball detector, and real-to-virtual crossfade in 1 tap!
 */
export function createDemoSkewedTablePhoto(): {
  dataUrl: string;
  width: number;
  height: number;
  corners: QuadCorners;
} {
  const W = 960;
  const H = 640;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  // Dim pool hall floor backdrop
  const bg = ctx.createRadialGradient(W * 0.5, H * 0.35, 80, W * 0.5, H * 0.5, W * 0.72);
  bg.addColorStop(0, '#2a221d');
  bg.addColorStop(1, '#110f12');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Realistic oblique perspective quad (phone held at ~38 deg elevation off to the side)
  const feltQuad: QuadCorners = [
    { x: 175, y: 158 }, // TL
    { x: 795, y: 132 }, // TR
    { x: 888, y: 505 }, // BR
    { x: 82, y: 525 },  // BL
  ];

  // Outer wood rails (expanded quad)
  const expand = (pt: ImagePoint, dx: number, dy: number) => ({ x: pt.x + dx, y: pt.y + dy });
  const outerQuad: QuadCorners = [
    expand(feltQuad[0], -36, -30),
    expand(feltQuad[1], 36, -30),
    expand(feltQuad[2], 44, 40),
    expand(feltQuad[3], -44, 40),
  ];

  // Wood frame
  ctx.beginPath();
  ctx.moveTo(outerQuad[0].x, outerQuad[0].y);
  ctx.lineTo(outerQuad[1].x, outerQuad[1].y);
  ctx.lineTo(outerQuad[2].x, outerQuad[2].y);
  ctx.lineTo(outerQuad[3].x, outerQuad[3].y);
  ctx.closePath();
  const wood = ctx.createLinearGradient(0, 100, 0, 560);
  wood.addColorStop(0, '#6a260e');
  wood.addColorStop(0.5, '#4c1808');
  wood.addColorStop(1, '#3b1206');
  ctx.fillStyle = wood;
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = '#240b03';
  ctx.stroke();

  // Inner tournament-blue felt with realistic overhead lamp gradient
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(feltQuad[0].x, feltQuad[0].y);
  ctx.lineTo(feltQuad[1].x, feltQuad[1].y);
  ctx.lineTo(feltQuad[2].x, feltQuad[2].y);
  ctx.lineTo(feltQuad[3].x, feltQuad[3].y);
  ctx.closePath();
  ctx.clip();

  const clothGrad = ctx.createRadialGradient(W * 0.49, H * 0.46, 40, W * 0.5, H * 0.52, W * 0.52);
  clothGrad.addColorStop(0, '#2269a8');
  clothGrad.addColorStop(0.65, '#19558d');
  clothGrad.addColorStop(1, '#123e6b');
  ctx.fillStyle = clothGrad;
  ctx.fillRect(0, 0, W, H);

  // Subtle woven felt grain
  ctx.fillStyle = 'rgba(255,255,255,0.025)';
  for (let i = 0; i < 600; i++) {
    ctx.fillRect((i * 173) % W, (i * 97) % H, 2, 1);
  }

  // Compute forward homography from normalized felt (0..1, 0..1) -> skewed photo coords
  const unitRect: QuadCorners = [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ];
  const Hfwd = computeHomography(unitRect, feltQuad)!;

  // Faint head string
  const hsTop = applyHomography(Hfwd, { x: 0.25, y: 0 });
  const hsBot = applyHomography(Hfwd, { x: 0.25, y: 1 });
  ctx.beginPath();
  ctx.moveTo(hsTop.x, hsTop.y);
  ctx.lineTo(hsBot.x, hsBot.y);
  ctx.strokeStyle = 'rgba(255,255,255,0.18)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Draw 6 dark pocket cutouts at the corners/sides
  const pocketNorms: ImagePoint[] = [
    { x: 0, y: 0 }, { x: 0.5, y: 0 }, { x: 1, y: 0 },
    { x: 0, y: 1 }, { x: 0.5, y: 1 }, { x: 1, y: 1 },
  ];
  for (const pn of pocketNorms) {
    const pp = applyHomography(Hfwd, pn);
    ctx.beginPath();
    ctx.arc(pp.x, pp.y, 17, 0, Math.PI * 2);
    ctx.fillStyle = '#090a0d';
    ctx.fill();
  }

  // Draw 5 realistic pool balls (Cue, 1-Yellow, 3-Red, 8-Black, 10-Blue Stripe) with shadows & highlights
  const demoBalls: Array<{ u: number; v: number; color: string; stripe?: boolean; isCue?: boolean }> = [
    { u: 0.26, v: 0.58, color: '#f7f4ec', isCue: true },
    { u: 0.56, v: 0.34, color: '#f5c400' },
    { u: 0.72, v: 0.26, color: '#d61f1f' },
    { u: 0.64, v: 0.72, color: '#16161a' },
    { u: 0.42, v: 0.24, color: '#0b4fa8', stripe: true },
  ];

  for (const b of demoBalls) {
    const p = applyHomography(Hfwd, { x: b.u, y: b.v });
    // Perspective foreshortening: closer to bottom = slightly larger radius
    const r = 9.5 + b.v * 3.8;

    // Grounded shadow
    ctx.beginPath();
    ctx.ellipse(p.x + 2.5, p.y + 3.5, r * 1.04, r * 0.85, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
    ctx.fill();

    // Ball body
    ctx.save();
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.clip();
    if (b.stripe) {
      ctx.fillStyle = '#faf7ef';
      ctx.fillRect(p.x - r, p.y - r, r * 2, r * 2);
      ctx.fillStyle = b.color;
      ctx.fillRect(p.x - r, p.y - r * 0.46, r * 2, r * 0.92);
    } else {
      ctx.fillStyle = b.color;
      ctx.fillRect(p.x - r, p.y - r, r * 2, r * 2);
    }
    // White number dot on non-cue balls
    if (!b.isCue) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * 0.36, 0, Math.PI * 2);
      ctx.fillStyle = '#faf7ef';
      ctx.fill();
    }
    // Specular overhead lamp highlight
    ctx.beginPath();
    ctx.arc(p.x - r * 0.3, p.y - r * 0.32, r * 0.22, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.75)';
    ctx.fill();
    ctx.restore();
  }

  ctx.restore();

  return {
    dataUrl: canvas.toDataURL('image/jpeg', 0.92),
    width: W,
    height: H,
    corners: feltQuad,
  };
}
