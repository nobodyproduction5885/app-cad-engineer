import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { CadDocumentV1, EngineErrorCodeV3, SketchV1 } from '../src/engine/cad-contract';
import {
  CadContractError,
  parseEngineRequestV3,
  parseEngineRequestV3Json,
  parseEngineResponseV3,
  parseEngineResponseV3Json,
} from '../src/engine/cad-contract-validation';
import { WasmEngineClient } from '../src/engine/engine-client';

const fixtureUrl = new URL('../../fixtures/cad-engine/v3/valid-constrained-rectangle.json', import.meta.url);
const fixtureText = readFileSync(fileURLToPath(fixtureUrl), 'utf8');
const fixtureRequest = JSON.parse(fixtureText) as {
  command: { document: CadDocumentV1; sketchId: string };
};

function expectError(callback: () => unknown, code: EngineErrorCodeV3): CadContractError {
  try {
    callback();
  } catch (error: unknown) {
    assert.ok(error instanceof CadContractError);
    assert.equal(error.code, code);
    return error;
  }
  assert.fail(`Expected '${code}'.`);
}

function solvedResponse(requestId = 'solve-client'): unknown {
  const sketch = structuredClone(fixtureRequest.command.document.sketches[0]) as SketchV1;
  return {
    protocolVersion: 3,
    requestId,
    ok: true,
    result: {
      type: 'sketch-solved',
      sketchId: 'sketch-1',
      solvedSketch: sketch,
      solver: {
        iterations: 0,
        pointGroupCount: 4,
        activeVariableCount: 8,
        equationCount: 3,
        numericalRank: 3,
        remainingDegreesOfFreedom: 5,
        maximumResidual: 0,
        perConstraintResiduals: [
          { constraintId: 'constraint-1', residual: 0 },
          { constraintId: 'constraint-2', residual: 0 },
        ],
        classification: 'under-constrained',
      },
    },
  };
}

let passed = 0;
async function test(name: string, callback: () => void | Promise<void>): Promise<void> {
  await callback();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

await test('shared protocol v3 fixture parses strictly and deterministically', () => {
  const first = parseEngineRequestV3Json(fixtureText);
  const second = parseEngineRequestV3(JSON.parse(fixtureText));
  assert.deepEqual(first, second);
  assert.equal(first.protocolVersion, 3);
  assert.equal(first.command.type, 'solve-and-evaluate-extrude');
  assert.equal(first.command.sketchId, 'sketch-1');
});

await test('solve response preserves IDs order constraints and strict diagnostics', () => {
  const response = parseEngineResponseV3(solvedResponse());
  assert.ok(response.ok);
  assert.equal(response.result.type, 'sketch-solved');
  if (response.result.type !== 'sketch-solved') assert.fail('wrong result variant');
  assert.deepEqual(
    response.result.solvedSketch.entities.map((entity) => entity.id),
    ['line-1', 'line-2', 'line-3', 'line-4'],
  );
  assert.deepEqual(
    response.result.solvedSketch.constraints.map((constraint) => constraint.id),
    ['constraint-1', 'constraint-2'],
  );
  assert.equal(response.result.solver.remainingDegreesOfFreedom, 5);
  assert.deepEqual(parseEngineResponseV3Json(JSON.stringify(response)), response);
});

await test('unknown fields and malformed successful diagnostics fail closed', () => {
  const request = JSON.parse(fixtureText) as Record<string, unknown>;
  request.extra = true;
  assert.equal(expectError(() => parseEngineRequestV3(request), 'invalid-request').path, '$.extra');

  const unsorted = solvedResponse() as {
    result: { solver: { perConstraintResiduals: Array<{ constraintId: string; residual: number }> } };
  };
  unsorted.result.solver.perConstraintResiduals.reverse();
  expectError(() => parseEngineResponseV3(unsorted), 'invalid-request');

  const residual = solvedResponse() as {
    result: { solver: { maximumResidual: number } };
  };
  residual.result.solver.maximumResidual = 1e-6;
  expectError(() => parseEngineResponseV3(residual), 'solver-invalid');
});

await test('all solver failures preserve structured metadata', () => {
  const codes: EngineErrorCodeV3[] = [
    'solver-invalid',
    'solver-unsupported-reference',
    'solver-conflicting',
    'solver-degenerate',
    'solver-non-convergent',
  ];
  for (const code of codes) {
    const response = parseEngineResponseV3({
      protocolVersion: 3,
      requestId: `failure-${code}`,
      ok: false,
      error: {
        code,
        message: code,
        path: '$.command.document.sketches[0].constraints[0]',
        referenceId: 'constraint-1',
      },
    });
    assert.ok(!response.ok);
    assert.equal(response.error.code, code);
    assert.equal(response.error.referenceId, 'constraint-1');
  }
});

await test('generated WASM client emits one v3 request and correlates request ID', async () => {
  let calls = 0;
  let captured: unknown;
  const client = new WasmEngineClient({
    moduleLoader: async () => ({
      default: async () => undefined,
      processEngineRequest: (input: string) => {
        calls += 1;
        captured = JSON.parse(input) as unknown;
        return JSON.stringify(solvedResponse('solve-client'));
      },
    }),
  });
  const result = await client.solveSketch(
    fixtureRequest.command.document,
    fixtureRequest.command.sketchId,
    'solve-client',
  );
  assert.equal(calls, 1);
  assert.deepEqual(captured, {
    protocolVersion: 3,
    requestId: 'solve-client',
    command: {
      type: 'solve-sketch',
      document: fixtureRequest.command.document,
      sketchId: 'sketch-1',
    },
  });
  assert.equal(result.solver.classification, 'under-constrained');
});

await test('generated WASM client rejects a mismatched request ID', async () => {
  const client = new WasmEngineClient({
    moduleLoader: async () => ({
      default: async () => undefined,
      processEngineRequest: () => JSON.stringify(solvedResponse('wrong-id')),
    }),
  });
  await assert.rejects(
    () => client.solveSketch(fixtureRequest.command.document, 'sketch-1', 'expected-id'),
    /does not match/u,
  );
});

console.log(`engine-protocol-v3: ${passed} tests passed`);
