import assert from 'node:assert/strict';
import { createWorkspaceLifecycle } from '../src/workspace/workspace-lifecycle';

function manualScheduler() {
  const pending: Array<() => void> = [];
  return {
    schedule: (callback: () => void) => pending.push(callback),
    drain: () => {
      while (pending.length > 0) pending.shift()?.();
    },
    pending,
  };
}

let passed = 0;
function test(name: string, callback: () => void): void {
  callback();
  passed += 1;
  console.log('ok ' + passed + ' - ' + name);
}

test('Strict Mode setup cleanup replay keeps the live workspace active', () => {
  const scheduler = manualScheduler();
  let disposals = 0;
  const lifecycle = createWorkspaceLifecycle(
    () => {
      disposals += 1;
    },
    scheduler.schedule,
  );
  const firstCleanup = lifecycle.setup();
  firstCleanup();
  lifecycle.setup();
  scheduler.drain();
  assert.equal(disposals, 0);
});

test('genuine final cleanup disposes exactly once', () => {
  const scheduler = manualScheduler();
  let disposals = 0;
  const lifecycle = createWorkspaceLifecycle(
    () => {
      disposals += 1;
    },
    scheduler.schedule,
  );
  const cleanup = lifecycle.setup();
  cleanup();
  scheduler.drain();
  assert.equal(disposals, 1);
  assert.throws(
    () => lifecycle.setup(),
    /already been finalized/u,
  );
});

test('repeated cleanup is idempotent and queues one finalizer', () => {
  const scheduler = manualScheduler();
  let disposals = 0;
  const lifecycle = createWorkspaceLifecycle(
    () => {
      disposals += 1;
    },
    scheduler.schedule,
  );
  const cleanup = lifecycle.setup();
  cleanup();
  cleanup();
  cleanup();
  assert.equal(scheduler.pending.length, 1);
  scheduler.drain();
  cleanup();
  scheduler.drain();
  assert.equal(disposals, 1);
});

console.log('workspace-lifecycle: ' + passed + ' tests passed');
