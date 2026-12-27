import type { Point2V1 } from '../engine/cad-contract';
import { screenToWorld } from './sketch-camera';
import type { SketchCameraState, SketchViewportSize } from './sketch-types';

export interface SketchGridLayout {
  majorSpacing: number;
  minorSpacing?: number;
  verticalMajor: number[];
  horizontalMajor: number[];
  verticalMinor: number[];
  horizontalMinor: number[];
}
const MULTIPLIERS = [1, 2, 5, 10] as const;

export function adaptiveGridSpacing(
  pixelsPerMillimeter: number,
  targetPixels = 80,
  minimumPixels = 50,
  maximumPixels = 120,
): number {
  if (!Number.isFinite(pixelsPerMillimeter) || pixelsPerMillimeter <= 0 ||
      !Number.isFinite(targetPixels) || targetPixels <= 0 ||
      !Number.isFinite(minimumPixels) || minimumPixels <= 0 ||
      !Number.isFinite(maximumPixels) || maximumPixels < minimumPixels) {
    throw new RangeError('Grid scale and screen ranges must be positive and finite.');
  }
  const raw = targetPixels / pixelsPerMillimeter;
  const base = 10 ** Math.floor(Math.log10(raw));
  const candidates = MULTIPLIERS.map((multiplier) => multiplier * base);
  const readable = candidates.filter((spacing) => {
    const pixels = spacing * pixelsPerMillimeter;
    return pixels >= minimumPixels && pixels <= maximumPixels;
  });
  const choices = readable.length > 0 ? readable : candidates;
  return choices.reduce((best, value) =>
    Math.abs(value * pixelsPerMillimeter - targetPixels) <
    Math.abs(best * pixelsPerMillimeter - targetPixels) ? value : best,
  );
}

function gridValues(minimum: number, maximum: number, spacing: number): number[] {
  const first = Math.ceil(minimum / spacing);
  const last = Math.floor(maximum / spacing);
  const values: number[] = [];
  for (let index = first; index <= last; index += 1) {
    const value = index * spacing;
    values.push(Object.is(value, -0) ? 0 : value);
  }
  return values;
}

function excludingMajor(values: readonly number[], majorSpacing: number): number[] {
  return values.filter((value) => {
    const ratio = value / majorSpacing;
    return Math.abs(ratio - Math.round(ratio)) > 1e-10;
  });
}

export function calculateSketchGrid(
  camera: SketchCameraState,
  viewport: SketchViewportSize,
): SketchGridLayout {
  const topLeft = screenToWorld({ x: 0, y: 0 }, camera, viewport);
  const bottomRight = screenToWorld({ x: viewport.width, y: viewport.height }, camera, viewport);
  const majorSpacing = adaptiveGridSpacing(camera.pixelsPerMillimeter);
  const minorCandidate = majorSpacing / 5;
  const minorSpacing = minorCandidate * camera.pixelsPerMillimeter >= 10
    ? minorCandidate
    : undefined;
  const verticalMajor = gridValues(topLeft.x, bottomRight.x, majorSpacing);
  const horizontalMajor = gridValues(bottomRight.y, topLeft.y, majorSpacing);
  return {
    majorSpacing,
    ...(minorSpacing === undefined ? {} : { minorSpacing }),
    verticalMajor,
    horizontalMajor,
    verticalMinor: minorSpacing === undefined ? [] : excludingMajor(
      gridValues(topLeft.x, bottomRight.x, minorSpacing),
      majorSpacing,
    ),
    horizontalMinor: minorSpacing === undefined ? [] : excludingMajor(
      gridValues(bottomRight.y, topLeft.y, minorSpacing),
      majorSpacing,
    ),
  };
}

export function nearestGridPoint(point: Point2V1, spacing: number): Point2V1 {
  if (!Number.isFinite(spacing) || spacing <= 0) throw new RangeError('Grid spacing must be positive and finite.');
  const x = Math.round(point.x / spacing) * spacing;
  const y = Math.round(point.y / spacing) * spacing;
  return { x: Object.is(x, -0) ? 0 : x, y: Object.is(y, -0) ? 0 : y };
}
