const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const path = require('node:path');
const { PDFDocument, PDFName } = require('pdf-lib');
const { readPdf } = require('../src/files.cjs');
const { pageRange } = require('../src/conversion/page-range.mjs');
const { useOrganizationWorker } = require('../src/pdf-organization-service.cjs');
const { protectedPdfOutput, saveOrganizedPdf } = require('../src/pdf-organization.cjs');
const { organizationFixtures } = require('./organization-fixtures.cjs');
const { fixtures } = require('./fixtures.cjs');

test('organization selections normalize whitespace, duplicates and order without changing existing range behavior', () => {
  assert.deepEqual(pageRange(' 5, 1 - 3, 2, 8 - 10 ', 10), [1, 2, 3, 5, 8, 9, 10]);
  for (const range of ['0', '-1', '1--3', '3-2', '1-11', 'a', '1,,2', '']) {
    assert.throws(() => pageRange(range, 10), /page range|page numbers/);
  }
});

test('PDF inspection reports detected features and rejects corruption, encryption and certification restrictions', async () => {
  const { 'organize-alpha.pdf': alpha } = await organizationFixtures();
  const pdf = await PDFDocument.load(alpha);
  pdf.getForm().createTextField('synthetic').addToPage(pdf.getPage(0), { x: 25, y: 25, width: 80, height: 30 });
  const inspect = async bytes => {
    const copy = Uint8Array.from(bytes);
    return useOrganizationWorker({ kind: 'inspect', bytes: copy }, null, [copy.buffer]);
  };
  assert.deepEqual(await inspect(await pdf.save()), { pages: 2, warnings: ['forms', 'links or annotations'] });
  await assert.rejects(inspect(fixtures.corrupt), /corrupt or unsupported/);
  await assert.rejects(inspect(fixtures.locked), /unlocked, authorized/);
  pdf.catalog.set(PDFName.of('Perms'), pdf.context.obj({ DocMDP: {} }));
  await assert.rejects(inspect(await pdf.save()), /certification restrictions/);
});

test('merge, extract, split and relative rotation preserve raw content streams and mixed page sizes', async () => {
  const generated = await organizationFixtures();
  const sources = Object.entries(generated).map(([name, bytes], index) => ({ id: name, name, bytes, pages: index === 0 ? 2 : 1 }));
  const [alpha, beta] = sources;
  const [first, second] = await structure(alpha.bytes);
  const [third] = await structure(beta.bytes);

  async function run(mode, input, pages, angle) {
    const output = [];
    await useOrganizationWorker({ kind: 'run', params: {
      mode, pages, angle, sources: input.map(({ id, name, pages }) => ({ id, name, pages })),
    } }, {
      read: id => Uint8Array.from(input.find(source => source.id === id).bytes),
      save: (number, bytes) => { output.push({ number, bytes }); },
      progress: () => {},
    });
    return output;
  }

  const [merged] = await run('merge', [beta, alpha], []);
  assert.deepEqual(await structure(merged.bytes), [third, first, second]);
  const [extracted] = await run('extract', [{ ...alpha, bytes: merged.bytes, pages: 3 }], pageRange('3,1,3', 3));
  assert.deepEqual(await structure(extracted.bytes), [third, second]);
  const split = await run('split', [alpha], [1, 2]);
  assert.deepEqual(split.map(item => item.number), [1, 2]);
  assert.deepEqual(await structure(split[0].bytes), [first]);
  assert.deepEqual(await structure(split[1].bytes), [second]);
  const [rotated] = await run('rotate', [alpha], [1], -90);
  assert.deepEqual(await structure(rotated.bytes), [{ ...first, angle: 0 }, second]);
  const [halfTurn] = await run('rotate', [alpha], [1, 2], 180);
  assert.deepEqual(await structure(halfTurn.bytes), [{ ...first, angle: 270 }, { ...second, angle: 180 }]);
});

test('PDF writes protect input paths and aliases, preserve collisions, and allow confirmed replacement', async t => {
  const root = path.resolve('.build');
  await fs.mkdir(root, { recursive: true });
  const directory = await fs.mkdtemp(path.join(root, 'organize-io-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const input = path.join(directory, 'Input José.pdf');
  const alias = path.join(directory, 'Alias.pdf');
  const output = path.join(directory, 'Output.pdf');
  await fs.writeFile(input, fixtures.text);
  const { identity } = await readPdf(input);
  const sources = [{ input, identity, real: await fs.realpath(input) }];
  await fs.link(input, alias);
  await assert.rejects(saveOrganizedPdf(input, fixtures.table, sources, null), /input PDF/);
  await assert.rejects(saveOrganizedPdf(alias, fixtures.table, sources, null), /unsafe/);
  await fs.writeFile(output, 'existing output');
  await assert.rejects(saveOrganizedPdf(output, fixtures.table, sources, null), /appeared/);
  assert.equal(await fs.readFile(output, 'utf8'), 'existing output');
  const approved = await protectedPdfOutput(output, sources);
  await saveOrganizedPdf(output, fixtures.table, sources, approved);
  assert.deepEqual(await fs.readFile(output), fixtures.table);
  assert.deepEqual(await fs.readFile(input), fixtures.text);
});

async function structure(bytes) {
  const pdf = await PDFDocument.load(bytes);
  return pdf.getPages().map(page => ({
    size: page.getSize(),
    angle: page.getRotation().angle,
    contents: page.node.Contents().asArray().map(ref => Buffer.from(pdf.context.lookup(ref).getContents())),
    images: page.node.Resources().has(PDFName.of('XObject')),
  }));
}
