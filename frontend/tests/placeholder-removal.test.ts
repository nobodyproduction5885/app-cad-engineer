import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

const sourceRoot = resolve(process.cwd(), 'src');

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = resolve(directory, entry);
    return statSync(path).isDirectory()
      ? sourceFiles(path)
      : /\.(?:ts|tsx)$/u.test(path)
        ? [path]
        : [];
  });
}

const productionSource = sourceFiles(sourceRoot)
  .map((path) => readFileSync(path, 'utf8'))
  .join('\n');

let passed = 0;
function test(name: string, callback: () => void): void {
  callback();
  passed += 1;
  console.log('ok ' + passed + ' - ' + name);
}

test('production source contains no placeholder solid geometry model', () => {
  for (const prohibited of [
    'PreviewGeometry',
    'box-preview',
    'ui-placeholder',
    'previewOnly',
    'Extrude Preview',
  ]) {
    assert.ok(!productionSource.includes(prohibited), 'Unexpected production marker: ' + prohibited);
  }
});

test('successful evaluation is sourced from the generated-WASM client boundary', () => {
  const app = readFileSync(resolve(sourceRoot, 'App.tsx'), 'utf8');
  const workspace = readFileSync(resolve(sourceRoot, 'workspace/engine-workspace.ts'), 'utf8');
  assert.match(app, /new WasmEngineClient\(\)/u);
  assert.match(workspace, /this\.engine\.evaluateDocumentV5/u);
});

test('solid rendering consumes only ready versioned document body results', () => {
  const viewport = readFileSync(resolve(sourceRoot, 'components/SolidViewport.tsx'), 'utf8');
  assert.match(viewport, /evaluation\.status !== 'ready'/u);
  assert.match(viewport, /renderer\.setScene\(bodies\.map/u);
  assert.match(viewport, /renderer\.clearMesh\(\)/u);
});

test('production solid path uses the focused WebGL2 renderer', () => {
  const viewport = readFileSync(resolve(sourceRoot, 'components/SolidViewport.tsx'), 'utf8');
  assert.match(viewport, /new WebGlMeshRenderer\(canvas\)/u);
});

test('extrude dialog traps focus and restores the invoking control', () => {
  const dialog = readFileSync(resolve(sourceRoot, 'components/FeatureDialog.tsx'), 'utf8');
  assert.match(dialog, /event\.key !== 'Tab'/u);
  assert.match(dialog, /focusable\.indexOf\(active\)/u);
  assert.match(dialog, /returnFocus\.focus\(\{ preventScroll: true \}\)/u);
});

console.log('placeholder-removal: ' + passed + ' tests passed');
