import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createWorkspaceSketchNodeV6 } from '../src/workspace/canonical-document';
import {
  createDefaultWorkspaceSketchEditor,
  loadWorkspaceSnapshotV9,
  migrateWorkspaceSnapshotV8,
  parseWorkspaceSnapshotV9,
  removeWorkspaceSnapshot,
  saveWorkspaceSnapshotV9,
  serializeWorkspaceSnapshotV9,
  type WorkspaceStorage,
} from '../src/workspace/workspace-persistence';
import {
  INCIDENCE_WORKSPACE_STORAGE_KEY as V8,
  TANGENCY_WORKSPACE_STORAGE_KEY as V9,
  type WorkspaceSnapshotV9,
} from '../src/workspace/workspace-types';
import { incidenceSnapshot } from './incidence-fixtures';

function tangencySnapshot(): WorkspaceSnapshotV9 {
  const request = JSON.parse(
    readFileSync(
      new URL('../../fixtures/cad-engine/v10/tangent-endpoint.json', import.meta.url),
      'utf8',
    ),
  );
  const document = request.command.document;
  const node = createWorkspaceSketchNodeV6(document.sketches[0]);
  const editor = {
    ...createDefaultWorkspaceSketchEditor([node]),
    loadedSketchId: node.id,
    selection: [{ entityId: 'arc', target: 'start' }],
    selectedConstraintId: 'tangent',
  };
  return parseWorkspaceSnapshotV9({
    workspaceVersion: 9,
    document,
    graph: [{ id: node.id, type: node.type, name: node.name, dependencies: [] }],
    activeSketchId: node.id,
    selectedNodeId: node.id,
    viewportMode: 'sketch',
    sketchEditors: { [node.id]: editor },
    nextSketchSequence: 4,
    nextFeatureSequence: 6,
    bodyVisibility: {},
  });
}

class Storage implements WorkspaceStorage {
  readonly values = new Map<string, string>();
  readonly operations: string[] = [];
  corruptV9Readback = false;
  getItem(key: string): string | null {
    this.operations.push('get:' + key);
    if (key === V9 && this.corruptV9Readback && this.values.has(key)) return '{';
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.operations.push('set:' + key);
    this.values.set(key, value);
  }
  removeItem(key: string): void {
    this.operations.push('remove:' + key);
    this.values.delete(key);
  }
}

test('v8 to v9 preserves source/graph/editor state and creates no Tangent', () => {
  const original = incidenceSnapshot();
  const editor = original.sketchEditors[original.activeSketchId!];
  editor.selection = [{ entityId: 'arc', target: 'end' }];
  editor.selectedConstraintId = original.document.sketches[0].constraints[0].id;
  const before = JSON.stringify(original);
  const migrated = migrateWorkspaceSnapshotV8(original);
  assert.equal(JSON.stringify(original), before);
  assert.equal(migrated.workspaceVersion, 9);
  assert.equal(migrated.document.documentVersion, 6);
  assert.deepEqual(migrated.document.sketches, original.document.sketches);
  assert.deepEqual(migrated.document.features, original.document.features);
  assert.deepEqual(migrated.graph, original.graph);
  assert.deepEqual(migrated.sketchEditors, original.sketchEditors);
  assert.deepEqual(migrated.bodyVisibility, original.bodyVisibility);
  assert.equal(migrated.nextSketchSequence, original.nextSketchSequence);
  assert.equal(migrated.nextFeatureSequence, original.nextFeatureSequence);
  assert.equal(migrated.activeSketchId, original.activeSketchId);
  assert.deepEqual(migrateWorkspaceSnapshotV8(original), migrated);
  assert.ok(migrated.document.sketches.every((sketch) =>
    sketch.constraints.every((constraint) => constraint.type !== 'tangent'),
  ));
});

test('v9 Tangent and constraint selection serialize source only and round trip', () => {
  const snapshot = tangencySnapshot();
  const serialized = serializeWorkspaceSnapshotV9(snapshot);
  const parsed = parseWorkspaceSnapshotV9(JSON.parse(serialized));
  assert.deepEqual(parsed, snapshot);
  assert.equal(parsed.sketchEditors['tangent-sketch'].selectedConstraintId, 'tangent');
  assert.deepEqual(parsed.sketchEditors['tangent-sketch'].selection, [
    { entityId: 'arc', target: 'start' },
  ]);
  assert.equal(parsed.document.sketches[0].constraints[4].type, 'tangent');
  assert.ok(!/"(?:solver|points|mesh|evaluation|history|solvedSketches|featureResults|bodies)":/.test(serialized));
  for (const key of ['solver', 'points', 'mesh', 'history', 'evaluation']) {
    assert.throws(() => parseWorkspaceSnapshotV9({ ...snapshot, [key]: [] }));
  }
  const extra = structuredClone(snapshot) as unknown as Record<string, unknown>;
  extra.unexpected = true;
  assert.throws(() => parseWorkspaceSnapshotV9(extra));
});

test('v8 to v9 migration performs verified readback before deleting v8', () => {
  const original = incidenceSnapshot();
  const storage = new Storage();
  const bytes = JSON.stringify(original);
  storage.values.set(V8, bytes);
  const migrated = loadWorkspaceSnapshotV9(storage);
  assert.ok(migrated.snapshot);
  assert.equal(migrated.migratedFromV8, true);
  assert.deepEqual(migrated.snapshot!.document.sketches, original.document.sketches);
  assert.ok(storage.values.has(V9));
  assert.ok(!storage.values.has(V8));
  assert.ok(
    storage.operations.lastIndexOf('get:' + V9) < storage.operations.indexOf('remove:' + V8),
  );
});

test('failed v9 readback preserves v8 authority and never silently downgrades corrupt v9', () => {
  const original = incidenceSnapshot();
  const storage = new Storage();
  const bytes = JSON.stringify(original);
  storage.values.set(V8, bytes);
  storage.corruptV9Readback = true;
  const migrated = loadWorkspaceSnapshotV9(storage);
  assert.ok(migrated.error);
  assert.equal(storage.values.get(V8), bytes);
  assert.ok(!storage.values.has(V9));

  const broken = new Storage();
  broken.values.set(V8, bytes);
  broken.values.set(V9, '{');
  assert.ok(loadWorkspaceSnapshotV9(broken).error);
  assert.ok(!broken.operations.includes('get:' + V8));
  assert.equal(broken.values.get(V9), '{');
  removeWorkspaceSnapshot(broken);
  assert.equal(broken.values.size, 0);
});

test('v9 save uses only its storage key without modifying legacy v8', () => {
  const snapshot = tangencySnapshot();
  const storage = new Storage();
  storage.values.set(V8, 'retained-v8-data');
  saveWorkspaceSnapshotV9(storage, snapshot);
  assert.equal(storage.values.get(V8), 'retained-v8-data');
  assert.deepEqual(parseWorkspaceSnapshotV9(
    JSON.parse(storage.values.get(V9) as string),
  ), snapshot);
});
