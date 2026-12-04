import * as pdf from '/pdf/build/pdf.mjs';
import * as docx from '/docx.mjs';
import { pageSection } from './layout.mjs';

const pdfBase = new URL('/pdf/', location.href);
const asset = path => new URL(path, pdfBase).href;

export class ConversionError extends Error {}

export async function convertPdf(bytes, progress = () => {}) {
  progress('Reading PDF…');
  const port = new Worker(asset('build/pdf.worker.mjs'), { type: 'module' });
  let worker; 
  let portFailed = false;
  let loading;
  const sections = [];
  let skipped = 0;
  let imageOnly = 0;
  let partial = 0;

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
      fontExtraProperties: true,
      isEvalSupported: false,
      stopAtErrors: true,
      verbosity: pdf.VerbosityLevel.ERRORS,
      enableXfa: false,
      maxImageSize: 24_000_000,
    });
    let workerFailed;
    const failed = new Promise((_, reject) => { workerFailed = reject; });
    port.addEventListener('error', () => {
      portFailed = true;
      workerFailed(new ConversionError('The local PDF worker could not start or stopped. Close and reopen the app.'));
    }, { once: true });
    const document = await Promise.race([loading.promise, failed]);
    for (let number = 1; number <= document.numPages; number++) {
      progress(`Rebuilding page ${number} of ${document.numPages}…`, number - 1, document.numPages);
      try {
        const result = await Promise.race([readPage(document, number), failed]);
        sections.push(result.section);
        if (!result.hasText && !result.hasImages) skipped++;
        if (!result.hasText && result.hasImages) imageOnly++;
        if (result.partial) partial++;
      } catch (error) {
        if (error instanceof ConversionError) throw error;
        skipped++;
        sections.push({ children: [new docx.Paragraph('')] });
      }
    }
  } catch (error) {
    if (error instanceof ConversionError) throw error;
    if (error.name === 'PasswordException') {
      throw new ConversionError('This PDF is password-protected. Choose an unlocked copy.');
    }
    throw new ConversionError('This PDF could not be read. It may be corrupt or use an unsupported format.');
  } finally {
    // Keep the worker alive until PDF.js has released the active document.
    const cleanup = loading?.destroy().catch(() => {});
    if (!portFailed) await cleanup;
    worker?.destroy();
    port.terminate();
  }
  if (sections.length === skipped) {
    throw new ConversionError('No pages had text or images that could be reconstructed.');
  }

  progress('Building the Word document…');
  let output;
  try {
    const word = new docx.Document({ sections });
    output = new Uint8Array(await (await docx.Packer.toBlob(word)).arrayBuffer());
  } catch {
    throw new ConversionError('Could not build the Word document from this PDF.');
  }
  const warnings = [];
  if (skipped) warnings.push(`${skipped} page(s) were left blank because they were blank or could not be reconstructed.`);
  if (imageOnly) warnings.push(`${imageOnly} page(s) were copied as images without editable text.`);
  if (partial) warnings.push(`${partial} page(s) may have missing graphics, formatting, or interactive content.`);
  return { bytes: output, warnings };
}

async function readPage(document, number) {
  const page = await document.getPage(number);
  try {
    return await pageSection(page, pdf, docx);
  } finally {
    page.cleanup();
  }
}
