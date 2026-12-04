// Browser wiring for the customer tools. The pure ID-photo logic lives in
// id-photo.js (loaded first); `stem` is shared and also used by the Node tests.

function stem(file) {
  return file.name.replace(/\.[^.]+$/, '') || 'inkweld';
}

if (typeof document !== 'undefined') {
  const byId = id => document.getElementById(id);
  const cdn = 'https://cdn.jsdelivr.net/npm/';
  const pdfBase = cdn + 'pdfjs-dist@5.4.624/';
  const tasksVisionBase = cdn + '@mediapipe/tasks-vision@1.2.3/';
  // Model files are pinned to a version (not `latest`) so they cannot change underneath us.
  const modelBase = 'https://storage.googleapis.com/mediapipe-models/';
  const selfieModel = modelBase + 'image_segmenter/selfie_segmenter/float16/1/selfie_segmenter.tflite';
  const faceModel = modelBase + 'face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite';
  const maxFileBytes = 25 * 1024 * 1024;

  function status(element, message, error = false) {
    element.textContent = message;
    element.toggleAttribute('data-error', error);
  }

  function setupDropzone(type, process) {
    const drop = byId(type + '-drop');
    const input = byId(type + '-file');
    const choose = byId(type + '-choose');
    const feedback = byId(type + '-status');

    async function select(files) {
      if (!files.length || choose.disabled) return;
      if (files.length !== 1) {
        status(feedback, 'Choose one file at a time.', true);
        return;
      }
      choose.disabled = true;
      try {
        if (files[0].size > maxFileBytes) throw new Error('Choose a file smaller than 25 MB.');
        await process(files[0], feedback);
      } catch (error) {
        status(feedback, error.message || 'This file could not be processed.', true);
      } finally {
        choose.disabled = false;
      }
    }

    choose.addEventListener('click', () => input.click());
    input.addEventListener('change', () => {
      select(input.files);
      input.value = '';
    });
    drop.addEventListener('dragover', event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = choose.disabled ? 'none' : 'copy';
      drop.setAttribute('data-dragging', '');
    });
    drop.addEventListener('dragleave', event => {
      if (!drop.contains(event.relatedTarget)) drop.removeAttribute('data-dragging');
    });
    drop.addEventListener('drop', event => {
      event.preventDefault();
      drop.removeAttribute('data-dragging');
      select(event.dataTransfer.files);
    });
  }

  // Prevent an accidental file drop elsewhere on the page from replacing it.
  for (const type of ['dragover', 'drop']) {
    window.addEventListener(type, event => {
      if (event.dataTransfer.types.includes('Files')) event.preventDefault();
    });
  }

  const wordDownload = byId('pdf-download');
  let wordUrl;

  async function convertPdf(file, feedback) {
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
      throw new Error('Choose a PDF file.');
    }
    wordDownload.hidden = true;
    if (wordUrl) URL.revokeObjectURL(wordUrl);
    status(feedback, 'Loading the PDF converter…');
    let libraries;
    try {
      libraries = await Promise.all([
        import(pdfBase + 'build/pdf.min.mjs'),
        import(cdn + 'docx@9.5.1/+esm'),
      ]);
    } catch {
      throw new Error('Could not load the PDF converter. Check your internet connection and try again.');
    }
    const [pdf, docx] = libraries;
    pdf.GlobalWorkerOptions.workerSrc = pdfBase + 'build/pdf.worker.min.mjs';
    const loading = pdf.getDocument({
      data: await file.arrayBuffer(),
      cMapUrl: pdfBase + 'cmaps/',
      cMapPacked: true,
      standardFontDataUrl: pdfBase + 'standard_fonts/',
      wasmUrl: pdfBase + 'wasm/',
      fontExtraProperties: true,
    });
    const sections = [];
    let skipped = 0;
    try {
      const document = await loading.promise;
      for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
        status(feedback, `Rebuilding page ${pageNumber} of ${document.numPages}…`);
        const page = await document.getPage(pageNumber);
        try {
          const { section, hasText, hasImages } = await pdfWordLayout.pageSection(page, pdf, docx);
          sections.push(section);
          if (!hasText && !hasImages) skipped++;
        } finally {
          page.cleanup();
        }
      }
    } catch (error) {
      if (error.name === 'PasswordException') throw new Error('Choose an unlocked copy of this PDF.');
      if (error.name === 'InvalidPDFException') throw new Error('This PDF could not be read. Try another copy.');
      throw new Error('Could not read the PDF. Try another file or reload the page.');
    } finally {
      await loading.destroy().catch(() => {});
    }
    if (sections.length === skipped) throw new Error('This PDF has no selectable text or images that can be copied.');

    const word = new docx.Document({ sections });
    wordUrl = URL.createObjectURL(await docx.Packer.toBlob(word));
    wordDownload.href = wordUrl;
    wordDownload.download = stem(file) + '.docx';
    wordDownload.hidden = false;
    status(feedback, skipped
      ? `Word document ready. Pages without selectable text or images were left blank (${skipped}).`
      : 'Your Word document is ready. Review the layout before printing.');
  }
  // ---------------------------------------------------------------------------
  // White-background ID photo

  // MediaPipe Tasks: one WASM fileset shared by the selfie segmenter and the
  // face detector. Each task tries the GPU delegate first, then falls back to
  // the CPU delegate when WebGL is unavailable. Everything is cached.
  let visionPromise;
  function loadVision() {
    visionPromise ??= (async () => {
      const vision = await import(tasksVisionBase + '+esm');
      const fileset = await vision.FilesetResolver.forVisionTasks(tasksVisionBase + 'wasm');
      return { vision, fileset };
    })().catch(error => {
      visionPromise = undefined;
      throw error;
    });
    return visionPromise;
  }

  async function createVisionTask(taskName, options) {
    const { vision, fileset } = await loadVision();
    const withDelegate = delegate => ({ ...options, baseOptions: { ...options.baseOptions, delegate } });
    try {
      return await vision[taskName].createFromOptions(fileset, withDelegate('GPU'));
    } catch (error) {
      console.warn(`[photo] ${taskName}: GPU delegate unavailable, using CPU.`, error);
      return vision[taskName].createFromOptions(fileset, withDelegate('CPU'));
    }
  }

  let segmenterPromise;
  function loadSegmentation() {
    segmenterPromise ??= createVisionTask('ImageSegmenter', {
      baseOptions: { modelAssetPath: selfieModel },
      runningMode: 'IMAGE',
      outputConfidenceMasks: true,
    }).catch(error => {
      segmenterPromise = undefined;
      console.error('[photo] Could not load the background model.', error);
      throw new Error('Could not load the photo tool. Check your internet connection and try again.');
    });
    return segmenterPromise;
  }

  // Face detection only improves the result (auto-centering and warnings), so
  // failing to load it is not fatal: resolve to null and carry on without it.
  let detectorPromise;
  function loadFaceDetector() {
    detectorPromise ??= createVisionTask('FaceDetector', {
      baseOptions: { modelAssetPath: faceModel },
      runningMode: 'IMAGE',
      minDetectionConfidence: 0.5,
    }).catch(error => {
      detectorPromise = undefined;
      console.warn('[photo] Face detection unavailable.', error);
      return null;
    });
    return detectorPromise;
  }

  // Replace the background with white. The model's mask is soft and blocky and
  // can include bits of the room, so it is cleaned up against a copy of the
  // photo at most `matteSide` px wide (see idPhoto.refineMatte), then applied
  // to the full-size photo with the old background's colour removed from the
  // soft edges. `face` (optional) marks which region is the customer.
  // Returns the person coverage.
  const matteSide = 1024;
  function compositeOverWhite(source, target, mask, face) {
    const probabilities = mask.getAsFloat32Array();
    const { width, height } = source;
    const scale = Math.min(1, matteSide / Math.max(width, height));
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    const guide = document.createElement('canvas');
    guide.width = w;
    guide.height = h;
    const guideContext = guide.getContext('2d', { willReadFrequently: true });
    guideContext.imageSmoothingQuality = 'high';
    guideContext.drawImage(source, 0, 0, w, h);
    const small = guideContext.getImageData(0, 0, w, h).data;
    guide.width = guide.height = 0;

    const personMask = idPhoto.resizeChannel(probabilities, mask.width, mask.height, w, h);
    const seed = face ? { x: face.centerX * w / width, y: face.eyeY * h / height } : null;
    const alpha = idPhoto.refineMatte(small, personMask, w, h, seed);
    const background = idPhoto.estimateBackground(small, alpha, w, h, Math.max(4, Math.round(Math.max(w, h) / 40)));

    const context = target.getContext('2d', { willReadFrequently: true });
    context.drawImage(source, 0, 0);
    const pixels = context.getImageData(0, 0, width, height);
    idPhoto.compositeOnWhite(pixels.data, width, height, alpha, background, w, h);
    context.putImageData(pixels, 0, 0);
    return idPhoto.maskCoverage(probabilities);
  }

  const photoStatus = byId('photo-status');
  const checks = byId('photo-checks');
  const editor = byId('photo-editor');
  const preview = byId('photo-preview');
  const size = byId('photo-size');
  const zoom = byId('photo-zoom');
  const horizontal = byId('photo-x');
  const vertical = byId('photo-y');
  const guide = byId('photo-guide');
  const recenter = byId('photo-recenter');
  const quality = byId('photo-quality');
  const savePhoto = byId('photo-download');
  const sheetSelect = byId('photo-package');
  const sheetNote = byId('photo-sheet-note');
  const saveSheet = byId('photo-sheet-download');

  // 3000 px keeps a 3 × 3 inch print above 300 dpi with room to zoom, while
  // bounding memory on phones. Below `softDpi` we warn that prints look soft.
  const maxWorkingSide = 3000;
  const softDpi = 200;
  const minPersonCoverage = 0.02;
  let portrait;
  let photoName;
  let face = null;
  let faceWarnings = [];
  let lastZoom = 1;
  const selectedSize = () => idPhoto.sizes[Number(size.value)] || idPhoto.sizes[1];
  const selectedPackage = () => idPhoto.packages.find(entry => entry.id === sheetSelect.value);

  function cropParams(photoSize = selectedSize()) {
    return {
      sourceWidth: portrait.width,
      sourceHeight: portrait.height,
      width: photoSize.width,
      height: photoSize.height,
      dpi: idPhoto.dpi,
      zoom: Number(zoom.value),
      x: Number(horizontal.value),
      y: Number(vertical.value),
    };
  }

  function setCrop({ zoom: nextZoom = Number(zoom.value), x, y }) {
    zoom.value = String(nextZoom);
    horizontal.value = String(x);
    vertical.value = String(y);
    lastZoom = nextZoom;
  }

  function renderPhoto(photoSize, target = document.createElement('canvas')) {
    const crop = idPhoto.computeCrop(cropParams(photoSize));
    target.width = crop.outW;
    target.height = crop.outH;
    const context = target.getContext('2d');
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.fillStyle = '#fff';
    context.fillRect(0, 0, crop.outW, crop.outH);
    context.drawImage(portrait, crop.left, crop.top, crop.boxW, crop.boxH, 0, 0, crop.outW, crop.outH);
    return { canvas: target, crop };
  }

  // Preview-only overlay (never exported): the target head oval, eye line and
  // centre line, plus ticks for the smallest and largest allowed chin position.
  function drawGuide(context, photoSize, width, height) {
    const { head: [min, max], crown } = photoSize.guide;
    const top = crown * height;
    const headHeight = (min + max) / 2 * height;
    const centerX = width / 2;
    const radiusY = headHeight / 2;
    const radiusX = headHeight * 0.37;
    const line = Math.max(2, width / 150);
    context.save();
    context.lineWidth = line;
    context.strokeStyle = 'rgba(0, 119, 135, 0.9)';
    context.setLineDash([line * 3, line * 2]);
    context.beginPath();
    context.ellipse(centerX, top + radiusY, radiusX, radiusY, 0, 0, Math.PI * 2);
    context.stroke();
    context.beginPath();
    context.moveTo(centerX - radiusX * 1.5, top + radiusY);
    context.lineTo(centerX + radiusX * 1.5, top + radiusY);
    context.stroke();
    context.strokeStyle = 'rgba(0, 119, 135, 0.45)';
    context.beginPath();
    context.moveTo(centerX, 0);
    context.lineTo(centerX, height);
    context.stroke();
    context.setLineDash([]);
    context.strokeStyle = 'rgba(233, 67, 150, 0.9)';
    for (const fraction of [min, max]) {
      const y = top + fraction * height;
      context.beginPath();
      context.moveTo(centerX - radiusX * 0.5, y);
      context.lineTo(centerX + radiusX * 0.5, y);
      context.stroke();
    }
    context.restore();
  }

  function showChecks(messages) {
    checks.replaceChildren(...messages.map(message => {
      const item = document.createElement('li');
      item.textContent = message;
      return item;
    }));
    checks.hidden = !messages.length;
  }

  function updateQuality(cropDpi) {
    const low = cropDpi < softDpi;
    quality.textContent = low
      ? `Low resolution for this size (about ${Math.round(cropDpi)} dpi). Prints may look soft — zoom out, choose a smaller size, or use a sharper photo.`
      : 'Resolution is good for printing at this size.';
    quality.toggleAttribute('data-warning', low);
  }

  function updateSheetNote() {
    const entry = selectedPackage();
    const layout = entry && idPhoto.layoutSheet(entry);
    saveSheet.disabled = !layout;
    if (!layout) {
      sheetNote.textContent = '';
      return;
    }
    const { paper } = layout;
    let note = `Prints on ${paper.name} photo paper (${paper.width} × ${paper.height} in) with cut lines.`;
    if (portrait) {
      const lowest = Math.min(...entry.items.map(([slug]) => {
        const photoSize = idPhoto.sizeBySlug(slug);
        return idPhoto.cropDpi(idPhoto.computeCrop(cropParams(photoSize)), photoSize);
      }));
      if (lowest < softDpi) note += ' Some photos on this sheet may print soft at this resolution.';
    }
    sheetNote.textContent = note;
  }

  function updatePackages() {
    const previous = sheetSelect.value;
    const options = idPhoto.packagesFor(selectedSize());
    sheetSelect.innerHTML = options
      .map(entry => `<option value="${entry.id}">${entry.name} — ${entry.detail}</option>`).join('');
    if (options.some(entry => entry.id === previous)) sheetSelect.value = previous;
    updateSheetNote();
  }

  function drawCrop() {
    if (!portrait) return;
    const photoSize = selectedSize();
    const { crop } = renderPhoto(photoSize, preview);
    if (guide.checked) drawGuide(preview.getContext('2d'), photoSize, crop.outW, crop.outH);
    preview.setAttribute('aria-label', `Preview of your ${photoSize.name} ID photo on a white background`);
    updateQuality(idPhoto.cropDpi(crop, photoSize));
    updateSheetNote();
  }

  // Put the detected face inside the guide for the selected size.
  function fitToFace() {
    if (!portrait || !face) return null;
    const fit = idPhoto.fitCropToFace({
      sourceWidth: portrait.width, sourceHeight: portrait.height, size: selectedSize(), face,
    });
    setCrop(fit);
    return fit;
  }

  function refreshChecks(fit) {
    showChecks([...faceWarnings, ...(fit ? idPhoto.fitWarnings(fit, selectedSize()) : [])]);
  }

  // Phone photos store their rotation in EXIF; ask the browser to apply it.
  async function openImage(file) {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      try {
        return await createImageBitmap(file);
      } catch (error) {
        console.error('[photo] Could not decode the image.', error);
        throw new Error('This photo could not be opened. Try saving it again as a JPG or PNG.');
      }
    }
  }

  async function preparePhoto(file, feedback) {
    if (!/\.(jpe?g|png|webp)$/i.test(file.name) && !/^image\/(jpeg|png|webp)$/.test(file.type)) {
      throw new Error('Choose a JPG, PNG, or WebP photo.');
    }
    editor.hidden = true;
    portrait = undefined;
    face = null;
    faceWarnings = [];
    showChecks([]);
    status(feedback, 'Loading the photo tool…');
    const image = await openImage(file);
    const source = document.createElement('canvas');
    const scale = Math.min(1, maxWorkingSide / Math.max(image.width, image.height));
    source.width = Math.max(1, Math.round(image.width * scale));
    source.height = Math.max(1, Math.round(image.height * scale));
    try {
      const context = source.getContext('2d');
      context.imageSmoothingQuality = 'high';
      context.drawImage(image, 0, 0, source.width, source.height);
    } finally {
      image.close();
    }
    const [segmenter, detector] = await Promise.all([loadSegmentation(), loadFaceDetector()]);
    status(feedback, 'Finding the face and replacing the background…');
    let detections = null;
    if (detector) {
      try {
        detections = detector.detect(source).detections ?? [];
      } catch (error) {
        console.warn('[photo] Face detection failed.', error);
      }
    }
    ({ face, warnings: faceWarnings } = idPhoto.reviewFaces(detections, source.width, source.height));
    const result = document.createElement('canvas');
    result.width = source.width;
    result.height = source.height;
    let segmentation;
    let coverage;
    try {
      segmentation = segmenter.segment(source);
      const mask = segmentation.confidenceMasks?.[0];
      if (!mask) throw new Error('Missing segmentation result');
      coverage = compositeOverWhite(source, result, mask, face);
    } catch (error) {
      console.error('[photo] Background replacement failed.', error);
      throw new Error('Could not replace the background. Try another photo or use a browser with WebGL enabled.');
    } finally {
      segmentation?.close();
      source.width = source.height = 0;
    }
    if (coverage < minPersonCoverage) {
      result.width = result.height = 0;
      face = null;
      faceWarnings = [];
      throw new Error('We couldn’t find a person in this photo. Use a front-facing portrait of one person against a plain background.');
    }

    portrait = result;
    photoName = stem(file);
    recenter.hidden = !face;
    const fit = fitToFace();
    if (!fit) setCrop({ zoom: 1, x: 50, y: 50 });
    refreshChecks(fit);
    updatePackages();
    drawCrop();
    editor.hidden = false;
    status(feedback, face
      ? 'Background replaced and face centered. Check the crop before downloading.'
      : 'Background replaced. Adjust the crop before downloading.');
  }

  async function downloadJpeg(canvas, filename) {
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.95));
    if (!blob) throw new Error('Missing JPEG');
    const bytes = idPhoto.applyJfifDpi(new Uint8Array(await blob.arrayBuffer()));
    const url = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }

  // A print-ready sheet for a Rush ID package, at 300 dpi with thin cut lines.
  function renderSheet(entry) {
    const layout = idPhoto.layoutSheet(entry);
    const toPixels = inches => Math.round(inches * idPhoto.dpi);
    const sheet = document.createElement('canvas');
    sheet.width = toPixels(layout.width);
    sheet.height = toPixels(layout.height);
    const context = sheet.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, sheet.width, sheet.height);
    context.strokeStyle = '#b8c4ca';
    context.lineWidth = 1;
    const rendered = new Map();
    for (const placement of layout.placements) {
      if (!rendered.has(placement.slug)) {
        rendered.set(placement.slug, renderPhoto(idPhoto.sizeBySlug(placement.slug)).canvas);
      }
      const x = toPixels(placement.x);
      const y = toPixels(placement.y);
      const width = toPixels(placement.width);
      const height = toPixels(placement.height);
      context.drawImage(rendered.get(placement.slug), x, y, width, height);
      context.strokeRect(x - 0.5, y - 0.5, width + 1, height + 1);
    }
    for (const canvas of rendered.values()) canvas.width = canvas.height = 0;
    return { sheet, layout };
  }

  async function exportWith(button, work) {
    button.disabled = true;
    try {
      await work();
    } catch (error) {
      console.error('[photo] Export failed.', error);
      status(photoStatus, 'Could not export the photo. Try again.', true);
    } finally {
      button.disabled = false;
    }
  }

  // Drag to move the photo under the crop; pinch with two fingers to zoom.
  const pointers = new Map();
  let gesture = null;
  function startGesture() {
    const points = [...pointers.values()];
    gesture = points.length && portrait ? {
      params: cropParams(),
      points,
      distance: points.length > 1 ? Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y) : 0,
    } : null;
  }
  preview.addEventListener('pointerdown', event => {
    if (!portrait || pointers.size >= 2) return;
    event.preventDefault();
    preview.setPointerCapture?.(event.pointerId);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    startGesture();
  });
  preview.addEventListener('pointermove', event => {
    if (!gesture || !pointers.has(event.pointerId)) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const points = [...pointers.values()];
    if (points.length === 1) {
      const [start] = gesture.points;
      setCrop(idPhoto.dragCrop(gesture.params, points[0].x - start.x, points[0].y - start.y, preview.clientWidth));
    } else if (gesture.distance > 0) {
      const distance = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
      setCrop(idPhoto.zoomCrop(gesture.params, gesture.params.zoom * distance / gesture.distance));
    }
    drawCrop();
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    preview.addEventListener(type, event => {
      if (pointers.delete(event.pointerId)) startGesture();
    });
  }

  // Populate the size dropdown from a single source of truth.
  size.innerHTML = idPhoto.sizes.map((photoSize, index) =>
    `<option value="${index}">${photoSize.name}</option>`).join('');
  size.value = '1'; // default to 2 × 2
  updatePackages();

  // Zoom keeps the centre of the crop in place instead of drifting.
  zoom.addEventListener('input', () => {
    if (!portrait) return;
    setCrop(idPhoto.zoomCrop({ ...cropParams(), zoom: lastZoom }, Number(zoom.value)));
    drawCrop();
  });
  for (const control of [horizontal, vertical]) control.addEventListener('input', drawCrop);
  guide.addEventListener('change', drawCrop);
  size.addEventListener('change', () => {
    if (portrait) refreshChecks(fitToFace());
    updatePackages();
    drawCrop();
  });
  sheetSelect.addEventListener('change', updateSheetNote);
  recenter.addEventListener('click', () => {
    refreshChecks(fitToFace());
    drawCrop();
  });
  savePhoto.addEventListener('click', () => exportWith(savePhoto, () => {
    const photoSize = selectedSize();
    return downloadJpeg(renderPhoto(photoSize).canvas, `${photoName}-${photoSize.slug}.jpg`);
  }));
  saveSheet.addEventListener('click', () => exportWith(saveSheet, async () => {
    const entry = selectedPackage();
    if (!entry) return;
    const { sheet, layout } = renderSheet(entry);
    try {
      await downloadJpeg(sheet, `${photoName}-${entry.id}-${layout.paper.name.toLowerCase()}.jpg`);
    } finally {
      sheet.width = sheet.height = 0;
    }
  }));

  setupDropzone('pdf', convertPdf);
  setupDropzone('photo', preparePhoto);
}
