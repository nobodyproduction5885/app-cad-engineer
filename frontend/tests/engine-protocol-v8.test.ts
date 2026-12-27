import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type {
  CadDocumentV4,
  DocumentEvaluatedResultV8,
  EngineRequestV8,
  SketchConstraintV4,
  SolverDiagnosticsV8,
} from '../src/engine/cad-contract';
import {
  CadContractError,
  correlateDocumentResultV8,
  parseEngineRequestV8,
  parseEngineResponseV8,
} from '../src/engine/cad-contract-validation';
import { GeneratedWasmEngineError, WasmEngineClient } from '../src/engine/engine-client';
import { compareProtocolIds } from '../src/engine/protocol-id-order';

let passed = 0;
async function test(name: string, callback: () => void | Promise<void>): Promise<void> {
  await callback();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

const document: CadDocumentV4 = {
  documentVersion: 4,
  units: 'millimeter',
  sketches: [{
    id: 'radial',
    name: 'Radial authority',
    plane: 'xy',
    entities: [
      { type: 'circle', id: 'outer', center: { x: 0, y: 0 }, radius: 4.8 },
      { type: 'circle', id: 'inner', center: { x: 0.2, y: -0.1 }, radius: 1.9 },
      { type: 'arc', id: 'arc', center: { x: 5, y: 0 }, radius: 1.5, startAngle: 0.25, endAngle: 2.75 },
      { type: 'circle', id: 'unused', center: { x: 10, y: 1 }, radius: 7 },
    ],
    constraints: [
      {
        type: 'fixed-point',
        id: 'origin',
        point: { entityId: 'outer', point: 'center' },
        position: { x: 0, y: 0 },
      },
      {
        type: 'concentric',
        id: 'shared-center',
        firstCurveId: 'outer',
        secondCurveId: 'inner',
      },
      {
        type: 'radial-dimension',
        id: 'outer-radius',
        curveId: 'outer',
        mode: 'radius',
        value: 5,
      },
      {
        type: 'radial-dimension',
        id: 'inner-diameter',
        curveId: 'inner',
        mode: 'diameter',
        value: 4,
      },
      {
        type: 'equal-radius',
        id: 'radius-match',
        firstCurveId: 'inner',
        secondCurveId: 'arc',
      },
    ],
  }],
  features: [],
};

function solver(): SolverDiagnosticsV8 {
  const ids = document.sketches[0].constraints
    .map((constraint) => constraint.id)
    .sort(compareProtocolIds);
  return {
    iterations: 0,
    pointGroupCount: 4,
    scalarGroupCount: 4,
    activeVariableCount: 12,
    equationCount: 7,
    numericalRank: 7,
    remainingDegreesOfFreedom: 5,
    maximumResidual: 0,
    perConstraintResiduals: ids.map((constraintId) => ({ constraintId, residual: 0 })),
    classification: 'under-constrained',
  };
}

function result(): DocumentEvaluatedResultV8 {
  const solved = structuredClone(document.sketches[0]);
  const [outer, inner, arc] = solved.entities;
  assert.equal(outer.type, 'circle');
  assert.equal(inner.type, 'circle');
  assert.equal(arc.type, 'arc');
  if (outer.type === 'circle') outer.radius = 5;
  if (inner.type === 'circle') {
    inner.center = { x: 0, y: 0 };
    inner.radius = 2;
  }
  if (arc.type === 'arc') arc.radius = 2;
  return {
    type: 'document-evaluated',
    solvedSketches: [{ sketchId: 'radial', solvedSketch: solved, solver: solver() }],
    featureResults: [],
    bodies: [],
  };
}

function clientReturning(
  mutate: (value: DocumentEvaluatedResultV8) => void,
  responseRequestId?: string,
): { client: WasmEngineClient; requests: EngineRequestV8[] } {
  const requests: EngineRequestV8[] = [];
  return {
    requests,
    client: new WasmEngineClient({
      moduleLoader: async () => ({
        default: async () => undefined,
        processEngineRequest: (input: string) => {
          const parsed = parseEngineRequestV8(JSON.parse(input) as unknown);
          requests.push(parsed);
          const returned = result();
          mutate(returned);
          return JSON.stringify({
            protocolVersion: 8,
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
  mutate: (value: DocumentEvaluatedResultV8) => void,
  responseRequestId?: string,
): Promise<void> {
  await test(name, async () => {
    const { client, requests } = clientReturning(mutate, responseRequestId);
    await assert.rejects(
      client.evaluateDocumentV8(document, 'malformed-v8'),
      (error: unknown) => (
        error instanceof GeneratedWasmEngineError
        && error.code === 'engine-api-failed'
      ) || error instanceof CadContractError,
    );
    assert.equal(requests.length, 1);
  });
}

const idOrderFixture = JSON.parse(readFileSync(
  new URL('../../fixtures/cad-engine/protocol-id-order.json', import.meta.url),
  'utf8',
)) as { contract: string; ids: string[]; expected: string[] };

function equalRadius(id: string, firstCurveId: string, secondCurveId: string): SketchConstraintV4 {
  return { type: 'equal-radius', id, firstCurveId, secondCurveId };
}

function radialTarget(
  id: string,
  curveId: string,
  mode: 'radius' | 'diameter',
  value: number,
): SketchConstraintV4 {
  return { type: 'radial-dimension', id, curveId, mode, value };
}

function componentDocument(
  radii: number[],
  constraints: SketchConstraintV4[],
  centers = radii.map((_, index) => ({ x: index * 10, y: 0 })),
): CadDocumentV4 {
  return {
    documentVersion: 4,
    units: 'millimeter',
    sketches: [{
      id: 'components',
      name: 'Equal-radius component authority',
      plane: 'xy',
      entities: radii.map((radius, index) => ({
        type: 'circle' as const,
        id: `c${index}`,
        center: centers[index],
        radius,
      })),
      constraints,
    }],
    features: [],
  };
}

function componentResult(
  source: CadDocumentV4,
  returnedRadii: number[],
): DocumentEvaluatedResultV8 {
  const solvedSketch = structuredClone(source.sketches[0]);
  returnedRadii.forEach((radius, index) => {
    const entity = solvedSketch.entities[index];
    if (entity.type === 'circle' || entity.type === 'arc') entity.radius = radius;
  });
  const equationCount = solvedSketch.constraints.reduce((count, constraint) => (
    count + (constraint.type === 'concentric' || constraint.type === 'fixed-point' ? 2 : 1)
  ), 0);
  const activeVariableCount = solvedSketch.entities.length * 3;
  const numericalRank = Math.min(equationCount, activeVariableCount);
  const remainingDegreesOfFreedom = activeVariableCount - numericalRank;
  return {
    type: 'document-evaluated',
    solvedSketches: [{
      sketchId: solvedSketch.id,
      solvedSketch,
      solver: {
        iterations: 0,
        pointGroupCount: solvedSketch.entities.length,
        scalarGroupCount: solvedSketch.entities.length,
        activeVariableCount,
        equationCount,
        numericalRank,
        remainingDegreesOfFreedom,
        maximumResidual: 0,
        perConstraintResiduals: solvedSketch.constraints
          .map((constraint) => ({ constraintId: constraint.id, residual: 0 }))
          .sort((left, right) => compareProtocolIds(left.constraintId, right.constraintId)),
        classification: equationCount > numericalRank
          ? 'redundant-compatible'
          : remainingDegreesOfFreedom === 0
            ? 'fully-constrained'
            : 'under-constrained',
      },
    }],
    featureResults: [],
    bodies: [],
  };
}

async function evaluateInjected(
  source: CadDocumentV4,
  returned: DocumentEvaluatedResultV8,
): Promise<DocumentEvaluatedResultV8> {
  const client = new WasmEngineClient({
    moduleLoader: async () => ({
      default: async () => undefined,
      processEngineRequest: (input: string) => {
        const parsed = parseEngineRequestV8(JSON.parse(input) as unknown);
        return JSON.stringify({
          protocolVersion: 8,
          requestId: parsed.requestId,
          ok: true,
          result: returned,
        });
      },
    }),
  });
  return client.evaluateDocumentV8(source, 'component-authority');
}

async function rejectsInjected(
  source: CadDocumentV4,
  returnedRadii: number[],
): Promise<void> {
  await assert.rejects(
    evaluateInjected(source, componentResult(source, returnedRadii)),
    (error: unknown) => (
      error instanceof GeneratedWasmEngineError
      && error.code === 'engine-api-failed'
    ) || error instanceof CadContractError,
  );
}

await test('protocol v8 request and response shapes are strict', () => {
  const request = parseEngineRequestV8({
    protocolVersion: 8,
    requestId: 'v8',
    command: { type: 'evaluate-document', document },
  });
  assert.equal(request.command.document.documentVersion, 4);
  assert.throws(
    () => parseEngineRequestV8({ ...request, extra: true }),
    (error: unknown) => error instanceof CadContractError && error.path === '$.extra',
  );
  const response = parseEngineResponseV8({
    protocolVersion: 8,
    requestId: 'v8',
    ok: true,
    result: result(),
  });
  assert.equal(response.ok, true);
});

await test('request correlation accepts coherent mixed point and radius authority', async () => {
  const { client, requests } = clientReturning(() => undefined);
  const evaluated = await client.evaluateDocumentV8(document, 'client-v8');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].protocolVersion, 8);
  assert.equal(evaluated.solvedSketches[0].solver?.scalarGroupCount, 4);
  assert.equal(correlateDocumentResultV8(document, evaluated), evaluated);
});

await rejectsResult('client rejects a radius target mismatch', (value) => {
  const outer = value.solvedSketches[0].solvedSketch.entities[0];
  if (outer.type === 'circle') outer.radius = 4.9;
});
await rejectsResult('client rejects unequal equal-radius results', (value) => {
  const arc = value.solvedSketches[0].solvedSketch.entities[2];
  if (arc.type === 'arc') arc.radius = 2.25;
});
await rejectsResult('client rejects non-concentric solved centers', (value) => {
  const inner = value.solvedSketches[0].solvedSketch.entities[1];
  if (inner.type === 'circle') inner.center = { x: 0.1, y: 0 };
});
await rejectsResult('client rejects an unparticipating radius change', (value) => {
  const unused = value.solvedSketches[0].solvedSketch.entities[3];
  if (unused.type === 'circle') unused.radius = 8;
});
await rejectsResult('client rejects changed arc endpoint-angle authority', (value) => {
  const arc = value.solvedSketches[0].solvedSketch.entities[2];
  if (arc.type === 'arc') arc.endAngle = 3;
});
await rejectsResult('client rejects a changed scalar-group count', (value) => {
  const diagnostics = value.solvedSketches[0].solver;
  if (diagnostics !== undefined) {
    diagnostics.scalarGroupCount = 3;
    diagnostics.activeVariableCount = 11;
    diagnostics.remainingDegreesOfFreedom = 4;
  }
});
await rejectsResult('client rejects a changed radial declaration', (value) => {
  const constraint = value.solvedSketches[0].solvedSketch.constraints[2];
  if (constraint.type === 'radial-dimension') constraint.value = 6;
});
await rejectsResult('client rejects a changed response request ID', () => undefined, 'wrong-request');

await test('shared protocol IDs use locale-independent UTF-8 byte order', () => {
  assert.equal(idOrderFixture.contract, 'utf8-bytewise-lexicographic');
  assert.deepEqual([...idOrderFixture.ids].sort(compareProtocolIds), idOrderFixture.expected);
});

await test('client accepts native mixed-case and Unicode residual ordering', async () => {
  const source = componentDocument(
    [1, 3],
    idOrderFixture.ids.map((id) => equalRadius(id, 'c0', 'c1')),
  );
  const returned = componentResult(source, [2, 2]);
  const diagnostics = returned.solvedSketches[0].solver as SolverDiagnosticsV8;
  diagnostics.numericalRank = 1;
  diagnostics.remainingDegreesOfFreedom = 5;
  diagnostics.classification = 'redundant-compatible';
  const evaluated = await evaluateInjected(source, returned);
  assert.deepEqual(
    evaluated.solvedSketches[0].solver?.perConstraintResiduals
      .map((residual) => residual.constraintId),
    idOrderFixture.expected,
  );
});

await test('client still rejects genuinely incorrect residual ordering', async () => {
  const source = componentDocument(
    [1, 3],
    idOrderFixture.ids.map((id) => equalRadius(id, 'c0', 'c1')),
  );
  const returned = componentResult(source, [2, 2]);
  const residuals = (returned.solvedSketches[0].solver as SolverDiagnosticsV8)
    .perConstraintResiduals;
  [residuals[0], residuals[1]] = [residuals[1], residuals[0]];
  await assert.rejects(
    evaluateInjected(source, returned),
    (error: unknown) => error instanceof GeneratedWasmEngineError
      && error.code === 'engine-api-failed',
  );
});

await test('client rejects an arbitrary equal-but-wrong unanchored component', async () => {
  const source = componentDocument([1, 3], [equalRadius('equal', 'c0', 'c1')]);
  await rejectsInjected(source, [100, 100]);
});

await test('client accepts the native two-member incremental mean', async () => {
  const source = componentDocument([1, 3], [equalRadius('equal', 'c0', 'c1')]);
  const evaluated = await evaluateInjected(source, componentResult(source, [2, 2]));
  assert.equal(evaluated.solvedSketches[0].solvedSketch.entities[0].radius, 2);
});

await test('client accepts the exact three-member source-order incremental mean', async () => {
  const source = componentDocument([1, 3, 10], [
    equalRadius('first', 'c0', 'c1'),
    equalRadius('second', 'c1', 'c2'),
  ]);
  const mean = 4.666666666666666;
  await evaluateInjected(source, componentResult(source, [mean, mean, mean]));
});

await test('client accepts distinct means for disconnected components', async () => {
  const source = componentDocument([1, 3, 2, 6], [
    equalRadius('first', 'c0', 'c1'),
    equalRadius('second', 'c2', 'c3'),
  ]);
  await evaluateInjected(source, componentResult(source, [2, 2, 4, 4]));
});

await test('equal-radius declaration direction does not change component authority', async () => {
  const source = componentDocument([1, 3, 10], [
    equalRadius('first', 'c1', 'c0'),
    equalRadius('second', 'c2', 'c1'),
  ]);
  const mean = 4.666666666666666;
  await evaluateInjected(source, componentResult(source, [mean, mean, mean]));
});

await test('shuffled equal-radius declarations do not change component authority', async () => {
  const source = componentDocument([1, 3, 10], [
    equalRadius('second', 'c1', 'c2'),
    equalRadius('first', 'c0', 'c1'),
  ]);
  const mean = 4.666666666666666;
  await evaluateInjected(source, componentResult(source, [mean, mean, mean]));
});

await test('entity order changes the documented incremental mean result', async () => {
  const source = componentDocument([10, 3, 1], [
    equalRadius('first', 'c0', 'c1'),
    equalRadius('second', 'c1', 'c2'),
  ]);
  const reorderedMean = 4.666666666666667;
  assert.notEqual(reorderedMean, 4.666666666666666);
  await evaluateInjected(
    source,
    componentResult(source, [reorderedMean, reorderedMean, reorderedMean]),
  );
});

await test('client accepts an equal-radius chain with one exact radius anchor', async () => {
  const source = componentDocument([1, 3, 10], [
    equalRadius('first', 'c0', 'c1'),
    equalRadius('second', 'c1', 'c2'),
    radialTarget('anchor', 'c2', 'radius', 3),
  ]);
  await evaluateInjected(source, componentResult(source, [3, 3, 3]));
});

await test('client accepts compatible radius and diameter component anchors', async () => {
  const source = componentDocument([1, 3], [
    equalRadius('equal', 'c0', 'c1'),
    radialTarget('radius', 'c0', 'radius', 3),
    radialTarget('diameter', 'c1', 'diameter', 6),
  ]);
  await evaluateInjected(source, componentResult(source, [3, 3]));
});

await test('client rejects fake success for incompatible component anchors', async () => {
  const source = componentDocument([1, 3], [
    equalRadius('equal', 'c0', 'c1'),
    radialTarget('radius', 'c0', 'radius', 3),
    radialTarget('diameter', 'c1', 'diameter', 8),
  ]);
  await rejectsInjected(source, [3, 3]);
});

await test('client rejects one component member that differs from authority', async () => {
  const source = componentDocument([1, 3, 10], [
    equalRadius('first', 'c0', 'c1'),
    equalRadius('second', 'c1', 'c2'),
  ]);
  const mean = 4.666666666666666;
  await rejectsInjected(source, [mean, mean, 4.5]);
});

await test('client rejects an unparticipating radius mutation beside an equal component', async () => {
  const source = componentDocument([1, 3, 7], [equalRadius('equal', 'c0', 'c1')]);
  await rejectsInjected(source, [2, 2, 8]);
});

await test('concentric-only participation cannot authorize radius mutation', async () => {
  const centers = [{ x: 0, y: 0 }, { x: 0, y: 0 }];
  const source = componentDocument([1, 3], [{
    type: 'concentric',
    id: 'center-only',
    firstCurveId: 'c0',
    secondCurveId: 'c1',
  }], centers);
  await rejectsInjected(source, [100, 3]);
});

console.log(`engine-protocol-v8: ${passed} tests passed`);
