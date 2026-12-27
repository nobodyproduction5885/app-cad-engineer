import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  GEOMETRY_ERROR_CODES_V2,
  type ContractErrorCode,
  type EngineErrorCodeV2,
} from '../src/engine/cad-contract';
import {
  CadContractError,
  parseEngineRequestV2,
  parseEngineRequestV2Json,
  parseEngineResponse,
  parseEngineResponseV2,
  parseEngineResponseV2Json,
} from '../src/engine/cad-contract-validation';

const fixtureDirectory = new URL('../../fixtures/cad-engine/v2/', import.meta.url);

function fixture(name: string): string {
  return readFileSync(fileURLToPath(new URL(name, fixtureDirectory)), 'utf8');
}

function expectError(callback: () => unknown, code: EngineErrorCodeV2): CadContractError {
  try {
    callback();
  } catch (error: unknown) {
    assert.ok(error instanceof CadContractError);
    assert.equal(error.code, code);
    return error;
  }
  assert.fail(`Expected '${code}'.`);
}

function validResponse(): unknown {
  return {
    protocolVersion: 2,
    requestId: 'v2-response',
    ok: true,
    result: {
      type: 'extrude-evaluated',
      featureId: 'extrude-1',
      mesh: {
        units: 'millimeter',
        sourceFeatureId: 'extrude-1',
        positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
        normals: [0, 0, -1, 0, 0, -1, 0, 0, -1],
        indices: [0, 2, 1],
        diagnostics: {
          vertexCount: 3,
          triangleCount: 1,
          boundaryEdgeCount: 0,
          manifold: true,
        },
      },
      solid: {
        topologyVertexCount: 6,
        topologyEdgeCount: 9,
        faceCount: 5,
        eulerCharacteristic: 2,
        closed: true,
        manifold: true,
        volume: 0.5,
        surfaceArea: 1,
        boundingBox: { min: [0, 0, 0], max: [1, 1, 1] },
      },
    },
  };
}

let passed = 0;
function test(name: string, callback: () => void): void {
  callback();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

test('valid protocol v2 fixture request parses strictly', () => {
  const request = parseEngineRequestV2Json(fixture('valid-rectangle.json'));
  assert.equal(request.protocolVersion, 2);
  assert.equal(request.command.type, 'evaluate-extrude');
  assert.equal(request.command.featureId, 'extrude-1');
});

test('raw protocol v2 fixtures preserve stable error classification and paths', () => {
  const cases: ReadonlyArray<{
    name: string;
    code: EngineErrorCodeV2;
    path: string;
  }> = [
    {
      name: 'unsupported-plane.json',
      code: 'unsupported-plane',
      path: '$.command.document.sketches[0].plane',
    },
    {
      name: 'unsupported-entity-kind.json',
      code: 'unsupported-entity',
      path: '$.command.document.sketches[0].entities[0].type',
    },
    {
      name: 'unsupported-constraint-kind.json',
      code: 'unsupported-constraint',
      path: '$.command.document.sketches[0].constraints[0].type',
    },
    {
      name: 'unrelated-unsupported-feature.json',
      code: 'unsupported-feature',
      path: '$.command.document.features[1].type',
    },
    {
      name: 'wrong-feature-kind.json',
      code: 'feature-kind-mismatch',
      path: '$.command.document.features[0].type',
    },
    {
      name: 'missing-feature.json',
      code: 'feature-not-found',
      path: '$.command.featureId',
    },
    {
      name: 'invalid-protocol-type.json',
      code: 'invalid-request',
      path: '$.protocolVersion',
    },
    {
      name: 'unsupported-protocol-version.json',
      code: 'unsupported-protocol-version',
      path: '$.protocolVersion',
    },
  ];

  for (const fixtureCase of cases) {
    const error = expectError(
      () => parseEngineRequestV2Json(fixture(fixtureCase.name)),
      fixtureCase.code,
    );
    assert.equal(error.path, fixtureCase.path, fixtureCase.name);
  }

  const nullProtocol = JSON.parse(fixture('valid-rectangle.json')) as {
    protocolVersion: unknown;
  };
  nullProtocol.protocolVersion = null;
  const nullError = expectError(() => parseEngineRequestV2(nullProtocol), 'invalid-request');
  assert.equal(nullError.path, '$.protocolVersion');

  const documentFirst = JSON.parse(fixture('unsupported-plane.json')) as {
    command: {
      type: unknown;
      document: { features: Array<{ type: string }> };
    };
  };
  documentFirst.command.document.features[0].type = 'revolve';
  const documentError = expectError(
    () => parseEngineRequestV2(documentFirst),
    'unsupported-plane',
  );
  assert.equal(documentError.path, '$.command.document.sketches[0].plane');

  documentFirst.command.type = null;
  const commandError = expectError(() => parseEngineRequestV2(documentFirst), 'invalid-request');
  assert.equal(commandError.path, '$.command.type');
});

test('protocol v2 request rejects unknown fields and variants', () => {
  const request = JSON.parse(fixture('valid-rectangle.json')) as Record<string, unknown>;
  request.extra = true;
  expectError(() => parseEngineRequestV2(request), 'invalid-request');
  const wrong = JSON.parse(fixture('valid-rectangle.json')) as {
    command: { type: string };
  };
  wrong.command.type = 'validate-document';
  expectError(() => parseEngineRequestV2(wrong), 'unsupported-command');
});

test('successful response validates mesh and solid diagnostics', () => {
  const response = parseEngineResponseV2(validResponse());
  assert.ok(response.ok);
  assert.equal(response.result.mesh.diagnostics.vertexCount, 3);
  assert.equal(response.result.solid.eulerCharacteristic, 2);
  assert.deepEqual(parseEngineResponseV2Json(JSON.stringify(response)), response);
});

test('every geometry error code parses in a protocol v2 envelope', () => {
  for (const code of GEOMETRY_ERROR_CODES_V2) {
    const response = parseEngineResponseV2({
      protocolVersion: 2,
      requestId: `error-${code}`,
      ok: false,
      error: { code, message: code },
    });
    assert.ok(!response.ok);
    assert.equal(response.error.code, code);
  }
});

test('applicable v1 document errors parse in protocol v2', () => {
  const code: ContractErrorCode = 'missing-reference';
  const response = parseEngineResponseV2({
    protocolVersion: 2,
    requestId: 'v1-error',
    ok: false,
    error: { code, message: 'Missing sketch.' },
  });
  assert.ok(!response.ok);
  assert.equal(response.error.code, code);
});

test('protocol v1 response parsing stays strict to v1 error codes', () => {
  expectError(
    () =>
      parseEngineResponse({
        protocolVersion: 1,
        requestId: 'strict-v1',
        ok: false,
        error: { code: 'open-profile', message: 'Not a v1 error.' },
      }),
    'invalid-request',
  );
});

test('non-finite, mismatched, and malformed mesh arrays are rejected', () => {
  const nonFinite = validResponse() as {
    result: { mesh: { positions: number[] } };
  };
  nonFinite.result.mesh.positions[0] = Number.NaN;
  expectError(() => parseEngineResponseV2(nonFinite), 'invalid-number');

  const mismatched = validResponse() as {
    result: { mesh: { normals: number[] } };
  };
  mismatched.result.mesh.normals.pop();
  expectError(() => parseEngineResponseV2(mismatched), 'mesh-invalid');

  const invalidIndices = validResponse() as {
    result: { mesh: { indices: number[] } };
  };
  invalidIndices.result.mesh.indices = [0, 1, 99];
  expectError(() => parseEngineResponseV2(invalidIndices), 'mesh-invalid');
});

test('inconsistent diagnostic counts and topology are rejected', () => {
  const mesh = validResponse() as {
    result: { mesh: { diagnostics: { triangleCount: number } } };
  };
  mesh.result.mesh.diagnostics.triangleCount = 2;
  expectError(() => parseEngineResponseV2(mesh), 'mesh-invalid');

  const topology = validResponse() as {
    result: { solid: { faceCount: number } };
  };
  topology.result.solid.faceCount = 6;
  expectError(() => parseEngineResponseV2(topology), 'topology-invalid');
});

test('unknown v2 result and error variants are rejected', () => {
  const result = validResponse() as { result: { type: string } };
  result.result.type = 'mesh-ready';
  expectError(() => parseEngineResponseV2(result), 'invalid-request');
  expectError(
    () =>
      parseEngineResponseV2({
        protocolVersion: 2,
        requestId: 'unknown-error',
        ok: false,
        error: { code: 'mystery', message: 'Unknown.' },
      }),
    'invalid-request',
  );
});

test('malformed v2 JSON is rejected', () => {
  expectError(() => parseEngineRequestV2Json('{invalid'), 'invalid-json');
  expectError(() => parseEngineResponseV2Json('{invalid'), 'invalid-json');
});

console.log(`engine-protocol-v2: ${passed} tests passed`);
