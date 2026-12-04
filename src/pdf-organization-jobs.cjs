const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { dialog, shell } = require('electron');
const { readPdf, checkLocalPath, UserError } = require('./files.cjs');
const { createExportFolder, exportStem } = require('./image-files.cjs');
const { pageRange } = require('./conversion/page-range.mjs');
const {
  limits, rotationAngles, sourceBytes, protectedPdfOutput, saveOrganizedPdf,
} = require('./pdf-organization.cjs');
const { useOrganizationWorker } = require('./pdf-organization-service.cjs');

const modes = ['merge', 'extract', 'rotate'];
const suffixes = { merge: '-merged', extract: '-extracted', rotate: '-rotated' };

function registerOrganizationJobs(endpoint, getWindow, checkIdle) {
  const selections = new Map(modes.map(mode => [mode, new Map()]));
  const outputs = new Map();
  const openError = 'Could not open the PDF. Check that it is available and readable.';

  function selection(mode) {
    const current = selections.get(mode);
    if (!current) throw new UserError('Choose a PDF organization tool.');
    return current;
  }

  async function add(mode, paths) {
    const current = selection(mode);
    const maximum = mode === 'merge' ? limits.files : 1;
    if (!Array.isArray(paths) || !paths.length || paths.length > maximum) {
      throw new UserError(mode === 'merge' ? 'Add up to 20 PDFs at a time.' : 'Choose one PDF.');
    }
    let size = 0;
    let pages = 0;
    if (mode === 'merge') {
      for (const source of current.values()) {
        size += source.identity.size;
        pages += source.pages;
      }
    }
    const added = [];
    const errors = [];
    for (const input of paths) {
      if (mode === 'merge' && current.size >= limits.files) {
        errors.push('The merge is limited to 20 PDFs.');
        break;
      }
      const name = typeof input === 'string' ? path.basename(input) : 'Selected PDF';
      try {
        const { bytes, identity } = await readPdf(input);
        if (size + identity.size > limits.bytes) throw new UserError('The selection would exceed 100 MB.');
        const metadata = await useOrganizationWorker({ kind: 'inspect', bytes }, null, [bytes.buffer]);
        if (pages + metadata.pages > limits.pages) throw new UserError('The selection would exceed 500 pages.');
        const real = await fs.realpath(input);
        checkLocalPath(real);
        const id = randomUUID();
        if (mode !== 'merge') current.clear();
        current.set(id, { input, identity, real, id, name, pages: metadata.pages });
        size += identity.size;
        pages += metadata.pages;
        added.push({ ...metadata, id, name });
      } catch (error) {
        errors.push(name + ' — ' + (error instanceof UserError ? error.message : openError));
      }
    }
    return { added, errors };
  }

  endpoint('organize-browse', openError, async mode => {
    checkIdle();
    selection(mode);
    const result = await dialog.showOpenDialog(getWindow(), {
      title: mode === 'merge' ? 'Choose PDFs to merge' : 'Choose a PDF',
      filters: [{ name: 'PDF document', extensions: ['pdf'] }],
      properties: ['openFile', 'dontAddToRecent', ...(mode === 'merge' ? ['multiSelections'] : [])],
    });
    return result.canceled ? null : add(mode, result.filePaths);
  });
  endpoint('organize-drop', openError, (mode, paths) => {
    checkIdle();
    return add(mode, paths);
  });
  endpoint('organize-remove', 'Could not remove the PDF.', (mode, id) => {
    checkIdle();
    selection(mode).delete(id);
    return { ok: true };
  });
  endpoint('organize-preview', 'Could not load the rotation preview.', async id => {
    checkIdle();
    const source = selection('rotate').get(id);
    if (!source) throw new UserError('Choose a PDF to preview.');
    return { bytes: await sourceBytes(source) };
  });
  endpoint('organize-open-output', 'Could not open the output folder.', async id => {
    const output = [...outputs.values()].find(result => result.id === id);
    if (!output || await shell.openPath(output.folder)) {
      throw new UserError('Could not open the output folder.');
    }
    return { ok: true };
  });
  endpoint('organize-run', 'Could not complete the PDF operation.', async (mode, ids, range, angle) => {
    checkIdle();
    const group = mode === 'split' ? 'extract' : mode;
    const current = selection(group);
    if (!Array.isArray(ids) || (mode === 'merge' ? ids.length < 2 || ids.length !== current.size : ids.length !== 1) ||
        new Set(ids).size !== ids.length || !ids.every(id => typeof id === 'string' && current.has(id))) {
      throw new UserError(mode === 'merge' ? 'Add at least two PDFs.' : 'Choose one PDF.');
    }
    if (mode === 'rotate' && !rotationAngles.has(angle)) throw new UserError('Choose a rotation angle.');
    if ((mode === 'extract' && typeof range !== 'string') ||
        (range !== null && (typeof range !== 'string' || range.length > 2000))) {
      throw new UserError('Enter a valid page range.');
    }
    const sources = ids.map(id => current.get(id));
    let pages = [];
    if (mode !== 'merge') {
      try {
        pages = pageRange(mode === 'split' ? null : range, sources[0].pages);
      } catch (error) {
        throw new UserError(error.message);
      }
    }
    const first = sources[0];
    let folder;
    let destination;
    let approved;
    if (mode === 'split') {
      const result = await dialog.showOpenDialog(getWindow(), {
        title: 'Choose the parent folder for split PDFs',
        defaultPath: path.dirname(first.input),
        properties: ['openDirectory', 'dontAddToRecent'],
      });
      if (result.canceled) return null;
      folder = await createExportFolder(result.filePaths[0], exportStem(first.input));
    } else {
      const result = await dialog.showSaveDialog(getWindow(), {
        title: 'Save PDF',
        defaultPath: path.join(path.dirname(first.input), exportStem(first.input) + suffixes[mode] + '.pdf'),
        filters: [{ name: 'PDF document', extensions: ['pdf'] }],
        properties: ['dontAddToRecent'],
      });
      if (result.canceled) return null;
      destination = path.extname(result.filePath) ? result.filePath : result.filePath + '.pdf';
      approved = await protectedPdfOutput(destination, sources);
      if (approved) {
        const confirmation = await dialog.showMessageBox(getWindow(), {
          type: 'warning',
          title: 'Replace PDF?',
          message: 'A file with this name already exists.',
          detail: path.basename(destination),
          buttons: ['Keep Existing', 'Replace'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        if (confirmation.response !== 1) return { canceled: true };
      }
    }

    let count = 0;
    let problem;
    try {
      await useOrganizationWorker({
        kind: 'run', params: { mode, pages, angle, sources: sources.map(({ id, name, pages }) => ({ id, name, pages })) },
      }, {
        read: id => sourceBytes(sources.find(source => source.id === id)),
        save: async (number, bytes) => {
          if ((folder && pages[count] !== number) || (!folder && (count || number !== null))) {
            throw new UserError('An unexpected PDF output was received.');
          }
          const target = folder
            ? path.join(folder, exportStem(first.input) + '-page-' + String(number).padStart(3, '0') + '.pdf')
            : destination;
          await saveOrganizedPdf(target, bytes, sources, approved);
          count++;
        },
        progress: ({ message, value, total }) => {
          const contents = getWindow()?.webContents;
          if (contents && !contents.isDestroyed()) {
            contents.send('organize-progress', { message, value, total });
          }
        },
      });
    } catch (error) {
      problem = error instanceof UserError ? error.message : 'Could not finish the PDF operation.';
    }
    if (folder && !count) await fs.rmdir(folder).catch(() => {});
    if (!count) return { count, problem };
    const id = randomUUID();
    outputs.set(group, { id, folder: folder || path.dirname(destination) });
    return { id, count, problem, displayPath: folder || destination };
  });
}

module.exports = { registerOrganizationJobs };
