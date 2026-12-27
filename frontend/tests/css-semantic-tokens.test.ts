import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../src/App.css', import.meta.url), 'utf8');
const root = /:root\s*\{([^}]*)\}/u.exec(css)?.[1];
assert.ok(root, 'The root semantic token declaration block is missing.');

const tokens = [...root.matchAll(/(--cad-[a-z-]+):\s*(#[a-f0-9]{6});/giu)];
const declarations = new Map(tokens.map((match) => [match[1], match[2].toLowerCase()]));
assert.equal(declarations.size, tokens.length, 'Token names must not be duplicated.');
assert.ok(declarations.size >= 10, 'Recurring dark-palette semantics must be centralized.');

const usages = [...css.matchAll(/var\((--cad-[a-z-]+)\)/gu)];
assert.ok(usages.length >= 40, 'The stylesheet must actually use semantic tokens.');
for (const usage of usages) {
  assert.ok(declarations.has(usage[1]), 'Undeclared theme token: ' + usage[1]);
}
for (const token of declarations.keys()) {
  assert.ok(
    usages.some((usage) => usage[1] === token),
    'Unused theme token: ' + token,
  );
}

const literalColors = css.match(/#[a-f0-9]{3,8}\b/giu) ?? [];
const repeats = new Map<string, number>();
for (const literal of literalColors) {
  const color = literal.toLowerCase();
  repeats.set(color, (repeats.get(color) ?? 0) + 1);
}
assert.deepEqual(
  [...repeats].filter(([, count]) => count > 1),
  [],
  'Repeated literal colors should be aliases, not copied declarations.',
);

assert.match(css, /\.app-header\s+\.eyebrow\s*\{\s*margin-bottom:\s*0\.14rem;/u);
assert.doesNotMatch(css, /margin-bottom:\s*0\.14rem\s*!important/u);

const importantRules = css.split('\n').filter((line) => line.includes('!important'));
assert.equal(importantRules.length, 9, 'Only the visual-hidden accessibility utility needs the retained overrides.');

console.log(
  'css-semantic-tokens: ' + declarations.size + ' aliases, ' + usages.length +
  ' uses, no repeated literal colors, no avoidable eyebrow override',
);
