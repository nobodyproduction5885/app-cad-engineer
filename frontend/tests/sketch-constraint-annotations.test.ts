import assert from 'node:assert/strict';
import type { SketchConstraintV4, SketchEntityV1 } from '../src/engine/cad-contract';
import {
  buildConstraintAnnotations,
  formatAngleDegrees,
  formatAngleDegreesValue,
  formatEditableAngleDegrees,
  hitTestConstraintAnnotation,
} from '../src/sketch/sketch-constraint-annotations';
import { worldToScreen } from '../src/sketch/sketch-camera';

const entities: SketchEntityV1[] = [
  { type: 'line', id: 'line-1', start: { x: 0, y: 0 }, end: { x: 4, y: 0 } },
  { type: 'line', id: 'line-2', start: { x: 4, y: 0 }, end: { x: 4, y: 4 } },
];
const constraints: SketchConstraintV4[] = [
  {
    type: 'fixed-point', id: 'constraint-1',
    point: { entityId: 'line-1', point: 'start' }, position: { x: 0, y: 0 },
  },
  {
    type: 'distance', id: 'constraint-2',
    first: { entityId: 'line-1', point: 'start' },
    second: { entityId: 'line-1', point: 'end' }, value: 4,
  },
  { type: 'horizontal', id: 'constraint-3', lineId: 'line-1' },
  { type: 'vertical', id: 'constraint-4', lineId: 'line-2' },
  { type: 'parallel', id: 'constraint-5', firstLineId: 'line-1', secondLineId: 'line-2' },
  { type: 'perpendicular', id: 'constraint-6', firstLineId: 'line-1', secondLineId: 'line-2' },
  { type: 'equal-length', id: 'constraint-7', firstLineId: 'line-1', secondLineId: 'line-2' },
  { type: 'angle', id: 'constraint-8', firstLineId: 'line-1', secondLineId: 'line-2', value: Math.PI / 2 },
];
const camera = { center: { x: 2, y: 0 }, pixelsPerMillimeter: 50 };
const viewport = { width: 400, height: 300 };
const annotations = buildConstraintAnnotations(entities, constraints, camera, viewport);

assert.deepEqual(annotations.map((annotation) => annotation.constraintId), [
  'constraint-1',
  'constraint-2',
  'constraint-3',
  'constraint-4',
  'constraint-5',
  'constraint-6',
  'constraint-7',
  'constraint-8',
]);
assert.equal(annotations[0].text, 'Fixed');
assert.equal(annotations[1].text, '4 mm');
assert.equal(hitTestConstraintAnnotation(annotations, annotations[1].label), 'constraint-2');
assert.equal(hitTestConstraintAnnotation(annotations, { x: -100, y: -100 }), undefined);
assert.deepEqual(annotations.slice(2).map((annotation) => annotation.text), ['H', 'V', '∥', '⊥', '=', '90°']);
assert.ok(annotations[7].arc);

const radialEntities: SketchEntityV1[] = [
  { type: 'circle', id: 'circle-1', center: { x: 0, y: 0 }, radius: 3 },
  { type: 'circle', id: 'circle-2', center: { x: 0.25, y: -0.2 }, radius: 1 },
  {
    type: 'arc', id: 'arc-3', center: { x: 5, y: 0 }, radius: 3,
    startAngle: 0.25, endAngle: 2.75,
  },
];
const radialConstraints: SketchConstraintV4[] = [
  {
    type: 'radial-dimension', id: 'radius-1', curveId: 'circle-1',
    mode: 'radius', value: 3,
  },
  {
    type: 'radial-dimension', id: 'diameter-2', curveId: 'circle-2',
    mode: 'diameter', value: 2,
  },
  {
    type: 'equal-radius', id: 'equal-3',
    firstCurveId: 'circle-1', secondCurveId: 'arc-3',
  },
  {
    type: 'concentric', id: 'concentric-4',
    firstCurveId: 'circle-1', secondCurveId: 'circle-2',
  },
];
const radialAnnotations = buildConstraintAnnotations(
  radialEntities,
  radialConstraints,
  camera,
  viewport,
);
assert.deepEqual(
  radialAnnotations.map((annotation) => annotation.text),
  ['R3 mm', '⌀2 mm', 'R=', '◎'],
);
assert.deepEqual(radialAnnotations[0].first, worldToScreen({ x: 0, y: 0 }, camera, viewport));
assert.deepEqual(radialAnnotations[0].second, worldToScreen({ x: 3, y: 0 }, camera, viewport));
assert.equal(hitTestConstraintAnnotation(radialAnnotations, radialAnnotations[2].label), 'equal-3');
assert.equal(radialAnnotations[3].type, 'concentric');

function angleArc(
  value: number,
  first = entities[0],
  second = entities[1],
) {
  const annotation = buildConstraintAnnotations(
    [first, second],
    [{ type: 'angle', id: 'angle', firstLineId: first.id, secondLineId: second.id, value }],
    camera,
    viewport,
  )[0];
  assert.ok(annotation.arc);
  return annotation.arc;
}

function close(actual: number, expected: number): void {
  assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} differs from ${expected}`);
}

const positive60 = angleArc(Math.PI / 3);
assert.equal(positive60.anticlockwise, true);
close(positive60.signedSweepRadians, Math.PI / 3);
close(positive60.screenSweepRadians, -Math.PI / 3);
close(positive60.endAngle - positive60.startAngle, -Math.PI / 3);
assert.ok(Math.abs(positive60.screenSweepRadians) < Math.PI);

const negative60 = angleArc(-Math.PI / 3);
assert.equal(negative60.anticlockwise, false);
close(negative60.signedSweepRadians, -Math.PI / 3);
close(negative60.screenSweepRadians, Math.PI / 3);
close(negative60.endAngle - negative60.startAngle, Math.PI / 3);
assert.ok(Math.abs(negative60.screenSweepRadians) < Math.PI);

const positive90 = angleArc(Math.PI / 2);
assert.equal(positive90.anticlockwise, true);
close(positive90.screenSweepRadians, -Math.PI / 2);
const negative90 = angleArc(-Math.PI / 2);
assert.equal(negative90.anticlockwise, false);
close(negative90.screenSweepRadians, Math.PI / 2);

const reversedFirst = angleArc(Math.PI / 3, {
  type: 'line', id: 'line-1', start: { x: 4, y: 0 }, end: { x: 0, y: 0 },
});
close(reversedFirst.startAngle, -Math.PI);
close(reversedFirst.endAngle - reversedFirst.startAngle, -Math.PI / 3);
assert.equal(reversedFirst.anticlockwise, true);

const reversedSecond = angleArc(Math.PI / 3, entities[0], {
  type: 'line', id: 'line-2', start: { x: 4, y: 4 }, end: { x: 4, y: 0 },
});
assert.deepEqual(reversedSecond, positive60);

const insidePositivePi = angleArc(Math.PI - 1e-9);
assert.equal(insidePositivePi.anticlockwise, true);
assert.ok(Math.abs(insidePositivePi.screenSweepRadians) < Math.PI);
const insideNegativePi = angleArc(-Math.PI + 1e-9);
assert.equal(insideNegativePi.anticlockwise, false);
assert.ok(Math.abs(insideNegativePi.screenSweepRadians) < Math.PI);

const verticalFirst = angleArc(Math.PI / 3, {
  type: 'line', id: 'line-1', start: { x: 0, y: 0 }, end: { x: 0, y: 4 },
});
close(verticalFirst.startAngle, -Math.PI / 2);
close(verticalFirst.endAngle, -Math.PI / 2 - Math.PI / 3);

const authoredDespiteFailedGeometry = angleArc(Math.PI / 3, entities[0], {
  type: 'line', id: 'line-2', start: { x: 4, y: 0 }, end: { x: 2, y: Math.sqrt(3) },
});
assert.deepEqual(authoredDespiteFailedGeometry, positive60);

assert.equal(formatAngleDegrees(Math.PI / 3), '60°');
assert.equal(formatAngleDegrees(-Math.PI / 3), '-60°');
assert.equal(formatAngleDegrees(-0), '0°');
assert.equal(formatAngleDegreesValue(Math.PI / 540), '0.333');
assert.throws(() => formatAngleDegrees(Number.NaN), /finite/u);

const editableCases = [
  { radians: 1, text: '57.29577951308232' },
  { radians: 0.1234567890123456, text: '7.073552962644478' },
  { radians: Math.PI - 1e-9, text: '179.99999994270422' },
  { radians: -Math.PI + 1e-9, text: '-179.99999994270422' },
  { radians: Math.PI / 7, text: '25.714285714285715' },
  { radians: -0, text: '0' },
] as const;
for (const { radians, text } of editableCases) {
  const editable = formatEditableAngleDegrees(radians);
  assert.equal(editable, text);
  assert.equal(editable.includes(','), false);
  const parsed = Number(editable);
  assert.ok(parsed > -180 && parsed < 180);
}
assert.equal(formatAngleDegrees(1), '57.296°');
assert.equal(formatAngleDegrees(Math.PI - 1e-9), '180°');
assert.notEqual(formatEditableAngleDegrees(1), formatAngleDegreesValue(1));
assert.throws(() => formatEditableAngleDegrees(Math.PI), /strictly/u);

console.log('sketch-constraint-annotations: 24 tests passed');
