import assert from 'node:assert/strict';
import type {
  CadDocumentV2,
  DocumentEvaluatedResultV6,
  EngineRequestV6,
} from '../src/engine/cad-contract';
import {
  CadContractError,
  parseEngineRequestV6,
  parseEngineResponseV6,
  validateCadDocumentV2,
} from '../src/engine/cad-contract-validation';
import { WasmEngineClient } from '../src/engine/engine-client';

let passed = 0;
async function test(name: string, callback: () => void | Promise<void>): Promise<void> {
  await callback();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

const rectangle = (id: string, x0: number, x1: number) => ({
  id,
  name: id,
  plane: 'xy' as const,
  entities: [
    { type: 'line' as const, id: `${id}-1`, start: { x: x0, y: 0 }, end: { x: x1, y: 0 } },
    { type: 'line' as const, id: `${id}-2`, start: { x: x1, y: 0 }, end: { x: x1, y: 3 } },
    { type: 'line' as const, id: `${id}-3`, start: { x: x1, y: 3 }, end: { x: x0, y: 3 } },
    { type: 'line' as const, id: `${id}-4`, start: { x: x0, y: 3 }, end: { x: x0, y: 0 } },
  ],
  constraints: [],
});

const document: CadDocumentV2 = {
  documentVersion: 2,
  units: 'millimeter',
  sketches: [rectangle('seed-sketch', 0, 4), rectangle('join-sketch', 3, 6)],
  features: [
    { type: 'extrude', id: 'seed', name: 'Seed', sketchId: 'seed-sketch', distance: 2, operation: 'new-body' },
    { type: 'extrude', id: 'join', name: 'Join', sketchId: 'join-sketch', distance: 2, operation: 'join', targetBodyId: 'seed' },
  ],
};

function result(): DocumentEvaluatedResultV6 {
  return {
    type: 'document-evaluated',
    solvedSketches: document.sketches.map((sketch) => ({ sketchId: sketch.id, solvedSketch: structuredClone(sketch) })),
    featureResults: [
      { featureId: 'seed', operation: 'new-body', bodyId: 'seed', effect: 'created', historyPosition: 0 },
      { featureId: 'join', operation: 'join', bodyId: 'seed', effect: 'modified', historyPosition: 1 },
    ],
    bodies: [{
      bodyId: 'seed',
      seedFeatureId: 'seed',
      lastFeatureId: 'join',
      appliedFeatureIds: ['seed', 'join'],
      sourceSketchIds: ['seed-sketch', 'join-sketch'],
      profile: {
        area: 18,
        outerPerimeter: 18,
        innerPerimeter: 0,
        totalPerimeter: 18,
        boundingBox: { min: [0, 0], max: [6, 3] },
        loopCount: 1,
        holeCount: 0,
        analyticEdgeCount: 4,
        lineEdgeCount: 4,
        arcEdgeCount: 0,
        fullCircleCount: 0,
      },
      solid: {
        volume: 36,
        surfaceArea: 72,
        boundingBox: { min: [0, 0, 0], max: [6, 3, 2] },
        capFaceCount: 2,
        sideFaceCount: 4,
        faceCount: 6,
        boundaryEulerCharacteristic: 2,
        closed: true,
        manifold: true,
      },
      tessellation: {
        chordalToleranceMm: 0.01,
        maximumAngularStepRadians: Math.PI / 18,
        tessellatedVertexCount: 3,
        triangleCount: 1,
      },
      mesh: {
        units: 'millimeter',
        sourceFeatureId: 'join',
        positions: [0, 0, 0, 6, 0, 0, 6, 3, 0],
        normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
        indices: [0, 1, 2],
        diagnostics: { vertexCount: 3, triangleCount: 1, boundaryEdgeCount: 0, manifold: true },
      },
    }],
  };
}

await test('document v2 validates ordered target lineage', () => {
  assert.equal(validateCadDocumentV2(document).features[1].targetBodyId, 'seed');
  const invalid = structuredClone(document);
  invalid.features.reverse();
  assert.throws(
    () => validateCadDocumentV2(invalid),
    (error: unknown) => error instanceof CadContractError && error.code === 'invalid-feature-order',
  );
});

await test('protocol v6 request and response are strict and preserve lineage', () => {
  const request = parseEngineRequestV6({
    protocolVersion: 6,
    requestId: 'v6',
    command: { type: 'evaluate-document', document },
  });
  assert.equal(request.command.document.documentVersion, 2);
  const response = parseEngineResponseV6({ protocolVersion: 6, requestId: 'v6', ok: true, result: result() });
  assert.equal(response.ok, true);
  if (response.ok) assert.deepEqual(response.result.bodies[0].appliedFeatureIds, ['seed', 'join']);
  assert.throws(
    () => parseEngineRequestV6({ ...request, unexpected: true }),
    (error: unknown) => error instanceof CadContractError && error.path === '$.unexpected',
  );
});

await test('protocol v6 rejects inconsistent atomic lineage', () => {
  const invalid = result();
  invalid.bodies[0].lastFeatureId = 'seed';
  assert.throws(
    () => parseEngineResponseV6({ protocolVersion: 6, requestId: 'bad', ok: true, result: invalid }),
    (error: unknown) => error instanceof CadContractError && error.path === '$.result.bodies[0]',
  );
});

await test('protocol v6 transports precise Boolean failures', () => {
  const response = parseEngineResponseV6({
    protocolVersion: 6,
    requestId: 'failure',
    ok: false,
    error: {
      code: 'boolean-no-overlap',
      message: 'Cut profile does not overlap the target body.',
      path: '$.command.document.features[1]',
      referenceId: 'join',
    },
  });
  assert.equal(response.ok, false);
  if (!response.ok) assert.equal(response.error.code, 'boolean-no-overlap');
});

await test('generated client emits exactly one correlated protocol v6 request', async () => {
  const requests: EngineRequestV6[] = [];
  const client = new WasmEngineClient({
    moduleLoader: async () => ({
      default: async () => undefined,
      processEngineRequest: (input: string) => {
        const request = parseEngineRequestV6(JSON.parse(input) as unknown);
        requests.push(request);
        return JSON.stringify({ protocolVersion: 6, requestId: request.requestId, ok: true, result: result() });
      },
    }),
  });
  const evaluated = await client.evaluateDocumentV6(document, 'v6-client');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].requestId, 'v6-client');
  assert.equal(evaluated.bodies[0].lastFeatureId, 'join');
});

console.log(`engine-protocol-v6: ${passed} tests passed`);
