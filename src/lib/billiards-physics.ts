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
import { TABLE_ARTWORK, TABLE_BRANDS, TABLE_SIZES, getBallRadiusPx } from './table-spec';

const GRAVITY = 9.81; // m/s^2
const MU_SLIDE = 0.2; // Cloth sliding friction (Simonis worsted ~0.18-0.21)
const MU_ROLL = 0.014; // Cloth rolling resistance (~0.012-0.016)
const MU_SPIN_Z = 0.044; // Vertical-axis sidespin decay
const MU_BALL_BALL = 0.055; // Ball-to-ball collision-induced throw friction
const RESTITUTION_BALL = 0.94; // Phenolic resin ball-ball COR
const MU_CUSHION = 0.22; // Cushion rubber tangential grip (English response)

// Ball-ball contact is a stiff, lightly damped spring acting for under a millisecond, stepped far
// finer than the rest of the simulation. Unlike trading impulses one pair at a time, this lets a
// ball that touches several others push on all of them at once, which is what carries a break
// through a tight rack instead of down a single line of balls.
const CONTACT_TIME_S = 0.0008;
const CONTACT_OMEGA = Math.PI / CONTACT_TIME_S;
/** Spring stiffness per unit ball mass (s^-2) */
const CONTACT_STIFFNESS = (CONTACT_OMEGA * CONTACT_OMEGA) / 2;
const CONTACT_ZETA =
  -Math.log(RESTITUTION_BALL) / Math.hypot(Math.PI, Math.log(RESTITUTION_BALL));
const CONTACT_DAMPING = CONTACT_ZETA * CONTACT_OMEGA;
const CONTACT_SUBSTEPS = 48;
/** Deepest squeeze the spring is allowed to act on (m): keeps a bad start from exploding */
const CONTACT_MAX_SQUEEZE_M = 0.004;
/** Balls drawn this close (px beyond touching) count as touching: a racked or frozen group */
const FROZEN_SLACK_PX = 1.0;

const STOP_SPEED_EPS = 0.008; // m/s
const STOP_SPIN_EPS = 0.02;
const SLIP_EPS = 0.012;

/** Real-world cue ball initial speeds (m/s) mapped to the 1–5 speed scale */
export const SPEED_TO_MPS: Record<CueSpeed, number> = {
  1: 0.85, // Touch
  2: 1.45, // Soft
  3: 2.35, // Medium
  4: 3.45, // Firm
  5: 8.0, // Break (about 18 mph, a solid club-player break)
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

  // The same rub that kicks the ball along the rail is paid for out of its sidespin
  // (and a ball arriving with no spin picks some up): the contact point ends up gripping,
  // never slipping faster than it came in, so a rail can only ever take energy away.
  b.wz -= (2.5 * jt) / R;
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

  // ---- Ball-ball contact bookkeeping (pair key = i * n + j, i < j) ----
  const n = physBalls.length;
  const twoR = R * 2;
  /** Centre distance at which each pair touches */
  const contactDist = new Float64Array(n * n).fill(twoR);
  const inContact = new Uint8Array(n * n);
  const contactImpulse = new Float64Array(n * n);
  const contactStart = new Float64Array(n * n);
  // Balls are drawn a little larger than life, and the table artwork is not exactly 2:1, so a rack
  // that looks tight is several millimetres loose in true scale. Whatever is drawn touching is
  // treated as touching: those pairs make contact at the distance they start at, until they part.
  const touchPx = getBallRadiusPx(tableSizeId) * 2 + FROZEN_SLACK_PX;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const dPx = Math.hypot(
        ((physBalls[i].x - physBalls[j].x) / W) * TABLE_ARTWORK.felt.width,
        ((physBalls[i].y - physBalls[j].y) / H) * TABLE_ARTWORK.felt.height
      );
      if (dPx <= touchPx) {
        contactDist[i * n + j] = Math.hypot(
          physBalls[i].x - physBalls[j].x,
          physBalls[i].y - physBalls[j].y
        );
      }
    }
  }

  const endContact = (key: number) => {
    inContact[key] = 0;
    // Closing speed an instant collision would have needed for the same push
    const impactSpeed = contactImpulse[key] / (0.5 * (1 + RESTITUTION_BALL));
    if (recordFrames && impactSpeed > 0.08) {
      soundEvents.push({
        t: contactStart[key],
        kind: 'ball',
        intensity: Math.min(1, impactSpeed / 3.2),
      });
    }
  };

  /** Pairs close enough to touch during the current step */
  const nearPairs: number[] = [];

  const applyContacts = (h: number, tNow: number) => {
    for (let k = 0; k < nearPairs.length; k++) {
      const key = nearPairs[k];
      const j = key % n;
      const a = physBalls[(key - j) / n];
      const b = physBalls[j];
      if (a.pocketed || b.pocketed) {
        if (inContact[key]) endContact(key);
        continue;
      }
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.hypot(dx, dy);
      const reach = contactDist[key];
      const squeeze = reach - dist;
      if (squeeze <= 1e-7 || dist < 1e-9) {
        if (inContact[key]) endContact(key);
        // A racked / frozen pair that has parted is an ordinary pair from now on
        if (reach !== twoR && dist > Math.max(reach, twoR) + 0.0005) contactDist[key] = twoR;
        continue;
      }
      const nx = dx / dist;
      const ny = dy / dist;
      const vn = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
      if (!inContact[key]) {
        inContact[key] = 1;
        contactImpulse[key] = 0;
        contactStart[key] = tNow;
        if (!firstContactBallId) {
          if (a.ballType === 'cue') firstContactBallId = b.id;
          else if (b.ballType === 'cue') firstContactBallId = a.id;
        }
      }

      // Spring pushes the two apart; the damper takes the little energy a real collision loses
      const force =
        CONTACT_STIFFNESS * Math.min(squeeze, CONTACT_MAX_SQUEEZE_M) - CONTACT_DAMPING * vn;
      if (force <= 0) continue;
      const jn = force * h;
      a.vx -= jn * nx;
      a.vy -= jn * ny;
      b.vx += jn * nx;
      b.vy += jn * ny;
      contactImpulse[key] += jn;

      // Rubbing at the contact: Collision-Induced Throw (CIT) + Spin-Induced Throw (SIT)
      const tx = -ny;
      const ty = nx;
      const vtLinear = (a.vx - b.vx) * tx + (a.vy - b.vy) * ty;
      const vtTotal = vtLinear - R * (a.wz + b.wz) * 0.35;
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
    }
  };

  /** Cloth friction, movement, pockets and cushions for one ball over `h` seconds */
  const advanceBall = (b: PhysBall, h: number, tNow: number): boolean => {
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
      return false;
    }

    if (slipSpeed > SLIP_EPS) {
      // Sliding phase: kinetic friction decelerates velocity & torques roll toward matching velocity
      const sx = slipX / slipSpeed;
      const sy = slipY / slipSpeed;
      const dvSlide = MU_SLIDE * GRAVITY * h;
      const duSlide = 2.5 * dvSlide;

      // Prevent overshooting pure-roll transition within a single step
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
      const decel = MU_ROLL * GRAVITY * h;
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
      const dWz = ((5 * MU_SPIN_Z * GRAVITY) / (2 * R)) * h;
      if (Math.abs(b.wz) <= dWz) b.wz = 0;
      else b.wz -= Math.sign(b.wz) * dWz;
    } else {
      b.wz = 0;
    }

    b.x += b.vx * h;
    b.y += b.vy * h;

    // Pocket capture check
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
        pocketedEvents.push({ id: b.id, ballType: b.ballType, t: tNow, pocketId: p.id });
        if (recordFrames) {
          soundEvents.push({ t: tNow, kind: 'pocket', intensity: 0.8 });
        }
        if (b.ballType === 'cue') scratched = true;
        // Record final point into pocket for trail
        const tr = trailMap.get(b.id);
        if (tr) {
          const pSpec = TABLE_ARTWORK.pockets.find((ps) => ps.id === p.id);
          tr.push(pSpec ? { ...pSpec.aimFelt } : { u: p.x / W, v: p.y / H });
        }
        return true;
      }
    }

    // Cushion bounce with English
    const railImpact = resolveCushionBounce(b, W, H, R, brand.cushionRestitution, pockets);
    if (recordFrames && railImpact > 0.12) {
      soundEvents.push({
        t: tNow,
        kind: 'cushion',
        intensity: Math.min(1, railImpact / 3.4),
      });
    }
    return true;
  };

  for (let step = 1; step <= maxSteps; step++) {
    elapsed = step * dt;
    let anyMoving = false;

    // 1. Which pairs could touch during this step, and is any of them actually closing or pressed?
    let vMax = 0;
    for (let i = 0; i < n; i++) {
      const b = physBalls[i];
      if (!b.pocketed) vMax = Math.max(vMax, Math.hypot(b.vx, b.vy));
    }
    nearPairs.length = 0;
    let contactsLive = false;
    if (vMax > 0) {
      // A ball struck mid-step can run on into a third, so the net is cast by the fastest ball
      const net = 2 * vMax * dt + 0.0005;
      for (let i = 0; i < n; i++) {
        const a = physBalls[i];
        if (a.pocketed) continue;
        const aSpeed = Math.hypot(a.vx, a.vy);
        for (let j = i + 1; j < n; j++) {
          const b = physBalls[j];
          if (b.pocketed) continue;
          const key = i * n + j;
          const gap = Math.hypot(b.x - a.x, b.y - a.y) - contactDist[key];
          if (gap >= net) continue;
          nearPairs.push(key);
          const closing = aSpeed + Math.hypot(b.vx, b.vy);
          if ((closing > 0 && gap < closing * dt * 1.5 + 0.0005) || gap < -0.00005) {
            contactsLive = true;
          }
        }
      }
    }

    // 2. Advance: finely while balls are in (or about to make) contact, in one go otherwise
    if (contactsLive) {
      const h = dt / CONTACT_SUBSTEPS;
      for (let s = 0; s < CONTACT_SUBSTEPS; s++) {
        const tNow = elapsed - dt + (s + 1) * h;
        applyContacts(h, tNow);
        for (let i = 0; i < n; i++) {
          const b = physBalls[i];
          if (!b.pocketed && advanceBall(b, h, tNow)) anyMoving = true;
        }
      }
    } else {
      for (let i = 0; i < n; i++) {
        const b = physBalls[i];
        if (!b.pocketed && advanceBall(b, dt, elapsed)) anyMoving = true;
      }
    }

    // 3. Append trail points for moving balls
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
