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
  ClothColorId,
  CueTipState,
  FeltPoint,
  PlacedBall,
  ShotSimulationResult,
  StrokeStyle,
  TableBrandId,
  TablePoint,
  TableSizeId,
  ToolMode,
} from '@/types/tangent';
import {
  CLOTH_COLORS,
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
import { getSpeedColor, hitTestAnnotation, snapTablePoint } from '@/lib/geometry';
import type { DrillScanGrade } from '@/lib/table-scanner';
import Ball from './Ball';
import DiagramLayer, {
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
  replaySimulation: ShotSimulationResult | null;
  replayTime: number;
  /** Camera scan real-to-virtual crossfade props */
  scanOverlayUrl?: string | null;
  scanOverlayOpacity?: number;
  scanOverlayAnimated?: boolean;
  drillScanGrade?: DrillScanGrade | null;
  onAimChange: (felt: FeltPoint) => void;
  onSelectAnnotation: (id: string | null) => void;
  onBallDragStart: () => void;
  onBallMove: (ballId: string, felt: FeltPoint) => void;
  onBallDragMoveClient: (clientX: number, clientY: number) => void;
  onBallDragEndClient: (ballId: string, clientX: number, clientY: number) => void;
  onBallRemove: (ballId: string) => void;
  onAddAnnotation: (ann: Annotation) => void;
  onUpdateAnnotation: (id: string, updater: (ann: Annotation) => Annotation, recordUndo?: boolean) => void;
  onDeleteAnnotation: (id: string) => void;
  onRequestTextInput: (felt: FeltPoint) => void;
  onZoomChange?: (zoom: number) => void;
  onInteractingChange?: (active: boolean) => void;
}

interface BallDragState {
  ballId: string;
  pointerId: number;
  grabOffsetPx: TablePoint;
  lastPx: TablePoint;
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

/** Smoothly interpolate ball positions from recorded 60fps physics keyframes at any time t */
function sampleReplayBalls(sim: ShotSimulationResult, t: number): PlacedBall[] {
  const { frames } = sim;
  if (frames.length === 0) return sim.finalBalls;
  if (t <= frames[0].t) {
    return frames[0].balls
      .filter((b) => !b.pocketed)
      .map((b) => ({ id: b.id, ballType: b.ballType, u: b.u, v: b.v }));
  }
  const lastFrame = frames[frames.length - 1];
  if (t >= lastFrame.t) {
    return lastFrame.balls
      .filter((b) => !b.pocketed)
      .map((b) => ({ id: b.id, ballType: b.ballType, u: b.u, v: b.v }));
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

  const result: PlacedBall[] = [];
  for (let i = 0; i < f0.balls.length; i++) {
    const b0 = f0.balls[i];
    const b1 = f1.balls[i];
    if (b0.pocketed) continue;
    if (b1 && b1.pocketed && alpha > 0.5) continue;
    result.push({
      id: b0.id,
      ballType: b0.ballType,
      u: b1 ? b0.u + (b1.u - b0.u) * alpha : b0.u,
      v: b1 ? b0.v + (b1.v - b0.v) * alpha : b0.v,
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
    replaySimulation,
    replayTime,
    scanOverlayUrl,
    scanOverlayOpacity = 0,
    scanOverlayAnimated = false,
    drillScanGrade,
    onAimChange,
    onSelectAnnotation,
    onBallDragStart,
    onBallMove,
    onBallDragMoveClient,
    onBallDragEndClient,
    onBallRemove,
    onAddAnnotation,
    onUpdateAnnotation,
    onDeleteAnnotation,
    onRequestTextInput,
    onZoomChange,
    onInteractingChange,
  },
  ref
) {
  const stageRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const feltClipId = `tangent-felt-clip-${useId()}`;

  const [stageSize, setStageSize] = useState({ width: 1200, height: 640 });
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [draggedBallId, setDraggedBallId] = useState<string | null>(null);
  const [dragStagePos, setDragStagePos] = useState<{ x: number; y: number } | null>(null);
  const [draftPreview, setDraftPreview] = useState<DraftAnnotationPreview | null>(null);
  const [cueChainPoints, setCueChainPoints] = useState<FeltPoint[]>([]);
  const [cueChainCursor, setCueChainCursor] = useState<FeltPoint | null>(null);
  const [eraserCursorPx, setEraserCursorPx] = useState<TablePoint | null>(null);

  const ballsRef = useRef(balls);
  ballsRef.current = balls;
  const annotationsRef = useRef(annotations);
  annotationsRef.current = annotations;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const panRef = useRef(pan);
  panRef.current = pan;

  const ballDragRef = useRef<BallDragState | null>(null);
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
  /**
   * Set while the finger is steering the stick by its butt: the stick pivots on the cue ball
   * and follows the finger, so the shot points the opposite way from the finger.
   */
  const aimSteerRef = useRef<{
    pointerId: number;
    /** Stick angle minus finger angle at the moment of the grab, so nothing jumps */
    angleOffset: number;
    aimLen: number;
    startClient: { x: number; y: number };
    moved: boolean;
  } | null>(null);
  const curveHandleDragRef = useRef<{ id: string; pointerId: number } | null>(null);
  const eraserDraggingRef = useRef<number | null>(null);
  const erasedIdsThisStrokeRef = useRef<Set<string>>(new Set());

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

      if (toolMode !== 'move') return;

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

      ballDragRef.current = {
        ballId: ball.id,
        pointerId: e.pointerId,
        grabOffsetPx: { x: ballPx.x - pointerPx.x, y: ballPx.y - pointerPx.y },
        lastPx: ballPx,
      };
      setDraggedBallId(ball.id);
      onInteractingChange?.(true);
      onBallDragStart();
    },
    [clientToTablePx, onBallDragStart, onBallRemove, onInteractingChange, onSelectAnnotation, replaySimulation, toolMode]
  );

  const handleBallPointerMove = useCallback(
    (e: React.PointerEvent<SVGGElement>, ballId: string) => {
      const drag = ballDragRef.current;
      if (!drag || drag.ballId !== ballId || drag.pointerId !== e.pointerId) return;

      e.preventDefault();
      e.stopPropagation();
      onBallDragMoveClient(e.clientX, e.clientY);
      const stageRect = stageRef.current?.getBoundingClientRect();
      if (stageRect) {
        setDragStagePos({ x: e.clientX - stageRect.left, y: e.clientY - stageRect.top });
      }

      const pointerPx = clientToTablePx(e.clientX, e.clientY);
      const desiredPx: TablePoint = {
        x: pointerPx.x + drag.grabOffsetPx.x,
        y: pointerPx.y + drag.grabOffsetPx.y,
      };

      const obstacles = ballsRef.current
        .filter((b) => b.id !== ballId)
        .map((b) => feltToTablePx({ u: b.u, v: b.v }));

      const resolvedPx = resolveDraggedBallPx(drag.lastPx, desiredPx, obstacles, tableSizeId);
      drag.lastPx = resolvedPx;
      onBallMove(ballId, tablePxToFelt(resolvedPx));
    },
    [clientToTablePx, onBallDragMoveClient, onBallMove, tableSizeId]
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
      setDraggedBallId(null);
      setDragStagePos(null);
      onInteractingChange?.(false);
      onBallDragEndClient(ballId, e.clientX, e.clientY);
    },
    [onBallDragEndClient, onInteractingChange]
  );

  const handleStartDragCurveControl = useCallback(
    (e: React.PointerEvent<SVGCircleElement>, id: string) => {
      e.preventDefault();
      e.stopPropagation();
      curveHandleDragRef.current = { id, pointerId: e.pointerId };
      try {
        stageRef.current?.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      onUpdateAnnotation(id, (ann) => ann, true);
    },
    [onUpdateAnnotation]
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
        // Touching the stick itself grabs it; anywhere else on the cloth means "aim here"
        aimSteerRef.current = null;
        const grab = cueGrabInfoRef.current;
        const stage = tableRef.current?.getBoundingClientRect();
        if (grab && stage && stage.width > 0) {
          const cssPerTablePx =
            (isPortrait ? stage.height : stage.width) / TABLE_ARTWORK.width;
          const reach = 26 / Math.max(0.05, cssPerTablePx); // a thumb's width either side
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
          // A ball lying under the stick is still a ball to aim at
          const onABall = ballsRef.current.some((b) => {
            if (b.ballType === 'cue') return false;
            const p = feltToTablePx({ u: b.u, v: b.v });
            return Math.hypot(p.x - rawPx.x, p.y - rawPx.y) <= grab.ballRadiusPx * 1.7;
          });
          if (onStick && !onABall) {
            aimSteerRef.current = {
              pointerId: e.pointerId,
              angleOffset: Math.atan2(uy, ux) - Math.atan2(-relY, -relX),
              aimLen,
              startClient: { x: e.clientX, y: e.clientY },
              moved: false,
            };
            return;
          }
        }
        onAimChange(tablePxToFelt(rawPx));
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
        const hit = hitTestAnnotation(rawPx, annotationsRef.current, tableSizeId, 24);
        if (hit) {
          onSelectAnnotation(hit.id);
          return;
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

      if (toolMode === 'text') {
        onRequestTextInput(tablePxToFelt(rawPx));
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
      clientToTablePx,
      isPortrait,
      onAimChange,
      onDeleteAnnotation,
      onInteractingChange,
      onRequestTextInput,
      onSelectAnnotation,
      replaySimulation,
      snapEnabled,
      tableSizeId,
      toolMode,
    ]
  );

  const handleStagePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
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

      if (aimDraggingRef.current === e.pointerId) {
        const rawPx = clientToTablePx(e.clientX, e.clientY);
        const steer = aimSteerRef.current;
        const grab = cueGrabInfoRef.current;
        if (steer && steer.pointerId === e.pointerId && grab) {
          if (
            !steer.moved &&
            Math.hypot(e.clientX - steer.startClient.x, e.clientY - steer.startClient.y) < 6
          ) {
            return; // not a drag yet
          }
          steer.moved = true;
          const relX = rawPx.x - grab.cPx.x;
          const relY = rawPx.y - grab.cPx.y;
          // Right on top of the cue ball there is no direction to read
          if (Math.hypot(relX, relY) < grab.ballRadiusPx * 1.2) return;
          const angle = Math.atan2(-relY, -relX) + steer.angleOffset;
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
          onAimChange(
            tablePxToFelt({ x: grab.cPx.x + dirX * len, y: grab.cPx.y + dirY * len })
          );
          return;
        }
        onAimChange(tablePxToFelt(rawPx));
        return;
      }

      if (curveHandleDragRef.current && curveHandleDragRef.current.pointerId === e.pointerId) {
        const rawPx = clientToTablePx(e.clientX, e.clientY);
        const felt = tablePxToFelt(rawPx);
        const id = curveHandleDragRef.current.id;
        onUpdateAnnotation(id, (ann) => (ann.type === 'curve' ? { ...ann, control: felt } : ann), false);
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
      buildDraftForGesture,
      clientToTablePx,
      cueChainPoints.length,
      onAimChange,
      onDeleteAnnotation,
      onUpdateAnnotation,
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

      if (aimDraggingRef.current === e.pointerId) {
        aimDraggingRef.current = null;
        // The stick is a handle: touching it without dragging leaves the aim alone
        aimSteerRef.current = null;
        onInteractingChange?.(false);
        try {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        } catch {
          // ignore
        }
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

      if (curveHandleDragRef.current?.pointerId === e.pointerId) {
        curveHandleDragRef.current = null;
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

      if (gesture.mode === 'cue-path') {
        setDraftPreview(null);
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
        if (gesture.mode === 'curve') {
          const hit = hitTestAnnotation(rawPx, annotationsRef.current, tableSizeId, 34);
          if (hit && hit.type === 'curve') {
            onSelectAnnotation(hit.id);
          }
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
      clientToTablePx,
      cueChainPoints.length,
      drawArrowEnd,
      drawColor,
      drawStrokeStyle,
      onAddAnnotation,
      onSelectAnnotation,
      snapEnabled,
      tableSizeId,
    ]
  );

  const clothPreset = CLOTH_COLORS[clothColorId];
  const brandPreset = TABLE_BRANDS[tableBrandId];
  const tableSpec = TABLE_SIZES[tableSizeId];
  const ballRadiusPx = getBallRadiusPx(tableSizeId);
  const counterRotateDeg = isPortrait ? 90 : 0;
  // Boost diagram typography & stroke readability on narrow mobile portrait viewports
  const visualScale = isPortrait ? 1.42 : 1.0;

  const renderedBalls = useMemo(
    () => (replaySimulation ? sampleReplayBalls(replaySimulation, replayTime) : balls),
    [balls, replaySimulation, replayTime]
  );

  const cueBall = useMemo(() => balls.find((b) => b.ballType === 'cue') ?? null, [balls]);

  const cursorClass =
    toolMode === 'eraser'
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

  // Cue stick geometry while aiming in Shoot mode (with fine speed pullback + 3D cue elevation foreshortening!)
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
    const speedFine = cueTip.speedFine ?? cueTip.speed;
    const elevDeg = Math.max(0, Math.min(80, cueTip.elevationDeg ?? 5));
    const cosElev = Math.cos((elevDeg * Math.PI) / 180);
    // Pull cue stick back smoothly proportional to continuous shot speed (1.0 .. 5.0)
    const tipGap = ballRadiusPx + 10 + (speedFine - 1) * 14;
    // Overhead perspective foreshortening as cue elevates toward steep massé (0°..80°)
    const stickLen = Math.max(92, 370 * Math.max(0.24, cosElev));
    const tip = { x: cPx.x - ux * tipGap, y: cPx.y - uy * tipGap };
    const backAngleDeg = (Math.atan2(-uy, -ux) * 180) / Math.PI;
    const speedColor = getSpeedColor(speedFine);
    return { cPx, tPx, tip, stickLen, backAngleDeg, elevDeg, speedFine, speedColor };
  }, [
    aimTargetFelt,
    ballRadiusPx,
    cueBall,
    cueTip.elevationDeg,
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
      style={{ touchAction: 'none' }}
      onWheel={handleWheel}
      onPointerDown={handleStagePointerDown}
      onPointerMove={handleStagePointerMove}
      onPointerUp={handleStagePointerUp}
      onPointerCancel={handleStagePointerUp}
      onPointerLeave={() => {
        if (eraserDraggingRef.current === null) setEraserCursorPx(null);
      }}
    >
      {/* Multi-bounce cue path finish / cancel bar */}
      {toolMode === 'cue-path' && cueChainPoints.length > 0 && (
        <div
          className="absolute top-2 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 px-3 py-1.5 rounded-full bg-zinc-900/95 border border-sky-400/40 shadow-xl backdrop-blur-md"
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

            {/* Felt Markings: Pool Kitchen/Spots OR Snooker Baulk Line + D + 6 Spots */}
            <g clipPath={`url(#${feltClipId})`} opacity={showDiamondGrid ? 1 : 0.55}>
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

              {showDiamondGrid && (
                <>
                  {[1, 2, 3, 4, 5, 6, 7].map((d) => {
                    const x = TABLE_ARTWORK.felt.left + (d / 8) * TABLE_ARTWORK.felt.width;
                    return (
                      <line
                        key={`vx-${d}`}
                        x1={x}
                        y1={TABLE_ARTWORK.felt.top}
                        x2={x}
                        y2={TABLE_ARTWORK.felt.bottom}
                        stroke="rgba(255, 255, 255, 0.15)"
                        strokeWidth={d === 4 ? 1.8 : 1.1}
                        strokeDasharray={d === 2 ? undefined : '4 6'}
                      />
                    );
                  })}
                  {[1, 2, 3].map((d) => {
                    const y = TABLE_ARTWORK.felt.top + (d / 4) * TABLE_ARTWORK.felt.height;
                    return (
                      <line
                        key={`hy-${d}`}
                        x1={TABLE_ARTWORK.felt.left}
                        y1={y}
                        x2={TABLE_ARTWORK.felt.right}
                        y2={y}
                        stroke="rgba(255, 255, 255, 0.15)"
                        strokeWidth={d === 2 ? 1.8 : 1.1}
                        strokeDasharray="4 6"
                      />
                    );
                  })}
                </>
              )}
            </g>

            {/* Diagram / Guide Annotations Layer */}
            <DiagramLayer
              annotations={combinedAnnotations}
              draft={draftPreview}
              selectedId={selectedAnnotationId}
              tableSizeId={tableSizeId}
              counterRotateDeg={counterRotateDeg}
              visualScale={visualScale}
              interactiveHandles={(toolMode === 'move' || toolMode === 'curve') && !replaySimulation}
              onStartDragCurveControl={handleStartDragCurveControl}
              onSelectAnnotation={
                (toolMode === 'move' || toolMode === 'curve') && !replaySimulation
                  ? onSelectAnnotation
                  : undefined
              }
            />

            {/* Real-Time Physics Simulation Preview & Replay Trails */}
            {activeSimToRender && (
              <g data-export-ignore="true" style={{ pointerEvents: 'none' }}>
                {activeSimToRender.trails.map((tr) => {
                  const isCue = tr.ballType === 'cue';
                  const willPocket = pocketedIdSet.has(tr.ballId);
                  const ptsStr = tr.points
                    .map((p) => {
                      const px = feltToTablePx(p);
                      return `${px.x.toFixed(1)},${px.y.toFixed(1)}`;
                    })
                    .join(' ');
                  const strokeColor = isCue
                    ? activeSimToRender.scratched
                      ? '#fb7185'
                      : '#38bdf8'
                    : willPocket
                      ? '#34d399'
                      : '#fbbf24';
                  const lastPt = feltToTablePx(tr.points[tr.points.length - 1]);

                  return (
                    <g key={tr.ballId} opacity={replaySimulation ? 0.52 : 0.92}>
                      <polyline
                        points={ptsStr}
                        fill="none"
                        stroke="rgba(0,0,0,0.45)"
                        strokeWidth={(isCue ? 5.2 : 5.6) * (isPortrait ? 1.18 : 1)}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                      <polyline
                        points={ptsStr}
                        fill="none"
                        stroke={strokeColor}
                        strokeWidth={(isCue ? 3.2 : 3.6) * (isPortrait ? 1.18 : 1)}
                        strokeDasharray={isCue ? '9 6' : undefined}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                      {/* Final predicted resting ghost ring while aiming */}
                      {!replaySimulation && !willPocket && (
                        <circle
                          cx={lastPt.x}
                          cy={lastPt.y}
                          r={ballRadiusPx}
                          fill={isCue ? 'rgba(56, 189, 248, 0.14)' : 'rgba(251, 191, 36, 0.14)'}
                          stroke={strokeColor}
                          strokeWidth={2.2}
                          strokeDasharray="5 4"
                        />
                      )}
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
                          fill="rgba(9, 11, 15, 0.92)"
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
                          fontFamily="Inter, -apple-system, sans-serif"
                        >
                          {label}
                        </text>
                      </g>
                    </>
                  );
                })()}
              </g>
            )}

            {/* Balls Layer */}
            <g clipPath={`url(#${feltClipId})`}>
              {renderedBalls.map((ball) => {
                const px = feltToTablePx({ u: ball.u, v: ball.v });
                const isDragging = draggedBallId === ball.id;
                const fadeRemove = isDragging && isOverRemoveZone;
                const ballPointerEvents =
                  !replaySimulation && (toolMode === 'move' || toolMode === 'eraser') ? 'all' : 'none';

                return (
                  <g
                    key={ball.id}
                    data-testid={`table-ball-${ball.ballType}`}
                    transform={`translate(${px.x}, ${px.y})`}
                    style={{
                      cursor:
                        toolMode === 'eraser'
                          ? 'pointer'
                          : isDragging
                            ? 'grabbing'
                            : 'grab',
                      pointerEvents: ballPointerEvents,
                      touchAction: 'none',
                      opacity: fadeRemove ? 0.36 : 1,
                      transition: 'opacity 120ms ease',
                    }}
                    onPointerDown={(e) => handleBallPointerDown(e, ball)}
                    onPointerMove={(e) => handleBallPointerMove(e, ball.id)}
                    onPointerUp={(e) => finishBallDrag(e, ball.id)}
                    onPointerCancel={(e) => finishBallDrag(e, ball.id)}
                    onDoubleClick={(e) => {
                      if (toolMode !== 'move' || replaySimulation) return;
                      e.stopPropagation();
                      onBallRemove(ball.id);
                    }}
                  >
                    <circle cx="0" cy="0" r={Math.round(ballRadiusPx * 1.65)} fill="transparent" />
                    <Ball
                      ballType={ball.ballType}
                      radius={ballRadiusPx}
                      ballStyle={ballStyleId}
                      counterRotateDeg={counterRotateDeg}
                      isDragging={isDragging}
                    />
                  </g>
                );
              })}
            </g>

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
                {/* Draggable Aim Reticle */}
                <circle
                  cx={cueStickGeom.tPx.x}
                  cy={cueStickGeom.tPx.y}
                  r={18 * visualScale}
                  fill={`${cueStickGeom.speedColor}22`}
                  stroke={cueStickGeom.speedColor}
                  strokeWidth={2.4}
                />
                <circle cx={cueStickGeom.tPx.x} cy={cueStickGeom.tPx.y} r={4.2} fill={cueStickGeom.speedColor} />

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

                  // Shadow shifts slightly more at higher cue elevation to sell 3D height
                  const shX = 4 + (cueStickGeom.elevDeg / 80) * 10;
                  const shY = 7 + (cueStickGeom.elevDeg / 80) * 14;

                  return (
                    <>
                      {/* Soft grounded table shadow */}
                      <g
                        transform={`translate(${(cueStickGeom.tip.x + shX).toFixed(1)}, ${(cueStickGeom.tip.y + shY).toFixed(1)}) rotate(${cueStickGeom.backAngleDeg.toFixed(2)})`}
                      >
                        {/* One shape with its own opacity (no see-through group to composite) */}
                        <path
                          d={`M 0 ${(-halfW(0)).toFixed(2)} L ${L.toFixed(1)} ${(-halfW(L)).toFixed(2)} Q ${(L + 4.6).toFixed(1)} 0 ${L.toFixed(1)} ${halfW(L).toFixed(2)} L 0 ${halfW(0).toFixed(2)} Z`}
                          fill="#000000"
                          fillOpacity={0.42}
                        />
                      </g>

                      {/* Cue stick body in local tip-to-butt coordinates */}
                      <g
                        transform={`translate(${cueStickGeom.tip.x.toFixed(1)}, ${cueStickGeom.tip.y.toFixed(1)}) rotate(${cueStickGeom.backAngleDeg.toFixed(2)})`}
                      >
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
                      </g>

                      {/* Elevated Massé Angle Micro-Badge on Cue when elevated > 12° */}
                      {cueStickGeom.elevDeg > 12 && (
                        <g
                          transform={`translate(${cueStickGeom.tip.x.toFixed(1)}, ${(cueStickGeom.tip.y - 26 * visualScale).toFixed(1)}) rotate(${counterRotateDeg})`}
                        >
                          <rect
                            x={-26 * visualScale}
                            y={-11 * visualScale}
                            width={52 * visualScale}
                            height={22 * visualScale}
                            rx={11 * visualScale}
                            fill="rgba(9, 11, 15, 0.9)"
                            stroke="#fbbf24"
                            strokeWidth={1.5}
                          />
                          <text
                            x="0"
                            y="0.5"
                            textAnchor="middle"
                            dominantBaseline="central"
                            fontSize={11.5 * visualScale}
                            fontWeight="800"
                            fill="#fde68a"
                            fontFamily="Inter, -apple-system, sans-serif"
                          >
                            {Math.round(cueStickGeom.elevDeg)}°
                          </text>
                        </g>
                      )}
                    </>
                  );
                })()}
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
        const lx = Math.max(loupeSize / 2 + 10, Math.min(stageSize.width - loupeSize / 2 - 10, dragStagePos.x));
        const above = dragStagePos.y > loupeSize + 44;
        const ly = above ? dragStagePos.y - 98 : dragStagePos.y + 98;

        const dX = activeBall.u * 8;
        const dY = activeBall.v * 4;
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
              </svg>
            </div>

            {/* Live Diamond Coordinate Readout Chip */}
            <div
              className={`-mt-2.5 px-2 py-0.5 rounded-full text-[10px] font-bold tabular-nums shadow-lg border backdrop-blur-md ${
                nearDiamond
                  ? 'bg-emerald-500 text-zinc-950 border-emerald-200'
                  : 'bg-zinc-950/92 text-sky-200 border-sky-400/45'
              }`}
            >
              D {dX.toFixed(1)} × {dY.toFixed(1)}
            </div>
          </div>
        );
      })()}
    </div>
  );
});

export default TableCanvas;
