import type { SketchEntityV1 } from '../engine/cad-contract';

const GENERATED_ID = /^(?:line|circle|arc)-(\d+)$/u;

export function deriveNextEntitySequence(entities: readonly SketchEntityV1[]): number {
  const seen = new Set<string>();
  let next = 1;
  for (const entity of entities) {
    if (seen.has(entity.id)) throw new RangeError(`Duplicate entity ID '${entity.id}'.`);
    seen.add(entity.id);
    const match = GENERATED_ID.exec(entity.id);
    if (match) {
      const suffix = Number(match[1]);
      if (!Number.isSafeInteger(suffix) || suffix < 0 || suffix >= Number.MAX_SAFE_INTEGER) {
        throw new RangeError(`Entity ID '${entity.id}' has an unsafe generated sequence.`);
      }
      next = Math.max(next, suffix + 1);
    }
  }
  return next;
}

export class SketchIdAllocator {
  private readonly reserved: Set<string>;
  private sequence: number;

  constructor(
    entities: readonly SketchEntityV1[] = [],
    nextSequence = deriveNextEntitySequence(entities),
    additionalReservedIds: readonly string[] = [],
  ) {
    if (!Number.isSafeInteger(nextSequence) || nextSequence < 1) {
      throw new RangeError('Next entity sequence must be a positive safe integer.');
    }
    this.reserved = new Set(additionalReservedIds);
    for (const entity of entities) {
      if (this.reserved.has(entity.id)) throw new RangeError(`Duplicate reserved ID '${entity.id}'.`);
      this.reserved.add(entity.id);
    }
    this.sequence = Math.max(nextSequence, deriveNextEntitySequence(entities));
  }

  get nextSequence(): number {
    return this.sequence;
  }

  allocate(type: SketchEntityV1['type']): string {
    while (true) {
      if (!Number.isSafeInteger(this.sequence) || this.sequence >= Number.MAX_SAFE_INTEGER) {
        throw new RangeError('Entity ID sequence is exhausted.');
      }
      const id = `${type}-${this.sequence}`;
      this.sequence += 1;
      if (!this.reserved.has(id)) {
        this.reserved.add(id);
        return id;
      }
    }
  }

  reserve(id: string): void {
    if (id.length === 0 || id.trim() !== id) throw new RangeError('Reserved ID must be non-empty and trimmed.');
    if (this.reserved.has(id)) throw new RangeError(`ID '${id}' is already reserved.`);
    this.reserved.add(id);
  }
}
