import type {
  Annotation,
  FeltPoint,
  PlacedBall,
  ShotCueMode,
  TablePoint,
  TableSizeId,
} from '@/types/tangent';
import {
  feltToTablePx,
  getBallRadiusPx,
  TABLE_ARTWORK,
  TABLE_SIZES,
  tablePxToFelt,
} from './table-spec';

export interface GhostBallGeometry {
  objectPx: TablePoint;
  targetPx: TablePoint;
  ghostPx: TablePoint;
  contactPx: TablePoint;
  cuePx?: TablePoint;
  /** Natural 90-degree tangent line departure endpoints */
  tangentA: TablePoint;
  tangentB: TablePoint;
  /** Cut angle in degrees (0 = dead straight, 90 = impossible thin cut), if cue ball is known */
  cutAngleDeg: number | null;
  /** Whether the cut exceeds 85 deg (physically unmakeable) */
  isBackCut: boolean;
}

export function computeGhostBallGeometry(
  objectPos: FeltPoint,
  targetPos: FeltPoint,
  tableSizeId: TableSizeId,
  cuePos?: FeltPoint
): GhostBallGeometry {
  // Work in true physical meters: the artwork felt is ~2.1:1 rather than 2:1, so pixel maths
  // would skew the ghost ball off the real contact line (badly on thin cuts).
  const spec = TABLE_SIZES[tableSizeId];
  const W = spec.bedWidthM;
  const H = spec.bedHeightM;
  const R = spec.ballDiameterM / 2;
  const toPx = (xM: number, yM: number): TablePoint => feltToTablePx({ u: xM / W, v: yM / H });

  const ox = objectPos.u * W;
  const oy = objectPos.v * H;
  const vx = targetPos.u * W - ox;
  const vy = targetPos.v * H - oy;
  const len = Math.hypot(vx, vy) || 1;
  const ux = vx / len; // unit vector from object ball toward pocket (meters)
  const uy = vy / len;

  const gx = ox - ux * R * 2;
  const gy = oy - uy * R * 2;
  const objectPx = feltToTablePx(objectPos);
  const targetPx = feltToTablePx(targetPos);
  const ghostPx = toPx(gx, gy);
  const contactPx = toPx(ox - ux * R, oy - uy * R);

  // Perpendicular unit vector (90 degrees to object-ball travel line)
  const px = -uy;
  const py = ux;
  const tangentLen = R * 8.5;

  let cuePx: TablePoint | undefined;
  let cutAngleDeg: number | null = null;
  let isBackCut = false;
  let tangentA = toPx(gx - px * tangentLen * 0.45, gy - py * tangentLen * 0.45);
  let tangentB = toPx(gx + px * tangentLen * 0.85, gy + py * tangentLen * 0.85);

  if (cuePos) {
    cuePx = feltToTablePx(cuePos);
    const cx = gx - cuePos.u * W;
    const cy = gy - cuePos.v * H;
    const clen = Math.hypot(cx, cy) || 1;
    const cux = cx / clen;
    const cuy = cy / clen;

    const dot = Math.max(-1, Math.min(1, cux * ux + cuy * uy));
    const angle = (Math.acos(dot) * 180) / Math.PI;
    cutAngleDeg = Math.round(angle);
    isBackCut = angle > 85;

    // Orient tangent line toward the natural side the cue ball deflects to
    const sideDot = cux * px + cuy * py;
    const sign = sideDot >= 0 ? 1 : -1;
    tangentA = { ...ghostPx };
    tangentB = toPx(gx + px * sign * tangentLen, gy + py * sign * tangentLen);
  }

  return {
    objectPx,
    targetPx,
    ghostPx,
    contactPx,
    cuePx,
    tangentA,
    tangentB,
    cutAngleDeg,
    isBackCut,
  };
}

/** Ghost-ball aim point in normalized felt coords (true-scale), handy for aiming simulateShot */
export function computeGhostBallFelt(
  objectPos: FeltPoint,
  targetPos: FeltPoint,
  tableSizeId: TableSizeId
): FeltPoint {
  const g = computeGhostBallGeometry(objectPos, targetPos, tableSizeId);
  return tablePxToFelt(g.ghostPx);
}

export interface SnapResult {
  point: FeltPoint;
  snappedTo: 'ball' | 'pocket' | 'none';
  ball?: PlacedBall;
  pocketId?: string;
}

/**
 * Snap a raw table pixel point to a nearby ball center or pocket aim point
 * so mobile finger drawing produces crisp, studio-quality shot diagrams.
 */
export function snapTablePoint(
  rawPx: TablePoint,
  balls: readonly PlacedBall[],
  tableSizeId: TableSizeId,
  options?: { snapBalls?: boolean; snapPockets?: boolean; excludeBallId?: string }
): SnapResult {
  const snapBalls = options?.snapBalls ?? true;
  const snapPockets = options?.snapPockets ?? true;
  const ballR = getBallRadiusPx(tableSizeId);
  const ballSnapDist = ballR * 1.9;
  const pocketSnapDist = 52;

  if (snapBalls) {
    let closestBall: PlacedBall | null = null;
    let closestDist = ballSnapDist;
    for (const ball of balls) {
      if (ball.id === options?.excludeBallId) continue;
      const bpx = feltToTablePx({ u: ball.u, v: ball.v });
      const d = Math.hypot(rawPx.x - bpx.x, rawPx.y - bpx.y);
      if (d < closestDist) {
        closestDist = d;
        closestBall = ball;
      }
    }
    if (closestBall) {
      return {
        point: { u: closestBall.u, v: closestBall.v },
        snappedTo: 'ball',
        ball: closestBall,
      };
    }
  }

  if (snapPockets) {
    let closestPocket: (typeof TABLE_ARTWORK.pockets)[number] | null = null;
    let closestDist = pocketSnapDist;
    for (const pocket of TABLE_ARTWORK.pockets) {
      const d = Math.hypot(rawPx.x - pocket.x, rawPx.y - pocket.y);
      if (d < closestDist) {
        closestDist = d;
        closestPocket = pocket;
      }
    }
    if (closestPocket) {
      return {
        point: { ...closestPocket.aimFelt },
        snappedTo: 'pocket',
        pocketId: closestPocket.id,
      };
    }
  }

  // Clamp slightly outside cushions so pocket-bound lines still feel natural
  const clampedPx: TablePoint = {
    x: Math.max(TABLE_ARTWORK.felt.left - 24, Math.min(TABLE_ARTWORK.felt.right + 24, rawPx.x)),
    y: Math.max(TABLE_ARTWORK.felt.top - 24, Math.min(TABLE_ARTWORK.felt.bottom + 24, rawPx.y)),
  };

  return {
    point: tablePxToFelt(clampedPx),
    snappedTo: 'none',
  };
}

/** Build a smooth quadratic-interpolated SVG path string for freehand strokes */
export function pointsToSmoothSvgPath(points: readonly TablePoint[]): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  if (points.length === 2) {
    return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)} L ${points[1].x.toFixed(1)} ${points[1].y.toFixed(1)}`;
  }

  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 1; i < points.length - 1; i++) {
    const midX = (points[i].x + points[i + 1].x) / 2;
    const midY = (points[i].y + points[i + 1].y) / 2;
    d += ` Q ${points[i].x.toFixed(1)} ${points[i].y.toFixed(1)} ${midX.toFixed(1)} ${midY.toFixed(1)}`;
  }
  const last = points[points.length - 1];
  d += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
  return d;
}

/** Distance from a point to a line segment in pixel space */
export function pointToSegmentDistPx(p: TablePoint, a: TablePoint, b: TablePoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Hit-test annotations in reverse render order so top-most shape is picked first */
export function hitTestAnnotation(
  px: TablePoint,
  annotations: readonly Annotation[],
  tableSizeId: TableSizeId,
  tolerancePx: number = 34
): Annotation | null {
  for (let i = annotations.length - 1; i >= 0; i--) {
    const ann = annotations[i];
    if (ann.locked) continue;

    switch (ann.type) {
      case 'line': {
        const pts = ann.points.map(feltToTablePx);
        for (let k = 0; k < pts.length - 1; k++) {
          if (pointToSegmentDistPx(px, pts[k], pts[k + 1]) <= tolerancePx) return ann;
        }
        break;
      }
      case 'curve': {
        const s = feltToTablePx(ann.start);
        const c = feltToTablePx(ann.control);
        const e = feltToTablePx(ann.end);
        // Also hit-test near the bend handle itself for effortless erasing/selection
        if (Math.hypot(px.x - c.x, px.y - c.y) <= tolerancePx * 1.1) return ann;
        let prev = s;
        for (let step = 1; step <= 24; step++) {
          const t = step / 24;
          const mt = 1 - t;
          const curr = {
            x: mt * mt * s.x + 2 * mt * t * c.x + t * t * e.x,
            y: mt * mt * s.y + 2 * mt * t * c.y + t * t * e.y,
          };
          if (pointToSegmentDistPx(px, prev, curr) <= tolerancePx) return ann;
          prev = curr;
        }
        break;
      }
      case 'zone': {
        const center = feltToTablePx(ann.center);
        const rx = Math.max(16, ann.rx * TABLE_ARTWORK.felt.width);
        const ry = Math.max(16, ann.ry * TABLE_ARTWORK.felt.height);
        const norm = ((px.x - center.x) / (rx + 12)) ** 2 + ((px.y - center.y) / (ry + 12)) ** 2;
        if (norm <= 1) return ann;
        break;
      }
      case 'ghost': {
        const g = computeGhostBallGeometry(ann.objectPos, ann.targetPos, tableSizeId, ann.cuePos);
        const r = getBallRadiusPx(tableSizeId);
        if (Math.hypot(px.x - g.ghostPx.x, px.y - g.ghostPx.y) <= r * 1.6) return ann;
        if (pointToSegmentDistPx(px, g.objectPx, g.targetPx) <= tolerancePx) return ann;
        if (ann.showTangent && pointToSegmentDistPx(px, g.tangentA, g.tangentB) <= tolerancePx) {
          return ann;
        }
        break;
      }
      case 'freehand': {
        const pts = ann.points.map(feltToTablePx);
        for (let k = 0; k < pts.length - 1; k++) {
          if (pointToSegmentDistPx(px, pts[k], pts[k + 1]) <= tolerancePx) return ann;
        }
        break;
      }
      case 'text': {
        const pos = feltToTablePx(ann.position);
        if (Math.abs(px.x - pos.x) <= Math.max(46, ann.text.length * 7 + 20) && Math.abs(px.y - pos.y) <= 24) {
          return ann;
        }
        break;
      }
    }
  }
  return null;
}

export function getStrokeDashArray(style: 'solid' | 'dashed' | 'dotted', width: number): string | undefined {
  if (style === 'solid') return undefined;
  if (style === 'dashed') return `${width * 3.2} ${width * 2.2}`;
  return `${width * 0.9} ${width * 2.1}`;
}

export function describeCueTip(tipX: number, tipY: number): string {
  const parts: string[] = [];
  if (tipY > 0.22) parts.push(tipY > 0.5 ? 'High Follow' : 'Top');
  else if (tipY < -0.22) parts.push(tipY < -0.5 ? 'Low Draw' : 'Bottom');

  if (tipX < -0.22) parts.push(tipX < -0.5 ? 'Heavy Left' : 'Left English');
  else if (tipX > 0.22) parts.push(tipX > 0.5 ? 'Heavy Right' : 'Right English');

  return parts.length === 0 ? 'Center / Stun' : parts.join(' + ');
}

export const SPEED_LABELS: Record<1 | 2 | 3 | 4 | 5, string> = {
  1: 'Touch',
  2: 'Soft',
  3: 'Medium',
  4: 'Firm',
  5: 'Break',
};

const SPEED_COLOR_STOPS: ReadonlyArray<[number, number, number]> = [
  [56, 189, 248],  // 1: Cyan (Touch)
  [52, 211, 153],  // 2: Emerald (Soft)
  [251, 191, 36],  // 3: Gold (Medium)
  [249, 115, 22],  // 4: Orange (Firm)
  [244, 63, 94],   // 5: Crimson (Break)
];

/** Smooth color representation across continuous shot speed [1.0 .. 5.0] */
export function getSpeedColor(speedFine: number): string {
  const s = Math.max(1, Math.min(5, speedFine)) - 1;
  const lo = Math.floor(s);
  const hi = Math.min(4, Math.ceil(s));
  const f = s - lo;
  const c0 = SPEED_COLOR_STOPS[lo];
  const c1 = SPEED_COLOR_STOPS[hi];
  const r = Math.round(c0[0] + (c1[0] - c0[0]) * f);
  const g = Math.round(c0[1] + (c1[1] - c0[1]) * f);
  const b = Math.round(c0[2] + (c1[2] - c0[2]) * f);
  return `rgb(${r}, ${g}, ${b})`;
}

export function describeSpeedFine(speedFine: number): string {
  const clamped = Math.max(1, Math.min(5, speedFine));
  const rounded = Math.round(clamped) as 1 | 2 | 3 | 4 | 5;
  const diff = clamped - rounded;
  const base = SPEED_LABELS[rounded];
  if (Math.abs(diff) < 0.12) return base;
  return diff > 0 ? `${base}+` : `${base}-`;
}

export function describeCueElevation(deg: number = 5, shotMode?: ShotCueMode): string {
  const d = Math.round(deg);
  if (shotMode === 'jump') return d >= 15 ? `${d}° Jump` : `${d}° Jump (raise cue)`;
  if (shotMode === 'masse') {
    if (d <= 28) return `${d}° Light Swerve`;
    if (d <= 52) return `${d}° Semi-Massé`;
    return `${d}° Heavy Massé`;
  }
  if (deg <= 10) return `${d}° Level`;
  if (deg <= 28) return `${d}° Light Swerve`;
  if (deg <= 52) return `${d}° Semi-Massé`;
  return `${d}° Heavy Massé`;
}
