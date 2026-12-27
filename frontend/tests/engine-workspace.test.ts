import assert from 'node:assert/strict';
import type {
  CadDocumentV1,
  CadDocumentV2,
  CadDocumentV3,
  CadDocumentV4,
  DocumentEvaluatedResultV4,
  DocumentEvaluatedResultV5,
  DocumentEvaluatedResultV6,
  DocumentEvaluatedResultV7,
  DocumentEvaluatedResultV8,
  ExtrudeEvaluatedResultV2,
  SketchConstraintV3,
  SketchSolvedAndExtrudeEvaluatedResultV3,
  SketchSolvedResultV3,
} from '../src/engine/cad-contract';
import { CadContractError } from '../src/engine/cad-contract-validation';
import { WasmEngineClient } from '../src/engine/engine-client';
import { compareProtocolIds } from '../src/engine/protocol-id-order';
import { SketchEditorController } from '../src/sketch/sketch-editor-controller';
import {
  buildCanonicalExtrudeDocument,
  createRectangleWorkspaceSnapshot,
} from '../src/workspace/canonical-document';
import {
  EngineWorkspace,
  type ExtrudeEngineClient,
} from '../src/workspace/engine-workspace';
import {
  migrateWorkspaceSnapshotV3,
  migrateWorkspaceSnapshotV4,
  migrateWorkspaceSnapshotV5,
  migrateWorkspaceSnapshotV6,
  WorkspacePersistenceError,
} from '../src/workspace/workspace-persistence';

interface PendingRequest {
  document: CadDocumentV1;
  featureId: string;
  requestId?: string;
  resolve: (result: ExtrudeEvaluatedResultV2) => void;
  reject: (error: unknown) => void;
}

class ControlledEngine implements ExtrudeEngineClient {
  readonly requests: PendingRequest[] = [];

  evaluateExtrude(
    document: CadDocumentV1,
    featureId: string,
    requestId?: string,
  ): Promise<ExtrudeEvaluatedResultV2> {
    return new Promise((resolve, reject) => {
      this.requests.push({ document, featureId, requestId, resolve, reject });
    });
  }
}

function evaluated(
  distance: number,
  featureId = 'extrude-1',
): ExtrudeEvaluatedResultV2 {
  return {
    type: 'extrude-evaluated',
    featureId,
    mesh: {
      units: 'millimeter',
      sourceFeatureId: featureId,
      positions: [0, 0, 0, 4, 0, 0, 0, 3, distance],
      normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
      indices: [0, 1, 2],
      diagnostics: { vertexCount: 3, triangleCount: 1, boundaryEdgeCount: 0, manifold: true },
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

let passed = 0;
async function test(name: string, callback: () => void | Promise<void>): Promise<void> {
  await callback();
  passed += 1;
  console.log('ok ' + passed + ' - ' + name);
}

await test('canonical document has one explicit sketch dependency', () => {
  const snapshot = createRectangleWorkspaceSnapshot();
  const canonical = buildCanonicalExtrudeDocument(snapshot.nodes, 'extrude-1');
  assert.ok(canonical);
  assert.equal(canonical.document.sketches.length, 1);
  assert.equal(canonical.document.features.length, 1);
  assert.equal(canonical.document.features[0].sketchId, 'sketch-1');
  assert.equal(snapshot.nodes[1].dependencies[0], 'sketch-1');
});

await test('empty workspace avoids an engine request', async () => {
  const engine = new ControlledEngine();
  assert.deepEqual(await new EngineWorkspace(engine).reevaluate(), { status: 'empty' });
  assert.equal(engine.requests.length, 0);
});

await test('evaluation transitions from loading to engine-sourced ready', async () => {
  const engine = new ControlledEngine();
  const workspace = new EngineWorkspace(engine, createRectangleWorkspaceSnapshot());
  const completion = workspace.reevaluate();
  assert.equal(workspace.getSnapshot().evaluation.status, 'loading');
  assert.equal(engine.requests[0].document.features[0].distance, 2);
  engine.requests[0].resolve(evaluated(2));
  const ready = await completion;
  assert.equal(ready.status, 'ready');
  if (ready.status === 'ready') assert.equal(ready.result.solid.volume, 24);
});

await test('one distance edit triggers one deterministic reevaluation', async () => {
  const engine = new ControlledEngine();
  const workspace = new EngineWorkspace(engine, createRectangleWorkspaceSnapshot());
  const completion = workspace.updateExtrudeDistance('extrude-1', 5);
  assert.equal(engine.requests.length, 1);
  assert.equal(engine.requests[0].document.features[0].distance, 5);
  engine.requests[0].resolve(evaluated(5));
  const ready = await completion;
  assert.equal(ready.status, 'ready');
  if (ready.status === 'ready') {
    assert.equal(ready.result.solid.volume, 60);
    assert.deepEqual(ready.result.solid.boundingBox.max, [4, 3, 5]);
  }
});

await test('invalid distance neither mutates nor evaluates', () => {
  const engine = new ControlledEngine();
  const workspace = new EngineWorkspace(engine, createRectangleWorkspaceSnapshot());
  assert.throws(
    () => workspace.updateExtrudeDistance('extrude-1', Number.NaN),
    (error: unknown) => error instanceof CadContractError && error.code === 'invalid-number',
  );
  assert.equal(engine.requests.length, 0);
  assert.equal(
    buildCanonicalExtrudeDocument(workspace.getSnapshot().nodes)?.document.features[0].distance,
    2,
  );
});

await test('unsupported state retains structured metadata', async () => {
  const engine = new ControlledEngine();
  const workspace = new EngineWorkspace(engine, createRectangleWorkspaceSnapshot());
  const completion = workspace.reevaluate();
  engine.requests[0].reject(new CadContractError(
    'unsupported-constraint',
    'Constraints are unsupported.',
    '$.command.document.sketches[0].constraints[0]',
    'constraint-1',
  ));
  const result = await completion;
  assert.equal(result.status, 'unsupported');
  if (result.status === 'unsupported') {
    assert.equal(result.error.path, '$.command.document.sketches[0].constraints[0]');
    assert.equal(result.error.referenceId, 'constraint-1');
  }
});

await test('latest failure clears the old successful mesh', async () => {
  const engine = new ControlledEngine();
  const workspace = new EngineWorkspace(engine, createRectangleWorkspaceSnapshot());
  const first = workspace.reevaluate();
  engine.requests[0].resolve(evaluated(2));
  await first;
  const snapshot = createRectangleWorkspaceSnapshot();
  const sketchNode = snapshot.nodes[0];
  assert.equal(sketchNode.type, 'sketch');
  const openSketch = {
    ...sketchNode.data.document.sketches[0],
    entities: sketchNode.data.document.sketches[0].entities.slice(0, 3),
  };
  const second = workspace.replaceSketch(openSketch);
  assert.equal(workspace.getSnapshot().evaluation.status, 'loading');
  engine.requests[1].reject(new CadContractError(
    'open-profile',
    'Profile is open.',
    '$.command.document.sketches[0].entities',
    'sketch-1',
  ));
  const failure = await second;
  assert.equal(failure.status, 'error');
  assert.ok(!('result' in failure));
});

await test('stale completion cannot overwrite the newest request', async () => {
  const engine = new ControlledEngine();
  const workspace = new EngineWorkspace(engine, createRectangleWorkspaceSnapshot());
  const requestA = workspace.reevaluate();
  const requestB = workspace.updateExtrudeDistance('extrude-1', 5);
  engine.requests[1].resolve(evaluated(5));
  await requestB;
  engine.requests[0].resolve(evaluated(2));
  await requestA;
  const state = workspace.getSnapshot().evaluation;
  assert.equal(state.status, 'ready');
  if (state.status === 'ready') assert.equal(state.result.solid.volume, 60);
});

await test('a strictly valid result for the wrong feature cannot become ready', async () => {
  const engine = new ControlledEngine();
  const workspace = new EngineWorkspace(engine, createRectangleWorkspaceSnapshot());
  const completion = workspace.reevaluate();
  engine.requests[0].resolve(evaluated(2, 'different-feature'));
  const result = await completion;
  assert.equal(result.status, 'error');
  if (result.status === 'error') {
    assert.equal(result.error.code, 'invalid-reference');
    assert.equal(result.error.path, '$.result.featureId');
    assert.equal(result.error.referenceId, 'different-feature');
  }
  assert.equal(workspace.getSnapshot().evaluation.status, 'error');
});

await test('restore preserves serializable state and performs one fresh evaluation', async () => {
  const engine = new ControlledEngine();
  const workspace = new EngineWorkspace(engine);
  const restored = {
    ...createRectangleWorkspaceSnapshot(),
    selectedNodeId: 'sketch-1',
    viewportMode: 'sketch' as const,
    solidCamera: {
      target: [2, 1.5, 1] as [number, number, number],
      yaw: 0.75,
      pitch: 0.4,
      distance: 12,
      pan: [1, -2, 0] as [number, number, number],
    },
  };
  const completion = workspace.restore(restored);
  assert.equal(engine.requests.length, 1);
  assert.equal(workspace.getSnapshot().evaluation.status, 'loading');
  assert.equal(workspace.getSnapshot().selectedNodeId, 'sketch-1');
  assert.deepEqual(workspace.getSnapshot().camera, restored.solidCamera);
  engine.requests[0].resolve(evaluated(2));
  assert.equal((await completion).status, 'ready');
  const exported = workspace.exportSnapshot();
  assert.equal(exported.selectedNodeId, 'sketch-1');
  assert.equal(exported.viewportMode, 'sketch');
  assert.deepEqual(exported.solidCamera, restored.solidCamera);
  assert.ok(!('evaluation' in exported));
});

await test('malformed restore is atomic and does not evaluate', async () => {
  const engine = new ControlledEngine();
  const workspace = new EngineWorkspace(engine, createRectangleWorkspaceSnapshot());
  const before = workspace.exportSnapshot();
  const malformed = structuredClone(before);
  const feature = malformed.document.features[0];
  assert.ok(feature);
  feature.distance = Number.NaN;
  await assert.rejects(
    workspace.restore(malformed),
    (error: unknown) =>
      error instanceof WorkspacePersistenceError &&
      error.code === 'invalid-snapshot' &&
      error.path === '$.document.features[0].distance',
  );
  assert.deepEqual(workspace.exportSnapshot(), before);
  assert.equal(engine.requests.length, 0);
});

await test('missing generated-WASM API is classified as an engine API failure', async () => {
  const engine = new WasmEngineClient({
    moduleLoader: async () => ({ default: async () => undefined }),
  });
  const result = await new EngineWorkspace(
    engine,
    createRectangleWorkspaceSnapshot(),
  ).reevaluate();
  assert.equal(result.status, 'error');
  if (result.status === 'error') assert.equal(result.error.code, 'engine-api-failed');
});

await test('generated-WASM loading failure is classified separately', async () => {
  const engine = new WasmEngineClient({
    moduleLoader: async () => {
      throw new Error('network unavailable');
    },
  });
  const result = await new EngineWorkspace(
    engine,
    createRectangleWorkspaceSnapshot(),
  ).reevaluate();
  assert.equal(result.status, 'error');
  if (result.status === 'error') assert.equal(result.error.code, 'wasm-load-failed');
});

await test('invalid generated responses preserve strict parser metadata', async () => {
  const engine = new WasmEngineClient({
    moduleLoader: async () => ({
      default: async () => undefined,
      processEngineRequest: () =>
        JSON.stringify({
          protocolVersion: 2,
          requestId: 7,
          ok: false,
          error: { code: 'invalid-request', message: 'invalid' },
        }),
    }),
  });
  const result = await new EngineWorkspace(
    engine,
    createRectangleWorkspaceSnapshot(),
  ).reevaluate();
  assert.equal(result.status, 'error');
  if (result.status === 'error') {
    assert.equal(result.error.code, 'engine-api-failed');
    assert.equal(result.error.path, '$.protocolVersion');
  }
});

await test('generic WASM failures remain structured', async () => {
  const engine = new ControlledEngine();
  const workspace = new EngineWorkspace(engine, createRectangleWorkspaceSnapshot());
  const completion = workspace.reevaluate();
  engine.requests[0].reject(new Error('WASM module import failed'));
  const result = await completion;
  assert.equal(result.status, 'error');
  if (result.status === 'error') assert.equal(result.error.code, 'wasm-load-failed');
});

await test('final disposal blocks an in-flight success and post-disposal reuse', async () => {
  const engine = new ControlledEngine();
  const workspace = new EngineWorkspace(engine, createRectangleWorkspaceSnapshot());
  let notifications = 0;
  workspace.subscribe(() => {
    notifications += 1;
  });
  const completion = workspace.reevaluate();
  assert.equal(notifications, 1);
  workspace.dispose();
  workspace.dispose();
  engine.requests[0].resolve(evaluated(2));
  const result = await completion;
  assert.equal(result.status, 'loading');
  assert.equal(workspace.getSnapshot().evaluation.status, 'loading');
  assert.equal(notifications, 1);
  assert.throws(() => workspace.reevaluate(), /disposed and cannot be reused/u);
  assert.equal(engine.requests.length, 1);
});

await test('late engine rejection after disposal is consumed', async () => {
  const engine = new ControlledEngine();
  const workspace = new EngineWorkspace(engine, createRectangleWorkspaceSnapshot());
  const completion = workspace.reevaluate();
  workspace.dispose();
  engine.requests[0].reject(new Error('late engine rejection'));
  await assert.doesNotReject(completion);
  assert.equal(workspace.getSnapshot().evaluation.status, 'loading');
});

await test('subscribers cannot be added or notified after disposal', () => {
  const engine = new ControlledEngine();
  const workspace = new EngineWorkspace(engine, createRectangleWorkspaceSnapshot());
  workspace.dispose();
  let notifications = 0;
  const unsubscribe = workspace.subscribe(() => {
    notifications += 1;
  });
  unsubscribe();
  assert.throws(() => workspace.clearWorkspace(), /disposed and cannot be reused/u);
  assert.equal(notifications, 0);
});

function constrainedSnapshot() {
  const snapshot = createRectangleWorkspaceSnapshot();
  const node = snapshot.nodes.find((candidate) => candidate.type === 'sketch');
  assert.ok(node && node.type === 'sketch');
  node.data.document.sketches[0].constraints = [{
    type: 'fixed-point',
    id: 'constraint-1',
    point: { entityId: 'line-1', point: 'start' },
    position: { x: 0, y: 0 },
  }];
  snapshot.sketchEditor.nextConstraintSequence = 2;
  return snapshot;
}

function solverDiagnostics() {
  return {
    iterations: 0,
    pointGroupCount: 4,
    activeVariableCount: 8,
    equationCount: 2,
    numericalRank: 2,
    remainingDegreesOfFreedom: 6,
    maximumResidual: 0,
    perConstraintResiduals: [{ constraintId: 'constraint-1', residual: 0 }],
    classification: 'under-constrained' as const,
  };
}

function combinedResult(document: CadDocumentV1): SketchSolvedAndExtrudeEvaluatedResultV3 {
  const geometry = evaluated(2);
  return {
    type: 'sketch-solved-and-extrude-evaluated',
    sketchId: 'sketch-1',
    featureId: 'extrude-1',
    solvedSketch: structuredClone(document.sketches[0]),
    solver: solverDiagnostics(),
    mesh: geometry.mesh,
    solid: geometry.solid,
  };
}

class ImmediateV3Engine implements ExtrudeEngineClient {
  calls: Array<{ kind: string; document: CadDocumentV1; requestId?: string }> = [];
  failure?: Error;

  evaluateExtrude(): Promise<ExtrudeEvaluatedResultV2> {
    throw new Error('Unexpected protocol v2 request.');
  }

  solveSketch(
    document: CadDocumentV1,
    _sketchId: string,
    requestId?: string,
  ): Promise<SketchSolvedResultV3> {
    this.calls.push({ kind: 'solve', document, requestId });
    if (this.failure) return Promise.reject(this.failure);
    return Promise.resolve({
      type: 'sketch-solved',
      sketchId: 'sketch-1',
      solvedSketch: structuredClone(document.sketches[0]),
      solver: solverDiagnostics(),
    });
  }

  solveAndEvaluateExtrude(
    document: CadDocumentV1,
    _sketchId: string,
    _featureId: string,
    requestId?: string,
  ): Promise<SketchSolvedAndExtrudeEvaluatedResultV3> {
    this.calls.push({ kind: 'combined', document, requestId });
    if (this.failure) return Promise.reject(this.failure);
    return Promise.resolve(combinedResult(document));
  }
}

interface PendingV3Request {
  document: CadDocumentV1;
  requestId?: string;
  resolve: (result: SketchSolvedAndExtrudeEvaluatedResultV3) => void;
  reject: (error: unknown) => void;
}

class ControlledV3Engine implements ExtrudeEngineClient {
  readonly requests: PendingV3Request[] = [];

  evaluateExtrude(): Promise<ExtrudeEvaluatedResultV2> {
    throw new Error('Unexpected protocol v2 request.');
  }

  solveSketch(): Promise<SketchSolvedResultV3> {
    throw new Error('Unexpected solve-only protocol v3 request.');
  }

  solveAndEvaluateExtrude(
    document: CadDocumentV1,
    _sketchId: string,
    _featureId: string,
    requestId?: string,
  ): Promise<SketchSolvedAndExtrudeEvaluatedResultV3> {
    return new Promise((resolve, reject) => {
      this.requests.push({ document, requestId, resolve, reject });
    });
  }
}

await test('constrained extrusion submits exactly one combined v3 request', async () => {
  const engine = new ImmediateV3Engine();
  const workspace = new EngineWorkspace(engine, constrainedSnapshot());
  const result = await workspace.reevaluate();
  assert.equal(engine.calls.length, 1);
  assert.equal(engine.calls[0].kind, 'combined');
  assert.match(engine.calls[0].requestId ?? '', /^workspace-solve-extrude-/u);
  assert.equal(result.status, 'ready');
  assert.equal(workspace.getSnapshot().solver.status, 'ready');
  if (workspace.getSnapshot().solver.status === 'ready') {
    assert.equal(workspace.getSnapshot().solver.diagnostics.maximumResidual, 0);
  }
});

await test('stale constrained v3 completion cannot overwrite the newest solved source', async () => {
  const engine = new ControlledV3Engine();
  const workspace = new EngineWorkspace(engine, constrainedSnapshot());
  const first = workspace.reevaluate();
  const latestSketch = structuredClone(engine.requests[0].document.sketches[0]);
  const fixed = latestSketch.constraints[0];
  assert.equal(fixed.type, 'fixed-point');
  if (fixed.type === 'fixed-point') fixed.position = { x: 1, y: 0 };
  const latest = workspace.replaceSketch(latestSketch);
  assert.equal(engine.requests.length, 2);
  engine.requests[1].resolve(combinedResult(engine.requests[1].document));
  await latest;
  engine.requests[0].resolve(combinedResult(engine.requests[0].document));
  await first;
  const retained = workspace.getSnapshot().nodes.find((node) => node.type === 'sketch');
  assert.ok(retained && retained.type === 'sketch');
  const retainedFixed = retained.data.document.sketches[0].constraints[0];
  assert.equal(retainedFixed.type, 'fixed-point');
  if (retainedFixed.type === 'fixed-point') {
    assert.deepEqual(retainedFixed.position, { x: 1, y: 0 });
  }
  assert.equal(workspace.getSnapshot().evaluation.status, 'ready');
});

await test('solver failure retains authored source and clears old successful mesh', async () => {
  const engine = new ImmediateV3Engine();
  const workspace = new EngineWorkspace(engine, constrainedSnapshot());
  assert.equal((await workspace.reevaluate()).status, 'ready');
  const sketchNode = workspace.getSnapshot().nodes.find((node) => node.type === 'sketch');
  assert.ok(sketchNode && sketchNode.type === 'sketch');
  const authored = structuredClone(sketchNode.data.document.sketches[0]);
  const fixed = authored.constraints[0];
  assert.equal(fixed.type, 'fixed-point');
  if (fixed.type === 'fixed-point') fixed.position = { x: 1, y: 0 };
  engine.failure = new CadContractError(
    'solver-conflicting',
    'The fixed targets conflict.',
    '$.command.document.sketches[0].constraints[0]',
    'constraint-1',
  );
  const result = await workspace.replaceSketch(authored);
  assert.equal(result.status, 'error');
  assert.equal(workspace.getSnapshot().evaluation.status, 'error');
  assert.equal(workspace.getSnapshot().solver.status, 'error');
  const retained = workspace.getSnapshot().nodes.find((node) => node.type === 'sketch');
  assert.ok(retained && retained.type === 'sketch');
  assert.deepEqual(retained.data.document.sketches[0], authored);
});

type OlderProtocol = 3 | 4 | 5 | 6;
type CallCounts = { v2: number; v3: number; v4: number; v5: number; v6: number };

function solverForDocument(document: CadDocumentV1) {
  const constraints = document.sketches[0].constraints;
  const equationCount = constraints.reduce(
    (count, constraint) => count + (constraint.type === 'fixed-point' ? 2 : 1),
    0,
  );
  const numericalRank = Math.min(equationCount, 8);
  return {
    iterations: 0,
    pointGroupCount: 4,
    activeVariableCount: 8,
    equationCount,
    numericalRank,
    remainingDegreesOfFreedom: 8 - numericalRank,
    maximumResidual: 0,
    perConstraintResiduals: [...constraints]
      .sort((left, right) => compareProtocolIds(left.id, right.id))
      .map((constraint) => ({ constraintId: constraint.id, residual: 0 })),
    classification: equationCount > numericalRank
      ? 'redundant-compatible' as const
      : numericalRank < 8
        ? 'under-constrained' as const
        : 'fully-constrained' as const,
  };
}

function documentResultV4(document: CadDocumentV1): DocumentEvaluatedResultV4 {
  return {
    type: 'document-evaluated',
    solvedSketches: document.sketches.map((source) => ({
      sketchId: source.id,
      solvedSketch: structuredClone(source),
      ...(source.constraints.length === 0 ? {} : { solver: solverForDocument({ ...document, sketches: [source] }) }),
    })),
    bodies: document.features.map((feature) => {
      const geometry = evaluated(feature.distance, feature.id);
      return {
        bodyId: feature.id,
        featureId: feature.id,
        sketchId: feature.sketchId,
        mesh: geometry.mesh,
        solid: geometry.solid,
      };
    }),
  };
}

function documentResultV5(document: CadDocumentV1): DocumentEvaluatedResultV5 {
  const common = documentResultV4(document);
  return {
    ...common,
    bodies: common.bodies.map((body) => ({
      ...body,
      profile: {
        area: 12, outerPerimeter: 14, innerPerimeter: 0, totalPerimeter: 14,
        boundingBox: { min: [0, 0], max: [4, 3] }, loopCount: 1, holeCount: 0,
        analyticEdgeCount: 4, lineEdgeCount: 4, arcEdgeCount: 0, fullCircleCount: 0,
      },
      tessellation: {
        chordalToleranceMm: 0.01,
        maximumAngularStepRadians: Math.PI / 18,
        tessellatedVertexCount: 3,
        triangleCount: 1,
      },
      solid: {
        volume: body.solid.volume,
        surfaceArea: body.solid.surfaceArea,
        boundingBox: body.solid.boundingBox,
        capFaceCount: 2,
        sideFaceCount: 4,
        faceCount: 6,
        boundaryEulerCharacteristic: 2,
        closed: true,
        manifold: true,
      },
    })),
  };
}

function documentResultV6(document: CadDocumentV2): DocumentEvaluatedResultV6 {
  const legacy: CadDocumentV1 = {
    documentVersion: 1,
    units: document.units,
    sketches: document.sketches,
    features: document.features.map((feature) => ({
      type: feature.type,
      id: feature.id,
      name: feature.name,
      sketchId: feature.sketchId,
      distance: feature.distance,
    })),
  };
  const common = documentResultV5(legacy);
  return {
    type: 'document-evaluated',
    solvedSketches: common.solvedSketches,
    featureResults: document.features.map((feature, historyPosition) => ({
      featureId: feature.id,
      operation: feature.operation,
      bodyId: feature.operation === 'new-body' ? feature.id : feature.targetBodyId as string,
      effect: feature.operation === 'new-body' ? 'created' as const : 'modified' as const,
      historyPosition,
    })),
    bodies: common.bodies.map((body) => ({
      bodyId: body.bodyId,
      seedFeatureId: body.bodyId,
      lastFeatureId: body.featureId,
      appliedFeatureIds: [body.featureId],
      sourceSketchIds: [body.sketchId],
      profile: body.profile,
      solid: body.solid,
      tessellation: body.tessellation,
      mesh: body.mesh,
    })),
  };
}

function documentResultV7(document: CadDocumentV3): DocumentEvaluatedResultV7 {
  const legacyDocument: CadDocumentV2 = {
    documentVersion: 2,
    units: document.units,
    sketches: document.sketches.map((sketch) => ({
      ...sketch,
      constraints: sketch.constraints.map((constraint) => {
        if (
          constraint.type !== 'distance'
          && constraint.type !== 'fixed-point'
        ) {
          throw new Error('The protocol-v7 workspace fixture only supports legacy constraints.');
        }
        return constraint;
      }),
    })),
    features: document.features,
  };
  const common = documentResultV6(legacyDocument);
  return {
    ...common,
    solvedSketches: document.sketches.map((sketch, index) => ({
      ...common.solvedSketches[index],
      solvedSketch: structuredClone(sketch),
    })),
  };
}

function olderProtocolClient(protocol: OlderProtocol): {
  client: ExtrudeEngineClient;
  counts: CallCounts;
} {
  const counts: CallCounts = { v2: 0, v3: 0, v4: 0, v5: 0, v6: 0 };
  const required: ExtrudeEngineClient = {
    async evaluateExtrude(document, featureId) {
      counts.v2 += 1;
      return evaluated(document.features[0].distance, featureId);
    },
    async solveSketch(document) {
      counts.v3 += 1;
      return {
        type: 'sketch-solved',
        sketchId: document.sketches[0].id,
        solvedSketch: structuredClone(document.sketches[0]),
        solver: solverForDocument(document),
      };
    },
    async solveAndEvaluateExtrude(document, sketchId, featureId) {
      counts.v3 += 1;
      const geometry = evaluated(document.features[0].distance, featureId);
      return {
        type: 'sketch-solved-and-extrude-evaluated',
        sketchId,
        featureId,
        solvedSketch: structuredClone(document.sketches[0]),
        solver: solverForDocument(document),
        mesh: geometry.mesh,
        solid: geometry.solid,
      };
    },
  };
  if (protocol === 4) {
    return {
      counts,
      client: {
        ...required,
        async evaluateDocument(document) {
          counts.v4 += 1;
          return documentResultV4(document);
        },
      },
    };
  }
  if (protocol === 5) {
    return {
      counts,
      client: {
        ...required,
        async evaluateDocumentV5(document) {
          counts.v5 += 1;
          return documentResultV5(document);
        },
      },
    };
  }
  if (protocol === 6) {
    return {
      counts,
      client: {
        ...required,
        async evaluateDocumentV6(document) {
          counts.v6 += 1;
          return documentResultV6(document);
        },
      },
    };
  }
  return { client: required, counts };
}

function totalCalls(counts: CallCounts): number {
  return counts.v2 + counts.v3 + counts.v4 + counts.v5 + counts.v6;
}

function authorRelation(
  controller: SketchEditorController,
  type: SketchConstraintV3['type'],
): SketchConstraintV3 {
  controller.setSelection(type === 'horizontal' || type === 'vertical'
    ? [{ entityId: 'line-1', target: 'entity' }]
    : [
        { entityId: 'line-1', target: 'entity' },
        { entityId: 'line-2', target: 'entity' },
      ]);
  if (type === 'horizontal') return controller.createHorizontalConstraint();
  if (type === 'vertical') return controller.createVerticalConstraint();
  if (type === 'parallel') return controller.createParallelConstraint();
  if (type === 'perpendicular') return controller.createPerpendicularConstraint();
  if (type === 'equal-length') return controller.createEqualLengthConstraint();
  if (type === 'angle') return controller.createAngleConstraint(Math.PI / 3);
  throw new Error(`Unexpected relation fixture '${type}'.`);
}

for (const protocol of [6, 5, 4, 3] as const) {
  for (const relationType of [
    'horizontal',
    'vertical',
    'parallel',
    'perpendicular',
    'equal-length',
    'angle',
  ] as const) {
    await test(`protocol v${protocol}-only rejects ${relationType} before any relation request`, async () => {
      const { client, counts } = olderProtocolClient(protocol);
      const workspace = new EngineWorkspace(client, createRectangleWorkspaceSnapshot());
      assert.equal((await workspace.reevaluate()).status, 'ready');
      const callsBeforeRelation = totalCalls(counts);
      const sketchNode = workspace.getSnapshot().nodes.find((node) => node.type === 'sketch');
      assert.ok(sketchNode && sketchNode.type === 'sketch');
      const baseline = structuredClone(sketchNode.data.document.sketches[0]);
      const editor = new SketchEditorController({
        entities: baseline.entities,
        constraints: baseline.constraints,
        sourceIdentity: { id: baseline.id, name: baseline.name },
      });
      const relation = authorRelation(editor, relationType);
      const authored = {
        ...baseline,
        entities: editor.getEntities(),
        constraints: editor.getConstraints(),
      };
      const failure = await workspace.replaceSketch(authored);
      assert.equal(totalCalls(counts), callsBeforeRelation);
      assert.equal(failure.status, 'unsupported');
      if (failure.status === 'unsupported') {
        assert.equal(failure.error.code, 'unsupported-protocol-version');
        assert.equal(failure.error.referenceId, relation.id);
        assert.ok(!('result' in failure));
      }
      const state = workspace.getSnapshot();
      assert.equal(state.evaluation.status, 'unsupported');
      assert.equal(state.solver.status, 'unsupported');
      const retained = state.nodes.find((node) => node.type === 'sketch');
      assert.ok(retained && retained.type === 'sketch');
      assert.deepEqual(retained.data.document.sketches[0], authored);
      assert.equal(editor.undo(), true);
      const recovered = await workspace.replaceSketch({
        ...baseline,
        entities: editor.getEntities(),
        constraints: editor.getConstraints(),
      });
      assert.equal(recovered.status, 'ready');
      assert.equal(totalCalls(counts), callsBeforeRelation + 1);
      const restored = workspace.getSnapshot().nodes.find((node) => node.type === 'sketch');
      assert.ok(restored && restored.type === 'sketch');
      assert.deepEqual(restored.data.document.sketches[0].constraints, baseline.constraints);
    });
  }
}

for (const protocol of [6, 5, 4, 3] as const) {
  await test(`protocol v${protocol}-only retains distance/fixed-point compatibility`, async () => {
    const snapshot = migrateWorkspaceSnapshotV5(
      migrateWorkspaceSnapshotV4(migrateWorkspaceSnapshotV3(createRectangleWorkspaceSnapshot())),
    );
    snapshot.document.sketches[0].constraints = [
      {
        type: 'fixed-point', id: 'constraint-1',
        point: { entityId: 'line-1', point: 'start' }, position: { x: 0, y: 0 },
      },
      {
        type: 'distance', id: 'constraint-2',
        first: { entityId: 'line-1', point: 'start' },
        second: { entityId: 'line-1', point: 'end' }, value: 4,
      },
    ];
    snapshot.sketchEditors['sketch-1'].nextConstraintSequence = 3;
    const { client, counts } = olderProtocolClient(protocol);
    const workspace = new EngineWorkspace(client, snapshot);
    assert.equal((await workspace.reevaluate()).status, 'ready');
    assert.equal(totalCalls(counts), 1);
    assert.equal(
      protocol === 6 ? counts.v6 : protocol === 5 ? counts.v5 : protocol === 4 ? counts.v4 : counts.v3,
      1,
    );
  });
}

await test('workspace correlates injected protocol-v7 coordinates before committing solved nodes', async () => {
  const { client: legacy } = olderProtocolClient(3);
  let v7Calls = 0;
  const client: ExtrudeEngineClient = {
    ...legacy,
    async evaluateDocumentV7(document) {
      v7Calls += 1;
      const returned = documentResultV7(document);
      const line = returned.solvedSketches[0].solvedSketch.entities[0];
      const closingLine = returned.solvedSketches[0].solvedSketch.entities[3];
      assert.equal(line.type, 'line');
      assert.equal(closingLine.type, 'line');
      if (line.type === 'line') line.start = { x: 0.25, y: 0 };
      if (closingLine.type === 'line') closingLine.end = { x: 0.25, y: 0 };
      return returned;
    },
  };
  const snapshot = constrainedSnapshot();
  const sourceNode = snapshot.nodes.find((node) => node.type === 'sketch');
  assert.ok(sourceNode && sourceNode.type === 'sketch');
  const authored = structuredClone(sourceNode.data.document.sketches[0]);
  const workspace = new EngineWorkspace(client, snapshot);
  const evaluation = await workspace.reevaluate();
  assert.equal(v7Calls, 1);
  assert.equal(evaluation.status, 'error');
  if (evaluation.status === 'error') {
    assert.equal(evaluation.error.code, 'invalid-reference');
    assert.equal(evaluation.error.referenceId, 'constraint-1');
  }
  const retained = workspace.getSnapshot().nodes.find((node) => node.type === 'sketch');
  assert.ok(retained && retained.type === 'sketch');
  assert.deepEqual(retained.data.document.sketches[0], authored);
});

function radialSnapshotV7() {
  const snapshot = migrateWorkspaceSnapshotV6(
    migrateWorkspaceSnapshotV5(
      migrateWorkspaceSnapshotV4(migrateWorkspaceSnapshotV3(createRectangleWorkspaceSnapshot())),
    ),
  );
  snapshot.document.sketches[0].entities = [
    { type: 'circle', id: 'outer', center: { x: 0, y: 0 }, radius: 3 },
    { type: 'circle', id: 'inner', center: { x: 0.25, y: -0.2 }, radius: 1 },
  ];
  snapshot.document.sketches[0].constraints = [
    {
      type: 'fixed-point', id: 'fixed-outer',
      point: { entityId: 'outer', point: 'center' }, position: { x: 0, y: 0 },
    },
    {
      type: 'concentric', id: 'concentric',
      firstCurveId: 'outer', secondCurveId: 'inner',
    },
    {
      type: 'radial-dimension', id: 'outer-diameter',
      curveId: 'outer', mode: 'diameter', value: 6,
    },
    {
      type: 'radial-dimension', id: 'inner-radius',
      curveId: 'inner', mode: 'radius', value: 1,
    },
  ];
  snapshot.document.features = [];
  snapshot.graph = snapshot.graph.filter((node) => node.type === 'sketch');
  snapshot.activeSketchId = 'sketch-1';
  snapshot.selectedNodeId = 'sketch-1';
  delete snapshot.selectedBodyId;
  snapshot.viewportMode = 'sketch';
  snapshot.bodyVisibility = {};
  snapshot.sketchEditors['sketch-1'].loadedSketchId = 'sketch-1';
  snapshot.sketchEditors['sketch-1'].selection = [{ entityId: 'outer', target: 'entity' }];
  snapshot.sketchEditors['sketch-1'].selectedConstraintId = 'outer-diameter';
  snapshot.sketchEditors['sketch-1'].nextEntitySequence = 1;
  snapshot.sketchEditors['sketch-1'].nextConstraintSequence = 1;
  return snapshot;
}

function radialResultV8(document: CadDocumentV4): DocumentEvaluatedResultV8 {
  const solvedSketch = structuredClone(document.sketches[0]);
  const outer = solvedSketch.entities.find((entity) => entity.id === 'outer');
  const inner = solvedSketch.entities.find((entity) => entity.id === 'inner');
  assert.ok(outer?.type === 'circle');
  assert.ok(inner?.type === 'circle');
  outer.center = { x: 0, y: 0 };
  inner.center = { x: 0, y: 0 };
  outer.radius = 3;
  inner.radius = 1;
  return {
    type: 'document-evaluated',
    solvedSketches: [{
      sketchId: solvedSketch.id,
      solvedSketch,
      solver: {
        iterations: 0,
        pointGroupCount: 2,
        scalarGroupCount: 2,
        activeVariableCount: 6,
        equationCount: 6,
        numericalRank: 6,
        remainingDegreesOfFreedom: 0,
        maximumResidual: 0,
        perConstraintResiduals: solvedSketch.constraints
          .map((constraint) => ({ constraintId: constraint.id, residual: 0 }))
          .sort((left, right) => compareProtocolIds(left.constraintId, right.constraintId)),
        classification: 'fully-constrained',
      },
    }],
    featureResults: [],
    bodies: [],
  };
}

await test('protocol-v8 workspace commits mixed solved authority while preserving v4 declarations', async () => {
  const { client: required } = olderProtocolClient(3);
  let requests = 0;
  const client: ExtrudeEngineClient = {
    ...required,
    async evaluateDocumentV8(document) {
      requests += 1;
      assert.equal(document.documentVersion, 4);
      return radialResultV8(document);
    },
  };
  const snapshot = radialSnapshotV7();
  const declarations = structuredClone(snapshot.document.sketches[0].constraints);
  const workspace = new EngineWorkspace(client, snapshot);
  const evaluation = await workspace.reevaluate();
  assert.equal(requests, 1);
  assert.equal(evaluation.status, 'ready');
  assert.equal(workspace.getSnapshot().solver.status, 'ready');
  if (workspace.getSnapshot().solver.status === 'ready') {
    assert.equal(workspace.getSnapshot().solver.diagnostics.scalarGroupCount, 2);
    assert.equal(workspace.getSnapshot().solver.diagnostics.remainingDegreesOfFreedom, 0);
  }
  const node = workspace.getSnapshot().nodes.find((candidate) => candidate.type === 'sketch');
  assert.ok(node?.type === 'sketch');
  assert.equal(node.data.document.documentVersion, 4);
  assert.deepEqual(node.data.document.sketches[0].constraints, declarations);
  const inner = node.data.document.sketches[0].entities.find((entity) => entity.id === 'inner');
  assert.ok(inner?.type === 'circle');
  assert.deepEqual(inner.center, { x: 0, y: 0 });
  assert.equal(inner.radius, 1);
  assert.equal(workspace.exportSnapshot().workspaceVersion, 7);
});

function injectedComponentWorkspaceResult(
  document: CadDocumentV4,
  componentRadius: number,
): DocumentEvaluatedResultV8 {
  const projected: CadDocumentV2 = {
    documentVersion: 2,
    units: document.units,
    sketches: document.sketches.map((sketch) => ({
      ...sketch,
      constraints: sketch.constraints.filter(
        (constraint) => constraint.type === 'distance' || constraint.type === 'fixed-point',
      ),
    })),
    features: document.features,
  };
  const geometry = documentResultV6(projected);
  return {
    type: 'document-evaluated',
    solvedSketches: document.sketches.map((source) => {
      const solvedSketch = structuredClone(source);
      if (source.id === 'equal-workspace') {
        for (const entity of solvedSketch.entities) {
          if (entity.type === 'circle' || entity.type === 'arc') entity.radius = componentRadius;
        }
      }
      return {
        sketchId: source.id,
        solvedSketch,
        ...(source.constraints.length === 0 ? {} : {
          solver: {
            iterations: 0,
            pointGroupCount: 2,
            scalarGroupCount: 2,
            activeVariableCount: 6,
            equationCount: 1,
            numericalRank: 1,
            remainingDegreesOfFreedom: 5,
            maximumResidual: 0,
            perConstraintResiduals: source.constraints
              .map((constraint) => ({ constraintId: constraint.id, residual: 0 }))
              .sort((left, right) => compareProtocolIds(left.constraintId, right.constraintId)),
            classification: 'under-constrained' as const,
          },
        }),
      };
    }),
    featureResults: geometry.featureResults,
    bodies: geometry.bodies,
  };
}

await test('workspace rejects arbitrary equal radii atomically and undo recovers before deterministic redo', async () => {
  const { client: required } = olderProtocolClient(3);
  let requests = 0;
  let componentRadius = 100;
  const client: ExtrudeEngineClient = {
    ...required,
    async evaluateDocumentV8(document) {
      requests += 1;
      return injectedComponentWorkspaceResult(document, componentRadius);
    },
  };
  const snapshot = migrateWorkspaceSnapshotV6(
    migrateWorkspaceSnapshotV5(
      migrateWorkspaceSnapshotV4(migrateWorkspaceSnapshotV3(createRectangleWorkspaceSnapshot())),
    ),
  );
  const workspace = new EngineWorkspace(client, snapshot);
  const initial = await workspace.reevaluate();
  assert.equal(initial.status, 'ready');
  assert.equal(requests, 1);
  if (initial.status === 'ready' && 'bodies' in initial.result) {
    assert.equal(initial.result.bodies.length, 1);
  }

  const authored: CadDocumentV4['sketches'][number] = {
    id: 'equal-workspace',
    name: 'Equal workspace',
    plane: 'xy',
    entities: [
      { type: 'circle', id: 'equal-a', center: { x: 10, y: 0 }, radius: 1 },
      { type: 'circle', id: 'equal-b', center: { x: 14, y: 0 }, radius: 3 },
    ],
    constraints: [{
      type: 'equal-radius',
      id: 'equal-workspace-link',
      firstCurveId: 'equal-a',
      secondCurveId: 'equal-b',
    }],
  };
  const rejected = await workspace.saveSketch(authored);
  assert.equal(requests, 2);
  assert.equal(rejected.status, 'error');
  const rejectedSnapshot = workspace.getSnapshot();
  assert.equal(rejectedSnapshot.evaluation.status, 'error');
  assert.equal(rejectedSnapshot.solver.status, 'error');
  const retained = rejectedSnapshot.nodes.find((node) => node.id === 'equal-workspace');
  assert.ok(retained?.type === 'sketch');
  assert.deepEqual(
    retained.data.document.sketches[0].entities.map((entity) => (
      entity.type === 'circle' || entity.type === 'arc' ? entity.radius : undefined
    )),
    [1, 3],
  );
  assert.equal('result' in rejectedSnapshot.evaluation, false);

  componentRadius = 2;
  const recovered = await workspace.undoGraph();
  assert.equal(requests, 3);
  assert.equal(recovered.status, 'ready');
  if (recovered.status === 'ready' && 'bodies' in recovered.result) {
    assert.equal(recovered.result.bodies.length, 1);
  }
  assert.equal(workspace.getSnapshot().nodes.some((node) => node.id === 'equal-workspace'), false);

  const accepted = await workspace.redoGraph();
  assert.equal(requests, 4);
  assert.equal(accepted.status, 'ready');
  const solved = workspace.getSnapshot().nodes.find((node) => node.id === 'equal-workspace');
  assert.ok(solved?.type === 'sketch');
  assert.deepEqual(
    solved.data.document.sketches[0].entities.map((entity) => (
      entity.type === 'circle' || entity.type === 'arc' ? entity.radius : undefined
    )),
    [2, 2],
  );
});

await test('protocol-v7-only workspace rejects radial source before issuing an older request', async () => {
  const { client: required } = olderProtocolClient(3);
  let requests = 0;
  const client: ExtrudeEngineClient = {
    ...required,
    async evaluateDocumentV7(document) {
      requests += 1;
      return documentResultV7(document);
    },
  };
  const snapshot = radialSnapshotV7();
  const source = structuredClone(snapshot.document.sketches[0]);
  const workspace = new EngineWorkspace(client, snapshot);
  const evaluation = await workspace.reevaluate();
  assert.equal(requests, 0);
  assert.equal(evaluation.status, 'unsupported');
  if (evaluation.status === 'unsupported') {
    assert.equal(evaluation.error.code, 'unsupported-protocol-version');
    assert.equal(evaluation.error.referenceId, 'concentric');
  }
  const retained = workspace.getSnapshot().nodes.find((candidate) => candidate.type === 'sketch');
  assert.ok(retained?.type === 'sketch');
  assert.deepEqual(retained.data.document.sketches[0], source);
});

console.log('engine-workspace: ' + passed + ' tests passed');
