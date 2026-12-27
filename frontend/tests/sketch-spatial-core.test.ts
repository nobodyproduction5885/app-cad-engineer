import assert from 'node:assert/strict';
import type { SketchEntityV1 } from '../src/engine/cad-contract';
import { worldToScreen } from '../src/sketch/sketch-camera';
import { canvasArcSweepFromWorldAngles } from '../src/sketch/sketch-geometry';
import { hitTestSketch } from '../src/sketch/sketch-hit-testing';
import { exactCoincidentLineEndpoints, updateSketchSelection } from '../src/sketch/sketch-selection';
import { findSketchSnap } from '../src/sketch/sketch-snapping';

let passed = 0;
function test(name: string, callback: () => void): void {
  callback();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

const camera = { center: { x: 0, y: 0 }, pixelsPerMillimeter: 50 };
const viewport = { width: 800, height: 600 };
const entities: SketchEntityV1[] = [
  { type: 'line', id: 'line-1', start: { x: 0, y: 0 }, end: { x: 4, y: 0 } },
  { type: 'line', id: 'line-2', start: { x: 4, y: 0 }, end: { x: 4, y: 3 } },
  { type: 'circle', id: 'circle-3', center: { x: -2, y: 1 }, radius: 1 },
  { type: 'arc', id: 'arc-4', center: { x: 0, y: -3 }, radius: 1, startAngle: 0, endAngle: Math.PI / 2 },
];

test('closure snapping outranks a nearer existing endpoint', () => {
  const pointer = worldToScreen({ x: 0.02, y: 0 }, camera, viewport);
  const snap = findSketchSnap(pointer, entities, camera, viewport, {
    closurePoint: { x: 0.1, y: 0 }, radiusPixels: 10, includeGrid: false,
  });
  assert.equal(snap?.category, 'closure');
  assert.deepEqual(snap?.point, { x: 0.1, y: 0 });
});

test('endpoint snapping wins by screen distance then document order', () => {
  const pointer = worldToScreen({ x: 4, y: 0 }, camera, viewport);
  const snap = findSketchSnap(pointer, entities, camera, viewport, { includeGrid: false });
  assert.equal(snap?.entityId, 'line-1');
  assert.equal(snap?.pointRole, 'end');
});

test('center and grid candidates are deterministic', () => {
  const center = findSketchSnap(worldToScreen({ x: -2, y: 1 }, camera, viewport), entities, camera, viewport);
  assert.equal(center?.category, 'center');
  const grid = findSketchSnap(worldToScreen({ x: 1.96, y: 2.03 }, camera, viewport), [], camera, viewport, {
    radiusPixels: 10, gridSpacing: 1,
  });
  assert.equal(grid?.category, 'grid');
  assert.deepEqual(grid?.point, { x: 2, y: 2 });
});

test('snapping returns no candidate outside the CSS-pixel radius', () => {
  const snap = findSketchSnap({ x: 5, y: 5 }, entities, camera, viewport, {
    radiusPixels: 2, includeGrid: false,
  });
  assert.equal(snap, undefined);
});

test('endpoint handles outrank entity geometry in hit testing', () => {
  const point = worldToScreen({ x: 0, y: 0 }, camera, viewport);
  assert.deepEqual(hitTestSketch(entities, point, camera, viewport), {
    entityId: 'line-1', target: 'start',
  });
});

test('line segment and circle perimeter are hittable', () => {
  assert.deepEqual(hitTestSketch(entities, worldToScreen({ x: 2, y: 0 }, camera, viewport), camera, viewport), {
    entityId: 'line-1', target: 'entity',
  });
  assert.deepEqual(hitTestSketch(entities, worldToScreen({ x: -2, y: 2 }, camera, viewport), camera, viewport), {
    entityId: 'circle-3', target: 'entity',
  });
});

test('arc center start end and radius handles are independently hittable', () => {
  const center = worldToScreen({ x: 0, y: -3 }, camera, viewport);
  const start = worldToScreen({ x: 1, y: -3 }, camera, viewport);
  const end = worldToScreen({ x: 0, y: -2 }, camera, viewport);
  assert.equal(hitTestSketch(entities, center, camera, viewport)?.target, 'center');
  assert.equal(hitTestSketch(entities, start, camera, viewport)?.target, 'arc-start');
  assert.equal(hitTestSketch(entities, end, camera, viewport)?.target, 'arc-end');
  const radius = worldToScreen({ x: Math.SQRT1_2, y: -3 + Math.SQRT1_2 }, camera, viewport);
  assert.equal(hitTestSketch(entities, radius, camera, viewport)?.target, 'radius');
});

test('positive world arc sweeps map to the matching canvas orientation', () => {
  assert.deepEqual(canvasArcSweepFromWorldAngles(0, Math.PI / 2), {
    startAngle: -0,
    endAngle: -Math.PI / 2,
    counterclockwise: true,
  });
  assert.deepEqual(canvasArcSweepFromWorldAngles(3 * Math.PI / 4, -3 * Math.PI / 4), {
    startAngle: -3 * Math.PI / 4,
    endAngle: 3 * Math.PI / 4,
    counterclockwise: true,
  });
});

test('selection supports single additive toggle and empty clear', () => {
  const first = { entityId: 'line-1', target: 'entity' } as const;
  const second = { entityId: 'line-2', target: 'entity' } as const;
  assert.deepEqual(updateSketchSelection([], first, false), [first]);
  assert.deepEqual(updateSketchSelection([first], second, true), [first, second]);
  assert.deepEqual(updateSketchSelection([first, second], first, true), [second]);
  assert.deepEqual(updateSketchSelection([first], undefined, false), []);
});

test('exact endpoint groups include only bit-identical connected points', () => {
  const withNear: SketchEntityV1[] = [
    ...entities,
    { type: 'line', id: 'line-near', start: { x: 4 + 1e-12, y: 0 }, end: { x: 5, y: 0 } },
  ];
  assert.deepEqual(exactCoincidentLineEndpoints(withNear, 'line-1', 'end'), [
    { entityId: 'line-1', target: 'end' },
    { entityId: 'line-2', target: 'start' },
  ]);
});

console.log(`sketch-spatial-core: ${passed} tests passed`);
