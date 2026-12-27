import type { Point2V1, SketchConstraintV6, SketchEntityV1 } from '../engine/cad-contract';
import { worldToScreen } from './sketch-camera';
import type { SketchCameraState, SketchViewportSize } from './sketch-types';

export interface ConstraintAnnotation {
  constraintId: string;
  type: SketchConstraintV6['type'];
  anchor: Point2V1;
  label: Point2V1;
  text: string;
  first?: Point2V1;
  second?: Point2V1;
  auxiliary?: Point2V1;
  arc?: AngleArcAnnotation;
}

export interface AngleArcAnnotation {
  center: Point2V1;
  radius: number;
  startAngle: number;
  endAngle: number;
  anticlockwise: boolean;
  /** The authoritative signed world-space target. */
  signedSweepRadians: number;
  /** The canvas sweep after the single world-to-screen Y inversion. */
  screenSweepRadians: number;
}

export function formatAngleDegreesValue(radians: number): string {
  if (!Number.isFinite(radians)) throw new RangeError('Angle must be finite.');
  const rounded = Number((radians * 180 / Math.PI).toFixed(3));
  return rounded === 0 ? '0' : String(rounded);
}

/**
 * Produce a locale-independent, non-rounded degree value for an editable
 * angle. No-op form submission compares this exact text before converting.
 */
export function formatEditableAngleDegrees(radians: number): string {
  if (!Number.isFinite(radians)) throw new RangeError('Angle must be finite.');
  if (radians <= -Math.PI || radians >= Math.PI) {
    throw new RangeError('Editable angle must be strictly between -π and π radians.');
  }
  let degrees = radians * 180 / Math.PI;
  if (radians < Math.PI && degrees >= 180) {
    degrees = 180 - Number.EPSILON * 180;
  } else if (radians > -Math.PI && degrees <= -180) {
    degrees = -180 + Number.EPSILON * 180;
  }
  return String(degrees === 0 ? 0 : degrees);
}

export function formatAngleDegrees(radians: number): string {
  return `${formatAngleDegreesValue(radians)}°`;
}

function formatMillimeters(value: number): string {
  if (!Number.isFinite(value)) throw new RangeError('Dimension must be finite.');
  const rounded = Number(value.toFixed(6));
  return String(rounded === 0 ? 0 : rounded);
}

function referencedLine(entities: readonly SketchEntityV1[], entityId: string) {
  const entity = entities.find((candidate) => candidate.id === entityId);
  return entity?.type === 'line' ? entity : undefined;
}

function referencedCurve(entities: readonly SketchEntityV1[], entityId: string) {
  const entity = entities.find((candidate) => candidate.id === entityId);
  return entity?.type === 'circle' || entity?.type === 'arc' ? entity : undefined;
}

function midpoint(first: Point2V1, second: Point2V1): Point2V1 {
  return { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
}

function referencedPoint(
  entities: readonly SketchEntityV1[],
  entityId: string,
  point: 'start' | 'end' | 'center',
): Point2V1 | undefined {
  const entity = entities.find((candidate) => candidate.id === entityId);
  if (!entity) return undefined;
  if (entity.type === 'line') {
    return point === 'start' ? entity.start : point === 'end' ? entity.end : undefined;
  }
  if (point === 'center') return entity.center;
  if (entity.type !== 'arc') return undefined;
  const angle = point === 'start' ? entity.startAngle : entity.endAngle;
  return {x:entity.center.x+entity.radius*Math.cos(angle),y:entity.center.y+entity.radius*Math.sin(angle)};
}

export function buildConstraintAnnotations(
  entities: readonly SketchEntityV1[],
  constraints: readonly SketchConstraintV6[],
  camera: SketchCameraState,
  viewport: SketchViewportSize,
): ConstraintAnnotation[] {
  return constraints.flatMap((constraint): ConstraintAnnotation[] => {
    if (constraint.type === 'coincident' || constraint.type === 'point-on-line' || constraint.type === 'point-on-circle') {
      const ref=constraint.type==='coincident'?constraint.first:constraint.point;
      const p=referencedPoint(entities,ref.entityId,ref.point);if(!p)return [];
      const anchor=worldToScreen(p,camera,viewport);
      return [{constraintId:constraint.id,type:constraint.type,anchor,label:{x:anchor.x+16,y:anchor.y-16},text:constraint.type==='coincident'?'C':constraint.type==='point-on-line'?'P/L':'P/C'}];
    }
    if (constraint.type === 'tangent') {
      const firstEntity = entities.find((entity) => entity.id === constraint.first.entityId);
      const lineReference = firstEntity?.type === 'line' ? constraint.first : constraint.second;
      const point = referencedPoint(entities, lineReference.entityId, lineReference.point);
      if (!point) return [];
      const anchor = worldToScreen(point, camera, viewport);
      return [{
        constraintId: constraint.id,
        type: constraint.type,
        anchor,
        label: { x: anchor.x + 20, y: anchor.y - 20 },
        text: 'T',
      }];
    }
    if (constraint.type === 'fixed-point') {
      const point = referencedPoint(
        entities,
        constraint.point.entityId,
        constraint.point.point,
      );
      if (!point) return [];
      const anchor = worldToScreen(point, camera, viewport);
      return [{
        constraintId: constraint.id,
        type: constraint.type,
        anchor,
        label: { x: anchor.x + 13, y: anchor.y - 13 },
        text: 'Fixed',
      }];
    }
    if (constraint.type === 'horizontal' || constraint.type === 'vertical') {
      const line = referencedLine(entities, constraint.lineId);
      if (!line) return [];
      const first = worldToScreen(line.start, camera, viewport);
      const second = worldToScreen(line.end, camera, viewport);
      const anchor = midpoint(first, second);
      return [{
        constraintId: constraint.id,
        type: constraint.type,
        anchor,
        label: { x: anchor.x + 13, y: anchor.y - 13 },
        text: constraint.type === 'horizontal' ? 'H' : 'V',
        first,
        second,
      }];
    }
    if (
      constraint.type === 'parallel' ||
      constraint.type === 'perpendicular' ||
      constraint.type === 'equal-length' ||
      constraint.type === 'angle'
    ) {
      const firstLine = referencedLine(entities, constraint.firstLineId);
      const secondLine = referencedLine(entities, constraint.secondLineId);
      if (!firstLine || !secondLine) return [];
      const firstStart = worldToScreen(firstLine.start, camera, viewport);
      const firstEnd = worldToScreen(firstLine.end, camera, viewport);
      const secondStart = worldToScreen(secondLine.start, camera, viewport);
      const secondEnd = worldToScreen(secondLine.end, camera, viewport);
      const first = midpoint(firstStart, firstEnd);
      const second = midpoint(secondStart, secondEnd);
      const anchor = midpoint(first, second);
      const text = constraint.type === 'parallel'
        ? '∥'
        : constraint.type === 'perpendicular'
          ? '⊥'
          : constraint.type === 'equal-length'
            ? '='
            : formatAngleDegrees(constraint.value);
      const annotation: ConstraintAnnotation = {
        constraintId: constraint.id,
        type: constraint.type,
        anchor,
        label: { x: anchor.x + 13, y: anchor.y - 13 },
        text,
        first,
        second,
      };
      if (constraint.type === 'angle') {
        const startAngle = -Math.atan2(
          firstLine.end.y - firstLine.start.y,
          firstLine.end.x - firstLine.start.x,
        );
        const screenSweepRadians = -constraint.value;
        annotation.auxiliary = firstStart;
        annotation.arc = {
          center: firstStart,
          radius: 24,
          startAngle,
          endAngle: startAngle + screenSweepRadians,
          anticlockwise: screenSweepRadians < 0,
          signedSweepRadians: constraint.value,
          screenSweepRadians,
        };
      }
      return [annotation];
    }
    if (constraint.type === 'radial-dimension') {
      const curve = referencedCurve(entities, constraint.curveId);
      if (!curve) return [];
      const center = worldToScreen(curve.center, camera, viewport);
      const radialPoint = worldToScreen(
        { x: curve.center.x + curve.radius, y: curve.center.y },
        camera,
        viewport,
      );
      const anchor = midpoint(center, radialPoint);
      return [{
        constraintId: constraint.id,
        type: constraint.type,
        anchor,
        label: { x: radialPoint.x + 12, y: radialPoint.y - 12 },
        text: `${constraint.mode === 'radius' ? 'R' : '⌀'}${formatMillimeters(constraint.value)} mm`,
        first: center,
        second: radialPoint,
      }];
    }
    if (constraint.type === 'equal-radius' || constraint.type === 'concentric') {
      const firstCurve = referencedCurve(entities, constraint.firstCurveId);
      const secondCurve = referencedCurve(entities, constraint.secondCurveId);
      if (!firstCurve || !secondCurve) return [];
      const firstWorld = constraint.type === 'concentric'
        ? firstCurve.center
        : { x: firstCurve.center.x + firstCurve.radius, y: firstCurve.center.y };
      const secondWorld = constraint.type === 'concentric'
        ? secondCurve.center
        : { x: secondCurve.center.x + secondCurve.radius, y: secondCurve.center.y };
      const first = worldToScreen(firstWorld, camera, viewport);
      const second = worldToScreen(secondWorld, camera, viewport);
      const anchor = midpoint(first, second);
      return [{
        constraintId: constraint.id,
        type: constraint.type,
        anchor,
        label: { x: anchor.x + 13, y: anchor.y - 13 },
        text: constraint.type === 'concentric' ? '◎' : 'R=',
        first,
        second,
      }];
    }
    const firstWorld = referencedPoint(
      entities,
      constraint.first.entityId,
      constraint.first.point,
    );
    const secondWorld = referencedPoint(
      entities,
      constraint.second.entityId,
      constraint.second.point,
    );
    if (!firstWorld || !secondWorld) return [];
    const first = worldToScreen(firstWorld, camera, viewport);
    const second = worldToScreen(secondWorld, camera, viewport);
    const dx = second.x - first.x;
    const dy = second.y - first.y;
    const length = Math.hypot(dx, dy);
    const normal = length === 0 ? { x: 0, y: -1 } : { x: -dy / length, y: dx / length };
    const label = {
      x: (first.x + second.x) / 2 + normal.x * 18,
      y: (first.y + second.y) / 2 + normal.y * 18,
    };
    return [{
      constraintId: constraint.id,
      type: constraint.type,
      anchor: { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 },
      label,
      text: `${formatMillimeters(constraint.value)} mm`,
      first,
      second,
    }];
  });
}

export function hitTestConstraintAnnotation(
  annotations: readonly ConstraintAnnotation[],
  screenPoint: Point2V1,
  radiusPixels = 16,
): string | undefined {
  let best: { id: string; distance: number; index: number } | undefined;
  annotations.forEach((annotation, index) => {
    const distance = Math.hypot(
      screenPoint.x - annotation.label.x,
      screenPoint.y - annotation.label.y,
    );
    if (
      distance <= radiusPixels &&
      (!best || distance < best.distance || (distance === best.distance && index < best.index))
    ) {
      best = { id: annotation.constraintId, distance, index };
    }
  });
  return best?.id;
}
