import assert from 'node:assert/strict';
import type {
  CadDocumentV1,
  ExtrudeEvaluatedResultV2,
  SketchEntityV1,
} from '../src/engine/cad-contract';
import { CadContractError } from '../src/engine/cad-contract-validation';
import { createRectangleWorkspaceSnapshot } from '../src/workspace/canonical-document';
import {
  EngineWorkspace,
  type ExtrudeEngineClient,
} from '../src/workspace/engine-workspace';
import {
  commitEditorSketch,
  sketchEditorActionState,
  type LoadedSketchIdentity,
} from '../src/workspace/sketch-editor';

interface PendingRequest {
  document: CadDocumentV1;
  featureId: string;
  resolve: (result: ExtrudeEvaluatedResultV2) => void;
  reject: (error: unknown) => void;
}

class ControlledEngine implements ExtrudeEngineClient {
  readonly requests: PendingRequest[] = [];

  evaluateExtrude(
    document: CadDocumentV1,
    featureId: string,
  ): Promise<ExtrudeEvaluatedResultV2> {
    return new Promise((resolve, reject) => {
      this.requests.push({ document, featureId, resolve, reject });
    });
  }
}

function evaluated(distance = 2): ExtrudeEvaluatedResultV2 {
  return {
    type: 'extrude-evaluated',
    featureId: 'extrude-1',
    mesh: {
      units: 'millimeter',
      sourceFeatureId: 'extrude-1',
      positions: [0, 0, 0, 4, 0, 0, 0, 3, distance],
      normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
      indices: [0, 1, 2],
      diagnostics: {
        vertexCount: 3,
        triangleCount: 1,
        boundaryEdgeCount: 0,
        manifold: true,
      },
    },
    solid: {
      topologyVertexCount: 8,
      topologyEdgeCount: 12,
      faceCount: 6,
      eulerCharacteristic: 2,
      closed: true,
      manifold: true,
      volume: 12 * distance,
      surfaceArea: 24 + 14 * distance,
      boundingBox: { min: [0, 0, 0], max: [4, 3, distance] },
    },
  };
}

function rectangleEntities(): SketchEntityV1[] {
  const node = createRectangleWorkspaceSnapshot().nodes[0];
  assert.equal(node.type, 'sketch');
  return structuredClone(node.data.document.sketches[0].entities);
}

const loadedRectangle: LoadedSketchIdentity = {
  id: 'sketch-1',
  name: 'Rectangle',
};

let passed = 0;
async function test(name: string, callback: () => void | Promise<void>): Promise<void> {
  await callback();
  passed += 1;
  console.log('ok ' + passed + ' - ' + name);
}

await test('new editor input uses the existing save path without evaluation', async () => {
  const engine = new ControlledEngine();
  const workspace = new EngineWorkspace(engine);
  const result = await commitEditorSketch(workspace, rectangleEntities());
  assert.equal(result.operation, 'saved');
  assert.equal(result.sketch.id, 'sketch-1');
  assert.equal(workspace.getSnapshot().nodes.length, 1);
  assert.equal(engine.requests.length, 0);
});

await test('update preserves stable sketch ID name and XY plane', async () => {
  const engine = new ControlledEngine();
  const workspace = new EngineWorkspace(engine, createRectangleWorkspaceSnapshot());
  const completion = commitEditorSketch(workspace, rectangleEntities(), loadedRectangle);
  assert.equal(engine.requests.length, 1);
  const sketch = engine.requests[0].document.sketches[0];
  assert.equal(sketch.id, 'sketch-1');
  assert.equal(sketch.name, 'Rectangle');
  assert.equal(sketch.plane, 'xy');
  assert.deepEqual(sketch.constraints, []);
  engine.requests[0].resolve(evaluated());
  await completion;
});

await test('update retains the existing extrusion dependency and node order', async () => {
  const engine = new ControlledEngine();
  const workspace = new EngineWorkspace(engine, createRectangleWorkspaceSnapshot());
  const completion = commitEditorSketch(workspace, rectangleEntities(), loadedRectangle);
  const nodes = workspace.getSnapshot().nodes;
  assert.deepEqual(nodes.map((node) => node.id), ['sketch-1', 'extrude-1']);
  const feature = nodes[1];
  assert.equal(feature.type, 'feature');
  assert.deepEqual(feature.dependencies, ['sketch-1']);
  assert.equal(feature.type === 'feature' && feature.data.sketchId, 'sketch-1');
  engine.requests[0].resolve(evaluated());
  await completion;
});

await test('one update issues exactly one engine request', async () => {
  const engine = new ControlledEngine();
  const workspace = new EngineWorkspace(engine, createRectangleWorkspaceSnapshot());
  const completion = commitEditorSketch(workspace, rectangleEntities(), loadedRectangle);
  assert.equal(engine.requests.length, 1);
  engine.requests[0].resolve(evaluated());
  const result = await completion;
  assert.equal(result.operation, 'updated');
  assert.equal(result.evaluation.status, 'ready');
  assert.equal(engine.requests.length, 1);
});

await test('unchanged loaded sketch reevaluates deterministically', async () => {
  const engine = new ControlledEngine();
  const workspace = new EngineWorkspace(engine, createRectangleWorkspaceSnapshot());
  const initial = workspace.reevaluate();
  engine.requests[0].resolve(evaluated());
  const initialReady = await initial;
  const update = commitEditorSketch(workspace, rectangleEntities(), loadedRectangle);
  engine.requests[1].resolve(evaluated());
  const updated = await update;
  assert.equal(updated.operation, 'updated');
  assert.equal(updated.evaluation.status, 'ready');
  assert.equal(initialReady.status, 'ready');
  if (initialReady.status === 'ready' && updated.evaluation.status === 'ready') {
    assert.deepEqual(updated.evaluation.result.solid, initialReady.result.solid);
  }
  assert.equal(engine.requests.length, 2);
});

await test('invalid update immediately clears the old ready result', async () => {
  const engine = new ControlledEngine();
  const workspace = new EngineWorkspace(engine, createRectangleWorkspaceSnapshot());
  const initial = workspace.reevaluate();
  engine.requests[0].resolve(evaluated());
  await initial;
  const openEntities = rectangleEntities().slice(0, 3);
  const update = commitEditorSketch(workspace, openEntities, loadedRectangle);
  assert.equal(engine.requests.length, 2);
  assert.equal(workspace.getSnapshot().evaluation.status, 'loading');
  assert.ok(!('result' in workspace.getSnapshot().evaluation));
  engine.requests[1].reject(new CadContractError(
    'open-profile',
    'Profile is open.',
    '$.command.document.sketches[0].entities',
    'sketch-1',
  ));
  const result = await update;
  assert.equal(result.evaluation.status, 'error');
  assert.ok(!('result' in result.evaluation));
});

await test('invalid update retains structured engine metadata', async () => {
  const engine = new ControlledEngine();
  const workspace = new EngineWorkspace(engine, createRectangleWorkspaceSnapshot());
  const update = commitEditorSketch(
    workspace,
    rectangleEntities().slice(0, 3),
    loadedRectangle,
  );
  engine.requests[0].reject(new CadContractError(
    'open-profile',
    'Profile is open.',
    '$.command.document.sketches[0].entities',
    'sketch-1',
  ));
  const result = await update;
  assert.equal(result.evaluation.status, 'error');
  if (result.evaluation.status === 'error') {
    assert.equal(result.evaluation.error.code, 'open-profile');
    assert.equal(result.evaluation.error.message, 'Profile is open.');
    assert.equal(result.evaluation.error.path, '$.command.document.sketches[0].entities');
    assert.equal(result.evaluation.error.referenceId, 'sketch-1');
  }
});

await test('an explicitly loaded empty source issues one authoritative engine request', async () => {
  const engine = new ControlledEngine();
  const workspace = new EngineWorkspace(engine, createRectangleWorkspaceSnapshot());
  const update = commitEditorSketch(workspace, [], loadedRectangle);
  assert.equal(engine.requests.length, 1);
  assert.equal(engine.requests[0].document.sketches[0].entities.length, 0);
  assert.equal(workspace.getSnapshot().evaluation.status, 'loading');
  assert.ok(!('result' in workspace.getSnapshot().evaluation));
  engine.requests[0].reject(new CadContractError(
    'open-profile',
    'Profile is open.',
    '$.command.document.sketches[0].entities',
    'sketch-1',
  ));
  const result = await update;
  assert.equal(result.operation, 'updated');
  assert.equal(result.evaluation.status, 'error');
  if (result.evaluation.status === 'error') {
    assert.equal(result.evaluation.error.code, 'open-profile');
  }
  assert.equal(engine.requests.length, 1);
});

await test('an empty unsaved canvas remains rejected without mutation or evaluation', async () => {
  const engine = new ControlledEngine();
  const workspace = new EngineWorkspace(engine);
  const before = workspace.exportSnapshot();
  await assert.rejects(
    commitEditorSketch(workspace, []),
    (error: unknown) =>
      error instanceof CadContractError && error.code === 'invalid-request',
  );
  assert.deepEqual(workspace.exportSnapshot(), before);
  assert.equal(engine.requests.length, 0);
});

await test('update generates no new sketch or feature identity', async () => {
  const engine = new ControlledEngine();
  const workspace = new EngineWorkspace(engine, createRectangleWorkspaceSnapshot());
  const beforeIds = workspace.getSnapshot().nodes.map((node) => node.id);
  const completion = commitEditorSketch(workspace, rectangleEntities(), loadedRectangle);
  assert.deepEqual(workspace.getSnapshot().nodes.map((node) => node.id), beforeIds);
  engine.requests[0].resolve(evaluated());
  await completion;
  assert.deepEqual(workspace.getSnapshot().nodes.map((node) => node.id), beforeIds);
});

await test('persistence export contains updated source and no generated result', async () => {
  const engine = new ControlledEngine();
  const workspace = new EngineWorkspace(engine, createRectangleWorkspaceSnapshot());
  const entities = rectangleEntities();
  assert.equal(entities[1].type, 'line');
  if (entities[1].type === 'line') entities[1].end.y = 4;
  assert.equal(entities[2].type, 'line');
  if (entities[2].type === 'line') {
    entities[2].start.y = 4;
    entities[2].end.y = 4;
  }
  assert.equal(entities[3].type, 'line');
  if (entities[3].type === 'line') entities[3].start.y = 4;
  const completion = commitEditorSketch(workspace, entities, loadedRectangle);
  const serialized = JSON.stringify(workspace.exportSnapshot());
  assert.match(serialized, /"y":4/u);
  assert.doesNotMatch(
    serialized,
    /"(?:mesh|positions|normals|indices|solid|evaluation)":/iu,
  );
  engine.requests[0].resolve(evaluated());
  await completion;
});

await test('unloaded or mismatched update is rejected without mutation', async () => {
  for (const identity of [undefined, { id: 'other-sketch', name: 'Other' }]) {
    const engine = new ControlledEngine();
    const workspace = new EngineWorkspace(engine, createRectangleWorkspaceSnapshot());
    const before = workspace.exportSnapshot();
    await assert.rejects(
      commitEditorSketch(workspace, rectangleEntities(), identity),
      (error: unknown) =>
        error instanceof CadContractError &&
        error.code === (identity === undefined ? 'duplicate-id' : 'invalid-reference'),
    );
    assert.deepEqual(workspace.exportSnapshot(), before);
    assert.equal(engine.requests.length, 0);
  }
});

await test('editor action permits another sketch while preserving loaded updates', () => {
  const emptyNodes: [] = [];
  assert.deepEqual(
    sketchEditorActionState(emptyNodes, undefined, 4),
    {
      operation: 'save',
      label: 'Save sketch',
      disabled: false,
      title: 'Save the current 2D sketch',
    },
  );
  const nodes = createRectangleWorkspaceSnapshot().nodes;
  assert.equal(sketchEditorActionState(nodes, undefined, 4).disabled, false);
  assert.equal(sketchEditorActionState(nodes, undefined, 4).label, 'Save sketch');
  assert.equal(sketchEditorActionState(nodes, loadedRectangle, 4).disabled, false);
  assert.equal(sketchEditorActionState(nodes, loadedRectangle, 0).disabled, false);
  assert.equal(sketchEditorActionState(nodes, loadedRectangle, 4).label, 'Update sketch');
});

console.log('sketch-editor: ' + passed + ' tests passed');
