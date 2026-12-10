import type { BallType, FeltPoint, PlacedBall, TablePoint, TableSizeId } from '@/types/tangent';
import {
  feltToTablePx,
  getPlayableBoundsPx,
  SNOOKER_SPOTS,
  SPOTS,
  TABLE_ARTWORK,
  tablePxToFelt,
} from './table-spec';

const EPSILON = 1e-3;
const SEPARATION_EPS = 0.08;

export function distancePx(a: TablePoint, b: TablePoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function clampToCushionsPx(point: TablePoint, tableSizeId: TableSizeId): TablePoint {
  const bounds = getPlayableBoundsPx(tableSizeId);
  return {
    x: Math.max(bounds.left, Math.min(bounds.right, point.x)),
    y: Math.max(bounds.top, Math.min(bounds.bottom, point.y)),
  };
}

export function isValidTablePointPx(
  point: TablePoint,
  obstacles: readonly TablePoint[],
  tableSizeId: TableSizeId,
  minDistance?: number
): boolean {
  const bounds = getPlayableBoundsPx(tableSizeId);
  const reqDist = minDistance ?? bounds.ballDiameter;

  if (
    point.x < bounds.left - EPSILON ||
    point.x > bounds.right + EPSILON ||
    point.y < bounds.top - EPSILON ||
    point.y > bounds.bottom + EPSILON
  ) {
    return false;
  }

  const minSq = (reqDist - EPSILON) * (reqDist - EPSILON);
  for (let i = 0; i < obstacles.length; i++) {
    const dx = point.x - obstacles[i].x;
    const dy = point.y - obstacles[i].y;
    if (dx * dx + dy * dy < minSq) {
      return false;
    }
  }
  return true;
}

function circleCircleIntersections(a: TablePoint, b: TablePoint, r: number): TablePoint[] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const d = Math.hypot(dx, dy);
  if (d < 1e-6 || d > 2 * r) return [];

  const midX = (a.x + b.x) / 2;
  const midY = (a.y + b.y) / 2;
  const h = Math.sqrt(Math.max(0, r * r - (d * d) / 4));
  const ux = -dy / d;
  const uy = dx / d;

  if (h < 1e-6) return [{ x: midX, y: midY }];
  return [
    { x: midX + ux * h, y: midY + uy * h },
    { x: midX - ux * h, y: midY - uy * h },
  ];
}

function circleCushionIntersections(
  c: TablePoint,
  r: number,
  tableSizeId: TableSizeId
): TablePoint[] {
  const bounds = getPlayableBoundsPx(tableSizeId);
  const pts: TablePoint[] = [];

  for (const wallX of [bounds.left, bounds.right]) {
    const dx = wallX - c.x;
    const rem = r * r - dx * dx;
    if (rem >= 0) {
      const dy = Math.sqrt(rem);
      pts.push({ x: wallX, y: c.y + dy });
      if (dy > 1e-6) pts.push({ x: wallX, y: c.y - dy });
    }
  }

  for (const wallY of [bounds.top, bounds.bottom]) {
    const dy = wallY - c.y;
    const rem = r * r - dy * dy;
    if (rem >= 0) {
      const dx = Math.sqrt(rem);
      pts.push({ x: c.x + dx, y: wallY });
      if (dx > 1e-6) pts.push({ x: c.x - dx, y: wallY });
    }
  }

  return pts;
}

function collectTangentCandidates(
  target: TablePoint,
  prev: TablePoint,
  obstacles: readonly TablePoint[],
  contactRadius: number,
  tableSizeId: TableSizeId
): TablePoint[] {
  const bounds = getPlayableBoundsPx(tableSizeId);
  const candidates: TablePoint[] = [];
  const nearbyRadius = bounds.ballDiameter * 3.5;

  const nearby = obstacles.filter(
    (obs) => distancePx(obs, target) <= nearbyRadius || distancePx(obs, prev) <= nearbyRadius
  );

  const centerX = TABLE_ARTWORK.width / 2;
  const centerY = TABLE_ARTWORK.height / 2;

  for (const obs of nearby) {
    let dx = target.x - obs.x;
    let dy = target.y - obs.y;
    let d = Math.hypot(dx, dy);
    if (d < 1e-4) {
      dx = prev.x - obs.x;
      dy = prev.y - obs.y;
      d = Math.hypot(dx, dy);
    }
    if (d < 1e-4) {
      dx = centerX - obs.x;
      dy = centerY - obs.y;
      d = Math.hypot(dx, dy) || 1;
    }

    candidates.push(
      clampToCushionsPx(
        { x: obs.x + (dx / d) * contactRadius, y: obs.y + (dy / d) * contactRadius },
        tableSizeId
      )
    );

    for (const pt of circleCushionIntersections(obs, contactRadius, tableSizeId)) {
      candidates.push(clampToCushionsPx(pt, tableSizeId));
    }
  }

  for (let i = 0; i < nearby.length; i++) {
    for (let j = i + 1; j < nearby.length; j++) {
      for (const pt of circleCircleIntersections(nearby[i], nearby[j], contactRadius)) {
        candidates.push(clampToCushionsPx(pt, tableSizeId));
      }
    }
  }

  const blocking = nearby.filter((obs) => distancePx(obs, target) < contactRadius * 1.15);
  const sampleCount = 36;
  for (const obs of blocking) {
    for (let k = 0; k < sampleCount; k++) {
      const angle = (k / sampleCount) * Math.PI * 2;
      candidates.push(
        clampToCushionsPx(
          { x: obs.x + Math.cos(angle) * contactRadius, y: obs.y + Math.sin(angle) * contactRadius },
          tableSizeId
        )
      );
    }
  }

  return candidates;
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
  const bounds = getPlayableBoundsPx(tableSizeId);
  const clampedTarget = clampToCushionsPx(rawTargetPos, tableSizeId);
  const contactRadius = bounds.ballDiameter + SEPARATION_EPS;

  if (isValidTablePointPx(clampedTarget, obstacles, tableSizeId)) {
    return clampedTarget;
  }

  // Phase 1: Iterative projection
  let candidate: TablePoint = { ...clampedTarget };
  for (let iter = 0; iter < 24; iter++) {
    let moved = false;
    for (let i = 0; i < obstacles.length; i++) {
      const obs = obstacles[i];
      let dx = candidate.x - obs.x;
      let dy = candidate.y - obs.y;
      let dist = Math.hypot(dx, dy);

      if (dist < contactRadius) {
        if (dist < 1e-4) {
          dx = prevPos.x - obs.x;
          dy = prevPos.y - obs.y;
          dist = Math.hypot(dx, dy);
          if (dist < 1e-4) {
            dx = TABLE_ARTWORK.width / 2 - obs.x;
            dy = TABLE_ARTWORK.height / 2 - obs.y;
            dist = Math.hypot(dx, dy) || 1;
          }
        }
        candidate = {
          x: obs.x + (dx / dist) * contactRadius,
          y: obs.y + (dy / dist) * contactRadius,
        };
        moved = true;
      }
    }

    const clamped = clampToCushionsPx(candidate, tableSizeId);
    if (clamped.x !== candidate.x || clamped.y !== candidate.y) {
      candidate = clamped;
      moved = true;
    }
    if (!moved) break;
  }

  const validCandidates: TablePoint[] = [];
  if (isValidTablePointPx(candidate, obstacles, tableSizeId)) {
    validCandidates.push(candidate);
  }

  // Phase 2: Exact geometric tangent candidates
  const tangents = collectTangentCandidates(
    clampedTarget,
    prevPos,
    obstacles,
    contactRadius,
    tableSizeId
  );
  for (const pt of tangents) {
    if (isValidTablePointPx(pt, obstacles, tableSizeId)) {
      validCandidates.push(pt);
    }
  }

  if (validCandidates.length > 0) {
    let best = validCandidates[0];
    let bestScore = Infinity;
    for (const pt of validCandidates) {
      const score = distancePx(pt, clampedTarget) + distancePx(pt, prevPos) * 0.12;
      if (score < bestScore) {
        bestScore = score;
        best = pt;
      }
    }
    return best;
  }

  // Phase 3: Binary search along prev -> target
  const clampedPrev = clampToCushionsPx(prevPos, tableSizeId);
  if (isValidTablePointPx(clampedPrev, obstacles, tableSizeId)) {
    let lo = 0;
    let hi = 1;
    let bestPt = clampedPrev;
    for (let step = 0; step < 12; step++) {
      const mid = (lo + hi) / 2;
      const probe = {
        x: clampedPrev.x + (clampedTarget.x - clampedPrev.x) * mid,
        y: clampedPrev.y + (clampedTarget.y - clampedPrev.y) * mid,
      };
      if (isValidTablePointPx(probe, obstacles, tableSizeId)) {
        bestPt = probe;
        lo = mid;
      } else {
        hi = mid;
      }
    }
    return bestPt;
  }

  return findNearestValidPointPx(clampedTarget, obstacles, tableSizeId) ?? clampedPrev;
}

export function findNearestValidPointPx(
  rawTargetPos: TablePoint,
  obstacles: readonly TablePoint[],
  tableSizeId: TableSizeId,
  minDistance?: number
): TablePoint | null {
  const bounds = getPlayableBoundsPx(tableSizeId);
  const reqDist = minDistance ?? bounds.ballDiameter;
  const clampedTarget = clampToCushionsPx(rawTargetPos, tableSizeId);

  if (isValidTablePointPx(clampedTarget, obstacles, tableSizeId, reqDist)) {
    return clampedTarget;
  }

  const contactRadius = reqDist + SEPARATION_EPS;
  const tangents = collectTangentCandidates(
    clampedTarget,
    clampedTarget,
    obstacles,
    contactRadius,
    tableSizeId
  );
  let bestTangent: TablePoint | null = null;
  let bestTangentDist = Infinity;

  for (const pt of tangents) {
    if (isValidTablePointPx(pt, obstacles, tableSizeId, reqDist)) {
      const d = distancePx(pt, clampedTarget);
      if (d < bestTangentDist) {
        bestTangentDist = d;
        bestTangent = pt;
      }
    }
  }
  if (bestTangent && bestTangentDist <= bounds.ballDiameter * 1.5) {
    return bestTangent;
  }

  const maxSearchRadius = Math.hypot(bounds.right - bounds.left, bounds.bottom - bounds.top);
  const ringStep = Math.max(4, bounds.ballRadius * 0.35);

  for (let radius = ringStep; radius <= maxSearchRadius; radius += ringStep) {
    const angularSteps = Math.max(24, Math.min(72, Math.ceil((2 * Math.PI * radius) / 14)));
    let bestInRing: TablePoint | null = null;
    let bestDistInRing = Infinity;

    for (let i = 0; i < angularSteps; i++) {
      const angle = (i / angularSteps) * Math.PI * 2;
      const probe = {
        x: clampedTarget.x + Math.cos(angle) * radius,
        y: clampedTarget.y + Math.sin(angle) * radius,
      };
      if (isValidTablePointPx(probe, obstacles, tableSizeId, reqDist)) {
        const d = distancePx(probe, clampedTarget);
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

export function resolveBallPlaceFelt(
  targetFelt: FeltPoint,
  existingBalls: readonly PlacedBall[],
  tableSizeId: TableSizeId,
  excludeBallId?: string
): FeltPoint | null {
  const obstacles = existingBalls
    .filter((b) => b.id !== excludeBallId)
    .map((b) => feltToTablePx({ u: b.u, v: b.v }));
  const resolved = findNearestValidPointPx(feltToTablePx(targetFelt), obstacles, tableSizeId);
  return resolved ? tablePxToFelt(resolved) : null;
}

export function sanitizeAllBalls(
  balls: readonly PlacedBall[],
  tableSizeId: TableSizeId
): PlacedBall[] {
  if (balls.length === 0) return [];
  const bounds = getPlayableBoundsPx(tableSizeId);
  const targetDist = bounds.ballDiameter + SEPARATION_EPS;

  const points: TablePoint[] = balls.map((b) =>
    clampToCushionsPx(feltToTablePx({ u: b.u, v: b.v }), tableSizeId)
  );

  for (let iter = 0; iter < 40; iter++) {
    let anyOverlap = false;
    for (let i = 0; i < points.length; i++) {
      for (let j = i + 1; j < points.length; j++) {
        let dx = points[j].x - points[i].x;
        let dy = points[j].y - points[i].y;
        let dist = Math.hypot(dx, dy);

        if (dist < targetDist) {
          anyOverlap = true;
          if (dist < 1e-4) {
            const angle = ((i * 7 + j * 13) % 16) * ((Math.PI * 2) / 16);
            dx = Math.cos(angle);
            dy = Math.sin(angle);
            dist = 1;
          }
          const push = (targetDist - dist) / 2;
          const nx = dx / dist;
          const ny = dy / dist;
          points[i] = clampToCushionsPx(
            { x: points[i].x - nx * push, y: points[i].y - ny * push },
            tableSizeId
          );
          points[j] = clampToCushionsPx(
            { x: points[j].x + nx * push, y: points[j].y + ny * push },
            tableSizeId
          );
        }
      }
    }
    if (!anyOverlap) break;
  }

  const finalPoints: TablePoint[] = [];
  for (let i = 0; i < points.length; i++) {
    const pt = clampToCushionsPx(points[i], tableSizeId);
    if (isValidTablePointPx(pt, finalPoints, tableSizeId)) {
      finalPoints.push(pt);
    } else {
      finalPoints.push(findNearestValidPointPx(pt, finalPoints, tableSizeId) ?? pt);
    }
  }

  return balls.map((ball, idx) => {
    const felt = tablePxToFelt(finalPoints[idx]);
    return { ...ball, u: felt.u, v: felt.v };
  });
}

// ---------- Quick Rack Generators ----------

function buildRack(rows: BallType[][], tableSizeId: TableSizeId, prefix: string): PlacedBall[] {
  const bounds = getPlayableBoundsPx(tableSizeId);
  const spacing = bounds.ballDiameter + 0.3;
  const colStep = spacing * (Math.sqrt(3) / 2);
  const footPx = feltToTablePx(SPOTS.footSpot);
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
    const x = footPx.x + colIdx * colStep;
    const startY = footPx.y - ((row.length - 1) * spacing) / 2;
    row.forEach((ballType, rowIdx) => {
      const y = startY + rowIdx * spacing;
      const felt = tablePxToFelt({ x, y });
      balls.push({
        id: `${ballType}-${prefix}-${now}`,
        ballType,
        u: felt.u,
        v: felt.v,
      });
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
  const bounds = getPlayableBoundsPx(size);
  const spacing = bounds.ballDiameter + 0.3;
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
  const pinkPx = feltToTablePx(SNOOKER_SPOTS.pink);
  const apexX = pinkPx.x + bounds.ballDiameter + 4;
  let redIdx = 0;
  for (let col = 0; col < 5; col++) {
    const count = col + 1;
    const x = apexX + col * colStep;
    const startY = pinkPx.y - ((count - 1) * spacing) / 2;
    for (let row = 0; row < count; row++) {
      const y = startY + row * spacing;
      const felt = tablePxToFelt({ x, y });
      redIdx++;
      balls.push({
        id: `red-${redIdx}-snk-${now}`,
        ballType: 'red',
        u: felt.u,
        v: felt.v,
      });
    }
  }

  return sanitizeAllBalls(balls, size);
}

/**
 * Scatter the given balls at random legal spots on the table (cue ball included):
 * nothing overlapping, nothing sitting in a pocket mouth, a little air between balls.
 */
export function scatterBalls(tableSizeId: TableSizeId, ballTypes: readonly BallType[]): PlacedBall[] {
  const bounds = getPlayableBoundsPx(tableSizeId);
  const now = Date.now();
  const placedPx: TablePoint[] = [];
  const balls: PlacedBall[] = [];
  const minSpacing = bounds.ballDiameter * 1.4;
  const w = bounds.right - bounds.left;
  const h = bounds.bottom - bounds.top;

  for (let i = 0; i < ballTypes.length; i++) {
    let chosen: TablePoint | null = null;
    for (let attempt = 0; attempt < 100; attempt++) {
      const probe = { x: bounds.left + Math.random() * w, y: bounds.top + Math.random() * h };
      if (isValidTablePointPx(probe, placedPx, tableSizeId, minSpacing)) {
        chosen = probe;
        break;
      }
    }
    if (!chosen) {
      chosen = findNearestValidPointPx(
        { x: bounds.left + Math.random() * w, y: bounds.top + Math.random() * h },
        placedPx,
        tableSizeId
      );
    }
    if (chosen) {
      placedPx.push(chosen);
      const felt = tablePxToFelt(chosen);
      balls.push({
        id: `${ballTypes[i]}-rnd-${now}-${i}`,
        ballType: ballTypes[i],
        u: felt.u,
        v: felt.v,
      });
    }
  }

  return balls;
}

/** A fresh random practice layout: the cue ball plus `count - 1` object balls picked at random */
export function generateRandomLayout(tableSizeId: TableSizeId, count: number = 8): PlacedBall[] {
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
  return scatterBalls(tableSizeId, ['cue', ...pick(objects, count - 1)]);
}
