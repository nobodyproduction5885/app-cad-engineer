import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import type { DocumentEvaluatedResultV10 } from '../src/engine/cad-contract';
import {
  correlateDocumentResultV10,
  parseEngineRequestV10,
  parseEngineResponseV10,
  validateCadDocumentV6,
} from '../src/engine/cad-contract-validation';
import { WasmEngineClient } from '../src/engine/engine-client';
import { compareProtocolIds } from '../src/engine/protocol-id-order';

const fixture = () =>
  JSON.parse(
    readFileSync(
      new URL('../../fixtures/cad-engine/v10/tangent-endpoint.json', import.meta.url),
      'utf8',
    ),
  );

const request = parseEngineRequestV10(fixture());
const sketch = request.command.document.sketches[0];
const result: DocumentEvaluatedResultV10 = {
  type: 'document-evaluated',
  solvedSketches: [
    {
      sketchId: sketch.id,
      solvedSketch: structuredClone(sketch),
      points: [
        { entityId: 'line', point: 'start', position: { x: 2, y: 0 } },
        { entityId: 'line', point: 'end', position: { x: 2, y: 3 } },
        { entityId: 'arc', point: 'center', position: { x: 0, y: 0 } },
        { entityId: 'arc', point: 'start', position: { x: 2, y: 0 } },
        { entityId: 'arc', point: 'end', position: { x: 0, y: 2 } },
      ],
      solver: {
        iterations: 0,
        pointHandleCount: 5,
        pointGroupCount: 4,
        scalarGroupCount: 1,
        topologyConstraintCount: 1,
        intrinsicEquationCount: 2,
        userEquationCount: 6,
        activeVariableCount: 9,
        equationCount: 8,
        numericalRank: 8,
        remainingDegreesOfFreedom: 1,
        maximumResidual: 0,
        classification: 'under-constrained',
        perConstraintResiduals: sketch.constraints
          .map((constraint) => ({ constraintId: constraint.id, residual: 0 }))
          .sort((left, right) => compareProtocolIds(left.constraintId, right.constraintId)),
      },
    },
  ],
  featureResults: [],
  bodies: [],
};

function response(value = result) {
  return {
    protocolVersion: 10,
    requestId: request.requestId,
    ok: true,
    result: value,
  };
}

test('strict document-v6 shared fixtures match TypeScript validation', () => {
  const directory = new URL('../../fixtures/cad-contract/v6/', import.meta.url);
  for (const name of readdirSync(directory).filter((entry) => entry.endsWith('.json'))) {
    const value = JSON.parse(readFileSync(new URL(name, directory), 'utf8'));
    if (name.startsWith('valid-')) {
      assert.doesNotThrow(() => validateCadDocumentV6(value), name);
    } else {
      assert.throws(() => validateCadDocumentV6(value), name);
    }
  }
});

test('protocol v10 parses and correlates explicit tangent endpoint authority', () => {
  const parsed = parseEngineResponseV10(response());
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.doesNotThrow(() =>
      correlateDocumentResultV10(request.command.document, parsed.result),
    );
  }
});

test('protocol v10 rejects detached, reordered, declaration, and tangent-residual drift', () => {
  const detached = structuredClone(result);
  detached.solvedSketches[0].points[3].position.x += 0.01;
  assert.throws(() => correlateDocumentResultV10(request.command.document, detached));

  const reordered = structuredClone(result);
  reordered.solvedSketches[0].points.reverse();
  assert.throws(() => correlateDocumentResultV10(request.command.document, reordered));

  const declaration = structuredClone(result);
  declaration.solvedSketches[0].solvedSketch.constraints.pop();
  assert.throws(() => correlateDocumentResultV10(request.command.document, declaration));

  const nonTangent = structuredClone(result);
  const contact = { x: Math.SQRT2, y: Math.SQRT2 };
  const solved = nonTangent.solvedSketches[0];
  const line = solved.solvedSketch.entities[0];
  const arc = solved.solvedSketch.entities[1];
  assert.equal(line.type, 'line');
  assert.equal(arc.type, 'arc');
  if (line.type !== 'line' || arc.type !== 'arc') throw new Error('fixture shape changed');
  line.start = contact;
  arc.startAngle = Math.PI / 4;
  solved.points[0].position = contact;
  solved.points[3].position = contact;
  assert.throws(() => correlateDocumentResultV10(request.command.document, nonTangent));
});

test('protocol v10 response fields and diagnostic counts fail closed', () => {
  const injected = structuredClone(response()) as unknown as {
    result: { solvedSketches: { points: Record<string, unknown>[] }[] };
  };
  injected.result.solvedSketches[0].points[0].injected = true;
  assert.throws(() => parseEngineResponseV10(injected));

  const count = structuredClone(response());
  count.result.solvedSketches[0].solver!.userEquationCount = 5;
  assert.throws(() => parseEngineResponseV10(count));
});

test('generated client rejects an alternate v10 result before returning it', async () => {
  const changed = structuredClone(result);
  changed.solvedSketches[0].points[3].position.y += 0.2;
  const client = new WasmEngineClient({
    moduleLoader: async () => ({
      default: async () => {},
      processEngineRequest: () => JSON.stringify(response(changed)),
    }),
  });
  await assert.rejects(() =>
    client.evaluateDocumentV10(request.command.document, request.requestId),
  );
});
