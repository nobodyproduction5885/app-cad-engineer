import assert from 'node:assert/strict';
import type { SketchEntityV1, SketchV1 } from '../src/engine/cad-contract';
import { worldToScreen } from '../src/sketch/sketch-camera';
import { SketchEditorController } from '../src/sketch/sketch-editor-controller';

let passed = 0;
function test(name: string, callback: () => void): void {
  callback();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

const viewport = { width: 800, height: 600 };
const rectangle: SketchEntityV1[] = [
  { type: 'line', id: 'line-1', start: { x: 0, y: 0 }, end: { x: 4, y: 0 } },
  { type: 'line', id: 'line-2', start: { x: 4, y: 0 }, end: { x: 4, y: 3 } },
  { type: 'line', id: 'line-3', start: { x: 4, y: 3 }, end: { x: 0, y: 3 } },
  { type: 'line', id: 'line-4', start: { x: 0, y: 3 }, end: { x: 0, y: 0 } },
];
const sketch: SketchV1 = {
  id: 'sketch-1', name: 'Rectangle', plane: 'xy', entities: rectangle, constraints: [],
};

test('normalized rectangle creates four counterclockwise lines in one transaction', () => {
  const controller = new SketchEditorController();
  controller.createRectangle({ x: 4, y: 3 }, { x: 0, y: 0 });
  assert.deepEqual(controller.getEntities(), rectangle);
  assert.equal(controller.getSnapshot().canUndo, true);
  assert.equal(controller.undo(), true);
  assert.equal(controller.getEntities().length, 0);
  assert.equal(controller.redo(), true);
  assert.deepEqual(controller.getEntities(), rectangle);
});

test('line circle and arc use one shared deterministic allocator', () => {
  const controller = new SketchEditorController();
  assert.equal(controller.createLine({ x: 0, y: 0 }, { x: 1, y: 0 }).id, 'line-1');
  assert.equal(controller.createCircle({ x: 0, y: 0 }, { x: 0, y: 2 }).id, 'circle-2');
  assert.equal(controller.createArc({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }).id, 'arc-3');
  assert.equal(controller.getSnapshot().nextEntitySequence, 4);
});

test('radial authoring enforces whole-curve selection, stable reuse, mode, and selection order', () => {
  const curves: SketchEntityV1[] = [
    { type: 'circle', id: 'circle-1', center: { x: 0, y: 0 }, radius: 3 },
    { type: 'circle', id: 'circle-2', center: { x: 4, y: 0 }, radius: 2 },
    {
      type: 'arc', id: 'arc-3', center: { x: 8, y: 0 }, radius: 1.5,
      startAngle: 0.25, endAngle: 2.5,
    },
  ];
  const controller = new SketchEditorController({
    entities: curves,
    sourceIdentity: { id: 'sketch-radial', name: 'Radial' },
  });
  controller.setSelection([{ entityId: 'circle-1', target: 'center' }]);
  assert.throws(() => controller.createRadialDimensionConstraint('radius'), /whole-entity/u);

  controller.setSelection([{ entityId: 'circle-1', target: 'entity' }]);
  const radius = controller.createRadialDimensionConstraint('radius');
  assert.deepEqual(radius, {
    type: 'radial-dimension', id: 'constraint-1', curveId: 'circle-1',
    mode: 'radius', value: 3,
  });
  const afterRadius = controller.getSnapshot();
  const reused = controller.createRadialDimensionConstraint('radius');
  assert.equal(reused.id, radius.id);
  assert.equal(controller.getConstraints().length, 1);
  assert.equal(controller.getSnapshot().sourceRevision, afterRadius.sourceRevision);

  const diameter = controller.createRadialDimensionConstraint('diameter');
  assert.deepEqual(diameter, {
    type: 'radial-dimension', id: 'constraint-2', curveId: 'circle-1',
    mode: 'diameter', value: 6,
  });
  assert.equal(controller.editRadialDimensionConstraint(diameter.id, 8), true);
  const edited = controller.getConstraints().find((constraint) => constraint.id === diameter.id);
  assert.deepEqual(edited, { ...diameter, value: 8 });
  const beforeInvalid = JSON.stringify(controller.getConstraints());
  assert.throws(() => controller.editRadialDimensionConstraint(diameter.id, 0), /positive/u);
  assert.equal(JSON.stringify(controller.getConstraints()), beforeInvalid);

  controller.setSelection([
    { entityId: 'arc-3', target: 'entity' },
    { entityId: 'circle-2', target: 'entity' },
  ]);
  const equal = controller.createEqualRadiusConstraint();
  assert.deepEqual(equal, {
    type: 'equal-radius', id: 'constraint-3',
    firstCurveId: 'arc-3', secondCurveId: 'circle-2',
  });
  const concentric = controller.createConcentricConstraint();
  assert.deepEqual(concentric, {
    type: 'concentric', id: 'constraint-4',
    firstCurveId: 'arc-3', secondCurveId: 'circle-2',
  });
});

test('ambiguous matching radial dimensions fail closed without source mutation', () => {
  const controller = new SketchEditorController({
    entities: [{ type: 'circle', id: 'circle-1', center: { x: 0, y: 0 }, radius: 3 }],
    constraints: [
      { type: 'radial-dimension', id: 'constraint-1', curveId: 'circle-1', mode: 'radius', value: 3 },
      { type: 'radial-dimension', id: 'constraint-2', curveId: 'circle-1', mode: 'radius', value: 3 },
    ],
    sourceIdentity: { id: 'sketch-radial', name: 'Radial' },
  });
  controller.setSelection([{ entityId: 'circle-1', target: 'entity' }]);
  const before = controller.exportSource();
  assert.throws(
    () => controller.createRadialDimensionConstraint('radius'),
    /ambiguous radius constraints.*constraint-1.*constraint-2/u,
  );
  assert.deepEqual(controller.exportSource(), before);
});

test('curve deletion cascades radial relations and undo restores stable IDs', () => {
  const controller = new SketchEditorController({
    entities: [
      { type: 'circle', id: 'circle-1', center: { x: 0, y: 0 }, radius: 3 },
      { type: 'circle', id: 'circle-2', center: { x: 4, y: 0 }, radius: 2 },
    ],
    sourceIdentity: { id: 'sketch-radial', name: 'Radial' },
  });
  controller.setSelection([{ entityId: 'circle-1', target: 'entity' }]);
  controller.createRadialDimensionConstraint('radius');
  controller.setSelection([
    { entityId: 'circle-1', target: 'entity' },
    { entityId: 'circle-2', target: 'entity' },
  ]);
  controller.createEqualRadiusConstraint();
  controller.createConcentricConstraint();
  controller.setSelection([{ entityId: 'circle-1', target: 'entity' }]);
  assert.equal(controller.deleteSelection(), true);
  assert.equal(controller.getConstraints().length, 0);
  assert.equal(controller.undo(), true);
  assert.deepEqual(controller.getConstraints().map((constraint) => constraint.id), [
    'constraint-1', 'constraint-2', 'constraint-3',
  ]);
});

test('line-relation authoring uses exact line selections and one transaction per action', () => {
  const controller = new SketchEditorController({ entities: rectangle, viewport });
  controller.setSelection([{ entityId: 'line-1', target: 'entity' }]);
  assert.equal(controller.createHorizontalConstraint().type, 'horizontal');
  controller.setSelection([{ entityId: 'line-2', target: 'entity' }]);
  assert.equal(controller.createVerticalConstraint().type, 'vertical');
  assert.equal(controller.createLineLengthConstraint().type, 'distance');
  controller.setSelection([
    { entityId: 'line-1', target: 'entity' },
    { entityId: 'line-2', target: 'entity' },
  ]);
  assert.equal(controller.createParallelConstraint().type, 'parallel');
  assert.equal(controller.createPerpendicularConstraint().type, 'perpendicular');
  assert.equal(controller.createEqualLengthConstraint().type, 'equal-length');
  const angle = controller.createAngleConstraint(Math.PI / 3);
  assert.equal(angle.type, 'angle');
  if (angle.type === 'angle') assert.equal(angle.value, Math.PI / 3);
  assert.equal(controller.editAngleConstraint(angle.id, -Math.PI / 4), true);
  assert.equal(controller.getConstraints().at(-1)?.type, 'angle');
  assert.throws(() => controller.createAngleConstraint(Math.PI), /strictly between/u);
  controller.setSelection([{ entityId: 'line-1', target: 'start' }]);
  assert.throws(() => controller.createHorizontalConstraint(), /whole-entity/u);
  const count = controller.getConstraints().length;
  assert.equal(controller.undo(), true);
  assert.equal(controller.getConstraints().length, count);
  assert.equal(controller.deleteConstraint(angle.id), true);
  assert.equal(controller.getConstraints().some((constraint) => constraint.id === angle.id), false);
});

test('exact angle no-op preserves source bits and intentional edit advances once', () => {
  const controller = new SketchEditorController({ entities: rectangle, viewport });
  controller.setSelection([
    { entityId: 'line-1', target: 'entity' },
    { entityId: 'line-2', target: 'entity' },
  ]);
  const originalRadians = 0.1234567890123456;
  const angle = controller.createAngleConstraint(originalRadians);
  const afterCreate = controller.getSnapshot();
  assert.equal(controller.editAngleConstraint(angle.id, originalRadians), false);
  const afterNoOp = controller.getSnapshot();
  const unchanged = controller.getConstraints().find((constraint) => constraint.id === angle.id);
  assert.equal(unchanged?.type, 'angle');
  assert.ok(unchanged?.type === 'angle' && Object.is(unchanged.value, originalRadians));
  assert.equal(afterNoOp.sourceRevision, afterCreate.sourceRevision);
  assert.equal(afterNoOp.nextConstraintSequence, afterCreate.nextConstraintSequence);
  assert.equal(controller.editAngleConstraint(angle.id, Math.PI / 7), true);
  const afterEdit = controller.getSnapshot();
  const edited = controller.getConstraints().find((constraint) => constraint.id === angle.id);
  assert.equal(edited?.type, 'angle');
  assert.ok(edited?.type === 'angle' && Object.is(edited.value, Math.PI / 7));
  assert.equal(afterEdit.sourceRevision, afterCreate.sourceRevision + 1);
});

test('line length creates once, reuses its stable ID, and keeps undo redo coherent', () => {
  const controller = new SketchEditorController({ entities: rectangle, viewport });
  controller.setSelection([{ entityId: 'line-1', target: 'entity' }]);
  const before = controller.getSnapshot();
  const created = controller.createLineLengthConstraint();
  assert.equal(created.type, 'distance');
  assert.equal(created.id, 'constraint-1');
  assert.equal(controller.getSnapshot().sourceRevision, before.sourceRevision + 1);
  assert.equal(controller.getSnapshot().nextConstraintSequence, 2);
  const afterCreate = controller.getSnapshot();
  const reused = controller.createLineLengthConstraint();
  assert.equal(reused.id, created.id);
  assert.equal(controller.getConstraints().length, 1);
  assert.equal(controller.getSnapshot().selectedConstraintId, created.id);
  assert.equal(controller.getSnapshot().sourceRevision, afterCreate.sourceRevision);
  assert.equal(controller.getSnapshot().nextConstraintSequence, afterCreate.nextConstraintSequence);
  assert.equal(controller.undo(), true);
  assert.equal(controller.getConstraints().length, 0);
  assert.equal(controller.redo(), true);
  assert.deepEqual(controller.getConstraints(), [created]);
});

test('line length recognizes reversed endpoint storage and preserves its target', () => {
  const controller = new SketchEditorController({
    entities: rectangle,
    constraints: [{
      type: 'distance', id: 'constraint-7',
      first: { entityId: 'line-1', point: 'end' },
      second: { entityId: 'line-1', point: 'start' },
      value: 9,
    }],
    viewport,
  });
  controller.setSelection([{ entityId: 'line-1', target: 'entity' }]);
  const before = controller.getSnapshot();
  const reused = controller.createLineLengthConstraint();
  assert.equal(reused.id, 'constraint-7');
  assert.equal(reused.type === 'distance' && reused.value, 9);
  assert.equal(controller.getSnapshot().sourceRevision, before.sourceRevision);
  assert.equal(controller.getSnapshot().nextConstraintSequence, before.nextConstraintSequence);
});

test('line length ignores unrelated distances and allocates one new driving dimension', () => {
  const unrelated = {
    type: 'distance' as const,
    id: 'constraint-1',
    first: { entityId: 'line-1', point: 'start' as const },
    second: { entityId: 'line-2', point: 'end' as const },
    value: 5,
  };
  const controller = new SketchEditorController({ entities: rectangle, constraints: [unrelated], viewport });
  controller.setSelection([{ entityId: 'line-1', target: 'entity' }]);
  const created = controller.createLineLengthConstraint();
  assert.equal(created.id, 'constraint-2');
  assert.equal(created.type === 'distance' && created.value, 4);
  assert.deepEqual(controller.getConstraints(), [unrelated, created]);
});

test('ambiguous line lengths fail without mutating source allocator selection or history', () => {
  const controller = new SketchEditorController({
    entities: rectangle,
    constraints: [
      {
        type: 'distance', id: 'constraint-3',
        first: { entityId: 'line-1', point: 'start' },
        second: { entityId: 'line-1', point: 'end' }, value: 4,
      },
      {
        type: 'distance', id: 'constraint-9',
        first: { entityId: 'line-1', point: 'end' },
        second: { entityId: 'line-1', point: 'start' }, value: 6,
      },
    ],
    viewport,
  });
  controller.setSelection([{ entityId: 'line-1', target: 'entity' }]);
  const before = controller.getSnapshot();
  assert.throws(
    () => controller.createLineLengthConstraint(),
    /Line 'line-1' has ambiguous length constraints: 'constraint-3', 'constraint-9'\./u,
  );
  assert.deepEqual(controller.getSnapshot(), before);
});

test('invalid creation and cancelled tools do not mutate geometry or history', () => {
  const controller = new SketchEditorController({ viewport });
  assert.throws(() => controller.createRectangle({ x: 0, y: 0 }, { x: 0, y: 2 }), /positive width/u);
  assert.equal(controller.getSnapshot().nextEntitySequence, 1);
  controller.setTool('line');
  controller.addToolPoint(worldToScreen({ x: 0, y: 0 }, controller.getSnapshot().camera, viewport));
  controller.cancel();
  assert.equal(controller.getEntities().length, 0);
  assert.equal(controller.getSnapshot().canUndo, false);
});

test('loading preserves source identity and adoption after save does not reset history', () => {
  const controller = new SketchEditorController({ viewport });
  controller.createLine({ x: 0, y: 0 }, { x: 1, y: 0 });
  controller.adoptSourceIdentity({ id: 'sketch-1', name: 'Sketch 1' });
  assert.equal(controller.exportSource().sourceIdentity?.id, 'sketch-1');
  assert.equal(controller.getSnapshot().canUndo, true);
  controller.loadSketch(sketch);
  assert.deepEqual(controller.getSnapshot().sourceIdentity, { id: 'sketch-1', name: 'Rectangle' });
  assert.equal(controller.getSnapshot().canUndo, false);
});

test('same-ID source-name synchronization preserves complete editor state and undo/redo history', () => {
  const controller = new SketchEditorController({
    entities: rectangle,
    sourceIdentity: { id: 'sketch-1', name: 'Rectangle' },
    viewport,
  });
  controller.setCamera({ center: { x: 11, y: -7 }, pixelsPerMillimeter: 37 });
  controller.setTool('arc');
  controller.setSelection([{ entityId: 'line-1', target: 'start' }]);
  const fixed = controller.createFixedPointConstraint();
  controller.selectConstraint(fixed.id);
  controller.editFixedPointConstraint(fixed.id, { x: 1, y: 2 });
  assert.equal(controller.undo(), true);
  const before = controller.getSnapshot();
  assert.equal(before.canUndo, true);
  assert.equal(before.canRedo, true);

  controller.synchronizeSourceIdentity({ id: 'sketch-1', name: 'Renamed rectangle' });
  const renamed = controller.getSnapshot();
  assert.deepEqual(renamed.sourceIdentity, { id: 'sketch-1', name: 'Renamed rectangle' });
  assert.deepEqual(renamed.entities, before.entities);
  assert.deepEqual(renamed.constraints, before.constraints);
  assert.deepEqual(renamed.selection, before.selection);
  assert.equal(renamed.selectedConstraintId, before.selectedConstraintId);
  assert.deepEqual(renamed.camera, before.camera);
  assert.equal(renamed.activeTool, before.activeTool);
  assert.equal(renamed.nextEntitySequence, before.nextEntitySequence);
  assert.equal(renamed.nextConstraintSequence, before.nextConstraintSequence);
  assert.equal(renamed.sourceRevision, before.sourceRevision);
  assert.equal(renamed.canUndo, true);
  assert.equal(renamed.canRedo, true);
  assert.equal(controller.getPersistentState().loadedSketchId, 'sketch-1');

  assert.throws(
    () => controller.synchronizeSourceIdentity({ id: 'sketch-2', name: 'Wrong source' }),
    /cannot be synchronized/u,
  );
  assert.deepEqual(controller.getSnapshot().sourceIdentity, {
    id: 'sketch-1',
    name: 'Renamed rectangle',
  });
  assert.equal(controller.redo(), true);
  assert.deepEqual(controller.getSnapshot().sourceIdentity, {
    id: 'sketch-1',
    name: 'Renamed rectangle',
  });
});

test('select hover updates from pointer motion and empty primary click clears selection', () => {
  const controller = new SketchEditorController({ entities: rectangle, viewport });
  const endpoint = worldToScreen({ x: 0, y: 0 }, controller.getSnapshot().camera, viewport);
  controller.updatePointer(endpoint);
  assert.deepEqual(controller.getSnapshot().hover, { entityId: 'line-1', target: 'start' });
  controller.selectAt(endpoint, false);
  assert.equal(controller.getSnapshot().selection.length, 1);
  controller.beginPointer({ x: 5, y: 5 });
  assert.deepEqual(controller.getSnapshot().selection, []);
});

test('dragging an exact connected endpoint moves the whole endpoint group once', () => {
  const controller = new SketchEditorController({ entities: rectangle, viewport });
  const camera = controller.getSnapshot().camera;
  const start = worldToScreen({ x: 4, y: 0 }, camera, viewport);
  const end = worldToScreen({ x: 5, y: 1 }, camera, viewport);
  assert.equal(controller.beginDrag(start), true);
  controller.updateDrag(end);
  assert.equal(controller.endDrag(), true);
  const entities = controller.getEntities();
  assert.equal(entities[0].type, 'line');
  assert.equal(entities[1].type, 'line');
  if (entities[0].type === 'line' && entities[1].type === 'line') {
    assert.deepEqual(entities[0].end, { x: 5, y: 1 });
    assert.deepEqual(entities[1].start, { x: 5, y: 1 });
  }
  assert.equal(controller.undo(), true);
  assert.deepEqual(controller.getEntities(), rectangle);
});

test('an invalid final control drag restores source and releases drag authority', () => {
  const circle: SketchEntityV1 = {
    type: 'circle', id: 'circle-1', center: { x: 0, y: 0 }, radius: 1,
  };
  const controller = new SketchEditorController({ entities: [circle], viewport });
  const camera = controller.getSnapshot().camera;
  const radiusHandle = worldToScreen({ x: 1, y: 0 }, camera, viewport);
  const center = worldToScreen({ x: 0, y: 0 }, camera, viewport);

  assert.equal(controller.beginDrag(radiusHandle), true);
  assert.throws(() => controller.endDrag(center), /positive/u);
  assert.deepEqual(controller.getEntities(), [circle]);
  assert.equal(controller.getSnapshot().gesture, undefined);
  assert.equal(controller.getSnapshot().canUndo, false);

  controller.updatePointer(worldToScreen({ x: 2, y: 0 }, camera, viewport));
  assert.deepEqual(controller.getEntities(), [circle]);
  assert.equal(controller.endDrag(), false);
});

test('near but non-identical endpoints are never merged during direct movement', () => {
  const entities = structuredClone(rectangle);
  assert.equal(entities[1].type, 'line');
  if (entities[1].type === 'line') entities[1].start.x += 1e-12;
  const controller = new SketchEditorController({ entities, viewport });
  controller.movePoint('line-1', 'end', { x: 5, y: 1 });
  const moved = controller.getEntities();
  assert.equal(moved[1].type, 'line');
  if (moved[1].type === 'line') assert.notDeepEqual(moved[1].start, { x: 5, y: 1 });
});

test('multi-entity translation is one undoable transaction', () => {
  const controller = new SketchEditorController({ entities: rectangle, viewport });
  controller.setSelection([
    { entityId: 'line-1', target: 'entity' },
    { entityId: 'line-2', target: 'entity' },
  ]);
  assert.equal(controller.translateSelection({ x: 2, y: -1 }), true);
  assert.equal(controller.undo(), true);
  assert.deepEqual(controller.getEntities(), rectangle);
});

test('endpoint nudge moves the exact connected group and preserves readiness', () => {
  const controller = new SketchEditorController({ entities: rectangle });
  controller.setSelection([{ entityId: 'line-1', target: 'end' }]);
  assert.equal(controller.nudgeSelection(1, 1), true);
  const entities = controller.getEntities();
  assert.equal(entities[0].type, 'line');
  assert.equal(entities[1].type, 'line');
  if (entities[0].type === 'line' && entities[1].type === 'line') {
    assert.deepEqual(entities[0].end, { x: 5, y: 1 });
    assert.deepEqual(entities[1].start, { x: 5, y: 1 });
  }
  assert.equal(controller.getSnapshot().profileDiagnostic.code, 'supported-closed-line-loop');
  assert.equal(controller.undo(), true);
  assert.deepEqual(controller.getEntities(), rectangle);
});

test('circle and arc control nudges use target-specific geometry semantics', () => {
  const controller = new SketchEditorController();
  const circle = controller.createCircle({ x: 0, y: 0 }, { x: 1, y: 0 });
  const arc = controller.createArc({ x: 0, y: 0 }, { x: 2, y: 0 }, { x: -2, y: 0 });

  controller.setSelection([{ entityId: circle.id, target: 'radius' }]);
  controller.nudgeSelection(1, 0);
  let circleEntity = controller.getEntities().find((entity) => entity.id === circle.id);
  assert.equal(circleEntity?.type, 'circle');
  if (circleEntity?.type === 'circle') assert.equal(circleEntity.radius, 2);
  controller.undo();

  controller.setSelection([{ entityId: arc.id, target: 'radius' }]);
  controller.nudgeSelection(0, 1);
  let arcEntity = controller.getEntities().find((entity) => entity.id === arc.id);
  assert.equal(arcEntity?.type, 'arc');
  if (arcEntity?.type === 'arc') assert.equal(arcEntity.radius, 3);
  controller.undo();

  controller.setSelection([{ entityId: arc.id, target: 'arc-start' }]);
  controller.nudgeSelection(0, 2);
  arcEntity = controller.getEntities().find((entity) => entity.id === arc.id);
  assert.equal(arcEntity?.type, 'arc');
  if (arcEntity?.type === 'arc') {
    assert.equal(arcEntity.radius, 2);
    assert.ok(Math.abs(arcEntity.startAngle - Math.PI / 4) < 1e-12);
    assert.equal(arcEntity.endAngle, Math.PI);
  }
});

test('compatible center and handle nudges are deterministic without double movement', () => {
  const controller = new SketchEditorController();
  const circle = controller.createCircle({ x: 0, y: 0 }, { x: 2, y: 0 });
  controller.setSelection([
    { entityId: circle.id, target: 'radius' },
    { entityId: circle.id, target: 'center' },
  ]);
  controller.nudgeSelection({ x: 3, y: -2 });
  const entity = controller.getEntities()[0];
  assert.equal(entity.type, 'circle');
  if (entity.type === 'circle') {
    assert.deepEqual(entity.center, { x: 3, y: -2 });
    assert.equal(entity.radius, 2);
  }
  assert.equal(controller.undo(), true);
  assert.deepEqual(controller.getEntities()[0], circle);
});

test('numeric line length preserves the start anchor and direction', () => {
  const controller = new SketchEditorController({ entities: rectangle });
  controller.editLine('line-1', { length: 8 });
  const line = controller.getEntities()[0];
  assert.equal(line.type, 'line');
  if (line.type === 'line') {
    assert.deepEqual(line.start, { x: 0, y: 0 });
    assert.deepEqual(line.end, { x: 8, y: 0 });
  }
});

test('numeric line edits move exact connected endpoint groups in one transaction', () => {
  const controller = new SketchEditorController({ entities: rectangle });
  controller.editLine('line-1', { length: 5 });
  const entities = controller.getEntities();
  assert.equal(entities[0].type, 'line');
  assert.equal(entities[1].type, 'line');
  if (entities[0].type === 'line' && entities[1].type === 'line') {
    assert.deepEqual(entities[0].end, { x: 5, y: 0 });
    assert.deepEqual(entities[1].start, { x: 5, y: 0 });
  }
  assert.equal(controller.getSnapshot().profileDiagnostic.code, 'supported-closed-line-loop');
  assert.equal(controller.undo(), true);
  assert.deepEqual(controller.getEntities(), rectangle);
  assert.equal(controller.getSnapshot().canUndo, false);
});

test('invalid numeric circle and arc edits leave source and history unchanged', () => {
  const controller = new SketchEditorController();
  const circle = controller.createCircle({ x: 0, y: 0 }, { x: 1, y: 0 });
  const arc = controller.createArc({ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 0, y: 2 });
  const before = controller.getEntities();
  assert.throws(() => controller.editCircle(circle.id, { radius: 0 }), /positive/u);
  assert.throws(() => controller.editArc(arc.id, { radius: -1 }), /positive/u);
  assert.throws(() => controller.editArc(arc.id, { endAngle: 0 }), /non-zero/u);
  assert.deepEqual(controller.getEntities(), before);
});

test('arc radius start and end controls remain distinct', () => {
  const controller = new SketchEditorController({ viewport });
  const arc = controller.createArc({ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 0, y: 2 });
  controller.movePoint(arc.id, 'radius', { x: Math.SQRT2 * 2, y: Math.SQRT2 * 2 });
  let updated = controller.getEntities()[0];
  assert.equal(updated.type, 'arc');
  if (updated.type === 'arc') {
    assert.equal(updated.startAngle, 0);
    assert.equal(updated.endAngle, Math.PI / 2);
    assert.ok(Math.abs(updated.radius - 4) < 1e-12);
  }
  controller.movePoint(arc.id, 'arc-start', { x: 0, y: -4 });
  updated = controller.getEntities()[0];
  assert.equal(updated.type, 'arc');
  if (updated.type === 'arc') assert.equal(updated.startAngle, -Math.PI / 2);
});

test('deletion clears selection and undo restores exact IDs', () => {
  const controller = new SketchEditorController({ entities: rectangle });
  controller.setSelection([{ entityId: 'line-2', target: 'entity' }]);
  assert.equal(controller.deleteSelection(), true);
  assert.equal(controller.getEntities().some((entity) => entity.id === 'line-2'), false);
  assert.deepEqual(controller.getSnapshot().selection, []);
  controller.undo();
  assert.deepEqual(controller.getEntities(), rectangle);
});

test('allocator never reuses an undone committed ID', () => {
  const controller = new SketchEditorController();
  assert.equal(controller.createLine({ x: 0, y: 0 }, { x: 1, y: 0 }).id, 'line-1');
  controller.undo();
  assert.equal(controller.createLine({ x: 0, y: 0 }, { x: 2, y: 0 }).id, 'line-2');
});

test('constraint authoring uses deterministic IDs and one transaction per action', () => {
  const controller = new SketchEditorController({
    entities: rectangle,
    sourceIdentity: { id: 'sketch-1', name: 'Rectangle' },
  });
  controller.setSelection([{ entityId: 'line-1', target: 'start' }]);
  const fixed = controller.createFixedPointConstraint();
  assert.deepEqual(fixed, {
    type: 'fixed-point',
    id: 'constraint-1',
    point: { entityId: 'line-1', point: 'start' },
    position: { x: 0, y: 0 },
  });
  controller.setSelection([
    { entityId: 'line-1', target: 'start' },
    { entityId: 'line-1', target: 'end' },
  ]);
  const distance = controller.createDistanceConstraint();
  assert.equal(distance.id, 'constraint-2');
  assert.equal(distance.type, 'distance');
  if (distance.type === 'distance') assert.equal(distance.value, 4);
  assert.equal(controller.getSnapshot().nextConstraintSequence, 3);
  assert.equal(controller.undo(), true);
  assert.deepEqual(controller.getConstraints().map((constraint) => constraint.id), ['constraint-1']);
  assert.equal(controller.redo(), true);
  assert.deepEqual(
    controller.getConstraints().map((constraint) => constraint.id),
    ['constraint-1', 'constraint-2'],
  );
});

test('constraint validation and property edits fail without partial mutation', () => {
  const controller = new SketchEditorController({ entities: rectangle });
  const before = JSON.stringify(controller.exportSource());
  assert.throws(() => controller.createFixedPointConstraint(), /exactly one/u);
  assert.throws(() => controller.createDistanceConstraint(), /exactly two/u);
  assert.equal(JSON.stringify(controller.exportSource()), before);
  controller.setSelection([
    { entityId: 'line-1', target: 'start' },
    { entityId: 'line-1', target: 'end' },
  ]);
  const constraint = controller.createDistanceConstraint();
  const authored = JSON.stringify(controller.getConstraints());
  assert.throws(() => controller.editDistanceConstraint(constraint.id, 0), /positive/u);
  assert.equal(JSON.stringify(controller.getConstraints()), authored);
  assert.equal(controller.editDistanceConstraint(constraint.id, 5), true);
  assert.equal(controller.getConstraints()[0].type, 'distance');
  assert.equal(controller.getConstraints()[0].type === 'distance' && controller.getConstraints()[0].value, 5);
});

test('entity deletion cascades authored constraints and undo restores both', () => {
  const controller = new SketchEditorController({ entities: rectangle });
  controller.setSelection([{ entityId: 'line-1', target: 'start' }]);
  controller.createFixedPointConstraint();
  controller.setSelection([{ entityId: 'line-1', target: 'entity' }]);
  assert.equal(controller.deleteSelection(), true);
  assert.equal(controller.getConstraints().length, 0);
  assert.equal(controller.undo(), true);
  assert.deepEqual(controller.getEntities(), rectangle);
  assert.equal(controller.getConstraints()[0].id, 'constraint-1');
});

test('applying a solver result updates coordinates without creating source history', () => {
  const controller = new SketchEditorController({
    entities: rectangle,
    sourceIdentity: { id: 'sketch-1', name: 'Rectangle' },
  });
  controller.setSelection([{ entityId: 'line-1', target: 'start' }]);
  controller.createFixedPointConstraint();
  const revision = controller.getSnapshot().sourceRevision;
  const solved: SketchV1 = {
    ...sketch,
    entities: structuredClone(rectangle),
    constraints: controller.getConstraints(),
  };
  assert.equal(solved.entities[0].type, 'line');
  assert.equal(solved.entities[1].type, 'line');
  if (solved.entities[0].type === 'line' && solved.entities[1].type === 'line') {
    solved.entities[0].end = { x: 4.5, y: 0 };
    solved.entities[1].start = { x: 4.5, y: 0 };
  }
  controller.applySolvedSketch(solved);
  assert.equal(controller.getSnapshot().sourceRevision, revision);
  assert.equal(controller.getSnapshot().canUndo, true);
  assert.equal(controller.getEntities()[0].type === 'line' && controller.getEntities()[0].end.x, 4.5);
});

test('durable export contains source and editor state but no transient or generated data', () => {
  const controller = new SketchEditorController({ entities: rectangle, sourceIdentity: { id: 'sketch-1', name: 'Rectangle' } });
  const serialized = JSON.stringify(controller.exportSource());
  assert.match(serialized, /"loadedSketchId":"sketch-1"/u);
  assert.doesNotMatch(serialized, /mesh|positions|normals|evaluation|hover|gesture|snapPreview/iu);
});

test('view and DPR-independent actions never mutate world geometry', () => {
  const controller = new SketchEditorController({ entities: rectangle, viewport });
  const before = JSON.stringify(controller.getEntities());
  controller.zoomAt({ x: 123, y: 234 }, 1.5);
  controller.panBy({ x: 30, y: -20 });
  controller.setViewportSize({ width: 1_200, height: 500 });
  controller.fitView();
  assert.equal(JSON.stringify(controller.getEntities()), before);
});

test('subscribers receive changes and disposal is final', () => {
  const controller = new SketchEditorController();
  let notifications = 0;
  controller.subscribe(() => { notifications += 1; });
  controller.createLine({ x: 0, y: 0 }, { x: 1, y: 0 });
  assert.ok(notifications > 0);
  controller.dispose();
  assert.equal(controller.getSnapshot().disposed, true);
  assert.throws(() => controller.createLine({ x: 0, y: 0 }, { x: 2, y: 0 }), /disposed/u);
});

test('workspace reset clears source and restores every editor default', () => {
  const controller = new SketchEditorController({
    entities: rectangle,
    sourceIdentity: { id: 'sketch-1', name: 'Rectangle' },
    viewport,
  });
  controller.setSelection([{ entityId: 'line-1', target: 'entity' }]);
  controller.setTool('arc');
  controller.setGridEnabled(false);
  controller.setSnapEnabled(false);
  controller.setConstructionVisible(false);
  controller.setCamera({ center: { x: 10, y: -5 }, pixelsPerMillimeter: 123 });
  controller.createCircle({ x: 8, y: 8 }, { x: 9, y: 8 });
  controller.updatePointer({ x: 20, y: 20 });

  controller.resetForWorkspace();
  const state = controller.getSnapshot();
  assert.deepEqual(state.entities, []);
  assert.equal(state.sourceIdentity, undefined);
  assert.deepEqual(state.selection, []);
  assert.deepEqual(state.camera, { center: { x: 0, y: 0 }, pixelsPerMillimeter: 50 });
  assert.equal(state.activeTool, 'select');
  assert.equal(state.gridEnabled, true);
  assert.equal(state.snapEnabled, true);
  assert.equal(state.constructionVisible, true);
  assert.equal(state.nextEntitySequence, 1);
  assert.equal(state.nextConstraintSequence, 1);
  assert.deepEqual(state.constraints, []);
  assert.equal(state.selectedConstraintId, undefined);
  assert.equal(state.canUndo, false);
  assert.equal(state.canRedo, false);
  assert.equal(state.hover, undefined);
  assert.equal(state.pointerWorld, undefined);
  assert.equal(state.snapPreview, undefined);
  assert.equal(state.gesture, undefined);
});

console.log(`sketch-editor-controller-core: ${passed} tests passed`);
