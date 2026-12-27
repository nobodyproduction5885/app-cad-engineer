import type { Point2V1, SketchEntityV1 } from '../engine/cad-contract';
import { screenToWorld, worldToScreen } from './sketch-camera';
import { adaptiveGridSpacing, nearestGridPoint } from './sketch-grid';
import type {
  SketchCameraState,
  SketchSelectionTarget,
  SketchSnapPreview,
  SketchViewportSize,
} from './sketch-types';

export interface SketchSnapOptions {
  radiusPixels?: number;
  closurePoint?: Point2V1;
  includeGrid?: boolean;
  gridSpacing?: number;
}

interface Candidate extends SketchSnapPreview {
  entityOrder: number;
  roleOrder: number;
}

function screenDistance(
  world: Point2V1,
  screenPoint: Point2V1,
  camera: SketchCameraState,
  viewport: SketchViewportSize,
): number {
  const screen = worldToScreen(world, camera, viewport);
  return Math.hypot(screen.x - screenPoint.x, screen.y - screenPoint.y);
}

function candidate(
  category: Candidate['category'],
  point: Point2V1,
  screenPoint: Point2V1,
  camera: SketchCameraState,
  viewport: SketchViewportSize,
  entityOrder: number,
  roleOrder: number,
  entityId?: string,
  pointRole?: SketchSelectionTarget,
): Candidate {
  return {
    category,
    point: { ...point },
    distancePixels: screenDistance(point, screenPoint, camera, viewport),
    entityOrder,
    roleOrder,
    ...(entityId === undefined ? {} : { entityId }),
    ...(pointRole === undefined ? {} : { pointRole }),
  };
}

function entityCandidates(
  entities: readonly SketchEntityV1[],
  screenPoint: Point2V1,
  camera: SketchCameraState,
  viewport: SketchViewportSize,
): Candidate[] {
  const candidates: Candidate[] = [];
  entities.forEach((entity, entityOrder) => {
    if (entity.type === 'line') {
      candidates.push(candidate('endpoint', entity.start, screenPoint, camera, viewport, entityOrder, 0, entity.id, 'start'));
      candidates.push(candidate('endpoint', entity.end, screenPoint, camera, viewport, entityOrder, 1, entity.id, 'end'));
    } else {
      candidates.push(candidate('center', entity.center, screenPoint, camera, viewport, entityOrder, 0, entity.id, 'center'));
    }
  });
  return candidates;
}

export function findSketchSnap(
  screenPoint: Point2V1,
  entities: readonly SketchEntityV1[],
  camera: SketchCameraState,
  viewport: SketchViewportSize,
  options: SketchSnapOptions = {},
): SketchSnapPreview | undefined {
  const radius = options.radiusPixels ?? 10;
  if (!Number.isFinite(radius) || radius < 0) throw new RangeError('Snap radius must be finite and non-negative.');
  const categories: Candidate[][] = [];
  if (options.closurePoint) {
    categories.push([candidate('closure', options.closurePoint, screenPoint, camera, viewport, -1, -1)]);
  }
  const points = entityCandidates(entities, screenPoint, camera, viewport);
  categories.push(points.filter((item) => item.category === 'endpoint'));
  categories.push(points.filter((item) => item.category === 'center'));
  if (options.includeGrid ?? true) {
    const spacing = options.gridSpacing ?? adaptiveGridSpacing(camera.pixelsPerMillimeter);
    const world = screenToWorld(screenPoint, camera, viewport);
    categories.push([candidate('grid', nearestGridPoint(world, spacing), screenPoint, camera, viewport, Number.MAX_SAFE_INTEGER, 0)]);
  }

  for (const group of categories) {
    const eligible = group.filter((item) => item.distancePixels <= radius);
    eligible.sort((first, second) =>
      first.distancePixels - second.distancePixels ||
      first.entityOrder - second.entityOrder ||
      first.roleOrder - second.roleOrder,
    );
    const winner = eligible[0];
    if (winner) {
      return {
        category: winner.category,
        point: { ...winner.point },
        distancePixels: winner.distancePixels,
        ...(winner.entityId === undefined ? {} : { entityId: winner.entityId }),
        ...(winner.pointRole === undefined ? {} : { pointRole: winner.pointRole }),
      };
    }
  }
  return undefined;
}

export function snapWorldPoint(
  screenPoint: Point2V1,
  entities: readonly SketchEntityV1[],
  camera: SketchCameraState,
  viewport: SketchViewportSize,
  options: SketchSnapOptions = {},
): { point: Point2V1; snap?: SketchSnapPreview } {
  const snap = findSketchSnap(screenPoint, entities, camera, viewport, options);
  return snap ? { point: { ...snap.point }, snap } : { point: screenToWorld(screenPoint, camera, viewport) };
}
