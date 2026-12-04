const byId = id => document.getElementById(id);

function checked(result) {
  if (result?.error) throw new Error(result.error);
  return result;
}

function toolPanel(name, setBusy, refresh) {
  const feedback = byId(name + '-status');
  const meter = byId(name + '-progress');
  let busy = false;

  function status(message, kind = '') {
    feedback.textContent = message;
    feedback.dataset.kind = kind;
  }

  function progress(message, value, total) {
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
    setBusy(value);
    refresh(value);
  }

  async function run(work, alreadyLocked = false) {
    if (busy && !alreadyLocked) return;
    if (!alreadyLocked) lock(true);
    try {
      await work();
    } catch (error) {
      status(error.message || 'Something went wrong. Try again.', 'error');
    } finally {
      meter.hidden = true;
      lock(false);
    }
  }

  function connectDrop(drop, api, accept) {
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
      void run(() => accept(checked(result)), true);
    });
  }

  return { status, progress, run, connectDrop };
}

function initPack(setBusy) {
  const api = window.imageTools.pack;
  const list = byId('image-list');
  const size = byId('pack-size');
  const browse = byId('pack-browse');
  const choose = byId('pack-choose');
  const convert = byId('pack-convert');
  const open = byId('pack-open');
  const images = [];
  let destination;
  let saved = false;
  const panel = toolPanel('pack', setBusy, refresh);

  function refresh(busy) {
    const fit = size.value === 'fit';
    byId('pack-orientation-label').hidden = fit;
    byId('fit-note').hidden = !fit;
    byId('pack-options').disabled = busy;
    browse.disabled = busy;
    choose.disabled = busy || !images.length;
    convert.disabled = busy || !images.length || !destination;
    open.hidden = !saved;
    open.disabled = busy;
    byId('pack-destination').textContent = destination?.displayPath || 'No output location chosen';
    list.hidden = !images.length;
    for (const button of list.querySelectorAll('button')) {
      button.disabled = busy || button.dataset.atEdge === 'true';
    }
  }

  function renderList() {
    list.replaceChildren(...images.map((image, index) => {
      const item = document.createElement('li');
      const thumbnail = document.createElement('img');
      thumbnail.src = image.thumbnail;
      thumbnail.alt = '';
      const filename = document.createElement('span');
      filename.className = 'image-name';
      filename.textContent = `${index + 1}. ${image.name}`;
      const actions = document.createElement('div');
      actions.className = 'image-actions';
      for (const [label, step] of [['Move Up', -1], ['Move Down', 1], ['Remove', 0]]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        button.setAttribute('aria-label', `${label} ${image.name}`);
        const target = index + step;
        button.dataset.atEdge = String(target < 0 || target >= images.length);
        button.onclick = () => panel.run(async () => {
          if (step) [images[index], images[target]] = [images[target], images[index]];
          else {
            checked(await api.remove(image.id));
            images.splice(index, 1);
          }
          saved = false;
          renderList();
          panel.status(images.length ? `${images.length} image(s) in page order.` : 'Add JPG or PNG images to get started.');
        }).then(() => {
          const row = list.children[Math.min(target, list.children.length - 1)];
          const preferred = [...(row?.querySelectorAll('button') || [])]
            .find(candidate => candidate.textContent === label && !candidate.disabled);
          (preferred || row?.querySelector('button:not(:disabled)') || browse).focus();
        });
        actions.append(button);
      }
      item.append(thumbnail, filename, actions);
      return item;
    }));
  }

  async function accept(result) {
    if (!result) return;
    const errors = [...result.errors];
    for (const image of result.added) {
      try {
        const { bytes } = checked(await api.preview(image.id));
        image.thumbnail = await makeThumbnail(bytes, image.format);
        images.push(image);
        saved = false;
      } catch {
        await api.remove(image.id);
        errors.push(`Could not preview “${image.name}”. The image may be damaged or unsupported.`);
      }
    }
    renderList();
    const message = `${images.length} image(s) in page order.`;
    panel.status(errors.length ? [message, ...errors.slice(0, 4),
      ...(errors.length > 4 ? [`${errors.length - 4} more image(s) could not be added.`] : [])].join('\n') : message,
    errors.length ? 'error' : '');
  }

  size.onchange = () => refresh(false);
  browse.onclick = () => panel.run(async () => accept(checked(await api.browse())));
  choose.onclick = () => panel.run(async () => {
    const result = checked(await api.chooseOutput());
    if (result) {
      destination = result;
      saved = false;
      panel.status('Ready to convert.');
    }
  });
  convert.onclick = () => panel.run(async () => {
    const { id } = destination;
    saved = false;
    try {
      checked(await api.start(id, images.map(image => image.id)));
      const { startImagePdf } = await import('/conversion/start-image-pdf.mjs');
      const options = {
        size: size.value,
        orientation: byId('pack-orientation').value,
        margin: byId('pack-margin').value,
      };
      const bytes = await startImagePdf(images, async image => checked(await api.read(id, image)), options, panel.progress);
      panel.progress('Saving the PDF…');
      const result = checked(await api.save(id, bytes));
      saved = result.saved === true;
      panel.status(saved ? `PDF saved with ${images.length} page(s).` : 'The existing file was kept.',
        saved ? 'success' : '');
    } finally {
      if (!saved) await api.abort(id).catch(() => {});
    }
  });
  open.onclick = () => panel.run(async () => checked(await api.openFolder(destination.id)));
  panel.connectDrop(byId('image-drop'), api, accept);
  refresh(false);
}

async function makeThumbnail(bytes, format) {
  const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/' + format }));
  const canvas = document.createElement('canvas');
  try {
    const scale = Math.min(1, 96 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d', { alpha: false });
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}

function initPages(setBusy) {
  const api = window.imageTools.pages;
  const browse = byId('pages-browse');
  const clear = byId('pages-clear');
  const choose = byId('pages-choose');
  const convert = byId('pages-convert');
  const open = byId('pages-open');
  const selection = byId('pages-selection');
  const range = byId('pages-range');
  const format = byId('pages-format');
  const quality = byId('pages-quality');
  const output = byId('pages-output');
  let pdf;
  let parent;
  let exportedFolder;
  const panel = toolPanel('pages', setBusy, refresh);

  function refresh(busy) {
    byId('pages-range-label').hidden = selection.value !== 'range';
    byId('pages-quality-label').hidden = format.value !== 'jpg';
    byId('pages-quality-value').value = quality.value + '%';
    byId('pages-options').disabled = busy;
    browse.disabled = busy;
    clear.disabled = busy || !pdf;
    choose.disabled = busy || !pdf;
    convert.disabled = busy || !parent;
    open.hidden = !exportedFolder;
    open.disabled = busy;
    byId('pages-input').textContent = pdf ? `${pdf.name} · ${formatSize(pdf.size)}` : 'No PDF selected';
    byId('pages-destination').textContent = parent || 'No output folder chosen';
    output.hidden = !exportedFolder;
    output.textContent = exportedFolder || '';
  }

  function setPdf(result) {
    pdf = result;
    parent = undefined;
    exportedFolder = undefined;
    panel.status(pdf ? 'Choose a folder for the exported images.' : 'Choose a PDF to get started.');
  }

  browse.onclick = () => panel.run(async () => {
    const result = checked(await api.browse());
    if (result) setPdf(result);
  });
  clear.onclick = () => panel.run(async () => {
    checked(await api.clear(pdf.id));
    setPdf(undefined);
  });
  choose.onclick = () => panel.run(async () => {
    const result = checked(await api.chooseFolder(pdf.id));
    if (result) {
      parent = result.displayPath;
      panel.status('Ready to export. A new subfolder will be created.');
    }
  });
  selection.onchange = format.onchange = quality.oninput = () => refresh(false);
  convert.onclick = () => panel.run(async () => {
    const { id } = pdf;
    const options = {
      range: selection.value === 'range' ? range.value : null,
      format: format.value,
      dpi: Number(byId('pages-dpi').value),
      quality: Number(quality.value),
    };
    exportedFolder = undefined;
    let began = false;
    let count = 0;
    let problem;
    try {
      const { bytes } = checked(await api.start(id, options.format));
      began = true;
      const { exportPdfImages } = await import('/conversion/pdf-to-images.mjs');
      await exportPdfImages(bytes, options,
        async pages => checked(await api.plan(id, pages)),
        async (page, image) => { count = checked(await api.write(id, page, image)).count; },
        panel.progress);
    } catch (error) {
      problem = error.message;
    } finally {
      if (began) {
        try {
          const result = checked(await api.finish(id));
          count = result.count;
          exportedFolder = result.displayPath;
        } catch (error) {
          problem ||= error.message;
        }
      }
    }
    if (problem) {
      panel.status(`${problem} ${count ? `${count} page(s) were already exported.` : 'No pages were exported.'}`, 'error');
    } else {
      panel.status(`Exported ${count} page(s).`, 'success');
    }
  });
  open.onclick = () => panel.run(async () => checked(await api.openFolder(pdf.id)));
  panel.connectDrop(byId('page-drop'), api, setPdf);
  refresh(false);
}

function formatSize(bytes) {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${(bytes / 1000).toFixed(1)} KB`;
  return `${(bytes / 1_000_000).toFixed(2)} MB`;
}

export function initImageTools(setBusy) {
  initPack(setBusy);
  initPages(setBusy);
}
