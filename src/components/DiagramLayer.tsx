import type {
  Annotation,
  FeltPoint,
  TablePoint,
  TableSizeId,
} from '@/types/tangent';
import {
  computeGhostBallGeometry,
  getStrokeDashArray,
  pointsToSmoothSvgPath,
} from '@/lib/geometry';
import {
  feltToTablePx,
  getBallRadiusPx,
  TABLE_ARTWORK,
} from '@/lib/table-spec';
import { getAnnotationNodeHandles, type AnnotationNode } from '@/lib/annotation-edit';

const MARKER_COLORS = [
  '#f8fafc',
  '#fbbf24',
  '#38bdf8',
  '#34d399',
  '#fb7185',
  '#fb923c',
  '#94a3b8',
];

function markerIdForColor(color: string): string {
  return `arrow-${color.replace('#', '')}`;
}

export interface DraftAnnotationPreview {
  annotation: Annotation;
  snapPx?: TablePoint;
  snapKind?: 'ball' | 'pocket';
}

interface DiagramLayerProps {
  annotations: readonly Annotation[];
  draft?: DraftAnnotationPreview | null;
  selectedId?: string | null;
  /** The item being carried across the cloth: its highlight is stronger than a selection's */
  liftedId?: string | null;
  tableSizeId: TableSizeId;
  counterRotateDeg: number;
  /** Boost stroke & badge readability on narrow phone screens (e.g. 1.4 in portrait) */
  visualScale?: number;
  onSelectAnnotation?: (id: string) => void;
}

export function DiagramMarkerDefs() {
  return (
    <defs>
      {MARKER_COLORS.map((color) => (
        <marker
          key={color}
          id={markerIdForColor(color)}
          viewBox="0 0 12 12"
          refX="9.2"
          refY="6"
          markerWidth="5.4"
          markerHeight="5.4"
          orient="auto-start-reverse"
        >
          <path d="M 1 1.6 L 10.6 6 L 1 10.4 L 3.2 6 Z" fill={color} />
        </marker>
      ))}
    </defs>
  );
}

function renderSingleAnnotation(
  ann: Annotation,
  tableSizeId: TableSizeId,
  counterRotateDeg: number,
  visualScale: number,
  isSelected: boolean,
  isDraft: boolean,
  onSelectAnnotation?: (id: string) => void,
  isLifted = false
) {
  const ballR = getBallRadiusPx(tableSizeId);
  const strokeBoost = 1 + (visualScale - 1) * 0.55;
  const opacity = isDraft ? 0.85 : 1;
  // Selected: a soft halo. Lifted (being moved): a brighter, wider one.
  const haloStroke = isLifted ? 'rgba(125, 211, 252, 0.78)' : 'rgba(56, 189, 248, 0.45)';
  const haloExtra = isLifted ? 14 : 8;
  const selectProps =
    !isDraft && !ann.locked && onSelectAnnotation
      ? {
          onClick: (e: React.MouseEvent) => {
            e.stopPropagation();
            onSelectAnnotation(ann.id);
          },
        }
      : {};

  switch (ann.type) {
    case 'line': {
      const pts = ann.points.map(feltToTablePx);
      if (pts.length < 2) return null;
      const pointsStr = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
      const sw = ann.width * strokeBoost;
      const dash = getStrokeDashArray(ann.strokeStyle, sw);
      const markerEnd = ann.arrowEnd ? `url(#${markerIdForColor(ann.color)})` : undefined;

      return (
        <g key={ann.id} opacity={opacity} {...selectProps}>
          {isSelected && (
            <polyline
              points={pointsStr}
              fill="none"
              stroke={haloStroke}
              strokeWidth={sw + haloExtra}
              strokeLinecap="round"
              strokeLinejoin="round"
              data-export-ignore="true"
            />
          )}
          <polyline
            points={pointsStr}
            fill="none"
            stroke="rgba(0,0,0,0.48)"
            strokeWidth={sw + 2.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray={dash}
          />
          <polyline
            points={pointsStr}
            fill="none"
            stroke={ann.color}
            strokeWidth={sw}
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray={dash}
            markerEnd={markerEnd}
          />
          {pts.slice(1, -1).map((pt, idx) => (
            <circle
              key={idx}
              cx={pt.x}
              cy={pt.y}
              r={sw * 1.45}
              fill={ann.color}
              stroke="#0e0d0b"
              strokeWidth={1.6}
            />
          ))}
        </g>
      );
    }

    case 'curve': {
      const s = feltToTablePx(ann.start);
      const c = feltToTablePx(ann.control);
      const e = feltToTablePx(ann.end);
      const d = `M ${s.x.toFixed(1)} ${s.y.toFixed(1)} Q ${c.x.toFixed(1)} ${c.y.toFixed(1)} ${e.x.toFixed(1)} ${e.y.toFixed(1)}`;
      const sw = ann.width * strokeBoost;
      const dash = getStrokeDashArray(ann.strokeStyle, sw);
      const markerEnd = ann.arrowEnd ? `url(#${markerIdForColor(ann.color)})` : undefined;

      return (
        <g key={ann.id} opacity={opacity} {...selectProps}>
          {isSelected && (
            <path
              d={d}
              fill="none"
              stroke={haloStroke}
              strokeWidth={sw + haloExtra}
              strokeLinecap="round"
              data-export-ignore="true"
            />
          )}
          <path
            d={d}
            fill="none"
            stroke="rgba(0,0,0,0.48)"
            strokeWidth={sw + 2.6}
            strokeLinecap="round"
            strokeDasharray={dash}
          />
          <path
            d={d}
            fill="none"
            stroke={ann.color}
            strokeWidth={sw}
            strokeLinecap="round"
            strokeDasharray={dash}
            markerEnd={markerEnd}
          />
        </g>
      );
    }

    case 'zone': {
      const center = feltToTablePx(ann.center);
      const rx = Math.max(14, ann.rx * TABLE_ARTWORK.felt.width);
      const ry = Math.max(14, ann.ry * TABLE_ARTWORK.felt.height);
      const fill =
        ann.variant === 'danger'
          ? 'rgba(251, 113, 133, 0.24)'
          : ann.variant === 'target'
            ? 'rgba(52, 211, 153, 0.24)'
            : 'rgba(248, 250, 252, 0.16)';
      const stroke =
        ann.variant === 'danger'
          ? '#fb7185'
          : ann.variant === 'target'
            ? '#34d399'
            : ann.color;
      const lblFont = 13 * visualScale;
      const lblH = 26 * visualScale;
      const lblW = ann.label ? ann.label.length * (9.2 * visualScale) + 26 * visualScale : 0;
      // The pill is turned upright on a portrait table, so there it is its width that has to
      // clear the ring (it used to run back across the zone and under the ball sitting in it)
      const lblTurned = Math.abs(Math.round(counterRotateDeg / 90)) % 2 === 1;
      const lblClear = (lblTurned ? lblW : lblH) / 2 + 5 * visualScale;

      return (
        <g key={ann.id} opacity={opacity} {...selectProps}>
          {isLifted && (
            <ellipse
              cx={center.x}
              cy={center.y}
              rx={rx + 7}
              ry={ry + 7}
              fill="none"
              stroke={haloStroke}
              strokeWidth={7}
              data-export-ignore="true"
            />
          )}
          <ellipse
            cx={center.x}
            cy={center.y}
            rx={rx}
            ry={ry}
            fill={fill}
            stroke={stroke}
            strokeWidth={(isSelected ? 4 : 2.8) * strokeBoost}
            strokeDasharray="9 6"
          />
          <circle cx={center.x} cy={center.y} r={3.8 * strokeBoost} fill={stroke} opacity={0.85} />
          {ann.label && (
            <g transform={`translate(${center.x}, ${center.y + ry + lblClear}) rotate(${counterRotateDeg})`}>
              <rect
                x={-lblW / 2}
                y={-lblH / 2}
                width={lblW}
                height={lblH}
                rx={lblH / 2}
                fill="rgba(14, 13, 11, 0.9)"
                stroke={stroke}
                strokeWidth={1.6}
              />
              <text
                x="0"
                y="0.5"
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={lblFont}
                fontWeight="800"
                letterSpacing="0.06em"
                fill={stroke}
                fontFamily="Barlow, -apple-system, sans-serif"
              >
                {ann.label}
              </text>
            </g>
          )}
        </g>
      );
    }

    case 'ghost': {
      const g = computeGhostBallGeometry(ann.objectPos, ann.targetPos, tableSizeId, ann.cuePos);
      const objColor = ann.color || '#fbbf24';
      const tangentColor = '#34d399';
      const aimColor = '#38bdf8';
      const badgeFont = 13.5 * visualScale;
      const badgeH = 26 * visualScale;
      const badgeW = (g.isBackCut ? 94 : 56) * visualScale;

      return (
        <g key={ann.id} opacity={opacity} {...selectProps}>
          {isLifted && (
            <line
              x1={g.objectPx.x}
              y1={g.objectPx.y}
              x2={g.targetPx.x}
              y2={g.targetPx.y}
              stroke={haloStroke}
              strokeWidth={3.5 * strokeBoost + haloExtra}
              strokeLinecap="round"
              data-export-ignore="true"
            />
          )}
          <line
            x1={g.objectPx.x}
            y1={g.objectPx.y}
            x2={g.targetPx.x}
            y2={g.targetPx.y}
            stroke="rgba(0,0,0,0.48)"
            strokeWidth={5.6 * strokeBoost}
            strokeLinecap="round"
          />
          <line
            x1={g.objectPx.x}
            y1={g.objectPx.y}
            x2={g.targetPx.x}
            y2={g.targetPx.y}
            stroke={objColor}
            strokeWidth={3.5 * strokeBoost}
            strokeLinecap="round"
            markerEnd={`url(#${markerIdForColor(objColor)})`}
          />

          {g.cuePx && (
            <line
              x1={g.cuePx.x}
              y1={g.cuePx.y}
              x2={g.ghostPx.x}
              y2={g.ghostPx.y}
              stroke={g.isBackCut ? '#fb7185' : aimColor}
              strokeWidth={2.8 * strokeBoost}
              strokeDasharray="8 6"
              strokeLinecap="round"
            />
          )}

          {ann.showTangent && !g.isBackCut && (
            <>
              <line
                x1={g.tangentA.x}
                y1={g.tangentA.y}
                x2={g.tangentB.x}
                y2={g.tangentB.y}
                stroke="rgba(0,0,0,0.42)"
                strokeWidth={5 * strokeBoost}
                strokeDasharray="9 6"
                strokeLinecap="round"
              />
              <line
                x1={g.tangentA.x}
                y1={g.tangentA.y}
                x2={g.tangentB.x}
                y2={g.tangentB.y}
                stroke={tangentColor}
                strokeWidth={3 * strokeBoost}
                strokeDasharray="9 6"
                strokeLinecap="round"
                markerEnd={`url(#${markerIdForColor(tangentColor)})`}
              />
            </>
          )}

          <circle
            cx={g.ghostPx.x}
            cy={g.ghostPx.y}
            r={ballR}
            fill="rgba(255, 255, 255, 0.18)"
            stroke={isSelected ? '#38bdf8' : 'rgba(255, 255, 255, 0.94)'}
            strokeWidth={(isSelected ? 3.2 : 2.3) * strokeBoost}
            strokeDasharray="5 4"
          />
          <circle cx={g.ghostPx.x} cy={g.ghostPx.y} r={3.2 * strokeBoost} fill="#ffffff" />

          <circle
            cx={g.contactPx.x}
            cy={g.contactPx.y}
            r={4.5 * strokeBoost}
            fill="#fb7185"
            stroke="#ffffff"
            strokeWidth={1.6}
          />

          {g.cutAngleDeg !== null && (
            <g
              transform={`translate(${g.ghostPx.x}, ${g.ghostPx.y - ballR - 20 * visualScale}) rotate(${counterRotateDeg})`}
            >
              <rect
                x={-badgeW / 2}
                y={-badgeH / 2}
                width={badgeW}
                height={badgeH}
                rx={badgeH / 2}
                fill="rgba(14, 13, 11, 0.92)"
                stroke={g.isBackCut ? '#fb7185' : '#38bdf8'}
                strokeWidth={1.6}
              />
              <text
                x="0"
                y="0.5"
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={badgeFont}
                fontWeight="800"
                fill={g.isBackCut ? '#fda4af' : '#e0f2fe'}
                fontFamily="Barlow, -apple-system, sans-serif"
              >
                {g.isBackCut ? 'BACK CUT' : `${g.cutAngleDeg}°`}
              </text>
            </g>
          )}
        </g>
      );
    }

    case 'freehand': {
      const pts = ann.points.map(feltToTablePx);
      if (pts.length < 2) return null;
      const d = pointsToSmoothSvgPath(pts);
      const sw = ann.width * strokeBoost;
      const dash = getStrokeDashArray(ann.strokeStyle, sw);
      return (
        <g key={ann.id} opacity={opacity} {...selectProps}>
          {isSelected && (
            <path
              d={d}
              fill="none"
              stroke={haloStroke}
              strokeWidth={sw + haloExtra}
              strokeLinecap="round"
              strokeLinejoin="round"
              data-export-ignore="true"
            />
          )}
          <path
            d={d}
            fill="none"
            stroke="rgba(0,0,0,0.42)"
            strokeWidth={sw + 2.2}
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray={dash}
          />
          <path
            d={d}
            fill="none"
            stroke={ann.color}
            strokeWidth={sw}
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray={dash}
          />
        </g>
      );
    }

    case 'text': {
      const pos = feltToTablePx(ann.position);
      const txtFont = 15.5 * visualScale;
      const pillH = 32 * visualScale;
      const pillW = Math.max(40 * visualScale, ann.text.length * (10.2 * visualScale) + 26 * visualScale);
      return (
        <g
          key={ann.id}
          opacity={opacity}
          transform={`translate(${pos.x}, ${pos.y}) rotate(${counterRotateDeg})`}
          {...selectProps}
        >
          {isSelected && (
            <rect
              x={-pillW / 2 - 4}
              y={-pillH / 2 - 4}
              width={pillW + 8}
              height={pillH + 8}
              rx={(pillH + 8) / 2}
              fill={isLifted ? 'rgba(125, 211, 252, 0.22)' : 'none'}
              stroke={isLifted ? haloStroke : 'rgba(56, 189, 248, 0.5)'}
              strokeWidth={isLifted ? 4 : 2.2}
              strokeDasharray={isLifted ? undefined : '5 3'}
              data-export-ignore="true"
            />
          )}
          <rect
            x={-pillW / 2}
            y={-pillH / 2}
            width={pillW}
            height={pillH}
            rx={pillH / 2}
            fill="rgba(14, 13, 11, 0.9)"
            stroke={isSelected ? '#38bdf8' : ann.color}
            strokeWidth={isSelected ? 2.8 : 1.8}
          />
          <text
            x="0"
            y="1"
            textAnchor="middle"
            dominantBaseline="central"
            fontSize={txtFont}
            fontWeight="700"
            fill={ann.color}
            fontFamily="Barlow, -apple-system, sans-serif"
          >
            {ann.text}
          </text>
        </g>
      );
    }
  }
}

export default function DiagramLayer({
  annotations,
  draft,
  selectedId,
  liftedId,
  tableSizeId,
  counterRotateDeg,
  visualScale = 1,
  onSelectAnnotation,
}: DiagramLayerProps) {
  return (
    <g>
      {annotations.map((ann) => {
        const lifted = liftedId === ann.id;
        const item = renderSingleAnnotation(
          ann,
          tableSizeId,
          counterRotateDeg,
          visualScale,
          selectedId === ann.id || lifted,
          false,
          onSelectAnnotation,
          lifted
        );
        // One short pop as the item leaves the cloth; it stays highlighted while it is carried
        return lifted ? (
          <g key={ann.id} className="tg-lift-pop" data-testid="lifted-markup">
            {item}
          </g>
        ) : (
          item
        );
      })}

      {draft &&
        renderSingleAnnotation(
          draft.annotation,
          tableSizeId,
          counterRotateDeg,
          visualScale,
          false,
          true
        )}

      {/* Visual snap target magnet indicator while drawing */}
      {draft?.snapPx && (
        <g data-export-ignore="true" style={{ pointerEvents: 'none' }}>
          <circle
            cx={draft.snapPx.x}
            cy={draft.snapPx.y}
            r={draft.snapKind === 'pocket' ? 28 : getBallRadiusPx(tableSizeId) + 7}
            fill="none"
            stroke="#34d399"
            strokeWidth={2.5}
            strokeDasharray="6 4"
          />
        </g>
      )}
    </g>
  );
}

interface AnnotationHandlesProps {
  annotation: Annotation;
  tableSizeId: TableSizeId;
  visualScale?: number;
  /** Balls on the table: a handle on top of one is drawn as a collar around it */
  balls?: readonly FeltPoint[];
  /** Handle currently under the finger (drawn larger, the rest dim) */
  activeNode?: AnnotationNode | null;
  /** Where a dragged handle is about to snap (ball centre / pocket) */
  snapPx?: TablePoint | null;
  snapKind?: 'ball' | 'pocket';
  onStartDragNode: (
    e: React.PointerEvent<SVGCircleElement>,
    annotationId: string,
    node: AnnotationNode
  ) => void;
}

/**
 * Drag handles for the selected markup item. Rendered above the balls so the tail of an
 * arrow that starts on a ball can still be grabbed.
 *  Every handle is an open ring (tail dashed white, head and mid blue, bend / size brass), so
 *  nothing underneath is covered.
 */
export function AnnotationHandles({
  annotation,
  tableSizeId,
  visualScale = 1,
  balls = [],
  activeNode = null,
  snapPx,
  snapKind,
  onStartDragNode,
}: AnnotationHandlesProps) {
  if (annotation.locked) return null;
  const ballR = getBallRadiusPx(tableSizeId);
  const handles = getAnnotationNodeHandles(annotation, tableSizeId);
  if (handles.length === 0) return null;
  const strokeBoost = 1 + (visualScale - 1) * 0.55;
  const dragging = activeNode !== null;

  const guide =
    annotation.type === 'curve'
      ? {
          s: feltToTablePx(annotation.start),
          c: feltToTablePx(annotation.control),
          e: feltToTablePx(annotation.end),
        }
      : null;
  const zoneCenter = annotation.type === 'zone' ? feltToTablePx(annotation.center) : null;

  return (
    <g data-export-ignore="true" data-testid="annotation-handles">
      {guide && (
        <g style={{ pointerEvents: 'none' }}>
          <line
            x1={guide.s.x}
            y1={guide.s.y}
            x2={guide.c.x}
            y2={guide.c.y}
            stroke="rgba(56,189,248,0.55)"
            strokeWidth={1.8 * strokeBoost}
            strokeDasharray="5 4"
          />
          <line
            x1={guide.e.x}
            y1={guide.e.y}
            x2={guide.c.x}
            y2={guide.c.y}
            stroke="rgba(56,189,248,0.55)"
            strokeWidth={1.8 * strokeBoost}
            strokeDasharray="5 4"
          />
        </g>
      )}

      {zoneCenter &&
        handles.map((h) => (
          <line
            key={`zone-spoke-${String(h.node)}`}
            x1={zoneCenter.x}
            y1={zoneCenter.y}
            x2={h.px.x}
            y2={h.px.y}
            stroke="rgba(56,189,248,0.55)"
            strokeWidth={1.8 * strokeBoost}
            strokeDasharray="5 4"
            style={{ pointerEvents: 'none' }}
          />
        ))}

      {snapPx && (
        <circle
          cx={snapPx.x}
          cy={snapPx.y}
          r={snapKind === 'pocket' ? 28 : getBallRadiusPx(tableSizeId) + 7}
          fill="none"
          stroke="#34d399"
          strokeWidth={2.5}
          strokeDasharray="6 4"
          style={{ pointerEvents: 'none' }}
        />
      )}

      {handles.map((h) => {
        const isActive = activeNode === h.node;
        const isEnd = h.role === 'tail' || h.role === 'head';
        // A handle sitting on a ball becomes a collar around it, so the ball and its number
        // stay readable and the contact point is never hidden.
        const onBall = balls.some((ball) => {
          const bp = feltToTablePx(ball);
          return Math.hypot(bp.x - h.px.x, bp.y - h.px.y) < ballR * 0.9;
        });
        const baseR = onBall
          ? ballR + 5 * visualScale
          : (isEnd ? 13 : h.role === 'bend' ? 12 : 10.5) * visualScale;
        const r = isActive ? baseR * (onBall ? 1.12 : 1.3) : baseR;
        const accent = h.role === 'bend' || h.role === 'size' ? '#fbbf24' : '#38bdf8';
        const ringW = (h.role === 'head' ? 4.2 : 3.2) * strokeBoost;
        return (
          <g
            key={String(h.node)}
            data-testid={`annotation-handle-${String(h.node)}`}
            data-on-ball={onBall ? 'true' : undefined}
            opacity={dragging && !isActive ? 0.45 : 1}
          >
            {/* Open rings only: a dark casing for contrast on any cloth, then the colour */}
            <circle
              cx={h.px.x}
              cy={h.px.y}
              r={r}
              fill={isActive ? 'rgba(56,189,248,0.16)' : 'none'}
              stroke="rgba(14,13,11,0.7)"
              strokeWidth={ringW + 3 * strokeBoost}
              style={{ pointerEvents: 'none' }}
            />
            <circle
              cx={h.px.x}
              cy={h.px.y}
              r={r}
              fill="none"
              stroke={h.role === 'tail' ? '#f8fafc' : accent}
              strokeWidth={ringW}
              strokeDasharray={h.role === 'tail' ? `${5 * strokeBoost} ${3.5 * strokeBoost}` : undefined}
              style={{ pointerEvents: 'none' }}
            />
            {/* Generous invisible touch target for thumbs */}
            <circle
              cx={h.px.x}
              cy={h.px.y}
              r={34 * visualScale}
              fill="transparent"
              style={{
                cursor: dragging ? 'grabbing' : 'grab',
                pointerEvents: 'all',
                touchAction: 'none',
              }}
              onPointerDown={(ev) => onStartDragNode(ev, annotation.id, h.node)}
            />
          </g>
        );
      })}
    </g>
  );
}

/** Helper to render an in-progress multi-point cue path preview */
export function MultiPointCuePreview({
  points,
  cursor,
  color,
  strokeStyle,
}: {
  points: readonly FeltPoint[];
  cursor: FeltPoint | null;
  color: string;
  strokeStyle: 'solid' | 'dashed' | 'dotted';
}) {
  if (points.length === 0) return null;
  const allPts = cursor ? [...points, cursor] : points;
  const pxPts = allPts.map(feltToTablePx);
  const pointsStr = pxPts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const dash = getStrokeDashArray(strokeStyle, 3);

  return (
    <g data-export-ignore="true" style={{ pointerEvents: 'none' }}>
      {pxPts.length >= 2 && (
        <polyline
          points={pointsStr}
          fill="none"
          stroke={color}
          strokeWidth={3}
          strokeDasharray={dash}
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity={0.9}
          markerEnd={`url(#${markerIdForColor(color)})`}
        />
      )}
      {points.map((pt, i) => {
        const p = feltToTablePx(pt);
        return (
          <circle
            key={i}
            cx={p.x}
            cy={p.y}
            r={6.5}
            fill={color}
            stroke="#0e0d0b"
            strokeWidth={2}
          />
        );
      })}
    </g>
  );
}
