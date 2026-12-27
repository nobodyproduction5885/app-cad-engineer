import assert from 'node:assert/strict';
import type {
  CadDocumentV1,
  DocumentEvaluatedResultV5,
  EngineRequestV5,
} from '../src/engine/cad-contract';
import {
  CadContractError,
  parseEngineRequestV5,
  parseEngineResponseV5,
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
    id: 'circle-sketch',
    name: 'Circle',
    plane: 'xy',
    entities: [{ type: 'circle', id: 'circle-1', center: { x: 8, y: 0 }, radius: 2 }],
    constraints: [],
  }],
  features: [{
    type: 'extrude',
    id: 'cylinder',
    name: 'Cylinder',
    sketchId: 'circle-sketch',
    distance: 3,
  }],
};

function result(): DocumentEvaluatedResultV5 {
  return {
    type: 'document-evaluated',
    solvedSketches: [{
      sketchId: 'circle-sketch',
      solvedSketch: structuredClone(document.sketches[0]),
    }],
    bodies: [{
      bodyId: 'cylinder',
      featureId: 'cylinder',
      sketchId: 'circle-sketch',
      profile: {
        area: 4 * Math.PI,
        outerPerimeter: 4 * Math.PI,
        innerPerimeter: 0,
        totalPerimeter: 4 * Math.PI,
        boundingBox: { min: [6, -2], max: [10, 2] },
        loopCount: 1,
        holeCount: 0,
        analyticEdgeCount: 1,
        lineEdgeCount: 0,
        arcEdgeCount: 0,
        fullCircleCount: 1,
      },
      solid: {
        volume: 12 * Math.PI,
        surfaceArea: 20 * Math.PI,
        boundingBox: { min: [6, -2, 0], max: [10, 2, 3] },
        capFaceCount: 2,
        sideFaceCount: 1,
        faceCount: 3,
        boundaryEulerCharacteristic: 2,
        closed: true,
        manifold: true,
      },
      tessellation: {
        chordalToleranceMm: 0.01,
        maximumAngularStepRadians: Math.PI / 18,
        tessellatedVertexCount: 36,
        triangleCount: 1,
      },
      mesh: {
        units: 'millimeter',
        sourceFeatureId: 'cylinder',
        positions: [6, 0, 0, 8, 0, 0, 8, 2, 0],
        normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
        indices: [0, 1, 2],
        diagnostics: {
          vertexCount: 3,
          triangleCount: 1,
          boundaryEdgeCount: 0,
          manifold: true,
        },
      },
    }],
  };
}

await test('protocol v5 request is independently strict', () => {
  const request = parseEngineRequestV5({
    protocolVersion: 5,
    requestId: 'v5',
    command: { type: 'evaluate-document', document },
  });
  assert.equal(request.protocolVersion, 5);
  assert.throws(
    () => parseEngineRequestV5({ ...request, extra: true }),
    (error: unknown) => error instanceof CadContractError && error.path === '$.extra',
  );
});

await test('protocol v5 validates analytic profile, tessellation, topology, and identity', () => {
  const response = parseEngineResponseV5({
    protocolVersion: 5,
    requestId: 'v5',
    ok: true,
    result: result(),
  });
  assert.equal(response.ok, true);
  if (response.ok) assert.equal(response.result.bodies[0].profile.fullCircleCount, 1);
  const invalid = result();
  invalid.bodies[0].profile.holeCount = 1;
  assert.throws(
    () => parseEngineResponseV5({
      protocolVersion: 5,
      requestId: 'bad',
      ok: true,
      result: invalid,
    }),
    (error: unknown) => error instanceof CadContractError
      && error.path === '$.result.bodies[0].profile',
  );
});

await test('protocol v5 accepts precise structured profile-region failures', () => {
  const response = parseEngineResponseV5({
    protocolVersion: 5,
    requestId: 'failure',
    ok: false,
    error: {
      code: 'intersecting-profile',
      message: 'Hole touches outer loop.',
      path: '$.command.document.sketches[0].entities',
      referenceId: 'circle-1',
    },
  });
  assert.equal(response.ok, false);
  if (!response.ok) assert.equal(response.error.referenceId, 'circle-1');
});

await test('generated client emits exactly one correlated protocol v5 request', async () => {
  const requests: EngineRequestV5[] = [];
  const client = new WasmEngineClient({
    moduleLoader: async () => ({
      default: async () => undefined,
      processEngineRequest: (input: string) => {
        const request = parseEngineRequestV5(JSON.parse(input) as unknown);
        requests.push(request);
        return JSON.stringify({
          protocolVersion: 5,
          requestId: request.requestId,
          ok: true,
          result: result(),
        });
      },
    }),
  });
  const evaluated = await client.evaluateDocumentV5(document, 'v5-client');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].requestId, 'v5-client');
  assert.equal(evaluated.bodies[0].solid.volume, 12 * Math.PI);
});

await test('protocol v5 rejects unknown successful-result fields', () => {
  const invalid = result() as unknown as Record<string, unknown>;
  assert.throws(
    () => parseEngineResponseV5({
      protocolVersion: 5,
      requestId: 'strict',
      ok: true,
      result: { ...invalid, unexpected: true },
    }),
    (error: unknown) => error instanceof CadContractError
      && error.path === '$.result.unexpected',
  );
});

await test('protocol v5 rejects tessellation and mesh count drift', () => {
  const invalid = result();
  invalid.bodies[0].tessellation.triangleCount = 2;
  assert.throws(
    () => parseEngineResponseV5({
      protocolVersion: 5,
      requestId: 'mesh',
      ok: true,
      result: invalid,
    }),
    (error: unknown) => error instanceof CadContractError
      && error.path === '$.result.bodies[0].tessellation',
  );
});

await test('protocol v5 rejects non-finite analytic metrics', () => {
  const invalid = result();
  invalid.bodies[0].profile.area = Number.POSITIVE_INFINITY;
  assert.throws(
    () => parseEngineResponseV5({
      protocolVersion: 5,
      requestId: 'finite',
      ok: true,
      result: invalid,
    }),
    (error: unknown) => error instanceof CadContractError
      && error.path === '$.result.bodies[0].profile.area',
  );
});

await test('protocol v5 validates annular boundary topology', () => {
  const annulus = result();
  const body = annulus.bodies[0];
  body.profile = {
    ...body.profile,
    area: 8 * Math.PI,
    outerPerimeter: 6 * Math.PI,
    innerPerimeter: 2 * Math.PI,
    totalPerimeter: 8 * Math.PI,
    boundingBox: { min: [5, -3], max: [11, 3] },
    loopCount: 2,
    holeCount: 1,
    analyticEdgeCount: 2,
    fullCircleCount: 2,
  };
  body.solid = {
    ...body.solid,
    volume: 16 * Math.PI,
    surfaceArea: 32 * Math.PI,
    boundingBox: { min: [5, -3, 0], max: [11, 3, 3] },
    sideFaceCount: 2,
    faceCount: 4,
    boundaryEulerCharacteristic: 0,
  };
  const parsed = parseEngineResponseV5({
    protocolVersion: 5,
    requestId: 'annulus',
    ok: true,
    result: annulus,
  });
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.result.bodies[0].solid.boundaryEulerCharacteristic, 0);
  }
});

await test('generated v5 client rejects mismatched request correlation', async () => {
  const client = new WasmEngineClient({
    moduleLoader: async () => ({
      default: async () => undefined,
      processEngineRequest: () => JSON.stringify({
        protocolVersion: 5,
        requestId: 'wrong',
        ok: true,
        result: result(),
      }),
    }),
  });
  await assert.rejects(
    () => client.evaluateDocumentV5(document, 'expected'),
    (error: unknown) => error instanceof Error && error.message.includes("does not match 'expected'"),
  );
});

console.log(`engine-protocol-v5: ${passed} tests passed`);
