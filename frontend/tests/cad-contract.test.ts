import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ContractErrorCode } from '../src/engine/cad-contract';
import {
  CadContractError,
  parseCadDocumentJson,
  parseEngineRequest,
  parseEngineRequestJson,
  parseEngineResponse,
  parseEngineResponseJson,
  serializeCadDocument,
  validateCadDocument,
} from '../src/engine/cad-contract-validation';

const fixtureDirectory = new URL('../../fixtures/cad-contract/v1/', import.meta.url);
const validFixtures = [
  'valid-empty-document.json',
  'valid-primitives.json',
  'valid-constraints.json',
  'valid-extrude-declaration.json',
] as const;

function fixture(name: string): string {
  return readFileSync(fileURLToPath(new URL(name, fixtureDirectory)), 'utf8');
}

function fixtureValue(name: string): unknown {
  return JSON.parse(fixture(name)) as unknown;
}

function expectContractError(callback: () => unknown, code: ContractErrorCode): CadContractError {
  try {
    callback();
  } catch (error: unknown) {
    assert.ok(error instanceof CadContractError);
    assert.equal(error.code, code);
    return error;
  }
  assert.fail(`Expected contract error '${code}'.`);
}

let passed = 0;
function test(name: string, callback: () => void): void {
  callback();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

test('all shared valid fixtures round-trip deterministically', () => {
  for (const name of validFixtures) {
    const document = parseCadDocumentJson(fixture(name));
    const first = serializeCadDocument(document);
    const reparsed = parseCadDocumentJson(first);
    assert.deepEqual(reparsed, document);
    assert.equal(serializeCadDocument(reparsed), first);
  }
});

test('duplicate IDs are rejected document-wide', () => {
  const error = expectContractError(
    () => validateCadDocument(fixtureValue('duplicate-id.json')),
    'duplicate-id',
  );
  assert.equal(error.referenceId, 'duplicate');
});

test('missing feature references include stable metadata', () => {
  const error = expectContractError(
    () => validateCadDocument(fixtureValue('missing-reference.json')),
    'missing-reference',
  );
  assert.equal(error.referenceId, 'sketch-1');
  assert.equal(error.path, '$.features[0].sketchId');
});

test('unsupported document versions are rejected', () => {
  expectContractError(
    () => validateCadDocument(fixtureValue('invalid-document-version.json')),
    'unsupported-document-version',
  );
});

test('invalid entity fields and non-finite values are rejected', () => {
  expectContractError(
    () => validateCadDocument(fixtureValue('invalid-radius.json')),
    'invalid-number',
  );
  const invalid = fixtureValue('valid-primitives.json') as {
    sketches: { entities: { radius?: number }[] }[];
  };
  invalid.sketches[0].entities[1].radius = Number.NaN;
  expectContractError(() => validateCadDocument(invalid), 'invalid-number');
});

test('invalid constraint point roles are rejected', () => {
  const invalid = fixtureValue('valid-constraints.json') as {
    sketches: { constraints: { first?: { point: string } }[] }[];
  };
  const firstReference = invalid.sketches[0].constraints[0].first;
  assert.ok(firstReference);
  firstReference.point = 'center';
  expectContractError(() => validateCadDocument(invalid), 'invalid-reference');
});

test('missing entity references are rejected', () => {
  const invalid = fixtureValue('valid-constraints.json') as {
    sketches: { constraints: { first?: { entityId: string } }[] }[];
  };
  const firstReference = invalid.sketches[0].constraints[0].first;
  assert.ok(firstReference);
  firstReference.entityId = 'missing-entity';
  expectContractError(() => validateCadDocument(invalid), 'missing-reference');
});

test('cross-sketch entity references are rejected with stable metadata', () => {
  const error = expectContractError(
    () => validateCadDocument(fixtureValue('cross-sketch-reference.json')),
    'invalid-reference',
  );
  assert.equal(
    error.path,
    '$.sketches[0].constraints[0].second.entityId',
  );
  assert.equal(error.referenceId, 'line-b');
  assert.match(error.message, /same sketch/u);
});

test('unsupported planes and variants return specific codes', () => {
  const baseDocument = {
    documentVersion: 1,
    units: 'millimeter',
    sketches: [],
    features: [],
  };
  expectContractError(
    () =>
      validateCadDocument({
        ...baseDocument,
        sketches: [
          { id: 's', name: 'S', plane: 'xz', entities: [], constraints: [] },
        ],
      }),
    'unsupported-plane',
  );
  expectContractError(
    () =>
      validateCadDocument({
        ...baseDocument,
        sketches: [
          {
            id: 's',
            name: 'S',
            plane: 'xy',
            entities: [{ type: 'spline', id: 'e' }],
            constraints: [],
          },
        ],
      }),
    'unsupported-entity',
  );
  expectContractError(
    () =>
      validateCadDocument({
        ...baseDocument,
        sketches: [
          {
            id: 's',
            name: 'S',
            plane: 'xy',
            entities: [],
            constraints: [{ type: 'parallel', id: 'c' }],
          },
        ],
      }),
    'unsupported-constraint',
  );
  expectContractError(
    () =>
      validateCadDocument({
        ...baseDocument,
        features: [{ type: 'revolve', id: 'f' }],
      }),
    'unsupported-feature',
  );
});

test('unknown fields are rejected', () => {
  expectContractError(
    () =>
      validateCadDocument({
        ...fixtureValue('valid-empty-document.json') as object,
        unexpected: true,
      }),
    'invalid-request',
  );
});

test('request decoding validates protocol, command, and document', () => {
  const document = parseCadDocumentJson(fixture('valid-empty-document.json'));
  const request = parseEngineRequest({
    protocolVersion: 1,
    requestId: 'request-1',
    command: { type: 'validate-document', document },
  });
  assert.equal(request.command.type, 'validate-document');
  assert.equal(
    parseEngineRequestJson(JSON.stringify(request)).requestId,
    'request-1',
  );
  expectContractError(
    () => parseEngineRequest({ ...request, protocolVersion: 2 }),
    'unsupported-protocol-version',
  );
  expectContractError(
    () => parseEngineRequestJson(fixture('unsupported-command.json')),
    'unsupported-command',
  );
});

test('success response decoding is strict and typed', () => {
  const response = parseEngineResponse({
    protocolVersion: 1,
    requestId: 'request-success',
    ok: true,
    result: {
      type: 'document-valid',
      summary: {
        sketchCount: 1,
        entityCount: 3,
        constraintCount: 0,
        featureCount: 0,
      },
    },
  });
  assert.ok(response.ok);
  assert.equal(response.result.summary.entityCount, 3);
  assert.deepEqual(parseEngineResponseJson(JSON.stringify(response)), response);
});

test('error response decoding preserves structured metadata', () => {
  const response = parseEngineResponse({
    protocolVersion: 1,
    requestId: 'request-failure',
    ok: false,
    error: {
      code: 'missing-reference',
      message: 'Missing reference.',
      path: '$.command.document.features[0].sketchId',
      referenceId: 'sketch-1',
    },
  });
  assert.ok(!response.ok);
  assert.equal(response.error.referenceId, 'sketch-1');
});

test('malformed JSON returns invalid-json', () => {
  expectContractError(() => parseCadDocumentJson('{invalid'), 'invalid-json');
  expectContractError(() => parseEngineRequestJson('{invalid'), 'invalid-json');
  expectContractError(() => parseEngineResponseJson('{invalid'), 'invalid-json');
});

test('zero-length lines and arcs are rejected', () => {
  const lineDocument = fixtureValue('valid-primitives.json') as {
    sketches: { entities: { start?: unknown; end?: unknown; startAngle?: number; endAngle?: number }[] }[];
  };
  lineDocument.sketches[0].entities[0].end = lineDocument.sketches[0].entities[0].start;
  expectContractError(() => validateCadDocument(lineDocument), 'invalid-number');

  const arcDocument = fixtureValue('valid-primitives.json') as {
    sketches: { entities: { startAngle?: number; endAngle?: number }[] }[];
  };
  arcDocument.sketches[0].entities[2].endAngle =
    arcDocument.sketches[0].entities[2].startAngle;
  expectContractError(() => validateCadDocument(arcDocument), 'invalid-number');
});

console.log(`cad-contract: ${passed} tests passed`);
