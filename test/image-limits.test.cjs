const assert = require('node:assert/strict');
const { test } = require('node:test');
const { pageRange, canvasSize } = require('../src/conversion/page-range.mjs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { readImage, checkPageOutput } = require('../src/image-files.cjs');
const { inspectImage } = require('../src/conversion/image-info.mjs');

test('validates PDF page ranges, orders pages, and removes overlaps', () => {
  assert.deepEqual(pageRange(null, 4), [1, 2, 3, 4]);
  assert.deepEqual(pageRange('5, 1-3, 2', 6), [1, 2, 3, 5]);
  for (const value of ['', '1,,3', 'two', '1.5', '0', '3-1', '1-8', '9007199254740992']) {
    assert.throws(() => pageRange(value, 6), /page range|page numbers/);
  }
  assert.throws(() => pageRange('1-501', 550), /500/);
  assert.throws(() => pageRange(null, 501), /500/);
});

test('rejects oversized page canvases before allocating pixel data', () => {
  assert.deepEqual(canvasSize({ width: 250.3, height: 500 }), { width: 251, height: 500 });
  for (const size of [{ width: 7000, height: 5000 }, { width: 1, height: 16001 }, { width: Infinity, height: 2 }]) {
    assert.throws(() => canvasSize(size), /too large/);
  }
});

test('rejects invalid and oversized image headers', () => {
  assert.throws(() => inspectImage(Buffer.alloc(40), 'png'), /not a valid PNG/);
  assert.throws(() => inspectImage(Buffer.alloc(2), 'jpeg'), /incomplete/);
  const png = Buffer.from('89504e470d0a1a0a0000000d4948445200002000000020000806000000000000000000000049444154000000000000000049454e4400000000', 'hex');
  assert.throws(() => inspectImage(png, 'png'), /30 megapixels/);
});


test('limits encoded image sizes before reading the file and verifies output signatures', async t => {
  const root = path.resolve('.build');
  await fs.mkdir(root, { recursive: true });
  const dir = await fs.mkdtemp(path.join(root, 'image-limit-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const large = path.join(dir, 'Large José.png');
  await fs.writeFile(large, 'sample');
  await fs.truncate(large, 20_000_001);
  await assert.rejects(readImage(large), /20 MB/);
  await assert.rejects(readImage(path.join(dir, 'file.webp')), /JPG, JPEG, or PNG/);
  assert.throws(() => checkPageOutput(new Uint8Array(50), 'jpg'), /selected image format/);
});