const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const zip = require('jszip');
const { fixtures } = require('./fixtures.cjs');
const { readPdf, outputState, saveDocx, INPUT_LIMIT } = require('../src/files.cjs');

async function directory(t) {
  const root = path.resolve('.build');
  await fs.mkdir(root, { recursive: true });
  const dir = await fs.mkdtemp(path.join(root, 'files-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test('validates extension, size, and header, and accepts Unicode paths', async t => {
  const dir = await directory(t);
  const good = path.join(dir, 'José 学校.PDF');
  await fs.writeFile(good, fixtures.text);
  assert.deepEqual(Buffer.from((await readPdf(good)).bytes), fixtures.text);
  for (const [name, data, pattern] of [
    ['text.txt', fixtures.text, /\.pdf/],
    ['empty.pdf', '', /empty/],
    ['fake.pdf', 'plain text', /header/],
  ]) {
    const file = path.join(dir, name);
    await fs.writeFile(file, data);
    await assert.rejects(readPdf(file), pattern);
  }
  const large = path.join(dir, 'large.pdf');
  await fs.writeFile(large, fixtures.text);
  await fs.truncate(large, INPUT_LIMIT + 1);
  await assert.rejects(readPdf(large), /25 MB/);
});

test('publishes a complete DOCX, protects the input, and handles collisions', async t => {
  const dir = await directory(t);
  const input = path.join(dir, 'original.pdf');
  const destination = path.join(dir, 'Résumé 文書.docx');
  const alias = path.join(dir, 'alias.docx');
  await fs.writeFile(input, fixtures.text);
  const { identity } = await readPdf(input);
  const archive = new zip();
  archive.file('word/document.xml', '<document/>');
  const bytes = await archive.generateAsync({ type: 'uint8array' });
  await fs.link(input, alias);
  await assert.rejects(saveDocx(alias, bytes, identity, null), /unsafe/);
  await assert.rejects(saveDocx(destination, new Uint8Array(), identity, null), /invalid/);
  await fs.writeFile(destination, 'existing');
  await assert.rejects(saveDocx(destination, bytes, identity, null), /appeared/);
  assert.equal(await fs.readFile(destination, 'utf8'), 'existing');
  const stale = await outputState(destination, identity);
  await fs.writeFile(destination, 'changed externally');
  await assert.rejects(saveDocx(destination, bytes, identity, stale), /changed/);
  assert.equal(await fs.readFile(destination, 'utf8'), 'changed externally');
  await saveDocx(destination, bytes, identity, await outputState(destination, identity));
  assert.deepEqual(await fs.readFile(destination), Buffer.from(bytes));
  const other = path.join(dir, 'new.docx');
  await saveDocx(other, bytes, identity, null);
  assert.deepEqual(await fs.readFile(other), Buffer.from(bytes));
  assert.deepEqual(await fs.readFile(input), fixtures.text);
  assert.equal((await fs.readdir(dir)).filter(name => name.endsWith('.tmp')).length, 0);
});
