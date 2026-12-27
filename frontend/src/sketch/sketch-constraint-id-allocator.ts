const GENERATED_CONSTRAINT_ID = /^constraint-(\d+)$/u;

export function deriveNextConstraintSequence(
  constraints: readonly { id: string }[],
): number {
  const seen = new Set<string>();
  let next = 1;
  for (const constraint of constraints) {
    if (seen.has(constraint.id)) throw new RangeError(`Duplicate constraint ID '${constraint.id}'.`);
    seen.add(constraint.id);
    const match = GENERATED_CONSTRAINT_ID.exec(constraint.id);
    if (!match) continue;
    const suffix = Number(match[1]);
    if (!Number.isSafeInteger(suffix) || suffix < 0 || suffix >= Number.MAX_SAFE_INTEGER) {
      throw new RangeError(`Constraint ID '${constraint.id}' has an unsafe generated sequence.`);
    }
    next = Math.max(next, suffix + 1);
  }
  return next;
}

export class SketchConstraintIdAllocator {
  private readonly reserved: Set<string>;
  private sequence: number;

  constructor(
    constraints: readonly { id: string }[] = [],
    nextSequence = deriveNextConstraintSequence(constraints),
    additionalReservedIds: readonly string[] = [],
  ) {
    if (!Number.isSafeInteger(nextSequence) || nextSequence < 1) {
      throw new RangeError('Next constraint sequence must be a positive safe integer.');
    }
    this.reserved = new Set(additionalReservedIds);
    for (const constraint of constraints) {
      if (this.reserved.has(constraint.id)) {
        throw new RangeError(`Duplicate reserved ID '${constraint.id}'.`);
      }
      this.reserved.add(constraint.id);
    }
    this.sequence = Math.max(nextSequence, deriveNextConstraintSequence(constraints));
  }

  get nextSequence(): number {
    return this.sequence;
  }

  allocate(): string {
    while (true) {
      if (!Number.isSafeInteger(this.sequence) || this.sequence >= Number.MAX_SAFE_INTEGER) {
        throw new RangeError('Constraint ID sequence is exhausted.');
      }
      const id = `constraint-${this.sequence}`;
      this.sequence += 1;
      if (!this.reserved.has(id)) {
        this.reserved.add(id);
        return id;
      }
    }
  }
}
