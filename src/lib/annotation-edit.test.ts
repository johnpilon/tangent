import { describe, expect, it } from 'vitest';
import type {
  CurveAnnotation,
  LineAnnotation,
  TextAnnotation,
  ZoneAnnotation,
} from '@/types/tangent';
import { feltToTablePx, TABLE_ARTWORK } from '@/lib/table-spec';
import {
  getAnnotationNodeHandles,
  moveAnnotationNode,
  translateAnnotation,
} from '@/lib/annotation-edit';

const arrow: LineAnnotation = {
  id: 'line-1',
  type: 'line',
  color: '#fbbf24',
  points: [
    { u: 0.3, v: 0.5 },
    { u: 0.6, v: 0.5 },
  ],
  strokeStyle: 'solid',
  arrowEnd: true,
  width: 3.4,
};

const curve: CurveAnnotation = {
  id: 'curve-1',
  type: 'curve',
  color: '#38bdf8',
  start: { u: 0.3, v: 0.5 },
  control: { u: 0.45, v: 0.3 },
  end: { u: 0.6, v: 0.5 },
  strokeStyle: 'solid',
  arrowEnd: true,
  width: 3.2,
};

const zone: ZoneAnnotation = {
  id: 'zone-1',
  type: 'zone',
  color: '#34d399',
  center: { u: 0.5, v: 0.5 },
  rx: 0.05,
  ry: 0.1,
  variant: 'target',
};

const label: TextAnnotation = {
  id: 'text-1',
  type: 'text',
  color: '#f8fafc',
  position: { u: 0.5, v: 0.5 },
  text: 'STUN',
};

describe('markup editing: handles, clock-hand rotation and whole-item moves', () => {
  it('gives an arrow a tail handle and a head handle at its two ends', () => {
    const handles = getAnnotationNodeHandles(arrow, '8ft');
    expect(handles.map((h) => h.role)).toEqual(['tail', 'head']);
    expect(handles[1].px).toEqual(feltToTablePx(arrow.points[1]));
  });

  it('swings an arrow like a clock hand: dragging the nose leaves the butt pinned', () => {
    // West-to-east arrow, nose dragged round to point straight down the table
    const turned = moveAnnotationNode(arrow, 1, { u: 0.3, v: 0.9 }) as LineAnnotation;
    expect(turned.points[0]).toEqual(arrow.points[0]);
    expect(turned.points[1]).toEqual({ u: 0.3, v: 0.9 });
    // and the other way round: dragging the butt leaves the nose pinned
    const reseated = moveAnnotationNode(arrow, 0, { u: 0.1, v: 0.2 }) as LineAnnotation;
    expect(reseated.points[1]).toEqual(arrow.points[1]);
  });

  it('moves only the dragged corner of a multi-rail path', () => {
    const path: LineAnnotation = {
      ...arrow,
      points: [
        { u: 0.2, v: 0.5 },
        { u: 0.5, v: 0 },
        { u: 0.8, v: 0.5 },
      ],
    };
    const handles = getAnnotationNodeHandles(path, '8ft');
    expect(handles.map((h) => h.role)).toEqual(['tail', 'mid', 'head']);
    const bent = moveAnnotationNode(path, 1, { u: 0.6, v: 0 }) as LineAnnotation;
    expect(bent.points[0]).toEqual(path.points[0]);
    expect(bent.points[2]).toEqual(path.points[2]);
    expect(bent.points[1]).toEqual({ u: 0.6, v: 0 });
  });

  it('carries a curve bend along when an end is dragged, keeping the arc on the same side', () => {
    const sidePx = (c: CurveAnnotation) => {
      const s = feltToTablePx(c.start);
      const e = feltToTablePx(c.end);
      const k = feltToTablePx(c.control);
      return Math.sign((e.x - s.x) * (k.y - s.y) - (e.y - s.y) * (k.x - s.x));
    };
    const swung = moveAnnotationNode(curve, 'end', { u: 0.3, v: 0.9 }) as CurveAnnotation;
    expect(swung.start).toEqual(curve.start);
    expect(swung.end).toEqual({ u: 0.3, v: 0.9 });
    expect(swung.control).not.toEqual(curve.control);
    expect(sidePx(swung)).toBe(sidePx(curve));
    // Dragging the bend handle itself moves nothing else
    const rebent = moveAnnotationNode(curve, 'control', { u: 0.45, v: 0.7 }) as CurveAnnotation;
    expect(rebent.start).toEqual(curve.start);
    expect(rebent.end).toEqual(curve.end);
  });

  it('resizes a zone from its rim handle and never lets it vanish', () => {
    const [handle] = getAnnotationNodeHandles(zone, '8ft');
    expect(handle.role).toBe('size');
    const bigger = moveAnnotationNode(zone, 'radius', { u: 0.7, v: 0.5 }) as ZoneAnnotation;
    expect(bigger.center).toEqual(zone.center);
    expect(bigger.rx * TABLE_ARTWORK.felt.width).toBeCloseTo(0.2 * TABLE_ARTWORK.felt.width, 0);
    // round on screen: same radius in pixels both ways
    expect(bigger.rx * TABLE_ARTWORK.felt.width).toBeCloseTo(bigger.ry * TABLE_ARTWORK.felt.height, 0);
    const tiny = moveAnnotationNode(zone, 'radius', zone.center) as ZoneAnnotation;
    expect(tiny.rx * TABLE_ARTWORK.felt.width).toBeGreaterThanOrEqual(23.9);
  });

  it('slides a whole item without changing its shape', () => {
    const moved = translateAnnotation(arrow, 145, -69) as LineAnnotation; // +0.1 u, -0.1 v
    expect(moved.points[0].u).toBeCloseTo(0.4, 5);
    expect(moved.points[0].v).toBeCloseTo(0.4, 5);
    expect(moved.points[1].u - moved.points[0].u).toBeCloseTo(0.3, 5);
    expect(moved.points[1].v - moved.points[0].v).toBeCloseTo(0, 5);

    const movedCurve = translateAnnotation(curve, 145, 0) as CurveAnnotation;
    expect(movedCurve.control.u - movedCurve.start.u).toBeCloseTo(curve.control.u - curve.start.u, 5);
  });

  it('never lets an item be dragged off the table', () => {
    const flung = translateAnnotation(label, 99999, -99999) as TextAnnotation;
    expect(flung.position.u).toBeCloseTo(0.98, 5);
    expect(flung.position.v).toBeCloseTo(0.04, 5);
  });

  it('labels and freehand strokes have no handles (they move as a whole)', () => {
    expect(getAnnotationNodeHandles(label, '8ft')).toEqual([]);
  });
});
