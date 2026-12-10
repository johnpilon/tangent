import type {
  CueSpeed,
  CueTipState,
  FeltPoint,
  PlacedBall,
  ShotSimulationResult,
  SimBallKeyframe,
  SimBallTrail,
  SimFrame,
  SimSoundEvent,
  TableBrandId,
  TableSizeId,
} from '@/types/tangent';
import { TABLE_ARTWORK, TABLE_BRANDS, TABLE_SIZES } from './table-spec';

const GRAVITY = 9.81; // m/s^2
const MU_SLIDE = 0.2; // Cloth sliding friction (Simonis worsted ~0.18-0.21)
const MU_ROLL = 0.014; // Cloth rolling resistance (~0.012-0.016)
const MU_SPIN_Z = 0.044; // Vertical-axis sidespin decay
const MU_BALL_BALL = 0.055; // Ball-to-ball collision-induced throw friction
const RESTITUTION_BALL = 0.94; // Phenolic resin ball-ball COR
const MU_CUSHION = 0.22; // Cushion rubber tangential grip (English response)

const STOP_SPEED_EPS = 0.008; // m/s
const STOP_SPIN_EPS = 0.02;
const SLIP_EPS = 0.012;

/** Real-world cue ball initial speeds (m/s) mapped to the 1–5 speed scale */
export const SPEED_TO_MPS: Record<CueSpeed, number> = {
  1: 0.85, // Touch
  2: 1.45, // Soft
  3: 2.35, // Medium
  4: 3.45, // Firm
  5: 4.85, // Power / Break
};

/** Smoothly interpolate physical stroke speed (m/s) across continuous speedFine in [1.0, 5.0] */
export function speedFineToMps(speedFine: number): number {
  const clamped = Math.max(1, Math.min(5, speedFine));
  const lo = Math.floor(clamped) as CueSpeed;
  const hi = Math.min(5, Math.ceil(clamped)) as CueSpeed;
  if (lo === hi) return SPEED_TO_MPS[lo];
  const frac = clamped - lo;
  return SPEED_TO_MPS[lo] + (SPEED_TO_MPS[hi] - SPEED_TO_MPS[lo]) * frac;
}

interface PhysBall {
  id: string;
  ballType: PlacedBall['ballType'];
  x: number; // meters, 0..bedWidthM
  y: number; // meters, 0..bedHeightM (screen Y-down)
  vx: number;
  vy: number;
  /** Equivalent rolling velocity of horizontal spin: pure roll => (ux, uy) == (vx, vy) */
  ux: number;
  uy: number;
  /** Sidespin / English (rad/s): + = Right English (CCW from above) */
  wz: number;
  pocketed: boolean;
}

interface PhysPocket {
  id: string;
  type: 'corner' | 'side';
  x: number;
  y: number;
  captureR: number;
  mouthR: number;
}

export interface SimulateShotParams {
  balls: readonly PlacedBall[];
  /** Target point the player is aiming the cue ball toward (in normalized felt coords) */
  aimTargetFelt: FeltPoint;
  cueTip: CueTipState;
  tableSizeId: TableSizeId;
  tableBrandId: TableBrandId;
  /** Optional override for initial speed in m/s (for fine slider or tests) */
  speedMpsOverride?: number;
  /** Max simulation seconds (default 10s; shorter for ultra-fast live drag preview) */
  maxSeconds?: number;
  /** Whether to record full 60fps keyframes (false for ultra-light trajectory preview) */
  recordFrames?: boolean;
}

function buildPhysicalPockets(tableSizeId: TableSizeId, tableBrandId: TableBrandId): PhysPocket[] {
  const spec = TABLE_SIZES[tableSizeId];
  const brand = TABLE_BRANDS[tableBrandId];
  const W = spec.bedWidthM;
  const H = spec.bedHeightM;

  // Map canonical 6 pocket positions into physical playing surface coordinates
  const defs: Array<{ id: string; type: 'corner' | 'side'; x: number; y: number }> = [
    { id: 'top-left', type: 'corner', x: 0, y: 0 },
    { id: 'top-middle', type: 'side', x: W * 0.5, y: -0.012 },
    { id: 'top-right', type: 'corner', x: W, y: 0 },
    { id: 'bottom-left', type: 'corner', x: 0, y: H },
    { id: 'bottom-middle', type: 'side', x: W * 0.5, y: H + 0.012 },
    { id: 'bottom-right', type: 'corner', x: W, y: H },
  ];

  return defs.map((p) => {
    const baseR = p.type === 'corner' ? spec.cornerPocketM : spec.sidePocketM;
    const captureR = baseR * brand.pocketScale;
    return {
      ...p,
      captureR,
      mouthR: captureR * 1.18,
    };
  });
}

function resolveBallBallCollision(a: PhysBall, b: PhysBall, R: number): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const distSq = dx * dx + dy * dy;
  const minDist = R * 2;
  if (distSq >= minDist * minDist || distSq < 1e-12) return 0;

  const dist = Math.sqrt(distSq);
  const nx = dx / dist;
  const ny = dy / dist;

  // Separate slight overlap cleanly
  const overlap = minDist - dist;
  a.x -= nx * (overlap * 0.5 + 1e-5);
  a.y -= ny * (overlap * 0.5 + 1e-5);
  b.x += nx * (overlap * 0.5 + 1e-5);
  b.y += ny * (overlap * 0.5 + 1e-5);

  // Relative velocity along line of centers
  const rvx = b.vx - a.vx;
  const rvy = b.vy - a.vy;
  const vn = rvx * nx + rvy * ny;
  if (vn >= 0) return 0; // Separating

  // Normal elastic impulse (equal mass balls)
  const jn = -0.5 * (1 + RESTITUTION_BALL) * vn;
  a.vx -= jn * nx;
  a.vy -= jn * ny;
  b.vx += jn * nx;
  b.vy += jn * ny;

  // Tangential impulse: Collision-Induced Throw (CIT) + Spin-Induced Throw (SIT)
  const tx = -ny;
  const ty = nx;
  const vtLinear = (a.vx - b.vx) * tx + (a.vy - b.vy) * ty;
  // Cue ball sidespin (wz) rubs contact patch tangentially
  const vtSpin = R * (a.wz + b.wz);
  const vtTotal = vtLinear - vtSpin * 0.35;

  if (Math.abs(vtTotal) > 1e-5) {
    const maxJt = MU_BALL_BALL * jn;
    const jt = Math.max(-maxJt, Math.min(maxJt, vtTotal * 0.25));
    a.vx -= jt * tx;
    a.vy -= jt * ty;
    b.vx += jt * tx;
    b.vy += jt * ty;

    // Slight spin transfer to struck ball
    const dWz = (jt * 0.6) / R;
    a.wz -= dWz;
    b.wz += dWz * 0.5;
  }

  // Note: horizontal spin (ux, uy) is preserved across impact!
  // That preservation is exactly what makes follow, stun, and draw curves emerge physically.
  return Math.abs(vn);
}

function resolveCushionBounce(
  b: PhysBall,
  W: number,
  H: number,
  R: number,
  restitution: number,
  pockets: readonly PhysPocket[]
): number {
  // Check if ball is entering a pocket mouth; if so, let pocket capture handle it instead of bouncing
  for (let i = 0; i < pockets.length; i++) {
    const p = pockets[i];
    if (Math.hypot(b.x - p.x, b.y - p.y) <= p.mouthR) {
      return 0;
    }
  }

  let hitNormalX = 0;
  let hitNormalY = 0;

  if (b.x < R) {
    b.x = R;
    if (b.vx < 0) hitNormalX = 1;
  } else if (b.x > W - R) {
    b.x = W - R;
    if (b.vx > 0) hitNormalX = -1;
  }

  if (b.y < R) {
    b.y = R;
    if (b.vy < 0) hitNormalY = 1;
  } else if (b.y > H - R) {
    b.y = H - R;
    if (b.vy > 0) hitNormalY = -1;
  }

  if (hitNormalX === 0 && hitNormalY === 0) return 0;

  const nLen = Math.hypot(hitNormalX, hitNormalY);
  const nx = hitNormalX / nLen;
  const ny = hitNormalY / nLen;

  // Tangent vector pointing to the RIGHT of the ball's heading into the rail (screen Y-down):
  // Top (0,+1) -> (+1,0); Bottom (0,-1) -> (-1,0); Right (-1,0) -> (0,+1); Left (+1,0) -> (0,-1)
  const tx = ny;
  const ty = -nx;

  const vn = b.vx * nx + b.vy * ny; // Negative (approaching rail)
  if (vn >= 0) return 0;

  const vt = b.vx * tx + b.vy * ty;
  const jn = -(1 + restitution) * vn;

  // Cushion rubber grip converts Right English (+wz) into +vt rebound kick!
  const vContactT = vt - R * b.wz;
  const maxJt = MU_CUSHION * jn;
  const desiredJt = -(2 / 7) * vContactT; // Exact rigid-sphere tangential impulse factor 2/7
  const jt = Math.max(-maxJt, Math.min(maxJt, desiredJt));

  const nextVn = -restitution * vn;
  const nextVt = vt + jt;

  b.vx = nextVn * nx + nextVt * tx;
  b.vy = nextVn * ny + nextVt * ty;

  // Cushion transfers part of sidespin into tangential rebound velocity
  b.wz += (2.5 * jt) / R;
  // Slightly dampen forward/back roll along the normal on cushion compression
  const un = b.ux * nx + b.uy * ny;
  const ut = b.ux * tx + b.uy * ty;
  b.ux = -un * 0.55 * nx + ut * 0.85 * tx;
  b.uy = -un * 0.55 * ny + ut * 0.85 * ty;
  return Math.abs(vn);
}

/**
 * Deterministic 3D-spin billiards shot simulator.
 * Runs in < 8ms in pure TypeScript and outputs 60fps keyframes + full ball trails.
 */
export function simulateShot({
  balls,
  aimTargetFelt,
  cueTip,
  tableSizeId,
  tableBrandId,
  speedMpsOverride,
  maxSeconds = 10,
  recordFrames = true,
}: SimulateShotParams): ShotSimulationResult {
  const spec = TABLE_SIZES[tableSizeId];
  const brand = TABLE_BRANDS[tableBrandId];
  const W = spec.bedWidthM;
  const H = spec.bedHeightM;
  const R = spec.ballDiameterM / 2;
  const pockets = buildPhysicalPockets(tableSizeId, tableBrandId);

  const physBalls: PhysBall[] = balls.map((b) => ({
    id: b.id,
    ballType: b.ballType,
    x: b.u * W,
    y: b.v * H,
    vx: 0,
    vy: 0,
    ux: 0,
    uy: 0,
    wz: 0,
    pocketed: false,
  }));

  const cue = physBalls.find((b) => b.ballType === 'cue');
  if (!cue) {
    return {
      duration: 0,
      frames: [],
      trails: [],
      pocketed: [],
      finalBalls: [...balls],
      scratched: false,
      firstContactBallId: null,
    };
  }

  // Aim direction vector from cue ball to target
  const targetX = aimTargetFelt.u * W;
  const targetY = aimTargetFelt.v * H;
  const aimDx = targetX - cue.x;
  const aimDy = targetY - cue.y;
  const aimLen = Math.hypot(aimDx, aimDy);
  if (aimLen < 1e-5) {
    return {
      duration: 0,
      frames: [],
      trails: [],
      pocketed: [],
      finalBalls: [...balls],
      scratched: false,
      firstContactBallId: null,
    };
  }

  const baseAngle = Math.atan2(aimDy, aimDx);
  const vStroke =
    speedMpsOverride ?? speedFineToMps(cueTip.speedFine ?? cueTip.speed);
  const elevDeg = Math.max(0, Math.min(80, cueTip.elevationDeg ?? 5));
  const elevRad = (elevDeg * Math.PI) / 180;
  const cosElev = Math.cos(elevRad);
  const sinElev = Math.sin(elevRad);

  // Horizontal launch speed diminishes at steep cue elevation (energy driven downward into slate)
  const v0 = vStroke * Math.max(0.2, cosElev);
  // Subtle cue-ball squirt (deflection opposite horizontal tip offset, scales with cosElev)
  const squirtRad = -cueTip.tipX * 0.018 * cosElev * Math.min(1.2, vStroke / 3.0);
  const launchAngle = baseAngle + squirtRad;
  const dirX = Math.cos(launchAngle);
  const dirY = Math.sin(launchAngle);
  // Perpendicular vector pointing to the RIGHT of aim line in screen Y-down coordinates
  const rightX = -dirY;
  const rightY = dirX;

  cue.vx = dirX * v0;
  cue.vy = dirY * v0;

  // Longitudinal follow/draw spin + LATERAL MASSÉ SWERVE SPIN induced by cue elevation!
  // Elevating the cue tilts horizontal English onto the table's lateral roll axis,
  // making the cue ball genuinely curve/whip around obstructing balls via cloth sliding friction!
  const uLong = 2.5 * cueTip.tipY * vStroke * cosElev;
  // Same rigid-sphere factor (5/2) as follow/draw: a side offset struck DOWNWARD spins the ball
  // about its direction of travel. At a normal ~5 degree cue this is the slight swerve real
  // players see on soft english shots; jacked up to 45-70 degrees it becomes a true masse.
  const uLatMasse = 2.5 * cueTip.tipX * vStroke * sinElev;
  cue.ux = dirX * uLong + rightX * uLatMasse;
  cue.uy = dirY * uLong + rightY * uLatMasse;

  // Vertical-axis sidespin (English off cushions) scales with cos(elevation)
  cue.wz = (2.5 * cueTip.tipX * vStroke * cosElev) / R;

  // Trails & keyframe storage
  const trailMap = new Map<string, FeltPoint[]>();
  for (const b of physBalls) {
    trailMap.set(b.id, [{ u: b.x / W, v: b.y / H }]);
  }

  const frames: SimFrame[] = [];
  const pocketedEvents: ShotSimulationResult['pocketed'] = [];
  const soundEvents: SimSoundEvent[] = recordFrames
    ? [{ t: 0, kind: 'cue', intensity: Math.min(1, v0 / 4.2) }]
    : [];
  let firstContactBallId: string | null = null;
  let scratched = false;

  const snapshotFrame = (t: number): SimFrame => ({
    t,
    balls: physBalls.map(
      (b): SimBallKeyframe => ({
        id: b.id,
        ballType: b.ballType,
        u: Number((b.x / W).toFixed(5)),
        v: Number((b.y / H).toFixed(5)),
        pocketed: b.pocketed,
        wz: Number(b.wz.toFixed(1)),
      })
    ),
  });

  if (recordFrames) frames.push(snapshotFrame(0));

  const dt = 1 / 480;
  const maxSteps = Math.ceil(maxSeconds / dt);
  const frameStride = 8; // 480 / 8 = 60 fps
  const trailMinDistM = R * 0.55;
  let elapsed = 0;

  for (let step = 1; step <= maxSteps; step++) {
    elapsed = step * dt;
    let anyMoving = false;

    // 1. Integrate cloth physics (sliding vs rolling) + advance positions
    for (let i = 0; i < physBalls.length; i++) {
      const b = physBalls[i];
      if (b.pocketed) continue;

      const speed = Math.hypot(b.vx, b.vy);
      const slipX = b.vx - b.ux;
      const slipY = b.vy - b.uy;
      const slipSpeed = Math.hypot(slipX, slipY);

      if (speed < STOP_SPEED_EPS && slipSpeed < STOP_SPIN_EPS && Math.abs(b.wz) < 0.2) {
        b.vx = 0;
        b.vy = 0;
        b.ux = 0;
        b.uy = 0;
        b.wz = 0;
        continue;
      }

      anyMoving = true;

      if (slipSpeed > SLIP_EPS) {
        // Sliding phase: kinetic friction decelerates velocity & torques roll toward matching velocity
        const sx = slipX / slipSpeed;
        const sy = slipY / slipSpeed;
        const dvSlide = MU_SLIDE * GRAVITY * dt;
        const duSlide = 2.5 * dvSlide;

        // Prevent overshooting pure-roll transition within a single dt
        const totalSlipClose = dvSlide + duSlide;
        if (totalSlipClose >= slipSpeed) {
          const frac = slipSpeed / totalSlipClose;
          b.vx -= sx * dvSlide * frac;
          b.vy -= sy * dvSlide * frac;
          b.ux = b.vx;
          b.uy = b.vy;
        } else {
          b.vx -= sx * dvSlide;
          b.vy -= sy * dvSlide;
          b.ux += sx * duSlide;
          b.uy += sy * duSlide;
        }
      } else if (speed > STOP_SPEED_EPS) {
        // Pure rolling phase: gentle rolling resistance
        const decel = MU_ROLL * GRAVITY * dt;
        if (decel >= speed) {
          b.vx = 0;
          b.vy = 0;
          b.ux = 0;
          b.uy = 0;
        } else {
          const factor = (speed - decel) / speed;
          b.vx *= factor;
          b.vy *= factor;
          b.ux = b.vx;
          b.uy = b.vy;
        }
      } else {
        b.vx = 0;
        b.vy = 0;
        b.ux = 0;
        b.uy = 0;
      }

      // Sidespin (wz) decay on cloth
      if (Math.abs(b.wz) > 0.05) {
        const dWz = ((5 * MU_SPIN_Z * GRAVITY) / (2 * R)) * dt;
        if (Math.abs(b.wz) <= dWz) b.wz = 0;
        else b.wz -= Math.sign(b.wz) * dWz;
      } else {
        b.wz = 0;
      }

      b.x += b.vx * dt;
      b.y += b.vy * dt;

      // 2. Pocket capture check
      let dropped = false;
      for (let pIdx = 0; pIdx < pockets.length; pIdx++) {
        const p = pockets[pIdx];
        if (Math.hypot(b.x - p.x, b.y - p.y) <= p.captureR) {
          b.pocketed = true;
          b.x = p.x;
          b.y = p.y;
          b.vx = 0;
          b.vy = 0;
          b.ux = 0;
          b.uy = 0;
          b.wz = 0;
          pocketedEvents.push({ id: b.id, ballType: b.ballType, t: elapsed, pocketId: p.id });
          if (recordFrames) {
            soundEvents.push({ t: elapsed, kind: 'pocket', intensity: 0.8 });
          }
          if (b.ballType === 'cue') scratched = true;
          // Record final point into pocket for trail
          const tr = trailMap.get(b.id);
          if (tr) {
            const pSpec = TABLE_ARTWORK.pockets.find((ps) => ps.id === p.id);
            tr.push(pSpec ? { ...pSpec.aimFelt } : { u: p.x / W, v: p.y / H });
          }
          dropped = true;
          break;
        }
      }
      if (dropped) continue;

      // 3. Cushion bounce with English
      const railImpact = resolveCushionBounce(b, W, H, R, brand.cushionRestitution, pockets);
      if (recordFrames && railImpact > 0.12) {
        soundEvents.push({
          t: elapsed,
          kind: 'cushion',
          intensity: Math.min(1, railImpact / 3.4),
        });
      }
    }

    // 4. Pairwise ball-ball collisions (2 solver passes handle tight racks cleanly)
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < physBalls.length; i++) {
        const a = physBalls[i];
        if (a.pocketed) continue;
        for (let j = i + 1; j < physBalls.length; j++) {
          const b = physBalls[j];
          if (b.pocketed) continue;
          const impactSpeed = resolveBallBallCollision(a, b, R);
          if (impactSpeed > 0) {
            if (recordFrames && impactSpeed > 0.08) {
              soundEvents.push({
                t: elapsed,
                kind: 'ball',
                intensity: Math.min(1, impactSpeed / 3.2),
              });
            }
            if (!firstContactBallId) {
              if (a.ballType === 'cue') firstContactBallId = b.id;
              else if (b.ballType === 'cue') firstContactBallId = a.id;
            }
          }
        }
      }
    }

    // 5. Append trail points for moving balls
    if (step % 4 === 0) {
      for (let i = 0; i < physBalls.length; i++) {
        const b = physBalls[i];
        if (b.pocketed) continue;
        const tr = trailMap.get(b.id)!;
        const last = tr[tr.length - 1];
        const curU = b.x / W;
        const curV = b.y / H;
        if (Math.hypot((curU - last.u) * W, (curV - last.v) * H) >= trailMinDistM) {
          tr.push({ u: Number(curU.toFixed(5)), v: Number(curV.toFixed(5)) });
        }
      }
    }

    if (recordFrames && step % frameStride === 0) {
      frames.push(snapshotFrame(elapsed));
    }

    if (!anyMoving) {
      break;
    }
  }

  // Push exact final resting trail points and final frame
  for (const b of physBalls) {
    if (!b.pocketed) {
      const tr = trailMap.get(b.id)!;
      const curU = Number((b.x / W).toFixed(5));
      const curV = Number((b.y / H).toFixed(5));
      const last = tr[tr.length - 1];
      if (Math.abs(curU - last.u) > 1e-4 || Math.abs(curV - last.v) > 1e-4) {
        tr.push({ u: curU, v: curV });
      }
    }
  }
  if (recordFrames) frames.push(snapshotFrame(elapsed));

  const trails: SimBallTrail[] = [];
  for (const b of physBalls) {
    const pts = trailMap.get(b.id)!;
    if (pts.length >= 2) {
      trails.push({ ballId: b.id, ballType: b.ballType, points: pts });
    }
  }

  const finalBalls: PlacedBall[] = physBalls
    .filter((b) => !b.pocketed)
    .map((b) => ({
      id: b.id,
      ballType: b.ballType,
      u: Number((b.x / W).toFixed(5)),
      v: Number((b.y / H).toFixed(5)),
    }));

  return {
    duration: elapsed,
    frames,
    trails,
    pocketed: pocketedEvents,
    soundEvents,
    finalBalls,
    scratched,
    firstContactBallId,
  };
}
