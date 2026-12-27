import { SketchConstraintIdAllocator } from '../sketch/sketch-constraint-id-allocator';
import type { CameraState } from '../rendering/camera';
import {
  DEFAULT_SKETCH_CAMERA,
  fitCameraToEntities,
  MAX_SKETCH_PIXELS_PER_MILLIMETER,
  MIN_SKETCH_PIXELS_PER_MILLIMETER,
} from '../sketch/sketch-camera';
import { deriveNextEntitySequence as deriveNextEntitySequenceFromEntities } from '../sketch/sketch-id-allocator';
import { deriveNextConstraintSequence as deriveNextConstraintSequenceFromConstraints } from '../sketch/sketch-constraint-id-allocator';
import {
  buildCanonicalDocument,
  buildCanonicalExtrudeDocument,
  workspaceNodesFromDocumentV2,
  workspaceNodesFromDocumentV3,
  workspaceNodesFromDocumentV4,
  workspaceNodesFromDocumentV5,
  workspaceNodesFromDocumentV6,
} from './canonical-document';
import type {
  SketchCameraState,
  SketchSelectionReference,
  SketchSelectionTarget,
  SketchTool,
  WorkspaceExtrudeNodeV1,
  WorkspaceNodeV1,
  WorkspaceNodeV2,
  WorkspaceGraphNodeV5,
  WorkspaceSketchEditorStateV2,
  WorkspaceSketchEditorStateV3,
  WorkspaceSketchNodeV1,
  WorkspaceSnapshotV1,
  WorkspaceSnapshotV2,
  WorkspaceSnapshotV3,
  WorkspaceSnapshotV4,
  WorkspaceSnapshotV5,
  WorkspaceSnapshotV6,
  WorkspaceSnapshotV7,
  WorkspaceSnapshotV8,
  WorkspaceSnapshotV9,
} from './workspace-types';
import {
  LEGACY_WORKSPACE_STORAGE_KEY,
  INTERMEDIATE_WORKSPACE_STORAGE_KEY,
  WORKSPACE_STORAGE_KEY,
  MULTI_BODY_WORKSPACE_STORAGE_KEY,
  FEATURE_HISTORY_WORKSPACE_STORAGE_KEY,
  LINE_RELATION_WORKSPACE_STORAGE_KEY,
  RADIAL_WORKSPACE_STORAGE_KEY,
  INCIDENCE_WORKSPACE_STORAGE_KEY,
  TANGENCY_WORKSPACE_STORAGE_KEY,
} from './workspace-types';
import type {
  CadDocumentV2,
  CadDocumentV3,
  CadDocumentV4,
  CadDocumentV5,
  CadDocumentV6,
  SketchConstraintV4,
  SketchConstraintV5,
  EntityPointReferenceV1,
  LineRelationConstraintV3,
  RadialConstraintV4,
  LineEntityV1,
  SketchConstraintV1,
  SketchConstraintV3,
} from '../engine/cad-contract';
import {
  CadContractError,
  validateCadDocument,
  validateCadDocumentV2,
  validateCadDocumentV3,
  validateCadDocumentV4,
  validateCadDocumentV5,
  validateCadDocumentV6,
} from '../engine/cad-contract-validation';

type UnknownObject = Record<string, unknown>;

const MIGRATION_VIEWPORT_WIDTH = 800;
const MIGRATION_VIEWPORT_HEIGHT = 600;
const MIGRATION_VIEWPORT_PADDING = 64;

export interface WorkspaceLoadResult {
  snapshot?: WorkspaceSnapshotV3;
  error?: WorkspacePersistenceError;
  migratedFromV1?: boolean;
  migratedFromV2?: boolean;
}

export interface WorkspaceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export class WorkspacePersistenceError extends Error {
  readonly code: 'invalid-snapshot' | 'unsupported-version' | 'storage-failed';
  readonly path: string;
  readonly cause?: unknown;

  constructor(
    code: WorkspacePersistenceError['code'],
    message: string,
    path = '$',
    cause?: unknown,
  ) {
    super(message);
    this.name = 'WorkspacePersistenceError';
    this.code = code;
    this.path = path;
    this.cause = cause;
  }
}

function validationPath(basePath: string, errorPath?: string): string {
  if (errorPath === undefined || errorPath === '$') return basePath;
  if (
    errorPath === basePath ||
    errorPath.startsWith(`${basePath}.`) ||
    errorPath.startsWith(`${basePath}[`)
  ) {
    return errorPath;
  }
  return errorPath.startsWith('$.') ? `${basePath}${errorPath.slice(1)}` : basePath;
}

function normalizedValidationError(
  error: unknown,
  path: string,
): WorkspacePersistenceError {
  if (error instanceof WorkspacePersistenceError) return error;
  if (error instanceof CadContractError) {
    return new WorkspacePersistenceError(
      'invalid-snapshot',
      error.message,
      validationPath(path, error.path),
      error,
    );
  }
  return new WorkspacePersistenceError(
    'invalid-snapshot',
    'The browser workspace is invalid.',
    path,
    error,
  );
}

function validatedDocumentAt(value: unknown, path: string) {
  try {
    return validateCadDocument(value);
  } catch (error: unknown) {
    throw normalizedValidationError(error, path);
  }
}

function validatedDocumentV2At(value: unknown, path: string) {
  try {
    return validateCadDocumentV2(value);
  } catch (error: unknown) {
    throw normalizedValidationError(error, path);
  }
}

function validatedDocumentV3At(value: unknown, path: string) {
  try {
    return validateCadDocumentV3(value);
  } catch (error: unknown) {
    throw normalizedValidationError(error, path);
  }
}

function validatedDocumentV4At(value: unknown, path: string) {
  try {
    return validateCadDocumentV4(value);
  } catch (error: unknown) {
    throw normalizedValidationError(error, path);
  }
}

function fail(
  code: WorkspacePersistenceError['code'],
  message: string,
  path = '$',
): never {
  throw new WorkspacePersistenceError(code, message, path);
}

function objectAt(value: unknown, path: string): UnknownObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail('invalid-snapshot', 'Expected an object.', path);
  }
  return value as UnknownObject;
}

function strictKeys(value: UnknownObject, allowed: readonly string[], path: string): void {
  const allowedSet = new Set(allowed);
  const unknownKey = Object.keys(value).find((key) => !allowedSet.has(key));
  if (unknownKey !== undefined) {
    fail('invalid-snapshot', `Unknown workspace field '${unknownKey}'.`, `${path}.${unknownKey}`);
  }
}

function arrayAt(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) fail('invalid-snapshot', 'Expected an array.', path);
  return value;
}

function stringAt(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    fail('invalid-snapshot', 'Expected a non-empty string without surrounding whitespace.', path);
  }
  return value;
}

function finiteAt(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail('invalid-snapshot', 'Expected a finite number.', path);
  }
  return value;
}

function booleanAt(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') {
    fail('invalid-snapshot', 'Expected a boolean.', path);
  }
  return value;
}

function positiveSafeIntegerAt(value: unknown, path: string): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 1
  ) {
    fail('invalid-snapshot', 'Expected a positive safe integer.', path);
  }
  return value;
}

function point2At(value: unknown, path: string): { x: number; y: number } {
  const point = objectAt(value, path);
  strictKeys(point, ['x', 'y'], path);
  return {
    x: finiteAt(point.x, `${path}.x`),
    y: finiteAt(point.y, `${path}.y`),
  };
}

function sketchCameraAt(value: unknown, path: string): SketchCameraState {
  const camera = objectAt(value, path);
  strictKeys(camera, ['center', 'pixelsPerMillimeter'], path);
  const pixelsPerMillimeter = finiteAt(
    camera.pixelsPerMillimeter,
    `${path}.pixelsPerMillimeter`,
  );
  if (
    pixelsPerMillimeter < MIN_SKETCH_PIXELS_PER_MILLIMETER ||
    pixelsPerMillimeter > MAX_SKETCH_PIXELS_PER_MILLIMETER
  ) {
    fail(
      'invalid-snapshot',
      `Sketch zoom must be between ${MIN_SKETCH_PIXELS_PER_MILLIMETER} and ${MAX_SKETCH_PIXELS_PER_MILLIMETER} pixels per millimeter.`,
      `${path}.pixelsPerMillimeter`,
    );
  }
  return {
    center: point2At(camera.center, `${path}.center`),
    pixelsPerMillimeter,
  };
}

function vector3At(value: unknown, path: string): [number, number, number] {
  const values = arrayAt(value, path);
  if (values.length !== 3) fail('invalid-snapshot', 'Expected three coordinates.', path);
  return [
    finiteAt(values[0], `${path}[0]`),
    finiteAt(values[1], `${path}[1]`),
    finiteAt(values[2], `${path}[2]`),
  ];
}

function cameraAt(value: unknown, path: string): CameraState {
  const camera = objectAt(value, path);
  strictKeys(camera, ['target', 'yaw', 'pitch', 'distance', 'pan'], path);
  const yaw = finiteAt(camera.yaw, `${path}.yaw`);
  const pitch = finiteAt(camera.pitch, `${path}.pitch`);
  const distance = finiteAt(camera.distance, `${path}.distance`);
  if (Math.abs(pitch) >= Math.PI / 2) {
    fail('invalid-snapshot', 'Camera pitch must remain inside the orbit poles.', `${path}.pitch`);
  }
  if (distance <= 0) {
    fail('invalid-snapshot', 'Camera distance must be positive.', `${path}.distance`);
  }
  return {
    target: vector3At(camera.target, `${path}.target`),
    yaw,
    pitch,
    distance,
    pan: vector3At(camera.pan, `${path}.pan`),
  };
}

function sketchEntities(nodes: readonly (WorkspaceNodeV1 | WorkspaceNodeV2)[]) {
  return nodes.flatMap((node) =>
    node.type === 'sketch' ? node.data.document.sketches[0].entities : [],
  );
}

function sketchConstraints(nodes: readonly (WorkspaceNodeV1 | WorkspaceNodeV2)[]) {
  return nodes.flatMap((node) =>
    node.type === 'sketch' ? node.data.document.sketches[0].constraints : [],
  );
}

export function deriveNextEntitySequence(
  nodes: readonly (WorkspaceNodeV1 | WorkspaceNodeV2)[],
): number {
  try {
    return deriveNextEntitySequenceFromEntities(sketchEntities(nodes));
  } catch (error: unknown) {
    throw new WorkspacePersistenceError(
      'invalid-snapshot',
      error instanceof Error ? error.message : 'The entity ID sequence is invalid.',
      '$.nodes',
      error,
    );
  }
}

export function deriveNextConstraintSequence(nodes: readonly (WorkspaceNodeV1 | WorkspaceNodeV2)[]): number {
  try {
    return deriveNextConstraintSequenceFromConstraints(sketchConstraints(nodes));
  } catch (error: unknown) {
    throw new WorkspacePersistenceError(
      'invalid-snapshot',
      error instanceof Error ? error.message : 'The constraint ID sequence is invalid.',
      '$.nodes',
      error,
    );
  }
}

function fittedSketchCamera(nodes: readonly (WorkspaceNodeV1 | WorkspaceNodeV2)[]): SketchCameraState {
  try {
    return fitCameraToEntities(
      sketchEntities(nodes),
      { width: MIGRATION_VIEWPORT_WIDTH, height: MIGRATION_VIEWPORT_HEIGHT },
      MIGRATION_VIEWPORT_PADDING,
    );
  } catch {
    return {
      center: { ...DEFAULT_SKETCH_CAMERA.center },
      pixelsPerMillimeter: DEFAULT_SKETCH_CAMERA.pixelsPerMillimeter,
    };
  }
}

function toolAt(value: unknown, path: string): SketchTool {
  if (
    value !== 'select' &&
    value !== 'line' &&
    value !== 'rectangle' &&
    value !== 'circle' &&
    value !== 'arc'
  ) {
    fail('invalid-snapshot', `Unknown sketch tool '${String(value)}'.`, path);
  }
  return value;
}

function selectionTargetAt(value: unknown, path: string): SketchSelectionTarget {
  if (
    value !== 'entity' &&
    value !== 'start' &&
    value !== 'end' &&
    value !== 'center' &&
    value !== 'radius' &&
    value !== 'arc-start' &&
    value !== 'arc-end'
  ) {
    fail('invalid-snapshot', `Unknown sketch selection target '${String(value)}'.`, path);
  }
  return value;
}

function selectionAt(
  value: unknown,
  path: string,
  entities: ReadonlyMap<string, ReturnType<typeof sketchEntities>[number]>,
): SketchSelectionReference[] {
  const seen = new Set<string>();
  return arrayAt(value, path).map((candidate, index) => {
    const referencePath = `${path}[${index}]`;
    const reference = objectAt(candidate, referencePath);
    strictKeys(reference, ['entityId', 'target'], referencePath);
    const entityId = stringAt(reference.entityId, `${referencePath}.entityId`);
    const target = selectionTargetAt(reference.target, `${referencePath}.target`);
    const entity = entities.get(entityId);
    if (entity === undefined) {
      fail(
        'invalid-snapshot',
        `Sketch selection references missing entity '${entityId}'.`,
        `${referencePath}.entityId`,
      );
    }
    const validTargets: Record<typeof entity.type, readonly SketchSelectionTarget[]> = {
      line: ['entity', 'start', 'end'],
      circle: ['entity', 'center', 'radius'],
      arc: ['entity', 'center', 'radius', 'arc-start', 'arc-end'],
    };
    if (!validTargets[entity.type].includes(target)) {
      fail(
        'invalid-snapshot',
        `Selection target '${target}' is invalid for ${entity.type} entity '${entityId}'.`,
        `${referencePath}.target`,
      );
    }
    const key = `${entityId}\u0000${target}`;
    if (seen.has(key)) {
      fail('invalid-snapshot', 'Duplicate sketch selection reference.', referencePath);
    }
    seen.add(key);
    return { entityId, target };
  });
}

function sketchEditorV2At(
  value: unknown,
  path: string,
  nodes: readonly WorkspaceNodeV1[],
): WorkspaceSketchEditorStateV2 {
  const editor = objectAt(value, path);
  strictKeys(
    editor,
    [
      'camera',
      'activeTool',
      'gridEnabled',
      'snapEnabled',
      'constructionVisible',
      'selection',
      'nextEntitySequence',
      'loadedSketchId',
    ],
    path,
  );
  const entityList = sketchEntities(nodes);
  const entityMap = new Map(entityList.map((entity) => [entity.id, entity] as const));
  const loadedSketchId =
    editor.loadedSketchId === undefined
      ? undefined
      : stringAt(editor.loadedSketchId, `${path}.loadedSketchId`);
  if (
    loadedSketchId !== undefined &&
    !nodes.some((node) => node.type === 'sketch' && node.id === loadedSketchId)
  ) {
    fail(
      'invalid-snapshot',
      `Loaded sketch '${loadedSketchId}' does not exist.`,
      `${path}.loadedSketchId`,
    );
  }
  const nextEntitySequence = positiveSafeIntegerAt(
    editor.nextEntitySequence,
    `${path}.nextEntitySequence`,
  );
  const minimumSequence = deriveNextEntitySequence(nodes);
  if (nextEntitySequence < minimumSequence) {
    fail(
      'invalid-snapshot',
      `Entity sequence must be at least ${minimumSequence} for the stored source.`,
      `${path}.nextEntitySequence`,
    );
  }
  const selection = selectionAt(editor.selection, `${path}.selection`, entityMap);
  if (loadedSketchId === undefined && selection.length > 0) {
    fail(
      'invalid-snapshot',
      'Sketch selection requires an explicitly loaded canonical sketch.',
      `${path}.selection`,
    );
  }
  return {
    camera: sketchCameraAt(editor.camera, `${path}.camera`),
    activeTool: toolAt(editor.activeTool, `${path}.activeTool`),
    gridEnabled: booleanAt(editor.gridEnabled, `${path}.gridEnabled`),
    snapEnabled: booleanAt(editor.snapEnabled, `${path}.snapEnabled`),
    constructionVisible: booleanAt(
      editor.constructionVisible,
      `${path}.constructionVisible`,
    ),
    selection,
    nextEntitySequence,
    ...(loadedSketchId === undefined ? {} : { loadedSketchId }),
  };
}

function sketchEditorV3At(
  value: unknown,
  path: string,
  nodes: readonly WorkspaceNodeV1[],
): WorkspaceSketchEditorStateV3 {
  const editor = objectAt(value, path);
  strictKeys(
    editor,
    [
      'camera',
      'activeTool',
      'gridEnabled',
      'snapEnabled',
      'constructionVisible',
      'selection',
      'nextEntitySequence',
      'nextConstraintSequence',
      'selectedConstraintId',
      'loadedSketchId',
    ],
    path,
  );
  const legacy = sketchEditorV2At(
    {
      camera: editor.camera,
      activeTool: editor.activeTool,
      gridEnabled: editor.gridEnabled,
      snapEnabled: editor.snapEnabled,
      constructionVisible: editor.constructionVisible,
      selection: editor.selection,
      nextEntitySequence: editor.nextEntitySequence,
      ...(editor.loadedSketchId === undefined ? {} : { loadedSketchId: editor.loadedSketchId }),
    },
    path,
    nodes,
  );
  const nextConstraintSequence = positiveSafeIntegerAt(
    editor.nextConstraintSequence,
    `${path}.nextConstraintSequence`,
  );
  const minimumConstraintSequence = deriveNextConstraintSequence(nodes);
  if (nextConstraintSequence < minimumConstraintSequence) {
    fail(
      'invalid-snapshot',
      `Constraint sequence must be at least ${minimumConstraintSequence} for the stored source.`,
      `${path}.nextConstraintSequence`,
    );
  }
  const selectedConstraintId = editor.selectedConstraintId === undefined
    ? undefined
    : stringAt(editor.selectedConstraintId, `${path}.selectedConstraintId`);
  if (
    selectedConstraintId !== undefined &&
    !sketchConstraints(nodes).some((constraint) => constraint.id === selectedConstraintId)
  ) {
    fail(
      'invalid-snapshot',
      `Selected constraint '${selectedConstraintId}' does not exist.`,
      `${path}.selectedConstraintId`,
    );
  }
  return {
    ...legacy,
    nextConstraintSequence,
    ...(selectedConstraintId === undefined ? {} : { selectedConstraintId }),
  };
}

function sketchNodeAt(value: UnknownObject, path: string): WorkspaceSketchNodeV1 {
  strictKeys(value, ['id', 'type', 'name', 'dependencies', 'data'], path);
  const id = stringAt(value.id, `${path}.id`);
  const name = stringAt(value.name, `${path}.name`);
  const dependencies = arrayAt(value.dependencies, `${path}.dependencies`);
  if (dependencies.length !== 0) {
    fail('invalid-snapshot', 'A sketch node cannot have dependencies.', `${path}.dependencies`);
  }
  const data = objectAt(value.data, `${path}.data`);
  strictKeys(data, ['document', 'sketchId'], `${path}.data`);
  const sketchId = stringAt(data.sketchId, `${path}.data.sketchId`);
  if (sketchId !== id) {
    fail('invalid-snapshot', 'Sketch node ID and sketchId must match.', `${path}.data.sketchId`);
  }
  const document = validatedDocumentAt(data.document, `${path}.data.document`);
  if (
    document.features.length !== 0 ||
    document.sketches.length !== 1 ||
    document.sketches[0].id !== sketchId
  ) {
    fail(
      'invalid-snapshot',
      'A sketch node must contain exactly its one source sketch and no features.',
      `${path}.data.document`,
    );
  }
  if (document.sketches[0].name !== name) {
    fail('invalid-snapshot', 'Sketch node and sketch names must match.', `${path}.name`);
  }
  return { id, type: 'sketch', name, dependencies: [], data: { document, sketchId } };
}

function featureNodeAt(value: UnknownObject, path: string): WorkspaceExtrudeNodeV1 {
  strictKeys(value, ['id', 'type', 'name', 'dependencies', 'data'], path);
  const id = stringAt(value.id, `${path}.id`);
  const name = stringAt(value.name, `${path}.name`);
  const dependencies = arrayAt(value.dependencies, `${path}.dependencies`);
  if (dependencies.length !== 1) {
    fail('invalid-snapshot', 'An extrusion must have exactly one sketch dependency.', `${path}.dependencies`);
  }
  const dependency = stringAt(dependencies[0], `${path}.dependencies[0]`);
  const data = objectAt(value.data, `${path}.data`);
  strictKeys(data, ['type', 'id', 'name', 'sketchId', 'distance'], `${path}.data`);
  if (data.type !== 'extrude') {
    fail('invalid-snapshot', "Only the 'extrude' feature kind is supported.", `${path}.data.type`);
  }
  const featureId = stringAt(data.id, `${path}.data.id`);
  const featureName = stringAt(data.name, `${path}.data.name`);
  const sketchId = stringAt(data.sketchId, `${path}.data.sketchId`);
  const distance = finiteAt(data.distance, `${path}.data.distance`);
  if (featureId !== id || featureName !== name) {
    fail('invalid-snapshot', 'Feature node identity must match its feature data.', `${path}.data`);
  }
  if (dependency !== sketchId) {
    fail('invalid-snapshot', 'Feature dependency must match sketchId.', `${path}.dependencies[0]`);
  }
  if (distance <= 0) {
    fail('invalid-snapshot', 'Extrude distance must be positive.', `${path}.data.distance`);
  }
  return {
    id,
    type: 'feature',
    name,
    dependencies: [dependency],
    data: { type: 'extrude', id, name, sketchId, distance },
  };
}

function nodeAt(value: unknown, path: string): WorkspaceNodeV1 {
  const node = objectAt(value, path);
  if (node.type === 'sketch') return sketchNodeAt(node, path);
  if (node.type === 'feature') return featureNodeAt(node, path);
  fail('invalid-snapshot', `Unsupported workspace node type '${String(node.type)}'.`, `${path}.type`);
}

function nodesAt(value: unknown, allowMultiple = false): WorkspaceNodeV1[] {
  const nodes = arrayAt(value, '$.nodes').map((node, index) =>
    nodeAt(node, `$.nodes[${index}]`),
  );
  if (!allowMultiple && nodes.filter((node) => node.type === 'sketch').length > 1) {
    fail('invalid-snapshot', 'The workspace supports at most one saved sketch.', '$.nodes');
  }
  if (!allowMultiple && nodes.filter((node) => node.type === 'feature').length > 1) {
    fail('invalid-snapshot', 'The workspace supports at most one extrusion.', '$.nodes');
  }
  const sketchIndex = nodes.findIndex((node) => node.type === 'sketch');
  const featureIndex = nodes.findIndex((node) => node.type === 'feature');
  if (!allowMultiple && featureIndex >= 0 && (sketchIndex < 0 || featureIndex < sketchIndex)) {
    fail('invalid-snapshot', 'The extrusion must follow its source sketch.', '$.nodes');
  }
  if (!allowMultiple && featureIndex >= 0) {
    try {
      buildCanonicalExtrudeDocument(nodes, nodes[featureIndex].id);
    } catch (error: unknown) {
      throw normalizedValidationError(error, '$.nodes');
    }
  }
  if (allowMultiple) {
    const nodeIds = new Set<string>();
    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index];
      if (nodeIds.has(node.id)) {
        fail('invalid-snapshot', `Workspace node '${node.id}' is duplicated.`, `$.nodes[${index}].id`);
      }
      nodeIds.add(node.id);
      if (node.type === 'feature') {
        const dependencyIndex = nodes.findIndex(
          (candidate) => candidate.type === 'sketch' && candidate.id === node.data.sketchId,
        );
        if (dependencyIndex < 0) {
          fail(
            'invalid-snapshot',
            `Feature '${node.id}' references a missing sketch.`,
            `$.nodes[${index}].dependencies[0]`,
          );
        }
      }
    }
    try {
      buildCanonicalDocument(nodes);
    } catch (error: unknown) {
      throw normalizedValidationError(error, '$.nodes');
    }
  }
  return nodes;
}

function selectedNodeIdAt(
  value: unknown,
  nodes: readonly WorkspaceNodeV1[],
): string | undefined {
  const selectedNodeId =
    value === undefined ? undefined : stringAt(value, '$.selectedNodeId');
  if (selectedNodeId !== undefined && !nodes.some((node) => node.id === selectedNodeId)) {
    fail('invalid-snapshot', 'Selected node does not exist.', '$.selectedNodeId');
  }
  return selectedNodeId;
}

function viewportModeAt(value: unknown): 'sketch' | 'solid' {
  if (value !== 'sketch' && value !== 'solid') {
    fail('invalid-snapshot', "Viewport mode must be 'sketch' or 'solid'.", '$.viewportMode');
  }
  return value;
}

export function parseWorkspaceSnapshotV1(value: unknown): WorkspaceSnapshotV1 {
  const snapshot = objectAt(value, '$');
  strictKeys(snapshot, ['workspaceVersion', 'nodes', 'selectedNodeId', 'viewportMode', 'camera'], '$');
  if (snapshot.workspaceVersion !== 1) {
    fail(
      'unsupported-version',
      `Workspace version '${String(snapshot.workspaceVersion)}' is unsupported.`,
      '$.workspaceVersion',
    );
  }
  const nodes = nodesAt(snapshot.nodes);
  const selectedNodeId = selectedNodeIdAt(snapshot.selectedNodeId, nodes);
  const viewportMode = viewportModeAt(snapshot.viewportMode);
  return {
    workspaceVersion: 1,
    nodes,
    ...(selectedNodeId === undefined ? {} : { selectedNodeId }),
    viewportMode,
    ...(snapshot.camera === undefined ? {} : { camera: cameraAt(snapshot.camera, '$.camera') }),
  };
}

export function createDefaultWorkspaceSketchEditor(
  nodes: readonly (WorkspaceNodeV1 | WorkspaceNodeV2)[],
): WorkspaceSketchEditorStateV3 {
  return {
    camera: fittedSketchCamera(nodes),
    activeTool: 'select',
    gridEnabled: true,
    snapEnabled: true,
    constructionVisible: true,
    selection: [],
    nextEntitySequence: deriveNextEntitySequence(nodes),
    nextConstraintSequence: deriveNextConstraintSequence(nodes),
  };
}

export function parseWorkspaceSnapshotV2(value: unknown): WorkspaceSnapshotV2 {
  const snapshot = objectAt(value, '$');
  strictKeys(
    snapshot,
    [
      'workspaceVersion',
      'nodes',
      'selectedNodeId',
      'viewportMode',
      'solidCamera',
      'sketchEditor',
    ],
    '$',
  );
  if (snapshot.workspaceVersion !== 2) {
    fail(
      'unsupported-version',
      `Workspace version '${String(snapshot.workspaceVersion)}' is unsupported.`,
      '$.workspaceVersion',
    );
  }
  const nodes = nodesAt(snapshot.nodes);
  const selectedNodeId = selectedNodeIdAt(snapshot.selectedNodeId, nodes);
  const viewportMode = viewportModeAt(snapshot.viewportMode);
  return {
    workspaceVersion: 2,
    nodes,
    ...(selectedNodeId === undefined ? {} : { selectedNodeId }),
    viewportMode,
    ...(snapshot.solidCamera === undefined
      ? {}
      : { solidCamera: cameraAt(snapshot.solidCamera, '$.solidCamera') }),
    sketchEditor: sketchEditorV2At(snapshot.sketchEditor, '$.sketchEditor', nodes),
  };
}

export function parseWorkspaceSnapshot(value: unknown): WorkspaceSnapshotV3 {
  const snapshot = objectAt(value, '$');
  strictKeys(
    snapshot,
    [
      'workspaceVersion',
      'nodes',
      'selectedNodeId',
      'viewportMode',
      'solidCamera',
      'sketchEditor',
    ],
    '$',
  );
  if (snapshot.workspaceVersion !== 3) {
    fail(
      'unsupported-version',
      `Workspace version '${String(snapshot.workspaceVersion)}' is unsupported.`,
      '$.workspaceVersion',
    );
  }
  const nodes = nodesAt(snapshot.nodes);
  const selectedNodeId = selectedNodeIdAt(snapshot.selectedNodeId, nodes);
  const viewportMode = viewportModeAt(snapshot.viewportMode);
  return {
    workspaceVersion: 3,
    nodes,
    ...(selectedNodeId === undefined ? {} : { selectedNodeId }),
    viewportMode,
    ...(snapshot.solidCamera === undefined
      ? {}
      : { solidCamera: cameraAt(snapshot.solidCamera, '$.solidCamera') }),
    sketchEditor: sketchEditorV3At(snapshot.sketchEditor, '$.sketchEditor', nodes),
  };
}

function nextNodeSequence(nodes: readonly WorkspaceNodeV1[], kind: 'sketch' | 'feature'): number {
  const expression = kind === 'sketch' ? /^sketch-(\d+)$/u : /^extrude-(\d+)$/u;
  let maximum = 0;
  for (const node of nodes) {
    if ((kind === 'sketch' && node.type !== 'sketch') || (kind === 'feature' && node.type !== 'feature')) {
      continue;
    }
    const match = expression.exec(node.id);
    if (match !== null) maximum = Math.max(maximum, Number(match[1]));
  }
  return maximum + 1;
}

export function parseWorkspaceSnapshotV4(value: unknown): WorkspaceSnapshotV4 {
  const snapshot = objectAt(value, '$');
  strictKeys(
    snapshot,
    [
      'workspaceVersion',
      'nodes',
      'activeSketchId',
      'selectedNodeId',
      'selectedBodyId',
      'viewportMode',
      'solidCamera',
      'sketchEditors',
      'nextSketchSequence',
      'nextFeatureSequence',
      'bodyVisibility',
    ],
    '$',
  );
  if (snapshot.workspaceVersion !== 4) {
    fail(
      'unsupported-version',
      `Workspace version '${String(snapshot.workspaceVersion)}' is unsupported.`,
      '$.workspaceVersion',
    );
  }
  const nodes = nodesAt(snapshot.nodes, true);
  const sketchNodes = nodes.filter(
    (node): node is WorkspaceSketchNodeV1 => node.type === 'sketch',
  );
  const featureNodes = nodes.filter(
    (node): node is WorkspaceExtrudeNodeV1 => node.type === 'feature',
  );
  const activeSketchId =
    snapshot.activeSketchId === undefined
      ? undefined
      : stringAt(snapshot.activeSketchId, '$.activeSketchId');
  if (sketchNodes.length > 0 && activeSketchId === undefined) {
    fail('invalid-snapshot', 'A non-empty workspace must identify its active sketch.', '$.activeSketchId');
  }
  if (
    activeSketchId !== undefined &&
    !sketchNodes.some((node) => node.id === activeSketchId)
  ) {
    fail('invalid-snapshot', 'Active sketch does not exist.', '$.activeSketchId');
  }
  const selectedNodeId = selectedNodeIdAt(snapshot.selectedNodeId, nodes);
  const selectedBodyId =
    snapshot.selectedBodyId === undefined
      ? undefined
      : stringAt(snapshot.selectedBodyId, '$.selectedBodyId');
  if (
    selectedBodyId !== undefined &&
    !featureNodes.some((node) => node.id === selectedBodyId)
  ) {
    fail('invalid-snapshot', 'Selected body does not exist.', '$.selectedBodyId');
  }
  if (selectedBodyId !== undefined && selectedNodeId !== selectedBodyId) {
    fail(
      'invalid-snapshot',
      'Selected body and feature-tree node must be synchronized.',
      '$.selectedBodyId',
    );
  }

  const editorsValue = objectAt(snapshot.sketchEditors, '$.sketchEditors');
  strictKeys(editorsValue, sketchNodes.map((node) => node.id), '$.sketchEditors');
  const sketchEditors: Record<string, WorkspaceSketchEditorStateV3> = {};
  const minimumEntitySequence = deriveNextEntitySequence(nodes);
  const minimumConstraintSequence = deriveNextConstraintSequence(nodes);
  for (const node of sketchNodes) {
    if (!(node.id in editorsValue)) {
      fail(
        'invalid-snapshot',
        `Sketch '${node.id}' is missing durable editor state.`,
        `$.sketchEditors.${node.id}`,
      );
    }
    const editor = sketchEditorV3At(
      editorsValue[node.id],
      `$.sketchEditors.${node.id}`,
      [node],
    );
    if (editor.loadedSketchId !== undefined && editor.loadedSketchId !== node.id) {
      fail(
        'invalid-snapshot',
        `Editor '${node.id}' cannot load sketch '${editor.loadedSketchId}'.`,
        `$.sketchEditors.${node.id}.loadedSketchId`,
      );
    }
    if (editor.nextEntitySequence < minimumEntitySequence) {
      fail(
        'invalid-snapshot',
        `Editor '${node.id}' entity allocator would collide with document source.`,
        `$.sketchEditors.${node.id}.nextEntitySequence`,
      );
    }
    if (editor.nextConstraintSequence < minimumConstraintSequence) {
      fail(
        'invalid-snapshot',
        `Editor '${node.id}' constraint allocator would collide with document source.`,
        `$.sketchEditors.${node.id}.nextConstraintSequence`,
      );
    }
    sketchEditors[node.id] = editor;
  }

  const nextSketchSequence = positiveSafeIntegerAt(
    snapshot.nextSketchSequence,
    '$.nextSketchSequence',
  );
  const nextFeatureSequence = positiveSafeIntegerAt(
    snapshot.nextFeatureSequence,
    '$.nextFeatureSequence',
  );
  if (nextSketchSequence < nextNodeSequence(nodes, 'sketch')) {
    fail('invalid-snapshot', 'Sketch allocator would collide with stored source.', '$.nextSketchSequence');
  }
  if (nextFeatureSequence < nextNodeSequence(nodes, 'feature')) {
    fail('invalid-snapshot', 'Feature allocator would collide with stored source.', '$.nextFeatureSequence');
  }

  const visibilityValue = objectAt(snapshot.bodyVisibility, '$.bodyVisibility');
  strictKeys(visibilityValue, featureNodes.map((node) => node.id), '$.bodyVisibility');
  const bodyVisibility: Record<string, boolean> = {};
  for (const feature of featureNodes) {
    if (!(feature.id in visibilityValue)) {
      fail(
        'invalid-snapshot',
        `Body '${feature.id}' is missing visibility state.`,
        `$.bodyVisibility.${feature.id}`,
      );
    }
    bodyVisibility[feature.id] = booleanAt(
      visibilityValue[feature.id],
      `$.bodyVisibility.${feature.id}`,
    );
  }
  if (selectedBodyId !== undefined && !bodyVisibility[selectedBodyId]) {
    fail('invalid-snapshot', 'A hidden body cannot remain selected.', '$.selectedBodyId');
  }

  return {
    workspaceVersion: 4,
    nodes,
    ...(activeSketchId === undefined ? {} : { activeSketchId }),
    ...(selectedNodeId === undefined ? {} : { selectedNodeId }),
    ...(selectedBodyId === undefined ? {} : { selectedBodyId }),
    viewportMode: viewportModeAt(snapshot.viewportMode),
    ...(snapshot.solidCamera === undefined
      ? {}
      : { solidCamera: cameraAt(snapshot.solidCamera, '$.solidCamera') }),
    sketchEditors,
    nextSketchSequence,
    nextFeatureSequence,
    bodyVisibility,
  };
}

function jsonValue(input: string): unknown {
  let value: unknown;
  try {
    value = JSON.parse(input) as unknown;
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new WorkspacePersistenceError(
      'invalid-snapshot',
      `Workspace data is not valid JSON: ${detail}`,
      '$',
      error,
    );
  }
  return value;
}

export function parseWorkspaceSnapshotV1Json(input: string): WorkspaceSnapshotV1 {
  return parseWorkspaceSnapshotV1(jsonValue(input));
}

export function parseWorkspaceSnapshotV2Json(input: string): WorkspaceSnapshotV2 {
  return parseWorkspaceSnapshotV2(jsonValue(input));
}

export function parseWorkspaceSnapshotJson(input: string): WorkspaceSnapshotV3 {
  return parseWorkspaceSnapshot(jsonValue(input));
}

export function parseWorkspaceSnapshotV4Json(input: string): WorkspaceSnapshotV4 {
  return parseWorkspaceSnapshotV4(jsonValue(input));
}

export function migrateWorkspaceSnapshotV1(value: unknown): WorkspaceSnapshotV2 {
  const legacy = parseWorkspaceSnapshotV1(value);
  const defaults = createDefaultWorkspaceSketchEditor(legacy.nodes);
  return parseWorkspaceSnapshotV2({
    workspaceVersion: 2,
    nodes: legacy.nodes,
    ...(legacy.selectedNodeId === undefined
      ? {}
      : { selectedNodeId: legacy.selectedNodeId }),
    viewportMode: legacy.viewportMode,
    ...(legacy.camera === undefined ? {} : { solidCamera: legacy.camera }),
    sketchEditor: {
      camera: defaults.camera,
      activeTool: defaults.activeTool,
      gridEnabled: defaults.gridEnabled,
      snapEnabled: defaults.snapEnabled,
      constructionVisible: defaults.constructionVisible,
      selection: defaults.selection,
      nextEntitySequence: defaults.nextEntitySequence,
    },
  });
}

export function migrateWorkspaceSnapshotV2(value: unknown): WorkspaceSnapshotV3 {
  const intermediate = parseWorkspaceSnapshotV2(value);
  return parseWorkspaceSnapshot({
    workspaceVersion: 3,
    nodes: intermediate.nodes,
    ...(intermediate.selectedNodeId === undefined
      ? {}
      : { selectedNodeId: intermediate.selectedNodeId }),
    viewportMode: intermediate.viewportMode,
    ...(intermediate.solidCamera === undefined
      ? {}
      : { solidCamera: intermediate.solidCamera }),
    sketchEditor: {
      ...intermediate.sketchEditor,
      nextConstraintSequence: deriveNextConstraintSequence(intermediate.nodes),
    },
  });
}

export function migrateWorkspaceSnapshotV3(value: unknown): WorkspaceSnapshotV4 {
  const legacy = parseWorkspaceSnapshot(value);
  const sketchNodes = legacy.nodes.filter(
    (node): node is WorkspaceSketchNodeV1 => node.type === 'sketch',
  );
  const featureNodes = legacy.nodes.filter(
    (node): node is WorkspaceExtrudeNodeV1 => node.type === 'feature',
  );
  const activeSketchId = sketchNodes[0]?.id;
  const selectedFeature = featureNodes.find((node) => node.id === legacy.selectedNodeId);
  const sketchEditors: Record<string, WorkspaceSketchEditorStateV3> = {};
  if (activeSketchId !== undefined) {
    sketchEditors[activeSketchId] = {
      ...legacy.sketchEditor,
      ...(legacy.sketchEditor.loadedSketchId === undefined
        ? {}
        : { loadedSketchId: activeSketchId }),
    };
  }
  return parseWorkspaceSnapshotV4({
    workspaceVersion: 4,
    nodes: legacy.nodes,
    ...(activeSketchId === undefined ? {} : { activeSketchId }),
    ...(legacy.selectedNodeId === undefined ? {} : { selectedNodeId: legacy.selectedNodeId }),
    ...(selectedFeature === undefined ? {} : { selectedBodyId: selectedFeature.id }),
    viewportMode: legacy.viewportMode,
    ...(legacy.solidCamera === undefined ? {} : { solidCamera: legacy.solidCamera }),
    sketchEditors,
    nextSketchSequence: nextNodeSequence(legacy.nodes, 'sketch'),
    nextFeatureSequence: nextNodeSequence(legacy.nodes, 'feature'),
    bodyVisibility: Object.fromEntries(featureNodes.map((node) => [node.id, true])),
  });
}

export function serializeWorkspaceSnapshot(value: unknown): string {
  return JSON.stringify(parseWorkspaceSnapshot(value));
}

export function serializeWorkspaceSnapshotV4(value: unknown): string {
  return JSON.stringify(parseWorkspaceSnapshotV4(value));
}

export interface WorkspaceLoadResultV4 {
  snapshot?: WorkspaceSnapshotV4;
  error?: WorkspacePersistenceError;
  migratedFromV3?: boolean;
}

export function loadWorkspaceSnapshotV4(storage: WorkspaceStorage): WorkspaceLoadResultV4 {
  let storedV4: string | null;
  try {
    storedV4 = storage.getItem(MULTI_BODY_WORKSPACE_STORAGE_KEY);
  } catch (error: unknown) {
    return {
      error: new WorkspacePersistenceError(
        'storage-failed',
        'The workspace-v4 browser data could not be read.',
        '$',
        error,
      ),
    };
  }
  if (storedV4 !== null) {
    try {
      return { snapshot: parseWorkspaceSnapshotV4Json(storedV4) };
    } catch (error: unknown) {
      return { error: normalizedValidationError(error, '$') };
    }
  }

  let storedV3: string | null;
  try {
    storedV3 = storage.getItem(WORKSPACE_STORAGE_KEY);
  } catch (error: unknown) {
    return {
      error: new WorkspacePersistenceError(
        'storage-failed',
        'The workspace-v3 browser data could not be read for migration.',
        '$',
        error,
      ),
    };
  }
  if (storedV3 === null) return {};

  let serialized: string;
  try {
    serialized = serializeWorkspaceSnapshotV4(migrateWorkspaceSnapshotV3(jsonValue(storedV3)));
  } catch (error: unknown) {
    return { error: normalizedValidationError(error, '$') };
  }
  try {
    storage.setItem(MULTI_BODY_WORKSPACE_STORAGE_KEY, serialized);
    const readBack = storage.getItem(MULTI_BODY_WORKSPACE_STORAGE_KEY);
    if (readBack === null) throw new Error('The workspace-v4 write could not be read back.');
    const verified = parseWorkspaceSnapshotV4Json(readBack);
    storage.removeItem(WORKSPACE_STORAGE_KEY);
    return { snapshot: verified, migratedFromV3: true };
  } catch (error: unknown) {
    return {
      error: new WorkspacePersistenceError(
        'storage-failed',
        'The migrated workspace-v4 browser data could not be saved and verified.',
        '$',
        error,
      ),
    };
  }
}

export function saveWorkspaceSnapshotV4(
  storage: WorkspaceStorage,
  snapshot: WorkspaceSnapshotV4,
): void {
  const serialized = serializeWorkspaceSnapshotV4(snapshot);
  try {
    storage.setItem(MULTI_BODY_WORKSPACE_STORAGE_KEY, serialized);
  } catch (error: unknown) {
    throw new WorkspacePersistenceError(
      'storage-failed',
      'The workspace-v4 browser data could not be saved.',
      '$',
      error,
    );
  }
}

function graphNodeSequence(
  nodes: readonly { id: string; type: 'sketch' | 'feature' }[],
  kind: 'sketch' | 'feature',
): number {
  const expression = kind === 'sketch' ? /^sketch-(\d+)$/u : /^extrude-(\d+)$/u;
  return nodes.reduce((next, node) => {
    if (node.type !== kind) return next;
    const match = expression.exec(node.id);
    return match === null ? next : Math.max(next, Number(match[1]) + 1);
  }, 1);
}

export function parseWorkspaceSnapshotV5(value: unknown): WorkspaceSnapshotV5 {
  const snapshot = objectAt(value, '$');
  strictKeys(
    snapshot,
    [
      'workspaceVersion',
      'document',
      'graph',
      'activeSketchId',
      'selectedNodeId',
      'selectedBodyId',
      'viewportMode',
      'solidCamera',
      'sketchEditors',
      'nextSketchSequence',
      'nextFeatureSequence',
      'bodyVisibility',
    ],
    '$',
  );
  if (snapshot.workspaceVersion !== 5) {
    fail(
      'unsupported-version',
      `Workspace version '${String(snapshot.workspaceVersion)}' is unsupported.`,
      '$.workspaceVersion',
    );
  }
  const document = validatedDocumentV2At(snapshot.document, '$.document');
  const graph: WorkspaceGraphNodeV5[] = arrayAt(snapshot.graph, '$.graph').map((entryValue, index) => {
    const path = `$.graph[${index}]`;
    const entry = objectAt(entryValue, path);
    strictKeys(entry, ['id', 'type', 'name', 'dependencies'], path);
    const type = entry.type;
    if (type !== 'sketch' && type !== 'feature') {
      fail('invalid-snapshot', 'Graph node type must be sketch or feature.', `${path}.type`);
    }
    return {
      id: stringAt(entry.id, `${path}.id`),
      type,
      name: stringAt(entry.name, `${path}.name`),
      dependencies: arrayAt(entry.dependencies, `${path}.dependencies`).map((dependency, dependencyIndex) =>
        stringAt(dependency, `${path}.dependencies[${dependencyIndex}]`),
      ),
    };
  });
  let nodes: WorkspaceNodeV2[];
  try {
    nodes = workspaceNodesFromDocumentV2(document, graph);
  } catch (error: unknown) {
    throw normalizedValidationError(error, '$.graph');
  }
  const sketchNodes = nodes.filter(
    (node): node is WorkspaceSketchNodeV1 => node.type === 'sketch',
  );
  const seedFeatureIds = new Set(
    nodes
      .filter((node) => node.type === 'feature' && node.data.operation === 'new-body')
      .map((node) => node.id),
  );
  const activeSketchId = snapshot.activeSketchId === undefined
    ? undefined
    : stringAt(snapshot.activeSketchId, '$.activeSketchId');
  if (sketchNodes.length > 0 && activeSketchId === undefined) {
    fail('invalid-snapshot', 'A non-empty workspace must identify its active sketch.', '$.activeSketchId');
  }
  if (activeSketchId !== undefined && !sketchNodes.some((node) => node.id === activeSketchId)) {
    fail('invalid-snapshot', 'Active sketch does not exist.', '$.activeSketchId');
  }
  const selectedNodeId = snapshot.selectedNodeId === undefined
    ? undefined
    : stringAt(snapshot.selectedNodeId, '$.selectedNodeId');
  if (selectedNodeId !== undefined && !nodes.some((node) => node.id === selectedNodeId)) {
    fail('invalid-snapshot', 'Selected node does not exist.', '$.selectedNodeId');
  }
  const selectedBodyId = snapshot.selectedBodyId === undefined
    ? undefined
    : stringAt(snapshot.selectedBodyId, '$.selectedBodyId');
  if (selectedBodyId !== undefined && !seedFeatureIds.has(selectedBodyId)) {
    fail('invalid-snapshot', 'Selected body does not exist.', '$.selectedBodyId');
  }

  const editorsValue = objectAt(snapshot.sketchEditors, '$.sketchEditors');
  strictKeys(editorsValue, sketchNodes.map((node) => node.id), '$.sketchEditors');
  const sketchEditors: Record<string, WorkspaceSketchEditorStateV3> = {};
  const minimumEntitySequence = deriveNextEntitySequence(nodes);
  const minimumConstraintSequence = deriveNextConstraintSequence(nodes);
  for (const node of sketchNodes) {
    if (!(node.id in editorsValue)) {
      fail('invalid-snapshot', `Sketch '${node.id}' is missing durable editor state.`, `$.sketchEditors.${node.id}`);
    }
    const editor = sketchEditorV3At(editorsValue[node.id], `$.sketchEditors.${node.id}`, [node]);
    if (editor.loadedSketchId !== undefined && editor.loadedSketchId !== node.id) {
      fail('invalid-snapshot', `Editor '${node.id}' has a mismatched loaded sketch.`, `$.sketchEditors.${node.id}.loadedSketchId`);
    }
    if (editor.nextEntitySequence < minimumEntitySequence) {
      fail('invalid-snapshot', `Editor '${node.id}' entity allocator would collide.`, `$.sketchEditors.${node.id}.nextEntitySequence`);
    }
    if (editor.nextConstraintSequence < minimumConstraintSequence) {
      fail('invalid-snapshot', `Editor '${node.id}' constraint allocator would collide.`, `$.sketchEditors.${node.id}.nextConstraintSequence`);
    }
    sketchEditors[node.id] = editor;
  }

  const nextSketchSequence = positiveSafeIntegerAt(snapshot.nextSketchSequence, '$.nextSketchSequence');
  const nextFeatureSequence = positiveSafeIntegerAt(snapshot.nextFeatureSequence, '$.nextFeatureSequence');
  if (nextSketchSequence < graphNodeSequence(graph, 'sketch')) {
    fail('invalid-snapshot', 'Sketch allocator would collide with stored source.', '$.nextSketchSequence');
  }
  if (nextFeatureSequence < graphNodeSequence(graph, 'feature')) {
    fail('invalid-snapshot', 'Feature allocator would collide with stored source.', '$.nextFeatureSequence');
  }
  const visibilityValue = objectAt(snapshot.bodyVisibility, '$.bodyVisibility');
  strictKeys(visibilityValue, [...seedFeatureIds], '$.bodyVisibility');
  const bodyVisibility: Record<string, boolean> = {};
  for (const bodyId of seedFeatureIds) {
    if (!(bodyId in visibilityValue)) {
      fail('invalid-snapshot', `Body '${bodyId}' is missing visibility state.`, `$.bodyVisibility.${bodyId}`);
    }
    bodyVisibility[bodyId] = booleanAt(visibilityValue[bodyId], `$.bodyVisibility.${bodyId}`);
  }
  if (selectedBodyId !== undefined && !bodyVisibility[selectedBodyId]) {
    fail('invalid-snapshot', 'A hidden body cannot remain selected.', '$.selectedBodyId');
  }
  return {
    workspaceVersion: 5,
    document,
    graph,
    ...(activeSketchId === undefined ? {} : { activeSketchId }),
    ...(selectedNodeId === undefined ? {} : { selectedNodeId }),
    ...(selectedBodyId === undefined ? {} : { selectedBodyId }),
    viewportMode: viewportModeAt(snapshot.viewportMode),
    ...(snapshot.solidCamera === undefined ? {} : { solidCamera: cameraAt(snapshot.solidCamera, '$.solidCamera') }),
    sketchEditors,
    nextSketchSequence,
    nextFeatureSequence,
    bodyVisibility,
  };
}

export function workspaceNodesFromSnapshotV5(snapshot: WorkspaceSnapshotV5): WorkspaceNodeV2[] {
  return workspaceNodesFromDocumentV2(snapshot.document, snapshot.graph);
}

export function parseWorkspaceSnapshotV5Json(input: string): WorkspaceSnapshotV5 {
  return parseWorkspaceSnapshotV5(jsonValue(input));
}

export function migrateWorkspaceSnapshotV4(value: unknown): WorkspaceSnapshotV5 {
  const legacy = parseWorkspaceSnapshotV4(value);
  const document = validateCadDocumentV2({
    documentVersion: 2,
    units: 'millimeter',
    sketches: legacy.nodes
      .filter((node): node is WorkspaceSketchNodeV1 => node.type === 'sketch')
      .map((node) => node.data.document.sketches[0]),
    features: legacy.nodes
      .filter((node): node is WorkspaceExtrudeNodeV1 => node.type === 'feature')
      .map((node) => ({ ...node.data, operation: 'new-body' as const })),
  });
  const graph: WorkspaceGraphNodeV5[] = legacy.nodes.map((node) => ({
    id: node.id,
    type: node.type,
    name: node.name,
    dependencies: [...node.dependencies],
  }));
  return parseWorkspaceSnapshotV5({
    workspaceVersion: 5,
    document,
    graph,
    ...(legacy.activeSketchId === undefined ? {} : { activeSketchId: legacy.activeSketchId }),
    ...(legacy.selectedNodeId === undefined ? {} : { selectedNodeId: legacy.selectedNodeId }),
    ...(legacy.selectedBodyId === undefined ? {} : { selectedBodyId: legacy.selectedBodyId }),
    viewportMode: legacy.viewportMode,
    ...(legacy.solidCamera === undefined ? {} : { solidCamera: legacy.solidCamera }),
    sketchEditors: legacy.sketchEditors,
    nextSketchSequence: legacy.nextSketchSequence,
    nextFeatureSequence: legacy.nextFeatureSequence,
    bodyVisibility: legacy.bodyVisibility,
  });
}

export function serializeWorkspaceSnapshotV5(value: unknown): string {
  return JSON.stringify(parseWorkspaceSnapshotV5(value));
}

export interface WorkspaceLoadResultV5 {
  snapshot?: WorkspaceSnapshotV5;
  error?: WorkspacePersistenceError;
  migratedFromV4?: boolean;
}

export function loadWorkspaceSnapshotV5(storage: WorkspaceStorage): WorkspaceLoadResultV5 {
  let storedV5: string | null;
  try {
    storedV5 = storage.getItem(FEATURE_HISTORY_WORKSPACE_STORAGE_KEY);
  } catch (error: unknown) {
    return { error: new WorkspacePersistenceError('storage-failed', 'The workspace-v5 browser data could not be read.', '$', error) };
  }
  if (storedV5 !== null) {
    try {
      return { snapshot: parseWorkspaceSnapshotV5Json(storedV5) };
    } catch (error: unknown) {
      return { error: normalizedValidationError(error, '$') };
    }
  }
  const legacy = loadWorkspaceSnapshotV4(storage);
  if (legacy.error !== undefined) return { error: legacy.error };
  if (legacy.snapshot === undefined) return {};
  let serialized: string;
  try {
    serialized = serializeWorkspaceSnapshotV5(migrateWorkspaceSnapshotV4(legacy.snapshot));
  } catch (error: unknown) {
    return { error: normalizedValidationError(error, '$') };
  }
  let writeAttempted = false;
  let verified: WorkspaceSnapshotV5;
  try {
    writeAttempted = true;
    storage.setItem(FEATURE_HISTORY_WORKSPACE_STORAGE_KEY, serialized);
    const readBack = storage.getItem(FEATURE_HISTORY_WORKSPACE_STORAGE_KEY);
    if (readBack === null) throw new Error('The workspace-v5 write could not be read back.');
    verified = parseWorkspaceSnapshotV5Json(readBack);
  } catch (error: unknown) {
    if (writeAttempted) {
      try {
        storage.removeItem(FEATURE_HISTORY_WORKSPACE_STORAGE_KEY);
      } catch {
        // Preserve the original migration failure; cleanup is best effort.
      }
    }
    return { error: new WorkspacePersistenceError('storage-failed', 'The migrated workspace-v5 data could not be saved and verified.', '$', error) };
  }
  try {
    storage.removeItem(MULTI_BODY_WORKSPACE_STORAGE_KEY);
  } catch (error: unknown) {
    return { error: new WorkspacePersistenceError('storage-failed', 'The verified workspace-v5 data was saved, but workspace-v4 cleanup failed.', '$', error) };
  }
  return { snapshot: verified, migratedFromV4: true };
}

export function saveWorkspaceSnapshotV5(storage: WorkspaceStorage, snapshot: WorkspaceSnapshotV5): void {
  const serialized = serializeWorkspaceSnapshotV5(snapshot);
  try {
    storage.setItem(FEATURE_HISTORY_WORKSPACE_STORAGE_KEY, serialized);
  } catch (error: unknown) {
    throw new WorkspacePersistenceError('storage-failed', 'The workspace-v5 browser data could not be saved.', '$', error);
  }
}

export function firstLineRelation(
  document: CadDocumentV3,
): LineRelationConstraintV3 | undefined {
  for (const sketch of document.sketches) {
    const relation = sketch.constraints.find(
      (constraint): constraint is LineRelationConstraintV3 =>
        constraint.type !== 'distance' && constraint.type !== 'fixed-point',
    );
    if (relation !== undefined) return relation;
  }
  return undefined;
}

export function projectDocumentV3ToV2(document: CadDocumentV3): CadDocumentV2 {
  return validateCadDocumentV2({
    documentVersion: 2,
    units: document.units,
    sketches: document.sketches.map((sketch) => ({
      id: sketch.id,
      name: sketch.name,
      plane: sketch.plane,
      entities: structuredClone(sketch.entities),
      constraints: sketch.constraints.map((constraint): SketchConstraintV1 => {
        if (constraint.type === 'distance' || constraint.type === 'fixed-point') {
          return structuredClone(constraint);
        }
        const lineId = constraint.type === 'horizontal' || constraint.type === 'vertical'
          ? constraint.lineId
          : constraint.firstLineId;
        const line = sketch.entities.find(
          (entity): entity is LineEntityV1 => entity.type === 'line' && entity.id === lineId,
        );
        if (line === undefined) {
          throw new CadContractError(
            'missing-reference',
            `Constraint '${constraint.id}' references missing line '${lineId}'.`,
            '$.document.sketches',
            lineId,
          );
        }
        return {
          type: 'distance',
          id: constraint.id,
          first: { entityId: line.id, point: 'start' },
          second: { entityId: line.id, point: 'end' },
          value: Math.hypot(line.end.x - line.start.x, line.end.y - line.start.y),
        };
      }),
    })),
    features: structuredClone(document.features),
  });
}

export function parseWorkspaceSnapshotV6(value: unknown): WorkspaceSnapshotV6 {
  const snapshot = objectAt(value, '$');
  strictKeys(
    snapshot,
    [
      'workspaceVersion',
      'document',
      'graph',
      'activeSketchId',
      'selectedNodeId',
      'selectedBodyId',
      'viewportMode',
      'solidCamera',
      'sketchEditors',
      'nextSketchSequence',
      'nextFeatureSequence',
      'bodyVisibility',
    ],
    '$',
  );
  if (snapshot.workspaceVersion !== 6) {
    fail(
      'unsupported-version',
      `Workspace version '${String(snapshot.workspaceVersion)}' is unsupported.`,
      '$.workspaceVersion',
    );
  }
  const document = validatedDocumentV3At(snapshot.document, '$.document');
  const shared = parseWorkspaceSnapshotV5({
    ...snapshot,
    workspaceVersion: 5,
    document: projectDocumentV3ToV2(document),
  });
  return {
    workspaceVersion: 6,
    document,
    graph: shared.graph,
    ...(shared.activeSketchId === undefined ? {} : { activeSketchId: shared.activeSketchId }),
    ...(shared.selectedNodeId === undefined ? {} : { selectedNodeId: shared.selectedNodeId }),
    ...(shared.selectedBodyId === undefined ? {} : { selectedBodyId: shared.selectedBodyId }),
    viewportMode: shared.viewportMode,
    ...(shared.solidCamera === undefined ? {} : { solidCamera: shared.solidCamera }),
    sketchEditors: shared.sketchEditors,
    nextSketchSequence: shared.nextSketchSequence,
    nextFeatureSequence: shared.nextFeatureSequence,
    bodyVisibility: shared.bodyVisibility,
  };
}

export function workspaceNodesFromSnapshotV6(snapshot: WorkspaceSnapshotV6): WorkspaceNodeV2[] {
  return workspaceNodesFromDocumentV3(snapshot.document, snapshot.graph);
}

export function parseWorkspaceSnapshotV6Json(input: string): WorkspaceSnapshotV6 {
  return parseWorkspaceSnapshotV6(jsonValue(input));
}

export function migrateWorkspaceSnapshotV5(value: unknown): WorkspaceSnapshotV6 {
  const legacy = parseWorkspaceSnapshotV5(value);
  const document = validateCadDocumentV3({
    documentVersion: 3,
    units: legacy.document.units,
    sketches: legacy.document.sketches.map((sketch) => ({
      id: sketch.id,
      name: sketch.name,
      plane: sketch.plane,
      entities: structuredClone(sketch.entities),
      constraints: structuredClone(sketch.constraints),
    })),
    features: structuredClone(legacy.document.features),
  });
  return parseWorkspaceSnapshotV6({
    ...legacy,
    workspaceVersion: 6,
    document,
  });
}

export function serializeWorkspaceSnapshotV6(value: unknown): string {
  return JSON.stringify(parseWorkspaceSnapshotV6(value));
}

export interface WorkspaceLoadResultV6 {
  snapshot?: WorkspaceSnapshotV6;
  error?: WorkspacePersistenceError;
  migratedFromV5?: boolean;
}

export function loadWorkspaceSnapshotV6(storage: WorkspaceStorage): WorkspaceLoadResultV6 {
  let storedV6: string | null;
  try {
    storedV6 = storage.getItem(LINE_RELATION_WORKSPACE_STORAGE_KEY);
  } catch (error: unknown) {
    return { error: new WorkspacePersistenceError('storage-failed', 'The workspace-v6 browser data could not be read.', '$', error) };
  }
  if (storedV6 !== null) {
    try {
      return { snapshot: parseWorkspaceSnapshotV6Json(storedV6) };
    } catch (error: unknown) {
      return { error: normalizedValidationError(error, '$') };
    }
  }

  let storedV5: string | null;
  try {
    storedV5 = storage.getItem(FEATURE_HISTORY_WORKSPACE_STORAGE_KEY);
  } catch (error: unknown) {
    return { error: new WorkspacePersistenceError('storage-failed', 'The workspace-v5 browser data could not be read for migration.', '$', error) };
  }
  if (storedV5 === null) {
    const legacy = loadWorkspaceSnapshotV5(storage);
    if (legacy.error !== undefined) return { error: legacy.error };
    if (legacy.snapshot === undefined) return {};
    storedV5 = serializeWorkspaceSnapshotV5(legacy.snapshot);
  }

  let serialized: string;
  try {
    serialized = serializeWorkspaceSnapshotV6(
      migrateWorkspaceSnapshotV5(parseWorkspaceSnapshotV5Json(storedV5)),
    );
  } catch (error: unknown) {
    return { error: normalizedValidationError(error, '$') };
  }
  let writeAttempted = false;
  let verified: WorkspaceSnapshotV6;
  try {
    writeAttempted = true;
    storage.setItem(LINE_RELATION_WORKSPACE_STORAGE_KEY, serialized);
    const readBack = storage.getItem(LINE_RELATION_WORKSPACE_STORAGE_KEY);
    if (readBack === null) throw new Error('The workspace-v6 write could not be read back.');
    verified = parseWorkspaceSnapshotV6Json(readBack);
  } catch (error: unknown) {
    if (writeAttempted) {
      try {
        storage.removeItem(LINE_RELATION_WORKSPACE_STORAGE_KEY);
      } catch {
        // Preserve the original migration failure; cleanup is best effort.
      }
    }
    return { error: new WorkspacePersistenceError('storage-failed', 'The migrated workspace-v6 data could not be saved and verified.', '$', error) };
  }
  try {
    storage.removeItem(FEATURE_HISTORY_WORKSPACE_STORAGE_KEY);
  } catch (error: unknown) {
    return { error: new WorkspacePersistenceError('storage-failed', 'The verified workspace-v6 data was saved, but workspace-v5 cleanup failed.', '$', error) };
  }
  return { snapshot: verified, migratedFromV5: true };
}

export function saveWorkspaceSnapshotV6(storage: WorkspaceStorage, snapshot: WorkspaceSnapshotV6): void {
  const serialized = serializeWorkspaceSnapshotV6(snapshot);
  try {
    storage.setItem(LINE_RELATION_WORKSPACE_STORAGE_KEY, serialized);
  } catch (error: unknown) {
    throw new WorkspacePersistenceError('storage-failed', 'The workspace-v6 browser data could not be saved.', '$', error);
  }
}

export function firstRadialConstraint(document: CadDocumentV4): RadialConstraintV4 | undefined {
  for (const sketch of document.sketches) {
    const radial = sketch.constraints.find(
      (constraint): constraint is RadialConstraintV4 =>
        constraint.type === 'radial-dimension'
        || constraint.type === 'equal-radius'
        || constraint.type === 'concentric',
    );
    if (radial !== undefined) return radial;
  }
  return undefined;
}

export function projectDocumentV4ToV3(document: CadDocumentV4): CadDocumentV3 {
  return validateCadDocumentV3({
    documentVersion: 3,
    units: document.units,
    sketches: document.sketches.map((sketch) => ({
      id: sketch.id,
      name: sketch.name,
      plane: sketch.plane,
      entities: structuredClone(sketch.entities),
      constraints: sketch.constraints.map((constraint): SketchConstraintV3 => {
        if (
          constraint.type === 'distance'
          || constraint.type === 'fixed-point'
          || constraint.type === 'horizontal'
          || constraint.type === 'vertical'
          || constraint.type === 'parallel'
          || constraint.type === 'perpendicular'
          || constraint.type === 'equal-length'
          || constraint.type === 'angle'
        ) {
          return structuredClone(constraint);
        }
        const curveId = constraint.type === 'radial-dimension'
          ? constraint.curveId
          : constraint.firstCurveId;
        const curve = sketch.entities.find(
          (entity) => entity.id === curveId && (entity.type === 'circle' || entity.type === 'arc'),
        );
        if (curve === undefined || curve.type === 'line') {
          throw new CadContractError(
            'missing-reference',
            `Constraint '${constraint.id}' references missing curve '${curveId}'.`,
            '$.document.sketches',
            curveId,
          );
        }
        return {
          type: 'fixed-point',
          id: constraint.id,
          point: { entityId: curve.id, point: 'center' },
          position: structuredClone(curve.center),
        };
      }),
    })),
    features: structuredClone(document.features),
  });
}

export function parseWorkspaceSnapshotV7(value: unknown): WorkspaceSnapshotV7 {
  const snapshot = objectAt(value, '$');
  strictKeys(
    snapshot,
    [
      'workspaceVersion',
      'document',
      'graph',
      'activeSketchId',
      'selectedNodeId',
      'selectedBodyId',
      'viewportMode',
      'solidCamera',
      'sketchEditors',
      'nextSketchSequence',
      'nextFeatureSequence',
      'bodyVisibility',
    ],
    '$',
  );
  if (snapshot.workspaceVersion !== 7) {
    fail(
      'unsupported-version',
      `Workspace version '${String(snapshot.workspaceVersion)}' is unsupported.`,
      '$.workspaceVersion',
    );
  }
  const document = validatedDocumentV4At(snapshot.document, '$.document');
  const shared = parseWorkspaceSnapshotV6({
    ...snapshot,
    workspaceVersion: 6,
    document: projectDocumentV4ToV3(document),
  });
  return {
    workspaceVersion: 7,
    document,
    graph: shared.graph,
    ...(shared.activeSketchId === undefined ? {} : { activeSketchId: shared.activeSketchId }),
    ...(shared.selectedNodeId === undefined ? {} : { selectedNodeId: shared.selectedNodeId }),
    ...(shared.selectedBodyId === undefined ? {} : { selectedBodyId: shared.selectedBodyId }),
    viewportMode: shared.viewportMode,
    ...(shared.solidCamera === undefined ? {} : { solidCamera: shared.solidCamera }),
    sketchEditors: shared.sketchEditors,
    nextSketchSequence: shared.nextSketchSequence,
    nextFeatureSequence: shared.nextFeatureSequence,
    bodyVisibility: shared.bodyVisibility,
  };
}

export function workspaceNodesFromSnapshotV7(snapshot: WorkspaceSnapshotV7): WorkspaceNodeV2[] {
  return workspaceNodesFromDocumentV4(snapshot.document, snapshot.graph);
}

export function parseWorkspaceSnapshotV7Json(input: string): WorkspaceSnapshotV7 {
  return parseWorkspaceSnapshotV7(jsonValue(input));
}

export function migrateWorkspaceSnapshotV6(value: unknown): WorkspaceSnapshotV7 {
  const legacy = parseWorkspaceSnapshotV6(value);
  const document = validateCadDocumentV4({
    documentVersion: 4,
    units: legacy.document.units,
    sketches: legacy.document.sketches.map((sketch) => ({
      id: sketch.id,
      name: sketch.name,
      plane: sketch.plane,
      entities: structuredClone(sketch.entities),
      constraints: structuredClone(sketch.constraints),
    })),
    features: structuredClone(legacy.document.features),
  });
  return parseWorkspaceSnapshotV7({
    ...legacy,
    workspaceVersion: 7,
    document,
  });
}

export function serializeWorkspaceSnapshotV7(value: unknown): string {
  return JSON.stringify(parseWorkspaceSnapshotV7(value));
}

export interface WorkspaceLoadResultV7 {
  snapshot?: WorkspaceSnapshotV7;
  error?: WorkspacePersistenceError;
  migratedFromV6?: boolean;
}

export function loadWorkspaceSnapshotV7(storage: WorkspaceStorage): WorkspaceLoadResultV7 {
  let storedV7: string | null;
  try {
    storedV7 = storage.getItem(RADIAL_WORKSPACE_STORAGE_KEY);
  } catch (error: unknown) {
    return {
      error: new WorkspacePersistenceError(
        'storage-failed',
        'The workspace-v7 browser data could not be read.',
        '$',
        error,
      ),
    };
  }
  if (storedV7 !== null) {
    try {
      return { snapshot: parseWorkspaceSnapshotV7Json(storedV7) };
    } catch (error: unknown) {
      return { error: normalizedValidationError(error, '$') };
    }
  }

  let storedV6: string | null;
  try {
    storedV6 = storage.getItem(LINE_RELATION_WORKSPACE_STORAGE_KEY);
  } catch (error: unknown) {
    return {
      error: new WorkspacePersistenceError(
        'storage-failed',
        'The workspace-v6 browser data could not be read for migration.',
        '$',
        error,
      ),
    };
  }
  if (storedV6 === null) {
    const legacy = loadWorkspaceSnapshotV6(storage);
    if (legacy.error !== undefined) return { error: legacy.error };
    if (legacy.snapshot === undefined) return {};
    storedV6 = serializeWorkspaceSnapshotV6(legacy.snapshot);
  }

  let serialized: string;
  try {
    serialized = serializeWorkspaceSnapshotV7(
      migrateWorkspaceSnapshotV6(parseWorkspaceSnapshotV6Json(storedV6)),
    );
  } catch (error: unknown) {
    return { error: normalizedValidationError(error, '$') };
  }
  let writeAttempted = false;
  let verified: WorkspaceSnapshotV7;
  try {
    writeAttempted = true;
    storage.setItem(RADIAL_WORKSPACE_STORAGE_KEY, serialized);
    const readBack = storage.getItem(RADIAL_WORKSPACE_STORAGE_KEY);
    if (readBack === null) throw new Error('The workspace-v7 write could not be read back.');
    verified = parseWorkspaceSnapshotV7Json(readBack);
  } catch (error: unknown) {
    if (writeAttempted) {
      try {
        storage.removeItem(RADIAL_WORKSPACE_STORAGE_KEY);
      } catch {
        // Preserve the migration failure; source workspace-v6 remains authoritative.
      }
    }
    return {
      error: new WorkspacePersistenceError(
        'storage-failed',
        'The migrated workspace-v7 data could not be saved and verified.',
        '$',
        error,
      ),
    };
  }
  try {
    storage.removeItem(LINE_RELATION_WORKSPACE_STORAGE_KEY);
  } catch (error: unknown) {
    return {
      error: new WorkspacePersistenceError(
        'storage-failed',
        'The verified workspace-v7 data was saved, but workspace-v6 cleanup failed.',
        '$',
        error,
      ),
    };
  }
  return { snapshot: verified, migratedFromV6: true };
}

export function saveWorkspaceSnapshotV7(
  storage: WorkspaceStorage,
  snapshot: WorkspaceSnapshotV7,
): void {
  const serialized = serializeWorkspaceSnapshotV7(snapshot);
  try {
    storage.setItem(RADIAL_WORKSPACE_STORAGE_KEY, serialized);
  } catch (error: unknown) {
    throw new WorkspacePersistenceError(
      'storage-failed',
      'The workspace-v7 browser data could not be saved.',
      '$',
      error,
    );
  }
}

export function loadWorkspaceSnapshot(storage: WorkspaceStorage): WorkspaceLoadResult {
  let storedV3: string | null;
  try {
    storedV3 = storage.getItem(WORKSPACE_STORAGE_KEY);
  } catch (error: unknown) {
    return {
      error: new WorkspacePersistenceError(
        'storage-failed',
        'The browser workspace could not be read.',
        '$',
        error
      ),
    };
  }
  if (storedV3 !== null) {
    try {
      return { snapshot: parseWorkspaceSnapshotJson(storedV3) };
    } catch (error: unknown) {
      // A corrupt current snapshot must never be hidden by a valid legacy fallback.
      return { error: normalizedValidationError(error, '$') };
    }
  }

  let storedV2: string | null;
  try {
    storedV2 = storage.getItem(INTERMEDIATE_WORKSPACE_STORAGE_KEY);
  } catch (error: unknown) {
    return {
      error: new WorkspacePersistenceError(
        'storage-failed',
        'The workspace-v2 browser data could not be read.',
        '$',
        error
      ),
    };
  }
  if (storedV2 !== null) {
    let migrated: WorkspaceSnapshotV3;
    let serialized: string;
    try {
      migrated = migrateWorkspaceSnapshotV2(jsonValue(storedV2));
      serialized = serializeWorkspaceSnapshot(migrated);
    } catch (error: unknown) {
      return { error: normalizedValidationError(error, '$') };
    }
    try {
      storage.setItem(WORKSPACE_STORAGE_KEY, serialized);
      const readBack = storage.getItem(WORKSPACE_STORAGE_KEY);
      if (readBack === null) {
        throw new Error('The workspace-v3 write could not be read back.');
      }
      const verified = parseWorkspaceSnapshotJson(readBack);
      storage.removeItem(INTERMEDIATE_WORKSPACE_STORAGE_KEY);
      return { snapshot: verified, migratedFromV2: true };
    } catch (error: unknown) {
      return {
        error: new WorkspacePersistenceError(
          'storage-failed',
          'The migrated workspace-v3 browser data could not be saved and verified.',
          '$',
          error
        ),
      };
    }
  }

  let storedV1: string | null;
  try {
    storedV1 = storage.getItem(LEGACY_WORKSPACE_STORAGE_KEY);
  } catch (error: unknown) {
    return {
      error: new WorkspacePersistenceError(
        'storage-failed',
        'The legacy browser workspace could not be read.',
        '$',
        error
      ),
    };
  }
  if (storedV1 === null) return {};

  let migrated: WorkspaceSnapshotV3;
  let serialized: string;
  try {
    migrated = migrateWorkspaceSnapshotV2(migrateWorkspaceSnapshotV1(jsonValue(storedV1)));
    serialized = serializeWorkspaceSnapshot(migrated);
  } catch (error: unknown) {
    return { error: normalizedValidationError(error, '$') };
  }
  try {
    storage.setItem(WORKSPACE_STORAGE_KEY, serialized);
    const readBack = storage.getItem(WORKSPACE_STORAGE_KEY);
    if (readBack === null) throw new Error('The workspace-v3 write could not be read back.');
    migrated = parseWorkspaceSnapshotJson(readBack);
  } catch (error: unknown) {
    return {
      error: new WorkspacePersistenceError(
        'storage-failed',
        'The migrated browser workspace could not be saved.',
        '$',
        error
      ),
    };
  }
  try {
    storage.removeItem(LEGACY_WORKSPACE_STORAGE_KEY);
  } catch {
    // The validated v3 snapshot is authoritative; leave legacy cleanup for a later clear.
  }
  return { snapshot: migrated, migratedFromV1: true };
}

export function saveWorkspaceSnapshot(
  storage: WorkspaceStorage,
  snapshot: WorkspaceSnapshotV3
): void {
  const serialized = serializeWorkspaceSnapshot(snapshot);
  try {
    storage.setItem(WORKSPACE_STORAGE_KEY, serialized);
  } catch (error: unknown) {
    throw new WorkspacePersistenceError(
      'storage-failed',
      'The browser workspace could not be saved.',
      '$',
      error
    );
  }
}

export function removeWorkspaceSnapshot(storage: WorkspaceStorage): void {
  try {
    // Remove legacy first so a failed clear cannot resurrect it through migration.
    storage.removeItem(LEGACY_WORKSPACE_STORAGE_KEY);
    storage.removeItem(INTERMEDIATE_WORKSPACE_STORAGE_KEY);
    storage.removeItem(WORKSPACE_STORAGE_KEY);
    storage.removeItem(MULTI_BODY_WORKSPACE_STORAGE_KEY);
    storage.removeItem(FEATURE_HISTORY_WORKSPACE_STORAGE_KEY);
    storage.removeItem(LINE_RELATION_WORKSPACE_STORAGE_KEY);
    storage.removeItem(RADIAL_WORKSPACE_STORAGE_KEY);
    storage.removeItem(INCIDENCE_WORKSPACE_STORAGE_KEY);
    storage.removeItem(TANGENCY_WORKSPACE_STORAGE_KEY);
  } catch (error: unknown) {
    throw new WorkspacePersistenceError(
      'storage-failed',
      'The browser workspace could not be cleared.',
      '$',
      error
    );
  }
}

/** Validation-only shadow for shared v7 editor/graph metadata; never submitted to an engine. */
function v5MetadataProjection(document: CadDocumentV5): CadDocumentV4 {
  return validateCadDocumentV4({
    ...document,
    documentVersion: 4,
    sketches: document.sketches.map((s) => ({
      ...s,
      constraints: s.constraints.map((c): SketchConstraintV4 => {
        if (c.type !== 'coincident' && c.type !== 'point-on-line' && c.type !== 'point-on-circle')
          return structuredClone(c);
        const ref = c.type === 'coincident' ? c.first : c.point;
        const entity = s.entities.find((e) => e.id === ref.entityId)!;
        const position =
          entity.type === 'line'
            ? ref.point === 'start'
              ? entity.start
              : entity.end
            : entity.center;
        return { type: 'fixed-point', id: c.id, point: ref, position: structuredClone(position) };
      }),
    })),
  });
}
export function parseWorkspaceSnapshotV8(value: unknown): WorkspaceSnapshotV8 {
  const snapshot = objectAt(value, '$');
  if (snapshot.workspaceVersion !== 8)
    fail('unsupported-version', 'Expected workspace snapshot v8.', '$.workspaceVersion');
  let document: CadDocumentV5;
  try {
    document = validateCadDocumentV5(snapshot.document);
  } catch (error: unknown) {
    throw normalizedValidationError(error, '$.document');
  }
  // Validate v8 point selections through the legacy metadata parser using its
  // equivalent arc controls, then restore the v8 point-role spelling.
  const rawEditors = objectAt(snapshot.sketchEditors, '$.sketchEditors');
  const arcSelections = new Map<string, Map<number, 'start' | 'end'>>();
  const sketchEditors = Object.fromEntries(
    Object.entries(rawEditors).map(([id, value]) => {
      const editor = objectAt(value, `$.sketchEditors.${id}`);
      const selections = new Map<number, 'start' | 'end'>();
      arcSelections.set(id, selections);
      const selection = arrayAt(editor.selection, `$.sketchEditors.${id}.selection`).map(
        (item, index) => {
          const ref = objectAt(item, `$.sketchEditors.${id}.selection[${index}]`);
          const entity = document.sketches
            .find((s) => s.id === id)
            ?.entities.find((e) => e.id === ref.entityId);
          if (entity?.type === 'arc' && (ref.target === 'start' || ref.target === 'end')) {
            selections.set(index, ref.target);
            return { ...ref, target: `arc-${ref.target}` };
          }
          return ref;
        }
      );
      return [id, { ...editor, selection }];
    })
  );
  const shared = parseWorkspaceSnapshotV7({
    ...snapshot,
    workspaceVersion: 7,
    sketchEditors,
    document: v5MetadataProjection(document),
  });
  for (const [id, editor] of Object.entries(shared.sketchEditors))
    editor.selection = editor.selection.map((ref, index) => ({
      ...ref,
      target: arcSelections.get(id)?.get(index) ?? ref.target,
    }));
  return { ...shared, workspaceVersion: 8, document };
}
export function workspaceNodesFromSnapshotV8(snapshot: WorkspaceSnapshotV8): WorkspaceNodeV2[] {
  return workspaceNodesFromDocumentV5(snapshot.document, snapshot.graph);
}
export function parseWorkspaceSnapshotV8Json(input: string): WorkspaceSnapshotV8 {
  return parseWorkspaceSnapshotV8(jsonValue(input));
}
export function serializeWorkspaceSnapshotV8(value: unknown): string {
  return JSON.stringify(parseWorkspaceSnapshotV8(value));
}

export function migrateWorkspaceSnapshotV7(value: unknown): WorkspaceSnapshotV8 {
  const legacy = parseWorkspaceSnapshotV7(value);
  const document = validateCadDocumentV5({ ...legacy.document, documentVersion: 5 });
  const allConstraints = document.sketches.flatMap((s) => s.constraints);
  const reserved = [
    ...document.features.map((f) => f.id),
    ...document.sketches.flatMap((s) => [s.id, ...s.entities.map((e) => e.id)]),
  ];
  const next = Math.max(
    1,
    ...Object.values(legacy.sketchEditors).map((e) => e.nextConstraintSequence)
  );
  const allocator = new SketchConstraintIdAllocator(allConstraints, next, reserved);
  for (const sketch of document.sketches) {
    const groups = new Map<string, EntityPointReferenceV1[]>();
    for (const e of sketch.entities) {
      if (e.type !== 'line') continue;
      for (const point of ['start', 'end'] as const) {
        const p = e[point];
        const key = JSON.stringify([p.x === 0 ? 0 : p.x, p.y === 0 ? 0 : p.y]);
        const group = groups.get(key) ?? [];
        group.push({ entityId: e.id, point });
        groups.set(key, group);
      }
    }
    for (const group of groups.values())
      for (const second of group.slice(1))
        sketch.constraints.push({
          type: 'coincident',
          id: allocator.allocate(),
          first: group[0],
          second,
        });
  }
  const sketchEditors = structuredClone(legacy.sketchEditors);
  for (const editor of Object.values(sketchEditors))
    editor.nextConstraintSequence = Math.max(editor.nextConstraintSequence, allocator.nextSequence);
  return parseWorkspaceSnapshotV8({ ...legacy, workspaceVersion: 8, document, sketchEditors });
}
export interface WorkspaceLoadResultV8 {
  snapshot?: WorkspaceSnapshotV8;
  error?: WorkspacePersistenceError;
  migratedFromV7?: boolean;
}

export function loadWorkspaceSnapshotV8(storage: WorkspaceStorage): WorkspaceLoadResultV8 {
  let storedV8: string | null;
  try {
    storedV8 = storage.getItem(INCIDENCE_WORKSPACE_STORAGE_KEY);
  } catch (error: unknown) {
    return {
      error: new WorkspacePersistenceError(
        'storage-failed',
        'The workspace-v8 browser data could not be read.',
        '$',
        error
      ),
    };
  }
  if (storedV8 !== null) {
    try {
      return { snapshot: parseWorkspaceSnapshotV8Json(storedV8) };
    } catch (error: unknown) {
      return { error: normalizedValidationError(error, '$') };
    }
  }

  let storedV7: string | null;
  try {
    storedV7 = storage.getItem(RADIAL_WORKSPACE_STORAGE_KEY);
  } catch (error: unknown) {
    return {
      error: new WorkspacePersistenceError(
        'storage-failed',
        'The workspace-v7 browser data could not be read for migration.',
        '$',
        error
      ),
    };
  }
  if (storedV7 === null) {
    const legacy = loadWorkspaceSnapshotV7(storage);
    if (legacy.error !== undefined) return { error: legacy.error };
    if (legacy.snapshot === undefined) return {};
    storedV7 = serializeWorkspaceSnapshotV7(legacy.snapshot);
  }

  let serialized: string;
  try {
    serialized = serializeWorkspaceSnapshotV8(
      migrateWorkspaceSnapshotV7(parseWorkspaceSnapshotV7Json(storedV7))
    );
  } catch (error: unknown) {
    return { error: normalizedValidationError(error, '$') };
  }
  let writeAttempted = false;
  let verified: WorkspaceSnapshotV8;
  try {
    writeAttempted = true;
    storage.setItem(INCIDENCE_WORKSPACE_STORAGE_KEY, serialized);
    const readBack = storage.getItem(INCIDENCE_WORKSPACE_STORAGE_KEY);
    if (readBack === null) throw new Error('The workspace-v8 write could not be read back.');
    verified = parseWorkspaceSnapshotV8Json(readBack);
    if (serializeWorkspaceSnapshotV8(verified) !== serialized)
      throw new Error('Workspace-v8 readback differs from the attempted migration.');
  } catch (error: unknown) {
    if (writeAttempted) {
      try {
        storage.removeItem(INCIDENCE_WORKSPACE_STORAGE_KEY);
      } catch {
        // Preserve the migration failure; source workspace-v7 remains authoritative.
      }
    }
    return {
      error: new WorkspacePersistenceError(
        'storage-failed',
        'The migrated workspace-v8 data could not be saved and verified.',
        '$',
        error
      ),
    };
  }
  try {
    storage.removeItem(RADIAL_WORKSPACE_STORAGE_KEY);
  } catch (error: unknown) {
    return {
      error: new WorkspacePersistenceError(
        'storage-failed',
        'The verified workspace-v8 data was saved, but workspace-v7 cleanup failed.',
        '$',
        error
      ),
    };
  }
  return { snapshot: verified, migratedFromV7: true };
}

export function saveWorkspaceSnapshotV8(
  storage: WorkspaceStorage,
  snapshot: WorkspaceSnapshotV8
): void {
  const serialized = serializeWorkspaceSnapshotV8(snapshot);
  try {
    storage.setItem(INCIDENCE_WORKSPACE_STORAGE_KEY, serialized);
  } catch (error: unknown) {
    throw new WorkspacePersistenceError(
      'storage-failed',
      'The workspace-v8 browser data could not be saved.',
      '$',
      error
    );
  }
}


/**
 * Validation-only v5 shadow of a v6 document.
 * A Tangent declaration gets a distinct fixed-point placeholder with the same ID,
 * solely so the retained v8 graph/editor metadata parser can check selectedConstraintId.
 * This projection is never persisted and is never sent to the solver.
 */
function v6MetadataProjection(document: CadDocumentV6): CadDocumentV5 {
  return validateCadDocumentV5({
    ...document,
    documentVersion: 5,
    sketches: document.sketches.map((sketch) => ({
      ...sketch,
      constraints: sketch.constraints.map((constraint): SketchConstraintV5 => {
        if (constraint.type !== 'tangent') return structuredClone(constraint);
        const lineReference = [constraint.first, constraint.second].find((reference) =>
          sketch.entities.some((entity) => entity.id === reference.entityId && entity.type === 'line')
        );
        const line = sketch.entities.find((entity) => entity.id === lineReference?.entityId);
        if (
          lineReference === undefined ||
          line === undefined ||
          line.type !== 'line' ||
          (lineReference.point !== 'start' && lineReference.point !== 'end')
        ) {
          throw new WorkspacePersistenceError(
            'invalid-snapshot',
            'The v6 Tangent must have one explicit line endpoint.',
            '$.document.sketches'
          );
        }
        return {
          type: 'fixed-point',
          id: constraint.id,
          point: structuredClone(lineReference),
          position: structuredClone(line[lineReference.point]),
        };
      }),
    })),
  });
}

/** Strict, source-only snapshot; v8 metadata and topology checks remain authoritative. */
export function parseWorkspaceSnapshotV9(value: unknown): WorkspaceSnapshotV9 {
  const snapshot = objectAt(value, '$');
  if (snapshot.workspaceVersion !== 9) {
    fail('unsupported-version', 'Expected workspace snapshot v9.', '$.workspaceVersion');
  }
  let document: CadDocumentV6;
  try {
    document = validateCadDocumentV6(snapshot.document);
  } catch (error: unknown) {
    throw normalizedValidationError(error, '$.document');
  }
  const shared = parseWorkspaceSnapshotV8({
    ...snapshot,
    workspaceVersion: 8,
    document: v6MetadataProjection(document),
  });
  return { ...shared, workspaceVersion: 9, document };
}

export function workspaceNodesFromSnapshotV9(snapshot: WorkspaceSnapshotV9): WorkspaceNodeV2[] {
  return workspaceNodesFromDocumentV6(snapshot.document, snapshot.graph);
}

export function parseWorkspaceSnapshotV9Json(input: string): WorkspaceSnapshotV9 {
  return parseWorkspaceSnapshotV9(jsonValue(input));
}

export function serializeWorkspaceSnapshotV9(value: unknown): string {
  return JSON.stringify(parseWorkspaceSnapshotV9(value));
}

/** Document-v5 source and all graph/editor metadata survive without inferred Tangent. */
export function migrateWorkspaceSnapshotV8(value: unknown): WorkspaceSnapshotV9 {
  const legacy = parseWorkspaceSnapshotV8(value);
  const document = validateCadDocumentV6({
    ...legacy.document,
    documentVersion: 6,
  });
  return parseWorkspaceSnapshotV9({ ...legacy, workspaceVersion: 9, document });
}

export interface WorkspaceLoadResultV9 {
  snapshot?: WorkspaceSnapshotV9;
  error?: WorkspacePersistenceError;
  migratedFromV8?: boolean;
}

/** Write-and-verify v9 before removing the v8 authority. */
export function loadWorkspaceSnapshotV9(storage: WorkspaceStorage): WorkspaceLoadResultV9 {
  let storedV9: string | null;
  try {
    storedV9 = storage.getItem(TANGENCY_WORKSPACE_STORAGE_KEY);
  } catch (error: unknown) {
    return {
      error: new WorkspacePersistenceError(
        'storage-failed',
        'The workspace-v9 browser data could not be read.',
        '$',
        error
      ),
    };
  }
  if (storedV9 !== null) {
    try {
      return { snapshot: parseWorkspaceSnapshotV9Json(storedV9) };
    } catch (error: unknown) {
      return { error: normalizedValidationError(error, '$') };
    }
  }

  let legacy: WorkspaceSnapshotV8;
  try {
    const storedV8 = storage.getItem(INCIDENCE_WORKSPACE_STORAGE_KEY);
    if (storedV8 !== null) {
      legacy = parseWorkspaceSnapshotV8Json(storedV8);
    } else {
      const older = loadWorkspaceSnapshotV8(storage);
      if (older.error !== undefined) return { error: older.error };
      if (older.snapshot === undefined) return {};
      legacy = older.snapshot;
    }
  } catch (error: unknown) {
    return { error: normalizedValidationError(error, '$') };
  }

  let serialized: string;
  try {
    serialized = serializeWorkspaceSnapshotV9(migrateWorkspaceSnapshotV8(legacy));
  } catch (error: unknown) {
    return { error: normalizedValidationError(error, '$') };
  }
  let attempted = false;
  let verified: WorkspaceSnapshotV9;
  try {
    attempted = true;
    storage.setItem(TANGENCY_WORKSPACE_STORAGE_KEY, serialized);
    const readback = storage.getItem(TANGENCY_WORKSPACE_STORAGE_KEY);
    if (readback === null) throw new Error('The workspace-v9 write could not be read back.');
    verified = parseWorkspaceSnapshotV9Json(readback);
    if (serializeWorkspaceSnapshotV9(verified) !== serialized) {
      throw new Error('Workspace-v9 readback differs from the attempted migration.');
    }
  } catch (error: unknown) {
    if (attempted) {
      try {
        storage.removeItem(TANGENCY_WORKSPACE_STORAGE_KEY);
      } catch {
        // Preserve the source-v8 authority and report the failed verified write.
      }
    }
    return {
      error: new WorkspacePersistenceError(
        'storage-failed',
        'The migrated workspace-v9 data could not be saved and verified.',
        '$',
        error
      ),
    };
  }

  try {
    storage.removeItem(INCIDENCE_WORKSPACE_STORAGE_KEY);
  } catch (error: unknown) {
    return {
      error: new WorkspacePersistenceError(
        'storage-failed',
        'The verified workspace-v9 data was saved, but workspace-v8 cleanup failed.',
        '$',
        error
      ),
    };
  }
  return { snapshot: verified, migratedFromV8: true };
}

export function saveWorkspaceSnapshotV9(
  storage: WorkspaceStorage,
  snapshot: WorkspaceSnapshotV9
): void {
  const serialized = serializeWorkspaceSnapshotV9(snapshot);
  try {
    storage.setItem(TANGENCY_WORKSPACE_STORAGE_KEY, serialized);
  } catch (error: unknown) {
    throw new WorkspacePersistenceError(
      'storage-failed',
      'The workspace-v9 browser data could not be saved.',
      '$',
      error
    );
  }
}
