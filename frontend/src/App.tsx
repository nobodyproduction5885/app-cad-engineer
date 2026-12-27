import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ExtrudeFeatureV2, ExtrudeOperationV2, SketchV6 } from './engine/cad-contract';
import { CadContractError } from './engine/cad-contract-validation';
import { WasmEngineClient } from './engine/engine-client';
import { FeatureTree } from './components/FeatureTree';
import { PropertiesPanel } from './components/PropertiesPanel';
import { Viewport } from './components/Viewport';
import { SketchEditorController } from './sketch/sketch-editor-controller';
import { diagnoseSketchProfile } from './sketch/sketch-profile-diagnostics';
import type { SketchEditorPersistentState } from './sketch/sketch-types';
import { createRectangleWorkspaceSnapshot } from './workspace/canonical-document';
import { EngineWorkspace } from './workspace/engine-workspace';
import { commitEditorSketch } from './workspace/sketch-editor';
import {
  createDefaultWorkspaceSketchEditor,
  deriveNextConstraintSequence,
  deriveNextEntitySequence,
  loadWorkspaceSnapshotV9,
  migrateWorkspaceSnapshotV4,
  migrateWorkspaceSnapshotV3,
  migrateWorkspaceSnapshotV5,
  migrateWorkspaceSnapshotV6,
  migrateWorkspaceSnapshotV7,
  migrateWorkspaceSnapshotV8,
  parseWorkspaceSnapshotV9,
  removeWorkspaceSnapshot,
  saveWorkspaceSnapshotV9,
  workspaceNodesFromSnapshotV9,
  type WorkspaceStorage,
} from './workspace/workspace-persistence';
import type {
  WorkspaceNodeV2,
  WorkspaceSnapshotV9,
} from './workspace/workspace-types';
import { createWorkspaceLifecycle } from './workspace/workspace-lifecycle';
import './App.css';

const EMPTY_WORKSPACE: WorkspaceSnapshotV9 = {
  workspaceVersion: 9,
  document: { documentVersion: 6, units: 'millimeter', sketches: [], features: [] },
  graph: [],
  viewportMode: 'sketch',
  sketchEditors: {},
  nextSketchSequence: 1,
  nextFeatureSequence: 1,
  bodyVisibility: {},
};

const browserStorage: WorkspaceStorage = {
  getItem: (key) => globalThis.localStorage.getItem(key),
  setItem: (key, value) => globalThis.localStorage.setItem(key, value),
  removeItem: (key) => globalThis.localStorage.removeItem(key),
};

interface ApplicationControllers {
  workspace: EngineWorkspace;
  sketch: SketchEditorController;
}

function sourceSketch(nodes: readonly WorkspaceNodeV2[], sketchId: string): SketchV6 | undefined {
  const node = nodes.find((candidate) => candidate.type === 'sketch' && candidate.id === sketchId);
  if (!node || node.type !== 'sketch') return undefined;
  return node.data.document.sketches.find((candidate) => candidate.id === node.data.sketchId);
}

function createApplicationControllers(): ApplicationControllers {
  const loaded = loadWorkspaceSnapshotV9(browserStorage);
  const initialSnapshot = loaded.snapshot ?? (
    loaded.error === undefined
      ? migrateWorkspaceSnapshotV8(migrateWorkspaceSnapshotV7(migrateWorkspaceSnapshotV6(migrateWorkspaceSnapshotV5(migrateWorkspaceSnapshotV4(migrateWorkspaceSnapshotV3(createRectangleWorkspaceSnapshot()))))))
      : EMPTY_WORKSPACE
  );
  const workspace = new EngineWorkspace(new WasmEngineClient(), initialSnapshot);
  if (loaded.error !== undefined) workspace.reportPersistenceError(loaded.error);

  const loadedSketchId = initialSnapshot.activeSketchId;
  const sketchSource = loadedSketchId === undefined
    ? undefined
    : sourceSketch(workspaceNodesFromSnapshotV9(initialSnapshot), loadedSketchId);
  const sketch = new SketchEditorController({
    topologyMode: 'explicit',
    entities: sketchSource?.entities ?? [],
    constraints: sketchSource?.constraints ?? [],
    ...(sketchSource === undefined
      ? {}
      : { sourceIdentity: { id: sketchSource.id, name: sketchSource.name } }),
    persistentState:
      loadedSketchId === undefined
        ? createDefaultWorkspaceSketchEditor([])
        : initialSnapshot.sketchEditors[loadedSketchId],
  });
  return { workspace, sketch };
}

function actionErrorMessage(error: unknown): string {
  if (error instanceof CadContractError) return `${error.code}: ${error.message}`;
  return error instanceof Error ? error.message : String(error);
}

function durableEditorState(
  nodes: readonly WorkspaceNodeV2[],
  editor: SketchEditorController,
): SketchEditorPersistentState {
  const persistent = editor.getPersistentState();
  const identity = editor.getSnapshot().sourceIdentity;
  const canonical = identity === undefined ? undefined : sourceSketch(nodes, identity.id);
  const canonicalIds = new Set(canonical?.entities.map((entity) => entity.id) ?? []);
  return {
    camera: persistent.camera,
    activeTool: persistent.activeTool,
    gridEnabled: persistent.gridEnabled,
    snapEnabled: persistent.snapEnabled,
    constructionVisible: persistent.constructionVisible,
    selection: canonical === undefined
      ? []
      : persistent.selection.filter((reference) => canonicalIds.has(reference.entityId)),
    nextEntitySequence: persistent.nextEntitySequence,
    nextConstraintSequence: persistent.nextConstraintSequence,
    ...(persistent.selectedConstraintId === undefined
      ? {}
      : { selectedConstraintId: persistent.selectedConstraintId }),
    ...(canonical === undefined ? {} : { loadedSketchId: canonical.id }),
  };
}

function App() {
  const [{ workspace, sketch }] = useState(createApplicationControllers);
  const [workspaceLifecycle] = useState(() =>
    createWorkspaceLifecycle(() => {
      sketch.dispose();
      workspace.dispose();
    }),
  );
  const state = useSyncExternalStore(
    workspace.subscribe,
    workspace.getSnapshot,
    workspace.getSnapshot,
  );
  const sketchState = useSyncExternalStore(
    sketch.subscribe,
    sketch.getSnapshot,
    sketch.getSnapshot,
  );
  const initialEvaluationStarted = useRef(false);
  const sketchCommitInFlight = useRef(false);
  const autoSubmittedRevision = useRef(sketchState.sourceRevision);
  const [actionStatus, setActionStatus] = useState('');
  const [actionError, setActionError] = useState('');
  const [sketchCommitPending, setSketchCommitPending] = useState(false);

  useEffect(() => workspaceLifecycle.setup(), [workspaceLifecycle]);

  useEffect(() => {
    if (initialEvaluationStarted.current) return;
    initialEvaluationStarted.current = true;
    const snapshot = workspace.getSnapshot();
    if (snapshot.nodes.length > 0) {
      void workspace.reevaluate();
    }
  }, [workspace]);

  useEffect(() => {
    if (sketchState.sourceRevision === autoSubmittedRevision.current) return;
    autoSubmittedRevision.current = sketchState.sourceRevision;
    if (!sketchState.sourceIdentity) return;
    const current = sourceSketch(state.nodes, sketchState.sourceIdentity.id);
    if (!current) return;
    const submitted: SketchV6 = {
      id: current.id,
      name: current.name,
      plane: 'xy',
      entities: sketch.getEntities(),
      constraints: sketch.getConstraints(),
    };
    void workspace.replaceSketch(submitted).then((evaluation) => {
      setActionStatus(
        `Submitted sketch transaction ${sketchState.sourceRevision}; engine state is ${evaluation.status}.`,
      );
    }).catch((error: unknown) => setActionError(actionErrorMessage(error)));
  }, [sketch, sketchState.sourceIdentity, sketchState.sourceRevision, state.nodes, workspace]);

  useEffect(() => {
    if (state.solver.status !== 'ready') return;
    const solved = sourceSketch(state.nodes, state.solver.sketchId);
    if (!solved || sketchState.sourceIdentity?.id !== solved.id) return;
    // The editor can be one authored transaction ahead of an earlier correlated
    // solve during React effect scheduling. Only solved coordinates may flow back;
    // constraint declarations always remain owned by the current editor source.
    if (JSON.stringify(sketchState.constraints) !== JSON.stringify(solved.constraints)) return;
    if (JSON.stringify(sketchState.entities) === JSON.stringify(solved.entities)) return;
    try {
      sketch.applySolvedSketch(solved);
    } catch (error: unknown) {
      setActionError(actionErrorMessage(error));
    }
  }, [sketch, sketchState.constraints, sketchState.entities, sketchState.sourceIdentity, state.nodes, state.solver]);

  const durableSketchEditorJson = JSON.stringify(durableEditorState(state.nodes, sketch));
  useEffect(() => {
    if (sketchState.sourceIdentity === undefined) return;
    const durableSketchEditor = JSON.parse(
      durableSketchEditorJson,
    ) as SketchEditorPersistentState;
    if (JSON.stringify(workspace.getSnapshot().sketchEditor) === durableSketchEditorJson) return;
    try {
      workspace.setSketchEditorState(durableSketchEditor);
    } catch (error: unknown) {
      workspace.reportPersistenceError(error);
    }
  }, [durableSketchEditorJson, sketch, sketchState.sourceIdentity, state.nodes, workspace]);

  useEffect(() => {
    if (state.persistenceError !== undefined) return;
    try {
      saveWorkspaceSnapshotV9(browserStorage, parseWorkspaceSnapshotV9(workspace.exportSnapshot()));
    } catch (error: unknown) {
      workspace.reportPersistenceError(error);
    }
  }, [
    state.camera,
    state.nodes,
    state.persistenceError,
    state.selectedNodeId,
    state.selectedBodyId,
    state.sketchEditor,
    state.sketchEditors,
    state.activeSketchId,
    state.bodyVisibility,
    state.nextFeatureSequence,
    state.nextSketchSequence,
    state.viewportMode,
    workspace,
  ]);

  useEffect(() => {
    const identity = sketchState.sourceIdentity;
    if (identity === undefined) return;
    const current = sourceSketch(state.nodes, identity.id);
    if (current === undefined) {
      sketch.clearSource();
      return;
    }
    if (current.name !== identity.name) {
      try {
        sketch.synchronizeSourceIdentity({ id: current.id, name: current.name });
      } catch (error: unknown) {
        setActionError(actionErrorMessage(error));
      }
    }
  }, [sketch, sketchState.sourceIdentity, state.nodes]);

  const handleCommitViewportSketch = async () => {
    if (sketchCommitInFlight.current) return;
    setActionError('');
    const entities = sketch.getEntities();
    const constraints = sketch.getConstraints();
    sketchCommitInFlight.current = true;
    setSketchCommitPending(true);
    try {
      const result = await commitEditorSketch(
        workspace,
        entities,
        sketchState.sourceIdentity,
        constraints,
      );
      if (result.operation === 'saved') {
        sketch.adoptSourceIdentity({ id: result.sketch.id, name: result.sketch.name });
        workspace.setSketchEditorState(sketch.getPersistentState());
        setActionStatus(`Saved ${entities.length} validated world-space sketch entities.`);
      } else {
        const request = result.evaluation.status === 'empty'
          ? ''
          : ` request ${result.evaluation.requestSequence}`;
        setActionStatus(
          `Updated '${result.sketch.name}'; engine${request} is ${result.evaluation.status}.`,
        );
      }
    } catch (error: unknown) {
      setActionError(actionErrorMessage(error));
    } finally {
      sketchCommitInFlight.current = false;
      setSketchCommitPending(false);
    }
  };

  const handleLoadSketch = (nodeId: string) => {
    setActionError('');
    const node = state.nodes.find((candidate) => candidate.id === nodeId);
    if (!node || node.type !== 'sketch') {
      setActionError(`Sketch '${nodeId}' is unavailable.`);
      return;
    }
    const source = node.data.document.sketches.find(
      (candidate) => candidate.id === node.data.sketchId,
    );
    if (!source) {
      setActionError(`Sketch '${node.data.sketchId}' is missing from its validated document.`);
      return;
    }
    try {
      if (sketchState.sourceIdentity !== undefined) {
        workspace.setSketchEditorState(durableEditorState(state.nodes, sketch));
      }
      workspace.activateSketch(nodeId);
      const persistent = workspace.getSnapshot().sketchEditor;
      sketch.loadSketch(source, {
        ...persistent,
        loadedSketchId: source.id,
      });
      workspace.setSketchEditorState(sketch.getPersistentState());
      setActionStatus(`Loaded '${source.name}' into the world-space sketch editor.`);
    } catch (error: unknown) {
      setActionError(actionErrorMessage(error));
    }
  };

  const handleNewSketch = () => {
    setActionError('');
    try {
      if (sketchState.sourceIdentity !== undefined) {
        workspace.setSketchEditorState(durableEditorState(state.nodes, sketch));
      }
      sketch.resetForWorkspace(
        deriveNextEntitySequence(state.nodes),
        deriveNextConstraintSequence(state.nodes),
      );
      workspace.selectNode(undefined);
      workspace.setViewportMode('sketch');
      setActionStatus('New unsaved sketch editor ready. Draw source geometry, then save it.');
    } catch (error: unknown) {
      setActionError(actionErrorMessage(error));
    }
  };

  const handleCreateExtrude = async (
    sketchId: string,
    distance: number,
    operation: ExtrudeOperationV2,
    targetBodyId?: string,
  ) => {
    setActionError('');
    const sketchNode = state.nodes.find(
      (node) => node.type === 'sketch' && node.id === sketchId,
    );
    if (!sketchNode) throw new Error('Save a sketch before creating an extrusion.');
    let sequence = state.nextFeatureSequence;
    let id = `extrude-${sequence}`;
    while (state.nodes.some((node) => node.id === id)) {
      sequence += 1;
      id = `extrude-${sequence}`;
    }
    const feature: ExtrudeFeatureV2 = {
      type: 'extrude',
      id,
      name: `Extrude ${sequence}`,
      sketchId: sketchNode.id,
      distance,
      operation,
      ...(operation === 'new-body' ? {} : { targetBodyId }),
    };
    try {
      const evaluation = await workspace.createExtrude(feature);
      setActionStatus(`Extrude created; engine state is ${evaluation.status}.`);
    } catch (error: unknown) {
      const message = actionErrorMessage(error);
      setActionError(message);
      throw error;
    }
  };

  const graphAction = async (
    action: () => Promise<unknown>,
    success: string,
  ) => {
    setActionError('');
    try {
      await action();
      setActionStatus(success);
    } catch (error: unknown) {
      setActionError(actionErrorMessage(error));
    }
  };

  const handleDistanceChange = async (featureId: string, distance: number) => {
    setActionError('');
    try {
      const evaluation = await workspace.updateExtrudeDistance(featureId, distance);
      setActionStatus(`Distance updated; engine state is ${evaluation.status}.`);
    } catch (error: unknown) {
      const message = actionErrorMessage(error);
      setActionError(message);
      throw error;
    }
  };

  const handleClearWorkspace = () => {
    const confirmed = window.confirm(
      'Clear this browser workspace? The saved source, selection, sketch view, and solid camera will be removed.',
    );
    if (!confirmed) return;
    try {
      removeWorkspaceSnapshot(browserStorage);
      workspace.clearWorkspace();
      sketch.resetForWorkspace();
      setActionError('');
      setActionStatus('Browser workspace cleared.');
    } catch (error: unknown) {
      workspace.reportPersistenceError(error);
      setActionError(actionErrorMessage(error));
    }
  };

  const selectedNode = state.nodes.find((node) => node.id === state.selectedNodeId);
  const savedSketchNode = state.nodes.find(
    (node) => node.type === 'sketch' && node.id === state.activeSketchId,
  );
  const savedSketch = savedSketchNode?.type === 'sketch'
    ? savedSketchNode.data.document.sketches.find(
        (candidate) => candidate.id === savedSketchNode.data.sketchId,
      )
    : undefined;
  const extrusionSourceDiagnostic = savedSketch === undefined
    ? sketchState.profileDiagnostic
    : diagnoseSketchProfile(savedSketch);

  return (
    <div className="app">
      <header className="app-header">
        <div>
          <p className="eyebrow">Generated-WASM CAD workspace</p>
          <h1>CAD Engineer</h1>
        </div>
        <p>Pre-alpha research prototype · world-space millimeter sketching · analytic profile extrusion</p>
      </header>

      {state.persistenceError === undefined ? null : (
        <div className="persistence-alert" role="alert">
          <div>
            <strong>Stored workspace was rejected</strong>
            <p>{state.persistenceError.message}</p>
            {state.persistenceError.path === undefined ? null : <code>{state.persistenceError.path}</code>}
          </div>
          <button type="button" onClick={handleClearWorkspace}>Clear stored workspace</button>
        </div>
      )}

      <div className="app-layout">
        <aside className="app-sidebar">
          <FeatureTree
            nodes={state.nodes}
            selectedNodeId={state.selectedNodeId}
            activeSketchId={state.activeSketchId}
            bodyVisibility={state.bodyVisibility}
            evaluation={state.evaluation}
            profileDiagnostic={extrusionSourceDiagnostic}
            statusMessage={actionStatus}
            errorMessage={actionError}
            onSelect={(nodeId) => workspace.selectNode(nodeId)}
            loadedSketchIdentity={sketchState.sourceIdentity}
            sketchEntityCount={sketchState.entities.length}
            sketchCommitPending={sketchCommitPending}
            onCommitViewportSketch={() => void handleCommitViewportSketch()}
            onLoadSketch={handleLoadSketch}
            onCreateExtrude={handleCreateExtrude}
            onNewSketch={handleNewSketch}
            onRenameNode={(nodeId, name) => graphAction(
              () => workspace.renameNode(nodeId, name),
              `Renamed '${nodeId}'.`,
            )}
            onDeleteNode={(nodeId, cascade) => graphAction(
              () => workspace.deleteNode(nodeId, cascade),
              `Deleted '${nodeId}'${cascade ? ' with dependent bodies' : ''}.`,
            )}
            onReorderNode={(nodeId, targetIndex) => graphAction(
              () => workspace.reorderNode(nodeId, targetIndex),
              `Reordered '${nodeId}'.`,
            )}
            onToggleBodyVisibility={(bodyId, visible) => {
              try {
                workspace.setBodyVisibility(bodyId, visible);
                setActionStatus(`${visible ? 'Showed' : 'Hid'} '${bodyId}'.`);
              } catch (error: unknown) {
                setActionError(actionErrorMessage(error));
              }
            }}
            onUndoGraph={() => graphAction(() => workspace.undoGraph(), 'Graph transaction undone.')}
            onRedoGraph={() => graphAction(() => workspace.redoGraph(), 'Graph transaction redone.')}
            onClearWorkspace={handleClearWorkspace}
          />
        </aside>

        <main className="app-main">
          <Viewport
            className="main-viewport"
            mode={state.viewportMode}
            evaluation={state.evaluation}
            camera={state.camera}
            onModeChange={(mode) => workspace.setViewportMode(mode)}
            onCameraChange={(camera) => workspace.setCamera(camera)}
            sketchController={sketch}
            bodyVisibility={state.bodyVisibility}
            selectedBodyId={state.selectedBodyId}
            onSelectBody={(bodyId) => workspace.selectBody(bodyId)}
          />
        </main>

        <aside className="app-properties">
          <PropertiesPanel
            selectedNode={selectedNode}
            evaluation={state.evaluation}
            solver={state.solver}
            sketchEditor={sketchState}
            onDistanceChange={handleDistanceChange}
            onEditLine={(entityId, edit) => sketch.editLine(entityId, edit)}
            onEditCircle={(entityId, edit) => sketch.editCircle(entityId, edit)}
            onEditArc={(entityId, edit) => sketch.editArc(entityId, edit)}
            onDeleteSketchSelection={() => sketch.deleteSelection()}
            onEditDistanceConstraint={(constraintId, value) => (
              sketch.editDistanceConstraint(constraintId, value)
            )}
            onEditFixedPointConstraint={(constraintId, position) => (
              sketch.editFixedPointConstraint(constraintId, position)
            )}
            onEditAngleConstraint={(constraintId, valueRadians) => (
              sketch.editAngleConstraint(constraintId, valueRadians)
            )}
            onEditRadialDimensionConstraint={(constraintId, value) => (
              sketch.editRadialDimensionConstraint(constraintId, value)
            )}
            onDeleteConstraint={(constraintId) => sketch.deleteConstraint(constraintId)}
          />
        </aside>
      </div>

      <footer className="app-footer">
        World-space document v6 history → one atomic generated-WASM protocol v10 evaluation → dependency-free final-body WebGL2 scene.
        Workspace v9 stores authored source, graph metadata, editor state, stable selection, and visibility; results and meshes are never persisted.
        Pre-alpha; not production CAD or manufacturing software.
      </footer>
    </div>
  );
}

export default App;
