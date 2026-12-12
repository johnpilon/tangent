import type { BallType, FeltPoint, PlacedBall, TablePoint, TableSizeId } from '@/types/tangent';
import {
  getBallRadiusPx,
  getFeltPxPerMeter,
  SNOOKER_SPOTS,
  SPOTS,
  TABLE_ARTWORK,
  TABLE_SIZES,
} from './table-spec';

/**
 * All placement maths runs in true physical meters on the bed (x along the long rail, y down the
 * short rail, origin at the top-left cushion nose). The table artwork is ~5% wider than 2:1, so
 * working in pixels would make balls that touch in the physics look overlapping (and get shoved
 * apart) while vertical gaps in a rack opened up. Public helpers keep their pixel signatures.
 */
interface MPt {
  x: number;
  y: number;
}

interface MetricFrame {
  W: number;
  H: number;
  sx: number;
  sy: number;
  /** Placement ball radius (m): the physical radius for pool, the drawn one for snooker */
  R: number;
}

/** Tiny tolerance for strict placement checks (m) */
const STRICT_TOL_M = 0.0001;
/** Physics leaves resting balls touching (or squeezed a hair): never shove those apart (m) */
const KEEP_TOL_M = 0.0009;
/** Air left between a ball and whatever it was pushed off (m) */
const SEPARATION_M = 0.00005;

function frameFor(tableSizeId: TableSizeId): MetricFrame {
  const spec = TABLE_SIZES[tableSizeId];
  const { sx, sy } = getFeltPxPerMeter(tableSizeId);
  return {
    W: spec.bedWidthM,
    H: spec.bedHeightM,
    sx,
    sy,
    R: getBallRadiusPx(tableSizeId) / sx,
  };
}

function pxToM(p: TablePoint, f: MetricFrame): MPt {
  return { x: (p.x - TABLE_ARTWORK.felt.left) / f.sx, y: (p.y - TABLE_ARTWORK.felt.top) / f.sy };
}

function mToPx(m: MPt, f: MetricFrame): TablePoint {
  return { x: TABLE_ARTWORK.felt.left + m.x * f.sx, y: TABLE_ARTWORK.felt.top + m.y * f.sy };
}

function feltToM(pt: FeltPoint, f: MetricFrame): MPt {
  return { x: pt.u * f.W, y: pt.v * f.H };
}

function mToFelt(m: MPt, f: MetricFrame): FeltPoint {
  return { u: Number((m.x / f.W).toFixed(5)), v: Number((m.y / f.H).toFixed(5)) };
}

function distM(a: MPt, b: MPt): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function clampM(p: MPt, f: MetricFrame): MPt {
  return {
    x: Math.max(f.R, Math.min(f.W - f.R, p.x)),
    y: Math.max(f.R, Math.min(f.H - f.R, p.y)),
  };
}

function isValidM(
  p: MPt,
  obstacles: readonly MPt[],
  f: MetricFrame,
  minDist: number,
  tol: number = STRICT_TOL_M
): boolean {
  if (
    p.x < f.R - tol ||
    p.x > f.W - f.R + tol ||
    p.y < f.R - tol ||
    p.y > f.H - f.R + tol
  ) {
    return false;
  }
  const need = minDist - tol;
  const needSq = need * need;
  for (let i = 0; i < obstacles.length; i++) {
    const dx = p.x - obstacles[i].x;
    const dy = p.y - obstacles[i].y;
    if (dx * dx + dy * dy < needSq) return false;
  }
  return true;
}

export function distancePx(a: TablePoint, b: TablePoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function clampToCushionsPx(point: TablePoint, tableSizeId: TableSizeId): TablePoint {
  const f = frameFor(tableSizeId);
  return mToPx(clampM(pxToM(point, f), f), f);
}

export function isValidTablePointPx(
  point: TablePoint,
  obstacles: readonly TablePoint[],
  tableSizeId: TableSizeId,
  minDistance?: number
): boolean {
  const f = frameFor(tableSizeId);
  const minDist = minDistance !== undefined ? minDistance / f.sx : f.R * 2;
  return isValidM(
    pxToM(point, f),
    obstacles.map((o) => pxToM(o, f)),
    f,
    minDist
  );
}

function circleCircleIntersections(a: MPt, b: MPt, r: number): MPt[] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const d = Math.hypot(dx, dy);
  if (d < 1e-9 || d > 2 * r) return [];

  const midX = (a.x + b.x) / 2;
  const midY = (a.y + b.y) / 2;
  const h = Math.sqrt(Math.max(0, r * r - (d * d) / 4));
  const ux = -dy / d;
  const uy = dx / d;

  if (h < 1e-9) return [{ x: midX, y: midY }];
  return [
    { x: midX + ux * h, y: midY + uy * h },
    { x: midX - ux * h, y: midY - uy * h },
  ];
}

function circleCushionIntersections(c: MPt, r: number, f: MetricFrame): MPt[] {
  const pts: MPt[] = [];
  for (const wallX of [f.R, f.W - f.R]) {
    const dx = wallX - c.x;
    const rem = r * r - dx * dx;
    if (rem >= 0) {
      const dy = Math.sqrt(rem);
      pts.push({ x: wallX, y: c.y + dy });
      if (dy > 1e-9) pts.push({ x: wallX, y: c.y - dy });
    }
  }
  for (const wallY of [f.R, f.H - f.R]) {
    const dy = wallY - c.y;
    const rem = r * r - dy * dy;
    if (rem >= 0) {
      const dx = Math.sqrt(rem);
      pts.push({ x: c.x + dx, y: wallY });
      if (dx > 1e-9) pts.push({ x: c.x - dx, y: wallY });
    }
  }
  return pts;
}

function collectTangentCandidates(
  target: MPt,
  prev: MPt,
  obstacles: readonly MPt[],
  contactRadius: number,
  f: MetricFrame
): MPt[] {
  const candidates: MPt[] = [];
  const nearbyRadius = f.R * 2 * 3.5;
  const nearby = obstacles.filter(
    (obs) => distM(obs, target) <= nearbyRadius || distM(obs, prev) <= nearbyRadius
  );
  const center: MPt = { x: f.W / 2, y: f.H / 2 };

  for (const obs of nearby) {
    let dx = target.x - obs.x;
    let dy = target.y - obs.y;
    let d = Math.hypot(dx, dy);
    if (d < 1e-7) {
      dx = prev.x - obs.x;
      dy = prev.y - obs.y;
      d = Math.hypot(dx, dy);
    }
    if (d < 1e-7) {
      dx = center.x - obs.x;
      dy = center.y - obs.y;
      d = Math.hypot(dx, dy) || 1;
    }
    candidates.push(
      clampM({ x: obs.x + (dx / d) * contactRadius, y: obs.y + (dy / d) * contactRadius }, f)
    );
    for (const pt of circleCushionIntersections(obs, contactRadius, f)) {
      candidates.push(clampM(pt, f));
    }
  }

  for (let i = 0; i < nearby.length; i++) {
    for (let j = i + 1; j < nearby.length; j++) {
      for (const pt of circleCircleIntersections(nearby[i], nearby[j], contactRadius)) {
        candidates.push(clampM(pt, f));
      }
    }
  }

  const blocking = nearby.filter((obs) => distM(obs, target) < contactRadius * 1.15);
  const sampleCount = 36;
  for (const obs of blocking) {
    for (let k = 0; k < sampleCount; k++) {
      const angle = (k / sampleCount) * Math.PI * 2;
      candidates.push(
        clampM(
          { x: obs.x + Math.cos(angle) * contactRadius, y: obs.y + Math.sin(angle) * contactRadius },
          f
        )
      );
    }
  }

  return candidates;
}

function resolveDraggedM(prev: MPt, rawTarget: MPt, obstacles: readonly MPt[], f: MetricFrame): MPt {
  const twoR = f.R * 2;
  const clampedTarget = clampM(rawTarget, f);
  const contactRadius = twoR + SEPARATION_M;

  if (isValidM(clampedTarget, obstacles, f, twoR)) return clampedTarget;

  // Phase 1: Iterative projection
  let candidate: MPt = { ...clampedTarget };
  for (let iter = 0; iter < 24; iter++) {
    let moved = false;
    for (let i = 0; i < obstacles.length; i++) {
      const obs = obstacles[i];
      let dx = candidate.x - obs.x;
      let dy = candidate.y - obs.y;
      let dist = Math.hypot(dx, dy);
      if (dist < contactRadius - 1e-9) {
        if (dist < 1e-7) {
          dx = prev.x - obs.x;
          dy = prev.y - obs.y;
          dist = Math.hypot(dx, dy);
          if (dist < 1e-7) {
            dx = f.W / 2 - obs.x;
            dy = f.H / 2 - obs.y;
            dist = Math.hypot(dx, dy) || 1;
          }
        }
        candidate = { x: obs.x + (dx / dist) * contactRadius, y: obs.y + (dy / dist) * contactRadius };
        moved = true;
      }
    }
    const clamped = clampM(candidate, f);
    if (clamped.x !== candidate.x || clamped.y !== candidate.y) {
      candidate = clamped;
      moved = true;
    }
    if (!moved) break;
  }

  const valid: MPt[] = [];
  if (isValidM(candidate, obstacles, f, twoR)) valid.push(candidate);

  // Phase 2: Exact geometric tangent candidates
  for (const pt of collectTangentCandidates(clampedTarget, prev, obstacles, contactRadius, f)) {
    if (isValidM(pt, obstacles, f, twoR)) valid.push(pt);
  }

  if (valid.length > 0) {
    let best = valid[0];
    let bestScore = Infinity;
    for (const pt of valid) {
      const score = distM(pt, clampedTarget) + distM(pt, prev) * 0.12;
      if (score < bestScore) {
        bestScore = score;
        best = pt;
      }
    }
    return best;
  }

  // Phase 3: Binary search along prev -> target
  const clampedPrev = clampM(prev, f);
  if (isValidM(clampedPrev, obstacles, f, twoR)) {
    let lo = 0;
    let hi = 1;
    let bestPt = clampedPrev;
    for (let step = 0; step < 12; step++) {
      const mid = (lo + hi) / 2;
      const probe = {
        x: clampedPrev.x + (clampedTarget.x - clampedPrev.x) * mid,
        y: clampedPrev.y + (clampedTarget.y - clampedPrev.y) * mid,
      };
      if (isValidM(probe, obstacles, f, twoR)) {
        bestPt = probe;
        lo = mid;
      } else {
        hi = mid;
      }
    }
    return bestPt;
  }

  return findNearestValidM(clampedTarget, obstacles, f, twoR) ?? clampedPrev;
}

/**
 * Rigid-body drag solver: guarantees zero overlap, flush cushion clamping,
 * and silky tangential sliding around stationary balls and clusters.
 */
export function resolveDraggedBallPx(
  prevPos: TablePoint,
  rawTargetPos: TablePoint,
  obstacles: readonly TablePoint[],
  tableSizeId: TableSizeId
): TablePoint {
  const f = frameFor(tableSizeId);
  const res = resolveDraggedM(
    pxToM(prevPos, f),
    pxToM(rawTargetPos, f),
    obstacles.map((o) => pxToM(o, f)),
    f
  );
  return mToPx(res, f);
}

function findNearestValidM(
  rawTarget: MPt,
  obstacles: readonly MPt[],
  f: MetricFrame,
  minDist: number,
  tol: number = STRICT_TOL_M
): MPt | null {
  const clampedTarget = clampM(rawTarget, f);
  if (isValidM(clampedTarget, obstacles, f, minDist, tol)) return clampedTarget;

  const contactRadius = minDist + SEPARATION_M;
  let bestTangent: MPt | null = null;
  let bestTangentDist = Infinity;
  for (const pt of collectTangentCandidates(clampedTarget, clampedTarget, obstacles, contactRadius, f)) {
    if (isValidM(pt, obstacles, f, minDist, tol)) {
      const d = distM(pt, clampedTarget);
      if (d < bestTangentDist) {
        bestTangentDist = d;
        bestTangent = pt;
      }
    }
  }
  if (bestTangent && bestTangentDist <= f.R * 2 * 1.5) return bestTangent;

  const maxSearchRadius = Math.hypot(f.W, f.H);
  const ringStep = f.R * 0.35;
  for (let radius = ringStep; radius <= maxSearchRadius; radius += ringStep) {
    const angularSteps = Math.max(24, Math.min(72, Math.ceil((2 * Math.PI * radius) / 0.0215)));
    let bestInRing: MPt | null = null;
    let bestDistInRing = Infinity;
    for (let i = 0; i < angularSteps; i++) {
      const angle = (i / angularSteps) * Math.PI * 2;
      const probe = {
        x: clampedTarget.x + Math.cos(angle) * radius,
        y: clampedTarget.y + Math.sin(angle) * radius,
      };
      if (isValidM(probe, obstacles, f, minDist, tol)) {
        const d = distM(probe, clampedTarget);
        if (d < bestDistInRing) {
          bestDistInRing = d;
          bestInRing = probe;
        }
      }
    }
    if (bestInRing) {
      if (bestTangent && bestTangentDist < bestDistInRing) return bestTangent;
      return bestInRing;
    }
  }
  return bestTangent;
}

export function findNearestValidPointPx(
  rawTargetPos: TablePoint,
  obstacles: readonly TablePoint[],
  tableSizeId: TableSizeId,
  minDistance?: number
): TablePoint | null {
  const f = frameFor(tableSizeId);
  const minDist = minDistance !== undefined ? minDistance / f.sx : f.R * 2;
  const res = findNearestValidM(
    pxToM(rawTargetPos, f),
    obstacles.map((o) => pxToM(o, f)),
    f,
    minDist
  );
  return res ? mToPx(res, f) : null;
}

export function resolveBallPlaceFelt(
  targetFelt: FeltPoint,
  existingBalls: readonly PlacedBall[],
  tableSizeId: TableSizeId,
  excludeBallId?: string
): FeltPoint | null {
  const f = frameFor(tableSizeId);
  const obstacles = existingBalls
    .filter((b) => b.id !== excludeBallId)
    .map((b) => feltToM(b, f));
  const resolved = findNearestValidM(feltToM(targetFelt, f), obstacles, f, f.R * 2);
  return resolved ? mToFelt(resolved, f) : null;
}

/**
 * Make a layout legal: every ball on the bed and no two balls overlapping. Balls that are already
 * legal in true scale (including balls the physics left frozen against a cushion or each other)
 * are kept exactly where they are; only genuinely overlapping or off-bed balls move.
 */
export function sanitizeAllBalls(
  balls: readonly PlacedBall[],
  tableSizeId: TableSizeId
): PlacedBall[] {
  if (balls.length === 0) return [];
  const f = frameFor(tableSizeId);
  const twoR = f.R * 2;
  const targetDist = twoR + SEPARATION_M;
  const orig: MPt[] = balls.map((b) => feltToM(b, f));
  const points: MPt[] = orig.map((p) => {
    const c = clampM(p, f);
    // Within a hair of the cushion counts as resting on it: leave it be
    return Math.abs(c.x - p.x) <= KEEP_TOL_M && Math.abs(c.y - p.y) <= KEEP_TOL_M ? p : c;
  });

  for (let iter = 0; iter < 40; iter++) {
    let anyOverlap = false;
    for (let i = 0; i < points.length; i++) {
      for (let j = i + 1; j < points.length; j++) {
        let dx = points[j].x - points[i].x;
        let dy = points[j].y - points[i].y;
        let dist = Math.hypot(dx, dy);
        if (dist < twoR - KEEP_TOL_M) {
          anyOverlap = true;
          if (dist < 1e-7) {
            const angle = ((i * 7 + j * 13) % 16) * ((Math.PI * 2) / 16);
            dx = Math.cos(angle);
            dy = Math.sin(angle);
            dist = 1;
          }
          const push = (targetDist - Math.min(dist, twoR)) / 2;
          const nx = dx / dist;
          const ny = dy / dist;
          points[i] = clampM({ x: points[i].x - nx * push, y: points[i].y - ny * push }, f);
          points[j] = clampM({ x: points[j].x + nx * push, y: points[j].y + ny * push }, f);
        }
      }
    }
    if (!anyOverlap) break;
  }

  const finalPoints: MPt[] = [];
  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (isValidM(pt, finalPoints, f, twoR, KEEP_TOL_M)) {
      finalPoints.push(pt);
    } else {
      finalPoints.push(findNearestValidM(pt, finalPoints, f, twoR) ?? clampM(pt, f));
    }
  }

  return balls.map((ball, idx) => {
    const p = finalPoints[idx];
    // Untouched balls keep their exact original coordinates (no rounding drift)
    if (p === orig[idx]) return { ...ball };
    const felt = mToFelt(p, f);
    return { ...ball, u: felt.u, v: felt.v };
  });
}

// ---------- Quick Rack Generators ----------

/** Rack gap between neighbours (m): a hair of air so the rack reads tight but never overlaps */
const RACK_GAP_M = 0.0001;

function buildRack(rows: BallType[][], tableSizeId: TableSizeId, prefix: string): PlacedBall[] {
  const f = frameFor(tableSizeId);
  const spacing = f.R * 2 + RACK_GAP_M;
  const colStep = spacing * (Math.sqrt(3) / 2);
  const foot = feltToM(SPOTS.footSpot, f);
  const now = Date.now();

  const balls: PlacedBall[] = [
    {
      id: `cue-${prefix}-${now}`,
      ballType: 'cue',
      u: SPOTS.headSpot.u,
      v: SPOTS.headSpot.v,
    },
  ];

  rows.forEach((row, colIdx) => {
    const x = foot.x + colIdx * colStep;
    const startY = foot.y - ((row.length - 1) * spacing) / 2;
    row.forEach((ballType, rowIdx) => {
      const felt = mToFelt({ x, y: startY + rowIdx * spacing }, f);
      balls.push({ id: `${ballType}-${prefix}-${now}`, ballType, u: felt.u, v: felt.v });
    });
  });

  return sanitizeAllBalls(balls, tableSizeId);
}

export function generateEightBallRack(tableSizeId: TableSizeId): PlacedBall[] {
  return buildRack(
    [
      ['1'],
      ['9', '2'],
      ['3', '8', '10'],
      ['11', '4', '12', '5'],
      ['6', '13', '14', '7', '15'],
    ],
    tableSizeId,
    '8ball'
  );
}

export function generateNineBallRack(tableSizeId: TableSizeId): PlacedBall[] {
  return buildRack(
    [['1'], ['2', '3'], ['4', '9', '5'], ['6', '7'], ['8']],
    tableSizeId,
    '9ball'
  );
}

export function generateTenBallRack(tableSizeId: TableSizeId): PlacedBall[] {
  return buildRack(
    [['1'], ['2', '3'], ['4', '10', '5'], ['6', '7', '8', '9']],
    tableSizeId,
    '10ball'
  );
}

/**
 * Regulation 15-red + 6-color Snooker setup:
 * Yellow, Brown, Green on Baulk line; Blue center; Pink ahead of 15-red pyramid; Black behind.
 */
export function generateSnookerRack(): PlacedBall[] {
  const size: TableSizeId = '12ft-snooker';
  const f = frameFor(size);
  const spacing = f.R * 2 + RACK_GAP_M;
  const colStep = spacing * (Math.sqrt(3) / 2);
  const now = Date.now();

  const balls: PlacedBall[] = [
    // Cue ball inside the Baulk D
    { id: `cue-snk-${now}`, ballType: 'cue', u: SNOOKER_SPOTS.baulkU - 0.055, v: 0.43 },
    { id: `yellow-snk-${now}`, ballType: 'yellow', u: SNOOKER_SPOTS.yellow.u, v: SNOOKER_SPOTS.yellow.v },
    { id: `brown-snk-${now}`, ballType: 'brown', u: SNOOKER_SPOTS.brown.u, v: SNOOKER_SPOTS.brown.v },
    { id: `green-snk-${now}`, ballType: 'green', u: SNOOKER_SPOTS.green.u, v: SNOOKER_SPOTS.green.v },
    { id: `blue-snk-${now}`, ballType: 'blue', u: SNOOKER_SPOTS.blue.u, v: SNOOKER_SPOTS.blue.v },
    { id: `pink-snk-${now}`, ballType: 'pink', u: SNOOKER_SPOTS.pink.u, v: SNOOKER_SPOTS.pink.v },
    { id: `black-snk-${now}`, ballType: 'black', u: SNOOKER_SPOTS.black.u, v: SNOOKER_SPOTS.black.v },
  ];

  // 15 reds tight triangle immediately behind the pink spot
  const pink = feltToM(SNOOKER_SPOTS.pink, f);
  const apexX = pink.x + f.R * 2 + 0.004;
  let redIdx = 0;
  for (let col = 0; col < 5; col++) {
    const count = col + 1;
    const x = apexX + col * colStep;
    const startY = pink.y - ((count - 1) * spacing) / 2;
    for (let row = 0; row < count; row++) {
      const felt = mToFelt({ x, y: startY + row * spacing }, f);
      redIdx++;
      balls.push({ id: `red-${redIdx}-snk-${now}`, ballType: 'red', u: felt.u, v: felt.v });
    }
  }

  return sanitizeAllBalls(balls, size);
}

/**
 * Scatter the given balls at random legal spots on the table (cue ball included):
 * nothing overlapping, a little air between balls.
 */
export function scatterBalls(tableSizeId: TableSizeId, ballTypes: readonly BallType[]): PlacedBall[] {
  const f = frameFor(tableSizeId);
  const now = Date.now();
  const placed: MPt[] = [];
  const balls: PlacedBall[] = [];
  const minSpacing = f.R * 2 * 1.4;
  const w = f.W - f.R * 2;
  const h = f.H - f.R * 2;

  for (let i = 0; i < ballTypes.length; i++) {
    let chosen: MPt | null = null;
    for (let attempt = 0; attempt < 100; attempt++) {
      const probe = { x: f.R + Math.random() * w, y: f.R + Math.random() * h };
      if (isValidM(probe, placed, f, minSpacing)) {
        chosen = probe;
        break;
      }
    }
    if (!chosen) {
      chosen = findNearestValidM(
        { x: f.R + Math.random() * w, y: f.R + Math.random() * h },
        placed,
        f,
        f.R * 2
      );
    }
    if (chosen) {
      placed.push(chosen);
      const felt = mToFelt(chosen, f);
      balls.push({ id: `${ballTypes[i]}-rnd-${now}-${i}`, ballType: ballTypes[i], u: felt.u, v: felt.v });
    }
  }

  return balls;
}

/** A fresh random practice layout: the cue ball plus `count - 1` object balls picked at random */
export function generateRandomLayout(tableSizeId: TableSizeId, count: number = 8, highestBall = 15): PlacedBall[] {
  const pick = <T,>(list: readonly T[], k: number): T[] => {
    const pool = [...list];
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    return pool.slice(0, Math.max(0, k));
  };
  if (tableSizeId === '12ft-snooker') {
    const colours: BallType[] = ['yellow', 'green', 'brown', 'blue', 'pink', 'black'];
    const nColours = Math.min(colours.length, Math.max(1, Math.floor((count - 1) / 2)));
    const reds: BallType[] = Array.from({ length: Math.max(0, count - 1 - nColours) }, () => 'red');
    return scatterBalls(tableSizeId, ['cue', ...reds, ...pick(colours, nColours)]);
  }
  const objects: BallType[] = [
    '1', '2', '3', '4', '5', '6', '7', '8',
    '9', '10', '11', '12', '13', '14', '15',
  ];
  return scatterBalls(tableSizeId, ['cue', ...pick(objects.slice(0, highestBall), count - 1)]);
}
