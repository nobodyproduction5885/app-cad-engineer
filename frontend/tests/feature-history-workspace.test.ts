import assert from 'node:assert/strict';
import type {
  CadDocumentV2,
  DocumentEvaluatedResultV6,
  ExtrudeEvaluatedResultV2,
  SketchSolvedAndExtrudeEvaluatedResultV3,
  SketchSolvedResultV3,
  SketchV1,
} from '../src/engine/cad-contract';
import { CadContractError } from '../src/engine/cad-contract-validation';
import { createRectangleWorkspaceSnapshot } from '../src/workspace/canonical-document';
import { EngineWorkspace, type ExtrudeEngineClient } from '../src/workspace/engine-workspace';
import {
  FEATURE_HISTORY_WORKSPACE_STORAGE_KEY,
  MULTI_BODY_WORKSPACE_STORAGE_KEY,
} from '../src/workspace/workspace-types';
import {
  loadWorkspaceSnapshotV5,
  migrateWorkspaceSnapshotV3,
  saveWorkspaceSnapshotV4,
  type WorkspaceStorage,
} from '../src/workspace/workspace-persistence';

let passed = 0;
async function test(name: string, callback: () => void | Promise<void>): Promise<void> {
  await callback();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

class MemoryStorage implements WorkspaceStorage {
  readonly values = new Map<string, string>();
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
  removeItem(key: string) { this.values.delete(key); }
}

class MigrationFaultStorage extends MemoryStorage {
  mode: 'normal' | 'malformed-readback' | 'set-throws' | 'get-throws' | 'cleanup-throws' = 'normal';
  wroteV5 = false;
  readonly removals: string[] = [];

  override getItem(key: string): string | null {
    if (key === FEATURE_HISTORY_WORKSPACE_STORAGE_KEY && this.wroteV5) {
      if (this.mode === 'malformed-readback' || this.mode === 'cleanup-throws') {
        return '{"workspaceVersion":5}';
      }
      if (this.mode === 'get-throws') throw new Error('v5 readback failed');
    }
    return super.getItem(key);
  }

  override setItem(key: string, value: string): void {
    if (key === FEATURE_HISTORY_WORKSPACE_STORAGE_KEY && this.mode === 'set-throws') {
      throw new Error('v5 set failed');
    }
    super.setItem(key, value);
    if (key === FEATURE_HISTORY_WORKSPACE_STORAGE_KEY) this.wroteV5 = true;
  }

  override removeItem(key: string): void {
    this.removals.push(key);
    if (key === FEATURE_HISTORY_WORKSPACE_STORAGE_KEY && this.mode === 'cleanup-throws') {
      throw new Error('v5 cleanup failed');
    }
    super.removeItem(key);
    if (key === FEATURE_HISTORY_WORKSPACE_STORAGE_KEY) this.wroteV5 = false;
  }
}

function storageWithV4(): MigrationFaultStorage {
  const storage = new MigrationFaultStorage();
  saveWorkspaceSnapshotV4(storage, migrateWorkspaceSnapshotV3(createRectangleWorkspaceSnapshot()));
  return storage;
}

function sketch(id: string, x0: number, x1: number): SketchV1 {
  return {
    id,
    name: id,
    plane: 'xy',
    entities: [
      { type: 'line', id: `${id}-1`, start: { x: x0, y: 0 }, end: { x: x1, y: 0 } },
      { type: 'line', id: `${id}-2`, start: { x: x1, y: 0 }, end: { x: x1, y: 3 } },
      { type: 'line', id: `${id}-3`, start: { x: x1, y: 3 }, end: { x: x0, y: 3 } },
      { type: 'line', id: `${id}-4`, start: { x: x0, y: 3 }, end: { x: x0, y: 0 } },
    ],
    constraints: [],
  };
}

function documentResult(document: CadDocumentV2): DocumentEvaluatedResultV6 {
  const featureResults = document.features.map((feature, historyPosition) => ({
    featureId: feature.id,
    operation: feature.operation,
    bodyId: feature.operation === 'new-body' ? feature.id : feature.targetBodyId!,
    effect: feature.operation === 'new-body' ? 'created' as const : 'modified' as const,
    historyPosition,
  }));
  const lineages = new Map<string, { features: string[]; sketches: string[] }>();
  for (const feature of document.features) {
    if (feature.operation === 'new-body') {
      lineages.set(feature.id, { features: [feature.id], sketches: [feature.sketchId] });
    } else {
      lineages.get(feature.targetBodyId!)!.features.push(feature.id);
      lineages.get(feature.targetBodyId!)!.sketches.push(feature.sketchId);
    }
  }
  return {
    type: 'document-evaluated',
    solvedSketches: document.sketches.map((source) => ({ sketchId: source.id, solvedSketch: structuredClone(source) })),
    featureResults,
    bodies: [...lineages].map(([bodyId, lineage]) => {
      const lastFeatureId = lineage.features[lineage.features.length - 1];
      return {
        bodyId,
        seedFeatureId: bodyId,
        lastFeatureId,
        appliedFeatureIds: lineage.features,
        sourceSketchIds: lineage.sketches,
        profile: {
          area: 12,
          outerPerimeter: 14,
          innerPerimeter: 0,
          totalPerimeter: 14,
          boundingBox: { min: [0, 0] as [number, number], max: [4, 3] as [number, number] },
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
          boundingBox: { min: [0, 0, 0] as [number, number, number], max: [4, 3, 2] as [number, number, number] },
          capFaceCount: 2,
          sideFaceCount: 4,
          faceCount: 6,
          boundaryEulerCharacteristic: 2,
          closed: true,
          manifold: true,
        },
        tessellation: { chordalToleranceMm: 0.01, maximumAngularStepRadians: Math.PI / 18, tessellatedVertexCount: 3, triangleCount: 1 },
        mesh: {
          units: 'millimeter' as const,
          sourceFeatureId: lastFeatureId,
          positions: [0, 0, 0, 4, 0, 0, 4, 3, 0],
          normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
          indices: [0, 1, 2],
          diagnostics: { vertexCount: 3, triangleCount: 1, boundaryEdgeCount: 0, manifold: true },
        },
      };
    }),
  };
}

class V6Engine implements ExtrudeEngineClient {
  requests: CadDocumentV2[] = [];
  evaluateExtrude(): Promise<ExtrudeEvaluatedResultV2> { throw new Error('legacy path'); }
  solveSketch(): Promise<SketchSolvedResultV3> { throw new Error('legacy path'); }
  solveAndEvaluateExtrude(): Promise<SketchSolvedAndExtrudeEvaluatedResultV3> { throw new Error('legacy path'); }
  async evaluateDocumentV6(document: CadDocumentV2): Promise<DocumentEvaluatedResultV6> {
    this.requests.push(structuredClone(document));
    if (document.features[document.features.length - 1]?.name === 'Fail cut') {
      throw new CadContractError('boolean-no-overlap', 'Cut does not overlap.', '$.command.document.features', 'cut-fail');
    }
    return documentResult(document);
  }
}

await test('v4 migrates to source-only v5 with verify-before-remove semantics', () => {
  const storage = new MemoryStorage();
  saveWorkspaceSnapshotV4(storage, migrateWorkspaceSnapshotV3(createRectangleWorkspaceSnapshot()));
  const loaded = loadWorkspaceSnapshotV5(storage);
  assert.equal(loaded.error, undefined);
  assert.equal(loaded.migratedFromV4, true);
  assert.equal(loaded.snapshot?.document.documentVersion, 2);
  assert.equal(loaded.snapshot?.document.features[0].operation, 'new-body');
  assert.equal(storage.values.has(FEATURE_HISTORY_WORKSPACE_STORAGE_KEY), true);
  assert.equal(storage.values.has(MULTI_BODY_WORKSPACE_STORAGE_KEY), false);
});

await test('a corrupt current v5 snapshot never falls back to valid v4 data', () => {
  const storage = new MemoryStorage();
  saveWorkspaceSnapshotV4(storage, migrateWorkspaceSnapshotV3(createRectangleWorkspaceSnapshot()));
  storage.setItem(FEATURE_HISTORY_WORKSPACE_STORAGE_KEY, '{"workspaceVersion":5}');
  const loaded = loadWorkspaceSnapshotV5(storage);
  assert.equal(loaded.snapshot, undefined);
  assert.equal(loaded.error?.code, 'invalid-snapshot');
  assert.equal(storage.values.has(MULTI_BODY_WORKSPACE_STORAGE_KEY), true);
});

await test('failed v4 to v5 verification cleans only the attempted v5 write and permits retry', () => {
  const storage = storageWithV4();
  storage.mode = 'malformed-readback';
  const failed = loadWorkspaceSnapshotV5(storage);
  assert.equal(failed.snapshot, undefined);
  assert.equal(failed.error?.code, 'storage-failed');
  assert.equal(storage.values.has(MULTI_BODY_WORKSPACE_STORAGE_KEY), true);
  assert.equal(storage.values.has(FEATURE_HISTORY_WORKSPACE_STORAGE_KEY), false);
  assert.deepEqual(storage.removals, [FEATURE_HISTORY_WORKSPACE_STORAGE_KEY]);

  storage.mode = 'normal';
  const retried = loadWorkspaceSnapshotV5(storage);
  assert.equal(retried.error, undefined);
  assert.equal(retried.migratedFromV4, true);
  assert.equal(retried.snapshot?.workspaceVersion, 5);
  assert.equal(storage.values.has(FEATURE_HISTORY_WORKSPACE_STORAGE_KEY), true);
  assert.equal(storage.values.has(MULTI_BODY_WORKSPACE_STORAGE_KEY), false);
});

await test('migration write and read failures retain v4 and preserve the original cause', () => {
  for (const [mode, message] of [
    ['set-throws', 'v5 set failed'],
    ['get-throws', 'v5 readback failed'],
  ] as const) {
    const storage = storageWithV4();
    storage.mode = mode;
    const loaded = loadWorkspaceSnapshotV5(storage);
    assert.equal(loaded.error?.code, 'storage-failed', mode);
    assert.equal((loaded.error?.cause as Error).message, message, mode);
    assert.equal(storage.values.has(MULTI_BODY_WORKSPACE_STORAGE_KEY), true, mode);
    assert.equal(storage.values.has(FEATURE_HISTORY_WORKSPACE_STORAGE_KEY), false, mode);
    assert.equal(storage.removals.includes(FEATURE_HISTORY_WORKSPACE_STORAGE_KEY), true, mode);
  }
});

await test('migration cleanup failure never replaces the verification error', () => {
  const storage = storageWithV4();
  storage.mode = 'cleanup-throws';
  const loaded = loadWorkspaceSnapshotV5(storage);
  assert.equal(loaded.error?.code, 'storage-failed');
  assert.notEqual((loaded.error?.cause as Error).message, 'v5 cleanup failed');
  assert.equal(storage.values.has(MULTI_BODY_WORKSPACE_STORAGE_KEY), true);
  assert.equal(storage.values.has(FEATURE_HISTORY_WORKSPACE_STORAGE_KEY), true);
});

await test('a pre-existing corrupt v5 is never removed to permit fallback', () => {
  const storage = storageWithV4();
  storage.setItem(FEATURE_HISTORY_WORKSPACE_STORAGE_KEY, '{"workspaceVersion":5}');
  storage.removals.length = 0;
  const loaded = loadWorkspaceSnapshotV5(storage);
  assert.equal(loaded.error?.code, 'invalid-snapshot');
  assert.equal(storage.values.has(FEATURE_HISTORY_WORKSPACE_STORAGE_KEY), true);
  assert.equal(storage.values.has(MULTI_BODY_WORKSPACE_STORAGE_KEY), true);
  assert.deepEqual(storage.removals, []);
});

await test('workspace submits one atomic v6 request and keeps stable body lineage', async () => {
  const engine = new V6Engine();
  const workspace = new EngineWorkspace(engine);
  await workspace.saveSketch(sketch('seed-sketch', 0, 4));
  await workspace.saveSketch(sketch('join-sketch', 3, 6));
  await workspace.saveSketch(sketch('cut-sketch', 1, 2));
  await workspace.createExtrude({ type: 'extrude', id: 'seed', name: 'Seed', sketchId: 'seed-sketch', distance: 2, operation: 'new-body' });
  await workspace.createExtrude({ type: 'extrude', id: 'join', name: 'Join', sketchId: 'join-sketch', distance: 2, operation: 'join', targetBodyId: 'seed' });
  const ready = await workspace.createExtrude({ type: 'extrude', id: 'cut', name: 'Cut', sketchId: 'cut-sketch', distance: 2, operation: 'cut', targetBodyId: 'seed' });
  assert.equal(ready.status, 'ready');
  if (ready.status === 'ready' && ready.result.type === 'document-evaluated' && 'featureResults' in ready.result) {
    assert.equal(ready.result.bodies.length, 1);
    assert.deepEqual(ready.result.bodies[0].appliedFeatureIds, ['seed', 'join', 'cut']);
  }
  assert.equal(workspace.getSnapshot().selectedBodyId, 'seed');
  assert.deepEqual(Object.keys(workspace.getSnapshot().bodyVisibility), ['seed']);
  assert.equal(engine.requests[engine.requests.length - 1]?.features.length, 3);
});

await test('failed Boolean evaluation preserves authored history and clears scene output', async () => {
  const engine = new V6Engine();
  const workspace = new EngineWorkspace(engine);
  await workspace.saveSketch(sketch('seed-sketch', 0, 4));
  await workspace.saveSketch(sketch('cut-sketch', 8, 9));
  await workspace.createExtrude({ type: 'extrude', id: 'seed', name: 'Seed', sketchId: 'seed-sketch', distance: 2, operation: 'new-body' });
  const failure = await workspace.createExtrude({ type: 'extrude', id: 'cut-fail', name: 'Fail cut', sketchId: 'cut-sketch', distance: 2, operation: 'cut', targetBodyId: 'seed' });
  assert.equal(failure.status, 'error');
  assert.equal(workspace.getSnapshot().nodes.some((node) => node.id === 'cut-fail'), true);
  assert.equal(workspace.getSnapshot().evaluation.status, 'error');
});

await test('invalid reorder is rejected before mutation or evaluation', async () => {
  const engine = new V6Engine();
  const workspace = new EngineWorkspace(engine);
  await workspace.saveSketch(sketch('seed-sketch', 0, 4));
  await workspace.createExtrude({ type: 'extrude', id: 'seed', name: 'Seed', sketchId: 'seed-sketch', distance: 2, operation: 'new-body' });
  await workspace.saveSketch(sketch('join-sketch', 3, 6));
  await workspace.createExtrude({ type: 'extrude', id: 'join', name: 'Join', sketchId: 'join-sketch', distance: 2, operation: 'join', targetBodyId: 'seed' });
  const before = workspace.getSnapshot();
  const requestCount = engine.requests.length;
  assert.throws(
    () => workspace.reorderNode('join', 2),
    (error: unknown) => error instanceof CadContractError
      && error.code === 'invalid-reference'
      && error.referenceId === 'join-sketch',
  );
  assert.deepEqual(workspace.getSnapshot().nodes, before.nodes);
  assert.equal(engine.requests.length, requestCount);
});

await test('cascade deletion closes transitively over seed body lineage and undo redo stays atomic', async () => {
  const engine = new V6Engine();
  const workspace = new EngineWorkspace(engine);
  await workspace.saveSketch(sketch('seed-sketch', 0, 4));
  await workspace.createExtrude({ type: 'extrude', id: 'seed', name: 'Seed', sketchId: 'seed-sketch', distance: 2, operation: 'new-body' });
  await workspace.saveSketch(sketch('join-sketch', 3, 6));
  await workspace.createExtrude({ type: 'extrude', id: 'join', name: 'Join', sketchId: 'join-sketch', distance: 2, operation: 'join', targetBodyId: 'seed' });
  await workspace.saveSketch(sketch('cut-sketch', 1, 2));
  await workspace.createExtrude({ type: 'extrude', id: 'cut', name: 'Cut', sketchId: 'cut-sketch', distance: 2, operation: 'cut', targetBodyId: 'seed' });
  await workspace.saveSketch(sketch('unrelated-sketch', 10, 12));
  await workspace.createExtrude({ type: 'extrude', id: 'unrelated', name: 'Unrelated', sketchId: 'unrelated-sketch', distance: 2, operation: 'new-body' });
  workspace.selectNode('seed-sketch');
  workspace.selectBody('seed');
  workspace.setBodyVisibility('seed', false);
  workspace.setBodyVisibility('unrelated', false);

  const before = workspace.exportSnapshot();
  const beforeState = workspace.getSnapshot();
  const rejectionRequestCount = engine.requests.length;
  assert.throws(
    () => workspace.deleteNode('seed-sketch'),
    (error: unknown) => error instanceof CadContractError
      && error.code === 'invalid-reference'
      && error.referenceId === 'seed',
  );
  assert.equal(engine.requests.length, rejectionRequestCount);
  assert.deepEqual(workspace.exportSnapshot(), before);

  await workspace.deleteNode('seed-sketch', true);
  assert.equal(engine.requests.length, rejectionRequestCount + 1);
  assert.deepEqual(
    workspace.getSnapshot().nodes.map((node) => node.id),
    ['join-sketch', 'cut-sketch', 'unrelated-sketch', 'unrelated'],
  );
  assert.equal(workspace.getSnapshot().selectedNodeId, undefined);
  assert.equal(workspace.getSnapshot().selectedBodyId, undefined);
  assert.equal(workspace.getSnapshot().activeSketchId, 'unrelated-sketch');
  assert.equal(workspace.getSnapshot().bodyVisibility.seed, undefined);
  assert.equal(workspace.getSnapshot().bodyVisibility.unrelated, false);
  assert.equal(workspace.getSnapshot().sketchEditors['seed-sketch'], undefined);
  assert.notEqual(workspace.getSnapshot().sketchEditors['join-sketch'], undefined);
  assert.equal(workspace.getSnapshot().nextSketchSequence, beforeState.nextSketchSequence);
  assert.equal(workspace.getSnapshot().nextFeatureSequence, beforeState.nextFeatureSequence);

  let requestCount = engine.requests.length;
  await workspace.undoGraph();
  assert.equal(engine.requests.length, requestCount + 1);
  assert.deepEqual(workspace.exportSnapshot(), before);

  requestCount = engine.requests.length;
  await workspace.redoGraph();
  assert.equal(engine.requests.length, requestCount + 1);
  assert.deepEqual(
    workspace.getSnapshot().nodes.map((node) => node.id),
    ['join-sketch', 'cut-sketch', 'unrelated-sketch', 'unrelated'],
  );

  await workspace.undoGraph();
  requestCount = engine.requests.length;
  await workspace.deleteNode('seed', true);
  assert.equal(engine.requests.length, requestCount + 1);
  assert.deepEqual(
    workspace.getSnapshot().nodes.map((node) => node.id),
    ['seed-sketch', 'join-sketch', 'cut-sketch', 'unrelated-sketch', 'unrelated'],
  );
});

console.log(`feature-history-workspace: ${passed} tests passed`);
