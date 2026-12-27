import type { BoundingBoxV2, IndexedMeshV1 } from '../engine/cad-contract';
import {
  DEFAULT_VERTICAL_FOV_RADIANS,
  validateCameraState,
  type CameraState,
} from './camera';
import {
  addVector3,
  crossVector3,
  dotVector3,
  isFiniteVector3,
  normalizeVector3,
  scaleVector3,
  subtractVector3,
  type Vector3,
} from './matrix';
import { prepareMeshScene } from './mesh-scene';

export interface PickingRay {
  readonly origin: Vector3;
  readonly direction: Vector3;
}

export interface PickableBody {
  readonly bodyId: string;
  readonly mesh: IndexedMeshV1;
  readonly visible: boolean;
}

export interface VisibleBodyBounds {
  readonly bodyId: string;
  readonly bounds: BoundingBoxV2;
  readonly visible: boolean;
}

export function selectedVisibleBodyBounds(
  bodies: readonly VisibleBodyBounds[],
  selectedBodyId: string | undefined,
): BoundingBoxV2 | undefined {
  if (selectedBodyId === undefined) return undefined;
  return bodies.find((body) => body.bodyId === selectedBodyId && body.visible)?.bounds;
}

export interface BodyPickHit {
  readonly bodyId: string;
  readonly distance: number;
  readonly triangleIndex: number;
}

export function cameraRayFromCanvasPoint(
  camera: CameraState,
  x: number,
  y: number,
  width: number,
  height: number,
  verticalFovRadians = DEFAULT_VERTICAL_FOV_RADIANS,
): PickingRay | undefined {
  if (
    ![x, y, width, height, verticalFovRadians].every(Number.isFinite) ||
    width <= 0 ||
    height <= 0 ||
    x < 0 ||
    y < 0 ||
    x > width ||
    y > height ||
    verticalFovRadians <= 0 ||
    verticalFovRadians >= Math.PI
  ) {
    return undefined;
  }
  try {
    const current = validateCameraState(camera);
    const center = addVector3(current.target, current.pan);
    const cosinePitch = Math.cos(current.pitch);
    const offset: Vector3 = [
      current.distance * cosinePitch * Math.cos(current.yaw),
      current.distance * cosinePitch * Math.sin(current.yaw),
      current.distance * Math.sin(current.pitch),
    ];
    const origin = addVector3(center, offset);
    const forward = normalizeVector3(subtractVector3(center, origin), 'Picking forward');
    const right = normalizeVector3(crossVector3(forward, [0, 0, 1]), 'Picking right');
    const up = normalizeVector3(crossVector3(right, forward), 'Picking up');
    const normalizedX = (2 * x) / width - 1;
    const normalizedY = 1 - (2 * y) / height;
    const verticalScale = Math.tan(verticalFovRadians / 2);
    const horizontalScale = verticalScale * (width / height);
    const direction = normalizeVector3(
      addVector3(
        forward,
        addVector3(
          scaleVector3(right, normalizedX * horizontalScale),
          scaleVector3(up, normalizedY * verticalScale),
        ),
      ),
      'Picking direction',
    );
    return { origin, direction };
  } catch {
    return undefined;
  }
}

function triangleDistance(
  ray: PickingRay,
  first: Vector3,
  second: Vector3,
  third: Vector3,
): number | undefined {
  const epsilon = 1e-10;
  const edge1 = subtractVector3(second, first);
  const edge2 = subtractVector3(third, first);
  const perpendicular = crossVector3(ray.direction, edge2);
  const determinant = dotVector3(edge1, perpendicular);
  if (Math.abs(determinant) <= epsilon) return undefined;
  const inverse = 1 / determinant;
  const fromVertex = subtractVector3(ray.origin, first);
  const u = dotVector3(fromVertex, perpendicular) * inverse;
  if (u < 0 || u > 1) return undefined;
  const cross = crossVector3(fromVertex, edge1);
  const v = dotVector3(ray.direction, cross) * inverse;
  if (v < 0 || u + v > 1) return undefined;
  const distance = dotVector3(edge2, cross) * inverse;
  return distance > epsilon && Number.isFinite(distance) ? distance : undefined;
}

export function pickNearestVisibleBody(
  ray: PickingRay | undefined,
  bodies: readonly PickableBody[],
): BodyPickHit | undefined {
  if (
    ray === undefined ||
    !isFiniteVector3(ray.origin) ||
    !isFiniteVector3(ray.direction)
  ) {
    return undefined;
  }
  let direction: Vector3;
  try {
    direction = normalizeVector3(ray.direction, 'Picking direction');
  } catch {
    return undefined;
  }
  const normalizedRay = { origin: ray.origin, direction };
  let nearest: BodyPickHit | undefined;
  for (const body of bodies) {
    if (!body.visible || body.bodyId.length === 0) continue;
    let scene;
    try {
      scene = prepareMeshScene(body.mesh);
    } catch {
      continue;
    }
    for (let offset = 0; offset < scene.indices.length; offset += 3) {
      const vertices = [0, 1, 2].map((corner): Vector3 => {
        const position = scene.indices[offset + corner] * 3;
        return [
          scene.positions[position],
          scene.positions[position + 1],
          scene.positions[position + 2],
        ];
      });
      const distance = triangleDistance(
        normalizedRay,
        vertices[0],
        vertices[1],
        vertices[2],
      );
      if (distance !== undefined && (nearest === undefined || distance < nearest.distance)) {
        nearest = { bodyId: body.bodyId, distance, triangleIndex: offset / 3 };
      }
    }
  }
  return nearest;
}

export function combinedVisibleBounds(
  bodies: readonly { readonly visible: boolean; readonly bounds: BoundingBoxV2 }[],
): BoundingBoxV2 | undefined {
  const visible = bodies.filter((body) => body.visible);
  if (visible.length === 0) return undefined;
  const min: [number, number, number] = [...visible[0].bounds.min];
  const max: [number, number, number] = [...visible[0].bounds.max];
  for (const body of visible.slice(1)) {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis], body.bounds.min[axis]);
      max[axis] = Math.max(max[axis], body.bounds.max[axis]);
    }
  }
  return { min, max };
}
