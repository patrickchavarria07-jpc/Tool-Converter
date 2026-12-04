const types = { docx: 'Word', xlsx: 'Excel', pptx: 'PowerPoint' };
const labels = { microsoft: 'Microsoft Office', libreoffice: 'LibreOffice' };

export function initOfficeTool(lockTools) {
  const api = window.officeDocuments;
  const get = name => document.getElementById('office-' + name);
  const engine = get('engine');
  const drop = get('drop');
  let detected;
  let input;
  let output;
  let retry;
  let diagnostics;
  let busy = false;

  function suitable(preference) {
    if (!detected || !input) return false;
    const office = detected.microsoft[types[input.type].toLowerCase()];
    return preference === 'microsoft' ? office : preference === 'libreoffice' ? detected.libreoffice : office || detected.libreoffice;
  }

  function refresh() {
    get('browse').disabled = busy;
    get('clear').disabled = busy || !input;
    get('options').disabled = busy;
    get('locate').hidden = !!detected?.libreoffice;
    get('convert').disabled = busy || !suitable(engine.value);
    get('input').textContent = input ? input.name + ' · ' + types[input.type] : 'No document selected';
    get('excel-note').hidden = input?.type !== 'xlsx';
    get('open').hidden = !output;
    get('open').disabled = busy;
    get('output').hidden = !output;
    get('output').textContent = output?.displayPath || '';
    get('retry').hidden = !retry;
    get('retry').disabled = busy;
    get('retry').textContent = retry ? 'Retry with ' + labels[retry] : '';
    get('diagnostics').hidden = !diagnostics;
    get('diagnostic-text').textContent = diagnostics || '';
    if (!detected) {
      get('availability').textContent = 'Checking local installations…';
      return;
    }
    const components = Object.values(types).map(type =>
      type + (detected.microsoft[type.toLowerCase()] ? ' available' : ' unavailable'));
    let message = components.join(' · ') + ' · LibreOffice ' + (detected.libreoffice ? 'available' : 'unavailable') + '.';
    if (input && !suitable(engine.value)) {
      message += engine.value === 'automatic'
        ? ' This file needs Microsoft ' + types[input.type] + ' or LibreOffice.'
        : ' Choose an available engine for this file.';
    } else if (input && engine.value === 'automatic') {
      message += ' Automatic will use ' + (detected.microsoft[types[input.type].toLowerCase()] ? labels.microsoft : labels.libreoffice) + '.';
    }
    get('availability').textContent = message;
  }

  function status(message, kind = '') {
    get('status').textContent = message;
    get('status').dataset.kind = kind;
  }

  function check(result) {
    if (result?.error) throw new Error(result.error);
    return result;
  }

  function lock(value) {
    busy = value;
    lockTools(value);
    refresh();
  }

  async function action(work, alreadyLocked = false) {
    if (busy && !alreadyLocked) return;
    if (!alreadyLocked) lock(true);
    try {
      await work();
    } catch (error) {
      status(error.message || 'Office export failed.', 'error');
    } finally {
      get('progress').hidden = true;
      lock(false);
    }
  }

  function selected(result) {
    if (!result) return;
    input = result;
    output = undefined;
    diagnostics = undefined;
    retry = undefined;
    status('Choose an engine and convert.');
  }

  async function run(preference) {
    retry = undefined;
    output = undefined;
    diagnostics = undefined;
    get('progress').hidden = false;
    status('Checking installed engines…');
    const result = check(await api.convert(input.id, preference));
    if (!result || result.canceled) {
      status(result?.canceled ? 'The existing PDF was kept.' : 'Export canceled.');
      return;
    }
    if (result.id) output = result;
    retry = result.retry;
    diagnostics = result.diagnostics;
    const message = result.problem || result.warning || 'PDF saved with ' + result.engine + '.';
    status([message, result.cleanup, retry ? 'A different engine can produce different formatting.' : '']
      .filter(Boolean).join('\n'), result.problem ? 'error' : result.warning || result.cleanup ? 'warning' : 'success');
  }

  get('browse').onclick = () => action(async () => selected(check(await api.browse())));
  get('clear').onclick = () => action(async () => {
    check(await api.clear(input.id));
    input = undefined;
    output = undefined;
    diagnostics = undefined;
    retry = undefined;
    status('Choose a document to get started.');
  });
  get('locate').onclick = () => action(async () => {
    const result = check(await api.locate());
    if (result) {
      detected = result;
      status('LibreOffice is available.');
    }
  });
  get('convert').onclick = () => action(() => run(engine.value));
  get('retry').onclick = () => action(() => {
    engine.value = retry;
    return run(retry);
  });
  get('open').onclick = () => action(async () => check(await api.openFolder(output.id)));
  engine.onchange = () => { retry = undefined; refresh(); };
  api.onProgress(message => { if (busy) status(message); });
  drop.addEventListener('dragover', event => {
    if (!busy && event.dataTransfer.types.includes('Files')) drop.classList.add('active');
  });
  drop.addEventListener('dragleave', event => {
    if (!drop.contains(event.relatedTarget)) drop.classList.remove('active');
  });
  drop.addEventListener('drop', () => drop.classList.remove('active'));
  api.onDrop((stage, result) => {
    if (stage === 'start') {
      if (busy) return false;
      lock(true);
      return true;
    }
    void action(() => selected(check(result)), true);
  });
  refresh();

  return {
    activate() {
      return action(async () => {
        try {
          detected = check(await api.detect());
        } catch (error) {
          detected = { microsoft: {}, libreoffice: false };
          throw error;
        }
      });
    },
  };
}
