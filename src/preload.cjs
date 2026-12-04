const { contextBridge, ipcRenderer, webUtils } = require('electron');

const dropHandlers = new Map();
const dropTargets = [
  ['#drop', 'drop-pdf', false],
  ['#image-drop', 'images-drop', true],
  ['#page-drop', 'pages-drop', false],
  ['#text-drop', 'text-drop', false],
  ['#office-drop', 'office-drop', false],
  ['#org-drop-merge', 'organize-drop', true, 'merge'],
  ['#org-drop-extract', 'organize-drop', false, 'extract'],
  ['#org-drop-rotate', 'organize-drop', false, 'rotate'],
];

window.addEventListener('dragover', event => event.preventDefault());
window.addEventListener('drop', async event => {
  event.preventDefault();
  if (!event.isTrusted) return;
  const target = dropTargets.find(([selector]) => event.target.closest?.(selector));
  if (!target) return;
  const [selector, channel, multiple, mode] = target;
  const handler = dropHandlers.get(selector);
  const files = event.dataTransfer.files;
  if (!handler?.('start')) return;
  let result;
  try {
    if (mode) {
      const maximum = multiple ? 20 : 1;
      result = files.length >= 1 && files.length <= maximum
        ? await ipcRenderer.invoke(channel, mode, Array.from(files, file => webUtils.getPathForFile(file)))
        : { error: multiple ? 'Drop between 1 and 20 PDFs.' : 'Drop one PDF at a time.' };
    } else if (multiple && files.length >= 1 && files.length <= 50) {
      result = await ipcRenderer.invoke(channel, Array.from(files, file => webUtils.getPathForFile(file)));
    } else if (!multiple && files.length === 1) {
      result = await ipcRenderer.invoke(channel, webUtils.getPathForFile(files[0]));
    } else {
      result = { error: multiple ? 'Drop between 1 and 50 images.'
        : selector === '#text-drop' ? 'Drop one TXT file at a time.'
        : selector === '#office-drop' ? 'Drop one Office document at a time.' : 'Drop one PDF at a time.' };
    }
  } catch {
    result = { error: 'The dropped files could not be selected.' };
  }
  handler('end', result);
});

contextBridge.exposeInMainWorld('converter', {
  browse: () => ipcRenderer.invoke('browse-pdf'),
  chooseOutput: id => ipcRenderer.invoke('choose-output', id),
  begin: id => ipcRenderer.invoke('begin-conversion', id),
  save: (id, bytes) => ipcRenderer.invoke('save-docx', id, bytes),
  abort: id => ipcRenderer.invoke('abort-conversion', id),
  clear: id => ipcRenderer.invoke('clear-selection', id),
  openFolder: id => ipcRenderer.invoke('open-folder', id),
  onDrop: callback => { dropHandlers.set('#drop', callback); },
});

contextBridge.exposeInMainWorld('imageTools', {
  pack: {
    browse: () => ipcRenderer.invoke('images-browse'),
    preview: id => ipcRenderer.invoke('images-preview', id),
    remove: id => ipcRenderer.invoke('images-remove', id),
    chooseOutput: () => ipcRenderer.invoke('images-save-location'),
    start: (id, images) => ipcRenderer.invoke('images-start', id, images),
    read: (id, image) => ipcRenderer.invoke('images-read', id, image),
    save: (id, bytes) => ipcRenderer.invoke('images-save', id, bytes),
    abort: id => ipcRenderer.invoke('images-abort', id),
    openFolder: id => ipcRenderer.invoke('images-open-output', id),
    onDrop: callback => { dropHandlers.set('#image-drop', callback); },
  },
  pages: {
    browse: () => ipcRenderer.invoke('pages-browse'),
    chooseFolder: id => ipcRenderer.invoke('pages-choose-folder', id),
    clear: id => ipcRenderer.invoke('pages-clear', id),
    start: (id, format) => ipcRenderer.invoke('pages-start', id, format),
    plan: (id, numbers) => ipcRenderer.invoke('pages-plan', id, numbers),
    write: (id, number, bytes) => ipcRenderer.invoke('pages-write', id, number, bytes),
    finish: id => ipcRenderer.invoke('pages-finish', id),
    openFolder: id => ipcRenderer.invoke('pages-open-output', id),
    onDrop: callback => { dropHandlers.set('#page-drop', callback); },
  },
});


contextBridge.exposeInMainWorld('pdfOrganization', {
  browse: mode => ipcRenderer.invoke('organize-browse', mode),
  remove: (mode, id) => ipcRenderer.invoke('organize-remove', mode, id),
  preview: id => ipcRenderer.invoke('organize-preview', id),
  run: (mode, ids, range, angle) => ipcRenderer.invoke('organize-run', mode, ids, range, angle),
  openFolder: id => ipcRenderer.invoke('organize-open-output', id),
  onDrop: (mode, callback) => {
    const target = dropTargets.find(([, , , name]) => name && name === mode);
    if (target) dropHandlers.set(target[0], callback);
  },
  onProgress: callback => {
    ipcRenderer.on('organize-progress', (_event, progress) => callback(progress));
  },
});


contextBridge.exposeInMainWorld('textDocuments', {
  browse: () => ipcRenderer.invoke('text-browse'),
  markDraft: dirty => ipcRenderer.send('text-draft-state', dirty),
  confirmDiscard: reason => ipcRenderer.invoke('text-confirm-discard', reason),
  exportDocument: (id, text, options) => ipcRenderer.invoke('text-export', id, text, options),
  openFolder: id => ipcRenderer.invoke('text-open-output', id),
  onDrop: handler => { dropHandlers.set('#text-drop', handler); },
});


contextBridge.exposeInMainWorld('officeDocuments', {
  detect: () => ipcRenderer.invoke('office-detect'),
  locate: () => ipcRenderer.invoke('office-locate'),
  browse: () => ipcRenderer.invoke('office-browse'),
  clear: id => ipcRenderer.invoke('office-clear', id),
  convert: (id, preference) => ipcRenderer.invoke('office-convert', id, preference),
  openFolder: id => ipcRenderer.invoke('office-open-output', id),
  onDrop: handler => { dropHandlers.set('#office-drop', handler); },
  onProgress: handler => {
    ipcRenderer.on('office-progress', (_event, message) => handler(message));
  },
});
