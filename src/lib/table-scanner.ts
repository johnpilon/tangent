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
  /** Some corners lie outside the photo: they were extended from the cushion lines that are visible */
  partial?: boolean;
  /**
   * Which pair of sides carries the side pockets (= the long rails), read from the notches the
   * pockets cut into the cloth: 0 = sides [0-1] and [2-3], 1 = sides [1-2] and [3-0].
   * Absent when the pockets could not be told apart.
   */
  longRailEdge?: 0 | 1;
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
  groupOnly?: boolean;
  id: string;
  ballType: BallType;
  u: number;
  v: number;
  confidence: number;
  meanRgb: [number, number, number];
  /**
   * How well this detection matches every pool ball identity (0 = best match, < 35 plausible,
   * > 55 clear mismatch). Lets AR tell "probably the 15 seen at a glancing angle" from
   * "definitely the 8".
   */
  typeCosts?: Partial<Record<BallType, number>>;
  /** 0..1: how much the ball shows the two-tone look of a stripe */
  isStripeLikelihood?: number;
  /** Close visual matches to offer during capture review, in order. */
  alternatives?: BallType[];
  needsReview?: boolean;
  poolSet?: 'standard' | 'tv';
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
 * Long rails have a side pocket halfway along, short rails do not. Look for the bite each side
 * pocket takes out of the cloth at the (perspective-correct) middle of every edge.
 */
function findLongRailEdge(
  corners: readonly ImagePoint[],
  compId: Int32Array,
  comp: number,
  gw: number,
  gh: number
): 0 | 1 | undefined {
  const centre = intersectLines(
    lineFromTwoPoints(corners[0], corners[2]),
    lineFromTwoPoints(corners[1], corners[3])
  );
  if (!centre) return undefined;

  const scores: Array<number | null> = [];
  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    const c = corners[(i + 2) % 4];
    const d = corners[(i + 3) % 4];
    const edge = lineFromTwoPoints(a, b);
    // The two neighbouring sides meet at the vanishing point of the "across" direction
    const vanish = intersectLines(lineFromTwoPoints(a, d), lineFromTwoPoints(b, c));
    const across = vanish
      ? lineFromTwoPoints(centre, vanish)
      : lineFromTwoPoints(centre, { x: centre.x + (d.x - a.x), y: centre.y + (d.y - a.y) });
    const mid = intersectLines(edge, across);
    if (!mid) {
      scores.push(null);
      continue;
    }
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const toCentre = Math.hypot(centre.x - mid.x, centre.y - mid.y) || 1;
    const inX = (centre.x - mid.x) / toCentre;
    const inY = (centre.y - mid.y) / toCentre;
    const r = Math.max(2, len * 0.024);
    const px = mid.x + inX * r * 0.7;
    const py = mid.y + inY * r * 0.7;
    if (px < r || py < r || px > gw - 1 - r || py > gh - 1 - r) {
      scores.push(null); // middle of this side is not in the picture
      continue;
    }
    let total = 0;
    let missing = 0;
    const ri = Math.ceil(r);
    for (let dy = -ri; dy <= ri; dy++) {
      for (let dx = -ri; dx <= ri; dx++) {
        if (dx * dx + dy * dy > r * r) continue;
        const x = Math.round(px + dx);
        const y = Math.round(py + dy);
        total++;
        if (compId[y * gw + x] !== comp) missing++;
      }
    }
    scores.push(total > 0 ? missing / total : null);
  }

  const pairScore = (i: number): number | null => {
    const s1 = scores[i];
    const s2 = scores[i + 2];
    if (s1 === null && s2 === null) return null;
    return Math.max(s1 ?? 0, s2 ?? 0);
  };
  const p0 = pairScore(0);
  const p1 = pairScore(1);
  if (p0 === null || p1 === null) return undefined;
  if (p0 >= 0.35 && p1 <= p0 * 0.5) return 0;
  if (p1 >= 0.35 && p0 <= p1 * 0.5) return 1;
  return undefined;
}

/**
 * Table that runs off the photo: find the straight cushion edges that ARE visible (ignoring the
 * stretches where the cloth simply hits the frame border) and intersect them. Needs all four
 * edges to show at least partly; corners may land outside the picture.
 */
function solveQuadFromVisibleEdges(
  compId: Int32Array,
  comp: number,
  compSize: number,
  gw: number,
  gh: number
): { corners: ImagePoint[]; confidence: number; fillRatio: number; visibleArea: number } | null {
  // Flood the background in from the frame so holes left by balls are not mistaken for edges
  const outside = new Uint8Array(gw * gh);
  const queue = new Int32Array(gw * gh);
  let head = 0;
  let tail = 0;
  const seed = (i: number) => {
    if (!outside[i] && compId[i] !== comp) {
      outside[i] = 1;
      queue[tail++] = i;
    }
  };
  for (let x = 0; x < gw; x++) {
    seed(x);
    seed((gh - 1) * gw + x);
  }
  for (let y = 0; y < gh; y++) {
    seed(y * gw);
    seed(y * gw + gw - 1);
  }
  while (head < tail) {
    const cur = queue[head++];
    const cx = cur % gw;
    const cy = (cur - cx) / gw;
    if (cx > 0) seed(cur - 1);
    if (cx < gw - 1) seed(cur + 1);
    if (cy > 0) seed(cur - gw);
    if (cy < gh - 1) seed(cur + gw);
  }

  let sumX = 0;
  let sumY = 0;
  let count = 0;
  const pts: ImagePoint[] = [];
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      const idx = y * gw + x;
      if (compId[idx] !== comp) continue;
      sumX += x;
      sumY += y;
      count++;
      if (x < 3 || y < 3 || x > gw - 4 || y > gh - 4) continue; // glued to the frame: not an edge
      if (outside[idx - 1] || outside[idx + 1] || outside[idx - gw] || outside[idx + gw]) {
        pts.push({ x, y });
      }
    }
  }
  if (count === 0 || pts.length < 40) return null;
  const cenX = sumX / count;
  const cenY = sumY / count;
  const diag = Math.hypot(gw, gh);

  // Sequential RANSAC (fixed seed: same photo -> same answer)
  let rng = 0x2f6e2b1;
  const rnd = () => {
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
    return rng / 4294967296;
  };
  const minSupport = Math.max(10, pts.length * 0.05);
  const found: Array<{ line: Line2D; support: number }> = [];
  let remaining = pts;

  for (let round = 0; round < 7 && found.length < 4 && remaining.length >= minSupport; round++) {
    let best: Line2D | null = null;
    let bestCount = 0;
    for (let it = 0; it < 240; it++) {
      const a = remaining[Math.floor(rnd() * remaining.length)];
      const b = remaining[Math.floor(rnd() * remaining.length)];
      if (Math.hypot(a.x - b.x, a.y - b.y) < diag * 0.05) continue;
      const ln = lineFromTwoPoints(a, b);
      let c = 0;
      for (let i = 0; i < remaining.length; i++) {
        const p = remaining[i];
        if (Math.abs(ln.nx * p.x + ln.ny * p.y + ln.d) < 1.3) c++;
      }
      if (c > bestCount) {
        bestCount = c;
        best = ln;
      }
    }
    if (!best || bestCount < minSupport) break;

    const candidate: Line2D = best;
    const inliers = remaining.filter(
      (p) => Math.abs(candidate.nx * p.x + candidate.ny * p.y + candidate.d) < 2
    );
    let line = fitLineRobust(inliers, candidate);
    // Outward normal: the cloth centroid sits on the negative side
    if (line.nx * cenX + line.ny * cenY + line.d > 0) {
      line = { nx: -line.nx, ny: -line.ny, d: -line.d };
    }
    remaining = remaining.filter((p) => Math.abs(line.nx * p.x + line.ny * p.y + line.d) >= 3);

    // The visible stretch must be long enough to trust its direction
    let tMin = Infinity;
    let tMax = -Infinity;
    for (const p of inliers) {
      const t = -line.ny * p.x + line.nx * p.y;
      if (t < tMin) tMin = t;
      if (t > tMax) tMax = t;
    }
    if (tMax - tMin < diag * 0.1) continue;

    // Same cushion found twice (e.g. either side of a side pocket)?
    const duplicate = found.some((f) => {
      const dot = f.line.nx * line.nx + f.line.ny * line.ny;
      const gap = Math.abs(
        f.line.nx * cenX + f.line.ny * cenY + f.line.d - (line.nx * cenX + line.ny * cenY + line.d)
      );
      return dot > 0.96 && gap < diag * 0.05;
    });
    if (duplicate) continue;
    found.push({ line, support: inliers.length });
  }
  if (found.length < 4) return null;

  // Walk the four edges clockwise by the direction their outward normals point
  found.sort(
    (a, b) => Math.atan2(a.line.ny, a.line.nx) - Math.atan2(b.line.ny, b.line.nx)
  );
  const corners: ImagePoint[] = [];
  for (let i = 0; i < 4; i++) {
    const l1 = found[i].line;
    const l2 = found[(i + 1) % 4].line;
    const sinAngle = Math.abs(l1.nx * l2.ny - l1.ny * l2.nx);
    if (sinAngle < 0.2) return null; // neighbouring edges nearly parallel
    const inter = intersectLines(l1, l2);
    if (!inter) return null;
    if (inter.x < -2.5 * gw || inter.x > 3.5 * gw || inter.y < -2.5 * gh || inter.y > 3.5 * gh) {
      return null;
    }
    corners.push(inter);
  }

  // Convex, and at least two real corners actually in the picture
  let inFrame = 0;
  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    const c = corners[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (cross <= 0) return null;
    if (a.x >= 0 && a.x <= gw - 1 && a.y >= 0 && a.y <= gh - 1) inFrame++;
  }
  if (inFrame < 2) return null;

  // How well does the quad explain the cloth we can see?
  const inQuad = (x: number, y: number) => {
    for (let i = 0; i < 4; i++) {
      const l = found[i].line;
      if (l.nx * x + l.ny * y + l.d > 1.5) return false;
    }
    return true;
  };
  let visibleArea = 0;
  let clothInside = 0;
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      const isComp = compId[y * gw + x] === comp;
      if (inQuad(x, y)) {
        visibleArea++;
        if (isComp) clothInside++;
      }
    }
  }
  if (visibleArea < gw * gh * 0.08) return null;
  const fillRatio = Math.min(1, clothInside / visibleArea);
  const containment = clothInside / compSize;
  if (containment < 0.9) return null;
  const supportSum = found.reduce((acc, f) => acc + f.support, 0);
  const coverage = Math.min(1, supportSum / Math.max(40, pts.length * 0.6));
  const confidence = Number((0.45 * fillRatio + 0.55 * coverage).toFixed(2)) * 0.95;
  return { corners, confidence, fillRatio, visibleArea };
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
            // Cushion tops sit in the lamp's shadow in a dim room: accept much darker cloth there,
            // but only if it is still strongly cloth-coloured (pocket holes are dark AND greyish)
            pv > (ps >= clothS * 0.75 ? Math.max(0.05, clothV * 0.18) : Math.max(0.1, clothV * 0.32)) &&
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
  let bestCompWidth = 0;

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
        bestCompWidth = maxX - minX + 1;
      }
    }
  }

  // A table viewed from the long rail can fill a portrait phone's width
  // while most of the frame is floor and ceiling. Keep the full area
  // requirement for smaller patches of colour and landscape shots.
  const minTableArea = 0.08 * gw * (bestCompWidth >= gw * 0.7 ? Math.min(gw, gh) : gh);
  if (bestComp === 0 || bestCompSize < minTableArea) {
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
  if (approxArea < minTableArea) {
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
      refinedGrid.push({ x: inter.x, y: inter.y });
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
  // A table that is fully in view never has cloth on the very edge of the photo
  const clipped =
    borderPts > boundary.length * 0.1 ||
    frameTouch >= Math.max(4, Math.round((gw + gh) * 0.012)) ||
    cornersOnBorder >= 2;

  if (clipped) {
    // The table does not fit in the photo. If all four cushion edges are still partly visible,
    // extend them to where they meet: the pockets, even the ones outside the picture.
    const ext = solveQuadFromVisibleEdges(compId, bestComp, bestCompSize, gw, gh);
    if (ext) {
      const extCorners = orderQuadClockwise([
        { x: ext.corners[0].x * invScaleX, y: ext.corners[0].y * invScaleY },
        { x: ext.corners[1].x * invScaleX, y: ext.corners[1].y * invScaleY },
        { x: ext.corners[2].x * invScaleX, y: ext.corners[2].y * invScaleY },
        { x: ext.corners[3].x * invScaleX, y: ext.corners[3].y * invScaleY },
      ]);
      return {
        corners: extCorners,
        longRailEdge: findLongRailEdge(
          extCorners.map((c) => ({ x: c.x / invScaleX, y: c.y / invScaleY })),
          compId,
          bestComp,
          gw,
          gh
        ),
        confidence: ext.confidence,
        autoDetected: ext.confidence >= 0.55,
        clipped: false,
        partial: true,
        clothRgb,
        fillRatio: ext.fillRatio,
        areaFrac: ext.visibleArea / (gw * gh),
      };
    }
  }

  return {
    corners: ordered,
    longRailEdge: findLongRailEdge(
      ordered.map((c) => ({ x: c.x / invScaleX, y: c.y / invScaleY })),
      compId,
      bestComp,
      gw,
      gh
    ),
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
  /** Exposure-independent summary used to name the ball (see summariseBallColour) */
  tone?: BallTone;
}

/**
 * How a ball looks, in terms that survive dim bars and blown-out phone cameras: everything is
 * measured relative to the ball's own brightest and most colourful pixels.
 */
export interface BallTone {
  /** Median brightness (0-1) of the whole disc */
  vMed: number;
  /** Median saturation of the lit part of the ball */
  sMed: number;
  /** 90th percentile saturation: how colourful its most colourful part is */
  sHi: number;
  /** Hue / saturation / brightness of the colourful part only (ignores highlights and numbers) */
  hue: number;
  sTop: number;
  vTop: number;
  /** Two-tone test: share of lit pixels in the pale group, how far apart the groups are, and how cleanly they split */
  paleFrac: number;
  paleSat: number;
  toneGap: number;
  split: number;
  /**
   * Share of the ball's outer rim that is strongly coloured. A stripe with a white cap pointing
   * at the camera looks white in the middle but keeps a coloured rim; a cue ball does not.
   */
  rimColourFrac: number;
  /** Brightness of the ball's brightest part (90th percentile) */
  vHi: number;
  /**
   * Share of the ball's upper part that is far darker than its brightest part. Lamps light a ball
   * from above, so a white ball is bright up there; a dark band or a dark body is not.
   */
  darkTopFrac: number;
  /**
   * Share of the ball's lit pixels that are clearly coloured (not white/cream, not cloth). Even a
   * pale tan or pink band seen cap-on shows here; a cue ball barely registers.
   */
  colourFrac: number;
  /**
   * The ball without its white: share of the disc that is neither white (number circle, stripe
   * cap, highlight) nor cloth, and the median brightness of that part. On an 8-ball drawn with a
   * big number circle the whole-disc median lands on grey; its body is still black.
   */
  bodyFrac: number;
  vBody: number;
  /** The same share over the upper part of the ball only, where a lamp leaves no shadow */
  bodyTopFrac: number;
  /** Raw samples laid out around the ball, for the stripe test (which needs the cue ball's white first) */
  px: {
    h: Float32Array;
    s: Float32Array;
    /** Brightness relative to the ball's brightest part (1 = as bright as its white / highlight) */
    v: Float32Array;
    sector: Uint8Array;
    /** Distance from the ball centre, 0 (centre) to 1 (silhouette edge) */
    rad: Float32Array;
    total: number;
  };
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
  // How far a shadow may drift from the cloth's hue. A deep shadow is noisy and gets the full
  // allowance; something only a little darker than the cloth has no excuse for a different hue,
  // and that is how a green ball on blue-green cloth (or blue on blue) is told from a shadow.
  const dHue = hueDiff(ph, cloth.h);
  const ratio = cloth.v > 0.02 ? pv / cloth.v : 1;
  const depth = Math.max(0, Math.min(1, (0.68 - ratio) / 0.28));
  const hueTol = 12 + (Math.max(12, hueThresh) - 12) * depth;
  let isClothShadow =
    cloth.s > 0.18 && ps > 0.18 && dHue < hueTol && pv < cloth.v && pv > cloth.v * 0.28;
  if (!isClothShadow && clothNorm2 > 100 && pv > 0.14) {
    const k = (r * cloth.r + g * cloth.g + b * cloth.b) / clothNorm2;
    // k < 1: cloth in shadow. k > 1: the same cloth under a brighter patch of lamp light.
    if (k >= 0.26 && k <= 1.45) {
      const resid = Math.hypot(r - k * cloth.r, g - k * cloth.g, b - k * cloth.b);
      const tol = k > 1 ? Math.max(22, hueThresh) : hueTol;
      if (resid < 19 && (cloth.s < 0.18 || dHue < tol)) {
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

/**
 * A pixel with the room's white balance applied: gains [gR, gG, gB] that turn the lamp-lit white
 * of this picture neutral.
 *
 * The gains undo the colour of the lamp, and only what the lamp lights wears that colour. The
 * underside of a ball is lit by the cloth instead, and lifting its blue as if it were cream turns
 * the bottom of a white ball blue: a cue ball that reads as a blue stripe. So a pixel takes the
 * gains by how much of the lamp's cast it shows. As warm as the lamp-lit white or warmer (cream,
 * yellow, orange, red, pink paint): all of them. No warmth at all (cloth light, a green or blue
 * ball, the cloth itself): none. The same holds mirrored for a cool light.
 */
export function balancePixel(
  r: number,
  g: number,
  b: number,
  gains: readonly [number, number, number]
): [number, number, number] {
  const [gR, gG, gB] = gains;
  let share = 1;
  if (gB > 1) {
    // Blue as a share of red on the lamp-lit white, from the gain that levels them
    const white = Math.min(0.97, 0.94 / gB);
    share = Math.max(0, Math.min(1, (1 - b / Math.max(1, r)) / (1 - white)));
  } else if (gR > 1) {
    const white = Math.min(0.97, 1 / gR);
    share = Math.max(0, Math.min(1, (1 - r / Math.max(1, b)) / (1 - white)));
  }
  return [
    Math.min(255, r * (1 + (gR - 1) * share)),
    Math.min(255, g * (1 + (gG - 1) * share)),
    Math.min(255, b * (1 + (gB - 1) * share)),
  ];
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
  expectedArea: number,
  /** Hue of the cloth here, so cloth showing at the very edge of the ball is not read as ball colour */
  clothHue?: number,
  /** Brightness of the cloth here (0-1), so cloth caught inside the disc is not read as a dark band */
  clothV?: number,
  /** Optional Von Kries RGB white-balance gains [gR, gG, gB] to cancel warm/cool room lighting */
  wbGains?: readonly [number, number, number]
): RawCandidate | null {
  const rScan = Math.max(3, Math.floor(radius * 0.84));
  let sumR = 0, sumG = 0, sumB = 0, total = 0;
  let whiteCount = 0;
  let darkCount = 0;
  let colorSin = 0, colorCos = 0, colorS = 0, colorV = 0, colorCount = 0;
  const hs: number[] = [];
  const ss: number[] = [];
  const vs: number[] = [];
  const offs: number[] = [];

  for (let dy = -rScan; dy <= rScan; dy++) {
    const py = Math.round(cy + dy);
    if (py < 0 || py >= h) continue;
    for (let dx = -rScan; dx <= rScan; dx++) {
      if (dx * dx + dy * dy > rScan * rScan) continue;
      const px = Math.round(cx + dx);
      if (px < 0 || px >= w) continue;
      const pIdx = (py * w + px) * 4;
      let r = pixels[pIdx];
      let g = pixels[pIdx + 1];
      let b = pixels[pIdx + 2];
      if (wbGains) [r, g, b] = balancePixel(r, g, b, wbGains);
      sumR += r;
      sumG += g;
      sumB += b;
      total++;

      const [ph, ps, pv] = rgbToHsv(r, g, b);
      hs.push(ph);
      ss.push(ps);
      vs.push(pv);
      offs.push(dx, dy);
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

  // Extra ring out to the true silhouette, only for the stripe test: a stripe's white caps sit
  // right at the outer rim of the ball (and on a 7ft table scanned under the 8ft setting, the
  // ball extends ~13% past the nominal 8ft radius!). Only non-cloth pixels enter this ring.
  const rWide = Math.max(rScan + 1, Math.round(radius * 1.14));
  const ring: number[] = [];
  for (let dy = -rWide; dy <= rWide; dy++) {
    const py = Math.round(cy + dy);
    if (py < 0 || py >= h) continue;
    for (let dx = -rWide; dx <= rWide; dx++) {
      const d2 = dx * dx + dy * dy;
      if (d2 <= rScan * rScan || d2 > rWide * rWide) continue;
      const px = Math.round(cx + dx);
      if (px < 0 || px >= w) continue;
      const pIdx = (py * w + px) * 4;
      const [ringR, ringG, ringB] = wbGains
        ? balancePixel(pixels[pIdx], pixels[pIdx + 1], pixels[pIdx + 2], wbGains)
        : [pixels[pIdx], pixels[pIdx + 1], pixels[pIdx + 2]];
      const [ph, ps, pv] = rgbToHsv(ringR, ringG, ringB);
      // Exclude LIT cloth around the ball's outer rim, but keep dark same-hue ball rims
      // (e.g. a dark green 6-ball on green/teal cloth) so a small top highlight/number circle
      // does not make the rim read as 100% white (which turns solid 6 into striped 14!).
      if (
        clothHue !== undefined &&
        ps > 0.2 &&
        hueDiff(ph, clothHue) < 28 &&
        (clothV === undefined || pv >= clothV * 0.68)
      ) {
        continue;
      }
      ring.push(ph, ps, pv, dx, dy);
    }
  }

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
    tone: summariseBallColour(hs, ss, vs, offs, rWide, ring, clothHue, clothV),
  };
}

const STRIPE_SECTORS = 12;

function summariseBallColour(
  hs: number[],
  ss: number[],
  vs: number[],
  offs: number[],
  /** Radius of the widest sample (the silhouette edge) */
  rWide: number,
  /** Samples between the colour disc and the silhouette: h, s, v, dx, dy repeated */
  ring: number[],
  clothHue?: number,
  clothV?: number
): BallTone {
  const n = vs.length;
  const sortedV = [...vs].sort((a, b) => a - b);
  const vMed = sortedV[n >> 1];
  const vHi = sortedV[Math.min(n - 1, Math.floor(n * 0.9))];

  // "Lit" pixels: skip the ball's own shadowed underside, where colour is unreliable
  const litS: number[] = [];
  const pxH: number[] = [];
  const pxS: number[] = [];
  const pxV: number[] = [];
  const pxSector: number[] = [];
  const pxRad: number[] = [];
  const vScale = vHi > 0.02 ? 1 / vHi : 0;
  const addSample = (hh: number, sv: number, vv: number, dx: number, dy: number) => {
    let ang = Math.atan2(dy, dx);
    if (ang < 0) ang += Math.PI * 2;
    pxH.push(hh);
    pxS.push(sv);
    pxV.push(Math.min(1.5, vv * vScale));
    pxSector.push(Math.min(STRIPE_SECTORS - 1, Math.floor((ang / (Math.PI * 2)) * STRIPE_SECTORS)));
    pxRad.push(Math.min(1, Math.hypot(dx, dy) / Math.max(1, rWide)));
  };
  // How much of the upper part of the ball is dark (see BallTone.darkTopFrac)
  let topCount = 0;
  let topDark = 0;
  for (let i = 0; i < n; i++) {
    const dx = offs[i * 2];
    const dy = offs[i * 2 + 1];
    const rNorm = Math.hypot(dx, dy) / Math.max(1, rWide);
    // The whole disc goes to the stripe test: in a dim room a purple or green band is far darker
    // than the white beside it, and must not be mistaken for the ball's shadowed underside.
    addSample(hs[i], ss[i], vs[i], dx, dy);
    if (dy <= rWide * 0.05) {
      topCount++;
      // Lit cloth caught at the OUTER RIM of a slightly misplaced disc is not a dark band
      // (never discard the interior of a green 6/14 ball on green cloth or blue 2/10 on blue cloth!)
      const litCloth =
        rNorm >= 0.78 &&
        clothHue !== undefined &&
        ss[i] > 0.22 &&
        hueDiff(hs[i], clothHue) < 22 &&
        vs[i] >= (clothV ?? 0) * 0.65;
      if (vs[i] < vHi * 0.4 && !litCloth) topDark++;
    }
    if (vs[i] < vHi * 0.6) continue;
    litS.push(ss[i]);
  }
  const darkTopFrac = topCount >= 8 ? topDark / topCount : 0;
  // The ball without its white (see BallTone.bodyFrac)
  const bodyVs: number[] = [];
  let ballCount = 0;
  let ballTop = 0;
  let bodyTop = 0;
  for (let i = 0; i < n; i++) {
    const rNorm = Math.hypot(offs[i * 2], offs[i * 2 + 1]) / Math.max(1, rWide);
    const clothLike =
      rNorm >= 0.78 &&
      clothHue !== undefined &&
      ss[i] > 0.22 &&
      hueDiff(hs[i], clothHue) < 22 &&
      vs[i] >= (clothV ?? 0) * 0.65;
    if (clothLike) continue;
    const upper = offs[i * 2 + 1] <= rWide * 0.05;
    ballCount++;
    if (upper) ballTop++;
    if (vs[i] >= vHi * 0.6 && ss[i] <= 0.3) continue;
    bodyVs.push(vs[i]);
    if (upper) bodyTop++;
  }
  const bodyTopFrac = ballTop >= 8 ? bodyTop / ballTop : 0;
  bodyVs.sort((a, b) => a - b);
  const bodyFrac = ballCount >= 8 ? bodyVs.length / ballCount : 0;
  const vBody = bodyVs.length > 0 ? bodyVs[bodyVs.length >> 1] : vMed;
  for (let i = 0; i + 4 < ring.length; i += 5) {
    // Outside the colour disc only lit samples: down here dark means shadow on the cloth
    if (ring[i + 2] < vHi * 0.6) continue;
    addSample(ring[i], ring[i + 1], ring[i + 2], ring[i + 3], ring[i + 4]);
  }
  // Clearly coloured share of the lit ball (cloth caught at the outer rim doesn't count,
  // while interior pixels always count so green balls on green cloth & blue on blue keep colour!)
  let litCount = 0;
  let colourCount = 0;
  const countColour = (hh: number, sv: number, vv: number, isOuterRim: boolean) => {
    if (vv < vHi * 0.4) return;
    litCount++;
    if (sv < 0.34) return;
    if (isOuterRim && clothHue !== undefined && hueDiff(hh, clothHue) < 22) return;
    colourCount++;
  };
  for (let i = 0; i < n; i++) {
    const rNorm = Math.hypot(offs[i * 2], offs[i * 2 + 1]) / Math.max(1, rWide);
    countColour(hs[i], ss[i], vs[i], rNorm >= 0.78);
  }
  for (let i = 0; i + 4 < ring.length; i += 5) {
    countColour(ring[i], ring[i + 1], ring[i + 2], true);
  }
  const colourFrac = litCount >= 8 ? colourCount / litCount : 0;

  litS.sort((a, b) => a - b);
  const m = Math.max(1, litS.length);
  const sMed = litS[m >> 1] ?? 0;
  const sHi = litS[Math.min(m - 1, Math.floor(m * 0.9))] ?? 0;

  // Body colour: the hue most of the saturated pixels share. Judged against the brightness of
  // those pixels themselves, not of the whole ball: on a dark ball (purple, blue, green, maroon in
  // a dim room) the white number circle is several times brighter than the body, and measuring
  // against it would throw the whole body away as "shadow".
  // Also scan non-cloth disc + inner-rim pixels down to vHi * 0.36 for sBandHi so a cap-on stripe
  // ball (whose white cap fills 65%+ of the lit disc while its coloured band wraps the lower rim)
  // measures the true band saturation and hue instead of reading its own white cap as its body!
  const rimMaxR = rWide * (0.95 / 1.14);
  const bandRingMaxR = rWide * 0.98;
  const bandS: number[] = [];
  for (let i = 0; i < n; i++) {
    if (vs[i] < Math.max(0.2, vHi * 0.36)) continue;
    const rNorm = Math.hypot(offs[i * 2], offs[i * 2 + 1]) / Math.max(1, rWide);
    if (rNorm >= 0.78 && clothHue !== undefined && ss[i] > 0.22 && hueDiff(hs[i], clothHue) < 26) {
      continue;
    }
    bandS.push(ss[i]);
  }
  for (let i = 0; i + 4 < ring.length; i += 5) {
    if (Math.hypot(ring[i + 3], ring[i + 4]) > bandRingMaxR) continue;
    if (ring[i + 2] < Math.max(0.24, vHi * 0.4)) continue;
    if (clothHue !== undefined && ring[i + 1] > 0.22 && hueDiff(ring[i], clothHue) < 26) continue;
    bandS.push(ring[i + 1]);
  }
  bandS.sort((a, b) => a - b);
  const sBandHi =
    bandS.length >= 8 ? bandS[Math.min(bandS.length - 1, Math.floor(bandS.length * 0.95))] : sHi;
  const capOnStripeBand = sMed < 0.28 && sBandHi > sHi + 0.14 && sBandHi >= 0.52;
  const sCut = capOnStripeBand
    ? Math.max(0.2, Math.max(sHi, sBandHi * 0.94) * 0.72)
    : Math.max(0.2, sHi * 0.62);
  const HUE_BINS = 24;
  const hueHist = new Float32Array(HUE_BINS);
  for (let i = 0; i < n; i++) {
    if (ss[i] < sCut || vs[i] < 0.05) continue;
    // Weighted by brightness: the lit side shows the true colour, the underside mirrors the cloth
    hueHist[Math.min(HUE_BINS - 1, Math.floor(hs[i] / (360 / HUE_BINS)))] += ss[i] * vs[i];
  }
  if (capOnStripeBand) {
    for (let i = 0; i + 4 < ring.length; i += 5) {
      if (Math.hypot(ring[i + 3], ring[i + 4]) > bandRingMaxR) continue;
      if (ring[i + 1] < sCut || ring[i + 2] < 0.18) continue;
      if (clothHue !== undefined && hueDiff(ring[i], clothHue) < 26) continue;
      hueHist[Math.min(HUE_BINS - 1, Math.floor(ring[i] / (360 / HUE_BINS)))] +=
        0.65 * ring[i + 1] * ring[i + 2];
    }
  }
  let peakBin = -1;
  let peakWeight = 0;
  for (let k = 0; k < HUE_BINS; k++) {
    const wgt =
      hueHist[k] + 0.6 * (hueHist[(k + 1) % HUE_BINS] + hueHist[(k + HUE_BINS - 1) % HUE_BINS]);
    if (wgt > peakWeight) {
      peakWeight = wgt;
      peakBin = k;
    }
  }
  let cs = 0, sn = 0, sumS = 0, sumV = 0, cnt = 0;
  if (peakBin >= 0) {
    const peakHue = (peakBin + 0.5) * (360 / HUE_BINS);
    const bodyIdx: number[] = [];
    const bodyV: number[] = [];
    for (let i = 0; i < n; i++) {
      if (ss[i] < sCut || vs[i] < 0.05 || hueDiff(hs[i], peakHue) > 34) continue;
      bodyIdx.push(i);
      bodyV.push(vs[i]);
    }
    bodyV.sort((a, b) => a - b);
    const vBody = bodyV[Math.min(bodyV.length - 1, Math.floor(bodyV.length * 0.9))] ?? vHi;
    // A channel at the sensor's ceiling has lost its true value, which drags the hue (a blown
    // orange turns yellow, a blown crimson turns pink). Where enough of the body is below the
    // ceiling, the colour is measured there.
    const CEILING = 0.985;
    let unclipped = 0;
    for (const i of bodyIdx) if (vs[i] >= vBody * 0.45 && vs[i] < CEILING) unclipped++;
    const skipClipped = unclipped >= Math.max(8, bodyIdx.length * 0.2);
    for (const i of bodyIdx) {
      if (vs[i] < vBody * 0.45) continue;
      if (skipClipped && vs[i] >= CEILING) continue;
      const rad = (hs[i] * Math.PI) / 180;
      cs += Math.cos(rad) * ss[i] * vs[i];
      sn += Math.sin(rad) * ss[i] * vs[i];
      sumS += ss[i];
      sumV += vs[i];
      cnt++;
    }
    if (capOnStripeBand && cnt < Math.max(6, n * 0.08)) {
      for (let i = 0; i + 4 < ring.length; i += 5) {
        if (Math.hypot(ring[i + 3], ring[i + 4]) > bandRingMaxR) continue;
        if (ring[i + 1] < sCut || ring[i + 2] < Math.max(0.22, vBody * 0.45)) continue;
        if (hueDiff(ring[i], peakHue) > 34) continue;
        const rad = (ring[i] * Math.PI) / 180;
        cs += Math.cos(rad) * ring[i + 1] * ring[i + 2];
        sn += Math.sin(rad) * ring[i + 1] * ring[i + 2];
        sumS += ring[i + 1];
        sumV += ring[i + 2];
        cnt++;
      }
    }
  }
  // Strongly coloured part of the ball's own rim (stay strictly inside 0.95 * rWide_nominal so
  // slightly wider stripe-cap samples can never pull surrounding cloth into cue exclusion!)
  let rcs = 0, rsn = 0, rSumS = 0, rSumV = 0, rCnt = 0, rLit = 0;
  for (let i = 0; i + 4 < ring.length; i += 5) {
    if (Math.hypot(ring[i + 3], ring[i + 4]) > rimMaxR) continue;
    if (ring[i + 2] < vHi * 0.45) continue;
    rLit++;
    if (ring[i + 1] < Math.max(0.42, sHi + 0.18)) continue;
    const rad = (ring[i] * Math.PI) / 180;
    rcs += Math.cos(rad) * ring[i + 1];
    rsn += Math.sin(rad) * ring[i + 1];
    rSumS += ring[i + 1];
    rSumV += ring[i + 2];
    rCnt++;
  }
  const rimColourFrac = rLit >= 6 ? rCnt / rLit : 0;
  // A ball that is white all through the middle takes its colour from the rim
  if (sMed < 0.28 && cnt < n * 0.1 && rCnt >= 4 && rimColourFrac >= 0.15) {
    cs = rcs;
    sn = rsn;
    sumS = rSumS;
    sumV = rSumV;
    cnt = rCnt;
  }
  let hue = (Math.atan2(sn, cs) * 180) / Math.PI;
  if (hue < 0) hue += 360;

  // Two-tone (stripe) test: best split of the lit saturations into a pale and a colourful group
  let paleFrac = 0, paleSat = 0, toneGap = 0, split = 0;
  if (litS.length >= 12) {
    const prefix = new Float64Array(litS.length + 1);
    for (let i = 0; i < litS.length; i++) prefix[i + 1] = prefix[i] + litS[i];
    const totalSum = prefix[litS.length];
    const mean = totalSum / litS.length;
    let varTotal = 0;
    for (let i = 0; i < litS.length; i++) varTotal += (litS[i] - mean) * (litS[i] - mean);
    varTotal /= litS.length;
    let bestBetween = 0;
    let bestK = 0;
    for (let k = 2; k < litS.length - 2; k++) {
      const w0 = k / litS.length;
      const m0 = prefix[k] / k;
      const m1 = (totalSum - prefix[k]) / (litS.length - k);
      const between = w0 * (1 - w0) * (m1 - m0) * (m1 - m0);
      if (between > bestBetween) {
        bestBetween = between;
        bestK = k;
      }
    }
    if (bestK > 0 && varTotal > 1e-6) {
      paleFrac = bestK / litS.length;
      paleSat = prefix[bestK] / bestK;
      toneGap = (totalSum - prefix[bestK]) / (litS.length - bestK) - paleSat;
      split = bestBetween / varTotal;
    }
  }

  return {
    vMed,
    sMed,
    sHi,
    hue,
    sTop: cnt > 0 ? sumS / cnt : 0,
    vTop: cnt > 0 ? sumV / cnt : vMed,
    paleFrac,
    paleSat,
    toneGap,
    split,
    rimColourFrac,
    vHi,
    darkTopFrac,
    colourFrac,
    bodyFrac,
    vBody,
    bodyTopFrac,
    px: {
      h: Float32Array.from(pxH),
      s: Float32Array.from(pxS),
      v: Float32Array.from(pxV),
      sector: Uint8Array.from(pxSector),
      rad: Float32Array.from(pxRad),
      total: n,
    },
  };
}

/**
 * 0 = solid, 1 = stripe.
 *
 * A stripe is half white. How that shows depends on which way the ball happens to face:
 *  - band towards the camera: white caps on two opposite sides of the rim;
 *  - a cap towards the camera: a big white middle with colour round the edge;
 *  - in between: one wide white cap and plenty of white overall.
 * A solid shows white only as a small number circle and a lamp highlight.
 * `white` describes the cue ball in this light, so cream-under-bar-lights still counts as white.
 * White has to be bright as well as colourless, and the ball's colour counts however dark it is
 * (a purple or green band in a dim room is nearly black next to the white beside it).
 * Pixels that are neither (cloth showing at the edge, white in shade) are ignored.
 */
function stripeScore(tone: BallTone, white: { s: number; hue: number } | null): number {
  const { h, s, v, sector, rad } = tone.px;
  const neutralS = 0.24;
  const tinted = white !== null && white.s > 0.2;
  // Scene white (e.g. warm cream cue ball under bar lights or vivid mobile camera profile):
  // allow up to white.s + 0.18 (capped at 0.44) when the pixel matches scene white / warm ivory.
  const sceneWhiteS = white ? Math.min(0.44, Math.max(neutralS, white.s + 0.18)) : 0.28;
  // Under warm light "white" is itself tinted, so a pale pixel of another hue is ball colour.
  const colourMin = tinted ? 0.15 : neutralS;
  // Relative contrast against a richly saturated coloured band (yellow 9, orange 13, maroon/tan 15,
  // red 11): even under vivid phone camera profiles where a warm cream cap sits at s=0.35..0.48,
  // it is still dramatically paler than the ball's own saturated band (sTop - s >= 0.22)!
  const relPaleCapMax =
    tone.sTop >= 0.46
      ? Math.min(0.5, Math.max(sceneWhiteS, Math.min(tone.sTop * 0.62, tone.sTop - 0.22)))
      : sceneWhiteS;
  const secWhite = new Float32Array(STRIPE_SECTORS);
  const secAll = new Float32Array(STRIPE_SECTORS);
  let whiteCount = 0;
  let colourCount = 0;
  let rimWhiteCount = 0;
  let rimTotalCount = 0;
  let litInterior = 0;
  let unexplained = 0;
  let glareWhite = 0;
  let topWhite = 0;
  for (let i = 0; i < s.length; i++) {
    let isWhite = v[i] >= 0.6 && s[i] <= neutralS;
    // Scene-matched warm/cool white (including warm ivory stripe caps on pastel pink 12 whose
    // cream hue ~35-55 deg differs cleanly from pink ~345 deg!)
    if (!isWhite && v[i] >= 0.66 && s[i] <= sceneWhiteS) {
      const matchesSceneTint = tinted && hueDiff(h[i], white!.hue) <= 30;
      const warmIvoryOffBallHue =
        h[i] >= 16 && h[i] <= 68 && hueDiff(h[i], tone.hue) >= 26;
      if (matchesSceneTint || warmIvoryOffBallHue || (!tinted && s[i] <= 0.28)) {
        isWhite = true;
      }
    }
    // Relative-contrast pale stripe cap on richly coloured balls (9 yellow, 13 orange, 15 tan/maroon):
    // catches warm-ivory or cool-white caps on the rim and cap face whenever the pixel is genuinely
    // bright (raw V >= 0.55) and dramatically paler than the ball's band, without mistaking a dim
    // same-hue specular halo on a dark green 6 or solid orange 5 for a stripe!
    const rawV = v[i] * tone.vHi;
    const warmCapHue = h[i] >= 20 && h[i] <= 72;
    const offBallHue = tone.vMed >= 0.48 && hueDiff(h[i], tone.hue) >= 24 && (warmCapHue || s[i] <= 0.34);
    const strongWarmCapContrast = warmCapHue && tone.sTop - s[i] >= 0.32;
    if (
      !isWhite &&
      v[i] >= 0.66 &&
      rawV >= 0.55 &&
      s[i] <= relPaleCapMax &&
      tone.sTop - s[i] >= 0.2 &&
      (s[i] <= 0.28 || offBallHue || strongWarmCapContrast) &&
      (rad[i] >= 0.46 || tone.sTop - s[i] >= 0.28)
    ) {
      isWhite = true;
    }
    // Ball colour: saturated and the ball's own hue, however dark. Anything else (cloth at the
    // very edge, washed-out blends, white in shade) says nothing either way.
    const isColour = !isWhite && s[i] > colourMin && hueDiff(h[i], tone.hue) <= 40;
    if (rad[i] < 0.82 && v[i] > 0.58) {
      litInterior++;
      if (!isWhite && s[i] > 0.28 && hueDiff(h[i], tone.hue) > 62) unexplained++;
    }
    if (!isWhite && !isColour) continue;
    if (rad[i] <= 0.9) {
      if (isWhite) {
        whiteCount++;
        if (rawV >= 0.985) glareWhite++;
        // Sectors run clockwise from the right, so the second half of them is the upper half
        if (sector[i] >= STRIPE_SECTORS / 2) topWhite++;
      } else {
        colourCount++;
      }
    }
    if (rad[i] >= 0.6) {
      rimTotalCount++;
      if (isWhite) rimWhiteCount++;
      secAll[sector[i]]++;
      if (isWhite) secWhite[sector[i]]++;
    }
  }
  const known = whiteCount + colourCount;
  const whiteFrac = known > 0 ? whiteCount / known : 0;
  const rimWhiteFrac = rimTotalCount >= 6 ? rimWhiteCount / rimTotalCount : 0;

  // Which stretches of the rim are white? (smoothed over neighbouring sectors)
  const isWhiteSector = new Array<boolean>(STRIPE_SECTORS).fill(false);
  for (let k = 0; k < STRIPE_SECTORS; k++) {
    const a = (k + STRIPE_SECTORS - 1) % STRIPE_SECTORS;
    const b = (k + 1) % STRIPE_SECTORS;
    const all = secAll[k] + 0.5 * (secAll[a] + secAll[b]);
    const wh = secWhite[k] + 0.5 * (secWhite[a] + secWhite[b]);
    isWhiteSector[k] = all >= 2 && wh / all >= 0.42;
  }
  // Runs of white sectors round the rim: [start, length]
  const runs: Array<[number, number]> = [];
  const allWhite = isWhiteSector.every(Boolean);
  if (allWhite) {
    runs.push([0, STRIPE_SECTORS]);
  } else {
    for (let k = 0; k < STRIPE_SECTORS; k++) {
      const prev = (k + STRIPE_SECTORS - 1) % STRIPE_SECTORS;
      if (!isWhiteSector[k] || isWhiteSector[prev]) continue;
      let len = 0;
      while (len < STRIPE_SECTORS && isWhiteSector[(k + len) % STRIPE_SECTORS]) len++;
      runs.push([k, len]);
    }
  }
  runs.sort((x, y) => y[1] - x[1]);
  const longest = runs.length > 0 ? runs[0][1] : 0;

  // Two caps on roughly opposite sides of the rim
  let byCaps = 0;
  if (runs.length >= 2) {
    const mid = (r: [number, number]) => (r[0] + (r[1] - 1) / 2) % STRIPE_SECTORS;
    let gap = Math.abs(mid(runs[0]) - mid(runs[1]));
    gap = Math.min(gap, STRIPE_SECTORS - gap);
    if (gap >= STRIPE_SECTORS / 3 && whiteFrac >= 0.12) byCaps = 1;
  }
  // A lot of white overall — but require at least some white reaching the outer rim so a solid
  // ball with a large centered white number circle is never mistaken for a stripe.
  const byArea =
    rimWhiteFrac >= 0.12 || whiteFrac >= 0.52
      ? Math.max(0, Math.min(1, (whiteFrac - 0.4) / 0.16))
      : 0;
  // One wide cap reaching the rim plus a fair amount of white (or strong two-tone split)
  const capStart = longest >= 4 ? 0.12 : tone.toneGap >= 0.38 ? 0.16 : 0.24;
  const byOneCap =
    longest >= 3 ? Math.max(0, Math.min(0.8, ((whiteFrac - capStart) / 0.14) * 0.8)) : 0;
  // Substantial white around the outer rim itself (classic stripe caps seen from overhead)
  const byRim = Math.max(0, Math.min(0.85, (rimWhiteFrac - 0.24) / 0.18));

  // A number disc blurred into a lamp reflection can leave a little ivory around much
  // of the rim. A stripe has stretches of actual ivory, with very little paint mixed in.
  const coverage = secAll.map((n, k) => n >= 2 ? secWhite[k] / n : 0);
  const clearCap = coverage.some((fraction, k) =>
    fraction >= 0.8 && Math.max(
      coverage[(k + 1) % STRIPE_SECTORS],
      coverage[(k + STRIPE_SECTORS - 1) % STRIPE_SECTORS]
    ) >= 0.54
  );
  const score = Math.max(byCaps, byArea, byOneCap, byRim);
  const supported = clearCap || byCaps > 0 || whiteFrac > 0.52 ? score : Math.min(0.4, score);
  // Under a lamp the camera overexposes, every ball wears a blown-out patch on top, and on a
  // solid it runs into the number circle. When the white a ball shows sits on top, along less
  // than a third of the rim, and a good part of it is such a patch, it could be a cap or the
  // lamp: the test leans to solid and leaves the ball to be checked. (Blown-out share of that
  // white in real photos: 0.37 to 0.86 on solids under glare, down to 0.35 once the picture is
  // soft, and 0.31 to 0.45 on a real cap under the same lamp, so the share cannot settle it.)
  // A ball that is more than half white is a stripe whatever the lamp does.
  const glarePatch =
    byCaps === 0 &&
    // A pale centre surrounded by a much more saturated rim is a stripe seen end-on.
    !(tone.sMed < 0.28 && tone.sTop > tone.sHi + 0.14 && tone.rimColourFrac >= 0.1) &&
    whiteCount >= 6 &&
    longest <= 5 &&
    whiteFrac <= 0.52 &&
    glareWhite >= whiteCount * 0.25 &&
    topWhite >= whiteCount * 0.8;
  const judged = glarePatch ? Math.min(0.4, supported) : supported;
  // A second, unrelated hue across the lit disc can be a reflection or occlusion.
  // Missing white caps in that part of the image provide weak evidence for a solid.
  return unexplained > litInterior * 0.12 && whiteFrac >= 0.12 ? Math.max(0.42, judged) : judged;
}

/** Colours each numbered pool ball can be. Sets differ: TV sets use a magenta-pink 4/12 and a tan 7/15. */
const POOL_TONE_PROTOS: ReadonlyArray<{
  solid: BallType;
  stripe: BallType;
  /**
   * `set` limits a look to one ball set, `band` to the stripe (true) or the solid (false), and
   * `vWeight` says how much its brightness counts. The TV-set looks are what a phone measures
   * off real Aramith TV balls once the cue ball has been balanced to white (in sRGB, as a browser
   * hands the camera over: the phone's own photos are Display P3 and read a fifth paler until
   * converted). A band reads ten degrees or so off the solid of the same paint, towards ivory,
   * because its edges blend with the white beside it.
   */
  looks: ReadonlyArray<{
    h: number;
    s: number;
    v: number;
    set?: 'standard' | 'tv';
    band?: boolean;
    vWeight?: number;
  }>;
}> = [
  {
    solid: '1',
    stripe: '9',
    looks: [
      { h: 48, s: 0.86, v: 1.02 },
      { h: 40, s: 0.8, v: 1.02, set: 'standard' },
      { h: 52, s: 0.97, v: 1, set: 'tv', band: false },
      { h: 43, s: 0.88, v: 1, set: 'tv', band: true },
    ],
  },
  { solid: '2', stripe: '10', looks: [{ h: 220, s: 0.85, v: 0.65 }] },
  {
    solid: '3',
    stripe: '11',
    looks: [
      { h: 358, s: 0.88, v: 0.86, set: 'standard' },
      { h: 348, s: 0.86, v: 0.86, set: 'standard' },
      { h: 324, s: 0.95, v: 0.92, set: 'tv' }, // TV crimson: a pink-leaning red
      { h: 334, s: 0.85, v: 0.96, set: 'tv', band: true },
    ],
  },
  {
    solid: '4',
    stripe: '12',
    looks: [
      { h: 276, s: 0.72, v: 0.55, set: 'standard' },
      { h: 328, s: 0.62, v: 0.97, set: 'tv' }, // TV pink: the crimson 3's hue at two thirds its strength
      { h: 343, s: 0.5, v: 1.06, set: 'tv', band: true },
    ],
  },
  {
    solid: '5',
    stripe: '13',
    looks: [
      { h: 14, s: 0.84, v: 0.9, set: 'standard' }, // Aramith burnt / tangerine orange
      { h: 20, s: 0.88, v: 0.98, set: 'standard' },
      { h: 11, s: 0.77, v: 0.94, set: 'tv' },
      { h: 23, s: 0.78, v: 1.05, set: 'tv', band: true },
    ],
  },
  {
    solid: '6',
    stripe: '14',
    looks: [
      { h: 148, s: 0.8, v: 0.55 },
      { h: 176, s: 0.76, v: 0.45 }, // deep emerald green under teal/blue-green cloth reflection
    ],
  },
  {
    solid: '7',
    stripe: '15',
    looks: [
      // Burgundy differs from the red 3 only in being dark, so its brightness counts for more
      { h: 356, s: 0.8, v: 0.47, set: 'standard', vWeight: 58 },
      // TV tan: told from the orange 5 by hue. In a bright picture it is as light as any ball
      { h: 28, s: 0.74, v: 0.86, set: 'tv' },
    ],
  },
];

/** A pixel's red, green and blue as fractions of its largest channel, from its hue and saturation. */
function chromaFromHueSat(h: number, s: number): [number, number, number] {
  const k = ((h % 360) + 360) % 360 / 60;
  const mid = 1 - s * Math.abs((k % 2) - 1);
  const low = 1 - s;
  switch (Math.floor(k)) {
    case 0: return [1, mid, low];
    case 1: return [mid, 1, low];
    case 2: return [low, 1, mid];
    case 3: return [low, mid, 1];
    case 4: return [mid, low, 1];
    default: return [1, low, mid];
  }
}

/**
 * White-balance gains [gR, gG, gB] that turn this room's "white" neutral, or null when the picture
 * is already balanced.
 *
 * The cue ball is the reference: the palest bright ball on the table, whatever its tint. It is
 * cream under lamp light, bluish under daylight tubes, and close to neutral (even faintly green
 * from the cloth) once the camera has blown its lit side out. Its tint is read from the part that
 * is lit but not clipped. With no cue ball on the table, three or more balls sharing cream caps do
 * the same job.
 */
export function estimateWarmWhiteBalance(
  cands: readonly RawCandidate[]
): [number, number, number] | null {
  let cue: RawCandidate | null = null;
  let cueScore = Infinity;
  for (const c of cands) {
    const t = c.tone;
    if (!t) continue;
    const [r, g, b] = c.meanRgb;
    // A warm cue can be yellower than nominal ivory, but has little variation in
    // saturation across its lit surface. A yellow stripe has two distinct populations.
    const uniformTint = t.toneGap < 0.18 && t.sHi - t.sMed < 0.12 && t.sHi < 0.67;
    if (t.vMed < 0.48 || t.darkTopFrac >= 0.08) continue;
    // Far from a single warm lamp the cue ball is as strongly tinted as a pale stripe (0.54 at
    // its middle, with under half its red left in blue). What still marks it is that it is one
    // tint all over its lit side: a stripe turned cap-up is white on top and paint below. (Its
    // middle has to share that tint: a cap burnt out by the camera leaves only the band to
    // measure, and a band alone is one tint too.)
    const lit: number[] = [];
    for (let i = 0; i < t.px.total; i++) {
      const v = t.px.v[i];
      if (v >= 0.62 && v * t.vHi <= 0.985) lit.push(t.px.s[i]);
    }
    lit.sort((x, y) => x - y);
    const evenTint =
      lit.length >= 8 &&
      lit[Math.floor(lit.length * 0.9)] - lit[Math.floor(lit.length * 0.1)] <= 0.24 &&
      t.sMed >= lit[Math.floor(lit.length * 0.1)] - 0.12 &&
      t.sMed <= 0.6 &&
      t.sHi <= 0.7;
    if (!uniformTint && !evenTint && (t.sMed > 0.52 || t.sHi > 0.6)) continue;
    const top = Math.max(r, g, b);
    const low = Math.min(r, g, b);
    // Ivory keeps some blue where yellow paint has next to none
    if (top < 120 || low < top * (evenTint ? 0.38 : 0.46)) continue;
    // Ivory leans yellow or blue, never pink or violet. With its red channel clipped, or the
    // cloth mirrored in it, cream can lean a little to green.
    const neutral = low >= top * 0.86;
    const warm = b === low && r >= g * 0.88 && t.hue >= 20 && t.hue <= 95;
    const cool = r === low && b > r * 1.14 && g >= r && t.hue >= 185 && t.hue <= 245;
    if (!neutral && !warm && !cool) continue;
    const score = t.sHi + t.sMed - 0.3 * t.vMed;
    if (score < cueScore) {
      cueScore = score;
      cue = c;
    }
  }

  if (cue) {
    // Meter lit ivory away from clipped highlights and the underside reflecting the cloth.
    // Channel ratios survive shading. The median also ignores the Pro-Cup's red dots.
    const t = cue.tone!;
    const reds: number[] = [];
    const greens: number[] = [];
    const blues: number[] = [];
    for (let i = 0; i < t.px.total; i++) {
      const v = t.px.v[i];
      if (v < 0.62 || v * t.vHi > 0.985) continue;
      const px = chromaFromHueSat(t.px.h[i], t.px.s[i]);
      reds.push(px[0]);
      greens.push(px[1]);
      blues.push(px[2]);
    }
    const measured = reds.length >= Math.max(8, t.px.total * 0.12);
    const top = Math.max(...cue.meanRgb);
    const r = measured ? median(reds) : cue.meanRgb[0] / top;
    const g = measured ? median(greens) : cue.meanRgb[1] / top;
    const b = measured ? median(blues) : cue.meanRgb[2] / top;
    if (b <= r && b <= g) {
      const gG = Math.max(0.95, Math.min(1.35, (0.98 * r) / g));
      const gB = Math.max(1, Math.min(2.15, (0.94 * r) / b));
      return gB > 1.06 || gG > 1.05 ? [1, gG, gB] : null;
    }
    if (r <= g && r <= b) {
      const gR = Math.max(1.0, Math.min(1.42, b / r));
      const gG = Math.max(0.95, Math.min(1.22, b / g));
      return gR > 1.06 || gG > 1.05 ? [gR, gG, 1] : null;
    }
    return null;
  }

  // Fallback when no cue ball is on the table: check if multiple coloured balls show warm-tinted
  // white caps / number circles (pixels with v >= 0.85, 0.16 <= s <= 0.42, hue 24..62)
  if (cands.length >= 3) {
    const capS: number[] = [];
    const capH: number[] = [];
    let ballsWithWarmCap = 0;
    for (const c of cands) {
      const t = c.tone;
      if (!t || t.vHi < 0.72) continue;
      let found = 0;
      for (let i = 0; i < t.px.s.length; i++) {
        if (t.px.v[i] >= 0.85 && t.px.s[i] >= 0.18 && t.px.s[i] <= 0.42 && t.px.h[i] >= 24 && t.px.h[i] <= 62) {
          capS.push(t.px.s[i]);
          capH.push(t.px.h[i]);
          found++;
        }
      }
      if (found >= 4) ballsWithWarmCap++;
    }
    if (ballsWithWarmCap >= 3 && capS.length >= 16) {
      const medS = median(capS);
      const medH = median(capH);
      // Reconstruct approximate [1, g, b] of that warm white and invert to Von Kries gains
      const hFrac = Math.max(0, Math.min(1, medH / 60));
      const bApprox = 1 - medS;
      const gApprox = bApprox + medS * hFrac;
      const gG = Math.max(1.0, Math.min(1.2, 1 / Math.max(0.5, gApprox)));
      const gB = Math.max(1.0, Math.min(1.45, 1 / Math.max(0.5, bApprox)));
      if (gB > 1.12) return [1, gG, gB];
    }
  }

  return null;
}

/**
 * A ball that shows none of the lamp's warmth has little of it to correct: a black or green ball
 * mostly mirrors the cloth, and a white one burnt out by the camera has lost its cast. What
 * counts is blue against red. (Cream with its red channel clipped reads green-yellow, and still
 * needs balancing.)
 */
export function ballWhiteBalance(
  candidate: RawCandidate, gains: readonly [number, number, number]
): readonly [number, number, number] | undefined {
  const [r, , b] = candidate.meanRgb;
  if (gains[2] > 1 && b >= r * 0.84) return undefined;
  return gains;
}

/** Minimum-cost one-to-one assignment (rows <= cols). Returns the column chosen for each row. */
function assignMinCost(cost: number[][]): number[] {
  const n = cost.length;
  if (n === 0) return [];
  const m = cost[0].length;
  const u = new Float64Array(n + 1);
  const v = new Float64Array(m + 1);
  const p = new Int32Array(m + 1);
  const way = new Int32Array(m + 1);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Float64Array(m + 1).fill(Infinity);
    const used = new Uint8Array(m + 1);
    do {
      used[j0] = 1;
      const i0 = p[j0];
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= m; j++) {
        if (used[j]) continue;
        const cur = cost[i0 - 1][j - 1] - u[i0] - v[j];
        if (cur < minv[j]) {
          minv[j] = cur;
          way[j] = j0;
        }
        if (minv[j] < delta) {
          delta = minv[j];
          j1 = j;
        }
      }
      for (let j = 0; j <= m; j++) {
        if (used[j]) {
          u[p[j]] += delta;
          v[j] -= delta;
        } else {
          minv[j] -= delta;
        }
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0 !== 0);
  }
  const result = new Array<number>(n).fill(-1);
  for (let j = 1; j <= m; j++) if (p[j] > 0) result[p[j] - 1] = j - 1;
  return result;
}

/**
 * Name pool balls from their tones. Works on the whole table at once: the darkest ball is the 8,
 * the least colourful is the cue ball, and the rest are matched to numbers so that the TOTAL
 * colour mismatch is smallest (an orange and a tan ball are told apart by comparing them with
 * each other, not with fixed thresholds that a bright or dim photo would break).
 */
function namePoolBallsByTone(
  cands: readonly RawCandidate[],
  clothV: number | undefined
): {
  types: Array<BallType | null>;
  conf: number[];
  typeCosts: Array<Partial<Record<BallType, number>>>;
  alternatives: BallType[][];
  poolSet: 'standard' | 'tv';
  stripe: number[];
} | null {
  if (cands.some((c) => !c.tone)) return null;
  const tones = cands.map((c) => c.tone!);
  const n = cands.length;
  const types = new Array<BallType | null>(n).fill(null);
  const conf = new Array<number>(n).fill(0.6);

  // 8-ball: far darker than the cloth it sits on (prefer genuinely achromatic black over a
  // saturated dark green 6 / blue 2 / purple 4 when the 8-ball's white number circle faces the camera)
  let eight = -1;
  let eightScore = Infinity;
  let eightRunnerUp = Infinity;
  for (let i = 0; i < n; i++) {
    const t = tones[i];
    const dark = clothV !== undefined ? t.vMed < clothV * 0.45 && t.vMed < 0.42 : t.vMed < 0.2;
    if (!dark || (t.sMed > 0.42 && t.colourFrac > 0.45)) continue;
    const score = t.vMed + t.colourFrac * 0.18 + Math.max(0, t.sMed - 0.35) * 0.15;
    if (eight < 0 || score < eightScore) {
      eightRunnerUp = eightScore;
      eight = i;
      eightScore = score;
    } else if (score < eightRunnerUp) {
      eightRunnerUp = score;
    }
  }
  // Or a ball that is colourless wherever it is lit yet mostly not white, and dark there: an
  // 8-ball whose number circle and gloss (or anti-glare screen reflection) raise the overall disc
  // brightness into grey while its body remains dark and achromatic (colourFrac < 0.12).
  const darkLimit = clothV !== undefined ? Math.min(clothV * 0.45, 0.42) : 0.2;
  const achromaticDarkLimit = clothV !== undefined ? Math.min(clothV * 0.62, 0.46) : 0.36;
  // (the cream of its number circle under a warm lamp reaches a saturation of 0.38; the palest
  // dark-coloured ball measured, a green 6 in a dim room, starts at 0.49)
  const blackBodied = (t: BallTone) =>
    t.sHi < 0.44 &&
    t.bodyFrac >= 0.4 &&
    t.bodyTopFrac >= 0.25 &&
    (t.vBody < darkLimit ||
      (t.colourFrac < 0.12 && t.vBody < achromaticDarkLimit && t.vBody < t.vHi * 0.55));
  let eightByBody = false;
  if (eight < 0) {
    for (let i = 0; i < n; i++) {
      if (blackBodied(tones[i]) && (eight < 0 || tones[i].vBody < tones[eight].vBody)) eight = i;
    }
    eightByBody = eight >= 0;
  }
  if (eight >= 0) {
    types[eight] = '8';
    conf[eight] = eightByBody ? 0.8 : 0.92;
  }

  // Cue ball: the least colourful bright ball (white, cream under warm light, or a spotted Pro-Cup
  // measles cue ball whose small red dots leave the rim uncoloured and overall colourFrac low).
  const isProCupCue = (c: RawCandidate, t: BallTone) =>
    t.vMed >= 0.7 &&
    t.sMed <= 0.28 &&
    t.sHi <= 0.44 &&
    (c.whiteRatio >= 0.38 || t.sMed <= 0.22) &&
    t.rimColourFrac < 0.08 &&
    t.colourFrac < 0.22 &&
    t.darkTopFrac < 0.08;
  const cueExcluded = (c: RawCandidate, t: BallTone) =>
    !(t.sHi < 0.2 && t.sMed < 0.13 && t.vMed > 0.45 && t.darkTopFrac < 0.05 && t.rimColourFrac < 0.12) &&
    !isProCupCue(c, t) &&
    (t.sHi >= 0.64 ||
      t.sMed >= 0.55 ||
      t.rimColourFrac >= 0.12 ||
      // A pale tan or pink band (a TV-set 15 or 12 seen cap-on) is still clearly coloured
      t.colourFrac >= 0.14 ||
      // A white ball is bright all over its top. Dark up there means a dark band (a stripe seen
      // cap-on) or a dark body with its white number circle towards the camera.
      t.darkTopFrac >= 0.08);
  let cue = -1;
  let cueScore = Infinity;
  for (let i = 0; i < n; i++) {
    if (i === eight) continue;
    const t = tones[i];
    if (cueExcluded(cands[i], t)) continue;
    // Least colourful wins; between two near-white balls the brighter one is the cue
    const score = t.sMed * 0.7 + t.sHi * 0.5 - 0.25 * t.vMed + t.rimColourFrac + 1.5 * t.darkTopFrac;
    if (cue < 0 || score < cueScore) {
      cue = i;
      cueScore = score;
    }
  }
  // A table being mapped for a shot has a cue ball on it. When none passes outright (cloth
  // bleeding into the rim of a small, far ball is enough to fail it), the palest bright ball
  // stands in, provided it is white through and through: mostly white, with barely a tint at its
  // middle and no more than a trace of colour round its rim. A stripe seen cap-on has a white
  // middle too, but its band runs most of the way round; and with other balls on the table to
  // compare (a lone ball is never guessed at).
  if (cue < 0 && n >= 3) {
    for (let i = 0; i < n; i++) {
      if (i === eight) continue;
      const t = tones[i];
      if (t.vMed < 0.45 || t.sMed >= 0.15 || t.darkTopFrac >= 0.08) continue;
      if (cands[i].whiteRatio < 0.4 || t.rimColourFrac >= 0.3 || t.colourFrac >= 0.2) continue;
      const score = t.sMed * 0.7 + t.sHi * 0.5 - 0.25 * t.vMed + t.rimColourFrac + 1.5 * t.darkTopFrac;
      if (cue < 0 || score < cueScore) {
        cue = i;
        cueScore = score;
      }
    }
  }
  if (cue >= 0) {
    types[cue] = 'cue';
    conf[cue] = Math.max(0.6, Math.min(0.99, 1 - tones[cue].sHi));
  }
  const white = cue >= 0 ? { s: tones[cue].sMed, hue: tones[cue].hue } : null;

  const labels: Array<{ type: BallType; stripe: boolean; proto: number }> = [];
  POOL_TONE_PROTOS.forEach((pr, k) => {
    labels.push({ type: pr.solid, stripe: false, proto: k });
    labels.push({ type: pr.stripe, stripe: true, proto: k });
  });

  const rest: number[] = [];
  for (let i = 0; i < n; i++) if (types[i] === null) rest.push(i);

  // Brightness reference for the coloured balls, so exposure cancels out. With several coloured
  // balls they are compared with each other; with only one or two the cloth is the reference.
  const vTops = rest.map((i) => tones[i].vTop).sort((a, b) => a - b);
  const vRef =
    rest.length >= 3
      ? vTops[Math.floor(vTops.length * 0.6)]
      : clothV !== undefined && clothV > 0.05
        ? Math.max(0.35, Math.min(1.05, clothV * 1.85))
        : 0.92;

  // The same for saturation: a washed-out picture (a screen filmed by a phone, haze, glare) pales
  // every ball alike, and a red that has lost a fifth of its colour must not turn into TV pink.
  // The most colourful ball on the table says how much was lost.
  const sMax = rest.reduce((m, i) => Math.max(m, tones[i].sTop), 0);
  const sGain = rest.length >= 3 && sMax < 0.8 ? Math.min(1.3, 0.86 / Math.max(0.5, sMax)) : 1;

  const stripe = tones.map((t) => stripeScore(t, white));
  // With several orange/tan balls, a number patch can look like a third
  // stripe. The solid still has paint across most of its lit face.
  const warmStripes = rest.filter(i => stripe[i] >= 0.75 && hueDiff(tones[i].hue, 22) < 18);
  if (warmStripes.length > 2) {
    for (const i of warmStripes) {
      const { h, s, v } = tones[i].px;
      let paint = 0;
      for (let k = 0; k < h.length; k++) {
        if (v[k] > 0.55 && s[k] > 0.35 && hueDiff(h[k], tones[i].hue) < 30) paint++;
      }
      if (paint > h.length * 0.6) stripe[i] = 0.45;
    }
  }
  const numberedCosts = (i: number, set: 'tv' | 'standard', tint: number): number[] => {
    const t = tones[i];
    const stripey = stripe[i];
    const vRel = t.vTop / vRef;
    const sRel = t.sTop * sGain;
    return labels.map((lab) => {
      let best = Infinity;
      for (const look of POOL_TONE_PROTOS[lab.proto].looks) {
        if (look.set && look.set !== set) continue;
        if (look.band !== undefined && look.band !== lab.stripe) continue;
        const valueWeight = rest.length >= 3 ? (look.vWeight ?? 22) : 22;
        const d =
          hueDiff(t.hue, look.h + tint) * 1.3 + Math.abs(sRel - look.s) * 32 + Math.abs(vRel - look.v) * valueWeight;
        if (d < best) best = d;
      }
      // Soft, so two balls of one colour sort themselves: the whiter one takes the stripe
      return best + 34 * (lab.stripe ? 1 - stripey : stripey);
    });
  };
  // Each table uses one set and one camera. Allow a small shared residual hue shift
  // when several pigments support it. A sparse table uses the nominal colours.
  let bestTotal = Infinity;
  let poolSet: 'standard' | 'tv' = 'standard';
  let allCosts: number[][] = [];
  let assignment: number[] = [];
  const overfull = rest.length > labels.length;
  for (const set of ['standard', 'tv'] as const) {
    for (const tint of rest.length >= 3 ? [0, -7, 7] : [0]) {
      const costs = tones.map((_, i) => numberedCosts(i, set, tint));
      const rows = overfull
        ? labels.map((_, k) => rest.map((i) => costs[i][k]))
        : rest.map((i) => costs[i]);
      const picked = assignMinCost(rows);
      const total = picked.reduce((sum, col, row) => sum + rows[row][col], Math.abs(tint));
      if (total < bestTotal) {
        bestTotal = total;
        poolSet = set;
        allCosts = costs;
        assignment = picked;
      }
    }
  }
  assignment.forEach((pick, row) => {
    const i = rest[overfull ? pick : row];
    const col = overfull ? row : pick;
    types[i] = labels[col].type;
    conf[i] = Math.max(0.5, Math.min(0.95, 1 - allCosts[i][col] / 150));
  });

  // No set has two bodies of one colour except a solid and its stripe. Two balls that measure the
  // same colour are that pair, even when the picture is too small to show the stripe's caps;
  // left alone, the second one is pushed onto the nearest other colour (a red named "4").
  const sameBody = (a: BallTone, b: BallTone) =>
    hueDiff(a.hue, b.hue) <= 4 &&
    Math.abs(a.sTop - b.sTop) <= 0.05 &&
    Math.abs(a.vTop - b.vTop) <= 0.07 * Math.max(a.vTop, b.vTop);
  const protoOf = (type: BallType | null) => labels.find((l) => l.type === type)?.proto ?? -1;
  for (let a = 0; a < rest.length; a++) {
    for (let b = a + 1; b < rest.length; b++) {
      const i = rest[a];
      const j = rest[b];
      if (!types[i] || !types[j] || protoOf(types[i]) === protoOf(types[j])) continue;
      if (!sameBody(tones[i], tones[j])) continue;
      // Only a clean pair: three alike say the colours cannot be told apart at all
      if (
        rest.some(
          (m) => m !== i && m !== j && (sameBody(tones[m], tones[i]) || sameBody(tones[m], tones[j]))
        )
      ) {
        continue;
      }
      const taken = new Set(types.filter((t, m) => t !== null && m !== i && m !== j));
      let bestK = -1;
      let bestCost = Infinity;
      POOL_TONE_PROTOS.forEach((pr, k) => {
        if (taken.has(pr.solid) || taken.has(pr.stripe)) return;
        const c = Math.min(
          allCosts[i][2 * k] + allCosts[j][2 * k + 1],
          allCosts[i][2 * k + 1] + allCosts[j][2 * k]
        );
        if (c < bestCost) {
          bestCost = c;
          bestK = k;
        }
      });
      if (bestK < 0) continue;
      // The whiter of the two is the stripe
      const lead = stripe[i] - stripe[j];
      const iIsStripe = Math.abs(lead) > 0.1 ? lead > 0 : cands[i].whiteRatio > cands[j].whiteRatio;
      const pr = POOL_TONE_PROTOS[bestK];
      types[i] = iIsStripe ? pr.stripe : pr.solid;
      types[j] = iIsStripe ? pr.solid : pr.stripe;
      conf[i] = conf[j] = Math.max(0.5, Math.min(0.85, 1 - bestCost / 300));
    }
  }

  // When two balls end up as a solid/stripe pair of the same colour (e.g. 6 and 14 on green cloth)
  // and neither shows unmistakable rim caps, the paler / brighter ball is the stripe and the
  // richer / more saturated ball is the solid.
  const pairSeen = new Set<number>();
  for (let a = 0; a < rest.length; a++) {
    const i = rest[a];
    if (!types[i] || pairSeen.has(i)) continue;
    const pi = protoOf(types[i]);
    if (pi < 0) continue;
    for (let b = a + 1; b < rest.length; b++) {
      const j = rest[b];
      if (!types[j] || pairSeen.has(j) || protoOf(types[j]) !== pi) continue;
      pairSeen.add(i);
      pairSeen.add(j);
      // A number patch on a pink 4 often looks whiter than the cap of a 12.
      // The band blended into ivory is less saturated than the solid body.
      if (poolSet === 'tv' && POOL_TONE_PROTOS[pi].solid === '4' &&
          Math.min(stripe[i], stripe[j]) >= 0.75 && Math.abs(tones[i].sTop - tones[j].sTop) > 0.06) {
        const iStripe = tones[i].sTop < tones[j].sTop;
        types[i] = iStripe ? '12' : '4';
        types[j] = iStripe ? '4' : '12';
        continue;
      }
      // Only disambiguate when direct stripe-cap evidence didn't strongly separate them
      if (Math.abs(stripe[i] - stripe[j]) >= 0.15) continue;
      const paleness = (idx: number) =>
        (1 - tones[idx].sMed) + 0.6 * tones[idx].vMed + 0.5 * cands[idx].whiteRatio;
      const pr = POOL_TONE_PROTOS[pi];
      if (paleness(i) >= paleness(j)) {
        types[i] = pr.stripe;
        types[j] = pr.solid;
      } else {
        types[i] = pr.solid;
        types[j] = pr.stripe;
      }
    }
  }

  const alternatives: BallType[][] = tones.map(() => []);
  const raws = tones.map((t, i) => {
    const raw: Partial<Record<BallType, number>> = {};
    labels.forEach((lab, col) => {
      raw[lab.type] = allCosts[i][col];
    });
    // Cue: white all over, bright on top, no coloured band anywhere
    raw.cue =
      Math.max(0, t.sHi - 0.26) * 120 +
      t.rimColourFrac * 160 +
      t.colourFrac * 170 +
      t.darkTopFrac * 320 +
      (cueExcluded(cands[i], t) ? 30 : 0);
    // 8: far darker than the cloth, and not a coloured body
    const vDark = blackBodied(t) ? Math.min(t.vMed, t.vBody) : t.vMed;
    const darkness = clothV !== undefined ? vDark / Math.max(0.08, clothV) : vDark / 0.45;
    raw['8'] =
      Math.max(0, darkness - 0.4) * 95 + Math.max(0, t.colourFrac - 0.2) * 60 + stripe[i] * 20;
    return raw;
  });
  // A competing number can be freed by swapping OR by moving its holder to an
  // unused number. Charging for a full swap alone makes forced guesses look certain.
  const unused = labels.filter(({ type }) => !types.includes(type));
  const nextFree = raws.map(raw => Math.min(...unused.map(({ type }) => raw[type]!)));
  tones.forEach((t, i) => {
    const given = types[i];
    if (!given) return;
    const raw = raws[i];
    const cost = raw[given]!;
    const rivals = (Object.entries(raw) as [BallType, number][])
      .filter(([type]) => type !== given)
      .map(([type, c]): [BallType, number] => {
        const holder = types.indexOf(type);
        if (holder < 0) return [type, c];
        const swap = Math.min(raws[holder][given] ?? Infinity, nextFree[holder]) - (raws[holder][type] ?? 0);
        return [type, c + Math.max(0, swap)];
      })
      .sort((x, y) => x[1] - y[1]);
    const gap = rivals[0][1] - cost;
    // The cue and the 8 are picked out by what they are, not by the nearest colour
    const cleanCue =
      given === 'cue' && t.darkTopFrac < 0.05 && (t.sHi < 0.2 || (t.sMed < 0.14 && t.rimColourFrac < 0.1));
    const clearEight = i === eight && !eightByBody && eightRunnerUp - eightScore > 0.08;
    // Lamp glare can hide a cap. TV orange and tan also overlap in warm light.
    const stripeUndecided = given !== 'cue' && given !== '8' && stripe[i] > 0.3 && stripe[i] < 0.7;
    const orangeTan = poolSet === 'tv' && (
      (given === '5' && rivals[0][0] === '7') || (given === '7' && rivals[0][0] === '5')
    );
    const uncertain =
      !cleanCue && !clearEight && (gap < (stripeUndecided || orangeTan ? 8 : 5) || cost > 44 || t.px.total < 32);
    if (uncertain) {
      alternatives[i] = rivals
        .filter(([, c]) => c <= Math.max(cost, rivals[0][1]) + 13)
        .slice(0, 2)
        .map(([type]) => type);
      conf[i] = Math.min(conf[i], 0.7);
    }
  });
  // The identity actually given gets the benefit of the doubt
  const typeCosts = raws.map((raw, i) => {
    const given = types[i];
    if (given) raw[given] = Math.min(raw[given] ?? Infinity, Math.min(...Object.values(raw)));
    const min = Math.min(...Object.values(raw));
    const out: Partial<Record<BallType, number>> = {};
    for (const [k, v] of Object.entries(raw)) out[k as BallType] = Math.round(Math.max(0, v - min));
    return out;
  });

  return { types, conf, typeCosts, alternatives, stripe, poolSet };
}

/**
 * Name each detected ball (unique assignment in Pool; multi-red in Snooker).
 * `toUv` turns a candidate's image position into normalized table coordinates.
 */
export function classifyBallCandidates(
  kept: readonly RawCandidate[],
  isSnooker: boolean,
  toUv: (c: RawCandidate) => { u: number; v: number },
  /** Typical cloth brightness (0-1) where the balls sit: lets the 8-ball be judged against it */
  clothV?: number
): DetectedBall[] {
  const results: DetectedBall[] = [];
  const usedPoolTypes = new Set<BallType>();

  if (!isSnooker) {
    const named = namePoolBallsByTone(kept, clothV);
    if (named) {
      const stamp = Date.now();
      // Cue first, as callers expect
      const order = kept
        .map((_, i) => i)
        .filter((i) => named.types[i] !== null)
        .sort((a, b) => {
          const ca = named.types[a] === 'cue' ? 0 : 1;
          const cb = named.types[b] === 'cue' ? 0 : 1;
          return ca - cb || a - b;
        });
      return order.map((i) => {
        const c = kept[i];
        const uv = toUv(c);
        return {
          id: `scan-${named.types[i]}-${i}-${stamp}`,
          ballType: named.types[i] as BallType,
          u: Number(uv.u.toFixed(4)),
          v: Number(uv.v.toFixed(4)),
          confidence: Number(named.conf[i].toFixed(2)),
          meanRgb: c.meanRgb,
          typeCosts: named.typeCosts[i],
          alternatives: named.alternatives[i],
          needsReview: named.alternatives[i].length > 0,
          poolSet: named.poolSet,
          isStripeLikelihood: Number(named.stripe[i].toFixed(2)),
        };
      });
    }
  }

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

  // Lower threshold = more sensitive; scale gently in dim rooms so dark balls stay detectable
  const medianClothV = tileCloth.map((t) => t.v).sort((a, b) => a - b)[tileCloth.length >> 1] ?? 0.5;
  const lumScale = Math.max(0.55, Math.min(1, medianClothV / 0.52));
  const rgbThresh = (54 - sensitivity * 24) * lumScale; // 54 (strict) -> 30 (sensitive)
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

  const inspectCircle = (cx: number, cy: number, radius: number, area: number) => {
    const tx = Math.min(tilesX - 1, Math.max(0, Math.floor((cx / w) * tilesX)));
    const ty = Math.min(tilesY - 1, Math.max(0, Math.floor((cy / h) * tilesY)));
    const clothHere = tileCloth[ty * tilesX + tx];
    return inspectBallDisc(pixels, w, h, cx, cy, radius, area, expectedArea, clothHere?.h, clothHere?.v);
  };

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

      // Reject thin elongated rods (cue sticks, bridges, baulk lines, watermarks) at ANY angle via PCA
      if (area > expectedArea * 1.1) {
        const mx = sumX / area;
        const my = sumY / area;
        let sxx = 0, syy = 0, sxy = 0;
        for (let k = 0; k < area; k++) {
          const idx = compPts[k];
          const dx = (idx % w) - mx;
          const dy = ((idx - (idx % w)) / w) - my;
          sxx += dx * dx;
          syy += dy * dy;
          sxy += dx * dy;
        }
        sxx /= area;
        syy /= area;
        sxy /= area;
        const tr = sxx + syy;
        const disc = Math.sqrt(Math.max(0, (sxx - syy) * (sxx - syy) + 4 * sxy * sxy));
        const lenMajor = 2 * Math.sqrt(Math.max(0, (tr + disc) * 0.5));
        const lenMinor = 2 * Math.sqrt(Math.max(0, (tr - disc) * 0.5));
        if (lenMajor > expectedR * 3.4 && lenMinor < expectedR * 1.15) continue;
      }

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

  // 5. Warm pool-hall auto white-balance + classify detected balls cleanly
  const wbGains = estimateWarmWhiteBalance(kept);
  const finalKept = wbGains
    ? kept.map((c) => {
        const gains = ballWhiteBalance(c, wbGains);
        if (!gains) return c;
        const tx = Math.min(tilesX - 1, Math.max(0, Math.floor((c.cx / w) * tilesX)));
        const ty = Math.min(tilesY - 1, Math.max(0, Math.floor((c.cy / h) * tilesY)));
        const clothHere = tileCloth[ty * tilesX + tx];
        const estR = Math.max(minR, Math.min(maxR, Math.sqrt(c.area / Math.PI)));
        return inspectBallDisc(pixels, w, h, c.cx, c.cy, estR, c.area, expectedArea, clothHere?.h, clothHere?.v, gains) ?? c;
      })
    : kept;
  const clothVs = tileCloth.map((t) => t.v).sort((x, y) => x - y);
  return classifyBallCandidates(
    finalKept,
    Boolean(spec.isSnooker),
    (c) => ({ u: c.cx / w, v: c.cy / h }),
    clothVs[clothVs.length >> 1]
  );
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
    if (step.expectCueScratch && objectBallPocketed) {
      return {
        verdict: 'perfect',
        title: 'Follow-In Made!',
        detail: 'Object ball pocketed and cue ball followed cleanly into the pocket!',
        distanceInches: null,
        distanceBallWidths: null,
        objectBallPocketed,
        cueBallFound: false,
        cueFelt: null,
        targetCenter: targetZone ? targetZone.center : null,
        passed: true,
      };
    }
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
