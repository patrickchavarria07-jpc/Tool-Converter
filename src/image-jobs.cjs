const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { dialog, shell } = require('electron');
const { readPdf, outputState, publishFile, sameVersion, UserError } = require('./files.cjs');
const {
  readImage, checkPdfOutput, checkPageOutput, localFolder, exportStem, createExportFolder,
} = require('./image-files.cjs');
const { IMAGE_LIMITS } = require('./conversion/image-info.mjs');
const { MAX_EXPORT_PAGES } = require('./conversion/page-range.mjs');

function registerImageJobs(endpoint, getWindow, checkIdle) {
  const images = new Map();
  let pdf;
  let active;
  let lastImagePdf;
  let lastExport;
  const fileError = 'Could not open the file. Check that it is available and readable.';
  const outputError = 'Could not write to that location. Check the folder and available disk space.';

  async function addImages(inputs) {
    if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > IMAGE_LIMITS.files) {
      throw new UserError('Choose between 1 and 50 images.');
    }
    const added = [];
    const errors = [];
    let bytes = 0;
    let pixels = 0;
    for (const image of images.values()) {
      bytes += image.identity.size;
      pixels += image.pixels;
    }
    for (const input of inputs) {
      if (images.size >= IMAGE_LIMITS.files) {
        errors.push('The selection is limited to 50 images.');
        break;
      }
      try {
        const image = await readImage(input);
        if (bytes + image.identity.size > IMAGE_LIMITS.jobBytes || pixels + image.pixels > IMAGE_LIMITS.jobPixels) {
          throw new UserError('Adding this image would exceed the 75 MB or 100 megapixel total limit.');
        }
        const id = randomUUID();
        images.set(id, {
          input, identity: image.identity, pixels: image.pixels,
        });
        bytes += image.identity.size;
        pixels += image.pixels;
        added.push({ id, name: image.name, format: image.format });
      } catch (error) {
        const name = typeof input === 'string' ? path.basename(input) : 'Image';
        errors.push(name + ' — ' + (error instanceof UserError ? error.message : fileError));
      }
    }
    return { added, errors };
  }

  async function readSelected(id) {
    const image = images.get(id);
    if (!image) throw new UserError('This image is no longer selected.');
    const { bytes, identity } = await readImage(image.input);
    if (!sameVersion(identity, image.identity)) throw new UserError('An image changed. Remove it and add it again.');
    return { bytes };
  }

  endpoint('images-browse', fileError, async () => {
    checkIdle();
    const result = await dialog.showOpenDialog(getWindow(), {
      title: 'Choose images',
      filters: [{ name: 'JPEG and PNG images', extensions: ['jpg', 'jpeg', 'png'] }],
      properties: ['openFile', 'multiSelections', 'dontAddToRecent'],
    });
    return result.canceled ? null : addImages(result.filePaths);
  });
  endpoint('images-drop', fileError, async inputs => {
    checkIdle();
    return addImages(inputs);
  });
  endpoint('images-preview', fileError, id => {
    checkIdle();
    return readSelected(id);
  });
  endpoint('images-remove', 'Could not remove the selected image.', id => {
    checkIdle();
    images.delete(id);
    return { ok: true };
  });
  endpoint('images-save-location', outputError, async () => {
    checkIdle();
    if (!images.size) throw new UserError('Add at least one image.');
    const first = images.values().next().value.input;
    const result = await dialog.showSaveDialog(getWindow(), {
      title: 'Save image PDF',
      defaultPath: path.join(path.dirname(first), 'Images.pdf'),
      filters: [{ name: 'PDF document', extensions: ['pdf'] }],
      properties: ['dontAddToRecent'],
    });
    if (result.canceled) return null;
    const destination = path.extname(result.filePath) ? result.filePath : result.filePath + '.pdf';
    await outputState(destination, identities(), '.pdf');
    lastImagePdf = { destination, id: randomUUID() };
    return { displayPath: destination, id: lastImagePdf.id };
  });
  endpoint('images-start', 'Could not start the image conversion.', (id, ids) => {
    checkIdle();
    if (!lastImagePdf || lastImagePdf.id !== id || !Array.isArray(ids) || !ids.length ||
        ids.length > IMAGE_LIMITS.files || new Set(ids).size !== ids.length ||
        !ids.every(key => typeof key === 'string' && images.has(key))) {
      throw new UserError('Add at least one image and choose where to save the PDF.');
    }
    active = { kind: 'pack', id, destination: lastImagePdf.destination, ids, next: 0 };
    lastImagePdf.saved = false;
    return { ok: true };
  });
  endpoint('images-read', fileError, async (id, image) => {
    const current = requireActive(id, 'pack');
    if (current.ids[current.next] !== image) throw new UserError('The image order changed. Start again.');
    const result = await readSelected(image);
    current.next++;
    return result;
  });
  endpoint('images-save', outputError, async (id, bytes) => {
    const current = requireActive(id, 'pack');
    try {
      if (current.next !== current.ids.length) throw new UserError('The image conversion is incomplete.');
      checkPdfOutput(bytes);
      const inputIdentities = identities();
      const checkOutput = () => outputState(current.destination, inputIdentities, '.pdf');
      const existing = await checkOutput();
      if (existing) {
        const { response } = await dialog.showMessageBox(getWindow(), {
          type: 'warning',
          title: 'Replace PDF?',
          message: 'A file with this name already exists.',
          detail: path.basename(current.destination),
          buttons: ['Keep Existing', 'Replace'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        if (response !== 1) return { canceled: true };
      }
      await publishFile(current.destination, bytes, existing, checkOutput);
      if (lastImagePdf?.id === id) lastImagePdf.saved = true;
      return { saved: true };
    } finally {
      active = undefined;
    }
  });
  endpoint('images-abort', 'Could not reset the image conversion.', id => {
    if (active?.kind === 'pack' && active.id === id) active = undefined;
    return { ok: true };
  });
  endpoint('images-open-output', 'Could not open the output folder.', async id => {
    if (!lastImagePdf?.saved || id !== lastImagePdf.id) throw new UserError('Convert an image PDF first.');
    return openFolder(path.dirname(lastImagePdf.destination));
  });

  async function selectPdf(input) {
    const { bytes, identity } = await readPdf(input);
    pdf = { input, identity, id: randomUUID() };
    lastExport = undefined;
    return { id: pdf.id, name: path.basename(input), size: bytes.length };
  }

  endpoint('pages-browse', fileError, async () => {
    checkIdle();
    const result = await dialog.showOpenDialog(getWindow(), {
      title: 'Choose a PDF', filters: [{ name: 'PDF document', extensions: ['pdf'] }],
      properties: ['openFile', 'dontAddToRecent'],
    });
    return result.canceled ? null : selectPdf(result.filePaths[0]);
  });
  endpoint('pages-drop', fileError, input => {
    checkIdle();
    return selectPdf(input);
  });
  endpoint('pages-choose-folder', outputError, async id => {
    checkIdle();
    const current = selectedPdf(id);
    const result = await dialog.showOpenDialog(getWindow(), {
      title: 'Choose the parent folder for exported images',
      defaultPath: current.parent || path.dirname(current.input),
      properties: ['openDirectory', 'dontAddToRecent'],
    });
    if (result.canceled) return null;
    current.parent = await localFolder(result.filePaths[0]);
    return { displayPath: current.parent };
  });
  endpoint('pages-clear', 'Could not clear the selected PDF.', id => {
    checkIdle();
    if (pdf?.id === id) {
      pdf = undefined;
      lastExport = undefined;
    }
    return { ok: true };
  });
  endpoint('pages-start', fileError, async (id, format) => {
    checkIdle();
    const current = selectedPdf(id);
    if (format !== 'jpg' && format !== 'png') throw new UserError('Choose PNG or JPG.');
    if (!current.parent) throw new UserError('Choose an output folder.');
    const { bytes, identity } = await readPdf(current.input);
    if (!sameVersion(identity, current.identity)) throw new UserError('The selected PDF changed. Choose it again.');
    active = { kind: 'export', id, format, count: 0, stem: exportStem(current.input) };
    lastExport = undefined;
    return { bytes };
  });
  endpoint('pages-plan', outputError, async (id, numbers) => {
    const current = requireActive(id, 'export');
    if (current.folder || !Array.isArray(numbers) || !numbers.length || numbers.length > MAX_EXPORT_PAGES ||
        !numbers.every((number, index) => Number.isSafeInteger(number) && number > (numbers[index - 1] ?? 0))) {
      throw new UserError('The export needs an increasing list of at most 500 page numbers.');
    }
    current.folder = await createExportFolder(pdf.parent, current.stem);
    current.numbers = numbers;
    return { ok: true };
  });
  endpoint('pages-write', outputError, async (id, number, bytes) => {
    const current = requireActive(id, 'export');
    if (!current.folder || current.numbers[current.count] !== number) {
      throw new UserError('This page is outside the active export.');
    }
    checkPageOutput(bytes, current.format);
    const suffix = String(number).padStart(3, '0');
    const extension = '.' + current.format;
    const destination = path.join(current.folder, current.stem + '-page-' + suffix + extension);
    await publishFile(destination, bytes, null, () => outputState(destination, pdf.identity, extension));
    current.count++;
    return { count: current.count };
  });
  endpoint('pages-finish', 'Could not finish the page export.', async id => {
    const current = requireActive(id, 'export');
    active = undefined;
    if (current.count) {
      lastExport = { id, folder: current.folder };
    } else if (current.folder) {
      await fs.rmdir(current.folder).catch(() => {});
    }
    return { count: current.count, displayPath: lastExport?.folder };
  });
  endpoint('pages-open-output', 'Could not open the output folder.', id => {
    if (!lastExport || id !== lastExport.id) throw new UserError('Export at least one page first.');
    return openFolder(lastExport.folder);
  });

  function identities() {
    return [...images.values()].map(image => image.identity);
  }

  function selectedPdf(id) {
    if (!pdf || pdf.id !== id) throw new UserError('Choose a PDF first.');
    return pdf;
  }

  function requireActive(id, kind) {
    if (!active || active.kind !== kind || active.id !== id) throw new UserError('The conversion is no longer active.');
    return active;
  }

  async function openFolder(folder) {
    if (await shell.openPath(folder)) throw new UserError('Could not open the output folder.');
    return { ok: true };
  }

  async function resetAfterCrash() {
    const unfinished = active;
    active = undefined;
    images.clear();
    pdf = undefined;
    lastImagePdf = undefined;
    lastExport = undefined;
    if (unfinished?.kind === 'export' && unfinished.folder && !unfinished.count) {
      await fs.rmdir(unfinished.folder).catch(() => {});
    }
  }

  return { busy: () => !!active, resetAfterCrash };
}

module.exports = { registerImageJobs };
