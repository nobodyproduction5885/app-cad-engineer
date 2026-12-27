import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  PIXEL_EVIDENCE_REQUEST_EVENT,
  installPixelEvidenceAcceptanceProbe,
  pixelEvidenceAcceptanceEnabled,
  type PixelEvidenceEventTarget,
  type SequencedPixelEvidence,
} from '../src/rendering/pixel-evidence-acceptance';

let passed = 0;
function test(name: string, callback: () => void): void {
  callback();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

class AcceptanceEventTarget implements PixelEvidenceEventTarget {
  readonly listeners = new Set<() => void>();
  addCount = 0;
  removeCount = 0;

  addEventListener(type: string, listener: () => void): void {
    assert.equal(type, PIXEL_EVIDENCE_REQUEST_EVENT);
    this.addCount += 1;
    this.listeners.add(listener);
  }

  removeEventListener(type: string, listener: () => void): void {
    assert.equal(type, PIXEL_EVIDENCE_REQUEST_EVENT);
    this.removeCount += 1;
    this.listeners.delete(listener);
  }

  request(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

const clearEvidence = {
  width: 640,
  height: 360,
  nonBackgroundPixelCount: 0,
  checksum: 2166136261,
} as const;
const completedEvidence = {
  width: 640,
  height: 360,
  nonBackgroundPixelCount: 128,
  checksum: 4039122401,
} as const;

test('acceptance query requires the exact opt-in value', () => {
  assert.equal(pixelEvidenceAcceptanceEnabled(''), false);
  assert.equal(pixelEvidenceAcceptanceEnabled('?cadAcceptance=0'), false);
  assert.equal(pixelEvidenceAcceptanceEnabled('?cadAcceptance=1'), true);
  assert.equal(pixelEvidenceAcceptanceEnabled('?other=1&cadAcceptance=1'), true);
});

test('acceptance hook is disabled without the query parameter', () => {
  const eventTarget = new AcceptanceEventTarget();
  let captures = 0;
  const cleanup = installPixelEvidenceAcceptanceProbe({
    search: '',
    eventTarget,
    capture: () => {
      captures += 1;
      return completedEvidence;
    },
    publish: () => assert.fail('Disabled acceptance evidence must not publish.'),
  });
  eventTarget.request();
  cleanup();
  assert.equal(captures, 0);
  assert.equal(eventTarget.addCount, 0);
  assert.equal(eventTarget.removeCount, 0);
});

test('no explicit request produces no evidence or newer sequence', () => {
  const eventTarget = new AcceptanceEventTarget();
  const published: SequencedPixelEvidence[] = [];
  const cleanup = installPixelEvidenceAcceptanceProbe({
    search: '?cadAcceptance=1',
    eventTarget,
    capture: () => completedEvidence,
    publish: (evidence) => published.push(evidence),
  });
  assert.deepEqual(published, []);
  cleanup();
});

test('each explicit request captures once and advances one monotonic sequence', () => {
  const eventTarget = new AcceptanceEventTarget();
  const published: SequencedPixelEvidence[] = [];
  let captures = 0;
  const cleanup = installPixelEvidenceAcceptanceProbe({
    search: '?cadAcceptance=1',
    eventTarget,
    capture: () => {
      captures += 1;
      return completedEvidence;
    },
    publish: (evidence) => published.push(evidence),
  });
  eventTarget.request();
  eventTarget.request();
  assert.equal(captures, 2);
  assert.deepEqual(published.map((evidence) => evidence.sequence), [1, 2]);
  assert.deepEqual(published.map((evidence) => evidence.nonBackgroundPixelCount), [128, 128]);
  cleanup();
});

test('explicit samples distinguish cleared and completed scenes', () => {
  const eventTarget = new AcceptanceEventTarget();
  const pending = [clearEvidence, clearEvidence, clearEvidence, completedEvidence];
  const published: SequencedPixelEvidence[] = [];
  const cleanup = installPixelEvidenceAcceptanceProbe({
    search: '?cadAcceptance=1',
    eventTarget,
    capture: () => pending.shift() ?? completedEvidence,
    publish: (evidence) => published.push(evidence),
  });
  for (let index = 0; index < 4; index += 1) eventTarget.request();
  assert.deepEqual(
    published.map((evidence) => evidence.nonBackgroundPixelCount),
    [0, 0, 0, 128],
  );
  cleanup();
});

test('cleanup removes exactly the installed listener and prevents later capture', () => {
  const eventTarget = new AcceptanceEventTarget();
  let captures = 0;
  const cleanup = installPixelEvidenceAcceptanceProbe({
    search: '?cadAcceptance=1',
    eventTarget,
    capture: () => {
      captures += 1;
      return completedEvidence;
    },
    publish: () => undefined,
  });
  eventTarget.request();
  cleanup();
  eventTarget.request();
  assert.equal(captures, 1);
  assert.equal(eventTarget.addCount, 1);
  assert.equal(eventTarget.removeCount, 1);
  assert.equal(eventTarget.listeners.size, 0);
});

test('ordinary render callback has no pixel capture and persistence has no evidence field', () => {
  const viewport = readFileSync(
    new URL('../src/components/SolidViewport.tsx', import.meta.url),
    'utf8',
  );
  const renderCurrent = /const renderCurrent = useCallback\(\(\) => \{([\s\S]*?)\n  \}, \[publishRendererState\]\);/u.exec(viewport)?.[1];
  assert.ok(renderCurrent, 'SolidViewport renderCurrent callback was not found.');
  assert.doesNotMatch(renderCurrent, /capturePixelEvidence/u);
  assert.match(viewport, /installPixelEvidenceAcceptanceProbe/u);
  const persistence = readFileSync(
    new URL('../src/workspace/workspace-persistence.ts', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(persistence, /pixelEvidence|nonBackgroundPixel|checksum/u);
});

console.log(`pixel-evidence-acceptance: ${passed} tests passed`);
