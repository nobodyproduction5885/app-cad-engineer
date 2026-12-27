import type {
  CadDocumentV1,
  CadDocumentV2,
  CadDocumentV3,
  CadDocumentV4,
  CadDocumentV5,
  CadDocumentV6,
  DocumentEvaluatedResultV4,
  DocumentEvaluatedResultV5,
  DocumentEvaluatedResultV6,
  DocumentEvaluatedResultV7,
  DocumentEvaluatedResultV8,
  DocumentEvaluatedResultV9,
  DocumentEvaluatedResultV10,
  ExtrudeEvaluatedResultV2,
  ExtrudeFeatureV1,
  ExtrudeFeatureV2,
  SketchSolvedAndExtrudeEvaluatedResultV3,
  SketchSolvedResultV3,
  SketchV1,
  SketchV3,
  SketchV4,
  SketchV5,
  SketchV6,
} from '../engine/cad-contract';
import {
  CadContractError,
  correlateDocumentResultV7,
  correlateDocumentResultV8,
  correlateDocumentResultV9,
  correlateDocumentResultV10,
  parseEngineResponseV2,
  parseEngineResponseV3,
  parseEngineResponseV4,
  parseEngineResponseV5,
  parseEngineResponseV6,
  parseEngineResponseV7,
  parseEngineResponseV8,
  parseEngineResponseV9,
  parseEngineResponseV10,
  validateCadDocumentV4,
} from '../engine/cad-contract-validation';
import { GeneratedWasmEngineError } from '../engine/engine-client';
import type { CameraState } from '../rendering/camera';
import {
  buildCanonicalExtrudeDocument,
  buildCanonicalDocumentV4,
  buildCanonicalDocumentV5,
  buildCanonicalDocumentV6,
  createWorkspaceExtrudeNode,
  createWorkspaceExtrudeNodeV2,
  createWorkspaceSketchNode,
  createWorkspaceSketchNodeV4,
  createWorkspaceSketchNodeV5,
  createWorkspaceSketchNodeV6,
} from './canonical-document';
import {
  createDefaultWorkspaceSketchEditor,
  deriveNextConstraintSequence,
  deriveNextEntitySequence,
  firstLineRelation,
  firstRadialConstraint,
  migrateWorkspaceSnapshotV1,
  migrateWorkspaceSnapshotV2,
  migrateWorkspaceSnapshotV3,
  migrateWorkspaceSnapshotV4,
  migrateWorkspaceSnapshotV5,
  migrateWorkspaceSnapshotV6,
  parseWorkspaceSnapshotV7,
  parseWorkspaceSnapshotV8,
  parseWorkspaceSnapshotV9,
  migrateWorkspaceSnapshotV7,
  migrateWorkspaceSnapshotV8,
  workspaceNodesFromSnapshotV8,
  workspaceNodesFromSnapshotV9,
  projectDocumentV4ToV3,
  projectDocumentV3ToV2,
  workspaceNodesFromSnapshotV7,
  WorkspacePersistenceError,
} from './workspace-persistence';
import type {
  EngineEvaluationState,
  StructuredEngineError,
  ViewportMode,
  WorkspaceNodeV1,
  WorkspaceNodeV2,
  WorkspaceSketchEditorStateV3,
  WorkspaceSnapshotV1,
  WorkspaceSnapshotV2,
  WorkspaceSnapshotV3,
  WorkspaceSnapshotV4,
  WorkspaceSnapshotV5,
  WorkspaceSnapshotV6,
  WorkspaceSnapshotV7,
  WorkspaceSnapshotV8,
  WorkspaceSnapshotV9,
  WorkspaceState,
} from './workspace-types';

export interface ExtrudeEngineClient {
  evaluateExtrude(
    document: CadDocumentV1,
    featureId: string,
    requestId?: string,
  ): Promise<ExtrudeEvaluatedResultV2>;
  solveSketch(
    document: CadDocumentV1,
    sketchId: string,
    requestId?: string,
  ): Promise<SketchSolvedResultV3>;
  solveAndEvaluateExtrude(
    document: CadDocumentV1,
    sketchId: string,
    featureId: string,
    requestId?: string,
  ): Promise<SketchSolvedAndExtrudeEvaluatedResultV3>;
  evaluateDocument?(
    document: CadDocumentV1,
    requestId?: string,
  ): Promise<DocumentEvaluatedResultV4>;
  evaluateDocumentV5?(
    document: CadDocumentV1,
    requestId?: string,
  ): Promise<DocumentEvaluatedResultV5>;
  evaluateDocumentV6?(
    document: CadDocumentV2,
    requestId?: string,
  ): Promise<DocumentEvaluatedResultV6>;
  evaluateDocumentV7?(
    document: CadDocumentV3,
    requestId?: string,
  ): Promise<DocumentEvaluatedResultV7>;
  evaluateDocumentV9?(document: CadDocumentV5, requestId?: string): Promise<DocumentEvaluatedResultV9>;
  evaluateDocumentV10?(document: CadDocumentV6, requestId?: string): Promise<DocumentEvaluatedResultV10>;
  evaluateDocumentV8?(
    document: CadDocumentV4,
    requestId?: string,
  ): Promise<DocumentEvaluatedResultV8>;
}

type WorkspaceListener = () => void;
type EngineFailureState = Extract<
  EngineEvaluationState,
  { status: 'unsupported' | 'error' }
>;

const UNSUPPORTED_CODES = new Set([
  'unsupported-profile',
  'unsupported-profile-region',
  'multiple-outer-regions',
  'unsupported-plane',
  'unsupported-entity',
  'unsupported-constraint',
  'unsupported-feature',
  'unsupported-command',
  'unsupported-document-version',
  'unsupported-protocol-version',
  'feature-kind-mismatch',
]);

function structuredError(error: unknown): StructuredEngineError {
  if (error instanceof GeneratedWasmEngineError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.path === undefined ? {} : { path: error.path }),
      ...(error.referenceId === undefined ? {} : { referenceId: error.referenceId }),
    };
  }
  if (error instanceof CadContractError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.path === undefined ? {} : { path: error.path }),
      ...(error.referenceId === undefined ? {} : { referenceId: error.referenceId }),
    };
  }
  if (error instanceof WorkspacePersistenceError) {
    return {
      code: 'persistence-invalid',
      message: error.message,
      path: error.path,
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  const wasmFailure = /\b(wasm|module|import|binding)\b/iu.test(message);
  return {
    code: wasmFailure ? 'wasm-load-failed' : 'engine-api-failed',
    message: message || 'The generated-WASM engine request failed.',
  };
}

function evaluationFailure(
  requestSequence: number,
  error: unknown,
): EngineFailureState {
  const structured = structuredError(error);
  return UNSUPPORTED_CODES.has(structured.code)
    ? { status: 'unsupported', requestSequence, error: structured }
    : { status: 'error', requestSequence, error: structured };
}

function stateFromSnapshot(snapshot: WorkspaceSnapshotV7 | WorkspaceSnapshotV8 | WorkspaceSnapshotV9): WorkspaceState {
  const activeEditor = snapshot.activeSketchId === undefined
    ? createDefaultWorkspaceSketchEditor([])
    : snapshot.sketchEditors[snapshot.activeSketchId];
  return {
    nodes: snapshot.workspaceVersion === 9
      ? workspaceNodesFromSnapshotV9(snapshot)
      : snapshot.workspaceVersion === 8
        ? workspaceNodesFromSnapshotV8(snapshot)
        : workspaceNodesFromSnapshotV7(snapshot),
    ...(snapshot.selectedNodeId === undefined
      ? {}
      : { selectedNodeId: snapshot.selectedNodeId }),
    viewportMode: snapshot.viewportMode,
    ...(snapshot.solidCamera === undefined ? {} : { camera: snapshot.solidCamera }),
    sketchEditor: activeEditor,
    ...(snapshot.activeSketchId === undefined ? {} : { activeSketchId: snapshot.activeSketchId }),
    ...(snapshot.selectedBodyId === undefined ? {} : { selectedBodyId: snapshot.selectedBodyId }),
    sketchEditors: snapshot.sketchEditors,
    nextSketchSequence: snapshot.nextSketchSequence,
    nextFeatureSequence: snapshot.nextFeatureSequence,
    bodyVisibility: snapshot.bodyVisibility,
    evaluation: { status: 'empty' },
    solver: { status: 'empty' },
  };
}

function editorForNodes(
  editor: WorkspaceSketchEditorStateV3,
  editorNodes: readonly WorkspaceNodeV2[],
  allocatorNodes: readonly WorkspaceNodeV2[] = editorNodes,
): WorkspaceSketchEditorStateV3 {
  const sketchNode = editorNodes.find((node) => node.type === 'sketch');
  const entities = new Map(
    editorNodes.flatMap((node) =>
      node.type === 'sketch'
        ? node.data.document.sketches[0].entities.map((entity) => [entity.id, entity] as const)
        : [],
    ),
  );
  const allowed = editor.selection.filter((reference) => {
    const entity = entities.get(reference.entityId);
    if (entity === undefined) return false;
    if (reference.target === 'entity') return true;
    if (entity.type === 'line') return reference.target === 'start' || reference.target === 'end';
    if (entity.type === 'circle') {
      return reference.target === 'center' || reference.target === 'radius';
    }
    return (
      reference.target === 'center' ||
      reference.target === 'radius' ||
      reference.target === 'arc-start' ||
      reference.target === 'arc-end'
    );
  });
  const constraintIds = new Set(
    editorNodes.flatMap((node) =>
      node.type === 'sketch'
        ? node.data.document.sketches[0].constraints.map((constraint) => constraint.id)
        : [],
    ),
  );
  const next: WorkspaceSketchEditorStateV3 = {
    ...editor,
    selection: allowed,
    nextEntitySequence: Math.max(
      editor.nextEntitySequence,
      deriveNextEntitySequence(allocatorNodes),
    ),
    nextConstraintSequence: Math.max(
      editor.nextConstraintSequence,
      deriveNextConstraintSequence(allocatorNodes),
    ),
  };
  if (
    next.selectedConstraintId !== undefined &&
    !constraintIds.has(next.selectedConstraintId)
  ) {
    delete next.selectedConstraintId;
  }
  if (
    sketchNode !== undefined &&
    editor.loadedSketchId === sketchNode.id
  ) {
    next.loadedSketchId = sketchNode.id;
  } else {
    delete next.loadedSketchId;
  }
  return next;
}

function sequenceAfterId(id: string, kind: 'sketch' | 'feature'): number {
  const expression = kind === 'sketch' ? /^sketch-(\d+)$/u : /^extrude-(\d+)$/u;
  const match = expression.exec(id);
  return match === null ? 1 : Number(match[1]) + 1;
}

function cascadeRemovalOrder(nodes: readonly WorkspaceNodeV2[], nodeId: string): string[] {
  const removed = new Set([nodeId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const candidate of nodes) {
      if (candidate.type !== 'feature' || removed.has(candidate.id)) continue;
      const sourceWasRemoved = removed.has(candidate.data.sketchId);
      const targetBodyWasRemoved = candidate.data.operation !== 'new-body'
        && removed.has(candidate.data.targetBodyId ?? '');
      if (!sourceWasRemoved && !targetBodyWasRemoved) continue;
      removed.add(candidate.id);
      changed = true;
    }
  }
  return nodes.filter((candidate) => removed.has(candidate.id)).map((candidate) => candidate.id);
}

function derivedNodeSequence(
  nodes: readonly WorkspaceNodeV2[],
  kind: 'sketch' | 'feature',
): number {
  return nodes.reduce(
    (next, node) => Math.max(next, sequenceAfterId(node.id, kind)),
    1,
  );
}

function mergeSolvedSketchV4(
  source: SketchV4,
  solved: SketchV1 | SketchV3 | SketchV4,
): SketchV4 {
  return {
    ...source,
    entities: solved.entities,
    constraints: structuredClone(source.constraints),
  };
}

function mergeSolvedSketchV3(source: SketchV3, solved: SketchV1): SketchV3 {
  return {
    ...source,
    entities: solved.entities,
    constraints: structuredClone(source.constraints),
  };
}

type AnyWorkspaceSnapshot =
  | WorkspaceSnapshotV1
  | WorkspaceSnapshotV2
  | WorkspaceSnapshotV3
  | WorkspaceSnapshotV4
  | WorkspaceSnapshotV5
  | WorkspaceSnapshotV6
  | WorkspaceSnapshotV7
  | WorkspaceSnapshotV8
  | WorkspaceSnapshotV9;

function migrateToWorkspaceV7(initial: AnyWorkspaceSnapshot): WorkspaceSnapshotV7 {
  if (initial.workspaceVersion === 8 || initial.workspaceVersion === 9)
    throw new CadContractError('unsupported-protocol-version', 'Workspace v8/v9 requires an appropriate versioned client.');
  if (initial.workspaceVersion === 7) return parseWorkspaceSnapshotV7(initial);
  if (initial.workspaceVersion === 6) return migrateWorkspaceSnapshotV6(initial);
  if (initial.workspaceVersion === 5) {
    return migrateWorkspaceSnapshotV6(migrateWorkspaceSnapshotV5(initial));
  }
  if (initial.workspaceVersion === 4) {
    return migrateWorkspaceSnapshotV6(
      migrateWorkspaceSnapshotV5(migrateWorkspaceSnapshotV4(initial)),
    );
  }
  if (initial.workspaceVersion === 3) {
    return migrateWorkspaceSnapshotV6(
      migrateWorkspaceSnapshotV5(
        migrateWorkspaceSnapshotV4(migrateWorkspaceSnapshotV3(initial)),
      ),
    );
  }
  if (initial.workspaceVersion === 2) {
    return migrateToWorkspaceV7(migrateWorkspaceSnapshotV2(initial));
  }
  return migrateToWorkspaceV7(migrateWorkspaceSnapshotV1(initial));
}

interface EvaluationOverrides {
  selectedNodeId?: string;
  selectedBodyId?: string;
  activeSketchId?: string;
  viewportMode?: ViewportMode;
  camera?: CameraState;
  sketchEditors?: Record<string, WorkspaceSketchEditorStateV3>;
  bodyVisibility?: Record<string, boolean>;
  nextSketchSequence?: number;
  nextFeatureSequence?: number;
  clearPersistenceError?: boolean;
}

export class EngineWorkspace {
  private readonly listeners = new Set<WorkspaceListener>();
  private requestSequence = 0;
  private disposed = false;
  private state: WorkspaceState;
  private readonly incidence: boolean;
  private readonly tangency: boolean;
  private readonly undoStack: (WorkspaceSnapshotV7 | WorkspaceSnapshotV8 | WorkspaceSnapshotV9)[] = [];
  private readonly redoStack: (WorkspaceSnapshotV7 | WorkspaceSnapshotV8 | WorkspaceSnapshotV9)[] = [];

  constructor(
    private readonly engine: ExtrudeEngineClient,
    initialSnapshot?: AnyWorkspaceSnapshot,
  ) {
    if (initialSnapshot?.workspaceVersion === 9 && engine.evaluateDocumentV10 === undefined) {
      throw new CadContractError(
        'unsupported-protocol-version',
        'Workspace v9 requires a protocol-v10 client.',
        '$.protocolVersion'
      );
    }
    // A versioned restored source chooses its own protocol. Adding v10 to a
    // generated client must not silently upgrade an explicitly supplied v8
    // workspace or bypass its v9 correlation / request path.
    this.tangency = initialSnapshot?.workspaceVersion === 9 ||
      (initialSnapshot === undefined && engine.evaluateDocumentV10 !== undefined);
    this.incidence =
      this.tangency ||
      engine.evaluateDocumentV9 !== undefined ||
      initialSnapshot?.workspaceVersion === 8;
    const initial = initialSnapshot ?? {
      workspaceVersion: 7,
      document: { documentVersion: 4, units: 'millimeter', sketches: [], features: [] },
      graph: [],
      viewportMode: 'sketch',
      sketchEditors: {},
      nextSketchSequence: 1,
      nextFeatureSequence: 1,
      bodyVisibility: {},
    };
    const snapshot = this.migrateSnapshot(initial);
    this.state = stateFromSnapshot(snapshot);
  }

  private parseSnapshot(value: unknown): WorkspaceSnapshotV7 | WorkspaceSnapshotV8 | WorkspaceSnapshotV9 {
    return this.tangency
      ? parseWorkspaceSnapshotV9(value)
      : this.incidence
        ? parseWorkspaceSnapshotV8(value)
        : parseWorkspaceSnapshotV7(value);
  }
  private migrateSnapshot(
    value: AnyWorkspaceSnapshot
  ): WorkspaceSnapshotV7 | WorkspaceSnapshotV8 | WorkspaceSnapshotV9 {
    if (this.tangency) {
      if (value.workspaceVersion === 9) return parseWorkspaceSnapshotV9(value);
      const v8 = value.workspaceVersion === 8
        ? parseWorkspaceSnapshotV8(value)
        : migrateWorkspaceSnapshotV7(migrateToWorkspaceV7(value));
      return migrateWorkspaceSnapshotV8(v8);
    }
    if (this.incidence)
      return value.workspaceVersion === 8
        ? parseWorkspaceSnapshotV8(value)
        : migrateWorkspaceSnapshotV7(migrateToWorkspaceV7(value));
    return migrateToWorkspaceV7(value);
  }
  private buildDocument(nodes: readonly WorkspaceNodeV2[]): CadDocumentV4 | CadDocumentV5 | CadDocumentV6 {
    return this.tangency
      ? buildCanonicalDocumentV6(nodes)
      : this.incidence
        ? buildCanonicalDocumentV5(nodes)
        : buildCanonicalDocumentV4(nodes);
  }
  private createSketchNode(sketch: SketchV6) {
    if (this.tangency) return createWorkspaceSketchNodeV6(sketch);
    if (this.incidence) return createWorkspaceSketchNodeV5(sketch as SketchV5);
    const document = validateCadDocumentV4({documentVersion:4,units:'millimeter',sketches:[sketch],features:[]});
    return createWorkspaceSketchNodeV4(document.sketches[0]);
  }
  getSnapshot = (): WorkspaceState => this.state;

  subscribe = (listener: WorkspaceListener): (() => void) => {
    if (this.disposed) return () => undefined;
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  exportSnapshot(): WorkspaceSnapshotV7 | WorkspaceSnapshotV8 | WorkspaceSnapshotV9 {
    return this.parseSnapshot({
      workspaceVersion: this.tangency ? 9 : this.incidence ? 8 : 7,
      document: this.buildDocument(this.state.nodes),
      graph: this.state.nodes.map((node) => ({
        id: node.id,
        type: node.type,
        name: node.name,
        dependencies: [...node.dependencies],
      })),
      ...(this.state.activeSketchId === undefined
        ? {}
        : { activeSketchId: this.state.activeSketchId }),
      ...(this.state.selectedNodeId === undefined
        ? {}
        : { selectedNodeId: this.state.selectedNodeId }),
      ...(this.state.selectedBodyId === undefined
        ? {}
        : { selectedBodyId: this.state.selectedBodyId }),
      viewportMode: this.state.viewportMode,
      ...(this.state.camera === undefined ? {} : { solidCamera: this.state.camera }),
      sketchEditors: this.state.sketchEditors,
      nextSketchSequence: this.state.nextSketchSequence,
      nextFeatureSequence: this.state.nextFeatureSequence,
      bodyVisibility: this.state.bodyVisibility,
    });
  }

  saveSketch(sketch: SketchV6): Promise<EngineEvaluationState> {
    this.assertActive();
    if (this.state.nodes.some((node) => node.id === sketch.id)) {
      throw new CadContractError(
        'duplicate-id',
        `Workspace node '${sketch.id}' already exists.`,
        '$.nodes',
        sketch.id,
      );
    }
    const node = this.createSketchNode(sketch);
    const nodes = [...this.state.nodes, node];
    this.buildDocument(nodes);
    this.recordGraphTransaction();
    const editor = {
      ...createDefaultWorkspaceSketchEditor([node]),
      loadedSketchId: node.id,
    };
    return this.evaluateNodes(nodes, {
      selectedNodeId: node.id,
      activeSketchId: node.id,
      viewportMode: 'sketch',
      sketchEditors: { ...this.state.sketchEditors, [node.id]: editor },
      nextSketchSequence: Math.max(
        this.state.nextSketchSequence,
        sequenceAfterId(node.id, 'sketch'),
      ),
    });
  }

  async replaceSketch(sketch: SketchV6): Promise<EngineEvaluationState> {
    this.assertActive();
    const existing = this.state.nodes.find(
      (node) => node.type === 'sketch' && node.id === sketch.id,
    );
    if (!existing) {
      throw new CadContractError(
        'invalid-request',
        'No saved sketch exists to replace. Save the sketch first.',
        '$.nodes',
      );
    }
    const node = this.createSketchNode(sketch);
    if (existing.name !== sketch.name) {
      throw new CadContractError(
        'invalid-reference',
        `Replacement sketch name '${sketch.name}' must match '${existing.name}'.`,
        '$.sketches[0].name',
        sketch.id,
      );
    }
    const nodes = this.state.nodes.map((candidate) =>
      candidate.type === 'sketch' && candidate.id === sketch.id ? node : candidate,
    );
    if (
      this.engine.evaluateDocument === undefined &&
      !nodes.some((candidate) => candidate.type === 'feature') &&
      sketch.constraints.length === 0
    ) {
      this.commit({
        ...this.state,
        nodes,
        selectedNodeId: node.id,
        sketchEditor: editorForNodes(this.state.sketchEditor, [node]),
        sketchEditors: {
          ...this.state.sketchEditors,
          [node.id]: editorForNodes(this.state.sketchEditors[node.id] ?? this.state.sketchEditor, [node]),
        },
        evaluation: { status: 'empty' },
        solver: { status: 'empty' },
      });
      return this.state.evaluation;
    }
    return this.evaluateNodes(nodes);
  }

  createExtrude(featureValue: ExtrudeFeatureV1 | ExtrudeFeatureV2): Promise<EngineEvaluationState> {
    this.assertActive();
    const feature: ExtrudeFeatureV2 = 'operation' in featureValue
      ? featureValue
      : { ...featureValue, operation: 'new-body' };
    if (this.state.nodes.some((node) => node.id === feature.id)) {
      throw new CadContractError(
        'duplicate-id',
        `Workspace node '${feature.id}' already exists.`,
        '$.nodes',
        feature.id,
      );
    }
    const node = createWorkspaceExtrudeNodeV2(feature);
    const nodes: WorkspaceNodeV2[] = [...this.state.nodes, node];
    this.buildDocument(nodes);
    this.recordGraphTransaction();
    return this.evaluateNodes(nodes, {
      selectedNodeId: node.id,
      selectedBodyId: feature.operation === 'new-body' ? node.id : feature.targetBodyId,
      viewportMode: 'solid',
      bodyVisibility: feature.operation === 'new-body'
        ? { ...this.state.bodyVisibility, [node.id]: true }
        : this.state.bodyVisibility,
      nextFeatureSequence: Math.max(
        this.state.nextFeatureSequence,
        sequenceAfterId(node.id, 'feature'),
      ),
    });
  }

  updateExtrudeDistance(
    featureId: string,
    distance: number,
  ): Promise<EngineEvaluationState> {
    this.assertActive();
    if (!Number.isFinite(distance) || distance <= 0) {
      throw new CadContractError(
        'invalid-number',
        'Extrude distance must be a positive finite number.',
        '$.features[0].distance',
        featureId,
      );
    }
    let found = false;
    const nodes = this.state.nodes.map((node): WorkspaceNodeV2 => {
      if (node.type !== 'feature' || node.id !== featureId) return node;
      found = true;
      return {
        ...node,
        data: { ...node.data, distance },
      };
    });
    if (!found) {
      throw new CadContractError(
        'feature-not-found',
        `Feature '${featureId}' was not found.`,
        '$.featureId',
        featureId,
      );
    }
    this.recordGraphTransaction();
    return this.evaluateNodes(nodes, {
      selectedNodeId: featureId,
      ...(this.state.bodyVisibility[featureId]
        ? { selectedBodyId: featureId }
        : (() => {
            const feature = nodes.find((node) => node.type === 'feature' && node.id === featureId);
            return feature?.type === 'feature' && feature.data.operation !== 'new-body'
              ? { selectedBodyId: feature.data.targetBodyId }
              : {};
          })()),
    });
  }

  reevaluate(): Promise<EngineEvaluationState> {
    this.assertActive();
    return this.evaluateNodes(this.state.nodes);
  }

  async restore(snapshotValue: AnyWorkspaceSnapshot): Promise<EngineEvaluationState> {
    this.assertActive();
    const snapshot = this.migrateSnapshot(snapshotValue);
    const next = stateFromSnapshot(snapshot);
    this.requestSequence += 1;
    this.commit(next);
    const nodes = snapshot.workspaceVersion === 9
      ? workspaceNodesFromSnapshotV9(snapshot)
      : snapshot.workspaceVersion === 8
        ? workspaceNodesFromSnapshotV8(snapshot)
        : workspaceNodesFromSnapshotV7(snapshot);
    if (nodes.length === 0) {
      return next.evaluation;
    }
    return this.evaluateNodes(nodes);
  }

  selectNode(selectedNodeId?: string): void {
    this.assertActive();
    if (
      selectedNodeId !== undefined &&
      !this.state.nodes.some((node) => node.id === selectedNodeId)
    ) {
      throw new CadContractError(
        'missing-reference',
        `Workspace node '${selectedNodeId}' was not found.`,
        '$.selectedNodeId',
        selectedNodeId,
      );
    }
    const selectedNode = this.state.nodes.find((node) => node.id === selectedNodeId);
    const candidateBodyId = selectedNode?.type === 'feature'
      ? selectedNode.data.operation === 'new-body'
        ? selectedNode.id
        : selectedNode.data.targetBodyId
      : undefined;
    const selectedBodyId = candidateBodyId !== undefined && this.state.bodyVisibility[candidateBodyId]
      ? candidateBodyId
      : undefined;
    this.commit({
      ...this.state,
      ...(selectedNodeId === undefined ? { selectedNodeId: undefined } : { selectedNodeId }),
      ...(selectedBodyId === undefined ? { selectedBodyId: undefined } : { selectedBodyId }),
    });
  }

  setViewportMode(viewportMode: ViewportMode): void {
    this.assertActive();
    this.commit({ ...this.state, viewportMode });
  }

  setCamera(camera: CameraState): void {
    this.assertActive();
    const validated = this.parseSnapshot({
      ...this.exportSnapshot(),
      solidCamera: camera,
    });
    this.commit({ ...this.state, camera: validated.solidCamera });
  }

  setSketchEditorState(sketchEditor: WorkspaceSketchEditorStateV3): void {
    this.assertActive();
    if (this.state.activeSketchId === undefined) {
      throw new CadContractError(
        'missing-reference',
        'No active sketch exists for editor state.',
        '$.activeSketchId',
      );
    }
    const validated = this.parseSnapshot({
      ...this.exportSnapshot(),
      sketchEditors: {
        ...this.state.sketchEditors,
        [this.state.activeSketchId]: sketchEditor,
      },
    });
    this.commit({
      ...this.state,
      sketchEditor: validated.sketchEditors[this.state.activeSketchId],
      sketchEditors: validated.sketchEditors,
    });
  }

  reportPersistenceError(error: unknown): void {
    this.assertActive();
    this.commit({ ...this.state, persistenceError: structuredError(error) });
  }

  clearPersistenceError(): void {
    this.assertActive();
    if (this.state.persistenceError === undefined) return;
    const state = { ...this.state };
    delete state.persistenceError;
    this.commit(state);
  }

  clearWorkspace(): void {
    this.assertActive();
    this.requestSequence += 1;
    this.commit({
      nodes: [],
      viewportMode: 'sketch',
      sketchEditor: createDefaultWorkspaceSketchEditor([]),
      sketchEditors: {},
      nextSketchSequence: 1,
      nextFeatureSequence: 1,
      bodyVisibility: {},
      evaluation: { status: 'empty' },
      solver: { status: 'empty' },
    });
  }

  activateSketch(sketchId: string): void {
    this.assertActive();
    const node = this.state.nodes.find(
      (candidate) => candidate.type === 'sketch' && candidate.id === sketchId,
    );
    if (node === undefined) {
      throw new CadContractError(
        'missing-reference',
        `Sketch '${sketchId}' was not found.`,
        '$.activeSketchId',
        sketchId,
      );
    }
    const editor = this.state.sketchEditors[sketchId] ?? {
      ...createDefaultWorkspaceSketchEditor([node]),
      loadedSketchId: sketchId,
    };
    this.commit({
      ...this.state,
      activeSketchId: sketchId,
      selectedNodeId: sketchId,
      selectedBodyId: undefined,
      viewportMode: 'sketch',
      sketchEditor: editor,
      sketchEditors: { ...this.state.sketchEditors, [sketchId]: editor },
    });
  }

  selectBody(bodyId?: string): void {
    this.assertActive();
    if (bodyId === undefined) {
      this.commit({ ...this.state, selectedBodyId: undefined, selectedNodeId: undefined });
      return;
    }
    const feature = this.state.nodes.find(
      (node) =>
        node.type === 'feature' &&
        node.data.operation === 'new-body' &&
        node.id === bodyId,
    );
    if (feature === undefined) {
      throw new CadContractError(
        'missing-reference',
        `Body '${bodyId}' was not found.`,
        '$.selectedBodyId',
        bodyId,
      );
    }
    if (!this.state.bodyVisibility[bodyId]) {
      throw new CadContractError(
        'invalid-reference',
        `Hidden body '${bodyId}' cannot be selected.`,
        '$.selectedBodyId',
        bodyId,
      );
    }
    this.commit({
      ...this.state,
      selectedBodyId: bodyId,
      selectedNodeId: bodyId,
      viewportMode: 'solid',
    });
  }

  setBodyVisibility(bodyId: string, visible: boolean): void {
    this.assertActive();
    if (!this.state.nodes.some(
      (node) => node.type === 'feature' && node.data.operation === 'new-body' && node.id === bodyId,
    )) {
      throw new CadContractError(
        'missing-reference',
        `Body '${bodyId}' was not found.`,
        '$.bodyVisibility',
        bodyId,
      );
    }
    this.recordGraphTransaction();
    this.commit({
      ...this.state,
      bodyVisibility: { ...this.state.bodyVisibility, [bodyId]: visible },
      ...(!visible && this.state.selectedBodyId === bodyId
        ? { selectedBodyId: undefined, selectedNodeId: undefined }
        : {}),
    });
  }

  renameNode(nodeId: string, name: string): Promise<EngineEvaluationState> {
    this.assertActive();
    if (name.length === 0 || name.trim() !== name) {
      throw new CadContractError(
        'invalid-id',
        'Node names must be non-empty without surrounding whitespace.',
        '$.name',
      );
    }
    let found = false;
    const nodes = this.state.nodes.map((node): WorkspaceNodeV2 => {
      if (node.id !== nodeId) return node;
      found = true;
      if (node.type === 'feature') {
        return { ...node, name, data: { ...node.data, name } };
      }
      const document = structuredClone(node.data.document);
      document.sketches[0].name = name;
      return { ...node, name, data: { ...node.data, document } };
    });
    if (!found) {
      throw new CadContractError('missing-reference', `Node '${nodeId}' was not found.`, '$.nodeId', nodeId);
    }
    this.buildDocument(nodes);
    this.recordGraphTransaction();
    return this.evaluateNodes(nodes);
  }

  reorderNode(nodeId: string, targetIndex: number): Promise<EngineEvaluationState> {
    this.assertActive();
    if (!Number.isSafeInteger(targetIndex) || targetIndex < 0 || targetIndex >= this.state.nodes.length) {
      throw new CadContractError('invalid-number', 'Node order index is out of range.', '$.targetIndex');
    }
    const sourceIndex = this.state.nodes.findIndex((node) => node.id === nodeId);
    if (sourceIndex < 0) {
      throw new CadContractError('missing-reference', `Node '${nodeId}' was not found.`, '$.nodeId', nodeId);
    }
    const nodes = [...this.state.nodes];
    const [node] = nodes.splice(sourceIndex, 1);
    nodes.splice(targetIndex, 0, node);
    this.buildDocument(nodes);
    this.recordGraphTransaction();
    return this.evaluateNodes(nodes);
  }

  deleteNode(nodeId: string, cascade = false): Promise<EngineEvaluationState> {
    this.assertActive();
    if (!this.state.nodes.some((candidate) => candidate.id === nodeId)) {
      throw new CadContractError('missing-reference', `Node '${nodeId}' was not found.`, '$.nodeId', nodeId);
    }
    const removalOrder = cascadeRemovalOrder(this.state.nodes, nodeId);
    const dependentIds = removalOrder.filter((id) => id !== nodeId);
    if (dependentIds.length > 0 && !cascade) {
      throw new CadContractError(
        'invalid-reference',
        `Node '${nodeId}' has dependent features; explicit cascade deletion is required.`,
        '$.cascade',
        dependentIds[0],
      );
    }
    const removed = new Set(cascade ? removalOrder : [nodeId]);
    const nodes = this.state.nodes.filter((candidate) => !removed.has(candidate.id));
    this.buildDocument(nodes);
    const sketchEditors = { ...this.state.sketchEditors };
    const bodyVisibility = { ...this.state.bodyVisibility };
    for (const id of removed) {
      delete sketchEditors[id];
      delete bodyVisibility[id];
    }
    const activeSketchId = nodes.some(
      (candidate) => candidate.type === 'sketch' && candidate.id === this.state.activeSketchId,
    )
      ? this.state.activeSketchId
      : nodes.find((candidate) => candidate.type === 'sketch')?.id;
    const selectedNodeId = removed.has(this.state.selectedNodeId ?? '')
      ? undefined
      : this.state.selectedNodeId;
    const selectedBodyId = removed.has(this.state.selectedBodyId ?? '')
      ? undefined
      : this.state.selectedBodyId;
    this.recordGraphTransaction();
    return this.evaluateNodes(nodes, {
      activeSketchId,
      selectedNodeId,
      selectedBodyId,
      sketchEditors,
      bodyVisibility,
    });
  }

  undoGraph(): Promise<EngineEvaluationState> {
    this.assertActive();
    const snapshot = this.undoStack.pop();
    if (snapshot === undefined) return Promise.resolve(this.state.evaluation);
    this.redoStack.push(this.exportSnapshot());
    return this.applyHistorySnapshot(snapshot);
  }

  redoGraph(): Promise<EngineEvaluationState> {
    this.assertActive();
    const snapshot = this.redoStack.pop();
    if (snapshot === undefined) return Promise.resolve(this.state.evaluation);
    this.undoStack.push(this.exportSnapshot());
    return this.applyHistorySnapshot(snapshot);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.requestSequence += 1;
    this.listeners.clear();
  }

  private recordGraphTransaction(): void {
    this.undoStack.push(this.exportSnapshot());
    this.redoStack.length = 0;
  }

  private applyHistorySnapshot(snapshot: WorkspaceSnapshotV7 | WorkspaceSnapshotV8 | WorkspaceSnapshotV9): Promise<EngineEvaluationState> {
    const validated = this.parseSnapshot(snapshot);
    const next = stateFromSnapshot(validated);
    this.requestSequence += 1;
    this.commit(next);
    if (next.nodes.length === 0) return Promise.resolve(next.evaluation);
    return this.evaluateNodes(next.nodes);
  }

  private async evaluateNodes(
    nodes: WorkspaceNodeV2[],
    overrides: EvaluationOverrides = {},
  ): Promise<EngineEvaluationState> {
    if (this.incidence || this.engine.evaluateDocumentV8 !== undefined) {
      return this.evaluateNodesModern(nodes, overrides);
    }
    try {
      const document = buildCanonicalDocumentV4(nodes);
      if (
        firstRadialConstraint(document) !== undefined
        || firstLineRelation(projectDocumentV4ToV3(document)) !== undefined
      ) {
        return this.evaluateNodesModern(nodes, overrides);
      }
    } catch {
      // Preserve the existing path-specific validation and failure state below.
    }
    if (
      this.engine.evaluateDocumentV7 !== undefined
      || this.engine.evaluateDocumentV6 !== undefined
    ) {
      return this.evaluateNodesModern(nodes, overrides);
    }
    if (nodes.some((node) => node.type === 'feature' && node.data.operation !== 'new-body')) {
      const sequence = ++this.requestSequence;
      const failure = evaluationFailure(
        sequence,
        new CadContractError(
          'unsupported-protocol-version',
          'Join and cut require the generated protocol-v8 engine client.',
          '$.protocolVersion',
        ),
      );
      this.commit({ ...this.state, nodes, evaluation: failure });
      return failure;
    }
    if (this.engine.evaluateDocumentV5 !== undefined) {
      return this.evaluateNodesDocument(nodes, overrides, this.engine.evaluateDocumentV5.bind(this.engine), 5);
    }
    if (this.engine.evaluateDocument !== undefined) {
      return this.evaluateNodesDocument(nodes, overrides, this.engine.evaluateDocument.bind(this.engine), 4);
    }
    return this.evaluateNodesLegacy(nodes, overrides);
  }

  private async evaluateNodesDocument(
    nodes: WorkspaceNodeV2[],
    overrides: EvaluationOverrides,
    evaluateDocument: (
      document: CadDocumentV1,
      requestId?: string,
    ) => Promise<DocumentEvaluatedResultV4 | DocumentEvaluatedResultV5>,
    protocolVersion: 4 | 5,
  ): Promise<EngineEvaluationState> {
    this.assertActive();
    const sequence = ++this.requestSequence;
    let document: CadDocumentV1;
    try {
      const documentV2 = projectDocumentV3ToV2(
        projectDocumentV4ToV3(buildCanonicalDocumentV4(nodes)),
      );
      document = {
        documentVersion: 1,
        units: 'millimeter',
        sketches: documentV2.sketches,
        features: documentV2.features.map((feature) => ({
          type: feature.type,
          id: feature.id,
          name: feature.name,
          sketchId: feature.sketchId,
          distance: feature.distance,
        })),
      };
    } catch (error: unknown) {
      const failure = evaluationFailure(sequence, error);
      this.commit({ ...this.state, nodes, evaluation: failure, solver: { status: 'error', requestSequence: sequence, error: failure.error } });
      return failure;
    }

    const sketchNodes = nodes.filter(
      (node): node is Extract<WorkspaceNodeV2, { type: 'sketch' }> => node.type === 'sketch',
    );
    const featureNodes = nodes.filter(
      (node): node is Extract<WorkspaceNodeV2, { type: 'feature' }> => node.type === 'feature',
    );
    const requestedActiveSketchId = 'activeSketchId' in overrides
      ? overrides.activeSketchId
      : this.state.activeSketchId;
    const activeSketchId = sketchNodes.some((node) => node.id === requestedActiveSketchId)
      ? requestedActiveSketchId
      : sketchNodes[0]?.id;
    const sourceEditors = overrides.sketchEditors ?? this.state.sketchEditors;
    const sketchEditors: Record<string, WorkspaceSketchEditorStateV3> = {};
    for (const node of sketchNodes) {
      const source = sourceEditors[node.id] ?? {
        ...createDefaultWorkspaceSketchEditor([node]),
        loadedSketchId: node.id,
      };
      sketchEditors[node.id] = editorForNodes(source, [node], nodes);
    }
    const sourceVisibility = overrides.bodyVisibility ?? this.state.bodyVisibility;
    const bodyVisibility = Object.fromEntries(
      featureNodes.map((node) => [node.id, sourceVisibility[node.id] ?? true]),
    );
    const requestedSelectedNodeId = 'selectedNodeId' in overrides
      ? overrides.selectedNodeId
      : this.state.selectedNodeId;
    let selectedNodeId = nodes.some((node) => node.id === requestedSelectedNodeId)
      ? requestedSelectedNodeId
      : undefined;
    const requestedSelectedBodyId = 'selectedBodyId' in overrides
      ? overrides.selectedBodyId
      : this.state.selectedBodyId;
    let selectedBodyId = featureNodes.some(
      (node) => node.id === requestedSelectedBodyId && bodyVisibility[node.id],
    )
      ? requestedSelectedBodyId
      : undefined;
    if (selectedBodyId !== undefined) selectedNodeId = selectedBodyId;
    if (selectedNodeId !== undefined && !nodes.some((node) => node.id === selectedNodeId)) {
      selectedNodeId = undefined;
      selectedBodyId = undefined;
    }
    const viewportMode = overrides.viewportMode ?? this.state.viewportMode;
    const camera = overrides.camera ?? this.state.camera;
    const durable = parseWorkspaceSnapshotV7({
      workspaceVersion: 7,
      document: buildCanonicalDocumentV4(nodes),
      graph: nodes.map((node) => ({ id: node.id, type: node.type, name: node.name, dependencies: [...node.dependencies] })),
      ...(activeSketchId === undefined ? {} : { activeSketchId }),
      ...(selectedNodeId === undefined ? {} : { selectedNodeId }),
      ...(selectedBodyId === undefined ? {} : { selectedBodyId }),
      viewportMode,
      ...(camera === undefined ? {} : { solidCamera: camera }),
      sketchEditors,
      nextSketchSequence: Math.max(
        overrides.nextSketchSequence ?? this.state.nextSketchSequence,
        derivedNodeSequence(nodes, 'sketch'),
      ),
      nextFeatureSequence: Math.max(
        overrides.nextFeatureSequence ?? this.state.nextFeatureSequence,
        derivedNodeSequence(nodes, 'feature'),
      ),
      bodyVisibility,
    });
    const baseState = stateFromSnapshot(durable);
    baseState.evaluation = nodes.length === 0
      ? { status: 'empty' }
      : { status: 'loading', requestSequence: sequence };
    const activeSketch = document.sketches.find((sketch) => sketch.id === activeSketchId);
    baseState.solver = activeSketch?.constraints.length
      ? { status: 'loading', requestSequence: sequence, sketchId: activeSketch.id }
      : { status: 'empty' };
    if (!overrides.clearPersistenceError && this.state.persistenceError !== undefined) {
      baseState.persistenceError = this.state.persistenceError;
    }
    this.commit(baseState);
    if (nodes.length === 0) return baseState.evaluation;

    const requestId = `workspace-document-${sequence}`;
    try {
      const engineResult = await evaluateDocument(document, requestId);
      const envelope = {
        protocolVersion,
        requestId,
        ok: true,
        result: engineResult,
      };
      const response = protocolVersion === 5
        ? parseEngineResponseV5(envelope)
        : parseEngineResponseV4(envelope);
      if (!response.ok) {
        throw new CadContractError(
          response.error.code,
          response.error.message,
          response.error.path,
          response.error.referenceId,
        );
      }
      const result = response.result;
      if (
        result.solvedSketches.length !== document.sketches.length ||
        result.solvedSketches.some(
          (entry, index) => entry.sketchId !== document.sketches[index].id,
        )
      ) {
        throw new CadContractError(
          'invalid-reference',
          `Protocol v${protocolVersion} solved-sketch order does not match document order.`,
          '$.result.solvedSketches',
        );
      }
      if (
        result.bodies.length !== document.features.length ||
        result.bodies.some(
          (body, index) =>
            body.featureId !== document.features[index].id ||
            body.bodyId !== document.features[index].id,
        )
      ) {
        throw new CadContractError(
          'invalid-reference',
          `Protocol v${protocolVersion} body order and identity must match feature order.`,
          '$.result.bodies',
        );
      }
      if (sequence !== this.requestSequence || this.disposed) return this.state.evaluation;

      const solvedById = new Map(
        result.solvedSketches.map((entry) => [entry.sketchId, entry.solvedSketch] as const),
      );
      const solvedNodes = nodes.map((node): WorkspaceNodeV2 =>
        node.type === 'sketch'
          ? createWorkspaceSketchNodeV4(mergeSolvedSketchV4(
              node.data.document.sketches[0] as SketchV4,
              solvedById.get(node.id) ??
                (() => {
                  throw new CadContractError(
                    'missing-reference',
                    `Solved sketch '${node.id}' is missing.`,
                    '$.result.solvedSketches',
                    node.id,
                  );
                })(),
            ))
          : node,
      );
      buildCanonicalDocumentV4(solvedNodes);
      const solvedEditors: Record<string, WorkspaceSketchEditorStateV3> = {};
      for (const node of solvedNodes) {
        if (node.type === 'sketch') {
          solvedEditors[node.id] = editorForNodes(sketchEditors[node.id], [node], solvedNodes);
        }
      }
      const activeSolved = result.solvedSketches.find((entry) => entry.sketchId === activeSketchId);
      const ready: EngineEvaluationState = { status: 'ready', requestSequence: sequence, result };
      this.commit({
        ...baseState,
        nodes: solvedNodes,
        sketchEditors: solvedEditors,
        sketchEditor: activeSketchId === undefined
          ? createDefaultWorkspaceSketchEditor([])
          : solvedEditors[activeSketchId],
        evaluation: ready,
        solver: activeSolved?.solver === undefined
          ? { status: 'empty' }
          : {
              status: 'ready',
              requestSequence: sequence,
              sketchId: activeSolved.sketchId,
              diagnostics: activeSolved.solver,
            },
      });
      return ready;
    } catch (error: unknown) {
      if (sequence !== this.requestSequence || this.disposed) return this.state.evaluation;
      const failure = evaluationFailure(sequence, error);
      this.commit({
        ...baseState,
        evaluation: failure,
        solver: activeSketch?.constraints.length
          ? {
              status: failure.status === 'unsupported' ? 'unsupported' : 'error',
              requestSequence: sequence,
              error: failure.error,
            }
          : { status: 'empty' },
      });
      return failure;
    }
  }

  private async evaluateNodesModern(
    nodes: WorkspaceNodeV2[],
    overrides: EvaluationOverrides,
  ): Promise<EngineEvaluationState> {
    this.assertActive();
    const sequence = ++this.requestSequence;
    let document: CadDocumentV4 | CadDocumentV5 | CadDocumentV6;
    try {
      document = this.buildDocument(nodes);
    } catch (error: unknown) {
      const failure = evaluationFailure(sequence, error);
      this.commit({
        ...this.state,
        nodes,
        evaluation: failure,
        solver: { status: 'error', requestSequence: sequence, error: failure.error },
      });
      return failure;
    }
    const sketchNodes = nodes.filter(
      (node): node is Extract<WorkspaceNodeV2, { type: 'sketch' }> => node.type === 'sketch',
    );
    const seedFeatures = nodes.filter(
      (node) => node.type === 'feature' && node.data.operation === 'new-body',
    );
    const requestedActiveSketchId = 'activeSketchId' in overrides
      ? overrides.activeSketchId
      : this.state.activeSketchId;
    const activeSketchId = sketchNodes.some((node) => node.id === requestedActiveSketchId)
      ? requestedActiveSketchId
      : sketchNodes[0]?.id;
    const sourceEditors = overrides.sketchEditors ?? this.state.sketchEditors;
    const sketchEditors: Record<string, WorkspaceSketchEditorStateV3> = {};
    for (const node of sketchNodes) {
      const source = sourceEditors[node.id] ?? {
        ...createDefaultWorkspaceSketchEditor([node]),
        loadedSketchId: node.id,
      };
      sketchEditors[node.id] = editorForNodes(source, [node], nodes);
    }
    const sourceVisibility = overrides.bodyVisibility ?? this.state.bodyVisibility;
    const bodyVisibility = Object.fromEntries(
      seedFeatures.map((node) => [node.id, sourceVisibility[node.id] ?? true]),
    );
    const requestedSelectedNodeId = 'selectedNodeId' in overrides
      ? overrides.selectedNodeId
      : this.state.selectedNodeId;
    const selectedNodeId = nodes.some((node) => node.id === requestedSelectedNodeId)
      ? requestedSelectedNodeId
      : undefined;
    const requestedSelectedBodyId = 'selectedBodyId' in overrides
      ? overrides.selectedBodyId
      : this.state.selectedBodyId;
    const selectedBodyId = seedFeatures.some(
      (node) => node.id === requestedSelectedBodyId && bodyVisibility[node.id],
    )
      ? requestedSelectedBodyId
      : undefined;
    const durable = this.parseSnapshot({
      workspaceVersion: this.tangency ? 9 : this.incidence ? 8 : 7,
      document,
      graph: nodes.map((node) => ({
        id: node.id,
        type: node.type,
        name: node.name,
        dependencies: [...node.dependencies],
      })),
      ...(activeSketchId === undefined ? {} : { activeSketchId }),
      ...(selectedNodeId === undefined ? {} : { selectedNodeId }),
      ...(selectedBodyId === undefined ? {} : { selectedBodyId }),
      viewportMode: overrides.viewportMode ?? this.state.viewportMode,
      ...((overrides.camera ?? this.state.camera) === undefined
        ? {}
        : { solidCamera: overrides.camera ?? this.state.camera }),
      sketchEditors,
      nextSketchSequence: Math.max(
        overrides.nextSketchSequence ?? this.state.nextSketchSequence,
        derivedNodeSequence(nodes, 'sketch'),
      ),
      nextFeatureSequence: Math.max(
        overrides.nextFeatureSequence ?? this.state.nextFeatureSequence,
        derivedNodeSequence(nodes, 'feature'),
      ),
      bodyVisibility,
    });
    const baseState = stateFromSnapshot(durable);
    baseState.evaluation = nodes.length === 0
      ? { status: 'empty' }
      : { status: 'loading', requestSequence: sequence };
    const activeSketch = document.sketches.find((sketch) => sketch.id === activeSketchId);
    baseState.solver = activeSketch?.constraints.length
      ? { status: 'loading', requestSequence: sequence, sketchId: activeSketch.id }
      : { status: 'empty' };
    if (!overrides.clearPersistenceError && this.state.persistenceError !== undefined) {
      baseState.persistenceError = this.state.persistenceError;
    }
    this.commit(baseState);
    if (nodes.length === 0) return baseState.evaluation;

    const protocolVersion = this.tangency ? 10 : this.incidence ? 9 : this.engine.evaluateDocumentV8 !== undefined
      ? 8
      : this.engine.evaluateDocumentV7 !== undefined
        ? 7
        : 6;
    const requestId = `workspace-document-v${protocolVersion}-${sequence}`;
    try {
      let result: DocumentEvaluatedResultV7 | DocumentEvaluatedResultV8 | DocumentEvaluatedResultV9 | DocumentEvaluatedResultV10;
      if (document.documentVersion === 6) {
        if (this.engine.evaluateDocumentV10 === undefined) {
          throw new CadContractError(
            'unsupported-protocol-version',
            'Workspace v9 requires protocol v10.',
            '$.protocolVersion'
          );
        }
        const response = parseEngineResponseV10({
          protocolVersion: 10,
          requestId,
          ok: true,
          result: await this.engine.evaluateDocumentV10(document, requestId),
        });
        if (!response.ok) {
          throw new CadContractError(
            response.error.code, response.error.message,
            response.error.path, response.error.referenceId
          );
        }
        result = correlateDocumentResultV10(document, response.result);
      } else if (document.documentVersion === 5) {
        if (this.engine.evaluateDocumentV9 === undefined) throw new CadContractError('unsupported-protocol-version','Workspace v8 requires protocol v9.');
        const response = parseEngineResponseV9({protocolVersion:9,requestId,ok:true,result:await this.engine.evaluateDocumentV9(document,requestId)});
        if (!response.ok) throw new CadContractError(response.error.code,response.error.message,response.error.path,response.error.referenceId);
        result = correlateDocumentResultV9(document,response.result);
      } else if (this.engine.evaluateDocumentV8 !== undefined) {
        const response = parseEngineResponseV8({
          protocolVersion: 8,
          requestId,
          ok: true,
          result: await this.engine.evaluateDocumentV8(document, requestId),
        });
        if (!response.ok) {
          throw new CadContractError(response.error.code, response.error.message, response.error.path, response.error.referenceId);
        }
        result = correlateDocumentResultV8(document, response.result);
      } else {
        const radial = firstRadialConstraint(document);
        if (radial !== undefined) {
          throw new CadContractError(
            'unsupported-protocol-version',
            'Radius, equal-radius, and concentric constraints require the generated protocol-v8 engine client.',
            '$.protocolVersion',
            radial.id,
          );
        }
        const documentV3 = projectDocumentV4ToV3(document);
        if (this.engine.evaluateDocumentV7 !== undefined) {
        const response = parseEngineResponseV7({
          protocolVersion: 7,
          requestId,
          ok: true,
            result: await this.engine.evaluateDocumentV7(documentV3, requestId),
        });
        if (!response.ok) {
          throw new CadContractError(response.error.code, response.error.message, response.error.path, response.error.referenceId);
        }
          result = correlateDocumentResultV7(documentV3, response.result);
        } else {
          const unsupported = firstLineRelation(documentV3);
        if (unsupported !== undefined) {
          throw new CadContractError(
            'unsupported-protocol-version',
            'Line-relation constraints require the generated protocol-v7 engine client.',
            '$.protocolVersion',
            unsupported.id,
          );
        }
          const legacyDocument = projectDocumentV3ToV2(documentV3);
        const response = parseEngineResponseV6({
          protocolVersion: 6,
          requestId,
          ok: true,
          result: await this.engine.evaluateDocumentV6!(legacyDocument, requestId),
        });
        if (!response.ok) {
          throw new CadContractError(response.error.code, response.error.message, response.error.path, response.error.referenceId);
        }
        result = {
          ...response.result,
          solvedSketches: response.result.solvedSketches.map((entry, index) => ({
            ...entry,
              solvedSketch: mergeSolvedSketchV3(documentV3.sketches[index], entry.solvedSketch),
          })),
        };
        }
      }
      if (
        result.solvedSketches.length !== document.sketches.length ||
        result.solvedSketches.some((entry, index) => entry.sketchId !== document.sketches[index].id)
      ) {
        throw new CadContractError('invalid-reference', `Protocol v${protocolVersion} solved-sketch order does not match document order.`, '$.result.solvedSketches');
      }
      const lineages = new Map<string, { applied: string[]; sketches: string[] }>();
      for (let index = 0; index < document.features.length; index += 1) {
        const feature = document.features[index];
        const expectedBodyId = feature.operation === 'new-body' ? feature.id : feature.targetBodyId!;
        const featureResult = result.featureResults[index];
        if (
          featureResult === undefined ||
          featureResult.featureId !== feature.id ||
          featureResult.operation !== feature.operation ||
          featureResult.bodyId !== expectedBodyId ||
          featureResult.effect !== (feature.operation === 'new-body' ? 'created' : 'modified') ||
          featureResult.historyPosition !== index
        ) {
          throw new CadContractError('invalid-reference', `Protocol v${protocolVersion} feature lineage does not match document order.`, '$.result.featureResults', feature.id);
        }
        if (feature.operation === 'new-body') {
          lineages.set(feature.id, { applied: [feature.id], sketches: [feature.sketchId] });
        } else {
          const lineage = lineages.get(expectedBodyId);
          if (lineage === undefined) {
            throw new CadContractError('invalid-reference', `Protocol v${protocolVersion} references an unknown target body.`, '$.result.featureResults', expectedBodyId);
          }
          lineage.applied.push(feature.id);
          lineage.sketches.push(feature.sketchId);
        }
      }
      if (result.featureResults.length !== document.features.length || result.bodies.length !== lineages.size) {
        throw new CadContractError('invalid-reference', `Protocol v${protocolVersion} result counts do not match the document.`, '$.result');
      }
      const expectedBodies = [...lineages.entries()];
      for (let index = 0; index < expectedBodies.length; index += 1) {
        const [bodyId, lineage] = expectedBodies[index];
        const body = result.bodies[index];
        if (
          body.bodyId !== bodyId ||
          body.seedFeatureId !== bodyId ||
          body.lastFeatureId !== lineage.applied[lineage.applied.length - 1] ||
          JSON.stringify(body.appliedFeatureIds) !== JSON.stringify(lineage.applied) ||
          JSON.stringify(body.sourceSketchIds) !== JSON.stringify(lineage.sketches)
        ) {
          throw new CadContractError('invalid-reference', `Protocol v${protocolVersion} final-body lineage does not match feature history.`, `$.result.bodies[${index}]`, bodyId);
        }
      }
      if (sequence !== this.requestSequence || this.disposed) return this.state.evaluation;
      const solvedById = new Map(result.solvedSketches.map((entry) => [entry.sketchId, entry.solvedSketch] as const));
      const sourceById = new Map(document.sketches.map((sketch) => [sketch.id, sketch] as const));
      const solvedNodes = nodes.map((node): WorkspaceNodeV2 => {
        if (node.type === 'feature') return node;
        const source = sourceById.get(node.id);
        const solved = solvedById.get(node.id);
        if (source === undefined || solved === undefined) {
          throw new CadContractError(
            'invalid-reference',
            `Protocol v${protocolVersion} did not return sketch '${node.id}'.`,
            '$.result.solvedSketches',
            node.id,
          );
        }
        return this.createSketchNode({...source,entities:solved.entities,constraints:structuredClone(source.constraints)});
      });
      this.buildDocument(solvedNodes);
      const solvedEditors: Record<string, WorkspaceSketchEditorStateV3> = {};
      for (const node of solvedNodes) {
        if (node.type === 'sketch') solvedEditors[node.id] = editorForNodes(sketchEditors[node.id], [node], solvedNodes);
      }
      const activeSolved = result.solvedSketches.find((entry) => entry.sketchId === activeSketchId);
      const ready: EngineEvaluationState = { status: 'ready', requestSequence: sequence, result };
      this.commit({
        ...baseState,
        nodes: solvedNodes,
        sketchEditors: solvedEditors,
        sketchEditor: activeSketchId === undefined
          ? createDefaultWorkspaceSketchEditor([])
          : solvedEditors[activeSketchId],
        evaluation: ready,
        solver: activeSolved?.solver === undefined
          ? { status: 'empty' }
          : { status: 'ready', requestSequence: sequence, sketchId: activeSolved.sketchId, diagnostics: activeSolved.solver },
      });
      return ready;
    } catch (error: unknown) {
      if (sequence !== this.requestSequence || this.disposed) return this.state.evaluation;
      const failure = evaluationFailure(sequence, error);
      this.commit({
        ...baseState,
        evaluation: failure,
        solver: activeSketch?.constraints.length
          ? { status: failure.status === 'unsupported' ? 'unsupported' : 'error', requestSequence: sequence, error: failure.error }
          : { status: 'empty' },
      });
      return failure;
    }
  }

  private async evaluateNodesLegacy(
    nodes: WorkspaceNodeV2[],
    overrides: EvaluationOverrides = {},
  ): Promise<EngineEvaluationState> {
    this.assertActive();
    const sequence = ++this.requestSequence;
    const sketchEditor = editorForNodes(this.state.sketchEditor, nodes);
    const sketchNode = nodes.find((node) => node.type === 'sketch');
    const sketch = sketchNode?.type === 'sketch'
      ? sketchNode.data.document.sketches.find(
          (candidate) => candidate.id === sketchNode.data.sketchId,
        )
      : undefined;
    let canonical;
    try {
      const legacyNodes: WorkspaceNodeV1[] = nodes.map((node) =>
        node.type === 'sketch'
          ? createWorkspaceSketchNode(
              projectDocumentV3ToV2(
                projectDocumentV4ToV3(buildCanonicalDocumentV4([node])),
              ).sketches[0],
            )
          : createWorkspaceExtrudeNode({
              type: 'extrude',
              id: node.data.id,
              name: node.data.name,
              sketchId: node.data.sketchId,
              distance: node.data.distance,
            }),
      );
      canonical = buildCanonicalExtrudeDocument(legacyNodes);
    } catch (error: unknown) {
      const failure = evaluationFailure(sequence, error);
      this.commit({
        ...this.state,
        nodes,
        sketchEditor,
        evaluation: failure,
        solver: sketch?.constraints.length
          ? { status: failure.status === 'unsupported' ? 'unsupported' : 'error', requestSequence: sequence, error: failure.error }
          : { status: 'empty' },
      });
      return failure;
    }
    if (!sketchNode || !sketch) {
      const empty: EngineEvaluationState = { status: 'empty' };
      this.commit({
        ...this.state,
        nodes,
        sketchEditor,
        evaluation: empty,
        solver: { status: 'empty' },
      });
      return empty;
    }
    const constrained = sketch.constraints.length > 0;
    const unsupportedConstraint = sketch.constraints.find(
      (constraint) => constraint.type !== 'distance' && constraint.type !== 'fixed-point',
    );
    if (unsupportedConstraint !== undefined) {
      const requiresProtocolV8 =
        unsupportedConstraint.type === 'radial-dimension'
        || unsupportedConstraint.type === 'equal-radius'
        || unsupportedConstraint.type === 'concentric';
      const failure = evaluationFailure(sequence, new CadContractError(
        'unsupported-protocol-version',
        requiresProtocolV8
          ? 'Radius, equal-radius, and concentric constraints require the generated protocol-v8 engine client.'
          : 'Line-relation constraints require the generated protocol-v7 engine client.',
        '$.protocolVersion',
        unsupportedConstraint.id,
      ));
      this.commit({ ...this.state, nodes, evaluation: failure, solver: { status: 'unsupported', requestSequence: sequence, error: failure.error } });
      return failure;
    }
    if (!canonical && !constrained) {
      const empty: EngineEvaluationState = { status: 'empty' };
      this.commit({
        ...this.state,
        nodes,
        sketchEditor,
        evaluation: empty,
        solver: { status: 'empty' },
      });
      return empty;
    }

    const loading: EngineEvaluationState = canonical
      ? {
          status: 'loading',
          requestSequence: sequence,
          featureId: canonical.featureId,
        }
      : { status: 'empty' };
    const baseState: WorkspaceState = {
      ...this.state,
      nodes,
      sketchEditor,
      ...(overrides.selectedNodeId === undefined
        ? {}
        : { selectedNodeId: overrides.selectedNodeId }),
      ...(overrides.viewportMode === undefined
        ? {}
        : { viewportMode: overrides.viewportMode }),
      ...(overrides.camera === undefined ? {} : { camera: overrides.camera }),
      evaluation: loading,
      solver: constrained
        ? { status: 'loading', requestSequence: sequence, sketchId: sketch.id }
        : { status: 'empty' },
    };
    if (overrides.clearPersistenceError) delete baseState.persistenceError;
    this.commit(baseState);

    try {
      if (!constrained) {
        if (!canonical) throw new Error('Unconstrained evaluation requires an extrusion.');
        const requestId = `workspace-extrude-${sequence}`;
        const engineResult = await this.engine.evaluateExtrude(
          canonical.document,
          canonical.featureId,
          requestId,
        );
        const response = parseEngineResponseV2({
          protocolVersion: 2,
          requestId,
          ok: true,
          result: engineResult,
        });
        if (!response.ok) {
          throw new CadContractError(
            response.error.code,
            response.error.message,
            response.error.path,
            response.error.referenceId,
          );
        }
        const result = response.result;
        if (result.featureId !== canonical.featureId) {
          throw new CadContractError(
            'invalid-reference',
            `Engine result feature '${result.featureId}' does not match requested feature '${canonical.featureId}'.`,
            '$.result.featureId',
            result.featureId,
          );
        }
        if (sequence !== this.requestSequence || this.disposed) return this.state.evaluation;
        const ready: EngineEvaluationState = {
          status: 'ready',
          requestSequence: sequence,
          result,
        };
        this.commit({ ...this.state, evaluation: ready, solver: { status: 'empty' } });
        return ready;
      }

      const requestId = canonical
        ? `workspace-solve-extrude-${sequence}`
        : `workspace-solve-${sequence}`;
      const engineResult = canonical
        ? await this.engine.solveAndEvaluateExtrude(
            canonical.document,
            sketch.id,
            canonical.featureId,
            requestId,
          )
        : await this.engine.solveSketch(
            (() => {
              const projected = projectDocumentV3ToV2(
                projectDocumentV4ToV3(buildCanonicalDocumentV4([sketchNode])),
              );
              return {
                documentVersion: 1 as const,
                units: projected.units,
                sketches: projected.sketches,
                features: [],
              };
            })(),
            sketch.id,
            requestId,
          );
      const response = parseEngineResponseV3({
        protocolVersion: 3,
        requestId,
        ok: true,
        result: engineResult,
      });
      if (!response.ok) {
        throw new CadContractError(
          response.error.code,
          response.error.message,
          response.error.path,
          response.error.referenceId,
        );
      }
      const result = response.result;
      if (result.sketchId !== sketch.id) {
        throw new CadContractError(
          'invalid-reference',
          `Engine result sketch '${result.sketchId}' does not match '${sketch.id}'.`,
          '$.result.sketchId',
          result.sketchId,
        );
      }
      if (sequence !== this.requestSequence || this.disposed) return this.state.evaluation;
      const sourceSketch = buildCanonicalDocumentV4([sketchNode]).sketches[0];
      const solvedNode = createWorkspaceSketchNodeV4(
        mergeSolvedSketchV4(sourceSketch, result.solvedSketch),
      );
      const solvedNodes = nodes.map((node) => node.type === 'sketch' ? solvedNode : node);
      const solvedEditor = editorForNodes(sketchEditor, solvedNodes);
      const solver = {
        status: 'ready' as const,
        requestSequence: sequence,
        sketchId: result.sketchId,
        diagnostics: result.solver,
      };
      if (result.type === 'sketch-solved') {
        const empty: EngineEvaluationState = { status: 'empty' };
        this.commit({
          ...this.state,
          nodes: solvedNodes,
          sketchEditor: solvedEditor,
          evaluation: empty,
          solver,
        });
        return empty;
      }
      if (!canonical || result.featureId !== canonical.featureId) {
        throw new CadContractError(
          'invalid-reference',
          `Engine result feature '${result.featureId}' does not match the requested extrusion.`,
          '$.result.featureId',
          result.featureId,
        );
      }
      const ready: EngineEvaluationState = {
        status: 'ready',
        requestSequence: sequence,
        result,
      };
      this.commit({
        ...this.state,
        nodes: solvedNodes,
        sketchEditor: solvedEditor,
        evaluation: ready,
        solver,
      });
      return ready;
    } catch (error: unknown) {
      if (sequence !== this.requestSequence || this.disposed) return this.state.evaluation;
      const failure = evaluationFailure(sequence, error);
      this.commit({
        ...this.state,
        evaluation: failure,
        solver: constrained
          ? {
              status: failure.status === 'unsupported' ? 'unsupported' : 'error',
              requestSequence: sequence,
              error: failure.error,
            }
          : { status: 'empty' },
      });
      return failure;
    }
  }

  private commit(state: WorkspaceState): void {
    if (this.disposed) return;
    this.state = state;
    this.listeners.forEach((listener) => listener());
  }

  private assertActive(): void {
    if (this.disposed) {
      throw new Error('EngineWorkspace has been disposed and cannot be reused.');
    }
  }
}
