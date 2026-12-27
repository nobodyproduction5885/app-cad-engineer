import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import type { DocumentEvaluatedResultV9 } from '../src/engine/cad-contract';
import {
  validateCadDocumentV5,
  parseEngineRequestV9,
  parseEngineResponseV9,
  correlateDocumentResultV9,
} from '../src/engine/cad-contract-validation';
import { compareProtocolIds } from '../src/engine/protocol-id-order';
import { WasmEngineClient } from '../src/engine/engine-client';
const fixture = (name: string) =>
  JSON.parse(
    readFileSync(new URL(`../../fixtures/cad-engine/v9/${name}.json`, import.meta.url), 'utf8')
  );
const request = parseEngineRequestV9(fixture('valid-d-profile'));
request.command.document.features = [];
const sketch = request.command.document.sketches[0];
const result: DocumentEvaluatedResultV9 = {
  type: 'document-evaluated',
  solvedSketches: [
    {
      sketchId: sketch.id,
      solvedSketch: structuredClone(sketch),
      points: [
        { entityId: 'diameter', point: 'start', position: { x: -2, y: 0 } },
        { entityId: 'diameter', point: 'end', position: { x: 2, y: 0 } },
        { entityId: 'arc', point: 'center', position: { x: 0, y: 0 } },
        { entityId: 'arc', point: 'start', position: { x: 2, y: 0 } },
        { entityId: 'arc', point: 'end', position: { x: -2, y: 0 } },
      ],
      solver: {
        iterations: 0,
        pointHandleCount: 5,
        pointGroupCount: 3,
        scalarGroupCount: 1,
        topologyConstraintCount: 2,
        intrinsicEquationCount: 2,
        userEquationCount: 5,
        activeVariableCount: 7,
        equationCount: 7,
        numericalRank: 7,
        remainingDegreesOfFreedom: 0,
        maximumResidual: 0,
        classification: 'fully-constrained',
        perConstraintResiduals: sketch.constraints
          .map((c) => ({ constraintId: c.id, residual: 0 }))
          .sort((a, b) => compareProtocolIds(a.constraintId, b.constraintId)),
      },
    },
  ],
  featureResults: [],
  bodies: [],
};
function response(r = result) {
  return { protocolVersion: 9, requestId: request.requestId, ok: true, result: r };
}
test('strict v5 valid/invalid shared fixtures', () => {
  const dir = new URL('../../fixtures/cad-contract/v5/', import.meta.url);
  for (const name of readdirSync(dir).filter((n) => n.endsWith('.json'))) {
    const value = JSON.parse(readFileSync(new URL(name, dir), 'utf8'));
    if (name.startsWith('valid-')) assert.doesNotThrow(() => validateCadDocumentV5(value));
    else assert.throws(() => validateCadDocumentV5(value), name);
  }
});
test('v9 parses and correlates explicit D-profile endpoints numerically', () => {
  const parsed = parseEngineResponseV9(response());
  assert.equal(parsed.ok, true);
  if (parsed.ok)
    assert.doesNotThrow(() => correlateDocumentResultV9(request.command.document, parsed.result));
});
for (const mode of [
  'missing',
  'extra',
  'reordered',
  'detached',
  'angle',
  'radius',
  'constraint',
  'count',
] as const)
  test(`rejects ${mode} endpoint/source result`, () => {
    const changed = structuredClone(result);
    const e = changed.solvedSketches[0];
    if (mode === 'missing') e.points.pop();
    if (mode === 'extra') e.points.push(e.points[0]);
    if (mode === 'reordered') e.points.reverse();
    if (mode === 'detached') e.points[4].position.x += 0.01;
    if (mode === 'angle' && e.solvedSketch.entities[1].type === 'arc')
      e.solvedSketch.entities[1].endAngle += 0.1;
    if (mode === 'radius' && e.solvedSketch.entities[1].type === 'arc')
      e.solvedSketch.entities[1].radius = 3;
    if (mode === 'constraint') e.solvedSketch.constraints.pop();
    if (mode === 'count' && e.solver) e.solver.pointGroupCount = 4;
    assert.throws(() => correlateDocumentResultV9(request.command.document, changed));
  });
test('generated client rejects a detached alternate result before returning source', async () => {
  const changed = structuredClone(result);
  changed.solvedSketches[0].points[4].position.y = 0.2;
  const client = new WasmEngineClient({
    moduleLoader: async () => ({
      default: async () => {},
      processEngineRequest: () => JSON.stringify(response(changed)),
    }),
  });
  await assert.rejects(() =>
    client.evaluateDocumentV9(request.command.document, request.requestId)
  );
});
test('v9 endpoint result fields fail closed', () => {
  const value = response() as unknown as {
    result: { solvedSketches: { points: Record<string, unknown>[] }[] };
  };
  const changed = structuredClone(value);
  changed.result.solvedSketches[0].points[0].injected = true;
  assert.throws(() => parseEngineResponseV9(changed));
});

test('translated arcs cannot hide detached endpoints behind origin-sized tolerance', () => {
  const source={documentVersion:5 as const,units:'millimeter' as const,sketches:[{id:'translated',name:'Translated',plane:'xy' as const,entities:[{type:'arc' as const,id:'arc',center:{x:1e10,y:1e10},radius:2,startAngle:0,endAngle:Math.PI/2}],constraints:[]}],features:[]};
  const result:DocumentEvaluatedResultV9={type:'document-evaluated',solvedSketches:[{sketchId:'translated',solvedSketch:structuredClone(source.sketches[0]),points:[{entityId:'arc',point:'center',position:{x:1e10,y:1e10}},{entityId:'arc',point:'start',position:{x:1e10+2,y:1e10}},{entityId:'arc',point:'end',position:{x:1e10,y:1e10+2}}]}],featureResults:[],bodies:[]};
  assert.doesNotThrow(()=>correlateDocumentResultV9(source,result));
  result.solvedSketches[0].points[1].position={x:1e10+2*Math.cos(0.1),y:1e10+2*Math.sin(0.1)};
  assert.throws(()=>correlateDocumentResultV9(source,result));
});
