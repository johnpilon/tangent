import type {
  ClothSpeedId,
  CueSpeed,
  CueTipState,
  FeltPoint,
  PlacedBall,
  ShotSimulationResult,
  SimBallKeyframe,
  SimBallTrail,
  SimFrame,
  SimLandingEvent,
  SimSoundEvent,
  SimTrailPoint,
  TableBrandId,
  TableSizeId,
} from '@/types/tangent';
import {
  CLOTH_SPEEDS,
  TABLE_ARTWORK,
  TABLE_BRANDS,
  TABLE_SIZES,
  getBallRadiusPx,
  getFeltPxPerMeter,
} from './table-spec';

const GRAVITY = 9.81; // m/s^2
// Cloth friction (slide / roll / sidespin decay) and cushion grip come from CLOTH_SPEEDS presets.
const MU_BALL_BALL = 0.055; // Ball-to-ball collision-induced throw friction
const RESTITUTION_BALL = 0.94; // Phenolic resin ball-ball COR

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
/** Balls placed this close (m beyond touching) count as touching: a racked or frozen group */
const FROZEN_SLACK_M = 0.0006;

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
  /** Height of the ball's bottom above the cloth (m): 0 = on the cloth, > 0 = airborne */
  z: number;
  vx: number;
  vy: number;
  /** Vertical velocity (m/s, + = up) */
  vz: number;
  /** Equivalent rolling velocity of horizontal spin: pure roll => (ux, uy) == (vx, vy) */
  ux: number;
  uy: number;
  /** Sidespin / English (rad/s): + = Right English (CCW as seen from above) */
  wz: number;
  pocketed: boolean;
  /** Jumped over a rail and off the table */
  offTable: boolean;
  /** How many times the ball was eased off a pocket lip instead of stopping there */
  lipNudges: number;
}

interface PhysPocket {
  id: string;
  type: 'corner' | 'side';
  /** Drop centre: recessed behind the cushion line */
  x: number;
  y: number;
  captureR: number;
}

export interface SimulateShotParams {
  balls: readonly PlacedBall[];
  /** Target point the player is aiming the cue ball toward (in normalized felt coords) */
  aimTargetFelt: FeltPoint;
  cueTip: CueTipState;
  tableSizeId: TableSizeId;
  tableBrandId: TableBrandId;
  /** Cloth speed profile ('fast' | 'medium' | 'slow', default 'medium') */
  clothSpeedId?: ClothSpeedId;
  /** Optional override for initial speed in m/s (for fine slider or tests) */
  speedMpsOverride?: number;
  /** Max simulation seconds (defaults to cloth preset maxSimSeconds) */
  maxSeconds?: number;
  /** Whether to record full 60fps keyframes (false for ultra-light trajectory preview) */
  recordFrames?: boolean;
}

/** Straight cushion rubber (nose or jaw facing): one-sided, pushes along its inward normal */
interface CushionSeg {
  ax: number;
  ay: number;
  dx: number;
  dy: number;
  len: number;
  nx: number;
  ny: number;
}

/** Rounded jaw knuckle where a cushion nose turns into its pocket facing */
interface CushionKnuckle {
  cx: number;
  cy: number;
  r: number;
}

interface TableGeometry {
  pockets: PhysPocket[];
  segs: CushionSeg[];
  knuckles: CushionKnuckle[];
}

/** Cushion nose height above the slate (m): an airborne ball higher than this sails over the rail */
const RAIL_CLEAR_Z_M = 0.04;
/** Above this the ball only catches the top of the rubber and loses most of its bounce */
const RAIL_LIP_Z_M = 0.018;
/** Corner jaw facings turn 38 deg off the rail line (142 deg pocket facing angle) */
const CORNER_FACING_DEG = 38;
/** Side jaw facings turn 76 deg off the rail line (104 deg pocket facing angle) */
const SIDE_FACING_DEG = 76;
const KNUCKLE_R_M = 0.016;
/** Snooker cushions end in a broad rounded jaw rather than a pool table's near-sharp point */
const SNOOKER_KNUCKLE_R_M = 0.036;
const CORNER_DROP_INSET_M = 0.018;
const SIDE_DROP_DEPTH_M = 0.028;

/**
 * Build the cushion rubber and pocket drops for a table. Every cushion is a one-sided straight
 * nose that stops at a pocket jaw; each jaw is a rounded knuckle leading into an angled facing.
 * Pockets are drop circles recessed behind the cushion line, so a ball running along a rail
 * rolls straight past a side pocket while one aimed into the mouth falls.
 */
function buildTableGeometry(tableSizeId: TableSizeId, tableBrandId: TableBrandId): TableGeometry {
  const spec = TABLE_SIZES[tableSizeId];
  const brand = TABLE_BRANDS[tableBrandId];
  const W = spec.bedWidthM;
  const H = spec.bedHeightM;
  const R = spec.ballDiameterM / 2;
  // Corner jaw points sit this far from the corner along each rail (mouth = jaw * sqrt 2)
  const knuckleR = spec.isSnooker ? SNOOKER_KNUCKLE_R_M : KNUCKLE_R_M;
  // A broader knuckle curls further into the mouth before the facing starts. Stepping the jaw
  // point back along the rail by dr * tan(turn / 2) puts the facing exactly where a sharp jaw
  // would have it, so rounding the jaws changes how they rattle, not how wide the pocket is.
  const roundBack = (turnDeg: number) =>
    (knuckleR - KNUCKLE_R_M) * Math.tan((turnDeg * Math.PI) / 360);
  const cornerJaw =
    spec.cornerPocketM * brand.pocketScale * Math.SQRT2 + roundBack(CORNER_FACING_DEG);
  const sideHalf = spec.sidePocketM * brand.pocketScale + roundBack(SIDE_FACING_DEG);
  const segs: CushionSeg[] = [];
  const knuckles: CushionKnuckle[] = [];

  const addSeg = (ax: number, ay: number, bx: number, by: number, nx: number, ny: number) => {
    const len = Math.hypot(bx - ax, by - ay);
    if (len < 1e-6) return;
    segs.push({ ax, ay, dx: (bx - ax) / len, dy: (by - ay) / len, len, nx, ny });
  };

  // Cushion noses (inward normals point onto the bed)
  addSeg(cornerJaw, 0, W / 2 - sideHalf, 0, 0, 1);
  addSeg(W / 2 + sideHalf, 0, W - cornerJaw, 0, 0, 1);
  addSeg(cornerJaw, H, W / 2 - sideHalf, H, 0, -1);
  addSeg(W / 2 + sideHalf, H, W - cornerJaw, H, 0, -1);
  addSeg(0, cornerJaw, 0, H - cornerJaw, 1, 0);
  addSeg(W, cornerJaw, W, H - cornerJaw, -1, 0);

  /**
   * One jaw: J = jaw point on the nose line, (cx, cy) = along the rail toward the pocket,
   * (ox, oy) = out of the bed into the cushion.
   */
  const addJaw = (
    jx: number,
    jy: number,
    cx: number,
    cy: number,
    ox: number,
    oy: number,
    turnDeg: number,
    facingLen: number
  ) => {
    const phi = (turnDeg * Math.PI) / 180;
    const dx = Math.cos(phi) * cx + Math.sin(phi) * ox;
    const dy = Math.cos(phi) * cy + Math.sin(phi) * oy;
    // Facing normal pointing into the pocket throat (back toward the bed side)
    let nfx = -dy;
    let nfy = dx;
    if (nfx * -ox + nfy * -oy < 0) {
      nfx = -nfx;
      nfy = -nfy;
    }
    const kcx = jx + ox * knuckleR;
    const kcy = jy + oy * knuckleR;
    knuckles.push({ cx: kcx, cy: kcy, r: knuckleR });
    const tx = kcx + nfx * knuckleR;
    const ty = kcy + nfy * knuckleR;
    segs.push({ ax: tx, ay: ty, dx, dy, len: facingLen, nx: nfx, ny: nfy });
  };

  const cf = CORNER_FACING_DEG;
  const cLen = 0.1;
  // Top-left
  addJaw(cornerJaw, 0, -1, 0, 0, -1, cf, cLen);
  addJaw(0, cornerJaw, 0, -1, -1, 0, cf, cLen);
  // Top-right
  addJaw(W - cornerJaw, 0, 1, 0, 0, -1, cf, cLen);
  addJaw(W, cornerJaw, 0, -1, 1, 0, cf, cLen);
  // Bottom-left
  addJaw(cornerJaw, H, -1, 0, 0, 1, cf, cLen);
  addJaw(0, H - cornerJaw, 0, 1, -1, 0, cf, cLen);
  // Bottom-right
  addJaw(W - cornerJaw, H, 1, 0, 0, 1, cf, cLen);
  addJaw(W, H - cornerJaw, 0, 1, 1, 0, cf, cLen);
  // Side pockets
  const sf = SIDE_FACING_DEG;
  const sLen = 0.08;
  addJaw(W / 2 - sideHalf, 0, 1, 0, 0, -1, sf, sLen);
  addJaw(W / 2 + sideHalf, 0, -1, 0, 0, -1, sf, sLen);
  addJaw(W / 2 - sideHalf, H, 1, 0, 0, 1, sf, sLen);
  addJaw(W / 2 + sideHalf, H, -1, 0, 0, 1, sf, sLen);

  const cornerR = spec.cornerPocketM * brand.pocketScale;
  // The side drop never reaches the line a rail-hugging ball rolls along (y = R)
  const sideR = Math.min(spec.sidePocketM * brand.pocketScale * 0.86, SIDE_DROP_DEPTH_M + R - 0.0035);
  const ci = CORNER_DROP_INSET_M;
  const pockets: PhysPocket[] = [
    { id: 'top-left', type: 'corner', x: -ci, y: -ci, captureR: cornerR },
    { id: 'top-middle', type: 'side', x: W / 2, y: -SIDE_DROP_DEPTH_M, captureR: sideR },
    { id: 'top-right', type: 'corner', x: W + ci, y: -ci, captureR: cornerR },
    { id: 'bottom-left', type: 'corner', x: -ci, y: H + ci, captureR: cornerR },
    { id: 'bottom-middle', type: 'side', x: W / 2, y: H + SIDE_DROP_DEPTH_M, captureR: sideR },
    { id: 'bottom-right', type: 'corner', x: W + ci, y: H + ci, captureR: cornerR },
  ];
  return { pockets, segs, knuckles };
}

/**
 * Find the deepest cushion contact for a ball (nose, jaw knuckle or facing).
 * Returns the inward normal and penetration depth, or null when the ball is clear.
 */
function findCushionContact(
  b: PhysBall,
  R: number,
  geo: TableGeometry
): { nx: number; ny: number; depth: number } | null {
  let best: { nx: number; ny: number; depth: number } | null = null;
  for (let i = 0; i < geo.segs.length; i++) {
    const s = geo.segs[i];
    const px = b.x - s.ax;
    const py = b.y - s.ay;
    const along = px * s.dx + py * s.dy;
    if (along < 0 || along > s.len) continue;
    const sd = px * s.nx + py * s.ny;
    if (sd >= R || sd < -R) continue;
    const depth = R - sd;
    if (!best || depth > best.depth) best = { nx: s.nx, ny: s.ny, depth };
  }
  for (let i = 0; i < geo.knuckles.length; i++) {
    const k = geo.knuckles[i];
    const dx = b.x - k.cx;
    const dy = b.y - k.cy;
    const reach = R + k.r;
    const d2 = dx * dx + dy * dy;
    if (d2 >= reach * reach) continue;
    const d = Math.sqrt(d2) || 1e-9;
    const depth = reach - d;
    if (!best || depth > best.depth) best = { nx: dx / d, ny: dy / d, depth };
  }
  return best;
}

/** Closing speed (m/s) below which the rubber returns its full, soft-shot restitution */
const CUSHION_SOFT_SPEED_MPS = 0.9;
/** Fraction of restitution lost per extra m/s of closing speed: hard hits crush the rubber */
const CUSHION_HARD_LOSS_PER_MPS = 0.052;
/** Even a break-speed hit keeps this share of the soft-shot restitution */
const CUSHION_MIN_RESTITUTION_SHARE = 0.56;
/** A rail hands back at most this share of the speed the ball arrived with, whatever the spin */
const CUSHION_MAX_SPEED_RETURN = 0.93;
/** ...and less of it per extra m/s of closing speed, down to the floor below */
const CUSHION_RETURN_LOSS_PER_MPS = 0.05;
const CUSHION_MIN_SPEED_RETURN = 0.62;
/** Share of sidespin left after a rail it slipped against (the rest goes into the rubber) */
const CUSHION_SPIN_SCRUB = 0.8;

/**
 * Rubber cushion rebound along an arbitrary inward normal (n points from the cushion onto the
 * bed). `softRestitution` is the lively bounce of a gentle shot; the harder the ball arrives, the
 * deeper it buries into the rubber and the less of that comes back, which is what stops a
 * break-speed ball from lapping the table. Returns the closing speed into the cushion (0 if the
 * ball was already leaving).
 */
function applyCushionImpulse(
  b: PhysBall,
  nx: number,
  ny: number,
  R: number,
  softRestitution: number,
  muCushion: number
): number {
  // Tangent pointing to the RIGHT of the ball's heading into the rail (screen Y-down):
  // Top (0,+1) -> (+1,0); Bottom (0,-1) -> (-1,0); Right (-1,0) -> (0,+1); Left (+1,0) -> (0,-1)
  const tx = ny;
  const ty = -nx;
  const vn = b.vx * nx + b.vy * ny; // Negative (approaching rail)
  if (vn >= 0) return 0;

  const closing = -vn;
  const restitution =
    softRestitution *
    Math.max(
      CUSHION_MIN_RESTITUTION_SHARE,
      1 - CUSHION_HARD_LOSS_PER_MPS * Math.max(0, closing - CUSHION_SOFT_SPEED_MPS)
    );

  const vt = b.vx * tx + b.vy * ty;
  const jn = (1 + restitution) * closing;

  // Cushion rubber grip converts Right English (+wz) into +vt rebound kick!
  const vContactT = vt - R * b.wz;
  const maxJt = muCushion * jn;
  const desiredJt = -(2 / 7) * vContactT; // Exact rigid-sphere tangential impulse factor 2/7
  let jt = Math.max(-maxJt, Math.min(maxJt, desiredJt));

  const nextVn = restitution * closing;
  // Running English keeps a ball lively around the table, but the rubber is a lossy spring:
  // the ball never leaves a rail faster than it arrived, however much spin it carried in.
  const speedInSq = vn * vn + vt * vt;
  const maxReturn = Math.max(
    CUSHION_MIN_SPEED_RETURN,
    CUSHION_MAX_SPEED_RETURN - CUSHION_RETURN_LOSS_PER_MPS * Math.max(0, closing - CUSHION_SOFT_SPEED_MPS)
  );
  const maxOutSq = speedInSq * maxReturn * maxReturn;
  let nextVt = vt + jt;
  if (nextVn * nextVn + nextVt * nextVt > maxOutSq) {
    const capVt = Math.sqrt(Math.max(0, maxOutSq - nextVn * nextVn));
    nextVt = Math.max(-capVt, Math.min(capVt, nextVt));
    jt = nextVt - vt;
  }
  b.vx = nextVn * nx + nextVt * tx;
  b.vy = nextVn * ny + nextVt * ty;

  // The same rub that kicks the ball along the rail is paid for out of its sidespin
  // (and a ball arriving with no spin picks some up): the contact point ends up gripping,
  // never slipping faster than it came in, so a rail can only ever take energy away.
  // Spin the rubber could not turn into speed is scrubbed off as heat on the way through.
  const wzAfterGrip = b.wz - (2.5 * jt) / R;
  const scrub = Math.abs(desiredJt) > maxJt ? CUSHION_SPIN_SCRUB : 1;
  b.wz = wzAfterGrip * scrub;

  // Roll after the rebound: the nose sits above the ball's equator, so the cushion both keeps
  // some of the old roll and drives the ball back into fresh roll away from the rail. Draw spin
  // (rolling away from the rail already) is kept, never inverted.
  const un = b.ux * nx + b.uy * ny;
  const ut = b.ux * tx + b.uy * ty;
  const nextUn = un * 0.65 + 0.55 * (1 + restitution) * closing;
  b.ux = nextUn * nx + ut * 0.85 * tx;
  b.uy = nextUn * ny + ut * 0.85 * ty;
  return closing;
}

/** Smallest closing speed at slate touchdown worth a landing ripple (m/s) */
const LANDING_MIN_VZ = 0.1;
/** A bounce off the slate softer than this dies into the cloth (m/s) */
const SLATE_BOUNCE_MIN_VZ = 0.2;
/** Jump-cue launch needs at least this much cue elevation (deg) */
export const JUMP_MIN_ELEVATION_DEG = 15;
/** Cue elevation (deg) above which a non-jump stroke starts losing power */
const MASSE_DERATE_FROM_DEG = 12;

/**
 * Deterministic 3D-spin billiards shot simulator.
 * Runs in a few ms in pure TypeScript and outputs 60fps keyframes + full ball trails.
 * Balls move in true table meters; a jump-cue shot launches the cue ball into the air (z, vz),
 * where it can clear obstacle balls, clip them, or sail over a rail.
 */
export function simulateShot({
  balls,
  aimTargetFelt,
  cueTip,
  tableSizeId,
  tableBrandId,
  clothSpeedId,
  speedMpsOverride,
  maxSeconds,
  recordFrames = true,
}: SimulateShotParams): ShotSimulationResult {
  const spec = TABLE_SIZES[tableSizeId];
  const brand = TABLE_BRANDS[tableBrandId];
  const cloth = CLOTH_SPEEDS[clothSpeedId ?? 'medium'] ?? CLOTH_SPEEDS.medium;
  const W = spec.bedWidthM;
  const H = spec.bedHeightM;
  const R = spec.ballDiameterM / 2;
  const geo = buildTableGeometry(tableSizeId, tableBrandId);
  const pockets = geo.pockets;
  const restitution = Math.min(0.93, brand.cushionRestitution * cloth.railSpeedScale);
  const simSeconds = maxSeconds ?? cloth.maxSimSeconds;

  const physBalls: PhysBall[] = balls.map((b) => ({
    id: b.id,
    ballType: b.ballType,
    x: b.u * W,
    y: b.v * H,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    ux: 0,
    uy: 0,
    wz: 0,
    pocketed: false,
    offTable: false,
    lipNudges: 0,
  }));

  const emptyResult = (): ShotSimulationResult => ({
    duration: 0,
    frames: [],
    trails: [],
    pocketed: [],
    finalBalls: [...balls],
    scratched: false,
    firstContactBallId: null,
    settled: true,
    jumpedOffTable: false,
    clearedBallIds: [],
    clippedBallIds: [],
    peakHeightM: 0,
    landingPoints: [],
  });

  const cue = physBalls.find((b) => b.ballType === 'cue');
  if (!cue) return emptyResult();

  // Aim direction vector from cue ball to target
  const targetX = aimTargetFelt.u * W;
  const targetY = aimTargetFelt.v * H;
  const aimDx = targetX - cue.x;
  const aimDy = targetY - cue.y;
  const aimLen = Math.hypot(aimDx, aimDy);
  if (aimLen < 1e-5) return emptyResult();

  const baseAngle = Math.atan2(aimDy, aimDx);
  const elevDeg = Math.max(0, Math.min(80, cueTip.elevationDeg ?? 5));
  const isJumpStroke = cueTip.shotMode === 'jump' && elevDeg >= JUMP_MIN_ELEVATION_DEG;
  // A jacked-up masse stroke is short and stabbed down at the cloth: nobody delivers break
  // power from there, so the stroke loses up to half its speed as the cue stands up.
  const elevatedShare = isJumpStroke ? 0 : Math.max(0, (elevDeg - MASSE_DERATE_FROM_DEG) / (80 - MASSE_DERATE_FROM_DEG));
  const vStroke =
    (speedMpsOverride ?? speedFineToMps(cueTip.speedFine ?? cueTip.speed)) * (1 - 0.5 * elevatedShare);
  const elevRad = (elevDeg * Math.PI) / 180;
  const cosElev = Math.cos(elevRad);
  const sinElev = Math.sin(elevRad);
  const isJump = isJumpStroke;

  // Horizontal launch speed diminishes at steep cue elevation (energy driven downward into slate)
  const v0 = isJump ? vStroke * Math.max(0.22, cosElev * 0.93) : vStroke * Math.max(0.2, cosElev);
  // Cue-ball squirt: the ball always leaves a little off the line, opposite the side of the tip
  // (right English deflects left), whatever the speed.
  const squirtRad = -cueTip.tipX * 0.024 * cosElev;
  const launchAngle = baseAngle + squirtRad;
  const dirX = Math.cos(launchAngle);
  const dirY = Math.sin(launchAngle);
  // Perpendicular vector pointing to the RIGHT of aim line in screen Y-down coordinates
  const rightX = -dirY;
  const rightY = dirX;

  cue.vx = dirX * v0;
  cue.vy = dirY * v0;

  // Longitudinal follow/draw spin + LATERAL MASSE SWERVE SPIN induced by cue elevation.
  const uLong = 2.5 * cueTip.tipY * vStroke * cosElev;
  // Same rigid-sphere factor (5/2) as follow/draw: a side offset struck DOWNWARD spins the ball
  // about its direction of travel. At a normal ~5 degree cue this is the slight swerve real
  // players see on soft english shots; jacked up to 45-70 degrees it becomes a true masse.
  // A jump cue drives the ball into the slate instead, so it barely swerves.
  const uLatMasse = 2.5 * cueTip.tipX * vStroke * sinElev * (isJump ? 0.25 : 1);
  cue.ux = dirX * uLong + rightX * uLatMasse;
  cue.uy = dirY * uLong + rightY * uLatMasse;

  // Vertical-axis sidespin (English off cushions) scales with cos(elevation)
  cue.wz = (2.5 * cueTip.tipX * vStroke * cosElev) / R;

  if (isJump) {
    // The cue pins the ball against the slate, which kicks it up. Off-centre hits waste the
    // stroke (tipPenalty); the response is a little sub-linear in stroke speed so a firm
    // 45 deg jump lifts ~7-10 cm and lands roughly half a metre down the table.
    const tipPenalty = Math.max(
      0.45,
      1 - 0.45 * Math.abs(cueTip.tipX) - 0.35 * Math.max(0, -cueTip.tipY)
    );
    cue.vz = Math.pow(vStroke, 0.68) * sinElev * cloth.slateJumpCOR * 1.55 * tipPenalty;
  }

  // Trails & keyframe storage
  const trailMap = new Map<string, SimTrailPoint[]>();
  for (const b of physBalls) {
    trailMap.set(b.id, [{ u: b.x / W, v: b.y / H }]);
  }

  const frames: SimFrame[] = [];
  const pocketedEvents: ShotSimulationResult['pocketed'] = [];
  const soundEvents: SimSoundEvent[] = recordFrames
    ? [
        isJump
          ? { t: 0, kind: 'jump-cue', intensity: Math.min(1, vStroke / 4.2) }
          : { t: 0, kind: 'cue', intensity: Math.min(1, v0 / 4.2) },
      ]
    : [];
  const landingPoints: SimLandingEvent[] = [];
  const clearedSet = new Set<string>();
  const clippedSet = new Set<string>();
  const railObjectBalls = new Set<string>();
  let firstContactBallId: string | null = null;
  let firstContactBallType: PlacedBall['ballType'] | null = null;
  let railAfterContact = false;
  let scratched = false;
  let jumpedOffTable = false;
  let peakHeightM = 0;

  const snapshotFrame = (t: number): SimFrame => ({
    t,
    balls: physBalls.map((b): SimBallKeyframe => {
      const kf: SimBallKeyframe = {
        id: b.id,
        ballType: b.ballType,
        u: Number((b.x / W).toFixed(5)),
        v: Number((b.y / H).toFixed(5)),
        z: b.z > 0.0004 ? Number(b.z.toFixed(4)) : 0,
        pocketed: b.pocketed,
        wz: Number(b.wz.toFixed(1)),
      };
      if (b.offTable) kf.offTable = true;
      return kf;
    }),
  });

  if (recordFrames) frames.push(snapshotFrame(0));

  const dt = 1 / 480;
  const maxSteps = Math.ceil(simSeconds / dt);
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
  // Whatever is placed touching is treated as touching: those pairs make contact at the distance
  // they start at, until they part. (Pool balls are drawn true-scale; snooker balls are drawn a
  // little larger for readability, so a rack that looks tight is measured at the drawn size.)
  const placeR = getBallRadiusPx(tableSizeId) / getFeltPxPerMeter(tableSizeId).sx;
  const touchDist = Math.max(twoR, placeR * 2) + FROZEN_SLACK_M;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const d = Math.hypot(physBalls[i].x - physBalls[j].x, physBalls[i].y - physBalls[j].y);
      if (d <= touchDist) contactDist[i * n + j] = d;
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
  // Every contact in a sub-step is worked out from the same starting state and applied together,
  // so a ball pressed by several others at once (a rack, a combination) treats them all alike.
  const dVx = new Float64Array(n);
  const dVy = new Float64Array(n);
  const dVz = new Float64Array(n);
  const dWz = new Float64Array(n);

  const applyContacts = (h: number, tNow: number) => {
    let touched = false;
    for (let k = 0; k < nearPairs.length; k++) {
      const key = nearPairs[k];
      const j = key % n;
      const i = (key - j) / n;
      const a = physBalls[i];
      const b = physBalls[j];
      if (a.pocketed || b.pocketed) {
        if (inContact[key]) endContact(key);
        continue;
      }
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dz = b.z - a.z;
      const dist2D = Math.hypot(dx, dy);
      const dist3D = Math.hypot(dx, dy, dz);
      const airborne = a.z > 0.001 || b.z > 0.001;
      const reach = airborne ? twoR : contactDist[key];

      // A ball in flight passing right over another one: a clean jump
      if ((a.z > 0.004 || b.z > 0.004) && dist2D < twoR * 0.96 && dist3D >= twoR) {
        if (a.ballType === 'cue') clearedSet.add(b.id);
        else if (b.ballType === 'cue') clearedSet.add(a.id);
      }

      const squeeze = reach - dist3D;
      if (squeeze <= 1e-7 || dist3D < 1e-9) {
        if (inContact[key]) endContact(key);
        // A racked / frozen pair that has parted is an ordinary pair from now on
        if (reach !== twoR && dist2D > Math.max(reach, twoR) + 0.0005) contactDist[key] = twoR;
        continue;
      }
      const nx = dx / dist3D;
      const ny = dy / dist3D;
      const nz = dz / dist3D;
      const vn = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny + (b.vz - a.vz) * nz;
      if (!inContact[key]) {
        inContact[key] = 1;
        contactImpulse[key] = 0;
        contactStart[key] = tNow;
        if (!firstContactBallId) {
          if (a.ballType === 'cue') {
            firstContactBallId = b.id;
            firstContactBallType = b.ballType;
          } else if (b.ballType === 'cue') {
            firstContactBallId = a.id;
            firstContactBallType = a.ballType;
          }
        }
        if (a.z > 0.004 || b.z > 0.004) {
          // Record the ball that got clipped by the one in flight
          const low = a.z <= b.z ? a : b;
          const high = low === a ? b : a;
          clippedSet.add(high.ballType === 'cue' || low.ballType !== 'cue' ? low.id : high.id);
        }
      }

      // Spring pushes the two apart; the damper takes the little energy a real collision loses
      const force =
        CONTACT_STIFFNESS * Math.min(squeeze, CONTACT_MAX_SQUEEZE_M) - CONTACT_DAMPING * vn;
      if (force <= 0) continue;
      touched = true;
      const jn = force * h;
      dVx[i] -= jn * nx;
      dVy[i] -= jn * ny;
      dVz[i] -= jn * nz;
      dVx[j] += jn * nx;
      dVy[j] += jn * ny;
      dVz[j] += jn * nz;
      contactImpulse[key] += jn;

      // Rubbing at the contact: Collision-Induced Throw (CIT) + Spin-Induced Throw (SIT).
      // n points a -> b; t is n turned a quarter turn (screen Y-down). With +wz = CCW from above,
      // a's surface at the contact moves -R*wa along t and b's moves +R*wb, so the true sliding
      // speed between the two surfaces is:
      const horiz = Math.hypot(nx, ny);
      if (horiz < 1e-6) continue;
      const tx = -ny / horiz;
      const ty = nx / horiz;
      const vtRel = (a.vx - b.vx) * tx + (a.vy - b.vy) * ty - R * (a.wz + b.wz);
      if (Math.abs(vtRel) > 1e-6) {
        // Friction impulse that would just stop the rub (linear 2 + spin 2 x 5/2 = 7), capped by
        // Coulomb friction on the normal push
        // Ball-ball friction falls as the surfaces rub faster (Alciatore's measured fit),
        // capped at MU_BALL_BALL: slow cut shots throw ~3 deg, firm ones noticeably less
        const mu = Math.min(MU_BALL_BALL, 0.00995 + 0.108 * Math.exp(-1.088 * Math.abs(vtRel)));
        const maxJt = mu * jn * horiz;
        const jt = Math.max(-maxJt, Math.min(maxJt, vtRel / 7));
        dVx[i] -= jt * tx;
        dVy[i] -= jt * ty;
        dVx[j] += jt * tx;
        dVy[j] += jt * ty;
        // Matching friction torque: each surface is dragged toward the other's speed, so the rub
        // only ever burns spin (outside english gears and kills throw, inside english adds it)
        const dw = (2.5 * jt) / R;
        dWz[i] += dw;
        dWz[j] += dw;
      }
      // Note: horizontal spin (ux, uy) is preserved across impact!
      // That preservation is exactly what makes follow, stun, and draw curves emerge physically.
    }
    if (!touched) return;
    for (let i = 0; i < n; i++) {
      if (dVx[i] === 0 && dVy[i] === 0 && dVz[i] === 0 && dWz[i] === 0) continue;
      const b = physBalls[i];
      b.vx += dVx[i];
      b.vy += dVy[i];
      b.vz += dVz[i];
      b.wz += dWz[i];
      // The slate takes any push straight down on a ball sitting on it
      if (b.z <= 0 && b.vz < 0) b.vz = 0;
      dVx[i] = 0;
      dVy[i] = 0;
      dVz[i] = 0;
      dWz[i] = 0;
    }
  };

  const pocketBall = (b: PhysBall, p: PhysPocket, tNow: number) => {
    b.pocketed = true;
    b.x = p.x;
    b.y = p.y;
    b.z = 0;
    b.vx = 0;
    b.vy = 0;
    b.vz = 0;
    b.ux = 0;
    b.uy = 0;
    b.wz = 0;
    pocketedEvents.push({ id: b.id, ballType: b.ballType, t: tNow, pocketId: p.id });
    if (recordFrames) soundEvents.push({ t: tNow, kind: 'pocket', intensity: 0.8 });
    if (b.ballType === 'cue') scratched = true;
    // Record final point into pocket for trail
    const tr = trailMap.get(b.id);
    if (tr) {
      const pSpec = TABLE_ARTWORK.pockets.find((ps) => ps.id === p.id);
      tr.push(pSpec ? { ...pSpec.aimFelt } : { u: p.x / W, v: p.y / H });
    }
  };

  const nearestPocket = (b: PhysBall): PhysPocket => {
    let best = pockets[0];
    let bestD = Infinity;
    for (const p of pockets) {
      const d = Math.hypot(b.x - p.x, b.y - p.y);
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    }
    return best;
  };

  const jumpOffTable = (b: PhysBall, tNow: number) => {
    b.offTable = true;
    b.pocketed = true;
    b.vx = 0;
    b.vy = 0;
    b.vz = 0;
    b.ux = 0;
    b.uy = 0;
    b.wz = 0;
    if (b.ballType === 'cue') scratched = true;
    jumpedOffTable = true;
    if (recordFrames) soundEvents.push({ t: tNow, kind: 'rail-foul', intensity: 0.9 });
  };

  /** Ball centre is past a cushion nose line: it can only be hanging in a pocket mouth */
  const inPocketMouth = (b: PhysBall) => {
    const eps = 0.0002;
    return b.x < R - eps || b.x > W - R + eps || b.y < R - eps || b.y > H - R + eps;
  };

  /**
   * A ball must never die on a pocket lip with its centre past the cushion line: the cloth rolls
   * over the slate edge there, so ease it on toward the drop instead.
   */
  const easeOffLip = (b: PhysBall, tNow: number): boolean => {
    if (b.z > 0 || !inPocketMouth(b)) return false;
    const p = nearestPocket(b);
    b.lipNudges++;
    if (b.lipNudges > 40) {
      pocketBall(b, p, tNow);
      return true;
    }
    const dx = p.x - b.x;
    const dy = p.y - b.y;
    const d = Math.hypot(dx, dy) || 1;
    const v = 0.06;
    b.vx = (dx / d) * v;
    b.vy = (dy / d) * v;
    b.ux = b.vx;
    b.uy = b.vy;
    return true;
  };

  /** Slate touchdown / bounce for an airborne ball */
  const flyBall = (b: PhysBall, h: number, tNow: number) => {
    b.vz -= GRAVITY * h;
    b.z += b.vz * h;
    if (b.ballType === 'cue' && b.z > peakHeightM) peakHeightM = b.z;
    if (b.z <= 0 && b.vz < 0) {
      const impactVz = -b.vz;
      b.z = 0;
      if (impactVz > LANDING_MIN_VZ) {
        landingPoints.push({
          u: Number((b.x / W).toFixed(5)),
          v: Number((b.y / H).toFixed(5)),
          t: Number(tNow.toFixed(4)),
          intensity: Math.min(1, impactVz / 2.0),
        });
      }
      if (recordFrames && impactVz > 0.18) {
        soundEvents.push({ t: tNow, kind: 'slate-bounce', intensity: Math.min(1, impactVz / 2.2) });
      }
      // Brief cloth grip during the bounce pulls the ball's travel toward its spin
      const slipX = b.vx - b.ux;
      const slipY = b.vy - b.uy;
      const slip = Math.hypot(slipX, slipY);
      if (slip > 1e-6) {
        const dv = Math.min(slip / 3.5, cloth.muSlide * impactVz * 0.35);
        b.vx -= (slipX / slip) * dv;
        b.vy -= (slipY / slip) * dv;
        b.ux += (slipX / slip) * dv * 2.5;
        b.uy += (slipY / slip) * dv * 2.5;
      }
      const nextVz = impactVz * cloth.slateJumpCOR * 0.72;
      b.vz = nextVz >= SLATE_BOUNCE_MIN_VZ ? nextVz : 0;
    }
  };

  /** Cushion contact (noses, jaw knuckles, facings) including airborne rail clearance */
  const resolveCushions = (b: PhysBall, tNow: number): number => {
    // Every cushion lies on or beyond a nose line, so a ball well inside them touches nothing
    if (b.x > R + 0.0005 && b.x < W - R - 0.0005 && b.y > R + 0.0005 && b.y < H - R - 0.0005) {
      return 0;
    }
    let impact = 0;
    for (let pass = 0; pass < 2; pass++) {
      const c = findCushionContact(b, R, geo);
      if (!c) break;
      if (b.z > RAIL_CLEAR_Z_M) {
        // Sailed over the cushion nose: off the table
        jumpOffTable(b, tNow);
        return 0;
      }
      b.x += c.nx * c.depth;
      b.y += c.ny * c.depth;
      if (b.z > RAIL_LIP_Z_M) {
        const vnIn = b.vx * c.nx + b.vy * c.ny;
        const hit = applyCushionImpulse(b, c.nx, c.ny, R, restitution * 0.65, cloth.muCushion);
        if (vnIn < 0) b.vz = Math.max(b.vz, Math.abs(vnIn) * 0.18);
        impact = Math.max(impact, hit);
      } else {
        impact = Math.max(impact, applyCushionImpulse(b, c.nx, c.ny, R, restitution, cloth.muCushion));
      }
    }
    return impact;
  };

  /** Cloth friction, movement, pockets and cushions for one ball over `h` seconds */
  const advanceBall = (b: PhysBall, h: number, tNow: number): boolean => {
    const airborne = b.z > 0 || b.vz > 0;

    if (airborne) {
      // In flight: no cloth, spin carried unchanged
      flyBall(b, h, tNow);
    } else {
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
        return easeOffLip(b, tNow);
      }

      if (slipSpeed > SLIP_EPS) {
        // Sliding phase: kinetic friction decelerates velocity & torques roll toward matching velocity
        const sx = slipX / slipSpeed;
        const sy = slipY / slipSpeed;
        const dvSlide = cloth.muSlide * GRAVITY * h;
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
        const decel = cloth.muRoll * GRAVITY * h;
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
        const dWz = ((5 * cloth.muSpinZ * GRAVITY) / (2 * R)) * h;
        if (Math.abs(b.wz) <= dWz) b.wz = 0;
        else b.wz -= Math.sign(b.wz) * dWz;
      } else {
        b.wz = 0;
      }
    }

    b.x += b.vx * h;
    b.y += b.vy * h;

    // Pocket capture (a ball flying high over the mouth doesn't drop)
    if (b.z <= R * 0.55) {
      for (let pIdx = 0; pIdx < pockets.length; pIdx++) {
        const p = pockets[pIdx];
        const dx = b.x - p.x;
        const dy = b.y - p.y;
        if (dx * dx + dy * dy <= p.captureR * p.captureR) {
          pocketBall(b, p, tNow);
          return true;
        }
      }
    }

    // Cushion bounce with English
    const railImpact = resolveCushions(b, tNow);
    if (railImpact > 0.01) {
      if (firstContactBallId !== null) railAfterContact = true;
      if (b.ballType !== 'cue') railObjectBalls.add(b.id);
    }
    if (b.pocketed) return true;
    if (recordFrames && railImpact > 0.12) {
      soundEvents.push({
        t: tNow,
        kind: 'cushion',
        intensity: Math.min(1, railImpact / 3.4),
      });
    }

    // Safety net: a ball that somehow got right behind the cushion line is in a pocket (or, in
    // the air, off the table)
    if (b.x < -R || b.x > W + R || b.y < -R || b.y > H + R) {
      if (b.z > RAIL_CLEAR_Z_M) jumpOffTable(b, tNow);
      else pocketBall(b, nearestPocket(b), tNow);
    }
    return true;
  };

  let anyMoving = true;
  for (let step = 1; step <= maxSteps; step++) {
    elapsed = step * dt;
    anyMoving = false;

    // 1. Which pairs could touch during this step, and is any of them actually closing or pressed?
    let vMax = 0;
    for (let i = 0; i < n; i++) {
      const b = physBalls[i];
      if (!b.pocketed) vMax = Math.max(vMax, Math.hypot(b.vx, b.vy, b.vz));
    }
    nearPairs.length = 0;
    let contactsLive = false;
    if (vMax > 0) {
      // A ball struck mid-step can run on into a third, so the net is cast by the fastest ball
      const net = 2 * vMax * dt + 0.0005;
      for (let i = 0; i < n; i++) {
        const a = physBalls[i];
        if (a.pocketed) continue;
        const aSpeed = Math.hypot(a.vx, a.vy, a.vz);
        for (let j = i + 1; j < n; j++) {
          const b = physBalls[j];
          if (b.pocketed) continue;
          const key = i * n + j;
          const gap = Math.hypot(b.x - a.x, b.y - a.y) - contactDist[key];
          if (gap >= net) continue;
          nearPairs.push(key);
          const closing = aSpeed + Math.hypot(b.vx, b.vy, b.vz);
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

    // 3. Append trail points for moving balls (twice as often in flight so jump arcs are smooth)
    for (let i = 0; i < physBalls.length; i++) {
      const b = physBalls[i];
      if (b.pocketed) continue;
      const flying = b.z > 0.0004;
      if (step % (flying ? 2 : 4) !== 0) continue;
      const tr = trailMap.get(b.id)!;
      const last = tr[tr.length - 1];
      const curU = b.x / W;
      const curV = b.y / H;
      const moved = Math.hypot((curU - last.u) * W, (curV - last.v) * H);
      const lastZ = last.z ?? 0;
      if (moved >= (flying || lastZ > 0 ? 0.004 : trailMinDistM)) {
        const pt: SimTrailPoint = { u: Number(curU.toFixed(5)), v: Number(curV.toFixed(5)) };
        if (flying) pt.z = Number(b.z.toFixed(4));
        tr.push(pt);
      }
    }

    if (recordFrames && step % frameStride === 0) {
      frames.push(snapshotFrame(elapsed));
    }

    if (!anyMoving) break;
  }

  // Push exact final resting trail points and final frame
  for (const b of physBalls) {
    if (!b.pocketed) {
      const tr = trailMap.get(b.id)!;
      const curU = Number((b.x / W).toFixed(5));
      const curV = Number((b.y / H).toFixed(5));
      const last = tr[tr.length - 1];
      if (Math.abs(curU - last.u) > 1e-4 || Math.abs(curV - last.v) > 1e-4 || (last.z ?? 0) > 0) {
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
      ...(balls.find(original => original.id === b.id)?.groupOnly && { groupOnly: true }),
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
    firstContactBallType,
    railAfterContact,
    breakRailBallCount: railObjectBalls.size,
    settled: !anyMoving,
    jumpedOffTable,
    clearedBallIds: [...clearedSet],
    clippedBallIds: [...clippedSet],
    peakHeightM: Number(peakHeightM.toFixed(4)),
    landingPoints,
  };
}
