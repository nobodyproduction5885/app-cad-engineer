import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { SketchEditorController } from '../src/sketch/sketch-editor-controller';
import { buildConstraintAnnotations } from '../src/sketch/sketch-constraint-annotations';

function source() {
  return JSON.parse(
    readFileSync(
      new URL('../../fixtures/cad-engine/v10/tangent-endpoint.json', import.meta.url),
      'utf8',
    ),
  ).command.document.sketches[0];
}

function editor(withCoincident = true) {
  const sketch = source();
  const constraints = sketch.constraints.filter(
    (constraint: { type: string }) =>
      constraint.type !== 'tangent' &&
      (withCoincident || constraint.type !== 'coincident'),
  );
  return new SketchEditorController({
    topologyMode: 'explicit',
    entities: sketch.entities,
    constraints,
  });
}

const chosen = [
  { entityId: 'line', target: 'start' },
  { entityId: 'arc', target: 'start' },
] as const;

test('explicit Coincident endpoints enable Tangent as one undoable transaction', () => {
  const sketch = editor();
  sketch.setSelection(chosen.map((reference) => ({ ...reference })));
  assert.equal(sketch.tangentAvailability().enabled, true);
  const revision = sketch.getSnapshot().sourceRevision;
  const count = sketch.getConstraints().length;
  const connection = sketch.getConstraints().find((constraint) => constraint.type === 'coincident');
  const tangent = sketch.createTangentConstraint();
  assert.equal(tangent.type, 'tangent');
  assert.equal(sketch.getSnapshot().sourceRevision, revision + 1);
  assert.equal(sketch.getConstraints().length, count + 1);
  assert.deepEqual(sketch.getConstraints().find((constraint) => constraint.type === 'coincident'), connection);
  assert.equal(sketch.getSnapshot().selectedConstraintId, tangent.id);
  assert.equal(sketch.tangentAvailability().enabled, false);
  assert.match(sketch.tangentAvailability().reason, /already/u);

  const annotations = buildConstraintAnnotations(
    sketch.getEntities(),
    sketch.getConstraints(),
    sketch.getSnapshot().camera,
    { width: 800, height: 600 },
  );
  assert.equal(annotations.find((annotation) => annotation.constraintId === tangent.id)?.text, 'T');

  assert.equal(sketch.undo(), true);
  assert.equal(sketch.getConstraints().length, count);
  assert.equal(sketch.redo(), true);
  assert.deepEqual(
    sketch.getConstraints().find((constraint) => constraint.id === tangent.id),
    tangent,
  );
  assert.equal(sketch.deleteConstraint(tangent.id), true);
  assert.equal(sketch.getConstraints().some((constraint) => constraint.type === 'tangent'), false);
  assert.deepEqual(sketch.getConstraints().find((constraint) => constraint.type === 'coincident'), connection);
});

test('detached, wrong-kind and center choices reject Tangent without IDs or mutation', () => {
  const detached = editor(false);
  detached.setSelection(chosen.map((reference) => ({ ...reference })));
  assert.equal(detached.tangentAvailability().enabled, false);
  assert.match(detached.tangentAvailability().reason, /Coincident/u);
  const before = detached.exportSource();
  assert.throws(() => detached.createTangentConstraint());
  assert.deepEqual(detached.exportSource(), before);

  const invalid = editor();
  invalid.setSelection([{ entityId: 'line', target: 'end' }, { entityId: 'arc', target: 'center' }]);
  assert.equal(invalid.tangentAvailability().enabled, false);
  const unavailable = invalid.exportSource();
  assert.throws(() => invalid.createTangentConstraint());
  assert.deepEqual(invalid.exportSource(), unavailable);
});

test('transitive explicit Coincident components enable Tangent without authoring topology', () => {
  const base = source();
  const bridge = {
    type: 'line' as const,
    id: 'bridge',
    start: { x: 2, y: 0 },
    end: { x: 6, y: 0 },
  };
  const constraints = [
    ...base.constraints.filter((constraint: { type: string }) =>
      constraint.type !== 'coincident' && constraint.type !== 'tangent'),
    {
      type: 'coincident' as const,
      id: 'bridge-line',
      first: { entityId: 'line', point: 'start' as const },
      second: { entityId: 'bridge', point: 'start' as const },
    },
    {
      type: 'coincident' as const,
      id: 'bridge-arc',
      first: { entityId: 'bridge', point: 'start' as const },
      second: { entityId: 'arc', point: 'start' as const },
    },
  ];
  const sketch = new SketchEditorController({
    topologyMode: 'explicit',
    entities: [...base.entities, bridge],
    constraints,
  });
  sketch.setSelection(chosen.map((reference) => ({ ...reference })));
  assert.equal(sketch.tangentAvailability().enabled, true);
  const before = sketch.getConstraints().filter((constraint) => constraint.type === 'coincident');
  sketch.createTangentConstraint();
  assert.deepEqual(sketch.getConstraints().filter((constraint) => constraint.type === 'coincident'), before);
});
