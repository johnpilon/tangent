export type BallType =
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

export type AnnotationColor =
  | '#f8fafc' // Chalk White
  | '#fbbf24' // Gold / Object Path
  | '#38bdf8' // Sky Cyan / Cue Path
  | '#34d399' // Emerald / Target
  | '#fb7185' // Rose / Danger
  | '#fb923c'; // Amber / Bank

interface AnnotationBase {
  id: string;
  color: string;
  locked?: boolean;
}

export interface LineAnnotation extends AnnotationBase {
  type: 'line';
  /** 2+ points: supports single lines and multi-rail bounce paths */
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
  /** Radii in normalized felt-width (rx) and felt-height (ry) units */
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
  speed: CueSpeed;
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

export type TableSizeId = '7ft' | '8ft' | '9ft';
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
