import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRectangleWorkspaceSnapshot } from '../src/workspace/canonical-document';
import {
  migrateWorkspaceSnapshotV3,
  migrateWorkspaceSnapshotV4,
  migrateWorkspaceSnapshotV5,
  migrateWorkspaceSnapshotV6,
  migrateWorkspaceSnapshotV7,
  parseWorkspaceSnapshotV8,
  serializeWorkspaceSnapshotV8,
  loadWorkspaceSnapshotV8,
  removeWorkspaceSnapshot,
  type WorkspaceStorage,
} from '../src/workspace/workspace-persistence';
import {
  INCIDENCE_WORKSPACE_STORAGE_KEY as V8,
  RADIAL_WORKSPACE_STORAGE_KEY as V7,
} from '../src/workspace/workspace-types';
import { SketchEditorController } from '../src/sketch/sketch-editor-controller';
import { incidenceSnapshot } from './incidence-fixtures';

const legacy = () =>
  migrateWorkspaceSnapshotV6(
    migrateWorkspaceSnapshotV5(
      migrateWorkspaceSnapshotV4(migrateWorkspaceSnapshotV3(createRectangleWorkspaceSnapshot()))
    )
  );
class Storage implements WorkspaceStorage {
  values = new Map<string, string>();
  operations: string[] = [];
  corrupt = false;
  getItem(k: string) {
    this.operations.push('get:' + k);
    return this.corrupt && k === V8 && this.values.has(k) ? '{' : (this.values.get(k) ?? null);
  }
  setItem(k: string, v: string) {
    this.operations.push('set:' + k);
    this.values.set(k, v);
  }
  removeItem(k: string) {
    this.operations.push('remove:' + k);
    this.values.delete(k);
  }
}
test('v7 exact line endpoints migrate in source order with deterministic collision-safe explicit constraints', () => {
  const old = legacy();
  const sketch = old.document.sketches[0];
  sketch.entities.push(
    { type: 'line', id: 'constraint-1', start: { x: -0, y: 0 }, end: { x: -1, y: -1 } },
    { type: 'line', id: 'near', start: { x: 1e-12, y: 0 }, end: { x: -2, y: -2 } },
    { type: 'circle', id: 'center-only', center: { x: 0, y: 0 }, radius: 2 },
    { type: 'arc', id: 'arc-only', center: { x: 0, y: 0 }, radius: 2, startAngle: 0, endAngle: 1 }
  );
  const before = JSON.stringify(old);
  const a = migrateWorkspaceSnapshotV7(old),
    b = migrateWorkspaceSnapshotV7(old);
  assert.equal(JSON.stringify(old), before);
  assert.deepEqual(a, b);
  assert.equal(a.document.documentVersion, 5);
  const relations = a.document.sketches[0].constraints.filter((c) => c.type === 'coincident');
  assert.equal(relations.length, 5);
  assert.deepEqual(relations[0].first, { entityId: 'line-1', point: 'start' });
  assert.deepEqual(relations[0].second, { entityId: 'line-4', point: 'end' });
  assert.deepEqual(relations[1].second, { entityId: 'constraint-1', point: 'start' });
  assert.ok(
    relations.every(
      (c) =>
        c.id !== 'constraint-1' && !['near', 'center-only', 'arc-only'].includes(c.second.entityId)
    )
  );
  assert.equal(new Set(relations.map((c) => c.id)).size, 5);
});
test('v8 migration verifies readback before removing v7 and corruption preserves source', () => {
  for (const corrupt of [false, true]) {
    const storage = new Storage();
    const source = JSON.stringify(legacy());
    storage.values.set(V7, source);
    storage.corrupt = corrupt;
    const result = loadWorkspaceSnapshotV8(storage);
    if (corrupt) {
      assert.ok(result.error);
      assert.equal(storage.values.get(V7), source);
      assert.ok(!storage.values.has(V8));
    } else {
      assert.ok(result.snapshot);
      assert.ok(storage.values.has(V8));
      assert.ok(!storage.values.has(V7));
      assert.ok(
        storage.operations.lastIndexOf('get:' + V8) < storage.operations.indexOf('remove:' + V7)
      );
    }
  }
});
test('corrupt current v8 never falls back to legacy and clear removes both versions', () => {
  const storage = new Storage();
  storage.values.set(V7, JSON.stringify(legacy()));
  storage.values.set(V8, '{');
  assert.ok(loadWorkspaceSnapshotV8(storage).error);
  assert.ok(!storage.operations.includes('get:' + V7));
  removeWorkspaceSnapshot(storage);
  assert.equal(storage.values.size, 0);
});
test('source-only v8 retains incidence, endpoint selection, metadata and rejects injected authority', () => {
  const snapshot = incidenceSnapshot();
  const editor = snapshot.sketchEditors[snapshot.activeSketchId!];
  editor.selection = [{ entityId: 'arc', target: 'end' }];
  editor.selectedConstraintId = snapshot.document.sketches[0].constraints[0].id;
  const serialized = serializeWorkspaceSnapshotV8(snapshot);
  assert.deepEqual(parseWorkspaceSnapshotV8(JSON.parse(serialized)), snapshot);
  assert.ok(!/"(?:solver|points|mesh|evaluation|history)":/.test(serialized));
  for (const key of ['solver', 'mesh', 'points', 'history'])
    assert.throws(() => parseWorkspaceSnapshotV8({ ...snapshot, [key]: [] }));
});
test('explicit editor selection rejects invalid incidence without consuming IDs and creates arc distance/fixed constraints', () => {
  const source = incidenceSnapshot().document.sketches[0];
  const editor = new SketchEditorController({
    topologyMode: 'explicit',
    entities: source.entities,
  });
  const before = editor.getSnapshot().nextConstraintSequence;
  editor.setSelection([
    { entityId: 'arc', target: 'start' },
    { entityId: 'diameter', target: 'entity' },
  ]);
  assert.equal(editor.incidenceAvailability('point-on-line').enabled, true);
  assert.equal(editor.incidenceAvailability('coincident').enabled, false);
  assert.throws(() => editor.createIncidenceConstraint('coincident'));
  assert.equal(editor.getSnapshot().nextConstraintSequence, before);
  assert.equal(editor.createIncidenceConstraint('point-on-line').type, 'point-on-line');
  editor.setSelection([{ entityId: 'arc', target: 'start' }]);
  const fixed = editor.createFixedPointConstraint();
  assert.equal(fixed.type, 'fixed-point');
  editor.setSelection([
    { entityId: 'arc', target: 'start' },
    { entityId: 'arc', target: 'end' },
  ]);
  assert.equal(editor.createDistanceConstraint().type, 'distance');
});
test('explicit rectangle connections are one transaction and equal coordinates do not create attachments', () => {
  const editor = new SketchEditorController({ topologyMode: 'explicit' });
  const lines = editor.createRectangle({ x: 0, y: 0 }, { x: 4, y: 3 });
  assert.equal(editor.getConstraints().length, 4);
  editor.undo();
  assert.equal(editor.getEntities().length, 0);
  editor.redo();
  const loose = editor.createLine({ x: 0, y: 0 }, { x: -1, y: 0 });
  editor.movePoint(lines[0].id, 'start', { x: 0, y: 1 });
  const entities = editor.getEntities();
  const independent = entities.find((e) => e.id === loose.id);
  assert.ok(independent?.type === 'line');
  assert.equal(independent.start.y, 0);
  const linked = entities.find((e) => e.id === lines[3].id);
  assert.ok(linked?.type === 'line');
  assert.equal(linked.end.y, 1);
});

test('production canvas arc hits select solver-owned start/end roles', () => {
  const arc = incidenceSnapshot().document.sketches[0].entities.find(entity => entity.type === 'arc')!;
  const editor = new SketchEditorController({topologyMode:'explicit',entities:[arc],viewport:{width:400,height:400}});
  assert.deepEqual(editor.selectAt({x:300,y:200},false),{entityId:'arc',target:'start'});
  const constraint=editor.createFixedPointConstraint();
  assert.equal(constraint.type,'fixed-point');
  if(constraint.type==='fixed-point')assert.deepEqual(constraint.point,{entityId:'arc',point:'start'});
});
