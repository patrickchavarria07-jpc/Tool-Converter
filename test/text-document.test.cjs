const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const JSZip = require('jszip');
const { PDFDocument, PDFName } = require('pdf-lib');
const { decodeText, validateText, readTxt } = require('../src/text-input.cjs');
const { makeTextDocument, wrapLine, expandTabs } = require('../src/conversion/text-to-document.cjs');

const options = {
  format: 'pdf', paper: 'letter', orientation: 'landscape', margin: 'narrow', size: 14, alignment: 'right', spacing: 1.5,
};

test('TXT handles UTF-8 and BOM-marked UTF-16 without guessing or replacing invalid bytes', () => {
  const sample = 'Café\r\n\rGreek Ω\tCyrillic Ж\n';
  const expected = 'Café\n\nGreek Ω\tCyrillic Ж\n';
  const littleEndian = Buffer.from(sample, 'utf16le');
  const bigEndian = Buffer.from(littleEndian).swap16();
  for (const encoded of [
    Buffer.from(sample, 'utf8'),
    Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(sample)]),
    Buffer.concat([Buffer.from([0xff, 0xfe]), littleEndian]),
    Buffer.concat([Buffer.from([0xfe, 0xff]), bigEndian]),
  ]) assert.equal(decodeText(encoded), expected);
  assert.throws(() => decodeText(Buffer.from([0xff, 0xe9])), /encoding is invalid or unsupported/);
  assert.throws(() => decodeText(Buffer.from([0xff, 0xfe, 0x10])), /encoding is invalid or unsupported/);
  assert.throws(() => decodeText(Buffer.from([0xff, 0xfe, 0x00, 0x00, 0x41])), /UTF-32/);
  assert.throws(() => decodeText(Buffer.from([65, 0, 0, 66])), /binary or unsupported control/);
  assert.throws(() => validateText('   \r\n\t'), /Enter or load some text/);
  assert.throws(() => validateText('A'.repeat(100001)), /100,000/);
  assert.throws(() => validateText('A\n'.repeat(4000)), /4,000 lines/);
});

test('TXT reading preserves Unicode filenames and keeps the input unchanged', async t => {
  const root = path.resolve('.build');
  await fs.mkdir(root, { recursive: true });
  const directory = await fs.mkdtemp(path.join(root, 'txt-files-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const input = path.join(directory, 'Résumé Ω.txt');
  const encoded = Buffer.from('\ufeff  Ligne\r\nsecond line');
  await fs.writeFile(input, encoded);
  const selected = await readTxt(input);
  assert.equal(selected.name, 'Résumé Ω.txt');
  assert.equal(selected.text, '  Ligne\nsecond line');
  assert.deepEqual(await fs.readFile(input), encoded);
  const large = path.join(directory, 'Large.txt');
  await fs.writeFile(large, '');
  await fs.truncate(large, 400001);
  await assert.rejects(readTxt(large), /400 KB/);
});

test('wrapping and tab expansion preserve whitespace, graphemes, and long tokens', () => {
  assert.deepEqual(expandTabs('\tIndented\n\nA\tB\tC'), ['    Indented', '', 'A   B   C']);
  const left = '   café long words  ';
  assert.equal(wrapLine(left, 8, value => value.length).join(''), left);
  const long = 'X'.repeat(10000);
  const wrapped = wrapLine(long, 75, value => value.length);
  assert.equal(wrapped.join(''), long);
  assert.ok(wrapped.every(line => line.length <= 75));
  assert.deepEqual(wrapLine('e\u0301e\u0301', 2, value => value.length), ['e\u0301', 'e\u0301']);
});

test('DOCX contains editable text, explicit layout, blank paragraphs, and character-level wrapping', async () => {
  const token = 'Z'.repeat(1500);
  const lines = '\tCafé Ω Ж\r\n\r\n  <plain> & literal\r\n' + token;
  const bytes = await makeTextDocument(lines, { ...options, format: 'docx' });
  const zip = await JSZip.loadAsync(bytes);
  const document = await zip.file('word/document.xml').async('string');
  const styles = await zip.file('word/styles.xml').async('string');
  assert.match(document, /<w:t xml:space="preserve"> {4}Café Ω Ж<\/w:t>/);
  assert.match(document, / {2}&lt;plain&gt; &amp; literal/);
  assert.match(document, new RegExp(token));
  assert.equal((document.match(/<w:p>/g) || []).length, 4);
  assert.match(document, /w:w="15840" w:h="12240" w:orient="landscape"/);
  assert.match(document, /w:top="720".*w:right="720".*w:bottom="720".*w:left="720"/);
  assert.match(document, /w:line="360".*w:lineRule="auto"/);
  assert.match(document, /w:jc w:val="right"/);
  assert.match(document, /w:wordWrap w:val="0"/);
  assert.match(document + styles, /Noto Sans/);
  assert.equal(zip.file(/^word\/(header|footer)/).length, 0);
  assert.equal(zip.file(/^word\/media\//).length, 0);
});

test('PDF embeds the licensed font, applies paper settings, and paginates long text', async () => {
  const text = 'Café Ω Ж\n\n' + 'X'.repeat(9000) + '\n' + ('Line with searchable words.\n').repeat(130);
  const bytes = await makeTextDocument(text, options);
  const pdf = await PDFDocument.load(bytes);
  assert.ok(pdf.getPageCount() > 3);
  assert.deepEqual(pdf.getPage(0).getSize(), { width: 792, height: 612 });
  const fontDictionary = pdf.getPage(0).node.Resources().lookup(PDFName.of('Font'));
  const type0 = pdf.context.lookup(fontDictionary.entries()[0][1]);
  assert.ok(type0.has(PDFName.of('ToUnicode')));
  const cidFont = pdf.context.lookup(type0.lookup(PDFName.of('DescendantFonts')).get(0));
  const descriptor = cidFont.lookup(PDFName.of('FontDescriptor'));
  assert.ok(descriptor.has(PDFName.of('FontFile2')));
  const a4 = await PDFDocument.load(await makeTextDocument('A4', { ...options, paper: 'a4', orientation: 'portrait' }));
  assert.deepEqual(a4.getPage(0).getSize(), { width: 595.2756, height: 841.8898 });
  for (const format of ['pdf', 'docx']) {
    await assert.rejects(makeTextDocument(' ', { ...options, format }), /Enter or load/);
    await assert.rejects(makeTextDocument('Unsupported 😀 中', { ...options, format }), /U\+1F600, U\+4E2D/);
  }
});
