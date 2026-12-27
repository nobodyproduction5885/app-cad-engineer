import assert from 'node:assert/strict';
import {
  DEFAULT_CAMERA_STATE,
  MAX_CAMERA_DISTANCE,
  MAX_CAMERA_PITCH,
  MIN_CAMERA_DISTANCE,
  MIN_CAMERA_PITCH,
  cameraProjectionMatrix,
  cameraViewMatrix,
  cameraWorldUnitsPerPixel,
  fitCameraToBounds,
  orbitCamera,
  panCamera,
  resetCamera,
  validateCameraState,
  zoomCamera,
} from '../src/rendering/camera';
import { matrixValuesAreFinite } from '../src/rendering/matrix';

let passed = 0;
function test(name: string, callback: () => void): void {
  callback();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

function approximatelyEqual(actual: number, expected: number, tolerance = 1e-9): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}.`,
  );
}

test('fit centers and frames ordinary bounds', () => {
  const camera = fitCameraToBounds({
    min: [0, 0, 0],
    max: [4, 3, 2],
  });
  assert.deepEqual(camera.target, [2, 1.5, 1]);
  assert.deepEqual(camera.pan, [0, 0, 0]);
  assert.ok(camera.distance > Math.hypot(4, 3, 2) / 2);
});

test('fit uses the center of asymmetric bounds', () => {
  const camera = fitCameraToBounds({
    min: [-7, 2, -3],
    max: [1, 8, 9],
  });
  assert.deepEqual(camera.target, [-3, 5, 3]);
  assert.ok(Number.isFinite(camera.distance));
});

test('view and projection matrices are deterministic and finite', () => {
  const state = fitCameraToBounds({ min: [0, 0, 0], max: [4, 3, 2] });
  const firstView = cameraViewMatrix(state);
  const secondView = cameraViewMatrix(state);
  const projection = cameraProjectionMatrix(state, 16 / 9);
  assert.deepEqual(firstView, secondView);
  assert.equal(firstView.length, 16);
  assert.equal(projection.length, 16);
  assert.ok(matrixValuesAreFinite(firstView));
  assert.ok(matrixValuesAreFinite(projection));
});

test('orbit is deterministic and clamps pitch', () => {
  const first = orbitCamera(DEFAULT_CAMERA_STATE, 0.25, 0.125);
  const second = orbitCamera(DEFAULT_CAMERA_STATE, 0.25, 0.125);
  assert.deepEqual(first, second);
  assert.equal(orbitCamera(first, 0, 100).pitch, MAX_CAMERA_PITCH);
  assert.equal(orbitCamera(first, 0, -100).pitch, MIN_CAMERA_PITCH);
});

test('zoom clamps distance and rejects non-positive factors', () => {
  assert.equal(zoomCamera(DEFAULT_CAMERA_STATE, Number.MIN_VALUE).distance, MIN_CAMERA_DISTANCE);
  assert.equal(zoomCamera(DEFAULT_CAMERA_STATE, Number.MAX_VALUE).distance, MAX_CAMERA_DISTANCE);
  assert.throws(() => zoomCamera(DEFAULT_CAMERA_STATE, 0), /positive/u);
  assert.throws(() => zoomCamera(DEFAULT_CAMERA_STATE, Number.NaN), /finite/u);
});

test('pan is deterministic in camera screen axes', () => {
  const first = panCamera(DEFAULT_CAMERA_STATE, 2, -1);
  const second = panCamera(DEFAULT_CAMERA_STATE, 2, -1);
  assert.deepEqual(first, second);
  assert.deepEqual(first.target, DEFAULT_CAMERA_STATE.target);
  assert.notDeepEqual(first.pan, DEFAULT_CAMERA_STATE.pan);
  assert.ok(first.pan.every(Number.isFinite));
});

test('reset returns the fitted orientation and clears pan', () => {
  const bounds = { min: [-1, -2, 0] as [number, number, number], max: [3, 4, 2] as [number, number, number] };
  const fitted = fitCameraToBounds(bounds, { aspectRatio: 4 / 3 });
  const moved = panCamera(orbitCamera(fitted, 1, 0.2), 4, 3);
  assert.notDeepEqual(moved, fitted);
  assert.deepEqual(resetCamera(bounds, { aspectRatio: 4 / 3 }), fitted);
});

test('zero and extremely small bounds produce stable finite cameras', () => {
  const zero = fitCameraToBounds({ min: [2, 2, 2], max: [2, 2, 2] });
  const tiny = fitCameraToBounds({
    min: [0, 0, 0],
    max: [Number.EPSILON, Number.EPSILON, Number.EPSILON],
  });
  assert.ok(zero.distance >= MIN_CAMERA_DISTANCE);
  assert.ok(tiny.distance >= MIN_CAMERA_DISTANCE);
  assert.ok(matrixValuesAreFinite(cameraViewMatrix(zero)));
  assert.ok(matrixValuesAreFinite(cameraProjectionMatrix(tiny, 1)));
});

test('aspect ratio changes projection and narrow fits move farther away', () => {
  const bounds = { min: [0, 0, 0] as [number, number, number], max: [4, 3, 2] as [number, number, number] };
  const wide = fitCameraToBounds(bounds, { aspectRatio: 2 });
  const narrow = fitCameraToBounds(bounds, { aspectRatio: 0.5 });
  assert.ok(narrow.distance > wide.distance);
  const wideProjection = cameraProjectionMatrix(wide, 2);
  const narrowProjection = cameraProjectionMatrix(wide, 0.5);
  assert.notEqual(wideProjection[0], narrowProjection[0]);
  assert.equal(wideProjection[5], narrowProjection[5]);
});

test('camera state validation rejects non-finite input and safely normalizes ranges', () => {
  assert.throws(
    () => validateCameraState({ ...DEFAULT_CAMERA_STATE, target: [0, Number.NaN, 0] }),
    /finite/u,
  );
  assert.throws(
    () => validateCameraState({ ...DEFAULT_CAMERA_STATE, distance: -1 }),
    /positive/u,
  );
  const normalized = validateCameraState({
    ...DEFAULT_CAMERA_STATE,
    yaw: Math.PI * 5,
    pitch: 100,
    distance: Number.MAX_VALUE,
  });
  assert.ok(normalized.yaw >= -Math.PI && normalized.yaw < Math.PI);
  assert.equal(normalized.pitch, MAX_CAMERA_PITCH);
  assert.equal(normalized.distance, MAX_CAMERA_DISTANCE);
});

test('world-units-per-pixel scales with distance and viewport height', () => {
  const base = cameraWorldUnitsPerPixel(DEFAULT_CAMERA_STATE, 500);
  const farther = cameraWorldUnitsPerPixel(
    { ...DEFAULT_CAMERA_STATE, distance: DEFAULT_CAMERA_STATE.distance * 2 },
    500,
  );
  const taller = cameraWorldUnitsPerPixel(DEFAULT_CAMERA_STATE, 1000);
  approximatelyEqual(farther, base * 2);
  approximatelyEqual(taller, base / 2);
});

console.log(`camera: ${passed} tests passed`);
