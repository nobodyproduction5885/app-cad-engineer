import assert from 'node:assert/strict';
import type {
  CadDocumentV1,
  DocumentEvaluatedResultV4,
  EngineRequestV4,
  IndexedMeshV1,
} from '../src/engine/cad-contract';
import {
  CadContractError,
  parseEngineRequestV4,
  parseEngineResponseV4,
} from '../src/engine/cad-contract-validation';
import { WasmEngineClient } from '../src/engine/engine-client';

let passed = 0;
async function test(name: string, callback: () => void | Promise<void>): Promise<void> {
  await callback();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

const document: CadDocumentV1 = {
  documentVersion: 1,
  units: 'millimeter',
  sketches: [{
    id: 'sketch-1',
    name: 'Sketch 1',
    plane: 'xy',
    entities: [
      { type: 'line', id: 'line-1', start: { x: 0, y: 0 }, end: { x: 1, y: 0 } },
      { type: 'line', id: 'line-2', start: { x: 1, y: 0 }, end: { x: 1, y: 1 } },
      { type: 'line', id: 'line-3', start: { x: 1, y: 1 }, end: { x: 0, y: 1 } },
      { type: 'line', id: 'line-4', start: { x: 0, y: 1 }, end: { x: 0, y: 0 } },
    ],
    constraints: [],
  }],
  features: [{
    type: 'extrude',
    id: 'extrude-1',
    name: 'Extrude 1',
    sketchId: 'sketch-1',
    distance: 2,
  }],
};

function mesh(): IndexedMeshV1 {
  return {
    units: 'millimeter',
    sourceFeatureId: 'extrude-1',
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
    indices: [0, 1, 2],
    diagnostics: { vertexCount: 3, triangleCount: 1, boundaryEdgeCount: 0, manifold: true },
  };
}

function result(): DocumentEvaluatedResultV4 {
  return {
    type: 'document-evaluated',
    solvedSketches: [{ sketchId: 'sketch-1', solvedSketch: structuredClone(document.sketches[0]) }],
    bodies: [{
      bodyId: 'extrude-1',
      featureId: 'extrude-1',
      sketchId: 'sketch-1',
      mesh: mesh(),
      solid: {
        topologyVertexCount: 8,
        topologyEdgeCount: 12,
        faceCount: 6,
        eulerCharacteristic: 2,
        closed: true,
        manifold: true,
        volume: 2,
        surfaceArea: 10,
        boundingBox: { min: [0, 0, 0], max: [1, 1, 2] },
      },
    }],
  };
}

await test('protocol v4 request is strict and preserves document order', () => {
  const request = parseEngineRequestV4({
    protocolVersion: 4,
    requestId: 'document-1',
    command: { type: 'evaluate-document', document },
  });
  assert.equal(request.command.document.sketches[0].id, 'sketch-1');
  assert.throws(
    () => parseEngineRequestV4({ ...request, extra: true }),
    (error: unknown) => error instanceof CadContractError && error.path === '$.extra',
  );
});

await test('document result validates correlated body and solved-source identity', () => {
  const response = parseEngineResponseV4({
    protocolVersion: 4,
    requestId: 'document-1',
    ok: true,
    result: result(),
  });
  assert.equal(response.ok, true);
  if (response.ok) {
    assert.equal(response.result.bodies[0].bodyId, 'extrude-1');
    assert.equal(response.result.bodies[0].solid.volume, 2);
  }
  const mismatched = result();
  mismatched.bodies[0].bodyId = 'other';
  assert.throws(
    () => parseEngineResponseV4({ protocolVersion: 4, requestId: 'x', ok: true, result: mismatched }),
    (error: unknown) => error instanceof CadContractError && error.path === '$.result.bodies[0].bodyId',
  );
});

await test('generated client emits exactly one protocol v4 document request', async () => {
  const requests: EngineRequestV4[] = [];
  const client = new WasmEngineClient({
    moduleLoader: async () => ({
      default: async () => undefined,
      processEngineRequest: (input: string) => {
        const request = parseEngineRequestV4(JSON.parse(input) as unknown);
        requests.push(request);
        return JSON.stringify({
          protocolVersion: 4,
          requestId: request.requestId,
          ok: true,
          result: result(),
        });
      },
    }),
  });
  const evaluated = await client.evaluateDocument(document, 'document-client-1');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].protocolVersion, 4);
  assert.equal(evaluated.bodies.length, 1);
});

console.log(`engine-protocol-v4: ${passed} tests passed`);
