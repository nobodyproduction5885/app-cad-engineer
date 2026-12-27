import type { Point2V1, SketchEntityV1 } from '../engine/cad-contract';
import { entitiesBounds } from './sketch-geometry';
import type { SketchCameraState, SketchViewportSize } from './sketch-types';

export const MIN_SKETCH_PIXELS_PER_MILLIMETER = 0.05;
export const MAX_SKETCH_PIXELS_PER_MILLIMETER = 10_000;
export const DEFAULT_SKETCH_CAMERA: SketchCameraState = {
  center: { x: 0, y: 0 },
  pixelsPerMillimeter: 50,
};

export interface SketchCanvasBackingSize extends SketchViewportSize {
  pixelRatio: number;
  backingWidth: number;
  backingHeight: number;
  drawable: boolean;
}
function finite(value: number, label: string): number {
  if (!Number.isFinite(value)) throw new RangeError(`${label} must be finite.`);
  return value;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

export function validateSketchCamera(camera: SketchCameraState): SketchCameraState {
  const pixelsPerMillimeter = finite(camera.pixelsPerMillimeter, 'Sketch scale');
  if (pixelsPerMillimeter <= 0) throw new RangeError('Sketch scale must be positive.');
  return {
    center: { x: finite(camera.center.x, 'Camera center X'), y: finite(camera.center.y, 'Camera center Y') },
    pixelsPerMillimeter: clamp(
      pixelsPerMillimeter,
      MIN_SKETCH_PIXELS_PER_MILLIMETER,
      MAX_SKETCH_PIXELS_PER_MILLIMETER,
    ),
  };
}
export function validateSketchViewport(viewport: SketchViewportSize): SketchViewportSize {
  const width = finite(viewport.width, 'Viewport width');
  const height = finite(viewport.height, 'Viewport height');
  if (width < 0 || height < 0) throw new RangeError('Viewport dimensions cannot be negative.');
  return { width, height };
}

export function worldToScreen(
  point: Point2V1,
  camera: SketchCameraState,
  viewport: SketchViewportSize,
): Point2V1 {
  const current = validateSketchCamera(camera);
  const size = validateSketchViewport(viewport);
  return {
    x: size.width / 2 + (finite(point.x, 'World X') - current.center.x) * current.pixelsPerMillimeter,
    y: size.height / 2 - (finite(point.y, 'World Y') - current.center.y) * current.pixelsPerMillimeter,
  };
}

export function screenToWorld(
  point: Point2V1,
  camera: SketchCameraState,
  viewport: SketchViewportSize,
): Point2V1 {
  const current = validateSketchCamera(camera);
  const size = validateSketchViewport(viewport);
  return {
    x: current.center.x + (finite(point.x, 'Screen X') - size.width / 2) / current.pixelsPerMillimeter,
    y: current.center.y - (finite(point.y, 'Screen Y') - size.height / 2) / current.pixelsPerMillimeter,
  };
}

/** A factor above one zooms in while keeping the supplied CSS-pixel point fixed. */
export function zoomSketchCameraAtPoint(
  camera: SketchCameraState,
  viewport: SketchViewportSize,
  screenPoint: Point2V1,
  factor: number,
): SketchCameraState {
  const current = validateSketchCamera(camera);
  if (!Number.isFinite(factor) || factor <= 0) throw new RangeError('Zoom factor must be positive and finite.');
  const anchor = screenToWorld(screenPoint, current, viewport);
  const scale = clamp(
    current.pixelsPerMillimeter * factor,
    MIN_SKETCH_PIXELS_PER_MILLIMETER,
    MAX_SKETCH_PIXELS_PER_MILLIMETER,
  );
  const size = validateSketchViewport(viewport);
  return validateSketchCamera({
    center: {
      x: anchor.x - (screenPoint.x - size.width / 2) / scale,
      y: anchor.y + (screenPoint.y - size.height / 2) / scale,
    },
    pixelsPerMillimeter: scale,
  });
}

/** Screen drag delta; positive X/Y moves the drawing right/down. */
export function panSketchCamera(camera: SketchCameraState, screenDelta: Point2V1): SketchCameraState {
  const current = validateSketchCamera(camera);
  return validateSketchCamera({
    center: {
      x: current.center.x - finite(screenDelta.x, 'Pan X') / current.pixelsPerMillimeter,
      y: current.center.y + finite(screenDelta.y, 'Pan Y') / current.pixelsPerMillimeter,
    },
    pixelsPerMillimeter: current.pixelsPerMillimeter,
  });
}

export function resetSketchCamera(): SketchCameraState {
  return { center: { ...DEFAULT_SKETCH_CAMERA.center }, pixelsPerMillimeter: DEFAULT_SKETCH_CAMERA.pixelsPerMillimeter };
}

export function fitCameraToEntities(
  entities: readonly SketchEntityV1[],
  viewport: SketchViewportSize,
  paddingPixels = 48,
): SketchCameraState {
  const size = validateSketchViewport(viewport);
  const bounds = entitiesBounds(entities);
  if (!bounds || size.width <= 0 || size.height <= 0) return resetSketchCamera();
  if (!Number.isFinite(paddingPixels) || paddingPixels < 0) throw new RangeError('Fit padding must be finite and non-negative.');
  const availableWidth = Math.max(1, size.width - paddingPixels * 2);
  const availableHeight = Math.max(1, size.height - paddingPixels * 2);
  const worldWidth = Math.max(bounds.max.x - bounds.min.x, 1e-6);
  const worldHeight = Math.max(bounds.max.y - bounds.min.y, 1e-6);
  return validateSketchCamera({
    center: { x: (bounds.min.x + bounds.max.x) / 2, y: (bounds.min.y + bounds.max.y) / 2 },
    pixelsPerMillimeter: Math.min(availableWidth / worldWidth, availableHeight / worldHeight),
  });
}

export function calculateSketchCanvasBackingSize(
  cssWidth: number,
  cssHeight: number,
  devicePixelRatio: number,
  maxDevicePixelRatio = 2,
  maxDimension = 8192,
): SketchCanvasBackingSize {
  const width = finite(cssWidth, 'CSS width');
  const height = finite(cssHeight, 'CSS height');
  if (width < 0 || height < 0) throw new RangeError('CSS dimensions cannot be negative.');
  if (!Number.isFinite(devicePixelRatio) || devicePixelRatio <= 0) throw new RangeError('DPR must be positive and finite.');
  if (!Number.isFinite(maxDevicePixelRatio) || maxDevicePixelRatio <= 0 ||
      !Number.isFinite(maxDimension) || maxDimension <= 0) {
    throw new RangeError('Canvas limits must be positive and finite.');
  }
  const pixelRatio = Math.min(
    devicePixelRatio,
    maxDevicePixelRatio,
    width === 0 ? maxDevicePixelRatio : maxDimension / width,
    height === 0 ? maxDevicePixelRatio : maxDimension / height,
  );
  const drawable = width > 0 && height > 0;
  return {
    width,
    height,
    pixelRatio,
    backingWidth: drawable ? Math.max(1, Math.round(width * pixelRatio)) : 0,
    backingHeight: drawable ? Math.max(1, Math.round(height * pixelRatio)) : 0,
    drawable,
  };
}
