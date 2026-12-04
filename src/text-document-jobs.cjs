const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Worker } = require('node:worker_threads');
const { dialog, ipcMain, shell } = require('electron');
const { outputState, publishFile, checkDocx, UserError } = require('./files.cjs');
const { checkPdfOutput } = require('./image-files.cjs');
const { readTxt, validateText } = require('./text-input.cjs');
const { validateOptions } = require('./conversion/text-to-document.cjs');

async function makeInWorker(text, options) {
  const worker = new Worker(path.join(__dirname, 'text-document-worker.cjs'), {
    workerData: { text, options },
    stdout: true,
    stderr: true,
    resourceLimits: { maxOldGenerationSizeMb: 256 },
  });
  worker.stdout.resume();
  worker.stderr.resume();
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      const stopped = () => reject(new UserError('Document generation stopped. Try a shorter document.'));
      worker.once('error', stopped);
      worker.once('exit', stopped);
      worker.once('message', answer => {
        if (answer.error) reject(new UserError(answer.error));
        else resolve(answer.bytes);
      });
      timer = setTimeout(() => reject(new UserError('Document generation took too long. Try a shorter document.')), 60_000);
    });
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}

function registerTextJobs(endpoint, getWindow, checkIdle, isAppSender) {
  let source;
  let output;
  let dirty = false;

  ipcMain.on('text-draft-state', (event, ...args) => {
    if (isAppSender(event) && args.length === 1 && typeof args[0] === 'boolean') dirty = args[0];
  });

  function discardOptions(message) {
    return {
      type: 'warning',
      title: 'Discard text?',
      message,
      buttons: ['Keep Editing', 'Discard Text'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    };
  }

  async function confirmDiscard(message) {
    const { response } = await dialog.showMessageBox(getWindow(), discardOptions(message));
    return response === 1;
  }

  async function load(input) {
    const file = await readTxt(input);
    const id = randomUUID();
    source = { id, name: file.name, identity: file.identity, real: file.real };
    return { id, name: file.name, text: file.text };
  }

  endpoint('text-browse', 'Could not open the TXT file. Check its location and permissions.', async () => {
    checkIdle();
    if (dirty && !await confirmDiscard('Loading a TXT file replaces the unsaved text in the editor.')) return null;
    const result = await dialog.showOpenDialog(getWindow(), {
      title: 'Load a text file',
      filters: [{ name: 'Plain text', extensions: ['txt'] }],
      properties: ['openFile', 'dontAddToRecent'],
    });
    return result.canceled ? null : load(result.filePaths[0]);
  });

  endpoint('text-drop', 'Could not open the dropped TXT file.', async input => {
    checkIdle();
    if (dirty && !await confirmDiscard('Loading a TXT file replaces the unsaved text in the editor.')) return null;
    return load(input);
  });

  endpoint('text-confirm-discard', 'Could not confirm the unsaved text action.', async reason => {
    checkIdle();
    if (reason !== 'clear' && reason !== 'leave') throw new UserError('Invalid text editor action.');
    const message = reason === 'clear'
      ? 'Clear the text in the editor?'
      : 'Leaving Text to Document discards the unsaved text in the editor.';
    return { discard: await confirmDiscard(message) };
  });

  endpoint('text-export', 'Could not export the document. Check the output folder and available space.', async (id, text, rawOptions) => {
    checkIdle();
    if (id !== null && (typeof id !== 'string' || id !== source?.id)) {
      throw new UserError('The loaded TXT selection is no longer current. Load it again.');
    }
    const input = id === null ? null : source;
    const validText = validateText(text);
    const options = validateOptions(rawOptions);
    const bytes = await makeInWorker(validText, options);
    const extension = '.' + options.format;
    const name = (input ? path.parse(input.name).name : 'Text document') + extension;
    const choice = await dialog.showSaveDialog(getWindow(), {
      title: options.format === 'docx' ? 'Save Word document' : 'Save PDF',
      defaultPath: input ? path.join(path.dirname(input.real), name) : name,
      filters: [{ name: options.format === 'docx' ? 'Word document' : 'PDF document', extensions: [options.format] }],
      properties: ['dontAddToRecent'],
    });
    if (choice.canceled) return null;
    const destination = path.extname(choice.filePath) ? choice.filePath : choice.filePath + extension;
    // Keep the last source identity protected even after the editor is cleared.
    const checkOutput = () => outputState(destination, source ? [source.identity] : [], extension);
    const existing = await checkOutput();
    if (existing) {
      const { response } = await dialog.showMessageBox(getWindow(), {
        type: 'warning',
        title: 'Replace document?',
        message: 'A file with this name already exists.',
        detail: path.basename(destination),
        buttons: ['Keep Existing', 'Replace'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (response !== 1) return { canceled: true };
    }
    if (options.format === 'docx') checkDocx(bytes);
    else checkPdfOutput(bytes);
    await publishFile(destination, bytes, existing, checkOutput);
    output = { id: randomUUID(), folder: path.dirname(destination) };
    dirty = false;
    return { id: output.id, displayPath: destination };
  });

  endpoint('text-open-output', 'Could not open the output folder.', async id => {
    if (!output || id !== output.id || await shell.openPath(output.folder)) {
      throw new UserError('Could not open the output folder.');
    }
    return { ok: true };
  });

  return {
    confirmClose() {
      return !dirty || dialog.showMessageBoxSync(getWindow(), discardOptions('Closing the app discards the unsaved text in the editor.')) === 1;
    },
    reset() {
      dirty = false;
      source = undefined;
      output = undefined;
    },
  };
}

module.exports = { registerTextJobs };
