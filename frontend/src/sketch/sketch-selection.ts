import type { Point2V1, SketchEntityV1 } from '../engine/cad-contract';
import { pointsEqual } from './sketch-geometry';
import type { SketchSelectionReference } from './sketch-types';

function sameReference(first: SketchSelectionReference, second: SketchSelectionReference): boolean {
  return first.entityId === second.entityId && first.target === second.target;
}

export function updateSketchSelection(
  current: readonly SketchSelectionReference[],
  hit: SketchSelectionReference | undefined,
  additive: boolean,
): SketchSelectionReference[] {
  if (!hit) return additive ? [...current] : [];
  if (!additive) return [{ ...hit }];
  const index = current.findIndex((reference) => sameReference(reference, hit));
  if (index >= 0) return current.filter((_, candidateIndex) => candidateIndex !== index).map((item) => ({ ...item }));
  return [...current.map((item) => ({ ...item })), { ...hit }];
}

export function validateSketchSelection(
  selection: readonly SketchSelectionReference[],
  entities: readonly SketchEntityV1[],
): SketchSelectionReference[] {
  const byId = new Map(entities.map((entity) => [entity.id, entity]));
  const seen = new Set<string>();
  return selection.map((reference) => {
    const entity = byId.get(reference.entityId);
    if (!entity) throw new RangeError(`Selected entity '${reference.entityId}' does not exist.`);
    const key = `${reference.entityId}\u0000${reference.target}`;
    if (seen.has(key)) throw new RangeError(`Selection '${reference.entityId}:${reference.target}' is duplicated.`);
    seen.add(key);
    const valid = reference.target === 'entity' ||
      (entity.type === 'line' && (reference.target === 'start' || reference.target === 'end')) ||
      (entity.type === 'circle' && (reference.target === 'center' || reference.target === 'radius')) ||
      (entity.type === 'arc' && ['center', 'radius', 'arc-start', 'arc-end', 'start', 'end'].includes(reference.target));
    if (!valid) throw new RangeError(`Selection target '${reference.target}' is invalid for '${entity.type}'.`);
    return { ...reference };
  });
}

export function exactCoincidentLineEndpoints(
  entities: readonly SketchEntityV1[],
  entityId: string,
  endpoint: 'start' | 'end',
): SketchSelectionReference[] {
  const source = entities.find((entity) => entity.id === entityId);
  if (!source || source.type !== 'line') throw new RangeError(`Line '${entityId}' does not exist.`);
  const point = source[endpoint];
  const connected: SketchSelectionReference[] = [];
  for (const entity of entities) {
    if (entity.type !== 'line') continue;
    if (pointsEqual(entity.start, point)) connected.push({ entityId: entity.id, target: 'start' });
    if (pointsEqual(entity.end, point)) connected.push({ entityId: entity.id, target: 'end' });
  }
  return connected;
}

export function selectedEntityIds(selection: readonly SketchSelectionReference[]): string[] {
  return [...new Set(selection.map((reference) => reference.entityId))];
}

export function translatePoint(point: Point2V1, delta: Point2V1): Point2V1 {
  return { x: point.x + delta.x, y: point.y + delta.y };
}
