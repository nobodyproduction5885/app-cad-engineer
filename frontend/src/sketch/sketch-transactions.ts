import type { SketchConstraintV6, SketchEntityV1 } from '../engine/cad-contract';
import { cloneEntities, entitiesEqual } from './sketch-geometry';

export interface SketchDocumentState {
  entities: SketchEntityV1[];
  constraints: SketchConstraintV6[];
}

export interface SketchTransaction {
  label: string;
  before: SketchDocumentState;
  after: SketchDocumentState;
}

function cloneState(state: SketchDocumentState): SketchDocumentState {
  const constraints = (state as Partial<SketchDocumentState>).constraints;
  return {
    entities: cloneEntities(state.entities),
    ...(constraints === undefined ? {} : { constraints: structuredClone(constraints) }),
  } as SketchDocumentState;
}

function statesEqual(left: SketchDocumentState, right: SketchDocumentState): boolean {
  return (
    entitiesEqual(left.entities, right.entities) &&
    JSON.stringify(left.constraints) === JSON.stringify(right.constraints)
  );
}

export class SketchTransactionHistory {
  private readonly undoStack: SketchTransaction[] = [];
  private readonly redoStack: SketchTransaction[] = [];

  constructor(readonly limit = 100) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('History limit must be a positive safe integer.');
  }

  get canUndo(): boolean { return this.undoStack.length > 0; }
  get canRedo(): boolean { return this.redoStack.length > 0; }
  get undoCount(): number { return this.undoStack.length; }
  get redoCount(): number { return this.redoStack.length; }

  commit(label: string, before: SketchDocumentState, after: SketchDocumentState): boolean {
    if (label.trim().length === 0) throw new RangeError('Transaction label cannot be empty.');
    if (statesEqual(before, after)) return false;
    this.undoStack.push({ label, before: cloneState(before), after: cloneState(after) });
    if (this.undoStack.length > this.limit) this.undoStack.splice(0, this.undoStack.length - this.limit);
    this.redoStack.length = 0;
    return true;
  }

  undo(current: SketchDocumentState): SketchDocumentState | undefined {
    const transaction = this.undoStack.pop();
    if (!transaction) return undefined;
    this.redoStack.push({ ...transaction, before: cloneState(transaction.before), after: cloneState(current) });
    return cloneState(transaction.before);
  }

  redo(current: SketchDocumentState): SketchDocumentState | undefined {
    const transaction = this.redoStack.pop();
    if (!transaction) return undefined;
    this.undoStack.push({ ...transaction, before: cloneState(current), after: cloneState(transaction.after) });
    return cloneState(transaction.after);
  }

  clear(): void {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }
}
