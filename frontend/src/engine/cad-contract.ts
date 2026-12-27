export const CONTRACT_ERROR_CODES = [
  'invalid-json',
  'invalid-request',
  'unsupported-protocol-version',
  'unsupported-document-version',
  'invalid-id',
  'duplicate-id',
  'invalid-number',
  'missing-reference',
  'invalid-reference',
  'unsupported-plane',
  'unsupported-entity',
  'unsupported-constraint',
  'unsupported-feature',
  'unsupported-command',
  'serialization-failure',
] as const;

export type ContractErrorCode = (typeof CONTRACT_ERROR_CODES)[number];

export const GEOMETRY_ERROR_CODES_V2 = [
  'feature-not-found',
  'feature-kind-mismatch',
  'unsupported-profile',
  'open-profile',
  'disconnected-profile',
  'self-intersecting-profile',
  'degenerate-profile',
  'topology-invalid',
  'mesh-invalid',
  'feature-evaluation-failed',
] as const;

export type GeometryErrorCodeV2 = (typeof GEOMETRY_ERROR_CODES_V2)[number];
export type EngineErrorCodeV2 = ContractErrorCode | GeometryErrorCodeV2;

export const SOLVER_ERROR_CODES_V3 = [
  'solver-invalid',
  'solver-unsupported-reference',
  'solver-conflicting',
  'solver-degenerate',
  'solver-non-convergent',
] as const;

export type SolverErrorCodeV3 = (typeof SOLVER_ERROR_CODES_V3)[number];
export type EngineErrorCodeV3 = EngineErrorCodeV2 | SolverErrorCodeV3;

export const PROFILE_REGION_ERROR_CODES_V5 = [
  'unsupported-profile-region',
  'multiple-outer-regions',
  'invalid-hole',
  'intersecting-profile',
  'ambiguous-curve-connectivity',
  'curve-tessellation-failed',
] as const;

export type ProfileRegionErrorCodeV5 = (typeof PROFILE_REGION_ERROR_CODES_V5)[number];
export type EngineErrorCodeV5 = EngineErrorCodeV3 | ProfileRegionErrorCodeV5;

export const PRISMATIC_BOOLEAN_ERROR_CODES_V6 = [
  'missing-target-body',
  'invalid-feature-order',
  'unsupported-boolean-profile',
  'unsupported-boolean-extent',
  'boolean-no-connection',
  'boolean-non-manifold',
  'boolean-no-overlap',
  'boolean-empty-result',
  'boolean-split-result',
  'boolean-nested-result',
  'boolean-invalid-source-loops',
  'boolean-resource-limit',
  'boolean-operation-failed',
] as const;

export type PrismaticBooleanErrorCodeV6 =
  (typeof PRISMATIC_BOOLEAN_ERROR_CODES_V6)[number];
export type EngineErrorCodeV6 = EngineErrorCodeV5 | PrismaticBooleanErrorCodeV6;

export interface Point2V1 {
  x: number;
  y: number;
}

export interface LineEntityV1 {
  type: 'line';
  id: string;
  start: Point2V1;
  end: Point2V1;
}

export interface CircleEntityV1 {
  type: 'circle';
  id: string;
  center: Point2V1;
  radius: number;
}

export interface ArcEntityV1 {
  type: 'arc';
  id: string;
  center: Point2V1;
  radius: number;
  startAngle: number;
  endAngle: number;
}

export type SketchEntityV1 = LineEntityV1 | CircleEntityV1 | ArcEntityV1;
export type EntityPointV1 = 'start' | 'end' | 'center';

export interface EntityPointReferenceV1 {
  entityId: string;
  point: EntityPointV1;
}

export interface DistanceConstraintV1 {
  type: 'distance';
  id: string;
  first: EntityPointReferenceV1;
  second: EntityPointReferenceV1;
  value: number;
}

export interface FixedPointConstraintV1 {
  type: 'fixed-point';
  id: string;
  point: EntityPointReferenceV1;
  position: Point2V1;
}

export type SketchConstraintV1 = DistanceConstraintV1 | FixedPointConstraintV1;

export interface SketchV1 {
  id: string;
  name: string;
  plane: 'xy';
  entities: SketchEntityV1[];
  constraints: SketchConstraintV1[];
}

export interface ExtrudeFeatureV1 {
  type: 'extrude';
  id: string;
  name: string;
  sketchId: string;
  distance: number;
}

export type FeatureV1 = ExtrudeFeatureV1;

export interface CadDocumentV1 {
  documentVersion: 1;
  units: 'millimeter';
  sketches: SketchV1[];
  features: FeatureV1[];
}

export type ExtrudeOperationV2 = 'new-body' | 'join' | 'cut';

export interface ExtrudeFeatureV2 {
  type: 'extrude';
  id: string;
  name: string;
  sketchId: string;
  distance: number;
  operation: ExtrudeOperationV2;
  targetBodyId?: string;
}

export type FeatureV2 = ExtrudeFeatureV2;

export interface CadDocumentV2 {
  documentVersion: 2;
  units: 'millimeter';
  sketches: SketchV1[];
  features: FeatureV2[];
}

export interface HorizontalConstraintV3 {
  type: 'horizontal';
  id: string;
  lineId: string;
}

export interface VerticalConstraintV3 {
  type: 'vertical';
  id: string;
  lineId: string;
}

export interface ParallelConstraintV3 {
  type: 'parallel';
  id: string;
  firstLineId: string;
  secondLineId: string;
}

export interface PerpendicularConstraintV3 {
  type: 'perpendicular';
  id: string;
  firstLineId: string;
  secondLineId: string;
}

export interface EqualLengthConstraintV3 {
  type: 'equal-length';
  id: string;
  firstLineId: string;
  secondLineId: string;
}

export interface AngleConstraintV3 {
  type: 'angle';
  id: string;
  firstLineId: string;
  secondLineId: string;
  value: number;
}

export type LineRelationConstraintV3 =
  | HorizontalConstraintV3
  | VerticalConstraintV3
  | ParallelConstraintV3
  | PerpendicularConstraintV3
  | EqualLengthConstraintV3
  | AngleConstraintV3;

export type SketchConstraintV3 = SketchConstraintV1 | LineRelationConstraintV3;

export interface SketchV3 {
  id: string;
  name: string;
  plane: 'xy';
  entities: SketchEntityV1[];
  constraints: SketchConstraintV3[];
}

export interface CadDocumentV3 {
  documentVersion: 3;
  units: 'millimeter';
  sketches: SketchV3[];
  features: FeatureV2[];
}

export type RadialDimensionModeV4 = 'radius' | 'diameter';

export interface RadialDimensionConstraintV4 {
  type: 'radial-dimension';
  id: string;
  curveId: string;
  mode: RadialDimensionModeV4;
  value: number;
}

export interface EqualRadiusConstraintV4 {
  type: 'equal-radius';
  id: string;
  firstCurveId: string;
  secondCurveId: string;
}

export interface ConcentricConstraintV4 {
  type: 'concentric';
  id: string;
  firstCurveId: string;
  secondCurveId: string;
}

export type RadialConstraintV4 =
  | RadialDimensionConstraintV4
  | EqualRadiusConstraintV4
  | ConcentricConstraintV4;

export type SketchConstraintV4 = SketchConstraintV3 | RadialConstraintV4;

export interface SketchV4 {
  id: string;
  name: string;
  plane: 'xy';
  entities: SketchEntityV1[];
  constraints: SketchConstraintV4[];
}

export interface CadDocumentV4 {
  documentVersion: 4;
  units: 'millimeter';
  sketches: SketchV4[];
  features: FeatureV2[];
}

export interface IndexedMeshDiagnosticsV1 {
  vertexCount: number;
  triangleCount: number;
  boundaryEdgeCount: number;
  manifold: boolean;
}

export interface IndexedMeshV1 {
  units: 'millimeter';
  sourceFeatureId: string;
  positions: number[];
  normals: number[];
  indices: number[];
  diagnostics: IndexedMeshDiagnosticsV1;
}

export interface ValidateDocumentCommandV1 {
  type: 'validate-document';
  document: CadDocumentV1;
}

export interface EngineRequestV1 {
  protocolVersion: 1;
  requestId: string;
  command: ValidateDocumentCommandV1;
}

export interface DocumentSummaryV1 {
  sketchCount: number;
  entityCount: number;
  constraintCount: number;
  featureCount: number;
}

export interface DocumentValidResultV1 {
  type: 'document-valid';
  summary: DocumentSummaryV1;
}

export interface ContractErrorV1 {
  code: ContractErrorCode;
  message: string;
  path?: string;
  referenceId?: string;
}

export interface EngineSuccessResponseV1 {
  protocolVersion: 1;
  requestId: string;
  ok: true;
  result: DocumentValidResultV1;
}

export interface EngineErrorResponseV1 {
  protocolVersion: 1;
  requestId: string;
  ok: false;
  error: ContractErrorV1;
}

export type EngineResponseV1 = EngineSuccessResponseV1 | EngineErrorResponseV1;

export interface EvaluateExtrudeCommandV2 {
  type: 'evaluate-extrude';
  document: CadDocumentV1;
  featureId: string;
}

export interface EngineRequestV2 {
  protocolVersion: 2;
  requestId: string;
  command: EvaluateExtrudeCommandV2;
}

export interface BoundingBoxV2 {
  min: [number, number, number];
  max: [number, number, number];
}

export interface SolidDiagnosticsV2 {
  topologyVertexCount: number;
  topologyEdgeCount: number;
  faceCount: number;
  eulerCharacteristic: number;
  closed: boolean;
  manifold: boolean;
  volume: number;
  surfaceArea: number;
  boundingBox: BoundingBoxV2;
}

export interface ExtrudeEvaluatedResultV2 {
  type: 'extrude-evaluated';
  featureId: string;
  mesh: IndexedMeshV1;
  solid: SolidDiagnosticsV2;
}

export interface EngineErrorV2 {
  code: EngineErrorCodeV2;
  message: string;
  path?: string;
  referenceId?: string;
}

export interface EngineSuccessResponseV2 {
  protocolVersion: 2;
  requestId: string;
  ok: true;
  result: ExtrudeEvaluatedResultV2;
}

export interface EngineErrorResponseV2 {
  protocolVersion: 2;
  requestId: string;
  ok: false;
  error: EngineErrorV2;
}

export type EngineResponseV2 = EngineSuccessResponseV2 | EngineErrorResponseV2;

export interface SolveSketchCommandV3 {
  type: 'solve-sketch';
  document: CadDocumentV1;
  sketchId: string;
}

export interface SolveAndEvaluateExtrudeCommandV3 {
  type: 'solve-and-evaluate-extrude';
  document: CadDocumentV1;
  sketchId: string;
  featureId: string;
}

export type EngineCommandV3 = SolveSketchCommandV3 | SolveAndEvaluateExtrudeCommandV3;

export interface EngineRequestV3 {
  protocolVersion: 3;
  requestId: string;
  command: EngineCommandV3;
}

export type SolverClassificationV3 =
  | 'under-constrained'
  | 'fully-constrained'
  | 'redundant-compatible';

export interface SolverConstraintResidualV3 {
  constraintId: string;
  residual: number;
}

export interface SolverDiagnosticsV3 {
  iterations: number;
  pointGroupCount: number;
  activeVariableCount: number;
  equationCount: number;
  numericalRank: number;
  remainingDegreesOfFreedom: number;
  maximumResidual: number;
  perConstraintResiduals: SolverConstraintResidualV3[];
  classification: SolverClassificationV3;
}

export interface SketchSolvedResultV3 {
  type: 'sketch-solved';
  sketchId: string;
  solvedSketch: SketchV1;
  solver: SolverDiagnosticsV3;
}

export interface SketchSolvedAndExtrudeEvaluatedResultV3 {
  type: 'sketch-solved-and-extrude-evaluated';
  sketchId: string;
  featureId: string;
  solvedSketch: SketchV1;
  solver: SolverDiagnosticsV3;
  mesh: IndexedMeshV1;
  solid: SolidDiagnosticsV2;
}

export type EngineResultV3 =
  | SketchSolvedResultV3
  | SketchSolvedAndExtrudeEvaluatedResultV3;

export interface EngineErrorV3 {
  code: EngineErrorCodeV3;
  message: string;
  path?: string;
  referenceId?: string;
}

export interface EngineSuccessResponseV3 {
  protocolVersion: 3;
  requestId: string;
  ok: true;
  result: EngineResultV3;
}

export interface EngineErrorResponseV3 {
  protocolVersion: 3;
  requestId: string;
  ok: false;
  error: EngineErrorV3;
}

export type EngineResponseV3 = EngineSuccessResponseV3 | EngineErrorResponseV3;

export interface EvaluateDocumentCommandV4 {
  type: 'evaluate-document';
  document: CadDocumentV1;
}

export interface EngineRequestV4 {
  protocolVersion: 4;
  requestId: string;
  command: EvaluateDocumentCommandV4;
}

export interface SolvedSketchResultV4 {
  sketchId: string;
  solvedSketch: SketchV1;
  solver?: SolverDiagnosticsV3;
}

export interface BodyResultV4 {
  bodyId: string;
  featureId: string;
  sketchId: string;
  mesh: IndexedMeshV1;
  solid: SolidDiagnosticsV2;
}

export interface DocumentEvaluatedResultV4 {
  type: 'document-evaluated';
  solvedSketches: SolvedSketchResultV4[];
  bodies: BodyResultV4[];
}

export interface EngineSuccessResponseV4 {
  protocolVersion: 4;
  requestId: string;
  ok: true;
  result: DocumentEvaluatedResultV4;
}

export interface EngineErrorResponseV4 {
  protocolVersion: 4;
  requestId: string;
  ok: false;
  error: EngineErrorV3;
}

export type EngineResponseV4 = EngineSuccessResponseV4 | EngineErrorResponseV4;

export interface EvaluateDocumentCommandV5 {
  type: 'evaluate-document';
  document: CadDocumentV1;
}

export interface EngineRequestV5 {
  protocolVersion: 5;
  requestId: string;
  command: EvaluateDocumentCommandV5;
}

export interface ProfileBoundingBoxV5 {
  min: [number, number];
  max: [number, number];
}

export interface ProfileDiagnosticsV5 {
  area: number;
  outerPerimeter: number;
  innerPerimeter: number;
  totalPerimeter: number;
  boundingBox: ProfileBoundingBoxV5;
  loopCount: number;
  holeCount: number;
  analyticEdgeCount: number;
  lineEdgeCount: number;
  arcEdgeCount: number;
  fullCircleCount: number;
}

export interface TessellationDiagnosticsV5 {
  chordalToleranceMm: number;
  maximumAngularStepRadians: number;
  tessellatedVertexCount: number;
  triangleCount: number;
}

export interface RegionSolidDiagnosticsV5 {
  volume: number;
  surfaceArea: number;
  boundingBox: BoundingBoxV2;
  capFaceCount: number;
  sideFaceCount: number;
  faceCount: number;
  boundaryEulerCharacteristic: number;
  closed: boolean;
  manifold: boolean;
}

export interface SolvedSketchResultV5 {
  sketchId: string;
  solvedSketch: SketchV1;
  solver?: SolverDiagnosticsV3;
}

export interface BodyResultV5 {
  bodyId: string;
  featureId: string;
  sketchId: string;
  profile: ProfileDiagnosticsV5;
  solid: RegionSolidDiagnosticsV5;
  tessellation: TessellationDiagnosticsV5;
  mesh: IndexedMeshV1;
}

export interface DocumentEvaluatedResultV5 {
  type: 'document-evaluated';
  solvedSketches: SolvedSketchResultV5[];
  bodies: BodyResultV5[];
}

export interface EngineErrorV5 {
  code: EngineErrorCodeV5;
  message: string;
  path?: string;
  referenceId?: string;
}

export interface EngineSuccessResponseV5 {
  protocolVersion: 5;
  requestId: string;
  ok: true;
  result: DocumentEvaluatedResultV5;
}

export interface EngineErrorResponseV5 {
  protocolVersion: 5;
  requestId: string;
  ok: false;
  error: EngineErrorV5;
}

export type EngineResponseV5 = EngineSuccessResponseV5 | EngineErrorResponseV5;

export interface EvaluateDocumentCommandV6 {
  type: 'evaluate-document';
  document: CadDocumentV2;
}

export interface EngineRequestV6 {
  protocolVersion: 6;
  requestId: string;
  command: EvaluateDocumentCommandV6;
}

export interface SolvedSketchResultV6 {
  sketchId: string;
  solvedSketch: SketchV1;
  solver?: SolverDiagnosticsV3;
}

export type FeatureEffectV6 = 'created' | 'modified';

export interface FeatureResultV6 {
  featureId: string;
  operation: ExtrudeOperationV2;
  bodyId: string;
  effect: FeatureEffectV6;
  historyPosition: number;
}

export interface BodyResultV6 {
  bodyId: string;
  seedFeatureId: string;
  lastFeatureId: string;
  appliedFeatureIds: string[];
  sourceSketchIds: string[];
  profile: ProfileDiagnosticsV5;
  solid: RegionSolidDiagnosticsV5;
  tessellation: TessellationDiagnosticsV5;
  mesh: IndexedMeshV1;
}

export interface DocumentEvaluatedResultV6 {
  type: 'document-evaluated';
  solvedSketches: SolvedSketchResultV6[];
  featureResults: FeatureResultV6[];
  bodies: BodyResultV6[];
}

export interface EngineErrorV6 {
  code: EngineErrorCodeV6;
  message: string;
  path?: string;
  referenceId?: string;
}

export interface EngineSuccessResponseV6 {
  protocolVersion: 6;
  requestId: string;
  ok: true;
  result: DocumentEvaluatedResultV6;
}

export interface EngineErrorResponseV6 {
  protocolVersion: 6;
  requestId: string;
  ok: false;
  error: EngineErrorV6;
}

export type EngineResponseV6 = EngineSuccessResponseV6 | EngineErrorResponseV6;

export type EngineErrorCodeV7 = EngineErrorCodeV6;
export type EngineErrorV7 = EngineErrorV6;

export interface EvaluateDocumentCommandV7 {
  type: 'evaluate-document';
  document: CadDocumentV3;
}

export interface EngineRequestV7 {
  protocolVersion: 7;
  requestId: string;
  command: EvaluateDocumentCommandV7;
}

export interface SolvedSketchResultV7 {
  sketchId: string;
  solvedSketch: SketchV3;
  solver?: SolverDiagnosticsV3;
}

export interface DocumentEvaluatedResultV7 {
  type: 'document-evaluated';
  solvedSketches: SolvedSketchResultV7[];
  featureResults: FeatureResultV6[];
  bodies: BodyResultV6[];
}

export interface EngineSuccessResponseV7 {
  protocolVersion: 7;
  requestId: string;
  ok: true;
  result: DocumentEvaluatedResultV7;
}

export interface EngineErrorResponseV7 {
  protocolVersion: 7;
  requestId: string;
  ok: false;
  error: EngineErrorV7;
}

export type EngineResponseV7 = EngineSuccessResponseV7 | EngineErrorResponseV7;

export type EngineErrorCodeV8 = EngineErrorCodeV7;
export type EngineErrorV8 = EngineErrorV7;

export interface EvaluateDocumentCommandV8 {
  type: 'evaluate-document';
  document: CadDocumentV4;
}

export interface EngineRequestV8 {
  protocolVersion: 8;
  requestId: string;
  command: EvaluateDocumentCommandV8;
}

export interface SolverDiagnosticsV8 {
  iterations: number;
  pointGroupCount: number;
  scalarGroupCount: number;
  activeVariableCount: number;
  equationCount: number;
  numericalRank: number;
  remainingDegreesOfFreedom: number;
  maximumResidual: number;
  perConstraintResiduals: SolverConstraintResidualV3[];
  classification: SolverClassificationV3;
}

export interface SolvedSketchResultV8 {
  sketchId: string;
  solvedSketch: SketchV4;
  solver?: SolverDiagnosticsV8;
}

export interface DocumentEvaluatedResultV8 {
  type: 'document-evaluated';
  solvedSketches: SolvedSketchResultV8[];
  featureResults: FeatureResultV6[];
  bodies: BodyResultV6[];
}

export interface EngineSuccessResponseV8 {
  protocolVersion: 8;
  requestId: string;
  ok: true;
  result: DocumentEvaluatedResultV8;
}

export interface EngineErrorResponseV8 {
  protocolVersion: 8;
  requestId: string;
  ok: false;
  error: EngineErrorV8;
}

export type EngineResponseV8 = EngineSuccessResponseV8 | EngineErrorResponseV8;

export interface CoincidentConstraintV5 {
  type: 'coincident';
  id: string;
  first: EntityPointReferenceV1;
  second: EntityPointReferenceV1;
}
export interface PointOnLineConstraintV5 {
  type: 'point-on-line';
  id: string;
  point: EntityPointReferenceV1;
  lineId: string;
}
export interface PointOnCircleConstraintV5 {
  type: 'point-on-circle';
  id: string;
  point: EntityPointReferenceV1;
  circleId: string;
}
export type IncidenceConstraintV5 =
  | CoincidentConstraintV5
  | PointOnLineConstraintV5
  | PointOnCircleConstraintV5;
export type SketchConstraintV5 = SketchConstraintV4 | IncidenceConstraintV5;
export interface SketchV5 extends Omit<SketchV4, 'constraints'> {
  constraints: SketchConstraintV5[];
}
export interface CadDocumentV5 extends Omit<CadDocumentV4, 'documentVersion' | 'sketches'> {
  documentVersion: 5;
  sketches: SketchV5[];
}
export interface SolvedPointV9 extends EntityPointReferenceV1 {
  position: Point2V1;
}
export type EngineErrorCodeV9 = EngineErrorCodeV8 | 'solver-resource-limit' | 'solver-arc-branch';
export interface EngineErrorV9 extends Omit<EngineErrorV8, 'code'> {
  code: EngineErrorCodeV9;
}

export interface EvaluateDocumentCommandV9 {
  type: 'evaluate-document';
  document: CadDocumentV5;
}

export interface EngineRequestV9 {
  protocolVersion: 9;
  requestId: string;
  command: EvaluateDocumentCommandV9;
}

export interface SolverDiagnosticsV9 {
  pointHandleCount: number;
  topologyConstraintCount: number;
  intrinsicEquationCount: number;
  userEquationCount: number;
  iterations: number;
  pointGroupCount: number;
  scalarGroupCount: number;
  activeVariableCount: number;
  equationCount: number;
  numericalRank: number;
  remainingDegreesOfFreedom: number;
  maximumResidual: number;
  perConstraintResiduals: SolverConstraintResidualV3[];
  classification: SolverClassificationV3;
}

export interface SolvedSketchResultV9 {
  sketchId: string;
  solvedSketch: SketchV5;
  points: SolvedPointV9[];
  solver?: SolverDiagnosticsV9;
}

export interface DocumentEvaluatedResultV9 {
  type: 'document-evaluated';
  solvedSketches: SolvedSketchResultV9[];
  featureResults: FeatureResultV6[];
  bodies: BodyResultV6[];
}

export interface EngineSuccessResponseV9 {
  protocolVersion: 9;
  requestId: string;
  ok: true;
  result: DocumentEvaluatedResultV9;
}

export interface EngineErrorResponseV9 {
  protocolVersion: 9;
  requestId: string;
  ok: false;
  error: EngineErrorV9;
}

export type EngineResponseV9 = EngineSuccessResponseV9 | EngineErrorResponseV9;

export interface TangentConstraintV6 {
  type: 'tangent';
  id: string;
  first: EntityPointReferenceV1;
  second: EntityPointReferenceV1;
}

export type SketchConstraintV6 = SketchConstraintV5 | TangentConstraintV6;

export interface SketchV6 extends Omit<SketchV5, 'constraints'> {
  constraints: SketchConstraintV6[];
}

export interface CadDocumentV6 extends Omit<CadDocumentV5, 'documentVersion' | 'sketches'> {
  documentVersion: 6;
  sketches: SketchV6[];
}

export type EngineErrorCodeV10 = EngineErrorCodeV9;
export type EngineErrorV10 = EngineErrorV9;
export type SolverDiagnosticsV10 = SolverDiagnosticsV9;
export type SolvedPointV10 = SolvedPointV9;

export interface EvaluateDocumentCommandV10 {
  type: 'evaluate-document';
  document: CadDocumentV6;
}

export interface EngineRequestV10 {
  protocolVersion: 10;
  requestId: string;
  command: EvaluateDocumentCommandV10;
}

export interface SolvedSketchResultV10 {
  sketchId: string;
  solvedSketch: SketchV6;
  points: SolvedPointV10[];
  solver?: SolverDiagnosticsV10;
}

export interface DocumentEvaluatedResultV10 {
  type: 'document-evaluated';
  solvedSketches: SolvedSketchResultV10[];
  featureResults: FeatureResultV6[];
  bodies: BodyResultV6[];
}

export interface EngineSuccessResponseV10 {
  protocolVersion: 10;
  requestId: string;
  ok: true;
  result: DocumentEvaluatedResultV10;
}

export interface EngineErrorResponseV10 {
  protocolVersion: 10;
  requestId: string;
  ok: false;
  error: EngineErrorV10;
}

export type EngineResponseV10 = EngineSuccessResponseV10 | EngineErrorResponseV10;

