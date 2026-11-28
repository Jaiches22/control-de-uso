import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CATEGORIES, domainAndParents, fnv1a64, HashSet64, makeClassifier, type CategoryId } from '../../shared/categories.ts';
import { keysFor } from '../../shared/core.ts';

const out = mkdtempSync(path.join(os.tmpdir(), 'cats-'));
execFileSync(process.execPath, ['../shared/build-categories.mjs', out], {
  env: { ...process.env, CDU_CATEGORY_SOURCE: 'test/fixtures' },
});
const sets: Partial<Record<CategoryId, HashSet64>> = {};
for (const [id, c] of Object.entries(CATEGORIES) as [CategoryId, { file: string }][]) {
  const b = readFileSync(path.join(out, c.file));
  sets[id] = new HashSet64(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
}
const classify = makeClassifier(sets);

test('fnv1a64 coincide con el valor de referencia', () => {
  assert.equal(BigInt.asUintN(64, fnv1a64('a')).toString(16), 'af63dc4c8601ec8c');
});

test('domainAndParents', () => {
  assert.deepEqual(domainAndParents('www.a.b.ejemplo.com'), ['a.b.ejemplo.com', 'b.ejemplo.com', 'ejemplo.com']);
});

test('clasifica dominios y subdominios, sin falsos positivos por parecido', () => {
  assert.equal(classify('es.pornhub.com'), 'cat_adult');
  assert.equal(classify('bet365.es'), 'cat_gambling');
  assert.equal(classify('m.bet365.es'), 'cat_gambling');
  assert.equal(classify('notpornhub.com'), null);
  assert.equal(classify('google.com'), null);
});

test('keysFor esconde el dominio de las webs de una categoría', () => {
  assert.deepEqual(keysFor('https://www.pornhub.com/x', classify), [{ kind: 'special', value: 'cat_adult' }]);
  assert.deepEqual(keysFor('https://instagram.com/', classify), [{ kind: 'domain', value: 'instagram.com' }]);
});
