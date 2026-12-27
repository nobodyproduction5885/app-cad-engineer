import type {
  ArcEntityV1,
  CircleEntityV1,
  LineEntityV1,
  Point2V1,
  SketchEntityV1,
} from '../engine/cad-contract';
import type { SketchSelectionTarget } from './sketch-types';

export const SKETCH_GEOMETRY_EPSILON = 1e-9;
const FULL_TURN = Math.PI * 2;

export interface SketchBounds2 {
  min: Point2V1;
  max: Point2V1;
}

export interface SketchCanvasArcSweep {
  startAngle: number;
  endAngle: number;
  counterclockwise: true;
}

/** Canvas Y points down, so a positive world-space sweep uses negated angles. */
export function canvasArcSweepFromWorldAngles(
  startAngle: number,
  endAngle: number,
): SketchCanvasArcSweep {
  if (!Number.isFinite(startAngle) || !Number.isFinite(endAngle)) {
    throw new RangeError('Arc angles must be finite.');
  }
  return {
    startAngle: -startAngle,
    endAngle: -endAngle,
    counterclockwise: true,
  };
}

export function finitePoint(point: Point2V1): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y);
}

export function clonePoint(point: Point2V1): Point2V1 {
  return { x: point.x, y: point.y };
}

export function cloneEntity(entity: SketchEntityV1): SketchEntityV1 {
  if (entity.type === 'line') {
    return { ...entity, start: clonePoint(entity.start), end: clonePoint(entity.end) };
  }
  return { ...entity, center: clonePoint(entity.center) };
}

export function cloneEntities(entities: readonly SketchEntityV1[]): SketchEntityV1[] {
  return entities.map(cloneEntity);
}

export function pointsEqual(first: Point2V1, second: Point2V1): boolean {
  return first.x === second.x && first.y === second.y;
}

export function entitiesEqual(
  first: readonly SketchEntityV1[],
  second: readonly SketchEntityV1[],
): boolean {
  if (first.length !== second.length) return false;
  return first.every((entity, index) => {
    const candidate = second[index];
    if (entity.type !== candidate.type || entity.id !== candidate.id) return false;
    if (entity.type === 'line' && candidate.type === 'line') {
      return pointsEqual(entity.start, candidate.start) && pointsEqual(entity.end, candidate.end);
    }
    if (entity.type === 'circle' && candidate.type === 'circle') {
      return pointsEqual(entity.center, candidate.center) && entity.radius === candidate.radius;
    }
    if (entity.type === 'arc' && candidate.type === 'arc') {
      return pointsEqual(entity.center, candidate.center) && entity.radius === candidate.radius &&
        entity.startAngle === candidate.startAngle && entity.endAngle === candidate.endAngle;
    }
    return false;
  });
}

export function normalizeAngle(angle: number): number {
  if (!Number.isFinite(angle)) throw new RangeError('Angle must be finite.');
  return ((angle % FULL_TURN) + FULL_TURN) % FULL_TURN;
}

export function positiveAngleDelta(startAngle: number, endAngle: number): number {
  const start = normalizeAngle(startAngle);
  const end = normalizeAngle(endAngle);
  const delta = normalizeAngle(end - start);
  return delta === 0 && startAngle !== endAngle ? FULL_TURN : delta;
}

/** Arc entities use the positive counterclockwise world-space sweep from start to end. */
export function angleOnArc(angle: number, arc: ArcEntityV1, epsilon = SKETCH_GEOMETRY_EPSILON): boolean {
  const sweep = positiveAngleDelta(arc.startAngle, arc.endAngle);
  const offset = positiveAngleDelta(arc.startAngle, angle);
  return offset <= sweep + epsilon;
}

export function pointOnCircle(center: Point2V1, radius: number, angle: number): Point2V1 {
  return { x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius };
}

export function controlPoint(
  entity: SketchEntityV1,
  target: SketchSelectionTarget,
): Point2V1 | undefined {
  if (target === 'entity') return undefined;
  if (entity.type === 'line') {
    if (target === 'start') return clonePoint(entity.start);
    if (target === 'end') return clonePoint(entity.end);
    return undefined;
  }
  if (target === 'center') return clonePoint(entity.center);
  if (entity.type === 'circle' && target === 'radius') {
    return { x: entity.center.x + entity.radius, y: entity.center.y };
  }
  if (entity.type === 'arc') {
    if (target === 'radius') {
      const middleAngle = entity.startAngle + positiveAngleDelta(entity.startAngle, entity.endAngle) / 2;
      return pointOnCircle(entity.center, entity.radius, middleAngle);
    }
    if (target === 'arc-start') {
      return pointOnCircle(entity.center, entity.radius, entity.startAngle);
    }
    if (target === 'arc-end') {
      return pointOnCircle(entity.center, entity.radius, entity.endAngle);
    }
  }
  return undefined;
}

export function translateEntity(entity: SketchEntityV1, delta: Point2V1): SketchEntityV1 {
  if (!finitePoint(delta)) throw new RangeError('Translation must be finite.');
  if (entity.type === 'line') {
    return {
      ...entity,
      start: { x: entity.start.x + delta.x, y: entity.start.y + delta.y },
      end: { x: entity.end.x + delta.x, y: entity.end.y + delta.y },
    };
  }
  return {
    ...entity,
    center: { x: entity.center.x + delta.x, y: entity.center.y + delta.y },
  };
}

export function entityBounds(entity: SketchEntityV1): SketchBounds2 {
  if (entity.type === 'line') {
    return {
      min: { x: Math.min(entity.start.x, entity.end.x), y: Math.min(entity.start.y, entity.end.y) },
      max: { x: Math.max(entity.start.x, entity.end.x), y: Math.max(entity.start.y, entity.end.y) },
    };
  }
  if (entity.type === 'circle') {
    return {
      min: { x: entity.center.x - entity.radius, y: entity.center.y - entity.radius },
      max: { x: entity.center.x + entity.radius, y: entity.center.y + entity.radius },
    };
  }
  const points = [
    pointOnCircle(entity.center, entity.radius, entity.startAngle),
    pointOnCircle(entity.center, entity.radius, entity.endAngle),
  ];
  for (const angle of [0, Math.PI / 2, Math.PI, Math.PI * 1.5]) {
    if (angleOnArc(angle, entity)) points.push(pointOnCircle(entity.center, entity.radius, angle));
  }
  return points.reduce<SketchBounds2>(
    (bounds, point) => ({
      min: { x: Math.min(bounds.min.x, point.x), y: Math.min(bounds.min.y, point.y) },
      max: { x: Math.max(bounds.max.x, point.x), y: Math.max(bounds.max.y, point.y) },
    }),
    { min: clonePoint(points[0]), max: clonePoint(points[0]) },
  );
}

export function entitiesBounds(entities: readonly SketchEntityV1[]): SketchBounds2 | undefined {
  let combined: SketchBounds2 | undefined;
  for (const entity of entities) {
    const bounds = entityBounds(entity);
    combined = combined === undefined ? bounds : {
      min: { x: Math.min(combined.min.x, bounds.min.x), y: Math.min(combined.min.y, bounds.min.y) },
      max: { x: Math.max(combined.max.x, bounds.max.x), y: Math.max(combined.max.y, bounds.max.y) },
    };
  }
  return combined;
}

export function lineLength(line: LineEntityV1): number {
  return Math.hypot(line.end.x - line.start.x, line.end.y - line.start.y);
}

export function withLineLength(line: LineEntityV1, length: number): LineEntityV1 {
  if (!Number.isFinite(length) || length <= 0) throw new RangeError('Line length must be positive and finite.');
  const current = lineLength(line);
  if (current <= 0) throw new RangeError('A directionless line cannot be resized.');
  const scale = length / current;
  return {
    ...line,
    start: clonePoint(line.start),
    end: {
      x: line.start.x + (line.end.x - line.start.x) * scale,
      y: line.start.y + (line.end.y - line.start.y) * scale,
    },
  };
}

export function circleWithRadius(circle: CircleEntityV1, radius: number): CircleEntityV1 {
  if (!Number.isFinite(radius) || radius <= 0) throw new RangeError('Radius must be positive and finite.');
  return { ...circle, center: clonePoint(circle.center), radius };
}
