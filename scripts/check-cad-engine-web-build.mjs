import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const expected = [
  'frontend/dist/wasm/cad_engine.js',
  'frontend/dist/wasm/cad_engine.d.ts',
  'frontend/dist/wasm/cad_engine_bg.wasm',
  'frontend/dist/tests/browser/wasm-client-acceptance.html',
];

for (const relativePath of expected) {
  const absolutePath = fileURLToPath(new URL(`../${relativePath}`, import.meta.url));
  assert.ok(existsSync(absolutePath), `Expected production artifact is missing: ${relativePath}`);
}

const generatedJavaScript = readFileSync(
  fileURLToPath(new URL('../frontend/dist/wasm/cad_engine.js', import.meta.url)),
  'utf8',
);
assert.match(generatedJavaScript, /cad_engine_bg\.wasm/u);

console.log(`CAD engine web build: ${expected.length} deployable artifacts verified.`);
