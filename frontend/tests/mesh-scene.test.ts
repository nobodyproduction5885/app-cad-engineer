import assert from 'node:assert/strict';
import type { IndexedMeshV1 } from '../src/engine/cad-contract';
import {
  MeshSceneError,
  prepareMeshScene,
} from '../src/rendering/mesh-scene';

let passed = 0;
function test(name: string, callback: () => void): void {
  callback();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

function validMesh(): IndexedMeshV1 {
  return {
    units: 'millimeter',
    sourceFeatureId: 'extrude-1',
    positions: [0, 0, 0, 4, 0, 0, 0, 3, 0],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
    indices: [0, 1, 2],
    diagnostics: {
      vertexCount: 3,
      triangleCount: 1,
      boundaryEdgeCount: 0,
      manifold: true,
    },
  };
}

function expectMeshError(
  callback: () => unknown,
  code: MeshSceneError['code'],
  path?: string,
): MeshSceneError {
  try {
    callback();
  } catch (error: unknown) {
    assert.ok(error instanceof MeshSceneError);
    assert.equal(error.code, code);
    if (path !== undefined) assert.equal(error.path, path);
    return error;
  }
  assert.fail(`Expected mesh preparation to fail with ${code}.`);
}

test('creates exact float32 and uint32 upload arrays', () => {
  const scene = prepareMeshScene(validMesh());
  assert.ok(scene.positions instanceof Float32Array);
  assert.ok(scene.normals instanceof Float32Array);
  assert.ok(scene.indices instanceof Uint32Array);
  assert.deepEqual([...scene.positions], validMesh().positions);
  assert.deepEqual([...scene.normals], validMesh().normals);
  assert.deepEqual([...scene.indices], validMesh().indices);
  assert.equal(scene.vertexCount, 3);
  assert.equal(scene.triangleCount, 1);
  assert.equal(scene.byteLength, 9 * 4 + 9 * 4 + 3 * 4);
});

test('preparation is deterministic and copies source arrays', () => {
  const mesh = validMesh();
  const first = prepareMeshScene(mesh);
  const second = prepareMeshScene(mesh);
  assert.deepEqual([...first.positions], [...second.positions]);
  assert.deepEqual([...first.normals], [...second.normals]);
  assert.deepEqual([...first.indices], [...second.indices]);
  mesh.positions[0] = 99;
  mesh.normals[0] = -1;
  mesh.indices[0] = 2;
  assert.equal(first.positions[0], 0);
  assert.equal(first.normals[0], 0);
  assert.equal(first.indices[0], 0);
});

test('rejects mismatched normal and position lengths', () => {
  const mesh = validMesh();
  mesh.normals.pop();
  expectMeshError(() => prepareMeshScene(mesh), 'mesh-invalid', '$.mesh.normals');
});

test('rejects incomplete or empty vertex and triangle arrays', () => {
  const incompletePositions = validMesh();
  incompletePositions.positions.pop();
  expectMeshError(
    () => prepareMeshScene(incompletePositions),
    'mesh-invalid',
    '$.mesh.positions',
  );
  const emptyIndices = validMesh();
  emptyIndices.indices = [];
  expectMeshError(() => prepareMeshScene(emptyIndices), 'mesh-invalid', '$.mesh.indices');
});

test('rejects non-finite values with a precise array path', () => {
  const positions = validMesh();
  positions.positions[4] = Number.NaN;
  expectMeshError(
    () => prepareMeshScene(positions),
    'invalid-number',
    '$.mesh.positions[4]',
  );
  const normals = validMesh();
  normals.normals[2] = Number.POSITIVE_INFINITY;
  expectMeshError(
    () => prepareMeshScene(normals),
    'invalid-number',
    '$.mesh.normals[2]',
  );
});

test('rejects finite numbers that overflow float32', () => {
  const mesh = validMesh();
  mesh.positions[0] = Number.MAX_VALUE;
  expectMeshError(
    () => prepareMeshScene(mesh),
    'invalid-number',
    '$.mesh.positions[0]',
  );
});

test('rejects fractional and out-of-range indices', () => {
  const fractional = validMesh();
  fractional.indices[1] = 1.5;
  expectMeshError(
    () => prepareMeshScene(fractional),
    'mesh-invalid',
    '$.mesh.indices[1]',
  );
  const outOfRange = validMesh();
  outOfRange.indices[2] = 3;
  expectMeshError(
    () => prepareMeshScene(outOfRange),
    'mesh-invalid',
    '$.mesh.indices[2]',
  );
});

test('rejects diagnostic counts that differ from array lengths', () => {
  const vertices = validMesh();
  vertices.diagnostics.vertexCount = 4;
  expectMeshError(
    () => prepareMeshScene(vertices),
    'mesh-invalid',
    '$.mesh.diagnostics',
  );
  const triangles = validMesh();
  triangles.diagnostics.triangleCount = 2;
  expectMeshError(
    () => prepareMeshScene(triangles),
    'mesh-invalid',
    '$.mesh.diagnostics',
  );
});

test('rejects a non-closed or non-manifold successful mesh', () => {
  const boundary = validMesh();
  boundary.diagnostics.boundaryEdgeCount = 1;
  expectMeshError(
    () => prepareMeshScene(boundary),
    'mesh-invalid',
    '$.mesh.diagnostics',
  );
  const nonManifold = validMesh();
  nonManifold.diagnostics.manifold = false;
  expectMeshError(
    () => prepareMeshScene(nonManifold),
    'mesh-invalid',
    '$.mesh.diagnostics',
  );
});

console.log(`mesh-scene: ${passed} tests passed`);
