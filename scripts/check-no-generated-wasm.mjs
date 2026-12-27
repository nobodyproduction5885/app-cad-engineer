import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repositoryRoot = fileURLToPath(new URL('..', import.meta.url));
const tracked = execFileSync(
  'git',
  ['ls-files', 'frontend/src/wasm', 'frontend/public/wasm'],
  {
  cwd: repositoryRoot,
  encoding: 'utf8',
  },
)
  .split(/\r?\n/u)
  .filter(Boolean);
const allowed = new Set([
  'frontend/src/wasm/.gitignore',
  'frontend/src/wasm/README.md',
]);
const generated = tracked.filter((path) => !allowed.has(path.replaceAll('\\', '/')));
assert.deepEqual(generated, [], `Generated WASM files are tracked: ${generated.join(', ')}`);
console.log('Generated WASM tracking check: public bindings are untracked; only source policy files are tracked.');
