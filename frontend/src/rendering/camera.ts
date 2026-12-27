import type { BoundingBoxV2 } from '../engine/cad-contract';
import {
  addVector3,
  crossVector3,
  lookAtMatrix4,
  normalizeVector3,
  perspectiveMatrix4,
  scaleVector3,
  subtractVector3,
  type Matrix4,
  type Vector3,
} from './matrix';

export interface CameraState {
  readonly target: Vector3;
  readonly yaw: number;
  readonly pitch: number;
  readonly distance: number;
  readonly pan: Vector3;
}

export interface CameraFitOptions {
  readonly aspectRatio?: number;
  readonly verticalFovRadians?: number;
  readonly padding?: number;
  readonly yaw?: number;
  readonly pitch?: number;
}

export const DEFAULT_VERTICAL_FOV_RADIANS = Math.PI / 4;
export const MIN_CAMERA_PITCH = -Math.PI / 2 + 0.01;
export const MAX_CAMERA_PITCH = Math.PI / 2 - 0.01;
export const MIN_CAMERA_DISTANCE = 1e-4;
export const MAX_CAMERA_DISTANCE = 1e9;
const MIN_MODEL_RADIUS = 1e-4;
const WORLD_UP: Vector3 = [0, 0, 1];

export const DEFAULT_CAMERA_STATE: CameraState = {
  target: [0, 0, 0],
  yaw: Math.PI / 4,
  pitch: Math.PI / 6,
  distance: 10,
  pan: [0, 0, 0],
};

function finiteNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${label} must be finite.`);
  }
  return value;
}

function finiteVector(value: unknown, label: string): Vector3 {
  if (!Array.isArray(value) || value.length !== 3) {
    throw new RangeError(`${label} must contain exactly three values.`);
  }
  return [
    finiteNumber(value[0], `${label}[0]`),
    finiteNumber(value[1], `${label}[1]`),
    finiteNumber(value[2], `${label}[2]`),
  ];
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function normalizeYaw(yaw: number): number {
  const fullTurn = Math.PI * 2;
  return ((yaw + Math.PI) % fullTurn + fullTurn) % fullTurn - Math.PI;
}

function cloneCamera(state: CameraState): CameraState {
  return {
    target: [...state.target],
    yaw: state.yaw,
    pitch: state.pitch,
    distance: state.distance,
    pan: [...state.pan],
  };
}

/**
 * Strictly parses a serializable camera value. Finite out-of-range pitch and distance
 * values are normalized into the renderer's safe operating range.
 */
export function validateCameraState(value: unknown): CameraState {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new RangeError('Camera state must be an object.');
  }
  const candidate = value as Record<string, unknown>;
  const distance = finiteNumber(candidate.distance, 'Camera distance');
  if (distance <= 0) throw new RangeError('Camera distance must be positive.');
  return {
    target: finiteVector(candidate.target, 'Camera target'),
    yaw: normalizeYaw(finiteNumber(candidate.yaw, 'Camera yaw')),
    pitch: clamp(
      finiteNumber(candidate.pitch, 'Camera pitch'),
      MIN_CAMERA_PITCH,
      MAX_CAMERA_PITCH,
    ),
    distance: clamp(distance, MIN_CAMERA_DISTANCE, MAX_CAMERA_DISTANCE),
    pan: finiteVector(candidate.pan, 'Camera pan'),
  };
}

function validateBounds(bounds: BoundingBoxV2): {
  readonly min: Vector3;
  readonly max: Vector3;
} {
  if (typeof bounds !== 'object' || bounds === null) {
    throw new RangeError('Camera bounds must be an object.');
  }
  const minimum = finiteVector(bounds.min, 'Bounding-box minimum');
  const maximum = finiteVector(bounds.max, 'Bounding-box maximum');
  for (let axis = 0; axis < 3; axis += 1) {
    if (minimum[axis] > maximum[axis]) {
      throw new RangeError(`Bounding-box minimum exceeds maximum on axis ${axis}.`);
    }
  }
  return { min: minimum, max: maximum };
}

function validatedAspectRatio(value: number): number {
  const aspectRatio = finiteNumber(value, 'Camera aspect ratio');
  if (aspectRatio <= 0) throw new RangeError('Camera aspect ratio must be positive.');
  return aspectRatio;
}

function validatedVerticalFov(value: number): number {
  const verticalFov = finiteNumber(value, 'Camera vertical field of view');
  if (verticalFov <= 0 || verticalFov >= Math.PI) {
    throw new RangeError('Camera vertical field of view must be between zero and pi.');
  }
  return verticalFov;
}

export function fitCameraToBounds(
  bounds: BoundingBoxV2,
  options: CameraFitOptions = {},
): CameraState {
  const { min, max } = validateBounds(bounds);
  const aspectRatio = validatedAspectRatio(options.aspectRatio ?? 1);
  const verticalFov = validatedVerticalFov(
    options.verticalFovRadians ?? DEFAULT_VERTICAL_FOV_RADIANS,
  );
  const padding = finiteNumber(options.padding ?? 1.2, 'Camera fit padding');
  if (padding < 1) throw new RangeError('Camera fit padding must be at least one.');

  const target: Vector3 = [
    (min[0] + max[0]) / 2,
    (min[1] + max[1]) / 2,
    (min[2] + max[2]) / 2,
  ];
  const diagonal = subtractVector3(max, min);
  const radius = Math.max(Math.hypot(...diagonal) / 2, MIN_MODEL_RADIUS);
  const verticalHalfFov = verticalFov / 2;
  const horizontalHalfFov = Math.atan(Math.tan(verticalHalfFov) * aspectRatio);
  const limitingHalfFov = Math.min(verticalHalfFov, horizontalHalfFov);
  const fittedDistance = (radius / Math.sin(limitingHalfFov)) * padding;

  return validateCameraState({
    target,
    yaw: options.yaw ?? DEFAULT_CAMERA_STATE.yaw,
    pitch: options.pitch ?? DEFAULT_CAMERA_STATE.pitch,
    distance: fittedDistance,
    pan: [0, 0, 0],
  });
}

export function resetCamera(bounds: BoundingBoxV2, options: CameraFitOptions = {}): CameraState {
  return fitCameraToBounds(bounds, options);
}

export function orbitCamera(
  state: CameraState,
  yawDeltaRadians: number,
  pitchDeltaRadians: number,
): CameraState {
  const current = validateCameraState(state);
  const yawDelta = finiteNumber(yawDeltaRadians, 'Camera yaw delta');
  const pitchDelta = finiteNumber(pitchDeltaRadians, 'Camera pitch delta');
  return {
    ...cloneCamera(current),
    yaw: normalizeYaw(current.yaw + yawDelta),
    pitch: clamp(current.pitch + pitchDelta, MIN_CAMERA_PITCH, MAX_CAMERA_PITCH),
  };
}

function cameraBasis(state: CameraState): {
  readonly right: Vector3;
  readonly up: Vector3;
} {
  const current = validateCameraState(state);
  const cosinePitch = Math.cos(current.pitch);
  const offset: Vector3 = [
    cosinePitch * Math.cos(current.yaw),
    cosinePitch * Math.sin(current.yaw),
    Math.sin(current.pitch),
  ];
  const forward = scaleVector3(offset, -1);
  const right = normalizeVector3(crossVector3(forward, WORLD_UP), 'Camera right vector');
  const up = normalizeVector3(crossVector3(right, forward), 'Camera up vector');
  return { right, up };
}

/** Pan deltas are world-space distances along the current screen-right and screen-up axes. */
export function panCamera(
  state: CameraState,
  horizontalDelta: number,
  verticalDelta: number,
): CameraState {
  const current = validateCameraState(state);
  const horizontal = finiteNumber(horizontalDelta, 'Horizontal pan delta');
  const vertical = finiteNumber(verticalDelta, 'Vertical pan delta');
  const { right, up } = cameraBasis(current);
  const pan = addVector3(
    current.pan,
    addVector3(scaleVector3(right, horizontal), scaleVector3(up, vertical)),
  );
  return validateCameraState({ ...current, pan });
}

/** A factor below one zooms in; a factor above one zooms out. */
export function zoomCamera(state: CameraState, factor: number): CameraState {
  const current = validateCameraState(state);
  const zoomFactor = finiteNumber(factor, 'Camera zoom factor');
  if (zoomFactor <= 0) throw new RangeError('Camera zoom factor must be positive.');
  const scaled = current.distance * zoomFactor;
  const distance = Number.isFinite(scaled)
    ? clamp(scaled, MIN_CAMERA_DISTANCE, MAX_CAMERA_DISTANCE)
    : MAX_CAMERA_DISTANCE;
  return { ...cloneCamera(current), distance };
}

export function cameraWorldUnitsPerPixel(
  state: CameraState,
  viewportHeight: number,
  verticalFovRadians = DEFAULT_VERTICAL_FOV_RADIANS,
): number {
  const current = validateCameraState(state);
  const height = finiteNumber(viewportHeight, 'Viewport height');
  if (height <= 0) throw new RangeError('Viewport height must be positive.');
  const verticalFov = validatedVerticalFov(verticalFovRadians);
  return (2 * current.distance * Math.tan(verticalFov / 2)) / height;
}

export function cameraViewMatrix(state: CameraState): Matrix4 {
  const current = validateCameraState(state);
  const center = addVector3(current.target, current.pan);
  const cosinePitch = Math.cos(current.pitch);
  const offset: Vector3 = [
    current.distance * cosinePitch * Math.cos(current.yaw),
    current.distance * cosinePitch * Math.sin(current.yaw),
    current.distance * Math.sin(current.pitch),
  ];
  return lookAtMatrix4(addVector3(center, offset), center, WORLD_UP);
}

export function cameraProjectionMatrix(
  state: CameraState,
  aspectRatio: number,
  verticalFovRadians = DEFAULT_VERTICAL_FOV_RADIANS,
): Matrix4 {
  const current = validateCameraState(state);
  const aspect = validatedAspectRatio(aspectRatio);
  const verticalFov = validatedVerticalFov(verticalFovRadians);
  const near = Math.max(1e-5, current.distance / 1000);
  const far = Math.max(near + 1, current.distance * 1000);
  return perspectiveMatrix4(verticalFov, aspect, near, far);
}
