import {
  CONTRACT_ERROR_CODES,
  GEOMETRY_ERROR_CODES_V2,
  SOLVER_ERROR_CODES_V3,
  PROFILE_REGION_ERROR_CODES_V5,
  PRISMATIC_BOOLEAN_ERROR_CODES_V6,
  type ArcEntityV1,
  type BoundingBoxV2,
  type CadDocumentV1,
  type CadDocumentV2,
  type CadDocumentV3,
  type CadDocumentV4,
  type CadDocumentV5,
  type CadDocumentV6,
  type SketchV5,
  type SketchV6,
  type SketchConstraintV5,
  type SketchConstraintV6,
  type EngineRequestV9,
  type EngineRequestV10,
  type EngineResponseV9,
  type EngineResponseV10,
  type EngineErrorCodeV9,
  type EngineErrorV9,
  type SolverDiagnosticsV9,
  type DocumentEvaluatedResultV9,
  type DocumentEvaluatedResultV10,
  type CircleEntityV1,
  type ContractErrorCode,
  type ContractErrorV1,
  type DistanceConstraintV1,
  type DocumentEvaluatedResultV7,
  type DocumentEvaluatedResultV8,
  type EngineRequestV1,
  type EngineRequestV2,
  type EngineResponseV1,
  type EngineResponseV2,
  type EngineErrorCodeV2,
  type EngineErrorCodeV3,
  type EngineErrorV2,
  type EngineErrorV3,
  type EngineRequestV3,
  type EngineResponseV3,
  type EngineRequestV4,
  type EngineResponseV4,
  type EngineErrorCodeV5,
  type EngineErrorCodeV6,
  type EngineErrorV5,
  type EngineErrorV6,
  type EngineRequestV5,
  type EngineResponseV5,
  type EngineRequestV6,
  type EngineResponseV6,
  type EngineRequestV7,
  type EngineRequestV8,
  type EngineResponseV7,
  type EngineResponseV8,
  type ProfileDiagnosticsV5,
  type RegionSolidDiagnosticsV5,
  type TessellationDiagnosticsV5,
  type EntityPointReferenceV1,
  type EntityPointV1,
  type ExtrudeFeatureV1,
  type ExtrudeFeatureV2,
  type ExtrudeOperationV2,
  type FixedPointConstraintV1,
  type IndexedMeshV1,
  type LineEntityV1,
  type Point2V1,
  type SketchConstraintV1,
  type SketchConstraintV3,
  type SketchConstraintV4,
  type SketchEntityV1,
  type SketchV1,
  type SketchV3,
  type SketchV4,
  type SolverDiagnosticsV3,
  type SolverDiagnosticsV8,
  type SolidDiagnosticsV2,
} from './cad-contract';
import { compareProtocolIds } from './protocol-id-order';

type UnknownObject = Record<string, unknown>;

export class CadContractError extends Error {
  readonly code: EngineErrorCodeV9;
  readonly path?: string;
  readonly referenceId?: string;

  constructor(code: EngineErrorCodeV9, message: string, path?: string, referenceId?: string) {
    super(message);
    this.name = 'CadContractError';
    this.code = code;
    this.path = path;
    this.referenceId = referenceId;
  }

  toContractError(): EngineErrorV9 {
    return {
      code: this.code,
      message: this.message,
      ...(this.path === undefined ? {} : { path: this.path }),
      ...(this.referenceId === undefined ? {} : { referenceId: this.referenceId }),
    };
  }
}

function fail(
  code: EngineErrorCodeV9,
  message: string,
  path?: string,
  referenceId?: string,
): never {
  throw new CadContractError(code, message, path, referenceId);
}

function objectAt(value: unknown, path: string): UnknownObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return fail('invalid-request', 'Expected an object.', path);
  }
  return value as UnknownObject;
}

function arrayAt(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) {
    return fail('invalid-request', 'Expected an array.', path);
  }
  return value;
}

function strictKeys(value: UnknownObject, allowed: readonly string[], path: string): void {
  const allowedKeys = new Set(allowed);
  const unknownKey = Object.keys(value).find((key) => !allowedKeys.has(key));
  if (unknownKey !== undefined) {
    fail('invalid-request', `Unknown field '${unknownKey}'.`, `${path}.${unknownKey}`);
  }
}

function stringAt(value: unknown, path: string): string {
  if (typeof value !== 'string') {
    return fail('invalid-request', 'Expected a string.', path);
  }
  return value;
}

function idAt(value: unknown, path: string): string {
  const id = stringAt(value, path);
  if (id.length === 0 || id.trim() !== id) {
    return fail(
      'invalid-id',
      'IDs must be non-empty strings without leading or trailing whitespace.',
      path,
    );
  }
  return id;
}

function finiteNumberAt(value: unknown, path: string, description: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fail('invalid-number', `${description} must be finite.`, path);
  }
  return value;
}

function nonNegativeIntegerAt(value: unknown, path: string): number {
  const number = finiteNumberAt(value, path, 'Count');
  if (!Number.isInteger(number) || number < 0) {
    return fail('invalid-number', 'Count must be a non-negative integer.', path);
  }
  return number;
}

function integerAt(value: unknown, path: string): number {
  const number = finiteNumberAt(value, path, 'Integer');
  if (!Number.isInteger(number)) {
    return fail('invalid-number', 'Expected an integer.', path);
  }
  return number;
}

function booleanAt(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') {
    return fail('invalid-request', 'Expected a boolean.', path);
  }
  return value;
}

function pointAt(value: unknown, path: string): Point2V1 {
  const point = objectAt(value, path);
  strictKeys(point, ['x', 'y'], path);
  return {
    x: finiteNumberAt(point.x, `${path}.x`, 'Point coordinate'),
    y: finiteNumberAt(point.y, `${path}.y`, 'Point coordinate'),
  };
}

function registerId(ids: Set<string>, id: string, path: string): void {
  if (ids.has(id)) {
    fail(
      'duplicate-id',
      `ID '${id}' is duplicated; IDs must be unique document-wide.`,
      path,
      id,
    );
  }
  ids.add(id);
}

function entityAt(
  value: unknown,
  path: string,
  ids: Set<string>,
  sketchId: string,
  entityOwners: Map<string, { sketchId: string; type: SketchEntityV1['type'] }>,
): SketchEntityV1 {
  const entity = objectAt(value, path);
  const type = stringAt(entity.type, `${path}.type`);
  const id = idAt(entity.id, `${path}.id`);
  registerId(ids, id, `${path}.id`);

  if (type === 'line') {
    strictKeys(entity, ['type', 'id', 'start', 'end'], path);
    const line: LineEntityV1 = {
      type,
      id,
      start: pointAt(entity.start, `${path}.start`),
      end: pointAt(entity.end, `${path}.end`),
    };
    if (line.start.x === line.end.x && line.start.y === line.end.y) {
      fail('invalid-number', `Line '${id}' has coincident endpoints.`, `${path}.end`);
    }
    entityOwners.set(id, { sketchId, type });
    return line;
  }

  if (type === 'circle') {
    strictKeys(entity, ['type', 'id', 'center', 'radius'], path);
    const radius = finiteNumberAt(entity.radius, `${path}.radius`, 'Circle radius');
    if (radius <= 0) {
      fail('invalid-number', 'Circle radius must be greater than zero.', `${path}.radius`);
    }
    const circle: CircleEntityV1 = {
      type,
      id,
      center: pointAt(entity.center, `${path}.center`),
      radius,
    };
    entityOwners.set(id, { sketchId, type });
    return circle;
  }

  if (type === 'arc') {
    strictKeys(entity, ['type', 'id', 'center', 'radius', 'startAngle', 'endAngle'], path);
    const radius = finiteNumberAt(entity.radius, `${path}.radius`, 'Arc radius');
    const startAngle = finiteNumberAt(entity.startAngle, `${path}.startAngle`, 'Arc angle');
    const endAngle = finiteNumberAt(entity.endAngle, `${path}.endAngle`, 'Arc angle');
    if (radius <= 0) {
      fail('invalid-number', 'Arc radius must be greater than zero.', `${path}.radius`);
    }
    if (startAngle === endAngle) {
      fail('invalid-number', 'Arc span must not be zero.', `${path}.endAngle`);
    }
    const arc: ArcEntityV1 = {
      type,
      id,
      center: pointAt(entity.center, `${path}.center`),
      radius,
      startAngle,
      endAngle,
    };
    entityOwners.set(id, { sketchId, type });
    return arc;
  }

  return fail('unsupported-entity', `Entity type '${type}' is unsupported.`, `${path}.type`);
}

function entityPointAt(value: unknown, path: string): EntityPointReferenceV1 {
  const reference = objectAt(value, path);
  strictKeys(reference, ['entityId', 'point'], path);
  const entityId = idAt(reference.entityId, `${path}.entityId`);
  const point = stringAt(reference.point, `${path}.point`);
  if (point !== 'start' && point !== 'end' && point !== 'center') {
    return fail('invalid-reference', `Entity point '${point}' is unsupported.`, `${path}.point`);
  }
  return { entityId, point };
}

function constraintAt(value: unknown, path: string, ids: Set<string>): SketchConstraintV1 {
  const constraint = objectAt(value, path);
  const type = stringAt(constraint.type, `${path}.type`);
  const id = idAt(constraint.id, `${path}.id`);
  registerId(ids, id, `${path}.id`);

  if (type === 'distance') {
    strictKeys(constraint, ['type', 'id', 'first', 'second', 'value'], path);
    const distanceValue = finiteNumberAt(
      constraint.value,
      `${path}.value`,
      'Distance constraint value',
    );
    if (distanceValue < 0) {
      fail('invalid-number', 'Distance must be non-negative.', `${path}.value`);
    }
    const distance: DistanceConstraintV1 = {
      type,
      id,
      first: entityPointAt(constraint.first, `${path}.first`),
      second: entityPointAt(constraint.second, `${path}.second`),
      value: distanceValue,
    };
    return distance;
  }

  if (type === 'fixed-point') {
    strictKeys(constraint, ['type', 'id', 'point', 'position'], path);
    const fixed: FixedPointConstraintV1 = {
      type,
      id,
      point: entityPointAt(constraint.point, `${path}.point`),
      position: pointAt(constraint.position, `${path}.position`),
    };
    return fixed;
  }

  return fail(
    'unsupported-constraint',
    `Constraint type '${type}' is unsupported.`,
    `${path}.type`,
  );
}

function sketchAt(
  value: unknown,
  path: string,
  ids: Set<string>,
  entityOwners: Map<string, { sketchId: string; type: SketchEntityV1['type'] }>,
): SketchV1 {
  const sketch = objectAt(value, path);
  strictKeys(sketch, ['id', 'name', 'plane', 'entities', 'constraints'], path);
  const id = idAt(sketch.id, `${path}.id`);
  registerId(ids, id, `${path}.id`);
  const plane = stringAt(sketch.plane, `${path}.plane`);
  if (plane !== 'xy') {
    return fail(
      'unsupported-plane',
      `Sketch plane '${plane}' is unsupported; v1 supports only 'xy'.`,
      `${path}.plane`,
    );
  }

  return {
    id,
    name: stringAt(sketch.name, `${path}.name`),
    plane,
    entities: arrayAt(sketch.entities, `${path}.entities`).map((entity, index) =>
      entityAt(entity, `${path}.entities[${index}]`, ids, id, entityOwners),
    ),
    constraints: arrayAt(sketch.constraints, `${path}.constraints`).map((constraint, index) =>
      constraintAt(constraint, `${path}.constraints[${index}]`, ids),
    ),
  };
}

function featureAt(
  value: unknown,
  path: string,
  ids: Set<string>,
  sketchIds: Set<string>,
): ExtrudeFeatureV1 {
  const feature = objectAt(value, path);
  const type = stringAt(feature.type, `${path}.type`);
  if (type !== 'extrude') {
    return fail('unsupported-feature', `Feature type '${type}' is unsupported.`, `${path}.type`);
  }
  strictKeys(feature, ['type', 'id', 'name', 'sketchId', 'distance'], path);
  const id = idAt(feature.id, `${path}.id`);
  registerId(ids, id, `${path}.id`);
  const sketchId = idAt(feature.sketchId, `${path}.sketchId`);
  if (!sketchIds.has(sketchId)) {
    fail(
      'missing-reference',
      `Feature '${id}' references missing sketch '${sketchId}'.`,
      `${path}.sketchId`,
      sketchId,
    );
  }
  const distance = finiteNumberAt(feature.distance, `${path}.distance`, 'Extrude distance');
  if (distance <= 0) {
    fail('invalid-number', 'Extrude distance must be greater than zero.', `${path}.distance`);
  }
  return {
    type,
    id,
    name: stringAt(feature.name, `${path}.name`),
    sketchId,
    distance,
  };
}

function validatePointReference(
  reference: EntityPointReferenceV1,
  path: string,
  containingSketchId: string,
  sketchEntityKinds: Map<string, SketchEntityV1['type']>,
  entityOwners: Map<string, { sketchId: string; type: SketchEntityV1['type'] }>,
): void {
  const kind = sketchEntityKinds.get(reference.entityId);
  if (kind === undefined) {
    const owner = entityOwners.get(reference.entityId);
    if (owner !== undefined) {
      fail(
        'invalid-reference',
        `Entity '${reference.entityId}' belongs to sketch '${owner.sketchId}'; v1 constraints in sketch '${containingSketchId}' may reference only entities in that same sketch.`,
        `${path}.entityId`,
        reference.entityId,
      );
    }
    fail(
      'missing-reference',
      `Point reference targets missing entity '${reference.entityId}'.`,
      `${path}.entityId`,
      reference.entityId,
    );
  }
  const allowed: Readonly<Record<SketchEntityV1['type'], readonly EntityPointV1[]>> = {
    line: ['start', 'end'],
    circle: ['center'],
    arc: ['start', 'end', 'center'],
  };
  if (!allowed[kind].includes(reference.point)) {
    fail(
      'invalid-reference',
      `Point '${reference.point}' is not valid for ${kind} entity '${reference.entityId}'.`,
      `${path}.point`,
      reference.entityId,
    );
  }
}

function validateCadDocumentAt(value: unknown, path: string): CadDocumentV1 {
  const document = objectAt(value, path);
  strictKeys(document, ['documentVersion', 'units', 'sketches', 'features'], path);
  if (document.documentVersion !== 1) {
    fail(
      'unsupported-document-version',
      `Document version '${String(document.documentVersion)}' is unsupported; supported version is 1.`,
      `${path}.documentVersion`,
    );
  }
  if (document.units !== 'millimeter') {
    fail('invalid-request', "V1 units must be 'millimeter'.", `${path}.units`);
  }

  const ids = new Set<string>();
  const entityOwners = new Map<
    string,
    { sketchId: string; type: SketchEntityV1['type'] }
  >();
  const sketches = arrayAt(document.sketches, `${path}.sketches`).map((sketch, index) =>
    sketchAt(sketch, `${path}.sketches[${index}]`, ids, entityOwners),
  );
  const sketchIds = new Set(sketches.map((sketch) => sketch.id));

  for (let sketchIndex = 0; sketchIndex < sketches.length; sketchIndex += 1) {
    const sketch = sketches[sketchIndex];
    const sketchEntityKinds = new Map(
      sketch.entities.map((entity) => [entity.id, entity.type] as const),
    );
    for (let constraintIndex = 0; constraintIndex < sketch.constraints.length; constraintIndex += 1) {
      const constraint = sketch.constraints[constraintIndex];
      const constraintPath = `${path}.sketches[${sketchIndex}].constraints[${constraintIndex}]`;
      if (constraint.type === 'distance') {
        validatePointReference(
          constraint.first,
          `${constraintPath}.first`,
          sketch.id,
          sketchEntityKinds,
          entityOwners,
        );
        validatePointReference(
          constraint.second,
          `${constraintPath}.second`,
          sketch.id,
          sketchEntityKinds,
          entityOwners,
        );
      } else {
        validatePointReference(
          constraint.point,
          `${constraintPath}.point`,
          sketch.id,
          sketchEntityKinds,
          entityOwners,
        );
      }
    }
  }

  const features = arrayAt(document.features, `${path}.features`).map((feature, index) =>
    featureAt(feature, `${path}.features[${index}]`, ids, sketchIds),
  );
  return {
    documentVersion: 1,
    units: 'millimeter',
    sketches,
    features,
  };
}

export function validateCadDocument(value: unknown): CadDocumentV1 {
  return validateCadDocumentAt(value, '$');
}

function featureV2At(
  value: unknown,
  path: string,
  ids: Set<string>,
  sketchIds: Set<string>,
): ExtrudeFeatureV2 {
  const feature = objectAt(value, path);
  const type = stringAt(feature.type, `${path}.type`);
  if (type !== 'extrude') {
    return fail('unsupported-feature', `Feature type '${type}' is unsupported.`, `${path}.type`);
  }
  strictKeys(
    feature,
    ['type', 'id', 'name', 'sketchId', 'distance', 'operation', 'targetBodyId'],
    path,
  );
  const id = idAt(feature.id, `${path}.id`);
  registerId(ids, id, `${path}.id`);
  const sketchId = idAt(feature.sketchId, `${path}.sketchId`);
  if (!sketchIds.has(sketchId)) {
    fail(
      'missing-reference',
      `Feature '${id}' references missing sketch '${sketchId}'.`,
      `${path}.sketchId`,
      sketchId,
    );
  }
  const distance = finiteNumberAt(feature.distance, `${path}.distance`, 'Extrude distance');
  if (distance <= 0) {
    fail('invalid-number', 'Extrude distance must be greater than zero.', `${path}.distance`, id);
  }
  const operationValue = stringAt(feature.operation, `${path}.operation`);
  if (!['new-body', 'join', 'cut'].includes(operationValue)) {
    fail(
      'invalid-request',
      `Extrude operation '${operationValue}' is unsupported.`,
      `${path}.operation`,
      id,
    );
  }
  const operation = operationValue as ExtrudeOperationV2;
  const targetBodyId = feature.targetBodyId === undefined
    ? undefined
    : idAt(feature.targetBodyId, `${path}.targetBodyId`);
  if (operation === 'new-body' && targetBodyId !== undefined) {
    fail(
      'invalid-reference',
      'A new-body extrusion forbids targetBodyId.',
      `${path}.targetBodyId`,
      id,
    );
  }
  if (operation !== 'new-body' && targetBodyId === undefined) {
    fail(
      'missing-target-body',
      'A join or cut extrusion requires targetBodyId.',
      `${path}.targetBodyId`,
      id,
    );
  }
  return {
    type: 'extrude',
    id,
    name: stringAt(feature.name, `${path}.name`),
    sketchId,
    distance,
    operation,
    ...(targetBodyId === undefined ? {} : { targetBodyId }),
  };
}

function validateCadDocumentV2At(value: unknown, path: string): CadDocumentV2 {
  const document = objectAt(value, path);
  strictKeys(document, ['documentVersion', 'units', 'sketches', 'features'], path);
  if (document.documentVersion !== 2) {
    fail(
      'unsupported-document-version',
      `Document version '${String(document.documentVersion)}' is unsupported; supported version is 2.`,
      `${path}.documentVersion`,
    );
  }
  if (document.units !== 'millimeter') {
    fail('invalid-request', "V2 units must be 'millimeter'.", `${path}.units`);
  }
  const inherited = validateCadDocumentAt(
    {
      documentVersion: 1,
      units: document.units,
      sketches: document.sketches,
      features: [],
    },
    path,
  );
  const ids = new Set<string>();
  for (const sketch of inherited.sketches) {
    ids.add(sketch.id);
    sketch.entities.forEach((entity) => ids.add(entity.id));
    sketch.constraints.forEach((constraint) => ids.add(constraint.id));
  }
  const sketchIds = new Set(inherited.sketches.map((sketch) => sketch.id));
  const features = arrayAt(document.features, `${path}.features`).map((feature, index) =>
    featureV2At(feature, `${path}.features[${index}]`, ids, sketchIds),
  );
  const allSeedBodyIds = new Set(
    features.filter((feature) => feature.operation === 'new-body').map((feature) => feature.id),
  );
  const establishedBodyIds = new Set<string>();
  for (let index = 0; index < features.length; index += 1) {
    const feature = features[index];
    if (feature.operation === 'new-body') {
      establishedBodyIds.add(feature.id);
      continue;
    }
    const targetBodyId = feature.targetBodyId as string;
    if (!establishedBodyIds.has(targetBodyId)) {
      fail(
        allSeedBodyIds.has(targetBodyId) ? 'invalid-feature-order' : 'missing-target-body',
        allSeedBodyIds.has(targetBodyId)
          ? `Feature '${feature.id}' targets future body '${targetBodyId}'.`
          : `Feature '${feature.id}' targets missing body '${targetBodyId}'.`,
        `${path}.features[${index}].targetBodyId`,
        targetBodyId,
      );
    }
  }
  return {
    documentVersion: 2,
    units: 'millimeter',
    sketches: inherited.sketches,
    features,
  };
}

export function validateCadDocumentV2(value: unknown): CadDocumentV2 {
  return validateCadDocumentV2At(value, '$');
}

export function parseCadDocumentV2Json(input: string): CadDocumentV2 {
  let value: unknown;
  try {
    value = JSON.parse(input) as unknown;
  } catch (error: unknown) {
    return fail(
      'invalid-json',
      `Document is not valid JSON: ${error instanceof Error ? error.message : 'Unknown JSON parsing failure.'}`,
      '$',
    );
  }
  return validateCadDocumentV2(value);
}

export function serializeCadDocumentV2(value: unknown): string {
  return JSON.stringify(validateCadDocumentV2(value));
}

function constraintV3At(value: unknown, path: string, ids: Set<string>): SketchConstraintV3 {
  const constraint = objectAt(value, path);
  const type = stringAt(constraint.type, `${path}.type`);
  if (type === 'distance' || type === 'fixed-point') {
    return constraintAt(value, path, ids);
  }
  const id = idAt(constraint.id, `${path}.id`);
  registerId(ids, id, `${path}.id`);
  if (type === 'horizontal' || type === 'vertical') {
    strictKeys(constraint, ['type', 'id', 'lineId'], path);
    return { type, id, lineId: idAt(constraint.lineId, `${path}.lineId`) };
  }
  if (
    type === 'parallel'
    || type === 'perpendicular'
    || type === 'equal-length'
    || type === 'angle'
  ) {
    strictKeys(
      constraint,
      type === 'angle'
        ? ['type', 'id', 'firstLineId', 'secondLineId', 'value']
        : ['type', 'id', 'firstLineId', 'secondLineId'],
      path,
    );
    const firstLineId = idAt(constraint.firstLineId, `${path}.firstLineId`);
    const secondLineId = idAt(constraint.secondLineId, `${path}.secondLineId`);
    if (type === 'angle') {
      const angle = finiteNumberAt(constraint.value, `${path}.value`, 'Directed angle');
      if (angle <= -Math.PI || angle >= Math.PI) {
        fail(
          'invalid-number',
          'Directed angle must be finite radians strictly inside -pi < value < pi.',
          `${path}.value`,
          id,
        );
      }
      return { type, id, firstLineId, secondLineId, value: angle };
    }
    return { type, id, firstLineId, secondLineId };
  }
  return fail(
    'unsupported-constraint',
    `Constraint type '${type}' is unsupported.`,
    `${path}.type`,
  );
}

function sketchV3At(
  value: unknown,
  path: string,
  ids: Set<string>,
  entityOwners: Map<string, { sketchId: string; type: SketchEntityV1['type'] }>,
): SketchV3 {
  const sketch = objectAt(value, path);
  strictKeys(sketch, ['id', 'name', 'plane', 'entities', 'constraints'], path);
  const id = idAt(sketch.id, `${path}.id`);
  registerId(ids, id, `${path}.id`);
  if (sketch.plane !== 'xy') {
    fail(
      'unsupported-plane',
      `Sketch plane '${String(sketch.plane)}' is unsupported; v3 supports only 'xy'.`,
      `${path}.plane`,
    );
  }
  return {
    id,
    name: stringAt(sketch.name, `${path}.name`),
    plane: 'xy',
    entities: arrayAt(sketch.entities, `${path}.entities`).map((entity, index) =>
      entityAt(entity, `${path}.entities[${index}]`, ids, id, entityOwners),
    ),
    constraints: arrayAt(sketch.constraints, `${path}.constraints`).map((constraint, index) =>
      constraintV3At(constraint, `${path}.constraints[${index}]`, ids),
    ),
  };
}

function validateLineReferenceV3(
  lineId: string,
  path: string,
  containingSketchId: string,
  localKinds: Map<string, SketchEntityV1['type']>,
  entityOwners: Map<string, { sketchId: string; type: SketchEntityV1['type'] }>,
): void {
  const kind = localKinds.get(lineId);
  if (kind === undefined) {
    const owner = entityOwners.get(lineId);
    if (owner !== undefined) {
      fail(
        'invalid-reference',
        `Line reference '${lineId}' belongs to sketch '${owner.sketchId}', not sketch '${containingSketchId}'.`,
        path,
        lineId,
      );
    }
    fail(
      'missing-reference',
      `Line reference '${lineId}' does not resolve within sketch '${containingSketchId}'.`,
      path,
      lineId,
    );
  }
  if (kind !== 'line') {
    fail('invalid-reference', `Reference '${lineId}' must identify a line entity.`, path, lineId);
  }
}

function validateCadDocumentV3At(value: unknown, path: string): CadDocumentV3 {
  const document = objectAt(value, path);
  strictKeys(document, ['documentVersion', 'units', 'sketches', 'features'], path);
  if (document.documentVersion !== 3) {
    fail(
      'unsupported-document-version',
      `Document version '${String(document.documentVersion)}' is unsupported; supported version is 3.`,
      `${path}.documentVersion`,
    );
  }
  if (document.units !== 'millimeter') {
    fail('invalid-request', "V3 units must be 'millimeter'.", `${path}.units`);
  }
  const ids = new Set<string>();
  const entityOwners = new Map<string, { sketchId: string; type: SketchEntityV1['type'] }>();
  const sketches = arrayAt(document.sketches, `${path}.sketches`).map((sketch, index) =>
    sketchV3At(sketch, `${path}.sketches[${index}]`, ids, entityOwners),
  );
  for (let sketchIndex = 0; sketchIndex < sketches.length; sketchIndex += 1) {
    const sketch = sketches[sketchIndex];
    const localKinds = new Map(sketch.entities.map((entity) => [entity.id, entity.type] as const));
    for (let constraintIndex = 0; constraintIndex < sketch.constraints.length; constraintIndex += 1) {
      const constraint = sketch.constraints[constraintIndex];
      const constraintPath = `${path}.sketches[${sketchIndex}].constraints[${constraintIndex}]`;
      if (constraint.type === 'distance') {
        validatePointReference(constraint.first, `${constraintPath}.first`, sketch.id, localKinds, entityOwners);
        validatePointReference(constraint.second, `${constraintPath}.second`, sketch.id, localKinds, entityOwners);
      } else if (constraint.type === 'fixed-point') {
        validatePointReference(constraint.point, `${constraintPath}.point`, sketch.id, localKinds, entityOwners);
      } else if (constraint.type === 'horizontal' || constraint.type === 'vertical') {
        validateLineReferenceV3(constraint.lineId, `${constraintPath}.lineId`, sketch.id, localKinds, entityOwners);
      } else {
        validateLineReferenceV3(constraint.firstLineId, `${constraintPath}.firstLineId`, sketch.id, localKinds, entityOwners);
        validateLineReferenceV3(constraint.secondLineId, `${constraintPath}.secondLineId`, sketch.id, localKinds, entityOwners);
      }
    }
  }

  const sketchIds = new Set(sketches.map((sketch) => sketch.id));
  const features = arrayAt(document.features, `${path}.features`).map((feature, index) =>
    featureV2At(feature, `${path}.features[${index}]`, ids, sketchIds),
  );
  const allSeedBodyIds = new Set(
    features.filter((feature) => feature.operation === 'new-body').map((feature) => feature.id),
  );
  const establishedBodyIds = new Set<string>();
  features.forEach((feature, index) => {
    if (feature.operation === 'new-body') {
      establishedBodyIds.add(feature.id);
      return;
    }
    const targetBodyId = feature.targetBodyId as string;
    if (!establishedBodyIds.has(targetBodyId)) {
      fail(
        allSeedBodyIds.has(targetBodyId) ? 'invalid-feature-order' : 'missing-target-body',
        allSeedBodyIds.has(targetBodyId)
          ? `Feature '${feature.id}' targets future body '${targetBodyId}'.`
          : `Feature '${feature.id}' targets missing body '${targetBodyId}'.`,
        `${path}.features[${index}].targetBodyId`,
        targetBodyId,
      );
    }
  });
  return { documentVersion: 3, units: 'millimeter', sketches, features };
}

export function validateCadDocumentV3(value: unknown): CadDocumentV3 {
  return validateCadDocumentV3At(value, '$');
}

export function parseCadDocumentV3Json(input: string): CadDocumentV3 {
  let value: unknown;
  try {
    value = JSON.parse(input) as unknown;
  } catch (error: unknown) {
    return fail(
      'invalid-json',
      `Document is not valid JSON: ${error instanceof Error ? error.message : 'Unknown JSON parsing failure.'}`,
      '$',
    );
  }
  return validateCadDocumentV3(value);
}

export function serializeCadDocumentV3(value: unknown): string {
  return JSON.stringify(validateCadDocumentV3(value));
}

const V3_CONSTRAINT_TYPES = new Set([
  'distance',
  'fixed-point',
  'horizontal',
  'vertical',
  'parallel',
  'perpendicular',
  'equal-length',
  'angle',
]);

function constraintV4At(value: unknown, path: string, ids: Set<string>): SketchConstraintV4 {
  const constraint = objectAt(value, path);
  const type = stringAt(constraint.type, `${path}.type`);
  if (V3_CONSTRAINT_TYPES.has(type)) {
    return constraintV3At(value, path, ids);
  }
  const id = idAt(constraint.id, `${path}.id`);
  registerId(ids, id, `${path}.id`);
  if (type === 'radial-dimension') {
    strictKeys(constraint, ['type', 'id', 'curveId', 'mode', 'value'], path);
    const curveId = idAt(constraint.curveId, `${path}.curveId`);
    const mode = stringAt(constraint.mode, `${path}.mode`);
    if (mode !== 'radius' && mode !== 'diameter') {
      fail('invalid-request', `Radial dimension mode '${mode}' is unsupported.`, `${path}.mode`, id);
    }
    const radialValue = finiteNumberAt(constraint.value, `${path}.value`, 'Radial dimension value');
    if (radialValue <= 0) {
      fail(
        'invalid-number',
        'Radial dimension value must be finite and strictly positive.',
        `${path}.value`,
        id,
      );
    }
    return { type, id, curveId, mode, value: radialValue };
  }
  if (type === 'equal-radius' || type === 'concentric') {
    strictKeys(constraint, ['type', 'id', 'firstCurveId', 'secondCurveId'], path);
    return {
      type,
      id,
      firstCurveId: idAt(constraint.firstCurveId, `${path}.firstCurveId`),
      secondCurveId: idAt(constraint.secondCurveId, `${path}.secondCurveId`),
    };
  }
  return fail(
    'unsupported-constraint',
    `Constraint type '${type}' is unsupported.`,
    `${path}.type`,
  );
}

function sketchV4At(
  value: unknown,
  path: string,
  ids: Set<string>,
  entityOwners: Map<string, { sketchId: string; type: SketchEntityV1['type'] }>,
): SketchV4 {
  const sketch = objectAt(value, path);
  strictKeys(sketch, ['id', 'name', 'plane', 'entities', 'constraints'], path);
  const id = idAt(sketch.id, `${path}.id`);
  registerId(ids, id, `${path}.id`);
  if (sketch.plane !== 'xy') {
    fail(
      'unsupported-plane',
      `Sketch plane '${String(sketch.plane)}' is unsupported; v4 supports only 'xy'.`,
      `${path}.plane`,
    );
  }
  return {
    id,
    name: stringAt(sketch.name, `${path}.name`),
    plane: 'xy',
    entities: arrayAt(sketch.entities, `${path}.entities`).map((entity, index) =>
      entityAt(entity, `${path}.entities[${index}]`, ids, id, entityOwners),
    ),
    constraints: arrayAt(sketch.constraints, `${path}.constraints`).map((constraint, index) =>
      constraintV4At(constraint, `${path}.constraints[${index}]`, ids),
    ),
  };
}

function validateCurveReferenceV4(
  curveId: string,
  path: string,
  containingSketchId: string,
  localKinds: Map<string, SketchEntityV1['type']>,
  entityOwners: Map<string, { sketchId: string; type: SketchEntityV1['type'] }>,
): void {
  const kind = localKinds.get(curveId);
  if (kind === undefined) {
    const owner = entityOwners.get(curveId);
    if (owner !== undefined) {
      fail(
        'invalid-reference',
        `Curve reference '${curveId}' belongs to sketch '${owner.sketchId}', not sketch '${containingSketchId}'.`,
        path,
        curveId,
      );
    }
    fail(
      'missing-reference',
      `Curve reference '${curveId}' does not resolve within sketch '${containingSketchId}'.`,
      path,
      curveId,
    );
  }
  if (kind !== 'circle' && kind !== 'arc') {
    fail('invalid-reference', `Reference '${curveId}' must identify a circle or arc entity.`, path, curveId);
  }
}

function validateCadDocumentV4At(value: unknown, path: string): CadDocumentV4 {
  const document = objectAt(value, path);
  strictKeys(document, ['documentVersion', 'units', 'sketches', 'features'], path);
  if (document.documentVersion !== 4) {
    fail(
      'unsupported-document-version',
      `Document version '${String(document.documentVersion)}' is unsupported; supported version is 4.`,
      `${path}.documentVersion`,
    );
  }
  if (document.units !== 'millimeter') {
    fail('invalid-request', "V4 units must be 'millimeter'.", `${path}.units`);
  }
  const ids = new Set<string>();
  const entityOwners = new Map<string, { sketchId: string; type: SketchEntityV1['type'] }>();
  const sketches = arrayAt(document.sketches, `${path}.sketches`).map((sketch, index) =>
    sketchV4At(sketch, `${path}.sketches[${index}]`, ids, entityOwners),
  );
  sketches.forEach((sketch, sketchIndex) => {
    const localKinds = new Map(sketch.entities.map((entity) => [entity.id, entity.type] as const));
    sketch.constraints.forEach((constraint, constraintIndex) => {
      const constraintPath = `${path}.sketches[${sketchIndex}].constraints[${constraintIndex}]`;
      if (constraint.type === 'distance') {
        validatePointReference(constraint.first, `${constraintPath}.first`, sketch.id, localKinds, entityOwners);
        validatePointReference(constraint.second, `${constraintPath}.second`, sketch.id, localKinds, entityOwners);
      } else if (constraint.type === 'fixed-point') {
        validatePointReference(constraint.point, `${constraintPath}.point`, sketch.id, localKinds, entityOwners);
      } else if (constraint.type === 'horizontal' || constraint.type === 'vertical') {
        validateLineReferenceV3(constraint.lineId, `${constraintPath}.lineId`, sketch.id, localKinds, entityOwners);
      } else if (
        constraint.type === 'parallel'
        || constraint.type === 'perpendicular'
        || constraint.type === 'equal-length'
        || constraint.type === 'angle'
      ) {
        validateLineReferenceV3(constraint.firstLineId, `${constraintPath}.firstLineId`, sketch.id, localKinds, entityOwners);
        validateLineReferenceV3(constraint.secondLineId, `${constraintPath}.secondLineId`, sketch.id, localKinds, entityOwners);
      } else if (constraint.type === 'radial-dimension') {
        validateCurveReferenceV4(constraint.curveId, `${constraintPath}.curveId`, sketch.id, localKinds, entityOwners);
      } else {
        validateCurveReferenceV4(
          constraint.firstCurveId,
          `${constraintPath}.firstCurveId`,
          sketch.id,
          localKinds,
          entityOwners,
        );
        validateCurveReferenceV4(
          constraint.secondCurveId,
          `${constraintPath}.secondCurveId`,
          sketch.id,
          localKinds,
          entityOwners,
        );
        if (constraint.firstCurveId === constraint.secondCurveId) {
          fail(
            'invalid-reference',
            'Binary curve constraints must reference two distinct entities.',
            `${constraintPath}.secondCurveId`,
            constraint.secondCurveId,
          );
        }
      }
    });
  });

  const sketchIds = new Set(sketches.map((sketch) => sketch.id));
  const features = arrayAt(document.features, `${path}.features`).map((feature, index) =>
    featureV2At(feature, `${path}.features[${index}]`, ids, sketchIds),
  );
  const allSeedBodyIds = new Set(
    features.filter((feature) => feature.operation === 'new-body').map((feature) => feature.id),
  );
  const establishedBodyIds = new Set<string>();
  features.forEach((feature, index) => {
    if (feature.operation === 'new-body') {
      establishedBodyIds.add(feature.id);
      return;
    }
    const targetBodyId = feature.targetBodyId as string;
    if (!establishedBodyIds.has(targetBodyId)) {
      fail(
        allSeedBodyIds.has(targetBodyId) ? 'invalid-feature-order' : 'missing-target-body',
        allSeedBodyIds.has(targetBodyId)
          ? `Feature '${feature.id}' targets future body '${targetBodyId}'.`
          : `Feature '${feature.id}' targets missing body '${targetBodyId}'.`,
        `${path}.features[${index}].targetBodyId`,
        targetBodyId,
      );
    }
  });
  return { documentVersion: 4, units: 'millimeter', sketches, features };
}

export function validateCadDocumentV4(value: unknown): CadDocumentV4 {
  return validateCadDocumentV4At(value, '$');
}

export function parseCadDocumentV4Json(input: string): CadDocumentV4 {
  let value: unknown;
  try {
    value = JSON.parse(input) as unknown;
  } catch (error: unknown) {
    return fail(
      'invalid-json',
      `Document is not valid JSON: ${error instanceof Error ? error.message : 'Unknown JSON parsing failure.'}`,
      '$',
    );
  }
  return validateCadDocumentV4(value);
}

export function serializeCadDocumentV4(value: unknown): string {
  return JSON.stringify(validateCadDocumentV4(value));
}

export function parseCadDocumentJson(input: string): CadDocumentV1 {
  let value: unknown;
  try {
    value = JSON.parse(input) as unknown;
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : 'Unknown JSON parsing failure.';
    return fail('invalid-json', `Document is not valid JSON: ${detail}`, '$');
  }
  return validateCadDocument(value);
}

export function serializeCadDocument(value: unknown): string {
  return JSON.stringify(validateCadDocument(value));
}

export function parseEngineRequest(value: unknown): EngineRequestV1 {
  const request = objectAt(value, '$');
  strictKeys(request, ['protocolVersion', 'requestId', 'command'], '$');
  if (request.protocolVersion !== 1) {
    fail(
      'unsupported-protocol-version',
      `Protocol version '${String(request.protocolVersion)}' is unsupported; supported version is 1.`,
      '$.protocolVersion',
    );
  }
  const requestId = idAt(request.requestId, '$.requestId');
  const command = objectAt(request.command, '$.command');
  strictKeys(command, ['type', 'document'], '$.command');
  const commandType = stringAt(command.type, '$.command.type');
  if (commandType !== 'validate-document') {
    return fail('unsupported-command', `Command '${commandType}' is unsupported.`, '$.command.type');
  }
  return {
    protocolVersion: 1,
    requestId,
    command: {
      type: commandType,
      document: validateCadDocumentAt(command.document, '$.command.document'),
    },
  };
}

export function parseEngineRequestJson(input: string): EngineRequestV1 {
  let value: unknown;
  try {
    value = JSON.parse(input) as unknown;
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : 'Unknown JSON parsing failure.';
    return fail('invalid-json', `Request is not valid JSON: ${detail}`, '$');
  }
  return parseEngineRequest(value);
}

function contractErrorAt(value: unknown, path: string): ContractErrorV1 {
  const error = objectAt(value, path);
  strictKeys(error, ['code', 'message', 'path', 'referenceId'], path);
  const code = stringAt(error.code, `${path}.code`);
  if (!isContractErrorCode(code)) {
    return fail('invalid-request', `Unknown contract error code '${code}'.`, `${path}.code`);
  }
  return {
    code,
    message: stringAt(error.message, `${path}.message`),
    ...(error.path === undefined ? {} : { path: stringAt(error.path, `${path}.path`) }),
    ...(error.referenceId === undefined
      ? {}
      : { referenceId: stringAt(error.referenceId, `${path}.referenceId`) }),
  };
}

function isContractErrorCode(value: string): value is ContractErrorCode {
  return (CONTRACT_ERROR_CODES as readonly string[]).includes(value);
}

export function parseEngineResponse(value: unknown): EngineResponseV1 {
  const response = objectAt(value, '$');
  if (response.protocolVersion !== 1) {
    fail(
      'unsupported-protocol-version',
      `Protocol version '${String(response.protocolVersion)}' is unsupported; supported version is 1.`,
      '$.protocolVersion',
    );
  }
  const requestId = stringAt(response.requestId, '$.requestId');
  if (response.ok === true) {
    strictKeys(response, ['protocolVersion', 'requestId', 'ok', 'result'], '$');
    const result = objectAt(response.result, '$.result');
    strictKeys(result, ['type', 'summary'], '$.result');
    if (result.type !== 'document-valid') {
      fail('invalid-request', `Unknown success result '${String(result.type)}'.`, '$.result.type');
    }
    const summary = objectAt(result.summary, '$.result.summary');
    strictKeys(
      summary,
      ['sketchCount', 'entityCount', 'constraintCount', 'featureCount'],
      '$.result.summary',
    );
    return {
      protocolVersion: 1,
      requestId,
      ok: true,
      result: {
        type: 'document-valid',
        summary: {
          sketchCount: nonNegativeIntegerAt(summary.sketchCount, '$.result.summary.sketchCount'),
          entityCount: nonNegativeIntegerAt(summary.entityCount, '$.result.summary.entityCount'),
          constraintCount: nonNegativeIntegerAt(
            summary.constraintCount,
            '$.result.summary.constraintCount',
          ),
          featureCount: nonNegativeIntegerAt(summary.featureCount, '$.result.summary.featureCount'),
        },
      },
    };
  }
  if (response.ok === false) {
    strictKeys(response, ['protocolVersion', 'requestId', 'ok', 'error'], '$');
    return {
      protocolVersion: 1,
      requestId,
      ok: false,
      error: contractErrorAt(response.error, '$.error'),
    };
  }
  return fail('invalid-request', "Response field 'ok' must be a boolean.", '$.ok');
}

export function parseEngineResponseJson(input: string): EngineResponseV1 {
  let value: unknown;
  try {
    value = JSON.parse(input) as unknown;
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : 'Unknown JSON parsing failure.';
    return fail('invalid-json', `Response is not valid JSON: ${detail}`, '$');
  }
  return parseEngineResponse(value);
}

function isEngineErrorCodeV2(value: string): value is EngineErrorCodeV2 {
  return (
    isContractErrorCode(value) ||
    (GEOMETRY_ERROR_CODES_V2 as readonly string[]).includes(value)
  );
}

function engineErrorV2At(value: unknown, path: string): EngineErrorV2 {
  const error = objectAt(value, path);
  strictKeys(error, ['code', 'message', 'path', 'referenceId'], path);
  const code = stringAt(error.code, `${path}.code`);
  if (!isEngineErrorCodeV2(code)) {
    return fail('invalid-request', `Unknown protocol v2 error code '${code}'.`, `${path}.code`);
  }
  return {
    code,
    message: stringAt(error.message, `${path}.message`),
    ...(error.path === undefined ? {} : { path: stringAt(error.path, `${path}.path`) }),
    ...(error.referenceId === undefined
      ? {}
      : { referenceId: stringAt(error.referenceId, `${path}.referenceId`) }),
  };
}

function finiteArrayAt(value: unknown, path: string): number[] {
  return arrayAt(value, path).map((entry, index) =>
    finiteNumberAt(entry, `${path}[${index}]`, 'Array value'),
  );
}

function vector3At(value: unknown, path: string): [number, number, number] {
  const vector = finiteArrayAt(value, path);
  if (vector.length !== 3) {
    return fail('invalid-request', 'Expected exactly three finite coordinates.', path);
  }
  return [vector[0], vector[1], vector[2]];
}

function indexedMeshAt(value: unknown, path: string): IndexedMeshV1 {
  const mesh = objectAt(value, path);
  strictKeys(
    mesh,
    ['units', 'sourceFeatureId', 'positions', 'normals', 'indices', 'diagnostics'],
    path,
  );
  if (mesh.units !== 'millimeter') {
    fail('invalid-request', "Mesh units must be 'millimeter'.", `${path}.units`);
  }
  const positions = finiteArrayAt(mesh.positions, `${path}.positions`);
  const normals = finiteArrayAt(mesh.normals, `${path}.normals`);
  if (positions.length === 0 || positions.length % 3 !== 0) {
    fail('mesh-invalid', 'Mesh positions must be a non-empty array divisible by three.', `${path}.positions`);
  }
  if (normals.length !== positions.length || normals.length % 3 !== 0) {
    fail(
      'mesh-invalid',
      'Mesh normals must have the same coordinate count as positions.',
      `${path}.normals`,
    );
  }
  for (let offset = 0; offset < normals.length; offset += 3) {
    const length = Math.hypot(normals[offset], normals[offset + 1], normals[offset + 2]);
    if (Math.abs(length - 1) > 1e-9) {
      fail('mesh-invalid', 'Every mesh normal must be normalized.', `${path}.normals[${offset}]`);
    }
  }
  const vertexCount = positions.length / 3;
  const indices = arrayAt(mesh.indices, `${path}.indices`).map((entry, index) => {
    const parsed = nonNegativeIntegerAt(entry, `${path}.indices[${index}]`);
    if (parsed >= vertexCount) {
      fail('mesh-invalid', 'Mesh index is out of range.', `${path}.indices[${index}]`);
    }
    return parsed;
  });
  if (indices.length === 0 || indices.length % 3 !== 0) {
    fail('mesh-invalid', 'Mesh indices must be a non-empty array divisible by three.', `${path}.indices`);
  }
  const diagnostics = objectAt(mesh.diagnostics, `${path}.diagnostics`);
  strictKeys(
    diagnostics,
    ['vertexCount', 'triangleCount', 'boundaryEdgeCount', 'manifold'],
    `${path}.diagnostics`,
  );
  const diagnosticVertexCount = nonNegativeIntegerAt(
    diagnostics.vertexCount,
    `${path}.diagnostics.vertexCount`,
  );
  const diagnosticTriangleCount = nonNegativeIntegerAt(
    diagnostics.triangleCount,
    `${path}.diagnostics.triangleCount`,
  );
  const boundaryEdgeCount = nonNegativeIntegerAt(
    diagnostics.boundaryEdgeCount,
    `${path}.diagnostics.boundaryEdgeCount`,
  );
  const manifold = booleanAt(diagnostics.manifold, `${path}.diagnostics.manifold`);
  if (diagnosticVertexCount !== vertexCount || diagnosticTriangleCount !== indices.length / 3) {
    fail(
      'mesh-invalid',
      'Mesh diagnostics do not match the actual arrays.',
      `${path}.diagnostics`,
    );
  }
  if (boundaryEdgeCount !== 0 || !manifold) {
    fail(
      'mesh-invalid',
      'A successful extrusion mesh must be closed and manifold.',
      `${path}.diagnostics`,
    );
  }
  return {
    units: 'millimeter',
    sourceFeatureId: idAt(mesh.sourceFeatureId, `${path}.sourceFeatureId`),
    positions,
    normals,
    indices,
    diagnostics: {
      vertexCount: diagnosticVertexCount,
      triangleCount: diagnosticTriangleCount,
      boundaryEdgeCount,
      manifold,
    },
  };
}

function boundingBoxAt(value: unknown, path: string): BoundingBoxV2 {
  const bounds = objectAt(value, path);
  strictKeys(bounds, ['min', 'max'], path);
  const min = vector3At(bounds.min, `${path}.min`);
  const max = vector3At(bounds.max, `${path}.max`);
  for (let axis = 0; axis < 3; axis += 1) {
    if (min[axis] > max[axis]) {
      fail('invalid-number', 'Bounding-box minima must not exceed maxima.', `${path}.min[${axis}]`);
    }
  }
  return { min, max };
}

function solidDiagnosticsAt(value: unknown, path: string): SolidDiagnosticsV2 {
  const solid = objectAt(value, path);
  strictKeys(
    solid,
    [
      'topologyVertexCount',
      'topologyEdgeCount',
      'faceCount',
      'eulerCharacteristic',
      'closed',
      'manifold',
      'volume',
      'surfaceArea',
      'boundingBox',
    ],
    path,
  );
  const topologyVertexCount = nonNegativeIntegerAt(
    solid.topologyVertexCount,
    `${path}.topologyVertexCount`,
  );
  const topologyEdgeCount = nonNegativeIntegerAt(
    solid.topologyEdgeCount,
    `${path}.topologyEdgeCount`,
  );
  const faceCount = nonNegativeIntegerAt(solid.faceCount, `${path}.faceCount`);
  const eulerCharacteristic = integerAt(
    solid.eulerCharacteristic,
    `${path}.eulerCharacteristic`,
  );
  const closed = booleanAt(solid.closed, `${path}.closed`);
  const manifold = booleanAt(solid.manifold, `${path}.manifold`);
  const volume = finiteNumberAt(solid.volume, `${path}.volume`, 'Solid volume');
  const surfaceArea = finiteNumberAt(
    solid.surfaceArea,
    `${path}.surfaceArea`,
    'Solid surface area',
  );
  const boundingBox = boundingBoxAt(solid.boundingBox, `${path}.boundingBox`);
  if (
    topologyVertexCount - topologyEdgeCount + faceCount !== eulerCharacteristic ||
    eulerCharacteristic !== 2
  ) {
    fail('topology-invalid', 'Topology counts and Euler characteristic are inconsistent.', path);
  }
  if (!closed || !manifold) {
    fail('topology-invalid', 'A successful extrusion solid must be closed and manifold.', path);
  }
  if (volume <= 0 || surfaceArea <= 0) {
    fail('invalid-number', 'Solid volume and surface area must be positive.', path);
  }
  return {
    topologyVertexCount,
    topologyEdgeCount,
    faceCount,
    eulerCharacteristic,
    closed,
    manifold,
    volume,
    surfaceArea,
    boundingBox,
  };
}

interface SelectedWireFeature {
  readonly kind: string;
  readonly typePath: string;
}

function selectedWireFeatureAt(
  value: unknown,
  featureId: string,
  path: string,
  expectedTypePath: string | undefined,
): SelectedWireFeature | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const features = (value as UnknownObject).features;
  if (!Array.isArray(features)) return undefined;

  for (let index = 0; index < features.length; index += 1) {
    const feature = features[index];
    if (typeof feature !== 'object' || feature === null || Array.isArray(feature)) continue;
    const wireFeature = feature as UnknownObject;
    const typePath = `${path}.features[${index}].type`;
    if (
      typePath === expectedTypePath &&
      wireFeature.id === featureId &&
      typeof wireFeature.type === 'string'
    ) {
      return {
        kind: wireFeature.type,
        typePath,
      };
    }
  }
  return undefined;
}

export function parseEngineRequestV2(value: unknown): EngineRequestV2 {
  const request = objectAt(value, '$');
  if (
    typeof request.protocolVersion !== 'number' ||
    !Number.isInteger(request.protocolVersion)
  ) {
    fail(
      'invalid-request',
      'Protocol version must be present as an integer JSON number.',
      '$.protocolVersion',
    );
  }
  if (request.protocolVersion !== 2) {
    fail(
      'unsupported-protocol-version',
      `Protocol version '${String(request.protocolVersion)}' is unsupported; expected version 2.`,
      '$.protocolVersion',
    );
  }
  strictKeys(request, ['protocolVersion', 'requestId', 'command'], '$');

  const command = objectAt(request.command, '$.command');
  const commandType = stringAt(command.type, '$.command.type');
  if (commandType !== 'evaluate-extrude') {
    fail('unsupported-command', `Command '${commandType}' is unsupported.`, '$.command.type');
  }
  strictKeys(command, ['type', 'document', 'featureId'], '$.command');

  const requestId = idAt(request.requestId, '$.requestId');
  const featureId = idAt(command.featureId, '$.command.featureId');
  const documentPath = '$.command.document';
  let document: CadDocumentV1;
  try {
    document = validateCadDocumentAt(command.document, documentPath);
  } catch (error: unknown) {
    const selectedFeature =
      error instanceof CadContractError
        ? selectedWireFeatureAt(command.document, featureId, documentPath, error.path)
        : undefined;
    if (
      error instanceof CadContractError &&
      error.code === 'unsupported-feature' &&
      selectedFeature !== undefined &&
      error.path === selectedFeature.typePath
    ) {
      fail(
        'feature-kind-mismatch',
        `Feature '${featureId}' has kind '${selectedFeature.kind}', expected 'extrude'.`,
        selectedFeature.typePath,
        featureId,
      );
    }
    throw error;
  }

  if (!document.features.some((feature) => feature.id === featureId)) {
    fail(
      'feature-not-found',
      `Feature '${featureId}' was not found.`,
      '$.command.featureId',
      featureId,
    );
  }

  return {
    protocolVersion: 2,
    requestId,
    command: {
      type: 'evaluate-extrude',
      document,
      featureId,
    },
  };
}

export function parseEngineRequestV2Json(input: string): EngineRequestV2 {
  let value: unknown;
  try {
    value = JSON.parse(input) as unknown;
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : 'Unknown JSON parsing failure.';
    return fail('invalid-json', `Request is not valid JSON: ${detail}`, '$');
  }
  return parseEngineRequestV2(value);
}

export function parseEngineResponseV2(value: unknown): EngineResponseV2 {
  const response = objectAt(value, '$');
  if (response.protocolVersion !== 2) {
    fail(
      'unsupported-protocol-version',
      `Protocol version '${String(response.protocolVersion)}' is unsupported; expected version 2.`,
      '$.protocolVersion',
    );
  }
  const requestId = stringAt(response.requestId, '$.requestId');
  if (response.ok === false) {
    strictKeys(response, ['protocolVersion', 'requestId', 'ok', 'error'], '$');
    return {
      protocolVersion: 2,
      requestId,
      ok: false,
      error: engineErrorV2At(response.error, '$.error'),
    };
  }
  if (response.ok !== true) {
    return fail('invalid-request', "Response field 'ok' must be a boolean.", '$.ok');
  }
  strictKeys(response, ['protocolVersion', 'requestId', 'ok', 'result'], '$');
  const result = objectAt(response.result, '$.result');
  strictKeys(result, ['type', 'featureId', 'mesh', 'solid'], '$.result');
  if (result.type !== 'extrude-evaluated') {
    fail('invalid-request', `Unknown protocol v2 result '${String(result.type)}'.`, '$.result.type');
  }
  const featureId = idAt(result.featureId, '$.result.featureId');
  const mesh = indexedMeshAt(result.mesh, '$.result.mesh');
  if (mesh.sourceFeatureId !== featureId) {
    fail(
      'mesh-invalid',
      'Mesh sourceFeatureId must match the evaluated featureId.',
      '$.result.mesh.sourceFeatureId',
    );
  }
  const solid = solidDiagnosticsAt(result.solid, '$.result.solid');
  const epsilon = 1e-9;
  for (let offset = 0; offset < mesh.positions.length; offset += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      const coordinate = mesh.positions[offset + axis];
      if (
        coordinate < solid.boundingBox.min[axis] - epsilon ||
        coordinate > solid.boundingBox.max[axis] + epsilon
      ) {
        fail(
          'mesh-invalid',
          'Mesh position lies outside the reported bounding box.',
          `$.result.mesh.positions[${offset + axis}]`,
        );
      }
    }
  }
  return {
    protocolVersion: 2,
    requestId,
    ok: true,
    result: {
      type: 'extrude-evaluated',
      featureId,
      mesh,
      solid,
    },
  };
}

export function parseEngineResponseV2Json(input: string): EngineResponseV2 {
  let value: unknown;
  try {
    value = JSON.parse(input) as unknown;
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : 'Unknown JSON parsing failure.';
    return fail('invalid-json', `Response is not valid JSON: ${detail}`, '$');
  }
  return parseEngineResponseV2(value);
}

function isEngineErrorCodeV3(value: string): value is EngineErrorCodeV3 {
  return (
    isEngineErrorCodeV2(value) ||
    (SOLVER_ERROR_CODES_V3 as readonly string[]).includes(value)
  );
}

function engineErrorV3At(value: unknown, path: string): EngineErrorV3 {
  const error = objectAt(value, path);
  strictKeys(error, ['code', 'message', 'path', 'referenceId'], path);
  const code = stringAt(error.code, `${path}.code`);
  if (!isEngineErrorCodeV3(code)) {
    return fail('invalid-request', `Unknown protocol v3 error code '${code}'.`, `${path}.code`);
  }
  return {
    code,
    message: stringAt(error.message, `${path}.message`),
    ...(error.path === undefined ? {} : { path: stringAt(error.path, `${path}.path`) }),
    ...(error.referenceId === undefined
      ? {}
      : { referenceId: stringAt(error.referenceId, `${path}.referenceId`) }),
  };
}

function solvedSketchAt(value: unknown, path: string): SketchV1 {
  const ids = new Set<string>();
  const entityOwners = new Map<
    string,
    { sketchId: string; type: SketchEntityV1['type'] }
  >();
  const sketch = sketchAt(value, path, ids, entityOwners);
  const entityKinds = new Map(
    sketch.entities.map((entity) => [entity.id, entity.type] as const),
  );
  for (let index = 0; index < sketch.constraints.length; index += 1) {
    const constraint = sketch.constraints[index];
    const constraintPath = `${path}.constraints[${index}]`;
    if (constraint.type === 'distance') {
      validatePointReference(
        constraint.first,
        `${constraintPath}.first`,
        sketch.id,
        entityKinds,
        entityOwners,
      );
      validatePointReference(
        constraint.second,
        `${constraintPath}.second`,
        sketch.id,
        entityKinds,
        entityOwners,
      );
    } else {
      validatePointReference(
        constraint.point,
        `${constraintPath}.point`,
        sketch.id,
        entityKinds,
        entityOwners,
      );
    }
  }
  return sketch;
}

function solvedSketchV3At(value: unknown, path: string): SketchV3 {
  const ids = new Set<string>();
  const entityOwners = new Map<string, { sketchId: string; type: SketchEntityV1['type'] }>();
  const sketch = sketchV3At(value, path, ids, entityOwners);
  const localKinds = new Map(sketch.entities.map((entity) => [entity.id, entity.type] as const));
  for (let index = 0; index < sketch.constraints.length; index += 1) {
    const constraint = sketch.constraints[index];
    const constraintPath = `${path}.constraints[${index}]`;
    if (constraint.type === 'distance') {
      validatePointReference(constraint.first, `${constraintPath}.first`, sketch.id, localKinds, entityOwners);
      validatePointReference(constraint.second, `${constraintPath}.second`, sketch.id, localKinds, entityOwners);
    } else if (constraint.type === 'fixed-point') {
      validatePointReference(constraint.point, `${constraintPath}.point`, sketch.id, localKinds, entityOwners);
    } else if (constraint.type === 'horizontal' || constraint.type === 'vertical') {
      validateLineReferenceV3(constraint.lineId, `${constraintPath}.lineId`, sketch.id, localKinds, entityOwners);
    } else {
      validateLineReferenceV3(constraint.firstLineId, `${constraintPath}.firstLineId`, sketch.id, localKinds, entityOwners);
      validateLineReferenceV3(constraint.secondLineId, `${constraintPath}.secondLineId`, sketch.id, localKinds, entityOwners);
    }
  }
  return sketch;
}

function solvedSketchV4At(value: unknown, path: string): SketchV4 {
  const ids = new Set<string>();
  const entityOwners = new Map<string, { sketchId: string; type: SketchEntityV1['type'] }>();
  const sketch = sketchV4At(value, path, ids, entityOwners);
  const localKinds = new Map(sketch.entities.map((entity) => [entity.id, entity.type] as const));
  sketch.constraints.forEach((constraint, constraintIndex) => {
    const constraintPath = `${path}.constraints[${constraintIndex}]`;
    if (constraint.type === 'distance') {
      validatePointReference(constraint.first, `${constraintPath}.first`, sketch.id, localKinds, entityOwners);
      validatePointReference(constraint.second, `${constraintPath}.second`, sketch.id, localKinds, entityOwners);
    } else if (constraint.type === 'fixed-point') {
      validatePointReference(constraint.point, `${constraintPath}.point`, sketch.id, localKinds, entityOwners);
    } else if (constraint.type === 'horizontal' || constraint.type === 'vertical') {
      validateLineReferenceV3(constraint.lineId, `${constraintPath}.lineId`, sketch.id, localKinds, entityOwners);
    } else if (
      constraint.type === 'parallel'
      || constraint.type === 'perpendicular'
      || constraint.type === 'equal-length'
      || constraint.type === 'angle'
    ) {
      validateLineReferenceV3(constraint.firstLineId, `${constraintPath}.firstLineId`, sketch.id, localKinds, entityOwners);
      validateLineReferenceV3(constraint.secondLineId, `${constraintPath}.secondLineId`, sketch.id, localKinds, entityOwners);
    } else if (constraint.type === 'radial-dimension') {
      validateCurveReferenceV4(constraint.curveId, `${constraintPath}.curveId`, sketch.id, localKinds, entityOwners);
    } else {
      validateCurveReferenceV4(constraint.firstCurveId, `${constraintPath}.firstCurveId`, sketch.id, localKinds, entityOwners);
      validateCurveReferenceV4(constraint.secondCurveId, `${constraintPath}.secondCurveId`, sketch.id, localKinds, entityOwners);
      if (constraint.firstCurveId === constraint.secondCurveId) {
        fail(
          'invalid-reference',
          'Binary curve constraints must reference two distinct entities.',
          `${constraintPath}.secondCurveId`,
          constraint.secondCurveId,
        );
      }
    }
  });
  return sketch;
}

function solverDiagnosticsAt(
  value: unknown,
  path: string,
  solvedSketch: Pick<SketchV3, 'constraints'>,
): SolverDiagnosticsV3 {
  const solver = objectAt(value, path);
  strictKeys(
    solver,
    [
      'iterations',
      'pointGroupCount',
      'activeVariableCount',
      'equationCount',
      'numericalRank',
      'remainingDegreesOfFreedom',
      'maximumResidual',
      'perConstraintResiduals',
      'classification',
    ],
    path,
  );
  const iterations = nonNegativeIntegerAt(solver.iterations, `${path}.iterations`);
  const pointGroupCount = nonNegativeIntegerAt(
    solver.pointGroupCount,
    `${path}.pointGroupCount`,
  );
  const activeVariableCount = nonNegativeIntegerAt(
    solver.activeVariableCount,
    `${path}.activeVariableCount`,
  );
  const equationCount = nonNegativeIntegerAt(solver.equationCount, `${path}.equationCount`);
  const numericalRank = nonNegativeIntegerAt(solver.numericalRank, `${path}.numericalRank`);
  const remainingDegreesOfFreedom = nonNegativeIntegerAt(
    solver.remainingDegreesOfFreedom,
    `${path}.remainingDegreesOfFreedom`,
  );
  const maximumResidual = finiteNumberAt(
    solver.maximumResidual,
    `${path}.maximumResidual`,
    'Maximum solver residual',
  );
  if (maximumResidual < 0) {
    fail('invalid-number', 'Maximum solver residual must be non-negative.', `${path}.maximumResidual`);
  }
  const perConstraintResiduals = arrayAt(
    solver.perConstraintResiduals,
    `${path}.perConstraintResiduals`,
  ).map((entry, index) => {
    const residualPath = `${path}.perConstraintResiduals[${index}]`;
    const residual = objectAt(entry, residualPath);
    strictKeys(residual, ['constraintId', 'residual'], residualPath);
    const value = finiteNumberAt(
      residual.residual,
      `${residualPath}.residual`,
      'Constraint residual',
    );
    if (value < 0) {
      fail('invalid-number', 'Constraint residual must be non-negative.', `${residualPath}.residual`);
    }
    return {
      constraintId: idAt(residual.constraintId, `${residualPath}.constraintId`),
      residual: value,
    };
  });
  const classification = stringAt(solver.classification, `${path}.classification`);
  if (
    classification !== 'under-constrained' &&
    classification !== 'fully-constrained' &&
    classification !== 'redundant-compatible'
  ) {
    fail('invalid-request', `Unknown solver classification '${classification}'.`, `${path}.classification`);
  }

  if (activeVariableCount !== pointGroupCount * 2) {
    fail('invalid-request', 'Each 2D point group must contribute exactly two active variables.', path);
  }
  const expectedEquationCount = solvedSketch.constraints.reduce(
    (total, constraint) => total + (constraint.type === 'fixed-point' ? 2 : 1),
    0,
  );
  if (equationCount !== expectedEquationCount) {
    fail('invalid-request', 'Solver equation count does not match the solved constraints.', `${path}.equationCount`);
  }
  if (numericalRank > Math.min(equationCount, activeVariableCount)) {
    fail('invalid-request', 'Solver numerical rank exceeds the matrix dimensions.', `${path}.numericalRank`);
  }
  if (remainingDegreesOfFreedom !== activeVariableCount - numericalRank) {
    fail('invalid-request', 'Solver degrees of freedom do not match active variables minus rank.', `${path}.remainingDegreesOfFreedom`);
  }
  const expectedClassification =
    equationCount > numericalRank
      ? 'redundant-compatible'
      : remainingDegreesOfFreedom > 0
        ? 'under-constrained'
        : 'fully-constrained';
  if (classification !== expectedClassification) {
    fail('invalid-request', 'Solver classification is inconsistent with rank and degrees of freedom.', `${path}.classification`);
  }
  const expectedConstraintIds = solvedSketch.constraints
    .map((constraint) => constraint.id)
    .sort(compareProtocolIds);
  const residualConstraintIds = perConstraintResiduals.map((residual) => residual.constraintId);
  if (
    expectedConstraintIds.length !== residualConstraintIds.length ||
    expectedConstraintIds.some((id, index) => id !== residualConstraintIds[index])
  ) {
    fail('invalid-request', 'Per-constraint residuals must cover every constraint in stable ID order.', `${path}.perConstraintResiduals`);
  }
  const measuredMaximum = perConstraintResiduals.reduce(
    (maximum, residual) => Math.max(maximum, residual.residual),
    0,
  );
  if (maximumResidual !== measuredMaximum || maximumResidual > 1e-9) {
    fail('solver-invalid', 'Successful solver diagnostics contain an invalid residual.', `${path}.maximumResidual`);
  }
  return {
    iterations,
    pointGroupCount,
    activeVariableCount,
    equationCount,
    numericalRank,
    remainingDegreesOfFreedom,
    maximumResidual,
    perConstraintResiduals,
    classification,
  };
}

function solverDiagnosticsV8At(
  value: unknown,
  path: string,
  solvedSketch: Pick<SketchV4, 'constraints'>,
): SolverDiagnosticsV8 {
  const solver = objectAt(value, path);
  strictKeys(
    solver,
    [
      'iterations',
      'pointGroupCount',
      'scalarGroupCount',
      'activeVariableCount',
      'equationCount',
      'numericalRank',
      'remainingDegreesOfFreedom',
      'maximumResidual',
      'perConstraintResiduals',
      'classification',
    ],
    path,
  );
  const iterations = nonNegativeIntegerAt(solver.iterations, `${path}.iterations`);
  const pointGroupCount = nonNegativeIntegerAt(solver.pointGroupCount, `${path}.pointGroupCount`);
  const scalarGroupCount = nonNegativeIntegerAt(solver.scalarGroupCount, `${path}.scalarGroupCount`);
  const activeVariableCount = nonNegativeIntegerAt(solver.activeVariableCount, `${path}.activeVariableCount`);
  const equationCount = nonNegativeIntegerAt(solver.equationCount, `${path}.equationCount`);
  const numericalRank = nonNegativeIntegerAt(solver.numericalRank, `${path}.numericalRank`);
  const remainingDegreesOfFreedom = nonNegativeIntegerAt(
    solver.remainingDegreesOfFreedom,
    `${path}.remainingDegreesOfFreedom`,
  );
  const maximumResidual = finiteNumberAt(solver.maximumResidual, `${path}.maximumResidual`, 'Maximum solver residual');
  if (maximumResidual < 0) {
    fail('invalid-number', 'Maximum solver residual must be non-negative.', `${path}.maximumResidual`);
  }
  const perConstraintResiduals = arrayAt(
    solver.perConstraintResiduals,
    `${path}.perConstraintResiduals`,
  ).map((entry, index) => {
    const residualPath = `${path}.perConstraintResiduals[${index}]`;
    const residual = objectAt(entry, residualPath);
    strictKeys(residual, ['constraintId', 'residual'], residualPath);
    const residualValue = finiteNumberAt(
      residual.residual,
      `${residualPath}.residual`,
      'Constraint residual',
    );
    if (residualValue < 0) {
      fail('invalid-number', 'Constraint residual must be non-negative.', `${residualPath}.residual`);
    }
    return {
      constraintId: idAt(residual.constraintId, `${residualPath}.constraintId`),
      residual: residualValue,
    };
  });
  const classification = stringAt(solver.classification, `${path}.classification`);
  if (
    classification !== 'under-constrained'
    && classification !== 'fully-constrained'
    && classification !== 'redundant-compatible'
  ) {
    fail('invalid-request', `Unknown solver classification '${classification}'.`, `${path}.classification`);
  }
  if (activeVariableCount !== pointGroupCount * 2 + scalarGroupCount) {
    fail(
      'invalid-request',
      'Mixed solver active variables must equal two per point group plus one per scalar group.',
      `${path}.activeVariableCount`,
    );
  }
  const expectedEquationCount = solvedSketch.constraints.reduce((total, constraint) => {
    if (constraint.type === 'fixed-point' || constraint.type === 'concentric') return total + 2;
    return total + 1;
  }, 0);
  if (equationCount !== expectedEquationCount) {
    fail('invalid-request', 'Mixed solver equation count does not match the solved constraints.', `${path}.equationCount`);
  }
  if (numericalRank > Math.min(equationCount, activeVariableCount)) {
    fail('invalid-request', 'Solver numerical rank exceeds the matrix dimensions.', `${path}.numericalRank`);
  }
  if (remainingDegreesOfFreedom !== activeVariableCount - numericalRank) {
    fail('invalid-request', 'Solver degrees of freedom do not match active variables minus rank.', `${path}.remainingDegreesOfFreedom`);
  }
  const expectedClassification = equationCount > numericalRank
    ? 'redundant-compatible'
    : remainingDegreesOfFreedom > 0
      ? 'under-constrained'
      : 'fully-constrained';
  if (classification !== expectedClassification) {
    fail('invalid-request', 'Solver classification is inconsistent with rank and degrees of freedom.', `${path}.classification`);
  }
  const expectedConstraintIds = solvedSketch.constraints
    .map((constraint) => constraint.id)
    .sort(compareProtocolIds);
  const residualConstraintIds = perConstraintResiduals.map((residual) => residual.constraintId);
  if (
    expectedConstraintIds.length !== residualConstraintIds.length
    || expectedConstraintIds.some((id, index) => id !== residualConstraintIds[index])
  ) {
    fail('invalid-request', 'Per-constraint residuals must cover every constraint in stable ID order.', `${path}.perConstraintResiduals`);
  }
  const measuredMaximum = perConstraintResiduals.reduce(
    (maximum, residual) => Math.max(maximum, residual.residual),
    0,
  );
  if (maximumResidual !== measuredMaximum || maximumResidual > 1e-9) {
    fail('solver-invalid', 'Successful mixed-solver diagnostics contain an invalid residual.', `${path}.maximumResidual`);
  }
  return {
    iterations,
    pointGroupCount,
    scalarGroupCount,
    activeVariableCount,
    equationCount,
    numericalRank,
    remainingDegreesOfFreedom,
    maximumResidual,
    perConstraintResiduals,
    classification,
  };
}

function assertMeshWithinSolid(
  mesh: IndexedMeshV1,
  solid: { boundingBox: BoundingBoxV2 },
  path: string,
): void {
  const epsilon = 1e-9;
  for (let offset = 0; offset < mesh.positions.length; offset += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      const coordinate = mesh.positions[offset + axis];
      if (
        coordinate < solid.boundingBox.min[axis] - epsilon ||
        coordinate > solid.boundingBox.max[axis] + epsilon
      ) {
        fail(
          'mesh-invalid',
          'Mesh position lies outside the reported bounding box.',
          `${path}.positions[${offset + axis}]`,
        );
      }
    }
  }
}

export function parseEngineRequestV3(value: unknown): EngineRequestV3 {
  const request = objectAt(value, '$');
  if (
    typeof request.protocolVersion !== 'number' ||
    !Number.isInteger(request.protocolVersion)
  ) {
    fail(
      'invalid-request',
      'Protocol version must be present as an integer JSON number.',
      '$.protocolVersion',
    );
  }
  if (request.protocolVersion !== 3) {
    fail(
      'unsupported-protocol-version',
      `Protocol version '${String(request.protocolVersion)}' is unsupported; expected version 3.`,
      '$.protocolVersion',
    );
  }
  strictKeys(request, ['protocolVersion', 'requestId', 'command'], '$');
  const requestId = idAt(request.requestId, '$.requestId');
  const command = objectAt(request.command, '$.command');
  const commandType = stringAt(command.type, '$.command.type');
  if (commandType !== 'solve-sketch' && commandType !== 'solve-and-evaluate-extrude') {
    fail('unsupported-command', `Command '${commandType}' is unsupported.`, '$.command.type');
  }
  strictKeys(
    command,
    commandType === 'solve-sketch'
      ? ['type', 'document', 'sketchId']
      : ['type', 'document', 'sketchId', 'featureId'],
    '$.command',
  );
  const document = validateCadDocumentAt(command.document, '$.command.document');
  const sketchId = idAt(command.sketchId, '$.command.sketchId');
  if (!document.sketches.some((sketch) => sketch.id === sketchId)) {
    fail('missing-reference', `Sketch '${sketchId}' was not found.`, '$.command.sketchId', sketchId);
  }
  if (commandType === 'solve-sketch') {
    return {
      protocolVersion: 3,
      requestId,
      command: { type: commandType, document, sketchId },
    };
  }
  const featureId = idAt(command.featureId, '$.command.featureId');
  const feature = document.features.find((candidate) => candidate.id === featureId);
  if (!feature) {
    fail('feature-not-found', `Feature '${featureId}' was not found.`, '$.command.featureId', featureId);
  }
  if (feature.sketchId !== sketchId) {
    fail(
      'invalid-reference',
      `Feature '${featureId}' does not reference requested sketch '${sketchId}'.`,
      '$.command.featureId',
      featureId,
    );
  }
  return {
    protocolVersion: 3,
    requestId,
    command: { type: commandType, document, sketchId, featureId },
  };
}

export function parseEngineRequestV3Json(input: string): EngineRequestV3 {
  let value: unknown;
  try {
    value = JSON.parse(input) as unknown;
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : 'Unknown JSON parsing failure.';
    return fail('invalid-json', `Request is not valid JSON: ${detail}`, '$');
  }
  return parseEngineRequestV3(value);
}

export function parseEngineResponseV3(value: unknown): EngineResponseV3 {
  const response = objectAt(value, '$');
  if (response.protocolVersion !== 3) {
    fail(
      'unsupported-protocol-version',
      `Protocol version '${String(response.protocolVersion)}' is unsupported; expected version 3.`,
      '$.protocolVersion',
    );
  }
  const requestId = stringAt(response.requestId, '$.requestId');
  if (response.ok === false) {
    strictKeys(response, ['protocolVersion', 'requestId', 'ok', 'error'], '$');
    return {
      protocolVersion: 3,
      requestId,
      ok: false,
      error: engineErrorV3At(response.error, '$.error'),
    };
  }
  if (response.ok !== true) {
    return fail('invalid-request', "Response field 'ok' must be a boolean.", '$.ok');
  }
  strictKeys(response, ['protocolVersion', 'requestId', 'ok', 'result'], '$');
  const result = objectAt(response.result, '$.result');
  const resultType = stringAt(result.type, '$.result.type');
  if (
    resultType !== 'sketch-solved' &&
    resultType !== 'sketch-solved-and-extrude-evaluated'
  ) {
    fail('invalid-request', `Unknown protocol v3 result '${resultType}'.`, '$.result.type');
  }
  strictKeys(
    result,
    resultType === 'sketch-solved'
      ? ['type', 'sketchId', 'solvedSketch', 'solver']
      : ['type', 'sketchId', 'featureId', 'solvedSketch', 'solver', 'mesh', 'solid'],
    '$.result',
  );
  const sketchId = idAt(result.sketchId, '$.result.sketchId');
  const solvedSketch = solvedSketchAt(result.solvedSketch, '$.result.solvedSketch');
  if (solvedSketch.id !== sketchId) {
    fail('invalid-reference', 'Solved sketch ID must match result sketchId.', '$.result.solvedSketch.id', solvedSketch.id);
  }
  const solver = solverDiagnosticsAt(result.solver, '$.result.solver', solvedSketch);
  if (resultType === 'sketch-solved') {
    return {
      protocolVersion: 3,
      requestId,
      ok: true,
      result: { type: resultType, sketchId, solvedSketch, solver },
    };
  }
  const featureId = idAt(result.featureId, '$.result.featureId');
  const mesh = indexedMeshAt(result.mesh, '$.result.mesh');
  if (mesh.sourceFeatureId !== featureId) {
    fail(
      'mesh-invalid',
      'Mesh sourceFeatureId must match the evaluated featureId.',
      '$.result.mesh.sourceFeatureId',
    );
  }
  const solid = solidDiagnosticsAt(result.solid, '$.result.solid');
  assertMeshWithinSolid(mesh, solid, '$.result.mesh');
  return {
    protocolVersion: 3,
    requestId,
    ok: true,
    result: {
      type: resultType,
      sketchId,
      featureId,
      solvedSketch,
      solver,
      mesh,
      solid,
    },
  };
}

export function parseEngineResponseV3Json(input: string): EngineResponseV3 {
  let value: unknown;
  try {
    value = JSON.parse(input) as unknown;
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : 'Unknown JSON parsing failure.';
    return fail('invalid-json', `Response is not valid JSON: ${detail}`, '$');
  }
  return parseEngineResponseV3(value);
}

export function parseEngineRequestV4(value: unknown): EngineRequestV4 {
  const request = objectAt(value, '$');
  if (typeof request.protocolVersion !== 'number' || !Number.isInteger(request.protocolVersion)) {
    fail(
      'invalid-request',
      'Protocol version must be present as an integer JSON number.',
      '$.protocolVersion',
    );
  }
  if (request.protocolVersion !== 4) {
    fail(
      'unsupported-protocol-version',
      `Protocol version '${String(request.protocolVersion)}' is unsupported; expected version 4.`,
      '$.protocolVersion',
    );
  }
  strictKeys(request, ['protocolVersion', 'requestId', 'command'], '$');
  const requestId = idAt(request.requestId, '$.requestId');
  const command = objectAt(request.command, '$.command');
  const commandType = stringAt(command.type, '$.command.type');
  if (commandType !== 'evaluate-document') {
    fail('unsupported-command', `Command '${commandType}' is unsupported.`, '$.command.type');
  }
  strictKeys(command, ['type', 'document'], '$.command');
  return {
    protocolVersion: 4,
    requestId,
    command: {
      type: 'evaluate-document',
      document: validateCadDocumentAt(command.document, '$.command.document'),
    },
  };
}

export function parseEngineRequestV4Json(input: string): EngineRequestV4 {
  let value: unknown;
  try {
    value = JSON.parse(input) as unknown;
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : 'Unknown JSON parsing failure.';
    return fail('invalid-json', `Request is not valid JSON: ${detail}`, '$');
  }
  return parseEngineRequestV4(value);
}

export function parseEngineResponseV4(value: unknown): EngineResponseV4 {
  const response = objectAt(value, '$');
  if (response.protocolVersion !== 4) {
    fail(
      'unsupported-protocol-version',
      `Protocol version '${String(response.protocolVersion)}' is unsupported; expected version 4.`,
      '$.protocolVersion',
    );
  }
  const requestId = stringAt(response.requestId, '$.requestId');
  if (response.ok === false) {
    strictKeys(response, ['protocolVersion', 'requestId', 'ok', 'error'], '$');
    return {
      protocolVersion: 4,
      requestId,
      ok: false,
      error: engineErrorV3At(response.error, '$.error'),
    };
  }
  if (response.ok !== true) {
    return fail('invalid-request', "Response field 'ok' must be a boolean.", '$.ok');
  }
  strictKeys(response, ['protocolVersion', 'requestId', 'ok', 'result'], '$');
  const result = objectAt(response.result, '$.result');
  strictKeys(result, ['type', 'solvedSketches', 'bodies'], '$.result');
  if (result.type !== 'document-evaluated') {
    fail('invalid-request', `Unknown protocol v4 result '${String(result.type)}'.`, '$.result.type');
  }

  const solvedSketchIds = new Set<string>();
  const solvedSketches = arrayAt(result.solvedSketches, '$.result.solvedSketches').map(
    (value, index) => {
      const path = `$.result.solvedSketches[${index}]`;
      const entry = objectAt(value, path);
      strictKeys(entry, ['sketchId', 'solvedSketch', 'solver'], path);
      const sketchId = idAt(entry.sketchId, `${path}.sketchId`);
      if (solvedSketchIds.has(sketchId)) {
        fail('duplicate-id', `Solved sketch '${sketchId}' is duplicated.`, `${path}.sketchId`, sketchId);
      }
      solvedSketchIds.add(sketchId);
      const solvedSketch = solvedSketchAt(entry.solvedSketch, `${path}.solvedSketch`);
      if (solvedSketch.id !== sketchId) {
        fail(
          'invalid-reference',
          'Solved sketch ID must match sketchId.',
          `${path}.solvedSketch.id`,
          solvedSketch.id,
        );
      }
      const solver =
        entry.solver === undefined
          ? undefined
          : solverDiagnosticsAt(entry.solver, `${path}.solver`, solvedSketch);
      if (solvedSketch.constraints.length === 0 && solver !== undefined) {
        fail('invalid-request', 'Unconstrained sketches must not report solver diagnostics.', `${path}.solver`);
      }
      if (solvedSketch.constraints.length > 0 && solver === undefined) {
        fail('invalid-request', 'Constrained sketches must report solver diagnostics.', `${path}.solver`);
      }
      return { sketchId, solvedSketch, ...(solver === undefined ? {} : { solver }) };
    },
  );

  const bodyIds = new Set<string>();
  const featureIds = new Set<string>();
  const bodies = arrayAt(result.bodies, '$.result.bodies').map((value, index) => {
    const path = `$.result.bodies[${index}]`;
    const body = objectAt(value, path);
    strictKeys(body, ['bodyId', 'featureId', 'sketchId', 'mesh', 'solid'], path);
    const bodyId = idAt(body.bodyId, `${path}.bodyId`);
    const featureId = idAt(body.featureId, `${path}.featureId`);
    const sketchId = idAt(body.sketchId, `${path}.sketchId`);
    if (bodyIds.has(bodyId)) {
      fail('duplicate-id', `Body '${bodyId}' is duplicated.`, `${path}.bodyId`, bodyId);
    }
    if (featureIds.has(featureId)) {
      fail('duplicate-id', `Feature result '${featureId}' is duplicated.`, `${path}.featureId`, featureId);
    }
    if (!solvedSketchIds.has(sketchId)) {
      fail('missing-reference', `Body references missing solved sketch '${sketchId}'.`, `${path}.sketchId`, sketchId);
    }
    if (bodyId !== featureId) {
      fail('invalid-reference', 'Protocol v4 bodyId must equal featureId.', `${path}.bodyId`, bodyId);
    }
    bodyIds.add(bodyId);
    featureIds.add(featureId);
    const mesh = indexedMeshAt(body.mesh, `${path}.mesh`);
    if (mesh.sourceFeatureId !== featureId) {
      fail(
        'mesh-invalid',
        'Mesh sourceFeatureId must match body featureId.',
        `${path}.mesh.sourceFeatureId`,
      );
    }
    const solid = solidDiagnosticsAt(body.solid, `${path}.solid`);
    assertMeshWithinSolid(mesh, solid, `${path}.mesh`);
    return { bodyId, featureId, sketchId, mesh, solid };
  });

  return {
    protocolVersion: 4,
    requestId,
    ok: true,
    result: { type: 'document-evaluated', solvedSketches, bodies },
  };
}

export function parseEngineResponseV4Json(input: string): EngineResponseV4 {
  let value: unknown;
  try {
    value = JSON.parse(input) as unknown;
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : 'Unknown JSON parsing failure.';
    return fail('invalid-json', `Response is not valid JSON: ${detail}`, '$');
  }
  return parseEngineResponseV4(value);
}

function isEngineErrorCodeV5(value: string): value is EngineErrorCodeV5 {
  return isEngineErrorCodeV3(value)
    || (PROFILE_REGION_ERROR_CODES_V5 as readonly string[]).includes(value);
}

function engineErrorV5At(value: unknown, path: string): EngineErrorV5 {
  const error = objectAt(value, path);
  strictKeys(error, ['code', 'message', 'path', 'referenceId'], path);
  const code = stringAt(error.code, `${path}.code`);
  if (!isEngineErrorCodeV5(code)) {
    return fail('invalid-request', `Unknown protocol v5 error code '${code}'.`, `${path}.code`);
  }
  return {
    code,
    message: stringAt(error.message, `${path}.message`),
    ...(error.path === undefined ? {} : { path: stringAt(error.path, `${path}.path`) }),
    ...(error.referenceId === undefined ? {} : { referenceId: stringAt(error.referenceId, `${path}.referenceId`) }),
  };
}

function vector2At(value: unknown, path: string): [number, number] {
  const vector = finiteArrayAt(value, path);
  if (vector.length !== 2) fail('invalid-request', 'Expected exactly two finite coordinates.', path);
  return [vector[0], vector[1]];
}

function profileDiagnosticsV5At(value: unknown, path: string): ProfileDiagnosticsV5 {
  const profile = objectAt(value, path);
  strictKeys(profile, ['area','outerPerimeter','innerPerimeter','totalPerimeter','boundingBox','loopCount','holeCount','analyticEdgeCount','lineEdgeCount','arcEdgeCount','fullCircleCount'], path);
  const area = finiteNumberAt(profile.area, `${path}.area`, 'Profile area');
  const outerPerimeter = finiteNumberAt(profile.outerPerimeter, `${path}.outerPerimeter`, 'Outer perimeter');
  const innerPerimeter = finiteNumberAt(profile.innerPerimeter, `${path}.innerPerimeter`, 'Inner perimeter');
  const totalPerimeter = finiteNumberAt(profile.totalPerimeter, `${path}.totalPerimeter`, 'Total perimeter');
  const bounds = objectAt(profile.boundingBox, `${path}.boundingBox`);
  strictKeys(bounds, ['min','max'], `${path}.boundingBox`);
  const min = vector2At(bounds.min, `${path}.boundingBox.min`);
  const max = vector2At(bounds.max, `${path}.boundingBox.max`);
  const loopCount = nonNegativeIntegerAt(profile.loopCount, `${path}.loopCount`);
  const holeCount = nonNegativeIntegerAt(profile.holeCount, `${path}.holeCount`);
  const analyticEdgeCount = nonNegativeIntegerAt(profile.analyticEdgeCount, `${path}.analyticEdgeCount`);
  const lineEdgeCount = nonNegativeIntegerAt(profile.lineEdgeCount, `${path}.lineEdgeCount`);
  const arcEdgeCount = nonNegativeIntegerAt(profile.arcEdgeCount, `${path}.arcEdgeCount`);
  const fullCircleCount = nonNegativeIntegerAt(profile.fullCircleCount, `${path}.fullCircleCount`);
  if (area <= 0 || outerPerimeter <= 0 || innerPerimeter < 0 || Math.abs(totalPerimeter - outerPerimeter - innerPerimeter) > 1e-9) fail('invalid-number', 'Protocol v5 profile measures are inconsistent.', path);
  if (loopCount !== holeCount + 1 || analyticEdgeCount !== lineEdgeCount + arcEdgeCount + fullCircleCount || analyticEdgeCount === 0) fail('invalid-request', 'Protocol v5 loop and analytic-edge counts are inconsistent.', path);
  if (min[0] > max[0] || min[1] > max[1]) fail('invalid-number', 'Profile bounds are inverted.', `${path}.boundingBox`);
  return { area, outerPerimeter, innerPerimeter, totalPerimeter, boundingBox:{min,max}, loopCount, holeCount, analyticEdgeCount, lineEdgeCount, arcEdgeCount, fullCircleCount };
}

function tessellationDiagnosticsV5At(value: unknown, path: string, mesh: IndexedMeshV1): TessellationDiagnosticsV5 {
  const diagnostics = objectAt(value, path);
  strictKeys(diagnostics, ['chordalToleranceMm','maximumAngularStepRadians','tessellatedVertexCount','triangleCount'], path);
  const chordalToleranceMm = finiteNumberAt(diagnostics.chordalToleranceMm, `${path}.chordalToleranceMm`, 'Chordal tolerance');
  const maximumAngularStepRadians = finiteNumberAt(diagnostics.maximumAngularStepRadians, `${path}.maximumAngularStepRadians`, 'Maximum angular step');
  const tessellatedVertexCount = nonNegativeIntegerAt(diagnostics.tessellatedVertexCount, `${path}.tessellatedVertexCount`);
  const triangleCount = nonNegativeIntegerAt(diagnostics.triangleCount, `${path}.triangleCount`);
  if (chordalToleranceMm <= 0 || maximumAngularStepRadians <= 0 || tessellatedVertexCount < 3 || triangleCount !== mesh.diagnostics.triangleCount) fail('mesh-invalid', 'Protocol v5 tessellation diagnostics are inconsistent with the mesh.', path);
  return { chordalToleranceMm, maximumAngularStepRadians, tessellatedVertexCount, triangleCount };
}

function regionSolidDiagnosticsV5At(value: unknown, path: string, profile: ProfileDiagnosticsV5): RegionSolidDiagnosticsV5 {
  const solid = objectAt(value, path);
  strictKeys(solid, ['volume','surfaceArea','boundingBox','capFaceCount','sideFaceCount','faceCount','boundaryEulerCharacteristic','closed','manifold'], path);
  const volume = finiteNumberAt(solid.volume, `${path}.volume`, 'Solid volume');
  const surfaceArea = finiteNumberAt(solid.surfaceArea, `${path}.surfaceArea`, 'Solid surface area');
  const boundingBox = boundingBoxAt(solid.boundingBox, `${path}.boundingBox`);
  const capFaceCount = nonNegativeIntegerAt(solid.capFaceCount, `${path}.capFaceCount`);
  const sideFaceCount = nonNegativeIntegerAt(solid.sideFaceCount, `${path}.sideFaceCount`);
  const faceCount = nonNegativeIntegerAt(solid.faceCount, `${path}.faceCount`);
  const boundaryEulerCharacteristic = integerAt(solid.boundaryEulerCharacteristic, `${path}.boundaryEulerCharacteristic`);
  const closed = booleanAt(solid.closed, `${path}.closed`);
  const manifold = booleanAt(solid.manifold, `${path}.manifold`);
  if (volume <= 0 || surfaceArea <= 0 || capFaceCount !== 2 || sideFaceCount !== profile.analyticEdgeCount || faceCount !== capFaceCount + sideFaceCount || boundaryEulerCharacteristic !== 2 - 2 * profile.holeCount || !closed || !manifold) fail('topology-invalid', 'Protocol v5 solid topology diagnostics are inconsistent.', path);
  if (boundingBox.min[0] !== profile.boundingBox.min[0] || boundingBox.min[1] !== profile.boundingBox.min[1] || boundingBox.max[0] !== profile.boundingBox.max[0] || boundingBox.max[1] !== profile.boundingBox.max[1] || boundingBox.min[2] !== 0 || boundingBox.max[2] <= 0) fail('invalid-reference', 'Profile and solid bounds are not correlated.', `${path}.boundingBox`);
  return { volume, surfaceArea, boundingBox, capFaceCount, sideFaceCount, faceCount, boundaryEulerCharacteristic, closed, manifold };
}

export function parseEngineRequestV5(value: unknown): EngineRequestV5 {
  const request = objectAt(value, '$');
  if (request.protocolVersion !== 5) fail('unsupported-protocol-version', `Protocol version '${String(request.protocolVersion)}' is unsupported; expected version 5.`, '$.protocolVersion');
  strictKeys(request, ['protocolVersion','requestId','command'], '$');
  const requestId = idAt(request.requestId, '$.requestId');
  const command = objectAt(request.command, '$.command');
  strictKeys(command, ['type','document'], '$.command');
  if (command.type !== 'evaluate-document') fail('unsupported-command', `Command '${String(command.type)}' is unsupported.`, '$.command.type');
  return { protocolVersion:5, requestId, command:{type:'evaluate-document', document:validateCadDocumentAt(command.document,'$.command.document')} };
}

export function parseEngineRequestV5Json(input: string): EngineRequestV5 {
  let value: unknown;
  try { value = JSON.parse(input) as unknown; }
  catch (error: unknown) { return fail('invalid-json', `Request is not valid JSON: ${error instanceof Error ? error.message : 'Unknown JSON parsing failure.'}`, '$'); }
  return parseEngineRequestV5(value);
}

export function parseEngineResponseV5(value: unknown): EngineResponseV5 {
  const response = objectAt(value, '$');
  if (response.protocolVersion !== 5) fail('unsupported-protocol-version', `Protocol version '${String(response.protocolVersion)}' is unsupported; expected version 5.`, '$.protocolVersion');
  const requestId = stringAt(response.requestId, '$.requestId');
  if (response.ok === false) {
    strictKeys(response, ['protocolVersion','requestId','ok','error'], '$');
    return {protocolVersion:5,requestId,ok:false,error:engineErrorV5At(response.error,'$.error')};
  }
  if (response.ok !== true) fail('invalid-request', "Response field 'ok' must be a boolean.", '$.ok');
  strictKeys(response, ['protocolVersion','requestId','ok','result'], '$');
  const result = objectAt(response.result, '$.result');
  strictKeys(result, ['type','solvedSketches','bodies'], '$.result');
  if (result.type !== 'document-evaluated') fail('invalid-request', `Unknown protocol v5 result '${String(result.type)}'.`, '$.result.type');
  const solvedSketchIds = new Set<string>();
  const solvedSketches = arrayAt(result.solvedSketches, '$.result.solvedSketches').map((value,index) => {
    const path=`$.result.solvedSketches[${index}]`; const entry=objectAt(value,path);
    strictKeys(entry,['sketchId','solvedSketch','solver'],path);
    const sketchId=idAt(entry.sketchId,`${path}.sketchId`);
    if(solvedSketchIds.has(sketchId)) fail('duplicate-id',`Solved sketch '${sketchId}' is duplicated.`,`${path}.sketchId`,sketchId);
    solvedSketchIds.add(sketchId);
    const solvedSketch=solvedSketchAt(entry.solvedSketch,`${path}.solvedSketch`);
    if(solvedSketch.id!==sketchId) fail('invalid-reference','Solved sketch ID must match sketchId.',`${path}.solvedSketch.id`,solvedSketch.id);
    const solver=entry.solver===undefined?undefined:solverDiagnosticsAt(entry.solver,`${path}.solver`,solvedSketch);
    if((solvedSketch.constraints.length===0)!==(solver===undefined)) fail('invalid-request','Solver diagnostics presence must match constrained source.',`${path}.solver`);
    return {sketchId,solvedSketch,...(solver===undefined?{}:{solver})};
  });
  const bodyIds=new Set<string>(); const featureIds=new Set<string>();
  const bodies=arrayAt(result.bodies,'$.result.bodies').map((value,index)=>{
    const path=`$.result.bodies[${index}]`; const body=objectAt(value,path);
    strictKeys(body,['bodyId','featureId','sketchId','profile','solid','tessellation','mesh'],path);
    const bodyId=idAt(body.bodyId,`${path}.bodyId`); const featureId=idAt(body.featureId,`${path}.featureId`); const sketchId=idAt(body.sketchId,`${path}.sketchId`);
    if(bodyIds.has(bodyId)||featureIds.has(featureId)) fail('duplicate-id','Protocol v5 body or feature result is duplicated.',path);
    if(bodyId!==featureId) fail('invalid-reference','Protocol v5 bodyId must equal featureId.',`${path}.bodyId`,bodyId);
    if(!solvedSketchIds.has(sketchId)) fail('missing-reference',`Body references missing solved sketch '${sketchId}'.`,`${path}.sketchId`,sketchId);
    bodyIds.add(bodyId); featureIds.add(featureId);
    const mesh=indexedMeshAt(body.mesh,`${path}.mesh`);
    if(mesh.sourceFeatureId!==featureId) fail('mesh-invalid','Mesh sourceFeatureId must match featureId.',`${path}.mesh.sourceFeatureId`);
    const profile=profileDiagnosticsV5At(body.profile,`${path}.profile`);
    const solid=regionSolidDiagnosticsV5At(body.solid,`${path}.solid`,profile);
    const tessellation=tessellationDiagnosticsV5At(body.tessellation,`${path}.tessellation`,mesh);
    assertMeshWithinSolid(mesh,solid,`${path}.mesh`);
    return {bodyId,featureId,sketchId,profile,solid,tessellation,mesh};
  });
  return {protocolVersion:5,requestId,ok:true,result:{type:'document-evaluated',solvedSketches,bodies}};
}

export function parseEngineResponseV5Json(input: string): EngineResponseV5 {
  let value: unknown;
  try { value=JSON.parse(input) as unknown; }
  catch(error:unknown){return fail('invalid-json',`Response is not valid JSON: ${error instanceof Error?error.message:'Unknown JSON parsing failure.'}`,'$');}
  return parseEngineResponseV5(value);
}

function isEngineErrorCodeV6(value: string): value is EngineErrorCodeV6 {
  return isEngineErrorCodeV5(value)
    || (PRISMATIC_BOOLEAN_ERROR_CODES_V6 as readonly string[]).includes(value);
}

function engineErrorV6At(value: unknown, path: string): EngineErrorV6 {
  const error = objectAt(value, path);
  strictKeys(error, ['code', 'message', 'path', 'referenceId'], path);
  const code = stringAt(error.code, `${path}.code`);
  if (!isEngineErrorCodeV6(code)) {
    return fail('invalid-request', `Unknown protocol v6 error code '${code}'.`, `${path}.code`);
  }
  return {
    code,
    message: stringAt(error.message, `${path}.message`),
    ...(error.path === undefined ? {} : { path: stringAt(error.path, `${path}.path`) }),
    ...(error.referenceId === undefined
      ? {}
      : { referenceId: stringAt(error.referenceId, `${path}.referenceId`) }),
  };
}

export function parseEngineRequestV6(value: unknown): EngineRequestV6 {
  const request = objectAt(value, '$');
  if (request.protocolVersion !== 6) {
    fail(
      'unsupported-protocol-version',
      `Protocol version '${String(request.protocolVersion)}' is unsupported; expected version 6.`,
      '$.protocolVersion',
    );
  }
  strictKeys(request, ['protocolVersion', 'requestId', 'command'], '$');
  const requestId = idAt(request.requestId, '$.requestId');
  const command = objectAt(request.command, '$.command');
  strictKeys(command, ['type', 'document'], '$.command');
  if (command.type !== 'evaluate-document') {
    fail('unsupported-command', `Command '${String(command.type)}' is unsupported.`, '$.command.type');
  }
  return {
    protocolVersion: 6,
    requestId,
    command: {
      type: 'evaluate-document',
      document: validateCadDocumentV2At(command.document, '$.command.document'),
    },
  };
}

export function parseEngineRequestV6Json(input: string): EngineRequestV6 {
  let value: unknown;
  try {
    value = JSON.parse(input) as unknown;
  } catch (error: unknown) {
    return fail(
      'invalid-json',
      `Request is not valid JSON: ${error instanceof Error ? error.message : 'Unknown JSON parsing failure.'}`,
      '$',
    );
  }
  return parseEngineRequestV6(value);
}

function idArrayAt(value: unknown, path: string, unique: boolean): string[] {
  const ids = arrayAt(value, path).map((entry, index) => idAt(entry, `${path}[${index}]`));
  if (unique && new Set(ids).size !== ids.length) {
    fail('duplicate-id', 'Expected unique ordered IDs.', path);
  }
  return ids;
}

export function parseEngineResponseV6(value: unknown): EngineResponseV6 {
  const response = objectAt(value, '$');
  if (response.protocolVersion !== 6) {
    fail(
      'unsupported-protocol-version',
      `Protocol version '${String(response.protocolVersion)}' is unsupported; expected version 6.`,
      '$.protocolVersion',
    );
  }
  const requestId = stringAt(response.requestId, '$.requestId');
  if (response.ok === false) {
    strictKeys(response, ['protocolVersion', 'requestId', 'ok', 'error'], '$');
    return {
      protocolVersion: 6,
      requestId,
      ok: false,
      error: engineErrorV6At(response.error, '$.error'),
    };
  }
  if (response.ok !== true) {
    fail('invalid-request', "Response field 'ok' must be a boolean.", '$.ok');
  }
  strictKeys(response, ['protocolVersion', 'requestId', 'ok', 'result'], '$');
  const result = objectAt(response.result, '$.result');
  strictKeys(result, ['type', 'solvedSketches', 'featureResults', 'bodies'], '$.result');
  if (result.type !== 'document-evaluated') {
    fail('invalid-request', `Unknown protocol v6 result '${String(result.type)}'.`, '$.result.type');
  }

  const solvedSketchIds = new Set<string>();
  const solvedSketches = arrayAt(result.solvedSketches, '$.result.solvedSketches').map(
    (value, index) => {
      const path = `$.result.solvedSketches[${index}]`;
      const entry = objectAt(value, path);
      strictKeys(entry, ['sketchId', 'solvedSketch', 'solver'], path);
      const sketchId = idAt(entry.sketchId, `${path}.sketchId`);
      if (solvedSketchIds.has(sketchId)) {
        fail('duplicate-id', `Solved sketch '${sketchId}' is duplicated.`, `${path}.sketchId`, sketchId);
      }
      solvedSketchIds.add(sketchId);
      const solvedSketch = solvedSketchAt(entry.solvedSketch, `${path}.solvedSketch`);
      if (solvedSketch.id !== sketchId) {
        fail('invalid-reference', 'Solved sketch ID must match sketchId.', `${path}.solvedSketch.id`, solvedSketch.id);
      }
      const solver = entry.solver === undefined
        ? undefined
        : solverDiagnosticsAt(entry.solver, `${path}.solver`, solvedSketch);
      if ((solvedSketch.constraints.length === 0) !== (solver === undefined)) {
        fail('invalid-request', 'Solver diagnostics presence must match constrained source.', `${path}.solver`);
      }
      return { sketchId, solvedSketch, ...(solver === undefined ? {} : { solver }) };
    },
  );

  const featureIds = new Set<string>();
  const featureResults = arrayAt(result.featureResults, '$.result.featureResults').map(
    (value, index) => {
      const path = `$.result.featureResults[${index}]`;
      const entry = objectAt(value, path);
      strictKeys(entry, ['featureId', 'operation', 'bodyId', 'effect', 'historyPosition'], path);
      const featureId = idAt(entry.featureId, `${path}.featureId`);
      if (featureIds.has(featureId)) {
        fail('duplicate-id', `Feature result '${featureId}' is duplicated.`, `${path}.featureId`, featureId);
      }
      featureIds.add(featureId);
      const operationValue = stringAt(entry.operation, `${path}.operation`);
      if (!['new-body', 'join', 'cut'].includes(operationValue)) {
        fail('invalid-request', `Unknown feature operation '${operationValue}'.`, `${path}.operation`);
      }
      const operation = operationValue as ExtrudeOperationV2;
      const bodyId = idAt(entry.bodyId, `${path}.bodyId`);
      const effectValue = stringAt(entry.effect, `${path}.effect`);
      if (!['created', 'modified'].includes(effectValue)) {
        fail('invalid-request', `Unknown feature effect '${effectValue}'.`, `${path}.effect`);
      }
      const effect = effectValue as 'created' | 'modified';
      const historyPosition = nonNegativeIntegerAt(entry.historyPosition, `${path}.historyPosition`);
      if (historyPosition !== index) {
        fail('invalid-feature-order', 'Feature history positions must equal stable result order.', `${path}.historyPosition`, featureId);
      }
      if (operation === 'new-body' && (effect !== 'created' || bodyId !== featureId)) {
        fail('invalid-reference', 'A new-body feature must create its same-ID body.', path, featureId);
      }
      if (operation !== 'new-body' && effect !== 'modified') {
        fail('invalid-reference', 'Join and cut features must classify as modified.', `${path}.effect`, featureId);
      }
      return { featureId, operation, bodyId, effect, historyPosition };
    },
  );
  const featureById = new Map(featureResults.map((entry) => [entry.featureId, entry] as const));

  const bodyIds = new Set<string>();
  let previousSeedPosition = -1;
  const appliedIds = new Set<string>();
  const bodies = arrayAt(result.bodies, '$.result.bodies').map((value, index) => {
    const path = `$.result.bodies[${index}]`;
    const body = objectAt(value, path);
    strictKeys(
      body,
      ['bodyId', 'seedFeatureId', 'lastFeatureId', 'appliedFeatureIds', 'sourceSketchIds', 'profile', 'solid', 'tessellation', 'mesh'],
      path,
    );
    const bodyId = idAt(body.bodyId, `${path}.bodyId`);
    const seedFeatureId = idAt(body.seedFeatureId, `${path}.seedFeatureId`);
    const lastFeatureId = idAt(body.lastFeatureId, `${path}.lastFeatureId`);
    if (bodyIds.has(bodyId)) {
      fail('duplicate-id', `Body '${bodyId}' is duplicated.`, `${path}.bodyId`, bodyId);
    }
    bodyIds.add(bodyId);
    if (bodyId !== seedFeatureId) {
      fail('invalid-reference', 'bodyId must equal seedFeatureId.', `${path}.seedFeatureId`, seedFeatureId);
    }
    const orderedAppliedFeatureIds = idArrayAt(body.appliedFeatureIds, `${path}.appliedFeatureIds`, true);
    const sourceSketchIds = idArrayAt(body.sourceSketchIds, `${path}.sourceSketchIds`, false);
    if (
      orderedAppliedFeatureIds.length === 0
      || orderedAppliedFeatureIds.length !== sourceSketchIds.length
      || orderedAppliedFeatureIds[0] !== seedFeatureId
      || orderedAppliedFeatureIds[orderedAppliedFeatureIds.length - 1] !== lastFeatureId
    ) {
      fail('invalid-reference', 'Body lineage arrays and seed/last identities are inconsistent.', path, bodyId);
    }
    sourceSketchIds.forEach((sketchId, sourceIndex) => {
      if (!solvedSketchIds.has(sketchId)) {
        fail('missing-reference', `Body references missing solved sketch '${sketchId}'.`, `${path}.sourceSketchIds[${sourceIndex}]`, sketchId);
      }
    });
    let lastPosition = -1;
    for (let appliedIndex = 0; appliedIndex < orderedAppliedFeatureIds.length; appliedIndex += 1) {
      const appliedFeatureId = orderedAppliedFeatureIds[appliedIndex];
      if (appliedIds.has(appliedFeatureId)) {
        fail('duplicate-id', `Applied feature '${appliedFeatureId}' belongs to more than one body.`, `${path}.appliedFeatureIds[${appliedIndex}]`, appliedFeatureId);
      }
      appliedIds.add(appliedFeatureId);
      const featureResult = featureById.get(appliedFeatureId);
      if (featureResult === undefined || featureResult.bodyId !== bodyId || featureResult.historyPosition <= lastPosition) {
        fail('invalid-feature-order', 'Body lineage must match ordered feature results for one stable body.', `${path}.appliedFeatureIds[${appliedIndex}]`, appliedFeatureId);
      }
      if (appliedIndex === 0 && featureResult.operation !== 'new-body') {
        fail('invalid-feature-order', 'Body lineage must begin with new-body.', `${path}.appliedFeatureIds[0]`, appliedFeatureId);
      }
      if (appliedIndex > 0 && featureResult.operation === 'new-body') {
        fail('invalid-feature-order', 'Only the seed feature may be new-body in one lineage.', `${path}.appliedFeatureIds[${appliedIndex}]`, appliedFeatureId);
      }
      lastPosition = featureResult.historyPosition;
    }
    const seedPosition = featureById.get(seedFeatureId)?.historyPosition;
    if (seedPosition === undefined || seedPosition <= previousSeedPosition) {
      fail('invalid-feature-order', 'Final body order must follow seed-feature order.', `${path}.seedFeatureId`, seedFeatureId);
    }
    previousSeedPosition = seedPosition;
    const mesh = indexedMeshAt(body.mesh, `${path}.mesh`);
    if (mesh.sourceFeatureId !== lastFeatureId) {
      fail('mesh-invalid', 'Mesh sourceFeatureId must equal lastFeatureId.', `${path}.mesh.sourceFeatureId`, mesh.sourceFeatureId);
    }
    const profile = profileDiagnosticsV5At(body.profile, `${path}.profile`);
    const solid = regionSolidDiagnosticsV5At(body.solid, `${path}.solid`, profile);
    const tessellation = tessellationDiagnosticsV5At(body.tessellation, `${path}.tessellation`, mesh);
    assertMeshWithinSolid(mesh, solid, `${path}.mesh`);
    return {
      bodyId,
      seedFeatureId,
      lastFeatureId,
      appliedFeatureIds: orderedAppliedFeatureIds,
      sourceSketchIds,
      profile,
      solid,
      tessellation,
      mesh,
    };
  });
  if (appliedIds.size !== featureResults.length) {
    fail('invalid-reference', 'Every feature result must appear in exactly one final body lineage.', '$.result.featureResults');
  }
  for (let index = 0; index < featureResults.length; index += 1) {
    const entry = featureResults[index];
    if (!bodyIds.has(entry.bodyId)) {
      fail('missing-reference', `Feature result references missing final body '${entry.bodyId}'.`, `$.result.featureResults[${index}].bodyId`, entry.bodyId);
    }
  }
  return {
    protocolVersion: 6,
    requestId,
    ok: true,
    result: { type: 'document-evaluated', solvedSketches, featureResults, bodies },
  };
}

export function parseEngineResponseV6Json(input: string): EngineResponseV6 {
  let value: unknown;
  try {
    value = JSON.parse(input) as unknown;
  } catch (error: unknown) {
    return fail(
      'invalid-json',
      `Response is not valid JSON: ${error instanceof Error ? error.message : 'Unknown JSON parsing failure.'}`,
      '$',
    );
  }
  return parseEngineResponseV6(value);
}

function diagnosticProjection(sketch: SketchV3): SketchV1 {
  const constraints: SketchConstraintV1[] = sketch.constraints.map((constraint) => {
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
      return fail('missing-reference', `Constraint '${constraint.id}' references missing line '${lineId}'.`);
    }
    return {
      type: 'distance',
      id: constraint.id,
      first: { entityId: line.id, point: 'start' },
      second: { entityId: line.id, point: 'end' },
      value: Math.hypot(line.end.x - line.start.x, line.end.y - line.start.y),
    };
  });
  return {
    id: sketch.id,
    name: sketch.name,
    plane: sketch.plane,
    entities: structuredClone(sketch.entities),
    constraints,
  };
}

export function parseEngineRequestV7(value: unknown): EngineRequestV7 {
  const request = objectAt(value, '$');
  if (request.protocolVersion !== 7) {
    fail(
      'unsupported-protocol-version',
      `Protocol version '${String(request.protocolVersion)}' is unsupported; expected version 7.`,
      '$.protocolVersion',
    );
  }
  strictKeys(request, ['protocolVersion', 'requestId', 'command'], '$');
  const requestId = idAt(request.requestId, '$.requestId');
  const command = objectAt(request.command, '$.command');
  strictKeys(command, ['type', 'document'], '$.command');
  if (command.type !== 'evaluate-document') {
    fail('unsupported-command', `Command '${String(command.type)}' is unsupported.`, '$.command.type');
  }
  return {
    protocolVersion: 7,
    requestId,
    command: {
      type: 'evaluate-document',
      document: validateCadDocumentV3At(command.document, '$.command.document'),
    },
  };
}

export function parseEngineRequestV7Json(input: string): EngineRequestV7 {
  let value: unknown;
  try {
    value = JSON.parse(input) as unknown;
  } catch (error: unknown) {
    return fail(
      'invalid-json',
      `Request is not valid JSON: ${error instanceof Error ? error.message : 'Unknown JSON parsing failure.'}`,
      '$',
    );
  }
  return parseEngineRequestV7(value);
}

export function parseEngineResponseV7(value: unknown): EngineResponseV7 {
  const response = objectAt(value, '$');
  if (response.protocolVersion !== 7) {
    fail(
      'unsupported-protocol-version',
      `Protocol version '${String(response.protocolVersion)}' is unsupported; expected version 7.`,
      '$.protocolVersion',
    );
  }
  const requestId = stringAt(response.requestId, '$.requestId');
  if (response.ok === false) {
    strictKeys(response, ['protocolVersion', 'requestId', 'ok', 'error'], '$');
    return {
      protocolVersion: 7,
      requestId,
      ok: false,
      error: engineErrorV6At(response.error, '$.error'),
    };
  }
  if (response.ok !== true) {
    fail('invalid-request', "Response field 'ok' must be a boolean.", '$.ok');
  }
  strictKeys(response, ['protocolVersion', 'requestId', 'ok', 'result'], '$');
  const result = objectAt(response.result, '$.result');
  strictKeys(result, ['type', 'solvedSketches', 'featureResults', 'bodies'], '$.result');
  if (result.type !== 'document-evaluated') {
    fail('invalid-request', `Unknown protocol v7 result '${String(result.type)}'.`, '$.result.type');
  }
  const solvedSketchIds = new Set<string>();
  const solvedSketches = arrayAt(result.solvedSketches, '$.result.solvedSketches').map(
    (entryValue, index) => {
      const path = `$.result.solvedSketches[${index}]`;
      const entry = objectAt(entryValue, path);
      strictKeys(entry, ['sketchId', 'solvedSketch', 'solver'], path);
      const sketchId = idAt(entry.sketchId, `${path}.sketchId`);
      if (solvedSketchIds.has(sketchId)) {
        fail('duplicate-id', `Solved sketch '${sketchId}' is duplicated.`, `${path}.sketchId`, sketchId);
      }
      solvedSketchIds.add(sketchId);
      const solvedSketch = solvedSketchV3At(entry.solvedSketch, `${path}.solvedSketch`);
      if (solvedSketch.id !== sketchId) {
        fail('invalid-reference', 'Solved sketch ID must match sketchId.', `${path}.solvedSketch.id`, solvedSketch.id);
      }
      const solver = entry.solver === undefined
        ? undefined
        : solverDiagnosticsAt(entry.solver, `${path}.solver`, solvedSketch);
      if ((solvedSketch.constraints.length === 0) !== (solver === undefined)) {
        fail('invalid-request', 'Solver diagnostics presence must match constrained source.', `${path}.solver`);
      }
      return { sketchId, solvedSketch, ...(solver === undefined ? {} : { solver }) };
    },
  );

  const common = parseEngineResponseV6({
    protocolVersion: 6,
    requestId,
    ok: true,
    result: {
      type: 'document-evaluated',
      solvedSketches: solvedSketches.map((entry) => ({
        sketchId: entry.sketchId,
        solvedSketch: diagnosticProjection(entry.solvedSketch),
        ...(entry.solver === undefined ? {} : { solver: entry.solver }),
      })),
      featureResults: result.featureResults,
      bodies: result.bodies,
    },
  });
  if (!common.ok) {
    return fail('invalid-request', 'Protocol v7 success failed shared feature-history validation.');
  }
  return {
    protocolVersion: 7,
    requestId,
    ok: true,
    result: {
      type: 'document-evaluated',
      solvedSketches,
      featureResults: common.result.featureResults,
      bodies: common.result.bodies,
    },
  };
}

export function parseEngineResponseV7Json(input: string): EngineResponseV7 {
  let value: unknown;
  try {
    value = JSON.parse(input) as unknown;
  } catch (error: unknown) {
    return fail(
      'invalid-json',
      `Response is not valid JSON: ${error instanceof Error ? error.message : 'Unknown JSON parsing failure.'}`,
      '$',
    );
  }
  return parseEngineResponseV7(value);
}

export function parseEngineRequestV8(value: unknown): EngineRequestV8 {
  const request = objectAt(value, '$');
  if (request.protocolVersion !== 8) {
    fail(
      'unsupported-protocol-version',
      `Protocol version '${String(request.protocolVersion)}' is unsupported; expected version 8.`,
      '$.protocolVersion',
    );
  }
  strictKeys(request, ['protocolVersion', 'requestId', 'command'], '$');
  const requestId = idAt(request.requestId, '$.requestId');
  const command = objectAt(request.command, '$.command');
  strictKeys(command, ['type', 'document'], '$.command');
  if (command.type !== 'evaluate-document') {
    fail('unsupported-command', `Command '${String(command.type)}' is unsupported.`, '$.command.type');
  }
  return {
    protocolVersion: 8,
    requestId,
    command: {
      type: 'evaluate-document',
      document: validateCadDocumentV4At(command.document, '$.command.document'),
    },
  };
}

export function parseEngineRequestV8Json(input: string): EngineRequestV8 {
  let value: unknown;
  try {
    value = JSON.parse(input) as unknown;
  } catch (error: unknown) {
    return fail(
      'invalid-json',
      `Request is not valid JSON: ${error instanceof Error ? error.message : 'Unknown JSON parsing failure.'}`,
      '$',
    );
  }
  return parseEngineRequestV8(value);
}

export function parseEngineResponseV8(value: unknown): EngineResponseV8 {
  const response = objectAt(value, '$');
  if (response.protocolVersion !== 8) {
    fail(
      'unsupported-protocol-version',
      `Protocol version '${String(response.protocolVersion)}' is unsupported; expected version 8.`,
      '$.protocolVersion',
    );
  }
  const requestId = stringAt(response.requestId, '$.requestId');
  if (response.ok === false) {
    strictKeys(response, ['protocolVersion', 'requestId', 'ok', 'error'], '$');
    return {
      protocolVersion: 8,
      requestId,
      ok: false,
      error: engineErrorV6At(response.error, '$.error'),
    };
  }
  if (response.ok !== true) {
    fail('invalid-request', "Response field 'ok' must be a boolean.", '$.ok');
  }
  strictKeys(response, ['protocolVersion', 'requestId', 'ok', 'result'], '$');
  const result = objectAt(response.result, '$.result');
  strictKeys(result, ['type', 'solvedSketches', 'featureResults', 'bodies'], '$.result');
  if (result.type !== 'document-evaluated') {
    fail('invalid-request', `Unknown protocol v8 result '${String(result.type)}'.`, '$.result.type');
  }

  const solvedSketchIds = new Set<string>();
  const solvedSketches = arrayAt(result.solvedSketches, '$.result.solvedSketches').map(
    (entryValue, index) => {
      const path = `$.result.solvedSketches[${index}]`;
      const entry = objectAt(entryValue, path);
      strictKeys(entry, ['sketchId', 'solvedSketch', 'solver'], path);
      const sketchId = idAt(entry.sketchId, `${path}.sketchId`);
      if (solvedSketchIds.has(sketchId)) {
        fail('duplicate-id', `Solved sketch '${sketchId}' is duplicated.`, `${path}.sketchId`, sketchId);
      }
      solvedSketchIds.add(sketchId);
      const solvedSketch = solvedSketchV4At(entry.solvedSketch, `${path}.solvedSketch`);
      if (solvedSketch.id !== sketchId) {
        fail('invalid-reference', 'Solved sketch ID must match sketchId.', `${path}.solvedSketch.id`, solvedSketch.id);
      }
      const solver = entry.solver === undefined
        ? undefined
        : solverDiagnosticsV8At(entry.solver, `${path}.solver`, solvedSketch);
      if ((solvedSketch.constraints.length === 0) !== (solver === undefined)) {
        fail('invalid-request', 'Solver diagnostics presence must match constrained source.', `${path}.solver`);
      }
      return { sketchId, solvedSketch, ...(solver === undefined ? {} : { solver }) };
    },
  );

  const common = parseEngineResponseV6({
    protocolVersion: 6,
    requestId,
    ok: true,
    result: {
      type: 'document-evaluated',
      solvedSketches: solvedSketches.map((entry) => ({
        sketchId: entry.sketchId,
        solvedSketch: {
          id: entry.solvedSketch.id,
          name: entry.solvedSketch.name,
          plane: entry.solvedSketch.plane,
          entities: structuredClone(entry.solvedSketch.entities),
          constraints: [],
        },
      })),
      featureResults: result.featureResults,
      bodies: result.bodies,
    },
  });
  if (!common.ok) {
    return fail('invalid-request', 'Protocol v8 success failed shared feature-history validation.');
  }
  return {
    protocolVersion: 8,
    requestId,
    ok: true,
    result: {
      type: 'document-evaluated',
      solvedSketches,
      featureResults: common.result.featureResults,
      bodies: common.result.bodies,
    },
  };
}

export function parseEngineResponseV8Json(input: string): EngineResponseV8 {
  let value: unknown;
  try {
    value = JSON.parse(input) as unknown;
  } catch (error: unknown) {
    return fail(
      'invalid-json',
      `Response is not valid JSON: ${error instanceof Error ? error.message : 'Unknown JSON parsing failure.'}`,
      '$',
    );
  }
  return parseEngineResponseV8(value);
}

function valuesExactlyEqual(left: unknown, right: unknown): boolean {
  // JSON has one zero representation, so a submitted -0 reaches the native
  // engine as 0. Treat those wire-equivalent finite values as identical.
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left)
      && Array.isArray(right)
      && left.length === right.length
      && left.every((value, index) => valuesExactlyEqual(value, right[index]));
  }
  if (
    typeof left !== 'object'
    || left === null
    || typeof right !== 'object'
    || right === null
  ) {
    return false;
  }
  const leftRecord = left as UnknownObject;
  const rightRecord = right as UnknownObject;
  const leftKeys = Object.keys(leftRecord);
  const rightKeys = Object.keys(rightRecord);
  return leftKeys.length === rightKeys.length
    && leftKeys.every(
      (key) => Object.prototype.hasOwnProperty.call(rightRecord, key)
        && valuesExactlyEqual(leftRecord[key], rightRecord[key]),
    );
}

function firstExactMismatch(
  left: unknown,
  right: unknown,
  path: string,
): { path: string; source: unknown; result: unknown } | undefined {
  if (left === right) return undefined;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
      return { path, source: left, result: right };
    }
    for (let index = 0; index < left.length; index += 1) {
      const mismatch = firstExactMismatch(left[index], right[index], `${path}[${index}]`);
      if (mismatch !== undefined) return mismatch;
    }
    return undefined;
  }
  if (
    typeof left !== 'object'
    || left === null
    || typeof right !== 'object'
    || right === null
  ) {
    return { path, source: left, result: right };
  }
  const leftRecord = left as UnknownObject;
  const rightRecord = right as UnknownObject;
  const keys = new Set([...Object.keys(leftRecord), ...Object.keys(rightRecord)]);
  for (const key of keys) {
    if (
      !Object.prototype.hasOwnProperty.call(leftRecord, key)
      || !Object.prototype.hasOwnProperty.call(rightRecord, key)
    ) {
      return { path: `${path}.${key}`, source: leftRecord[key], result: rightRecord[key] };
    }
    const mismatch = firstExactMismatch(leftRecord[key], rightRecord[key], `${path}.${key}`);
    if (mismatch !== undefined) return mismatch;
  }
  return undefined;
}

type SourcePointRole = 'start' | 'end' | 'center';

interface SourcePointMember {
  entityIndex: number;
  entityId: string;
  entityType: SketchEntityV1['type'];
  role: SourcePointRole;
  source: Point2V1;
}

interface SourcePointGroup {
  source: Point2V1;
  members: SourcePointMember[];
  participating: boolean;
  fixedTarget?: Point2V1;
  fixedConstraintId?: string;
}

function wireNumber(value: number): number {
  return value === 0 ? 0 : value;
}

function wirePoint(point: Point2V1): Point2V1 {
  return { x: wireNumber(point.x), y: wireNumber(point.y) };
}

function wirePointsEqual(left: Point2V1, right: Point2V1): boolean {
  return wireNumber(left.x) === wireNumber(right.x)
    && wireNumber(left.y) === wireNumber(right.y);
}

function pointReferenceKey(entityId: string, role: SourcePointRole): string {
  return `${entityId}\u0000${role}`;
}

function entityPoint(entity: SketchEntityV1, role: SourcePointRole): Point2V1 {
  if (entity.type === 'line') return role === 'start' ? entity.start : entity.end;
  return entity.center;
}

function sourcePointAuthority(
  sketch: SketchV3 | SketchV4,
  sketchPath: string,
): SourcePointGroup[] {
  const groups: SourcePointGroup[] = [];
  const endpointGroups = new Map<number, Map<number, number>>();
  const referenceGroups = new Map<string, number>();

  const addMember = (
    entityIndex: number,
    entity: SketchEntityV1,
    role: SourcePointRole,
    sourcePoint: Point2V1,
    shareLineEndpoint: boolean,
  ) => {
    const source = wirePoint(sourcePoint);
    let groupIndex: number | undefined;
    if (shareLineEndpoint) {
      let byY = endpointGroups.get(source.x);
      if (byY === undefined) {
        byY = new Map<number, number>();
        endpointGroups.set(source.x, byY);
      }
      groupIndex = byY.get(source.y);
      if (groupIndex === undefined) {
        groupIndex = groups.length;
        groups.push({ source, members: [], participating: false });
        byY.set(source.y, groupIndex);
      }
    } else {
      groupIndex = groups.length;
      groups.push({ source, members: [], participating: false });
    }
    groups[groupIndex].members.push({
      entityIndex,
      entityId: entity.id,
      entityType: entity.type,
      role,
      source,
    });
    referenceGroups.set(pointReferenceKey(entity.id, role), groupIndex);
  };

  sketch.entities.forEach((entity, entityIndex) => {
    if (entity.type === 'line') {
      addMember(entityIndex, entity, 'start', entity.start, true);
      addMember(entityIndex, entity, 'end', entity.end, true);
    } else {
      addMember(entityIndex, entity, 'center', entity.center, false);
    }
  });

  const groupForReference = (
    entityId: string,
    role: SourcePointRole,
    constraintPath: string,
  ): SourcePointGroup => {
    const groupIndex = referenceGroups.get(pointReferenceKey(entityId, role));
    if (groupIndex === undefined) {
      return fail(
        'invalid-reference',
        `Constraint point '${entityId}.${role}' has no source point group.`,
        constraintPath,
        entityId,
      );
    }
    return groups[groupIndex];
  };
  const markPoint = (entityId: string, role: SourcePointRole, constraintPath: string) => {
    groupForReference(entityId, role, constraintPath).participating = true;
  };
  const markLine = (lineId: string, constraintPath: string) => {
    markPoint(lineId, 'start', constraintPath);
    markPoint(lineId, 'end', constraintPath);
  };

  sketch.constraints.forEach((constraint, constraintIndex) => {
    const constraintPath = `${sketchPath}.constraints[${constraintIndex}]`;
    if (constraint.type === 'distance') {
      markPoint(constraint.first.entityId, constraint.first.point, `${constraintPath}.first`);
      markPoint(constraint.second.entityId, constraint.second.point, `${constraintPath}.second`);
    } else if (constraint.type === 'fixed-point') {
      const group = groupForReference(
        constraint.point.entityId,
        constraint.point.point,
        `${constraintPath}.point`,
      );
      const target = wirePoint(constraint.position);
      if (group.fixedTarget !== undefined && !wirePointsEqual(group.fixedTarget, target)) {
        fail(
          'invalid-reference',
          `Fixed-point constraints '${group.fixedConstraintId}' and '${constraint.id}' conflict for one exact source point group.`,
          `${constraintPath}.position`,
          constraint.id,
        );
      }
      group.participating = true;
      group.fixedTarget = target;
      group.fixedConstraintId ??= constraint.id;
    } else if (constraint.type === 'horizontal' || constraint.type === 'vertical') {
      markLine(constraint.lineId, `${constraintPath}.lineId`);
    } else if (
      constraint.type === 'parallel'
      || constraint.type === 'perpendicular'
      || constraint.type === 'equal-length'
      || constraint.type === 'angle'
    ) {
      markLine(constraint.firstLineId, `${constraintPath}.firstLineId`);
      markLine(constraint.secondLineId, `${constraintPath}.secondLineId`);
    } else if (constraint.type === 'concentric') {
      markPoint(constraint.firstCurveId, 'center', `${constraintPath}.firstCurveId`);
      markPoint(constraint.secondCurveId, 'center', `${constraintPath}.secondCurveId`);
    }
  });

  return groups;
}

function correlateSolvedPointAuthority(
  sourceSketch: SketchV3 | SketchV4,
  solvedSketch: SketchV3 | SketchV4,
  sketchPath: string,
): number {
  const groups = sourcePointAuthority(sourceSketch, `${sketchPath}.solvedSketch`);
  for (const group of groups) {
    const [firstMember] = group.members;
    const firstResult = wirePoint(entityPoint(
      solvedSketch.entities[firstMember.entityIndex],
      firstMember.role,
    ));
    for (const member of group.members.slice(1)) {
      const memberResult = wirePoint(entityPoint(
        solvedSketch.entities[member.entityIndex],
        member.role,
      ));
      if (!wirePointsEqual(firstResult, memberResult)) {
        fail(
          'invalid-reference',
          `Solved source point group containing '${firstMember.entityId}.${firstMember.role}' split at '${member.entityId}.${member.role}'.`,
          `${sketchPath}.solvedSketch.entities[${member.entityIndex}].${member.role}`,
          member.entityId,
        );
      }
    }
    if (group.fixedTarget !== undefined && !wirePointsEqual(firstResult, group.fixedTarget)) {
      fail(
        'invalid-reference',
        `Solved fixed-point group does not equal target from constraint '${group.fixedConstraintId}'.`,
        `${sketchPath}.solvedSketch.entities[${firstMember.entityIndex}].${firstMember.role}`,
        group.fixedConstraintId,
      );
    }
    if (!group.participating && !wirePointsEqual(firstResult, group.source)) {
      fail(
        'invalid-reference',
        `Solved point '${firstMember.entityId}.${firstMember.role}' changed without participating in a submitted constraint.`,
        `${sketchPath}.solvedSketch.entities[${firstMember.entityIndex}].${firstMember.role}`,
        firstMember.entityId,
      );
    }
  }
  return groups.length;
}

/**
 * Correlate a structurally valid protocol-v7 result with the exact submitted
 * source. Engine-owned solved coordinates may change; source declarations and
 * ordered feature/body identity may not.
 */
export function correlateDocumentResultV7(
  sourceValue: CadDocumentV3,
  result: DocumentEvaluatedResultV7,
): DocumentEvaluatedResultV7 {
  const source = validateCadDocumentV3(sourceValue);
  if (result.solvedSketches.length !== source.sketches.length) {
    fail(
      'invalid-reference',
      'Protocol v7 must return exactly one solved sketch for every submitted sketch.',
      '$.result.solvedSketches',
    );
  }
  source.sketches.forEach((sourceSketch, sketchIndex) => {
    const entry = result.solvedSketches[sketchIndex];
    const path = `$.result.solvedSketches[${sketchIndex}]`;
    if (entry.sketchId !== sourceSketch.id || entry.solvedSketch.id !== sourceSketch.id) {
      fail(
        'invalid-reference',
        `Solved sketch at position ${sketchIndex} must match submitted sketch '${sourceSketch.id}'.`,
        `${path}.sketchId`,
        sourceSketch.id,
      );
    }
    const solved = entry.solvedSketch;
    if (solved.name !== sourceSketch.name || solved.plane !== sourceSketch.plane) {
      fail(
        'invalid-reference',
        `Solved sketch '${sourceSketch.id}' changed its source name or plane.`,
        `${path}.solvedSketch`,
        sourceSketch.id,
      );
    }
    if (solved.entities.length !== sourceSketch.entities.length) {
      fail(
        'invalid-reference',
        `Solved sketch '${sourceSketch.id}' changed its entity count.`,
        `${path}.solvedSketch.entities`,
        sourceSketch.id,
      );
    }
    sourceSketch.entities.forEach((sourceEntity, entityIndex) => {
      const solvedEntity = solved.entities[entityIndex];
      const entityPath = `${path}.solvedSketch.entities[${entityIndex}]`;
      if (solvedEntity.id !== sourceEntity.id || solvedEntity.type !== sourceEntity.type) {
        fail(
          'invalid-reference',
          `Solved entity at position ${entityIndex} must preserve '${sourceEntity.id}' and type '${sourceEntity.type}'.`,
          entityPath,
          sourceEntity.id,
        );
      }
      if (
        sourceEntity.type === 'circle'
        && solvedEntity.type === 'circle'
        && solvedEntity.radius !== sourceEntity.radius
      ) {
        fail('invalid-reference', `Solved circle '${sourceEntity.id}' changed its radius.`, `${entityPath}.radius`, sourceEntity.id);
      }
      if (
        sourceEntity.type === 'arc'
        && solvedEntity.type === 'arc'
        && (
          solvedEntity.radius !== sourceEntity.radius
          || solvedEntity.startAngle !== sourceEntity.startAngle
          || solvedEntity.endAngle !== sourceEntity.endAngle
        )
      ) {
        fail('invalid-reference', `Solved arc '${sourceEntity.id}' changed its radius or angles.`, entityPath, sourceEntity.id);
      }
    });
    const expectedPointGroupCount = correlateSolvedPointAuthority(sourceSketch, solved, path);
    const constraintMismatch = firstExactMismatch(
      sourceSketch.constraints,
      solved.constraints,
      `${path}.solvedSketch.constraints`,
    );
    if (constraintMismatch !== undefined) {
      fail(
        'invalid-reference',
        `Solved sketch '${sourceSketch.id}' changed a constraint declaration at '${constraintMismatch.path}': submitted ${JSON.stringify(constraintMismatch.source)}, received ${JSON.stringify(constraintMismatch.result)}.`,
        constraintMismatch.path,
        sourceSketch.id,
      );
    }
    const expectsDiagnostics = sourceSketch.constraints.length > 0;
    if (expectsDiagnostics !== (entry.solver !== undefined)) {
      fail(
        'invalid-request',
        expectsDiagnostics
          ? `Constrained sketch '${sourceSketch.id}' is missing solver diagnostics.`
          : `Unconstrained sketch '${sourceSketch.id}' unexpectedly includes solver diagnostics.`,
        `${path}.solver`,
        sourceSketch.id,
      );
    }
    if (entry.solver !== undefined) {
      if (entry.solver.pointGroupCount !== expectedPointGroupCount) {
        fail(
          'invalid-reference',
          `Solver point-group count for sketch '${sourceSketch.id}' does not match submitted source authority.`,
          `${path}.solver.pointGroupCount`,
          sourceSketch.id,
        );
      }
    }
  });

  if (result.featureResults.length !== source.features.length) {
    fail(
      'invalid-reference',
      'Protocol v7 feature-result count must match submitted feature count.',
      '$.result.featureResults',
    );
  }
  const lineages = new Map<string, { appliedFeatureIds: string[]; sourceSketchIds: string[] }>();
  const seedOrder: string[] = [];
  source.features.forEach((feature, historyPosition) => {
    const bodyId = feature.operation === 'new-body' ? feature.id : feature.targetBodyId as string;
    const expectedEffect = feature.operation === 'new-body' ? 'created' : 'modified';
    const featureResult = result.featureResults[historyPosition];
    if (
      featureResult.featureId !== feature.id
      || featureResult.operation !== feature.operation
      || featureResult.bodyId !== bodyId
      || featureResult.effect !== expectedEffect
      || featureResult.historyPosition !== historyPosition
    ) {
      fail(
        'invalid-reference',
        `Protocol v7 feature result at position ${historyPosition} does not match submitted feature '${feature.id}'.`,
        `$.result.featureResults[${historyPosition}]`,
        feature.id,
      );
    }
    if (feature.operation === 'new-body') {
      seedOrder.push(bodyId);
      lineages.set(bodyId, {
        appliedFeatureIds: [feature.id],
        sourceSketchIds: [feature.sketchId],
      });
      return;
    }
    const lineage = lineages.get(bodyId);
    if (lineage === undefined) {
      fail(
        'invalid-reference',
        `Submitted feature '${feature.id}' targets unknown body '${bodyId}'.`,
        `$.features[${historyPosition}].targetBodyId`,
        bodyId,
      );
    }
    lineage.appliedFeatureIds.push(feature.id);
    lineage.sourceSketchIds.push(feature.sketchId);
  });

  if (result.bodies.length !== seedOrder.length) {
    fail(
      'invalid-reference',
      'Protocol v7 final-body count must match submitted seed lineages.',
      '$.result.bodies',
    );
  }
  seedOrder.forEach((bodyId, bodyIndex) => {
    const body = result.bodies[bodyIndex];
    const lineage = lineages.get(bodyId) as {
      appliedFeatureIds: string[];
      sourceSketchIds: string[];
    };
    const lastFeatureId = lineage.appliedFeatureIds[lineage.appliedFeatureIds.length - 1];
    if (
      body.bodyId !== bodyId
      || body.seedFeatureId !== bodyId
      || body.lastFeatureId !== lastFeatureId
      || !valuesExactlyEqual(body.appliedFeatureIds, lineage.appliedFeatureIds)
      || !valuesExactlyEqual(body.sourceSketchIds, lineage.sourceSketchIds)
      || body.mesh.sourceFeatureId !== lastFeatureId
    ) {
      fail(
        'invalid-reference',
        `Protocol v7 final body at position ${bodyIndex} does not match seed lineage '${bodyId}'.`,
        `$.result.bodies[${bodyIndex}]`,
        bodyId,
      );
    }
  });
  return result;
}

function solvedCurveRadius(sketch: SketchV4, curveId: string, path: string): number {
  const entity = sketch.entities.find((candidate) => candidate.id === curveId);
  if (entity?.type !== 'circle' && entity?.type !== 'arc') {
    return fail('invalid-reference', `Solved curve '${curveId}' is missing.`, path, curveId);
  }
  return wireNumber(entity.radius);
}

function solvedCurveCenter(sketch: SketchV4, curveId: string, path: string): Point2V1 {
  const entity = sketch.entities.find((candidate) => candidate.id === curveId);
  if (entity?.type !== 'circle' && entity?.type !== 'arc') {
    return fail('invalid-reference', `Solved curve '${curveId}' is missing.`, path, curveId);
  }
  return wirePoint(entity.center);
}

function correlateSolvedScalarAuthority(
  sourceSketch: SketchV4,
  solvedSketch: SketchV4,
  sketchPath: string,
): number {
  const sourceCurves = sourceSketch.entities
    .map((entity, entityIndex) => ({ entity, entityIndex }))
    .filter(
      (entry): entry is {
        entity: CircleEntityV1 | ArcEntityV1;
        entityIndex: number;
      } => entry.entity.type === 'circle' || entry.entity.type === 'arc',
    );
  const curveIndexById = new Map(
    sourceCurves.map(({ entity }, curveIndex) => [entity.id, curveIndex]),
  );
  const parents = sourceCurves.map((_, curveIndex) => curveIndex);
  const findRoot = (curveIndex: number): number => {
    let root = curveIndex;
    while (parents[root] !== root) root = parents[root];
    let current = curveIndex;
    while (parents[current] !== current) {
      const next = parents[current];
      parents[current] = root;
      current = next;
    }
    return root;
  };
  const union = (firstIndex: number, secondIndex: number) => {
    const firstRoot = findRoot(firstIndex);
    const secondRoot = findRoot(secondIndex);
    if (firstRoot !== secondRoot) {
      const root = Math.min(firstRoot, secondRoot);
      parents[firstRoot] = root;
      parents[secondRoot] = root;
    }
  };
  const curveIndex = (curveId: string, path: string): number => {
    const index = curveIndexById.get(curveId);
    if (index === undefined) {
      return fail('invalid-reference', `Source curve '${curveId}' is missing.`, path, curveId);
    }
    return index;
  };
  const directTargets: Array<Array<{ radius: number; constraintId: string }>> = sourceCurves
    .map(() => []);

  sourceSketch.constraints.forEach((constraint, constraintIndex) => {
    const path = `${sketchPath}.solvedSketch.constraints[${constraintIndex}]`;
    if (constraint.type === 'radial-dimension') {
      const radius = wireNumber(constraint.mode === 'radius' ? constraint.value : constraint.value / 2);
      directTargets[curveIndex(constraint.curveId, `${path}.curveId`)]
        .push({ radius, constraintId: constraint.id });
    } else if (constraint.type === 'equal-radius') {
      union(
        curveIndex(constraint.firstCurveId, `${path}.firstCurveId`),
        curveIndex(constraint.secondCurveId, `${path}.secondCurveId`),
      );
    }
  });

  const componentMembers = new Map<number, number[]>();
  sourceCurves.forEach((_, curveIndexValue) => {
    const root = findRoot(curveIndexValue);
    const members = componentMembers.get(root) ?? [];
    members.push(curveIndexValue);
    componentMembers.set(root, members);
  });

  for (const members of componentMembers.values()) {
    const componentTargets = members.flatMap((memberIndex) => directTargets[memberIndex]);
    const firstTarget = componentTargets[0];
    if (firstTarget !== undefined) {
      for (const target of componentTargets.slice(1)) {
        if (wireNumber(target.radius) !== wireNumber(firstTarget.radius)) {
          fail(
            'invalid-reference',
            `Successful result cannot correlate incompatible radial constraints '${firstTarget.constraintId}' and '${target.constraintId}' in one equal-radius component.`,
            `${sketchPath}.solvedSketch.constraints`,
            target.constraintId,
          );
        }
      }
    }

    let expectedRadius = firstTarget?.radius
      ?? wireNumber(sourceCurves[members[0]].entity.radius);
    if (firstTarget === undefined) {
      for (let memberOffset = 1; memberOffset < members.length; memberOffset += 1) {
        const seed = wireNumber(sourceCurves[members[memberOffset]].entity.radius);
        expectedRadius += (seed - expectedRadius) / (memberOffset + 1);
      }
    }
    expectedRadius = wireNumber(expectedRadius);

    for (const memberIndex of members) {
      const { entity, entityIndex } = sourceCurves[memberIndex];
      const resultPath = `${sketchPath}.solvedSketch.entities[${entityIndex}].radius`;
      const resultRadius = solvedCurveRadius(solvedSketch, entity.id, resultPath);
      if (resultRadius !== expectedRadius) {
        fail(
          'invalid-reference',
          firstTarget === undefined
            ? `Solved radius for '${entity.id}' does not equal the source-order incremental mean required for its equal-radius component.`
            : `Solved radius for '${entity.id}' does not equal component target from constraint '${firstTarget.constraintId}'.`,
          resultPath,
          firstTarget?.constraintId ?? entity.id,
        );
      }
    }
  }

  sourceSketch.constraints.forEach((constraint, constraintIndex) => {
    const path = `${sketchPath}.solvedSketch.constraints[${constraintIndex}]`;
    if (constraint.type === 'equal-radius') {
      const first = solvedCurveRadius(solvedSketch, constraint.firstCurveId, `${path}.firstCurveId`);
      const second = solvedCurveRadius(solvedSketch, constraint.secondCurveId, `${path}.secondCurveId`);
      if (first !== second) {
        fail(
          'invalid-reference',
          `Solved equal-radius constraint '${constraint.id}' returned unequal radii.`,
          path,
          constraint.id,
        );
      }
    } else if (constraint.type === 'concentric') {
      const first = solvedCurveCenter(solvedSketch, constraint.firstCurveId, `${path}.firstCurveId`);
      const second = solvedCurveCenter(solvedSketch, constraint.secondCurveId, `${path}.secondCurveId`);
      if (!wirePointsEqual(first, second)) {
        fail(
          'invalid-reference',
          `Solved concentric constraint '${constraint.id}' returned distinct centers.`,
          path,
          constraint.id,
        );
      }
    }
  });
  return sourceCurves.length;
}

/**
 * Correlate a structurally valid protocol-v8 result with the exact submitted
 * document-v4 source. Point and radius values may change only under submitted
 * constraint authority; declarations and ordered feature/body identity may not.
 */
export function correlateDocumentResultV8(
  sourceValue: CadDocumentV4,
  result: DocumentEvaluatedResultV8,
): DocumentEvaluatedResultV8 {
  const source = validateCadDocumentV4(sourceValue);
  if (result.solvedSketches.length !== source.sketches.length) {
    fail(
      'invalid-reference',
      'Protocol v8 must return exactly one solved sketch for every submitted sketch.',
      '$.result.solvedSketches',
    );
  }
  source.sketches.forEach((sourceSketch, sketchIndex) => {
    const entry = result.solvedSketches[sketchIndex];
    const path = `$.result.solvedSketches[${sketchIndex}]`;
    if (entry.sketchId !== sourceSketch.id || entry.solvedSketch.id !== sourceSketch.id) {
      fail(
        'invalid-reference',
        `Solved sketch at position ${sketchIndex} must match submitted sketch '${sourceSketch.id}'.`,
        `${path}.sketchId`,
        sourceSketch.id,
      );
    }
    const solved = entry.solvedSketch;
    if (solved.name !== sourceSketch.name || solved.plane !== sourceSketch.plane) {
      fail(
        'invalid-reference',
        `Solved sketch '${sourceSketch.id}' changed its source name or plane.`,
        `${path}.solvedSketch`,
        sourceSketch.id,
      );
    }
    if (solved.entities.length !== sourceSketch.entities.length) {
      fail(
        'invalid-reference',
        `Solved sketch '${sourceSketch.id}' changed its entity count.`,
        `${path}.solvedSketch.entities`,
        sourceSketch.id,
      );
    }
    sourceSketch.entities.forEach((sourceEntity, entityIndex) => {
      const solvedEntity = solved.entities[entityIndex];
      const entityPath = `${path}.solvedSketch.entities[${entityIndex}]`;
      if (solvedEntity.id !== sourceEntity.id || solvedEntity.type !== sourceEntity.type) {
        fail(
          'invalid-reference',
          `Solved entity at position ${entityIndex} must preserve '${sourceEntity.id}' and type '${sourceEntity.type}'.`,
          entityPath,
          sourceEntity.id,
        );
      }
      if (
        sourceEntity.type === 'arc'
        && solvedEntity.type === 'arc'
        && (
          wireNumber(solvedEntity.startAngle) !== wireNumber(sourceEntity.startAngle)
          || wireNumber(solvedEntity.endAngle) !== wireNumber(sourceEntity.endAngle)
        )
      ) {
        fail(
          'invalid-reference',
          `Solved arc '${sourceEntity.id}' changed its submitted angles.`,
          entityPath,
          sourceEntity.id,
        );
      }
    });
    const expectedPointGroupCount = correlateSolvedPointAuthority(sourceSketch, solved, path);
    const expectedScalarGroupCount = correlateSolvedScalarAuthority(sourceSketch, solved, path);
    const constraintMismatch = firstExactMismatch(
      sourceSketch.constraints,
      solved.constraints,
      `${path}.solvedSketch.constraints`,
    );
    if (constraintMismatch !== undefined) {
      fail(
        'invalid-reference',
        `Solved sketch '${sourceSketch.id}' changed a constraint declaration at '${constraintMismatch.path}': submitted ${JSON.stringify(constraintMismatch.source)}, received ${JSON.stringify(constraintMismatch.result)}.`,
        constraintMismatch.path,
        sourceSketch.id,
      );
    }
    const expectsDiagnostics = sourceSketch.constraints.length > 0;
    if (expectsDiagnostics !== (entry.solver !== undefined)) {
      fail(
        'invalid-request',
        expectsDiagnostics
          ? `Constrained sketch '${sourceSketch.id}' is missing solver diagnostics.`
          : `Unconstrained sketch '${sourceSketch.id}' unexpectedly includes solver diagnostics.`,
        `${path}.solver`,
        sourceSketch.id,
      );
    }
    if (entry.solver !== undefined) {
      if (entry.solver.pointGroupCount !== expectedPointGroupCount) {
        fail(
          'invalid-reference',
          `Solver point-group count for sketch '${sourceSketch.id}' does not match submitted source authority.`,
          `${path}.solver.pointGroupCount`,
          sourceSketch.id,
        );
      }
      if (entry.solver.scalarGroupCount !== expectedScalarGroupCount) {
        fail(
          'invalid-reference',
          `Solver scalar-group count for sketch '${sourceSketch.id}' does not match submitted radius authority.`,
          `${path}.solver.scalarGroupCount`,
          sourceSketch.id,
        );
      }
    }
  });

  if (result.featureResults.length !== source.features.length) {
    fail(
      'invalid-reference',
      'Protocol v8 feature-result count must match submitted feature count.',
      '$.result.featureResults',
    );
  }
  const lineages = new Map<string, { appliedFeatureIds: string[]; sourceSketchIds: string[] }>();
  const seedOrder: string[] = [];
  source.features.forEach((feature, historyPosition) => {
    const bodyId = feature.operation === 'new-body' ? feature.id : feature.targetBodyId as string;
    const expectedEffect = feature.operation === 'new-body' ? 'created' : 'modified';
    const featureResult = result.featureResults[historyPosition];
    if (
      featureResult.featureId !== feature.id
      || featureResult.operation !== feature.operation
      || featureResult.bodyId !== bodyId
      || featureResult.effect !== expectedEffect
      || featureResult.historyPosition !== historyPosition
    ) {
      fail(
        'invalid-reference',
        `Protocol v8 feature result at position ${historyPosition} does not match submitted feature '${feature.id}'.`,
        `$.result.featureResults[${historyPosition}]`,
        feature.id,
      );
    }
    if (feature.operation === 'new-body') {
      seedOrder.push(bodyId);
      lineages.set(bodyId, {
        appliedFeatureIds: [feature.id],
        sourceSketchIds: [feature.sketchId],
      });
      return;
    }
    const lineage = lineages.get(bodyId);
    if (lineage === undefined) {
      fail(
        'invalid-reference',
        `Submitted feature '${feature.id}' targets unknown body '${bodyId}'.`,
        `$.features[${historyPosition}].targetBodyId`,
        bodyId,
      );
    }
    lineage.appliedFeatureIds.push(feature.id);
    lineage.sourceSketchIds.push(feature.sketchId);
  });

  if (result.bodies.length !== seedOrder.length) {
    fail(
      'invalid-reference',
      'Protocol v8 final-body count must match submitted seed lineages.',
      '$.result.bodies',
    );
  }
  seedOrder.forEach((bodyId, bodyIndex) => {
    const body = result.bodies[bodyIndex];
    const lineage = lineages.get(bodyId) as {
      appliedFeatureIds: string[];
      sourceSketchIds: string[];
    };
    const lastFeatureId = lineage.appliedFeatureIds[lineage.appliedFeatureIds.length - 1];
    if (
      body.bodyId !== bodyId
      || body.seedFeatureId !== bodyId
      || body.lastFeatureId !== lastFeatureId
      || !valuesExactlyEqual(body.appliedFeatureIds, lineage.appliedFeatureIds)
      || !valuesExactlyEqual(body.sourceSketchIds, lineage.sourceSketchIds)
      || body.mesh.sourceFeatureId !== lastFeatureId
    ) {
      fail(
        'invalid-reference',
        `Protocol v8 final body at position ${bodyIndex} does not match seed lineage '${bodyId}'.`,
        `$.result.bodies[${bodyIndex}]`,
        bodyId,
      );
    }
  });
  return result;
}


function constraintV5At(value: unknown, path: string, ids: Set<string>): SketchConstraintV5 {
  const c = objectAt(value, path);
  if (c.type !== 'coincident' && c.type !== 'point-on-line' && c.type !== 'point-on-circle') return constraintV4At(value, path, ids);
  const id = idAt(c.id, `${path}.id`); registerId(ids, id, `${path}.id`);
  if (c.type === 'coincident') {
    strictKeys(c, ['type','id','first','second'], path);
    return {type: c.type, id, first: entityPointAt(c.first, `${path}.first`), second: entityPointAt(c.second, `${path}.second`)};
  }
  if (c.type === 'point-on-line') {
    strictKeys(c, ['type','id','point','lineId'], path);
    return {type: c.type, id, point: entityPointAt(c.point, `${path}.point`), lineId: idAt(c.lineId, `${path}.lineId`)};
  }
  strictKeys(c, ['type','id','point','circleId'], path);
  return {type: c.type, id, point: entityPointAt(c.point, `${path}.point`), circleId: idAt(c.circleId, `${path}.circleId`)};
}
function sketchV5At(
  value: unknown,
  path: string,
  ids: Set<string>,
  entityOwners: Map<string, { sketchId: string; type: SketchEntityV1['type'] }>,
): SketchV5 {
  const sketch = objectAt(value, path);
  strictKeys(sketch, ['id', 'name', 'plane', 'entities', 'constraints'], path);
  const id = idAt(sketch.id, `${path}.id`);
  registerId(ids, id, `${path}.id`);
  if (sketch.plane !== 'xy') {
    fail(
      'unsupported-plane',
      `Sketch plane '${String(sketch.plane)}' is unsupported; v5 supports only 'xy'.`,
      `${path}.plane`,
    );
  }
  return {
    id,
    name: stringAt(sketch.name, `${path}.name`),
    plane: 'xy',
    entities: arrayAt(sketch.entities, `${path}.entities`).map((entity, index) =>
      entityAt(entity, `${path}.entities[${index}]`, ids, id, entityOwners),
    ),
    constraints: arrayAt(sketch.constraints, `${path}.constraints`).map((constraint, index) =>
      constraintV5At(constraint, `${path}.constraints[${index}]`, ids),
    ),
  };
}
function validateCadDocumentV5At(value: unknown, path: string): CadDocumentV5 {
  const document = objectAt(value, path);
  strictKeys(document, ['documentVersion', 'units', 'sketches', 'features'], path);
  if (document.documentVersion !== 5) {
    fail(
      'unsupported-document-version',
      `Document version '${String(document.documentVersion)}' is unsupported; supported version is 5.`,
      `${path}.documentVersion`
    );
  }
  if (document.units !== 'millimeter') {
    fail('invalid-request', "V5 units must be 'millimeter'.", `${path}.units`);
  }
  const ids = new Set<string>();
  const entityOwners = new Map<string, { sketchId: string; type: SketchEntityV1['type'] }>();
  const sketches = arrayAt(document.sketches, `${path}.sketches`).map((sketch, index) =>
    sketchV5At(sketch, `${path}.sketches[${index}]`, ids, entityOwners)
  );
  sketches.forEach((sketch, sketchIndex) => {
    const localKinds = new Map(sketch.entities.map((entity) => [entity.id, entity.type] as const));
    sketch.constraints.forEach((constraint, constraintIndex) => {
      const constraintPath = `${path}.sketches[${sketchIndex}].constraints[${constraintIndex}]`;
      if (constraint.type === 'coincident') {
        validatePointReference(
          constraint.first,
          `${constraintPath}.first`,
          sketch.id,
          localKinds,
          entityOwners
        );
        validatePointReference(
          constraint.second,
          `${constraintPath}.second`,
          sketch.id,
          localKinds,
          entityOwners
        );
        if (valuesExactlyEqual(constraint.first, constraint.second))
          fail(
            'invalid-reference',
            'Coincident requires distinct handles.',
            constraintPath,
            constraint.id
          );
      } else if (constraint.type === 'point-on-line' || constraint.type === 'point-on-circle') {
        validatePointReference(
          constraint.point,
          `${constraintPath}.point`,
          sketch.id,
          localKinds,
          entityOwners
        );
        const target =
          constraint.type === 'point-on-line' ? constraint.lineId : constraint.circleId;
        if (constraint.type === 'point-on-line')
          validateLineReferenceV3(target, constraintPath, sketch.id, localKinds, entityOwners);
        else validateCurveReferenceV4(target, constraintPath, sketch.id, localKinds, entityOwners);
        if (
          target === constraint.point.entityId ||
          (constraint.type === 'point-on-circle' && localKinds.get(target) !== 'circle')
        )
          fail(
            'invalid-reference',
            'Incidence requires a distinct point and the specified target kind.',
            constraintPath,
            constraint.id
          );
      } else if (constraint.type === 'distance') {
        validatePointReference(
          constraint.first,
          `${constraintPath}.first`,
          sketch.id,
          localKinds,
          entityOwners
        );
        validatePointReference(
          constraint.second,
          `${constraintPath}.second`,
          sketch.id,
          localKinds,
          entityOwners
        );
      } else if (constraint.type === 'fixed-point') {
        validatePointReference(
          constraint.point,
          `${constraintPath}.point`,
          sketch.id,
          localKinds,
          entityOwners
        );
      } else if (constraint.type === 'horizontal' || constraint.type === 'vertical') {
        validateLineReferenceV3(
          constraint.lineId,
          `${constraintPath}.lineId`,
          sketch.id,
          localKinds,
          entityOwners
        );
      } else if (
        constraint.type === 'parallel' ||
        constraint.type === 'perpendicular' ||
        constraint.type === 'equal-length' ||
        constraint.type === 'angle'
      ) {
        validateLineReferenceV3(
          constraint.firstLineId,
          `${constraintPath}.firstLineId`,
          sketch.id,
          localKinds,
          entityOwners
        );
        validateLineReferenceV3(
          constraint.secondLineId,
          `${constraintPath}.secondLineId`,
          sketch.id,
          localKinds,
          entityOwners
        );
      } else if (constraint.type === 'radial-dimension') {
        validateCurveReferenceV4(
          constraint.curveId,
          `${constraintPath}.curveId`,
          sketch.id,
          localKinds,
          entityOwners
        );
      } else {
        validateCurveReferenceV4(
          constraint.firstCurveId,
          `${constraintPath}.firstCurveId`,
          sketch.id,
          localKinds,
          entityOwners
        );
        validateCurveReferenceV4(
          constraint.secondCurveId,
          `${constraintPath}.secondCurveId`,
          sketch.id,
          localKinds,
          entityOwners
        );
        if (constraint.firstCurveId === constraint.secondCurveId) {
          fail(
            'invalid-reference',
            'Binary curve constraints must reference two distinct entities.',
            `${constraintPath}.secondCurveId`,
            constraint.secondCurveId
          );
        }
      }
    });
  });

  const sketchIds = new Set(sketches.map((sketch) => sketch.id));
  const features = arrayAt(document.features, `${path}.features`).map((feature, index) =>
    featureV2At(feature, `${path}.features[${index}]`, ids, sketchIds)
  );
  const allSeedBodyIds = new Set(
    features.filter((feature) => feature.operation === 'new-body').map((feature) => feature.id)
  );
  const establishedBodyIds = new Set<string>();
  features.forEach((feature, index) => {
    if (feature.operation === 'new-body') {
      establishedBodyIds.add(feature.id);
      return;
    }
    const targetBodyId = feature.targetBodyId as string;
    if (!establishedBodyIds.has(targetBodyId)) {
      fail(
        allSeedBodyIds.has(targetBodyId) ? 'invalid-feature-order' : 'missing-target-body',
        allSeedBodyIds.has(targetBodyId)
          ? `Feature '${feature.id}' targets future body '${targetBodyId}'.`
          : `Feature '${feature.id}' targets missing body '${targetBodyId}'.`,
        `${path}.features[${index}].targetBodyId`,
        targetBodyId
      );
    }
  });
  return { documentVersion: 5, units: 'millimeter', sketches, features };
}

export function validateCadDocumentV5(value: unknown): CadDocumentV5 {
  return validateCadDocumentV5At(value, '$');
}

export function parseCadDocumentV5Json(input: string): CadDocumentV5 {
  let value: unknown;
  try {
    value = JSON.parse(input) as unknown;
  } catch (error: unknown) {
    return fail(
      'invalid-json',
      `Document is not valid JSON: ${error instanceof Error ? error.message : 'Unknown JSON parsing failure.'}`,
      '$'
    );
  }
  return validateCadDocumentV5(value);
}

export function serializeCadDocumentV5(value: unknown): string {
  return JSON.stringify(validateCadDocumentV5(value));
}

function solverDiagnosticsV9At(
  value: unknown,
  path: string,
  solvedSketch: SketchV5 | SketchV6
): SolverDiagnosticsV9 {
  const solver = objectAt(value, path);
  strictKeys(
    solver,
    [
      'pointHandleCount',
      'topologyConstraintCount',
      'intrinsicEquationCount',
      'userEquationCount',
      'iterations',
      'pointGroupCount',
      'scalarGroupCount',
      'activeVariableCount',
      'equationCount',
      'numericalRank',
      'remainingDegreesOfFreedom',
      'maximumResidual',
      'perConstraintResiduals',
      'classification',
    ],
    path
  );
  const pointHandleCount = nonNegativeIntegerAt(
    solver.pointHandleCount,
    `${path}.pointHandleCount`
  );
  const topologyConstraintCount = nonNegativeIntegerAt(
    solver.topologyConstraintCount,
    `${path}.topologyConstraintCount`
  );
  const intrinsicEquationCount = nonNegativeIntegerAt(
    solver.intrinsicEquationCount,
    `${path}.intrinsicEquationCount`
  );
  const userEquationCount = nonNegativeIntegerAt(
    solver.userEquationCount,
    `${path}.userEquationCount`
  );
  const iterations = nonNegativeIntegerAt(solver.iterations, `${path}.iterations`);
  const pointGroupCount = nonNegativeIntegerAt(solver.pointGroupCount, `${path}.pointGroupCount`);
  const scalarGroupCount = nonNegativeIntegerAt(
    solver.scalarGroupCount,
    `${path}.scalarGroupCount`
  );
  const activeVariableCount = nonNegativeIntegerAt(
    solver.activeVariableCount,
    `${path}.activeVariableCount`
  );
  const equationCount = nonNegativeIntegerAt(solver.equationCount, `${path}.equationCount`);
  const numericalRank = nonNegativeIntegerAt(solver.numericalRank, `${path}.numericalRank`);
  const remainingDegreesOfFreedom = nonNegativeIntegerAt(
    solver.remainingDegreesOfFreedom,
    `${path}.remainingDegreesOfFreedom`
  );
  const maximumResidual = finiteNumberAt(
    solver.maximumResidual,
    `${path}.maximumResidual`,
    'Maximum solver residual'
  );
  if (maximumResidual < 0) {
    fail(
      'invalid-number',
      'Maximum solver residual must be non-negative.',
      `${path}.maximumResidual`
    );
  }
  const perConstraintResiduals = arrayAt(
    solver.perConstraintResiduals,
    `${path}.perConstraintResiduals`
  ).map((entry, index) => {
    const residualPath = `${path}.perConstraintResiduals[${index}]`;
    const residual = objectAt(entry, residualPath);
    strictKeys(residual, ['constraintId', 'residual'], residualPath);
    const residualValue = finiteNumberAt(
      residual.residual,
      `${residualPath}.residual`,
      'Constraint residual'
    );
    if (residualValue < 0) {
      fail(
        'invalid-number',
        'Constraint residual must be non-negative.',
        `${residualPath}.residual`
      );
    }
    return {
      constraintId: idAt(residual.constraintId, `${residualPath}.constraintId`),
      residual: residualValue,
    };
  });
  const classification = stringAt(solver.classification, `${path}.classification`);
  if (
    classification !== 'under-constrained' &&
    classification !== 'fully-constrained' &&
    classification !== 'redundant-compatible'
  ) {
    fail(
      'invalid-request',
      `Unknown solver classification '${classification}'.`,
      `${path}.classification`
    );
  }
  if (activeVariableCount !== pointGroupCount * 2 + scalarGroupCount) {
    fail(
      'invalid-request',
      'Mixed solver active variables must equal two per point group plus one per scalar group.',
      `${path}.activeVariableCount`
    );
  }
  const expectedEquationCount = solvedSketch.constraints.reduce((total, constraint) => {
    if (constraint.type === 'coincident') return total;
    if (constraint.type === 'fixed-point' || constraint.type === 'concentric') return total + 2;
    return total + 1;
  }, 0);
  if (
    userEquationCount !== expectedEquationCount ||
    equationCount !== userEquationCount + intrinsicEquationCount ||
    intrinsicEquationCount !== solvedSketch.entities.filter((e) => e.type === 'arc').length * 2 ||
    topologyConstraintCount !==
      solvedSketch.constraints.filter((c) => c.type === 'coincident').length
  ) {
    fail(
      'invalid-request',
      'Mixed solver equation count does not match the solved constraints.',
      `${path}.equationCount`
    );
  }
  if (numericalRank > Math.min(equationCount, activeVariableCount)) {
    fail(
      'invalid-request',
      'Solver numerical rank exceeds the matrix dimensions.',
      `${path}.numericalRank`
    );
  }
  if (remainingDegreesOfFreedom !== activeVariableCount - numericalRank) {
    fail(
      'invalid-request',
      'Solver degrees of freedom do not match active variables minus rank.',
      `${path}.remainingDegreesOfFreedom`
    );
  }
  const expectedClassification =
    equationCount > numericalRank
      ? 'redundant-compatible'
      : remainingDegreesOfFreedom > 0
        ? 'under-constrained'
        : 'fully-constrained';
  if (classification !== expectedClassification) {
    fail(
      'invalid-request',
      'Solver classification is inconsistent with rank and degrees of freedom.',
      `${path}.classification`
    );
  }
  const expectedConstraintIds = solvedSketch.constraints
    .map((constraint) => constraint.id)
    .sort(compareProtocolIds);
  const residualConstraintIds = perConstraintResiduals.map((residual) => residual.constraintId);
  if (
    expectedConstraintIds.length !== residualConstraintIds.length ||
    expectedConstraintIds.some((id, index) => id !== residualConstraintIds[index])
  ) {
    fail(
      'invalid-request',
      'Per-constraint residuals must cover every constraint in stable ID order.',
      `${path}.perConstraintResiduals`
    );
  }
  const measuredMaximum = perConstraintResiduals.reduce(
    (maximum, residual) => Math.max(maximum, residual.residual),
    0
  );
  if (maximumResidual < measuredMaximum || maximumResidual > 1e-9) {
    fail(
      'solver-invalid',
      'Successful mixed-solver diagnostics contain an invalid residual.',
      `${path}.maximumResidual`
    );
  }
  if (
    iterations > 64 ||
    pointHandleCount > 96 ||
    scalarGroupCount > 32 ||
    intrinsicEquationCount > 64 ||
    userEquationCount > 192 ||
    activeVariableCount > 224
  )
    fail('solver-resource-limit', 'Returned solver diagnostics exceed v9 limits.', path);
  return {
    pointHandleCount,
    topologyConstraintCount,
    intrinsicEquationCount,
    userEquationCount,
    iterations,
    pointGroupCount,
    scalarGroupCount,
    activeVariableCount,
    equationCount,
    numericalRank,
    remainingDegreesOfFreedom,
    maximumResidual,
    perConstraintResiduals,
    classification,
  };
}

function solvedSketchV5At(value: unknown, path: string): SketchV5 {
  return validateCadDocumentV5At(
    { documentVersion: 5, units: 'millimeter', sketches: [value], features: [] },
    path
  ).sketches[0];
}
function engineErrorV9At(value: unknown, path: string): EngineErrorV9 {
  const e = objectAt(value, path);
  if (e.code !== 'solver-resource-limit' && e.code !== 'solver-arc-branch')
    return engineErrorV6At(value, path);
  strictKeys(e, ['code', 'message', 'path', 'referenceId'], path);
  return {
    code: e.code,
    message: stringAt(e.message, `${path}.message`),
    ...(e.path === undefined ? {} : { path: stringAt(e.path, `${path}.path`) }),
    ...(e.referenceId === undefined
      ? {}
      : { referenceId: stringAt(e.referenceId, `${path}.referenceId`) }),
  };
}
export function parseEngineRequestV9(value: unknown): EngineRequestV9 {
  const request = objectAt(value, '$');
  if (request.protocolVersion !== 9) {
    fail(
      'unsupported-protocol-version',
      `Protocol version '${String(request.protocolVersion)}' is unsupported; expected version 9.`,
      '$.protocolVersion'
    );
  }
  strictKeys(request, ['protocolVersion', 'requestId', 'command'], '$');
  const requestId = idAt(request.requestId, '$.requestId');
  const command = objectAt(request.command, '$.command');
  strictKeys(command, ['type', 'document'], '$.command');
  if (command.type !== 'evaluate-document') {
    fail(
      'unsupported-command',
      `Command '${String(command.type)}' is unsupported.`,
      '$.command.type'
    );
  }
  return {
    protocolVersion: 9,
    requestId,
    command: {
      type: 'evaluate-document',
      document: validateCadDocumentV5At(command.document, '$.command.document'),
    },
  };
}

export function parseEngineRequestV9Json(input: string): EngineRequestV9 {
  let value: unknown;
  try {
    value = JSON.parse(input) as unknown;
  } catch (error: unknown) {
    return fail(
      'invalid-json',
      `Request is not valid JSON: ${error instanceof Error ? error.message : 'Unknown JSON parsing failure.'}`,
      '$'
    );
  }
  return parseEngineRequestV9(value);
}

export function parseEngineResponseV9(value: unknown): EngineResponseV9 {
  const response = objectAt(value, '$');
  if (response.protocolVersion !== 9) {
    fail(
      'unsupported-protocol-version',
      `Protocol version '${String(response.protocolVersion)}' is unsupported; expected version 9.`,
      '$.protocolVersion'
    );
  }
  const requestId = stringAt(response.requestId, '$.requestId');
  if (response.ok === false) {
    strictKeys(response, ['protocolVersion', 'requestId', 'ok', 'error'], '$');
    return {
      protocolVersion: 9,
      requestId,
      ok: false,
      error: engineErrorV9At(response.error, '$.error'),
    };
  }
  if (response.ok !== true) {
    fail('invalid-request', "Response field 'ok' must be a boolean.", '$.ok');
  }
  strictKeys(response, ['protocolVersion', 'requestId', 'ok', 'result'], '$');
  const result = objectAt(response.result, '$.result');
  strictKeys(result, ['type', 'solvedSketches', 'featureResults', 'bodies'], '$.result');
  if (result.type !== 'document-evaluated') {
    fail(
      'invalid-request',
      `Unknown protocol v9 result '${String(result.type)}'.`,
      '$.result.type'
    );
  }

  const solvedSketchIds = new Set<string>();
  const solvedSketches = arrayAt(result.solvedSketches, '$.result.solvedSketches').map(
    (entryValue, index) => {
      const path = `$.result.solvedSketches[${index}]`;
      const entry = objectAt(entryValue, path);
      strictKeys(entry, ['sketchId', 'solvedSketch', 'solver', 'points'], path);
      const sketchId = idAt(entry.sketchId, `${path}.sketchId`);
      if (solvedSketchIds.has(sketchId)) {
        fail(
          'duplicate-id',
          `Solved sketch '${sketchId}' is duplicated.`,
          `${path}.sketchId`,
          sketchId
        );
      }
      solvedSketchIds.add(sketchId);
      const solvedSketch = solvedSketchV5At(entry.solvedSketch, `${path}.solvedSketch`);
      if (solvedSketch.id !== sketchId) {
        fail(
          'invalid-reference',
          'Solved sketch ID must match sketchId.',
          `${path}.solvedSketch.id`,
          solvedSketch.id
        );
      }
      const solver =
        entry.solver === undefined
          ? undefined
          : solverDiagnosticsV9At(entry.solver, `${path}.solver`, solvedSketch);
      if ((solvedSketch.constraints.length === 0) !== (solver === undefined)) {
        fail(
          'invalid-request',
          'Solver diagnostics presence must match constrained source.',
          `${path}.solver`
        );
      }
      const points = arrayAt(entry.points, `${path}.points`).map((value, i) => {
        const p = objectAt(value, `${path}.points[${i}]`);
        strictKeys(p, ['entityId', 'point', 'position'], `${path}.points[${i}]`);
        const ref = entityPointAt({ entityId: p.entityId, point: p.point }, `${path}.points[${i}]`);
        return { ...ref, position: pointAt(p.position, `${path}.points[${i}].position`) };
      });
      return { sketchId, solvedSketch, points, ...(solver === undefined ? {} : { solver }) };
    }
  );

  const common = parseEngineResponseV6({
    protocolVersion: 6,
    requestId,
    ok: true,
    result: {
      type: 'document-evaluated',
      solvedSketches: solvedSketches.map((entry) => ({
        sketchId: entry.sketchId,
        solvedSketch: {
          id: entry.solvedSketch.id,
          name: entry.solvedSketch.name,
          plane: entry.solvedSketch.plane,
          entities: structuredClone(entry.solvedSketch.entities),
          constraints: [],
        },
      })),
      featureResults: result.featureResults,
      bodies: result.bodies,
    },
  });
  if (!common.ok) {
    return fail('invalid-request', 'Protocol v8 success failed shared feature-history validation.');
  }
  return {
    protocolVersion: 9,
    requestId,
    ok: true,
    result: {
      type: 'document-evaluated',
      solvedSketches,
      featureResults: common.result.featureResults,
      bodies: common.result.bodies,
    },
  };
}

export function parseEngineResponseV9Json(input: string): EngineResponseV9 {
  let value: unknown;
  try {
    value = JSON.parse(input) as unknown;
  } catch (error: unknown) {
    return fail(
      'invalid-json',
      `Response is not valid JSON: ${error instanceof Error ? error.message : 'Unknown JSON parsing failure.'}`,
      '$'
    );
  }
  return parseEngineResponseV9(value);
}

export const V9_CURVE_ABSOLUTE_TOLERANCE = 1e-8;
export const V9_CURVE_RELATIVE_TOLERANCE = 1e-10;
function v9Near(a: number, b: number): boolean {
  return (
    Number.isFinite(a) &&
    Number.isFinite(b) &&
    Math.abs(a - b) <=
      V9_CURVE_ABSOLUTE_TOLERANCE + V9_CURVE_RELATIVE_TOLERANCE * Math.max(Math.abs(a), Math.abs(b))
  );
}
function v9NearPoint(a: Point2V1, b: Point2V1, radius: number): boolean {
  // Relative curve error scales with radius, not translation from the origin.
  const tolerance =
    V9_CURVE_ABSOLUTE_TOLERANCE +
    V9_CURVE_RELATIVE_TOLERANCE * Math.max(1, radius) +
    8 * Number.EPSILON * Math.max(Math.abs(a.x), Math.abs(a.y), Math.abs(b.x), Math.abs(b.y));
  return Math.abs(a.x - b.x) <= tolerance && Math.abs(a.y - b.y) <= tolerance;
}
function v9Point(e: SketchEntityV1, role: EntityPointV1): Point2V1 {
  if (e.type === 'line') return role === 'start' ? e.start : e.end;
  if (role === 'center' || e.type === 'circle') return e.center;
  const angle = role === 'start' ? e.startAngle : e.endAngle;
  return { x: e.center.x + e.radius * Math.cos(angle), y: e.center.y + e.radius * Math.sin(angle) };
}
function v9Handles(s: SketchV5 | SketchV6) {
  return s.entities.flatMap((e) =>
    (e.type === 'line'
      ? (['start', 'end'] as const)
      : e.type === 'circle'
        ? (['center'] as const)
        : (['center', 'start', 'end'] as const)
    ).map((point) => ({ entityId: e.id, point, position: v9Point(e, point) }))
  );
}
function v9Topology(s: SketchV5 | SketchV6) {
  const handles = v9Handles(s);
  const key = (r: EntityPointReferenceV1) => JSON.stringify([r.entityId, r.point]);
  const lookup = new Map(handles.map((p, i) => [key(p), i]));
  const parents = handles.map((_, i) => i);
  const root = (i: number): number => {
    while (parents[i] !== i) i = parents[i];
    return i;
  };
  const index = (r: EntityPointReferenceV1): number =>
    lookup.get(key(r)) ?? fail('invalid-reference', 'Missing v9 point handle.');
  s.constraints.forEach((c) => {
    if (c.type === 'coincident') {
      const a = root(index(c.first)),
        b = root(index(c.second));
      parents[Math.max(a, b)] = Math.min(a, b);
    }
  });
  return {
    handles,
    index,
    group: (r: EntityPointReferenceV1) => root(index(r)),
    roots: handles.map((_, i) => root(i)),
  };
}

/** Reconstruct legal solver ownership from declarations, never from solved coordinates. */
export function correlateDocumentResultV9(
  sourceValue: CadDocumentV5,
  result: DocumentEvaluatedResultV9
): DocumentEvaluatedResultV9 {
  const source = validateCadDocumentV5(sourceValue);
  if (result.solvedSketches.length !== source.sketches.length)
    fail(
      'invalid-reference',
      'v9 requires one ordered result per source sketch.',
      '$.result.solvedSketches'
    );
  source.sketches.forEach((authored, si) => {
    const entry = result.solvedSketches[si];
    const solved = entry.solvedSketch;
    const path = `$.result.solvedSketches[${si}]`;
    const reject = (message: string, id?: string): never =>
      fail('invalid-reference', message, path, id);
    if (
      entry.sketchId !== authored.id ||
      solved.id !== authored.id ||
      solved.name !== authored.name ||
      solved.plane !== authored.plane ||
      solved.entities.length !== authored.entities.length ||
      !valuesExactlyEqual(solved.constraints, authored.constraints)
    )
      reject('v9 changed source identity, declarations or order.', authored.id);
    const topology = v9Topology(authored);
    if (entry.points.length !== topology.handles.length)
      reject('v9 must return every point handle exactly once in source order.');
    const owned = new Set<number>();
    const radii = new Set<string>();
    const mark = (r: EntityPointReferenceV1) => owned.add(topology.group(r));
    const markLine = (id: string) => {
      mark({ entityId: id, point: 'start' });
      mark({ entityId: id, point: 'end' });
    };
    const center = (id: string) => ({ entityId: id, point: 'center' }) as const;
    authored.constraints.forEach((c) => {
      switch (c.type) {
        case 'distance':
        case 'coincident':
          mark(c.first);
          mark(c.second);
          break;
        case 'fixed-point':
          mark(c.point);
          break;
        case 'point-on-line':
          mark(c.point);
          markLine(c.lineId);
          break;
        case 'point-on-circle':
          mark(c.point);
          mark(center(c.circleId));
          radii.add(c.circleId);
          break;
        case 'horizontal':
        case 'vertical':
          markLine(c.lineId);
          break;
        case 'parallel':
        case 'perpendicular':
        case 'equal-length':
        case 'angle':
          markLine(c.firstLineId);
          markLine(c.secondLineId);
          break;
        case 'concentric':
          mark(center(c.firstCurveId));
          mark(center(c.secondCurveId));
          break;
        case 'radial-dimension':
          radii.add(c.curveId);
          break;
        case 'equal-radius':
          radii.add(c.firstCurveId);
          radii.add(c.secondCurveId);
          break;
      }
    });
    authored.entities.forEach((e) => {
      if (
        e.type === 'arc' &&
        (radii.has(e.id) ||
          (['center', 'start', 'end'] as const).some((point) =>
            owned.has(topology.group({ entityId: e.id, point }))
          ))
      ) {
        for (const point of ['center', 'start', 'end'] as const) mark({ entityId: e.id, point });
        radii.add(e.id);
      }
    });
    const point = (r: EntityPointReferenceV1) => entry.points[topology.index(r)].position;
    const entities = new Map(solved.entities.map((e) => [e.id, e]));
    const curve = (id: string) => {
      const e = entities.get(id);
      if (!e || e.type === 'line') return reject('Missing authoritative curve.', id);
      return e;
    };
    const line = (id: string) => {
      const a = point({ entityId: id, point: 'start' }),
        b = point({ entityId: id, point: 'end' });
      const x = b.x - a.x,
        y = b.y - a.y;
      return { a, b, x, y, length: Math.hypot(x, y) };
    };
    entry.points.forEach((p, i) => {
      const expected = topology.handles[i];
      if (p.entityId !== expected.entityId || p.point !== expected.point)
        reject('Missing, duplicated, reordered or injected endpoint result.', expected.entityId);
      const canonical = entry.points[topology.roots[i]].position;
      if (!wirePointsEqual(p.position, canonical))
        reject('Detached explicit coincidence member.', p.entityId);
      const entity = entities.get(p.entityId);
      if (!entity) return reject('Missing endpoint entity.', p.entityId);
      const reconstructed = v9Point(entity, p.point);
      if (entity.type === 'arc' && p.point !== 'center') {
        if (
          !v9NearPoint(p.position, reconstructed, entity.radius) ||
          !v9Near(
            Math.hypot(p.position.x - entity.center.x, p.position.y - entity.center.y),
            entity.radius
          )
        )
          reject('Arc endpoint violates authoritative circle or angle reconstruction.', p.entityId);
      } else if (!wirePointsEqual(p.position, reconstructed))
        reject('Point result disagrees with solved source.', p.entityId);
      if (
        !owned.has(topology.roots[i]) &&
        (entity.type === 'arc' && p.point !== 'center'
          ? !v9NearPoint(p.position, expected.position, entity.radius)
          : !wirePointsEqual(p.position, expected.position))
      )
        reject('Unowned point changed.', p.entityId);
    });
    authored.entities.forEach((before, i) => {
      const after = solved.entities[i];
      if (before.type !== after.type || before.id !== after.id)
        reject('Entity identity/type/order changed.', before.id);
      if (
        before.type !== 'line' &&
        after.type !== 'line' &&
        !radii.has(before.id) &&
        before.radius !== after.radius
      )
        reject('Unparticipating radius changed.', before.id);
      if (before.type === 'arc' && after.type === 'arc') {
        if (!radii.has(before.id)) {
          if (before.startAngle !== after.startAngle || before.endAngle !== after.endAngle)
            reject('Unowned arc angles changed.', before.id);
        } else {
          const tau = 2 * Math.PI;
          const sweep = (((before.endAngle - before.startAngle) % tau) + tau) % tau;
          if (
            !Number.isFinite(before.endAngle - before.startAngle) ||
            Math.abs(before.endAngle - before.startAngle) > tau ||
            sweep <= 1e-10 ||
            sweep >= tau - 1e-10
          )
            reject('Unsupported source arc branch.', before.id);
          const unwrap = (angle: number, seed: number) => {
            const delta = ((((angle - seed + Math.PI) % tau) + tau) % tau) - Math.PI;
            if (Math.abs(Math.abs(delta) - Math.PI) <= 1e-10)
              reject('Ambiguous half-turn endpoint motion.', before.id);
            return seed + delta;
          };
          const a = point({ entityId: before.id, point: 'start' }),
            b = point({ entityId: before.id, point: 'end' });
          const first = unwrap(
            Math.atan2(a.y - after.center.y, a.x - after.center.x),
            before.startAngle
          );
          const last = unwrap(
            Math.atan2(b.y - after.center.y, b.x - after.center.x),
            before.startAngle + sweep
          );
          if (
            !v9Near(after.startAngle, first) ||
            !v9Near(after.endAngle, last) ||
            after.endAngle - after.startAngle <= 1e-10 ||
            after.endAngle - after.startAngle >= tau - 1e-10
          )
            reject('Arc angle branch changed without continuous endpoint authority.', before.id);
        }
      }
    });
    const residuals = new Map(
      entry.solver?.perConstraintResiduals.map((r) => [r.constraintId, r.residual]) ?? []
    );
    authored.constraints.forEach((c) => {
      let residual = 0;
      switch (c.type) {
        case 'fixed-point':
          if (!wirePointsEqual(point(c.point), c.position))
            reject('Fixed point target changed.', c.id);
          break;
        case 'coincident':
          if (!wirePointsEqual(point(c.first), point(c.second)))
            reject('Coincident points detached.', c.id);
          break;
        case 'radial-dimension':
          if (curve(c.curveId).radius !== (c.mode === 'radius' ? c.value : c.value / 2))
            reject('Direct radial target changed.', c.id);
          break;
        case 'equal-radius':
          if (curve(c.firstCurveId).radius !== curve(c.secondCurveId).radius)
            reject('Equal radii diverged.', c.id);
          break;
        case 'concentric':
          if (!wirePointsEqual(curve(c.firstCurveId).center, curve(c.secondCurveId).center))
            reject('Concentric centers detached.', c.id);
          break;
        case 'distance': {
          const a = point(c.first),
            b = point(c.second);
          residual = Math.hypot(b.x - a.x, b.y - a.y) - c.value;
          break;
        }
        case 'point-on-circle': {
          const p = point(c.point),
            e = curve(c.circleId);
          residual = Math.hypot(p.x - e.center.x, p.y - e.center.y) - e.radius;
          break;
        }
        case 'point-on-line': {
          const p = point(c.point),
            l = line(c.lineId);
          residual = (l.x * (p.y - l.a.y) - l.y * (p.x - l.a.x)) / l.length;
          break;
        }
        case 'horizontal':
          residual = line(c.lineId).y;
          break;
        case 'vertical':
          residual = line(c.lineId).x;
          break;
        case 'parallel':
        case 'perpendicular':
        case 'equal-length':
        case 'angle': {
          const a = line(c.firstLineId),
            b = line(c.secondLineId);
          const cross = a.x * b.y - a.y * b.x,
            dot = a.x * b.x + a.y * b.y;
          if (c.type === 'parallel') residual = cross / (a.length * b.length);
          else if (c.type === 'perpendicular') residual = dot / (a.length * b.length);
          else if (c.type === 'equal-length') residual = a.length - b.length;
          else {
            const delta = Math.atan2(cross, dot) - c.value;
            residual =
              ((((delta + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI;
          }
          break;
        }
      }
      if (
        !Number.isFinite(residual) ||
        Math.abs(residual) > V9_CURVE_ABSOLUTE_TOLERANCE ||
        !v9Near(Math.abs(residual), residuals.get(c.id) ?? NaN)
      )
        reject('Returned source violates a declared constraint or diagnostic residual.', c.id);
    });
    if ((entry.solver !== undefined) !== authored.constraints.length > 0)
      reject('Diagnostic presence changed.');
    if (
      entry.solver &&
      (entry.solver.pointHandleCount !== topology.handles.length ||
        entry.solver.pointGroupCount !== new Set(topology.roots).size ||
        entry.solver.scalarGroupCount !== authored.entities.filter((e) => e.type !== 'line').length)
    )
      reject('Diagnostic topology/scalar counts differ from persistent source.');
  });
  if (result.featureResults.length !== source.features.length) {
    fail(
      'invalid-reference',
      'Protocol v9 feature-result count must match submitted feature count.',
      '$.result.featureResults'
    );
  }
  const lineages = new Map<string, { appliedFeatureIds: string[]; sourceSketchIds: string[] }>();
  const seedOrder: string[] = [];
  source.features.forEach((feature, historyPosition) => {
    const bodyId = feature.operation === 'new-body' ? feature.id : (feature.targetBodyId as string);
    const expectedEffect = feature.operation === 'new-body' ? 'created' : 'modified';
    const featureResult = result.featureResults[historyPosition];
    if (
      featureResult.featureId !== feature.id ||
      featureResult.operation !== feature.operation ||
      featureResult.bodyId !== bodyId ||
      featureResult.effect !== expectedEffect ||
      featureResult.historyPosition !== historyPosition
    ) {
      fail(
        'invalid-reference',
        `Protocol v9 feature result at position ${historyPosition} does not match submitted feature '${feature.id}'.`,
        `$.result.featureResults[${historyPosition}]`,
        feature.id
      );
    }
    if (feature.operation === 'new-body') {
      seedOrder.push(bodyId);
      lineages.set(bodyId, {
        appliedFeatureIds: [feature.id],
        sourceSketchIds: [feature.sketchId],
      });
      return;
    }
    const lineage = lineages.get(bodyId);
    if (lineage === undefined) {
      fail(
        'invalid-reference',
        `Submitted feature '${feature.id}' targets unknown body '${bodyId}'.`,
        `$.features[${historyPosition}].targetBodyId`,
        bodyId
      );
    }
    lineage.appliedFeatureIds.push(feature.id);
    lineage.sourceSketchIds.push(feature.sketchId);
  });

  if (result.bodies.length !== seedOrder.length) {
    fail(
      'invalid-reference',
      'Protocol v9 final-body count must match submitted seed lineages.',
      '$.result.bodies'
    );
  }
  seedOrder.forEach((bodyId, bodyIndex) => {
    const body = result.bodies[bodyIndex];
    const lineage = lineages.get(bodyId) as {
      appliedFeatureIds: string[];
      sourceSketchIds: string[];
    };
    const lastFeatureId = lineage.appliedFeatureIds[lineage.appliedFeatureIds.length - 1];
    if (
      body.bodyId !== bodyId ||
      body.seedFeatureId !== bodyId ||
      body.lastFeatureId !== lastFeatureId ||
      !valuesExactlyEqual(body.appliedFeatureIds, lineage.appliedFeatureIds) ||
      !valuesExactlyEqual(body.sourceSketchIds, lineage.sourceSketchIds) ||
      body.mesh.sourceFeatureId !== lastFeatureId
    ) {
      fail(
        'invalid-reference',
        `Protocol v9 final body at position ${bodyIndex} does not match seed lineage '${bodyId}'.`,
        `$.result.bodies[${bodyIndex}]`,
        bodyId
      );
    }
  });
  return result;
}

function validateCadDocumentV6At(value: unknown, path: string): CadDocumentV6 {
  const document = objectAt(value, path);
  strictKeys(document, ['documentVersion', 'units', 'sketches', 'features'], path);
  if (document.documentVersion !== 6) {
    fail(
      'unsupported-document-version',
      `Document version '${String(document.documentVersion)}' is unsupported; supported version is 6.`,
      `${path}.documentVersion`
    );
  }
  if (document.units !== 'millimeter') {
    fail('invalid-request', "V6 units must be 'millimeter'.", `${path}.units`);
  }

  const rawSketches = arrayAt(document.sketches, `${path}.sketches`);
  const legacyIndexMaps: number[][] = [];
  const projectedSketches = rawSketches.map((rawSketch, sketchIndex) => {
    const sketchPath = `${path}.sketches[${sketchIndex}]`;
    const sketch = objectAt(rawSketch, sketchPath);
    const rawConstraints = arrayAt(sketch.constraints, `${sketchPath}.constraints`);
    const legacyConstraints: unknown[] = [];
    const indexMap: number[] = [];
    rawConstraints.forEach((rawConstraint, constraintIndex) => {
      const constraint = objectAt(
        rawConstraint,
        `${sketchPath}.constraints[${constraintIndex}]`
      );
      if (constraint.type !== 'tangent') {
        legacyConstraints.push(rawConstraint);
        indexMap.push(constraintIndex);
      }
    });
    legacyIndexMaps.push(indexMap);
    return { ...sketch, constraints: legacyConstraints };
  });

  let legacy: CadDocumentV5;
  try {
    legacy = validateCadDocumentV5At(
      {
        ...document,
        documentVersion: 5,
        sketches: projectedSketches,
      },
      path
    );
  } catch (error: unknown) {
    if (error instanceof CadContractError && error.path !== undefined) {
      for (let sketchIndex = 0; sketchIndex < legacyIndexMaps.length; sketchIndex += 1) {
        for (
          let filteredIndex = 0;
          filteredIndex < legacyIndexMaps[sketchIndex].length;
          filteredIndex += 1
        ) {
          const prefix = `${path}.sketches[${sketchIndex}].constraints[${filteredIndex}]`;
          if (error.path.startsWith(prefix)) {
            const originalIndex = legacyIndexMaps[sketchIndex][filteredIndex];
            const suffix = error.path.slice(prefix.length);
            throw new CadContractError(
              error.code,
              error.message,
              `${path}.sketches[${sketchIndex}].constraints[${originalIndex}]${suffix}`,
              error.referenceId
            );
          }
        }
      }
    }
    throw error;
  }

  const occupiedIds = new Set<string>();
  legacy.sketches.forEach((sketch) => {
    occupiedIds.add(sketch.id);
    sketch.entities.forEach((entity) => occupiedIds.add(entity.id));
    sketch.constraints.forEach((constraint) => occupiedIds.add(constraint.id));
  });
  legacy.features.forEach((feature) => occupiedIds.add(feature.id));

  const sketches: SketchV6[] = legacy.sketches.map((legacySketch, sketchIndex) => {
    const sketchPath = `${path}.sketches[${sketchIndex}]`;
    const rawSketch = objectAt(rawSketches[sketchIndex], sketchPath);
    const rawConstraints = arrayAt(rawSketch.constraints, `${sketchPath}.constraints`);
    let legacyIndex = 0;
    const constraints: SketchConstraintV6[] = rawConstraints.map(
      (rawConstraint, constraintIndex) => {
        const constraintPath = `${sketchPath}.constraints[${constraintIndex}]`;
        const constraint = objectAt(rawConstraint, constraintPath);
        if (constraint.type !== 'tangent') {
          const parsed = legacySketch.constraints[legacyIndex];
          legacyIndex += 1;
          return parsed;
        }
        strictKeys(constraint, ['type', 'id', 'first', 'second'], constraintPath);
        const id = idAt(constraint.id, `${constraintPath}.id`);
        if (occupiedIds.has(id)) {
          fail(
            'duplicate-id',
            `ID '${id}' is duplicated.`,
            `${constraintPath}.id`,
            id
          );
        }
        occupiedIds.add(id);
        return {
          type: 'tangent',
          id,
          first: entityPointAt(constraint.first, `${constraintPath}.first`),
          second: entityPointAt(constraint.second, `${constraintPath}.second`),
        };
      }
    );
    return { ...legacySketch, constraints };
  });

  const entityOwners = new Map<
    string,
    { sketchId: string; type: SketchEntityV1['type'] }
  >();
  sketches.forEach((sketch) =>
    sketch.entities.forEach((entity) =>
      entityOwners.set(entity.id, { sketchId: sketch.id, type: entity.type })
    )
  );

  const sameHandle = (a: EntityPointReferenceV1, b: EntityPointReferenceV1): boolean =>
    a.entityId === b.entityId && a.point === b.point;
  const inCoincidentComponent = (
    first: EntityPointReferenceV1,
    second: EntityPointReferenceV1,
    constraints: SketchConstraintV6[]
  ): boolean => {
    const frontier = [first];
    const visited: EntityPointReferenceV1[] = [];
    while (frontier.length > 0) {
      const current = frontier.pop() as EntityPointReferenceV1;
      if (sameHandle(current, second)) return true;
      if (visited.some((candidate) => sameHandle(candidate, current))) continue;
      visited.push(current);
      constraints.forEach((constraint) => {
        if (constraint.type !== 'coincident') return;
        if (
          sameHandle(constraint.first, current) &&
          !visited.some((candidate) => sameHandle(candidate, constraint.second))
        )
          frontier.push(constraint.second);
        if (
          sameHandle(constraint.second, current) &&
          !visited.some((candidate) => sameHandle(candidate, constraint.first))
        )
          frontier.push(constraint.first);
      });
    }
    return false;
  };

  sketches.forEach((sketch, sketchIndex) => {
    const localKinds = new Map(sketch.entities.map((entity) => [entity.id, entity.type] as const));
    sketch.constraints.forEach((constraint, constraintIndex) => {
      if (constraint.type !== 'tangent') return;
      const constraintPath = `${path}.sketches[${sketchIndex}].constraints[${constraintIndex}]`;
      validatePointReference(
        constraint.first,
        `${constraintPath}.first`,
        sketch.id,
        localKinds,
        entityOwners
      );
      validatePointReference(
        constraint.second,
        `${constraintPath}.second`,
        sketch.id,
        localKinds,
        entityOwners
      );
      if (constraint.first.entityId === constraint.second.entityId) {
        fail(
          'invalid-reference',
          'Tangent must reference two distinct entities.',
          `${constraintPath}.second.entityId`,
          constraint.second.entityId
        );
      }
      if (
        (constraint.first.point !== 'start' && constraint.first.point !== 'end') ||
        (constraint.second.point !== 'start' && constraint.second.point !== 'end')
      ) {
        fail(
          'invalid-reference',
          'Tangent supports only line and arc start/end handles.',
          constraint.first.point === 'center'
            ? `${constraintPath}.first.point`
            : `${constraintPath}.second.point`,
          constraint.first.point === 'center'
            ? constraint.first.entityId
            : constraint.second.entityId
        );
      }
      const firstKind = localKinds.get(constraint.first.entityId);
      const secondKind = localKinds.get(constraint.second.entityId);
      if (
        !(
          (firstKind === 'line' && secondKind === 'arc') ||
          (firstKind === 'arc' && secondKind === 'line')
        )
      ) {
        fail(
          'invalid-reference',
          'Tangent requires exactly one line endpoint and one arc endpoint.',
          `${constraintPath}.second.entityId`,
          constraint.second.entityId
        );
      }
      if (!inCoincidentComponent(constraint.first, constraint.second, sketch.constraints)) {
        fail(
          'invalid-reference',
          'Tangent endpoints must already belong to one explicit Coincident component.',
          `${constraintPath}.second`,
          constraint.second.entityId
        );
      }
    });
  });

  return {
    documentVersion: 6,
    units: 'millimeter',
    sketches,
    features: legacy.features,
  };
}

export function validateCadDocumentV6(value: unknown): CadDocumentV6 {
  return validateCadDocumentV6At(value, '$');
}

export function parseCadDocumentV6Json(input: string): CadDocumentV6 {
  let value: unknown;
  try {
    value = JSON.parse(input) as unknown;
  } catch (error: unknown) {
    return fail(
      'invalid-json',
      `Document is not valid JSON: ${
        error instanceof Error ? error.message : 'Unknown JSON parsing failure.'
      }`,
      '$'
    );
  }
  return validateCadDocumentV6(value);
}

export function serializeCadDocumentV6(value: unknown): string {
  return JSON.stringify(validateCadDocumentV6(value));
}

function solvedSketchV6At(value: unknown, path: string): SketchV6 {
  return validateCadDocumentV6At(
    { documentVersion: 6, units: 'millimeter', sketches: [value], features: [] },
    path
  ).sketches[0];
}

export function parseEngineRequestV10(value: unknown): EngineRequestV10 {
  const request = objectAt(value, '$');
  if (request.protocolVersion !== 10) {
    fail(
      'unsupported-protocol-version',
      `Protocol version '${String(request.protocolVersion)}' is unsupported; expected version 10.`,
      '$.protocolVersion'
    );
  }
  strictKeys(request, ['protocolVersion', 'requestId', 'command'], '$');
  const requestId = idAt(request.requestId, '$.requestId');
  const command = objectAt(request.command, '$.command');
  strictKeys(command, ['type', 'document'], '$.command');
  if (command.type !== 'evaluate-document') {
    fail(
      'unsupported-command',
      `Command '${String(command.type)}' is unsupported.`,
      '$.command.type'
    );
  }
  return {
    protocolVersion: 10,
    requestId,
    command: {
      type: 'evaluate-document',
      document: validateCadDocumentV6At(command.document, '$.command.document'),
    },
  };
}

export function parseEngineRequestV10Json(input: string): EngineRequestV10 {
  let value: unknown;
  try {
    value = JSON.parse(input) as unknown;
  } catch (error: unknown) {
    return fail(
      'invalid-json',
      `Request is not valid JSON: ${
        error instanceof Error ? error.message : 'Unknown JSON parsing failure.'
      }`,
      '$'
    );
  }
  return parseEngineRequestV10(value);
}

export function parseEngineResponseV10(value: unknown): EngineResponseV10 {
  const response = objectAt(value, '$');
  if (response.protocolVersion !== 10) {
    fail(
      'unsupported-protocol-version',
      `Protocol version '${String(response.protocolVersion)}' is unsupported; expected version 10.`,
      '$.protocolVersion'
    );
  }
  const requestId = stringAt(response.requestId, '$.requestId');
  if (response.ok === false) {
    strictKeys(response, ['protocolVersion', 'requestId', 'ok', 'error'], '$');
    return {
      protocolVersion: 10,
      requestId,
      ok: false,
      error: engineErrorV9At(response.error, '$.error'),
    };
  }
  if (response.ok !== true) {
    fail('invalid-request', "Response field 'ok' must be a boolean.", '$.ok');
  }
  strictKeys(response, ['protocolVersion', 'requestId', 'ok', 'result'], '$');
  const result = objectAt(response.result, '$.result');
  strictKeys(result, ['type', 'solvedSketches', 'featureResults', 'bodies'], '$.result');
  if (result.type !== 'document-evaluated') {
    fail(
      'invalid-request',
      `Unknown protocol v10 result '${String(result.type)}'.`,
      '$.result.type'
    );
  }

  const solvedSketchIds = new Set<string>();
  const solvedSketches = arrayAt(result.solvedSketches, '$.result.solvedSketches').map(
    (entryValue, index) => {
      const entryPath = `$.result.solvedSketches[${index}]`;
      const entry = objectAt(entryValue, entryPath);
      strictKeys(entry, ['sketchId', 'solvedSketch', 'solver', 'points'], entryPath);
      const sketchId = idAt(entry.sketchId, `${entryPath}.sketchId`);
      if (solvedSketchIds.has(sketchId)) {
        fail(
          'duplicate-id',
          `Solved sketch '${sketchId}' is duplicated.`,
          `${entryPath}.sketchId`,
          sketchId
        );
      }
      solvedSketchIds.add(sketchId);
      const solvedSketch = solvedSketchV6At(entry.solvedSketch, `${entryPath}.solvedSketch`);
      if (solvedSketch.id !== sketchId) {
        fail(
          'invalid-reference',
          'Solved sketch ID must match sketchId.',
          `${entryPath}.solvedSketch.id`,
          solvedSketch.id
        );
      }
      const solver =
        entry.solver === undefined
          ? undefined
          : solverDiagnosticsV9At(entry.solver, `${entryPath}.solver`, solvedSketch);
      if ((solvedSketch.constraints.length === 0) !== (solver === undefined)) {
        fail(
          'invalid-request',
          'Solver diagnostics presence must match constrained source.',
          `${entryPath}.solver`
        );
      }
      const points = arrayAt(entry.points, `${entryPath}.points`).map((pointValue, pointIndex) => {
        const pointPath = `${entryPath}.points[${pointIndex}]`;
        const point = objectAt(pointValue, pointPath);
        strictKeys(point, ['entityId', 'point', 'position'], pointPath);
        const reference = entityPointAt(
          { entityId: point.entityId, point: point.point },
          pointPath
        );
        return {
          ...reference,
          position: pointAt(point.position, `${pointPath}.position`),
        };
      });
      return {
        sketchId,
        solvedSketch,
        points,
        ...(solver === undefined ? {} : { solver }),
      };
    }
  );

  const common = parseEngineResponseV6({
    protocolVersion: 6,
    requestId,
    ok: true,
    result: {
      type: 'document-evaluated',
      solvedSketches: solvedSketches.map((entry) => ({
        sketchId: entry.sketchId,
        solvedSketch: {
          id: entry.solvedSketch.id,
          name: entry.solvedSketch.name,
          plane: entry.solvedSketch.plane,
          entities: structuredClone(entry.solvedSketch.entities),
          constraints: [],
        },
      })),
      featureResults: result.featureResults,
      bodies: result.bodies,
    },
  });
  if (!common.ok) {
    return fail('invalid-request', 'Protocol v10 success failed shared feature-history validation.');
  }
  return {
    protocolVersion: 10,
    requestId,
    ok: true,
    result: {
      type: 'document-evaluated',
      solvedSketches,
      featureResults: common.result.featureResults,
      bodies: common.result.bodies,
    },
  };
}

export function parseEngineResponseV10Json(input: string): EngineResponseV10 {
  let value: unknown;
  try {
    value = JSON.parse(input) as unknown;
  } catch (error: unknown) {
    return fail(
      'invalid-json',
      `Response is not valid JSON: ${
        error instanceof Error ? error.message : 'Unknown JSON parsing failure.'
      }`,
      '$'
    );
  }
  return parseEngineResponseV10(value);
}


export function correlateDocumentResultV10(
  sourceValue: CadDocumentV6,
  result: DocumentEvaluatedResultV10
): DocumentEvaluatedResultV10 {
  const source = validateCadDocumentV6(sourceValue);
  if (result.solvedSketches.length !== source.sketches.length)
    fail(
      'invalid-reference',
      'v10 requires one ordered result per source sketch.',
      '$.result.solvedSketches'
    );
  source.sketches.forEach((authored, si) => {
    const entry = result.solvedSketches[si];
    const solved = entry.solvedSketch;
    const path = `$.result.solvedSketches[${si}]`;
    const reject = (message: string, id?: string): never =>
      fail('invalid-reference', message, path, id);
    if (
      entry.sketchId !== authored.id ||
      solved.id !== authored.id ||
      solved.name !== authored.name ||
      solved.plane !== authored.plane ||
      solved.entities.length !== authored.entities.length ||
      !valuesExactlyEqual(solved.constraints, authored.constraints)
    )
      reject('v10 changed source identity, declarations or order.', authored.id);
    const topology = v9Topology(authored);
    if (entry.points.length !== topology.handles.length)
      reject('v10 must return every point handle exactly once in source order.');
    const owned = new Set<number>();
    const radii = new Set<string>();
    const mark = (r: EntityPointReferenceV1) => owned.add(topology.group(r));
    const markLine = (id: string) => {
      mark({ entityId: id, point: 'start' });
      mark({ entityId: id, point: 'end' });
    };
    const center = (id: string) => ({ entityId: id, point: 'center' }) as const;
    authored.constraints.forEach((c) => {
      switch (c.type) {
        case 'distance':
        case 'coincident':
          mark(c.first);
          mark(c.second);
          break;
        case 'fixed-point':
          mark(c.point);
          break;
        case 'tangent': {
          mark(c.first);
          mark(c.second);
          const firstEntity = authored.entities.find((entity) => entity.id === c.first.entityId);
          const secondEntity = authored.entities.find((entity) => entity.id === c.second.entityId);
          const lineId =
            firstEntity?.type === 'line'
              ? c.first.entityId
              : secondEntity?.type === 'line'
                ? c.second.entityId
                : undefined;
          if (lineId === undefined) {
            return reject('Tangent lost its authoritative line endpoint.', c.id);
          }
          markLine(lineId);
          break;
        }
        case 'point-on-line':
          mark(c.point);
          markLine(c.lineId);
          break;
        case 'point-on-circle':
          mark(c.point);
          mark(center(c.circleId));
          radii.add(c.circleId);
          break;
        case 'horizontal':
        case 'vertical':
          markLine(c.lineId);
          break;
        case 'parallel':
        case 'perpendicular':
        case 'equal-length':
        case 'angle':
          markLine(c.firstLineId);
          markLine(c.secondLineId);
          break;
        case 'concentric':
          mark(center(c.firstCurveId));
          mark(center(c.secondCurveId));
          break;
        case 'radial-dimension':
          radii.add(c.curveId);
          break;
        case 'equal-radius':
          radii.add(c.firstCurveId);
          radii.add(c.secondCurveId);
          break;
      }
    });
    authored.entities.forEach((e) => {
      if (
        e.type === 'arc' &&
        (radii.has(e.id) ||
          (['center', 'start', 'end'] as const).some((point) =>
            owned.has(topology.group({ entityId: e.id, point }))
          ))
      ) {
        for (const point of ['center', 'start', 'end'] as const) mark({ entityId: e.id, point });
        radii.add(e.id);
      }
    });
    const point = (r: EntityPointReferenceV1) => entry.points[topology.index(r)].position;
    const entities = new Map(solved.entities.map((e) => [e.id, e]));
    const curve = (id: string) => {
      const e = entities.get(id);
      if (!e || e.type === 'line') return reject('Missing authoritative curve.', id);
      return e;
    };
    const line = (id: string) => {
      const a = point({ entityId: id, point: 'start' }),
        b = point({ entityId: id, point: 'end' });
      const x = b.x - a.x,
        y = b.y - a.y;
      return { a, b, x, y, length: Math.hypot(x, y) };
    };
    entry.points.forEach((p, i) => {
      const expected = topology.handles[i];
      if (p.entityId !== expected.entityId || p.point !== expected.point)
        reject('Missing, duplicated, reordered or injected endpoint result.', expected.entityId);
      const canonical = entry.points[topology.roots[i]].position;
      if (!wirePointsEqual(p.position, canonical))
        reject('Detached explicit coincidence member.', p.entityId);
      const entity = entities.get(p.entityId);
      if (!entity) return reject('Missing endpoint entity.', p.entityId);
      const reconstructed = v9Point(entity, p.point);
      if (entity.type === 'arc' && p.point !== 'center') {
        if (
          !v9NearPoint(p.position, reconstructed, entity.radius) ||
          !v9Near(
            Math.hypot(p.position.x - entity.center.x, p.position.y - entity.center.y),
            entity.radius
          )
        )
          reject('Arc endpoint violates authoritative circle or angle reconstruction.', p.entityId);
      } else if (!wirePointsEqual(p.position, reconstructed))
        reject('Point result disagrees with solved source.', p.entityId);
      if (
        !owned.has(topology.roots[i]) &&
        (entity.type === 'arc' && p.point !== 'center'
          ? !v9NearPoint(p.position, expected.position, entity.radius)
          : !wirePointsEqual(p.position, expected.position))
      )
        reject('Unowned point changed.', p.entityId);
    });
    authored.entities.forEach((before, i) => {
      const after = solved.entities[i];
      if (before.type !== after.type || before.id !== after.id)
        reject('Entity identity/type/order changed.', before.id);
      if (
        before.type !== 'line' &&
        after.type !== 'line' &&
        !radii.has(before.id) &&
        before.radius !== after.radius
      )
        reject('Unparticipating radius changed.', before.id);
      if (before.type === 'arc' && after.type === 'arc') {
        if (!radii.has(before.id)) {
          if (before.startAngle !== after.startAngle || before.endAngle !== after.endAngle)
            reject('Unowned arc angles changed.', before.id);
        } else {
          const tau = 2 * Math.PI;
          const sweep = (((before.endAngle - before.startAngle) % tau) + tau) % tau;
          if (
            !Number.isFinite(before.endAngle - before.startAngle) ||
            Math.abs(before.endAngle - before.startAngle) > tau ||
            sweep <= 1e-10 ||
            sweep >= tau - 1e-10
          )
            reject('Unsupported source arc branch.', before.id);
          const unwrap = (angle: number, seed: number) => {
            const delta = ((((angle - seed + Math.PI) % tau) + tau) % tau) - Math.PI;
            if (Math.abs(Math.abs(delta) - Math.PI) <= 1e-10)
              reject('Ambiguous half-turn endpoint motion.', before.id);
            return seed + delta;
          };
          const a = point({ entityId: before.id, point: 'start' }),
            b = point({ entityId: before.id, point: 'end' });
          const first = unwrap(
            Math.atan2(a.y - after.center.y, a.x - after.center.x),
            before.startAngle
          );
          const last = unwrap(
            Math.atan2(b.y - after.center.y, b.x - after.center.x),
            before.startAngle + sweep
          );
          if (
            !v9Near(after.startAngle, first) ||
            !v9Near(after.endAngle, last) ||
            after.endAngle - after.startAngle <= 1e-10 ||
            after.endAngle - after.startAngle >= tau - 1e-10
          )
            reject('Arc angle branch changed without continuous endpoint authority.', before.id);
        }
      }
    });
    const residuals = new Map(
      entry.solver?.perConstraintResiduals.map((r) => [r.constraintId, r.residual]) ?? []
    );
    authored.constraints.forEach((c) => {
      let residual = 0;
      switch (c.type) {
        case 'fixed-point':
          if (!wirePointsEqual(point(c.point), c.position))
            reject('Fixed point target changed.', c.id);
          break;
        case 'coincident':
          if (!wirePointsEqual(point(c.first), point(c.second)))
            reject('Coincident points detached.', c.id);
          break;
        case 'radial-dimension':
          if (curve(c.curveId).radius !== (c.mode === 'radius' ? c.value : c.value / 2))
            reject('Direct radial target changed.', c.id);
          break;
        case 'equal-radius':
          if (curve(c.firstCurveId).radius !== curve(c.secondCurveId).radius)
            reject('Equal radii diverged.', c.id);
          break;
        case 'concentric':
          if (!wirePointsEqual(curve(c.firstCurveId).center, curve(c.secondCurveId).center))
            reject('Concentric centers detached.', c.id);
          break;
        case 'distance': {
          const a = point(c.first),
            b = point(c.second);
          residual = Math.hypot(b.x - a.x, b.y - a.y) - c.value;
          break;
        }
        case 'point-on-circle': {
          const p = point(c.point),
            e = curve(c.circleId);
          residual = Math.hypot(p.x - e.center.x, p.y - e.center.y) - e.radius;
          break;
        }
        case 'point-on-line': {
          const p = point(c.point),
            l = line(c.lineId);
          residual = (l.x * (p.y - l.a.y) - l.y * (p.x - l.a.x)) / l.length;
          break;
        }
        case 'tangent': {
          const firstEntity = authored.entities.find((entity) => entity.id === c.first.entityId);
          const secondEntity = authored.entities.find((entity) => entity.id === c.second.entityId);
          const lineReference = firstEntity?.type === 'line' ? c.first : c.second;
          const arcReference = firstEntity?.type === 'arc' ? c.first : c.second;
          if (
            !firstEntity ||
            !secondEntity ||
            !(
              (firstEntity.type === 'line' && secondEntity.type === 'arc') ||
              (firstEntity.type === 'arc' && secondEntity.type === 'line')
            )
          )
            reject('Tangent endpoint identity no longer matches one line and one arc.', c.id);
          const p = point(lineReference);
          const l = line(lineReference.entityId);
          const arc = curve(arcReference.entityId);
          if (arc.type !== 'arc') reject('Tangent curve is no longer an arc.', c.id);
          const qx = p.x - arc.center.x;
          const qy = p.y - arc.center.y;
          const radialLength = Math.hypot(qx, qy);
          residual = (l.x * qx + l.y * qy) / (l.length * radialLength);
          break;
        }
        case 'horizontal':
          residual = line(c.lineId).y;
          break;
        case 'vertical':
          residual = line(c.lineId).x;
          break;
        case 'parallel':
        case 'perpendicular':
        case 'equal-length':
        case 'angle': {
          const a = line(c.firstLineId),
            b = line(c.secondLineId);
          const cross = a.x * b.y - a.y * b.x,
            dot = a.x * b.x + a.y * b.y;
          if (c.type === 'parallel') residual = cross / (a.length * b.length);
          else if (c.type === 'perpendicular') residual = dot / (a.length * b.length);
          else if (c.type === 'equal-length') residual = a.length - b.length;
          else {
            const delta = Math.atan2(cross, dot) - c.value;
            residual =
              ((((delta + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI;
          }
          break;
        }
      }
      if (
        !Number.isFinite(residual) ||
        Math.abs(residual) > V9_CURVE_ABSOLUTE_TOLERANCE ||
        !v9Near(Math.abs(residual), residuals.get(c.id) ?? NaN)
      )
        reject('Returned source violates a declared constraint or diagnostic residual.', c.id);
    });
    if ((entry.solver !== undefined) !== authored.constraints.length > 0)
      reject('Diagnostic presence changed.');
    if (
      entry.solver &&
      (entry.solver.pointHandleCount !== topology.handles.length ||
        entry.solver.pointGroupCount !== new Set(topology.roots).size ||
        entry.solver.scalarGroupCount !== authored.entities.filter((e) => e.type !== 'line').length)
    )
      reject('Diagnostic topology/scalar counts differ from persistent source.');
  });
  if (result.featureResults.length !== source.features.length) {
    fail(
      'invalid-reference',
      'Protocol v10 feature-result count must match submitted feature count.',
      '$.result.featureResults'
    );
  }
  const lineages = new Map<string, { appliedFeatureIds: string[]; sourceSketchIds: string[] }>();
  const seedOrder: string[] = [];
  source.features.forEach((feature, historyPosition) => {
    const bodyId = feature.operation === 'new-body' ? feature.id : (feature.targetBodyId as string);
    const expectedEffect = feature.operation === 'new-body' ? 'created' : 'modified';
    const featureResult = result.featureResults[historyPosition];
    if (
      featureResult.featureId !== feature.id ||
      featureResult.operation !== feature.operation ||
      featureResult.bodyId !== bodyId ||
      featureResult.effect !== expectedEffect ||
      featureResult.historyPosition !== historyPosition
    ) {
      fail(
        'invalid-reference',
        `Protocol v10 feature result at position ${historyPosition} does not match submitted feature '${feature.id}'.`,
        `$.result.featureResults[${historyPosition}]`,
        feature.id
      );
    }
    if (feature.operation === 'new-body') {
      seedOrder.push(bodyId);
      lineages.set(bodyId, {
        appliedFeatureIds: [feature.id],
        sourceSketchIds: [feature.sketchId],
      });
      return;
    }
    const lineage = lineages.get(bodyId);
    if (lineage === undefined) {
      fail(
        'invalid-reference',
        `Submitted feature '${feature.id}' targets unknown body '${bodyId}'.`,
        `$.features[${historyPosition}].targetBodyId`,
        bodyId
      );
    }
    lineage.appliedFeatureIds.push(feature.id);
    lineage.sourceSketchIds.push(feature.sketchId);
  });

  if (result.bodies.length !== seedOrder.length) {
    fail(
      'invalid-reference',
      'Protocol v10 final-body count must match submitted seed lineages.',
      '$.result.bodies'
    );
  }
  seedOrder.forEach((bodyId, bodyIndex) => {
    const body = result.bodies[bodyIndex];
    const lineage = lineages.get(bodyId) as {
      appliedFeatureIds: string[];
      sourceSketchIds: string[];
    };
    const lastFeatureId = lineage.appliedFeatureIds[lineage.appliedFeatureIds.length - 1];
    if (
      body.bodyId !== bodyId ||
      body.seedFeatureId !== bodyId ||
      body.lastFeatureId !== lastFeatureId ||
      !valuesExactlyEqual(body.appliedFeatureIds, lineage.appliedFeatureIds) ||
      !valuesExactlyEqual(body.sourceSketchIds, lineage.sourceSketchIds) ||
      body.mesh.sourceFeatureId !== lastFeatureId
    ) {
      fail(
        'invalid-reference',
        `Protocol v10 final body at position ${bodyIndex} does not match seed lineage '${bodyId}'.`,
        `$.result.bodies[${bodyIndex}]`,
        bodyId
      );
    }
  });
  return result;
}
