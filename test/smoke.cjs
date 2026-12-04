const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const JSZip = require('jszip');
const { fixtures } = require('./fixtures.cjs');
const { readPdf, saveDocx } = require('../src/files.cjs');

async function run(window, home, app) {
  const timer = setTimeout(() => {
    console.error('Electron smoke test timed out.');
    app.exit(1);
  }, 90_000);
  try {
    await window.loadURL(home);
    assert.deepEqual(await window.webContents.executeJavaScript(
      "[document.title, document.querySelector('h1').textContent, !!window.converter, typeof require, document.querySelector('#convert').disabled]",
    ), ['Local Document Converter', 'PDF → Word', true, 'undefined', true]);
    console.log('PASS Electron window, preload, and initial controls');

    await testAppFlow(window);
    await require('./image-smoke.cjs').runImageTools(window, home, waitFor);
    await require('./organization-smoke.cjs').runOrganization(window, home, waitFor);
    await require('./text-smoke.cjs').runTextTool(window, home, waitFor);
    await require('./office-smoke.cjs').inspectOfficeTool(window, home, waitFor);
    await window.loadURL(home + 'test');
    assert.equal(await window.webContents.executeJavaScript(
      "fetch('https://example.invalid/').then(() => false, () => true)",
    ), true);
    console.log('PASS remote fetch blocked in the conversion renderer');
    const assets = await window.webContents.executeJavaScript('window.checkLocalAssets()');
    assert.deepEqual(assets, [true, true, true, true]);
    console.log('PASS PDF.js character-map, font, WASM, and ICC asset routes');
    const convert = name => window.webContents.executeJavaScript(
      `window.runConversion(${JSON.stringify(Array.from(fixtures[name]))})`,
    );

    for (const [name, expected, media] of [
      ['text', /Local test text/, false],
      ['image', /Image below/, true],
      ['table', /<w:tbl>[\s\S]*Books[\s\S]*Three[\s\S]*<\/w:tbl>/, false],
      ['scan', null, true],
      ['chart', null, true],
      ['mixed', /First page/, true],
    ]) {
      const result = await convert(name);
      assert.equal(result.error, undefined, name + ': ' + result.error);
      assert.ok(result.status.includes('Rebuilding page 1 of ' + (name === 'mixed' ? 3 : 1) + '…'));
      const archive = await JSZip.loadAsync(result.bytes);
      const xml = await archive.file('word/document.xml').async('string');
      if (expected) assert.match(xml, expected);
      assert.equal(archive.file(/^word\/media\/[^/]+\.png$/).length > 0, media, name);
      if (name === 'scan') assert.match(result.warnings.join(' '), /images without editable text/);
      if (name === 'mixed') {
        assert.match(result.warnings.join(' '), /left blank/);
        assert.ok(result.status.includes('Rebuilding page 3 of 3…'));
      }
      if (name === 'text') await saveFixtureOutput(result.bytes);
      console.log('PASS Electron conversion and DOCX structure for ' + name);
    }
    for (const [name, message] of [
      ['blank', /No pages/], ['unsupported', /No pages/], ['corrupt', /could not be read/],
      ['locked', /password-protected.*unlocked copy/],
    ]) {
      assert.match((await convert(name)).error, message, name);
      console.log('PASS Electron failure reporting for ' + name);
    }
    assert.ok((await convert('text')).bytes, 'conversion after failures');
    console.log('PASS repeated conversion after failures');
    app.exit(0);
  } catch (error) {
    console.error('Electron smoke test failed:', error.message);
    app.exit(1);
  } finally {
    clearTimeout(timer);
  }
}

async function testAppFlow(window) {
  const { dialog, shell } = require('electron');
  const directory = await fs.mkdtemp(path.resolve('.build', 'app-'));
  const input = path.join(directory, 'Fixture 学校.pdf');
  const output = path.join(directory, 'Result José.docx');
  const original = {
    showOpenDialog: dialog.showOpenDialog,
    showSaveDialog: dialog.showSaveDialog,
    showMessageBox: dialog.showMessageBox,
    openPath: shell.openPath,
  };
  let approve = false;
  let opened;
  let prompts = 0;
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [input] });
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: output });
  dialog.showMessageBox = async () => { prompts++; return { response: Number(approve) }; };
  shell.openPath = async location => { opened = location; return ''; };
  const js = code => window.webContents.executeJavaScript(code);
  const click = id => js(`document.getElementById('${id}').click()`);
  try {
    await fs.writeFile(input, fixtures.text);
    await fs.writeFile(output, 'existing');
    await click('browse');
    await waitFor(() => js("!document.getElementById('choose').disabled"));
    assert.match(await js("document.getElementById('input').textContent"), /Fixture 学校.pdf/);
    await click('choose');
    await waitFor(() => js("!document.getElementById('convert').disabled"));
    await click('convert');
    await waitFor(() => js("document.getElementById('status').textContent.includes('existing file was kept')"));
    assert.equal(await fs.readFile(output, 'utf8'), 'existing');
    approve = true;
    await click('convert');
    await waitFor(() => js("!document.getElementById('open').hidden && !document.getElementById('open').disabled"));
    const archive = await JSZip.loadAsync(await fs.readFile(output));
    assert.match(await archive.file('word/document.xml').async('string'), /Local test text/);
    assert.equal(prompts, 2);
    await click('open');
    await waitFor(() => opened === directory);
    await waitFor(() => js("!document.getElementById('clear').disabled"));
    await click('clear');
    await waitFor(() => js("document.getElementById('input').textContent === 'No PDF selected'"));
    assert.deepEqual(await fs.readFile(input), fixtures.text);
    console.log('PASS renderer-to-main conversion, Unicode paths, replacement, open folder, and clear (dialogs and Explorer mocked)');
  } finally {
    dialog.showOpenDialog = original.showOpenDialog;
    dialog.showSaveDialog = original.showSaveDialog;
    dialog.showMessageBox = original.showMessageBox;
    shell.openPath = original.openPath;
    await fs.rm(directory, { force: true, recursive: true });
  }
}

async function waitFor(predicate) {
  const end = Date.now() + 8000;
  while (Date.now() < end) {
    if (await predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error('Timed out waiting for a UI state.');
}

async function saveFixtureOutput(bytes) {
  const directory = await fs.mkdtemp(path.resolve('.build', 'smoke-'));
  try {
    const input = path.join(directory, 'Fixture 学校.pdf');
    const output = path.join(directory, 'Result José.docx');
    await fs.writeFile(input, fixtures.text);
    const { identity } = await readPdf(input);
    await saveDocx(output, Uint8Array.from(bytes), identity, null);
    const docx = await JSZip.loadAsync(await fs.readFile(output));
    assert.match(await docx.file('word/document.xml').async('string'), /Local test text/);
  } finally {
    await fs.rm(directory, { force: true, recursive: true });
  }
}

module.exports = { run };
