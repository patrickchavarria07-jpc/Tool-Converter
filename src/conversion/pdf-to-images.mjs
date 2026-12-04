import * as pdf from '/pdf/build/pdf.mjs';
import { canvasSize, pageRange } from '/conversion/page-range.mjs';

const pdfBase = new URL('/pdf/', location.href);
const asset = path => new URL(path, pdfBase).href;

export async function exportPdfImages(bytes, options, onPlan, onPage, progress) {
  progress('Reading PDF…');
  const port = new Worker(asset('build/pdf.worker.mjs'), { type: 'module' });
  let worker;
  let loading;
  let crashed = false;
  const failed = new Promise((_, reject) => {
    port.addEventListener('error', () => {
      crashed = true;
      reject(new Error('The local PDF worker stopped. Close and reopen the app.'));
    }, { once: true });
  });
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
      canvasMaxAreaInBytes: 96_000_000,
      verbosity: pdf.VerbosityLevel.ERRORS,
      enableXfa: false,
    });
    let document;
    try {
      document = await Promise.race([loading.promise, failed]);
    } catch (error) {
      if (crashed) throw error;
      if (error.name === 'PasswordException') {
        throw new Error('This PDF is password-protected. Choose an unlocked copy.');
      }
      throw new Error('This PDF could not be read. It may be corrupt or unsupported.');
    }
    const pages = pageRange(options.range, document.numPages);
    await onPlan(pages);
    for (const [index, number] of pages.entries()) {
      progress(`Exporting page ${index + 1} of ${pages.length} (PDF page ${number})…`, index, pages.length);
      const page = await Promise.race([document.getPage(number), failed]).catch(() => {
        throw new Error(`PDF page ${number} could not be opened.`);
      });
      try {
        const image = await Promise.race([renderPage(page, options), failed]);
        await onPage(number, image);
      } finally {
        page.cleanup();
      }
    }
    return pages.length;
  } finally {
    const cleanup = loading?.destroy().catch(() => {});
    if (!crashed) await cleanup;
    worker?.destroy();
    port.terminate();
  }
}

async function renderPage(page, { dpi, format, quality }) {
  const viewport = page.getViewport({ scale: dpi / 72 });
  const { width, height } = canvasSize(viewport);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  try {
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('Could not allocate a canvas for this page.');
    await page.render({ canvasContext: context, viewport, background: '#ffffff' }).promise.catch(() => {
      throw new Error(`PDF page ${page.pageNumber} could not be rendered.`);
    });
    const type = format === 'jpg' ? 'image/jpeg' : 'image/png';
    const blob = await new Promise(resolve => canvas.toBlob(resolve, type, quality / 100));
    if (!blob || blob.type !== type) throw new Error('Could not encode the rendered page.');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return format === 'jpg' ? jpegDensity(bytes, dpi) : pngDensity(bytes, dpi);
  } finally {
    canvas.width = canvas.height = 0;
  }
}

function jpegDensity(bytes, dpi) {
  if (bytes[2] !== 255 || bytes[3] !== 224 || String.fromCharCode(...bytes.subarray(6, 11)) !== 'JFIF\0') {
    const header = Uint8Array.of(255, 216, 255, 224, 0, 16, 74, 70, 73, 70, 0, 1, 1, 1,
      dpi >>> 8, dpi & 255, dpi >>> 8, dpi & 255, 0, 0);
    const result = new Uint8Array(header.length + bytes.length - 2);
    result.set(header);
    result.set(bytes.subarray(2), header.length);
    return result;
  }
  const data = new DataView(bytes.buffer);
  bytes[13] = 1;
  data.setUint16(14, dpi);
  data.setUint16(16, dpi);
  return bytes;
}

function pngDensity(bytes, dpi) {
  const data = new DataView(bytes.buffer);
  const chunk = new Uint8Array(21);
  const header = new DataView(chunk.buffer);
  header.setUint32(0, 9);
  chunk.set([112, 72, 89, 115], 4); // pHYs
  const pixelsPerMeter = Math.round(dpi / 0.0254);
  header.setUint32(8, pixelsPerMeter);
  header.setUint32(12, pixelsPerMeter);
  chunk[16] = 1;
  let crc = 0xffffffff;
  for (const value of chunk.subarray(4, 17)) {
    crc ^= value;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  header.setUint32(17, crc ^ 0xffffffff);
  // Replace the encoder's density chunk if present, otherwise insert it after IHDR.
  let start = 33;
  let end = 33;
  for (let offset = 33; offset + 12 <= bytes.length;) {
    const length = data.getUint32(offset);
    const type = data.getUint32(offset + 4);
    if (type === 0x70485973) {
      start = offset;
      end = offset + length + 12;
      break;
    }
    if (type === 0x49444154) break;
    offset += length + 12;
  }
  const result = new Uint8Array(bytes.length - (end - start) + chunk.length);
  result.set(bytes.subarray(0, start));
  result.set(chunk, start);
  result.set(bytes.subarray(end), start + chunk.length);
  return result;
}
