import type {
  CadDocumentV1,
  CadDocumentV2,
  CadDocumentV3,
  CadDocumentV4,
  CadDocumentV5,
  CadDocumentV6,
  ExtrudeFeatureV1,
  ExtrudeFeatureV2,
  SketchV1,
  SketchV3,
  SketchV4,
  SketchV5,
  SketchV6,
} from '../engine/cad-contract';
import {
  CadContractError,
  validateCadDocument,
  validateCadDocumentV2,
  validateCadDocumentV3,
  validateCadDocumentV4,
  validateCadDocumentV5,
  validateCadDocumentV6,
} from '../engine/cad-contract-validation';
import { fitCameraToEntities } from '../sketch/sketch-camera';
import { deriveNextEntitySequence } from '../sketch/sketch-id-allocator';
import { deriveNextConstraintSequence } from '../sketch/sketch-constraint-id-allocator';
import type {
  WorkspaceExtrudeNodeV1,
  WorkspaceExtrudeNodeV2,
  WorkspaceNodeV2,
  WorkspaceNodeV1,
  WorkspaceSketchNodeV1,
  WorkspaceSnapshotV1,
  WorkspaceSnapshotV3,
} from './workspace-types';

export interface CanonicalExtrudeDocument {
  document: CadDocumentV1;
  featureId: string;
}

export function buildCanonicalDocumentV2(nodes: readonly WorkspaceNodeV2[]): CadDocumentV2 {
  const ids = new Set<string>();
  const sketches: SketchV1[] = [];
  const features: ExtrudeFeatureV2[] = [];
  const establishedSketches = new Set<string>();
  const createdBodies = new Set<string>();

  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    if (ids.has(node.id)) {
      invalidWorkspace(`Workspace node '${node.id}' is duplicated.`, `$.nodes[${index}].id`, node.id);
    }
    ids.add(node.id);
    if (node.type === 'sketch') {
      if (node.dependencies.length !== 0) {
        invalidWorkspace(`Sketch '${node.id}' cannot have dependencies.`, `$.nodes[${index}].dependencies`, node.id);
      }
      const source = node.data.document.documentVersion === 3 || node.data.document.documentVersion === 4
        ? (() => {
            const current = node.data.document.documentVersion === 3
              ? validateCadDocumentV3(node.data.document)
              : validateCadDocumentV4(node.data.document);
            const relation = current.sketches[0]?.constraints.find(
              (constraint) => constraint.type !== 'distance' && constraint.type !== 'fixed-point',
            );
            if (relation !== undefined) {
              invalidWorkspace(
                `Legacy document-v1 projection cannot represent '${relation.type}' constraint '${relation.id}'.`,
                `$.nodes[${index}].data.document.sketches[0].constraints`,
                relation.id,
              );
            }
            return validateCadDocument({
              documentVersion: 1,
              units: current.units,
              sketches: current.sketches.map((sketch) => ({
                ...sketch,
                constraints: sketch.constraints.filter(
                  (constraint) => constraint.type === 'distance' || constraint.type === 'fixed-point',
                ),
              })),
              features: [],
            });
          })()
        : validateCadDocument(node.data.document);
      if (
        node.data.sketchId !== node.id ||
        source.sketches.length !== 1 ||
        source.features.length !== 0 ||
        source.sketches[0].id !== node.id ||
        source.sketches[0].name !== node.name
      ) {
        invalidWorkspace(
          `Sketch node '${node.id}' must contain exactly its matching source sketch.`,
          `$.nodes[${index}].data`,
          node.id,
        );
      }
      sketches.push(source.sketches[0]);
      establishedSketches.add(node.id);
      continue;
    }

    const feature = node.data;
    const expectedDependencies = feature.operation === 'new-body'
      ? [feature.sketchId]
      : [feature.sketchId, feature.targetBodyId];
    if (
      feature.id !== node.id ||
      feature.name !== node.name ||
      node.dependencies.length !== expectedDependencies.length ||
      node.dependencies.some((dependency, dependencyIndex) => dependency !== expectedDependencies[dependencyIndex])
    ) {
      invalidWorkspace(
        `Feature node '${node.id}' dependencies must match its sketch and target body.`,
        `$.nodes[${index}]`,
        node.id,
      );
    }
    if (!establishedSketches.has(feature.sketchId)) {
      invalidWorkspace(
        `Feature '${feature.id}' must follow source sketch '${feature.sketchId}'.`,
        `$.nodes[${index}].data.sketchId`,
        feature.sketchId,
      );
    }
    if (feature.operation === 'new-body') {
      createdBodies.add(feature.id);
    } else if (feature.targetBodyId === undefined || !createdBodies.has(feature.targetBodyId)) {
      invalidWorkspace(
        `Feature '${feature.id}' must target a body created by an earlier feature.`,
        `$.nodes[${index}].data.targetBodyId`,
        feature.targetBodyId,
      );
    }
    features.push({ ...feature });
  }

  return validateCadDocumentV2({
    documentVersion: 2,
    units: 'millimeter',
    sketches,
    features,
  });
}

export function buildCanonicalDocumentV3(nodes: readonly WorkspaceNodeV2[]): CadDocumentV3 {
  const ids = new Set<string>();
  const sketches: SketchV3[] = [];
  const features: ExtrudeFeatureV2[] = [];
  const establishedSketches = new Set<string>();
  const createdBodies = new Set<string>();

  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    if (ids.has(node.id)) {
      invalidWorkspace(`Workspace node '${node.id}' is duplicated.`, `$.nodes[${index}].id`, node.id);
    }
    ids.add(node.id);
    if (node.type === 'sketch') {
      if (node.dependencies.length !== 0) {
        invalidWorkspace(`Sketch '${node.id}' cannot have dependencies.`, `$.nodes[${index}].dependencies`, node.id);
      }
      if (node.data.document.documentVersion !== 3) {
        invalidWorkspace(`Sketch '${node.id}' must contain document-v3 source.`, `$.nodes[${index}].data.document.documentVersion`, node.id);
      }
      const source = validateCadDocumentV3(node.data.document);
      if (
        node.data.sketchId !== node.id
        || source.sketches.length !== 1
        || source.features.length !== 0
        || source.sketches[0].id !== node.id
        || source.sketches[0].name !== node.name
      ) {
        invalidWorkspace(`Sketch node '${node.id}' must contain exactly its matching source sketch.`, `$.nodes[${index}].data`, node.id);
      }
      sketches.push(source.sketches[0]);
      establishedSketches.add(node.id);
      continue;
    }
    const feature = node.data;
    const expectedDependencies = feature.operation === 'new-body'
      ? [feature.sketchId]
      : [feature.sketchId, feature.targetBodyId];
    if (
      feature.id !== node.id
      || feature.name !== node.name
      || node.dependencies.length !== expectedDependencies.length
      || node.dependencies.some((dependency, dependencyIndex) => dependency !== expectedDependencies[dependencyIndex])
    ) {
      invalidWorkspace(`Feature node '${node.id}' dependencies must match its sketch and target body.`, `$.nodes[${index}]`, node.id);
    }
    if (!establishedSketches.has(feature.sketchId)) {
      invalidWorkspace(`Feature '${feature.id}' must follow source sketch '${feature.sketchId}'.`, `$.nodes[${index}].data.sketchId`, feature.sketchId);
    }
    if (feature.operation === 'new-body') {
      createdBodies.add(feature.id);
    } else if (feature.targetBodyId === undefined || !createdBodies.has(feature.targetBodyId)) {
      invalidWorkspace(`Feature '${feature.id}' must target a body created by an earlier feature.`, `$.nodes[${index}].data.targetBodyId`, feature.targetBodyId);
    }
    features.push({ ...feature });
  }
  return validateCadDocumentV3({ documentVersion: 3, units: 'millimeter', sketches, features });
}

export function buildCanonicalDocumentV4(nodes: readonly WorkspaceNodeV2[]): CadDocumentV4 {
  const ids = new Set<string>();
  const sketches: SketchV4[] = [];
  const features: ExtrudeFeatureV2[] = [];
  const establishedSketches = new Set<string>();
  const createdBodies = new Set<string>();

  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    if (ids.has(node.id)) {
      invalidWorkspace(`Workspace node '${node.id}' is duplicated.`, `$.nodes[${index}].id`, node.id);
    }
    ids.add(node.id);
    if (node.type === 'sketch') {
      if (node.dependencies.length !== 0) {
        invalidWorkspace(`Sketch '${node.id}' cannot have dependencies.`, `$.nodes[${index}].dependencies`, node.id);
      }
      if (node.data.document.documentVersion !== 4) {
        invalidWorkspace(`Sketch '${node.id}' must contain document-v4 source.`, `$.nodes[${index}].data.document.documentVersion`, node.id);
      }
      const source = validateCadDocumentV4(node.data.document);
      if (
        node.data.sketchId !== node.id
        || source.sketches.length !== 1
        || source.features.length !== 0
        || source.sketches[0].id !== node.id
        || source.sketches[0].name !== node.name
      ) {
        invalidWorkspace(`Sketch node '${node.id}' must contain exactly its matching source sketch.`, `$.nodes[${index}].data`, node.id);
      }
      sketches.push(source.sketches[0]);
      establishedSketches.add(node.id);
      continue;
    }
    const feature = node.data;
    const expectedDependencies = feature.operation === 'new-body'
      ? [feature.sketchId]
      : [feature.sketchId, feature.targetBodyId];
    if (
      feature.id !== node.id
      || feature.name !== node.name
      || node.dependencies.length !== expectedDependencies.length
      || node.dependencies.some((dependency, dependencyIndex) => dependency !== expectedDependencies[dependencyIndex])
    ) {
      invalidWorkspace(`Feature node '${node.id}' dependencies must match its sketch and target body.`, `$.nodes[${index}]`, node.id);
    }
    if (!establishedSketches.has(feature.sketchId)) {
      invalidWorkspace(`Feature '${feature.id}' must follow source sketch '${feature.sketchId}'.`, `$.nodes[${index}].data.sketchId`, feature.sketchId);
    }
    if (feature.operation === 'new-body') {
      createdBodies.add(feature.id);
    } else if (feature.targetBodyId === undefined || !createdBodies.has(feature.targetBodyId)) {
      invalidWorkspace(`Feature '${feature.id}' must target a body created by an earlier feature.`, `$.nodes[${index}].data.targetBodyId`, feature.targetBodyId);
    }
    features.push({ ...feature });
  }
  return validateCadDocumentV4({ documentVersion: 4, units: 'millimeter', sketches, features });
}

export function buildCanonicalDocument(
  nodes: readonly (WorkspaceNodeV1 | WorkspaceNodeV2)[],
): CadDocumentV1 {
  const nodeIds = new Set<string>();
  const sketches: SketchV1[] = [];
  const features: ExtrudeFeatureV1[] = [];

  for (let nodeIndex = 0; nodeIndex < nodes.length; nodeIndex += 1) {
    const node = nodes[nodeIndex];
    if (nodeIds.has(node.id)) {
      invalidWorkspace(
        `Workspace node '${node.id}' is duplicated.`,
        `$.nodes[${nodeIndex}].id`,
        node.id,
      );
    }
    nodeIds.add(node.id);
    if (node.type === 'sketch') {
      if (node.dependencies.length !== 0) {
        invalidWorkspace(
          `Sketch '${node.id}' cannot have dependencies.`,
          `$.nodes[${nodeIndex}].dependencies`,
          node.id,
        );
      }
      const source = node.data.document.documentVersion === 3 || node.data.document.documentVersion === 4
        ? (() => {
            const current = node.data.document.documentVersion === 3
              ? validateCadDocumentV3(node.data.document)
              : validateCadDocumentV4(node.data.document);
            const relation = current.sketches[0]?.constraints.find(
              (constraint) => constraint.type !== 'distance' && constraint.type !== 'fixed-point',
            );
            if (relation !== undefined) {
              invalidWorkspace(
                `Legacy document-v1 projection cannot represent '${relation.type}' constraint '${relation.id}'.`,
                `$.nodes[${nodeIndex}].data.document.sketches[0].constraints`,
                relation.id,
              );
            }
            return validateCadDocument({
              documentVersion: 1,
              units: current.units,
              sketches: current.sketches.map((sketch) => ({
                ...sketch,
                constraints: sketch.constraints.filter(
                  (constraint) => constraint.type === 'distance' || constraint.type === 'fixed-point',
                ),
              })),
              features: [],
            });
          })()
        : validateCadDocument(node.data.document);
      if (
        node.data.sketchId !== node.id ||
        source.sketches.length !== 1 ||
        source.features.length !== 0 ||
        source.sketches[0].id !== node.id
      ) {
        invalidWorkspace(
          `Sketch node '${node.id}' must contain exactly its own source sketch and no features.`,
          `$.nodes[${nodeIndex}].data`,
          node.id,
        );
      }
      if (node.name !== source.sketches[0].name) {
        invalidWorkspace(
          `Sketch node '${node.id}' name must match its source sketch.`,
          `$.nodes[${nodeIndex}].name`,
          node.id,
        );
      }
      sketches.push(source.sketches[0]);
      continue;
    }

    if (
      node.data.id !== node.id ||
      node.name !== node.data.name ||
      node.dependencies.length !== 1 ||
      node.dependencies[0] !== node.data.sketchId
    ) {
      invalidWorkspace(
        `Feature node '${node.id}' must contain its matching extrusion and one sketch dependency.`,
        `$.nodes[${nodeIndex}]`,
        node.id,
      );
    }
    features.push({
      type: 'extrude',
      id: node.data.id,
      name: node.data.name,
      sketchId: node.data.sketchId,
      distance: node.data.distance,
    });
  }

  const sketchIds = new Set(sketches.map((sketch) => sketch.id));
  for (let featureIndex = 0; featureIndex < features.length; featureIndex += 1) {
    const feature = features[featureIndex];
    if (!sketchIds.has(feature.sketchId)) {
      invalidWorkspace(
        `Feature '${feature.id}' references missing sketch '${feature.sketchId}'.`,
        `$.features[${featureIndex}].sketchId`,
        feature.sketchId,
      );
    }
  }

  return validateCadDocument({
    documentVersion: 1,
    units: 'millimeter',
    sketches,
    features,
  });
}
function invalidWorkspace(message: string, path: string, referenceId?: string): never {
  throw new CadContractError('invalid-reference', message, path, referenceId);
}

export function createWorkspaceSketchNode(sketchValue: SketchV1): WorkspaceSketchNodeV1 {
  const document = validateCadDocument({
    documentVersion: 1,
    units: 'millimeter',
    sketches: [sketchValue],
    features: [],
  });
  const sketch = document.sketches[0];
  return {
    id: sketch.id,
    type: 'sketch',
    name: sketch.name,
    dependencies: [],
    data: { document, sketchId: sketch.id },
  };
}

export function createWorkspaceSketchNodeV3(sketchValue: SketchV3): WorkspaceSketchNodeV1 {
  const document = validateCadDocumentV3({
    documentVersion: 3,
    units: 'millimeter',
    sketches: [sketchValue],
    features: [],
  });
  const sketch = document.sketches[0];
  return {
    id: sketch.id,
    type: 'sketch',
    name: sketch.name,
    dependencies: [],
    data: { document, sketchId: sketch.id },
  };
}

export function createWorkspaceSketchNodeV4(sketchValue: SketchV4): WorkspaceSketchNodeV1 {
  const document = validateCadDocumentV4({
    documentVersion: 4,
    units: 'millimeter',
    sketches: [sketchValue],
    features: [],
  });
  const sketch = document.sketches[0];
  return {
    id: sketch.id,
    type: 'sketch',
    name: sketch.name,
    dependencies: [],
    data: { document, sketchId: sketch.id },
  };
}

export function createWorkspaceExtrudeNode(
  featureValue: ExtrudeFeatureV1,
): WorkspaceExtrudeNodeV1 {
  if (
    typeof featureValue.distance !== 'number' ||
    !Number.isFinite(featureValue.distance) ||
    featureValue.distance <= 0
  ) {
    throw new CadContractError(
      'invalid-number',
      'Extrude distance must be a positive finite number.',
      '$.features[0].distance',
      featureValue.id,
    );
  }
  return {
    id: featureValue.id,
    type: 'feature',
    name: featureValue.name,
    dependencies: [featureValue.sketchId],
    data: { ...featureValue },
  };
}

export function createWorkspaceExtrudeNodeV2(
  featureValue: ExtrudeFeatureV2,
): WorkspaceExtrudeNodeV2 {
  if (!Number.isFinite(featureValue.distance) || featureValue.distance <= 0) {
    throw new CadContractError(
      'invalid-number',
      'Extrude distance must be a positive finite number.',
      '$.features[0].distance',
      featureValue.id,
    );
  }
  if (
    (featureValue.operation === 'new-body' && featureValue.targetBodyId !== undefined) ||
    (featureValue.operation !== 'new-body' && featureValue.targetBodyId === undefined)
  ) {
    throw new CadContractError(
      'invalid-reference',
      'New-body extrusions forbid a target; join and cut extrusions require one.',
      '$.features[0].targetBodyId',
      featureValue.id,
    );
  }
  const feature = { ...featureValue };
  return {
    id: feature.id,
    type: 'feature',
    name: feature.name,
    dependencies: feature.operation === 'new-body'
      ? [feature.sketchId]
      : [feature.sketchId, feature.targetBodyId as string],
    data: { ...feature },
  };
}

export function workspaceNodesFromDocumentV2(
  documentValue: CadDocumentV2,
  graph: readonly { id: string; type: 'sketch' | 'feature'; name: string; dependencies: string[] }[],
): WorkspaceNodeV2[] {
  const document = validateCadDocumentV2(documentValue);
  const sketchById = new Map(document.sketches.map((sketch) => [sketch.id, sketch] as const));
  const featureById = new Map(document.features.map((feature) => [feature.id, feature] as const));
  const nodes = graph.map((entry): WorkspaceNodeV2 => {
    if (entry.type === 'sketch') {
      const sketch = sketchById.get(entry.id);
      if (sketch === undefined) {
        invalidWorkspace(`Graph sketch '${entry.id}' is absent from the document.`, '$.graph', entry.id);
      }
      return createWorkspaceSketchNode(sketch);
    }
    const feature = featureById.get(entry.id);
    if (feature === undefined) {
      invalidWorkspace(`Graph feature '${entry.id}' is absent from the document.`, '$.graph', entry.id);
    }
    return createWorkspaceExtrudeNodeV2(feature);
  });
  if (nodes.length !== graph.length || sketchById.size + featureById.size !== graph.length) {
    invalidWorkspace('Workspace graph and document identities must match exactly.', '$.graph');
  }
  for (let index = 0; index < graph.length; index += 1) {
    const entry = graph[index];
    const node = nodes[index];
    if (
      entry.name !== node.name ||
      entry.dependencies.length !== node.dependencies.length ||
      entry.dependencies.some((dependency, dependencyIndex) => dependency !== node.dependencies[dependencyIndex])
    ) {
      invalidWorkspace(`Graph node '${entry.id}' does not match the document.`, `$.graph[${index}]`, entry.id);
    }
  }
  buildCanonicalDocumentV2(nodes);
  return nodes;
}

export function workspaceNodesFromDocumentV3(
  documentValue: CadDocumentV3,
  graph: readonly { id: string; type: 'sketch' | 'feature'; name: string; dependencies: string[] }[],
): WorkspaceNodeV2[] {
  const document = validateCadDocumentV3(documentValue);
  const sketchById = new Map(document.sketches.map((sketch) => [sketch.id, sketch] as const));
  const featureById = new Map(document.features.map((feature) => [feature.id, feature] as const));
  const nodes = graph.map((entry): WorkspaceNodeV2 => {
    if (entry.type === 'sketch') {
      const sketch = sketchById.get(entry.id);
      if (sketch === undefined) {
        invalidWorkspace(`Graph sketch '${entry.id}' is absent from the document.`, '$.graph', entry.id);
      }
      return createWorkspaceSketchNodeV3(sketch);
    }
    const feature = featureById.get(entry.id);
    if (feature === undefined) {
      invalidWorkspace(`Graph feature '${entry.id}' is absent from the document.`, '$.graph', entry.id);
    }
    return createWorkspaceExtrudeNodeV2(feature);
  });
  if (nodes.length !== graph.length || sketchById.size + featureById.size !== graph.length) {
    invalidWorkspace('Workspace graph and document identities must match exactly.', '$.graph');
  }
  for (let index = 0; index < graph.length; index += 1) {
    const entry = graph[index];
    const node = nodes[index];
    if (
      entry.name !== node.name
      || entry.dependencies.length !== node.dependencies.length
      || entry.dependencies.some((dependency, dependencyIndex) => dependency !== node.dependencies[dependencyIndex])
    ) {
      invalidWorkspace(`Graph node '${entry.id}' does not match the document.`, `$.graph[${index}]`, entry.id);
    }
  }
  buildCanonicalDocumentV3(nodes);
  return nodes;
}

export function workspaceNodesFromDocumentV4(
  documentValue: CadDocumentV4,
  graph: readonly { id: string; type: 'sketch' | 'feature'; name: string; dependencies: string[] }[],
): WorkspaceNodeV2[] {
  const document = validateCadDocumentV4(documentValue);
  const sketchById = new Map(document.sketches.map((sketch) => [sketch.id, sketch] as const));
  const featureById = new Map(document.features.map((feature) => [feature.id, feature] as const));
  const nodes = graph.map((entry): WorkspaceNodeV2 => {
    if (entry.type === 'sketch') {
      const sketch = sketchById.get(entry.id);
      if (sketch === undefined) {
        invalidWorkspace(`Graph sketch '${entry.id}' is absent from the document.`, '$.graph', entry.id);
      }
      return createWorkspaceSketchNodeV4(sketch);
    }
    const feature = featureById.get(entry.id);
    if (feature === undefined) {
      invalidWorkspace(`Graph feature '${entry.id}' is absent from the document.`, '$.graph', entry.id);
    }
    return createWorkspaceExtrudeNodeV2(feature);
  });
  if (nodes.length !== graph.length || sketchById.size + featureById.size !== graph.length) {
    invalidWorkspace('Workspace graph and document identities must match exactly.', '$.graph');
  }
  for (let index = 0; index < graph.length; index += 1) {
    const entry = graph[index];
    const node = nodes[index];
    if (
      entry.name !== node.name
      || entry.dependencies.length !== node.dependencies.length
      || entry.dependencies.some((dependency, dependencyIndex) => dependency !== node.dependencies[dependencyIndex])
    ) {
      invalidWorkspace(`Graph node '${entry.id}' does not match the document.`, `$.graph[${index}]`, entry.id);
    }
  }
  buildCanonicalDocumentV4(nodes);
  return nodes;
}

export function buildCanonicalExtrudeDocument(
  nodes: readonly (WorkspaceNodeV1 | WorkspaceNodeV2)[],
  selectedFeatureId?: string,
): CanonicalExtrudeDocument | undefined {
  const complete = buildCanonicalDocument(nodes);
  const featureNodes = nodes.filter((node) => node.type === 'feature');
  if (featureNodes.length === 0) return undefined;
  const featureNode =
    selectedFeatureId === undefined
      ? featureNodes.length === 1
        ? featureNodes[0]
        : invalidWorkspace(
            'A feature ID is required when more than one feature exists.',
            '$.nodes',
          )
      : featureNodes.find((candidate) => candidate.id === selectedFeatureId);
  if (!featureNode) {
    invalidWorkspace(
      `Feature '${selectedFeatureId}' was not found in the workspace.`,
      '$.selectedNodeId',
      selectedFeatureId,
    );
  }
  if (featureNode.data.id !== featureNode.id) {
    invalidWorkspace(
      `Feature node '${featureNode.id}' must contain a feature with the same ID.`,
      '$.nodes.feature.data.id',
      featureNode.id,
    );
  }
  if (
    featureNode.dependencies.length !== 1 ||
    featureNode.dependencies[0] !== featureNode.data.sketchId
  ) {
    invalidWorkspace(
      `Feature '${featureNode.id}' must depend on its referenced sketch.`,
      '$.nodes.feature.dependencies',
      featureNode.data.sketchId,
    );
  }

  const sketchNode = nodes.find(
    (node): node is WorkspaceSketchNodeV1 =>
      node.type === 'sketch' && node.id === featureNode.data.sketchId,
  );
  if (!sketchNode) {
    invalidWorkspace(
      `Feature '${featureNode.id}' references missing sketch '${featureNode.data.sketchId}'.`,
      '$.nodes.feature.data.sketchId',
      featureNode.data.sketchId,
    );
  }
  const sketch = complete.sketches.find(
    (candidate) => candidate.id === sketchNode.data.sketchId,
  );
  if (!sketch) {
    invalidWorkspace(
      `Sketch node '${sketchNode.id}' does not contain sketch '${sketchNode.data.sketchId}'.`,
      '$.nodes.sketch.data.sketchId',
      sketchNode.data.sketchId,
    );
  }
  const document = validateCadDocument({
    documentVersion: 1,
    units: 'millimeter',
    sketches: complete.sketches.filter((candidate) => candidate.id === sketch.id),
    features: complete.features.filter((candidate) => candidate.id === featureNode.id),
  });
  return { document, featureId: featureNode.id };
}

export function createRectangleWorkspaceSnapshotV1(): WorkspaceSnapshotV1 {
  const sketchNode = createWorkspaceSketchNode({
    id: 'sketch-1',
    name: 'Rectangle',
    plane: 'xy',
    entities: [
      { type: 'line', id: 'line-1', start: { x: 0, y: 0 }, end: { x: 4, y: 0 } },
      { type: 'line', id: 'line-2', start: { x: 4, y: 0 }, end: { x: 4, y: 3 } },
      { type: 'line', id: 'line-3', start: { x: 4, y: 3 }, end: { x: 0, y: 3 } },
      { type: 'line', id: 'line-4', start: { x: 0, y: 3 }, end: { x: 0, y: 0 } },
    ],
    constraints: [],
  });
  const featureNode = createWorkspaceExtrudeNode({
    type: 'extrude',
    id: 'extrude-1',
    name: 'Extrude 1',
    sketchId: sketchNode.id,
    distance: 2,
  });
  return {
    workspaceVersion: 1,
    nodes: [sketchNode, featureNode],
    selectedNodeId: featureNode.id,
    viewportMode: 'solid',
  };
}

export function createRectangleWorkspaceSnapshot(): WorkspaceSnapshotV3 {
  const legacy = createRectangleWorkspaceSnapshotV1();
  const sketchNode = legacy.nodes.find((node) => node.type === 'sketch');
  if (sketchNode === undefined) {
    throw new Error('The default workspace must contain its source sketch.');
  }
  const entities = sketchNode.data.document.sketches[0].entities;
  return {
    workspaceVersion: 3,
    nodes: legacy.nodes,
    selectedNodeId: legacy.selectedNodeId,
    viewportMode: legacy.viewportMode,
    sketchEditor: {
      camera: fitCameraToEntities(entities, { width: 800, height: 600 }, 64),
      activeTool: 'select',
      gridEnabled: true,
      snapEnabled: true,
      constructionVisible: true,
      selection: [],
      nextEntitySequence: deriveNextEntitySequence(entities),
      nextConstraintSequence: deriveNextConstraintSequence([]),
    },
  };
}

export function buildCanonicalDocumentV5(nodes: readonly WorkspaceNodeV2[]): CadDocumentV5 {
  const ids = new Set<string>();
  const sketches: SketchV5[] = [];
  const features: ExtrudeFeatureV2[] = [];
  const establishedSketches = new Set<string>();
  const createdBodies = new Set<string>();

  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    if (ids.has(node.id)) {
      invalidWorkspace(
        `Workspace node '${node.id}' is duplicated.`,
        `$.nodes[${index}].id`,
        node.id
      );
    }
    ids.add(node.id);
    if (node.type === 'sketch') {
      if (node.dependencies.length !== 0) {
        invalidWorkspace(
          `Sketch '${node.id}' cannot have dependencies.`,
          `$.nodes[${index}].dependencies`,
          node.id
        );
      }
      if (node.data.document.documentVersion !== 5) {
        invalidWorkspace(
          `Sketch '${node.id}' must contain document-v5 source.`,
          `$.nodes[${index}].data.document.documentVersion`,
          node.id
        );
      }
      const source = validateCadDocumentV5(node.data.document);
      if (
        node.data.sketchId !== node.id ||
        source.sketches.length !== 1 ||
        source.features.length !== 0 ||
        source.sketches[0].id !== node.id ||
        source.sketches[0].name !== node.name
      ) {
        invalidWorkspace(
          `Sketch node '${node.id}' must contain exactly its matching source sketch.`,
          `$.nodes[${index}].data`,
          node.id
        );
      }
      sketches.push(source.sketches[0]);
      establishedSketches.add(node.id);
      continue;
    }
    const feature = node.data;
    const expectedDependencies =
      feature.operation === 'new-body'
        ? [feature.sketchId]
        : [feature.sketchId, feature.targetBodyId];
    if (
      feature.id !== node.id ||
      feature.name !== node.name ||
      node.dependencies.length !== expectedDependencies.length ||
      node.dependencies.some(
        (dependency, dependencyIndex) => dependency !== expectedDependencies[dependencyIndex]
      )
    ) {
      invalidWorkspace(
        `Feature node '${node.id}' dependencies must match its sketch and target body.`,
        `$.nodes[${index}]`,
        node.id
      );
    }
    if (!establishedSketches.has(feature.sketchId)) {
      invalidWorkspace(
        `Feature '${feature.id}' must follow source sketch '${feature.sketchId}'.`,
        `$.nodes[${index}].data.sketchId`,
        feature.sketchId
      );
    }
    if (feature.operation === 'new-body') {
      createdBodies.add(feature.id);
    } else if (feature.targetBodyId === undefined || !createdBodies.has(feature.targetBodyId)) {
      invalidWorkspace(
        `Feature '${feature.id}' must target a body created by an earlier feature.`,
        `$.nodes[${index}].data.targetBodyId`,
        feature.targetBodyId
      );
    }
    features.push({ ...feature });
  }
  return validateCadDocumentV5({ documentVersion: 5, units: 'millimeter', sketches, features });
}

export function createWorkspaceSketchNodeV5(sketchValue: SketchV5): WorkspaceSketchNodeV1 {
  const document = validateCadDocumentV5({
    documentVersion: 5,
    units: 'millimeter',
    sketches: [sketchValue],
    features: [],
  });
  const sketch = document.sketches[0];
  return {
    id: sketch.id,
    type: 'sketch',
    name: sketch.name,
    dependencies: [],
    data: { document, sketchId: sketch.id },
  };
}

export function workspaceNodesFromDocumentV5(
  documentValue: CadDocumentV5,
  graph: readonly { id: string; type: 'sketch' | 'feature'; name: string; dependencies: string[] }[]
): WorkspaceNodeV2[] {
  const document = validateCadDocumentV5(documentValue);
  const sketchById = new Map(document.sketches.map((sketch) => [sketch.id, sketch] as const));
  const featureById = new Map(document.features.map((feature) => [feature.id, feature] as const));
  const nodes = graph.map((entry): WorkspaceNodeV2 => {
    if (entry.type === 'sketch') {
      const sketch = sketchById.get(entry.id);
      if (sketch === undefined) {
        invalidWorkspace(
          `Graph sketch '${entry.id}' is absent from the document.`,
          '$.graph',
          entry.id
        );
      }
      return createWorkspaceSketchNodeV5(sketch);
    }
    const feature = featureById.get(entry.id);
    if (feature === undefined) {
      invalidWorkspace(
        `Graph feature '${entry.id}' is absent from the document.`,
        '$.graph',
        entry.id
      );
    }
    return createWorkspaceExtrudeNodeV2(feature);
  });
  if (nodes.length !== graph.length || sketchById.size + featureById.size !== graph.length) {
    invalidWorkspace('Workspace graph and document identities must match exactly.', '$.graph');
  }
  for (let index = 0; index < graph.length; index += 1) {
    const entry = graph[index];
    const node = nodes[index];
    if (
      entry.name !== node.name ||
      entry.dependencies.length !== node.dependencies.length ||
      entry.dependencies.some(
        (dependency, dependencyIndex) => dependency !== node.dependencies[dependencyIndex]
      )
    ) {
      invalidWorkspace(
        `Graph node '${entry.id}' does not match the document.`,
        `$.graph[${index}]`,
        entry.id
      );
    }
  }
  buildCanonicalDocumentV5(nodes);
  return nodes;
}

export function buildCanonicalDocumentV6(nodes: readonly WorkspaceNodeV2[]): CadDocumentV6 {
  const ids = new Set<string>();
  const sketches: SketchV6[] = [];
  const features: ExtrudeFeatureV2[] = [];
  const establishedSketches = new Set<string>();
  const createdBodies = new Set<string>();

  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    if (ids.has(node.id)) {
      invalidWorkspace(
        `Workspace node '${node.id}' is duplicated.`,
        `$.nodes[${index}].id`,
        node.id
      );
    }
    ids.add(node.id);
    if (node.type === 'sketch') {
      if (node.dependencies.length !== 0) {
        invalidWorkspace(
          `Sketch '${node.id}' cannot have dependencies.`,
          `$.nodes[${index}].dependencies`,
          node.id
        );
      }
      if (node.data.document.documentVersion !== 6) {
        invalidWorkspace(
          `Sketch '${node.id}' must contain document-v6 source.`,
          `$.nodes[${index}].data.document.documentVersion`,
          node.id
        );
      }
      const source = validateCadDocumentV6(node.data.document);
      if (
        node.data.sketchId !== node.id ||
        source.sketches.length !== 1 ||
        source.features.length !== 0 ||
        source.sketches[0].id !== node.id ||
        source.sketches[0].name !== node.name
      ) {
        invalidWorkspace(
          `Sketch node '${node.id}' must contain exactly its matching source sketch.`,
          `$.nodes[${index}].data`,
          node.id
        );
      }
      sketches.push(source.sketches[0]);
      establishedSketches.add(node.id);
      continue;
    }
    const feature = node.data;
    const expectedDependencies =
      feature.operation === 'new-body'
        ? [feature.sketchId]
        : [feature.sketchId, feature.targetBodyId];
    if (
      feature.id !== node.id ||
      feature.name !== node.name ||
      node.dependencies.length !== expectedDependencies.length ||
      node.dependencies.some(
        (dependency, dependencyIndex) => dependency !== expectedDependencies[dependencyIndex]
      )
    ) {
      invalidWorkspace(
        `Feature node '${node.id}' dependencies must match its sketch and target body.`,
        `$.nodes[${index}]`,
        node.id
      );
    }
    if (!establishedSketches.has(feature.sketchId)) {
      invalidWorkspace(
        `Feature '${feature.id}' must follow source sketch '${feature.sketchId}'.`,
        `$.nodes[${index}].data.sketchId`,
        feature.sketchId
      );
    }
    if (feature.operation === 'new-body') {
      createdBodies.add(feature.id);
    } else if (feature.targetBodyId === undefined || !createdBodies.has(feature.targetBodyId)) {
      invalidWorkspace(
        `Feature '${feature.id}' must target a body created by an earlier feature.`,
        `$.nodes[${index}].data.targetBodyId`,
        feature.targetBodyId
      );
    }
    features.push({ ...feature });
  }
  return validateCadDocumentV6({ documentVersion: 6, units: 'millimeter', sketches, features });
}

export function createWorkspaceSketchNodeV6(sketchValue: SketchV6): WorkspaceSketchNodeV1 {
  const document = validateCadDocumentV6({
    documentVersion: 6,
    units: 'millimeter',
    sketches: [sketchValue],
    features: [],
  });
  const sketch = document.sketches[0];
  return {
    id: sketch.id,
    type: 'sketch',
    name: sketch.name,
    dependencies: [],
    data: { document, sketchId: sketch.id },
  };
}

export function workspaceNodesFromDocumentV6(
  documentValue: CadDocumentV6,
  graph: readonly { id: string; type: 'sketch' | 'feature'; name: string; dependencies: string[] }[]
): WorkspaceNodeV2[] {
  const document = validateCadDocumentV6(documentValue);
  const sketchById = new Map(document.sketches.map((sketch) => [sketch.id, sketch] as const));
  const featureById = new Map(document.features.map((feature) => [feature.id, feature] as const));
  const nodes = graph.map((entry): WorkspaceNodeV2 => {
    if (entry.type === 'sketch') {
      const sketch = sketchById.get(entry.id);
      if (sketch === undefined) {
        invalidWorkspace(
          `Graph sketch '${entry.id}' is absent from the document.`,
          '$.graph',
          entry.id
        );
      }
      return createWorkspaceSketchNodeV6(sketch);
    }
    const feature = featureById.get(entry.id);
    if (feature === undefined) {
      invalidWorkspace(
        `Graph feature '${entry.id}' is absent from the document.`,
        '$.graph',
        entry.id
      );
    }
    return createWorkspaceExtrudeNodeV2(feature);
  });
  if (nodes.length !== graph.length || sketchById.size + featureById.size !== graph.length) {
    invalidWorkspace('Workspace graph and document identities must match exactly.', '$.graph');
  }
  for (let index = 0; index < graph.length; index += 1) {
    const entry = graph[index];
    const node = nodes[index];
    if (
      entry.name !== node.name ||
      entry.dependencies.length !== node.dependencies.length ||
      entry.dependencies.some(
        (dependency, dependencyIndex) => dependency !== node.dependencies[dependencyIndex]
      )
    ) {
      invalidWorkspace(
        `Graph node '${entry.id}' does not match the document.`,
        `$.graph[${index}]`,
        entry.id
      );
    }
  }
  buildCanonicalDocumentV6(nodes);
  return nodes;
}
