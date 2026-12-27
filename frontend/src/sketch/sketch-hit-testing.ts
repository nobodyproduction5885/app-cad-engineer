import type { ArcEntityV1, Point2V1, SketchEntityV1 } from '../engine/cad-contract';
import { angleOnArc, controlPoint } from './sketch-geometry';
import { worldToScreen } from './sketch-camera';
import type {
  SketchCameraState,
  SketchSelectionReference,
  SketchSelectionTarget,
  SketchViewportSize,
} from './sketch-types';

const POINT_ROLES: readonly SketchSelectionTarget[] = [
  'start', 'end', 'center', 'radius', 'arc-start', 'arc-end',
];

function pointDistance(first: Point2V1, second: Point2V1): number {
  return Math.hypot(first.x - second.x, first.y - second.y);
}
function segmentDistance(point: Point2V1, start: Point2V1, end: Point2V1): number {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) return pointDistance(point, start);
  const t = Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared));
  return pointDistance(point, { x: start.x + dx * t, y: start.y + dy * t });
}

function arcDistancePixels(
  point: Point2V1,
  arc: ArcEntityV1,
  camera: SketchCameraState,
  viewport: SketchViewportSize,
): number {
  const center = worldToScreen(arc.center, camera, viewport);
  const radial = pointDistance(point, center);
  const angle = Math.atan2(center.y - point.y, point.x - center.x);
  if (angleOnArc(angle, arc)) return Math.abs(radial - arc.radius * camera.pixelsPerMillimeter);
  const start = controlPoint(arc, 'arc-start');
  const end = controlPoint(arc, 'arc-end');
  if (!start || !end) return Number.POSITIVE_INFINITY;
  return Math.min(
    pointDistance(point, worldToScreen(start, camera, viewport)),
    pointDistance(point, worldToScreen(end, camera, viewport)),
  );
}

export function hitTestSketch(
  entities: readonly SketchEntityV1[],
  screenPoint: Point2V1,
  camera: SketchCameraState,
  viewport: SketchViewportSize,
  radiusPixels = 8,
): SketchSelectionReference | undefined {
  if (!Number.isFinite(radiusPixels) || radiusPixels < 0) throw new RangeError('Hit radius must be finite and non-negative.');
  const pointHits: Array<{ reference: SketchSelectionReference; distance: number; entityOrder: number; roleOrder: number }> = [];
  entities.forEach((entity, entityOrder) => {
    POINT_ROLES.forEach((target, roleOrder) => {
      const point = controlPoint(entity, target);
      if (!point) return;
      const distance = pointDistance(screenPoint, worldToScreen(point, camera, viewport));
      if (distance <= radiusPixels) pointHits.push({ reference: { entityId: entity.id, target }, distance, entityOrder, roleOrder });
    });
  });
  pointHits.sort((a, b) => a.distance - b.distance || a.entityOrder - b.entityOrder || a.roleOrder - b.roleOrder);
  if (pointHits[0]) return pointHits[0].reference;

  let winner: { reference: SketchSelectionReference; distance: number; entityOrder: number } | undefined;
  entities.forEach((entity, entityOrder) => {
    let distance: number;
    if (entity.type === 'line') {
      distance = segmentDistance(
        screenPoint,
        worldToScreen(entity.start, camera, viewport),
        worldToScreen(entity.end, camera, viewport),
      );
    } else if (entity.type === 'circle') {
      const center = worldToScreen(entity.center, camera, viewport);
      distance = Math.abs(pointDistance(screenPoint, center) - entity.radius * camera.pixelsPerMillimeter);
    } else {
      distance = arcDistancePixels(screenPoint, entity, camera, viewport);
    }
    if (distance <= radiusPixels && (!winner || distance < winner.distance)) {
      winner = { reference: { entityId: entity.id, target: 'entity' }, distance, entityOrder };
    }
  });
  return winner?.reference;
}
