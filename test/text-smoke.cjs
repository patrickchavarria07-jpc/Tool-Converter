const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const JSZip = require('jszip');

async function runTextTool(window, home, waitFor) {
  const { dialog, shell } = require('electron');
  const directory = await fs.mkdtemp(path.resolve('.build', 'text-tool-'));
  const input = path.join(directory, 'Note José 学校.txt');
  const alias = path.join(directory, 'Input alias.docx');
  const word = path.join(directory, 'Edited Résumé.docx');
  const pdf = path.join(directory, 'PDF 学校.pdf');
  const late = path.join(directory, 'Late collision.pdf');
  const previous = {
    open: dialog.showOpenDialog, save: dialog.showSaveDialog,
    confirm: dialog.showMessageBox, close: dialog.showMessageBoxSync, folder: shell.openPath, link: fs.link,
  };
  let savePath;
  let response = 0;
  let closePrompts = 0;
  let savePrompts = 0;
  let opened;
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [input] });
  dialog.showSaveDialog = async () => { savePrompts++; return { canceled: false, filePath: savePath }; };
  dialog.showMessageBox = async () => ({ response });
  dialog.showMessageBoxSync = () => { closePrompts++; return 0; };
  shell.openPath = async folder => { opened = folder; return ''; };
  const js = code => window.webContents.executeJavaScript(code);
  const click = selector => js('document.querySelector(' + JSON.stringify(selector) + ').click()');
  const set = (id, value) => js('(() => { const element = document.getElementById(' + JSON.stringify(id) +
    '); element.value = ' + JSON.stringify(value) + "; element.dispatchEvent(new Event('input')); })()");
  const status = part => waitFor(() => js("document.getElementById('text-status').textContent.includes(" + JSON.stringify(part) + ')'));
  const enabled = id => waitFor(() => js("!document.getElementById('" + id + "').disabled"));
  const visible = id => js("!document.getElementById('" + id + "').hidden");

  try {
    const raw = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('\tCafé\r\n\r\nΩ and Ж', 'utf16le').swap16()]);
    await fs.writeFile(input, raw);
    await fs.link(input, alias);
    await window.loadURL(home);
    await click('[data-tool=text]');
    assert.equal(await visible('tool-text'), true);
    await click('#text-export');
    await status('Enter or load some text');
    await set('text-editor', 'A draft');
    await click('[data-tool=word]');
    await enabled('text-editor');
    assert.equal(await visible('tool-text'), true);
    window.close();
    assert.equal(window.isDestroyed(), false);
    assert.equal(closePrompts, 1);
    await click('#text-clear');
    await enabled('text-editor');
    assert.equal(await js("document.getElementById('text-editor').value"), 'A draft');
    response = 1;
    await click('#text-clear');
    await enabled('text-editor');
    assert.equal(await js("document.getElementById('text-editor').value"), '');
    await set('text-editor', 'Discard on switch');
    await click('[data-tool=word]');
    await waitFor(() => visible('tool-word'));
    await click('[data-tool=text]');
    assert.equal(await js("document.getElementById('text-editor').value"), '');

    await click('#text-browse');
    await status('TXT loaded');
    assert.equal(await js("document.getElementById('text-editor').value"), '\tCafé\n\nΩ and Ж');
    assert.match(await js("document.getElementById('text-file').textContent"), /Note José 学校.txt/);
    await set('text-editor', 'Café Ω Ж\n\n\tEdited <plain> & text.');
    savePath = alias;
    await click('#text-export');
    await status('destination is unsafe');
    await enabled('text-export');

    savePath = word;
    await fs.writeFile(word, 'original');
    response = 0;
    await click('#text-export');
    await status('existing file was kept');
    assert.equal(await fs.readFile(word, 'utf8'), 'original');
    await enabled('text-export');
    response = 1;
    await click('#text-export');
    await status('Word document saved.');
    const zip = await JSZip.loadAsync(await fs.readFile(word));
    const xml = await zip.file('word/document.xml').async('string');
    assert.match(xml, /Café Ω Ж/);
    assert.match(xml, / {4}Edited &lt;plain&gt; &amp; text/);
    await enabled('text-open');
    await click('#text-open');
    await waitFor(() => opened === directory);
    await enabled('text-export');

    await set('text-editor', 'Invalid 😀');
    const promptsBefore = savePrompts;
    await click('#text-export');
    await status('U+1F600');
    assert.equal(savePrompts, promptsBefore);
    await enabled('text-export');

    await set('text-format', 'pdf');
    await set('text-paper', 'letter');
    await set('text-orientation', 'landscape');
    await set('text-margin', 'narrow');
    await set('text-alignment', 'left');
    await set('text-spacing', '1.5');
    const longWord = 'X'.repeat(460);
    const paragraph = ('This is a long line of text with many words that must wrap at the page margins. ').repeat(9);
    await set('text-editor', 'Cafe\u0301 Ω Ж\n\n    Indent\n' + longWord + '\n' + paragraph + '\n' + 'Next page line.\n'.repeat(55));
    savePath = pdf;
    await click('#text-export');
    await status('PDF saved.');
    await enabled('text-export');

    fs.link = async (temporary, destination) => {
      if (destination === late) await fs.writeFile(late, 'late arrival', { flag: 'wx' });
      return previous.link(temporary, destination);
    };
    savePath = late;
    await click('#text-export');
    await status('output file appeared');
    await enabled('text-export');
    assert.equal(await fs.readFile(late, 'utf8'), 'late arrival');
    assert.equal((await fs.readdir(directory)).some(name => name.endsWith('.tmp')), false);
    assert.deepEqual(await fs.readFile(input), raw);

    await window.loadURL(home + 'test');
    const bytes = Array.from(await fs.readFile(pdf));
    const pages = await js('window.readOrganizationPdf(' + JSON.stringify(bytes) + ', true)');
    assert.ok(pages.length > 1);
    assert.deepEqual(pages[0].view, [0, 0, 792, 612]);
    const items = pages.flatMap(page => page.items);
    const extracted = items.map(item => item.text).join('\n');
    assert.match(extracted, /Café Ω Ж/);
    assert.match(extracted.replace(/\s/g, ''), new RegExp(longWord));
    assert.match(extracted, /Next page line/);
    const first = items.find(item => item.text.includes('Café'));
    const indent = items.find(item => item.text.includes('Indent'));
    assert.ok(indent.x > first.x, 'indentation moves the line right');
    assert.ok(first.y - indent.y > 35, 'a blank line and 1.5 spacing affect vertical placement');
    for (const item of items) {
      assert.ok(item.x >= 35.5 && item.x + item.width <= 756.5, 'text stays inside margins');
    }
    console.log('PASS Electron text editor, discard guards, Unicode TXT, editable DOCX, extractable PDF, wrapping, margins, and safe output');
  } catch (error) {
    const feedback = await js("document.getElementById('text-status')?.textContent").catch(() => '');
    throw new Error(error.message + (feedback ? ' | ' + feedback : ''), { cause: error });
  } finally {
    fs.link = previous.link;
    dialog.showOpenDialog = previous.open;
    dialog.showSaveDialog = previous.save;
    dialog.showMessageBox = previous.confirm;
    dialog.showMessageBoxSync = previous.close;
    shell.openPath = previous.folder;
    await fs.rm(directory, { recursive: true, force: true });
  }
}

module.exports = { runTextTool };
