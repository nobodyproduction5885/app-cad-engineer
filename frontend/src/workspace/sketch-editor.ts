import type { SketchConstraintV6, SketchEntityV1, SketchV6 } from '../engine/cad-contract';
import {
  CadContractError,
  validateCadDocumentV6,
} from '../engine/cad-contract-validation';
import type {
  EngineEvaluationState,
  WorkspaceNodeV2,
  WorkspaceState,
} from './workspace-types';

export interface LoadedSketchIdentity {
  id: string;
  name: string;
}

export interface SketchEditorWorkspace {
  getSnapshot: () => WorkspaceState;
  saveSketch(sketch: SketchV6): Promise<EngineEvaluationState>;
  replaceSketch(sketch: SketchV6): Promise<EngineEvaluationState>;
}

export type SketchEditorCommitResult =
  | {
      operation: 'saved';
      sketch: SketchV6;
      evaluation: EngineEvaluationState;
    }
  | {
      operation: 'updated';
      sketch: SketchV6;
      evaluation: EngineEvaluationState;
    };

export interface SketchEditorActionState {
  operation: 'save' | 'update';
  label: 'Save sketch' | 'Update sketch';
  disabled: boolean;
  title: string;
}

function validatedEditorSketch(sketch: SketchV6): SketchV6 {
  return validateCadDocumentV6({
    documentVersion: 6,
    units: 'millimeter',
    sketches: [sketch],
    features: [],
  }).sketches[0];
}

export function loadedSketchMatchesWorkspace(
  nodes: readonly WorkspaceNodeV2[],
  loadedSketch: LoadedSketchIdentity | undefined,
): boolean {
  if (loadedSketch === undefined) return false;
  const existing = nodes.find((node) => node.type === 'sketch' && node.id === loadedSketch.id);
  return existing?.id === loadedSketch.id && existing.name === loadedSketch.name;
}

export function sketchEditorActionState(
  nodes: readonly WorkspaceNodeV2[],
  loadedSketch: LoadedSketchIdentity | undefined,
  entityCount: number,
): SketchEditorActionState {
  const loadedMatches = loadedSketchMatchesWorkspace(nodes, loadedSketch);
  if (!loadedMatches) {
    return {
      operation: 'save',
      label: 'Save sketch',
      disabled: entityCount === 0,
      title:
        entityCount === 0
          ? 'Draw a closed line profile before saving it.'
          : 'Save the current 2D sketch',
    };
  }
  return {
    operation: 'update',
    label: 'Update sketch',
    disabled: false,
    title:
      entityCount === 0
        ? 'Submit the empty loaded source and show the authoritative engine error.'
        : 'Update the loaded sketch and reevaluate its extrusion',
  };
}

export async function commitEditorSketch(
  workspace: SketchEditorWorkspace,
  entities: readonly SketchEntityV1[],
  loadedSketch?: LoadedSketchIdentity,
  constraints: readonly SketchConstraintV6[] = [],
): Promise<SketchEditorCommitResult> {
  const state = workspace.getSnapshot();
  const existing = loadedSketch === undefined
    ? undefined
    : state.nodes.find((node) => node.type === 'sketch' && node.id === loadedSketch.id);
  if (existing === undefined) {
    if (loadedSketch !== undefined) {
      throw new CadContractError(
        'invalid-reference',
        `Loaded sketch '${loadedSketch.id}' no longer exists in the workspace.`,
        '$.loadedSketchIdentity',
        loadedSketch.id,
      );
    }
    if (entities.length === 0) {
      throw new CadContractError(
        'invalid-request',
        'The new sketch canvas is empty. Draw source geometry before saving it.',
        '$.sketches[0].entities',
      );
    }
    let sequence = state.nextSketchSequence;
    let id = `sketch-${sequence}`;
    while (state.nodes.some((node) => node.id === id)) {
      sequence += 1;
      id = `sketch-${sequence}`;
    }
    const sketch = validatedEditorSketch({
      id,
      name: `Sketch ${sequence}`,
      plane: 'xy',
      entities: [...entities],
      constraints: structuredClone([...constraints]),
    });
    const evaluation = await workspace.saveSketch(sketch);
    return {
      operation: 'saved',
      sketch,
      evaluation,
    };
  }

  if (!loadedSketchMatchesWorkspace(state.nodes, loadedSketch)) {
    throw new CadContractError(
      'invalid-reference',
      `Load sketch '${existing.id}' before updating its canonical input.`,
      '$.loadedSketchIdentity',
      loadedSketch?.id ?? existing.id,
    );
  }

  const sketch = validatedEditorSketch({
    id: existing.id,
    name: existing.name,
    plane: 'xy',
    entities: [...entities],
    constraints: structuredClone([...constraints]),
  });
  const evaluation = await workspace.replaceSketch(sketch);
  return { operation: 'updated', sketch, evaluation };
}
