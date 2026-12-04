const { app, BrowserWindow, dialog, ipcMain, protocol, session, shell } = require('electron');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { readPdf, outputState, saveDocx, checkDocx, sameVersion, UserError } = require('./files.cjs');
const { scheme, origin, home, serveAssets } = require('./assets.cjs');
const { registerImageJobs } = require('./image-jobs.cjs');
const { registerOrganizationJobs } = require('./pdf-organization-jobs.cjs');
const { registerTextJobs } = require('./text-document-jobs.cjs');
const { registerOfficeJobs } = require('./office/jobs.cjs');

const smoke = process.argv.includes('--smoke-test');
if (smoke || process.env.LOCAL_CONVERTER_TEST_PROFILE === '1') {
  app.setPath('userData', path.resolve('.electron-data', smoke ? 'test' : 'app'));
}
app.setName('Local Document Converter');
app.commandLine.appendSwitch('disable-background-networking');
protocol.registerSchemesAsPrivileged([{
  scheme,
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
}]);

let window;
let job;
let pending = false;

function isAppSender(event) {
  const frame = event.senderFrame;
  return !!window && event.sender === window.webContents &&
    frame === window.webContents.mainFrame && frame?.url === home;
}

function endpoint(channel, fallback, action) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!isAppSender(event)) {
      return { error: 'This request did not come from the app window.' };
    }
    if (args.length !== action.length) return { error: 'Invalid request.' };
    if (pending) return { error: 'Please wait for the current action to finish.' };
    pending = true;
    try {
      return await action(...args);
    } catch (error) {
      return { error: error instanceof UserError ? error.message : fallback };
    } finally {
      pending = false;
    }
  });
}

function selected(id, expected = 'ready') {
  if (typeof id !== 'string' || job?.id !== id || job.phase !== expected) {
    throw new UserError('The selection changed or another conversion is in progress.');
  }
  return job;
}

function checkIdle() {
  if (job?.phase === 'converting' || imageJobs.busy()) throw new UserError('A conversion is already in progress.');
}

async function select(input) {
  const { bytes, identity } = await readPdf(input);
  job = { id: randomUUID(), input, identity, size: bytes.byteLength, phase: 'ready' };
  return { id: job.id, name: path.basename(input), size: job.size };
}

endpoint('browse-pdf', 'Could not open the PDF. Check that it is available and readable.', async () => {
  checkIdle();
  const result = await dialog.showOpenDialog(window, {
    title: 'Choose a PDF', filters: [{ name: 'PDF document', extensions: ['pdf'] }],
    properties: ['openFile', 'dontAddToRecent'],
  });
  return result.canceled ? null : select(result.filePaths[0]);
});

endpoint('drop-pdf', 'Could not open the dropped PDF. Check that it is available and readable.', input => {
  checkIdle();
  if (typeof input !== 'string' || !path.isAbsolute(input) || input.includes('\0')) {
    throw new UserError('Drop a local PDF from File Explorer.');
  }
  return select(input);
});

endpoint('choose-output', 'Could not use this output location. Choose another folder.', async id => {
  const current = selected(id);
  const result = await dialog.showSaveDialog(window, {
    title: 'Save Word document',
    defaultPath: current.destination || path.join(path.dirname(current.input),
      path.parse(current.input).name + '.docx'),
    filters: [{ name: 'Word document', extensions: ['docx'] }],
    properties: ['dontAddToRecent'],
  });
  if (result.canceled) return null;
  const destination = path.extname(result.filePath) ? result.filePath : result.filePath + '.docx';
  await outputState(destination, current.identity);
  current.destination = destination;
  return { displayPath: destination };
});

endpoint('begin-conversion', 'Could not read the selected PDF. Select it again and retry.', async id => {
  checkIdle();
  const current = selected(id);
  if (!current.destination) throw new UserError('Choose where to save the Word document first.');
  const { bytes, identity } = await readPdf(current.input);
  if (!sameVersion(current.identity, identity)) {
    throw new UserError('The selected PDF changed. Clear the selection and choose the PDF again.');
  }
  current.phase = 'converting';
  return { bytes };
});

endpoint('save-docx', 'Could not save the Word document. Check the folder or close the file if it is open.', async (id, bytes) => {
  const current = selected(id, 'converting');
  try {
    checkDocx(bytes);
    const existing = await outputState(current.destination, current.identity);
    if (existing) {
      const result = await dialog.showMessageBox(window, {
        type: 'warning',
        title: 'Replace Word document?',
        message: 'A file with this name already exists.',
        detail: path.basename(current.destination),
        buttons: ['Keep Existing', 'Replace'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (result.response !== 1) return { canceled: true };
    }
    await saveDocx(current.destination, bytes, current.identity, existing);
    current.phase = 'saved';
    return { saved: true };
  } finally {
    if (current.phase === 'converting') current.phase = 'ready';
  }
});

endpoint('abort-conversion', 'Could not reset the conversion.', id => {
  if (job?.id === id && job.phase === 'converting') job.phase = 'ready';
  return { ok: true };
});

endpoint('clear-selection', 'Could not clear the PDF.', id => {
  checkIdle();
  if (job?.id === id) job = undefined;
  return { ok: true };
});

endpoint('open-folder', 'Could not open the output folder.', async id => {
  const current = selected(id, 'saved');
  if (await shell.openPath(path.dirname(current.destination))) {
    throw new UserError('Could not open the output folder.');
  }
  return { ok: true };
});

const imageJobs = registerImageJobs(endpoint, () => window, checkIdle);
registerOrganizationJobs(endpoint, () => window, checkIdle);
const textJobs = registerTextJobs(endpoint, () => window, checkIdle, isAppSender);
registerOfficeJobs(endpoint, () => window, checkIdle);

async function start() {
  const local = session.fromPartition('local-converter');
  local.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  local.setPermissionCheckHandler(() => false);
  local.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !details.url.startsWith(origin + '/') });
  });
  local.on('will-download', event => event.preventDefault());
  serveAssets(local, smoke);

  window = new BrowserWindow({
    width: 680,
    height: 750,
    minWidth: 480,
    minHeight: 520,
    show: false,
    title: 'Local Document Converter',
    backgroundColor: '#f2f5f4',
    webPreferences: {
      session: local,
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  window.removeMenu();
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-frame-navigate', event => event.preventDefault());
  window.webContents.on('will-redirect', event => event.preventDefault());
  window.webContents.on('render-process-gone', () => {
    textJobs.reset();
    if (!smoke) {
      job = undefined;
      void imageJobs.resetAfterCrash();
      dialog.showErrorBox('Local Document Converter', 'The converter window stopped. Close it and run npm start again.');
    }
  });
  window.on('close', event => {
    if (((pending || imageJobs.busy()) && !smoke) || !textJobs.confirmClose()) event.preventDefault();
  });
  window.on('closed', () => { window = undefined; });
  if (smoke) {
    await require('../test/smoke.cjs').run(window, home, app);
  } else {
    await window.loadURL(home);
    window.show();
  }
}

app.whenReady().then(start).catch(() => {
  if (smoke) console.error('Could not start the Electron smoke test.');
  else dialog.showErrorBox('Local Document Converter', 'Could not open the converter. Run npm start again and check the terminal.');
  app.exit(1);
});
app.on('window-all-closed', () => app.quit());
