import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repositoryRoot = fileURLToPath(new URL('..', import.meta.url));
process.chdir(repositoryRoot);

function run(command, args) {
  const result = spawnSync(command, args, { cwd: repositoryRoot, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run('cargo', [
  'build',
  '--locked',
  '--release',
  '--target',
  'wasm32-unknown-unknown',
  '-p',
  'cad-engine',
]);
run('wasm-bindgen', [
  'target/wasm32-unknown-unknown/release/cad_engine.wasm',
  '--out-dir',
  'frontend/public/wasm',
  '--out-name',
  'cad_engine',
  '--target',
  'web',
  '--typescript',
]);

console.log('Generated CAD engine web bindings in ignored frontend/public/wasm.');
