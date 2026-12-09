import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import brunswickClothPng from '@/assets/tables/brunswick-cloth.png';
import brunswickRailsPng from '@/assets/tables/brunswick-rails.png';
import type {
  Annotation,
  BallStyleId,
  ClothColorId,
  FeltPoint,
  PlacedBall,
  StrokeStyle,
  TablePoint,
  TableSizeId,
  ToolMode,
} from '@/types/tangent';
import {
  CLOTH_COLORS,
  feltToTablePx,
  getBallRadiusPx,
  SPOTS,
  TABLE_ARTWORK,
  tablePxToFelt,
} from '@/lib/table-spec';
import { resolveDraggedBallPx } from '@/lib/ball-placement';
import { hitTestAnnotation, snapTablePoint } from '@/lib/geometry';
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
  clothColorId: ClothColorId;
  ballStyleId: BallStyleId;
  isPortrait: boolean;
  showDiamondGrid: boolean;
  snapEnabled: boolean;
  toolMode: ToolMode;
  drawColor: string;
  drawStrokeStyle: StrokeStyle;
  drawArrowEnd: boolean;
  selectedAnnotationId: string | null;
  isOverRemoveZone: boolean;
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

const TableCanvas = forwardRef<TableCanvasHandle, TableCanvasProps>(function TableCanvas(
  {
    balls,
    annotations,
    guideAnnotations = [],
    showGuide = true,
    tableSizeId,
    clothColorId,
    ballStyleId,
    isPortrait,
    showDiamondGrid,
    snapEnabled,
    toolMode,
    drawColor,
    drawStrokeStyle,
    drawArrowEnd,
    selectedAnnotationId,
    isOverRemoveZone,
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
  const [draftPreview, setDraftPreview] = useState<DraftAnnotationPreview | null>(null);
  const [cueChainPoints, setCueChainPoints] = useState<FeltPoint[]>([]);
  const [cueChainCursor, setCueChainCursor] = useState<FeltPoint | null>(null);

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
  const curveHandleDragRef = useRef<{ id: string; pointerId: number } | null>(null);

  // Multi-touch pinch zoom & stage pan tracking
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

  // Clear in-progress multi-point cue path if user switches tools
  useEffect(() => {
    if (toolMode !== 'cue-path') {
      setCueChainPoints([]);
      setCueChainCursor(null);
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

  // Reset pan/zoom when orientation switches
  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [isPortrait]);

  const padX = stageSize.width >= 768 ? 24 : 8;
  const padY = stageSize.width >= 768 ? 16 : 6;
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

  // Exact client -> table pixel coordinate conversion (accounting for zoom, pan & -90deg portrait rotation)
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

  // Desktop wheel zoom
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

  // ---------- Ball Pointer Handlers (Move / Eraser) ----------

  const handleBallPointerDown = useCallback(
    (e: React.PointerEvent<SVGGElement>, ball: PlacedBall) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;

      if (toolMode === 'eraser') {
        e.preventDefault();
        e.stopPropagation();
        onBallRemove(ball.id);
        return;
      }

      // In drawing modes, let the stage handle snapping straight onto the ball!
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

      ballDragRef.current = {
        ballId: ball.id,
        pointerId: e.pointerId,
        grabOffsetPx: { x: ballPx.x - pointerPx.x, y: ballPx.y - pointerPx.y },
        lastPx: ballPx,
      };
      setDraggedBallId(ball.id);
      onBallDragStart();
    },
    [clientToTablePx, onBallDragStart, onBallRemove, onSelectAnnotation, toolMode]
  );

  const handleBallPointerMove = useCallback(
    (e: React.PointerEvent<SVGGElement>, ballId: string) => {
      const drag = ballDragRef.current;
      if (!drag || drag.ballId !== ballId || drag.pointerId !== e.pointerId) return;

      e.preventDefault();
      e.stopPropagation();
      onBallDragMoveClient(e.clientX, e.clientY);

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
      onBallDragEndClient(ballId, e.clientX, e.clientY);
    },
    [onBallDragEndClient]
  );

  // ---------- Curve Handle Drag ----------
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
      // Snapshot undo once at drag start
      onUpdateAnnotation(id, (ann) => ann, true);
    },
    [onUpdateAnnotation]
  );

  // ---------- Stage Pointer Handlers (Drawing, Erasing, Pinch-Zoom, Pan) ----------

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
          // Gentle automatic bow so curve immediately reads as a curve & can be bent further via handle
          const offset = Math.min(110, len * 0.22);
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
    [drawArrowEnd, drawColor, drawStrokeStyle]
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

      // Track touches for 2-finger pinch-to-zoom anywhere on the stage
      if (e.pointerType === 'touch') {
        activeTouchPointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (activeTouchPointers.current.size === 2) {
          // Cancel any in-progress single-finger draw/pan when second finger touches down
          drawGestureRef.current = null;
          singlePanRef.current = null;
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

      // Eraser: delete top-most annotation under pointer
      if (toolMode === 'eraser') {
        const hit = hitTestAnnotation(rawPx, annotationsRef.current, tableSizeId, 26);
        if (hit) {
          onDeleteAnnotation(hit.id);
        }
        return;
      }

      // Move mode: select annotation or pan when zoomed
      if (toolMode === 'move') {
        const hit = hitTestAnnotation(rawPx, annotationsRef.current, tableSizeId, 22);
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

      // Text tool: open callout input at tap point
      if (toolMode === 'text') {
        const snapped = snapEnabled
          ? snapTablePoint(rawPx, ballsRef.current, tableSizeId, { snapBalls: false, snapPockets: false })
          : { point: tablePxToFelt(rawPx) };
        onRequestTextInput(snapped.point);
        return;
      }

      // Drawing gestures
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
    },
    [
      clientToTablePx,
      onDeleteAnnotation,
      onRequestTextInput,
      onSelectAnnotation,
      snapEnabled,
      tableSizeId,
      toolMode,
    ]
  );

  const handleStagePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      // Pinch-zoom handling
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

      // Curve control point handle drag
      if (curveHandleDragRef.current && curveHandleDragRef.current.pointerId === e.pointerId) {
        const rawPx = clientToTablePx(e.clientX, e.clientY);
        const felt = tablePxToFelt(rawPx);
        const id = curveHandleDragRef.current.id;
        onUpdateAnnotation(
          id,
          (ann) => (ann.type === 'curve' ? { ...ann, control: felt } : ann),
          false
        );
        return;
      }

      // Pan when zoomed in Move mode
      if (singlePanRef.current && singlePanRef.current.pointerId === e.pointerId) {
        setPan({
          x: singlePanRef.current.startPan.x + (e.clientX - singlePanRef.current.startX),
          y: singlePanRef.current.startPan.y + (e.clientY - singlePanRef.current.startY),
        });
        return;
      }

      // Live cursor preview for multi-point cue path
      if (toolMode === 'cue-path' && cueChainPoints.length > 0 && !drawGestureRef.current) {
        const rawPx = clientToTablePx(e.clientX, e.clientY);
        const snap = snapEnabled
          ? snapTablePoint(rawPx, ballsRef.current, tableSizeId)
          : { point: tablePxToFelt(rawPx) };
        setCueChainCursor(snap.point);
        return;
      }

      // Active draw gesture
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
        if (activeTouchPointers.current.size < 2) {
          pinchStartRef.current = null;
        }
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

      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }

      const rawPx = clientToTablePx(e.clientX, e.clientY);
      const dragDist = Math.hypot(rawPx.x - gesture.startPx.x, rawPx.y - gesture.startPx.y);

      // Multi-rail Cue Path: tapping points builds a bounce chain; dragging > 28px draws a single arrow immediately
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
          // Tap to append a bounce waypoint
          setCueChainPoints((prev) => [...prev, gesture.startFelt]);
        }
        return;
      }

      // Single-drag shapes require meaningful movement (except zones which drop a sensible default size on tap)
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
        // Immediately select newly drawn curves so their bend handle is right there!
        if (committed.type === 'curve') {
          onSelectAnnotation(committed.id);
        }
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
  const ballRadiusPx = getBallRadiusPx(tableSizeId);
  const counterRotateDeg = isPortrait ? 90 : 0;

  const cursorClass =
    toolMode === 'eraser'
      ? 'cursor-not-allowed'
      : toolMode === 'move'
        ? zoom > 1.01
          ? 'cursor-grab'
          : 'cursor-default'
        : 'cursor-crosshair';

  const combinedAnnotations = showGuide
    ? [...guideAnnotations, ...annotations]
    : annotations;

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
    >
      {/* Multi-bounce cue path finish / cancel floating bar */}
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
              className="px-2.5 py-0.5 rounded-full bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-bold transition-colors"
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
            className="px-2 py-0.5 rounded-full bg-white/10 hover:bg-white/20 text-zinc-300 text-xs transition-colors"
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
        {/* Table Aspect Box (rotates -90deg cleanly for Portrait mobile) */}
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
          {/* Layer 1: Masked Cloth + Cushions (recolors dynamically without touching wood/metal) */}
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

          {/* Layer 2: Untouched Mahogany Rails, Nickel Castings, Diamonds, and Netted Pockets */}
          <img
            src={brunswickRailsPng}
            alt="Pool Table"
            className="block absolute inset-0 w-full h-full pointer-events-none select-none"
            draggable={false}
          />

          {/* Layer 3: Exact Isotropic SVG Stage (Diamond Grid + Shot Diagrams + Balls) */}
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

            {/* Subtle regulation Head String, Head Spot, Center Spot, Foot Spot (+ optional 8x4 Diamond Grid) */}
            <g clipPath={`url(#${feltClipId})`} opacity={showDiamondGrid ? 1 : 0.45}>
              {/* Head string (kitchen line at diamond 2) */}
              <line
                x1={feltToTablePx(SPOTS.headSpot).x}
                y1={TABLE_ARTWORK.felt.top}
                x2={feltToTablePx(SPOTS.headSpot).x}
                y2={TABLE_ARTWORK.felt.bottom}
                stroke="rgba(255, 255, 255, 0.24)"
                strokeWidth={1.6}
                strokeDasharray={showDiamondGrid ? undefined : '6 8'}
              />

              {/* Foot spot & Head spot markers */}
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

              {/* Full 8x4 Diamond reference grid when toggled ON */}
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
                        stroke="rgba(255, 255, 255, 0.14)"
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
                        stroke="rgba(255, 255, 255, 0.14)"
                        strokeWidth={d === 2 ? 1.8 : 1.1}
                        strokeDasharray="4 6"
                      />
                    );
                  })}
                </>
              )}
            </g>

            {/* Annotations / Shot Diagrams Layer */}
            <DiagramLayer
              annotations={combinedAnnotations}
              draft={draftPreview}
              selectedId={selectedAnnotationId}
              tableSizeId={tableSizeId}
              counterRotateDeg={counterRotateDeg}
              interactiveHandles={toolMode === 'move'}
              onStartDragCurveControl={handleStartDragCurveControl}
              onSelectAnnotation={toolMode === 'move' ? onSelectAnnotation : undefined}
            />

            {/* Multi-rail cue path live preview */}
            <MultiPointCuePreview
              points={cueChainPoints}
              cursor={cueChainCursor}
              color={drawColor}
              strokeStyle={drawStrokeStyle === 'solid' ? 'dashed' : drawStrokeStyle}
            />

            {/* Balls Layer */}
            <g clipPath={`url(#${feltClipId})`}>
              {balls.map((ball) => {
                const px = feltToTablePx({ u: ball.u, v: ball.v });
                const isDragging = draggedBallId === ball.id;
                const fadeRemove = isDragging && isOverRemoveZone;
                const ballPointerEvents = toolMode === 'move' || toolMode === 'eraser' ? 'all' : 'none';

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
                      if (toolMode !== 'move') return;
                      e.stopPropagation();
                      onBallRemove(ball.id);
                    }}
                  >
                    {/* Generous touch target around each ball */}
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
          </svg>
        </div>
      </div>
    </div>
  );
});

export default TableCanvas;
