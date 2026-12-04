import { ConversionError, convertPdf } from '/conversion/pdf-to-word.mjs';

import { initImageTools } from '/ui/image-tools.mjs';
import { initOrganizationTools } from '/ui/pdf-organization.mjs';
import { initTextTool } from '/ui/text-tool.mjs';
import { initOfficeTool } from '/ui/office-tool.mjs';

const tools = [...document.querySelectorAll('[data-tool]')];
function lockToolSelector(busy) {
  for (const button of tools) button.disabled = busy;
}
const textTool = initTextTool(lockToolSelector);
const officeTool = initOfficeTool(lockToolSelector);
for (const button of tools) {
  button.onclick = async () => {
    if (button.getAttribute('aria-pressed') === 'true') return;
    const previous = tools.find(tool => tool.getAttribute('aria-pressed') === 'true');
    if (previous?.dataset.tool === 'text' && !await textTool.canLeave()) return;
    for (const tool of tools) {
      const selected = tool === button;
      tool.setAttribute('aria-pressed', selected);
      document.getElementById('tool-' + tool.dataset.tool).hidden = !selected;
    }
    document.getElementById('tool-heading').textContent = button.textContent;
    if (button.dataset.tool === 'office') void officeTool.activate();
  };
}
initImageTools(lockToolSelector);
initOrganizationTools(lockToolSelector);
const api = window.converter;
const elements = Object.fromEntries(
  ['drop', 'browse', 'input', 'clear', 'destination', 'choose', 'convert', 'open', 'progress', 'status', 'warnings']
    .map(id => [id, document.getElementById(id)]),
);
let selected;
let destination;
let saved = false;
let busy = false;

function refresh() {
  lockToolSelector(busy);
  elements.input.textContent = selected
    ? `${selected.name} · ${formatSize(selected.size)}`
    : 'No PDF selected';
  elements.destination.textContent = destination || 'No output location chosen';
  elements.browse.disabled = busy;
  elements.clear.disabled = busy || !selected;
  elements.choose.disabled = busy || !selected || saved;
  elements.convert.disabled = busy || !destination || saved;
  elements.open.hidden = !saved;
  elements.open.disabled = busy;
}

function formatSize(bytes) {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${(bytes / 1000).toFixed(1)} KB`;
  return `${(bytes / 1_000_000).toFixed(2)} MB`;
}

function status(message, kind = '') {
  elements.status.textContent = message;
  elements.status.dataset.kind = kind;
}

function warnings(messages = []) {
  elements.warnings.replaceChildren(...messages.map(message => {
    const item = document.createElement('li');
    item.textContent = message;
    return item;
  }));
  elements.warnings.hidden = messages.length === 0;
}

function check(result) {
  if (result?.error) throw new ConversionError(result.error);
  return result;
}

async function action(work) {
  if (busy) return;
  busy = true;
  refresh();
  try {
    await work();
  } catch (error) {
    status(error instanceof ConversionError ? error.message : 'Something went wrong. Close and reopen the app if it continues.', 'error');
  } finally {
    busy = false;
    refresh();
  }
}

function setSelection(result) {
  selected = result;
  destination = undefined;
  saved = false;
  elements.progress.hidden = true;
  warnings();
  status(result ? 'Choose where to save the Word document.' : 'Choose a PDF to get started.');
}

function progress(message, value, total) {
  elements.progress.hidden = false;
  if (total) {
    elements.progress.max = total;
    elements.progress.value = value;
  } else {
    elements.progress.removeAttribute('value');
  }
  status(message);
}

elements.browse.onclick = () => action(async () => {
  const result = check(await api.browse());
  if (result) setSelection(result);
});
elements.clear.onclick = () => action(async () => {
  check(await api.clear(selected.id));
  setSelection(undefined);
});
elements.choose.onclick = () => action(async () => {
  const result = check(await api.chooseOutput(selected.id));
  if (result) {
    destination = result.displayPath;
    status('Ready to convert.');
  }
});
elements.convert.onclick = () => action(async () => {
  const { id } = selected;
  warnings();
  progress('Opening the selected PDF…');
  try {
    const { bytes } = check(await api.begin(id));
    const result = await convertPdf(bytes, progress);
    progress('Saving the Word document…');
    const outcome = check(await api.save(id, result.bytes));
    if (outcome.canceled) {
      status('The existing file was kept. Choose a new location or convert again.');
      return;
    }
    saved = true;
    status('Word document saved. Review it before submitting.', 'success');
    warnings(result.warnings);
  } finally {
    elements.progress.hidden = true;
    if (!saved) await api.abort(id).catch(() => {});
  }
});
elements.open.onclick = () => action(async () => { check(await api.openFolder(selected.id)); });

elements.drop.addEventListener('dragover', event => {
  if (!busy && event.dataTransfer.types.includes('Files')) elements.drop.classList.add('active');
});
elements.drop.addEventListener('dragleave', event => {
  if (!elements.drop.contains(event.relatedTarget)) elements.drop.classList.remove('active');
});
elements.drop.addEventListener('drop', () => elements.drop.classList.remove('active'));

api.onDrop((stage, result) => {
  if (stage === 'start') {
    if (busy) return false;
    busy = true;
    refresh();
    return true;
  }
  busy = false;
  if (result.error) status(result.error, 'error');
  else setSelection(result);
  refresh();
});
refresh();
