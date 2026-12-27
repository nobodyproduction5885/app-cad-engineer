import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { WasmEngineClient } from '../src/engine/engine-client';
import {
  parseEngineRequestV9,
  parseEngineResponseV9,
  correlateDocumentResultV9,
} from '../src/engine/cad-contract-validation';
const require = createRequire(import.meta.url);
const wasm = require('../../target/cad-engine-node/cad_engine.js');
const client = new WasmEngineClient({
  moduleLoader: async () => ({ ...wasm, default: async () => {} }),
});
for (const name of [
  'valid-d-profile',
  'radius-three',
  'incidence-driven-radius',
  'oblique-arc',
  'wrapped-arc',
  'arc-distance-fixed',
  'point-on-circle-dof',
])
  test(`v9 generated WASM/client ${name} source commit and reparse`, async () => {
    const request = parseEngineRequestV9(
      JSON.parse(
        readFileSync(new URL(`../../fixtures/cad-engine/v9/${name}.json`, import.meta.url), 'utf8')
      )
    );
    const r = await client.evaluateDocumentV9(request.command.document, request.requestId);
    if (name === 'incidence-driven-radius') {
      const e = r.solvedSketches[0].solvedSketch.entities[0];
      assert.ok(e.type !== 'line' && Math.abs(e.radius - 5) < 1e-9);
    }
    const first = r.solvedSketches[0].solver;
    request.command.document.sketches = r.solvedSketches.map((s) => s.solvedSketch);
    const again = await client.evaluateDocumentV9(
      JSON.parse(JSON.stringify(request.command.document)),
      'reevaluate'
    );
    for (const key of [
      'pointGroupCount',
      'numericalRank',
      'remainingDegreesOfFreedom',
      'classification',
    ] as const)
      assert.equal(first?.[key], again.solvedSketches[0].solver?.[key]);
    const detached = structuredClone(r);
    detached.solvedSketches[0].points[0].position.x += 0.1;
    assert.throws(() => correlateDocumentResultV9(request.command.document, detached));
  });
test('v9 generated WASM exact conflict is atomic', () => {
  const request = JSON.parse(
    readFileSync(
      new URL('../../fixtures/cad-engine/v9/conflicting-component-targets.json', import.meta.url),
      'utf8'
    )
  );
  const r = parseEngineResponseV9(JSON.parse(wasm.processEngineRequest(JSON.stringify(request))));
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error.code, 'solver-conflicting');
  assert.ok(!('result' in r));
});

import { EngineWorkspace } from '../src/workspace/engine-workspace';
import {
  parseWorkspaceSnapshotV8,
  serializeWorkspaceSnapshotV8,
} from '../src/workspace/workspace-persistence';
import { incidenceSnapshot } from './incidence-fixtures';
import type { CadDocumentV5 } from '../src/engine/cad-contract';
class RecordingClient extends WasmEngineClient {
  requests: CadDocumentV5[] = [];
  inject = false;
  override async evaluateDocumentV9(document: CadDocumentV5, id?: string) {
    this.requests.push(structuredClone(document));
    const result = await super.evaluateDocumentV9(document, id);
    if (this.inject) result.solvedSketches[0].points[0].position.x += 0.2;
    return result;
  }
}
const recorder = () =>
  new RecordingClient({ moduleLoader: async () => ({ ...wasm, default: async () => {} }) });
test('v9 workspace rebuild, retained authored conflict, one-request undo, and source-only fresh reload', async () => {
  const engine = recorder();
  const workspace = new EngineWorkspace(engine, incidenceSnapshot());
  assert.equal((await workspace.reevaluate()).status, 'ready');
  assert.equal(engine.requests.length, 1);
  const initial = parseWorkspaceSnapshotV8(workspace.exportSnapshot());
  const changed = structuredClone(initial.document.sketches[0]);
  const radius = changed.constraints.find((c) => c.type === 'radial-dimension');
  assert.ok(radius?.type === 'radial-dimension');
  radius.value = 3;
  const radiusResult = await workspace.replaceSketch(changed);
  assert.equal(radiusResult.status, 'ready', JSON.stringify(radiusResult));
  assert.equal(engine.requests.length, 2);
  const solved = parseWorkspaceSnapshotV8(workspace.exportSnapshot());
  const conflict = structuredClone(solved.document.sketches[0]);
  conflict.constraints.push({
    type: 'fixed-point',
    id: 'incompatible-endpoint',
    point: { entityId: 'arc', point: 'start' },
    position: { x: 4, y: 0 },
  });
  assert.equal((await workspace.replaceSketch(conflict)).status, 'error');
  assert.equal(engine.requests.length, 3);
  assert.deepEqual(
    parseWorkspaceSnapshotV8(workspace.exportSnapshot()).document.sketches[0],
    conflict
  );
  assert.ok(!('result' in workspace.getSnapshot().evaluation));
  // A sketch Undo submits the controller's prior source through this same path.
  assert.equal((await workspace.replaceSketch(solved.document.sketches[0])).status, 'ready');
  assert.equal(engine.requests.length, 4);
  assert.deepEqual(parseWorkspaceSnapshotV8(workspace.exportSnapshot()).document, solved.document);
  const serialized = serializeWorkspaceSnapshotV8(workspace.exportSnapshot());
  const fresh = recorder();
  const reloaded = new EngineWorkspace(fresh, parseWorkspaceSnapshotV8(JSON.parse(serialized)));
  assert.equal((await reloaded.reevaluate()).status, 'ready');
  assert.equal(fresh.requests.length, 1);
  assert.deepEqual(parseWorkspaceSnapshotV8(reloaded.exportSnapshot()).document, solved.document);
});
test('workspace independently rejects an alternate client detached endpoint before source commit', async () => {
  const engine = recorder();
  engine.inject = true;
  const snapshot = incidenceSnapshot();
  const workspace = new EngineWorkspace(engine, snapshot);
  assert.equal((await workspace.reevaluate()).status, 'error');
  assert.deepEqual(
    parseWorkspaceSnapshotV8(workspace.exportSnapshot()).document,
    snapshot.document
  );
  assert.ok(!('result' in workspace.getSnapshot().evaluation));
});

test('latest v9 workspace source wins over an earlier delayed response', {timeout:5000}, async () => {
  class DelayedClient extends RecordingClient {
    releases: (()=>void)[]=[];
    override async evaluateDocumentV9(document:CadDocumentV5,id?:string) {
      const result=await super.evaluateDocumentV9(document,id);
      await new Promise<void>(resolve=>this.releases.push(resolve));
      return result;
    }
  }
  const engine=new DelayedClient({moduleLoader:async()=>({...wasm,default:async()=>{}})});
  const snapshot=incidenceSnapshot();const workspace=new EngineWorkspace(engine,snapshot);
  const first=workspace.reevaluate();
  while(engine.releases.length<1)await new Promise(resolve=>setTimeout(resolve,0));
  const changed=structuredClone(snapshot.document.sketches[0]);
  const radial=changed.constraints.find(c=>c.type==='radial-dimension');assert.ok(radial?.type==='radial-dimension');radial.value=3;
  const second=workspace.replaceSketch(changed);
  while(engine.releases.length<2)await new Promise(resolve=>setTimeout(resolve,0));
  engine.releases[1]();assert.equal((await second).status,'ready');
  const committed=parseWorkspaceSnapshotV8(workspace.exportSnapshot()).document;
  engine.releases[0]();await first;
  assert.deepEqual(parseWorkspaceSnapshotV8(workspace.exportSnapshot()).document,committed);
  assert.equal(engine.requests.length,2);
});
