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
  EngineErrorCodeV9,
  ExtrudeEvaluatedResultV2,
  ExtrudeFeatureV1,
  ExtrudeFeatureV2,
  SketchSolvedAndExtrudeEvaluatedResultV3,
  SolverDiagnosticsV3,
  SolverDiagnosticsV8,
  SolverDiagnosticsV9,
} from '../engine/cad-contract';
import type { CameraState } from '../rendering/camera';
import type { SketchEditorPersistentState } from '../sketch/sketch-types';

export type {
  SketchCameraState,
  SketchEditorPersistentState,
  SketchSelectionReference,
  SketchSelectionTarget,
  SketchTool,
} from '../sketch/sketch-types';

export const LEGACY_WORKSPACE_VERSION = 1 as const;
export const INTERMEDIATE_WORKSPACE_VERSION = 2 as const;
export const WORKSPACE_VERSION = 3 as const;
export const MULTI_BODY_WORKSPACE_VERSION = 4 as const;
export const FEATURE_HISTORY_WORKSPACE_VERSION = 5 as const;
export const LINE_RELATION_WORKSPACE_VERSION = 6 as const;
export const RADIAL_WORKSPACE_VERSION = 7 as const;
export const LEGACY_WORKSPACE_STORAGE_KEY = 'cad-engineer.workspace.v1';
export const INTERMEDIATE_WORKSPACE_STORAGE_KEY = 'cad-engineer.workspace.v2';
export const WORKSPACE_STORAGE_KEY = 'cad-engineer.workspace.v3';
export const MULTI_BODY_WORKSPACE_STORAGE_KEY = 'cad-engineer.workspace.v4';
export const FEATURE_HISTORY_WORKSPACE_STORAGE_KEY = 'cad-engineer.workspace.v5';
export const LINE_RELATION_WORKSPACE_STORAGE_KEY = 'cad-engineer.workspace.v6';
export const RADIAL_WORKSPACE_STORAGE_KEY = 'cad-engineer.workspace.v7';

export type ViewportMode = 'sketch' | 'solid';

export type WorkspaceSketchEditorStateV2 = Omit<
  SketchEditorPersistentState,
  'nextConstraintSequence' | 'selectedConstraintId'
>;
export type WorkspaceSketchEditorStateV3 = SketchEditorPersistentState;

export interface WorkspaceSketchNodeV1 {
  id: string;
  type: 'sketch';
  name: string;
  dependencies: [];
  data: {
    document: CadDocumentV1 | CadDocumentV3 | CadDocumentV4 | CadDocumentV5 | CadDocumentV6;
    sketchId: string;
  };
}
export interface WorkspaceExtrudeNodeV1 {
  id: string;
  type: 'feature';
  name: string;
  dependencies: [string];
  data: ExtrudeFeatureV1;
}

export type WorkspaceNodeV1 = WorkspaceSketchNodeV1 | WorkspaceExtrudeNodeV1;

export interface WorkspaceExtrudeNodeV2 {
  id: string;
  type: 'feature';
  name: string;
  dependencies: [string] | [string, string];
  data: ExtrudeFeatureV2;
}

export type WorkspaceNodeV2 = WorkspaceSketchNodeV1 | WorkspaceExtrudeNodeV2;

export interface WorkspaceGraphNodeV5 {
  id: string;
  type: 'sketch' | 'feature';
  name: string;
  dependencies: string[];
}

export type WorkspaceRuntimeErrorCode =
  | EngineErrorCodeV9
  | 'wasm-load-failed'
  | 'engine-api-failed'
  | 'renderer-unavailable'
  | 'renderer-initialization-failed'
  | 'persistence-invalid';

export interface StructuredEngineError {
  code: WorkspaceRuntimeErrorCode;
  message: string;
  path?: string;
  referenceId?: string;
}

export type EngineEvaluationState =
  | { status: 'empty' }
  | { status: 'loading'; requestSequence: number; featureId?: string }
  | {
      status: 'ready';
      requestSequence: number;
      result:
        | ExtrudeEvaluatedResultV2
        | SketchSolvedAndExtrudeEvaluatedResultV3
        | DocumentEvaluatedResultV4
        | DocumentEvaluatedResultV5
        | DocumentEvaluatedResultV6
        | DocumentEvaluatedResultV7
        | DocumentEvaluatedResultV8
        | DocumentEvaluatedResultV9
        | DocumentEvaluatedResultV10;
    }
  | {
      status: 'unsupported';
      requestSequence: number;
      error: StructuredEngineError;
    }
  | {
      status: 'error';
      requestSequence: number;
      error: StructuredEngineError;
    };

export type SolverEvaluationState =
  | { status: 'empty' }
  | { status: 'loading'; requestSequence: number; sketchId: string }
  | {
      status: 'ready';
      requestSequence: number;
      sketchId: string;
      diagnostics: SolverDiagnosticsV3 | SolverDiagnosticsV8 | SolverDiagnosticsV9;
    }
  | {
      status: 'unsupported' | 'error';
      requestSequence: number;
      error: StructuredEngineError;
    };

export interface WorkspaceSnapshotV1 {
  workspaceVersion: 1;
  nodes: WorkspaceNodeV1[];
  selectedNodeId?: string;
  viewportMode: ViewportMode;
  camera?: CameraState;
}

export interface WorkspaceSnapshotV2 {
  workspaceVersion: 2;
  nodes: WorkspaceNodeV1[];
  selectedNodeId?: string;
  viewportMode: ViewportMode;
  solidCamera?: CameraState;
  sketchEditor: WorkspaceSketchEditorStateV2;
}

export interface WorkspaceSnapshotV3 {
  workspaceVersion: 3;
  nodes: WorkspaceNodeV1[];
  selectedNodeId?: string;
  viewportMode: ViewportMode;
  solidCamera?: CameraState;
  sketchEditor: WorkspaceSketchEditorStateV3;
}

export interface WorkspaceSnapshotV4 {
  workspaceVersion: 4;
  nodes: WorkspaceNodeV1[];
  activeSketchId?: string;
  selectedNodeId?: string;
  selectedBodyId?: string;
  viewportMode: ViewportMode;
  solidCamera?: CameraState;
  sketchEditors: Record<string, WorkspaceSketchEditorStateV3>;
  nextSketchSequence: number;
  nextFeatureSequence: number;
  bodyVisibility: Record<string, boolean>;
}

export interface WorkspaceSnapshotV5 {
  workspaceVersion: 5;
  document: CadDocumentV2;
  graph: WorkspaceGraphNodeV5[];
  activeSketchId?: string;
  selectedNodeId?: string;
  selectedBodyId?: string;
  viewportMode: ViewportMode;
  solidCamera?: CameraState;
  sketchEditors: Record<string, WorkspaceSketchEditorStateV3>;
  nextSketchSequence: number;
  nextFeatureSequence: number;
  bodyVisibility: Record<string, boolean>;
}

export interface WorkspaceSnapshotV6 {
  workspaceVersion: 6;
  document: CadDocumentV3;
  graph: WorkspaceGraphNodeV5[];
  activeSketchId?: string;
  selectedNodeId?: string;
  selectedBodyId?: string;
  viewportMode: ViewportMode;
  solidCamera?: CameraState;
  sketchEditors: Record<string, WorkspaceSketchEditorStateV3>;
  nextSketchSequence: number;
  nextFeatureSequence: number;
  bodyVisibility: Record<string, boolean>;
}

export interface WorkspaceSnapshotV7 {
  workspaceVersion: 7;
  document: CadDocumentV4;
  graph: WorkspaceGraphNodeV5[];
  activeSketchId?: string;
  selectedNodeId?: string;
  selectedBodyId?: string;
  viewportMode: ViewportMode;
  solidCamera?: CameraState;
  sketchEditors: Record<string, WorkspaceSketchEditorStateV3>;
  nextSketchSequence: number;
  nextFeatureSequence: number;
  bodyVisibility: Record<string, boolean>;
}

export interface WorkspaceState {
  nodes: WorkspaceNodeV2[];
  selectedNodeId?: string;
  viewportMode: ViewportMode;
  /** Runtime name retained for the existing solid viewport boundary. */
  camera?: CameraState;
  sketchEditor: WorkspaceSketchEditorStateV3;
  activeSketchId?: string;
  selectedBodyId?: string;
  sketchEditors: Record<string, WorkspaceSketchEditorStateV3>;
  nextSketchSequence: number;
  nextFeatureSequence: number;
  bodyVisibility: Record<string, boolean>;
  evaluation: EngineEvaluationState;
  solver: SolverEvaluationState;
  persistenceError?: StructuredEngineError;
}

export const INCIDENCE_WORKSPACE_VERSION = 8 as const;
export const INCIDENCE_WORKSPACE_STORAGE_KEY = 'cad-engineer.workspace.v8';
export interface WorkspaceSnapshotV8 extends Omit<WorkspaceSnapshotV7,'workspaceVersion' | 'document'> {
  workspaceVersion: 8;
  document: CadDocumentV5;
}

export const TANGENCY_WORKSPACE_VERSION = 9 as const;
export const TANGENCY_WORKSPACE_STORAGE_KEY = 'cad-engineer.workspace.v9';

export interface WorkspaceSnapshotV9
  extends Omit<WorkspaceSnapshotV8, 'workspaceVersion' | 'document'> {
  workspaceVersion: 9;
  document: CadDocumentV6;
}
