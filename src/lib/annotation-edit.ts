import type { Annotation, FeltPoint, TablePoint, TableSizeId } from '@/types/tangent';
import { feltToTablePx, TABLE_ARTWORK, tablePxToFelt } from '@/lib/table-spec';
import { computeGhostBallGeometry } from '@/lib/geometry';

/**
 * A draggable point of a selected markup item:
 *  - a number is a vertex of a line / multi-rail path
 *  - 'start' | 'control' | 'end' belong to a curve
 *  - 'radius' resizes a zone
 *  - 'object' | 'target' are the two ends of a ghost-ball aim line
 */
export type AnnotationNode = number | 'start' | 'control' | 'end' | 'radius' | 'object' | 'target';

export interface AnnotationNodeHandle {
  node: AnnotationNode;
  px: TablePoint;
  /** 'tail' = where the item starts, 'head' = its arrow end, 'bend' / 'size' / 'mid' are shape handles */
  role: 'tail' | 'head' | 'mid' | 'bend' | 'size';
}

const MIN_ZONE_RADIUS_PX = 24;
/** A zone's resize handle sits on its rim at this angle (table pixels, y down). */
const ZONE_HANDLE_ANGLE = Math.PI / 4;

/** Every point that defines where a markup item sits, for moving it as a whole. */
function anchorPoints(ann: Annotation): FeltPoint[] {
  switch (ann.type) {
    case 'line':
    case 'freehand':
      return ann.points;
    case 'curve':
      return [ann.start, ann.control, ann.end];
    case 'zone':
      return [ann.center];
    case 'ghost':
      return [ann.objectPos, ann.targetPos];
    case 'text':
      return [ann.position];
  }
}

function shiftFelt(p: FeltPoint, du: number, dv: number): FeltPoint {
  return { u: p.u + du, v: p.v + dv };
}

/**
 * Slide a whole markup item by a distance in table pixels, keeping its shape.
 * The middle of the item is kept on the cloth so it can never be lost off the table.
 */
export function translateAnnotation(ann: Annotation, dxPx: number, dyPx: number): Annotation {
  const pts = anchorPoints(ann);
  if (pts.length === 0) return ann;

  let du = dxPx / TABLE_ARTWORK.felt.width;
  let dv = dyPx / TABLE_ARTWORK.felt.height;

  const us = pts.map((p) => p.u);
  const vs = pts.map((p) => p.v);
  const midU = (Math.min(...us) + Math.max(...us)) / 2;
  const midV = (Math.min(...vs) + Math.max(...vs)) / 2;
  // (an item whose middle already sits outside that band can only be dragged back in)
  du = Math.max(Math.min(0.02 - midU, 0), Math.min(Math.max(0.98 - midU, 0), du));
  dv = Math.max(Math.min(0.04 - midV, 0), Math.min(Math.max(0.96 - midV, 0), dv));

  switch (ann.type) {
    case 'line':
      return { ...ann, points: ann.points.map((p) => shiftFelt(p, du, dv)) };
    case 'freehand':
      return { ...ann, points: ann.points.map((p) => shiftFelt(p, du, dv)) };
    case 'curve':
      return {
        ...ann,
        start: shiftFelt(ann.start, du, dv),
        control: shiftFelt(ann.control, du, dv),
        end: shiftFelt(ann.end, du, dv),
      };
    case 'zone':
      return { ...ann, center: shiftFelt(ann.center, du, dv) };
    case 'ghost':
      // The cue-ball end stays where the cue ball is; only the aim line moves
      return {
        ...ann,
        objectPos: shiftFelt(ann.objectPos, du, dv),
        targetPos: shiftFelt(ann.targetPos, du, dv),
      };
    case 'text':
      return { ...ann, position: shiftFelt(ann.position, du, dv) };
  }
}

/** The drag handles to show on a selected markup item. */
export function getAnnotationNodeHandles(
  ann: Annotation,
  tableSizeId: TableSizeId
): AnnotationNodeHandle[] {
  switch (ann.type) {
    case 'line': {
      const last = ann.points.length - 1;
      return ann.points.map((p, i) => ({
        node: i,
        px: feltToTablePx(p),
        role: i === 0 ? 'tail' : i === last ? 'head' : 'mid',
      }));
    }
    case 'curve':
      return [
        { node: 'start', px: feltToTablePx(ann.start), role: 'tail' },
        { node: 'control', px: feltToTablePx(ann.control), role: 'bend' },
        { node: 'end', px: feltToTablePx(ann.end), role: 'head' },
      ];
    case 'zone': {
      const c = feltToTablePx(ann.center);
      const rx = Math.max(14, ann.rx * TABLE_ARTWORK.felt.width);
      const ry = Math.max(14, ann.ry * TABLE_ARTWORK.felt.height);
      return [
        {
          node: 'radius',
          px: {
            x: c.x + rx * Math.cos(ZONE_HANDLE_ANGLE),
            y: c.y + ry * Math.sin(ZONE_HANDLE_ANGLE),
          },
          role: 'size',
        },
      ];
    }
    case 'ghost': {
      const g = computeGhostBallGeometry(ann.objectPos, ann.targetPos, tableSizeId, ann.cuePos);
      return [
        { node: 'object', px: g.objectPx, role: 'tail' },
        { node: 'target', px: g.targetPx, role: 'head' },
      ];
    }
    case 'freehand':
    case 'text':
      return [];
  }
}

/**
 * Re-seat a curve's bend so the arc keeps its shape while one end is dragged:
 * the bend point rides along as the chord swings and stretches.
 */
function carryBend(
  oldFrom: TablePoint,
  oldTo: TablePoint,
  oldBend: TablePoint,
  newFrom: TablePoint,
  newTo: TablePoint
): TablePoint {
  const ax = oldTo.x - oldFrom.x;
  const ay = oldTo.y - oldFrom.y;
  const lenSq = ax * ax + ay * ay;
  if (lenSq < 1) return oldBend;
  const bx = oldBend.x - oldFrom.x;
  const by = oldBend.y - oldFrom.y;
  // Bend expressed as (along, across) fractions of the old chord
  const along = (bx * ax + by * ay) / lenSq;
  const across = (by * ax - bx * ay) / lenSq;
  const nx = newTo.x - newFrom.x;
  const ny = newTo.y - newFrom.y;
  return {
    x: newFrom.x + along * nx - across * ny,
    y: newFrom.y + along * ny + across * nx,
  };
}

/**
 * Move one handle of a markup item to a new spot. `original` is the item as it was when
 * the drag began, so the result never drifts however long the finger stays down.
 * Dragging one end of a line leaves the other end pinned, so it swings like a clock hand.
 */
export function moveAnnotationNode(
  original: Annotation,
  node: AnnotationNode,
  to: FeltPoint
): Annotation {
  switch (original.type) {
    case 'line': {
      if (typeof node !== 'number' || node < 0 || node >= original.points.length) return original;
      return { ...original, points: original.points.map((p, i) => (i === node ? to : p)) };
    }
    case 'curve': {
      if (node === 'control') return { ...original, control: to };
      if (node !== 'start' && node !== 'end') return original;
      const s = feltToTablePx(original.start);
      const e = feltToTablePx(original.end);
      const c = feltToTablePx(original.control);
      const toPx = feltToTablePx(to);
      const bend = node === 'start' ? carryBend(e, s, c, e, toPx) : carryBend(s, e, c, s, toPx);
      return node === 'start'
        ? { ...original, start: to, control: tablePxToFelt(bend) }
        : { ...original, end: to, control: tablePxToFelt(bend) };
    }
    case 'zone': {
      if (node !== 'radius') return original;
      const c = feltToTablePx(original.center);
      const p = feltToTablePx(to);
      const rad = Math.max(MIN_ZONE_RADIUS_PX, Math.hypot(p.x - c.x, p.y - c.y));
      return {
        ...original,
        rx: Number((rad / TABLE_ARTWORK.felt.width).toFixed(4)),
        ry: Number((rad / TABLE_ARTWORK.felt.height).toFixed(4)),
      };
    }
    case 'ghost': {
      if (node === 'object') return { ...original, objectPos: to };
      if (node === 'target') return { ...original, targetPos: to };
      return original;
    }
    case 'freehand':
    case 'text':
      return original;
  }
}
