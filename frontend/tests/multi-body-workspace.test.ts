import assert from 'node:assert/strict';
import type {
  CadDocumentV1,
  DocumentEvaluatedResultV4,
  ExtrudeEvaluatedResultV2,
  SketchSolvedAndExtrudeEvaluatedResultV3,
  SketchSolvedResultV3,
  SketchV1,
} from '../src/engine/cad-contract';
import { CadContractError } from '../src/engine/cad-contract-validation';
import { createRectangleWorkspaceSnapshot } from '../src/workspace/canonical-document';
import {
  EngineWorkspace,
  type ExtrudeEngineClient,
} from '../src/workspace/engine-workspace';
import { migrateWorkspaceSnapshotV3 } from '../src/workspace/workspace-persistence';

let passed = 0;
async function test(name: string, callback: () => void | Promise<void>): Promise<void> {
  await callback();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

function resultFor(document: CadDocumentV1): DocumentEvaluatedResultV4 {
  return {
    type: 'document-evaluated',
    solvedSketches: document.sketches.map((sketch) => ({
      sketchId: sketch.id,
      solvedSketch: structuredClone(sketch),
    })),
    bodies: document.features.map((feature) => {
      const sketch = document.sketches.find((candidate) => candidate.id === feature.sketchId);
      assert.ok(sketch);
      const points = sketch.entities.flatMap((entity) =>
        entity.type === 'line' ? [entity.start, entity.end] : [],
      );
      const minimumX = Math.min(...points.map((point) => point.x));
      const minimumY = Math.min(...points.map((point) => point.y));
      const maximumX = Math.max(...points.map((point) => point.x));
      const maximumY = Math.max(...points.map((point) => point.y));
      const width = maximumX - minimumX;
      const height = maximumY - minimumY;
      return {
        bodyId: feature.id,
        featureId: feature.id,
        sketchId: feature.sketchId,
        mesh: {
          units: 'millimeter' as const,
          sourceFeatureId: feature.id,
          positions: [minimumX, minimumY, 0, maximumX, minimumY, 0, minimumX, maximumY, 0],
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
          volume: width * height * feature.distance,
          surfaceArea: 2 * (width * height + width * feature.distance + height * feature.distance),
          boundingBox: {
            min: [minimumX, minimumY, 0] as [number, number, number],
            max: [maximumX, maximumY, feature.distance] as [number, number, number],
          },
        },
      };
    }),
  };
}

class ImmediateDocumentEngine implements ExtrudeEngineClient {
  readonly documents: CadDocumentV1[] = [];

  evaluateExtrude(): Promise<ExtrudeEvaluatedResultV2> {
    throw new Error('Unexpected protocol v2 request.');
  }
  solveSketch(): Promise<SketchSolvedResultV3> {
    throw new Error('Unexpected protocol v3 request.');
  }
  solveAndEvaluateExtrude(): Promise<SketchSolvedAndExtrudeEvaluatedResultV3> {
    throw new Error('Unexpected protocol v3 request.');
  }
  evaluateDocument(document: CadDocumentV1): Promise<DocumentEvaluatedResultV4> {
    this.documents.push(structuredClone(document));
    return Promise.resolve(resultFor(document));
  }
}

function sketchB(): SketchV1 {
  return {
    id: 'sketch-2',
    name: 'Sketch 2',
    plane: 'xy',
    entities: [
      { type: 'line', id: 'line-5', start: { x: 6, y: 0 }, end: { x: 8, y: 0 } },
      { type: 'line', id: 'line-6', start: { x: 8, y: 0 }, end: { x: 8, y: 2 } },
      { type: 'line', id: 'line-7', start: { x: 8, y: 2 }, end: { x: 6, y: 2 } },
      { type: 'line', id: 'line-8', start: { x: 6, y: 2 }, end: { x: 6, y: 0 } },
    ],
    constraints: [],
  };
}

await test('multi-body graph submits one v4 request per transaction and preserves stable order', async () => {
  const engine = new ImmediateDocumentEngine();
  const workspace = new EngineWorkspace(
    engine,
    migrateWorkspaceSnapshotV3(createRectangleWorkspaceSnapshot()),
  );
  await workspace.reevaluate();
  await workspace.saveSketch(sketchB());
  await workspace.createExtrude({
    type: 'extrude',
    id: 'extrude-2',
    name: 'Extrude 2',
    sketchId: 'sketch-2',
    distance: 3,
  });
  assert.equal(engine.documents.length, 3);
  assert.deepEqual(engine.documents[2].sketches.map((sketch) => sketch.id), ['sketch-1', 'sketch-2']);
  assert.deepEqual(engine.documents[2].features.map((feature) => feature.id), ['extrude-1', 'extrude-2']);
  const evaluation = workspace.getSnapshot().evaluation;
  assert.equal(evaluation.status, 'ready');
  if (evaluation.status === 'ready' && evaluation.result.type === 'document-evaluated') {
    assert.deepEqual(evaluation.result.bodies.map((body) => body.bodyId), ['extrude-1', 'extrude-2']);
    assert.equal(evaluation.result.bodies[0].solid.volume, 24);
    assert.equal(evaluation.result.bodies[1].solid.volume, 12);
  }
});

await test('active sketches retain independent editor state and body selection follows visibility', async () => {
  const engine = new ImmediateDocumentEngine();
  const workspace = new EngineWorkspace(
    engine,
    migrateWorkspaceSnapshotV3(createRectangleWorkspaceSnapshot()),
  );
  await workspace.saveSketch(sketchB());
  const secondEditor = {
    ...workspace.getSnapshot().sketchEditor,
    camera: { center: { x: 7, y: 1 }, pixelsPerMillimeter: 42 },
    activeTool: 'rectangle' as const,
  };
  workspace.setSketchEditorState(secondEditor);
  workspace.activateSketch('sketch-1');
  assert.notDeepEqual(workspace.getSnapshot().sketchEditor.camera, secondEditor.camera);
  workspace.activateSketch('sketch-2');
  assert.deepEqual(workspace.getSnapshot().sketchEditor.camera, secondEditor.camera);
  assert.equal(workspace.getSnapshot().sketchEditor.activeTool, 'rectangle');
  assert.ok(Object.values(workspace.getSnapshot().sketchEditors).every(
    (editor) => editor.nextEntitySequence >= 9,
  ));

  await workspace.createExtrude({
    type: 'extrude', id: 'extrude-2', name: 'Extrude 2', sketchId: 'sketch-2', distance: 3,
  });
  workspace.selectBody('extrude-2');
  assert.equal(workspace.getSnapshot().selectedNodeId, 'extrude-2');
  workspace.setBodyVisibility('extrude-2', false);
  assert.equal(workspace.getSnapshot().selectedBodyId, undefined);
  assert.throws(() => workspace.selectBody('extrude-2'), /Hidden body/u);
});

await test('feature deletion undo and redo rebuild complete atomic scenes without stale IDs', async () => {
  const engine = new ImmediateDocumentEngine();
  const workspace = new EngineWorkspace(
    engine,
    migrateWorkspaceSnapshotV3(createRectangleWorkspaceSnapshot()),
  );
  await workspace.saveSketch(sketchB());
  await workspace.createExtrude({
    type: 'extrude', id: 'extrude-2', name: 'Extrude 2', sketchId: 'sketch-2', distance: 3,
  });
  await workspace.deleteNode('extrude-2');
  assert.equal(workspace.getSnapshot().nodes.some((node) => node.id === 'extrude-2'), false);
  await workspace.undoGraph();
  assert.equal(workspace.getSnapshot().nodes.some((node) => node.id === 'extrude-2'), true);
  await workspace.redoGraph();
  assert.equal(workspace.getSnapshot().nodes.some((node) => node.id === 'extrude-2'), false);
  const serialized = JSON.stringify(workspace.exportSnapshot());
  assert.doesNotMatch(serialized, /"(?:mesh|solid|evaluation|solver)":/u);
});

await test('rename reorder and explicit sketch cascade preserve dependency-safe graph history', async () => {
  const engine = new ImmediateDocumentEngine();
  const workspace = new EngineWorkspace(
    engine,
    migrateWorkspaceSnapshotV3(createRectangleWorkspaceSnapshot()),
  );
  await workspace.saveSketch(sketchB());
  await workspace.createExtrude({
    type: 'extrude', id: 'extrude-2', name: 'Extrude 2', sketchId: 'sketch-2', distance: 3,
  });
  await workspace.renameNode('extrude-2', 'Body B');
  assert.equal(workspace.getSnapshot().nodes.find((node) => node.id === 'extrude-2')?.name, 'Body B');
  await workspace.reorderNode('sketch-2', 0);
  await workspace.reorderNode('extrude-2', 1);
  assert.deepEqual(engine.documents.at(-1)?.features.map((feature) => feature.id), ['extrude-2', 'extrude-1']);
  await workspace.reorderNode('extrude-2', 3);
  assert.deepEqual(engine.documents.at(-1)?.features.map((feature) => feature.id), ['extrude-1', 'extrude-2']);
  await workspace.reorderNode('sketch-2', 2);
  assert.throws(() => workspace.deleteNode('sketch-2'), /dependent features/u);
  await workspace.deleteNode('sketch-2', true);
  assert.deepEqual(workspace.getSnapshot().nodes.map((node) => node.id), ['sketch-1', 'extrude-1']);
  await workspace.undoGraph();
  assert.deepEqual(workspace.getSnapshot().nodes.map((node) => node.id), [
    'sketch-1', 'extrude-1', 'sketch-2', 'extrude-2',
  ]);
  assert.equal(workspace.getSnapshot().nodes.at(-1)?.name, 'Body B');
});

interface PendingDocumentRequest {
  document: CadDocumentV1;
  resolve: (result: DocumentEvaluatedResultV4) => void;
}

class ControlledDocumentEngine extends ImmediateDocumentEngine {
  readonly pending: PendingDocumentRequest[] = [];
  override evaluateDocument(document: CadDocumentV1): Promise<DocumentEvaluatedResultV4> {
    this.documents.push(structuredClone(document));
    return new Promise((resolve) => this.pending.push({ document: structuredClone(document), resolve }));
  }
}

await test('stale document completion cannot mix old source with latest bodies', async () => {
  const engine = new ControlledDocumentEngine();
  const workspace = new EngineWorkspace(
    engine,
    migrateWorkspaceSnapshotV3(createRectangleWorkspaceSnapshot()),
  );
  const first = workspace.reevaluate();
  const latest = workspace.updateExtrudeDistance('extrude-1', 5);
  assert.equal(engine.pending.length, 2);
  engine.pending[1].resolve(resultFor(engine.pending[1].document));
  await latest;
  engine.pending[0].resolve(resultFor(engine.pending[0].document));
  await first;
  const evaluation = workspace.getSnapshot().evaluation;
  assert.equal(evaluation.status, 'ready');
  if (evaluation.status === 'ready' && evaluation.result.type === 'document-evaluated') {
    assert.equal(evaluation.result.bodies[0].solid.volume, 60);
    assert.equal(evaluation.requestSequence, 2);
  }
});

class ConflictDocumentEngine extends ImmediateDocumentEngine {
  override evaluateDocument(document: CadDocumentV1): Promise<DocumentEvaluatedResultV4> {
    this.documents.push(structuredClone(document));
    const conflict = document.sketches.flatMap((sketch) => sketch.constraints)
      .find((constraint) => constraint.id === 'constraint-conflict');
    if (conflict !== undefined) {
      return Promise.reject(new CadContractError(
        'solver-conflicting',
        'Fixed point targets conflict.',
        '$.command.document.sketches[0].constraints[1]',
        conflict.id,
      ));
    }
    return Promise.resolve(resultFor(document));
  }
}

await test('structured conflict retains authored source and clears the complete old scene', async () => {
  const engine = new ConflictDocumentEngine();
  const workspace = new EngineWorkspace(
    engine,
    migrateWorkspaceSnapshotV3(createRectangleWorkspaceSnapshot()),
  );
  await workspace.reevaluate();
  const node = workspace.getSnapshot().nodes.find((candidate) => candidate.type === 'sketch');
  assert.ok(node && node.type === 'sketch');
  const authored = structuredClone(node.data.document.sketches[0]);
  authored.constraints = [
    {
      type: 'fixed-point', id: 'constraint-1',
      point: { entityId: 'line-1', point: 'start' }, position: { x: 0, y: 0 },
    },
    {
      type: 'fixed-point', id: 'constraint-conflict',
      point: { entityId: 'line-4', point: 'end' }, position: { x: 1, y: 0 },
    },
  ];
  const failure = await workspace.replaceSketch(authored);
  assert.equal(failure.status, 'error');
  assert.ok(!('result' in failure));
  const retained = workspace.getSnapshot().nodes.find((candidate) => candidate.id === authored.id);
  assert.ok(retained?.type === 'sketch');
  assert.deepEqual(retained.data.document.sketches[0].constraints, authored.constraints);
});

console.log(`multi-body-workspace: ${passed} tests passed`);
