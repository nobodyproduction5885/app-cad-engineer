import assert from 'node:assert/strict';
import {
  MAX_SKETCH_PIXELS_PER_MILLIMETER,
  MIN_SKETCH_PIXELS_PER_MILLIMETER,
  calculateSketchCanvasBackingSize,
  fitCameraToEntities,
  panSketchCamera,
  screenToWorld,
  worldToScreen,
  zoomSketchCameraAtPoint,
} from '../src/sketch/sketch-camera';
import { adaptiveGridSpacing, calculateSketchGrid } from '../src/sketch/sketch-grid';

let passed = 0;
function test(name: string, callback: () => void): void {
  callback();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

const viewport = { width: 800, height: 600 };
const camera = { center: { x: 2, y: 3 }, pixelsPerMillimeter: 40 };

test('world and screen transforms are exact inverses with Y inversion', () => {
  const world = { x: 4.25, y: -1.5 };
  const screen = worldToScreen(world, camera, viewport);
  assert.ok(screen.x > viewport.width / 2);
  assert.ok(screen.y > viewport.height / 2);
  assert.deepEqual(screenToWorld(screen, camera, viewport), world);
});

test('pointer-centered zoom preserves the world point under the pointer', () => {
  const pointer = { x: 173, y: 411 };
  const before = screenToWorld(pointer, camera, viewport);
  const zoomed = zoomSketchCameraAtPoint(camera, viewport, pointer, 1.7);
  const after = screenToWorld(pointer, zoomed, viewport);
  assert.ok(Math.abs(before.x - after.x) < 1e-12);
  assert.ok(Math.abs(before.y - after.y) < 1e-12);
});

test('repeated transform round trips do not drift', () => {
  let point = { x: 1 / 3, y: -7 / 11 };
  for (let index = 0; index < 1_000; index += 1) {
    point = screenToWorld(worldToScreen(point, camera, viewport), camera, viewport);
  }
  assert.ok(Math.abs(point.x - 1 / 3) < 1e-12);
  assert.ok(Math.abs(point.y + 7 / 11) < 1e-12);
});

test('screen pan moves drawing with the drag without changing scale', () => {
  const before = worldToScreen({ x: 0, y: 0 }, camera, viewport);
  const panned = panSketchCamera(camera, { x: 20, y: -15 });
  const after = worldToScreen({ x: 0, y: 0 }, panned, viewport);
  assert.deepEqual(after, { x: before.x + 20, y: before.y - 15 });
  assert.equal(panned.pixelsPerMillimeter, camera.pixelsPerMillimeter);
});

test('fit centers and frames asymmetric entity bounds', () => {
  const fitted = fitCameraToEntities([
    { type: 'line', id: 'line-1', start: { x: -2, y: 1 }, end: { x: 8, y: 5 } },
  ], viewport, 40);
  assert.deepEqual(fitted.center, { x: 3, y: 3 });
  assert.equal(fitted.pixelsPerMillimeter, 72);
});

test('fit handles empty and very small bounds safely', () => {
  assert.deepEqual(fitCameraToEntities([], viewport), {
    center: { x: 0, y: 0 }, pixelsPerMillimeter: 50,
  });
  const tiny = fitCameraToEntities([
    { type: 'line', id: 'line-1', start: { x: 0, y: 0 }, end: { x: 1e-12, y: 0 } },
  ], viewport);
  assert.ok(Number.isFinite(tiny.pixelsPerMillimeter));
  assert.ok(tiny.pixelsPerMillimeter <= MAX_SKETCH_PIXELS_PER_MILLIMETER);
});

test('zoom clamps to finite minimum and maximum scale', () => {
  const pointer = { x: 400, y: 300 };
  assert.equal(zoomSketchCameraAtPoint(camera, viewport, pointer, 1e300).pixelsPerMillimeter, MAX_SKETCH_PIXELS_PER_MILLIMETER);
  assert.equal(zoomSketchCameraAtPoint(camera, viewport, pointer, 1e-300).pixelsPerMillimeter, MIN_SKETCH_PIXELS_PER_MILLIMETER);
});

test('canvas backing size separates CSS pixels from capped DPR', () => {
  assert.deepEqual(calculateSketchCanvasBackingSize(320, 200, 1.5), {
    width: 320, height: 200, pixelRatio: 1.5, backingWidth: 480, backingHeight: 300, drawable: true,
  });
  assert.equal(calculateSketchCanvasBackingSize(320, 200, 4).pixelRatio, 2);
});

test('canvas backing size guards zero-size and backing limits', () => {
  assert.deepEqual(calculateSketchCanvasBackingSize(0, 200, 2), {
    width: 0, height: 200, pixelRatio: 2, backingWidth: 0, backingHeight: 0, drawable: false,
  });
  const limited = calculateSketchCanvasBackingSize(10_000, 10_000, 2, 2, 4096);
  assert.equal(limited.backingWidth, 4096);
  assert.equal(limited.backingHeight, 4096);
});

test('adaptive major grid follows the deterministic 1-2-5 sequence', () => {
  const spacings = [5, 20, 50, 100, 400].map((scale) => adaptiveGridSpacing(scale));
  for (const spacing of spacings) {
    const normalized = spacing / 10 ** Math.floor(Math.log10(spacing));
    assert.ok([1, 2, 5, 10].includes(normalized));
  }
  assert.equal(adaptiveGridSpacing(50), 2);
});

test('grid line positions are deterministic and world based', () => {
  const first = calculateSketchGrid(camera, viewport);
  const second = calculateSketchGrid(camera, viewport);
  assert.deepEqual(first, second);
  assert.ok(first.verticalMajor.includes(0));
  assert.ok(first.horizontalMajor.includes(0));
});

console.log(`sketch-camera-core: ${passed} tests passed`);
