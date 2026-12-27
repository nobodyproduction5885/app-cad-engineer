import type { Point2V1, SketchConstraintV6, SketchEntityV1 } from '../engine/cad-contract';

export type SketchTool = 'select' | 'line' | 'rectangle' | 'circle' | 'arc';

export interface SketchCameraState {
  center: Point2V1;
  pixelsPerMillimeter: number;
}

export interface SketchViewportSize {
  width: number;
  height: number;
}

export type SketchSelectionTarget =
  | 'entity'
  | 'start'
  | 'end'
  | 'center'
  | 'radius'
  | 'arc-start'
  | 'arc-end';

export interface SketchSelectionReference {
  entityId: string;
  target: SketchSelectionTarget;
}

export interface SketchEditorPersistentState {
  camera: SketchCameraState;
  activeTool: SketchTool;
  gridEnabled: boolean;
  snapEnabled: boolean;
  constructionVisible: boolean;
  selection: SketchSelectionReference[];
  nextEntitySequence: number;
  nextConstraintSequence: number;
  selectedConstraintId?: string;
  loadedSketchId?: string;
}

export interface SketchSourceIdentity {
  id: string;
  name: string;
}

export interface SketchSnapPreview {
  category: 'closure' | 'endpoint' | 'center' | 'grid';
  point: Point2V1;
  entityId?: string;
  pointRole?: SketchSelectionTarget;
  distancePixels: number;
}

export type SketchProfileDiagnosticCode =
  | 'empty'
  | 'supported-closed-line-loop'
  | 'supported-profile-region'
  | 'open-profile'
  | 'disconnected-profile'
  | 'branched-profile'
  | 'repeated-vertex'
  | 'duplicate-segment'
  | 'overlapping-segments'
  | 'self-intersecting-profile'
  | 'degenerate-profile'
  | 'unsupported-entity'
  | 'unsupported-constraint'
  | 'multiple-outer-regions'
  | 'invalid-hole'
  | 'intersecting-profile';

export interface SketchProfileDiagnostic {
  code: SketchProfileDiagnosticCode;
  message: string;
  engineCode?:
    | 'open-profile'
    | 'disconnected-profile'
    | 'self-intersecting-profile'
    | 'degenerate-profile'
    | 'unsupported-profile'
    | 'unsupported-profile-region'
    | 'multiple-outer-regions'
    | 'invalid-hole'
    | 'intersecting-profile'
    | 'ambiguous-curve-connectivity';
  entityId?: string;
  pointRole?: SketchSelectionTarget;
  referenceId?: string;
  point?: Point2V1;
}

export interface SketchGestureState {
  type: 'author' | 'drag' | 'pan';
  points: Point2V1[];
  label: string;
}

export interface SketchEditorSnapshot {
  entities: SketchEntityV1[];
  constraints: SketchConstraintV6[];
  sourceIdentity?: SketchSourceIdentity;
  camera: SketchCameraState;
  viewport: SketchViewportSize;
  activeTool: SketchTool;
  gridEnabled: boolean;
  snapEnabled: boolean;
  constructionVisible: boolean;
  selection: SketchSelectionReference[];
  hover?: SketchSelectionReference;
  pointerWorld?: Point2V1;
  snapPreview?: SketchSnapPreview;
  gesture?: SketchGestureState;
  lastAction?: string;
  profileDiagnostic: SketchProfileDiagnostic;
  nextEntitySequence: number;
  nextConstraintSequence: number;
  selectedConstraintId?: string;
  sourceRevision: number;
  canUndo: boolean;
  canRedo: boolean;
  disposed: boolean;
}

export interface SketchEditorSourceExport {
  sourceIdentity?: SketchSourceIdentity;
  entities: SketchEntityV1[];
  constraints: SketchConstraintV6[];
  editor: SketchEditorPersistentState;
}
