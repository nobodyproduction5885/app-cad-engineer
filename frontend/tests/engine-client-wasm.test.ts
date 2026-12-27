import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import type {
  CadDocumentV1,
  EngineRequestV1,
  EngineRequestV2,
  EngineRequestV4,
  EngineRequestV6,
  EngineRequestV7,
  EngineRequestV8,
} from '../src/engine/cad-contract';
import { CadContractError } from '../src/engine/cad-contract-validation';
import { GeneratedWasmEngineError, WasmEngineClient } from '../src/engine/engine-client';

const require = createRequire(import.meta.url);
const generatedModulePath = process.argv[2];
assert.ok(generatedModulePath, 'Generated Node WASM module path is required.');

const generated: unknown = require(resolve(process.cwd(), generatedModulePath));
assert.ok(typeof generated === 'object' && generated !== null);
const generatedRecord = generated as Record<string, unknown>;
assert.equal(typeof generatedRecord.processEngineRequest, 'function');

const processEngineRequest = generatedRecord.processEngineRequest as (input: string) => string;
const client = new WasmEngineClient({
  moduleLoader: async () => ({
    default: async () => undefined,
    processEngineRequest,
  }),
});

const validDocument: CadDocumentV1 = {
  documentVersion: 1,
  units: 'millimeter',
  sketches: [],
  features: [],
};
const validRequest: EngineRequestV1 = {
  protocolVersion: 1,
  requestId: 'adapter-success',
  command: { type: 'validate-document', document: validDocument },
};
const success = await client.processRequest(validRequest);
assert.ok(success.ok);
assert.equal(success.protocolVersion, 1);
assert.equal(success.requestId, 'adapter-success');
assert.deepEqual(success.result.summary, {
  sketchCount: 0,
  entityCount: 0,
  constraintCount: 0,
  featureCount: 0,
});

const invalidDocument: CadDocumentV1 = {
  ...validDocument,
  sketches: [
    {
      id: 'adapter-sketch',
      name: 'Invalid adapter fixture',
      plane: 'xy',
      entities: [
        {
          type: 'circle',
          id: 'adapter-circle',
          center: { x: 0, y: 0 },
          radius: 0,
        },
      ],
      constraints: [],
    },
  ],
};
const failure = await client.processRequest({
  protocolVersion: 1,
  requestId: 'adapter-failure',
  command: { type: 'validate-document', document: invalidDocument },
});
assert.ok(!failure.ok);
assert.equal(failure.protocolVersion, 1);
assert.equal(failure.requestId, 'adapter-failure');
assert.equal(failure.error.code, 'invalid-number');
assert.equal(
  failure.error.path,
  '$.command.document.sketches[0].entities[0].radius',
);

const rawUnsupportedPlane = JSON.parse(
  readFileSync(
    resolve(process.cwd(), 'fixtures/cad-engine/v2/unsupported-plane.json'),
    'utf8',
  ),
) as unknown as EngineRequestV2;
const rawBoundaryFailure = await client.processRequest(rawUnsupportedPlane);
assert.ok(!rawBoundaryFailure.ok);
assert.equal(rawBoundaryFailure.protocolVersion, 2);
assert.equal(rawBoundaryFailure.requestId, 'raw-unsupported-plane');
assert.equal(rawBoundaryFailure.error.code, 'unsupported-plane');
assert.equal(
  rawBoundaryFailure.error.path,
  '$.command.document.sketches[0].plane',
);

const extrusionDocument: CadDocumentV1 = {
  documentVersion: 1,
  units: 'millimeter',
  sketches: [
    {
      id: 'sketch-1',
      name: 'Rectangle',
      plane: 'xy',
      entities: [
        { type: 'line', id: 'a', start: { x: 0, y: 0 }, end: { x: 4, y: 0 } },
        { type: 'line', id: 'b', start: { x: 4, y: 0 }, end: { x: 4, y: 3 } },
        { type: 'line', id: 'c', start: { x: 4, y: 3 }, end: { x: 0, y: 3 } },
        { type: 'line', id: 'd', start: { x: 0, y: 3 }, end: { x: 0, y: 0 } },
      ],
      constraints: [],
    },
  ],
  features: [
    {
      type: 'extrude',
      id: 'extrude-1',
      name: 'Prism',
      sketchId: 'sketch-1',
      distance: 2,
    },
  ],
};
const extrusion = await client.evaluateExtrude(
  extrusionDocument,
  'extrude-1',
  'adapter-extrusion',
);
assert.equal(extrusion.type, 'extrude-evaluated');
assert.equal(extrusion.solid.volume, 24);
assert.equal(extrusion.solid.surfaceArea, 52);
assert.equal(extrusion.mesh.diagnostics.triangleCount, 12);

const constrainedDocument: CadDocumentV1 = structuredClone(extrusionDocument);
constrainedDocument.sketches[0].constraints = [
  {
    type: 'fixed-point',
    id: 'constraint-1',
    point: { entityId: 'a', point: 'start' },
    position: { x: 0, y: 0 },
  },
  {
    type: 'distance',
    id: 'constraint-2',
    first: { entityId: 'a', point: 'start' },
    second: { entityId: 'a', point: 'end' },
    value: 4,
  },
];
const combined = await client.solveAndEvaluateExtrude(
  constrainedDocument,
  'sketch-1',
  'extrude-1',
  'adapter-solve-extrusion',
);
assert.equal(combined.type, 'sketch-solved-and-extrude-evaluated');
assert.equal(combined.solver.maximumResidual, 0);
assert.equal(combined.solid.volume, 24);
assert.deepEqual(combined.solvedSketch.constraints, constrainedDocument.sketches[0].constraints);

const documentV4 = JSON.parse(
  readFileSync(
    resolve(process.cwd(), 'fixtures/cad-engine/v4/valid-two-body-document.json'),
    'utf8',
  ),
) as unknown as EngineRequestV4;
const evaluatedDocument = await client.evaluateDocument(
  documentV4.command.document,
  'adapter-document-v4',
);
assert.equal(evaluatedDocument.type, 'document-evaluated');
assert.deepEqual(evaluatedDocument.bodies.map(({ bodyId }) => bodyId), ['body-a', 'body-b']);
assert.equal(evaluatedDocument.bodies[0].solid.volume, 24);
assert.equal(evaluatedDocument.bodies[1].solid.volume, 12);
assert.deepEqual(evaluatedDocument.bodies[1].solid.boundingBox, {
  min: [6, 0, 0],
  max: [8, 2, 3],
});

const curvedDocument: CadDocumentV1 = {
  documentVersion: 1,
  units: 'millimeter',
  sketches: [{id:'circle-sketch',name:'Circle',plane:'xy',entities:[{type:'circle',id:'circle',center:{x:8,y:0},radius:2}],constraints:[]}],
  features: [{type:'extrude',id:'cylinder',name:'Cylinder',sketchId:'circle-sketch',distance:3}],
};
const evaluatedV5 = await client.evaluateDocumentV5(curvedDocument, 'adapter-document-v5');
assert.equal(evaluatedV5.bodies[0].profile.fullCircleCount, 1);
assert.ok(Math.abs(evaluatedV5.bodies[0].solid.volume - 12 * Math.PI) < 1e-12);
assert.equal(evaluatedV5.bodies[0].mesh.diagnostics.boundaryEdgeCount, 0);

const documentV6 = JSON.parse(
  readFileSync(
    resolve(process.cwd(), 'fixtures/cad-engine/v6/valid-seed-join-cut-curved.json'),
    'utf8',
  ),
) as unknown as EngineRequestV6;
const evaluatedV6 = await client.evaluateDocumentV6(
  documentV6.command.document,
  'adapter-document-v6',
);
assert.deepEqual(evaluatedV6.bodies.map(({ bodyId }) => bodyId), ['seed', 'cylinder']);
assert.deepEqual(evaluatedV6.bodies[0].appliedFeatureIds, ['seed', 'join', 'cut']);
assert.equal(evaluatedV6.bodies[0].profile.area, 13);
assert.equal(evaluatedV6.bodies[0].solid.surfaceArea, 70);

const documentV7 = JSON.parse(
  readFileSync(
    resolve(process.cwd(), 'fixtures/cad-engine/v7/valid-fully-constrained-rectangle.json'),
    'utf8',
  ),
) as unknown as EngineRequestV7;
const evaluatedV7 = await client.evaluateDocumentV7(
  documentV7.command.document,
  'adapter-document-v7',
);
assert.equal(evaluatedV7.solvedSketches[0].solver?.classification, 'fully-constrained');
assert.equal(evaluatedV7.bodies[0].bodyId, 'seed');
assert.equal(evaluatedV7.bodies[0].solid.volume, 24);

const documentV8 = JSON.parse(
  readFileSync(
    resolve(process.cwd(), 'fixtures/cad-engine/v8/valid-parametric-annulus.json'),
    'utf8',
  ),
) as unknown as EngineRequestV8;
const evaluatedV8 = await client.evaluateDocumentV8(
  documentV8.command.document,
  'adapter-document-v8',
);
assert.equal(evaluatedV8.solvedSketches[0].solver?.classification, 'fully-constrained');
assert.equal(evaluatedV8.solvedSketches[0].solver?.scalarGroupCount, 2);
const solvedOuter = evaluatedV8.solvedSketches[0].solvedSketch.entities[0];
const solvedInner = evaluatedV8.solvedSketches[0].solvedSketch.entities[1];
assert.ok(solvedOuter.type === 'circle' && solvedInner.type === 'circle');
assert.equal(solvedOuter.radius, 5);
assert.equal(solvedInner.radius, 2);
assert.deepEqual(solvedInner.center, { x: 0, y: 0 });
assert.equal(evaluatedV8.bodies[0].profile.holeCount, 1);
assert.ok(Math.abs(evaluatedV8.bodies[0].solid.volume - 63 * Math.PI) < 1e-12);

const protocolIdOrder = JSON.parse(readFileSync(
  resolve(process.cwd(), 'fixtures/cad-engine/protocol-id-order.json'),
  'utf8',
)) as { ids: string[]; expected: string[] };
const orderedDocumentV7: EngineRequestV7['command']['document'] = {
  documentVersion: 3,
  units: 'millimeter',
  sketches: [{
    id: 'typed-ordered-v7',
    name: 'Typed ordered v7',
    plane: 'xy',
    entities: [{ type: 'line', id: 'line', start: { x: 0, y: 0 }, end: { x: 1, y: 0 } }],
    constraints: protocolIdOrder.ids.map((id) => ({ type: 'horizontal', id, lineId: 'line' })),
  }],
  features: [],
};
const typedOrderedV7 = await client.evaluateDocumentV7(orderedDocumentV7, 'typed-ordered-v7');
assert.deepEqual(
  typedOrderedV7.solvedSketches[0].solver?.perConstraintResiduals
    .map(({ constraintId }) => constraintId),
  protocolIdOrder.expected,
);

const orderedDocumentV8: EngineRequestV8['command']['document'] = {
  documentVersion: 4,
  units: 'millimeter',
  sketches: [{
    id: 'typed-ordered-v8',
    name: 'Typed ordered v8',
    plane: 'xy',
    entities: [{ type: 'circle', id: 'circle', center: { x: 0, y: 0 }, radius: 2 }],
    constraints: protocolIdOrder.ids.map((id) => ({
      type: 'radial-dimension', id, curveId: 'circle', mode: 'radius', value: 2,
    })),
  }],
  features: [],
};
const typedOrderedV8 = await client.evaluateDocumentV8(orderedDocumentV8, 'typed-ordered-v8');
assert.deepEqual(
  typedOrderedV8.solvedSketches[0].solver?.perConstraintResiduals
    .map(({ constraintId }) => constraintId),
  protocolIdOrder.expected,
);

const componentFixture = JSON.parse(readFileSync(
  resolve(process.cwd(), 'fixtures/cad-engine/v8/equal-radius-components.json'),
  'utf8',
)) as EngineRequestV8;
const typedComponents = await client.evaluateDocumentV8(
  componentFixture.command.document,
  'typed-components',
);
assert.deepEqual(
  typedComponents.solvedSketches[0].solvedSketch.entities.map((entity) => (
    entity.type === 'circle' || entity.type === 'arc' ? entity.radius : undefined
  )),
  [4.666666666666666, 4.666666666666666, 4.666666666666666],
);
assert.deepEqual(
  typedComponents.solvedSketches[2].solvedSketch.entities.map((entity) => (
    entity.type === 'circle' || entity.type === 'arc' ? entity.radius : undefined
  )),
  [3, 3, 3],
);

const incompatibleComponents = structuredClone(componentFixture.command.document);
const incompatibleDiameter = incompatibleComponents.sketches[2].constraints
  .find((constraint) => constraint.id === 'anchor-diameter');
assert.equal(incompatibleDiameter?.type, 'radial-dimension');
if (incompatibleDiameter?.type === 'radial-dimension') incompatibleDiameter.value = 8;
await assert.rejects(
  client.evaluateDocumentV8(incompatibleComponents, 'typed-incompatible-components'),
  (error: unknown) => (
    error instanceof GeneratedWasmEngineError || error instanceof CadContractError
  ) && error.code === 'solver-conflicting',
);

console.log('WasmEngineClient adapter: 14 generated-export cases passed');
