import assert from 'node:assert/strict';
import type { IndexedMeshV1 } from '../src/engine/cad-contract';
import {
  cameraRayFromCanvasPoint,
  combinedVisibleBounds,
  pickNearestVisibleBody,
  selectedVisibleBodyBounds,
} from '../src/rendering/body-picking';
import { DEFAULT_CAMERA_STATE, resetCamera } from '../src/rendering/camera';

let passed = 0;
function test(name: string, callback: () => void): void {
  callback();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

function triangle(bodyId: string, z: number): IndexedMeshV1 {
  return {
    units: 'millimeter',
    sourceFeatureId: bodyId,
    positions: [-2, -2, z, 2, -2, z, 0, 2, z],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
    indices: [0, 1, 2],
    diagnostics: { vertexCount: 3, triangleCount: 1, boundaryEdgeCount: 0, manifold: true },
  };
}

test('center canvas ray is finite and deterministic', () => {
  const first = cameraRayFromCanvasPoint(DEFAULT_CAMERA_STATE, 400, 300, 800, 600);
  const second = cameraRayFromCanvasPoint(DEFAULT_CAMERA_STATE, 400, 300, 800, 600);
  assert.deepEqual(first, second);
  assert.ok(first?.direction.every(Number.isFinite));
});

test('nearest visible triangle wins in stable body order', () => {
  const ray = { origin: [0, 0, 10] as const, direction: [0, 0, -1] as const };
  const hit = pickNearestVisibleBody(ray, [
    { bodyId: 'far', mesh: triangle('far', 0), visible: true },
    { bodyId: 'near', mesh: triangle('near', 5), visible: true },
  ]);
  assert.equal(hit?.bodyId, 'near');
  assert.equal(hit?.distance, 5);
});

test('hidden, invalid, and deleted bodies are not pickable', () => {
  const ray = { origin: [0, 0, 10] as const, direction: [0, 0, -1] as const };
  assert.equal(
    pickNearestVisibleBody(ray, [{ bodyId: 'hidden', mesh: triangle('hidden', 5), visible: false }]),
    undefined,
  );
  const invalid = triangle('invalid', 5);
  invalid.positions[0] = Number.NaN;
  assert.equal(
    pickNearestVisibleBody(ray, [{ bodyId: 'invalid', mesh: invalid, visible: true }]),
    undefined,
  );
  assert.equal(pickNearestVisibleBody(ray, []), undefined);
  assert.equal(pickNearestVisibleBody(undefined, []), undefined);
});

test('fit-all bounds include only visible bodies', () => {
  assert.deepEqual(
    combinedVisibleBounds([
      { visible: true, bounds: { min: [0, 0, 0], max: [4, 3, 2] } },
      { visible: true, bounds: { min: [6, 0, 0], max: [8, 2, 3] } },
      { visible: false, bounds: { min: [-100, -100, -100], max: [100, 100, 100] } },
    ]),
    { min: [0, 0, 0], max: [8, 3, 3] },
  );
  assert.equal(
    combinedVisibleBounds([{ visible: false, bounds: { min: [0, 0, 0], max: [1, 1, 1] } }]),
    undefined,
  );
});

const selectableBounds = [
  { bodyId: 'body-a', visible: true, bounds: { min: [0, 0, 0], max: [4, 3, 2] } },
  { bodyId: 'body-b', visible: true, bounds: { min: [6, 0, 0], max: [8, 2, 4] } },
] as const;

test('selected bounds react immediately to initial selection and body switching', () => {
  assert.equal(selectedVisibleBodyBounds(selectableBounds, undefined), undefined);
  assert.deepEqual(
    selectedVisibleBodyBounds(selectableBounds, 'body-a'),
    { min: [0, 0, 0], max: [4, 3, 2] },
  );
  assert.deepEqual(
    selectedVisibleBodyBounds(selectableBounds, 'body-b'),
    { min: [6, 0, 0], max: [8, 2, 4] },
  );
});

test('selected bounds clear immediately when the selection is hidden, cleared, or deleted', () => {
  assert.equal(
    selectedVisibleBodyBounds(
      selectableBounds.map((body) => ({ ...body, visible: body.bodyId !== 'body-b' })),
      'body-b',
    ),
    undefined,
  );
  assert.equal(selectedVisibleBodyBounds(selectableBounds, undefined), undefined);
  assert.equal(selectedVisibleBodyBounds(selectableBounds.slice(0, 1), 'body-b'), undefined);
});

test('selected-body fit uses the exact selected bounds and camera target', () => {
  const bounds = selectedVisibleBodyBounds(selectableBounds, 'body-b');
  assert.deepEqual(bounds, { min: [6, 0, 0], max: [8, 2, 4] });
  assert.ok(bounds);
  const camera = resetCamera(bounds, { aspectRatio: 16 / 9 });
  assert.deepEqual(camera.target, [7, 1, 2]);
  assert.deepEqual(camera.pan, [0, 0, 0]);
  assert.ok(Math.abs(camera.yaw - DEFAULT_CAMERA_STATE.yaw) < Number.EPSILON * 8);
  assert.ok(Math.abs(camera.pitch - DEFAULT_CAMERA_STATE.pitch) < Number.EPSILON * 8);
});

console.log(`body-picking: ${passed} tests passed`);
