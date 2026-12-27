import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  CadContractError,
  parseCadDocumentV4Json,
  serializeCadDocumentV4,
  validateCadDocument,
  validateCadDocumentV2,
  validateCadDocumentV3,
  validateCadDocumentV4,
} from '../src/engine/cad-contract-validation';

const directory = new URL('../../fixtures/cad-contract/v4/', import.meta.url);
const read = (name: string) => readFileSync(fileURLToPath(new URL(name, directory)), 'utf8');
const value = (name: string): unknown => JSON.parse(read(name)) as unknown;
const fails = (name: string, code: string, path: string) => {
  assert.throws(
    () => validateCadDocumentV4(value(name)),
    (error: unknown) => error instanceof CadContractError && error.code === code && error.path === path,
  );
};

const valid = parseCadDocumentV4Json(read('valid-radial-constraints.json'));
assert.deepEqual(parseCadDocumentV4Json(serializeCadDocumentV4(valid)), valid);
assert.deepEqual(valid.sketches[0].constraints.map((constraint) => constraint.type), [
  'fixed-point',
  'horizontal',
  'radial-dimension',
  'radial-dimension',
  'radial-dimension',
  'equal-radius',
  'concentric',
]);

fails('missing-curve.json', 'missing-reference', '$.sketches[0].constraints[0].curveId');
fails('wrong-entity-kind.json', 'invalid-reference', '$.sketches[0].constraints[0].curveId');
fails('cross-sketch-curve.json', 'invalid-reference', '$.sketches[0].constraints[0].secondCurveId');
fails('self-reference-equal-radius.json', 'invalid-reference', '$.sketches[0].constraints[0].secondCurveId');
fails('self-reference-concentric.json', 'invalid-reference', '$.sketches[0].constraints[0].secondCurveId');
fails('nonpositive-value.json', 'invalid-number', '$.sketches[0].constraints[0].value');
fails('invalid-mode.json', 'invalid-request', '$.sketches[0].constraints[0].mode');
fails('unknown-field.json', 'invalid-request', '$.sketches[0].constraints[0].extra');
fails('unsupported-variant.json', 'unsupported-constraint', '$.sketches[0].constraints[0].type');
fails('duplicate-id.json', 'duplicate-id', '$.sketches[0].constraints[0].id');

const nonfinite = structuredClone(valid);
const radial = nonfinite.sketches[0].constraints[2];
assert.equal(radial.type, 'radial-dimension');
if (radial.type === 'radial-dimension') radial.value = Number.POSITIVE_INFINITY;
assert.throws(
  () => validateCadDocumentV4(nonfinite),
  (error: unknown) => error instanceof CadContractError
    && error.code === 'invalid-number'
    && error.path === '$.sketches[0].constraints[2].value',
);

assert.equal(validateCadDocument({ documentVersion: 1, units: 'millimeter', sketches: [], features: [] }).documentVersion, 1);
assert.equal(validateCadDocumentV2({ documentVersion: 2, units: 'millimeter', sketches: [], features: [] }).documentVersion, 2);
assert.equal(validateCadDocumentV3({ documentVersion: 3, units: 'millimeter', sketches: [], features: [] }).documentVersion, 3);

console.log('cad-contract-v4: 17 tests passed');
