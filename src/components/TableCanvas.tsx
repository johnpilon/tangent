import { useBackDismiss } from '@/lib/back-stack';
import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import brunswickClothPng from '@/assets/tables/brunswick-cloth.png';
import brunswickRailsPng from '@/assets/tables/brunswick-rails.png';
import type {
  Annotation,
  BallStyleId,
  BallType,
  ClothColorId,
  CueSpeed,
  CueTipState,
  FeltPoint,
  PlacedBall,
  ShotSimulationResult,
  StrokeStyle,
  TableBrandId,
  TablePoint,
  TableSizeId,
  TextAnnotation,
  ToolMode,
} from '@/types/tangent';
import {
  CLOTH_COLORS,
  feltToDiamondCoords,
  feltToTablePx,
  getBallRadiusPx,
  SNOOKER_SPOTS,
  SPOTS,
  TABLE_ARTWORK,
  TABLE_BRANDS,
  TABLE_SIZES,
  tablePxToFelt,
} from '@/lib/table-spec';
import { resolveDraggedBallPx } from '@/lib/ball-placement';
import { cueAxis, cueTipGap, sampleCueDrag, type CueIntent, type CuePull } from '@/lib/cue-stroke';
import { usePocketOverlay } from '@/lib/pocket-art';
import { stopFling } from '@/lib/game';
import { getSpeedColor, hitTestAnnotation, snapTablePoint } from '@/lib/geometry';
import type { DrillScanGrade } from '@/lib/table-scanner';
import Ball from './Ball';
import {
  moveAnnotationNode,
  translateAnnotation,
  type AnnotationNode,
} from '@/lib/annotation-edit';
import DiagramLayer, {
  AnnotationHandles,
  DiagramMarkerDefs,
  MultiPointCuePreview,
  type DraftAnnotationPreview,
} from './DiagramLayer';

export interface TableCanvasHandle {
  clientToFelt: (clientX: number, clientY: number) => FeltPoint | null;
  isClientOverTable: (clientX: number, clientY: number) => boolean;
  getSvgElement: () => SVGSVGElement | null;
  resetView: () => void;
  zoomBy: (factor: number) => void;
}

interface TableCanvasProps {
  balls: readonly PlacedBall[];
  annotations: readonly Annotation[];
  guideAnnotations?: readonly Annotation[];
  showGuide?: boolean;
  tableSizeId: TableSizeId;
  tableBrandId: TableBrandId;
  clothColorId: ClothColorId;
  ballStyleId: BallStyleId;
  isPortrait: boolean;
  showDiamondGrid: boolean;
  snapEnabled: boolean;
  toolMode: ToolMode;
  drawColor: string;
  drawStrokeStyle: StrokeStyle;
  drawArrowEnd: boolean;
  curveBendFactor?: number;
  selectedAnnotationId: string | null;
  isOverRemoveZone: boolean;
  /** Shot Lab physics props */
  aimTargetFelt: FeltPoint | null;
  cueTip: CueTipState;
  liveSimPreview: ShotSimulationResult | null;
  /** A ball being carried in from the tray: drawn at the exact spot it will land on */
  dropGhost?: { ballType: PlacedBall['ballType']; u: number; v: number } | null;
  /** How much of the predicted and replayed ball paths to draw (default: everything) */
  pathMode?: 'full' | 'aim' | 'off';
  replaySimulation: ShotSimulationResult | null;
  replayTime: number;
  /** Camera scan real-to-virtual crossfade props */
  scanOverlayUrl?: string | null;
  scanOverlayOpacity?: number;
  scanOverlayAnimated?: boolean;
  drillScanGrade?: DrillScanGrade | null;
  /** Match mode: Call Pocket interactive targets, Ball-in-Hand zone, and target highlights */
  callPocketRequired?: boolean;
  calledPocketId?: string | null;
  onCallPocket?: (pocketId: string) => void;
  ballInHand?: 'none' | 'kitchen' | 'anywhere';
  targetBallTypes?: readonly BallType[];
  matchLockBalls?: boolean;
  onAimChange: (felt: FeltPoint) => void;
  /** Sync shot power when dragging the transparent aim reticle closer/farther from the cue ball */
  onAimPowerChange?: (speed: CueSpeed, speedFine: number) => void;
  cuePull: CuePull | null;
  onCuePullChange: (pull: CuePull | null) => void;
  onCueStrike: (speedFine: number) => void;
  onSelectAnnotation: (id: string | null) => void;
  onBallDragStart: () => void;
  onBallMove: (ballId: string, felt: FeltPoint) => void;
  onBallDragMoveClient: (clientX: number, clientY: number) => void;
  onBallDragEndClient: (ballId: string, clientX: number, clientY: number) => void;
  onBallTap?: (id: string) => void;
  onPlaceTap?: (pt: FeltPoint) => void;
  onBallRemove: (ballId: string) => void;
  onAddAnnotation: (ann: Annotation) => void;
  onUpdateAnnotation: (id: string, updater: (ann: Annotation) => Annotation, recordUndo?: boolean) => void;
  onDeleteAnnotation: (id: string) => void;
  onRequestTextInput: (felt: FeltPoint) => void;
  onEditTextAnnotation?: (ann: TextAnnotation) => void;
  onZoomChange?: (zoom: number) => void;
  onInteractingChange?: (active: boolean) => void;
}

interface BallDragState {
  ballId: string;
  pointerId: number;
  grabOffsetPx: TablePoint;
  lastPx: TablePoint;
  /** Lifted by a long press in a draw / shoot mode: the stage (not the ball) follows the finger */
  viaStage?: boolean;
  isTouch?: boolean;
  startClient?: { x: number; y: number };
  maxTravel?: number;
}

/** Press-and-hold on a ball or markup item, waiting to see if it becomes a "lift and drag" */
interface HoldState {
  pointerId: number;
  timer: ReturnType<typeof setTimeout>;
  startClient: { x: number; y: number };
  lastClient: { x: number; y: number };
  isTouch: boolean;
  target: { kind: 'ball'; ballId: string } | { kind: 'annotation'; id: string };
  /** Shoot mode: where the aim was before this press nudged it */
  prevAim: FeltPoint | null;
}

/** Dragging a whole markup item across the cloth */
interface AnnotationDragState {
  id: string;
  pointerId: number;
  startPx: TablePoint;
  startClient: { x: number; y: number };
  original: Annotation;
  moved: boolean;
  wasAlreadySelected: boolean;
  /** Came from a long press in a draw / shoot mode (a release never opens the label editor) */
  lifted: boolean;
}

/** Dragging one handle of the selected markup item */
interface NodeDragState {
  id: string;
  pointerId: number;
  node: AnnotationNode;
  original: Annotation;
  /** Handle position minus finger position at the grab, so nothing jumps */
  grabOffsetPx: TablePoint;
}

/** How long a still press takes to lift an item (aiming presses linger, so Shoot waits longer) */
const HOLD_MS_DRAW = 420;
const HOLD_MS_SHOOT = 560;
/** Finger travel (CSS px) that turns a press into a drag instead of a hold */
const HOLD_SLOP_CSS = 9;

/**
 * FPS-style dynamic DPI curve for cue-butt steering (finger speed in CSS px/ms):
 * - <= STEER_FINE_SPEED: low-DPI sniper mode (STEER_FINE_GAIN) for sub-degree aiming
 * - STEER_FINE_SPEED .. STEER_NATURAL_SPEED: smooth ramp up to 1:1 tracking
 * - STEER_NATURAL_SPEED .. STEER_FLICK_SPEED: accelerates up to STEER_FLICK_GAIN for fast swings
 */
const STEER_FINE_SPEED = 0.06;
const STEER_NATURAL_SPEED = 0.30;
const STEER_FLICK_SPEED = 0.95;
const STEER_FINE_GAIN = 0.18;
const STEER_FLICK_GAIN = 1.65;
/** A finger that moved no further than this in its last moments was resting, not aiming */
const LIFT_SETTLE_MS = 110;
const LIFT_WOBBLE_PX = 10;

/** Map aim-reticle distance from cue ball (fraction of felt width) -> shot power [1.0 .. 5.0] */
const RETICLE_POWER_MIN_DIST = 0.12;
const RETICLE_POWER_MAX_DIST = 0.62;

function reticleDistToPower(distFrac: number): { speed: CueSpeed; speedFine: number } {
  const t = Math.max(
    0,
    Math.min(1, (distFrac - RETICLE_POWER_MIN_DIST) / (RETICLE_POWER_MAX_DIST - RETICLE_POWER_MIN_DIST))
  );
  const speedFine = Number((1 + t * 4).toFixed(2));
  const speed = Math.max(1, Math.min(5, Math.round(speedFine))) as CueSpeed;
  return { speed, speedFine };
}

function clampAimFelt(pt: FeltPoint): FeltPoint {
  return {
    u: Math.max(-0.025, Math.min(1.025, pt.u)),
    v: Math.max(-0.025, Math.min(1.025, pt.v)),
  };
}

interface DrawGestureState {
  pointerId: number;
  mode: ToolMode;
  startFelt: FeltPoint;
  startPx: TablePoint;
  lastPx: TablePoint;
  freehandPoints: FeltPoint[];
  startBallId?: string;
}

export const TABLE_ASSET_SRCS = {
  cloth: brunswickClothPng,
  rails: brunswickRailsPng,
};

export type RenderedBall = PlacedBall & { z?: number };

/** Smoothly interpolate 3D ball positions (u, v, z) from recorded 60fps physics keyframes at any time t */
function sampleReplayBalls(sim: ShotSimulationResult, t: number): RenderedBall[] {
  const { frames } = sim;
  if (frames.length === 0) return sim.finalBalls;
  if (t <= frames[0].t) {
    return frames[0].balls
      .filter((b) => !(b.pocketed || b.offTable))
      .map((b) => ({ id: b.id, ballType: b.ballType, u: b.u, v: b.v, z: b.z ?? 0 }));
  }
  const lastFrame = frames[frames.length - 1];
  if (t >= lastFrame.t) {
    return lastFrame.balls
      .filter((b) => !(b.pocketed || b.offTable))
      .map((b) => ({ id: b.id, ballType: b.ballType, u: b.u, v: b.v, z: b.z ?? 0 }));
  }

  // Binary search for bracketing frames
  let lo = 0;
  let hi = frames.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t <= t) lo = mid;
    else hi = mid;
  }

  const f0 = frames[lo];
  const f1 = frames[hi];
  const alpha = f1.t > f0.t ? Math.max(0, Math.min(1, (t - f0.t) / (f1.t - f0.t))) : 0;

  const result: RenderedBall[] = [];
  for (let i = 0; i < f0.balls.length; i++) {
    const b0 = f0.balls[i];
    const b1 = f1.balls[i];
    if (b0.pocketed || b0.offTable) continue;
    if (b1 && (b1.pocketed || b1.offTable) && alpha > 0.5) continue;
    const z0 = b0.z ?? 0;
    const z1 = b1?.z ?? 0;
    result.push({
      id: b0.id,
      ballType: b0.ballType,
      u: b1 ? b0.u + (b1.u - b0.u) * alpha : b0.u,
      v: b1 ? b0.v + (b1.v - b0.v) * alpha : b0.v,
      z: z0 + (z1 - z0) * alpha,
    });
  }
  return result;
}

const TableCanvas = forwardRef<TableCanvasHandle, TableCanvasProps>(function TableCanvas(
  {
    balls,
    annotations,
    guideAnnotations = [],
    showGuide = true,
    tableSizeId,
    tableBrandId,
    clothColorId,
    ballStyleId,
    isPortrait,
    showDiamondGrid,
    snapEnabled,
    toolMode,
    drawColor,
    drawStrokeStyle,
    drawArrowEnd,
    curveBendFactor = 0.24,
    selectedAnnotationId,
    isOverRemoveZone,
    aimTargetFelt,
    cueTip,
    liveSimPreview,
    dropGhost = null,
    pathMode = 'full',
    replaySimulation,
    replayTime,
    scanOverlayUrl,
    scanOverlayOpacity = 0,
    scanOverlayAnimated = false,
    drillScanGrade,
    callPocketRequired = false,
    calledPocketId = null,
    onCallPocket,
    ballInHand = 'none',
    targetBallTypes,
    matchLockBalls = false,
    onAimChange,
    onAimPowerChange,
    cuePull,
    onCuePullChange,
    onCueStrike,
    onSelectAnnotation,
    onBallDragStart,
    onBallMove,
    onBallDragMoveClient,
    onBallDragEndClient,
    onBallTap,
    onPlaceTap,
    onBallRemove,
    onAddAnnotation,
    onUpdateAnnotation,
    onDeleteAnnotation,
    onRequestTextInput,
    onEditTextAnnotation,
    onZoomChange,
    onInteractingChange,
  },
  ref
) {
  const stageRef = useRef<HTMLDivElement>(null);
  useEffect(() => stopFling(stageRef.current), []);
  const tableRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const feltClipId = `tangent-felt-clip-${useId()}`;
  // Bar-box and snooker pockets are painted over the stock artwork (null for 8ft / 9ft)
  const pocketOverlayUrl = usePocketOverlay(brunswickClothPng, brunswickRailsPng, tableSizeId);

  const [stageSize, setStageSize] = useState({ width: 1200, height: 640 });
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [draggedBallId, setDraggedBallId] = useState<string | null>(null);
  const [dragStagePos, setDragStagePos] = useState<{ x: number; y: number } | null>(null);
  const [draftPreview, setDraftPreview] = useState<DraftAnnotationPreview | null>(null);
  const [cueChainPoints, setCueChainPoints] = useState<FeltPoint[]>([]);
  const [cueChainCursor, setCueChainCursor] = useState<FeltPoint | null>(null);
  const [eraserCursorPx, setEraserCursorPx] = useState<TablePoint | null>(null);

  useBackDismiss(cueChainPoints.length > 0, () => {
    setCueChainPoints([]);
    setCueChainCursor(null);
  });
  const ballsRef = useRef(balls);
  ballsRef.current = balls;
  const annotationsRef = useRef(annotations);
  annotationsRef.current = annotations;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const panRef = useRef(pan);
  panRef.current = pan;

  const tappedBall = useRef<string | null>(null);
  const ballDragRef = useRef<BallDragState | null>(null);
  /** Invisible rect over the cloth: its client box tells a drag where the near cushion is */
  const feltBoxRef = useRef<SVGRectElement>(null);
  const drawGestureRef = useRef<DrawGestureState | null>(null);
  const aimDraggingRef = useRef<number | null>(null);
  /** What the cue stick looks like right now, for telling a grab of the stick from a touch on the cloth */
  const cueGrabInfoRef = useRef<{
    cPx: TablePoint;
    tPx: TablePoint;
    tip: TablePoint;
    stickLen: number;
    ballRadiusPx: number;
  } | null>(null);
  const cueBodyRef = useRef<SVGGElement>(null);
  const strikeRef = useRef<Animation | null>(null);
  // The first deliberate movement chooses between pivoting and pulling the cue.
  const aimSteerRef = useRef<{
    pointerId: number;
    axis: ReturnType<typeof cueAxis>;
    intent: CueIntent;
    armed: boolean;
    aimLen: number;
    startClient: { x: number; y: number };
    /** Geared steering: where the stick points now, and the last finger sample */
    stickAngle: number;
    lastFingerAngle: number;
    lastClient: { x: number; y: number };
    lastT: number;
    smoothSpeed: number;
  } | null>(null);
  /** True when the user specifically grabbed the transparent aim reticle to adjust aim + power */
  const aimReticleDragRef = useRef<number | null>(null);
  const [draggingReticle, setDraggingReticle] = useState(false);
  /** Recent aim samples of the drag in progress, for undoing the wobble of a lifting thumb */
  const aimTrailRef = useRef<Array<{ t: number; x: number; y: number; aim: FeltPoint }>>([]);
  const nodeDragRef = useRef<NodeDragState | null>(null);
  const annDragRef = useRef<AnnotationDragState | null>(null);
  const holdRef = useRef<HoldState | null>(null);
  const [activeNode, setActiveNode] = useState<AnnotationNode | null>(null);
  const [nodeSnap, setNodeSnap] = useState<{ px: TablePoint; kind: 'ball' | 'pocket' } | null>(null);
  const [liftPulse, setLiftPulse] = useState<{ px: TablePoint; key: number } | null>(null);
  /** A ball under a finger or the mouse button: it reads as picked up before it has moved */
  const [heldBallId, setHeldBallId] = useState<string | null>(null);
  /** A still press on a ball or markup item that is on its way to lifting it */
  const [holdCue, setHoldCue] = useState<{ px: TablePoint; ms: number; key: number } | null>(null);
  /** The markup item being carried across the cloth */
  const [liftedAnnId, setLiftedAnnId] = useState<string | null>(null);
  /** Mouse only: the pointer rests on markup that a press would pick up */
  const [hoverMovable, setHoverMovable] = useState(false);
  const eraserDraggingRef = useRef<number | null>(null);
  const erasedIdsThisStrokeRef = useRef<Set<string>>(new Set());

  const placeTap = useRef<{ pointer: number; x: number; y: number } | null>(null);
  const activeTouchPointers = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStartRef = useRef<{
    dist: number;
    zoom: number;
    pan: { x: number; y: number };
    midX: number;
    midY: number;
  } | null>(null);
  const singlePanRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startPan: { x: number; y: number };
  } | null>(null);

  const cancelCue = useCallback(() => {
    if (!aimSteerRef.current && !strikeRef.current) return;
    aimSteerRef.current = null;
    aimDraggingRef.current = null;
    aimTrailRef.current = [];
    strikeRef.current?.cancel();
    strikeRef.current = null;
    onCuePullChange(null);
    onInteractingChange?.(false);
  }, [onCuePullChange, onInteractingChange]);

  useEffect(() => {
    if (toolMode !== 'shoot' || replaySimulation) return;
    const interrupt = (e: PointerEvent) => {
      // A second finger can land on a ball or outside the stage, too.
      if (aimSteerRef.current && aimSteerRef.current.pointerId !== e.pointerId) cancelCue();
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || (!aimSteerRef.current && !strikeRef.current)) return;
      e.preventDefault(); // Keep Shoot mode open when putting the cue down.
      cancelCue();
    };
    const blur = () => {
      activeTouchPointers.current.clear();
      pinchStartRef.current = null;
      cancelCue();
    };
    window.addEventListener('pointerdown', interrupt, true);
    window.addEventListener('keydown', escape, true);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('pointerdown', interrupt, true);
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('blur', blur);
      cancelCue();
    };
  }, [balls, cancelCue, cueTip, isPortrait, replaySimulation, tableSizeId, toolMode]);

  const releaseCue = useCallback((power: number | null) => {
    const finish = () => {
      strikeRef.current = null;
      onCuePullChange(null);
      onInteractingChange?.(false);
      if (power != null) onCueStrike(power);
    };
    const body = cueBodyRef.current;
    const grab = cueGrabInfoRef.current;
    if (power == null || !body?.animate || !grab || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      finish();
      return;
    }
    // Move the shaft, shadow and tip together. Start physics and sound at contact.
    const dx = grab.cPx.x - grab.tip.x;
    const dy = grab.cPx.y - grab.tip.y;
    const travel = 1 - grab.ballRadiusPx / Math.hypot(dx, dy);
    const strike = body.animate(
      [{ transform: 'translate(0, 0)' }, { transform: `translate(${dx * travel}px, ${dy * travel}px)` }],
      { duration: 130 - 9 * power, easing: 'ease-in', fill: 'forwards' }
    );
    strikeRef.current = strike;
    strike.onfinish = () => {
      if (strikeRef.current === strike) finish();
    };
  }, [onCuePullChange, onCueStrike, onInteractingChange]);

  useEffect(() => {
    onZoomChange?.(zoom);
  }, [zoom, onZoomChange]);

  useEffect(() => {
    if (toolMode !== 'cue-path') {
      setCueChainPoints([]);
      setCueChainCursor(null);
    }
    if (toolMode !== 'eraser') {
      setEraserCursorPx(null);
      eraserDraggingRef.current = null;
      erasedIdsThisStrokeRef.current.clear();
    }
    setDraftPreview(null);
  }, [toolMode]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const update = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) setStageSize({ width: r.width, height: r.height });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    window.addEventListener('resize', update);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', update);
    };
  }, []);

  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [isPortrait]);

  const padX = stageSize.width >= 768 ? 20 : 2;
  const padY = stageSize.width >= 768 ? 14 : 4;
  const availW = Math.max(180, stageSize.width - padX * 2);
  const availH = Math.max(180, stageSize.height - padY * 2);

  let tableCssWidth: number;
  let tableCssHeight: number;
  if (isPortrait) {
    tableCssWidth = Math.min(availH, availW * TABLE_ARTWORK.aspectRatio);
    tableCssHeight = tableCssWidth / TABLE_ARTWORK.aspectRatio;
  } else {
    tableCssWidth = Math.min(availW, availH * TABLE_ARTWORK.aspectRatio);
    tableCssHeight = tableCssWidth / TABLE_ARTWORK.aspectRatio;
  }

  const clientToTablePx = useCallback(
    (clientX: number, clientY: number): TablePoint => {
      const container = tableRef.current;
      if (!container) return { x: TABLE_ARTWORK.width / 2, y: TABLE_ARTWORK.height / 2 };
      const rect = container.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) {
        return { x: TABLE_ARTWORK.width / 2, y: TABLE_ARTWORK.height / 2 };
      }
      const sx = (clientX - rect.left) / rect.width;
      const sy = (clientY - rect.top) / rect.height;
      const nx = isPortrait ? 1 - sy : sx;
      const ny = isPortrait ? sx : sy;
      return {
        x: nx * TABLE_ARTWORK.width,
        y: ny * TABLE_ARTWORK.height,
      };
    },
    [isPortrait]
  );

  useImperativeHandle(
    ref,
    () => ({
      clientToFelt: (clientX: number, clientY: number) => {
        if (!tableRef.current) return null;
        return tablePxToFelt(clientToTablePx(clientX, clientY));
      },
      isClientOverTable: (clientX: number, clientY: number) => {
        const rect = tableRef.current?.getBoundingClientRect();
        if (!rect) return false;
        const m = 20;
        return (
          clientX >= rect.left - m &&
          clientX <= rect.right + m &&
          clientY >= rect.top - m &&
          clientY <= rect.bottom + m
        );
      },
      getSvgElement: () => svgRef.current,
      resetView: () => {
        setZoom(1);
        setPan({ x: 0, y: 0 });
      },
      zoomBy: (factor: number) => {
        setZoom((z) => {
          const next = Math.max(1, Math.min(3.5, Number((z * factor).toFixed(2))));
          if (next === 1) setPan({ x: 0, y: 0 });
          return next;
        });
      },
    }),
    [clientToTablePx]
  );

  const handleWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    if (!e.ctrlKey && !e.metaKey && zoomRef.current === 1) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.14 : 0.88;
    setZoom((z) => {
      const next = Math.max(1, Math.min(3.5, Number((z * factor).toFixed(3))));
      if (next === 1) setPan({ x: 0, y: 0 });
      return next;
    });
  }, []);

  // ---------- Ball Drag Handlers ----------

  const handleBallPointerDown = useCallback(
    (e: React.PointerEvent<SVGGElement>, ball: PlacedBall) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (replaySimulation) return;

      if (toolMode === 'eraser') {
        e.preventDefault();
        e.stopPropagation();
        onBallRemove(ball.id);
        return;
      }

      // Any ball drags in Balls mode, and the cue ball in Shoot mode (in Match mode, only with Ball in Hand)
      const canDragBall = matchLockBalls
        ? ball.ballType === 'cue' && (ballInHand === 'kitchen' || ballInHand === 'anywhere')
        : toolMode === 'move' || (toolMode === 'shoot' && ball.ballType === 'cue');
      if (!canDragBall) return;

      e.preventDefault();
      e.stopPropagation();
      onSelectAnnotation(null);

      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }

      const pointerPx = clientToTablePx(e.clientX, e.clientY);
      const ballPx = feltToTablePx({ u: ball.u, v: ball.v });
      const stageRect = stageRef.current?.getBoundingClientRect();
      if (stageRect) {
        setDragStagePos({ x: e.clientX - stageRect.left, y: e.clientY - stageRect.top });
      }

      tappedBall.current = null;
      ballDragRef.current = {
        ballId: ball.id,
        pointerId: e.pointerId,
        grabOffsetPx: { x: ballPx.x - pointerPx.x, y: ballPx.y - pointerPx.y },
        lastPx: ballPx,
        isTouch: e.pointerType === 'touch',
        startClient: { x: e.clientX, y: e.clientY },
        maxTravel: 0,
      };
      setHeldBallId(ball.id);
      if (!onBallTap) {
        setDraggedBallId(ball.id);
        onInteractingChange?.(true);
        onBallDragStart();
      }
    },
    [ballInHand, clientToTablePx, matchLockBalls, onBallTap, onBallDragStart, onBallRemove, onInteractingChange, onSelectAnnotation, replaySimulation, toolMode]
  );

  /** Shared by the ball's own drag (Move mode) and a long-press lift handled by the stage */
  const applyBallDragMove = useCallback(
    (drag: BallDragState, clientX: number, clientY: number) => {
      onBallDragMoveClient(clientX, clientY);
      // Track 1:1 with the finger with zero artificial upward shift (so dragging downward
      // NEVER jumps upward first!). The 2.5x magnifier loupe floats cleanly above the fingertip
      // showing the exact landing spot underneath, paired with an outer halo around the ball.
      const stageRect = stageRef.current?.getBoundingClientRect();
      if (stageRect) {
        setDragStagePos({ x: clientX - stageRect.left, y: clientY - stageRect.top });
      }
      const pointerPx = clientToTablePx(clientX, clientY);
      const desiredPx: TablePoint = {
        x: pointerPx.x + drag.grabOffsetPx.x,
        y: pointerPx.y + drag.grabOffsetPx.y,
      };
      if (matchLockBalls && ballInHand === 'kitchen') {
        const lineU = tableSizeId === '12ft-snooker' ? SNOOKER_SPOTS.baulkU : SPOTS.headSpot.u;
        const maxKitchenX = TABLE_ARTWORK.felt.left + lineU * TABLE_ARTWORK.felt.width;
        desiredPx.x = Math.min(desiredPx.x, maxKitchenX);
      }
      const obstacles = ballsRef.current
        .filter((b) => b.id !== drag.ballId)
        .map((b) => feltToTablePx({ u: b.u, v: b.v }));
      let resolvedPx = resolveDraggedBallPx(drag.lastPx, desiredPx, obstacles, tableSizeId);
      if (matchLockBalls && ballInHand === 'kitchen') {
        const lineU = tableSizeId === '12ft-snooker' ? SNOOKER_SPOTS.baulkU : SPOTS.headSpot.u;
        const maxKitchenX = TABLE_ARTWORK.felt.left + lineU * TABLE_ARTWORK.felt.width;
        if (resolvedPx.x > maxKitchenX) {
          resolvedPx = resolveDraggedBallPx(
            drag.lastPx,
            { x: maxKitchenX, y: resolvedPx.y },
            obstacles,
            tableSizeId
          );
        }
      }
      drag.lastPx = resolvedPx;
      onBallMove(drag.ballId, tablePxToFelt(resolvedPx));
    },
    [ballInHand, clientToTablePx, matchLockBalls, onBallDragMoveClient, onBallMove, tableSizeId]
  );

  const handleBallPointerMove = useCallback(
    (e: React.PointerEvent<SVGGElement>, ballId: string) => {
      const drag = ballDragRef.current;
      if (!drag || drag.ballId !== ballId || drag.pointerId !== e.pointerId) return;

      e.preventDefault();
      e.stopPropagation();
      if (onBallTap && drag.startClient && !drag.maxTravel) {
        const distance = Math.hypot(e.clientX - drag.startClient.x, e.clientY - drag.startClient.y);
        if (distance < 5) return;
        drag.maxTravel = distance;
        setDraggedBallId(ballId);
        onInteractingChange?.(true);
        onBallDragStart();
      }
      applyBallDragMove(drag, e.clientX, e.clientY);
    },
    [applyBallDragMove, onBallDragStart, onBallTap, onInteractingChange]
  );

  const finishBallDrag = useCallback(
    (e: React.PointerEvent<SVGGElement>, ballId: string) => {
      const drag = ballDragRef.current;
      if (!drag || drag.ballId !== ballId || drag.pointerId !== e.pointerId) return;

      e.preventDefault();
      e.stopPropagation();
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }

      ballDragRef.current = null;
      setHeldBallId(null);
      setDraggedBallId(null);
      setDragStagePos(null);
      onInteractingChange?.(false);
      if (onBallTap && !drag.maxTravel) {
        // Wait for click. Opening a dialog on pointerup lets the synthetic
        // touch click fall through onto its backdrop or a different ball.
        if (e.type === 'pointerup') tappedBall.current = ballId;
        return;
      }
      onBallDragEndClient(ballId, e.clientX, e.clientY);
    },
    [onBallDragEndClient, onBallTap, onInteractingChange]
  );

  // ---------- Long-Press Lift (any mode) + Markup Handles ----------

  const cancelHold = useCallback(() => {
    setHoldCue((cue) => (cue ? null : cue));
    const hold = holdRef.current;
    if (!hold) return;
    clearTimeout(hold.timer);
    holdRef.current = null;
  }, []);

  /** The still press has lasted long enough: drop whatever it had started and pick the item up */
  const fireHold = useCallback(() => {
    const hold = holdRef.current;
    if (!hold) return;
    holdRef.current = null;
    setHoldCue(null);

    const { x: clientX, y: clientY } = hold.lastClient;
    const pointerPx = clientToTablePx(clientX, clientY);

    const liftBall =
      hold.target.kind === 'ball'
        ? ballsRef.current.find((b) => hold.target.kind === 'ball' && b.id === hold.target.ballId)
        : undefined;
    const liftAnn =
      hold.target.kind === 'annotation'
        ? annotationsRef.current.find(
            (a) => hold.target.kind === 'annotation' && a.id === hold.target.id
          )
        : undefined;
    if (!liftBall && !liftAnn) return;

    // Abandon the line / aim this press had begun
    drawGestureRef.current = null;
    setDraftPreview(null);
    if (aimDraggingRef.current === hold.pointerId) {
      aimDraggingRef.current = null;
      aimSteerRef.current = null;
      if (hold.prevAim) onAimChange(hold.prevAim);
    }

    try {
      navigator.vibrate?.(12);
    } catch {
      // ignore
    }
    onInteractingChange?.(true);

    if (liftBall) {
      const ballPx = feltToTablePx({ u: liftBall.u, v: liftBall.v });
      setLiftPulse({ px: ballPx, key: Date.now() });
      const stageRect = stageRef.current?.getBoundingClientRect();
      if (stageRect) {
        setDragStagePos({ x: clientX - stageRect.left, y: clientY - stageRect.top });
      }
      ballDragRef.current = {
        ballId: liftBall.id,
        pointerId: hold.pointerId,
        grabOffsetPx: { x: ballPx.x - pointerPx.x, y: ballPx.y - pointerPx.y },
        lastPx: ballPx,
        viaStage: true,
        isTouch: hold.isTouch,
        startClient: { x: clientX, y: clientY },
        maxTravel: 0,
      };
      setDraggedBallId(liftBall.id);
      onSelectAnnotation(null);
      onBallDragStart();
      return;
    }

    if (liftAnn) {
      setLiftPulse({ px: pointerPx, key: Date.now() });
      setLiftedAnnId(liftAnn.id);
      annDragRef.current = {
        id: liftAnn.id,
        pointerId: hold.pointerId,
        startPx: pointerPx,
        startClient: { x: clientX, y: clientY },
        original: liftAnn,
        moved: false,
        wasAlreadySelected: false,
        lifted: true,
      };
      onSelectAnnotation(liftAnn.id);
    }
  }, [clientToTablePx, onAimChange, onBallDragStart, onInteractingChange, onSelectAnnotation]);

  const fireHoldRef = useRef(fireHold);
  fireHoldRef.current = fireHold;

  /** Start watching a press: if it rests on a ball or markup item it may become a lift */
  const armHold = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, rawPx: TablePoint, holdMs: number) => {
      cancelHold();
      const reach = getBallRadiusPx(tableSizeId) * 1.5;
      let target: HoldState['target'] | null = null;
      let cuePx = rawPx;
      let best = reach;
      for (const b of ballsRef.current) {
        const p = feltToTablePx({ u: b.u, v: b.v });
        const d = Math.hypot(p.x - rawPx.x, p.y - rawPx.y);
        if (d <= best) {
          best = d;
          target = { kind: 'ball', ballId: b.id };
          cuePx = p;
        }
      }
      if (!target) {
        const hit = hitTestAnnotation(rawPx, annotationsRef.current, tableSizeId, 34);
        if (hit) target = { kind: 'annotation', id: hit.id };
      }
      if (!target) return;
      setHoldCue({ px: cuePx, ms: holdMs, key: Date.now() });
      holdRef.current = {
        pointerId: e.pointerId,
        timer: setTimeout(() => fireHoldRef.current(), holdMs),
        startClient: { x: e.clientX, y: e.clientY },
        lastClient: { x: e.clientX, y: e.clientY },
        isTouch: e.pointerType === 'touch',
        target,
        prevAim: aimTargetFelt ?? null,
      };
    },
    [aimTargetFelt, cancelHold, tableSizeId]
  );

  useEffect(() => cancelHold, [cancelHold]);

  useEffect(() => {
    if (!liftPulse) return;
    const timer = setTimeout(() => setLiftPulse(null), 520);
    return () => clearTimeout(timer);
  }, [liftPulse]);

  const handleStartDragNode = useCallback(
    (e: React.PointerEvent<SVGCircleElement>, id: string, node: AnnotationNode) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const original = annotationsRef.current.find((a) => a.id === id);
      if (!original) return;
      e.preventDefault();
      e.stopPropagation();
      cancelHold();
      const pointerPx = clientToTablePx(e.clientX, e.clientY);
      const handlePx = {
        x: Number(e.currentTarget.getAttribute('cx')),
        y: Number(e.currentTarget.getAttribute('cy')),
      };
      nodeDragRef.current = {
        id,
        pointerId: e.pointerId,
        node,
        original,
        grabOffsetPx: { x: handlePx.x - pointerPx.x, y: handlePx.y - pointerPx.y },
      };
      setActiveNode(node);
      try {
        stageRef.current?.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      onInteractingChange?.(true);
      onUpdateAnnotation(id, (ann) => ann, true);
    },
    [cancelHold, clientToTablePx, onInteractingChange, onUpdateAnnotation]
  );

  // ---------- Stage Pointer Handlers ----------

  const buildDraftForGesture = useCallback(
    (
      gesture: DrawGestureState,
      endFelt: FeltPoint,
      snapPx?: TablePoint,
      snapKind?: 'ball' | 'pocket'
    ): DraftAnnotationPreview | null => {
      const id = `draft-${gesture.mode}`;
      switch (gesture.mode) {
        case 'object-line':
          return {
            annotation: {
              id,
              type: 'line',
              points: [gesture.startFelt, endFelt],
              strokeStyle: drawStrokeStyle,
              arrowEnd: drawArrowEnd,
              width: 3.4,
              color: drawColor,
            },
            snapPx,
            snapKind,
          };
        case 'cue-path':
          return {
            annotation: {
              id,
              type: 'line',
              points: [gesture.startFelt, endFelt],
              strokeStyle: drawStrokeStyle === 'solid' ? 'dashed' : drawStrokeStyle,
              arrowEnd: drawArrowEnd,
              width: 3,
              color: drawColor,
            },
            snapPx,
            snapKind,
          };
        case 'curve': {
          const sPx = feltToTablePx(gesture.startFelt);
          const ePx = feltToTablePx(endFelt);
          const dx = ePx.x - sPx.x;
          const dy = ePx.y - sPx.y;
          const len = Math.hypot(dx, dy) || 1;
          const offset = Math.min(260, len * curveBendFactor);
          const midPx = {
            x: (sPx.x + ePx.x) / 2 - (dy / len) * offset,
            y: (sPx.y + ePx.y) / 2 + (dx / len) * offset,
          };
          return {
            annotation: {
              id,
              type: 'curve',
              start: gesture.startFelt,
              control: tablePxToFelt(midPx),
              end: endFelt,
              strokeStyle: drawStrokeStyle,
              arrowEnd: drawArrowEnd,
              width: 3.2,
              color: drawColor,
            },
            snapPx,
            snapKind,
          };
        }
        case 'ghost': {
          const cueBall = ballsRef.current.find((b) => b.ballType === 'cue');
          return {
            annotation: {
              id,
              type: 'ghost',
              objectPos: gesture.startFelt,
              targetPos: endFelt,
              cuePos: cueBall ? { u: cueBall.u, v: cueBall.v } : undefined,
              showTangent: true,
              color: '#fbbf24',
            },
            snapPx,
            snapKind,
          };
        }
        case 'zone-target':
        case 'zone-danger': {
          const sPx = feltToTablePx(gesture.startFelt);
          const ePx = feltToTablePx(endFelt);
          const rad = Math.max(24, Math.hypot(ePx.x - sPx.x, ePx.y - sPx.y));
          return {
            annotation: {
              id,
              type: 'zone',
              center: gesture.startFelt,
              rx: Number((rad / TABLE_ARTWORK.felt.width).toFixed(4)),
              ry: Number((rad / TABLE_ARTWORK.felt.height).toFixed(4)),
              variant: gesture.mode === 'zone-danger' ? 'danger' : 'target',
              color: gesture.mode === 'zone-danger' ? '#fb7185' : '#34d399',
            },
          };
        }
        case 'freehand':
          return {
            annotation: {
              id,
              type: 'freehand',
              points: gesture.freehandPoints,
              width: 3,
              strokeStyle: drawStrokeStyle,
              color: drawColor,
            },
          };
        default:
          return null;
      }
    },
    [curveBendFactor, drawArrowEnd, drawColor, drawStrokeStyle]
  );

  const commitCueChain = useCallback(() => {
    setCueChainPoints((pts) => {
      if (pts.length >= 2) {
        onAddAnnotation({
          id: `cue-${Date.now()}`,
          type: 'line',
          points: pts,
          strokeStyle: drawStrokeStyle === 'solid' ? 'dashed' : drawStrokeStyle,
          arrowEnd: drawArrowEnd,
          width: 3,
          color: drawColor,
        });
      }
      return [];
    });
    setCueChainCursor(null);
  }, [drawArrowEnd, drawColor, drawStrokeStyle, onAddAnnotation]);

  const handleStagePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;

      if (e.pointerType === 'touch') {
        activeTouchPointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (activeTouchPointers.current.size === 2) {
          placeTap.current = null;
          cancelHold();
          drawGestureRef.current = null;
          singlePanRef.current = null;
          aimDraggingRef.current = null;
          setDraftPreview(null);
          const pts = Array.from(activeTouchPointers.current.values());
          pinchStartRef.current = {
            dist: Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1,
            zoom: zoomRef.current,
            pan: { ...panRef.current },
            midX: (pts[0].x + pts[1].x) / 2,
            midY: (pts[0].y + pts[1].y) / 2,
          };
          return;
        }
      }

      const rawPx = clientToTablePx(e.clientX, e.clientY);

      // Shoot Mode: continuous silky-smooth aiming anywhere on the table!
      if (toolMode === 'shoot') {
        if (replaySimulation) return;
        aimDraggingRef.current = e.pointerId;
        onInteractingChange?.(true);
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // ignore
        }
        // Touching the stick itself grabs it; touching the aim reticle adjusts aim + power;
        // anywhere else on the cloth means "aim here" without changing shot power.
        aimSteerRef.current = null;
        aimReticleDragRef.current = null;
        setDraggingReticle(false);
        const grab = cueGrabInfoRef.current;
        const stage = tableRef.current?.getBoundingClientRect();
        if (grab && stage && stage.width > 0) {
          const cssPerTablePx =
            (isPortrait ? stage.height : stage.width) / TABLE_ARTWORK.width;
          const reach = 26 / Math.max(0.05, cssPerTablePx); // a thumb's width either side
          const reticleReach = 34 / Math.max(0.05, cssPerTablePx);
          const aimDx = grab.tPx.x - grab.cPx.x;
          const aimDy = grab.tPx.y - grab.cPx.y;
          const aimLen = Math.hypot(aimDx, aimDy);
          const ux = aimDx / aimLen;
          const uy = aimDy / aimLen;
          // How far behind the cue ball the touch is (along the stick), and how far off its line
          const relX = rawPx.x - grab.cPx.x;
          const relY = rawPx.y - grab.cPx.y;
          const behind = -(relX * ux + relY * uy);
          const offLine = Math.abs(relX * -uy + relY * ux);
          const buttEnd = Math.hypot(grab.tip.x - grab.cPx.x, grab.tip.y - grab.cPx.y) + grab.stickLen;
          const onStick =
            offLine <= reach && behind >= grab.ballRadiusPx * 1.6 && behind <= buttEnd + reach;
          const onReticle =
            Math.hypot(rawPx.x - grab.tPx.x, rawPx.y - grab.tPx.y) <= reticleReach;
          // A ball lying under the stick is still a ball to aim at
          const onABall = ballsRef.current.some((b) => {
            if (b.ballType === 'cue') return false;
            const p = feltToTablePx({ u: b.u, v: b.v });
            return Math.hypot(p.x - rawPx.x, p.y - rawPx.y) <= grab.ballRadiusPx * 1.7;
          });
          if (onStick && !onABall) {
            const startClient = { x: e.clientX, y: e.clientY };
            aimSteerRef.current = {
              pointerId: e.pointerId,
              axis: cueAxis({ x: ux, y: uy }, isPortrait, startClient, window.innerWidth, window.innerHeight),
              intent: 'pending',
              armed: false,
              aimLen,
              startClient,
              stickAngle: Math.atan2(uy, ux),
              lastFingerAngle: Math.atan2(-relY, -relX),
              lastClient: { x: e.clientX, y: e.clientY },
              lastT: e.timeStamp,
              smoothSpeed: 0,
            };
            onCuePullChange({ distance: 0, speedFine: null });
            // Seed the lift-off filter with the aim as it stands: a thumb that rests on the
            // stick and rolls off it must leave the shot exactly where it was
            aimTrailRef.current = [
              { t: e.timeStamp, x: e.clientX, y: e.clientY, aim: tablePxToFelt(grab.tPx) },
            ];
            return;
          }
          if (onReticle && onAimPowerChange) {
            aimReticleDragRef.current = e.pointerId;
            setDraggingReticle(true);
            aimTrailRef.current = [
              { t: e.timeStamp, x: e.clientX, y: e.clientY, aim: tablePxToFelt(grab.tPx) },
            ];
            return;
          }
        }
        // Rest a finger on a ball or markup item to pick it up without leaving Shoot mode
        if (!matchLockBalls) armHold(e, rawPx, HOLD_MS_SHOOT);
        {
          const aim = clampAimFelt(tablePxToFelt(rawPx));
          aimTrailRef.current = [{ t: e.timeStamp, x: e.clientX, y: e.clientY, aim }];
          onAimChange(aim);
        }
        return;
      }

      if (toolMode === 'eraser') {
        eraserDraggingRef.current = e.pointerId;
        erasedIdsThisStrokeRef.current.clear();
        setEraserCursorPx(rawPx);
        onInteractingChange?.(true);
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // ignore
        }
        const hit = hitTestAnnotation(rawPx, annotationsRef.current, tableSizeId, 44);
        if (hit) {
          erasedIdsThisStrokeRef.current.add(hit.id);
          onDeleteAnnotation(hit.id);
        }
        return;
      }

      if (toolMode === 'move') {
        const hit = hitTestAnnotation(rawPx, annotationsRef.current, tableSizeId, 34);
        if (hit) {
          // Move mode: any markup item drags straight away, no hold needed
          annDragRef.current = {
            id: hit.id,
            pointerId: e.pointerId,
            startPx: rawPx,
            startClient: { x: e.clientX, y: e.clientY },
            original: hit,
            moved: false,
            wasAlreadySelected: selectedAnnotationId === hit.id,
            lifted: false,
          };
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // ignore
          }
          onInteractingChange?.(true);
          onSelectAnnotation(hit.id);
          setLiftedAnnId(hit.id);
          return;
        }
        if (onPlaceTap && !selectedAnnotationId && e.isPrimary) {
          placeTap.current = { pointer: e.pointerId, x: e.clientX, y: e.clientY };
          e.currentTarget.setPointerCapture(e.pointerId);
        }
        onSelectAnnotation(null);
        if (zoomRef.current > 1.01) {
          singlePanRef.current = {
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            startPan: { ...panRef.current },
          };
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // ignore
          }
        }
        return;
      }

      // The selected markup item is already in hand: drag it by its body, no hold needed
      if (selectedAnnotationId && cueChainPoints.length === 0) {
        const selected = annotationsRef.current.find((a) => a.id === selectedAnnotationId);
        if (selected && hitTestAnnotation(rawPx, [selected], tableSizeId, 34)) {
          annDragRef.current = {
            id: selected.id,
            pointerId: e.pointerId,
            startPx: rawPx,
            startClient: { x: e.clientX, y: e.clientY },
            original: selected,
            moved: false,
            wasAlreadySelected: true,
            lifted: false,
          };
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // ignore
          }
          onInteractingChange?.(true);
          setLiftedAnnId(selected.id);
          return;
        }
      }

      // Every draw tool: rest a finger on a ball or markup item to pick it up and move it
      if (cueChainPoints.length === 0) armHold(e, rawPx, HOLD_MS_DRAW);

      if (toolMode === 'text') {
        // Labels are placed / edited on release, so a press can still become a lift
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // ignore
        }
        const felt = tablePxToFelt(rawPx);
        drawGestureRef.current = {
          pointerId: e.pointerId,
          mode: 'text',
          startFelt: felt,
          startPx: rawPx,
          lastPx: rawPx,
          freehandPoints: [felt],
        };
        onInteractingChange?.(true);
        return;
      }

      const snap = snapEnabled
        ? snapTablePoint(rawPx, ballsRef.current, tableSizeId, {
            snapBalls: toolMode !== 'zone-target' && toolMode !== 'zone-danger' && toolMode !== 'freehand',
            snapPockets: toolMode === 'object-line' || toolMode === 'cue-path',
          })
        : { point: tablePxToFelt(rawPx), snappedTo: 'none' as const };

      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }

      drawGestureRef.current = {
        pointerId: e.pointerId,
        mode: toolMode,
        startFelt: snap.point,
        startPx: feltToTablePx(snap.point),
        lastPx: rawPx,
        freehandPoints: [snap.point],
        startBallId: snap.ball?.id,
      };
      onInteractingChange?.(true);
    },
    [
      onPlaceTap,
      armHold,
      cancelHold,
      clientToTablePx,
      cueChainPoints.length,
      isPortrait,
      matchLockBalls,
      onAimChange,
      onAimPowerChange,
      onCuePullChange,
      onDeleteAnnotation,
      onInteractingChange,
      onSelectAnnotation,
      replaySimulation,
      selectedAnnotationId,
      snapEnabled,
      tableSizeId,
      toolMode,
    ]
  );

  /** Publish a new aim point and remember it for the lift-off filter */
  const recordAim = useCallback(
    (e: React.PointerEvent, aim: FeltPoint) => {
      const trail = aimTrailRef.current;
      trail.push({ t: e.timeStamp, x: e.clientX, y: e.clientY, aim });
      while (trail.length > 2 && trail[1].t < e.timeStamp - 400) trail.shift();
      onAimChange(aim);
    },
    [onAimChange]
  );

  const handleStagePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const tap = placeTap.current;
      if (tap && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 9) placeTap.current = null;
      if (e.pointerType === 'mouse' && e.buttons === 0) {
        // In Balls mode any markup item moves; with a draw tool, the selected one does
        const candidates =
          toolMode === 'move'
            ? annotationsRef.current
            : toolMode !== 'shoot' && toolMode !== 'eraser'
              ? annotationsRef.current.filter((a) => a.id === selectedAnnotationId)
              : [];
        setHoverMovable(
          candidates.length > 0 &&
            hitTestAnnotation(clientToTablePx(e.clientX, e.clientY), candidates, tableSizeId, 34) !== null
        );
      }
      if (e.pointerType === 'touch' && activeTouchPointers.current.has(e.pointerId)) {
        activeTouchPointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (activeTouchPointers.current.size === 2 && pinchStartRef.current) {
          const pts = Array.from(activeTouchPointers.current.values());
          const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
          const midX = (pts[0].x + pts[1].x) / 2;
          const midY = (pts[0].y + pts[1].y) / 2;
          const nextZoom = Math.max(1, Math.min(3.5, pinchStartRef.current.zoom * (dist / pinchStartRef.current.dist)));
          setZoom(nextZoom);
          if (nextZoom <= 1.02) {
            setPan({ x: 0, y: 0 });
          } else {
            setPan({
              x: pinchStartRef.current.pan.x + (midX - pinchStartRef.current.midX),
              y: pinchStartRef.current.pan.y + (midY - pinchStartRef.current.midY),
            });
          }
          return;
        }
      }

      const hold = holdRef.current;
      if (hold && hold.pointerId === e.pointerId) {
        hold.lastClient = { x: e.clientX, y: e.clientY };
        if (
          Math.hypot(e.clientX - hold.startClient.x, e.clientY - hold.startClient.y) >
          HOLD_SLOP_CSS
        ) {
          cancelHold(); // the finger is travelling: this is a draw / aim, not a lift
        }
      }

      const liftedBall = ballDragRef.current;
      if (liftedBall?.viaStage && liftedBall.pointerId === e.pointerId) {
        applyBallDragMove(liftedBall, e.clientX, e.clientY);
        return;
      }

      const nodeDrag = nodeDragRef.current;
      if (nodeDrag && nodeDrag.pointerId === e.pointerId) {
        const pointerPx = clientToTablePx(e.clientX, e.clientY);
        const wantPx = {
          x: pointerPx.x + nodeDrag.grabOffsetPx.x,
          y: pointerPx.y + nodeDrag.grabOffsetPx.y,
        };
        const { original, node } = nodeDrag;
        // Ends of lines, curves and aim lines click onto ball centres and pockets; shape handles do not
        const snappable =
          snapEnabled &&
          node !== 'control' &&
          node !== 'radius' &&
          (original.type === 'line' || original.type === 'curve' || original.type === 'ghost');
        const snap = snappable
          ? snapTablePoint(wantPx, ballsRef.current, tableSizeId, {
              snapBalls: true,
              snapPockets: original.type === 'line' || node === 'target',
            })
          : { point: tablePxToFelt(wantPx), snappedTo: 'none' as const };
        const felt: FeltPoint = {
          u: Math.max(-0.05, Math.min(1.05, snap.point.u)),
          v: Math.max(-0.08, Math.min(1.08, snap.point.v)),
        };
        setNodeSnap(
          snap.snappedTo !== 'none' ? { px: feltToTablePx(snap.point), kind: snap.snappedTo } : null
        );
        onUpdateAnnotation(nodeDrag.id, () => moveAnnotationNode(original, node, felt), false);
        return;
      }

      const annDrag = annDragRef.current;
      if (annDrag && annDrag.pointerId === e.pointerId) {
        if (
          !annDrag.moved &&
          Math.hypot(e.clientX - annDrag.startClient.x, e.clientY - annDrag.startClient.y) > 6
        ) {
          annDrag.moved = true;
          onUpdateAnnotation(annDrag.id, (ann) => ann, true); // one undo step for the whole drag
        }
        if (annDrag.moved) {
          const rawPx = clientToTablePx(e.clientX, e.clientY);
          const { original } = annDrag;
          onUpdateAnnotation(
            annDrag.id,
            () =>
              translateAnnotation(original, rawPx.x - annDrag.startPx.x, rawPx.y - annDrag.startPx.y),
            false
          );
        }
        return;
      }

      if (aimDraggingRef.current === e.pointerId) {
        const steer = aimSteerRef.current;
        const grab = cueGrabInfoRef.current;
        if (steer && steer.pointerId === e.pointerId && grab) {
          const sample = sampleCueDrag(
            steer.axis, steer.intent, e.clientX - steer.startClient.x, e.clientY - steer.startClient.y
          );
          if (sample.intent === 'pending') return;
          if (sample.intent === 'pull') {
            steer.intent = 'pull';
            steer.armed = sample.pull.speedFine != null;
            onCuePullChange(sample.pull);
            return;
          }
          const rawPx = clientToTablePx(e.clientX, e.clientY);
          const relX = rawPx.x - grab.cPx.x;
          const relY = rawPx.y - grab.cPx.y;
          if (steer.intent === 'pending') {
            // The drag starts here, from where the finger now is: the few pixels it took to
            // tell a drag from a tap must not arrive as a sudden kick of the stick
            steer.intent = 'steer';
            onCuePullChange(null);
            steer.lastFingerAngle = Math.atan2(-relY, -relX);
            steer.lastClient = { x: e.clientX, y: e.clientY };
            steer.lastT = e.timeStamp;
            return;
          }
          // Right on top of the cue ball there is no direction to read
          if (Math.hypot(relX, relY) < grab.ballRadiusPx * 1.2) return;
          // FPS-style dynamic DPI steering:
          // - Slow deliberate slide -> low-DPI sniper precision (0.18x)
          // - Moderate drag -> natural 1:1 tracking (1.0x)
          // - Quick swipe -> high-DPI flick acceleration (up to 1.65x)
          const fingerAngle = Math.atan2(-relY, -relX);
          let dA = fingerAngle - steer.lastFingerAngle;
          if (dA > Math.PI) dA -= Math.PI * 2;
          else if (dA < -Math.PI) dA += Math.PI * 2;
          const dt = Math.max(1, e.timeStamp - steer.lastT);
          const rawSpeed =
            Math.hypot(e.clientX - steer.lastClient.x, e.clientY - steer.lastClient.y) / dt;
          steer.smoothSpeed =
            steer.smoothSpeed === 0 ? rawSpeed : steer.smoothSpeed * 0.58 + rawSpeed * 0.42;
          const spd = steer.smoothSpeed;
          let gain: number;
          if (spd <= STEER_FINE_SPEED) {
            gain = STEER_FINE_GAIN;
          } else if (spd <= STEER_NATURAL_SPEED) {
            const k = (spd - STEER_FINE_SPEED) / (STEER_NATURAL_SPEED - STEER_FINE_SPEED);
            gain = STEER_FINE_GAIN + (1 - STEER_FINE_GAIN) * Math.pow(k, 1.35);
          } else {
            const k = Math.min(1, (spd - STEER_NATURAL_SPEED) / (STEER_FLICK_SPEED - STEER_NATURAL_SPEED));
            gain = 1 + (STEER_FLICK_GAIN - 1) * k;
          }
          steer.stickAngle += dA * gain;
          steer.lastFingerAngle = fingerAngle;
          steer.lastClient = { x: e.clientX, y: e.clientY };
          steer.lastT = e.timeStamp;
          const angle = steer.stickAngle;
          const dirX = Math.cos(angle);
          const dirY = Math.sin(angle);
          // Keep the aim point at its distance, but never past the cushions
          const lo = feltToTablePx({ u: 0, v: 0 });
          const hi = feltToTablePx({ u: 1, v: 1 });
          let len = steer.aimLen;
          if (dirX > 1e-6) len = Math.min(len, (hi.x - grab.cPx.x) / dirX);
          else if (dirX < -1e-6) len = Math.min(len, (lo.x - grab.cPx.x) / dirX);
          if (dirY > 1e-6) len = Math.min(len, (hi.y - grab.cPx.y) / dirY);
          else if (dirY < -1e-6) len = Math.min(len, (lo.y - grab.cPx.y) / dirY);
          len = Math.max(grab.ballRadiusPx, len);
          recordAim(e, tablePxToFelt({ x: grab.cPx.x + dirX * len, y: grab.cPx.y + dirY * len }));
          return;
        }
        const rawPx = clientToTablePx(e.clientX, e.clientY);
        const nextAim = clampAimFelt(tablePxToFelt(rawPx));
        recordAim(e, nextAim);
        // When dragging the transparent aim reticle itself, sync distance from cue ball -> power slider
        if (aimReticleDragRef.current === e.pointerId && grab && onAimPowerChange) {
          const distPx = Math.hypot(rawPx.x - grab.cPx.x, rawPx.y - grab.cPx.y);
          const { speed, speedFine } = reticleDistToPower(distPx / TABLE_ARTWORK.felt.width);
          onAimPowerChange(speed, speedFine);
        }
        return;
      }

      if (singlePanRef.current && singlePanRef.current.pointerId === e.pointerId) {
        setPan({
          x: singlePanRef.current.startPan.x + (e.clientX - singlePanRef.current.startX),
          y: singlePanRef.current.startPan.y + (e.clientY - singlePanRef.current.startY),
        });
        return;
      }

      if (toolMode === 'eraser') {
        const rawPx = clientToTablePx(e.clientX, e.clientY);
        setEraserCursorPx(rawPx);
        if (eraserDraggingRef.current === e.pointerId) {
          const remaining = annotationsRef.current.filter(
            (a) => !erasedIdsThisStrokeRef.current.has(a.id)
          );
          const hit = hitTestAnnotation(rawPx, remaining, tableSizeId, 44);
          if (hit) {
            erasedIdsThisStrokeRef.current.add(hit.id);
            onDeleteAnnotation(hit.id);
          }
        }
        return;
      }

      if (toolMode === 'cue-path' && cueChainPoints.length > 0 && !drawGestureRef.current) {
        const rawPx = clientToTablePx(e.clientX, e.clientY);
        const snap = snapEnabled
          ? snapTablePoint(rawPx, ballsRef.current, tableSizeId)
          : { point: tablePxToFelt(rawPx) };
        setCueChainCursor(snap.point);
        return;
      }

      const gesture = drawGestureRef.current;
      if (!gesture || gesture.pointerId !== e.pointerId) return;

      const rawPx = clientToTablePx(e.clientX, e.clientY);
      gesture.lastPx = rawPx;

      if (gesture.mode === 'freehand') {
        const prev = feltToTablePx(gesture.freehandPoints[gesture.freehandPoints.length - 1]);
        if (Math.hypot(rawPx.x - prev.x, rawPx.y - prev.y) >= 8) {
          gesture.freehandPoints.push(tablePxToFelt(rawPx));
        }
        setDraftPreview(buildDraftForGesture(gesture, tablePxToFelt(rawPx)));
        return;
      }

      const snap = snapEnabled
        ? snapTablePoint(rawPx, ballsRef.current, tableSizeId, {
            snapBalls: gesture.mode !== 'zone-target' && gesture.mode !== 'zone-danger',
            snapPockets: gesture.mode === 'object-line' || gesture.mode === 'cue-path' || gesture.mode === 'ghost',
            excludeBallId: gesture.startBallId,
          })
        : { point: tablePxToFelt(rawPx), snappedTo: 'none' as const };

      const snapPx = snap.snappedTo !== 'none' ? feltToTablePx(snap.point) : undefined;
      const snapKind = snap.snappedTo !== 'none' ? snap.snappedTo : undefined;
      setDraftPreview(buildDraftForGesture(gesture, snap.point, snapPx, snapKind));
    },
    [
      applyBallDragMove,
      buildDraftForGesture,
      cancelHold,
      clientToTablePx,
      cueChainPoints.length,
      onAimChange,
      onAimPowerChange,
      onCuePullChange,
      recordAim,
      onDeleteAnnotation,
      onUpdateAnnotation,
      selectedAnnotationId,
      snapEnabled,
      tableSizeId,
      toolMode,
    ]
  );

  const handleStagePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType === 'touch') {
        activeTouchPointers.current.delete(e.pointerId);
        if (activeTouchPointers.current.size < 2) pinchStartRef.current = null;
      }

      if (holdRef.current?.pointerId === e.pointerId) cancelHold();

      const tap = placeTap.current;
      placeTap.current = null;
      if (tap?.pointer === e.pointerId && toolMode === 'move' && onPlaceTap) {
        const pt = tablePxToFelt(clientToTablePx(tap.x, tap.y));
        if (pt.u >= 0 && pt.u <= 1 && pt.v >= 0 && pt.v <= 1) onPlaceTap(pt);
      }

      const releaseStageCapture = () => {
        try {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        } catch {
          // ignore
        }
      };

      const liftedBall = ballDragRef.current;
      if (liftedBall?.viaStage && liftedBall.pointerId === e.pointerId) {
        ballDragRef.current = null;
        setDraggedBallId(null);
        setDragStagePos(null);
        onInteractingChange?.(false);
        releaseStageCapture();
        onBallDragEndClient(liftedBall.ballId, e.clientX, e.clientY);
        return;
      }

      if (nodeDragRef.current?.pointerId === e.pointerId) {
        nodeDragRef.current = null;
        setActiveNode(null);
        setNodeSnap(null);
        onInteractingChange?.(false);
        releaseStageCapture();
        return;
      }

      if (annDragRef.current?.pointerId === e.pointerId) {
        const ad = annDragRef.current;
        annDragRef.current = null;
        setLiftedAnnId(null);
        onInteractingChange?.(false);
        releaseStageCapture();
        if (ad.lifted) {
          // Shoot mode has no markup editing: leave nothing selected behind
          if (toolMode === 'shoot') onSelectAnnotation(null);
          return;
        }
        if (!ad.moved && ad.wasAlreadySelected && ad.original.type === 'text') {
          const ann = annotationsRef.current.find(
            (a): a is TextAnnotation => a.id === ad.id && a.type === 'text'
          );
          if (ann) onEditTextAnnotation?.(ann);
        }
        return;
      }

      if (aimDraggingRef.current === e.pointerId) {
        aimDraggingRef.current = null;
        const grip = aimSteerRef.current;
        aimSteerRef.current = null;
        if (grip && grip.intent !== 'steer') {
          aimTrailRef.current = [];
          releaseStageCapture();
          const sample = sampleCueDrag(
            grip.axis, grip.intent, e.clientX - grip.startClient.x, e.clientY - grip.startClient.y
          );
          // A thumb rolling off the glass mustn't arm a cancelled stroke.
          releaseCue(grip.armed && sample.intent === 'pull' ? sample.pull.speedFine : null);
          return;
        }
        // A thumb rolls a few pixels as it leaves the glass. If it was resting just before
        // the lift, put the aim back where it rested.
        const trail = aimTrailRef.current;
        aimTrailRef.current = [];
        if (trail.length > 1) {
          const rested = [...trail].reverse().find((sm) => sm.t <= e.timeStamp - LIFT_SETTLE_MS);
          if (
            rested &&
            Math.hypot(e.clientX - rested.x, e.clientY - rested.y) <= LIFT_WOBBLE_PX
          ) {
            onAimChange(rested.aim);
          }
        }
        if (aimReticleDragRef.current === e.pointerId) {
          aimReticleDragRef.current = null;
          setDraggingReticle(false);
        }
        onInteractingChange?.(false);
        releaseStageCapture();
        return;
      }

      if (eraserDraggingRef.current === e.pointerId) {
        eraserDraggingRef.current = null;
        erasedIdsThisStrokeRef.current.clear();
        onInteractingChange?.(false);
        if (e.pointerType !== 'mouse') {
          setEraserCursorPx(null);
        }
        try {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        } catch {
          // ignore
        }
        return;
      }

      if (singlePanRef.current?.pointerId === e.pointerId) {
        singlePanRef.current = null;
        return;
      }

      const gesture = drawGestureRef.current;
      if (!gesture || gesture.pointerId !== e.pointerId) return;
      drawGestureRef.current = null;
      onInteractingChange?.(false);

      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }

      const rawPx = clientToTablePx(e.clientX, e.clientY);
      const dragDist = Math.hypot(rawPx.x - gesture.startPx.x, rawPx.y - gesture.startPx.y);

      // A tap on something already drawn selects it (and a tap elsewhere lets go of it)
      // before any tool gets to place something new.
      const tapSelect = (tolerancePx: number): boolean => {
        const hit = hitTestAnnotation(rawPx, annotationsRef.current, tableSizeId, tolerancePx);
        if (hit) {
          onSelectAnnotation(hit.id);
          if (hit.type === 'text') onEditTextAnnotation?.(hit);
          return true;
        }
        if (selectedAnnotationId) {
          onSelectAnnotation(null);
          return true;
        }
        return false;
      };

      if (gesture.mode === 'text') {
        if (dragDist < 14 && !tapSelect(40)) onRequestTextInput(gesture.startFelt);
        return;
      }

      if (gesture.mode === 'cue-path') {
        setDraftPreview(null);
        if (cueChainPoints.length === 0 && dragDist < 14 && tapSelect(30)) return;
        if (cueChainPoints.length === 0 && dragDist >= 28) {
          const snapEnd = snapEnabled
            ? snapTablePoint(rawPx, ballsRef.current, tableSizeId, { excludeBallId: gesture.startBallId })
            : { point: tablePxToFelt(rawPx) };
          onAddAnnotation({
            id: `cue-${Date.now()}`,
            type: 'line',
            points: [gesture.startFelt, snapEnd.point],
            strokeStyle: drawStrokeStyle === 'solid' ? 'dashed' : drawStrokeStyle,
            arrowEnd: drawArrowEnd,
            width: 3,
            color: drawColor,
          });
        } else {
          setCueChainPoints((prev) => [...prev, gesture.startFelt]);
        }
        return;
      }

      if (gesture.mode === 'zone-target' || gesture.mode === 'zone-danger') {
        if (dragDist < 16 && tapSelect(30)) {
          setDraftPreview(null);
          return;
        }
        const rad = dragDist < 16 ? 78 : Math.max(26, dragDist);
        onAddAnnotation({
          id: `zone-${Date.now()}`,
          type: 'zone',
          center: gesture.startFelt,
          rx: Number((rad / TABLE_ARTWORK.felt.width).toFixed(4)),
          ry: Number((rad / TABLE_ARTWORK.felt.height).toFixed(4)),
          variant: gesture.mode === 'zone-danger' ? 'danger' : 'target',
          color: gesture.mode === 'zone-danger' ? '#fb7185' : '#34d399',
        });
        setDraftPreview(null);
        return;
      }

      if (dragDist < 14) {
        setDraftPreview(null);
        const hit = hitTestAnnotation(rawPx, annotationsRef.current, tableSizeId, 38);
        if (hit) {
          onSelectAnnotation(hit.id);
          if (hit.type === 'text') {
            onEditTextAnnotation?.(hit);
          }
        } else {
          onSelectAnnotation(null);
        }
        return;
      }

      const snapEnd = snapEnabled
        ? snapTablePoint(rawPx, ballsRef.current, tableSizeId, {
            snapBalls: gesture.mode !== 'freehand',
            snapPockets: gesture.mode === 'object-line' || gesture.mode === 'ghost',
            excludeBallId: gesture.startBallId,
          })
        : { point: tablePxToFelt(rawPx) };

      const finalDraft = buildDraftForGesture(gesture, snapEnd.point);
      setDraftPreview(null);

      if (finalDraft) {
        const committed: Annotation = {
          ...finalDraft.annotation,
          id: `${finalDraft.annotation.type}-${Date.now()}`,
        };
        onAddAnnotation(committed);
        if (committed.type === 'curve') onSelectAnnotation(committed.id);
      }
    },
    [
      buildDraftForGesture,
      cancelHold,
      clientToTablePx,
      cueChainPoints.length,
      drawArrowEnd,
      drawColor,
      drawStrokeStyle,
      onAddAnnotation,
      onAimChange,
      releaseCue,
      onBallDragEndClient,
      onEditTextAnnotation,
      onInteractingChange,
      onRequestTextInput,
      onPlaceTap,
      onSelectAnnotation,
      selectedAnnotationId,
      snapEnabled,
      tableSizeId,
      toolMode,
    ]
  );

  const handleStagePointerCancel = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      placeTap.current = null;
      if (e.pointerType === 'touch') {
        activeTouchPointers.current.delete(e.pointerId);
        if (activeTouchPointers.current.size < 2) pinchStartRef.current = null;
      }
      if (aimSteerRef.current?.pointerId === e.pointerId) {
        cancelCue();
      } else if (aimDraggingRef.current === e.pointerId) {
        aimDraggingRef.current = null;
        if (aimReticleDragRef.current === e.pointerId) {
          aimReticleDragRef.current = null;
          setDraggingReticle(false);
        }
        onInteractingChange?.(false);
      }
      if (eraserDraggingRef.current === e.pointerId) {
        eraserDraggingRef.current = null;
        erasedIdsThisStrokeRef.current.clear();
        setEraserCursorPx(null);
        onInteractingChange?.(false);
      }
      if (holdRef.current?.pointerId === e.pointerId) cancelHold();
      const liftedBall = ballDragRef.current;
      if (liftedBall?.viaStage && liftedBall.pointerId === e.pointerId) {
        ballDragRef.current = null;
        setDraggedBallId(null);
        setDragStagePos(null);
        onInteractingChange?.(false);
        onBallDragEndClient(liftedBall.ballId, e.clientX, e.clientY);
      }
      if (nodeDragRef.current?.pointerId === e.pointerId) {
        nodeDragRef.current = null;
        setActiveNode(null);
        setNodeSnap(null);
        onInteractingChange?.(false);
      }
      if (annDragRef.current?.pointerId === e.pointerId) {
        annDragRef.current = null;
        setLiftedAnnId(null);
        onInteractingChange?.(false);
      }
      if (singlePanRef.current?.pointerId === e.pointerId) {
        singlePanRef.current = null;
      }
      if (drawGestureRef.current?.pointerId === e.pointerId) {
        drawGestureRef.current = null;
        setDraftPreview(null);
        onInteractingChange?.(false);
      }
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }
    },
    [cancelCue, cancelHold, onBallDragEndClient, onInteractingChange]
  );

  // Handles belong to the user's own markup (never drill guides), outside Shoot / Erase / replay
  const selectedHandleAnnotation =
    selectedAnnotationId && !replaySimulation && toolMode !== 'shoot' && toolMode !== 'eraser'
      ? annotations.find((a) => a.id === selectedAnnotationId) ?? null
      : null;

  const clothPreset = CLOTH_COLORS[clothColorId];
  const brandPreset = TABLE_BRANDS[tableBrandId];
  const tableSpec = TABLE_SIZES[tableSizeId];
  const ballRadiusPx = getBallRadiusPx(tableSizeId);
  const counterRotateDeg = isPortrait ? 90 : 0;
  // Feedback drawn around a pressed spot has to show past the fingertip covering it
  const tableUnitsPerCssPx = TABLE_ARTWORK.width / Math.max(1, tableCssWidth * zoom);
  const touchRingR = Math.max(ballRadiusPx * 2.1, 30 * tableUnitsPerCssPx);
  // Boost diagram typography & stroke readability on narrow mobile portrait viewports
  const visualScale = isPortrait ? 1.42 : 1.0;

  const renderedBalls: readonly RenderedBall[] = useMemo(
    () => (replaySimulation ? sampleReplayBalls(replaySimulation, replayTime).map(b => ({
      ...b, groupOnly: balls.find(orig => orig.id === b.id)?.groupOnly,
    })) : balls),
    [balls, replaySimulation, replayTime]
  );

  // Orientation-aware 2.5D screen-UP and shadow vectors (in portrait, table is rotated -90deg CSS)
  const screenUpSvg = isPortrait ? { x: 1, y: 0 } : { x: 0, y: -1 };
  const shadowDownSvg = isPortrait ? { x: -0.45, y: 0.35 } : { x: 0.35, y: 0.45 };
  const pxPerM = TABLE_ARTWORK.felt.width / tableSpec.bedWidthM;

  const groundedBalls = useMemo(
    () => renderedBalls.filter((b) => (b.z ?? 0) <= 0.0015),
    [renderedBalls]
  );
  const airborneBalls = useMemo(
    () =>
      renderedBalls
        .filter((b) => (b.z ?? 0) > 0.0015)
        .sort((a, b) => (a.z ?? 0) - (b.z ?? 0)),
    [renderedBalls]
  );

  const cueBall = useMemo(() => balls.find((b) => b.ballType === 'cue') ?? null, [balls]);

  const cursorClass =
    liftedAnnId || hoverMovable
      ? 'cursor-move'
      : toolMode === 'eraser'
      ? 'cursor-crosshair'
      : toolMode === 'move'
        ? zoom > 1.01
          ? 'cursor-grab'
          : 'cursor-default'
        : 'cursor-crosshair';

  const combinedAnnotations = showGuide
    ? [...guideAnnotations, ...annotations]
    : annotations;

  // Snooker Baulk D geometry
  const snookerBaulkX = feltToTablePx({ u: SNOOKER_SPOTS.baulkU, v: 0.5 }).x;
  const snookerCenterY = feltToTablePx({ u: SNOOKER_SPOTS.baulkU, v: 0.5 }).y;
  const snookerDRadPx = SNOOKER_SPOTS.dRadiusV * TABLE_ARTWORK.felt.height;

  // Active simulation trails to render (either live aiming preview or replay ghost paths)
  const activeSimToRender = replaySimulation ?? (toolMode === 'shoot' ? liveSimPreview : null);
  const pocketedIdSet = useMemo(
    () => new Set(activeSimToRender?.pocketed.map((p) => p.id) ?? []),
    [activeSimToRender]
  );

  // First-contact ghost ball outline & cut-angle calculation while aiming in Shoot mode
  const firstContactGhost = useMemo(() => {
    if (toolMode !== 'shoot' || replaySimulation || !liveSimPreview?.firstContactBallId) {
      return null;
    }
    const targetObj = balls.find((b) => b.id === liveSimPreview.firstContactBallId);
    const cueTrail = liveSimPreview.trails.find((t) => t.ballType === 'cue');
    if (!targetObj || !cueTrail || cueTrail.points.length < 2) return null;

    const W = tableSpec.bedWidthM;
    const H = tableSpec.bedHeightM;
    const D = tableSpec.ballDiameterM;
    const objMx = targetObj.u * W;
    const objMy = targetObj.v * H;

    let bestIdx = -1;
    let bestDistM = Infinity;
    for (let i = 1; i < cueTrail.points.length; i++) {
      const pt = cueTrail.points[i];
      const d = Math.hypot(pt.u * W - objMx, pt.v * H - objMy);
      if (d < bestDistM) {
        bestDistM = d;
        bestIdx = i;
      }
      if (d <= D * 1.08) {
        bestDistM = d;
        bestIdx = i;
        break;
      }
    }

    if (bestIdx < 1 || bestDistM > D * 1.45) return null;

    const curr = cueTrail.points[bestIdx];
    const prev = cueTrail.points[bestIdx - 1];
    const objPx = feltToTablePx({ u: targetObj.u, v: targetObj.v });
    const currPx = feltToTablePx(curr);
    const prevPx = feltToTablePx(prev);

    const toObjX = objPx.x - currPx.x;
    const toObjY = objPx.y - currPx.y;
    const toObjLen = Math.hypot(toObjX, toObjY);
    if (toObjLen < 1e-3) return null;

    // Seat the optical ghost circle cleanly kissing the object ball at 2 * ballRadiusPx
    const nx = toObjX / toObjLen;
    const ny = toObjY / toObjLen;
    const ghostPx: TablePoint = {
      x: objPx.x - nx * (ballRadiusPx * 2),
      y: objPx.y - ny * (ballRadiusPx * 2),
    };
    const contactPx: TablePoint = {
      x: objPx.x - nx * ballRadiusPx,
      y: objPx.y - ny * ballRadiusPx,
    };

    // Physical cut angle in meters (incoming cue velocity vs line of centers)
    const inMx = (curr.u - prev.u) * W;
    const inMy = (curr.v - prev.v) * H;
    const inLen = Math.hypot(inMx, inMy);
    const cMx = objMx - curr.u * W;
    const cMy = objMy - curr.v * H;
    const cLen = Math.hypot(cMx, cMy);
    let cutDeg: number | null = null;
    if (inLen > 1e-5 && cLen > 1e-5) {
      const dot = Math.max(-1, Math.min(1, (inMx * cMx + inMy * cMy) / (inLen * cLen)));
      cutDeg = Math.round((Math.acos(dot) * 180) / Math.PI);
    }

    // Fallback incoming direction if very short step
    const inPxLen = Math.hypot(currPx.x - prevPx.x, currPx.y - prevPx.y);
    const badgePx: TablePoint =
      inPxLen > 1e-3
        ? {
            x: ghostPx.x - ((currPx.y - prevPx.y) / inPxLen) * (ballRadiusPx + 20 * visualScale),
            y: ghostPx.y + ((currPx.x - prevPx.x) / inPxLen) * (ballRadiusPx + 20 * visualScale),
          }
        : { x: ghostPx.x, y: ghostPx.y - (ballRadiusPx + 20 * visualScale) };

    return { ghostPx, contactPx, objPx, cutDeg, badgePx };
  }, [
    ballRadiusPx,
    balls,
    liveSimPreview,
    replaySimulation,
    tableSpec.ballDiameterM,
    tableSpec.bedHeightM,
    tableSpec.bedWidthM,
    toolMode,
    visualScale,
  ]);

  // Cue stick geometry while aiming in Shoot mode (with fine speed pullback + 3D cue elevation foreshortening + short phenolic jump cue!)
  const cueStickGeom = useMemo(() => {
    if (toolMode !== 'shoot' || replaySimulation || !cueBall || !aimTargetFelt) return null;
    const cPx = feltToTablePx({ u: cueBall.u, v: cueBall.v });
    const tPx = feltToTablePx(aimTargetFelt);
    const dx = tPx.x - cPx.x;
    const dy = tPx.y - cPx.y;
    const len = Math.hypot(dx, dy);
    if (len < 6) return null;
    const ux = dx / len;
    const uy = dy / len;
    const restPower = cueTip.speedFine ?? cueTip.speed;
    const speedFine = cuePull?.speedFine ?? restPower;
    const elevDeg = Math.max(0, Math.min(80, cueTip.elevationDeg ?? 5));
    const isJumpCue = cueTip.shotMode === 'jump';
    const cosElev = Math.cos((elevDeg * Math.PI) / 180);
    // Keep the grip under the finger, independent of the slider's initial setting.
    const tipGap = cueTipGap(
      cPx, { x: ux, y: uy }, TABLE_ARTWORK, ballRadiusPx + 10 + (restPower - 1) * 14,
      cuePull?.distance ?? 0, tableUnitsPerCssPx
    );
    // Overhead perspective foreshortening as cue elevates toward steep massé / compact jump cue
    const baseStickLen = Math.max(92, 370 * Math.max(0.24, cosElev));
    const stickLen = isJumpCue ? Math.max(76, baseStickLen * 0.68) : baseStickLen;
    const tip = { x: cPx.x - ux * tipGap, y: cPx.y - uy * tipGap };
    const backAngleDeg = (Math.atan2(-uy, -ux) * 180) / Math.PI;
    const speedColor = getSpeedColor(speedFine);
    return { cPx, tPx, tip, stickLen, backAngleDeg, elevDeg, speedFine, speedColor, isJumpCue };
  }, [
    aimTargetFelt,
    ballRadiusPx,
    cueBall,
    cuePull,
    tableUnitsPerCssPx,
    cueTip.elevationDeg,
    cueTip.shotMode,
    cueTip.speed,
    cueTip.speedFine,
    replaySimulation,
    toolMode,
  ]);
  cueGrabInfoRef.current = cueStickGeom
    ? {
        cPx: cueStickGeom.cPx,
        tPx: cueStickGeom.tPx,
        tip: cueStickGeom.tip,
        stickLen: cueStickGeom.stickLen,
        ballRadiusPx,
      }
    : null;

  return (
    <div
      ref={stageRef}
      data-testid="table-stage"
      className={`w-full h-full flex items-center justify-center select-none overflow-hidden relative ${cursorClass}`}
      style={{ touchAction: 'none', WebkitTouchCallout: 'none' }}
      onContextMenu={(e) => e.preventDefault()}
      onWheel={handleWheel}
      onPointerDownCapture={(e) => {
        if (strikeRef.current) e.stopPropagation();
      }}
      onPointerDown={handleStagePointerDown}
      onPointerMove={handleStagePointerMove}
      onPointerUp={handleStagePointerUp}
      onPointerCancel={handleStagePointerCancel}
      onLostPointerCapture={(e) => {
        if (aimSteerRef.current?.pointerId === e.pointerId) handleStagePointerCancel(e);
      }}
      onPointerLeave={() => {
        if (eraserDraggingRef.current === null) setEraserCursorPx(null);
        setHoverMovable(false);
      }}
    >
      {/* Multi-bounce cue path finish / cancel bar (anchored near bottom dock so header & drill pill stay clear) */}
      {toolMode === 'cue-path' && cueChainPoints.length > 0 && (
        <div
          className="absolute bottom-16 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 px-3 py-1.5 rounded-full bg-zinc-900/95 border border-sky-400/40 shadow-xl backdrop-blur-md"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <span className="text-xs text-sky-200 font-medium">
            {cueChainPoints.length === 1
              ? 'Tap rail bounce or end spot'
              : `${cueChainPoints.length} points`}
          </span>
          {cueChainPoints.length >= 2 && (
            <button
              type="button"
              onClick={commitCueChain}
              className="px-2.5 py-0.5 rounded-full bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-bold"
            >
              Finish Path
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setCueChainPoints([]);
              setCueChainCursor(null);
            }}
            className="px-2 py-0.5 rounded-full bg-white/10 hover:bg-white/20 text-zinc-300 text-xs"
          >
            Cancel
          </button>
        </div>
      )}

      {/* Zoom + Pan Container */}
      <div
        className="flex items-center justify-center will-change-transform"
        style={{
          transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
          transition: pinchStartRef.current || singlePanRef.current ? 'none' : 'transform 140ms ease-out',
        }}
      >
        <div
          ref={tableRef}
          data-testid="pool-table-surface"
          className="relative flex-shrink-0 transition-transform duration-300 ease-out"
          style={{
            width: `${tableCssWidth}px`,
            height: `${tableCssHeight}px`,
            transform: isPortrait ? 'rotate(-90deg)' : 'rotate(0deg)',
            filter: 'drop-shadow(0 22px 42px rgba(0, 0, 0, 0.72))',
            touchAction: 'none',
          }}
        >
          {/* Layer 1: Masked Cloth + Cushions */}
          <img
            src={brunswickClothPng}
            alt=""
            aria-hidden="true"
            className="block absolute inset-0 w-full h-full pointer-events-none select-none"
            style={{
              filter: clothPreset.cssFilter === 'none' ? undefined : clothPreset.cssFilter,
            }}
            draggable={false}
          />

          {/* Layer 1.5: Scanned Real Table Photo Crossfade (aligned 1:1 to exact felt rectangle, subtle edge feather!) */}
          {scanOverlayUrl && (
            <img
              src={scanOverlayUrl}
              alt=""
              aria-hidden="true"
              className="block absolute pointer-events-none select-none"
              style={{
                left: `${(TABLE_ARTWORK.felt.left / TABLE_ARTWORK.width) * 100}%`,
                top: `${(TABLE_ARTWORK.felt.top / TABLE_ARTWORK.height) * 100}%`,
                width: `${(TABLE_ARTWORK.felt.width / TABLE_ARTWORK.width) * 100}%`,
                height: `${(TABLE_ARTWORK.felt.height / TABLE_ARTWORK.height) * 100}%`,
                opacity: scanOverlayOpacity,
                boxShadow: 'inset 0 0 18px rgba(0, 0, 0, 0.45)',
                transition: scanOverlayAnimated
                  ? 'opacity 1450ms cubic-bezier(0.22, 1, 0.36, 1)'
                  : 'none',
              }}
              draggable={false}
            />
          )}

          {/* Layer 2: Wood Rails, Castings, Diamonds, Pockets (brand finish applied here!) */}
          <img
            src={brunswickRailsPng}
            alt="Pool Table"
            className="block absolute inset-0 w-full h-full pointer-events-none select-none"
            style={{
              filter: brandPreset.railCssFilter === 'none' ? undefined : brandPreset.railCssFilter,
            }}
            draggable={false}
          />

          {/* Layer 2.5: pocket shape for this table size (wider bar-box mouths, rounded snooker jaws) */}
          {pocketOverlayUrl && (
            <img
              src={pocketOverlayUrl}
              alt=""
              aria-hidden="true"
              data-testid="pocket-overlay"
              className="block absolute inset-0 w-full h-full pointer-events-none select-none"
              style={{
                filter: clothPreset.cssFilter === 'none' ? undefined : clothPreset.cssFilter,
              }}
              draggable={false}
            />
          )}

          {/* Layer 3: Exact Isotropic SVG Stage */}
          <svg
            ref={svgRef}
            data-testid="pool-table-svg"
            className="absolute inset-0 w-full h-full"
            viewBox={`0 0 ${TABLE_ARTWORK.width} ${TABLE_ARTWORK.height}`}
            preserveAspectRatio="none"
            style={{ pointerEvents: 'none', userSelect: 'none', touchAction: 'none' }}
          >
            <DiagramMarkerDefs />
            <defs>
              <clipPath id={feltClipId}>
                <rect
                  x={TABLE_ARTWORK.felt.left}
                  y={TABLE_ARTWORK.felt.top}
                  width={TABLE_ARTWORK.felt.width}
                  height={TABLE_ARTWORK.felt.height}
                />
              </clipPath>
            </defs>
            <rect
              ref={feltBoxRef}
              x={TABLE_ARTWORK.felt.left}
              y={TABLE_ARTWORK.felt.top}
              width={TABLE_ARTWORK.felt.width}
              height={TABLE_ARTWORK.felt.height}
              fill="none"
              data-export-ignore="true"
            />

            {/* Felt Markings: Pool Kitchen/Spots OR Snooker Baulk Line + D + 6 Spots */}
            <g clipPath={`url(#${feltClipId})`} opacity={showDiamondGrid ? 1 : 0.65}>
              {tableSpec.isSnooker ? (
                <>
                  {/* Snooker Baulk Line */}
                  <line
                    x1={snookerBaulkX}
                    y1={TABLE_ARTWORK.felt.top}
                    x2={snookerBaulkX}
                    y2={TABLE_ARTWORK.felt.bottom}
                    stroke="rgba(255, 255, 255, 0.42)"
                    strokeWidth={2}
                  />
                  {/* Snooker Semicircle "D" bulging left into Baulk */}
                  <path
                    d={`M ${snookerBaulkX} ${snookerCenterY - snookerDRadPx} A ${snookerDRadPx} ${snookerDRadPx} 0 0 0 ${snookerBaulkX} ${snookerCenterY + snookerDRadPx}`}
                    fill="none"
                    stroke="rgba(255, 255, 255, 0.42)"
                    strokeWidth={2}
                  />
                  {/* 6 Regulation Snooker Color Spots */}
                  {[
                    SNOOKER_SPOTS.yellow,
                    SNOOKER_SPOTS.brown,
                    SNOOKER_SPOTS.green,
                    SNOOKER_SPOTS.blue,
                    SNOOKER_SPOTS.pink,
                    SNOOKER_SPOTS.black,
                  ].map((pt, i) => {
                    const p = feltToTablePx(pt);
                    return (
                      <circle
                        key={i}
                        cx={p.x}
                        cy={p.y}
                        r={4}
                        fill="rgba(255, 255, 255, 0.48)"
                      />
                    );
                  })}
                </>
              ) : (
                <>
                  <line
                    x1={feltToTablePx(SPOTS.headSpot).x}
                    y1={TABLE_ARTWORK.felt.top}
                    x2={feltToTablePx(SPOTS.headSpot).x}
                    y2={TABLE_ARTWORK.felt.bottom}
                    stroke="rgba(255, 255, 255, 0.24)"
                    strokeWidth={1.6}
                    strokeDasharray={showDiamondGrid ? undefined : '6 8'}
                  />
                  {[SPOTS.headSpot, SPOTS.centerSpot, SPOTS.footSpot].map((spot, idx) => {
                    const p = feltToTablePx(spot);
                    return (
                      <circle
                        key={idx}
                        cx={p.x}
                        cy={p.y}
                        r={idx === 1 ? 3.5 : 4.5}
                        fill={idx === 2 ? 'rgba(255, 255, 255, 0.42)' : 'rgba(255, 255, 255, 0.28)'}
                      />
                    );
                  })}
                </>
              )}

              {showDiamondGrid && (() => {
                // Lines run diamond-to-diamond using the inlays painted on the rail artwork,
                // so every grid line meets its diamond exactly.
                const gridScale = isPortrait ? 1.5 : 1.15;
                const gridXs = TABLE_ARTWORK.longRailDiamondX;
                const gridYs = TABLE_ARTWORK.shortRailDiamondY;
                const centerXIdx = (gridXs.length - 1) / 2;
                const centerYIdx = (gridYs.length - 1) / 2;
                return (
                  <>
                    {gridXs.map((x, i) => {
                      const isHeadString = !tableSpec.isSnooker && i === 1;
                      const isMajor = i === centerXIdx || isHeadString;
                      return (
                        <line
                          key={`vx-${i}`}
                          x1={x}
                          y1={TABLE_ARTWORK.felt.top}
                          x2={x}
                          y2={TABLE_ARTWORK.felt.bottom}
                          stroke={isMajor ? 'rgba(255, 255, 255, 0.56)' : 'rgba(255, 255, 255, 0.36)'}
                          strokeWidth={(isMajor ? 2.6 : 2.0) * gridScale}
                          strokeDasharray={isHeadString ? undefined : '10 8'}
                        />
                      );
                    })}
                    {gridYs.map((y, i) => {
                      const isMajor = i === centerYIdx;
                      return (
                        <line
                          key={`hy-${i}`}
                          x1={TABLE_ARTWORK.felt.left}
                          y1={y}
                          x2={TABLE_ARTWORK.felt.right}
                          y2={y}
                          stroke={isMajor ? 'rgba(255, 255, 255, 0.56)' : 'rgba(255, 255, 255, 0.36)'}
                          strokeWidth={(isMajor ? 2.6 : 2.0) * gridScale}
                          strokeDasharray="10 8"
                        />
                      );
                    })}
                    {gridXs.flatMap((x, ix) =>
                      gridYs.map((y, iy) => (
                        <circle
                          key={`grid-dot-${ix}-${iy}`}
                          cx={x}
                          cy={y}
                          r={3.2 * gridScale}
                          fill="rgba(255, 255, 255, 0.5)"
                        />
                      ))
                    )}
                  </>
                );
              })()}
            </g>

            {/* Diagram / Guide Annotations Layer */}
            <DiagramLayer
              annotations={combinedAnnotations}
              draft={draftPreview}
              selectedId={selectedAnnotationId}
              liftedId={liftedAnnId}
              tableSizeId={tableSizeId}
              counterRotateDeg={counterRotateDeg}
              visualScale={visualScale}
            />

            {/* Real-Time Physics Simulation Preview & Replay Ground Trails */}
            {activeSimToRender && (
              <g data-export-ignore="true" style={{ pointerEvents: 'none' }}>
                {pathMode === 'full' && activeSimToRender.trails.map((tr) => {
                  const isCue = tr.ballType === 'cue';
                  const isPrimaryTarget = tr.ballId === activeSimToRender.firstContactBallId;
                  // While aiming, keep the table clean and focused: show ONLY the cue ball path
                  // (subtle) and the struck primary object ball path — never a noisy web of
                  // secondary cluster/rack collisions & resting circles!
                  if (!replaySimulation && !isCue && !isPrimaryTarget) return null;

                  const willPocket = pocketedIdSet.has(tr.ballId);
                  const hasAirborne = tr.points.some((p) => (p.z ?? 0) > 0.0015);
                  const ptsStr = tr.points
                    .map((p) => {
                      const px = feltToTablePx(p);
                      return `${px.x.toFixed(1)},${px.y.toFixed(1)}`;
                    })
                    .join(' ');
                  const strokeColor = isCue
                    ? activeSimToRender.scratched || activeSimToRender.jumpedOffTable
                      ? '#fb7185'
                      : '#38bdf8'
                    : willPocket
                      ? '#34d399'
                      : '#fbbf24';
                  const lastPt = feltToTablePx(tr.points[tr.points.length - 1]);
                  const trailOpacity = replaySimulation ? 0.44 : isPrimaryTarget ? 0.78 : 0.56;

                  return (
                    <g key={tr.ballId} opacity={trailOpacity}>
                      {hasAirborne ? (
                        /* Subtle dark dashed ground shadow projection along the cloth for 3D jump paths */
                        <polyline
                          points={ptsStr}
                          fill="none"
                          stroke="rgba(0, 0, 0, 0.42)"
                          strokeWidth={2.2 * (isPortrait ? 1.15 : 1)}
                          strokeDasharray="6 6"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      ) : (
                        <>
                          <polyline
                            points={ptsStr}
                            fill="none"
                            stroke="rgba(0,0,0,0.28)"
                            strokeWidth={(isCue ? 3.8 : 4.2) * (isPortrait ? 1.15 : 1)}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                          <polyline
                            points={ptsStr}
                            fill="none"
                            stroke={strokeColor}
                            strokeWidth={(isCue ? 2.2 : 2.6) * (isPortrait ? 1.15 : 1)}
                            strokeDasharray={isCue ? '8 6' : undefined}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </>
                      )}
                      {/* Subtle predicted cue-ball resting ring only (keeps object balls & clusters clutter-free) */}
                      {!replaySimulation && isCue && !willPocket && !activeSimToRender.jumpedOffTable && (
                        <circle
                          cx={lastPt.x}
                          cy={lastPt.y}
                          r={ballRadiusPx}
                          fill="rgba(56, 189, 248, 0.08)"
                          stroke={strokeColor}
                          strokeOpacity={0.62}
                          strokeWidth={1.8}
                          strokeDasharray="4 4"
                        />
                      )}
                    </g>
                  );
                })}

                {/* Landing Target Ring (⊙) while aiming a 3D jump shot */}
                {pathMode !== 'off' && !replaySimulation && liveSimPreview?.landingPoints?.[0] && (() => {
                  const lpPx = feltToTablePx(liveSimPreview.landingPoints[0]);
                  return (
                    <g opacity={0.95}>
                      <circle
                        cx={lpPx.x}
                        cy={lpPx.y}
                        r={ballRadiusPx * 0.95}
                        fill="rgba(168, 85, 247, 0.12)"
                        stroke="#c084fc"
                        strokeWidth={2.2}
                        strokeDasharray="4 3"
                      />
                      <circle cx={lpPx.x} cy={lpPx.y} r={4} fill="#38bdf8" stroke="#ffffff" strokeWidth={1.2} />
                    </g>
                  );
                })()}

                {/* Touchdown Chalk / Shockwave Ripple Rings during 3D jump replay */}
                {replaySimulation &&
                  replaySimulation.landingPoints &&
                  replaySimulation.landingPoints.map((lp, idx) => {
                    if (replayTime < lp.t || replayTime > lp.t + 0.36) return null;
                    const progress = Math.max(0, Math.min(1, (replayTime - lp.t) / 0.36));
                    const lpPx = feltToTablePx(lp);
                    return (
                      <g key={`ripple-${idx}`}>
                        <circle
                          cx={lpPx.x}
                          cy={lpPx.y}
                          r={ballRadiusPx * (0.75 + progress * 2.15)}
                          fill="none"
                          stroke="#38bdf8"
                          strokeWidth={3.2 * (1 - progress * 0.55)}
                          strokeOpacity={(1 - progress) * 0.85}
                        />
                        <circle
                          cx={lpPx.x}
                          cy={lpPx.y}
                          r={ballRadiusPx * (0.45 + progress * 1.45)}
                          fill="none"
                          stroke="#c084fc"
                          strokeWidth={2.2 * (1 - progress * 0.5)}
                          strokeOpacity={(1 - progress) * 0.65}
                        />
                      </g>
                    );
                  })}
              </g>
            )}

            {/* Multi-rail cue path live preview */}
            <MultiPointCuePreview
              points={cueChainPoints}
              cursor={cueChainCursor}
              color={drawColor}
              strokeStyle={drawStrokeStyle === 'solid' ? 'dashed' : drawStrokeStyle}
            />

            {/* Before/After Drill Scan Measurement Line (cue ball -> target zone center) */}
            {drillScanGrade?.cueFelt && drillScanGrade.targetCenter && (
              <g data-export-ignore="true" style={{ pointerEvents: 'none' }}>
                {(() => {
                  const a = feltToTablePx(drillScanGrade.cueFelt);
                  const b = feltToTablePx(drillScanGrade.targetCenter);
                  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
                  const color = drillScanGrade.passed ? '#34d399' : '#fbbf24';
                  const label =
                    drillScanGrade.distanceInches !== null
                      ? `${drillScanGrade.distanceInches}" (${drillScanGrade.distanceBallWidths} balls)`
                      : drillScanGrade.title;
                  const lblW = Math.max(96, label.length * 9 * visualScale + 22 * visualScale);
                  const lblH = 26 * visualScale;
                  return (
                    <>
                      <line
                        x1={a.x}
                        y1={a.y}
                        x2={b.x}
                        y2={b.y}
                        stroke={color}
                        strokeWidth={3.2 * (isPortrait ? 1.25 : 1)}
                        strokeDasharray="7 5"
                      />
                      <circle cx={a.x} cy={a.y} r={ballRadiusPx + 8} fill="none" stroke={color} strokeWidth={2.5} />
                      <g transform={`translate(${mid.x}, ${mid.y - 20 * visualScale}) rotate(${counterRotateDeg})`}>
                        <rect
                          x={-lblW / 2}
                          y={-lblH / 2}
                          width={lblW}
                          height={lblH}
                          rx={lblH / 2}
                          fill="rgba(14, 13, 11, 0.92)"
                          stroke={color}
                          strokeWidth={1.8}
                        />
                        <text
                          x="0"
                          y="0.5"
                          textAnchor="middle"
                          dominantBaseline="central"
                          fontSize={13 * visualScale}
                          fontWeight="800"
                          fill={color}
                          fontFamily="Barlow, -apple-system, sans-serif"
                        >
                          {label}
                        </text>
                      </g>
                    </>
                  );
                })()}
              </g>
            )}

            {/* Match Mode: Ball-in-Hand Kitchen Highlight Zone */}
            {matchLockBalls && ballInHand === 'kitchen' && !replaySimulation && (
              <g data-export-ignore="true" clipPath={`url(#${feltClipId})`} style={{ pointerEvents: 'none' }}>
                {(() => {
                  const lineU = tableSizeId === '12ft-snooker' ? SNOOKER_SPOTS.baulkU : SPOTS.headSpot.u;
                  const kitchenW = lineU * TABLE_ARTWORK.felt.width;
                  const lineX = TABLE_ARTWORK.felt.left + kitchenW;
                  return (
                    <>
                      <rect
                        x={TABLE_ARTWORK.felt.left}
                        y={TABLE_ARTWORK.felt.top}
                        width={kitchenW}
                        height={TABLE_ARTWORK.felt.height}
                        fill="rgba(52, 211, 153, 0.11)"
                      />
                      <line
                        x1={lineX}
                        y1={TABLE_ARTWORK.felt.top}
                        x2={lineX}
                        y2={TABLE_ARTWORK.felt.bottom}
                        stroke="rgba(110, 231, 183, 0.72)"
                        strokeWidth={2.4}
                        strokeDasharray="10 7"
                      />
                    </>
                  );
                })()}
              </g>
            )}

            {/* Balls Layer — Pass 1: Grounded Balls (inside felt clipPath) */}
            <g clipPath={`url(#${feltClipId})`}>
              {dropGhost &&
                (() => {
                  const gp = feltToTablePx(dropGhost);
                  return (
                    <g
                      data-export-ignore="true"
                      data-testid="rack-drop-ghost"
                      transform={`translate(${gp.x}, ${gp.y})`}
                      style={{ pointerEvents: 'none' }}
                    >
                      <circle r={ballRadiusPx + 7} fill="rgba(0,0,0,0.3)" />
                      <circle
                        r={ballRadiusPx + 7}
                        fill="none"
                        stroke="#f8fafc"
                        strokeWidth={2.2}
                        strokeDasharray="5 4"
                      />
                      <Ball
                        ballType={dropGhost.ballType}
                        radius={ballRadiusPx}
                        ballStyle={ballStyleId}
                        counterRotateDeg={counterRotateDeg}
                        isDragging
                      />
                    </g>
                  );
                })()}
              {groundedBalls.map((ball) => {
                const px = feltToTablePx({ u: ball.u, v: ball.v });
                const isDragging = draggedBallId === ball.id;
                // Picked up: being dragged, or pressed and about to be
                const isHeld = isDragging || heldBallId === ball.id;
                const fadeRemove = isDragging && isOverRemoveZone;
                const photoFade =
                  scanOverlayUrl && scanOverlayOpacity > 0.2
                    ? Math.max(0.16, 1 - scanOverlayOpacity * 0.84)
                    : 1;
                const canInteractInShoot =
                  toolMode === 'shoot' &&
                  ball.ballType === 'cue' &&
                  (!matchLockBalls || ballInHand === 'kitchen' || ballInHand === 'anywhere');
                const showTargetHighlight =
                  !replaySimulation &&
                  toolMode === 'shoot' &&
                  targetBallTypes !== undefined &&
                  targetBallTypes.length > 0 &&
                  targetBallTypes.length <= 7 &&
                  targetBallTypes.includes(ball.ballType);
                const showCuePlacementHalo =
                  matchLockBalls &&
                  !replaySimulation &&
                  ball.ballType === 'cue' &&
                  (ballInHand === 'kitchen' || ballInHand === 'anywhere') &&
                  !isHeld;
                const ballPointerEvents =
                  !replaySimulation &&
                  ((!matchLockBalls && (toolMode === 'move' || toolMode === 'eraser')) ||
                    canInteractInShoot)
                    ? 'all'
                    : 'none';
                const hitRadius = Math.round(
                  ballRadiusPx * (canInteractInShoot ? 1.25 : 1.65)
                );

                return (
                  <g
                    key={ball.id}
                    data-testid={`table-ball-${ball.ballType}`}
                    transform={`translate(${px.x}, ${px.y})`}
                    style={{
                      cursor:
                        toolMode === 'eraser'
                          ? 'pointer'
                          : isHeld
                            ? 'grabbing'
                            : 'grab',
                      pointerEvents: ballPointerEvents,
                      touchAction: 'none',
                      opacity: fadeRemove ? 0.36 : photoFade,
                      transition: 'opacity 120ms ease',
                    }}
                    onClick={e => {
                      if (tappedBall.current === ball.id) {
                        tappedBall.current = null;
                        e.stopPropagation();
                        onBallTap?.(ball.id);
                      }
                    }}
                    onPointerDown={(e) => handleBallPointerDown(e, ball)}
                    onPointerMove={(e) => handleBallPointerMove(e, ball.id)}
                    onPointerUp={(e) => finishBallDrag(e, ball.id)}
                    onPointerCancel={(e) => finishBallDrag(e, ball.id)}
                  >
                    <circle cx="0" cy="0" r={hitRadius} fill="transparent" />
                    {showCuePlacementHalo && (
                      <g data-export-ignore="true" style={{ pointerEvents: 'none' }}>
                        <circle
                          className="tg-pocket-pulse"
                          cx="0"
                          cy="0"
                          r={ballRadiusPx + 11}
                          fill="rgba(52, 211, 153, 0.14)"
                          stroke="#34d399"
                          strokeWidth={2.2}
                          strokeDasharray="6 4"
                        />
                      </g>
                    )}
                    {showTargetHighlight && (
                      <circle
                        data-export-ignore="true"
                        cx="0"
                        cy="0"
                        r={ballRadiusPx + 4.2}
                        fill="none"
                        stroke="rgba(253, 224, 71, 0.72)"
                        strokeWidth={2}
                        style={{ pointerEvents: 'none' }}
                      />
                    )}
                    {isHeld && !isOverRemoveZone && (
                      <g data-export-ignore="true" style={{ pointerEvents: 'none' }}>
                        <circle
                          cx="0"
                          cy="0"
                          r={ballRadiusPx + 14}
                          fill="rgba(56, 189, 248, 0.12)"
                          stroke="#e6dcc0"
                          strokeWidth={2}
                          strokeDasharray="6 4"
                        />
                      </g>
                    )}
                    <g className={isHeld ? 'tg-ball-held' : undefined}>
                      <Ball
                        ballType={ball.ballType}
                        groupOnly={ball.groupOnly}
                        radius={ballRadiusPx}
                        ballStyle={ballStyleId}
                        counterRotateDeg={counterRotateDeg}
                        isDragging={isHeld}
                      />
                    </g>
                  </g>
                );
              })}
            </g>

            {/* Drag handles of the selected markup item (above the balls, so an arrow's tail on a ball is grabbable) */}
            {selectedHandleAnnotation && (
              <AnnotationHandles
                annotation={selectedHandleAnnotation}
                tableSizeId={tableSizeId}
                visualScale={visualScale}
                balls={balls}
                activeNode={activeNode}
                snapPx={nodeSnap?.px}
                snapKind={nodeSnap?.kind}
                onStartDragNode={handleStartDragNode}
              />
            )}

            {/* A resting press fills this ring; when it closes, the item under it lifts */}
            {holdCue && (
              <g
                key={holdCue.key}
                data-export-ignore="true"
                data-testid="hold-ring"
                className="tg-hold-ring"
                transform={`translate(${holdCue.px.x}, ${holdCue.px.y})`}
                style={{ pointerEvents: 'none', '--hold-ms': `${holdCue.ms}ms` } as React.CSSProperties}
              >
                <circle r={touchRingR} fill="none" stroke="rgba(14, 13, 11, 0.55)" strokeWidth={6 * tableUnitsPerCssPx} />
                <circle
                  r={touchRingR}
                  pathLength={100}
                  fill="none"
                  stroke="#7dd3fc"
                  strokeWidth={3.4 * tableUnitsPerCssPx}
                  strokeLinecap="round"
                />
              </g>
            )}

            {/* Ripple where a long press picks something up */}
            {liftPulse && (
              <circle
                key={liftPulse.key}
                className="tg-lift-pulse"
                data-export-ignore="true"
                data-testid="lift-pulse"
                cx={liftPulse.px.x}
                cy={liftPulse.px.y}
                r={touchRingR}
                fill="rgba(125, 211, 252, 0.14)"
                stroke="#7dd3fc"
                strokeWidth={3.4 * tableUnitsPerCssPx}
                style={{ pointerEvents: 'none' }}
              />
            )}

            {/* Elevated 2.5D Jump Layer (OUTSIDE clipPath so arcs & flying balls clear obstacles and rails cleanly!) */}
            {(activeSimToRender || airborneBalls.length > 0) && (
              <g data-export-ignore="true" style={{ pointerEvents: 'none' }}>
                {/* Lifted 3D Parabolic Jump Arcs */}
                {activeSimToRender &&
                  pathMode === 'full' &&
                  activeSimToRender.trails.map((tr) => {
                    const hasAirborne = tr.points.some((p) => (p.z ?? 0) > 0.0015);
                    if (!hasAirborne) return null;
                    const liftedPtsStr = tr.points
                      .map((p) => {
                        const px = feltToTablePx(p);
                        const liftPx = Math.max(0, p.z ?? 0) * pxPerM * 1.15;
                        const lx = px.x + screenUpSvg.x * liftPx;
                        const ly = px.y + screenUpSvg.y * liftPx;
                        return `${lx.toFixed(1)},${ly.toFixed(1)}`;
                      })
                      .join(' ');
                    const arcColor = activeSimToRender.jumpedOffTable ? '#fb7185' : '#38bdf8';
                    const arcHalo = activeSimToRender.jumpedOffTable ? '#f43f5e' : '#a855f7';

                    return (
                      <g key={`arc-${tr.ballId}`} opacity={replaySimulation ? 0.65 : 0.96}>
                        <polyline
                          points={liftedPtsStr}
                          fill="none"
                          stroke={arcHalo}
                          strokeOpacity={0.48}
                          strokeWidth={7.2 * (isPortrait ? 1.18 : 1)}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                        <polyline
                          points={liftedPtsStr}
                          fill="none"
                          stroke={arcColor}
                          strokeWidth={3.4 * (isPortrait ? 1.18 : 1)}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </g>
                    );
                  })}

                {/* Aiming Clearance Halos (Emerald CLEAR ✓ / Rose CLIP!), Apex Height Badge & First-Contact Ghost Ball */}
                {pathMode !== 'off' && !replaySimulation && liveSimPreview && (
                  <>
                    {(liveSimPreview.clearedBallIds ?? []).map((id) => {
                      const b = balls.find((x) => x.id === id);
                      if (!b) return null;
                      const bPx = feltToTablePx({ u: b.u, v: b.v });
                      const badgeX = bPx.x + screenUpSvg.x * (ballRadiusPx + 20 * visualScale);
                      const badgeY = bPx.y + screenUpSvg.y * (ballRadiusPx + 20 * visualScale);
                      return (
                        <g key={`clear-${id}`}>
                          <circle
                            cx={bPx.x}
                            cy={bPx.y}
                            r={ballRadiusPx + 6.5}
                            fill="rgba(52, 211, 153, 0.12)"
                            stroke="#34d399"
                            strokeWidth={2.6}
                          />
                          <g transform={`translate(${badgeX.toFixed(1)}, ${badgeY.toFixed(1)}) rotate(${counterRotateDeg})`}>
                            <rect
                              x={-33 * visualScale}
                              y={-10 * visualScale}
                              width={66 * visualScale}
                              height={20 * visualScale}
                              rx={10 * visualScale}
                              fill="rgba(6, 78, 59, 0.94)"
                              stroke="#34d399"
                              strokeWidth={1.4}
                            />
                            <text
                              x="0"
                              y="0.5"
                              textAnchor="middle"
                              dominantBaseline="central"
                              fontSize={10.5 * visualScale}
                              fontWeight="800"
                              fill="#a7f3d0"
                              fontFamily="Barlow, -apple-system, sans-serif"
                            >
                              CLEAR ✓
                            </text>
                          </g>
                        </g>
                      );
                    })}

                    {(liveSimPreview.clippedBallIds ?? []).map((id) => {
                      const b = balls.find((x) => x.id === id);
                      if (!b) return null;
                      const bPx = feltToTablePx({ u: b.u, v: b.v });
                      const badgeX = bPx.x + screenUpSvg.x * (ballRadiusPx + 20 * visualScale);
                      const badgeY = bPx.y + screenUpSvg.y * (ballRadiusPx + 20 * visualScale);
                      return (
                        <g key={`clip-${id}`}>
                          <circle
                            cx={bPx.x}
                            cy={bPx.y}
                            r={ballRadiusPx + 6.5}
                            fill="rgba(251, 113, 133, 0.16)"
                            stroke="#fb7185"
                            strokeWidth={2.6}
                            strokeDasharray="5 3"
                          />
                          <g transform={`translate(${badgeX.toFixed(1)}, ${badgeY.toFixed(1)}) rotate(${counterRotateDeg})`}>
                            <rect
                              x={-26 * visualScale}
                              y={-10 * visualScale}
                              width={52 * visualScale}
                              height={20 * visualScale}
                              rx={10 * visualScale}
                              fill="rgba(136, 19, 55, 0.94)"
                              stroke="#fb7185"
                              strokeWidth={1.4}
                            />
                            <text
                              x="0"
                              y="0.5"
                              textAnchor="middle"
                              dominantBaseline="central"
                              fontSize={10.5 * visualScale}
                              fontWeight="800"
                              fill="#fecdd3"
                              fontFamily="Barlow, -apple-system, sans-serif"
                            >
                              CLIP!
                            </text>
                          </g>
                        </g>
                      );
                    })}

                    {/* Apex Height Badge at peak jump altitude */}
                    {(liveSimPreview.peakHeightM ?? 0) > 0.008 && (() => {
                      const cueTr = liveSimPreview.trails.find((t) => t.ballType === 'cue');
                      if (!cueTr || cueTr.points.length === 0) return null;
                      let peakPt = cueTr.points[0];
                      let maxZ = peakPt.z ?? 0;
                      for (let i = 1; i < cueTr.points.length; i++) {
                        const z = cueTr.points[i].z ?? 0;
                        if (z > maxZ) {
                          maxZ = z;
                          peakPt = cueTr.points[i];
                        }
                      }
                      const pPx = feltToTablePx(peakPt);
                      const liftPx = maxZ * pxPerM * 1.15;
                      const ax = pPx.x + screenUpSvg.x * (liftPx + 22 * visualScale);
                      const ay = pPx.y + screenUpSvg.y * (liftPx + 22 * visualScale);
                      const ballsHigh = (liveSimPreview.peakHeightM! / tableSpec.ballDiameterM).toFixed(1);
                      const label = `↑ ${ballsHigh} balls`;
                      const bw = Math.max(70, label.length * 7.2) * visualScale;
                      const bh = 21 * visualScale;
                      return (
                        <g transform={`translate(${ax.toFixed(1)}, ${ay.toFixed(1)}) rotate(${counterRotateDeg})`}>
                          <rect
                            x={-bw / 2}
                            y={-bh / 2}
                            width={bw}
                            height={bh}
                            rx={bh / 2}
                            fill="rgba(24, 16, 42, 0.94)"
                            stroke="#a855f7"
                            strokeWidth={1.5}
                          />
                          <text
                            x="0"
                            y="0.5"
                            textAnchor="middle"
                            dominantBaseline="central"
                            fontSize={10.8 * visualScale}
                            fontWeight="800"
                            fill="#e9d5ff"
                            fontFamily="Barlow, -apple-system, sans-serif"
                          >
                            {label}
                          </text>
                        </g>
                      );
                    })()}

                    {/* First-Contact Ghost Ball Outline & Cut-Angle Pill */}
                    {firstContactGhost && (
                      <g>
                        <circle
                          cx={firstContactGhost.ghostPx.x}
                          cy={firstContactGhost.ghostPx.y}
                          r={ballRadiusPx}
                          fill="rgba(255, 255, 255, 0.1)"
                          stroke="rgba(255, 255, 255, 0.72)"
                          strokeWidth={1.9}
                          strokeDasharray="4 3"
                        />
                        <circle
                          cx={firstContactGhost.contactPx.x}
                          cy={firstContactGhost.contactPx.y}
                          r={3.2}
                          fill="#ffffff"
                          stroke="#0e0d0b"
                          strokeWidth={1}
                        />
                        {firstContactGhost.cutDeg !== null && firstContactGhost.cutDeg <= 88 && (
                          <g
                            transform={`translate(${firstContactGhost.badgePx.x.toFixed(1)}, ${firstContactGhost.badgePx.y.toFixed(1)}) rotate(${counterRotateDeg})`}
                          >
                            <rect
                              x={-21 * visualScale}
                              y={-9.5 * visualScale}
                              width={42 * visualScale}
                              height={19 * visualScale}
                              rx={9.5 * visualScale}
                              fill="rgba(14, 13, 11, 0.88)"
                              stroke="rgba(255, 255, 255, 0.35)"
                              strokeWidth={1.2}
                            />
                            <text
                              x="0"
                              y="0.5"
                              textAnchor="middle"
                              dominantBaseline="central"
                              fontSize={10.5 * visualScale}
                              fontWeight="800"
                              fill="#f8fafc"
                              fontFamily="Barlow, -apple-system, sans-serif"
                            >
                              {firstContactGhost.cutDeg}°
                            </text>
                          </g>
                        )}
                      </g>
                    )}
                  </>
                )}

                {/* Pass 2a: Grounded Soft Elliptical Drop Shadows for Airborne Balls */}
                {airborneBalls.map((ball) => {
                  const z = ball.z ?? 0;
                  const px = feltToTablePx({ u: ball.u, v: ball.v });
                  const liftPx = z * pxPerM * 1.15;
                  const sx = px.x + shadowDownSvg.x * liftPx * 0.25;
                  const sy = px.y + shadowDownSvg.y * liftPx * 0.25;
                  const shadowRx = ballRadiusPx * Math.max(0.55, 1 - z * 2.8);
                  const shadowRy = shadowRx * 0.78;
                  const shadowOpacity = Math.max(0.14, 0.44 - z * 2.2);
                  return (
                    <ellipse
                      key={`air-shadow-${ball.id}`}
                      cx={sx}
                      cy={sy}
                      rx={shadowRx}
                      ry={shadowRy}
                      fill="#000000"
                      fillOpacity={shadowOpacity}
                    />
                  );
                })}

                {/* Pass 2b: Elevated Airborne Balls (sorted by z ascending, unclipped over balls & rails!) */}
                {airborneBalls.map((ball) => {
                  const z = ball.z ?? 0;
                  const px = feltToTablePx({ u: ball.u, v: ball.v });
                  const liftPx = z * pxPerM * 1.15;
                  const scale = 1 + Math.min(0.42, z / 0.48);
                  const bx = px.x + screenUpSvg.x * liftPx;
                  const by = px.y + screenUpSvg.y * liftPx;
                  return (
                    <g
                      key={`air-ball-${ball.id}`}
                      data-testid={`table-ball-${ball.ballType}`}
                      transform={`translate(${bx.toFixed(1)}, ${by.toFixed(1)}) scale(${scale.toFixed(3)})`}
                    >
                      {/* Subtle glowing violet/sky rim halo while airborne */}
                      <circle
                        cx="0"
                        cy="0"
                        r={ballRadiusPx + 3.2}
                        fill="none"
                        stroke="#a855f7"
                        strokeOpacity={0.58}
                        strokeWidth={2.4}
                      />
                      <circle
                        cx="0"
                        cy="0"
                        r={ballRadiusPx + 1.2}
                        fill="none"
                        stroke="#38bdf8"
                        strokeOpacity={0.75}
                        strokeWidth={1.2}
                      />
                      <Ball
                        ballType={ball.ballType}
                        groupOnly={balls.find(b => b.id === ball.id)?.groupOnly}
                        radius={ballRadiusPx}
                        ballStyle={ballStyleId}
                        counterRotateDeg={counterRotateDeg}
                        showShadow={false}
                      />
                    </g>
                  );
                })}
              </g>
            )}

            {/* Clean Rose Eraser Brush Ring Indicator (replaces circle-with-slash cursor!) */}
            {toolMode === 'eraser' && eraserCursorPx && !replaySimulation && (
              <g data-export-ignore="true" style={{ pointerEvents: 'none' }}>
                <circle
                  cx={eraserCursorPx.x}
                  cy={eraserCursorPx.y}
                  r={38}
                  fill="rgba(244, 63, 94, 0.14)"
                  stroke="#fb7185"
                  strokeWidth={2.4}
                  strokeDasharray="6 4"
                />
                <circle
                  cx={eraserCursorPx.x}
                  cy={eraserCursorPx.y}
                  r={3.5}
                  fill="#fb7185"
                />
              </g>
            )}

            {/* Shoot Mode Aim Reticle & Photorealistic Tournament SVG Cue Stick */}
            {cueStickGeom && (
              <g data-export-ignore="true" style={{ pointerEvents: 'none' }}>
                {/* Subtle primary aim sightline tinted by shot power */}
                <g clipPath={`url(#${feltClipId})`}>
                  <line
                    x1={cueStickGeom.cPx.x}
                    y1={cueStickGeom.cPx.y}
                    x2={cueStickGeom.tPx.x}
                    y2={cueStickGeom.tPx.y}
                    stroke={cueStickGeom.speedColor}
                    strokeOpacity={0.5}
                    strokeWidth={2.2}
                    strokeDasharray="5 5"
                  />
                </g>
                {/* Transparent Draggable Aim & Power Reticle (never blocks balls underneath!) */}
                <g>
                  <circle
                    cx={cueStickGeom.tPx.x}
                    cy={cueStickGeom.tPx.y}
                    r={18 * visualScale}
                    fill={cueStickGeom.speedColor}
                    fillOpacity={draggingReticle ? 0.16 : 0.08}
                    stroke={cueStickGeom.speedColor}
                    strokeOpacity={draggingReticle ? 0.95 : 0.8}
                    strokeWidth={draggingReticle ? 2.6 : 2.1}
                  />
                  {/* Open crosshair ticks leaving the center crystal-clear over any ball */}
                  {[
                    [1, 0],
                    [-1, 0],
                    [0, 1],
                    [0, -1],
                  ].map(([dx, dy], i) => (
                    <line
                      key={i}
                      x1={cueStickGeom.tPx.x + dx * 6.5 * visualScale}
                      y1={cueStickGeom.tPx.y + dy * 6.5 * visualScale}
                      x2={cueStickGeom.tPx.x + dx * 13 * visualScale}
                      y2={cueStickGeom.tPx.y + dy * 13 * visualScale}
                      stroke={cueStickGeom.speedColor}
                      strokeOpacity={0.85}
                      strokeWidth={1.8}
                      strokeLinecap="round"
                    />
                  ))}
                  {draggingReticle && (
                    <g
                      transform={`translate(${(cueStickGeom.tPx.x + screenUpSvg.x * (28 * visualScale)).toFixed(1)}, ${(cueStickGeom.tPx.y + screenUpSvg.y * (28 * visualScale)).toFixed(1)}) rotate(${counterRotateDeg})`}
                    >
                      <rect
                        x={-28 * visualScale}
                        y={-10 * visualScale}
                        width={56 * visualScale}
                        height={20 * visualScale}
                        rx={10 * visualScale}
                        fill="rgba(14, 13, 11, 0.92)"
                        stroke={cueStickGeom.speedColor}
                        strokeWidth={1.4}
                      />
                      <text
                        x="0"
                        y="0.5"
                        textAnchor="middle"
                        dominantBaseline="central"
                        fontSize={10.5 * visualScale}
                        fontWeight="800"
                        fill={cueStickGeom.speedColor}
                        fontFamily="Barlow, -apple-system, sans-serif"
                      >
                        PWR {cueStickGeom.speedFine.toFixed(1)}
                      </text>
                    </g>
                  )}
                </g>

                {/* Detailed Tapered Tournament Pool Cue Stick */}
                {(() => {
                  const L = cueStickGeom.stickLen;
                  const xFerrule = Math.min(16, L * 0.06);
                  const xJointStart = L * 0.48;
                  const xJointEnd = L * 0.525;
                  const xWrapStart = L * 0.69;
                  const xWrapEnd = L * 0.885;
                  const xCapStart = L * 0.945;
                  const xCapEnd = L * 0.978;

                  // Smooth continuous half-width taper along cue axis (tip -> butt)
                  const halfW = (x: number) => 3.5 + (x / L) * 4.2;
                  const poly = (x1: number, x2: number) => {
                    const r1 = halfW(x1);
                    const r2 = halfW(x2);
                    return `${x1.toFixed(1)},${(-r1).toFixed(2)} ${x2.toFixed(1)},${(-r2).toFixed(2)} ${x2.toFixed(1)},${r2.toFixed(2)} ${x1.toFixed(1)},${r1.toFixed(2)}`;
                  };
                  // A strip along the cue between two fractions of its half-width (-1 top, 1 bottom)
                  const band = (x1: number, x2: number, f1: number, f2: number) => {
                    const r1 = halfW(x1);
                    const r2 = halfW(x2);
                    return `${x1.toFixed(1)},${(r1 * f1).toFixed(2)} ${x2.toFixed(1)},${(r2 * f1).toFixed(2)} ${x2.toFixed(1)},${(r2 * f2).toFixed(2)} ${x1.toFixed(1)},${(r1 * f2).toFixed(2)}`;
                  };
                  // Round-looking section of the cue from plain fills: body, a highlight strip and
                  // a shaded underside. Deliberately no SVG gradients: on some Android GPUs a
                  // gradient-filled shape that is being rotated flashes as a filled rectangle.
                  const section = (
                    x1: number,
                    x2: number,
                    body: string,
                    light: number,
                    shade: number
                  ) => (
                    <>
                      <polygon points={poly(x1, x2)} fill={body} />
                      <polygon points={band(x1, x2, -0.72, -0.2)} fill="#ffffff" fillOpacity={light} />
                      <polygon points={band(x1, x2, 0.4, 1)} fill="#000000" fillOpacity={shade} />
                    </>
                  );

                  // Shadow shifts more at higher cue elevation (and steeper for jump cues) to sell 3D height
                  const jumpShadowBoost = cueStickGeom.isJumpCue ? 5 : 0;
                  const shX = 4 + (cueStickGeom.elevDeg / 80) * 10 + jumpShadowBoost;
                  const shY = 7 + (cueStickGeom.elevDeg / 80) * 14 + jumpShadowBoost * 1.2;

                  return (
                    <g ref={cueBodyRef}>
                      {/* Soft grounded table shadow */}
                      <g
                        transform={`translate(${(cueStickGeom.tip.x + shX).toFixed(1)}, ${(cueStickGeom.tip.y + shY).toFixed(1)}) rotate(${cueStickGeom.backAngleDeg.toFixed(2)})`}
                      >
                        {/* One shape with its own opacity (no see-through group to composite) */}
                        <path
                          d={`M 0 ${(-halfW(0)).toFixed(2)} L ${L.toFixed(1)} ${(-halfW(L)).toFixed(2)} Q ${(L + 4.6).toFixed(1)} 0 ${L.toFixed(1)} ${halfW(L).toFixed(2)} L 0 ${halfW(0).toFixed(2)} Z`}
                          fill="#000000"
                          fillOpacity={cueStickGeom.isJumpCue ? 0.36 : 0.42}
                        />
                      </g>

                      {/* Cue stick body in local tip-to-butt coordinates */}
                      <g
                        data-testid="cue-stick"
                        transform={`translate(${cueStickGeom.tip.x.toFixed(1)}, ${cueStickGeom.tip.y.toFixed(1)}) rotate(${cueStickGeom.backAngleDeg.toFixed(2)})`}
                      >
                        {cueStickGeom.isJumpCue ? (
                          <>
                            {/* Phenolic Jump Cue: Bright Violet/Sky Phenolic Tip + Carbon-Black Shaft */}
                            <path
                              d={`M 0 ${(-halfW(0) + 0.5).toFixed(2)} Q -4.6 0 0 ${(halfW(0) - 0.5).toFixed(2)} L 5.2 ${halfW(5.2).toFixed(2)} L 5.2 ${(-halfW(5.2)).toFixed(2)} Z`}
                              fill="#a855f7"
                            />
                            <ellipse cx={-0.6} cy={-1.1} rx={1.8} ry={1.1} fill="#38bdf8" fillOpacity={0.92} />
                            {/* Carbon-black phenolic ferrule + cyan accent ring */}
                            {section(5.2, xFerrule, '#18181b', 0.45, 0.35)}
                            <polygon points={poly(xFerrule - 2.2, xFerrule)} fill="#38bdf8" />
                            {/* Sleek Carbon-Fiber Jump Shaft */}
                            {section(xFerrule, xJointStart, '#23232a', 0.36, 0.48)}
                            <line
                              x1={xFerrule + 2}
                              y1={-1.4}
                              x2={xJointStart - 2}
                              y2={-2.0}
                              stroke="rgba(192,132,252,0.45)"
                              strokeWidth={1.1}
                            />
                            {/* Quick-Release Jump Joint with Violet Ringwork */}
                            {section(xJointStart, xJointEnd, '#a1a1aa', 0.75, 0.4)}
                            <polygon points={poly(xJointStart - 2.5, xJointStart)} fill="#a855f7" />
                            <polygon points={poly(xJointEnd, xJointEnd + 2.5)} fill="#38bdf8" />
                            {/* Textured Compact Carbon Jump Handle */}
                            {section(xJointEnd + 2.5, xCapEnd, '#16161b', 0.28, 0.52)}
                            <line
                              x1={xWrapStart}
                              y1={0}
                              x2={xCapStart}
                              y2={0}
                              stroke="rgba(168,85,247,0.28)"
                              strokeWidth={halfW(xWrapStart) * 1.35}
                              strokeDasharray="2 2.4"
                            />
                            <path
                              d={`M ${xCapEnd.toFixed(1)} ${(-halfW(xCapEnd)).toFixed(2)} L ${L.toFixed(1)} ${(-halfW(L) * 0.85).toFixed(2)} Q ${(L + 5.2).toFixed(1)} 0 ${L.toFixed(1)} ${(halfW(L) * 0.85).toFixed(2)} L ${xCapEnd.toFixed(1)} ${halfW(xCapEnd).toFixed(2)} Z`}
                              fill="#09090b"
                            />
                            <polygon
                              points={poly(5.2, xCapEnd)}
                              fill="none"
                              stroke="rgba(168,85,247,0.55)"
                              strokeWidth={0.9}
                            />
                          </>
                        ) : (
                          <>
                            {/* 1. Master Blue Chalked Leather Dome Tip */}
                            <path
                              d={`M 0 ${(-halfW(0) + 0.6).toFixed(2)} Q -4.6 0 0 ${(halfW(0) - 0.6).toFixed(2)} L 4.5 ${halfW(4.5).toFixed(2)} L 4.5 ${(-halfW(4.5)).toFixed(2)} Z`}
                              fill="#2563eb"
                            />
                            {/* Chalk powder highlight on tip */}
                            <ellipse cx={-0.6} cy={-1.1} rx={1.8} ry={1.1} fill="#7dd3fc" fillOpacity={0.85} />
                            {/* Layered leather tip pad */}
                            <polygon points={poly(3.2, 5.4)} fill="#5c3a21" />

                            {/* 2. Ivory Ferrule */}
                            {section(5.4, xFerrule, '#efedea', 0.7, 0.2)}

                            {/* 3. Pro-Taper Canadian Hard-Rock Maple Shaft */}
                            {section(xFerrule, xJointStart, '#e6cb98', 0.55, 0.26)}
                            {/* Specular shaft highlight ridge */}
                            <line
                              x1={xFerrule + 2}
                              y1={-1.4}
                              x2={xJointStart - 2}
                              y2={-2.1}
                              stroke="rgba(255,255,255,0.42)"
                              strokeWidth={1.1}
                            />

                            {/* 4. Stainless Joint Collar + Phenolic & Emerald/Gold Ringwork */}
                            {section(xJointStart, xJointEnd, '#c2c2c9', 0.8, 0.45)}
                            <polygon points={poly(xJointStart - 3.5, xJointStart)} fill="#18181b" />
                            <polygon points={poly(xJointStart - 1.4, xJointStart)} fill="#34d399" />
                            <polygon points={poly(xJointEnd, xJointEnd + 3.5)} fill="#18181b" />
                            <polygon points={poly(xJointEnd, xJointEnd + 1.5)} fill="#fbbf24" />

                            {/* 5. Glossy Ebony Forearm with Classic Flame-Maple Spliced Points */}
                            {section(xJointEnd + 3.5, xWrapStart, '#1f1f24', 0.3, 0.5)}
                            <polygon
                              points={`${(xJointEnd + 9).toFixed(1)},0 ${(xWrapStart - 3).toFixed(1)},${(-halfW(xWrapStart) * 0.56).toFixed(2)} ${(xWrapStart - 3).toFixed(1)},${(halfW(xWrapStart) * 0.56).toFixed(2)}`}
                              fill="#f5a524"
                              fillOpacity={0.92}
                            />
                            {/* Center ivory diamond inlay inside forearm */}
                            <polygon
                              points={`${(xWrapStart - 16).toFixed(1)},0 ${(xWrapStart - 10).toFixed(1)},-2.3 ${(xWrapStart - 4).toFixed(1)},0 ${(xWrapStart - 10).toFixed(1)},2.3`}
                              fill="#fefce8"
                            />

                            {/* 6. Textured Black Irish-Linen Grip Wrap */}
                            {section(xWrapStart, xWrapEnd, '#26262b', 0.14, 0.45)}
                            <line
                              x1={xWrapStart + 3}
                              y1={0}
                              x2={xWrapEnd - 3}
                              y2={0}
                              stroke="rgba(255,255,255,0.14)"
                              strokeWidth={halfW(xWrapStart) * 1.45}
                              strokeDasharray="1.8 2.4"
                            />
                            {/* Wrap border trim rings */}
                            <polygon points={poly(xWrapStart, xWrapStart + 1.8)} fill="#d4d4d8" />
                            <polygon points={poly(xWrapEnd - 1.8, xWrapEnd)} fill="#d4d4d8" />

                            {/* 7. Ebony Butt Sleeve + Gold Diamond + Ivory Butt Cap + Rubber Bumper */}
                            {section(xWrapEnd, xCapStart, '#1f1f24', 0.3, 0.5)}
                            <polygon
                              points={`${(xWrapEnd + (xCapStart - xWrapEnd) * 0.25).toFixed(1)},0 ${(xWrapEnd + (xCapStart - xWrapEnd) * 0.52).toFixed(1)},-2.7 ${(xWrapEnd + (xCapStart - xWrapEnd) * 0.78).toFixed(1)},0 ${(xWrapEnd + (xCapStart - xWrapEnd) * 0.52).toFixed(1)},2.7`}
                              fill="#fbbf24"
                            />
                            {section(xCapStart, xCapEnd, '#efedea', 0.7, 0.2)}
                            {/* Rounded rubber bumper */}
                            <path
                              d={`M ${xCapEnd.toFixed(1)} ${(-halfW(xCapEnd)).toFixed(2)} L ${L.toFixed(1)} ${(-halfW(L) * 0.85).toFixed(2)} Q ${(L + 5.2).toFixed(1)} 0 ${L.toFixed(1)} ${(halfW(L) * 0.85).toFixed(2)} L ${xCapEnd.toFixed(1)} ${halfW(xCapEnd).toFixed(2)} Z`}
                              fill="#18181b"
                            />
                            {/* Crisp overall top rim outline for legibility on dark cloth */}
                            <polygon
                              points={poly(5.4, xCapEnd)}
                              fill="none"
                              stroke="rgba(0,0,0,0.45)"
                              strokeWidth={0.85}
                            />
                          </>
                        )}
                        {/* Brief hint along the shaft, in the actual pull direction. */}
                        <g transform={`translate(${L * 0.37} 0) scale(${tableUnitsPerCssPx})`}
                          visibility={cuePull ? 'hidden' : 'visible'}>
                          <path className="tg-cue-hint" d="M-5 -5 L0 0 L-5 5 M2 -5 L7 0 L2 5"
                            stroke="#ffe4a1" strokeWidth={2.3} strokeLinecap="round" strokeLinejoin="round"
                            fill="none" />
                        </g>
                      </g>

                      {/* Elevated Jump / Massé Angle Micro-Badge on Cue when elevated > 12° or Jump Mode */}
                      {(cueStickGeom.elevDeg > 12 || cueStickGeom.isJumpCue) && (
                        <g
                          transform={`translate(${(cueStickGeom.tip.x + screenUpSvg.x * 26 * visualScale).toFixed(1)}, ${(cueStickGeom.tip.y + screenUpSvg.y * 26 * visualScale).toFixed(1)}) rotate(${counterRotateDeg})`}
                        >
                          <rect
                            x={(cueStickGeom.isJumpCue ? -40 : -26) * visualScale}
                            y={-11 * visualScale}
                            width={(cueStickGeom.isJumpCue ? 80 : 52) * visualScale}
                            height={22 * visualScale}
                            rx={11 * visualScale}
                            fill={cueStickGeom.isJumpCue ? 'rgba(28, 16, 48, 0.94)' : 'rgba(14, 13, 11, 0.9)'}
                            stroke={cueStickGeom.isJumpCue ? '#a855f7' : '#fbbf24'}
                            strokeWidth={1.5}
                          />
                          <text
                            x="0"
                            y="0.5"
                            textAnchor="middle"
                            dominantBaseline="central"
                            fontSize={11 * visualScale}
                            fontWeight="800"
                            fill={cueStickGeom.isJumpCue ? '#e9d5ff' : '#fde68a'}
                            fontFamily="Barlow, -apple-system, sans-serif"
                          >
                            {cueStickGeom.isJumpCue
                              ? `JUMP ${Math.round(cueStickGeom.elevDeg)}°`
                              : `${Math.round(cueStickGeom.elevDeg)}°`}
                          </text>
                        </g>
                      )}
                    </g>
                  );
                })()}
              </g>
            )}
            {/* Match Mode: Interactive Call Pocket Targets (Miniclip-style pocket selection) */}
            {callPocketRequired && !replaySimulation && onCallPocket && (
              <g data-export-ignore="true" data-testid="call-pocket-targets">
                {TABLE_ARTWORK.pockets.map((p) => {
                  const selected = calledPocketId === p.id;
                  const awaiting = !calledPocketId;
                  const ringR = p.radius * 0.88;
                  return (
                    <g
                      key={p.id}
                      data-testid={`call-pocket-${p.id}`}
                      data-called={selected || undefined}
                      transform={`translate(${p.x}, ${p.y})`}
                      style={{ cursor: 'pointer', pointerEvents: 'all' }}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        onCallPocket(p.id);
                      }}
                    >
                      <circle r={p.radius + 18} fill="transparent" />
                      <circle
                        className={awaiting ? 'tg-pocket-pulse' : undefined}
                        r={ringR}
                        fill={
                          selected
                            ? 'rgba(16, 185, 129, 0.28)'
                            : awaiting
                              ? 'rgba(251, 191, 36, 0.18)'
                              : 'rgba(255, 255, 255, 0.06)'
                        }
                        stroke={selected ? '#34d399' : awaiting ? '#fbbf24' : 'rgba(255,255,255,0.34)'}
                        strokeWidth={selected ? 4.2 : awaiting ? 3.2 : 2}
                        strokeDasharray={selected ? undefined : '9 6'}
                      />
                      {selected && (
                        <>
                          <circle r={ringR * 0.48} fill="none" stroke="#fde68a" strokeWidth={2.4} />
                          <line x1={-ringR * 0.65} y1={0} x2={ringR * 0.65} y2={0} stroke="#fde68a" strokeWidth={2} />
                          <line x1={0} y1={-ringR * 0.65} x2={0} y2={ringR * 0.65} stroke="#fde68a" strokeWidth={2} />
                        </>
                      )}
                    </g>
                  );
                })}
              </g>
            )}
          </svg>
        </div>
      </div>

      {/* 2.5x Live Optical Precision Magnifier Loupe while dragging any ball */}
      {(() => {
        if (!draggedBallId || !dragStagePos || isOverRemoveZone) return null;
        const activeBall = renderedBalls.find((b) => b.id === draggedBallId);
        if (!activeBall) return null;

        const bPx = feltToTablePx({ u: activeBall.u, v: activeBall.v });
        const loupeSize = 118;
        const halfSpan = 62; // ~2.5x magnification on mobile screens
        const lxRaw = (yAbove: boolean) => (yAbove ? dragStagePos.x : dragStagePos.x + (dragStagePos.x < stageSize.width / 2 ? 1 : -1) * (loupeSize / 2 + 46));
        const lx = Math.max(loupeSize / 2 + 10, Math.min(stageSize.width - loupeSize / 2 - 10, lxRaw(dragStagePos.y > loupeSize + 44)));
        // Above the ball when there is room, otherwise beside it: never under the hand
        const above = dragStagePos.y > loupeSize + 44;
        const ly = above
          ? dragStagePos.y - 98
          : Math.max(loupeSize / 2 + 10, dragStagePos.y + 6);

        const { dx: dX, dy: dY } = feltToDiamondCoords({ u: activeBall.u, v: activeBall.v });
        const nearDiamond =
          Math.abs(dX - Math.round(dX * 2) / 2) < 0.08 &&
          Math.abs(dY - Math.round(dY * 2) / 2) < 0.08;

        const nearbyBalls = renderedBalls.filter((b) => {
          const p = feltToTablePx({ u: b.u, v: b.v });
          return Math.hypot(p.x - bPx.x, p.y - bPx.y) <= halfSpan + ballRadiusPx * 1.6;
        });

        return (
          <div
            data-testid="ball-drag-loupe"
            className="absolute z-50 pointer-events-none select-none flex flex-col items-center"
            style={{
              left: `${lx}px`,
              top: `${ly}px`,
              transform: 'translate(-50%, -50%)',
            }}
          >
            <div
              className={`relative rounded-full overflow-hidden shadow-[0_14px_38px_rgba(0,0,0,0.85)] border-[2.5px] transition-colors ${
                nearDiamond
                  ? 'border-emerald-400 ring-2 ring-emerald-400/35'
                  : 'border-sky-300/90 ring-2 ring-sky-400/25'
              }`}
              style={{ width: `${loupeSize}px`, height: `${loupeSize}px` }}
            >
              <svg
                width={loupeSize}
                height={loupeSize}
                viewBox={`${bPx.x - halfSpan} ${bPx.y - halfSpan} ${halfSpan * 2} ${halfSpan * 2}`}
                style={{
                  transform: isPortrait ? 'rotate(-90deg)' : undefined,
                }}
              >
                <rect
                  x={bPx.x - halfSpan}
                  y={bPx.y - halfSpan}
                  width={halfSpan * 2}
                  height={halfSpan * 2}
                  fill="#0b0e11"
                />
                <image
                  href={brunswickClothPng}
                  x="0"
                  y="0"
                  width={TABLE_ARTWORK.width}
                  height={TABLE_ARTWORK.height}
                  style={{
                    filter: clothPreset.cssFilter === 'none' ? undefined : clothPreset.cssFilter,
                  }}
                />
                <image
                  href={brunswickRailsPng}
                  x="0"
                  y="0"
                  width={TABLE_ARTWORK.width}
                  height={TABLE_ARTWORK.height}
                  style={{
                    filter: brandPreset.railCssFilter === 'none' ? undefined : brandPreset.railCssFilter,
                  }}
                />
                {pocketOverlayUrl && (
                  <image
                    href={pocketOverlayUrl}
                    x="0"
                    y="0"
                    width={TABLE_ARTWORK.width}
                    height={TABLE_ARTWORK.height}
                    style={{
                      filter: clothPreset.cssFilter === 'none' ? undefined : clothPreset.cssFilter,
                    }}
                  />
                )}
                {/* Fine diamond alignment crosslines inside magnifier */}
                {[1, 2, 3, 4, 5, 6, 7].map((d) => {
                  const gx = TABLE_ARTWORK.felt.left + (d / 8) * TABLE_ARTWORK.felt.width;
                  if (Math.abs(gx - bPx.x) > halfSpan) return null;
                  return (
                    <line
                      key={`lx-${d}`}
                      x1={gx}
                      y1={TABLE_ARTWORK.felt.top}
                      x2={gx}
                      y2={TABLE_ARTWORK.felt.bottom}
                      stroke="rgba(255,255,255,0.22)"
                      strokeWidth={0.9}
                      strokeDasharray="3 4"
                    />
                  );
                })}
                {[1, 2, 3].map((d) => {
                  const gy = TABLE_ARTWORK.felt.top + (d / 4) * TABLE_ARTWORK.felt.height;
                  if (Math.abs(gy - bPx.y) > halfSpan) return null;
                  return (
                    <line
                      key={`ly-${d}`}
                      x1={TABLE_ARTWORK.felt.left}
                      y1={gy}
                      x2={TABLE_ARTWORK.felt.right}
                      y2={gy}
                      stroke="rgba(255,255,255,0.22)"
                      strokeWidth={0.9}
                      strokeDasharray="3 4"
                    />
                  );
                })}

                {/* Zoomed nearby & active balls */}
                {nearbyBalls.map((b) => {
                  const bp = feltToTablePx({ u: b.u, v: b.v });
                  return (
                    <g key={b.id} transform={`translate(${bp.x}, ${bp.y})`}>
                      <Ball
                        ballType={b.ballType}
                        groupOnly={b.groupOnly}
                        radius={ballRadiusPx}
                        ballStyle={ballStyleId}
                        counterRotateDeg={counterRotateDeg}
                        isDragging={b.id === activeBall.id}
                      />
                    </g>
                  );
                })}

                {/* Hairline optical center reticle */}
                <line
                  x1={bPx.x - halfSpan}
                  y1={bPx.y}
                  x2={bPx.x - ballRadiusPx - 3}
                  y2={bPx.y}
                  stroke="rgba(255,255,255,0.55)"
                  strokeWidth={0.9}
                />
                <line
                  x1={bPx.x + ballRadiusPx + 3}
                  y1={bPx.y}
                  x2={bPx.x + halfSpan}
                  y2={bPx.y}
                  stroke="rgba(255,255,255,0.55)"
                  strokeWidth={0.9}
                />
                <line
                  x1={bPx.x}
                  y1={bPx.y - halfSpan}
                  x2={bPx.x}
                  y2={bPx.y - ballRadiusPx - 3}
                  stroke="rgba(255,255,255,0.55)"
                  strokeWidth={0.9}
                />
                <line
                  x1={bPx.x}
                  y1={bPx.y + ballRadiusPx + 3}
                  x2={bPx.x}
                  y2={bPx.y + halfSpan}
                  stroke="rgba(255,255,255,0.55)"
                  strokeWidth={0.9}
                />
                {/* Match Mode: Interactive Call Pocket Targets (Miniclip-style pocket selection) */}
            {callPocketRequired && !replaySimulation && onCallPocket && (
              <g data-export-ignore="true" data-testid="call-pocket-targets">
                {TABLE_ARTWORK.pockets.map((p) => {
                  const selected = calledPocketId === p.id;
                  const awaiting = !calledPocketId;
                  const ringR = p.radius * 0.88;
                  return (
                    <g
                      key={p.id}
                      data-testid={`call-pocket-${p.id}`}
                      data-called={selected || undefined}
                      transform={`translate(${p.x}, ${p.y})`}
                      style={{ cursor: 'pointer', pointerEvents: 'all' }}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        onCallPocket(p.id);
                      }}
                    >
                      <circle r={p.radius + 18} fill="transparent" />
                      <circle
                        className={awaiting ? 'tg-pocket-pulse' : undefined}
                        r={ringR}
                        fill={
                          selected
                            ? 'rgba(16, 185, 129, 0.28)'
                            : awaiting
                              ? 'rgba(251, 191, 36, 0.18)'
                              : 'rgba(255, 255, 255, 0.06)'
                        }
                        stroke={selected ? '#34d399' : awaiting ? '#fbbf24' : 'rgba(255,255,255,0.34)'}
                        strokeWidth={selected ? 4.2 : awaiting ? 3.2 : 2}
                        strokeDasharray={selected ? undefined : '9 6'}
                      />
                      {selected && (
                        <>
                          <circle r={ringR * 0.48} fill="none" stroke="#fde68a" strokeWidth={2.4} />
                          <line x1={-ringR * 0.65} y1={0} x2={ringR * 0.65} y2={0} stroke="#fde68a" strokeWidth={2} />
                          <line x1={0} y1={-ringR * 0.65} x2={0} y2={ringR * 0.65} stroke="#fde68a" strokeWidth={2} />
                        </>
                      )}
                    </g>
                  );
                })}
              </g>
            )}
          </svg>
            </div>

            {/* Live Diamond Coordinate Readout Chip + Downward Pointer showing it magnifies under finger */}
            <div
              className={`-mt-2.5 px-2 py-0.5 rounded-full text-[10px] font-bold tabular-nums shadow-lg border backdrop-blur-md ${
                nearDiamond
                  ? 'bg-emerald-500 text-zinc-950 border-emerald-200'
                  : 'bg-zinc-950/92 text-sky-200 border-sky-400/45'
              }`}
            >
              D {dX.toFixed(1)} × {dY.toFixed(1)}
            </div>
            {above && (
              <div
                aria-hidden="true"
                className="w-0 h-0 border-l-[6px] border-r-[6px] border-t-[7px] border-l-transparent border-r-transparent border-t-sky-300/80 mt-0.5 drop-shadow"
              />
            )}
          </div>
        );
      })()}
    </div>
  );
});

export default TableCanvas;
