import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type {
  CadDocumentV3,
  DocumentEvaluatedResultV7,
  EngineRequestV7,
  SolverDiagnosticsV3,
} from '../src/engine/cad-contract';
import {
  CadContractError,
  correlateDocumentResultV7,
  parseEngineRequestV7,
  parseEngineResponseV7,
} from '../src/engine/cad-contract-validation';
import { GeneratedWasmEngineError, WasmEngineClient } from '../src/engine/engine-client';
import { compareProtocolIds } from '../src/engine/protocol-id-order';

let passed = 0;
async function test(name: string, callback: () => void | Promise<void>): Promise<void> {
  await callback();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

const document: CadDocumentV3 = {
  documentVersion: 3,
  units: 'millimeter',
  sketches: [
    {
      id: 's1', name: 'Constrained source', plane: 'xy',
      entities: [
        { type: 'line', id: 'a', start: { x: 0, y: 0 }, end: { x: 2, y: 0 } },
        { type: 'line', id: 'b', start: { x: 2, y: 0 }, end: { x: 2, y: 2 } },
        { type: 'circle', id: 'c', center: { x: 4, y: 4 }, radius: 2 },
        { type: 'arc', id: 'd', center: { x: 7, y: 4 }, radius: 1, startAngle: 0, endAngle: Math.PI / 2 },
      ],
      constraints: [
        { type: 'perpendicular', id: 'p', firstLineId: 'a', secondLineId: 'b' },
        { type: 'angle', id: 'q', firstLineId: 'a', secondLineId: 'b', value: Math.PI / 2 },
        {
          type: 'distance', id: 'r',
          first: { entityId: 'a', point: 'start' },
          second: { entityId: 'a', point: 'end' },
          value: 2,
        },
        {
          type: 'fixed-point', id: 's',
          point: { entityId: 'a', point: 'start' },
          position: { x: 0, y: 0 },
        },
        {
          type: 'distance', id: 't',
          first: { entityId: 'a', point: 'start' },
          second: { entityId: 'c', point: 'center' },
          value: Math.sqrt(32),
        },
        {
          type: 'distance', id: 'u',
          first: { entityId: 'a', point: 'start' },
          second: { entityId: 'd', point: 'center' },
          value: Math.sqrt(65),
        },
      ],
    },
    {
      id: 's2', name: 'Unconstrained source', plane: 'xy',
      entities: [{ type: 'line', id: 'e', start: { x: 10, y: 0 }, end: { x: 12, y: 0 } }],
      constraints: [],
    },
  ],
  features: [
    { type: 'extrude', id: 'seed', name: 'Seed', sketchId: 's1', distance: 2, operation: 'new-body' },
    { type: 'extrude', id: 'join', name: 'Join', sketchId: 's2', distance: 2, operation: 'join', targetBodyId: 'seed' },
    { type: 'extrude', id: 'second', name: 'Second', sketchId: 's2', distance: 1, operation: 'new-body' },
  ],
};

function solverFor(source: CadDocumentV3['sketches'][number]): SolverDiagnosticsV3 {
  const equationCount = source.constraints.reduce(
    (count, constraint) => count + (constraint.type === 'fixed-point' ? 2 : 1),
    0,
  );
  const pointGroupCount = 5;
  const activeVariableCount = pointGroupCount * 2;
  return {
    iterations: 0,
    pointGroupCount,
    activeVariableCount,
    equationCount,
    numericalRank: equationCount,
    remainingDegreesOfFreedom: activeVariableCount - equationCount,
    maximumResidual: 0,
    perConstraintResiduals: [...source.constraints]
      .sort((left, right) => compareProtocolIds(left.id, right.id))
      .map((constraint) => ({ constraintId: constraint.id, residual: 0 })),
    classification: 'under-constrained',
  };
}

function bodyResult(
  bodyId: string,
  appliedFeatureIds: string[],
  sourceSketchIds: string[],
): DocumentEvaluatedResultV7['bodies'][number] {
  const lastFeatureId = appliedFeatureIds[appliedFeatureIds.length - 1];
  return {
    bodyId,
    seedFeatureId: bodyId,
    lastFeatureId,
    appliedFeatureIds,
    sourceSketchIds,
    profile: {
      area: 12,
      outerPerimeter: 14,
      innerPerimeter: 0,
      totalPerimeter: 14,
      boundingBox: { min: [0, 0], max: [4, 3] },
      loopCount: 1,
      holeCount: 0,
      analyticEdgeCount: 4,
      lineEdgeCount: 4,
      arcEdgeCount: 0,
      fullCircleCount: 0,
    },
    solid: {
      volume: 24,
      surfaceArea: 52,
      boundingBox: { min: [0, 0, 0], max: [4, 3, 2] },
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
      sourceFeatureId: lastFeatureId,
      positions: [0, 0, 0, 4, 0, 0, 4, 3, 0],
      normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
      indices: [0, 1, 2],
      diagnostics: { vertexCount: 3, triangleCount: 1, boundaryEdgeCount: 0, manifold: true },
    },
  };
}

function result(sourceDocument = document): DocumentEvaluatedResultV7 {
  return {
    type: 'document-evaluated',
    solvedSketches: sourceDocument.sketches.map((source) => ({
      sketchId: source.id,
      solvedSketch: structuredClone(source),
      ...(source.constraints.length === 0 ? {} : { solver: solverFor(source) }),
    })),
    featureResults: [
      { featureId: 'seed', operation: 'new-body', bodyId: 'seed', effect: 'created', historyPosition: 0 },
      { featureId: 'join', operation: 'join', bodyId: 'seed', effect: 'modified', historyPosition: 1 },
      { featureId: 'second', operation: 'new-body', bodyId: 'second', effect: 'created', historyPosition: 2 },
    ],
    bodies: [
      bodyResult('seed', ['seed', 'join'], ['s1', 's2']),
      bodyResult('second', ['second'], ['s2']),
    ],
  };
}

function clientReturning(
  mutate: (value: DocumentEvaluatedResultV7) => void,
  responseRequestId?: string,
): { client: WasmEngineClient; requests: EngineRequestV7[] } {
  const requests: EngineRequestV7[] = [];
  return {
    requests,
    client: new WasmEngineClient({
      moduleLoader: async () => ({
        default: async () => undefined,
        processEngineRequest: (input: string) => {
          const parsed = parseEngineRequestV7(JSON.parse(input) as unknown);
          requests.push(parsed);
          const returned = result(parsed.command.document);
          mutate(returned);
          return JSON.stringify({
            protocolVersion: 7,
            requestId: responseRequestId ?? parsed.requestId,
            ok: true,
            result: returned,
          });
        },
      }),
    }),
  };
}

async function rejectsResult(
  name: string,
  mutate: (value: DocumentEvaluatedResultV7) => void,
  responseRequestId?: string,
  source = document,
): Promise<void> {
  await test(name, async () => {
    const { client, requests } = clientReturning(mutate, responseRequestId);
    await assert.rejects(
      client.evaluateDocumentV7(source, 'malformed-v7'),
      (error: unknown) => (
        error instanceof GeneratedWasmEngineError
        && error.code === 'engine-api-failed'
      ) || error instanceof CadContractError,
    );
    assert.equal(requests.length, 1);
  });
}

await test('strict request and response shapes remain valid', () => {
  const request = parseEngineRequestV7({
    protocolVersion: 7,
    requestId: 'v7',
    command: { type: 'evaluate-document', document },
  });
  assert.equal(request.command.document.documentVersion, 3);
  assert.throws(
    () => parseEngineRequestV7({ ...request, extra: true }),
    (error: unknown) => error instanceof CadContractError && error.path === '$.extra',
  );
  const response = parseEngineResponseV7({ protocolVersion: 7, requestId: 'v7', ok: true, result: result() });
  assert.equal(response.ok, true);
  if (response.ok) assert.equal(response.result.solvedSketches[0].solvedSketch.constraints[0].type, 'perpendicular');
});

await test('request-aware correlation rejects the formerly accepted empty solved-sketch result', () => {
  const source: CadDocumentV3 = {
    documentVersion: 3,
    units: 'millimeter',
    sketches: [structuredClone(document.sketches[0])],
    features: [],
  };
  const incomplete: DocumentEvaluatedResultV7 = {
    type: 'document-evaluated',
    solvedSketches: [],
    featureResults: [],
    bodies: [],
  };
  const parsed = parseEngineResponseV7({ protocolVersion: 7, requestId: 'atomic', ok: true, result: incomplete });
  assert.ok(parsed.ok);
  assert.throws(
    () => correlateDocumentResultV7(source, parsed.result),
    (error: unknown) => error instanceof CadContractError
      && error.path === '$.result.solvedSketches',
  );
});

await test('generated client accepts coherent movement of every referenced point group', async () => {
  const { client, requests } = clientReturning((value) => {
    const first = value.solvedSketches[0].solvedSketch.entities[0];
    if (first.type === 'line') first.end = { x: 2.25, y: 0.25 };
    const second = value.solvedSketches[0].solvedSketch.entities[1];
    if (second.type === 'line') {
      second.start = { x: 2.25, y: 0.25 };
      second.end = { x: 2.25, y: 2.25 };
    }
    const circle = value.solvedSketches[0].solvedSketch.entities[2];
    if (circle.type === 'circle') circle.center = { x: 4.25, y: 4.25 };
    const arc = value.solvedSketches[0].solvedSketch.entities[3];
    if (arc.type === 'arc') arc.center = { x: 7.25, y: 4.25 };
  });
  const evaluated = await client.evaluateDocumentV7(document, 'client-v7');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].requestId, 'client-v7');
  assert.equal(evaluated.solvedSketches[0].solver?.classification, 'under-constrained');
  const solved = evaluated.solvedSketches[0].solvedSketch.entities;
  assert.equal(solved[0].type, 'line');
  assert.equal(solved[1].type, 'line');
  if (solved[0].type === 'line' && solved[1].type === 'line') {
    assert.deepEqual(solved[0].end, solved[1].start);
  }
});

await rejectsResult('generated client rejects changing only one shared endpoint member', (value) => {
  const first = value.solvedSketches[0].solvedSketch.entities[0];
  if (first.type === 'line') first.end = { x: 2.25, y: 0.25 };
});
await rejectsResult('generated client rejects splitting one exact source point group', (value) => {
  const first = value.solvedSketches[0].solvedSketch.entities[0];
  const second = value.solvedSketches[0].solvedSketch.entities[1];
  if (first.type === 'line') first.end = { x: 2.25, y: 0.25 };
  if (second.type === 'line') second.start = { x: 2.5, y: 0.5 };
});
await rejectsResult('generated client rejects a fixed-point result away from its exact target', (value) => {
  const first = value.solvedSketches[0].solvedSketch.entities[0];
  if (first.type === 'line') first.start = { x: 0.25, y: 0 };
});
const conflictingFixed = structuredClone(document);
conflictingFixed.sketches[0].constraints.push({
  type: 'fixed-point', id: 'conflicting-fixed',
  point: { entityId: 'a', point: 'start' },
  position: { x: 1, y: 0 },
});
await rejectsResult('generated client rejects conflicting fixed targets as a success', () => undefined, undefined, conflictingFixed);
await rejectsResult('generated client rejects coordinate changes in an unconstrained sketch', (value) => {
  const line = value.solvedSketches[1].solvedSketch.entities[0];
  if (line.type === 'line') line.start = { x: 10.25, y: 0 };
});

const partiallyConstrained = structuredClone(document);
partiallyConstrained.sketches[0].constraints = partiallyConstrained.sketches[0].constraints.filter(
  (constraint) => constraint.id === 's' || constraint.id === 'r',
);
await rejectsResult('generated client rejects an unreferenced line point-group change', (value) => {
  const line = value.solvedSketches[0].solvedSketch.entities[1];
  if (line.type === 'line') line.end = { x: 2.25, y: 2.25 };
}, undefined, partiallyConstrained);
await rejectsResult('generated client rejects an unreferenced circle-center change', (value) => {
  const circle = value.solvedSketches[0].solvedSketch.entities[2];
  if (circle.type === 'circle') circle.center = { x: 4.25, y: 4.25 };
}, undefined, partiallyConstrained);
await rejectsResult('generated client rejects an unreferenced arc-center change', (value) => {
  const arc = value.solvedSketches[0].solvedSketch.entities[3];
  if (arc.type === 'arc') arc.center = { x: 7.25, y: 4.25 };
}, undefined, partiallyConstrained);

await test('request correlation retains exact fixed target bits', () => {
  const source = structuredClone(document);
  const fixed = source.sketches[0].constraints.find((constraint) => constraint.id === 's');
  assert.equal(fixed?.type, 'fixed-point');
  if (fixed?.type === 'fixed-point') fixed.position = { x: 0.1234567890123456, y: -0.25 };
  const returned = result(source);
  const first = returned.solvedSketches[0].solvedSketch.entities[0];
  assert.equal(first.type, 'line');
  if (first.type === 'line') first.start = { x: 0.1234567890123456, y: -0.25 };
  assert.equal(correlateDocumentResultV7(source, returned), returned);
});

await test('request correlation treats JSON-equivalent negative zero as unchanged', () => {
  const source = structuredClone(document);
  const first = source.sketches[0].entities[0];
  const fixed = source.sketches[0].constraints.find((constraint) => constraint.id === 's');
  assert.equal(first.type, 'line');
  assert.equal(fixed?.type, 'fixed-point');
  if (first.type === 'line') first.start = { x: -0, y: -0 };
  if (fixed?.type === 'fixed-point') fixed.position = { x: -0, y: -0 };
  const returned = result(source);
  const returnedFirst = returned.solvedSketches[0].solvedSketch.entities[0];
  assert.equal(returnedFirst.type, 'line');
  if (returnedFirst.type === 'line') returnedFirst.start = { x: 0, y: 0 };
  assert.equal(correlateDocumentResultV7(source, returned), returned);
});

await rejectsResult('generated client rejects zero solved sketches', (value) => { value.solvedSketches = []; });
await rejectsResult('generated client rejects one missing solved sketch', (value) => { value.solvedSketches.pop(); });
await rejectsResult('generated client rejects an extra solved sketch', (value) => {
  const extra = structuredClone(value.solvedSketches[1]);
  extra.sketchId = 'extra';
  extra.solvedSketch.id = 'extra';
  value.solvedSketches.push(extra);
});
await rejectsResult('generated client rejects reordered solved sketches', (value) => { value.solvedSketches.reverse(); });
await rejectsResult('generated client rejects a duplicated solved sketch', (value) => { value.solvedSketches[1] = structuredClone(value.solvedSketches[0]); });
await rejectsResult('generated client rejects a changed sketch ID', (value) => {
  value.solvedSketches[0].sketchId = 'changed';
  value.solvedSketches[0].solvedSketch.id = 'changed';
});
await rejectsResult('generated client rejects a changed sketch name', (value) => { value.solvedSketches[0].solvedSketch.name = 'Changed'; });
await rejectsResult('generated client rejects a missing entity', (value) => { value.solvedSketches[0].solvedSketch.entities.splice(2, 1); });
await rejectsResult('generated client rejects a changed entity ID', (value) => { value.solvedSketches[0].solvedSketch.entities[2].id = 'changed'; });
await rejectsResult('generated client rejects changed entity order', (value) => { value.solvedSketches[0].solvedSketch.entities.reverse(); });
await rejectsResult('generated client rejects a changed line type', (value) => {
  value.solvedSketches[0].solvedSketch.entities[0] = { type: 'circle', id: 'a', center: { x: 0, y: 0 }, radius: 1 };
});
await rejectsResult('generated client rejects a changed relation type', (value) => {
  value.solvedSketches[0].solvedSketch.constraints[0] = { type: 'parallel', id: 'p', firstLineId: 'a', secondLineId: 'b' };
});
await rejectsResult('generated client rejects a changed relation ID', (value) => { value.solvedSketches[0].solvedSketch.constraints[0].id = 'changed'; });
await rejectsResult('generated client rejects changed constraint order', (value) => { value.solvedSketches[0].solvedSketch.constraints.reverse(); });
await rejectsResult('generated client rejects a changed relation reference', (value) => {
  const constraint = value.solvedSketches[0].solvedSketch.constraints[0];
  if (constraint.type === 'perpendicular') constraint.secondLineId = 'a';
});
await rejectsResult('generated client rejects a changed angle target', (value) => {
  const constraint = value.solvedSketches[0].solvedSketch.constraints[1];
  if (constraint.type === 'angle') constraint.value = Math.PI / 3;
});
await rejectsResult('generated client rejects a changed distance target', (value) => {
  const constraint = value.solvedSketches[0].solvedSketch.constraints[2];
  if (constraint.type === 'distance') constraint.value = 3;
});
await rejectsResult('generated client rejects a changed circle radius', (value) => {
  const entity = value.solvedSketches[0].solvedSketch.entities[2];
  if (entity.type === 'circle') entity.radius = 3;
});
await rejectsResult('generated client rejects changed arc angles', (value) => {
  const entity = value.solvedSketches[0].solvedSketch.entities[3];
  if (entity.type === 'arc') entity.endAngle = Math.PI;
});
await rejectsResult('generated client rejects missing solver diagnostics', (value) => { delete value.solvedSketches[0].solver; });
await rejectsResult('generated client rejects unexpected solver diagnostics', (value) => { value.solvedSketches[1].solver = solverFor(document.sketches[0]); });
await rejectsResult('generated client rejects a missing feature result', (value) => { value.featureResults.pop(); });
await rejectsResult('generated client rejects reordered feature results', (value) => { value.featureResults.reverse(); });
await rejectsResult('generated client rejects a mismatched feature operation', (value) => { value.featureResults[1].operation = 'cut'; });
await rejectsResult('generated client rejects a mismatched feature effect', (value) => { value.featureResults[1].effect = 'created'; });
await rejectsResult('generated client rejects a mismatched feature body ID', (value) => { value.featureResults[1].bodyId = 'second'; });
await rejectsResult('generated client rejects a mismatched history position', (value) => { value.featureResults[1].historyPosition = 2; });
await rejectsResult('generated client rejects a missing final body', (value) => { value.bodies.pop(); });
await rejectsResult('generated client rejects an extra final body', (value) => {
  const extra = structuredClone(value.bodies[1]);
  extra.bodyId = 'extra';
  extra.seedFeatureId = 'extra';
  value.bodies.push(extra);
});
await rejectsResult('generated client rejects reordered final bodies', (value) => { value.bodies.reverse(); });
await rejectsResult('generated client rejects mismatched body lineage', (value) => { value.bodies[0].sourceSketchIds.reverse(); });
await rejectsResult('generated client rejects changed response request ID', () => undefined, 'wrong-request');

await test('protocol v7 parses the shared UTF-8 bytewise residual order and rejects another order', () => {
  const fixture = JSON.parse(readFileSync(
    new URL('../../fixtures/cad-engine/protocol-id-order.json', import.meta.url),
    'utf8',
  )) as { ids: string[]; expected: string[] };
  const source: CadDocumentV3 = {
    documentVersion: 3,
    units: 'millimeter',
    sketches: [{
      id: 'ordered-v7',
      name: 'Ordered diagnostics',
      plane: 'xy',
      entities: [{ type: 'line', id: 'line', start: { x: 0, y: 0 }, end: { x: 1, y: 0 } }],
      constraints: fixture.ids.map((id) => ({ type: 'horizontal' as const, id, lineId: 'line' })),
    }],
    features: [],
  };
  const returned: DocumentEvaluatedResultV7 = {
    type: 'document-evaluated',
    solvedSketches: [{
      sketchId: 'ordered-v7',
      solvedSketch: structuredClone(source.sketches[0]),
      solver: {
        iterations: 0,
        pointGroupCount: 2,
        activeVariableCount: 4,
        equationCount: 10,
        numericalRank: 1,
        remainingDegreesOfFreedom: 3,
        maximumResidual: 0,
        perConstraintResiduals: fixture.expected
          .map((constraintId) => ({ constraintId, residual: 0 })),
        classification: 'redundant-compatible',
      },
    }],
    featureResults: [],
    bodies: [],
  };
  const accepted = parseEngineResponseV7({
    protocolVersion: 7,
    requestId: 'ordered-v7',
    ok: true,
    result: returned,
  });
  assert.equal(accepted.ok, true);
  assert.equal(correlateDocumentResultV7(source, returned), returned);

  const incorrect = structuredClone(returned);
  const residuals = incorrect.solvedSketches[0].solver?.perConstraintResiduals;
  assert.notEqual(residuals, undefined);
  if (residuals !== undefined) [residuals[0], residuals[1]] = [residuals[1], residuals[0]];
  assert.throws(() => parseEngineResponseV7({
    protocolVersion: 7,
    requestId: 'ordered-v7',
    ok: true,
    result: incorrect,
  }), CadContractError);
});

console.log(`engine-protocol-v7: ${passed} tests passed`);
