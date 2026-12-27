import type { IndexedMeshDiagnosticsV1, IndexedMeshV1 } from '../engine/cad-contract';

export type MeshSceneErrorCode = 'invalid-number' | 'mesh-invalid';

export class MeshSceneError extends Error {
  readonly code: MeshSceneErrorCode;
  readonly path?: string;

  constructor(code: MeshSceneErrorCode, message: string, path?: string) {
    super(message);
    this.name = 'MeshSceneError';
    this.code = code;
    this.path = path;
  }
}

export interface PreparedMeshScene {
  readonly units: 'millimeter';
  readonly sourceFeatureId: string;
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly indices: Uint32Array;
  readonly diagnostics: IndexedMeshDiagnosticsV1;
  readonly vertexCount: number;
  readonly triangleCount: number;
  readonly byteLength: number;
}

function fail(code: MeshSceneErrorCode, message: string, path: string): never {
  throw new MeshSceneError(code, message, path);
}

function nonNegativeInteger(value: number, path: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    fail('mesh-invalid', 'Mesh count must be a non-negative safe integer.', path);
  }
  return value;
}

function finiteFloat32Array(values: readonly number[], path: string): Float32Array {
  const result = new Float32Array(values.length);
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (!Number.isFinite(value)) {
      fail('invalid-number', 'Mesh arrays must contain only finite numbers.', `${path}[${index}]`);
    }
    result[index] = value;
    if (!Number.isFinite(result[index])) {
      fail(
        'invalid-number',
        'Mesh value cannot be represented as a finite float32.',
        `${path}[${index}]`,
      );
    }
  }
  return result;
}

function uint32IndexArray(
  values: readonly number[],
  vertexCount: number,
  path: string,
): Uint32Array {
  const result = new Uint32Array(values.length);
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (!Number.isSafeInteger(value) || value < 0 || value >= vertexCount) {
      fail(
        'mesh-invalid',
        'Mesh index must be an integer that references an existing vertex.',
        `${path}[${index}]`,
      );
    }
    if (value > 0xffffffff) {
      fail('mesh-invalid', 'Mesh index exceeds the unsigned 32-bit range.', `${path}[${index}]`);
    }
    result[index] = value;
  }
  return result;
}

/** Converts a strictly parsed protocol-v2 mesh to GPU arrays without synthesizing data. */
export function prepareMeshScene(mesh: IndexedMeshV1): PreparedMeshScene {
  if (mesh.units !== 'millimeter') {
    fail('mesh-invalid', 'Mesh units must be millimeter.', '$.mesh.units');
  }
  if (typeof mesh.sourceFeatureId !== 'string' || mesh.sourceFeatureId.length === 0) {
    fail('mesh-invalid', 'Mesh source feature ID must be non-empty.', '$.mesh.sourceFeatureId');
  }
  if (mesh.positions.length === 0 || mesh.positions.length % 3 !== 0) {
    fail(
      'mesh-invalid',
      'Mesh positions must contain one or more complete xyz vertices.',
      '$.mesh.positions',
    );
  }
  if (mesh.normals.length !== mesh.positions.length || mesh.normals.length % 3 !== 0) {
    fail(
      'mesh-invalid',
      'Mesh normals must contain exactly one xyz normal per vertex.',
      '$.mesh.normals',
    );
  }
  if (mesh.indices.length === 0 || mesh.indices.length % 3 !== 0) {
    fail(
      'mesh-invalid',
      'Mesh indices must contain one or more complete triangles.',
      '$.mesh.indices',
    );
  }

  const vertexCount = mesh.positions.length / 3;
  const triangleCount = mesh.indices.length / 3;
  const diagnosticVertexCount = nonNegativeInteger(
    mesh.diagnostics.vertexCount,
    '$.mesh.diagnostics.vertexCount',
  );
  const diagnosticTriangleCount = nonNegativeInteger(
    mesh.diagnostics.triangleCount,
    '$.mesh.diagnostics.triangleCount',
  );
  const boundaryEdgeCount = nonNegativeInteger(
    mesh.diagnostics.boundaryEdgeCount,
    '$.mesh.diagnostics.boundaryEdgeCount',
  );
  if (diagnosticVertexCount !== vertexCount || diagnosticTriangleCount !== triangleCount) {
    fail(
      'mesh-invalid',
      'Mesh diagnostics do not match the typed-array lengths.',
      '$.mesh.diagnostics',
    );
  }
  if (boundaryEdgeCount !== 0 || mesh.diagnostics.manifold !== true) {
    fail(
      'mesh-invalid',
      'Successful extrusion meshes must be closed and manifold.',
      '$.mesh.diagnostics',
    );
  }

  const positions = finiteFloat32Array(mesh.positions, '$.mesh.positions');
  const normals = finiteFloat32Array(mesh.normals, '$.mesh.normals');
  const indices = uint32IndexArray(mesh.indices, vertexCount, '$.mesh.indices');
  const diagnostics: IndexedMeshDiagnosticsV1 = {
    vertexCount,
    triangleCount,
    boundaryEdgeCount,
    manifold: true,
  };
  return {
    units: 'millimeter',
    sourceFeatureId: mesh.sourceFeatureId,
    positions,
    normals,
    indices,
    diagnostics,
    vertexCount,
    triangleCount,
    byteLength: positions.byteLength + normals.byteLength + indices.byteLength,
  };
}
