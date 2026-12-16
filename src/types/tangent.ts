export type PoolBallType =
  | 'cue'
  | '1'
  | '2'
  | '3'
  | '4'
  | '5'
  | '6'
  | '7'
  | '8'
  | '9'
  | '10'
  | '11'
  | '12'
  | '13'
  | '14'
  | '15';

export type SnookerBallType =
  | 'red'
  | 'yellow'
  | 'green'
  | 'brown'
  | 'blue'
  | 'pink'
  | 'black';

export type BallType = PoolBallType | SnookerBallType;

/**
 * Normalized playing-surface coordinates (independent of table artwork rails or table size).
 * u in [0, 1] maps left inner cushion nose -> right inner cushion nose (8 diamond spans).
 * v in [0, 1] maps top inner cushion nose -> bottom inner cushion nose (4 diamond spans).
 */
export interface FeltPoint {
  u: number;
  v: number;
}

/** Isotropic pixel coordinates inside the active table artwork viewBox. */
export interface TablePoint {
  x: number;
  y: number;
}

export type Game = '8-ball' | '9-ball' | '10-ball' | 'snooker' | 'custom';

export interface PlacedBall {
  /** In a quick sketch the number is just a free simulation slot within the group. */
  groupOnly?: boolean;
  id: string;
  ballType: BallType;
  u: number;
  v: number;
}

export type StrokeStyle = 'solid' | 'dashed' | 'dotted';

interface AnnotationBase {
  id: string;
  color: string;
  locked?: boolean;
}

export interface LineAnnotation extends AnnotationBase {
  type: 'line';
  points: FeltPoint[];
  strokeStyle: StrokeStyle;
  arrowEnd: boolean;
  width: number;
}

export interface CurveAnnotation extends AnnotationBase {
  type: 'curve';
  start: FeltPoint;
  control: FeltPoint;
  end: FeltPoint;
  strokeStyle: StrokeStyle;
  arrowEnd: boolean;
  width: number;
}

export interface ZoneAnnotation extends AnnotationBase {
  type: 'zone';
  center: FeltPoint;
  rx: number;
  ry: number;
  variant: 'target' | 'danger' | 'neutral';
  label?: string;
}

export interface GhostBallAnnotation extends AnnotationBase {
  type: 'ghost';
  objectPos: FeltPoint;
  targetPos: FeltPoint;
  cuePos?: FeltPoint;
  showTangent: boolean;
}

export interface FreehandAnnotation extends AnnotationBase {
  type: 'freehand';
  points: FeltPoint[];
  width: number;
  strokeStyle: StrokeStyle;
}

export interface TextAnnotation extends AnnotationBase {
  type: 'text';
  position: FeltPoint;
  text: string;
}

export type Annotation =
  | LineAnnotation
  | CurveAnnotation
  | ZoneAnnotation
  | GhostBallAnnotation
  | FreehandAnnotation
  | TextAnnotation;

export type CueSpeed = 1 | 2 | 3 | 4 | 5;

export type ShotCueMode = 'standard' | 'jump' | 'masse';

export type ClothSpeedId = 'fast' | 'medium' | 'slow';

export interface CueTipState {
  /** -1 (left English) to +1 (right English), clamped inside miscue radius */
  tipX: number;
  /** -1 (draw/bottom) to +1 (follow/top), clamped inside miscue radius */
  tipY: number;
  /** Coarse 1..5 speed level (kept in sync with speedFine) */
  speed: CueSpeed;
  /** Fine continuous speed in [1.0, 5.0] (e.g. 2.6 for Soft+) */
  speedFine?: number;
  /** Cue butt elevation angle in degrees: 0° = flat, 5° = normal level, 30-80° = jump / swerve / massé */
  elevationDeg?: number;
  /** Active cue/shot type: standard level/elevated play, phenolic jump shot, or swerve/massé */
  shotMode?: ShotCueMode;
  enabled: boolean;
}

export interface ShotFrame {
  id: string;
  label: string;
  balls: PlacedBall[];
  annotations: Annotation[];
  cueTip: CueTipState;
  notes?: string;
}

export type TableSizeId = '7ft' | '8ft' | '9ft' | '12ft-snooker';
export type TableBrandId = 'brunswick' | 'diamond' | 'olhausen';
export type ClothColorId =
  | 'classic-green'
  | 'tournament-blue'
  | 'electric-blue'
  | 'burgundy'
  | 'shark-grey'
  | 'camel';
export type BallStyleId = 'classic' | 'tv-pro' | 'minimal';

export type ToolMode =
  | 'move'
  | 'shoot'
  | 'object-line'
  | 'cue-path'
  | 'curve'
  | 'ghost'
  | 'zone-target'
  | 'zone-danger'
  | 'freehand'
  | 'text'
  | 'eraser';

export interface SavedDiagram {
  game?: Game;
  id: string;
  name: string;
  frames: ShotFrame[];
  tableSizeId: TableSizeId;
  tableBrandId?: TableBrandId;
  clothColorId: ClothColorId;
  clothSpeedId?: ClothSpeedId;
  ballStyleId: BallStyleId;
  updatedAt: string;
}

export type DrillDifficulty = 'beginner' | 'intermediate' | 'advanced';

export interface DrillStep {
  label: string;
  goal: string;
  balls: PlacedBall[];
  guideAnnotations: Annotation[];
  cueTip: CueTipState;
  goodOutcome: string;
  commonMistake: string;
  /** True for drills (e.g. Follow-In) where following the cue ball into the pocket is the intended outcome */
  expectCueScratch?: boolean;
}

export interface Drill {
  id: string;
  name: string;
  category:
    | 'Stroke'
    | 'Cue Ball Control'
    | 'Cut Shots'
    | 'Banks'
    | 'Patterns'
    | 'Safety'
    | 'Specialty';
  difficulty: DrillDifficulty;
  summary: string;
  passCriteria: string;
  recommendedSize?: TableSizeId;
  steps: DrillStep[];
}

export interface DrillStepStat {
  made: number;
  missed: number;
  streak: number;
  bestStreak: number;
}

export interface DrillProgress {
  made: number;
  missed: number;
  streak: number;
  bestStreak: number;
  stepStats?: Record<number, DrillStepStat>;
}

// ---------- Real Physics Shot Simulation Types ----------

export interface SimTrailPoint extends FeltPoint {
  /** Ball bottom height above the cloth/slate in meters (0 = on cloth, >0 = airborne jump) */
  z?: number;
}

export interface SimBallKeyframe {
  id: string;
  ballType: BallType;
  u: number;
  v: number;
  /** Ball bottom height above the cloth/slate in meters (0 = resting/rolling on cloth) */
  z?: number;
  pocketed: boolean;
  /** True if the ball jumped over the rail off the table (foul) */
  offTable?: boolean;
  /** Spin visual indicator (rad/s) */
  wz: number;
}

export interface SimFrame {
  t: number;
  balls: SimBallKeyframe[];
}

export interface SimBallTrail {
  ballId: string;
  ballType: BallType;
  points: SimTrailPoint[];
}

export interface SimSoundEvent {
  t: number;
  kind: 'cue' | 'jump-cue' | 'ball' | 'cushion' | 'pocket' | 'slate-bounce' | 'rail-foul';
  intensity: number;
}

export interface SimLandingEvent {
  u: number;
  v: number;
  t: number;
  intensity: number;
}

export interface ShotSimulationResult {
  duration: number;
  frames: SimFrame[];
  trails: SimBallTrail[];
  pocketed: Array<{ id: string; ballType: BallType; t: number; pocketId: string }>;
  soundEvents?: SimSoundEvent[];
  finalBalls: PlacedBall[];
  scratched: boolean;
  firstContactBallId: string | null;
  /** Ball type of the first object ball struck by the cue ball */
  firstContactBallType?: BallType | null;
  /** True when any ball contacted a cushion after first cue-to-object contact */
  railAfterContact?: boolean;
  /** Number of distinct object balls that touched a cushion during the shot */
  breakRailBallCount?: number;
  /** True when all balls reached physical rest before maxSeconds */
  settled?: boolean;
  /** True if a ball jumped over the rail off the playing surface */
  jumpedOffTable?: boolean;
  /** IDs of obstructing balls cleanly cleared in flight during a 3D jump shot */
  clearedBallIds?: string[];
  /** IDs of balls clipped in 3D while airborne */
  clippedBallIds?: string[];
  /** Peak airborne height (meters above cloth) reached by the cue ball */
  peakHeightM?: number;
  /** Slate touchdown timestamps & felt coordinates for landing ripple effects */
  landingPoints?: SimLandingEvent[];
}
