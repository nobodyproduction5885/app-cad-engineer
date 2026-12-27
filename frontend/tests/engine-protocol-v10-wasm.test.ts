import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import {
  correlateDocumentResultV10,
  parseEngineRequestV10,
  parseEngineResponseV10,
} from '../src/engine/cad-contract-validation';
import { WasmEngineClient } from '../src/engine/engine-client';

const require = createRequire(import.meta.url);
const wasm = require('../../target/cad-engine-node/cad_engine.js');
const client = new WasmEngineClient({
  moduleLoader: async () => ({ ...wasm, default: async () => {} }),
});

const fixture = () =>
  parseEngineRequestV10(
    JSON.parse(
      readFileSync(
        new URL('../../fixtures/cad-engine/v10/tangent-endpoint.json', import.meta.url),
        'utf8',
      ),
    ),
  );

test('v10 generated WASM/client tangent solve, commit, and reparse stay stable', async () => {
  const request = fixture();
  const first = await client.evaluateDocumentV10(request.command.document, request.requestId);
  const solved = first.solvedSketches[0];
  const tangentResidual = solved.solver?.perConstraintResiduals.find(
    (entry) => entry.constraintId === 'tangent',
  )?.residual;
  assert.ok(tangentResidual !== undefined && tangentResidual <= 1e-9);
  assert.deepEqual(solved.points[0].position, solved.points[3].position);

  request.command.document.sketches = first.solvedSketches.map((entry) => entry.solvedSketch);
  const second = await client.evaluateDocumentV10(
    JSON.parse(JSON.stringify(request.command.document)),
    'v10-reevaluate',
  );
  for (const key of [
    'pointGroupCount',
    'numericalRank',
    'remainingDegreesOfFreedom',
    'classification',
  ] as const) {
    assert.equal(solved.solver?.[key], second.solvedSketches[0].solver?.[key]);
  }

  const detached = structuredClone(first);
  detached.solvedSketches[0].points[3].position.x += 0.1;
  assert.throws(() => correlateDocumentResultV10(request.command.document, detached));
});

test('v10 generated WASM rejects detached tangent source atomically', () => {
  const request = fixture();
  request.command.document.sketches[0].constraints =
    request.command.document.sketches[0].constraints.filter(
      (constraint) => constraint.type !== 'coincident',
    );
  const response = parseEngineResponseV10(
    JSON.parse(wasm.processEngineRequest(JSON.stringify(request))),
  );
  assert.equal(response.ok, false);
  if (!response.ok) assert.equal(response.error.code, 'invalid-reference');
  assert.ok(!('result' in response));
});

import { EngineWorkspace } from '../src/workspace/engine-workspace';
import { createWorkspaceSketchNodeV6 } from '../src/workspace/canonical-document';
import {
  createDefaultWorkspaceSketchEditor,
  parseWorkspaceSnapshotV9,
  serializeWorkspaceSnapshotV9,
} from '../src/workspace/workspace-persistence';
import type { CadDocumentV6 } from '../src/engine/cad-contract';

class RecordingClientV10 extends WasmEngineClient {
  readonly requests: CadDocumentV6[] = [];

  override async evaluateDocumentV10(document: CadDocumentV6, requestId?: string) {
    this.requests.push(structuredClone(document));
    return super.evaluateDocumentV10(document, requestId);
  }
}

function recorderV10() {
  return new RecordingClientV10({
    moduleLoader: async () => ({ ...wasm, default: async () => {} }),
  });
}

test('v9 workspace fresh reload issues exactly one v10 request and preserves source', async () => {
  const request = fixture();
  const document = request.command.document;
  const node = createWorkspaceSketchNodeV6(document.sketches[0]);
  const snapshot = parseWorkspaceSnapshotV9({
    workspaceVersion: 9,
    document,
    graph: [{ id: node.id, type: 'sketch', name: node.name, dependencies: [] }],
    activeSketchId: node.id,
    selectedNodeId: node.id,
    viewportMode: 'sketch',
    sketchEditors: {
      [node.id]: {
        ...createDefaultWorkspaceSketchEditor([node]),
        loadedSketchId: node.id,
        selectedConstraintId: 'tangent',
        selection: [{ entityId: 'arc', target: 'start' }],
      },
    },
    nextSketchSequence: 3,
    nextFeatureSequence: 2,
    bodyVisibility: {},
  });
  const first = recorderV10();
  const workspace = new EngineWorkspace(first, snapshot);
  assert.equal((await workspace.reevaluate()).status, 'ready');
  assert.equal(first.requests.length, 1);
  const saved = parseWorkspaceSnapshotV9(workspace.exportSnapshot());
  assert.equal(saved.sketchEditors[node.id].selectedConstraintId, 'tangent');
  assert.ok(saved.document.sketches[0].constraints.some((c) => c.type === 'tangent'));

  const serialized = serializeWorkspaceSnapshotV9(saved);
  const next = recorderV10();
  const reloaded = new EngineWorkspace(next, parseWorkspaceSnapshotV9(JSON.parse(serialized)));
  assert.equal((await reloaded.reevaluate()).status, 'ready');
  assert.equal(next.requests.length, 1);
  assert.deepEqual(parseWorkspaceSnapshotV9(reloaded.exportSnapshot()).document, saved.document);
});

test('v10 generated WASM tangent capsule new-body metrics and radius edit', async () => {
  const source = parseEngineRequestV10(
    JSON.parse(readFileSync(
      new URL('../../fixtures/cad-engine/v10/tangent-capsule.json', import.meta.url),
      'utf8',
    )),
  );
  const check = (result: Awaited<ReturnType<WasmEngineClient['evaluateDocumentV10']>>, radius: number) => {
    assert.equal(result.solvedSketches[0].solver?.remainingDegreesOfFreedom, 0);
    assert.equal(result.solvedSketches[0].solver?.topologyConstraintCount, 4);
    const body = result.bodies[0];
    const area = 12 * radius + Math.PI * radius * radius;
    const perimeter = 12 + 2 * Math.PI * radius;
    const near = (actual: number, expected: number) =>
      assert.ok(Math.abs(actual - expected) <= 1e-7, `${actual} !== ${expected}`);
    near(body.profile.area, area);
    near(body.profile.outerPerimeter, perimeter);
    near(body.solid.volume, 2 * area);
    near(body.solid.surfaceArea, 2 * area + 2 * perimeter);
    assert.equal(body.profile.loopCount, 1);
    assert.equal(body.profile.holeCount, 0);
    assert.equal(body.mesh.diagnostics.boundaryEdgeCount, 0);
    assert.deepEqual(body.appliedFeatureIds, ['capsule-body']);
  };

  const first = await client.evaluateDocumentV10(source.command.document, source.requestId);
  check(first, 1);
  const changed = structuredClone(source.command.document);
  const radial = changed.sketches[0].constraints.find(
    (constraint) => constraint.type === 'radial-dimension' && constraint.id === 'radius-authority',
  );
  assert.ok(radial?.type === 'radial-dimension');
  radial.value = 2;
  const second = await client.evaluateDocumentV10(changed, 'capsule-radius-two');
  check(second, 2);
  assert.deepEqual(
    second.solvedSketches[0].solvedSketch.constraints,
    changed.sketches[0].constraints,
  );
});
