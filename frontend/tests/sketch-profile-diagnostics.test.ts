import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { EngineRequestV2, SketchV1 } from '../src/engine/cad-contract';
import {
  booleanProfileEligibility,
  diagnoseSketchProfile,
} from '../src/sketch/sketch-profile-diagnostics';
import type { SketchProfileDiagnosticCode } from '../src/sketch/sketch-types';

const fixtureDirectory = new URL('../../fixtures/cad-engine/v2/', import.meta.url);

function fixtureSketch(name: string): SketchV1 {
  const request = JSON.parse(
    readFileSync(fileURLToPath(new URL(name, fixtureDirectory)), 'utf8'),
  ) as EngineRequestV2;
  return request.command.document.sketches[0];
}
let passed = 0;
function test(name: string, callback: () => void): void {
  callback();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

test('empty sketches are diagnosed without claiming engine success', () => {
  const result = diagnoseSketchProfile({ id: 'empty', entities: [], constraints: [] });
  assert.equal(result.code, 'empty');
  assert.equal(result.engineCode, 'open-profile');
});

test('valid rectangle and concave L fixtures are supported line loops', () => {
  for (const name of ['valid-rectangle.json', 'valid-concave-l.json']) {
    const result = diagnoseSketchProfile(fixtureSketch(name));
    assert.equal(result.code, 'supported-closed-line-loop', name);
    assert.equal(result.engineCode, undefined, name);
  }
});

test('profile diagnostics match every required fixture classification', () => {
  const cases: Array<[string, SketchProfileDiagnosticCode, string | undefined]> = [
    ['open-profile.json', 'open-profile', 'open-profile'],
    ['disconnected-profile.json', 'multiple-outer-regions', 'multiple-outer-regions'],
    ['branched-profile.json', 'branched-profile', 'open-profile'],
    ['duplicate-segment.json', 'duplicate-segment', 'degenerate-profile'],
    ['overlapping-segments.json', 'overlapping-segments', 'degenerate-profile'],
    ['repeated-vertex.json', 'repeated-vertex', 'open-profile'],
    ['zero-area-profile.json', 'degenerate-profile', 'degenerate-profile'],
    ['self-intersecting-bow-tie.json', 'self-intersecting-profile', 'self-intersecting-profile'],
    ['unsupported-circle-profile.json', 'supported-profile-region', undefined],
    ['unsupported-arc-profile.json', 'open-profile', 'open-profile'],
    ['constrained-sketch.json', 'supported-closed-line-loop', undefined],
  ];
  for (const [name, code, engineCode] of cases) {
    const result = diagnoseSketchProfile(fixtureSketch(name));
    assert.equal(result.code, code, name);
    assert.equal(result.engineCode, engineCode, name);
    assert.equal(result.referenceId, 'sketch-1', name);
  }
});

test('fixture variants remain order and direction independent', () => {
  for (const name of [
    'valid-rectangle-shuffled.json',
    'valid-rectangle-segments-reversed.json',
    'valid-rectangle-winding-reversed.json',
  ]) {
    assert.equal(diagnoseSketchProfile(fixtureSketch(name)).code, 'supported-closed-line-loop', name);
  }
});

test('line-only connectivity beyond the documented tolerance remains open', () => {
  const sketch = structuredClone(fixtureSketch('valid-rectangle.json'));
  const final = sketch.entities[3];
  assert.equal(final.type, 'line');
  if (final.type === 'line') final.end.x = 1.01e-7;
  assert.equal(diagnoseSketchProfile(sketch).code, 'open-profile');
});

test('line-only analytic readiness uses the documented connectivity tolerance', () => {
  const sketch = structuredClone(fixtureSketch('valid-rectangle.json'));
  const final = sketch.entities[3];
  assert.equal(final.type, 'line');
  if (final.type === 'line') final.end.x = 0.5e-7;
  const result = diagnoseSketchProfile(sketch);
  assert.equal(result.code, 'supported-closed-line-loop');
  assert.match(result.message, /generated WASM remains authoritative/i);
});

test('circle regions distinguish holes, disjoint outers, and touching loops', () => {
  const base = { id:'curves', constraints:[] };
  const circle = (id:string,x:number,radius:number) => ({type:'circle' as const,id,center:{x,y:0},radius});
  assert.equal(diagnoseSketchProfile({...base,entities:[circle('outer',0,3),circle('hole',0,1)]}).code,'supported-profile-region');
  assert.equal(diagnoseSketchProfile({...base,entities:[circle('a',0,1),circle('b',4,1)]}).code,'multiple-outer-regions');
  assert.equal(diagnoseSketchProfile({...base,entities:[circle('outer',0,3),circle('touching',2,1)]}).code,'intersecting-profile');
});

test('mixed line and arc rounded profile is extrusion-ready', () => {
  const entities:SketchV1['entities']=[
    {type:'line',id:'bottom',start:{x:0,y:0},end:{x:4,y:0}},
    {type:'arc',id:'right',center:{x:4,y:1},radius:1,startAngle:-Math.PI/2,endAngle:Math.PI/2},
    {type:'line',id:'top',start:{x:4,y:2},end:{x:0,y:2}},
    {type:'arc',id:'left',center:{x:0,y:1},radius:1,startAngle:Math.PI/2,endAngle:3*Math.PI/2},
  ];
  assert.equal(diagnoseSketchProfile({id:'slot',entities,constraints:[]}).code,'supported-profile-region');
});

test('exact two-edge D-profile is extrusion-ready without a chord-proxy prerequisite', () => {
  const entities: SketchV1['entities'] = [
    { type: 'line', id: 'diameter', start: { x: -1, y: 0 }, end: { x: 1, y: 0 } },
    {
      type: 'arc',
      id: 'semicircle',
      center: { x: 0, y: 0 },
      radius: 1,
      startAngle: 0,
      endAngle: Math.PI,
    },
  ];
  const source = structuredClone(entities);
  const result = diagnoseSketchProfile({ id: 'd-profile', entities, constraints: [] });
  assert.equal(result.code, 'supported-profile-region');
  assert.match(result.message, /1 outer loop and 0 hole loops/);
  assert.match(result.message, /generated WASM remains authoritative/i);
  assert.deepEqual(entities, source);
});

test('two circular arcs may form one valid analytic loop', () => {
  const entities: SketchV1['entities'] = [
    {
      type: 'arc', id: 'upper', center: { x: 0, y: 0 }, radius: 2,
      startAngle: 0, endAngle: Math.PI,
    },
    {
      type: 'arc', id: 'lower', center: { x: 0, y: 0 }, radius: 2,
      startAngle: Math.PI, endAngle: 2 * Math.PI,
    },
  ];
  assert.equal(
    diagnoseSketchProfile({ id: 'two-arcs', entities, constraints: [] }).code,
    'supported-profile-region',
  );
});

test('circle and assembled analytic loops are peers as either outer or hole', () => {
  const circle = (id: string, x: number, y: number, radius: number) =>
    ({ type: 'circle' as const, id, center: { x, y }, radius });
  const dHole: SketchV1['entities'] = [
    { type: 'line', id: 'd-line', start: { x: -1, y: 1 }, end: { x: 1, y: 1 } },
    {
      type: 'arc', id: 'd-arc', center: { x: 0, y: 1 }, radius: 1,
      startAngle: 0, endAngle: Math.PI,
    },
  ];
  const circleOuter = diagnoseSketchProfile({
    id: 'circle-outer', entities: [circle('outer', 0, 0, 5), ...dHole], constraints: [],
  });
  assert.equal(circleOuter.code, 'supported-profile-region');
  assert.match(circleOuter.message, /1 hole loop/);

  const roundedOuter: SketchV1['entities'] = [
    { type: 'line', id: 'bottom', start: { x: 0, y: 0 }, end: { x: 4, y: 0 } },
    { type: 'arc', id: 'right', center: { x: 4, y: 1 }, radius: 1, startAngle: -Math.PI / 2, endAngle: Math.PI / 2 },
    { type: 'line', id: 'top', start: { x: 4, y: 2 }, end: { x: 0, y: 2 } },
    { type: 'arc', id: 'left', center: { x: 0, y: 1 }, radius: 1, startAngle: Math.PI / 2, endAngle: 3 * Math.PI / 2 },
  ];
  const analyticOuter = diagnoseSketchProfile({
    id: 'analytic-outer', entities: [...roundedOuter, circle('circle-hole', 2, 1, 0.25)], constraints: [],
  });
  assert.equal(analyticOuter.code, 'supported-profile-region');
  assert.match(analyticOuter.message, /1 hole loop/);
});

test('assembled outer loops count assembled and circle holes together', () => {
  const entities: SketchV1['entities'] = [
    { type: 'line', id: 'bottom', start: { x: 0, y: 0 }, end: { x: 4, y: 0 } },
    { type: 'arc', id: 'right', center: { x: 4, y: 1 }, radius: 1, startAngle: -Math.PI / 2, endAngle: Math.PI / 2 },
    { type: 'line', id: 'top', start: { x: 4, y: 2 }, end: { x: 0, y: 2 } },
    { type: 'arc', id: 'left', center: { x: 0, y: 1 }, radius: 1, startAngle: Math.PI / 2, endAngle: 3 * Math.PI / 2 },
    { type: 'circle', id: 'circle-hole', center: { x: 3, y: 1 }, radius: 0.2 },
    { type: 'line', id: 'd-hole-line', start: { x: 0.75, y: 0.75 }, end: { x: 1.25, y: 0.75 } },
    { type: 'arc', id: 'd-hole-arc', center: { x: 1, y: 0.75 }, radius: 0.25, startAngle: 0, endAngle: Math.PI },
  ];
  const result = diagnoseSketchProfile({ id: 'mixed-holes', entities, constraints: [] });
  assert.equal(result.code, 'supported-profile-region');
  assert.match(result.message, /1 outer loop and 2 hole loops/);
});

test('multiple independent assembled loops classify containment and disjoint outers analytically', () => {
  const rectangle = (prefix: string, minimum: number, maximum: number): SketchV1['entities'] => [
    { type: 'line', id: `${prefix}-bottom`, start: { x: minimum, y: minimum }, end: { x: maximum, y: minimum } },
    { type: 'line', id: `${prefix}-right`, start: { x: maximum, y: minimum }, end: { x: maximum, y: maximum } },
    { type: 'line', id: `${prefix}-top`, start: { x: maximum, y: maximum }, end: { x: minimum, y: maximum } },
    { type: 'line', id: `${prefix}-left`, start: { x: minimum, y: maximum }, end: { x: minimum, y: minimum } },
  ];
  const nested = diagnoseSketchProfile({
    id: 'line-hole', entities: [...rectangle('outer', -4, 4), ...rectangle('hole', -1, 1)], constraints: [],
  });
  assert.equal(nested.code, 'supported-profile-region');
  assert.match(nested.message, /1 hole loop/);

  const disjoint = diagnoseSketchProfile({
    id: 'disjoint',
    entities: [...rectangle('a', -4, -2), ...rectangle('b', 2, 4)],
    constraints: [],
  });
  assert.equal(disjoint.code, 'multiple-outer-regions');
  assert.match(disjoint.message, /generated WASM remains authoritative/i);
});

test('peer-loop nesting beyond one first-level hole is rejected', () => {
  const entities: SketchV1['entities'] = [
    { type: 'circle', id: 'outer', center: { x: 0, y: 0 }, radius: 5 },
    { type: 'line', id: 'hole-line', start: { x: -2, y: 0 }, end: { x: 2, y: 0 } },
    { type: 'arc', id: 'hole-arc', center: { x: 0, y: 0 }, radius: 2, startAngle: 0, endAngle: Math.PI },
    { type: 'circle', id: 'nested-island', center: { x: 0, y: 0.75 }, radius: 0.1 },
  ];
  const result = diagnoseSketchProfile({ id: 'nested-island', entities, constraints: [] });
  assert.equal(result.code, 'invalid-hole');
  assert.match(result.message, /generated WASM remains authoritative/i);
});

test('analytic assembly is entity-order and source-direction independent', () => {
  const variants: SketchV1['entities'][] = [
    [
      { type: 'line', id: 'diameter', start: { x: -1, y: 0 }, end: { x: 1, y: 0 } },
      { type: 'arc', id: 'arc', center: { x: 0, y: 0 }, radius: 1, startAngle: 0, endAngle: Math.PI },
    ],
    [
      { type: 'arc', id: 'arc', center: { x: 0, y: 0 }, radius: 1, startAngle: 2 * Math.PI, endAngle: 3 * Math.PI },
      { type: 'line', id: 'diameter', start: { x: 1, y: 0 }, end: { x: -1, y: 0 } },
    ],
  ];
  for (const entities of variants) {
    assert.equal(
      diagnoseSketchProfile({ id: 'order-direction', entities, constraints: [] }).code,
      'supported-profile-region',
    );
  }
});

test('analytic endpoint assembly uses the documented 1e-7 mm connectivity tolerance', () => {
  const withinTolerance: SketchV1['entities'] = [
    { type: 'line', id: 'diameter', start: { x: -1 + 0.5e-7, y: 0 }, end: { x: 1, y: 0 } },
    { type: 'arc', id: 'arc', center: { x: 0, y: 0 }, radius: 1, startAngle: 0, endAngle: Math.PI },
  ];
  assert.equal(
    diagnoseSketchProfile({ id: 'within-tolerance', entities: withinTolerance, constraints: [] }).code,
    'supported-profile-region',
  );

  const beyondTolerance = structuredClone(withinTolerance);
  const line = beyondTolerance[0];
  assert.equal(line.type, 'line');
  if (line.type === 'line') line.start.x = -1 + 1.01e-7;
  assert.equal(
    diagnoseSketchProfile({ id: 'beyond-tolerance', entities: beyondTolerance, constraints: [] }).code,
    'open-profile',
  );
});

test('coincident analytic loops are intersecting rather than holes or outers', () => {
  const result = diagnoseSketchProfile({
    id: 'coincident',
    entities: [
      { type: 'circle', id: 'circle-a', center: { x: 0, y: 0 }, radius: 2 },
      { type: 'circle', id: 'circle-b', center: { x: 0, y: 0 }, radius: 2 },
    ],
    constraints: [],
  });
  assert.equal(result.code, 'intersecting-profile');
  assert.match(result.message, /generated WASM remains authoritative/i);
});

test('open, branched, and repeated analytic connectivity fail closed', () => {
  const dProfile: SketchV1['entities'] = [
    { type: 'line', id: 'diameter', start: { x: -1, y: 0 }, end: { x: 1, y: 0 } },
    { type: 'arc', id: 'arc', center: { x: 0, y: 0 }, radius: 1, startAngle: 0, endAngle: Math.PI },
  ];
  const open = structuredClone(dProfile);
  const openLine = open[0];
  assert.equal(openLine.type, 'line');
  if (openLine.type === 'line') openLine.start.x -= 2e-7;
  assert.equal(diagnoseSketchProfile({ id: 'open', entities: open, constraints: [] }).code, 'open-profile');

  const branched = [
    ...dProfile,
    { type: 'line' as const, id: 'branch', start: { x: 1, y: 0 }, end: { x: 2, y: 0 } },
  ];
  const branchResult = diagnoseSketchProfile({ id: 'branch', entities: branched, constraints: [] });
  assert.equal(branchResult.code, 'open-profile');
  assert.equal(branchResult.engineCode, 'ambiguous-curve-connectivity');

  const repeated = [...dProfile, { ...dProfile[0] }];
  const repeatedResult = diagnoseSketchProfile({ id: 'repeated', entities: repeated, constraints: [] });
  assert.equal(repeatedResult.code, 'degenerate-profile');
  assert.match(repeatedResult.message, /generated WASM remains authoritative/i);
});

test('mixed analytic regions classify valid holes and reject every false-ready topology', () => {
  const outer:SketchV1['entities']=[
    {type:'line',id:'bottom',start:{x:0,y:0},end:{x:4,y:0}},
    {type:'arc',id:'right',center:{x:4,y:1},radius:1,startAngle:-Math.PI/2,endAngle:Math.PI/2},
    {type:'line',id:'top',start:{x:4,y:2},end:{x:0,y:2}},
    {type:'arc',id:'left',center:{x:0,y:1},radius:1,startAngle:Math.PI/2,endAngle:3*Math.PI/2},
  ];
  const circle=(id:string,x:number,y:number,radius:number)=>({type:'circle' as const,id,center:{x,y},radius});
  const classify=(entities:SketchV1['entities'])=>diagnoseSketchProfile({id:'mixed',entities,constraints:[]});
  const valid=classify([...outer,circle('hole',2,1,0.25)]);
  assert.equal(valid.code,'supported-profile-region');
  assert.match(valid.message,/1 outer loop and 1 hole loop/);
  assert.match(valid.message,/generated WASM remains authoritative/);
  assert.equal(classify([...outer,circle('disjoint',10,1,0.25)]).code,'multiple-outer-regions');
  assert.equal(classify([...outer,circle('touching',-0.75,1,0.25)]).code,'intersecting-profile');
  assert.equal(classify([...outer,circle('hole',2,1,0.5),circle('island',2,1,0.1)]).code,'invalid-hole');

  const variants:SketchV1['entities'][]=[
    [circle('hole',2,1,0.25),outer[2],outer[0],outer[3],outer[1]],
    [
      circle('hole',2,1,0.25),
      {type:'line',id:'top',start:{x:0,y:2},end:{x:4,y:2}},
      outer[3],
      {type:'line',id:'bottom',start:{x:4,y:0},end:{x:0,y:0}},
      outer[1],
    ],
    [
      circle('hole',2,1,0.25),outer[0],
      {type:'arc',id:'right',center:{x:4,y:1},radius:1,startAngle:-Math.PI/2+2*Math.PI,endAngle:Math.PI/2+4*Math.PI},
      outer[2],
      {type:'arc',id:'left',center:{x:0,y:1},radius:1,startAngle:Math.PI/2-2*Math.PI,endAngle:3*Math.PI/2},
    ],
  ];
  for(const variant of variants) assert.equal(classify(variant).code,'supported-profile-region');
});

test('Boolean eligibility accepts simple and first-level holed line regions only', () => {
  const rectangle = (
    prefix: string,
    minimumX: number,
    minimumY: number,
    maximumX: number,
    maximumY: number,
  ): SketchV1['entities'] => [
    { type: 'line', id: `${prefix}-bottom`, start: { x: minimumX, y: minimumY }, end: { x: maximumX, y: minimumY } },
    { type: 'line', id: `${prefix}-right`, start: { x: maximumX, y: minimumY }, end: { x: maximumX, y: maximumY } },
    { type: 'line', id: `${prefix}-top`, start: { x: maximumX, y: maximumY }, end: { x: minimumX, y: maximumY } },
    { type: 'line', id: `${prefix}-left`, start: { x: minimumX, y: maximumY }, end: { x: minimumX, y: minimumY } },
  ];
  const eligibility = (entities: SketchV1['entities']) => booleanProfileEligibility({
    id: 'eligibility',
    entities,
    constraints: [],
  });
  const simple = rectangle('simple', 0, 0, 6, 6);
  const hole = rectangle('hole', 2, 2, 4, 4);

  assert.equal(eligibility(simple).eligible, true);
  const holed = eligibility([...simple, ...hole]);
  assert.equal(holed.eligible, true);
  assert.equal(holed.diagnostic.code, 'supported-profile-region');

  const reversedAndShuffled = [...simple, ...hole]
    .reverse()
    .map((entity) => entity.type === 'line'
      ? { ...entity, start: entity.end, end: entity.start }
      : entity);
  assert.equal(eligibility(reversedAndShuffled).eligible, true);

  assert.equal(eligibility([
    { type: 'circle', id: 'curved', center: { x: 0, y: 0 }, radius: 2 },
  ]).eligible, false);
  assert.equal(eligibility(simple.slice(0, 3)).eligible, false);
  assert.equal(eligibility([
    ...rectangle('first', 0, 0, 2, 2),
    ...rectangle('second', 4, 0, 6, 2),
  ]).eligible, false);
  assert.equal(eligibility([
    ...simple,
    ...hole,
    ...rectangle('island', 2.5, 2.5, 3.5, 3.5),
  ]).eligible, false);
  assert.equal(eligibility([
    ...simple,
    ...rectangle('touching', 0, 2, 2, 4),
  ]).eligible, false);
});

console.log(`sketch-profile-diagnostics: ${passed} tests passed`);
