import assert from 'node:assert/strict';
import {
  createRectangleWorkspaceSnapshot,
  createRectangleWorkspaceSnapshotV1,
} from '../src/workspace/canonical-document';
import {
  deriveNextEntitySequence,
  loadWorkspaceSnapshot,
  loadWorkspaceSnapshotV4,
  loadWorkspaceSnapshotV6,
  loadWorkspaceSnapshotV7,
  migrateWorkspaceSnapshotV1,
  migrateWorkspaceSnapshotV2,
  migrateWorkspaceSnapshotV3,
  migrateWorkspaceSnapshotV4,
  migrateWorkspaceSnapshotV5,
  migrateWorkspaceSnapshotV6,
  parseWorkspaceSnapshot,
  parseWorkspaceSnapshotJson,
  parseWorkspaceSnapshotV1,
  parseWorkspaceSnapshotV2,
  parseWorkspaceSnapshotV4,
  parseWorkspaceSnapshotV6,
  parseWorkspaceSnapshotV7,
  removeWorkspaceSnapshot,
  saveWorkspaceSnapshot,
  saveWorkspaceSnapshotV4,
  serializeWorkspaceSnapshotV5,
  serializeWorkspaceSnapshotV6,
  serializeWorkspaceSnapshotV7,
  serializeWorkspaceSnapshot,
  WorkspacePersistenceError,
  type WorkspaceStorage,
} from '../src/workspace/workspace-persistence';
import {
  LEGACY_WORKSPACE_STORAGE_KEY,
  INTERMEDIATE_WORKSPACE_STORAGE_KEY,
  WORKSPACE_STORAGE_KEY,
  MULTI_BODY_WORKSPACE_STORAGE_KEY,
  FEATURE_HISTORY_WORKSPACE_STORAGE_KEY,
  LINE_RELATION_WORKSPACE_STORAGE_KEY,
  RADIAL_WORKSPACE_STORAGE_KEY,
} from '../src/workspace/workspace-types';
import { SketchEditorController } from '../src/sketch/sketch-editor-controller';

class MemoryStorage implements WorkspaceStorage {
  readonly values = new Map<string, string>();
  readonly operations: string[] = [];
  failSetKey?: string;
  failRemoveKey?: string;
  corruptReadKey?: string;

  getItem(key: string): string | null {
    this.operations.push(`get:${key}`);
    if (this.corruptReadKey === key && this.operations.filter((operation) => operation === `get:${key}`).length > 1) return '{';
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.operations.push(`set:${key}`);
    if (this.failSetKey === key) throw new Error('quota unavailable');
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    this.operations.push(`remove:${key}`);
    if (this.failRemoveKey === key) throw new Error('storage unavailable');
    this.values.delete(key);
  }
}

function persistenceError(callback: () => unknown): WorkspacePersistenceError {
  try {
    callback();
  } catch (error: unknown) {
    assert.ok(error instanceof WorkspacePersistenceError);
    return error;
  }
  assert.fail('Expected workspace persistence validation to fail.');
}

let passed = 0;
function test(name: string, callback: () => void): void {
  callback();
  passed += 1;
  console.log('ok ' + passed + ' - ' + name);
}

test('v3 round-trips graph, cameras, source constraints, selection, tool, and preferences', () => {
  const snapshot = createRectangleWorkspaceSnapshot();
  snapshot.solidCamera = {
    target: [2, 1.5, 1],
    yaw: 0.75,
    pitch: 0.4,
    distance: 12,
    pan: [1, -2, 0],
  };
  snapshot.sketchEditor.activeTool = 'rectangle';
  snapshot.sketchEditor.loadedSketchId = 'sketch-1';
  snapshot.sketchEditor.selection = [{ entityId: 'line-1', target: 'start' }];
  const sketchNode = snapshot.nodes.find((node) => node.type === 'sketch');
  assert.ok(sketchNode && sketchNode.type === 'sketch');
  sketchNode.data.document.sketches[0].constraints = [{
    type: 'fixed-point',
    id: 'constraint-1',
    point: { entityId: 'line-1', point: 'start' },
    position: { x: 0, y: 0 },
  }];
  snapshot.sketchEditor.nextConstraintSequence = 2;
  snapshot.sketchEditor.selectedConstraintId = 'constraint-1';
  const roundTrip = parseWorkspaceSnapshotJson(serializeWorkspaceSnapshot(snapshot));
  assert.deepEqual(roundTrip, snapshot);
  assert.equal(roundTrip.workspaceVersion, 3);
  assert.deepEqual(roundTrip.solidCamera?.pan, [1, -2, 0]);
});

test('serialized v3 is source-only and excludes generated and transient authority', () => {
  const serialized = serializeWorkspaceSnapshot(createRectangleWorkspaceSnapshot());
  assert.ok(
    !/mesh|positions|normals|indices|shader|webgl|evaluation|history|gesture|hover|snapPreview|devicePixelRatio/iu.test(
      serialized,
    ),
  );
  assert.match(serialized, /"distance":2/u);
});

test('malformed JSON and unknown workspace versions are rejected', () => {
  assert.equal(persistenceError(() => parseWorkspaceSnapshotJson('{invalid')).path, '$');
  const current = persistenceError(() =>
      parseWorkspaceSnapshot({ ...createRectangleWorkspaceSnapshot(), workspaceVersion: 4 }),
  );
  assert.equal(current.code, 'unsupported-version');
  const legacy = persistenceError(() =>
    parseWorkspaceSnapshotV1({ ...createRectangleWorkspaceSnapshotV1(), workspaceVersion: 0 }),
  );
  assert.equal(legacy.path, '$.workspaceVersion');
});

test('unknown fields are rejected at every persistence boundary', () => {
  assert.equal(
    persistenceError(() =>
      parseWorkspaceSnapshot({ ...createRectangleWorkspaceSnapshot(), evaluation: {} }),
    ).path,
    '$.evaluation',
  );
  const editor = structuredClone(createRectangleWorkspaceSnapshot());
  Object.assign(editor.sketchEditor, { history: [] });
  assert.equal(
    persistenceError(() => parseWorkspaceSnapshot(editor)).path,
    '$.sketchEditor.history',
  );
  const document = structuredClone(createRectangleWorkspaceSnapshot());
  const sketchNode = document.nodes.find((node) => node.type === 'sketch');
  assert.ok(sketchNode);
  Object.assign(sketchNode.data.document, { mesh: {} });
  assert.equal(
    persistenceError(() => parseWorkspaceSnapshot(document)).path,
    '$.nodes[0].data.document.mesh',
  );
});

test('non-finite cameras, invalid zoom, tools, preferences, and allocators reject', () => {
  const nonFinite = structuredClone(createRectangleWorkspaceSnapshot());
  nonFinite.sketchEditor.camera.center.x = Number.NaN;
  assert.equal(
    persistenceError(() => parseWorkspaceSnapshot(nonFinite)).path,
    '$.sketchEditor.camera.center.x',
  );
  const zoom = structuredClone(createRectangleWorkspaceSnapshot());
  zoom.sketchEditor.camera.pixelsPerMillimeter = 0.01;
  assert.equal(
    persistenceError(() => parseWorkspaceSnapshot(zoom)).path,
    '$.sketchEditor.camera.pixelsPerMillimeter',
  );
  const tool = structuredClone(createRectangleWorkspaceSnapshot()) as unknown as {
    sketchEditor: { activeTool: unknown };
  };
  tool.sketchEditor.activeTool = 'spline';
  assert.equal(
    persistenceError(() => parseWorkspaceSnapshot(tool)).path,
    '$.sketchEditor.activeTool',
  );
  const preference = structuredClone(createRectangleWorkspaceSnapshot()) as unknown as {
    sketchEditor: { snapEnabled: unknown };
  };
  preference.sketchEditor.snapEnabled = 1;
  assert.equal(
    persistenceError(() => parseWorkspaceSnapshot(preference)).path,
    '$.sketchEditor.snapEnabled',
  );
  const allocator = structuredClone(createRectangleWorkspaceSnapshot());
  allocator.sketchEditor.nextEntitySequence = 4;
  assert.equal(
    persistenceError(() => parseWorkspaceSnapshot(allocator)).path,
    '$.sketchEditor.nextEntitySequence',
  );
});

test('selection references are kind-aware, unique, and source-backed', () => {
  const valid = structuredClone(createRectangleWorkspaceSnapshot());
  valid.sketchEditor.loadedSketchId = 'sketch-1';
  valid.sketchEditor.selection = [
    { entityId: 'line-1', target: 'entity' },
    { entityId: 'line-1', target: 'end' },
  ];
  assert.equal(parseWorkspaceSnapshot(valid).sketchEditor.selection.length, 2);
  const missing = structuredClone(valid);
  missing.sketchEditor.selection = [{ entityId: 'missing', target: 'entity' }];
  assert.equal(
    persistenceError(() => parseWorkspaceSnapshot(missing)).path,
    '$.sketchEditor.selection[0].entityId',
  );
  const wrongTarget = structuredClone(valid);
  wrongTarget.sketchEditor.selection = [{ entityId: 'line-1', target: 'radius' }];
  assert.equal(
    persistenceError(() => parseWorkspaceSnapshot(wrongTarget)).path,
    '$.sketchEditor.selection[0].target',
  );
  const duplicate = structuredClone(valid);
  duplicate.sketchEditor.selection = [
    { entityId: 'line-1', target: 'start' },
    { entityId: 'line-1', target: 'start' },
  ];
  assert.equal(
    persistenceError(() => parseWorkspaceSnapshot(duplicate)).path,
    '$.sketchEditor.selection[1]',
  );
});

test('selection requires loaded ownership and parsed startup state is controller-safe', () => {
  const orphaned = structuredClone(createRectangleWorkspaceSnapshot());
  orphaned.sketchEditor.selection = [{ entityId: 'line-1', target: 'entity' }];
  assert.equal(
    persistenceError(() => parseWorkspaceSnapshot(orphaned)).path,
    '$.sketchEditor.selection',
  );

  const unloaded = parseWorkspaceSnapshot(createRectangleWorkspaceSnapshot());
  const emptyController = new SketchEditorController({
    persistentState: unloaded.sketchEditor,
  });
  assert.equal(emptyController.getSnapshot().entities.length, 0);
  assert.equal(emptyController.getSnapshot().selection.length, 0);
  emptyController.dispose();

  const loaded = structuredClone(createRectangleWorkspaceSnapshot());
  loaded.sketchEditor.loadedSketchId = 'sketch-1';
  loaded.sketchEditor.selection = [{ entityId: 'line-1', target: 'start' }];
  const parsed = parseWorkspaceSnapshot(loaded);
  const sketchNode = parsed.nodes.find((node) => node.type === 'sketch');
  assert.ok(sketchNode);
  const sketch = sketchNode.data.document.sketches[0];
  const loadedController = new SketchEditorController({
    entities: sketch.entities,
    sourceIdentity: { id: sketch.id, name: sketch.name },
    persistentState: parsed.sketchEditor,
  });
  assert.deepEqual(loadedController.getSnapshot().selection, [
    { entityId: 'line-1', target: 'start' },
  ]);
  loadedController.dispose();
});

test('loaded sketch identity and selected node must resolve', () => {
  const loaded = structuredClone(createRectangleWorkspaceSnapshot());
  loaded.sketchEditor.loadedSketchId = 'missing';
  assert.equal(
    persistenceError(() => parseWorkspaceSnapshot(loaded)).path,
    '$.sketchEditor.loadedSketchId',
  );
  const selected = { ...createRectangleWorkspaceSnapshot(), selectedNodeId: 'missing' };
  assert.equal(
    persistenceError(() => parseWorkspaceSnapshot(selected)).path,
    '$.selectedNodeId',
  );
});

test('dependency, ordering, and embedded document failures stay workspace-relative', () => {
  const missingDependency = structuredClone(createRectangleWorkspaceSnapshot());
  missingDependency.nodes.splice(0, 1);
  persistenceError(() => parseWorkspaceSnapshot(missingDependency));
  const malformed = structuredClone(createRectangleWorkspaceSnapshot());
  const sketchNode = malformed.nodes.find((node) => node.type === 'sketch');
  assert.ok(sketchNode);
  const first = sketchNode.data.document.sketches[0].entities[0];
  assert.equal(first.type, 'line');
  if (first.type === 'line') first.start.x = Number.NaN;
  assert.equal(
    persistenceError(() => parseWorkspaceSnapshot(malformed)).path,
    '$.nodes[0].data.document.sketches[0].entities[0].start.x',
  );
});

test('allocator derivation is shared across mixed and sparse generated IDs', () => {
  const snapshot = createRectangleWorkspaceSnapshot();
  const sketch = snapshot.nodes[0];
  assert.equal(sketch.type, 'sketch');
  sketch.data.document.sketches[0].entities[0].id = 'line-2';
  sketch.data.document.sketches[0].entities[1].id = 'circle-9';
  sketch.data.document.sketches[0].entities[2].id = 'custom-100';
  sketch.data.document.sketches[0].entities[3].id = 'arc-4';
  assert.equal(deriveNextEntitySequence(snapshot.nodes), 10);
  const unsafe = createRectangleWorkspaceSnapshot();
  const unsafeSketch = unsafe.nodes[0];
  assert.equal(unsafeSketch.type, 'sketch');
  unsafeSketch.data.document.sketches[0].entities[0].id =
    `line-${Number.MAX_SAFE_INTEGER}`;
  assert.equal(
    persistenceError(() => deriveNextEntitySequence(unsafe.nodes)).path,
    '$.nodes',
  );
});

test('v1 migration preserves source numbers, graph state, and solid camera', () => {
  const legacy = createRectangleWorkspaceSnapshotV1();
  legacy.camera = {
    target: [2, 1.5, 1],
    yaw: 0.5,
    pitch: 0.25,
    distance: 10,
    pan: [1, 2, 3],
  };
  const originalNodes = structuredClone(legacy.nodes);
  const migrated = migrateWorkspaceSnapshotV1(legacy);
  assert.equal(migrated.workspaceVersion, 2);
  assert.deepEqual(migrated.nodes, originalNodes);
  assert.equal(migrated.selectedNodeId, legacy.selectedNodeId);
  assert.equal(migrated.viewportMode, legacy.viewportMode);
  assert.deepEqual(migrated.solidCamera, legacy.camera);
  assert.equal(migrated.sketchEditor.loadedSketchId, undefined);
  assert.equal(migrated.sketchEditor.activeTool, 'select');
  assert.equal(migrated.sketchEditor.nextEntitySequence, 5);
  assert.deepEqual(migrated.sketchEditor.camera.center, { x: 2, y: 1.5 });
});

test('v2 migration preserves source numbers and derives constraint allocator state', () => {
  const v2 = migrateWorkspaceSnapshotV1(createRectangleWorkspaceSnapshotV1());
  const sketchNode = v2.nodes.find((node) => node.type === 'sketch');
  assert.ok(sketchNode && sketchNode.type === 'sketch');
  sketchNode.data.document.sketches[0].constraints = [{
    type: 'distance',
    id: 'constraint-8',
    first: { entityId: 'line-1', point: 'start' },
    second: { entityId: 'line-1', point: 'end' },
    value: 4,
  }];
  const parsedV2 = parseWorkspaceSnapshotV2(v2);
  const migrated = migrateWorkspaceSnapshotV2(parsedV2);
  assert.equal(migrated.workspaceVersion, 3);
  assert.deepEqual(migrated.nodes, parsedV2.nodes);
  assert.equal(migrated.sketchEditor.nextConstraintSequence, 9);
});

test('save and load use only the v3 storage key', () => {
  const storage = new MemoryStorage();
  const snapshot = createRectangleWorkspaceSnapshot();
  saveWorkspaceSnapshot(storage, snapshot);
  assert.ok(storage.values.has(WORKSPACE_STORAGE_KEY));
  assert.ok(!storage.values.has(LEGACY_WORKSPACE_STORAGE_KEY));
  assert.deepEqual(loadWorkspaceSnapshot(storage).snapshot, snapshot);
});

test('legacy load writes read-back-validated v3 before removing v1', () => {
  const storage = new MemoryStorage();
  storage.values.set(
    LEGACY_WORKSPACE_STORAGE_KEY,
    JSON.stringify(createRectangleWorkspaceSnapshotV1()),
  );
  const loaded = loadWorkspaceSnapshot(storage);
  assert.equal(loaded.migratedFromV1, true);
  assert.equal(loaded.snapshot?.workspaceVersion, 3);
  assert.ok(storage.values.has(WORKSPACE_STORAGE_KEY));
  assert.ok(!storage.values.has(LEGACY_WORKSPACE_STORAGE_KEY));
  assert.ok(
    storage.operations.indexOf(`set:${WORKSPACE_STORAGE_KEY}`) <
      storage.operations.indexOf(`remove:${LEGACY_WORKSPACE_STORAGE_KEY}`),
  );
});

test('v2 load writes read-back-validated v3 before removing v2', () => {
  const storage = new MemoryStorage();
  const v2 = migrateWorkspaceSnapshotV1(createRectangleWorkspaceSnapshotV1());
  storage.values.set(INTERMEDIATE_WORKSPACE_STORAGE_KEY, JSON.stringify(v2));
  const loaded = loadWorkspaceSnapshot(storage);
  assert.equal(loaded.migratedFromV2, true);
  assert.equal(loaded.snapshot?.workspaceVersion, 3);
  assert.ok(storage.values.has(WORKSPACE_STORAGE_KEY));
  assert.ok(!storage.values.has(INTERMEDIATE_WORKSPACE_STORAGE_KEY));
  assert.ok(
    storage.operations.indexOf(`set:${WORKSPACE_STORAGE_KEY}`) <
      storage.operations.indexOf(`remove:${INTERMEDIATE_WORKSPACE_STORAGE_KEY}`),
  );
});

test('failed migration write leaves the valid v1 source untouched', () => {
  const storage = new MemoryStorage();
  const legacy = JSON.stringify(createRectangleWorkspaceSnapshotV1());
  storage.values.set(LEGACY_WORKSPACE_STORAGE_KEY, legacy);
  storage.failSetKey = WORKSPACE_STORAGE_KEY;
  const loaded = loadWorkspaceSnapshot(storage);
  assert.equal(loaded.snapshot, undefined);
  assert.equal(loaded.error?.code, 'storage-failed');
  assert.equal(storage.values.get(LEGACY_WORKSPACE_STORAGE_KEY), legacy);
  assert.ok(!storage.values.has(WORKSPACE_STORAGE_KEY));
});

test('current v3 is preferred and corrupt v3 never falls back to legacy', () => {
  const storage = new MemoryStorage();
  storage.values.set(WORKSPACE_STORAGE_KEY, '{broken');
  storage.values.set(
    LEGACY_WORKSPACE_STORAGE_KEY,
    JSON.stringify(createRectangleWorkspaceSnapshotV1()),
  );
  const loaded = loadWorkspaceSnapshot(storage);
  assert.equal(loaded.snapshot, undefined);
  assert.equal(loaded.error?.code, 'invalid-snapshot');
  assert.ok(storage.values.has(LEGACY_WORKSPACE_STORAGE_KEY));
});

test('malformed legacy data remains recoverable and unmodified', () => {
  const storage = new MemoryStorage();
  storage.values.set(LEGACY_WORKSPACE_STORAGE_KEY, '{broken');
  const loaded = loadWorkspaceSnapshot(storage);
  assert.equal(loaded.snapshot, undefined);
  assert.equal(loaded.error?.code, 'invalid-snapshot');
  assert.equal(storage.values.get(LEGACY_WORKSPACE_STORAGE_KEY), '{broken');
  assert.ok(!storage.values.has(WORKSPACE_STORAGE_KEY));
});

test('clear removes v1 through v9 in order so stale data cannot be resurrected', () => {
  const storage = new MemoryStorage();
  storage.values.set(LEGACY_WORKSPACE_STORAGE_KEY, '{}');
  storage.values.set(INTERMEDIATE_WORKSPACE_STORAGE_KEY, '{}');
  storage.values.set(WORKSPACE_STORAGE_KEY, '{}');
  removeWorkspaceSnapshot(storage);
  assert.deepEqual(
    storage.operations.slice(-9),
    [
      `remove:${LEGACY_WORKSPACE_STORAGE_KEY}`,
      `remove:${INTERMEDIATE_WORKSPACE_STORAGE_KEY}`,
      `remove:${WORKSPACE_STORAGE_KEY}`,
      'remove:cad-engineer.workspace.v4',
      'remove:cad-engineer.workspace.v5',
      'remove:cad-engineer.workspace.v6',
      'remove:cad-engineer.workspace.v7',
      'remove:cad-engineer.workspace.v8',
      'remove:cad-engineer.workspace.v9',
    ],
  );
  assert.equal(storage.values.size, 0);
});

test('failed legacy clear leaves authoritative v3 in place', () => {
  const storage = new MemoryStorage();
  storage.values.set(LEGACY_WORKSPACE_STORAGE_KEY, '{}');
  storage.values.set(WORKSPACE_STORAGE_KEY, '{}');
  storage.failRemoveKey = LEGACY_WORKSPACE_STORAGE_KEY;
  const error = persistenceError(() => removeWorkspaceSnapshot(storage));
  assert.equal(error.code, 'storage-failed');
  assert.ok(storage.values.has(WORKSPACE_STORAGE_KEY));
});

test('invalid outgoing data is not mislabeled as a storage failure', () => {
  const storage = new MemoryStorage();
  const malformed = structuredClone(createRectangleWorkspaceSnapshot());
  const feature = malformed.nodes.find((node) => node.type === 'feature');
  assert.ok(feature);
  feature.data.distance = Number.NaN;
  const error = persistenceError(() => saveWorkspaceSnapshot(storage, malformed));
  assert.equal(error.code, 'invalid-snapshot');
  assert.equal(error.path, '$.nodes[1].data.distance');
  assert.ok(!storage.values.has(WORKSPACE_STORAGE_KEY));
});

test('actual v3 storage write failures retain storage-failed classification', () => {
  const storage = new MemoryStorage();
  storage.failSetKey = WORKSPACE_STORAGE_KEY;
  const error = persistenceError(() =>
    saveWorkspaceSnapshot(storage, createRectangleWorkspaceSnapshot()),
  );
  assert.equal(error.code, 'storage-failed');
  assert.equal(error.path, '$');
});

test('v3 to v4 migration derives active editor allocators and visible stable bodies', () => {
  const v3 = createRectangleWorkspaceSnapshot();
  const v4 = migrateWorkspaceSnapshotV3(v3);
  assert.equal(v4.workspaceVersion, 4);
  assert.equal(v4.activeSketchId, 'sketch-1');
  assert.equal(v4.selectedNodeId, 'extrude-1');
  assert.equal(v4.selectedBodyId, 'extrude-1');
  assert.equal(v4.bodyVisibility['extrude-1'], true);
  assert.equal(v4.nextSketchSequence, 2);
  assert.equal(v4.nextFeatureSequence, 2);
  assert.ok(v4.sketchEditors['sketch-1']);
  const serialized = JSON.stringify(v4);
  assert.doesNotMatch(serialized, /"(?:mesh|solid|evaluation|solver)":/u);
});

test('v4 parser rejects orphan visibility and hidden selection', () => {
  const snapshot = migrateWorkspaceSnapshotV3(createRectangleWorkspaceSnapshot());
  const orphan = structuredClone(snapshot);
  orphan.bodyVisibility['orphan'] = true;
  assert.equal(
    persistenceError(() => parseWorkspaceSnapshotV4(orphan)).path,
    '$.bodyVisibility.orphan',
  );
  const hidden = structuredClone(snapshot);
  hidden.bodyVisibility['extrude-1'] = false;
  assert.equal(
    persistenceError(() => parseWorkspaceSnapshotV4(hidden)).path,
    '$.selectedBodyId',
  );
});

test('atomic v3 to v4 load validates read-back before removing v3', () => {
  const storage = new MemoryStorage();
  storage.values.set(WORKSPACE_STORAGE_KEY, JSON.stringify(createRectangleWorkspaceSnapshot()));
  const loaded = loadWorkspaceSnapshotV4(storage);
  assert.equal(loaded.error, undefined);
  assert.equal(loaded.migratedFromV3, true);
  assert.equal(loaded.snapshot?.workspaceVersion, 4);
  assert.ok(storage.values.has(MULTI_BODY_WORKSPACE_STORAGE_KEY));
  assert.ok(!storage.values.has(WORKSPACE_STORAGE_KEY));
  const setIndex = storage.operations.indexOf(`set:${MULTI_BODY_WORKSPACE_STORAGE_KEY}`);
  const verifyIndex = storage.operations.indexOf(`get:${MULTI_BODY_WORKSPACE_STORAGE_KEY}`, setIndex);
  const removeIndex = storage.operations.indexOf(`remove:${WORKSPACE_STORAGE_KEY}`);
  assert.ok(setIndex >= 0 && verifyIndex > setIndex && removeIndex > verifyIndex);
});

test('failed v4 migration write leaves v3 intact', () => {
  const storage = new MemoryStorage();
  storage.values.set(WORKSPACE_STORAGE_KEY, JSON.stringify(createRectangleWorkspaceSnapshot()));
  storage.failSetKey = MULTI_BODY_WORKSPACE_STORAGE_KEY;
  const loaded = loadWorkspaceSnapshotV4(storage);
  assert.equal(loaded.error?.code, 'storage-failed');
  assert.ok(storage.values.has(WORKSPACE_STORAGE_KEY));
  assert.ok(!storage.operations.includes(`remove:${WORKSPACE_STORAGE_KEY}`));
});

test('v4 save uses only the v4 key', () => {
  const storage = new MemoryStorage();
  saveWorkspaceSnapshotV4(
    storage,
    migrateWorkspaceSnapshotV3(createRectangleWorkspaceSnapshot()),
  );
  assert.deepEqual(storage.operations, [`set:${MULTI_BODY_WORKSPACE_STORAGE_KEY}`]);
  assert.ok(storage.values.has(MULTI_BODY_WORKSPACE_STORAGE_KEY));
});

function v5Snapshot() {
  return migrateWorkspaceSnapshotV4(migrateWorkspaceSnapshotV3(createRectangleWorkspaceSnapshot()));
}

function v6Snapshot() {
  return migrateWorkspaceSnapshotV5(v5Snapshot());
}

function radialV7Snapshot() {
  const snapshot = migrateWorkspaceSnapshotV6(v6Snapshot());
  const sketch = snapshot.document.sketches[0];
  sketch.entities.push(
    { type: 'circle', id: 'circle-5', center: { x: 0, y: 0 }, radius: 3 },
    {
      type: 'arc', id: 'arc-6', center: { x: 0.25, y: -0.2 }, radius: 2,
      startAngle: 0.125, endAngle: 2.75,
    },
  );
  sketch.constraints.push(
    {
      type: 'fixed-point', id: 'constraint-1',
      point: { entityId: 'circle-5', point: 'center' }, position: { x: 0, y: 0 },
    },
    {
      type: 'radial-dimension', id: 'constraint-2', curveId: 'circle-5',
      mode: 'diameter', value: 6,
    },
    {
      type: 'radial-dimension', id: 'constraint-3', curveId: 'arc-6',
      mode: 'radius', value: 3,
    },
    {
      type: 'equal-radius', id: 'constraint-4',
      firstCurveId: 'circle-5', secondCurveId: 'arc-6',
    },
    {
      type: 'concentric', id: 'constraint-5',
      firstCurveId: 'circle-5', secondCurveId: 'arc-6',
    },
  );
  const editor = snapshot.sketchEditors[sketch.id];
  editor.loadedSketchId = sketch.id;
  editor.selection = [{ entityId: 'circle-5', target: 'entity' }];
  editor.selectedConstraintId = 'constraint-2';
  editor.nextEntitySequence = 7;
  editor.nextConstraintSequence = 6;
  return parseWorkspaceSnapshotV7(snapshot);
}

test('v5 to v6 migration preserves IDs, history declarations, editors, visibility, and cameras', () => {
  const v5 = v5Snapshot();
  v5.solidCamera = { target: [1, 2, 3], yaw: 0.2, pitch: 0.3, distance: 20, pan: [0, 1, 0] };
  const v6 = migrateWorkspaceSnapshotV5(v5);
  assert.equal(v6.workspaceVersion, 6);
  assert.equal(v6.document.documentVersion, 3);
  assert.deepEqual(v6.document.sketches.map((sketch) => sketch.id), v5.document.sketches.map((sketch) => sketch.id));
  assert.deepEqual(v6.document.features, v5.document.features);
  assert.deepEqual(v6.graph, v5.graph);
  assert.deepEqual(v6.sketchEditors, v5.sketchEditors);
  assert.deepEqual(v6.bodyVisibility, v5.bodyVisibility);
  assert.deepEqual(v6.solidCamera, v5.solidCamera);
  assert.deepEqual(parseWorkspaceSnapshotV6(JSON.parse(serializeWorkspaceSnapshotV6(v6))), v6);
  assert.doesNotMatch(serializeWorkspaceSnapshotV6(v6), /"(?:solver|evaluation|featureResults|bodies|mesh|positions|normals|indices|pixel)"/u);
});

test('atomic v5 to v6 load verifies v6 before removing v5 and supports retry', () => {
  const storage = new MemoryStorage();
  storage.values.set(FEATURE_HISTORY_WORKSPACE_STORAGE_KEY, serializeWorkspaceSnapshotV5(v5Snapshot()));
  storage.failSetKey = LINE_RELATION_WORKSPACE_STORAGE_KEY;
  const failed = loadWorkspaceSnapshotV6(storage);
  assert.equal(failed.error?.code, 'storage-failed');
  assert.ok(storage.values.has(FEATURE_HISTORY_WORKSPACE_STORAGE_KEY));
  assert.ok(!storage.values.has(LINE_RELATION_WORKSPACE_STORAGE_KEY));
  storage.failSetKey = undefined;
  const retried = loadWorkspaceSnapshotV6(storage);
  assert.equal(retried.migratedFromV5, true);
  assert.equal(retried.snapshot?.workspaceVersion, 6);
  assert.ok(storage.values.has(LINE_RELATION_WORKSPACE_STORAGE_KEY));
  assert.ok(!storage.values.has(FEATURE_HISTORY_WORKSPACE_STORAGE_KEY));
});

test('failed v6 read-back removes only attempted v6 and preserves v5', () => {
  const storage = new MemoryStorage();
  storage.values.set(FEATURE_HISTORY_WORKSPACE_STORAGE_KEY, serializeWorkspaceSnapshotV5(v5Snapshot()));
  storage.corruptReadKey = LINE_RELATION_WORKSPACE_STORAGE_KEY;
  const loaded = loadWorkspaceSnapshotV6(storage);
  assert.equal(loaded.error?.code, 'storage-failed');
  assert.ok(storage.values.has(FEATURE_HISTORY_WORKSPACE_STORAGE_KEY));
  assert.ok(!storage.values.has(LINE_RELATION_WORKSPACE_STORAGE_KEY));
});

test('pre-existing corrupt v6 fails closed without falling back to or deleting v5', () => {
  const storage = new MemoryStorage();
  storage.values.set(LINE_RELATION_WORKSPACE_STORAGE_KEY, '{');
  storage.values.set(FEATURE_HISTORY_WORKSPACE_STORAGE_KEY, serializeWorkspaceSnapshotV5(v5Snapshot()));
  const loaded = loadWorkspaceSnapshotV6(storage);
  assert.equal(loaded.error?.code, 'invalid-snapshot');
  assert.ok(storage.values.has(LINE_RELATION_WORKSPACE_STORAGE_KEY));
  assert.ok(storage.values.has(FEATURE_HISTORY_WORKSPACE_STORAGE_KEY));
  assert.deepEqual(storage.operations, [`get:${LINE_RELATION_WORKSPACE_STORAGE_KEY}`]);
});

test('v6 to v7 migration preserves document history and every durable workspace field', () => {
  const v6 = v6Snapshot();
  v6.solidCamera = { target: [1, 2, 3], yaw: 0.2, pitch: 0.3, distance: 20, pan: [0, 1, 0] };
  const v7 = migrateWorkspaceSnapshotV6(v6);
  assert.equal(v7.workspaceVersion, 7);
  assert.equal(v7.document.documentVersion, 4);
  assert.deepEqual(v7.document.sketches, v6.document.sketches);
  assert.deepEqual(v7.document.features, v6.document.features);
  assert.deepEqual(v7.graph, v6.graph);
  assert.deepEqual(v7.sketchEditors, v6.sketchEditors);
  assert.deepEqual(v7.bodyVisibility, v6.bodyVisibility);
  assert.deepEqual(v7.solidCamera, v6.solidCamera);
});

test('v7 round-trip preserves radial intent, arc angles, selection, and source-only storage', () => {
  const snapshot = radialV7Snapshot();
  const serialized = serializeWorkspaceSnapshotV7(snapshot);
  const parsed = parseWorkspaceSnapshotV7(JSON.parse(serialized));
  assert.deepEqual(parsed, snapshot);
  const sketch = parsed.document.sketches[0];
  assert.deepEqual(
    sketch.constraints.slice(1).map((constraint) => constraint.type),
    ['radial-dimension', 'radial-dimension', 'equal-radius', 'concentric'],
  );
  assert.equal(sketch.constraints[1].type === 'radial-dimension' && sketch.constraints[1].mode, 'diameter');
  assert.equal(sketch.constraints[2].type === 'radial-dimension' && sketch.constraints[2].mode, 'radius');
  const arc = sketch.entities.find((entity) => entity.id === 'arc-6');
  assert.ok(arc?.type === 'arc');
  assert.equal(arc.startAngle, 0.125);
  assert.equal(arc.endAngle, 2.75);
  assert.doesNotMatch(serialized, /"(?:solver|evaluation|featureResults|bodies|mesh|positions|normals|indices|pixel|scalarCache)"/u);
});

test('atomic v6 to v7 load verifies v7 before removing v6 and supports retry', () => {
  const storage = new MemoryStorage();
  storage.values.set(LINE_RELATION_WORKSPACE_STORAGE_KEY, serializeWorkspaceSnapshotV6(v6Snapshot()));
  storage.failSetKey = RADIAL_WORKSPACE_STORAGE_KEY;
  const failed = loadWorkspaceSnapshotV7(storage);
  assert.equal(failed.error?.code, 'storage-failed');
  assert.ok(storage.values.has(LINE_RELATION_WORKSPACE_STORAGE_KEY));
  assert.ok(!storage.values.has(RADIAL_WORKSPACE_STORAGE_KEY));
  storage.failSetKey = undefined;
  const retried = loadWorkspaceSnapshotV7(storage);
  assert.equal(retried.migratedFromV6, true);
  assert.equal(retried.snapshot?.workspaceVersion, 7);
  assert.ok(storage.values.has(RADIAL_WORKSPACE_STORAGE_KEY));
  assert.ok(!storage.values.has(LINE_RELATION_WORKSPACE_STORAGE_KEY));
  const setIndex = storage.operations.lastIndexOf(`set:${RADIAL_WORKSPACE_STORAGE_KEY}`);
  const verifyIndex = storage.operations.indexOf(`get:${RADIAL_WORKSPACE_STORAGE_KEY}`, setIndex);
  const removeIndex = storage.operations.lastIndexOf(`remove:${LINE_RELATION_WORKSPACE_STORAGE_KEY}`);
  assert.ok(setIndex >= 0 && verifyIndex > setIndex && removeIndex > verifyIndex);
});

test('failed v7 read-back removes only attempted v7 and preserves v6', () => {
  const storage = new MemoryStorage();
  storage.values.set(LINE_RELATION_WORKSPACE_STORAGE_KEY, serializeWorkspaceSnapshotV6(v6Snapshot()));
  storage.corruptReadKey = RADIAL_WORKSPACE_STORAGE_KEY;
  const loaded = loadWorkspaceSnapshotV7(storage);
  assert.equal(loaded.error?.code, 'storage-failed');
  assert.ok(storage.values.has(LINE_RELATION_WORKSPACE_STORAGE_KEY));
  assert.ok(!storage.values.has(RADIAL_WORKSPACE_STORAGE_KEY));
});

test('pre-existing corrupt v7 fails closed without falling back to or deleting v6', () => {
  const storage = new MemoryStorage();
  storage.values.set(RADIAL_WORKSPACE_STORAGE_KEY, '{');
  storage.values.set(LINE_RELATION_WORKSPACE_STORAGE_KEY, serializeWorkspaceSnapshotV6(v6Snapshot()));
  const loaded = loadWorkspaceSnapshotV7(storage);
  assert.equal(loaded.error?.code, 'invalid-snapshot');
  assert.ok(storage.values.has(RADIAL_WORKSPACE_STORAGE_KEY));
  assert.ok(storage.values.has(LINE_RELATION_WORKSPACE_STORAGE_KEY));
  assert.deepEqual(storage.operations, [`get:${RADIAL_WORKSPACE_STORAGE_KEY}`]);
});

console.log('workspace-persistence: ' + passed + ' tests passed');
