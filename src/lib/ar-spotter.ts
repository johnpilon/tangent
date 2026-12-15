import type { BallType, ClothColorId, FeltPoint, PlacedBall, TableSizeId } from '@/types/tangent';
import { groupOf } from './game';
import { BALL_META, getBallLabel, TABLE_SIZES } from './table-spec';
import {
  projectBallAR,
  projectTable3D,
  projectTableCircle,
  projectWorldPointWithMat4,
  solveTablePoseFromCorners,
  tableQuadAtHeight,
  tableToWebXrWorld,
  unprojectPixelToHeight,
  unprojectWebXrPixelToPlane,
  webXrWorldToTable,
  type ProjectedBallAR,
  type TableCameraPose,
  type TableCornerKind,
  type WebXrTableFrame,
} from './ar-pose';
import {
  balancePixel,
  ballWhiteBalance,
  classifyBallCandidates,
  clothSampleFromRgbLists,
  computeHomography,
  detectBallsFromWarpedPixels,
  detectClothColorPreset,
  estimateWarmWhiteBalance,
  inspectBallDisc,
  isBallPixelVsCloth,
  WARP_HEIGHT,
  WARP_WIDTH,
  warpPixelsPerspective,
  type ClothSample,
  type DetectedBall,
  type ImagePoint,
  type QuadCorners,
  type RawCandidate,
} from './table-scanner';

export type ArToleranceId = 'easy' | 'league' | 'tight' | 'pro';

export interface ArTolerancePreset {
  id: ArToleranceId;
  label: string;
  shortLabel: string;
  /** Maximum allowed center-to-center placement error in millimeters */
  maxErrorMm: number;
  description: string;
}

export const AR_TOLERANCES: Record<ArToleranceId, ArTolerancePreset> = {
  easy: {
    id: 'easy',
    label: 'Relaxed',
    shortLabel: '±¾ ball',
    maxErrorMm: 43,
    description: 'Allow three quarters of a pool ball for casual setups',
  },
  league: {
    id: 'league',
    label: 'League (±½ ball)',
    shortLabel: '±½ ball',
    maxErrorMm: 28.6, // 0.5 * 57.15 mm = 1.125 in
    description: 'Practical league-night spotting tolerance (~1.1 in)',
  },
  tight: {
    id: 'tight',
    label: 'Tight (±¼ ball)',
    shortLabel: '±¼ ball',
    maxErrorMm: 14.3, // 0.25 * 57.15 mm = 0.56 in
    description: 'Precision drill practice (~0.55 in)',
  },
  pro: {
    id: 'pro',
    label: 'Pro (±8 mm)',
    shortLabel: '±8 mm',
    maxErrorMm: 8.0, // ~0.31 in
    description: 'Strict tournament recreation (~0.3 in)',
  },
};

/**
 * missing: nothing there yet; close: a ball (of the right identity) is on its way;
 * locked: on its spot; wrong-ball: a clearly different ball sits on the spot;
 * occluded: a hand / cue is covering the spot.
 */
export type BallSpotStatus = 'missing' | 'close' | 'locked' | 'wrong-ball' | 'occluded';

/** Same distance cues for the camera and world-tracked views. */
export function spotColor(status: BallSpotStatus, errorMm: number | null, tolerance: ArToleranceId) {
  if (status === 'locked') return '#44ed9e';
  if (status === 'wrong-ball') return '#ff5266';
  if (status !== 'close' || errorMm === null) return '#c0e6ff';
  const remaining = errorMm - AR_TOLERANCES[tolerance].maxErrorMm;
  return remaining <= 35 ? '#ffe366' : remaining <= 110 ? '#ff9b46' : '#ff615e';
}

export interface ClothColorProfile {
  r: number;
  g: number;
  b: number;
  h: number;
  s: number;
  v: number;
}

export interface BallSpotTrackMemory {
  locked: boolean;
  inRangeFrames: number;
  missingFrames: number;
  lastDetectedFelt?: FeltPoint;
  /** A user corrected the identity of the ball currently occupying this spot. */
  confirmedByUser?: boolean;
}

export interface BallSpotVerification {
  ballId: string;
  ballType: BallType;
  targetFelt: FeltPoint;
  projection: ProjectedBallAR;
  status: BallSpotStatus;
  /** True on the exact frame the ball transitions into 'locked' (triggers haptic/pulse) */
  justLocked: boolean;
  /** True physical felt coordinates of the detected ball (parallax-corrected at Z = +R) */
  detectedFelt: FeltPoint | null;
  detectedType?: BallType;
  /** Detected pixel center in the live camera frame */
  detectedPx: ImagePoint | null;
  /** Center-to-center physical error in millimeters */
  errorMm: number | null;
  /** Center-to-center physical error in inches */
  errorInches: number | null;
  /** Center-to-center physical error in ball widths */
  errorBallWidths: number | null;
  /** Screen-space vector from detected ball toward target ring */
  nudgeDxPx: number;
  nudgeDyPx: number;
  /** Human-readable directional nudge e.g. "← 0.8\"" */
  nudgeText: string | null;
  /** Gentle warning if an obvious wrong ball is placed (e.g. Cue vs 8-ball) */
  colorWarning: string | null;
  /** Updated temporal memory to carry into next frame */
  nextMemory: BallSpotTrackMemory;
}

export interface ArFrameVerificationResult {
  balls: BallSpotVerification[];
  lockedCount: number;
  totalCount: number;
  allLocked: boolean;
  cloth: ClothColorProfile;
}

// ---------- Color & Shadow-Aware Math ----------

function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d > 1e-6) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max > 1e-6 ? d / max : 0;
  return [h, s, max];
}

function hueDiff(h1: number, h2: number): number {
  const d = Math.abs(h1 - h2) % 360;
  return d > 180 ? 360 - d : d;
}

function medianOf(arr: number[]): number {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * Sample the dominant real-time cloth color directly from the interior of the projected table quad.
 */
export function sampleTableClothProfile(
  pixels: Uint8ClampedArray,
  w: number,
  h: number,
  pose: TableCameraPose,
  avoidTargets: readonly PlacedBall[] = []
): ClothColorProfile {
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];

  const gridU = 10;
  const gridV = 6;
  for (let iv = 1; iv <= gridV; iv++) {
    const v = iv / (gridV + 1);
    for (let iu = 1; iu <= gridU; iu++) {
      const u = iu / (gridU + 1);
      // Skip spots near target balls so balls don't bias cloth estimate
      let nearTarget = false;
      for (let b = 0; b < avoidTargets.length; b++) {
        const du = (u - avoidTargets[b].u) * pose.bedWidthM;
        const dv = (v - avoidTargets[b].v) * pose.bedHeightM;
        if (du * du + dv * dv < (pose.ballRadiusM * 3.5) ** 2) {
          nearTarget = true;
          break;
        }
      }
      if (nearTarget) continue;

      const p = projectTable3D(pose, u, v, 0);
      if (!p.visible) continue;
      const px = Math.round(p.x);
      const py = Math.round(p.y);
      if (px < 2 || px >= w - 2 || py < 2 || py >= h - 2) continue;

      const idx = (py * w + px) * 4;
      rs.push(pixels[idx]);
      gs.push(pixels[idx + 1]);
      bs.push(pixels[idx + 2]);
    }
  }

  const r = rs.length > 4 ? medianOf(rs) : 25;
  const g = gs.length > 4 ? medianOf(gs) : 85;
  const b = bs.length > 4 ? medianOf(bs) : 141;
  const [ch, cs, cv] = rgbToHsv(r, g, b);
  return { r, g, b, h: ch, s: cs, v: cv };
}

/**
 * Lambertian shadow-aware foreground pixel classifier:
 * Rejects cast drop shadows on the felt (which preserve cloth chromaticity ratio and merely
 * attenuate luminance by k in [0.30, 0.94]) while cleanly preserving white cue balls,
 * black 8-balls (near-zero luminance & low saturation), colored solids, and stripes!
 */
export function isBallForegroundPixel(
  r: number,
  g: number,
  b: number,
  cloth: ClothColorProfile,
  rgbThreshold: number = 38
): boolean {
  const dr = r - cloth.r;
  const dg = g - cloth.g;
  const db = b - cloth.b;
  const rgbDist = Math.sqrt(dr * dr + dg * dg + db * db);
  if (rgbDist < rgbThreshold * 0.72) return false;

  const [ph, ps, pv] = rgbToHsv(r, g, b);

  // Near-black pixels (8-ball / snooker black) are ALWAYS foreground if cloth isn't black
  if (pv < 0.16 && ps < 0.42 && cloth.v > 0.22) {
    return true;
  }

  // Bright white pixels (cue ball, stripe caps, number circles, specular highlights) are foreground
  if (pv > 0.74 && ps < 0.25 && rgbDist > 34) {
    return true;
  }

  // Lambertian shadow check: is pixel simply a darkened multiple k * clothRgb?
  const clothNorm2 = cloth.r * cloth.r + cloth.g * cloth.g + cloth.b * cloth.b;
  if (clothNorm2 > 100) {
    const k = (r * cloth.r + g * cloth.g + b * cloth.b) / clothNorm2;
    if (k >= 0.28 && k <= 1.12) {
      const resid = Math.hypot(r - k * cloth.r, g - k * cloth.g, b - k * cloth.b);
      // Pure lighting gradient or cast drop shadow on cloth -> reject!
      if (resid < 20 && (cloth.s < 0.18 || hueDiff(ph, cloth.h) < 24)) {
        return false;
      }
    }
  }

  // Strong RGB or hue shift from cloth -> real ball pixel
  if (rgbDist >= rgbThreshold) return true;
  if (cloth.s > 0.22 && ps > 0.25 && hueDiff(ph, cloth.h) > 26 && rgbDist > 24) return true;

  return false;
}

function directionArrow(dx: number, dy: number): string {
  const angle = Math.atan2(dy, dx); // -PI..PI in screen Y-down coords
  const deg = (angle * 180) / Math.PI;
  if (deg >= -22.5 && deg < 22.5) return '→';
  if (deg >= 22.5 && deg < 67.5) return '↘';
  if (deg >= 67.5 && deg < 112.5) return '↓';
  if (deg >= 112.5 && deg < 157.5) return '↙';
  if (deg >= 157.5 || deg < -157.5) return '←';
  if (deg >= -157.5 && deg < -112.5) return '↖';
  if (deg >= -112.5 && deg < -67.5) return '↑';
  return '↗';
}

function checkObviousColorMismatch(
  expected: BallType,
  whiteRatio: number,
  darkRatio: number,
  satRatio: number
): string | null {
  if (expected === 'cue') {
    if (darkRatio > 0.45 && whiteRatio < 0.22) return 'Looks like 8-ball (expected Cue)';
    if (satRatio > 0.65 && whiteRatio < 0.22) return 'Color ball detected (expected Cue)';
    return null;
  }
  if (expected === '8' || expected === 'black') {
    if (whiteRatio > 0.55 && darkRatio < 0.15) return 'Looks like Cue (expected 8)';
    return null;
  }
  return null;
}

/**
 * Real-time per-ball physical spot verifier!
 * For every target ball in the active shot/drill:
 * 1. Projects the target cloth ring (Z=0) and 3D sphere center (Z=+R).
 * 2. Inspects a fast tight ROI around the expected sphere center.
 * 3. Rejects cast felt shadows and detects hand/arm occlusion cleanly.
 * 4. Unprojects the detected ball's visual center onto Z=+R for ZERO-PARALLAX physical error in mm!
 * 5. Applies temporal hysteresis so rings smoothly lock GREEN with zero flicker.
 */
export function verifyTargetBallsInFrame(
  pixels: Uint8ClampedArray,
  w: number,
  h: number,
  pose: TableCameraPose,
  targetBalls: readonly PlacedBall[],
  options: {
    toleranceId?: ArToleranceId;
    toleranceOverrideMm?: number;
    previousMemory?: ReadonlyMap<string, BallSpotTrackMemory>;
    requiredLockFrames?: number;
    clothOverride?: ClothColorProfile;
  } = {}
): ArFrameVerificationResult {
  const toleranceMm =
    options.toleranceOverrideMm ??
    AR_TOLERANCES[options.toleranceId ?? 'league'].maxErrorMm;
  const requiredLockFrames = options.requiredLockFrames ?? 2;
  const prevMemMap = options.previousMemory;

  const cloth =
    options.clothOverride ?? sampleTableClothProfile(pixels, w, h, pose, targetBalls);

  const results: BallSpotVerification[] = [];
  let lockedCount = 0;

  for (const target of targetBalls) {
    const proj = projectBallAR(pose, target.u, target.v, 1.12);
    const prevMem: BallSpotTrackMemory = prevMemMap?.get(target.id) ?? {
      locked: false,
      inRangeFrames: 0,
      missingFrames: 0,
    };

    const rPx = Math.max(5, Math.min(75, proj.radiusPx));
    const sx = proj.sphereCenter.x;
    const sy = proj.sphereCenter.y;

    // If ball projects off-screen or behind camera, report missing cleanly
    if (
      !proj.sphereCenter.visible ||
      sx < -rPx ||
      sx > w + rPx ||
      sy < -rPx ||
      sy > h + rPx
    ) {
      results.push({
        ballId: target.id,
        ballType: target.ballType,
        targetFelt: { u: target.u, v: target.v },
        projection: proj,
        status: 'missing',
        justLocked: false,
        detectedFelt: null,
        detectedPx: null,
        errorMm: null,
        errorInches: null,
        errorBallWidths: null,
        nudgeDxPx: 0,
        nudgeDyPx: 0,
        nudgeText: null,
        colorWarning: null,
        nextMemory: {
          locked: false,
          inRangeFrames: 0,
          missingFrames: prevMem.missingFrames + 1,
        },
      });
      continue;
    }

    // Tight ROI around expected 3D sphere center (~3.3 ball radii = ~1.65 ball widths search radius)
    const roiRadius = Math.round(Math.max(22, Math.min(115, rPx * 3.35)));
    const x0 = Math.max(0, Math.floor(sx - roiRadius));
    const y0 = Math.max(0, Math.floor(sy - roiRadius));
    const x1 = Math.min(w - 1, Math.ceil(sx + roiRadius));
    const y1 = Math.min(h - 1, Math.ceil(sy + roiRadius));

    const stride = roiRadius > 54 ? 2 : 1;
    const gw = Math.max(1, Math.floor((x1 - x0) / stride) + 1);
    const gh = Math.max(1, Math.floor((y1 - y0) / stride) + 1);

    // Local cloth check along ROI perimeter (adapts to overhead lamp hot spots!)
    const localRs: number[] = [];
    const localGs: number[] = [];
    const localBs: number[] = [];
    for (let gx = 0; gx < gw; gx += 2) {
      for (const gy of [0, gh - 1]) {
        const px = x0 + gx * stride;
        const py = y0 + gy * stride;
        const idx = (py * w + px) * 4;
        const pr = pixels[idx];
        const pg = pixels[idx + 1];
        const pb = pixels[idx + 2];
        // Only accept perimeter samples reasonably close in hue to global cloth
        const distGlobal = Math.hypot(pr - cloth.r, pg - cloth.g, pb - cloth.b);
        if (distGlobal < 48) {
          localRs.push(pr);
          localGs.push(pg);
          localBs.push(pb);
        }
      }
    }
    const localCloth: ClothColorProfile =
      localRs.length >= 6
        ? (() => {
            const lr = medianOf(localRs);
            const lg = medianOf(localGs);
            const lb = medianOf(localBs);
            const [lh, ls, lv] = rgbToHsv(lr, lg, lb);
            return { r: lr, g: lg, b: lb, h: lh, s: ls, v: lv };
          })()
        : cloth;

    // Build foreground mask inside circular search region
    const mask = new Uint8Array(gw * gh);
    let fgTotal = 0;
    let searchTotal = 0;
    const roiR2 = roiRadius * roiRadius;

    for (let gy = 0; gy < gh; gy++) {
      const py = y0 + gy * stride;
      const dy = py - sy;
      for (let gx = 0; gx < gw; gx++) {
        const px = x0 + gx * stride;
        const dx = px - sx;
        if (dx * dx + dy * dy > roiR2) continue;
        searchTotal++;

        const idx = (py * w + px) * 4;
        if (
          isBallForegroundPixel(
            pixels[idx],
            pixels[idx + 1],
            pixels[idx + 2],
            localCloth,
            36
          )
        ) {
          mask[gy * gw + gx] = 1;
          fgTotal++;
        }
      }
    }

    // 1. Hand / Cue-Stick Occlusion Check
    const fgRatio = fgTotal / Math.max(1, searchTotal);
    const expectedGridArea = (Math.PI * rPx * rPx) / (stride * stride);
    if (fgRatio > 0.44) {
      if (prevMem.locked) lockedCount++;
      results.push({
        ballId: target.id,
        ballType: target.ballType,
        targetFelt: { u: target.u, v: target.v },
        projection: proj,
        status: 'occluded',
        justLocked: false,
        detectedFelt: prevMem.lastDetectedFelt ?? null,
        detectedPx: null,
        errorMm: null,
        errorInches: null,
        errorBallWidths: null,
        nudgeDxPx: 0,
        nudgeDyPx: 0,
        nudgeText: 'Hand in view',
        colorWarning: null,
        nextMemory: prevMem,
      });
      continue;
    }

    // 2. Connected components inside ROI to isolate compact circular ball blobs
    const visited = new Uint8Array(gw * gh);
    const queue = new Int32Array(gw * gh);

    interface BlobHit {
      cx: number;
      cy: number;
      area: number;
      distToTargetPx: number;
      score: number;
      touchesBorder: boolean;
      whiteRatio: number;
      darkRatio: number;
      satRatio: number;
    }

    let bestBlob: BlobHit | null = null;
    let giantBorderBlob = false;

    for (let gy = 0; gy < gh; gy++) {
      for (let gx = 0; gx < gw; gx++) {
        const start = gy * gw + gx;
        if (mask[start] !== 1 || visited[start]) continue;

        let head = 0;
        let tail = 0;
        queue[tail++] = start;
        visited[start] = 1;

        let count = 0;
        let sumX = 0;
        let sumY = 0;
        let minGX = gx;
        let maxGX = gx;
        let minGY = gy;
        let maxGY = gy;
        let borderHits = 0;
        let whiteCnt = 0;
        let darkCnt = 0;
        let satCnt = 0;

        while (head < tail) {
          const cur = queue[head++];
          const cgx = cur % gw;
          const cgy = (cur - cgx) / gw;
          const px = x0 + cgx * stride;
          const py = y0 + cgy * stride;

          count++;
          sumX += px;
          sumY += py;
          if (cgx < minGX) minGX = cgx;
          if (cgx > maxGX) maxGX = cgx;
          if (cgy < minGY) minGY = cgy;
          if (cgy > maxGY) maxGY = cgy;
          if (cgx <= 1 || cgx >= gw - 2 || cgy <= 1 || cgy >= gh - 2) {
            borderHits++;
          }

          const idx = (py * w + px) * 4;
          const [, ps, pv] = rgbToHsv(pixels[idx], pixels[idx + 1], pixels[idx + 2]);
          if (pv > 0.72 && ps < 0.28) whiteCnt++;
          else if (pv < 0.22 && ps < 0.42) darkCnt++;
          else if (ps > 0.36) satCnt++;

          const neighbors = [
            cgy > 0 ? cur - gw : -1,
            cgy < gh - 1 ? cur + gw : -1,
            cgx > 0 ? cur - 1 : -1,
            cgx < gw - 1 ? cur + 1 : -1,
          ];
          for (let n = 0; n < 4; n++) {
            const ni = neighbors[n];
            if (ni >= 0 && mask[ni] === 1 && !visited[ni]) {
              visited[ni] = 1;
              queue[tail++] = ni;
            }
          }
        }

        if (borderHits > 10 && count > expectedGridArea * 3.4) {
          giantBorderBlob = true;
          continue;
        }

        // Filter out tiny dust specks or giant rail/arm blobs
        if (count < Math.max(6, expectedGridArea * 0.24)) continue;
        if (count > expectedGridArea * 2.85) continue;

        const bw = (maxGX - minGX + 1) * stride;
        const bh = (maxGY - minGY + 1) * stride;
        const aspect = Math.max(bw, bh) / Math.max(1, Math.min(bw, bh));
        if (aspect > 2.2) continue;

        // Use bounding-box center blended with centroid (much more resilient for striped balls
        // where a blue band blends partially with blue cloth!)
        const centroidX = sumX / count;
        const centroidY = sumY / count;
        const bboxCx = x0 + ((minGX + maxGX) * 0.5) * stride;
        const bboxCy = y0 + ((minGY + maxGY) * 0.5) * stride;
        const cx = centroidX * 0.55 + bboxCx * 0.45;
        const cy = centroidY * 0.55 + bboxCy * 0.45;

        const distPx = Math.hypot(cx - sx, cy - sy);
        const areaRatio = Math.min(count / expectedGridArea, expectedGridArea / count);
        const compactness = count / Math.max(1, (maxGX - minGX + 1) * (maxGY - minGY + 1));
        const score =
          areaRatio * 0.45 +
          Math.min(1, compactness / 0.72) * 0.25 +
          Math.max(0, 1 - distPx / roiRadius) * 0.3;

        if (!bestBlob || score > bestBlob.score) {
          bestBlob = {
            cx,
            cy,
            area: count,
            distToTargetPx: distPx,
            score,
            touchesBorder: borderHits > 3,
            whiteRatio: whiteCnt / count,
            darkRatio: darkCnt / count,
            satRatio: satCnt / count,
          };
        }
      }
    }

    if (giantBorderBlob && !bestBlob) {
      if (prevMem.locked) lockedCount++;
      results.push({
        ballId: target.id,
        ballType: target.ballType,
        targetFelt: { u: target.u, v: target.v },
        projection: proj,
        status: 'occluded',
        justLocked: false,
        detectedFelt: prevMem.lastDetectedFelt ?? null,
        detectedPx: null,
        errorMm: null,
        errorInches: null,
        errorBallWidths: null,
        nudgeDxPx: 0,
        nudgeDyPx: 0,
        nudgeText: 'Hand in view',
        colorWarning: null,
        nextMemory: prevMem,
      });
      continue;
    }

    if (!bestBlob) {
      // Allow 1 transient missed frame before dropping lock cleanly
      const keepLocked = prevMem.locked && prevMem.missingFrames < 1;
      if (keepLocked) lockedCount++;
      results.push({
        ballId: target.id,
        ballType: target.ballType,
        targetFelt: { u: target.u, v: target.v },
        projection: proj,
        status: keepLocked ? 'locked' : 'missing',
        justLocked: false,
        detectedFelt: null,
        detectedPx: null,
        errorMm: null,
        errorInches: null,
        errorBallWidths: null,
        nudgeDxPx: 0,
        nudgeDyPx: 0,
        nudgeText: null,
        colorWarning: null,
        nextMemory: {
          locked: keepLocked,
          inRangeFrames: 0,
          missingFrames: prevMem.missingFrames + 1,
        },
      });
      continue;
    }

    // 3. Exact 3D Ball-Height Unprojection (Z = +ballRadiusM) -> ZERO PARALLAX!
    const detectedFelt = unprojectPixelToHeight(
      pose,
      bestBlob.cx,
      bestBlob.cy,
      pose.ballRadiusM
    );

    if (!detectedFelt) {
      results.push({
        ballId: target.id,
        ballType: target.ballType,
        targetFelt: { u: target.u, v: target.v },
        projection: proj,
        status: 'missing',
        justLocked: false,
        detectedFelt: null,
        detectedPx: null,
        errorMm: null,
        errorInches: null,
        errorBallWidths: null,
        nudgeDxPx: 0,
        nudgeDyPx: 0,
        nudgeText: null,
        colorWarning: null,
        nextMemory: {
          locked: false,
          inRangeFrames: 0,
          missingFrames: prevMem.missingFrames + 1,
        },
      });
      continue;
    }

    const dxM = (detectedFelt.u - target.u) * pose.bedWidthM;
    const dyM = (detectedFelt.v - target.v) * pose.bedHeightM;
    const errorMm = Math.hypot(dxM, dyM) * 1000;
    const errorInches = errorMm / 25.4;
    const errorBallWidths = errorMm / 1000 / (pose.ballRadiusM * 2);

    const effectiveTol = prevMem.locked ? toleranceMm * 1.18 : toleranceMm;
    const inRange = errorMm <= effectiveTol;
    const nextInRange = inRange ? prevMem.inRangeFrames + 1 : 0;
    const nowLocked = prevMem.locked ? inRange : nextInRange >= requiredLockFrames;
    const justLocked = nowLocked && !prevMem.locked;

    if (nowLocked) lockedCount++;

    const nudgeDxPx = sx - bestBlob.cx;
    const nudgeDyPx = sy - bestBlob.cy;
    const arrow = directionArrow(nudgeDxPx, nudgeDyPx);
    const nudgeText = nowLocked
      ? 'Locked ✓'
      : `${arrow} ${errorInches >= 0.15 ? `${errorInches.toFixed(1)}"` : `${Math.round(errorMm)}mm`}`;

    const colorWarning = checkObviousColorMismatch(
      target.ballType,
      bestBlob.whiteRatio,
      bestBlob.darkRatio,
      bestBlob.satRatio
    );

    results.push({
      ballId: target.id,
      ballType: target.ballType,
      targetFelt: { u: target.u, v: target.v },
      projection: proj,
      status: nowLocked ? 'locked' : 'close',
      justLocked,
      detectedFelt,
      detectedPx: { x: bestBlob.cx, y: bestBlob.cy },
      errorMm: Number(errorMm.toFixed(1)),
      errorInches: Number(errorInches.toFixed(2)),
      errorBallWidths: Number(errorBallWidths.toFixed(2)),
      nudgeDxPx,
      nudgeDyPx,
      nudgeText,
      colorWarning,
      nextMemory: {
        locked: nowLocked,
        inRangeFrames: nextInRange,
        missingFrames: 0,
        lastDetectedFelt: detectedFelt,
      },
    });
  }

  return {
    balls: results,
    lockedCount,
    totalCount: targetBalls.length,
    allLocked: targetBalls.length > 0 && lockedCount === targetBalls.length,
    cloth,
  };
}

/**
 * Real-time green-ring ball verifier designed specifically for Android Chrome WebXR 6-DoF walk-up!
 * Works both from across the table AND when leaning 8 inches over a single ball with zero rails in view.
 * Preserves already-locked GREEN balls when you walk down the table to spot the next ball!
 */
export function verifyWebXrBallsInFrame(
  pixels: Uint8ClampedArray,
  w: number,
  h: number,
  frame: WebXrTableFrame,
  viewMatrixColMajor: Float32Array | readonly number[],
  projMatrixColMajor: Float32Array | readonly number[],
  viewProjColMajor: Float32Array | readonly number[],
  targetBalls: readonly PlacedBall[],
  options: {
    toleranceId?: ArToleranceId;
    previousMemory?: ReadonlyMap<string, BallSpotTrackMemory>;
    requiredLockFrames?: number;
    fallbackCloth?: ClothColorProfile | null;
  } = {}
): ArFrameVerificationResult {
  const toleranceMm = AR_TOLERANCES[options.toleranceId ?? 'league'].maxErrorMm;
  const requiredLockFrames = options.requiredLockFrames ?? 2;
  const prevMemMap = options.previousMemory;

  // Sample cloth from visible interior points of the WebXR table frame
  const clothRs: number[] = [];
  const clothGs: number[] = [];
  const clothBs: number[] = [];
  for (let iv = 1; iv <= 5; iv++) {
    for (let iu = 1; iu <= 8; iu++) {
      const u = iu / 9;
      const v = iv / 6;
      const nearBall = targetBalls.some((b) => {
        const dx = (u - b.u) * frame.bedWidthM;
        const dy = (v - b.v) * frame.bedHeightM;
        return dx * dx + dy * dy < (frame.ballRadiusM * 3.2) ** 2;
      });
      if (nearBall) continue;
      const sp = projectWorldPointWithMat4(
        tableToWebXrWorld(frame, u, v, 0),
        viewProjColMajor,
        w,
        h
      );
      if (!sp.visible) continue;
      const px = Math.round(sp.x);
      const py = Math.round(sp.y);
      if (px < 2 || px >= w - 2 || py < 2 || py >= h - 2) continue;
      const idx = (py * w + px) * 4;
      clothRs.push(pixels[idx]);
      clothGs.push(pixels[idx + 1]);
      clothBs.push(pixels[idx + 2]);
    }
  }

  let cloth: ClothColorProfile;
  if (clothRs.length >= 6) {
    const r = medianOf(clothRs);
    const g = medianOf(clothGs);
    const b = medianOf(clothBs);
    const [ch, cs, cv] = rgbToHsv(r, g, b);
    cloth = { r, g, b, h: ch, s: cs, v: cv };
  } else if (options.fallbackCloth) {
    cloth = options.fallbackCloth;
  } else {
    const [ch, cs, cv] = rgbToHsv(22, 145, 130);
    cloth = { r: 22, g: 145, b: 130, h: ch, s: cs, v: cv };
  }

  const results: BallSpotVerification[] = [];
  let lockedCount = 0;

  for (const target of targetBalls) {
    const prevMem: BallSpotTrackMemory = prevMemMap?.get(target.id) ?? {
      locked: false,
      inRangeFrames: 0,
      missingFrames: 0,
    };

    const feltCenter = projectWorldPointWithMat4(
      tableToWebXrWorld(frame, target.u, target.v, 0),
      viewProjColMajor,
      w,
      h
    );
    const sphereCenter = projectWorldPointWithMat4(
      tableToWebXrWorld(frame, target.u, target.v, frame.ballRadiusM),
      viewProjColMajor,
      w,
      h
    );
    const edgeU = projectWorldPointWithMat4(
      tableToWebXrWorld(
        frame,
        target.u + frame.ballRadiusM / frame.bedWidthM,
        target.v,
        frame.ballRadiusM
      ),
      viewProjColMajor,
      w,
      h
    );
    const edgeV = projectWorldPointWithMat4(
      tableToWebXrWorld(
        frame,
        target.u,
        target.v + frame.ballRadiusM / frame.bedHeightM,
        frame.ballRadiusM
      ),
      viewProjColMajor,
      w,
      h
    );

    const estR = Math.max(
      Math.hypot(edgeU.x - sphereCenter.x, edgeU.y - sphereCenter.y),
      Math.hypot(edgeV.x - sphereCenter.x, edgeV.y - sphereCenter.y)
    );
    const rPx = Math.max(5, Math.min(Math.min(w, h) * 0.24, estR || 12));

    const projection: ProjectedBallAR = {
      feltCenter,
      sphereCenter,
      radiusPx: rPx,
      feltRing: [],
      parallaxShiftPx: Math.hypot(
        sphereCenter.x - feltCenter.x,
        sphereCenter.y - feltCenter.y
      ),
    };

    // If ball is outside the current close-up camera view, PRESERVE its locked state!
    const margin = rPx * 0.6;
    if (
      !sphereCenter.visible ||
      sphereCenter.x < margin ||
      sphereCenter.x > w - margin ||
      sphereCenter.y < margin ||
      sphereCenter.y > h - margin
    ) {
      if (prevMem.locked) lockedCount++;
      results.push({
        ballId: target.id,
        ballType: target.ballType,
        targetFelt: { u: target.u, v: target.v },
        projection,
        status: prevMem.locked ? 'locked' : 'missing',
        justLocked: false,
        detectedFelt: prevMem.lastDetectedFelt ?? null,
        detectedPx: null,
        errorMm: null,
        errorInches: null,
        errorBallWidths: null,
        nudgeDxPx: 0,
        nudgeDyPx: 0,
        nudgeText: prevMem.locked ? 'Locked ✓' : null,
        colorWarning: null,
        nextMemory: prevMem,
      });
      continue;
    }

    // Tight ROI around expected 3D sphere center
    const sx = sphereCenter.x;
    const sy = sphereCenter.y;
    const roiRadius = Math.round(Math.max(20, Math.min(Math.min(w, h) * 0.4, rPx * 5)));
    const x0 = Math.max(0, Math.floor(sx - roiRadius));
    const y0 = Math.max(0, Math.floor(sy - roiRadius));
    const x1 = Math.min(w - 1, Math.ceil(sx + roiRadius));
    const y1 = Math.min(h - 1, Math.ceil(sy + roiRadius));
    const stride = roiRadius > 46 ? 2 : 1;
    const gw = Math.max(1, Math.floor((x1 - x0) / stride) + 1);
    const gh = Math.max(1, Math.floor((y1 - y0) / stride) + 1);

    // Sample open felt right around the ROI ring (crucial when zoomed 8 inches from one ball!)
    const ringRs: number[] = [];
    const ringGs: number[] = [];
    const ringBs: number[] = [];
    for (let a = 0; a < 24; a++) {
      const ang = (a / 24) * Math.PI * 2;
      const rx = Math.round(sx + Math.cos(ang) * roiRadius * 0.92);
      const ry = Math.round(sy + Math.sin(ang) * roiRadius * 0.92);
      if (rx < 1 || rx >= w - 1 || ry < 1 || ry >= h - 1) continue;
      const idx = (ry * w + rx) * 4;
      const pr = pixels[idx];
      const pg = pixels[idx + 1];
      const pb = pixels[idx + 2];
      const dCloth = Math.hypot(pr - cloth.r, pg - cloth.g, pb - cloth.b);
      if (dCloth < 62) {
        ringRs.push(pr);
        ringGs.push(pg);
        ringBs.push(pb);
      }
    }
    const localCloth: ClothColorProfile =
      ringRs.length >= 6
        ? (() => {
            const lr = medianOf(ringRs);
            const lg = medianOf(ringGs);
            const lb = medianOf(ringBs);
            const [lh, ls, lv] = rgbToHsv(lr, lg, lb);
            return { r: lr, g: lg, b: lb, h: lh, s: ls, v: lv };
          })()
        : cloth;

    const mask = new Uint8Array(gw * gh);
    let fgTotal = 0;
    let searchTotal = 0;
    const roiR2 = roiRadius * roiRadius;

    for (let gy = 0; gy < gh; gy++) {
      const py = y0 + gy * stride;
      const dy = py - sy;
      for (let gx = 0; gx < gw; gx++) {
        const px = x0 + gx * stride;
        const dx = px - sx;
        if (dx * dx + dy * dy > roiR2) continue;
        searchTotal++;
        const idx = (py * w + px) * 4;
        if (
          isBallForegroundPixel(
            pixels[idx],
            pixels[idx + 1],
            pixels[idx + 2],
            localCloth,
            34
          )
        ) {
          mask[gy * gw + gx] = 1;
          fgTotal++;
        }
      }
    }

    const fgRatio = fgTotal / Math.max(1, searchTotal);
    const expectedGridArea = (Math.PI * rPx * rPx) / (stride * stride);
    if (fgRatio > 0.48) {
      if (prevMem.locked) lockedCount++;
      results.push({
        ballId: target.id,
        ballType: target.ballType,
        targetFelt: { u: target.u, v: target.v },
        projection,
        status: 'occluded',
        justLocked: false,
        detectedFelt: prevMem.lastDetectedFelt ?? null,
        detectedPx: null,
        errorMm: null,
        errorInches: null,
        errorBallWidths: null,
        nudgeDxPx: 0,
        nudgeDyPx: 0,
        nudgeText: 'Hand',
        colorWarning: null,
        nextMemory: prevMem,
      });
      continue;
    }

    // Connected components inside ROI
    const visited = new Uint8Array(gw * gh);
    const queue = new Int32Array(gw * gh);
    let best: {
      cx: number;
      cy: number;
      score: number;
      whiteRatio: number;
      darkRatio: number;
      satRatio: number;
    } | null = null;
    let giantBorderBlob = false;

    for (let gy = 0; gy < gh; gy++) {
      for (let gx = 0; gx < gw; gx++) {
        const start = gy * gw + gx;
        if (mask[start] !== 1 || visited[start]) continue;
        let head = 0;
        let tail = 0;
        queue[tail++] = start;
        visited[start] = 1;
        let count = 0;
        let sumX = 0;
        let sumY = 0;
        let minGX = gx;
        let maxGX = gx;
        let minGY = gy;
        let maxGY = gy;
        let borderHits = 0;
        let whiteCnt = 0;
        let darkCnt = 0;
        let satCnt = 0;

        while (head < tail) {
          const cur = queue[head++];
          const cgx = cur % gw;
          const cgy = (cur - cgx) / gw;
          const px = x0 + cgx * stride;
          const py = y0 + cgy * stride;
          count++;
          sumX += px;
          sumY += py;
          if (cgx < minGX) minGX = cgx;
          if (cgx > maxGX) maxGX = cgx;
          if (cgy < minGY) minGY = cgy;
          if (cgy > maxGY) maxGY = cgy;
          if (cgx <= 1 || cgx >= gw - 2 || cgy <= 1 || cgy >= gh - 2) borderHits++;

          const idx = (py * w + px) * 4;
          const [, ps, pv] = rgbToHsv(pixels[idx], pixels[idx + 1], pixels[idx + 2]);
          if (pv > 0.72 && ps < 0.28) whiteCnt++;
          else if (pv < 0.22 && ps < 0.42) darkCnt++;
          else if (ps > 0.36) satCnt++;

          const ns = [
            cgy > 0 ? cur - gw : -1,
            cgy < gh - 1 ? cur + gw : -1,
            cgx > 0 ? cur - 1 : -1,
            cgx < gw - 1 ? cur + 1 : -1,
          ];
          for (let n = 0; n < 4; n++) {
            const ni = ns[n];
            if (ni >= 0 && mask[ni] === 1 && !visited[ni]) {
              visited[ni] = 1;
              queue[tail++] = ni;
            }
          }
        }

        if (borderHits > 10 && count > expectedGridArea * 4.0) {
          giantBorderBlob = true;
          continue;
        }
        if (count < Math.max(6, expectedGridArea * 0.2)) continue;
        if (count > expectedGridArea * 4.2) continue;

        const bw = (maxGX - minGX + 1) * stride;
        const bh = (maxGY - minGY + 1) * stride;
        const aspect = Math.max(bw, bh) / Math.max(1, Math.min(bw, bh));
        if (aspect > 2.2) continue;

        const cx = (sumX / count) * 0.55 + (x0 + (minGX + maxGX) * 0.5 * stride) * 0.45;
        const cy = (sumY / count) * 0.55 + (y0 + (minGY + maxGY) * 0.5 * stride) * 0.45;
        const distPx = Math.hypot(cx - sx, cy - sy);
        const areaRatio = Math.min(count / expectedGridArea, expectedGridArea / count);
        const score = areaRatio * 0.5 + Math.max(0, 1 - distPx / roiRadius) * 0.5;
        if (!best || score > best.score) {
          best = {
            cx,
            cy,
            score,
            whiteRatio: whiteCnt / count,
            darkRatio: darkCnt / count,
            satRatio: satCnt / count,
          };
        }
      }
    }

    if (giantBorderBlob && !best) {
      if (prevMem.locked) lockedCount++;
      results.push({
        ballId: target.id,
        ballType: target.ballType,
        targetFelt: { u: target.u, v: target.v },
        projection,
        status: 'occluded',
        justLocked: false,
        detectedFelt: prevMem.lastDetectedFelt ?? null,
        detectedPx: null,
        errorMm: null,
        errorInches: null,
        errorBallWidths: null,
        nudgeDxPx: 0,
        nudgeDyPx: 0,
        nudgeText: 'Hand',
        colorWarning: null,
        nextMemory: prevMem,
      });
      continue;
    }

    if (!best) {
      const keepLocked = prevMem.locked && prevMem.missingFrames < 2;
      if (keepLocked) lockedCount++;
      results.push({
        ballId: target.id,
        ballType: target.ballType,
        targetFelt: { u: target.u, v: target.v },
        projection,
        status: keepLocked ? 'locked' : 'missing',
        justLocked: false,
        detectedFelt: null,
        detectedPx: null,
        errorMm: null,
        errorInches: null,
        errorBallWidths: null,
        nudgeDxPx: 0,
        nudgeDyPx: 0,
        nudgeText: null,
        colorWarning: null,
        nextMemory: {
          locked: keepLocked,
          inRangeFrames: 0,
          missingFrames: prevMem.missingFrames + 1,
        },
      });
      continue;
    }

    // Zero-parallax unproject onto horizontal ball-center plane y = tableY + ballRadiusM!
    const worldBall = unprojectWebXrPixelToPlane(
      best.cx,
      best.cy,
      w,
      h,
      viewMatrixColMajor,
      projMatrixColMajor,
      frame.origin.y + frame.ballRadiusM
    );

    if (!worldBall) continue;
    const detectedFelt = webXrWorldToTable(frame, worldBall);
    const dxM = (detectedFelt.u - target.u) * frame.bedWidthM;
    const dyM = (detectedFelt.v - target.v) * frame.bedHeightM;
    const errorMm = Math.hypot(dxM, dyM) * 1000;
    const errorInches = errorMm / 25.4;
    const errorBallWidths = errorMm / 1000 / (frame.ballRadiusM * 2);

    const effectiveTol = prevMem.locked ? toleranceMm * 1.22 : toleranceMm;
    const warning = checkObviousColorMismatch(target.ballType, best.whiteRatio, best.darkRatio, best.satRatio);
    // Adjacent search areas overlap. Only the nearest spot may claim a physical ball.
    const nearer = targetBalls.some(other => other.id !== target.id &&
      Math.hypot((other.u - detectedFelt.u) * frame.bedWidthM,
        (other.v - detectedFelt.v) * frame.bedHeightM) * 1000 < errorMm);
    const inRange = !nearer && !warning && errorMm <= effectiveTol;
    const nextInRange = inRange ? prevMem.inRangeFrames + 1 : 0;
    const nowLocked = prevMem.locked ? inRange : nextInRange >= requiredLockFrames;
    const justLocked = nowLocked && !prevMem.locked;
    if (nowLocked) lockedCount++;

    const nudgeDxPx = sx - best.cx;
    const nudgeDyPx = sy - best.cy;
    const arrow = directionArrow(nudgeDxPx, nudgeDyPx);
    const nudgeText = nowLocked
      ? '✓'
      : `${arrow} ${errorInches >= 0.15 ? `${errorInches.toFixed(1)}"` : `${Math.round(errorMm)}mm`}`;

    results.push({
      ballId: target.id,
      ballType: target.ballType,
      targetFelt: { u: target.u, v: target.v },
      projection,
      status: nowLocked ? 'locked' : nearer ? 'missing' : warning ? 'wrong-ball' : 'close',
      justLocked,
      detectedFelt,
      detectedPx: { x: best.cx, y: best.cy },
      errorMm: Number(errorMm.toFixed(1)),
      errorInches: Number(errorInches.toFixed(2)),
      errorBallWidths: Number(errorBallWidths.toFixed(2)),
      nudgeDxPx,
      nudgeDyPx,
      nudgeText,
      colorWarning: warning,
      nextMemory: {
        locked: nowLocked,
        inRangeFrames: nextInRange,
        missingFrames: 0,
        lastDetectedFelt: detectedFelt,
      },
    });
  }

  return {
    balls: results,
    lockedCount,
    totalCount: targetBalls.length,
    allLocked: targetBalls.length > 0 && lockedCount === targetBalls.length,
    cloth,
  };
}

const discDirections = Array.from({ length: 16 }, (_, i) => {
  const angle = i * Math.PI / 8;
  return [Math.cos(angle), Math.sin(angle)];
});

/** Locate the rim around a lamp reflection on dark paint that has the hue of the felt. */
function fitDarkDisc(
  pixels: Uint8ClampedArray, w: number, h: number, seedX: number, seedY: number,
  expectedR: number, clothValue: number
): { cx: number; cy: number; radius: number } | null {
  let bestScore = 0;
  let best = null;
  const stride = expectedR * 0.28;
  for (const radius of [expectedR * 0.9, expectedR * 1.15]) {
    for (let oy = -1; oy <= 3; oy++) {
      for (let ox = -2; ox <= 2; ox++) {
        const cx = seedX + ox * stride;
        const cy = seedY + oy * stride;
        let sides = 0;
        let strength = 0;
        for (const [dx, dy] of discDirections) {
          const ix = Math.round(cx + dx * radius * 0.80);
          const iy = Math.round(cy + dy * radius * 0.80);
          const ax = Math.round(cx + dx * radius * 1.20);
          const ay = Math.round(cy + dy * radius * 1.20);
          if (ax < 0 || ay < 0 || ax >= w || ay >= h || ix < 0 || iy < 0 || ix >= w || iy >= h) continue;
          const inside = (iy * w + ix) * 4;
          const outside = (ay * w + ax) * 4;
          const outer = Math.max(pixels[outside], pixels[outside + 1], pixels[outside + 2]);
          const inner = Math.max(pixels[inside], pixels[inside + 1], pixels[inside + 2]);
          const contrast = (outer - inner) / Math.max(30, outer);
          if (contrast < 0.13 || Math.abs(outer - clothValue) > clothValue * 0.32) continue;
          sides++;
          strength += Math.min(0.5, contrast);
        }
        const score = sides + strength;
        if (sides >= 10 && score > bestScore) {
          best = { cx, cy, radius };
          bestScore = score;
        }
      }
    }
  }
  return best;
}

/**
 * Find every ball on the table directly in the camera image (NOT in a flattened top-down warp).
 *
 * From a standing position the camera looks across the table at 15-40 degrees, so a top-down
 * warp smears each ball into a long streak that reads as several balls. In the camera image a
 * ball is always a round disc of a known size (the pose gives its expected radius at every
 * spot on the table), so blobs are measured there and each centre is then dropped onto the
 * ball-centre plane (one radius above the slate) through the 3D pose: no height parallax.
 */
export function detectBallsInCameraFrame(
  pixels: Uint8ClampedArray,
  w: number,
  h: number,
  pose: TableCameraPose,
  sensitivity: number = 0.52,
  debug?: {
    mask?: Uint8Array;
    roi?: [number, number, number, number];
    /** Measured ball size over regulation size (1 unless the picture's balls are off-scale) */
    ballScale?: number;
    ballScaleSamples?: number[];
  }
): DetectedBall[] {
  const spec = TABLE_SIZES[pose.tableSizeId];
  const R = pose.ballRadiusM;
  const bedW = pose.bedWidthM;
  const bedH = pose.bedHeightM;
  const quadR = tableQuadAtHeight(pose, R);
  const quad0 = tableQuadAtHeight(pose, 0);
  if (!quadR || !quad0) return [];

  const unit: QuadCorners = [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ];
  const Hm = computeHomography(quadR, unit);
  if (!Hm) return [];

  // Region of interest: bounding box of the playing surface in the image
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const q of [...quadR, ...quad0]) {
    if (q.x < minX) minX = q.x;
    if (q.x > maxX) maxX = q.x;
    if (q.y < minY) minY = q.y;
    if (q.y > maxY) maxY = q.y;
  }
  const x0 = Math.max(1, Math.floor(minX) - 2);
  const y0 = Math.max(1, Math.floor(minY) - 2);
  const x1 = Math.min(w - 2, Math.ceil(maxX) + 2);
  const y1 = Math.min(h - 2, Math.ceil(maxY) + 2);
  const rw = x1 - x0 + 1;
  const rh = y1 - y0 + 1;
  if (rw < 24 || rh < 12) return [];

  // 1. Local cloth colour in an 8x4 grid of table tiles (lamps light the table unevenly)
  const tilesU = 8;
  const tilesV = 4;
  const allR: number[] = [];
  const allG: number[] = [];
  const allB: number[] = [];
  const tileLists: Array<[number[], number[], number[]]> = [];
  for (let i = 0; i < tilesU * tilesV; i++) tileLists.push([[], [], []]);
  const SU = 72;
  const SV = 36;
  for (let iv = 0; iv < SV; iv++) {
    const v = 0.06 + (0.88 * (iv + 0.5)) / SV;
    for (let iu = 0; iu < SU; iu++) {
      const u = 0.04 + (0.92 * (iu + 0.5)) / SU;
      const p = projectTable3D(pose, u, v, 0);
      if (!p.visible) continue;
      const px = Math.round(p.x);
      const py = Math.round(p.y);
      if (px < 0 || py < 0 || px >= w || py >= h) continue;
      const i = (py * w + px) * 4;
      const tile =
        Math.min(tilesV - 1, Math.floor(v * tilesV)) * tilesU +
        Math.min(tilesU - 1, Math.floor(u * tilesU));
      tileLists[tile][0].push(pixels[i]);
      tileLists[tile][1].push(pixels[i + 1]);
      tileLists[tile][2].push(pixels[i + 2]);
      allR.push(pixels[i]);
      allG.push(pixels[i + 1]);
      allB.push(pixels[i + 2]);
    }
  }
  if (allR.length < 24) return [];
  const globalCloth = clothSampleFromRgbLists(allR, allG, allB);
  const tileCloth: ClothSample[] = tileLists.map((t) =>
    t[0].length >= 12 ? clothSampleFromRgbLists(t[0], t[1], t[2]) : globalCloth
  );
  /** Brightest channel (0-255) below which a pixel is plain black in this light */
  const blackLevel = 255 * Math.max(0.09, globalCloth.v * 0.17);

  // 2. Foreground mask in camera pixels, limited to the playing surface and skipping pockets.
  // Scale rgbThresh down proportionally in dim bars so dark blue/green/purple balls stay visible!
  const lumScale = Math.max(0.55, Math.min(1, globalCloth.v / 0.52));
  const rgbThresh = (54 - sensitivity * 24) * lumScale;
  const hueThresh = 28 - sensitivity * 10;
  const marginU = (R * 0.45) / bedW;
  const marginV = (R * 0.45) / bedH;
  const pocketsUv: Array<[number, number, number]> = [
    [0, 0, R * 2.3],
    [0.5, 0, R * 2.4],
    [1, 0, R * 2.3],
    [0, 1, R * 2.3],
    [0.5, 1, R * 2.4],
    [1, 1, R * 2.3],
  ];
  const h0 = Hm[0], h1 = Hm[1], h2 = Hm[2];
  const h3 = Hm[3], h4 = Hm[4], h5 = Hm[5];
  const h6 = Hm[6], h7 = Hm[7], h8 = Hm[8];

  const fg = new Uint8Array(rw * rh);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const wq = h6 * x + h7 * y + h8;
      const u = (h0 * x + h1 * y + h2) / wq;
      const v = (h3 * x + h4 * y + h5) / wq;
      if (u < -marginU || u > 1 + marginU || v < -marginV || v > 1 + marginV) continue;

      let inPocket = false;
      for (let p = 0; p < 6; p++) {
        const du = (u - pocketsUv[p][0]) * bedW;
        const dv = (v - pocketsUv[p][1]) * bedH;
        if (du * du + dv * dv < pocketsUv[p][2] * pocketsUv[p][2]) {
          inPocket = true;
          break;
        }
      }
      if (inPocket) continue;

      const tu = Math.min(tilesU - 1, Math.max(0, Math.floor(u * tilesU)));
      const tv = Math.min(tilesV - 1, Math.max(0, Math.floor(v * tilesV)));
      const cloth = tileCloth[tv * tilesU + tu];
      const i = (y * w + x) * 4;
      const pr = pixels[i];
      const pg = pixels[i + 1];
      const pb = pixels[i + 2];
      if (isBallPixelVsCloth(pr, pg, pb, cloth, rgbThresh, hueThresh)) {
        // 2 = plain black or deep cloth-tinted shadow: a ball's unlit underside, the cast
        // shadow it throws onto the felt, pocket/rail shadows, and the 8-ball.
        // Without the cloth-tinted shadow check, a dark shadow on bright teal/green felt
        // (e.g. RGB [12, 46, 44]) exceeds blackLevel (~22) and masquerades as a "lit ball"!
        const maxC = Math.max(pr, pg, pb);
        let isDarkShadow = maxC < blackLevel;
        if (!isDarkShadow && maxC < cloth.v * 255 * 0.39) {
          const [ph, ps] = rgbToHsv(pr, pg, pb);
          if (ps < 0.22 || hueDiff(ph, cloth.h) < 18) isDarkShadow = true;
        }
        fg[(y - y0) * rw + (x - x0)] = isDarkShadow ? 2 : 1;
      }
    }
  }

  // 3. Drop 1px specular dust (the cleaned mask keeps the 1 / 2 classes)
  const clean = new Uint8Array(rw * rh);
  for (let y = 1; y < rh - 1; y++) {
    for (let x = 1; x < rw - 1; x++) {
      const idx = y * rw + x;
      if (!fg[idx]) continue;
      let n = 0;
      if (fg[idx - 1]) n++;
      if (fg[idx + 1]) n++;
      if (fg[idx - rw]) n++;
      if (fg[idx + rw]) n++;
      if (n >= 3) clean[idx] = fg[idx];
    }
  }

  if (debug) {
    debug.mask = clean;
    debug.roi = [x0, y0, rw, rh];
  }

  /** On-screen radius (px) of a regulation ball whose centre projects at this pixel */
  const regulationRadiusAt = (px: number, py: number): { r: number; u: number; v: number } | null => {
    const uv = unprojectPixelToHeight(pose, px, py, R);
    if (!uv) return null;
    const c = projectTable3D(pose, uv.u, uv.v, R);
    if (!c.visible) return null;
    const e1 = projectTable3D(pose, uv.u + R / bedW, uv.v, R);
    const e2 = projectTable3D(pose, uv.u, uv.v + R / bedH, R);
    // A sphere's silhouette radius is set by its distance, so use the larger of the two
    // in-plane spans (the other is foreshortened by the viewing angle).
    const r = Math.max(
      Math.hypot(e1.x - c.x, e1.y - c.y),
      Math.hypot(e2.x - c.x, e2.y - c.y),
      (pose.K.fx * R) / Math.max(0.1, c.zCam)
    );
    return { r, u: uv.u, v: uv.v };
  };

  // 3b. How big the balls really are in this picture. The pose gives the size of a regulation
  //     ball on a table of the chosen size, which is right for a real table. A diagram, a game
  //     screenshot or a table mapped as the wrong size shows balls that are all too big or all
  //     too small by the same factor; measured at regulation size, each oversized ball then
  //     reads as two or three. Lone round blobs say what the size is, when enough of them agree.
  const ballScale = (() => {
    const seen = new Uint8Array(rw * rh);
    const stack = new Int32Array(rw * rh);
    const ratios: number[] = [];
    for (let sy = 1; sy < rh - 1; sy++) {
      for (let sx = 1; sx < rw - 1; sx++) {
        const start = sy * rw + sx;
        if (!clean[start] || seen[start]) continue;
        let top = 0;
        stack[top++] = start;
        seen[start] = 1;
        let n = 0;
        let sumX = 0;
        let sumY = 0;
        let bx0 = sx;
        let bx1 = sx;
        let by0 = sy;
        let by1 = sy;
        while (top > 0) {
          const cur = stack[--top];
          const cx = cur % rw;
          const cy = (cur - cx) / rw;
          n++;
          sumX += cx;
          sumY += cy;
          if (cx < bx0) bx0 = cx;
          if (cx > bx1) bx1 = cx;
          if (cy < by0) by0 = cy;
          if (cy > by1) by1 = cy;
          if (cx > 0 && clean[cur - 1] && !seen[cur - 1]) { seen[cur - 1] = 1; stack[top++] = cur - 1; }
          if (cx < rw - 1 && clean[cur + 1] && !seen[cur + 1]) { seen[cur + 1] = 1; stack[top++] = cur + 1; }
          if (cy > 0 && clean[cur - rw] && !seen[cur - rw]) { seen[cur - rw] = 1; stack[top++] = cur - rw; }
          if (cy < rh - 1 && clean[cur + rw] && !seen[cur + rw]) { seen[cur + rw] = 1; stack[top++] = cur + rw; }
        }
        const reg = regulationRadiusAt(sumX / n + x0, sumY / n + y0);
        if (!reg || reg.r < 1.6) continue;
        const regArea = Math.PI * reg.r * reg.r;
        if (n < regArea * 0.3 || n > regArea * 22) continue;
        const bw = bx1 - bx0 + 1;
        const bh = by1 - by0 + 1;
        const aspect = Math.max(bw, bh) / Math.min(bw, bh);
        const fill = n / (bw * bh);
        // A lone ball is a filled circle: square bounding box, pi/4 of it covered
        if (aspect > 1.28 || fill < 0.68 || fill > 0.88) continue;
        if (reg.u < 0.02 || reg.u > 0.98 || reg.v < 0.03 || reg.v > 0.97) continue;
        ratios.push(Math.sqrt(n / Math.PI) / reg.r);
      }
    }
    ratios.sort((a, b) => a - b);
    if (debug) debug.ballScaleSamples = ratios.slice();
    if (ratios.length < 2) return 1;
    const mid = ratios[ratios.length >> 1];
    // Regulation-sized balls measure near 1 (a little over, with their shadow): leave those alone
    if (mid > 0.77 && mid < 1.3) return 1;
    // Three or more lone balls telling the same story, or two that match closely
    const tol = ratios.length >= 3 ? 0.16 : 0.1;
    const agree = ratios.filter((r) => Math.abs(r / mid - 1) <= tol).length;
    if (agree < 2 || agree < ratios.length * 0.7) return 1;
    return Math.max(0.55, Math.min(2.6, mid));
  })();

  if (debug) debug.ballScale = ballScale;

  /** Expected on-screen ball radius (px) for a ball whose centre projects at this pixel */
  const expectedRadiusAt = (px: number, py: number): { r: number; u: number; v: number } | null => {
    const reg = regulationRadiusAt(px, py);
    return reg ? { r: reg.r * ballScale, u: reg.u, v: reg.v } : null;
  };

  // 4. Connected components (+ greedy disc extraction for touching / overlapping balls)
  interface Found {
    cand: RawCandidate;
    u: number;
    v: number;
    /** Where the centre really measured, before being held inside the cushions */
    uRaw: number;
    vRaw: number;
    /** Centre and expected radius in the image */
    px: number;
    py: number;
    rPx: number;
    discR: number;
    /** Share of the disc that is black (pocket, hard shadow, 8-ball) and that is plainly ball */
    black: number;
    ballish: number;
    /** True when recovered from a small bright highlight on a dark same-hue ball */
    fromGlossSeed?: boolean;
  }
  const found: Found[] = [];
  const visited = new Uint8Array(rw * rh);
  const queue = new Int32Array(rw * rh);

  const pushCandidate = (
    cx: number,
    cy: number,
    radius: number,
    area: number,
    expArea: number,
    fromGlossSeed = false,
    railSampleY?: number
  ) => {
    // A low camera can see a ball above the far edge of the projected bed. Keep the
    // placement on the cushion, but read the colour at the centre of the visible ball.
    const uv = unprojectPixelToHeight(pose, cx, railSampleY ?? cy, R);
    if (!uv) return;
    if (uv.u < -0.012 || uv.u > 1.012 || uv.v < -0.02 || uv.v > 1.02) return;
    const tu = Math.min(tilesU - 1, Math.max(0, Math.floor(uv.u * tilesU)));
    const tv = Math.min(tilesV - 1, Math.max(0, Math.floor(uv.v * tilesV)));
    const clothHere = tileCloth[tv * tilesU + tu];
    const cand = inspectBallDisc(
      pixels, w, h, cx, cy, radius, area, expArea, clothHere?.h, clothHere?.v
    );
    if (!cand) return;
    // What the expected ball-sized disc is made of: black, ball, or just cloth
    const rIn = Math.max(2, Math.sqrt(expArea / Math.PI) * 0.85);
    const rInt = Math.ceil(rIn);
    let nAll = 0;
    let nBlack = 0;
    let nBall = 0;
    for (let dy = -rInt; dy <= rInt; dy++) {
      const yy = Math.round(cy + dy);
      if (yy < 0 || yy >= h) continue;
      for (let dx = -rInt; dx <= rInt; dx++) {
        if (dx * dx + dy * dy > rIn * rIn) continue;
        const xx = Math.round(cx + dx);
        if (xx < 0 || xx >= w) continue;
        const i = (yy * w + xx) * 4;
        const pr = pixels[i];
        const pg = pixels[i + 1];
        const pb = pixels[i + 2];
        const cRef = clothHere ?? globalCloth;
        nAll++;
        const maxC = Math.max(pr, pg, pb);
        let isDarkPx = maxC < blackLevel;
        if (!isDarkPx && maxC < cRef.v * 255 * 0.39) {
          const [ph, ps] = rgbToHsv(pr, pg, pb);
          if (ps < 0.22 || hueDiff(ph, cRef.h) < 18) isDarkPx = true;
        }
        if (isDarkPx) nBlack++;
        else if (isBallPixelVsCloth(pr, pg, pb, cRef, rgbThresh, hueThresh)) nBall++;
      }
    }
    if (railSampleY !== undefined && nBall < nAll * 0.8) return;
    found.push({
      cand,
      u: Math.max(R / bedW, Math.min(1 - R / bedW, uv.u)),
      v: Math.max(R / bedH, Math.min(1 - R / bedH, uv.v)),
      uRaw: uv.u,
      vRaw: uv.v,
      px: cx,
      py: cy,
      rPx: Math.max(2, Math.sqrt(expArea / Math.PI)),
      discR: radius,
      black: nAll > 0 ? nBlack / nAll : 0,
      ballish: nAll > 0 ? nBall / nAll : 0,
      fromGlossSeed,
    });
  };

  for (let sy = 1; sy < rh - 1; sy++) {
    for (let sx = 1; sx < rw - 1; sx++) {
      const startIdx = sy * rw + sx;
      if (!clean[startIdx] || visited[startIdx]) continue;

      let head = 0;
      let tail = 0;
      queue[tail++] = startIdx;
      visited[startIdx] = 1;
      let sumX = 0;
      let sumY = 0;
      let bx0 = sx;
      let bx1 = sx;
      let by0 = sy;
      let by1 = sy;
      // The same, for the pixels that are not black
      let litCount = 0;
      let litSumX = 0;
      let litSumY = 0;
      let lx0 = rw;
      let lx1 = -1;
      let ly0 = rh;
      let ly1 = -1;

      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % rw;
        const cy = (cur - cx) / rw;
        sumX += cx;
        sumY += cy;
        if (cx < bx0) bx0 = cx;
        if (cx > bx1) bx1 = cx;
        if (cy < by0) by0 = cy;
        if (cy > by1) by1 = cy;
        if (clean[cur] === 1) {
          litCount++;
          litSumX += cx;
          litSumY += cy;
          if (cx < lx0) lx0 = cx;
          if (cx > lx1) lx1 = cx;
          if (cy < ly0) ly0 = cy;
          if (cy > ly1) ly1 = cy;
        }
        if (cx > 0 && clean[cur - 1] && !visited[cur - 1]) { visited[cur - 1] = 1; queue[tail++] = cur - 1; }
        if (cx < rw - 1 && clean[cur + 1] && !visited[cur + 1]) { visited[cur + 1] = 1; queue[tail++] = cur + 1; }
        if (cy > 0 && clean[cur - rw] && !visited[cur - rw]) { visited[cur - rw] = 1; queue[tail++] = cur - rw; }
        if (cy < rh - 1 && clean[cur + rw] && !visited[cur + rw]) { visited[cur + rw] = 1; queue[tail++] = cur + rw; }
      }

      const area = tail;
      const centX = sumX / area + x0;
      const centY = sumY / area + y0;
      const exp = expectedRadiusAt(centX, centY);
      if (!exp || exp.r < 1.6) continue;
      const expR = exp.r;
      const expArea = Math.PI * expR * expR;
      if (area > expArea * 22) continue; // arm, cue, bridge

      // A ball with the hue of the felt may leave only its lamp reflection in the mask.
      // Require evidence of a ball-sized outline before expanding the colour sampling disc.
      if (area >= Math.max(4, expArea * 0.02) && area < expArea * 0.55 && litCount >= area * 0.5) {
        const tu = Math.min(tilesU - 1, Math.max(0, Math.floor(exp.u * tilesU)));
        const tv = Math.min(tilesV - 1, Math.max(0, Math.floor(exp.v * tilesV)));
        const localCloth = tileCloth[tv * tilesU + tu];
        const edge = Math.min(exp.u * bedW, (1 - exp.u) * bedW, exp.v * bedH, (1 - exp.v) * bedH);
        let gloss = 0;
        const glossCut = Math.max(75, localCloth.v * 255 * 1.04);
        for (let k = 0; k < tail; k++) {
          const cur = queue[k];
          const x = cur % rw;
          const i = (((cur - x) / rw + y0) * w + x + x0) * 4;
          const hi = Math.max(pixels[i], pixels[i + 1], pixels[i + 2]);
          const lo = Math.min(pixels[i], pixels[i + 1], pixels[i + 2]);
          if (hi >= glossCut && lo > hi * 0.57) gloss++;
        }
        if (edge > R * 2.2 && gloss >= Math.max(2, area * 0.04)) {
          const fit = fitDarkDisc(pixels, w, h, centX, centY, expR, localCloth.v * 255);
          if (fit) {
            pushCandidate(fit.cx, fit.cy, fit.radius, expArea * 0.78, expArea, true);
            continue;
          }
        }
      }
      if (area < expArea * 0.22 || (area < expArea * 0.3 && litCount < 18)) continue;

      // A thin component is usually a cue or a cushion seam. A ball touching either can
      // belong to the same component, so only accept a fully spanned disc inside it.
      let elongated = false;
      if (area > expArea * 1.05) {
        const mx = sumX / area;
        const my = sumY / area;
        let sxx = 0, syy = 0, sxy = 0;
        for (let k = 0; k < tail; k++) {
          const cur = queue[k];
          const px = cur % rw;
          const py = (cur - px) / rw;
          const dx = px - mx;
          const dy = py - my;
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
        if (
          lenMajor > expR * 4.8 &&
          lenMinor < expR * 1.15 &&
          lenMajor / Math.max(1, lenMinor) > 3.6
        ) {
          elongated = true;
        }
      }

      const bw = bx1 - bx0 + 1;
      const bh = by1 - by0 + 1;
      const aspect = Math.max(bw, bh) / Math.max(1, Math.min(bw, bh));

      // When the mask cuts through a rail ball, only its lower arc survives. Check
      // the full disc in the original image before accepting a ball-width fragment.
      const edge = Math.min(exp.u * bedW, (1 - exp.u) * bedW, exp.v * bedH, (1 - exp.v) * bedH);
      if (edge < R && bw >= expR * 1.4 && bw <= expR * 2.6 && bh < expR * 1.45 &&
          litCount > area * 0.8) {
        pushCandidate(centX, by1 + y0 - expR, expR, area, expArea, false, centY);
        continue;
      }

      /** Best-filled discs of one pixel class (0 = any) peeled off this blob, one ball each */
      const peel = (cls: 0 | 1 | 2, minFill: number, maxPeaks: number, avoidFrom = -1) => {
        const cluster = new Uint8Array(bw * bh);
        for (let k = 0; k < tail; k++) {
          const cur = queue[k];
          if (cls !== 0 && clean[cur] !== cls) continue;
          const cx = cur % rw;
          const cy = (cur - cx) / rw;
          cluster[(cy - by0) * bw + (cx - bx0)] = 1;
        }
        const rCheck = Math.max(2, Math.floor(expR * 0.85));
        const stepGrid = Math.max(1, Math.floor(expR * 0.3));
        const sampleStep = rCheck > 6 ? 2 : 1;
        for (let k = 0; k < maxPeaks; k++) {
          let bestX = -1;
          let bestY = -1;
          let bestFill = 0;
          for (let py = 0; py < bh; py += stepGrid) {
            for (let px = 0; px < bw; px += stepGrid) {
              if (!cluster[py * bw + px]) continue;
              let hits = 0;
              let total = 0;
              for (let dy = -rCheck; dy <= rCheck; dy += sampleStep) {
                for (let dx = -rCheck; dx <= rCheck; dx += sampleStep) {
                  if (dx * dx + dy * dy > rCheck * rCheck) continue;
                  total++;
                  const qx = px + dx;
                  const qy = py + dy;
                  if (qx >= 0 && qy >= 0 && qx < bw && qy < bh && cluster[qy * bw + qx]) hits++;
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
          if (bestFill < minFill || bestX < 0) break;
          // Reject thin-strip false peaks (e.g. a cue stick or rail edge) that fail to span
          // a ball's core across at least 2 orthogonal/diagonal axes at 0.62 * expR
          const rSpan = Math.max(2, Math.round(expR * 0.62));
          const hasAt = (dx: number, dy: number) => {
            const qx = bestX + dx;
            const qy = bestY + dy;
            return qx >= 0 && qy >= 0 && qx < bw && qy < bh && cluster[qy * bw + qx] === 1;
          };
          const diag = Math.round(rSpan * 0.707);
          const spannedAxes =
            (hasAt(rSpan, 0) && hasAt(-rSpan, 0) ? 1 : 0) +
            (hasAt(0, rSpan) && hasAt(0, -rSpan) ? 1 : 0) +
            (hasAt(diag, diag) && hasAt(-diag, -diag) ? 1 : 0) +
            (hasAt(diag, -diag) && hasAt(-diag, diag) ? 1 : 0);
          // Not one more ball when it sits right under a ball already found here: that is the
          // ball's own black underside running into its shadow
          let underABall = false;
          for (let j = Math.max(0, avoidFrom); avoidFrom >= 0 && j < found.length; j++) {
            const d = Math.hypot(found[j].px - (bestX + bx0 + x0), found[j].py - (bestY + by0 + y0));
            if (d < expR * 1.5) underABall = true;
          }
          if (!underABall && spannedAxes >= (elongated ? 3 : 2)) {
            // Several windows can be full. The first one clips the upper left of the ball,
            // so centre the colour sample on the local foreground, away from the seam.
            let dxSum = 0, dySum = 0, count = 0;
            if (elongated) {
              const r = Math.ceil(expR * 1.25);
              for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
                if (dx * dx + dy * dy > r * r || !hasAt(dx, dy)) continue;
                dxSum += dx;
                dySum += dy;
                count++;
              }
            }
            pushCandidate(bestX + bx0 + x0 + dxSum / Math.max(1, count),
              bestY + by0 + y0 + dySum / Math.max(1, count), expR, expArea * bestFill, expArea);
          }
          const clearR = Math.ceil(expR * 1.3);
          for (let dy = -clearR; dy <= clearR; dy++) {
            for (let dx = -clearR; dx <= clearR; dx++) {
              if (dx * dx + dy * dy > clearR * clearR) continue;
              const qx = bestX + dx;
              const qy = bestY + dy;
              if (qx >= 0 && qy >= 0 && qx < bw && qy < bh) cluster[qy * bw + qx] = 0;
            }
          }
        }
      };

      if (elongated) {
        // A far cushion can join a ball into one very long component. Limit the rescue
        // to seams, where a disc must stand out from the thin rail on both sides.
        // The seam's centroid can sit well inside the cushion when several balls touch it.
        if (edge < R * 3) peel(1, 0.82, Math.min(16, Math.ceil(litCount / expArea)));
        continue;
      }

      // Black joined onto something lit: a ball together with its own unlit underside and the
      // hard shadow it throws. Measured as one blob the shadow drags the centre off the ball and
      // can pass for a second ball, so the lit part is measured by itself.
      const blackCount = area - litCount;
      const blackShare = blackCount / area;
      if (blackShare >= 0.12 && blackShare < 0.8 && litCount >= expArea * 0.3) {
        const firstHere = found.length;
        const lw = lx1 - lx0 + 1;
        const lh = ly1 - ly0 + 1;
        const litAspect = Math.max(lw, lh) / Math.max(1, Math.min(lw, lh));
        if (litCount <= expArea * 1.9 && lw <= expR * 3 && lh <= expR * 3 && litAspect < 1.9) {
          const cx = (litSumX / litCount) * 0.55 + (lx0 + lx1) * 0.5 * 0.45 + x0;
          // The lamp lights the top of a ball, so the top edge is real even when the bottom is
          // lost in black: hang the centre one radius below it, using the measured lit radius
          // when the balls are slightly larger than the selected table size (e.g. 7ft on 8ft setting).
          const litR = Math.max(expR, Math.min(expR * 1.2, Math.max(lw, lh) * 0.5));
          const cy =
            lh >= expR * 1.7
              ? (litSumY / litCount) * 0.55 + (ly0 + ly1) * 0.5 * 0.45 + y0
              : ly0 + litR + y0;
          pushCandidate(cx, cy, litR, Math.min(litCount, expArea), expArea);
        } else {
          peel(1, 0.6, Math.min(16, Math.ceil(litCount / (expArea * 0.65))));
        }
        // A complete black disc in there is the 8-ball sitting against the others
        if (blackCount >= expArea * 0.55) {
          // A number patch can split the dark core of an 8 joined to a long rail.
          if (aspect > 3 && found.length === firstHere) peel(0, 0.9, 2);
          else peel(2, 0.8, 2, firstHere);
        }
        continue;
      }

      if (area <= expArea * 1.9 && bw <= expR * 3 && bh <= expR * 3 && aspect < 1.9) {
        let cx = centX * 0.55 + ((bx0 + bx1) * 0.5 + x0) * 0.45;
        let cy = centY * 0.55 + ((by0 + by1) * 0.5 + y0) * 0.45;
        let estR = Math.max(expR * 0.65, Math.min(expR * 1.08, Math.sqrt(area / Math.PI)));
        // A pure-dark cast shadow sitting underneath a dark same-hue ball (e.g. dark green 6-ball
        // on teal cloth, whose own body blended with the cloth while its drop shadow triggered a
        // dark blob!). Check if this dark blob lacks a glossy highlight of its own yet has the
        // real ball's bright specular highlight directly above it — if so, re-center on the sphere!
        if (blackShare >= 0.65) {
          const tuS = Math.min(tilesU - 1, Math.max(0, Math.floor(exp.u * tilesU)));
          const tvS = Math.min(tilesV - 1, Math.max(0, Math.floor(exp.v * tilesV)));
          const cS = tileCloth[tvS * tilesU + tuS] ?? globalCloth;
          const glossMinRgb = Math.max(145, cS.v * 255 * 1.08);
          let selfGloss = 0;
          const rSelf = Math.max(2, Math.round(expR * 0.72));
          for (let dy = -rSelf; dy <= rSelf; dy++) {
            const yy = Math.round(cy + dy);
            if (yy < 0 || yy >= h) continue;
            for (let dx = -rSelf; dx <= rSelf; dx++) {
              if (dx * dx + dy * dy > rSelf * rSelf) continue;
              const xx = Math.round(cx + dx);
              if (xx < 0 || xx >= w) continue;
              const i4 = (yy * w + xx) * 4;
              const mx = Math.max(pixels[i4], pixels[i4 + 1], pixels[i4 + 2]);
              const mn = Math.min(pixels[i4], pixels[i4 + 1], pixels[i4 + 2]);
              if (mx >= glossMinRgb && (mx - mn) / Math.max(1, mx) <= 0.38) selfGloss++;
            }
          }
          if (selfGloss < 3) {
            let gSumX = 0, gSumY = 0, gCnt = 0;
            const yTop = Math.max(0, Math.round(cy - expR * 2.2));
            const yBot = Math.max(0, Math.round(cy - expR * 0.55));
            const xL = Math.max(0, Math.round(cx - expR * 0.95));
            const xR = Math.min(w - 1, Math.round(cx + expR * 0.95));
            for (let yy = yTop; yy <= yBot; yy++) {
              for (let xx = xL; xx <= xR; xx++) {
                const i4 = (yy * w + xx) * 4;
                const mx = Math.max(pixels[i4], pixels[i4 + 1], pixels[i4 + 2]);
                const mn = Math.min(pixels[i4], pixels[i4 + 1], pixels[i4 + 2]);
                if (mx >= glossMinRgb && (mx - mn) / Math.max(1, mx) <= 0.38) {
                  gSumX += xx;
                  gSumY += yy;
                  gCnt++;
                }
              }
            }
            if (gCnt >= 3) {
              const gx = gSumX / gCnt;
              const gy = gSumY / gCnt;
              // Confirm a shaded sphere body bridges the upper gloss and lower cast shadow
              // (not bright lit cloth in between, which would mean an unrelated ball above).
              const midX = Math.round((gx + cx) * 0.5);
              const midY = Math.round((gy + cy) * 0.5);
              let midDark = 0, midAll = 0;
              const mRad = Math.max(2, Math.round(expR * 0.4));
              for (let dy = -mRad; dy <= mRad; dy++) {
                const yy = midY + dy;
                if (yy < 0 || yy >= h) continue;
                for (let dx = -mRad; dx <= mRad; dx++) {
                  const xx = midX + dx;
                  if (xx < 0 || xx >= w) continue;
                  const i4 = (yy * w + xx) * 4;
                  const mx = Math.max(pixels[i4], pixels[i4 + 1], pixels[i4 + 2]);
                  midAll++;
                  if (mx < cS.v * 255 * 0.85) midDark++;
                }
              }
              if (midAll >= 4 && midDark / midAll >= 0.55) {
                cx = gx * 0.65 + cx * 0.35;
                cy = gy + expR * 0.56;
                estR = expR;
              }
            }
          }
        }
        // A pale blob well short of a ball with dark filling the rest of the ball's outline: the
        // number circle and gloss of a black ball. Its body mirrors the cloth, so the mask took
        // it for shadow; the colour has to be read over the whole ball, not just its white.
        if (estR < expR * 0.9) {
          const rOut = expR * 0.9;
          const rOutInt = Math.ceil(rOut);
          const darkBelow = 255 * globalCloth.v * 0.45;
          let ring = 0;
          let ringDark = 0;
          for (let dy = -rOutInt; dy <= rOutInt; dy++) {
            const yy = Math.round(cy + dy);
            if (yy < 0 || yy >= h) continue;
            for (let dx = -rOutInt; dx <= rOutInt; dx++) {
              const d2 = dx * dx + dy * dy;
              if (d2 <= estR * estR || d2 > rOut * rOut) continue;
              const xx = Math.round(cx + dx);
              if (xx < 0 || xx >= w) continue;
              const i = (yy * w + xx) * 4;
              ring++;
              if (Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) < darkBelow) ringDark++;
            }
          }
          if (ring >= 8 && ringDark >= ring * 0.3) estR = expR;
        }
        pushCandidate(cx, cy, estR, area, expArea);
      } else {
        // Several balls touching or overlapping in the image: peel off best-filled discs
        peel(0, 0.6, Math.min(16, Math.ceil(area / (expArea * 0.65))));
      }
    }
  }

  // 5. Things that are black but are not balls. In a dim room a pocket mouth, the shadow under
  //    the cushion and the hard shadow beside a ball are all as black as the 8-ball, so colour
  //    cannot tell them apart; where they sit and what shares the disc with them can.
  const pocketNearM = (f: Found): number => {
    let best = Infinity;
    for (let p = 0; p < 6; p++) {
      const corner = p !== 1 && p !== 4;
      const d = Math.hypot((f.uRaw - pocketsUv[p][0]) * bedW, (f.vRaw - pocketsUv[p][1]) * bedH);
      // In ball radii beyond the pocket's reach: corner mouths are wider than side ones
      best = Math.min(best, d - R * (corner ? 3.6 : 3.4));
    }
    return best;
  };
  const edgeDistM = (f: Found): number =>
    Math.min(f.uRaw * bedW, (1 - f.uRaw) * bedW, f.vRaw * bedH, (1 - f.vRaw) * bedH);
  // Drop any gloss-seed recovery candidate that sits near an already-detected normal ball body
  // (checked AFTER the full raster scan so a top highlight visited before the ball body can
  // NEVER spawn a duplicate twin ball like a fake 14/2 right next to the 6!).
  const normalBalls = found.filter((f) => !f.fromGlossSeed);
  const dedupedFound = found.filter((f) => {
    if (!f.fromGlossSeed) return true;
    return normalBalls.every(
      (o) => Math.hypot((f.u - o.u) * bedW, (f.v - o.v) * bedH) >= R * 3.2 * ballScale
    );
  });

  const realBalls = dedupedFound.filter((f) => {
    // Reject sparse cloth-halo specks (e.g. a small highlight edge whose disc is >62% lit cloth!)
    if (!f.fromGlossSeed && f.ballish + f.black < 0.38) return false;
    // Reject a cloth-matched halo blob whose disc averages right onto the local cloth colour,
    // OR a small bright specular highlight (< 50% of ball area) overlapping directly above a dark
    // ball body right below it (the glossy top rim of a dark 6/8/2 ball split off from its body!)
    {
      const tu = Math.min(tilesU - 1, Math.max(0, Math.floor(f.u * tilesU)));
      const tv = Math.min(tilesV - 1, Math.max(0, Math.floor(f.v * tilesV)));
      const cHere = tileCloth[tv * tilesU + tu] ?? globalCloth;
      const [mr, mg, mb] = f.cand.meanRgb;
      const [mh, , mv] = rgbToHsv(mr, mg, mb);
      const meanDist = Math.hypot(mr - cHere.r, mg - cHere.g, mb - cHere.b);
      if (!f.fromGlossSeed && meanDist < 48 && hueDiff(mh, cHere.h) < 24 && mv >= cHere.v * 0.75) {
        return false;
      }
      const expAreaF = Math.PI * f.rPx * f.rPx;
      if (f.cand.area < expAreaF * 0.55 && mv >= cHere.v * 0.85) {
        const splitOverDarkBall = dedupedFound.some(
          (o) =>
            o !== f &&
            o.py > f.py &&
            Math.hypot(o.px - f.px, o.py - f.py) < (o.rPx + f.rPx) * 1.15 &&
            (o.cand.tone?.vMed ?? 1) < cHere.v * 0.58
        );
        if (splitOverDarkBall) return false;
      }
    }
    const mostlyNotBall = f.ballish < 0.45;
    const isDarkPocketShadow =
      (f.black >= 0.3 || (f.cand.tone !== undefined && f.cand.tone.vMed < globalCloth.v * 0.48)) &&
      f.ballish < 0.6;
    // A pocket mouth, or the dark gap under a cushion: a good part black/dark, the rest cloth and rail.
    // (A ball hanging in the jaws fills its own disc, so little of it is dark.)
    if (isDarkPocketShadow && (pocketNearM(f) < 0 || edgeDistM(f) < R * 0.3)) {
      return false;
    }
    // Seen from low down, the liner of a far pocket stands over the cloth beyond its hole, and
    // its sheen can pass for a ball's highlight. It is black nearly all over, with next to
    // nothing of a ball in it (0.13 of the disc at most in real photos). An 8-ball in the same
    // spot shows its number circle, the lamp and the room mirrored in it (0.19 and up), and a
    // dark green or blue ball is not black over most of its disc.
    if (f.black >= 0.6 && f.ballish < 0.16 && pocketNearM(f) < R * 1.4) return false;
    // Reject flat dark rail/pocket shadows that sneak just outside the pocket radius at high
    // sensitivity or mismatched table sizes (e.g. corner pocket shadow at u=0.02, v=0.09).
    // Real photographed dark balls (8, 6, 2) have a glossy highlight/number spot (vHi >= 0.42),
    // and synthetic unlit dark balls are surrounded by lit cloth on at least 3 of 4 cardinal sides;
    // a pocket/cushion shadow sits in darkness with <= 2 lit cardinal sides and zero highlight!
    if (isDarkPocketShadow) {
      const tuD = Math.min(tilesU - 1, Math.max(0, Math.floor(f.u * tilesU)));
      const tvD = Math.min(tilesV - 1, Math.max(0, Math.floor(f.v * tilesV)));
      const cD = tileCloth[tvD * tilesU + tuD] ?? globalCloth;
      const vHiD = f.cand.tone?.vHi ?? 0;
      const hasBrightSpot = vHiD >= Math.max(0.36, cD.v * 0.72);
      if (!hasBrightSpot) {
        const ringR = f.rPx * 1.5;
        const litCut = cD.v * 255 * 0.62;
        const dirs: Array<[number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]];
        let litSides = 0;
        for (const [dx, dy] of dirs) {
          let hits = 0;
          for (const spread of [-0.35, 0, 0.35]) {
            const sx = Math.round(f.px + (dx - dy * spread) * ringR);
            const sy = Math.round(f.py + (dy + dx * spread) * ringR);
            if (sx < 0 || sx >= w || sy < 0 || sy >= h) continue;
            const i4 = (sy * w + sx) * 4;
            if (Math.max(pixels[i4], pixels[i4 + 1], pixels[i4 + 2]) >= litCut) hits++;
          }
          if (hits >= 2) litSides++;
        }
        if (litSides <= 2 || (pocketNearM(f) < R * 1.4 && litSides <= 3)) {
          return false;
        }
      }
    }
    const neighbour = found.some(
      (o) =>
        o !== f &&
        o.ballish >= 0.5 &&
        Math.hypot(o.px - f.px, o.py - f.py) < 2.3 * Math.max(o.rPx, f.rPx)
    );
    if (!neighbour) return true;
    // The hard shadow a neighbouring ball throws on the cloth: black, without a ball's gloss/white
    if (f.black >= 0.35 && f.ballish < 0.35 && (f.black < 0.8 || (f.cand.tone?.vHi ?? 1) < 0.36)) {
      return false;
    }
    // A second "ball" centred on the cushion line right behind a real one
    if (edgeDistM(f) < R * 0.3 && mostlyNotBall) return false;
    return true;
  });

  // 6. No two balls can sit closer than a ball width (allow slack for touching balls)
  realBalls.sort((a, b) => b.cand.score - a.cand.score);
  const kept: Found[] = [];
  const minSepM = R * 1.6 * ballScale;
  for (const f of realBalls) {
    if (
      kept.every(
        (k) => Math.hypot((f.u - k.u) * bedW, (f.v - k.v) * bedH) >= minSepM
      )
    ) {
      kept.push(f);
    }
  }

  // Warm pool-hall auto white-balance: if the scene has a warm tungsten/LED illuminant cast
  // (detected from a warm-cream cue ball), re-inspect every kept ball disc with gentle Von Kries
  // gains so cue ball, stripe caps, TV pink, red, and yellow all read in true neutral colours!
  const wbGains = estimateWarmWhiteBalance(kept.map((f) => f.cand));
  const finalCands: RawCandidate[] = [];
  const uvOf = new Map<RawCandidate, { u: number; v: number }>();
  for (const f of kept) {
    let cand = f.cand;
    const gains = wbGains && ballWhiteBalance(cand, wbGains);
    if (gains) {
      const tu = Math.min(tilesU - 1, Math.max(0, Math.floor(f.u * tilesU)));
      const tv = Math.min(tilesV - 1, Math.max(0, Math.floor(f.v * tilesV)));
      const clothHere = tileCloth[tv * tilesU + tu];
      // The cloth as the same balance leaves it (a warm-coloured cloth shifts with the balls):
      // cloth caught at the edge of the disc is told from the ball's own colour by its hue
      const clothBalanced = clothHere
        ? rgbToHsv(...balancePixel(clothHere.r, clothHere.g, clothHere.b, gains))
        : undefined;
      const re = inspectBallDisc(
        pixels,
        w,
        h,
        f.px,
        f.py,
        f.discR,
        f.cand.area,
        Math.PI * f.rPx * f.rPx,
        clothBalanced?.[0],
        clothBalanced?.[2],
        gains
      );
      if (re) cand = re;
    }
    finalCands.push(cand);
    uvOf.set(cand, { u: f.u, v: f.v });
  }
  return classifyBallCandidates(
    finalCands,
    Boolean(spec.isSnooker),
    (c) => uvOf.get(c) ?? { u: 0.5, v: 0.5 },
    globalCloth.v
  );
}

/**
 * Turn one camera frame + the table's 4 image corners into a virtual table:
 * every ball's position and identity, a flattened photo for the real -> virtual crossfade,
 * and the cloth colour.
 */
export function snapshotTableFromCameraPixels(
  srcPixels: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  corners: QuadCorners,
  tableSizeId: TableSizeId,
  cornerKind: TableCornerKind = 'bed'
): {
  balls: (PlacedBall & Pick<DetectedBall, 'alternatives' | 'needsReview'>)[];
  poolSet?: DetectedBall['poolSet'];
  warpedPhotoUrl: string;
  detectedClothColor: ClothColorId;
} | null {
  // Flatten the plane the ball CENTRES live in (one ball radius above the slate), solved in
  // true 3D from the corners, so virtual balls sit dead-on over the real ones in the crossfade.
  const pose = solveTablePoseFromCorners(corners, srcW, srcH, tableSizeId, undefined, cornerKind);
  const ballPlaneQuad = pose ? tableQuadAtHeight(pose, pose.ballRadiusM) : null;
  if (!ballPlaneQuad && cornerKind !== 'bed') return null;

  const warped = warpPixelsPerspective(
    srcPixels,
    srcW,
    srcH,
    ballPlaneQuad ?? corners,
    WARP_WIDTH,
    WARP_HEIGHT
  );
  if (!warped) return null;

  const detected =
    pose && ballPlaneQuad
      ? detectBallsInCameraFrame(srcPixels, srcW, srcH, pose, 0.52)
      : detectBallsFromWarpedPixels(warped, WARP_WIDTH, WARP_HEIGHT, tableSizeId, 0.52);
  const detectedClothColor = detectClothColorPreset(warped, WARP_WIDTH, WARP_HEIGHT);
  if (pose && ballPlaneQuad) {
    squareUpWarpedPhoto(srcPixels, srcW, srcH, pose, warped, WARP_WIDTH, WARP_HEIGHT, detected);
  }

  const balls = detected.map((d, idx) => ({
    id: `ar-snap-${Date.now()}-${idx}`,
    ballType: d.ballType,
    alternatives: d.alternatives,
    needsReview: d.needsReview,
    u: d.u,
    v: d.v,
  }));

  let warpedPhotoUrl = '';
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    c.width = WARP_WIDTH;
    c.height = WARP_HEIGHT;
    const ctx = c.getContext('2d');
    if (ctx) {
      const imgData = new ImageData(new Uint8ClampedArray(warped), WARP_WIDTH, WARP_HEIGHT);
      ctx.putImageData(imgData, 0, 0);
      warpedPhotoUrl = c.toDataURL('image/jpeg', 0.88);
    }
  }

  return { balls, warpedPhotoUrl, detectedClothColor, poolSet: detected[0]?.poolSet };
}

// ---------- Squared-up "real" photo ----------

/**
 * A flattened photo smears every ball into a tall streak (the ball stands above the cloth, the
 * flattening only knows about the cloth). Clean that up in place: paint cloth over each streak,
 * then put the ball back as a round cut-out of how it really looks, exactly where it sits.
 * `warped` must be the top-down warp of the ball-centre plane (tableQuadAtHeight at one radius).
 */
export function squareUpWarpedPhoto(
  srcPixels: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  pose: TableCameraPose,
  warped: Uint8ClampedArray,
  ww: number,
  wh: number,
  balls: ReadonlyArray<{ u: number; v: number }>
): void {
  if (balls.length === 0) return;
  // Near-overhead views already warp cleanly into round balls on the Z=+R plane; running
  // smear-inpainting & circle re-stamping there only introduces distortion / double edges!
  if (pose.cameraElevationDeg >= 55) return;
  const R = pose.ballRadiusM;
  const quad = tableQuadAtHeight(pose, R);
  if (!quad) return;
  const toCam = computeHomography(
    [
      { x: 0, y: 0 },
      { x: ww, y: 0 },
      { x: ww, y: wh },
      { x: 0, y: wh },
    ],
    quad
  );
  if (!toCam) return;

  const discs = balls
    .map((b) => {
      const c = projectTable3D(pose, b.u, b.v, R);
      const rPx = (pose.K.fx * R) / Math.max(0.1, c.zCam);
      // Local table-axis tangent directions in camera space so pasted ball cutouts align
      // cleanly with the table orientation (even in portrait or rotated camera angles!)
      const pU = projectTable3D(pose, b.u + R / pose.bedWidthM, b.v, R);
      const pV = projectTable3D(pose, b.u, b.v + R / pose.bedHeightM, R);
      const ux = pU.x - c.x;
      const uy = pU.y - c.y;
      const uLen = Math.hypot(ux, uy) || 1;
      const vx = pV.x - c.x;
      const vy = pV.y - c.y;
      const vLen = Math.hypot(vx, vy) || 1;
      return {
        cx: c.x,
        cy: c.y,
        r: rPx,
        eUx: (ux / uLen) * rPx * 0.98,
        eUy: (uy / uLen) * rPx * 0.98,
        eVx: (vx / vLen) * rPx * 0.98,
        eVy: (vy / vLen) * rPx * 0.98,
        u: b.u,
        v: b.v,
        ok: c.visible && rPx > 1.5,
      };
    })
    .filter((d) => d.ok);
  if (discs.length === 0) return;

  // 1. Which flattened pixels are looking at a ball (or its dark contact shadow)?
  const mask = new Uint8Array(ww * wh);
  const m = toCam;
  for (let y = 0; y < wh; y++) {
    for (let x = 0; x < ww; x++) {
      const wq = m[6] * (x + 0.5) + m[7] * (y + 0.5) + m[8];
      const px = (m[0] * (x + 0.5) + m[1] * (y + 0.5) + m[2]) / wq;
      const py = (m[3] * (x + 0.5) + m[4] * (y + 0.5) + m[5]) / wq;
      for (let i = 0; i < discs.length; i++) {
        const d = discs[i];
        const dx = px - d.cx;
        const dy = py - d.cy;
        const lim = d.r * 1.42;
        if (dx * dx + dy * dy <= lim * lim) {
          mask[y * ww + x] = 1;
          break;
        }
      }
    }
  }

  // 2. Fill the streaks from the cloth on either side (row-wise and column-wise blend)
  const acc = new Float32Array(ww * wh * 3);
  const wsum = new Float32Array(ww * wh);
  const sweep = (horizontal: boolean, forward: boolean) => {
    const outer = horizontal ? wh : ww;
    const inner = horizontal ? ww : wh;
    for (let o = 0; o < outer; o++) {
      let have = false;
      let r = 0, g = 0, b = 0, dist = 0;
      for (let k = 0; k < inner; k++) {
        const i = forward ? k : inner - 1 - k;
        const x = horizontal ? i : o;
        const y = horizontal ? o : i;
        const idx = y * ww + x;
        if (!mask[idx]) {
          r = warped[idx * 4];
          g = warped[idx * 4 + 1];
          b = warped[idx * 4 + 2];
          have = true;
          dist = 0;
        } else if (have) {
          dist++;
          const wgt = 1 / dist;
          acc[idx * 3] += r * wgt;
          acc[idx * 3 + 1] += g * wgt;
          acc[idx * 3 + 2] += b * wgt;
          wsum[idx] += wgt;
        }
      }
    }
  };
  sweep(true, true);
  sweep(true, false);
  sweep(false, true);
  sweep(false, false);
  for (let idx = 0; idx < ww * wh; idx++) {
    if (!mask[idx] || wsum[idx] <= 0) continue;
    warped[idx * 4] = acc[idx * 3] / wsum[idx];
    warped[idx * 4 + 1] = acc[idx * 3 + 1] / wsum[idx];
    warped[idx * 4 + 2] = acc[idx * 3 + 2] / wsum[idx];
  }

  // 3. Put each ball back, round, with a subtle grounded rim (avoid heavy artificial shadows!)
  const rOut = (R / pose.bedWidthM) * ww;
  for (const d of discs) {
    const ox = d.u * ww;
    const oy = d.v * wh;
    const reach = Math.ceil(rOut * 1.18);
    for (let dy = -reach; dy <= reach; dy++) {
      const y = Math.round(oy + dy);
      if (y < 0 || y >= wh) continue;
      for (let dx = -reach; dx <= reach; dx++) {
        const x = Math.round(ox + dx);
        if (x < 0 || x >= ww) continue;
        const fx = x - ox;
        const fy = y - oy;
        const rr = Math.hypot(fx, fy) / rOut;
        const idx = (y * ww + x) * 4;
        if (rr > 1) {
          if (rr < 1.16) {
            const shade = 1 - 0.13 * (1 - (rr - 1) / 0.16);
            warped[idx] *= shade;
            warped[idx + 1] *= shade;
            warped[idx + 2] *= shade;
          }
          continue;
        }
        const nx = fx / rOut;
        const ny = fy / rOut;
        const sx = Math.round(d.cx + nx * d.eUx + ny * d.eVx);
        const sy = Math.round(d.cy + nx * d.eUy + ny * d.eVy);
        if (sx < 0 || sy < 0 || sx >= srcW || sy >= srcH) continue;
        const si = (sy * srcW + sx) * 4;
        const a = rr > 0.9 ? (1 - rr) / 0.1 : 1; // feathered rim
        warped[idx] = warped[idx] * (1 - a) + srcPixels[si] * a;
        warped[idx + 1] = warped[idx + 1] * (1 - a) + srcPixels[si + 1] * a;
        warped[idx + 2] = warped[idx + 2] * (1 - a) + srcPixels[si + 2] * a;
      }
    }
  }
}

// ---------- Live placement check from whole-table detection ----------

/** A ball within this distance of an empty target is treated as "on its way" to it */
export const AR_HOMING_RANGE_M = 0.42;
/** With a known identity a ball is tracked toward its own spot from anywhere on the table */
export const AR_IDENTITY_HOMING_RANGE_M = 2.6;
/** Identity costs at or above this are a different ball, not a glancing look at the same one */
export const AR_HARD_MISMATCH_COST = 48;
/** Identity costs below this are close enough to count as the same ball */
export const AR_SOFT_MATCH_COST = 36;
/** A detection as the AR check consumes it: position, plus identity when the detector knows it */
export interface ArDetectionLike {
  u: number;
  v: number;
  ballType?: BallType;
  confidence?: number;
  typeCosts?: Partial<Record<BallType, number>>;
  isStripeLikelihood?: number;
}

export interface CameraBallTrack extends ArDetectionLike {
  hits: number;
  missed: number;
}

/** Pair each observation with at most one ball from the preceding frames, closest first. */
export function trackCameraBalls(
  previous: readonly CameraBallTrack[],
  detections: readonly ArDetectionLike[],
  pose: TableCameraPose
): CameraBallTrack[] {
  const pairs: { frame: number; prior: number; distance: number }[] = [];
  detections.forEach((det, frame) => {
    previous.forEach((track, prior) => {
      const distance = Math.hypot(
        (det.u - track.u) * pose.bedWidthM,
        (det.v - track.v) * pose.bedHeightM
      );
      if (distance < pose.ballRadiusM * 2.2) pairs.push({ frame, prior, distance });
    });
  });
  const next = detections.map(det => ({ ...det, hits: 1, missed: 0 }));
  const used = new Set<number>();
  for (const { frame, prior } of pairs.sort((a, b) => a.distance - b.distance)) {
    if (used.has(prior) || next[frame].hits > 1) continue;
    used.add(prior);
    const last = previous[prior];
    const current = next[frame];
    current.u = last.u * 0.55 + current.u * 0.45;
    current.v = last.v * 0.55 + current.v * 0.45;
    current.hits = Math.min(8, last.hits + 1);
  }
  previous.forEach((track, index) => {
    if (!used.has(index) && track.hits > 1 && track.missed < 2) {
      next.push({ ...track, missed: track.missed + 1 });
    }
  });
  return next;
}

/** Colour family of a ball: stripes share their solid's colour (1/9 yellow, 7/15 maroon ...) */
function ballColourFamily(t: BallType): string {
  if (t === 'cue' || t === '8') return t;
  const num = Number(t);
  if (Number.isFinite(num) && num >= 1 && num <= 15) return `c${((num - 1) % 8) + 1}`;
  return t; // snooker colours (each red is the same ball as any other red)
}

/**
 * How sure we are that detection `det` is NOT a `targetType` ball (0 = same ball).
 * Plain {u, v} detections (no identity) are always compatible.
 */
export function getIdentityMismatch(det: ArDetectionLike, targetType: BallType): number {
  if (!det.ballType) return 0;
  if (det.ballType === targetType) return 0;
  const familyDiffers = ballColourFamily(det.ballType) !== ballColourFamily(targetType);
  const tc = det.typeCosts?.[targetType];
  if (tc !== undefined) {
    // Cue vs numbered, 8 vs numbered, yellow vs maroon...: a different ball unless the detector
    // itself rates the target identity a strong match
    if (familyDiffers) return tc < 20 ? tc : Math.max(tc, 80);
    return tc;
  }
  if (!familyDiffers) return 28; // 7 vs 15: same colour, stripe vs solid can be hard to see
  return 80;
}

function targetMismatch(det: ArDetectionLike, target: PlacedBall) {
  if (!target.groupOnly || !det.ballType) return getIdentityMismatch(det, target.ballType);
  const seen = groupOf(det.ballType);
  const wanted = groupOf(target.ballType);
  if (seen === wanted) return 0;
  // A rail or a lamp can hide a cap. A close call between 2 and 10
  // should be no stricter for a generic stripe than for the 10 itself.
  const stripe = det.isStripeLikelihood;
  const opposite = (seen === 'solid' && wanted === 'stripe') || (seen === 'stripe' && wanted === 'solid');
  if (opposite && stripe !== undefined && stripe >= 0.3 && stripe <= 0.7) return 28;
  return 80;
}

function isHardMismatch(cost: number): boolean {
  return cost >= AR_HARD_MISMATCH_COST;
}

/**
 * Finds every ball on the table, then pairs balls with targets, identity first:
 *  1. A ball sitting right on a spot is judged there: the right ball locks, a clearly different
 *     ball is reported as the wrong ball (and never counts as locked).
 *  2. Every other target looks for its own ball anywhere on the table (the real 15 homes onto
 *     the 15's spot from across the table), falling back to the nearest compatible ball.
 */
export function verifyTargetsByDetection(
  pixels: Uint8ClampedArray,
  w: number,
  h: number,
  pose: TableCameraPose,
  targetBalls: readonly PlacedBall[],
  options: {
    toleranceId?: ArToleranceId;
    previousMemory?: ReadonlyMap<string, BallSpotTrackMemory>;
    requiredLockFrames?: number;
    /** Reuse balls already found on this frame (full DetectedBall identity is used when given) */
    detections?: ReadonlyArray<ArDetectionLike>;
  } = {}
): ArFrameVerificationResult & { detections: ReadonlyArray<ArDetectionLike> } {
  const toleranceMm = AR_TOLERANCES[options.toleranceId ?? 'league'].maxErrorMm;
  const needFrames = options.requiredLockFrames ?? 2;
  const detections: ReadonlyArray<ArDetectionLike> =
    options.detections ?? detectBallsInCameraFrame(pixels, w, h, pose);
  const bedW = pose.bedWidthM;
  const bedH = pose.bedHeightM;
  const diameterMm = pose.ballRadiusM * 2000;
  const mmBetween = (det: ArDetectionLike, target: PlacedBall) =>
    Math.hypot((det.u - target.u) * bedW, (det.v - target.v) * bedH) * 1000;

  const detOfTarget = new Array<number>(targetBalls.length).fill(-1);
  const mmOfTarget = new Array<number>(targetBalls.length).fill(0);
  const wrongOfTarget = new Array<boolean>(targetBalls.length).fill(false);
  const usedDet = new Set<number>();

  // A neighbouring ball must not claim an empty spot or block the one
  // being placed. Resolve compatible occupants before reporting mismatches.
  const onSpot: Array<{ t: number; d: number; mm: number; hard: boolean }> = [];
  targetBalls.forEach((target, t) => {
    const limit = options.previousMemory?.get(target.id)?.locked ? toleranceMm * 1.2 : toleranceMm;
    detections.forEach((det, d) => {
      const mm = mmBetween(det, target);
      if (mm <= limit) onSpot.push({ t, d, mm, hard: isHardMismatch(targetMismatch(det, target)) });
    });
  });
  onSpot.sort((a, b) => Number(a.hard) - Number(b.hard) || a.mm - b.mm);
  for (const pr of onSpot) {
    if (detOfTarget[pr.t] >= 0 || usedDet.has(pr.d)) continue;
    wrongOfTarget[pr.t] = pr.hard;
    detOfTarget[pr.t] = pr.d;
    mmOfTarget[pr.t] = pr.mm;
    usedDet.add(pr.d);
  }

  // Stage 2: full-table homing for the remaining targets
  const homing: Array<{ t: number; d: number; mm: number; score: number }> = [];
  targetBalls.forEach((target, t) => {
    if (detOfTarget[t] >= 0) return;
    detections.forEach((det, d) => {
      if (usedDet.has(d)) return;
      const mm = mmBetween(det, target);
      const mismatch = targetMismatch(det, target);
      if (isHardMismatch(mismatch)) return;
      // A group target has a placeholder number. Any member can be guided from across the table.
      const identified = det.ballType && (target.groupOnly ? mismatch === 0 : det.ballType === target.ballType);
      if (mm > (identified ? AR_IDENTITY_HOMING_RANGE_M : AR_HOMING_RANGE_M) * 1000) return;
      let score = mm;
      if (det.ballType) {
        if (mismatch === 0) score -= 350;
        else if (mismatch > 0) score += mismatch < AR_SOFT_MATCH_COST ? 150 : 300;
      }
      homing.push({ t, d, mm, score });
    });
  });
  homing.sort((a, b) => a.score - b.score);
  for (const pr of homing) {
    if (detOfTarget[pr.t] >= 0 || usedDet.has(pr.d)) continue;
    detOfTarget[pr.t] = pr.d;
    mmOfTarget[pr.t] = pr.mm;
    usedDet.add(pr.d);
  }

  const results: BallSpotVerification[] = [];
  let lockedCount = 0;
  targetBalls.forEach((target, t) => {
    const projection = projectBallAR(pose, target.u, target.v, 1.12);
    const prev: BallSpotTrackMemory = options.previousMemory?.get(target.id) ?? {
      locked: false,
      inRangeFrames: 0,
      missingFrames: 0,
    };
    const base = {
      ballId: target.id,
      ballType: target.ballType,
      targetFelt: { u: target.u, v: target.v },
      projection,
    };
    const di = detOfTarget[t];

    if (di < 0) {
      // Nothing near: a locked ball survives a few frames of a hand or cue passing over it
      const missingFrames = prev.missingFrames + 1;
      const stillLocked = prev.locked && missingFrames <= 6;
      if (stillLocked) lockedCount++;
      results.push({
        ...base,
        colorWarning: null,
        status: stillLocked ? 'locked' : 'missing',
        justLocked: false,
        detectedFelt: null,
        detectedPx: null,
        errorMm: null,
        errorInches: null,
        errorBallWidths: null,
        nudgeDxPx: 0,
        nudgeDyPx: 0,
        nudgeText: stillLocked ? 'Locked ✓' : null,
        nextMemory: {
          locked: stillLocked,
          inRangeFrames: stillLocked ? prev.inRangeFrames : 0,
          missingFrames,
          lastDetectedFelt: prev.lastDetectedFelt,
        },
      });
      return;
    }

    const det = detections[di];
    const errorMm = mmOfTarget[t];
    const detPx = projectTable3D(pose, det.u, det.v, pose.ballRadiusM);
    const nudgeDxPx = projection.sphereCenter.x - detPx.x;
    const nudgeDyPx = projection.sphereCenter.y - detPx.y;
    const errorInches = errorMm / 25.4;
    const common = {
      ...base,
      detectedFelt: { u: det.u, v: det.v },
      detectedType: det.ballType,
      detectedPx: { x: detPx.x, y: detPx.y },
      errorMm,
      errorInches,
      errorBallWidths: errorMm / diameterMm,
      nudgeDxPx,
      nudgeDyPx,
    };

    // A correction belongs to this continuously observed occupant. It expires
    // when the spot empties or the ball moves away, even for the same target ID.
    const last = prev.lastDetectedFelt;
    const sameOccupant = last && Math.hypot((last.u - det.u) * bedW, (last.v - det.v) * bedH) < pose.ballRadiusM;
    const confirmedByUser = prev.confirmedByUser && sameOccupant && errorMm <= toleranceMm;
    const transientMismatch = wrongOfTarget[t] && prev.locked && !prev.missingFrames && sameOccupant;
    if (wrongOfTarget[t] && !confirmedByUser && !transientMismatch) {
      const found = det.ballType ? getBallLabel(det.ballType) : '?';
      results.push({
        ...common,
        status: 'wrong-ball',
        justLocked: false,
        nudgeText: null,
        colorWarning: `Found ${found} · place ${target.groupOnly ? groupOf(target.ballType) : getBallLabel(target.ballType)} here`,
        nextMemory: {
          locked: false,
          inRangeFrames: 0,
          missingFrames: 0,
          lastDetectedFelt: { u: det.u, v: det.v },
        },
      });
      return;
    }

    const inRange = errorMm <= (prev.locked ? toleranceMm * 1.2 : toleranceMm);
    const inRangeFrames = inRange ? prev.inRangeFrames + 1 : 0;
    const locked = confirmedByUser || (prev.locked ? inRange : inRangeFrames >= needFrames);
    if (locked) lockedCount++;
    const arrowText = `${directionArrow(nudgeDxPx, nudgeDyPx)} ${errorInches.toFixed(1)}"`;
    results.push({
      ...common,
      status: locked ? 'locked' : 'close',
      justLocked: locked && !prev.locked,
      colorWarning: null,
      nudgeText: locked
        ? 'Locked ✓'
        : det.ballType
          ? `${target.groupOnly ? groupOf(target.ballType) : getBallLabel(target.ballType)} ${arrowText}`
          : arrowText,
      nextMemory: {
        locked,
        inRangeFrames,
        missingFrames: transientMismatch && !confirmedByUser ? 1 : 0,
        lastDetectedFelt: { u: det.u, v: det.v },
        confirmedByUser,
      },
    });
  });

  return {
    balls: results,
    lockedCount,
    totalCount: targetBalls.length,
    allLocked: targetBalls.length > 0 && lockedCount === targetBalls.length,
    cloth: sampleTableClothProfile(pixels, w, h, pose, targetBalls),
    detections,
  };
}

/**
 * A table looks identical turned end-for-end, so a saved layout can come back mirrored through
 * the centre. Returns true when the balls actually on the table match the layout better the
 * other way round.
 */
export function layoutFitsBetterHalfTurned(
  targets: ReadonlyArray<{ u: number; v: number }>,
  detections: ReadonlyArray<{ u: number; v: number }>,
  pose: { bedWidthM: number; bedHeightM: number; ballRadiusM: number }
): boolean {
  if (targets.length === 0 || detections.length === 0) return false;
  const reach = pose.ballRadiusM * 3;
  const count = (flip: boolean) => {
    let n = 0;
    for (const t of targets) {
      const tu = flip ? 1 - t.u : t.u;
      const tv = flip ? 1 - t.v : t.v;
      for (const d of detections) {
        if (Math.hypot((d.u - tu) * pose.bedWidthM, (d.v - tv) * pose.bedHeightM) <= reach) {
          n++;
          break;
        }
      }
    }
    return n;
  };
  const asIs = count(false);
  const flipped = count(true);
  return flipped >= 2 && flipped > asIs + 1;
}

/**
 * How brightly the cloth is exposed: median brightness (0-1) of the playing surface and the
 * share of it that is blown out. Drives the automatic lighting correction.
 */
export function measureClothExposure(
  pixels: Uint8ClampedArray,
  w: number,
  h: number,
  pose: TableCameraPose
): { median: number; clipped: number } | null {
  const vals: number[] = [];
  let blown = 0;
  for (let j = 1; j < 12; j++) {
    for (let i = 1; i < 24; i++) {
      const p = projectTable3D(pose, i / 24, j / 12, 0);
      if (!p.visible) continue;
      const x = Math.round(p.x);
      const y = Math.round(p.y);
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      const k = (y * w + x) * 4;
      const mx = Math.max(pixels[k], pixels[k + 1], pixels[k + 2]);
      vals.push(mx);
      if (mx >= 250) blown++;
    }
  }
  if (vals.length < 30) return null;
  vals.sort((a, b) => a - b);
  return { median: vals[vals.length >> 1] / 255, clipped: blown / vals.length };
}

/**
 * Share of the balls' own pixels that the camera has blown out (0-1), or null with no ball in
 * view. A lamp over a table in a dark room makes a phone expose for the room: the cloth still
 * looks right while the top of every ball burns out to white, and with it the difference between
 * a solid under glare and a stripe.
 */
export function measureBallHighlights(
  pixels: Uint8ClampedArray,
  w: number,
  h: number,
  pose: TableCameraPose,
  balls: ReadonlyArray<{ u: number; v: number }>
): number | null {
  let total = 0;
  let blown = 0;
  for (const ball of balls) {
    const centre = projectTable3D(pose, ball.u, ball.v, pose.ballRadiusM);
    if (!centre.visible || centre.zCam <= 0.1) continue;
    const r = Math.max(2, ((pose.K.fx * pose.ballRadiusM) / centre.zCam) * 0.75);
    const step = Math.max(1, r / 4);
    for (let dy = -r; dy <= r; dy += step) {
      for (let dx = -r; dx <= r; dx += step) {
        if (dx * dx + dy * dy > r * r) continue;
        const x = Math.round(centre.x + dx);
        const y = Math.round(centre.y + dy);
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        const k = (y * w + x) * 4;
        total++;
        if (Math.max(pixels[k], pixels[k + 1], pixels[k + 2]) >= 250) blown++;
      }
    }
  }
  return total >= 20 ? blown / total : null;
}

// ---------- Realistic 3D Oblique Live AR Simulator (for Desktop & Off-Table Practice!) ----------

export interface SimPhysicalBall {
  id: string;
  ballType: BallType;
  u: number;
  v: number;
}

const SIM_CLOTH_PALETTES: Record<ClothColorId, [string, string, string]> = {
  'classic-green': ['#11733b', '#0d5b2e', '#083f1f'],
  'tournament-blue': ['#2269a8', '#19558d', '#113c67'],
  'electric-blue': ['#2477c4', '#1a61a6', '#114478'],
  burgundy: ['#8c2335', '#701a29', '#4f111c'],
  'shark-grey': ['#68727d', '#505962', '#383f47'],
  camel: ['#b48a57', '#946e42', '#6f512f'],
};

/**
 * Create starting physical ball positions for the Interactive AR Demo:
 * Places one ball already close/spotted and offsets the rest ~1.0-1.9 ball widths away
 * so the user immediately sees live amber directional nudges and can drag balls into GREEN lock!
 */
export function createInitialSimPhysicalBalls(
  targets: readonly PlacedBall[],
  tableSizeId: TableSizeId
): SimPhysicalBall[] {
  const spec = TABLE_SIZES[tableSizeId];
  const bwU = spec.ballDiameterM / spec.bedWidthM;
  const bwV = spec.ballDiameterM / spec.bedHeightM;

  // Deterministic friendly offsets so 1st ball starts ~1.3 ball-widths away, 2nd already spotted, etc.
  const offsets: Array<[number, number]> = [
    [-1.25, 0.75],
    [0.12, -0.08], // starts inside green lock!
    [1.35, -0.65],
    [-0.95, -1.05],
    [1.05, 0.95],
  ];

  return targets.map((t, i) => {
    const [ou, ov] = offsets[i % offsets.length];
    return {
      id: `sim-${t.id}`,
      ballType: t.ballType,
      u: Math.max(0.05, Math.min(0.95, t.u + ou * bwU)),
      v: Math.max(0.08, Math.min(0.92, t.v + ov * bwV)),
    };
  });
}

/**
 * Render a physically accurate 3D oblique camera frame of a real pool table with 3D balls
 * sitting at true sphere height Z = +R and grounded shadows at Z = 0.
 * Used for both automated CV testing and the Interactive Live AR Simulator!
 */
export function renderSimulatedArCameraFrame(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  pose: TableCameraPose,
  physicalBalls: readonly SimPhysicalBall[],
  clothColorId: ClothColorId = 'tournament-blue'
): void {
  // 1. Dim pool hall floor backdrop
  const bg = ctx.createRadialGradient(w * 0.5, h * 0.38, 40, w * 0.5, h * 0.5, w * 0.75);
  bg.addColorStop(0, '#27201c');
  bg.addColorStop(1, '#0e0d10');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // 2. Project outer wooden rail apron (expanded 0.085m beyond inner cushion nose, elevated slightly to Z=+0.036m)
  const railPadU = 0.13 / pose.bedWidthM;
  const railPadV = 0.13 / pose.bedHeightM;
  const outerPts = [
    projectTable3D(pose, -railPadU, -railPadV, 0.036),
    projectTable3D(pose, 1 + railPadU, -railPadV, 0.036),
    projectTable3D(pose, 1 + railPadU, 1 + railPadV, 0.036),
    projectTable3D(pose, -railPadU, 1 + railPadV, 0.036),
  ];

  // Outer drop shadow onto pool hall floor
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(outerPts[0].x, outerPts[0].y + 16);
  for (let i = 1; i < 4; i++) ctx.lineTo(outerPts[i].x, outerPts[i].y + 16);
  ctx.closePath();
  ctx.fillStyle = 'rgba(0,0,0,0.52)';
  ctx.fill();

  // Mahogany wood rail frame
  ctx.beginPath();
  ctx.moveTo(outerPts[0].x, outerPts[0].y);
  for (let i = 1; i < 4; i++) ctx.lineTo(outerPts[i].x, outerPts[i].y);
  ctx.closePath();
  const woodGrad = ctx.createLinearGradient(0, outerPts[0].y, 0, outerPts[2].y);
  woodGrad.addColorStop(0, '#722a11');
  woodGrad.addColorStop(0.5, '#521a09');
  woodGrad.addColorStop(1, '#3b1206');
  ctx.fillStyle = woodGrad;
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = '#220a03';
  ctx.stroke();

  // 18 Mother-of-pearl diamond sights on the rails
  ctx.fillStyle = '#efe8d6';
  for (const frac of [0.125, 0.25, 0.375, 0.625, 0.75, 0.875]) {
    for (const vOff of [-railPadV * 0.52, 1 + railPadV * 0.52]) {
      const dp = projectTable3D(pose, frac, vOff, 0.038);
      if (dp.visible) {
        ctx.beginPath();
        ctx.arc(dp.x, dp.y, 2.3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  for (const frac of [0.25, 0.5, 0.75]) {
    for (const uOff of [-railPadU * 0.52, 1 + railPadU * 0.52]) {
      const dp = projectTable3D(pose, uOff, frac, 0.038);
      if (dp.visible) {
        ctx.beginPath();
        ctx.arc(dp.x, dp.y, 2.3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // 3. Inner felt playing surface (Z = 0)
  const feltPts = [
    projectTable3D(pose, 0, 0, 0),
    projectTable3D(pose, 1, 0, 0),
    projectTable3D(pose, 1, 1, 0),
    projectTable3D(pose, 0, 1, 0),
  ];

  ctx.beginPath();
  ctx.moveTo(feltPts[0].x, feltPts[0].y);
  for (let i = 1; i < 4; i++) ctx.lineTo(feltPts[i].x, feltPts[i].y);
  ctx.closePath();
  ctx.clip();

  const [c0, c1, c2] = SIM_CLOTH_PALETTES[clothColorId] ?? SIM_CLOTH_PALETTES['tournament-blue'];
  const centerPx = projectTable3D(pose, 0.5, 0.5, 0);
  const clothGrad = ctx.createRadialGradient(
    centerPx.x,
    centerPx.y - 12,
    25,
    centerPx.x,
    centerPx.y,
    w * 0.56
  );
  clothGrad.addColorStop(0, c0);
  clothGrad.addColorStop(0.65, c1);
  clothGrad.addColorStop(1, c2);
  ctx.fillStyle = clothGrad;
  ctx.fillRect(0, 0, w, h);

  // Subtle head string & foot spot
  const hsTop = projectTable3D(pose, 0.25, 0, 0);
  const hsBot = projectTable3D(pose, 0.25, 1, 0);
  ctx.beginPath();
  ctx.moveTo(hsTop.x, hsTop.y);
  ctx.lineTo(hsBot.x, hsBot.y);
  ctx.strokeStyle = 'rgba(255,255,255,0.16)';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  const footSpot = projectTable3D(pose, 0.75, 0.5, 0);
  if (footSpot.visible) {
    ctx.beginPath();
    ctx.arc(footSpot.x, footSpot.y, 2.5, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,0.28)';
    ctx.fill();
  }

  // 6 Pocket holes at corners & sides
  const pocketCoords: Array<[number, number, number]> = [
    [0, 0, 0.068],
    [0.5, 0, 0.062],
    [1, 0, 0.068],
    [0, 1, 0.068],
    [0.5, 1, 0.062],
    [1, 1, 0.068],
  ];
  for (const [pu, pv, pr] of pocketCoords) {
    const poly = projectTableCircle(pose, pu, pv, pr, 0, 20);
    if (poly.length > 2) {
      ctx.beginPath();
      ctx.moveTo(poly[0].x, poly[0].y);
      for (let i = 1; i < poly.length; i++) ctx.lineTo(poly[i].x, poly[i].y);
      ctx.closePath();
      ctx.fillStyle = '#090a0d';
      ctx.fill();
    }
  }

  // 4. Render 3D physical pool balls sorted back-to-front by camera depth!
  const sortedBalls = physicalBalls
    .map((b) => ({ ball: b, proj: projectBallAR(pose, b.u, b.v, 1.0) }))
    .filter((entry) => entry.proj.sphereCenter.visible)
    .sort((a, b) => b.proj.sphereCenter.zCam - a.proj.sphereCenter.zCam);

  for (const { ball, proj } of sortedBalls) {
    const meta = BALL_META[ball.ballType];
    const sc = proj.sphereCenter;
    const fc = proj.feltCenter;
    const r = Math.max(4, proj.radiusPx);

    // Grounded elliptical shadow on the cloth at Z = 0
    if (proj.feltRing.length > 3) {
      ctx.beginPath();
      ctx.moveTo(proj.feltRing[0].x + 2, proj.feltRing[0].y + 2.5);
      for (let i = 1; i < proj.feltRing.length; i++) {
        ctx.lineTo(proj.feltRing[i].x + 2, proj.feltRing[i].y + 2.5);
      }
      ctx.closePath();
      ctx.fillStyle = 'rgba(0,0,0,0.42)';
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.ellipse(fc.x + 2, fc.y + 2.5, r, r * 0.72, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(0,0,0,0.42)';
      ctx.fill();
    }

    // 3D Ball sphere at Z = +R!
    ctx.save();
    ctx.beginPath();
    ctx.arc(sc.x, sc.y, r, 0, Math.PI * 2);
    ctx.clip();

    if (meta.isCue) {
      ctx.fillStyle = '#f6f2e7';
      ctx.fillRect(sc.x - r, sc.y - r, r * 2, r * 2);
      // Red pro-cup measles dots
      ctx.fillStyle = '#cc2929';
      ctx.beginPath();
      ctx.arc(sc.x - r * 0.32, sc.y - r * 0.15, Math.max(1.2, r * 0.12), 0, Math.PI * 2);
      ctx.arc(sc.x + r * 0.35, sc.y + r * 0.22, Math.max(1.2, r * 0.12), 0, Math.PI * 2);
      ctx.fill();
    } else if (meta.isStripe) {
      ctx.fillStyle = '#f7f4ec';
      ctx.fillRect(sc.x - r, sc.y - r, r * 2, r * 2);
      ctx.fillStyle = meta.color;
      ctx.fillRect(sc.x - r, sc.y - r * 0.48, r * 2, r * 0.96);
    } else {
      ctx.fillStyle = meta.color;
      ctx.fillRect(sc.x - r, sc.y - r, r * 2, r * 2);
    }

    // White number disc on non-cue numbered pool balls
    if (!meta.isCue && !TABLE_SIZES[pose.tableSizeId].isSnooker) {
      ctx.beginPath();
      ctx.arc(sc.x, sc.y, r * 0.38, 0, Math.PI * 2);
      ctx.fillStyle = '#faf7ef';
      ctx.fill();
      if (r >= 9) {
        ctx.fillStyle = '#111111';
        ctx.font = `700 ${Math.max(7, Math.round(r * 0.56))}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(getBallLabel(ball.ballType), sc.x, sc.y + 0.5);
      }
    }

    // 3D spherical shading gradient + crisp overhead lamp highlight
    const shade = ctx.createRadialGradient(
      sc.x - r * 0.32,
      sc.y - r * 0.35,
      r * 0.08,
      sc.x,
      sc.y,
      r * 1.1
    );
    shade.addColorStop(0, 'rgba(255,255,255,0.45)');
    shade.addColorStop(0.35, 'rgba(255,255,255,0.04)');
    shade.addColorStop(0.75, 'rgba(0,0,0,0.12)');
    shade.addColorStop(1, 'rgba(0,0,0,0.46)');
    ctx.fillStyle = shade;
    ctx.fillRect(sc.x - r, sc.y - r, r * 2, r * 2);

    ctx.restore();
  }

  ctx.restore();
}
