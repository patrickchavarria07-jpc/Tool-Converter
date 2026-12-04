import * as pdf from '/pdf/build/pdf.mjs';

const base = new URL('/pdf/', location.href);
const asset = path => new URL(path, base).href;

export async function rotationPreviews(bytes, pages, angle) {
  const port = new Worker(asset('build/pdf.worker.mjs'), { type: 'module' });
  let worker;
  let loading;
  let crashed = false;
  const failed = new Promise((_, reject) => port.addEventListener('error', () => {
    crashed = true;
    reject(new Error('The PDF preview worker stopped.'));
  }, { once: true }));
  const previews = [];
  try {
    worker = new pdf.PDFWorker({ port });
    loading = pdf.getDocument({
      data: bytes,
      worker,
      cMapUrl: asset('cmaps/'),
      cMapPacked: true,
      standardFontDataUrl: asset('standard_fonts/'),
      wasmUrl: asset('wasm/'),
      iccUrl: asset('iccs/'),
      useWorkerFetch: true,
      useSystemFonts: false,
      isEvalSupported: false,
      stopAtErrors: true,
      enableXfa: false,
      verbosity: pdf.VerbosityLevel.ERRORS,
      canvasMaxAreaInBytes: 16_000_000,
      maxImageSize: 24_000_000,
    });
    const source = await Promise.race([loading.promise, failed]);
    for (const number of pages.slice(0, 3)) {
      const page = await Promise.race([source.getPage(number), failed]);
      const canvas = document.createElement('canvas');
      try {
        const rotation = ((page.rotate + angle) % 360 + 360) % 360;
        const unit = page.getViewport({ scale: 1, rotation });
        const length = Math.max(unit.width, unit.height);
        if (!Number.isFinite(length) || length <= 0) throw new Error('Invalid preview page size.');
        const viewport = page.getViewport({ scale: Math.min(1, 220 / length), rotation });
        canvas.width = Math.max(1, Math.ceil(viewport.width));
        canvas.height = Math.max(1, Math.ceil(viewport.height));
        await Promise.race([page.render({
          canvas,
          viewport,
          annotationMode: pdf.AnnotationMode.DISABLE,
          background: '#ffffff',
        }).promise, failed]);
        previews.push({ number, image: canvas.toDataURL('image/png') });
      } finally {
        page.cleanup();
        canvas.width = canvas.height = 0;
      }
    }
    return previews;
  } finally {
    const cleanup = loading?.destroy().catch(() => {});
    if (!crashed) await cleanup;
    worker?.destroy();
    port.terminate();
  }
}
