import assert from 'node:assert/strict';
import type { SketchEntityV1 } from '../src/engine/cad-contract';
import { deriveNextEntitySequence, SketchIdAllocator } from '../src/sketch/sketch-id-allocator';
import { SketchTransactionHistory } from '../src/sketch/sketch-transactions';

let passed = 0;
function test(name: string, callback: () => void): void {
  callback();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

const line = (id: string, offset = 0): SketchEntityV1 => ({
  type: 'line', id, start: { x: offset, y: 0 }, end: { x: offset + 1, y: 0 },
});

test('empty and mixed documents allocate one shared deterministic sequence', () => {
  const allocator = new SketchIdAllocator();
  assert.equal(allocator.allocate('line'), 'line-1');
  assert.equal(allocator.allocate('circle'), 'circle-2');
  assert.equal(allocator.allocate('arc'), 'arc-3');
  assert.equal(allocator.nextSequence, 4);
});

test('sparse generated IDs derive the next safe shared sequence', () => {
  const entities: SketchEntityV1[] = [line('line-2'), { type: 'circle', id: 'circle-90', center: { x: 0, y: 0 }, radius: 1 }];
  assert.equal(deriveNextEntitySequence(entities), 91);
  assert.equal(new SketchIdAllocator(entities).allocate('line'), 'line-91');
});

test('arbitrary IDs are preserved and candidate collisions are skipped', () => {
  const allocator = new SketchIdAllocator([line('custom')], 1, ['line-1']);
  assert.equal(allocator.allocate('line'), 'line-2');
  assert.equal(allocator.allocate('circle'), 'circle-3');
});

test('duplicate source and reserved IDs are rejected', () => {
  assert.throws(() => deriveNextEntitySequence([line('same'), line('same', 2)]), /Duplicate/u);
  assert.throws(() => new SketchIdAllocator([line('line-1')], 2, ['line-1']), /Duplicate/u);
});

test('reload continuation honors a persisted sequence above entity suffixes', () => {
  const allocator = new SketchIdAllocator([line('line-4')], 20);
  assert.equal(allocator.allocate('arc'), 'arc-20');
});

test('history suppresses no-op transactions', () => {
  const history = new SketchTransactionHistory();
  const state = { entities: [line('line-1')] };
  assert.equal(history.commit('No-op', state, structuredClone(state)), false);
  assert.equal(history.canUndo, false);
});

test('undo and redo restore exact geometry and IDs', () => {
  const history = new SketchTransactionHistory();
  const before = { entities: [line('line-1')] };
  const after = { entities: [line('line-1', 5), line('line-2', 8)] };
  assert.equal(history.commit('Edit', before, after), true);
  const undone = history.undo(after);
  assert.deepEqual(undone, before);
  const redone = history.redo(undone!);
  assert.deepEqual(redone, after);
});

test('new commits invalidate redo', () => {
  const history = new SketchTransactionHistory();
  const first = { entities: [line('line-1')] };
  const second = { entities: [line('line-1', 2)] };
  history.commit('First', first, second);
  const restored = history.undo(second)!;
  history.commit('Replacement', restored, { entities: [line('line-1', 3)] });
  assert.equal(history.canRedo, false);
});

test('history remains bounded to its configured transaction limit', () => {
  const history = new SketchTransactionHistory(2);
  history.commit('1', { entities: [line('line-1', 0)] }, { entities: [line('line-1', 1)] });
  history.commit('2', { entities: [line('line-1', 1)] }, { entities: [line('line-1', 2)] });
  history.commit('3', { entities: [line('line-1', 2)] }, { entities: [line('line-1', 3)] });
  assert.equal(history.undoCount, 2);
});

console.log(`sketch-history-id-core: ${passed} tests passed`);
