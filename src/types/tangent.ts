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

export interface PlacedBall {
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

export interface CueTipState {
  /** -1 (left English) to +1 (right English), clamped inside miscue radius */
  tipX: number;
  /** -1 (draw/bottom) to +1 (follow/top), clamped inside miscue radius */
  tipY: number;
  /** Coarse 1..5 speed level (kept in sync with speedFine) */
  speed: CueSpeed;
  /** Fine continuous speed in [1.0, 5.0] (e.g. 2.6 for Soft+) */
  speedFine?: number;
  /** Cue butt elevation angle in degrees: 0° = flat, 5° = normal level, 30-80° = swerve / massé */
  elevationDeg?: number;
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
  id: string;
  name: string;
  frames: ShotFrame[];
  tableSizeId: TableSizeId;
  tableBrandId?: TableBrandId;
  clothColorId: ClothColorId;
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
}

export interface Drill {
  id: string;
  name: string;
  category: 'Stroke' | 'Cue Ball Control' | 'Cut Shots' | 'Banks' | 'Patterns';
  difficulty: DrillDifficulty;
  summary: string;
  passCriteria: string;
  recommendedSize?: TableSizeId;
  steps: DrillStep[];
}

export interface DrillProgress {
  made: number;
  missed: number;
  streak: number;
  bestStreak: number;
}

// ---------- Real Physics Shot Simulation Types ----------

export interface SimBallKeyframe {
  id: string;
  ballType: BallType;
  u: number;
  v: number;
  pocketed: boolean;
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
  points: FeltPoint[];
}

export interface SimSoundEvent {
  t: number;
  kind: 'cue' | 'ball' | 'cushion' | 'pocket';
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
}
