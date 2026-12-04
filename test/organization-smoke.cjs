const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { PDFDocument } = require('pdf-lib');
const { organizationFixtures } = require('./organization-fixtures.cjs');
const { fixtures } = require('./fixtures.cjs');

async function runOrganization(window, home, waitFor) {
  const { dialog, shell } = require('electron');
  const directory = await fs.mkdtemp(path.resolve('.build', 'organization-'));
  const alpha = path.join(directory, 'Alpha José.pdf');
  const beta = path.join(directory, 'Beta 学校.pdf');
  const merged = path.join(directory, 'Combined 学校.pdf');
  const extracted = path.join(directory, 'Extracted.pdf');
  const rotated = path.join(directory, 'Rotate result.pdf');
  const broken = path.join(directory, 'Corrupt.pdf');
  const restricted = path.join(directory, 'Locked.pdf');
  const original = {
    open: dialog.showOpenDialog,
    save: dialog.showSaveDialog,
    message: dialog.showMessageBox,
    shell: shell.openPath,
    link: fs.link,
  };
  let choices;
  let savePath;
  let replace = false;
  let opened;
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: choices });
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: savePath });
  dialog.showMessageBox = async () => ({ response: Number(replace) });
  shell.openPath = async folder => { opened = folder; return ''; };

  const js = code => window.webContents.executeJavaScript(code);
  const click = selector => js(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const enable = id => waitFor(() => js(`!document.getElementById('${id}').disabled`));
  const status = (tool, text) => waitFor(() => js(`document.getElementById('${tool}-status').textContent.includes(${JSON.stringify(text)})`));
  const select = (id, value) => js(`(() => {
    const element = document.getElementById('${id}');
    element.value = ${JSON.stringify(value)};
    element.dispatchEvent(new Event('change'));
    element.dispatchEvent(new Event('input'));
  })()`);
  const browse = async (tool, paths) => {
    choices = paths;
    await click('#' + tool + '-browse');
    await enable(tool + '-browse');
  };
  const splitFolders = async () => (await fs.readdir(directory)).filter(name => name.includes('-pages-'));

  try {
    const data = await organizationFixtures();
    await fs.writeFile(alpha, data['organize-alpha.pdf']);
    await fs.writeFile(beta, data['organize-beta.pdf']);
    await fs.writeFile(broken, fixtures.corrupt);
    await fs.writeFile(restricted, fixtures.locked);
    await window.loadURL(home);
    await click('[data-tool=merge]');
    await browse('merge', [alpha]);
    assert.equal(await js("document.getElementById('merge-run').disabled"), true);
    await browse('merge', [beta, broken, restricted]);
    await status('merge', 'Locked.pdf');
    const errors = await js("document.getElementById('merge-status').textContent");
    assert.match(errors, /Corrupt\.pdf.*corrupt or unsupported/);
    assert.match(errors, /Locked\.pdf.*unlocked, authorized/);
    await click('#merge-files li:nth-child(2) button:first-child');
    await enable('merge-run');
    assert.match(await js("document.getElementById('merge-files').textContent"), /^1\. Beta 学校\.pdf/);
    savePath = alpha;
    await click('#merge-run');
    await status('merge', 'destination is an input PDF');
    await enable('merge-run');

    savePath = merged;
    await fs.writeFile(merged, 'collision');
    await click('#merge-run');
    await status('merge', 'existing file was kept');
    assert.equal(await fs.readFile(merged, 'utf8'), 'collision');
    await enable('merge-run');
    replace = true;
    await click('#merge-run');
    await status('merge', 'PDF saved.');
    await enable('merge-run');

    await click('[data-tool=extract]');
    await browse('extract', [merged]);
    await select('extract-range', '3-1');
    assert.equal(await js("document.getElementById('extract-run').disabled"), true);
    await select('extract-range', ' 3, 1 , 3 ');
    assert.match(await js("document.getElementById('extract-selection-summary').textContent"), /1, 3 \(2 total\)/);
    savePath = extracted;
    await click('#extract-run');
    await status('extract', 'PDF saved.');
    await enable('extract-run');

    await select('extract-mode', 'split');
    choices = [directory];
    await click('#extract-run');
    await status('extract', 'Saved 3 individual');
    await enable('extract-run');
    const [full] = await splitFolders();
    const files = await fs.readdir(path.join(directory, full));
    assert.deepEqual(files, ['Combined 学校-page-001.pdf', 'Combined 学校-page-002.pdf', 'Combined 学校-page-003.pdf']);
    for (const name of files) {
      const pdf = await PDFDocument.load(await fs.readFile(path.join(directory, full, name)));
      assert.equal(pdf.getPageCount(), 1);
    }
    await click('#extract-open');
    await waitFor(() => opened === path.join(directory, full));
    await enable('extract-run');

    fs.link = async (source, destination) => {
      await original.link(source, destination);
      if (path.basename(destination).endsWith('-page-001.pdf')) {
        const collision = destination.replace(/001\.pdf$/, '002.pdf');
        await fs.writeFile(collision, 'late collision', { flag: 'wx' });
      }
    };
    await click('#extract-run');
    await status('extract', '1 page PDF(s) were already saved');
    await enable('extract-run');
    fs.link = original.link;
    const partial = (await splitFolders()).find(name => name !== full);
    assert.equal(await fs.readFile(path.join(directory, partial, 'Combined 学校-page-002.pdf'), 'utf8'), 'late collision');
    assert.equal((await fs.readdir(path.join(directory, partial))).some(name => name.endsWith('.tmp')), false);

    await click('[data-tool=rotate]');
    await browse('rotate', [alpha]);
    await select('rotate-scope', 'range');
    await select('rotate-range', '1');
    await click('#rotate-preview');
    await status('rotate', 'Showing 1 affected page');
    assert.ok(await js("document.querySelector('#rotate-previews img').src.startsWith('data:image/png')"));
    await enable('rotate-run');
    savePath = rotated;
    await click('#rotate-run');
    await status('rotate', 'PDF saved.');
    const changed = await PDFDocument.load(await fs.readFile(rotated));
    assert.deepEqual(changed.getPages().map(page => page.getRotation().angle), [180, 0]);
    assert.deepEqual(await fs.readFile(alpha), Buffer.from(data['organize-alpha.pdf']));
    assert.deepEqual(await fs.readFile(beta), Buffer.from(data['organize-beta.pdf']));

    await window.loadURL(home + 'test');
    const text = async file => js(`window.readOrganizationPdf(${JSON.stringify(Array.from(await fs.readFile(file)))})`);
    assert.deepEqual(await text(merged), ['Beta one', 'Alpha one', 'Alpha two']);
    assert.deepEqual(await text(extracted), ['Beta one', 'Alpha two']);
    assert.deepEqual(await text(rotated), ['Alpha one', 'Alpha two']);
    for (const [index, value] of ['Beta one', 'Alpha one', 'Alpha two'].entries()) {
      assert.deepEqual(await text(path.join(directory, full, files[index])), [value]);
    }
    console.log('PASS Electron PDF organization, relative preview, extractable text, Unicode paths, and partial exports');
  } catch (error) {
    const statuses = await js("Array.from(document.querySelectorAll('[id$=-status]'), node => node.textContent)").catch(() => []);
    throw new Error(error.message + ' | ' + statuses.join(' | '), { cause: error });
  } finally {
    fs.link = original.link;
    dialog.showOpenDialog = original.open;
    dialog.showSaveDialog = original.save;
    dialog.showMessageBox = original.message;
    shell.openPath = original.shell;
    await fs.rm(directory, { recursive: true, force: true });
  }
}

module.exports = { runOrganization };
