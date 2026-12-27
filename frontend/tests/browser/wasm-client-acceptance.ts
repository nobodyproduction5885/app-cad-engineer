import type {
  CadDocumentV1,
  DocumentSummaryV1,
  ExtrudeEvaluatedResultV2,
  SketchSolvedAndExtrudeEvaluatedResultV3,
  SketchSolvedResultV3,
  SketchV4,
} from '../../src/engine/cad-contract';
import {
  cadEngineWasmModuleUrl,
  WasmEngineClient,
} from '../../src/engine/engine-client';
import {
  cameraProjectionMatrix,
  cameraViewMatrix,
  cameraWorldUnitsPerPixel,
  fitCameraToBounds,
  orbitCamera,
  panCamera,
  validateCameraState,
  zoomCamera,
  type CameraState,
} from '../../src/rendering/camera';
import {
  WebGlMeshRenderer,
  type PixelEvidence,
} from '../../src/rendering/webgl-mesh-renderer';
import {
  buildCanonicalExtrudeDocument,
  createRectangleWorkspaceSnapshot,
} from '../../src/workspace/canonical-document';
import {
  EngineWorkspace,
  type ExtrudeEngineClient,
} from '../../src/workspace/engine-workspace';
import {
  loadWorkspaceSnapshotV7,
  removeWorkspaceSnapshot,
  saveWorkspaceSnapshotV7,
} from '../../src/workspace/workspace-persistence';
import {
  RADIAL_WORKSPACE_STORAGE_KEY,
  type EngineEvaluationState,
} from '../../src/workspace/workspace-types';

interface QuantitativeResult {
  readonly featureId: string;
  readonly volume: number;
  readonly surfaceArea: number;
  readonly boundingBox: {
    readonly min: readonly [number, number, number];
    readonly max: readonly [number, number, number];
  };
  readonly topologyVertexCount: number;
  readonly topologyEdgeCount: number;
  readonly faceCount: number;
  readonly triangleCount: number;
}

interface AcceptanceSnapshot {
  readonly browserUserAgent: string;
  readonly moduleUrl: string;
  readonly moduleHttpStatus: number;
  readonly wasmUrl: string;
  readonly wasmHttpStatus: number;
  readonly wasmInitialized: boolean;
  readonly webgl2Acquired: boolean;
  readonly successfulSolidSource?: 'ExtrudeEvaluatedResultV2';
  readonly evaluationStatus: EngineEvaluationState['status'];
  readonly requestSequence?: number;
  readonly engineEvaluationCount: number;
  readonly rendererHasMesh: boolean;
  readonly currentDistance?: number;
  readonly error?: {
    readonly code: string;
    readonly message: string;
    readonly path?: string;
    readonly referenceId?: string;
  };
  readonly v1?: {
    readonly protocolVersion: 1;
    readonly requestId: string;
    readonly summary: DocumentSummaryV1;
  };
  readonly v2?: QuantitativeResult;
  readonly camera?: CameraState;
  readonly viewMatrix?: readonly number[];
  readonly canvas: {
    readonly cssWidth: number;
    readonly cssHeight: number;
    readonly pixelRatio: number;
    readonly width: number;
    readonly height: number;
    readonly drawable: boolean;
  };
  readonly pixelEvidence: PixelEvidence;
  readonly persistence: {
    readonly key: string;
    readonly restoredFromStorage: boolean;
    readonly stored: boolean;
    readonly containsGeneratedData: boolean;
  };
}

interface WorkspaceAcceptanceApi {
  readonly ready: Promise<AcceptanceSnapshot>;
  snapshot(): AcceptanceSnapshot;
  orbit(): AcceptanceSnapshot;
  pan(): AcceptanceSnapshot;
  zoomIn(): AcceptanceSnapshot;
  zoomOut(): AcceptanceSnapshot;
  reset(): AcceptanceSnapshot;
  setDpr(value: number): AcceptanceSnapshot;
  resize(width: number, height: number): Promise<AcceptanceSnapshot>;
  updateDistance(value: number): Promise<AcceptanceSnapshot>;
  updateSketchUnchanged(): Promise<AcceptanceSnapshot>;
  saveAndReconstruct(): Promise<AcceptanceSnapshot>;
  evaluateOpenProfile(): Promise<AcceptanceSnapshot>;
  restoreDefault(): Promise<AcceptanceSnapshot>;
  clearStorage(): AcceptanceSnapshot;
  dispose(): void;
}

declare global {
  interface Window {
    __cadEngineerWorkspaceAcceptance: WorkspaceAcceptanceApi;
  }
}

class CountingEngineClient implements ExtrudeEngineClient {
  evaluationCount = 0;

  constructor(private readonly client: WasmEngineClient) {}

  evaluateExtrude(
    document: CadDocumentV1,
    featureId: string,
    requestId?: string,
  ): Promise<ExtrudeEvaluatedResultV2> {
    this.evaluationCount += 1;
    return this.client.evaluateExtrude(document, featureId, requestId);
  }

  solveSketch(
    document: CadDocumentV1,
    sketchId: string,
    requestId?: string,
  ): Promise<SketchSolvedResultV3> {
    this.evaluationCount += 1;
    return this.client.solveSketch(document, sketchId, requestId);
  }

  solveAndEvaluateExtrude(
    document: CadDocumentV1,
    sketchId: string,
    featureId: string,
    requestId?: string,
  ): Promise<SketchSolvedAndExtrudeEvaluatedResultV3> {
    this.evaluationCount += 1;
    return this.client.solveAndEvaluateExtrude(
      document,
      sketchId,
      featureId,
      requestId,
    );
  }
}

const statusElement = requiredElement<HTMLElement>('#status');
const outputElement = requiredElement<HTMLElement>('#result');
const container = requiredElement<HTMLElement>('#viewport-container');
const canvas = requiredElement<HTMLCanvasElement>('#solid-canvas');
const distanceForm = requiredElement<HTMLFormElement>('#distance-form');
const distanceInput = requiredElement<HTMLInputElement>('#distance-input');
const controlElements = Array.from(
  document.querySelectorAll<HTMLButtonElement | HTMLInputElement>(
    'button, input[type="number"]',
  ),
);

const wasmClient = new WasmEngineClient();
const engineClient = new CountingEngineClient(wasmClient);
let workspace!: EngineWorkspace;
let renderer!: WebGlMeshRenderer;
let unsubscribeWorkspace: (() => void) | undefined;
let resizeObserver: ResizeObserver | undefined;
let camera: CameraState | undefined;
let fittedCamera: CameraState | undefined;
let latestResult: ExtrudeEvaluatedResultV2 | undefined;
let v1Summary: DocumentSummaryV1 | undefined;
let moduleUrl = '';
let wasmUrl = '';
let moduleHttpStatus = 0;
let wasmHttpStatus = 0;
let initialized = false;
let restoredFromStorage = false;
let simulatedDpr: number | undefined;
let lastPixelEvidence: PixelEvidence = {
  width: 0,
  height: 0,
  nonBackgroundPixelCount: 0,
  checksum: 0x811c9dc5,
};

function requiredElement<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Acceptance element '${selector}' is missing.`);
  return element;
}

function assertCondition(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function assertClose(actual: number, expected: number, label: string): void {
  if (Math.abs(actual - expected) > 1e-9) {
    throw new Error(`${label} expected ${expected}, received ${actual}.`);
  }
}

function currentFeatureDistance(state = workspace.getSnapshot()): number | undefined {
  return state.nodes.find((node) => node.type === 'feature')?.data.distance;
}

function quantitativeResult(
  result: ExtrudeEvaluatedResultV2,
): QuantitativeResult {
  return {
    featureId: result.featureId,
    volume: result.solid.volume,
    surfaceArea: result.solid.surfaceArea,
    boundingBox: result.solid.boundingBox,
    topologyVertexCount: result.solid.topologyVertexCount,
    topologyEdgeCount: result.solid.topologyEdgeCount,
    faceCount: result.solid.faceCount,
    triangleCount: result.mesh.diagnostics.triangleCount,
  };
}

function verifyQuantitativeResult(
  result: ExtrudeEvaluatedResultV2,
  state = workspace.getSnapshot(),
): void {
  const distance = currentFeatureDistance(state);
  assertCondition(distance !== undefined, 'Ready engine result has no extrusion distance.');
  assertClose(result.solid.volume, 12 * distance, 'Rectangle volume');
  assertClose(result.solid.surfaceArea, 24 + 14 * distance, 'Rectangle surface area');
  assertCondition(
    JSON.stringify(result.solid.boundingBox.min) === JSON.stringify([0, 0, 0]),
    'Rectangle minimum bounds differ from expectations.',
  );
  assertCondition(
    JSON.stringify(result.solid.boundingBox.max) === JSON.stringify([4, 3, distance]),
    'Rectangle maximum bounds differ from expectations.',
  );
  assertCondition(result.solid.topologyVertexCount === 8, 'Expected 8 topology vertices.');
  assertCondition(result.solid.topologyEdgeCount === 12, 'Expected 12 topology edges.');
  assertCondition(result.solid.faceCount === 6, 'Expected 6 faces.');
  assertCondition(result.mesh.diagnostics.triangleCount === 12, 'Expected 12 triangles.');
}

function persistedDataContainsGeneratedOutput(): boolean {
  const raw = localStorage.getItem(RADIAL_WORKSPACE_STORAGE_KEY);
  if (raw === null) return false;
  const forbiddenKeys = new Set([
    'mesh',
    'positions',
    'normals',
    'indices',
    'solid',
    'evaluation',
    'shader',
    'buffer',
  ]);
  const visit = (value: unknown): boolean => {
    if (Array.isArray(value)) return value.some(visit);
    if (typeof value !== 'object' || value === null) return false;
    return Object.entries(value).some(
      ([key, child]) => forbiddenKeys.has(key) || visit(child),
    );
  };
  return visit(JSON.parse(raw) as unknown);
}

function currentDevicePixelRatio(): number {
  return simulatedDpr ?? window.devicePixelRatio;
}

function resizeRenderer(): void {
  const bounds = container.getBoundingClientRect();
  renderer.resize(bounds.width, bounds.height, currentDevicePixelRatio());
  if (camera) renderCurrent();
}

function renderCurrent(): void {
  if (!camera) return;
  const backing = renderer.backingSize;
  const aspect = backing.drawable ? backing.width / backing.height : 1;
  renderer.render({
    viewMatrix: cameraViewMatrix(camera),
    projectionMatrix: cameraProjectionMatrix(camera, aspect),
  });
  lastPixelEvidence = renderer.capturePixelEvidence();
}

function bindWorkspace(nextWorkspace: EngineWorkspace): void {
  unsubscribeWorkspace?.();
  workspace = nextWorkspace;
  unsubscribeWorkspace = workspace.subscribe(() => {
    const evaluation = workspace.getSnapshot().evaluation;
    if (evaluation.status !== 'ready') {
      latestResult = undefined;
      renderer.clearMesh();
      if (camera) renderCurrent();
      refreshOutput();
    }
  });
}

function applyEvaluation(
  evaluation: EngineEvaluationState,
  allowInitialFit: boolean,
): void {
  if (evaluation.status !== 'ready') {
    latestResult = undefined;
    renderer.clearMesh();
    if (camera) renderCurrent();
    refreshOutput();
    return;
  }
  assertCondition(
    evaluation.result.type === 'extrude-evaluated',
    'The unconstrained lower-level harness received an unexpected protocol-v3 result.',
  );
  const result = evaluation.result;
  verifyQuantitativeResult(result);
  latestResult = result;
  const backing = renderer.backingSize;
  const aspectRatio = backing.drawable ? backing.width / backing.height : 1;
  fittedCamera = fitCameraToBounds(result.solid.boundingBox, { aspectRatio });
  if (allowInitialFit || !camera) {
    camera = fittedCamera;
    workspace.setCamera(camera);
  }
  renderer.setMesh(result.mesh);
  renderCurrent();
  assertCondition(
    lastPixelEvidence.nonBackgroundPixelCount > 0,
    'WebGL2 readback did not find rendered mesh pixels.',
  );
  distanceInput.value = String(currentFeatureDistance());
  refreshOutput();
}

function captureSnapshot(): AcceptanceSnapshot {
  assertCondition(initialized, 'Browser workspace acceptance has not initialized.');
  const state = workspace.getSnapshot();
  const evaluation = state.evaluation;
  const error =
    evaluation.status === 'error' || evaluation.status === 'unsupported'
      ? evaluation.error
      : undefined;
  const requestSequence =
    evaluation.status === 'empty' ? undefined : evaluation.requestSequence;
  const rawStored = localStorage.getItem(RADIAL_WORKSPACE_STORAGE_KEY);
  return {
    browserUserAgent: navigator.userAgent,
    moduleUrl,
    moduleHttpStatus,
    wasmUrl,
    wasmHttpStatus,
    wasmInitialized: true,
    webgl2Acquired: true,
    ...(latestResult === undefined
      ? {}
      : { successfulSolidSource: 'ExtrudeEvaluatedResultV2' as const }),
    evaluationStatus: evaluation.status,
    ...(requestSequence === undefined ? {} : { requestSequence }),
    engineEvaluationCount: engineClient.evaluationCount,
    rendererHasMesh: renderer.hasMesh,
    ...(currentFeatureDistance(state) === undefined
      ? {}
      : { currentDistance: currentFeatureDistance(state) }),
    ...(error === undefined ? {} : { error }),
    ...(v1Summary === undefined
      ? {}
      : {
          v1: {
            protocolVersion: 1 as const,
            requestId: 'browser-v1-valid',
            summary: v1Summary,
          },
        }),
    ...(latestResult === undefined ? {} : { v2: quantitativeResult(latestResult) }),
    ...(camera === undefined ? {} : { camera }),
    ...(camera === undefined ? {} : { viewMatrix: [...cameraViewMatrix(camera)] }),
    canvas: renderer.backingSize,
    pixelEvidence: lastPixelEvidence,
    persistence: {
      key: RADIAL_WORKSPACE_STORAGE_KEY,
      restoredFromStorage,
      stored: rawStored !== null,
      containsGeneratedData: persistedDataContainsGeneratedOutput(),
    },
  };
}

function refreshOutput(): void {
  if (!initialized) return;
  outputElement.textContent = JSON.stringify(captureSnapshot(), null, 2);
}

function updateCamera(next: CameraState): AcceptanceSnapshot {
  camera = validateCameraState(next);
  workspace.setCamera(camera);
  renderCurrent();
  refreshOutput();
  return captureSnapshot();
}

function orbit(): AcceptanceSnapshot {
  assertCondition(camera !== undefined, 'Camera is unavailable.');
  return updateCamera(orbitCamera(camera, 0.25, 0.1));
}

function pan(): AcceptanceSnapshot {
  assertCondition(camera !== undefined, 'Camera is unavailable.');
  const worldDelta = cameraWorldUnitsPerPixel(
    camera,
    Math.max(1, renderer.backingSize.height),
  ) * 32;
  return updateCamera(panCamera(camera, worldDelta, worldDelta / 2));
}

function zoom(factor: number): AcceptanceSnapshot {
  assertCondition(camera !== undefined, 'Camera is unavailable.');
  return updateCamera(zoomCamera(camera, factor));
}

function reset(): AcceptanceSnapshot {
  assertCondition(fittedCamera !== undefined, 'Fitted camera is unavailable.');
  return updateCamera(fittedCamera);
}

async function updateDistance(value: number): Promise<AcceptanceSnapshot> {
  const before = engineClient.evaluationCount;
  const evaluation = await workspace.updateExtrudeDistance('extrude-1', value);
  assertCondition(
    engineClient.evaluationCount === before + 1,
    'One distance edit must trigger exactly one engine evaluation.',
  );
  applyEvaluation(evaluation, false);
  return captureSnapshot();
}

async function updateSketchUnchanged(): Promise<AcceptanceSnapshot> {
  const stateBefore = workspace.getSnapshot();
  const sketchNode = stateBefore.nodes.find((node) => node.type === 'sketch');
  const featureNode = stateBefore.nodes.find((node) => node.type === 'feature');
  assertCondition(sketchNode !== undefined, 'Workspace sketch is unavailable.');
  assertCondition(featureNode !== undefined, 'Workspace extrusion is unavailable.');
  assertCondition(latestResult !== undefined, 'A ready result is required before sketch update.');
  const quantitativeBefore = quantitativeResult(latestResult);
  const sourceSketch = sketchNode.data.document.sketches[0];
  const before = engineClient.evaluationCount;
  const evaluation = await workspace.replaceSketch(structuredClone(sourceSketch));
  assertCondition(
    engineClient.evaluationCount === before + 1,
    'One unchanged sketch update must trigger exactly one engine evaluation.',
  );
  applyEvaluation(evaluation, false);
  assertCondition(evaluation.status === 'ready', 'Unchanged sketch did not reevaluate successfully.');
  assertCondition(
    evaluation.result.type === 'extrude-evaluated',
    'The unconstrained lower-level harness received an unexpected protocol-v3 result.',
  );
  assertCondition(
    JSON.stringify(quantitativeResult(evaluation.result)) === JSON.stringify(quantitativeBefore),
    'Unchanged sketch update changed the deterministic engine result.',
  );
  const stateAfter = workspace.getSnapshot();
  const sketchAfter = stateAfter.nodes.find((node) => node.type === 'sketch');
  const featureAfter = stateAfter.nodes.find((node) => node.type === 'feature');
  assertCondition(sketchAfter?.id === sketchNode.id, 'Sketch ID changed during update.');
  assertCondition(sketchAfter.name === sketchNode.name, 'Sketch name changed during update.');
  assertCondition(featureAfter?.id === featureNode.id, 'Feature ID changed during update.');
  assertCondition(
    featureAfter.dependencies[0] === sketchNode.id,
    'Extrusion dependency changed during sketch update.',
  );
  assertCondition(
    !/"(?:mesh|positions|normals|indices|solid|evaluation)":/iu.test(
      JSON.stringify(workspace.exportSnapshot()),
    ),
    'Updated workspace export contains generated engine data.',
  );
  return captureSnapshot();
}

async function reconstructFromSnapshot(): Promise<AcceptanceSnapshot> {
  const exported = workspace.exportSnapshot();
  assertCondition(exported.workspaceVersion === 7, 'The legacy v2/v3 harness must export workspace v7.');
  saveWorkspaceSnapshotV7(localStorage, exported);
  assertCondition(
    !persistedDataContainsGeneratedOutput(),
    'Workspace persistence contains generated engine or GPU data.',
  );
  const loaded = loadWorkspaceSnapshotV7(localStorage);
  if (loaded.error) throw loaded.error;
  assertCondition(loaded.snapshot !== undefined, 'Saved workspace snapshot was not found.');
  unsubscribeWorkspace?.();
  workspace.dispose();
  camera =
    loaded.snapshot.solidCamera === undefined
      ? undefined
      : validateCameraState(loaded.snapshot.solidCamera);
  latestResult = undefined;
  renderer.clearMesh();
  bindWorkspace(new EngineWorkspace(engineClient, loaded.snapshot));
  const evaluation = await workspace.reevaluate();
  applyEvaluation(evaluation, camera === undefined);
  restoredFromStorage = true;
  refreshOutput();
  return captureSnapshot();
}

async function evaluateOpenProfile(): Promise<AcceptanceSnapshot> {
  const sketchNode = workspace
    .getSnapshot()
    .nodes.find((node) => node.type === 'sketch');
  assertCondition(sketchNode !== undefined, 'Workspace sketch is unavailable.');
  const sourceDocument = sketchNode.data.document;
  assertCondition(sourceDocument.documentVersion !== 5, 'The legacy v2/v3 harness must retain its source version.');
  const sourceSketch = sourceDocument.sketches[0];
  const openSketch: SketchV4 = {
    ...sourceSketch,
    entities: sourceSketch.entities.slice(0, 3),
  };
  const before = engineClient.evaluationCount;
  const evaluation = await workspace.replaceSketch(openSketch);
  assertCondition(
    engineClient.evaluationCount === before + 1,
    'One invalid sketch update must trigger exactly one engine evaluation.',
  );
  applyEvaluation(evaluation, false);
  assertCondition(
    evaluation.status === 'error' || evaluation.status === 'unsupported',
    'Open profile unexpectedly produced a successful engine mesh.',
  );
  assertCondition(evaluation.error.code === 'open-profile', 'Expected open-profile error.');
  assertCondition(
    evaluation.error.path === '$.command.document.sketches[0].entities',
    'Open-profile error path differs from expectations.',
  );
  assertCondition(!renderer.hasMesh, 'Stale successful mesh remained after open-profile failure.');
  assertCondition(
    lastPixelEvidence.nonBackgroundPixelCount === 0,
    'Stale rendered pixels remained after open-profile failure.',
  );
  const storedSketch = workspace
    .exportSnapshot()
    .document.sketches[0];
  assertCondition(
    storedSketch?.entities.length === 3,
    'Invalid updated source was not retained in the canonical snapshot.',
  );
  return captureSnapshot();
}

async function restoreDefault(): Promise<AcceptanceSnapshot> {
  removeWorkspaceSnapshot(localStorage);
  restoredFromStorage = false;
  unsubscribeWorkspace?.();
  workspace.dispose();
  camera = undefined;
  fittedCamera = undefined;
  latestResult = undefined;
  renderer.clearMesh();
  bindWorkspace(new EngineWorkspace(engineClient, createRectangleWorkspaceSnapshot()));
  const evaluation = await workspace.reevaluate();
  applyEvaluation(evaluation, true);
  return captureSnapshot();
}

function setDpr(value: number): AcceptanceSnapshot {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError('Simulated DPR must be a positive finite number.');
  }
  simulatedDpr = value;
  resizeRenderer();
  refreshOutput();
  return captureSnapshot();
}

async function resizeContainer(width: number, height: number): Promise<AcceptanceSnapshot> {
  if (!Number.isFinite(width) || width < 0 || !Number.isFinite(height) || height < 0) {
    throw new RangeError('Acceptance viewport dimensions must be finite and non-negative.');
  }
  container.style.width = `${width}px`;
  container.style.height = `${height}px`;
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  resizeRenderer();
  refreshOutput();
  return captureSnapshot();
}

function reportFailure(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  statusElement.textContent = `FAIL: ${message}`;
  outputElement.textContent = JSON.stringify({ error: message }, null, 2);
  document.body.dataset.acceptance = 'failed';
}

function runAction(action: () => void | Promise<void>): void {
  try {
    const result = action();
    if (result instanceof Promise) void result.catch(reportFailure);
  } catch (error: unknown) {
    reportFailure(error);
  }
}

function installDomControls(): void {
  requiredElement<HTMLButtonElement>('#orbit-button').addEventListener('click', () => orbit());
  requiredElement<HTMLButtonElement>('#pan-button').addEventListener('click', () => pan());
  requiredElement<HTMLButtonElement>('#zoom-in-button').addEventListener('click', () => zoom(0.8));
  requiredElement<HTMLButtonElement>('#zoom-out-button').addEventListener('click', () => zoom(1.25));
  requiredElement<HTMLButtonElement>('#reset-button').addEventListener('click', () => reset());
  requiredElement<HTMLButtonElement>('#resize-button').addEventListener('click', () => {
    const compact = container.dataset.compact !== 'true';
    container.dataset.compact = String(compact);
    runAction(async () => {
      await resizeContainer(compact ? 480 : 640, compact ? 300 : 360);
    });
  });
  requiredElement<HTMLButtonElement>('#dpr-button').addEventListener('click', () => {
    setDpr(simulatedDpr === 1.5 ? 1 : 1.5);
  });
  requiredElement<HTMLButtonElement>('#save-button').addEventListener('click', () => {
    runAction(async () => {
      await reconstructFromSnapshot();
    });
  });
  requiredElement<HTMLButtonElement>('#update-sketch-button').addEventListener('click', () => {
    runAction(async () => {
      await updateSketchUnchanged();
    });
  });
  requiredElement<HTMLButtonElement>('#open-profile-button').addEventListener('click', () => {
    runAction(async () => {
      await evaluateOpenProfile();
    });
  });
  requiredElement<HTMLButtonElement>('#apply-distance-button').addEventListener('click', () => {
    const value = Number(distanceInput.value);
    runAction(async () => {
      await updateDistance(value);
    });
  });
  distanceForm.addEventListener('submit', (event) => event.preventDefault());

  let gesture:
    | {
        readonly pointerId: number;
        readonly pan: boolean;
        x: number;
        y: number;
      }
    | undefined;
  canvas.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 && event.button !== 1) return;
    gesture = {
      pointerId: event.pointerId,
      pan: event.button === 1 || event.shiftKey,
      x: event.clientX,
      y: event.clientY,
    };
    canvas.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  canvas.addEventListener('pointermove', (event) => {
    if (!gesture || gesture.pointerId !== event.pointerId || !camera) return;
    const deltaX = event.clientX - gesture.x;
    const deltaY = event.clientY - gesture.y;
    gesture.x = event.clientX;
    gesture.y = event.clientY;
    if (gesture.pan) {
      const worldPerPixel = cameraWorldUnitsPerPixel(
        camera,
        Math.max(1, renderer.backingSize.height),
      );
      updateCamera(panCamera(camera, -deltaX * worldPerPixel, deltaY * worldPerPixel));
    } else {
      updateCamera(orbitCamera(camera, -deltaX * 0.01, -deltaY * 0.01));
    }
    event.preventDefault();
  });
  const endGesture = (event: PointerEvent): void => {
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    gesture = undefined;
  };
  canvas.addEventListener('pointerup', endGesture);
  canvas.addEventListener('pointercancel', endGesture);
  canvas.addEventListener(
    'wheel',
    (event) => {
      if (!camera) return;
      updateCamera(zoomCamera(camera, Math.exp(event.deltaY * 0.001)));
      event.preventDefault();
    },
    { passive: false },
  );
  canvas.addEventListener('keydown', (event) => {
    if (!camera) return;
    const orbitStep = 0.08;
    const panStep =
      cameraWorldUnitsPerPixel(camera, Math.max(1, renderer.backingSize.height)) * 18;
    let next: CameraState | undefined;
    if (event.key === 'ArrowLeft') {
      next = event.shiftKey
        ? panCamera(camera, -panStep, 0)
        : orbitCamera(camera, -orbitStep, 0);
    } else if (event.key === 'ArrowRight') {
      next = event.shiftKey
        ? panCamera(camera, panStep, 0)
        : orbitCamera(camera, orbitStep, 0);
    } else if (event.key === 'ArrowUp') {
      next = event.shiftKey
        ? panCamera(camera, 0, panStep)
        : orbitCamera(camera, 0, orbitStep);
    } else if (event.key === 'ArrowDown') {
      next = event.shiftKey
        ? panCamera(camera, 0, -panStep)
        : orbitCamera(camera, 0, -orbitStep);
    } else if (event.key === '+' || event.key === '=') {
      next = zoomCamera(camera, 0.8);
    } else if (event.key === '-') {
      next = zoomCamera(camera, 1.25);
    } else if (event.key === 'Home' || event.key === '0' || event.key.toLowerCase() === 'f') {
      next = fittedCamera;
    }
    if (next) {
      updateCamera(next);
      event.preventDefault();
    }
  });
}

async function initialize(): Promise<AcceptanceSnapshot> {
  controlElements.forEach((element) => {
    element.disabled = true;
  });
  const locationUrl = new URL(window.location.href);
  if (locationUrl.searchParams.get('fresh') === '1') {
    removeWorkspaceSnapshot(localStorage);
    locationUrl.searchParams.delete('fresh');
    window.history.replaceState(null, '', locationUrl);
  }
  const loaded = loadWorkspaceSnapshotV7(localStorage);
  if (loaded.error) throw loaded.error;
  restoredFromStorage = loaded.snapshot !== undefined;

  moduleUrl = cadEngineWasmModuleUrl();
  wasmUrl = new URL('cad_engine_bg.wasm', moduleUrl).toString();
  const [moduleResponse, wasmResponse] = await Promise.all([
    fetch(moduleUrl),
    fetch(wasmUrl),
  ]);
  moduleHttpStatus = moduleResponse.status;
  wasmHttpStatus = wasmResponse.status;
  assertCondition(
    moduleResponse.ok && wasmResponse.ok,
    `Generated assets failed HTTP checks: JS ${moduleHttpStatus}, WASM ${wasmHttpStatus}.`,
  );

  renderer = new WebGlMeshRenderer(canvas);
  bindWorkspace(
    new EngineWorkspace(
      engineClient,
      loaded.snapshot ?? createRectangleWorkspaceSnapshot(),
    ),
  );
  resizeRenderer();
  const evaluation = await workspace.reevaluate();
  applyEvaluation(evaluation, workspace.getSnapshot().camera === undefined);
  const canonical = buildCanonicalExtrudeDocument(workspace.getSnapshot().nodes);
  assertCondition(canonical !== undefined, 'Canonical extrusion document is unavailable.');
  v1Summary = await wasmClient.validateDocument(
    canonical.document,
    'browser-v1-valid',
  );
  assertCondition(v1Summary.sketchCount === 1, 'Expected one validated sketch.');
  assertCondition(v1Summary.entityCount === 4, 'Expected four validated entities.');
  assertCondition(v1Summary.constraintCount === 0, 'Expected no sketch constraints.');
  assertCondition(v1Summary.featureCount === 1, 'Expected one extrusion feature.');

  resizeObserver = new ResizeObserver(() => resizeRenderer());
  resizeObserver.observe(container);
  initialized = true;
  controlElements.forEach((element) => {
    element.disabled = false;
  });
  statusElement.textContent =
    'PASS: generated-WASM protocol v2 rendered through the real WebGL2 workspace.';
  document.body.dataset.acceptance = 'passed';
  refreshOutput();
  return captureSnapshot();
}

installDomControls();
const initialization = initialize().catch((error: unknown) => {
  reportFailure(error);
  throw error;
});

window.__cadEngineerWorkspaceAcceptance = Object.freeze({
  ready: initialization,
  snapshot: captureSnapshot,
  orbit,
  pan,
  zoomIn: () => zoom(0.8),
  zoomOut: () => zoom(1.25),
  reset,
  setDpr,
  resize: resizeContainer,
  updateDistance,
  updateSketchUnchanged,
  saveAndReconstruct: reconstructFromSnapshot,
  evaluateOpenProfile,
  restoreDefault,
  clearStorage: () => {
    removeWorkspaceSnapshot(localStorage);
    refreshOutput();
    return captureSnapshot();
  },
  dispose: () => {
    resizeObserver?.disconnect();
    unsubscribeWorkspace?.();
    workspace.dispose();
    renderer.dispose();
  },
});
