import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  CadContractError,
  parseCadDocumentV3Json,
  serializeCadDocumentV3,
  validateCadDocument,
  validateCadDocumentV2,
  validateCadDocumentV3,
} from '../src/engine/cad-contract-validation';

const directory = new URL('../../fixtures/cad-contract/v3/', import.meta.url);
const read = (name: string) => readFileSync(fileURLToPath(new URL(name, directory)), 'utf8');
const value = (name: string): unknown => JSON.parse(read(name)) as unknown;
const fails = (name: string, code: string, path: string) => {
  assert.throws(
    () => validateCadDocumentV3(value(name)),
    (error: unknown) => error instanceof CadContractError && error.code === code && error.path === path,
  );
};

const valid = parseCadDocumentV3Json(read('valid-mixed-constraints.json'));
assert.deepEqual(parseCadDocumentV3Json(serializeCadDocumentV3(valid)), valid);
assert.deepEqual(valid.sketches[0].constraints.map((constraint) => constraint.type), [
  'fixed-point', 'distance', 'horizontal', 'vertical', 'parallel', 'perpendicular', 'equal-length', 'angle',
]);
assert.equal(valid.sketches[0].constraints.at(-1)?.type, 'angle');

fails('missing-line.json', 'missing-reference', '$.sketches[0].constraints[0].lineId');
fails('wrong-entity-kind.json', 'invalid-reference', '$.sketches[0].constraints[0].lineId');
fails('cross-sketch-line.json', 'invalid-reference', '$.sketches[0].constraints[0].secondLineId');
fails('unknown-field.json', 'invalid-request', '$.sketches[0].constraints[0].extra');
fails('unsupported-variant.json', 'unsupported-constraint', '$.sketches[0].constraints[0].type');
fails('malformed-angle.json', 'invalid-number', '$.sketches[0].constraints[0].value');
fails('duplicate-id.json', 'duplicate-id', '$.sketches[0].constraints[0].id');

assert.equal(validateCadDocument({ documentVersion: 1, units: 'millimeter', sketches: [], features: [] }).documentVersion, 1);
assert.equal(validateCadDocumentV2({ documentVersion: 2, units: 'millimeter', sketches: [], features: [] }).documentVersion, 2);

console.log('cad-contract-v3: 12 tests passed');
