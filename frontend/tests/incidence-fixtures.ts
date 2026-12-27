import { readFileSync } from 'node:fs';
import { validateCadDocumentV5 } from '../src/engine/cad-contract-validation';
import { createWorkspaceSketchNodeV5 } from '../src/workspace/canonical-document';
import {
  createDefaultWorkspaceSketchEditor,
  parseWorkspaceSnapshotV8,
} from '../src/workspace/workspace-persistence';
export function incidenceSnapshot(name = 'valid-d-profile') {
  const document = validateCadDocumentV5(
    JSON.parse(
      readFileSync(new URL(`../../fixtures/cad-engine/v9/${name}.json`, import.meta.url), 'utf8')
    ).command.document
  );
  const nodes = document.sketches.map(createWorkspaceSketchNodeV5);
  return parseWorkspaceSnapshotV8({
    workspaceVersion: 8,
    document,
    graph: [
      ...nodes.map((n) => ({ id: n.id, type: n.type, name: n.name, dependencies: [] })),
      ...document.features.map((f) => ({
        id: f.id,
        type: 'feature',
        name: f.name,
        dependencies: [f.sketchId],
      })),
    ],
    activeSketchId: document.sketches[0].id,
    viewportMode: 'sketch',
    sketchEditors: Object.fromEntries(
      nodes.map((n) => [n.id, { ...createDefaultWorkspaceSketchEditor([n]), loadedSketchId: n.id }])
    ),
    nextSketchSequence: 2,
    nextFeatureSequence: 2,
    bodyVisibility: Object.fromEntries(document.features.map((f) => [f.id, true])),
  });
}
