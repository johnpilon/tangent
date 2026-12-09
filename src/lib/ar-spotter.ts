import type { BallType, ClothColorId, FeltPoint, PlacedBall, TableSizeId } from '@/types/tangent';
import { BALL_META, getBallLabel, TABLE_SIZES } from './table-spec';
import {
  projectBallAR,
  projectTable3D,
  projectTableCircle,
  projectWorldPointWithMat4,
  tableToWebXrWorld,
  unprojectPixelToHeight,
  unprojectWebXrPixelToPlane,
  webXrWorldToTable,
  type ProjectedBallAR,
  type TableCameraPose,
  type WebXrTableFrame,
} from './ar-pose';
import {
  detectBallsFromWarpedPixels,
  detectClothColorPreset,
  WARP_HEIGHT,
  WARP_WIDTH,
  warpPixelsPerspective,
  type ImagePoint,
  type QuadCorners,
} from './table-scanner';

export type ArToleranceId = 'league' | 'tight' | 'pro';

export interface ArTolerancePreset {
  id: ArToleranceId;
  label: string;
  shortLabel: string;
  /** Maximum allowed center-to-center placement error in millimeters */
  maxErrorMm: number;
  description: string;
}

export const AR_TOLERANCES: Record<ArToleranceId, ArTolerancePreset> = {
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

export type BallSpotStatus = 'missing' | 'close' | 'locked' | 'occluded';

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
    const roiRadius = Math.round(Math.max(20, Math.min(Math.min(w, h) * 0.36, rPx * 2.75)));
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
    const inRange = errorMm <= effectiveTol;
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
      status: nowLocked ? 'locked' : 'close',
      justLocked,
      detectedFelt,
      detectedPx: { x: best.cx, y: best.cy },
      errorMm: Number(errorMm.toFixed(1)),
      errorInches: Number(errorInches.toFixed(2)),
      errorBallWidths: Number(errorBallWidths.toFixed(2)),
      nudgeDxPx,
      nudgeDyPx,
      nudgeText,
      colorWarning: checkObviousColorMismatch(
        target.ballType,
        best.whiteRatio,
        best.darkRatio,
        best.satRatio
      ),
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
 * Capture a 1-tap live AR Snapshot of the physical table + all balls currently on it,
 * flattening via homography, detecting every ball & cloth color, and producing a warped
 * photo URL ready for Tangent's cinematic Real -> Virtual crossfade!
 */
export function snapshotTableFromCameraPixels(
  srcPixels: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  corners: QuadCorners,
  tableSizeId: TableSizeId
): {
  balls: PlacedBall[];
  warpedPhotoUrl: string;
  detectedClothColor: ClothColorId;
} | null {
  const warped = warpPixelsPerspective(
    srcPixels,
    srcW,
    srcH,
    corners,
    WARP_WIDTH,
    WARP_HEIGHT
  );
  if (!warped) return null;

  const detected = detectBallsFromWarpedPixels(
    warped,
    WARP_WIDTH,
    WARP_HEIGHT,
    tableSizeId,
    0.52
  );
  const detectedClothColor = detectClothColorPreset(warped, WARP_WIDTH, WARP_HEIGHT);

  const balls: PlacedBall[] = detected.map((d, idx) => ({
    id: `ar-snap-${Date.now()}-${idx}`,
    ballType: d.ballType,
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

  return { balls, warpedPhotoUrl, detectedClothColor };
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
