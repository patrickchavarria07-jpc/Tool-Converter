const MAX_TEXT_LENGTH = 100_000;

export function initTextTool(setBusy) {
  const api = window.textDocuments;
  const get = name => document.getElementById('text-' + name);
  const editor = get('editor');
  const drop = get('drop');
  const browse = get('browse');
  const clear = get('clear');
  const exportButton = get('export');
  const open = get('open');
  let source;
  let output;
  let exportedText = '';
  let reportedDirty = false;
  let busy = false;

  function dirty() {
    return editor.value.length > 0 && editor.value !== exportedText;
  }

  function refresh() {
    const changed = dirty();
    if (changed !== reportedDirty) {
      reportedDirty = changed;
      api.markDraft(changed);
    }
    let count = 0;
    for (const character of editor.value) count++;
    get('count').textContent = count.toLocaleString() + (count === 1 ? ' character' : ' characters');
    const filename = get('file');
    filename.hidden = !source;
    filename.textContent = source ? 'Loaded from ' + source.name : '';
    editor.disabled = busy;
    browse.disabled = busy;
    clear.disabled = busy || !editor.value.length;
    exportButton.disabled = busy;
    get('options').disabled = busy;
    open.hidden = !output;
    open.disabled = busy;
    const location = get('output');
    location.hidden = !output;
    location.textContent = output?.displayPath || '';
  }

  function status(message, kind = '') {
    get('status').textContent = message;
    get('status').dataset.kind = kind;
  }

  function lock(value) {
    busy = value;
    setBusy(value);
    refresh();
  }

  async function action(work, alreadyLocked = false) {
    if (busy && !alreadyLocked) return;
    if (!alreadyLocked) lock(true);
    try {
      return await work();
    } catch (error) {
      status(error.message || 'The text operation could not be completed.', 'error');
      return false;
    } finally {
      get('progress').hidden = true;
      lock(false);
    }
  }

  function check(result) {
    if (result?.error) throw new Error(result.error);
    return result;
  }

  function accept(result) {
    if (!result) return;
    source = { id: result.id, name: result.name };
    editor.value = result.text;
    exportedText = '';
    output = undefined;
    status('TXT loaded. You can edit the text before exporting.');
  }

  function reset() {
    editor.value = '';
    source = undefined;
    exportedText = '';
    output = undefined;
    status('Type or paste text, or load a TXT file up to 400 KB.');
  }

  const lengthError = 'Text is limited to 100,000 UTF-16 units. Use a shorter document.';
  function exceedsLimit(inserted) {
    const selected = editor.selectionEnd - editor.selectionStart;
    return editor.value.length - selected + inserted.length > MAX_TEXT_LENGTH;
  }
  editor.addEventListener('paste', event => {
    const text = event.clipboardData?.getData('text/plain');
    if (text && exceedsLimit(text.replace(/\r\n?/g, '\n'))) {
      event.preventDefault();
      status(lengthError, 'error');
    }
  });
  editor.addEventListener('beforeinput', event => {
    if (event.cancelable && event.data && exceedsLimit(event.data)) {
      event.preventDefault();
      status(lengthError, 'error');
    }
  });
  editor.oninput = () => {
    if (editor.value.length > MAX_TEXT_LENGTH) status(lengthError, 'error');
    else status('Ready to export when your text is complete.');
    refresh();
  };
  browse.onclick = () => action(async () => accept(check(await api.browse())));
  clear.onclick = async () => {
    const cleared = await action(async () => {
      if (!check(await api.confirmDiscard('clear')).discard) return false;
      reset();
      return true;
    });
    if (cleared) editor.focus();
  };

  exportButton.onclick = () => action(async () => {
    const value = editor.value;
    if (!value.trim()) throw new Error('Enter or load some text before exporting.');
    const options = {
      format: get('format').value,
      paper: get('paper').value,
      orientation: get('orientation').value,
      margin: get('margin').value,
      size: Number(get('size').value),
      alignment: get('alignment').value,
      spacing: Number(get('spacing').value),
    };
    status('Preparing the document…');
    get('progress').hidden = false;
    const result = check(await api.exportDocument(source?.id ?? null, value, options));
    if (!result || result.canceled) {
      status(result?.canceled ? 'The existing file was kept.' : 'Export canceled.');
      return;
    }
    output = result;
    exportedText = value;
    status(options.format === 'pdf' ? 'PDF saved.' : 'Word document saved.', 'success');
  });
  open.onclick = () => action(async () => check(await api.openFolder(output.id)));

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
    void action(() => accept(check(result)), true);
  });
  refresh();

  return {
    async canLeave() {
      if (!dirty()) return true;
      return action(async () => {
        if (!check(await api.confirmDiscard('leave')).discard) return false;
        reset();
        return true;
      });
    },
  };
}
