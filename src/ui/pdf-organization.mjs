import { pageRange } from '/conversion/page-range.mjs';

function checked(result) {
  if (result?.error) throw new Error(result.error);
  return result;
}

function normalized(pages) {
  const ranges = [];
  for (const page of pages) {
    const previous = ranges.at(-1);
    if (previous && previous[1] + 1 === page) previous[1] = page;
    else ranges.push([page, page]);
  }
  return ranges.map(([first, last]) => first === last ? String(first) : `${first}-${last}`).join(', ');
}

export function initOrganizationTools(setToolBusy) {
  const api = window.pdfOrganization;
  let progressHandler;
  api.onProgress(update => progressHandler?.(update));

  for (const mode of ['merge', 'extract', 'rotate']) {
    const panel = document.getElementById('tool-' + mode);
    const template = document.getElementById('organization-template');
    panel.append(template.content.cloneNode(true));
    const controls = new Map();
    for (const element of panel.querySelectorAll('[data-role]')) {
      const name = element.dataset.role;
      element.id = name === 'drop' ? 'org-drop-' + mode : mode + '-' + name;
      controls.set(name, element);
    }
    setup(mode, controls, progress => { progressHandler = progress; });
  }

  function setup(tool, controls, setProgressHandler) {
    const get = name => controls.get(name);
    const merge = tool === 'merge';
    const rotate = tool === 'rotate';
    const files = [];
    let busy = false;
    let output;

    const drop = get('drop');
    const list = get('files');
    const browse = get('browse');
    const options = get('options');
    const range = get('range');
    const modeSelect = get('mode');
    const scope = get('scope');
    const angle = get('angle');
    const run = get('run');
    const preview = get('preview');
    const images = get('previews');
    const open = get('open');
    const meter = get('progress');

    get('drop-title').textContent = merge ? 'Drop PDFs here' : 'Drop a PDF here';
    get('drop-limit').textContent = merge ? 'Up to 20 PDFs · 100 MB and 500 pages total' : 'One PDF · Up to 25 MB and 500 pages';
    browse.textContent = merge ? 'Browse PDFs' : 'Browse PDF';
    get('mode-label').hidden = tool !== 'extract';
    get('scope-label').hidden = !rotate;
    get('angle-label').hidden = !rotate;
    options.hidden = merge;
    preview.hidden = !rotate;

    function operation() {
      return tool === 'extract' ? modeSelect.value : tool;
    }

    function rangeText() {
      return operation() === 'extract' || (rotate && scope.value === 'range') ? range.value : null;
    }

    function selection() {
      if (merge || !files.length) return {};
      try {
        return { pages: pageRange(rangeText(), files[0].pages) };
      } catch (error) {
        return { problem: error.message };
      }
    }

    function refresh() {
      const { pages, problem } = selection();
      const useRange = rangeText() !== null;
      get('range-label').hidden = !useRange;
      range.setAttribute('aria-invalid', !!problem && !!range.value);
      get('selection-summary').textContent = merge ? ''
        : pages ? `Selected pages: ${normalized(pages)} (${pages.length} total)`
          : problem || 'Choose a PDF to see the selected pages.';
      browse.disabled = busy;
      options.disabled = busy;
      list.hidden = !files.length;
      for (const button of list.querySelectorAll('button')) button.disabled = busy || button.dataset.edge === 'true';
      run.disabled = busy || (merge ? files.length < 2 : !pages);
      run.textContent = {
        merge: 'Save Merged PDF',
        split: 'Split to Folder',
        extract: 'Save Extracted PDF',
        rotate: 'Save Rotated PDF',
      }[operation()];
      preview.disabled = busy || !pages;
      open.hidden = !output;
      open.disabled = busy;
      const location = get('output');
      location.hidden = !output;
      location.textContent = output?.displayPath || '';
      const featureNote = get('feature-note');
      const features = [...new Set(files.flatMap(file => file.warnings))];
      featureNote.hidden = !features.length;
      featureNote.textContent = features.length
        ? 'Detected features may be affected: ' + features.join(', ') + '.'
        : '';
    }

    function status(text, kind = '') {
      get('status').textContent = text;
      get('status').dataset.kind = kind;
    }

    function progress({ message, value, total }) {
      meter.hidden = false;
      if (total) {
        meter.max = total;
        meter.value = value;
      } else {
        meter.removeAttribute('value');
      }
      status(message);
    }

    function lock(value) {
      busy = value;
      setToolBusy(value);
      refresh();
    }

    async function action(work, alreadyLocked = false) {
      if (busy && !alreadyLocked) return;
      if (!alreadyLocked) lock(true);
      try {
        await work();
      } catch (error) {
        status(error.message || 'The PDF operation could not be completed.', 'error');
      } finally {
        meter.hidden = true;
        lock(false);
      }
    }

    function clearPreview() {
      images.replaceChildren();
      images.hidden = true;
    }

    function showList() {
      list.replaceChildren(...files.map((file, index) => {
        const row = document.createElement('li');
        const title = document.createElement('span');
        title.className = 'pdf-file';
        title.textContent = `${merge ? (index + 1) + '. ' : ''}${file.name} · ${file.pages} page(s)`;
        const actions = document.createElement('div');
        actions.className = 'pdf-actions';
        const choices = merge ? [['Move Up', -1], ['Move Down', 1], ['Remove', 0]] : [['Remove', 0]];
        for (const [label, step] of choices) {
          const button = document.createElement('button');
          const target = index + step;
          button.type = 'button';
          button.textContent = label;
          button.setAttribute('aria-label', label + ' ' + file.name);
          button.dataset.edge = String(target < 0 || target >= files.length);
          button.onclick = () => action(async () => {
            if (step) [files[index], files[target]] = [files[target], files[index]];
            else {
              checked(await api.remove(tool, file.id));
              files.splice(index, 1);
            }
            output = undefined;
            clearPreview();
            showList();
            status(listStatus());
          }).then(() => {
            const focusRow = list.children[Math.min(target, list.children.length - 1)];
            const preferred = [...(focusRow?.querySelectorAll('button') || [])]
              .find(candidate => candidate.textContent === label && !candidate.disabled);
            (preferred || focusRow?.querySelector('button:not(:disabled)') || browse).focus();
          });
          actions.append(button);
        }
        row.append(title, actions);
        return row;
      }));
    }

    function listStatus() {
      if (merge) {
        const total = files.reduce((sum, file) => sum + file.pages, 0);
        return files.length < 2 ? 'Add at least two PDFs to merge.' : `${files.length} PDFs · ${total} pages in merge order.`;
      }
      return files.length ? 'Choose the pages for this operation.' : 'Choose a PDF to get started.';
    }

    function accept(result) {
      if (!result) return;
      if (result.added.length) {
        if (!merge) files.length = 0;
        files.push(...result.added);
        output = undefined;
        clearPreview();
        showList();
      }
      const errors = result.errors.slice(0, 5);
      if (result.errors.length > 5) errors.push(`${result.errors.length - 5} more PDFs could not be added.`);
      status([listStatus(), ...errors].join('\n'), errors.length ? 'error' : '');
    }

    browse.onclick = () => action(async () => {
      progress({ message: 'Choosing and checking PDFs…' });
      accept(checked(await api.browse(tool)));
    });
    drop.addEventListener('dragover', event => {
      if (!busy && event.dataTransfer.types.includes('Files')) drop.classList.add('active');
    });
    drop.addEventListener('dragleave', event => {
      if (!drop.contains(event.relatedTarget)) drop.classList.remove('active');
    });
    drop.addEventListener('drop', () => drop.classList.remove('active'));
    api.onDrop(tool, (stage, result) => {
      if (stage === 'start') {
        if (busy) return false;
        lock(true);
        progress({ message: 'Checking PDFs…' });
        return true;
      }
      void action(() => accept(checked(result)), true);
    });

    function settingsChanged() {
      clearPreview();
      refresh();
    }
    range.oninput = modeSelect.onchange = scope.onchange = angle.onchange = settingsChanged;
    preview.onclick = () => action(async () => {
      progress({ message: 'Rendering up to three small previews…' });
      const { bytes } = checked(await api.preview(files[0].id));
      const { rotationPreviews } = await import('/conversion/rotation-preview.mjs');
      let previews;
      try {
        previews = await rotationPreviews(bytes, selection().pages, Number(angle.value));
      } catch {
        throw new Error('Could not render a preview. The PDF can still be saved if its pages can be rotated.');
      }
      images.replaceChildren(...previews.map(({ number, image }) => {
        const figure = document.createElement('figure');
        const img = document.createElement('img');
        img.src = image;
        img.alt = 'Rotation preview of page ' + number;
        const caption = document.createElement('figcaption');
        caption.textContent = 'Page ' + number;
        figure.append(img, caption);
        return figure;
      }));
      images.hidden = false;
      status(`Showing ${previews.length} affected page preview(s).`);
    });

    run.onclick = () => action(async () => {
      const split = operation() === 'split';
      setProgressHandler(progress);
      progress({ message: split ? 'Choose the output folder…' : 'Choose where to save the PDF…' });
      try {
        const result = checked(await api.run(operation(), files.map(file => file.id), rangeText(),
          rotate ? Number(angle.value) : null));
        if (!result || result.canceled) {
          status(result?.canceled ? 'The existing file was kept.' : 'Save canceled.');
          return;
        }
        output = result.id ? result : undefined;
        if (result.problem) {
          status(result.problem + (result.count ? ` ${result.count} page PDF(s) were already saved.` : ' No PDFs were saved.'), 'error');
        } else {
          status(split ? `Saved ${result.count} individual page PDF(s).` : 'PDF saved.', 'success');
        }
      } finally {
        setProgressHandler(undefined);
      }
    });
    open.onclick = () => action(async () => checked(await api.openFolder(output.id)));
    status(listStatus());
    refresh();
  }
}
