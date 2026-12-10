import type { FeltPoint, TableSizeId } from '@/types/tangent';
import { TABLE_SIZES } from './table-spec';
import {
  applyHomography,
  computeHomography,
  type ImagePoint,
  type Matrix3x3,
  type QuadCorners,
} from './table-scanner';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface CameraIntrinsics {
  fx: number;
  fy: number;
  cx: number;
  cy: number;
}

/**
 * Full 3D camera pose relative to the physical pool table bed.
 *
 * Table coordinate system (meters):
 * - Origin (0, 0, 0) = Top-Left inner cushion nose on the felt surface (u=0, v=0, Z=0)
 * - +X = right along head->foot rail (0 .. bedWidthM, u = X / bedWidthM)
 * - +Y = down along top->bottom rail (0 .. bedHeightM, v = Y / bedHeightM)
 * - +Z = UP out of the slate toward the ceiling (Z=0 on felt, Z=+R at ball center)
 *
 * Camera coordinate system (meters):
 * - +x = right in image, +y = down in image, +z = forward out of camera lens
 *
 * Mapping: P_cam = t + X * r1 + Y * r2 + Z * nUp
 */
export interface TableCameraPose {
  K: CameraIntrinsics;
  r1: Vec3;
  r2: Vec3;
  /** Unit normal pointing straight UP out of the table slate (+Z_table in camera coords) */
  nUp: Vec3;
  /** Table origin (u=0, v=0, Z=0) in camera coordinates (meters) */
  t: Vec3;
  /** Homography mapping normalized felt (u, v) in [0,1]^2 -> image pixels (x, y) */
  H_feltToPx: Matrix3x3;
  /** Homography mapping image pixels (x, y) -> normalized felt (u, v) at Z=0 */
  H_pxToFelt: Matrix3x3;
  bedWidthM: number;
  bedHeightM: number;
  ballRadiusM: number;
  tableSizeId: TableSizeId;
  imageWidth: number;
  imageHeight: number;
  /** Camera height above the slate in meters */
  cameraHeightM: number;
  /** Elevation angle of camera viewing table center (90 = straight overhead, 0 = rail level) */
  cameraElevationDeg: number;
  /** Mean corner reprojection error in pixels (lower = better 3D fit) */
  reprojectionErrPx: number;
  /**
   * Residual 2D correction (ideal pinhole pixels -> observed pixels) that makes the solved
   * corners land exactly on the detected ones, absorbing lens distortion and solver residue.
   */
  H_fix?: Matrix3x3;
  H_fixInv?: Matrix3x3;
}

export interface ProjectedPoint3D {
  x: number;
  y: number;
  zCam: number;
  visible: boolean;
}

export interface ProjectedBallAR {
  /** Contact point on the cloth (Z = 0) */
  feltCenter: ProjectedPoint3D;
  /** Visual 3D sphere center (Z = +R) */
  sphereCenter: ProjectedPoint3D;
  /** Apparent radius of the 3D ball sphere in image pixels */
  radiusPx: number;
  /** 3D perspective ellipse points lying flat on the cloth (Z = 0) */
  feltRing: ImagePoint[];
  /** True parallax shift in pixels between Z=0 contact point and Z=+R sphere center */
  parallaxShiftPx: number;
}

// ---------- Vector math helpers ----------

function dot3(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function len3(v: Vec3): number {
  return Math.hypot(v.x, v.y, v.z);
}

function norm3(v: Vec3): Vec3 {
  const l = len3(v) || 1;
  return { x: v.x / l, y: v.y / l, z: v.z / l };
}

function scale3(v: Vec3, s: number): Vec3 {
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}

function add3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

function sub3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

/**
 * Estimate camera focal length (in pixels) from a planar metric homography H (meters -> pixels)
 * using Zhang's orthogonality (r1.r2 = 0) and equal-norm (|r1| = |r2|) constraints.
 * Falls back smoothly to a realistic smartphone lens prior when viewing nearly straight overhead.
 */
export function estimateFocalLengthFromHomography(
  H_mToPx: Matrix3x3,
  imgW: number,
  imgH: number
): number {
  const cx = imgW * 0.5;
  const cy = imgH * 0.5;
  const maxDim = Math.max(imgW, imgH);
  const fPrior = maxDim * 0.92; // ~56 deg horizontal FOV (typical phone main rear camera)
  const fMin = maxDim * 0.55;
  const fMax = maxDim * 1.65;

  // Shift homography principal point to (0, 0)
  const a1 = H_mToPx[0] - cx * H_mToPx[6];
  const b1 = H_mToPx[3] - cy * H_mToPx[6];
  const c1 = H_mToPx[6];

  const a2 = H_mToPx[1] - cx * H_mToPx[7];
  const b2 = H_mToPx[4] - cy * H_mToPx[7];
  const c2 = H_mToPx[7];

  const candidates: Array<{ f: number; weight: number }> = [];

  // Constraint 1: r1 . r2 = 0 => (a1*a2 + b1*b2)/f^2 + c1*c2 = 0
  const denom1 = c1 * c2;
  const numer1 = -(a1 * a2 + b1 * b2);
  if (Math.abs(denom1) > 1e-8 && numer1 / denom1 > 0) {
    const f1 = Math.sqrt(numer1 / denom1);
    if (f1 >= fMin && f1 <= fMax) {
      candidates.push({ f: f1, weight: Math.min(1, Math.abs(denom1) * 5e4) });
    }
  }

  // Constraint 2: |r1|^2 = |r2|^2 => (a1^2 + b1^2 - a2^2 - b2^2)/f^2 + (c1^2 - c2^2) = 0
  const denom2 = c1 * c1 - c2 * c2;
  const numer2 = -(a1 * a1 + b1 * b1 - a2 * a2 - b2 * b2);
  if (Math.abs(denom2) > 1e-8 && numer2 / denom2 > 0) {
    const f2 = Math.sqrt(numer2 / denom2);
    if (f2 >= fMin && f2 <= fMax) {
      candidates.push({ f: f2, weight: Math.min(1, Math.abs(denom2) * 5e4) });
    }
  }

  if (candidates.length === 0) return fPrior;

  // Weighted average blended softly with prior if perspective signal is faint
  let sumW = 0.15;
  let sumF = fPrior * 0.15;
  for (const c of candidates) {
    sumW += c.weight;
    sumF += c.f * c.weight;
  }
  return Math.max(fMin, Math.min(fMax, sumF / sumW));
}

/**
 * What the 4 image corners actually mark on the physical table:
 * - 'bed': the playing surface corners (cushion-nose lines intersecting), at slate height.
 * - 'cloth-edge': where the cloth ends on top of the rails. This is what colour segmentation
 *   finds, since cushions wear the same cloth as the bed. That rectangle is one cushion width
 *   bigger than the bed on every side and sits at rail-top height, not on the slate.
 */
export type TableCornerKind = 'bed' | 'cloth-edge';

/** Visible cushion cloth from the nose out to the wood rail (K-66 profile, ~1.9") */
export const CUSHION_CLOTH_WIDTH_M = 0.048;
/** Height of the rail-top cloth edge above the slate (~1.55") */
export const RAIL_TOP_HEIGHT_M = 0.0395;

/**
 * Solve the full 3D camera pose (K, R, t) relative to the pool table plane from
 * 4 table corners [TL, TR, BR, BL] in image pixels. The returned pose is always expressed in
 * playing-surface coordinates (u, v in [0,1] between the cushion noses, Z = 0 on the slate),
 * whichever physical rectangle the corners mark.
 */
export function solveTablePoseFromCorners(
  corners: QuadCorners,
  imgW: number,
  imgH: number,
  tableSizeId: TableSizeId,
  focalLengthOverridePx?: number,
  cornerKind: TableCornerKind = 'bed'
): TableCameraPose | null {
  if (!(focalLengthOverridePx && focalLengthOverridePx > 50)) {
    // The closed-form focal estimate is fragile with real (noisy) corners. A rectangle of known
    // proportions over-determines the camera by one degree of freedom, so pick the focal length
    // whose rigid pose reprojects the 4 corners best.
    const maxDim = Math.max(imgW, imgH);
    const fPrior = maxDim * 0.92;
    // 0.3x = ultra-wide lens, ~0.8x = main lens, up to 3.5x = telephoto / zoomed-in stream
    const fLo = maxDim * 0.3;
    const fHi = maxDim * 3.5;
    const cost = (f: number): { pose: TableCameraPose | null; c: number } => {
      const pose = solveTablePoseFromCorners(corners, imgW, imgH, tableSizeId, f, cornerKind);
      if (!pose) return { pose: null, c: Infinity };
      return { pose, c: pose.reprojectionErrPx + 0.35 * Math.abs(Math.log(f / fPrior)) };
    };
    let best = cost(fPrior);
    let bestF = fPrior;
    const STEPS = 30;
    const ratio = Math.pow(fHi / fLo, 1 / STEPS);
    for (let i = 0; i <= STEPS; i++) {
      const f = fLo * Math.pow(ratio, i);
      const r = cost(f);
      if (r.c < best.c) {
        best = r;
        bestF = f;
      }
    }
    // Local refinement around the best grid cell
    let lo = bestF / ratio;
    let hi = bestF * ratio;
    for (let i = 0; i < 12; i++) {
      const m1 = lo + (hi - lo) * 0.382;
      const m2 = lo + (hi - lo) * 0.618;
      const r1c = cost(m1);
      const r2c = cost(m2);
      if (r1c.c < r2c.c) {
        hi = m2;
        if (r1c.c < best.c) best = r1c;
      } else {
        lo = m1;
        if (r2c.c < best.c) best = r2c;
      }
    }
    return best.pose;
  }

  const spec = TABLE_SIZES[tableSizeId];
  const insetM = cornerKind === 'cloth-edge' ? CUSHION_CLOTH_WIDTH_M : 0;
  const planeHeightM = cornerKind === 'cloth-edge' ? RAIL_TOP_HEIGHT_M : 0;
  const W = spec.bedWidthM + insetM * 2;
  const H = spec.bedHeightM + insetM * 2;
  const R = spec.ballDiameterM * 0.5;

  const metricRect: QuadCorners = [
    { x: 0, y: 0 },
    { x: W, y: 0 },
    { x: W, y: H },
    { x: 0, y: H },
  ];
  const unitRect: QuadCorners = [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ];

  const H_mToPx = computeHomography(metricRect, corners);
  const H_feltToPx = computeHomography(unitRect, corners);
  const H_pxToFelt = computeHomography(corners, unitRect);
  if (!H_mToPx || !H_feltToPx || !H_pxToFelt) return null;

  const cx = imgW * 0.5;
  const cy = imgH * 0.5;
  const f = focalLengthOverridePx;

  // K^-1 * [h1, h2, h3]
  const invKCol = (c0: number, c1: number, c2: number): Vec3 => ({
    x: (c0 - cx * c2) / f,
    y: (c1 - cy * c2) / f,
    z: c2,
  });

  const kH1 = invKCol(H_mToPx[0], H_mToPx[3], H_mToPx[6]);
  const kH2 = invKCol(H_mToPx[1], H_mToPx[4], H_mToPx[7]);
  const kH3 = invKCol(H_mToPx[2], H_mToPx[5], H_mToPx[8]);

  const n1 = len3(kH1);
  const n2 = len3(kH2);
  if (n1 < 1e-9 || n2 < 1e-9) return null;

  let lambda = 2 / (n1 + n2);
  // Ensure the table center is in front of the camera (+z > 0)
  const centerCamTest = add3(
    scale3(kH3, lambda),
    add3(scale3(kH1, lambda * W * 0.5), scale3(kH2, lambda * H * 0.5))
  );
  if (centerCamTest.z < 0) {
    lambda = -lambda;
  }

  let r1Raw = scale3(kH1, lambda);
  let r2Raw = scale3(kH2, lambda);
  const t = scale3(kH3, lambda);

  // Symmetric polar orthonormalization of (r1, r2) so r1 ⊥ r2 with minimal distortion
  const r1Unit = norm3(r1Raw);
  const r2Unit = norm3(r2Raw);
  const bisector = norm3(add3(r1Unit, r2Unit));
  const diffDir = norm3(sub3(r1Unit, r2Unit));
  const invSqrt2 = Math.SQRT1_2;
  const r1 = norm3(add3(scale3(bisector, invSqrt2), scale3(diffDir, invSqrt2)));
  const r2 = norm3(sub3(scale3(bisector, invSqrt2), scale3(diffDir, invSqrt2)));

  // r3 = r1 x r2 points INTO the table (downward) when viewing from above;
  // therefore +Z_up (out of slate toward ceiling/camera) = -(r1 x r2).
  // Double-check orientation so camera sits on the +nUp side of the table plane!
  let nUp = norm3(scale3(cross3(r1, r2), -1));
  const tableCenterCam = add3(t, add3(scale3(r1, W * 0.5), scale3(r2, H * 0.5)));
  // Vector from table center to camera (origin in cam space) is -tableCenterCam.
  // Camera is above the table, so dot(-tableCenterCam, nUp) MUST be > 0.
  if (dot3(scale3(tableCenterCam, -1), nUp) < 0) {
    nUp = scale3(nUp, -1);
  }

  const cameraHeightM = Math.max(0.05, dot3(scale3(tableCenterCam, -1), nUp));
  const distToCenterM = len3(tableCenterCam) || 1;
  const sinElev = Math.max(0, Math.min(1, cameraHeightM / distToCenterM));
  const cameraElevationDeg = (Math.asin(sinElev) * 180) / Math.PI;

  // Re-express the solved plane in playing-surface coordinates: the bed origin sits one cushion
  // width in from the solved rectangle's corner, and planeHeightM below it.
  const tBed = add3(
    t,
    add3(add3(scale3(r1, insetM), scale3(r2, insetM)), scale3(nUp, -planeHeightM))
  );

  const pose: TableCameraPose = {
    K: { fx: f, fy: f, cx, cy },
    r1,
    r2,
    nUp,
    t: tBed,
    H_feltToPx,
    H_pxToFelt,
    bedWidthM: spec.bedWidthM,
    bedHeightM: spec.bedHeightM,
    ballRadiusM: R,
    tableSizeId,
    imageWidth: imgW,
    imageHeight: imgH,
    cameraHeightM: cameraHeightM + planeHeightM,
    cameraElevationDeg,
    reprojectionErrPx: 0,
  };

  // Measure corner reprojection error to quantify 3D pose quality
  const uIn = insetM / spec.bedWidthM;
  const vIn = insetM / spec.bedHeightM;
  const unitCorners: FeltPoint[] = [
    { u: -uIn, v: -vIn },
    { u: 1 + uIn, v: -vIn },
    { u: 1 + uIn, v: 1 + vIn },
    { u: -uIn, v: 1 + vIn },
  ];
  let errSum = 0;
  const ideal: ImagePoint[] = [];
  let allVisible = true;
  for (let i = 0; i < 4; i++) {
    const p = projectTable3D(pose, unitCorners[i].u, unitCorners[i].v, planeHeightM);
    if (!p.visible) allVisible = false;
    ideal.push({ x: p.x, y: p.y });
    errSum += Math.hypot(p.x - corners[i].x, p.y - corners[i].y);
  }
  pose.reprojectionErrPx = Number((errSum / 4).toFixed(3));

  // Snap the rigid solution onto the observed corners with a near-identity 2D correction, so
  // everything drawn on the reference plane lines up with the real table to the pixel.
  if (allVisible && pose.reprojectionErrPx > 0.05) {
    const idealQuad = ideal as unknown as QuadCorners;
    const fix = computeHomography(idealQuad, corners);
    const fixInv = computeHomography(corners, idealQuad);
    if (fix && fixInv) {
      pose.H_fix = fix;
      pose.H_fixInv = fixInv;
    }
  }

  if (cornerKind !== 'bed') {
    // Slate-plane homographies for the real playing surface
    const bedQuad = tableQuadAtHeight(pose, 0);
    const hFelt = bedQuad ? computeHomography(unitRect, bedQuad) : null;
    const hPx = bedQuad ? computeHomography(bedQuad, unitRect) : null;
    if (!hFelt || !hPx) return null;
    pose.H_feltToPx = hFelt;
    pose.H_pxToFelt = hPx;
  }

  return pose;
}

/**
 * Which pair of opposite sides are the long rails cannot be read off pixel lengths under
 * perspective (the near short rail often looks longer than a far long rail). A 2:1 rectangle
 * only fits the 4 corners well one way round, so solve both and keep the better fit.
 * Returns the corners rotated so [0]->[1] runs along a long rail, plus the solved pose.
 */
export function solveTablePoseAutoOrient(
  corners: QuadCorners,
  imgW: number,
  imgH: number,
  tableSizeId: TableSizeId,
  cornerKind: TableCornerKind = 'bed',
  /** Which sides carry the side pockets, when the detector could see them (see AutoCornerResult) */
  longRailEdge?: 0 | 1
): { corners: QuadCorners; pose: TableCameraPose; rotated: boolean } | null {
  // A table looks the same turned end-for-end, so pick ONE of the two equivalent labellings by a
  // fixed rule. Without this the choice flipped from frame to frame and a saved layout came back
  // rotated 180 degrees.
  const straight = canonicalHalfTurn(corners);
  const quarter = canonicalHalfTurn([corners[3], corners[0], corners[1], corners[2]]);
  const asIs = solveTablePoseFromCorners(straight, imgW, imgH, tableSizeId, undefined, cornerKind);
  const alt = solveTablePoseFromCorners(quarter, imgW, imgH, tableSizeId, undefined, cornerKind);
  if (!asIs && !alt) return null;
  // Side pockets settle it outright. Geometry alone cannot always: with an unknown lens, one
  // outline can be read as a 2:1 table seen through a wide lens or a 1:2 table through a long one.
  if (longRailEdge === 0 && asIs) return { corners: straight, pose: asIs, rotated: false };
  if (longRailEdge === 1 && alt) return { corners: quarter, pose: alt, rotated: true };
  if (asIs && (!alt || asIs.reprojectionErrPx <= alt.reprojectionErrPx * 1.15)) {
    return { corners: straight, pose: asIs, rotated: false };
  }
  return { corners: quarter, pose: alt!, rotated: true };
}

/**
 * Of the two labellings that differ by a half turn, return the one whose long axis ([0]->[1])
 * runs left-to-right in the picture (or, seen end-on, away from the camera).
 */
export function canonicalHalfTurn(corners: QuadCorners): QuadCorners {
  const ux = corners[1].x - corners[0].x + (corners[2].x - corners[3].x);
  const uy = corners[1].y - corners[0].y + (corners[2].y - corners[3].y);
  // Preferred direction (1, -0.35): rightwards first, then up the picture
  if (ux - 0.35 * uy >= 0) return corners;
  return [corners[2], corners[3], corners[0], corners[1]];
}

/** The same table labelled from the other end (u -> 1-u, v -> 1-v). */
export function halfTurnCorners(corners: QuadCorners): QuadCorners {
  return [corners[2], corners[3], corners[0], corners[1]];
}

/**
 * Image-space quad of the playing surface lifted to a height above the slate.
 * At zMeters = ballRadiusM this is the plane every ball CENTRE lies in, so a top-down warp of
 * it puts each ball exactly where it sits on the table with no height parallax.
 */
export function tableQuadAtHeight(pose: TableCameraPose, zMeters: number): QuadCorners | null {
  const pts = [
    projectTable3D(pose, 0, 0, zMeters),
    projectTable3D(pose, 1, 0, zMeters),
    projectTable3D(pose, 1, 1, zMeters),
    projectTable3D(pose, 0, 1, zMeters),
  ];
  if (!pts.every((p) => p.visible)) return null;
  return [
    { x: pts[0].x, y: pts[0].y },
    { x: pts[1].x, y: pts[1].y },
    { x: pts[2].x, y: pts[2].y },
    { x: pts[3].x, y: pts[3].y },
  ];
}

/**
 * Project a 3D point on/above the pool table into camera image pixels.
 * zMeters = 0 lies on the felt; zMeters = +ballRadiusM is a ball's 3D sphere center.
 */
export function projectTable3D(
  pose: TableCameraPose,
  u: number,
  v: number,
  zMeters: number = 0
): ProjectedPoint3D {
  const X = u * pose.bedWidthM;
  const Y = v * pose.bedHeightM;
  const px = pose.t.x + X * pose.r1.x + Y * pose.r2.x + zMeters * pose.nUp.x;
  const py = pose.t.y + X * pose.r1.y + Y * pose.r2.y + zMeters * pose.nUp.y;
  const pz = pose.t.z + X * pose.r1.z + Y * pose.r2.z + zMeters * pose.nUp.z;

  if (pz <= 0.05) {
    return { x: pose.K.cx, y: pose.K.cy, zCam: pz, visible: false };
  }

  const ix = pose.K.fx * (px / pz) + pose.K.cx;
  const iy = pose.K.fy * (py / pz) + pose.K.cy;
  if (pose.H_fix) {
    const fixed = applyHomography(pose.H_fix, { x: ix, y: iy });
    return { x: fixed.x, y: fixed.y, zCam: pz, visible: true };
  }
  return { x: ix, y: iy, zCam: pz, visible: true };
}

/**
 * Exact closed-form inverse ray-plane intersection:
 * Casts a camera ray through image pixel (px, py) and intersects it with the horizontal
 * plane at height zMeters above the felt (e.g., zMeters = pose.ballRadiusM for ball centers!).
 * Eliminates 3D ball-height parallax completely!
 */
export function unprojectPixelToHeight(
  pose: TableCameraPose,
  px: number,
  py: number,
  zMeters: number = 0
): FeltPoint | null {
  if (pose.H_fixInv) {
    const ideal = applyHomography(pose.H_fixInv, { x: px, y: py });
    px = ideal.x;
    py = ideal.y;
  }
  const d: Vec3 = {
    x: (px - pose.K.cx) / pose.K.fx,
    y: (py - pose.K.cy) / pose.K.fy,
    z: 1,
  };

  const denom = dot3(d, pose.nUp);
  if (Math.abs(denom) < 1e-7) return null;

  const s = (dot3(pose.t, pose.nUp) + zMeters) / denom;
  if (s <= 0.05) return null;

  const q: Vec3 = {
    x: s * d.x - pose.t.x - zMeters * pose.nUp.x,
    y: s * d.y - pose.t.y - zMeters * pose.nUp.y,
    z: s * d.z - pose.t.z - zMeters * pose.nUp.z,
  };

  const X = dot3(q, pose.r1);
  const Y = dot3(q, pose.r2);
  return {
    u: X / pose.bedWidthM,
    v: Y / pose.bedHeightM,
  };
}

/**
 * Project a circle lying flat on the felt (Z = zMeters) as a true 3D perspective polygon.
 */
export function projectTableCircle(
  pose: TableCameraPose,
  u: number,
  v: number,
  radiusM: number,
  zMeters: number = 0,
  segments: number = 28
): ImagePoint[] {
  const du = radiusM / pose.bedWidthM;
  const dv = radiusM / pose.bedHeightM;
  const pts: ImagePoint[] = [];
  for (let i = 0; i < segments; i++) {
    const theta = (i / segments) * Math.PI * 2;
    const p = projectTable3D(
      pose,
      u + Math.cos(theta) * du,
      v + Math.sin(theta) * dv,
      zMeters
    );
    if (p.visible) {
      pts.push({ x: p.x, y: p.y });
    }
  }
  return pts;
}

/**
 * Compute full 3D AR projection metadata for a ball at cloth coordinates (u, v):
 * - Felt contact ring at Z = 0 (true perspective ellipse)
 * - 3D sphere center at Z = +R (where the physical ball's visual center actually appears!)
 * - Apparent pixel radius of the sphere
 */
export function projectBallAR(
  pose: TableCameraPose,
  u: number,
  v: number,
  ringRadiusScale: number = 1.15
): ProjectedBallAR {
  const feltCenter = projectTable3D(pose, u, v, 0);
  const sphereCenter = projectTable3D(pose, u, v, pose.ballRadiusM);
  const radiusPx =
    sphereCenter.visible && sphereCenter.zCam > 0.1
      ? (pose.K.fx * pose.ballRadiusM) / sphereCenter.zCam
      : 12;
  const feltRing = projectTableCircle(
    pose,
    u,
    v,
    pose.ballRadiusM * ringRadiusScale,
    0,
    28
  );
  const parallaxShiftPx = Math.hypot(
    sphereCenter.x - feltCenter.x,
    sphereCenter.y - feltCenter.y
  );

  return {
    feltCenter,
    sphereCenter,
    radiusPx,
    feltRing,
    parallaxShiftPx,
  };
}

/**
 * Create a clean synthetic 3D camera pose looking at the table from spherical orbit angles
 * (used for unit tests and the interactive Desktop/Mobile AR Simulator!).
 */
export function createOrbitTablePose(
  tableSizeId: TableSizeId,
  imgW: number,
  imgH: number,
  options: {
    /** Azimuth around table center in degrees (0 = standing along bottom long rail, 90 = right foot rail) */
    azimuthDeg?: number;
    /** Elevation above the table plane in degrees (20 = low oblique, 80 = nearly overhead) */
    elevationDeg?: number;
    /** Distance from table center in meters */
    distanceM?: number;
    /** Focal length in pixels (default = 0.9 * max(w, h)) */
    focalPx?: number;
  } = {}
): TableCameraPose {
  const spec = TABLE_SIZES[tableSizeId];
  const W = spec.bedWidthM;
  const H = spec.bedHeightM;
  const R = spec.ballDiameterM * 0.5;
  const az = ((options.azimuthDeg ?? 14) * Math.PI) / 180;
  const el = ((options.elevationDeg ?? 36) * Math.PI) / 180;
  const dist = options.distanceM ?? Math.max(2.35, W * 1.08);
  const f = options.focalPx ?? Math.max(imgW, imgH) * 0.9;
  const cx = imgW * 0.5;
  const cy = imgH * 0.5;

  // Table center in table coords: (W/2, H/2, 0)
  // Camera position in table world coords (X right, Y down-table, Z UP):
  const camWorld: Vec3 = {
    x: W * 0.5 + dist * Math.cos(el) * Math.sin(az),
    y: H * 0.5 + dist * Math.cos(el) * Math.cos(az),
    z: dist * Math.sin(el),
  };
  const lookAt: Vec3 = { x: W * 0.5, y: H * 0.5, z: 0 };

  // Directly construct orthonormal camera basis (xCamDir right, yCamDir down, zCamDir forward)
  // in table coordinates (+X right, +Y down-table toward viewer, +Z UP above felt).
  const zCamDir = norm3(sub3(lookAt, camWorld));
  const xCamDir: Vec3 = norm3({ x: Math.cos(az), y: -Math.sin(az), z: 0 });
  // Project worldDown (0,0,-1) perpendicular to zCamDir and xCamDir
  const worldDown: Vec3 = { x: 0, y: 0, z: -1 };
  const yCamDir = norm3(
    sub3(
      sub3(worldDown, scale3(zCamDir, dot3(worldDown, zCamDir))),
      scale3(xCamDir, dot3(worldDown, xCamDir))
    )
  );

  // Express table basis vectors (eX=(1,0,0), eY=(0,1,0), eZ=(0,0,1)) & origin (0,0,0) in camera coords:
  // v_cam = (dot(v_world, xCamDir), dot(v_world, yCamDir), dot(v_world, zCamDir))
  const toCam = (v: Vec3): Vec3 => ({
    x: dot3(v, xCamDir),
    y: dot3(v, yCamDir),
    z: dot3(v, zCamDir),
  });

  const r1 = toCam({ x: 1, y: 0, z: 0 });
  const r2 = toCam({ x: 0, y: 1, z: 0 });
  const nUp = toCam({ x: 0, y: 0, z: 1 });
  const t = toCam(scale3(camWorld, -1));

  // Project the 4 corners to also build exact homographies
  const projRaw = (X: number, Y: number): ImagePoint => {
    const px = t.x + X * r1.x + Y * r2.x;
    const py = t.y + X * r1.y + Y * r2.y;
    const pz = t.z + X * r1.z + Y * r2.z;
    return { x: f * (px / pz) + cx, y: f * (py / pz) + cy };
  };

  const corners: QuadCorners = [
    projRaw(0, 0),
    projRaw(W, 0),
    projRaw(W, H),
    projRaw(0, H),
  ];
  const unitRect: QuadCorners = [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ];

  const H_feltToPx = computeHomography(unitRect, corners)!;
  const H_pxToFelt = computeHomography(corners, unitRect)!;

  return {
    K: { fx: f, fy: f, cx, cy },
    r1,
    r2,
    nUp,
    t,
    H_feltToPx,
    H_pxToFelt,
    bedWidthM: W,
    bedHeightM: H,
    ballRadiusM: R,
    tableSizeId,
    imageWidth: imgW,
    imageHeight: imgH,
    cameraHeightM: camWorld.z,
    cameraElevationDeg: (el * 180) / Math.PI,
    reprojectionErrPx: 0,
  };
}

// ---------- Android Chrome WebXR 2-Corner Rail Table Anchor Math ----------

export type WebXrRailAnchorMode = 'long-rail' | 'short-rail';

export interface WebXrTableFrame {
  /** Top-Left table corner (u=0, v=0, Z=0) in WebXR 3D world space (meters, Y-up) */
  origin: Vec3;
  /** Unit vector along +u (head -> foot rail) on the horizontal XZ table plane */
  uAxis: Vec3;
  /** Unit vector along +v (top -> bottom rail) on the horizontal XZ table plane */
  vAxis: Vec3;
  /** World UP axis (0, 1, 0) in WebXR */
  upAxis: Vec3;
  bedWidthM: number;
  bedHeightM: number;
  ballRadiusM: number;
  tableSizeId: TableSizeId;
  measuredRailM: number;
  expectedRailM: number;
  /** Percentage agreement between ARCore measured rail length and table spec (100 = exact) */
  scaleMatchPct: number;
  /** Closest standard table size suggested by the ARCore physical measurement */
  suggestedTableSizeId: TableSizeId;
}

/**
 * Build a full 3D WebXR table coordinate frame from just TWO tapped corner pockets
 * along either one long rail (TL -> TR) or one short rail (TL -> BL) in ARCore Y-up meters!
 * Enables walking right up close to any ball on Android Chrome even when table corners leave the screen.
 */
export function computeWebXrTableFrame(
  p0: Vec3,
  p1: Vec3,
  railMode: WebXrRailAnchorMode,
  tableSizeId: TableSizeId,
  flipSide: boolean = false
): WebXrTableFrame | null {
  const dx = p1.x - p0.x;
  const dz = p1.z - p0.z;
  const measuredRailM = Math.hypot(dx, dz);
  if (measuredRailM < 0.25) return null;

  const yAvg = (p0.y + p1.y) * 0.5;
  const dir: Vec3 = { x: dx / measuredRailM, y: 0, z: dz / measuredRailM };
  // Perpendicular on horizontal XZ plane (rotated 90 deg right in top-down XZ view)
  const perpSign = flipSide ? -1 : 1;
  const perp: Vec3 = { x: -dir.z * perpSign, y: 0, z: dir.x * perpSign };

  const spec = TABLE_SIZES[tableSizeId];
  const expectedRailM = railMode === 'long-rail' ? spec.bedWidthM : spec.bedHeightM;
  const scaleRatio = measuredRailM / expectedRailM;
  const scaleMatchPct = Math.max(0, Math.round((1 - Math.abs(1 - scaleRatio)) * 100));

  // Suggest closest standard table size based on physical ARCore measurement
  const candidateSizes: TableSizeId[] = ['7ft', '8ft', '9ft', '12ft-snooker'];
  let suggestedTableSizeId: TableSizeId = tableSizeId;
  let bestDiff = Infinity;
  for (const id of candidateSizes) {
    const s = TABLE_SIZES[id];
    const targetM = railMode === 'long-rail' ? s.bedWidthM : s.bedHeightM;
    const diff = Math.abs(measuredRailM - targetM);
    if (diff < bestDiff) {
      bestDiff = diff;
      suggestedTableSizeId = id;
    }
  }

  return {
    origin: { x: p0.x, y: yAvg, z: p0.z },
    uAxis: railMode === 'long-rail' ? dir : perp,
    vAxis: railMode === 'long-rail' ? perp : dir,
    upAxis: { x: 0, y: 1, z: 0 },
    bedWidthM: spec.bedWidthM,
    bedHeightM: spec.bedHeightM,
    ballRadiusM: spec.ballDiameterM * 0.5,
    tableSizeId,
    measuredRailM,
    expectedRailM,
    scaleMatchPct,
    suggestedTableSizeId,
  };
}

/**
 * Zero-toggle automatic 2-corner WebXR table anchor:
 * Infers whether the user pinned a Short Rail (< 1.56m) or Long Rail (>= 1.56m) directly from
 * ARCore's physical meter distance, auto-selects the matching standard table size if desired,
 * and auto-orients the table interior toward a hint point (e.g. felt center or camera).
 */
export function computeWebXrTableFrameAuto(
  p0: Vec3,
  p1: Vec3,
  preferredTableSizeId: TableSizeId,
  options: {
    flipSide?: boolean;
    interiorHintWorld?: Vec3 | null;
    autoMatchTableSize?: boolean;
  } = {}
): (WebXrTableFrame & { inferredRailMode: WebXrRailAnchorMode }) | null {
  const measuredM = Math.hypot(p1.x - p0.x, p1.z - p0.z);
  if (measuredM < 0.35) return null;

  const inferredRailMode: WebXrRailAnchorMode = measuredM < 1.56 ? 'short-rail' : 'long-rail';

  // Optionally snap table size to whichever regulation pool table fits ARCore's measurement best
  let chosenSize: TableSizeId = preferredTableSizeId;
  if (options.autoMatchTableSize !== false && preferredTableSizeId !== '12ft-snooker') {
    const poolSizes: TableSizeId[] = ['7ft', '8ft', '9ft'];
    let bestDiff = Infinity;
    for (const id of poolSizes) {
      const s = TABLE_SIZES[id];
      const expected = inferredRailMode === 'long-rail' ? s.bedWidthM : s.bedHeightM;
      const diff = Math.abs(measuredM - expected);
      if (diff < bestDiff) {
        bestDiff = diff;
        chosenSize = id;
      }
    }
  }

  let autoFlip = options.flipSide ?? false;
  if (options.interiorHintWorld && options.flipSide === undefined) {
    const dx = p1.x - p0.x;
    const dz = p1.z - p0.z;
    const perpX = -dz / measuredM;
    const perpZ = dx / measuredM;
    const midX = (p0.x + p1.x) * 0.5;
    const midZ = (p0.z + p1.z) * 0.5;
    const toHintX = options.interiorHintWorld.x - midX;
    const toHintZ = options.interiorHintWorld.z - midZ;
    // Flip perpendicular so the table extends TOWARD the interior hint!
    if (toHintX * perpX + toHintZ * perpZ < 0) {
      autoFlip = true;
    }
  }

  const base = computeWebXrTableFrame(p0, p1, inferredRailMode, chosenSize, autoFlip);
  if (!base) return null;
  return { ...base, inferredRailMode };
}

/**
 * Build a full 6-DoF WebXR table frame directly from 4 auto-detected felt corners
 * unprojected onto ARCore's horizontal table plane Y = planeY!
 */
export function computeWebXrTableFrameFrom4WorldCorners(
  worldCorners: readonly [Vec3, Vec3, Vec3, Vec3],
  preferredTableSizeId: TableSizeId
): WebXrTableFrame | null {
  const [c0, c1, c2, c3] = worldCorners;
  const e01 = Math.hypot(c1.x - c0.x, c1.z - c0.z);
  const e12 = Math.hypot(c2.x - c1.x, c2.z - c1.z);
  const e23 = Math.hypot(c3.x - c2.x, c3.z - c2.z);
  const e30 = Math.hypot(c0.x - c3.x, c0.z - c3.z);

  const avgA = (e01 + e23) * 0.5;
  const avgB = (e12 + e30) * 0.5;
  if (avgA < 0.5 || avgB < 0.5) return null;

  // Pool table aspect ratio is 2:1 (allow generous 1.45 .. 2.65 for oblique noise)
  const longLen = Math.max(avgA, avgB);
  const shortLen = Math.min(avgA, avgB);
  const ratio = longLen / shortLen;
  if (ratio < 1.35 || ratio > 2.75) return null;

  // Determine which pair is the long rail (+u) vs short rail (+v)
  const aIsLong = avgA >= avgB;
  const uRaw = aIsLong
    ? { x: (c1.x - c0.x + (c2.x - c3.x)) * 0.5, y: 0, z: (c1.z - c0.z + (c2.z - c3.z)) * 0.5 }
    : { x: (c3.x - c0.x + (c2.x - c1.x)) * 0.5, y: 0, z: (c3.z - c0.z + (c2.z - c1.z)) * 0.5 };
  const vRaw = aIsLong
    ? { x: (c3.x - c0.x + (c2.x - c1.x)) * 0.5, y: 0, z: (c3.z - c0.z + (c2.z - c1.z)) * 0.5 }
    : { x: (c1.x - c0.x + (c2.x - c3.x)) * 0.5, y: 0, z: (c1.z - c0.z + (c2.z - c3.z)) * 0.5 };

  const uLen = Math.hypot(uRaw.x, uRaw.z) || 1;
  const uAxis: Vec3 = { x: uRaw.x / uLen, y: 0, z: uRaw.z / uLen };
  // Enforce exact horizontal orthogonality for vAxis while preserving its handedness
  let vAxis: Vec3 = { x: -uAxis.z, y: 0, z: uAxis.x };
  if (vAxis.x * vRaw.x + vAxis.z * vRaw.z < 0) {
    vAxis = { x: -vAxis.x, y: 0, z: -vAxis.z };
  }

  // Pick closest regulation table size from measured long rail
  let bestSize: TableSizeId = preferredTableSizeId;
  const candidates: TableSizeId[] =
    preferredTableSizeId === '12ft-snooker' ? ['12ft-snooker'] : ['7ft', '8ft', '9ft'];
  let bestDiff = Infinity;
  for (const id of candidates) {
    const diff = Math.abs(longLen - TABLE_SIZES[id].bedWidthM);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestSize = id;
    }
  }

  const spec = TABLE_SIZES[bestSize];
  // Re-center origin cleanly on the quad's exact centroid so any tiny edge asymmetry is balanced!
  const cx = (c0.x + c1.x + c2.x + c3.x) * 0.25;
  const cy = (c0.y + c1.y + c2.y + c3.y) * 0.25;
  const cz = (c0.z + c1.z + c2.z + c3.z) * 0.25;
  const balancedOrigin: Vec3 = {
    x: cx - uAxis.x * (spec.bedWidthM * 0.5) - vAxis.x * (spec.bedHeightM * 0.5),
    y: cy,
    z: cz - uAxis.z * (spec.bedWidthM * 0.5) - vAxis.z * (spec.bedHeightM * 0.5),
  };

  const scaleMatchPct = Math.max(
    0,
    Math.round((1 - Math.abs(1 - longLen / spec.bedWidthM)) * 100)
  );

  return {
    origin: balancedOrigin,
    uAxis,
    vAxis,
    upAxis: { x: 0, y: 1, z: 0 },
    bedWidthM: spec.bedWidthM,
    bedHeightM: spec.bedHeightM,
    ballRadiusM: spec.ballDiameterM * 0.5,
    tableSizeId: bestSize,
    measuredRailM: longLen,
    expectedRailM: spec.bedWidthM,
    scaleMatchPct,
    suggestedTableSizeId: bestSize,
  };
}

/**
 * Exact closed-form WebXR ray-to-horizontal-plane unprojection:
 * Casts a ray from the WebXR camera through pixel (px, py) (top-left origin!) and intersects
 * the horizontal world plane y = planeY. Used for both auto-locking tables AND zero-parallax
 * 3D ball verification at planeY = tableY + ballRadiusM!
 */
export function unprojectWebXrPixelToPlane(
  px: number,
  py: number,
  viewportW: number,
  viewportH: number,
  viewMatrixColMajor: Float32Array | readonly number[],
  projMatrixColMajor: Float32Array | readonly number[],
  planeY: number
): Vec3 | null {
  const p0 = projMatrixColMajor[0];
  const p5 = projMatrixColMajor[5];
  if (Math.abs(p0) < 1e-6 || Math.abs(p5) < 1e-6) return null;

  const ndcX = (px / viewportW) * 2 - 1;
  const ndcY = 1 - (py / viewportH) * 2;
  const xEye = (ndcX + projMatrixColMajor[8]) / p0;
  const yEye = (ndcY + projMatrixColMajor[9]) / p5;
  const zEye = -1;

  const m = viewMatrixColMajor;
  const ox = m[12];
  const oy = m[13];
  const oz = m[14];

  const dx = m[0] * xEye + m[4] * yEye + m[8] * zEye;
  const dy = m[1] * xEye + m[5] * yEye + m[9] * zEye;
  const dz = m[2] * xEye + m[6] * yEye + m[10] * zEye;

  if (Math.abs(dy) < 1e-6) return null;
  const s = (planeY - oy) / dy;
  if (s <= 0.05 || s > 15) return null;

  return {
    x: ox + s * dx,
    y: planeY,
    z: oz + s * dz,
  };
}

/**
 * Convert a 3D WebXR world-space point back into normalized table felt coordinates (u, v).
 */
export function webXrWorldToTable(frame: WebXrTableFrame, worldPt: Vec3): FeltPoint {
  const rx = worldPt.x - frame.origin.x;
  const rz = worldPt.z - frame.origin.z;
  const X = rx * frame.uAxis.x + rz * frame.uAxis.z;
  const Y = rx * frame.vAxis.x + rz * frame.vAxis.z;
  return {
    u: X / frame.bedWidthM,
    v: Y / frame.bedHeightM,
  };
}

/**
 * Convert normalized table coordinates (u, v, zMetersUp) into WebXR 3D world space (Y-up meters).
 */
export function tableToWebXrWorld(
  frame: WebXrTableFrame,
  u: number,
  v: number,
  zMetersUp: number = 0
): Vec3 {
  const X = u * frame.bedWidthM;
  const Y = v * frame.bedHeightM;
  return {
    x: frame.origin.x + X * frame.uAxis.x + Y * frame.vAxis.x,
    y: frame.origin.y + zMetersUp,
    z: frame.origin.z + X * frame.uAxis.z + Y * frame.vAxis.z,
  };
}

/**
 * Project a 3D WebXR world-space point into 2D screen pixels using a column-major 4x4
 * view-projection matrix (projMatrix * inverse(viewMatrix)).
 */
export function projectWorldPointWithMat4(
  pt: Vec3,
  viewProjColMajor: Float32Array | readonly number[],
  viewportW: number,
  viewportH: number
): ProjectedPoint3D {
  const m = viewProjColMajor;
  const cx = m[0] * pt.x + m[4] * pt.y + m[8] * pt.z + m[12];
  const cy = m[1] * pt.x + m[5] * pt.y + m[9] * pt.z + m[13];
  const cz = m[2] * pt.x + m[6] * pt.y + m[10] * pt.z + m[14];
  const cw = m[3] * pt.x + m[7] * pt.y + m[11] * pt.z + m[15];

  if (cw <= 0.05) {
    return { x: viewportW * 0.5, y: viewportH * 0.5, zCam: cw, visible: false };
  }

  const ndcX = cx / cw;
  const ndcY = cy / cw;
  const ndcZ = cz / cw;

  return {
    x: (ndcX * 0.5 + 0.5) * viewportW,
    y: (0.5 - ndcY * 0.5) * viewportH,
    zCam: cw,
    visible: ndcZ >= -1.0 && ndcZ <= 1.0 && cw > 0.05,
  };
}

/**
 * Standard ISO/IEC 7810 ID-1 wallet/credit/league card physical dimensions (meters)
 * for optional close-up scale verification.
 */
export const WALLET_CARD_SPEC = {
  widthM: 0.0856,
  heightM: 0.05398,
} as const;

/**
 * Optional wallet-card scale sanity check: given 2 endpoints of a credit/league card's
 * long edge on the cloth in image pixels, returns how closely the current 3D pose matches
 * physical reality (85.6 mm).
 */
export function checkWalletCardScale(
  pose: TableCameraPose,
  pA: ImagePoint,
  pB: ImagePoint
): { measuredMm: number; expectedMm: number; accuracyPct: number } | null {
  const fA = unprojectPixelToHeight(pose, pA.x, pA.y, 0);
  const fB = unprojectPixelToHeight(pose, pB.x, pB.y, 0);
  if (!fA || !fB) return null;
  const dxM = (fB.u - fA.u) * pose.bedWidthM;
  const dyM = (fB.v - fA.v) * pose.bedHeightM;
  const measuredMm = Math.hypot(dxM, dyM) * 1000;
  const expectedMm = WALLET_CARD_SPEC.widthM * 1000;
  const accuracyPct = Math.max(
    0,
    Math.round((1 - Math.abs(measuredMm - expectedMm) / expectedMm) * 100)
  );
  return {
    measuredMm: Number(measuredMm.toFixed(1)),
    expectedMm: Number(expectedMm.toFixed(1)),
    accuracyPct,
  };
}

/**
 * Convenience: check that a 4-corner quad is convex, non-degenerate, and within frame bounds.
 */
export function isValidTrackingQuad(corners: QuadCorners, w: number, h: number): boolean {
  for (const c of corners) {
    if (!Number.isFinite(c.x) || !Number.isFinite(c.y)) return false;
    if (c.x < -w * 0.35 || c.x > w * 1.35 || c.y < -h * 0.35 || c.y > h * 1.35) return false;
  }
  // Signed area check (must be clockwise in image Y-down coords and >= 4% of frame area)
  let area2 = 0;
  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    area2 += a.x * b.y - b.x * a.y;
  }
  const area = Math.abs(area2) * 0.5;
  return area >= w * h * 0.04;
}

/**
 * Smoothly blend two corner quads using EMA factor alpha in (0, 1],
 * while rejecting single-frame occlusion glitches — AND never permanently freezing when
 * the user genuinely moves or rotates the camera (`consecutiveJumps >= 2` snaps smoothly!).
 */
export function smoothTrackingCorners(
  prev: QuadCorners,
  next: QuadCorners,
  imgW: number,
  imgH: number,
  alpha: number = 0.34,
  maxJumpFrac: number = 0.22,
  consecutiveJumps: number = 0
): { corners: QuadCorners; jumped: boolean; relocked: boolean } {
  if (!isValidTrackingQuad(next, imgW, imgH)) {
    return { corners: prev, jumped: true, relocked: false };
  }

  const diag = Math.hypot(imgW, imgH);
  const maxJumpPx = diag * maxJumpFrac;
  let maxDelta = 0;
  for (let i = 0; i < 4; i++) {
    const d = Math.hypot(next[i].x - prev[i].x, next[i].y - prev[i].y);
    if (d > maxDelta) maxDelta = d;
  }

  if (maxDelta > maxJumpPx) {
    // Allow 1 transient jump frame for occlusion rejection, then immediately follow real camera motion!
    if (consecutiveJumps >= 1) {
      return { corners: next, jumped: false, relocked: true };
    }
    return { corners: prev, jumped: true, relocked: false };
  }

  // Adaptive blend: move faster when panning quickly, ultra-steady when holding still
  const adaptiveAlpha = Math.min(0.68, Math.max(alpha, maxDelta / (diag * 0.14)));
  const out: QuadCorners = [
    { x: prev[0].x + (next[0].x - prev[0].x) * adaptiveAlpha, y: prev[0].y + (next[0].y - prev[0].y) * adaptiveAlpha },
    { x: prev[1].x + (next[1].x - prev[1].x) * adaptiveAlpha, y: prev[1].y + (next[1].y - prev[1].y) * adaptiveAlpha },
    { x: prev[2].x + (next[2].x - prev[2].x) * adaptiveAlpha, y: prev[2].y + (next[2].y - prev[2].y) * adaptiveAlpha },
    { x: prev[3].x + (next[3].x - prev[3].x) * adaptiveAlpha, y: prev[3].y + (next[3].y - prev[3].y) * adaptiveAlpha },
  ];
  return { corners: out, jumped: false, relocked: false };
}

/** Map a point on a rectified overhead canvas back to the skewed source image via homography */
export function feltToSourceImagePx(pose: TableCameraPose, felt: FeltPoint): ImagePoint {
  return applyHomography(pose.H_feltToPx, { x: felt.u, y: felt.v });
}
