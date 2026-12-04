const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { PDFDocument, degrees, rgb } = require('pdf-lib');
const { inspectImage } = require('../src/conversion/image-info.mjs');

async function runImageTools(window, home, waitFor) {
  const { dialog, shell } = require('electron');
  const directory = await fs.mkdtemp(path.resolve('.build', 'image-tools-'));
  const js = code => window.webContents.executeJavaScript(code);
  const click = selector => js(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const value = (id, next) => js(`(() => {
    const element = document.getElementById(${JSON.stringify(id)});
    element.value = ${JSON.stringify(next)};
    element.dispatchEvent(new Event('change'));
  })()`);
  const waitStatus = (id, part) => waitFor(() => js(
    `document.getElementById('${id}').textContent.includes(${JSON.stringify(part)})`,
  ));
  const enabled = id => waitFor(() => js(`!document.getElementById('${id}').disabled`));


  const originalOpen = dialog.showOpenDialog;
  const originalSave = dialog.showSaveDialog;
  const originalShell = shell.openPath;
  let choices;
  let savePath;
  let opened;
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: choices });
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: savePath });
  shell.openPath = async folder => { opened = folder; return ''; };
  try {
    await window.loadURL(home + 'test');
    const fixture = await js('window.makeImageFixtures()');
    const portrait = path.join(directory, 'Portrait José.png');
    const landscape = path.join(directory, 'Landscape.jpg');
    const oriented = path.join(directory, 'Oriented 学校.jpeg');
    const damaged = path.join(directory, 'Damaged.png');
    await fs.writeFile(portrait, Buffer.from(fixture.portrait));
    await fs.writeFile(landscape, Buffer.from(fixture.landscape));
    await fs.writeFile(oriented, Buffer.from(fixture.oriented));
    await fs.writeFile(damaged, 'invalid test bytes');
    assert.equal(inspectImage(Uint8Array.from(fixture.oriented), 'jpeg').orientation, 6);
    if (process.env.LOCAL_CONVERTER_WRITE_IMAGE_FIXTURES === '1') {
      for (const [name, data] of [
        ['portrait-transparent.png', fixture.portrait], ['landscape-photo.jpg', fixture.landscape],
        ['oriented-photo.jpeg', fixture.oriented],
      ]) await fs.writeFile(path.join(__dirname, 'fixtures', name), Uint8Array.from(data));
    }

    await window.loadURL(home);
    await click('[data-tool=pack]');
    choices = [portrait, landscape, oriented, landscape, damaged];
    await click('#pack-browse');
    await waitStatus('pack-status', 'Damaged.png');
    assert.equal(await js("document.querySelectorAll('#image-list img').length"), 4);
    await click('#image-list li:nth-child(4) button:nth-child(3)');
    await enabled('pack-choose');
    await click('#image-list li:nth-child(3) button:first-child');
    await enabled('pack-choose');
    await click('#image-list li:nth-child(2) button:first-child');
    await enabled('pack-choose');
    assert.deepEqual(await js("Array.from(document.querySelectorAll('.image-name'), e => e.textContent)"),
      ['1. Oriented 学校.jpeg', '2. Portrait José.png', '3. Landscape.jpg']);

    async function pack(filename, size, orientation, margin) {
      savePath = path.join(directory, filename);
      await value('pack-size', size);
      await value('pack-orientation', orientation);
      await value('pack-margin', margin);
      await click('#pack-choose');
      await enabled('pack-convert');
      await click('#pack-convert');
      await waitStatus('pack-status', 'PDF saved with 3 page(s).');
      await enabled('pack-open');
      return fs.readFile(savePath);
    }
    const a4 = await pack('A4.pdf', 'a4', 'portrait', 'standard');
    const letter = await pack('Letter.pdf', 'letter', 'landscape', 'none');
    const fit = await pack('Fit José.pdf', 'fit', 'portrait', 'none');
    await click('#pack-open');
    await waitFor(() => opened === directory);
    const a4Pages = (await PDFDocument.load(a4)).getPages();
    assert.equal(a4Pages.length, 3);
    close(a4Pages[0].getWidth(), 595.2756);
    close(a4Pages[0].getHeight(), 841.8898);
    const letterPage = (await PDFDocument.load(letter)).getPage(0);
    assert.deepEqual(letterPage.getSize(), { width: 792, height: 612 });
    const fitPages = (await PDFDocument.load(fit)).getPages();
    close(fitPages[0].getWidth(), 9.6);
    close(fitPages[0].getHeight(), 19.2);
    const portraitDpi = inspectImage(Uint8Array.from(fixture.portrait), 'png').dpi || 150;
    close(fitPages[1].getWidth(), 40 * 72 / portraitDpi);
    close(fitPages[1].getHeight(), 80 * 72 / portraitDpi);
    close(fitPages[2].getWidth(), 19.2);
    close(fitPages[2].getHeight(), 9.6);

    const source = path.join(directory, 'Pages 学校.pdf');
    const tooBig = path.join(directory, 'Large pages.pdf');
    const pdf = await PDFDocument.create();
    const first = pdf.addPage([144, 72]);
    first.setRotation(degrees(90));
    first.drawRectangle({ x: 0, y: 0, width: 40, height: 32, color: rgb(1, 0, 0) });
    pdf.addPage([72, 144]);
    await fs.writeFile(source, await pdf.save());
    pdf.addPage([2400, 2400]);
    await fs.writeFile(tooBig, await pdf.save());
    if (process.env.LOCAL_CONVERTER_WRITE_IMAGE_FIXTURES === '1') {
      await fs.copyFile(source, path.join(__dirname, 'fixtures', 'rotated-pages.pdf'));
    }

    await click('[data-tool=pages]');
    async function chooseSource(input) {
      choices = [input];
      await click('#pages-browse');
      await enabled('pages-choose');
      choices = [directory];
      await click('#pages-choose');
      await enabled('pages-convert');
    }
    await chooseSource(source);
    await value('pages-selection', 'range');
    await value('pages-range', '3-1');
    await click('#pages-convert');
    await waitStatus('pages-status', 'No pages were exported.');
    assert.deepEqual(await exportFolders(directory), []);
    await enabled('pages-convert');

    await value('pages-range', '1,1');
    await click('#pages-convert');
    await waitStatus('pages-status', 'Exported 1 page(s).');
    await enabled('pages-open');
    await click('#pages-open');
    await waitFor(() => opened !== directory);
    const pngFolder = opened;
    assert.match(path.basename(pngFolder), /^Pages 学校-pages-/);
    assert.deepEqual(await fs.readdir(pngFolder), ['Pages 学校-page-001.png']);
    const png = await fs.readFile(path.join(pngFolder, 'Pages 学校-page-001.png'));
    assert.equal(png.readUInt32BE(16), 150);
    assert.equal(png.readUInt32BE(20), 300);
    close(inspectImage(png, 'png').dpi, 150, 0.05);
    await enabled('pages-convert');

    await value('pages-format', 'jpg');
    await value('pages-quality', '75');
    await value('pages-dpi', '300');
    await value('pages-range', '2');
    await click('#pages-convert');
    await waitStatus('pages-status', 'Exported 1 page(s).');
    await enabled('pages-open');
    await click('#pages-open');
    await waitFor(() => opened !== pngFolder);
    assert.deepEqual(await fs.readdir(opened), ['Pages 学校-page-002.jpg']);
    const jpg = await fs.readFile(path.join(opened, 'Pages 学校-page-002.jpg'));
    assert.deepEqual(await fs.readFile(path.join(pngFolder, 'Pages 学校-page-001.png')), png);
    const jpgInfo = inspectImage(jpg, 'jpeg');
    assert.deepEqual([jpgInfo.width, jpgInfo.height, jpgInfo.dpi], [300, 600, 300]);

    await enabled('pages-browse');
    await chooseSource(tooBig);
    await value('pages-selection', 'all');
    await click('#pages-convert');
    await waitStatus('pages-status', '2 page(s) were already exported.');
    await enabled('pages-open');
    assert.match(await js("document.getElementById('pages-status').textContent"), /too large/);
    const partial = (await exportFolders(directory)).find(name => name.startsWith('Large pages-pages-'));
    assert.deepEqual(await fs.readdir(path.join(directory, partial)), ['Large pages-page-001.jpg', 'Large pages-page-002.jpg']);
    assert.deepEqual(await fs.readFile(portrait), Buffer.from(fixture.portrait));
    assert.deepEqual(await fs.readFile(oriented), Buffer.from(fixture.oriented));
    console.log('PASS image tools UI, Unicode paths, reordering and removal, page sizes, range validation, density, rotation, and partial export');

    await window.loadURL(home + 'test');
    const pages = await js(`window.examinePdf(${JSON.stringify(Array.from(fit))}, [[0.2, 0.2], [0.8, 0.8]])`);
    assert.ok(pages[0].samples[0][1] > 210, 'oriented JPEG has green at the top');
    assert.ok(pages[0].samples[1][2] > 210, 'oriented JPEG has blue at the bottom');
    assert.deepEqual(pages[1].samples, [[255, 0, 0, 255], [255, 255, 255, 255]]);
    assert.ok(pages[2].samples[0][1] > 210 && pages[2].samples[1][2] > 210, 'landscape JPEG kept its proportions');
    const a4Pixels = await js(`window.examinePdf(${JSON.stringify(Array.from(a4))}, [[0.1, 0.2], [0.35, 0.2]])`);
    assert.deepEqual(a4Pixels[0].samples[0], [255, 255, 255, 255]);
    assert.ok(a4Pixels[0].samples[1][1] > 210 && a4Pixels[0].samples[1][0] < 60);
    const jpgPixels = await js(`window.examineImage(${JSON.stringify(Array.from(jpg))}, 'image/jpeg', [[0.5,0.5]])`);
    assert.deepEqual(jpgPixels.samples[0], [255, 255, 255, 255]);
    console.log('PASS visual pixel checks for aspect ratio, white transparency, JPEG background, and EXIF orientation');
  } catch (error) {
    const status = await js("Array.from(document.querySelectorAll('.tool-status'), node => node.textContent)").catch(() => []);
    throw new Error(error.message + ' | ' + status.join(' | '), { cause: error });
  } finally {

    dialog.showOpenDialog = originalOpen;
    dialog.showSaveDialog = originalSave;
    shell.openPath = originalShell;
    await fs.rm(directory, { recursive: true, force: true });
  }
}

async function exportFolders(directory) {
  return (await fs.readdir(directory)).filter(name => name.includes('-pages-'));
}

function close(actual, expected, tolerance = 0.005) {
  assert.ok(Math.abs(actual - expected) < tolerance, `Expected ${actual} to be near ${expected}`);
}

module.exports = { runImageTools };
