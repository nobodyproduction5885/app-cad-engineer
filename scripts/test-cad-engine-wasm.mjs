import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const repositoryRoot = fileURLToPath(new URL('..', import.meta.url));
const outputDirectory = fileURLToPath(new URL('../target/cad-engine-node/', import.meta.url));
process.chdir(repositoryRoot);

function run(command, args) {
  const result = spawnSync(command, args, { cwd: repositoryRoot, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

rmSync(outputDirectory, { recursive: true, force: true });
run('cargo', [
  'build',
  '--locked',
  '--release',
  '--target',
  'wasm32-unknown-unknown',
  '-p',
  'cad-engine',
]);
run('wasm-bindgen', [
  'target/wasm32-unknown-unknown/release/cad_engine.wasm',
  '--out-dir',
  'target/cad-engine-node',
  '--out-name',
  'cad_engine',
  '--target',
  'nodejs',
]);

const require = createRequire(import.meta.url);
const wasm = require('../target/cad-engine-node/cad_engine.js');
assert.equal(typeof wasm.processEngineRequest, 'function');

function processRequest(request) {
  return JSON.parse(wasm.processEngineRequest(JSON.stringify(request)));
}

function assertV2FailureFixture(name, expectedCode, expectedPath) {
  const request = JSON.parse(
    readFileSync(`fixtures/cad-engine/v2/${name}`, 'utf8'),
  );
  const response = processRequest(request);
  assert.equal(response.protocolVersion, 2, name);
  assert.equal(response.requestId, request.requestId, name);
  assert.equal(response.ok, false, name);
  assert.equal(response.error.code, expectedCode, name);
  assert.equal(response.error.path, expectedPath, name);
}

function assertV2FailureCategory(name, expectedCode) {
  const request = JSON.parse(
    readFileSync(`fixtures/cad-engine/v2/${name}`, 'utf8'),
  );
  const response = processRequest(request);
  assert.equal(response.protocolVersion, 2, name);
  assert.equal(response.requestId, request.requestId, name);
  assert.equal(response.ok, false, name);
  assert.equal(response.error.code, expectedCode, name);
  assert.equal(typeof response.error.path, 'string', name);
}

const validDocument = JSON.parse(
  readFileSync('fixtures/cad-contract/v1/valid-primitives.json', 'utf8'),
);
const v1Success = processRequest({
  protocolVersion: 1,
  requestId: 'wasm-v1-success',
  command: { type: 'validate-document', document: validDocument },
});
assert.equal(v1Success.protocolVersion, 1);
assert.equal(v1Success.requestId, 'wasm-v1-success');
assert.equal(v1Success.ok, true);
assert.equal(v1Success.result.summary.entityCount, 3);

const invalidDocument = JSON.parse(
  readFileSync('fixtures/cad-contract/v1/invalid-radius.json', 'utf8'),
);
const v1Failure = processRequest({
  protocolVersion: 1,
  requestId: 'wasm-v1-failure',
  command: { type: 'validate-document', document: invalidDocument },
});
assert.equal(v1Failure.ok, false);
assert.equal(v1Failure.error.code, 'invalid-number');

const rectangle = JSON.parse(readFileSync('fixtures/cad-engine/v2/valid-rectangle.json', 'utf8'));
const v2Success = processRequest(rectangle);
assert.equal(v2Success.protocolVersion, 2);
assert.equal(v2Success.requestId, 'fixture-rectangle');
assert.equal(v2Success.ok, true);
assert.equal(v2Success.result.solid.volume, 24);
assert.equal(v2Success.result.solid.surfaceArea, 52);
assert.equal(v2Success.result.mesh.diagnostics.triangleCount, 12);

const open = JSON.parse(readFileSync('fixtures/cad-engine/v2/open-profile.json', 'utf8'));
const v2Failure = processRequest(open);
assert.equal(v2Failure.protocolVersion, 2);
assert.equal(v2Failure.requestId, 'invalid-open');
assert.equal(v2Failure.ok, false);
assert.equal(v2Failure.error.code, 'open-profile');

const constrainedRectangle = JSON.parse(
  readFileSync('fixtures/cad-engine/v3/valid-constrained-rectangle.json', 'utf8'),
);
const v3First = processRequest(constrainedRectangle);
const v3Second = processRequest(constrainedRectangle);
assert.deepEqual(v3Second, v3First);
assert.equal(v3First.protocolVersion, 3);
assert.equal(v3First.requestId, 'fixture-v3-rectangle');
assert.equal(v3First.ok, true);
assert.equal(v3First.result.solver.maximumResidual, 0);
assert.equal(v3First.result.solid.volume, 24);
assert.equal(v3First.result.solid.surfaceArea, 52);
assert.deepEqual(v3First.result.solid.boundingBox, {
  min: [0, 0, 0],
  max: [4, 3, 2],
});
assert.equal(v3First.result.solid.topologyVertexCount, 8);
assert.equal(v3First.result.solid.topologyEdgeCount, 12);
assert.equal(v3First.result.solid.faceCount, 6);
assert.equal(v3First.result.mesh.diagnostics.triangleCount, 12);

const v3Conflict = processRequest(JSON.parse(
  readFileSync('fixtures/cad-engine/v3/conflicting-fixed-point.json', 'utf8'),
));
assert.equal(v3Conflict.protocolVersion, 3);
assert.equal(v3Conflict.ok, false);
assert.equal(v3Conflict.error.code, 'solver-conflicting');
assert.equal('result' in v3Conflict, false);

const documentV4 = JSON.parse(
  readFileSync('fixtures/cad-engine/v4/valid-two-body-document.json', 'utf8'),
);
const v4First = processRequest(documentV4);
const v4Second = processRequest(documentV4);
assert.deepEqual(v4Second, v4First);
assert.equal(v4First.protocolVersion, 4);
assert.equal(v4First.requestId, 'fixture-v4-two-body');
assert.equal(v4First.ok, true);
assert.deepEqual(v4First.result.solvedSketches.map(({ sketchId }) => sketchId), [
  'sketch-a',
  'sketch-b',
]);
assert.deepEqual(v4First.result.bodies.map(({ bodyId }) => bodyId), ['body-a', 'body-b']);
assert.equal(v4First.result.bodies[0].solid.volume, 24);
assert.equal(v4First.result.bodies[0].solid.surfaceArea, 52);
assert.equal(v4First.result.bodies[1].solid.volume, 12);
assert.equal(v4First.result.bodies[1].solid.surfaceArea, 32);
assert.deepEqual(v4First.result.bodies[1].solid.boundingBox, {
  min: [6, 0, 0],
  max: [8, 2, 3],
});

const v4ConflictRequest = structuredClone(documentV4);
v4ConflictRequest.requestId = 'wasm-v4-conflict';
v4ConflictRequest.command.document.sketches[0].constraints.push({
  type: 'fixed-point',
  id: 'constraint-conflict',
  point: { entityId: 'line-4', point: 'end' },
  position: { x: 1, y: 0 },
});
const v4Conflict = processRequest(v4ConflictRequest);
assert.equal(v4Conflict.protocolVersion, 4);
assert.equal(v4Conflict.ok, false);
assert.equal(v4Conflict.error.code, 'solver-conflicting');
assert.equal('result' in v4Conflict, false);

const v4UnknownRequest = structuredClone(documentV4);
v4UnknownRequest.requestId = 'wasm-v4-unknown';
v4UnknownRequest.command.unexpected = true;
const v4Unknown = processRequest(v4UnknownRequest);
assert.equal(v4Unknown.protocolVersion, 4);
assert.equal(v4Unknown.ok, false);
assert.equal(v4Unknown.error.code, 'invalid-request');
assert.equal(v4Unknown.error.path, '$.command.unexpected');

const v5Document = {
  documentVersion: 1,
  units: 'millimeter',
  sketches: [
    { id:'cylinder-sketch',name:'Cylinder',plane:'xy',entities:[{type:'circle',id:'circle',center:{x:8,y:0},radius:2}],constraints:[] },
    { id:'annulus-sketch',name:'Annulus',plane:'xy',entities:[{type:'circle',id:'outer',center:{x:0,y:0},radius:3},{type:'circle',id:'inner',center:{x:0,y:0},radius:1}],constraints:[] },
  ],
  features: [
    {type:'extrude',id:'cylinder',name:'Cylinder',sketchId:'cylinder-sketch',distance:3},
    {type:'extrude',id:'annulus',name:'Annulus',sketchId:'annulus-sketch',distance:2},
  ],
};
const v5Request={protocolVersion:5,requestId:'wasm-v5-regions',command:{type:'evaluate-document',document:v5Document}};
const v5First=processRequest(v5Request);
const v5Second=processRequest(v5Request);
assert.deepEqual(v5Second,v5First);
assert.equal(v5First.ok,true);
assert.deepEqual(v5First.result.bodies.map(({bodyId})=>bodyId),['cylinder','annulus']);
assert.ok(Math.abs(v5First.result.bodies[0].solid.volume-12*Math.PI)<1e-12);
assert.ok(Math.abs(v5First.result.bodies[1].profile.area-8*Math.PI)<1e-12);
assert.equal(v5First.result.bodies[1].profile.holeCount,1);
assert.equal(v5First.result.bodies[1].mesh.diagnostics.boundaryEdgeCount,0);

const v5FailureRequest=structuredClone(v5Request);
v5FailureRequest.requestId='wasm-v5-touching';
v5FailureRequest.command.document.sketches[1].entities[1].center.x=2;
const v5Failure=processRequest(v5FailureRequest);
assert.equal(v5Failure.ok,false);
assert.equal(v5Failure.error.code,'intersecting-profile');
assert.equal('result' in v5Failure,false);

const v5UnknownRequest=structuredClone(v5Request);
v5UnknownRequest.requestId='wasm-v5-unknown';
v5UnknownRequest.command.unexpected=true;
const v5Unknown=processRequest(v5UnknownRequest);
assert.equal(v5Unknown.error.code,'invalid-request');
assert.equal(v5Unknown.error.path,'$.command.unexpected');

const nearBoundaryRequest={
  protocolVersion:5,requestId:'wasm-v5-near-boundary',command:{type:'evaluate-document',document:{
    documentVersion:1,units:'millimeter',
    sketches:[{id:'near',name:'Near',plane:'xy',entities:[
      {type:'circle',id:'near-outer',center:{x:0,y:0},radius:3},
      {type:'circle',id:'near-hole',center:{x:-2.8831189746726245,y:0.3030280150129282},radius:0.1},
    ],constraints:[]}],
    features:[{type:'extrude',id:'near-body',name:'Near body',sketchId:'near',distance:2}],
  }}
};
const nearBoundary=processRequest(nearBoundaryRequest);
assert.equal(nearBoundary.ok,true);
assert.equal(nearBoundary.result.bodies[0].profile.holeCount,1);
assert.ok(nearBoundary.result.bodies[0].tessellation.tessellatedVertexCount>72);

const hugeRadiusRequest=structuredClone(nearBoundaryRequest);
hugeRadiusRequest.requestId='wasm-v5-huge-radius';
hugeRadiusRequest.command.document.sketches[0].entities=[{type:'circle',id:'huge-circle',center:{x:0,y:0},radius:1e12}];
const hugeRadius=processRequest(hugeRadiusRequest);
assert.equal(hugeRadius.ok,false);
assert.equal(hugeRadius.error.code,'curve-tessellation-failed');
assert.equal(hugeRadius.error.referenceId,'huge-circle');
assert.equal(hugeRadius.error.path,'$.command.document.sketches[0].entities[0]');
assert.equal('result' in hugeRadius,false);

const unsupportedV5Reference={
  protocolVersion:5,requestId:'wasm-v5-unsupported-reference',command:{type:'evaluate-document',document:{
    documentVersion:1,units:'millimeter',
    sketches:[{id:'arc-sketch',name:'Arc sketch',plane:'xy',entities:[
      {type:'arc',id:'arc-1',center:{x:0,y:0},radius:2,startAngle:0,endAngle:1},
    ],constraints:[{type:'fixed-point',id:'constraint-arc',point:{entityId:'arc-1',point:'start'},position:{x:2,y:0}}]}],
    features:[],
  }}
};
const unsupportedReference=processRequest(unsupportedV5Reference);
assert.equal(unsupportedReference.ok,false);
assert.equal(unsupportedReference.error.code,'solver-unsupported-reference');
assert.equal(unsupportedReference.error.message,"Entity point 'arc-1.Start' is not supported by the protocol v5 solver.");
assert.equal(unsupportedReference.error.path,'$.command.document.sketches[0].constraints[0].point');
assert.equal(unsupportedReference.error.referenceId,'arc-1');
assert.equal('result' in unsupportedReference,false);

const unsupportedV6Reference=structuredClone(unsupportedV5Reference);
unsupportedV6Reference.protocolVersion=6;
unsupportedV6Reference.requestId='wasm-v6-unsupported-reference';
unsupportedV6Reference.command.document.documentVersion=2;
const unsupportedV6Response=processRequest(unsupportedV6Reference);
assert.deepEqual(unsupportedV6Response,{
  protocolVersion:6,
  requestId:'wasm-v6-unsupported-reference',
  ok:false,
  error:{
    code:'solver-unsupported-reference',
    message:"Entity point 'arc-1.Start' is not supported by the protocol v6 solver.",
    path:'$.command.document.sketches[0].constraints[0].point',
    referenceId:'arc-1',
  },
});
assert.equal('result' in unsupportedV6Response,false);

const v6HistoryRequest = JSON.parse(
  readFileSync('fixtures/cad-engine/v6/valid-seed-join-cut-curved.json', 'utf8'),
);
const v6HistoryFirst = processRequest(v6HistoryRequest);
const v6HistorySecond = processRequest(v6HistoryRequest);
assert.deepEqual(v6HistorySecond, v6HistoryFirst);
assert.equal(v6HistoryFirst.ok, true);
assert.deepEqual(v6HistoryFirst.result.bodies.map(({ bodyId }) => bodyId), ['seed', 'cylinder']);
assert.deepEqual(v6HistoryFirst.result.bodies[0].appliedFeatureIds, ['seed', 'join', 'cut']);
assert.equal(v6HistoryFirst.result.bodies[0].profile.area, 13);
assert.equal(v6HistoryFirst.result.bodies[0].solid.volume, 26);
assert.equal(v6HistoryFirst.result.bodies[0].mesh.diagnostics.boundaryEdgeCount, 0);
const cutMesh = v6HistoryFirst.result.bodies[0].mesh;
const cutPoint = [1.5, 1.5];
const pointInTriangle = (point, a, b, c) => {
  const cross = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const signs = [cross(a, b, point), cross(b, c, point), cross(c, a, point)];
  return signs.every((value) => value >= -1e-12) || signs.every((value) => value <= 1e-12);
};
for (let offset = 0; offset < cutMesh.indices.length; offset += 3) {
  const triangle = cutMesh.indices.slice(offset, offset + 3).map((index) => [
    cutMesh.positions[index * 3],
    cutMesh.positions[index * 3 + 1],
    cutMesh.positions[index * 3 + 2],
  ]);
  if (triangle.every((point) => point[2] === 2)) {
    assert.equal(
      pointInTriangle(cutPoint, triangle[0], triangle[1], triangle[2]),
      false,
      `Cut hole center was covered by cap triangle ${offset / 3}.`,
    );
  }
}

const v6NoOverlapRequest = JSON.parse(
  readFileSync('fixtures/cad-engine/v6/cut-no-overlap.json', 'utf8'),
);
const v6NoOverlap = processRequest(v6NoOverlapRequest);
assert.equal(v6NoOverlap.ok, false);
assert.equal(v6NoOverlap.error.code, 'boolean-no-overlap');
assert.equal('result' in v6NoOverlap, false);

const v6CurvedToolRequest = structuredClone(v6HistoryRequest);
v6CurvedToolRequest.requestId = 'wasm-v6-curved-tool';
v6CurvedToolRequest.command.document.features.push({
  type: 'extrude', id: 'curved-tool', name: 'Curved tool', sketchId: 'circle-sketch',
  distance: 2, operation: 'join', targetBodyId: 'seed',
});
const v6CurvedTool = processRequest(v6CurvedToolRequest);
assert.equal(v6CurvedTool.ok, false);
assert.equal(v6CurvedTool.error.code, 'unsupported-boolean-profile');
assert.equal('result' in v6CurvedTool, false);

const v6CurvedTargetRequest = structuredClone(v6HistoryRequest);
v6CurvedTargetRequest.requestId = 'wasm-v6-curved-target';
v6CurvedTargetRequest.command.document.features.push({
  type: 'extrude', id: 'curved-target', name: 'Curved target', sketchId: 'join-sketch',
  distance: 2, operation: 'cut', targetBodyId: 'cylinder',
});
const v6CurvedTarget = processRequest(v6CurvedTargetRequest);
assert.equal(v6CurvedTarget.ok, false);
assert.equal(v6CurvedTarget.error.code, 'unsupported-boolean-profile');
assert.equal('result' in v6CurvedTarget, false);

const v6UnknownRequest = structuredClone(v6HistoryRequest);
v6UnknownRequest.requestId = 'wasm-v6-unknown';
v6UnknownRequest.command.document.features[0].unexpected = true;
const v6Unknown = processRequest(v6UnknownRequest);
assert.equal(v6Unknown.ok, false);
assert.equal(v6Unknown.error.code, 'invalid-request');
assert.equal(v6Unknown.error.path, '$.command.document.features[0].unexpected');

const v7RectangleRequest = JSON.parse(
  readFileSync('fixtures/cad-engine/v7/valid-fully-constrained-rectangle.json', 'utf8'),
);
const v7RectangleFirst = processRequest(v7RectangleRequest);
const v7RectangleSecond = processRequest(v7RectangleRequest);
assert.deepEqual(v7RectangleSecond, v7RectangleFirst);
assert.equal(v7RectangleFirst.ok, true);
assert.equal(v7RectangleFirst.result.solvedSketches[0].solver.classification, 'fully-constrained');
assert.equal(v7RectangleFirst.result.solvedSketches[0].solver.remainingDegreesOfFreedom, 0);
assert.equal(v7RectangleFirst.result.bodies[0].solid.volume, 24);
assert.equal(v7RectangleFirst.result.bodies[0].solid.surfaceArea, 52);

const v7ConflictRequest = JSON.parse(
  readFileSync('fixtures/cad-engine/v7/conflicting-horizontal-vertical.json', 'utf8'),
);
const v7Conflict = processRequest(v7ConflictRequest);
assert.equal(v7Conflict.ok, false);
assert.equal(v7Conflict.error.code, 'solver-conflicting');
assert.equal('result' in v7Conflict, false);

const v8AnnulusRequest = JSON.parse(
  readFileSync('fixtures/cad-engine/v8/valid-parametric-annulus.json', 'utf8'),
);
const v8AnnulusFirst = processRequest(v8AnnulusRequest);
const v8AnnulusSecond = processRequest(v8AnnulusRequest);
assert.deepEqual(v8AnnulusSecond, v8AnnulusFirst);
assert.equal(v8AnnulusFirst.protocolVersion, 8);
assert.equal(v8AnnulusFirst.requestId, 'fixture-v8-annulus');
assert.equal(v8AnnulusFirst.ok, true);
const v8Solved = v8AnnulusFirst.result.solvedSketches[0];
assert.equal(v8Solved.solver.classification, 'fully-constrained');
assert.equal(v8Solved.solver.pointGroupCount, 2);
assert.equal(v8Solved.solver.scalarGroupCount, 2);
assert.equal(v8Solved.solver.activeVariableCount, 6);
assert.equal(v8Solved.solver.equationCount, 6);
assert.equal(v8Solved.solver.remainingDegreesOfFreedom, 0);
assert.equal(v8Solved.solvedSketch.entities[0].radius, 5);
assert.equal(v8Solved.solvedSketch.entities[1].radius, 2);
assert.deepEqual(v8Solved.solvedSketch.entities[1].center, { x: 0, y: 0 });
assert.equal(v8AnnulusFirst.result.bodies[0].profile.holeCount, 1);
assert.ok(Math.abs(v8AnnulusFirst.result.bodies[0].profile.area - 21 * Math.PI) < 1e-9);
assert.ok(Math.abs(v8AnnulusFirst.result.bodies[0].solid.volume - 63 * Math.PI) < 1e-9);

const v8ConflictRequest = JSON.parse(
  readFileSync('fixtures/cad-engine/v8/conflicting-radial-dimensions.json', 'utf8'),
);
const v8Conflict = processRequest(v8ConflictRequest);
assert.equal(v8Conflict.protocolVersion, 8);
assert.equal(v8Conflict.requestId, 'fixture-v8-conflict');
assert.equal(v8Conflict.ok, false);
assert.equal(v8Conflict.error.code, 'solver-conflicting');
assert.equal(v8Conflict.error.referenceId, 'radius');
assert.match(v8Conflict.error.message, /circle/u);
assert.equal('result' in v8Conflict, false);

const protocolIdOrder = JSON.parse(
  readFileSync('fixtures/cad-engine/protocol-id-order.json', 'utf8'),
);
const orderedV7 = processRequest({
  protocolVersion: 7,
  requestId: 'wasm-ordered-v7',
  command: {
    type: 'evaluate-document',
    document: {
      documentVersion: 3,
      units: 'millimeter',
      sketches: [{
        id: 'ordered-v7',
        name: 'Ordered v7',
        plane: 'xy',
        entities: [{ type: 'line', id: 'line', start: { x: 0, y: 0 }, end: { x: 1, y: 0 } }],
        constraints: protocolIdOrder.ids.map((id) => ({ type: 'horizontal', id, lineId: 'line' })),
      }],
      features: [],
    },
  },
});
assert.equal(orderedV7.ok, true);
assert.deepEqual(
  orderedV7.result.solvedSketches[0].solver.perConstraintResiduals
    .map(({ constraintId }) => constraintId),
  protocolIdOrder.expected,
);

const orderedV8 = processRequest({
  protocolVersion: 8,
  requestId: 'wasm-ordered-v8',
  command: {
    type: 'evaluate-document',
    document: {
      documentVersion: 4,
      units: 'millimeter',
      sketches: [{
        id: 'ordered-v8',
        name: 'Ordered v8',
        plane: 'xy',
        entities: [{ type: 'circle', id: 'circle', center: { x: 0, y: 0 }, radius: 2 }],
        constraints: protocolIdOrder.ids.map((id) => ({
          type: 'radial-dimension', id, curveId: 'circle', mode: 'radius', value: 2,
        })),
      }],
      features: [],
    },
  },
});
assert.equal(orderedV8.ok, true);
assert.deepEqual(
  orderedV8.result.solvedSketches[0].solver.perConstraintResiduals
    .map(({ constraintId }) => constraintId),
  protocolIdOrder.expected,
);

const componentRequest = JSON.parse(
  readFileSync('fixtures/cad-engine/v8/equal-radius-components.json', 'utf8'),
);
const componentResponse = processRequest(componentRequest);
assert.equal(componentResponse.ok, true);
assert.deepEqual(
  componentResponse.result.solvedSketches[0].solvedSketch.entities.map(({ radius }) => radius),
  [4.666666666666666, 4.666666666666666, 4.666666666666666],
);
assert.deepEqual(
  componentResponse.result.solvedSketches[1].solvedSketch.entities.map(({ radius }) => radius),
  [2, 2, 4, 4],
);
assert.deepEqual(
  componentResponse.result.solvedSketches[2].solvedSketch.entities.map(({ radius }) => radius),
  [3, 3, 3],
);

const incompatibleComponentRequest = structuredClone(componentRequest);
incompatibleComponentRequest.requestId = 'wasm-incompatible-equal-component';
const diameter = incompatibleComponentRequest.command.document.sketches[2].constraints
  .find(({ id }) => id === 'anchor-diameter');
diameter.value = 8;
const incompatibleComponent = processRequest(incompatibleComponentRequest);
assert.equal(incompatibleComponent.ok, false);
assert.equal(incompatibleComponent.error.code, 'solver-conflicting');
assert.equal('result' in incompatibleComponent, false);

const rawFailureCases = [
  [
    'unsupported-plane.json',
    'unsupported-plane',
    '$.command.document.sketches[0].plane',
  ],
  [
    'unsupported-entity-kind.json',
    'unsupported-entity',
    '$.command.document.sketches[0].entities[0].type',
  ],
  [
    'unsupported-constraint-kind.json',
    'unsupported-constraint',
    '$.command.document.sketches[0].constraints[0].type',
  ],
  [
    'unrelated-unsupported-feature.json',
    'unsupported-feature',
    '$.command.document.features[1].type',
  ],
  ['invalid-protocol-type.json', 'invalid-request', '$.protocolVersion'],
  [
    'unsupported-protocol-version.json',
    'unsupported-protocol-version',
    '$.protocolVersion',
  ],
];
for (const [name, code, path] of rawFailureCases) {
  assertV2FailureFixture(name, code, path);
}

const profileParityCases = [
  ['disconnected-profile.json', 'disconnected-profile'],
  ['branched-profile.json', 'open-profile'],
  ['duplicate-segment.json', 'degenerate-profile'],
  ['overlapping-segments.json', 'degenerate-profile'],
  ['repeated-vertex.json', 'open-profile'],
  ['zero-area-profile.json', 'degenerate-profile'],
  ['self-intersecting-bow-tie.json', 'self-intersecting-profile'],
  ['unsupported-circle-profile.json', 'unsupported-profile'],
  ['unsupported-arc-profile.json', 'unsupported-profile'],
  ['constrained-sketch.json', 'unsupported-profile'],
];
for (const [name, code] of profileParityCases) {
  assertV2FailureCategory(name, code);
}

console.log('cad-engine Node WASM: 45 native-boundary cases passed');

run(process.execPath, [
  '--import',
  './frontend/tests/test-runtime-preload.mjs',
  '--import',
  'tsx',
  'frontend/tests/engine-client-wasm.test.ts',
  'target/cad-engine-node/cad_engine.js',
]);

run('node', ['--import', './frontend/tests/test-runtime-preload.mjs', '--import', 'tsx', 'frontend/tests/engine-protocol-v9-wasm.test.ts']);

run('node', ['--import', './frontend/tests/test-runtime-preload.mjs', '--import', 'tsx', 'frontend/tests/engine-protocol-v10-wasm.test.ts']);
