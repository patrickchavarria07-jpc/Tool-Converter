const {
  PDFDocument, PDFName, PDFDict, EncryptedPDFError, degrees,
} = require('pdf-lib');
const { readPdf, sameVersion, checkLocalPath, outputState, publishFile, UserError } = require('./files.cjs');
const { checkPdfOutput } = require('./image-files.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');

const limits = { files: 20, bytes: 100_000_000, pages: 500 };
const rotationAngles = new Set([90, -90, 180]);

async function loadPdf(bytes) {
  try {
    const pdf = await PDFDocument.load(bytes, { throwOnInvalidObject: true, updateMetadata: false });
    const permissions = pdf.catalog.lookup(PDFName.of('Perms'));
    if (permissions instanceof PDFDict && permissions.has(PDFName.of('DocMDP'))) {
      throw new UserError('This PDF has certification restrictions. Supply an unlocked, authorized copy.');
    }
    const pages = pdf.getPageCount();
    if (!pages) throw new UserError('This PDF has no pages.');
    if (pages > limits.pages) throw new UserError('This tool supports PDFs of up to 500 pages.');
    return pdf;
  } catch (error) {
    if (error instanceof UserError) throw error;
    // The pinned pdf-lib build can lose the custom Error prototype during transpilation.
    if (error instanceof EncryptedPDFError ||
        /^Input document to .PDFDocument\.load. is encrypted\./.test(error.message)) {
      throw new UserError('This PDF is encrypted or password-protected. Supply an unlocked, authorized copy.');
    }
    throw new UserError('This PDF could not be read. It may be corrupt or unsupported.');
  }
}


function featureWarnings(pdf) {
  const warnings = [];
  const has = key => pdf.catalog.has(PDFName.of(key));
  const names = pdf.catalog.lookup(PDFName.of('Names'));
  const hasName = key => names instanceof PDFDict && names.has(PDFName.of(key));
  const pageHas = key => pdf.getPages().some(page => page.node.has(PDFName.of(key)));
  if (has('AcroForm')) warnings.push('forms');
  if (has('Outlines')) warnings.push('bookmarks');
  if (hasName('EmbeddedFiles') || has('AF') || pageHas('AF')) warnings.push('attachments');
  if (has('StructTreeRoot')) warnings.push('accessibility tags');
  if (has('OpenAction') || has('AA') || hasName('JavaScript') || pageHas('AA')) {
    warnings.push('automatic actions');
  }
  if (pageHas('Annots') || has('Dests') || hasName('Dests')) warnings.push('links or annotations');
  if (has('PageLabels') || has('OCProperties')) warnings.push('page labels or layers');
  return warnings;
}

async function inspect(bytes) {
  const pdf = await loadPdf(bytes);
  return { pages: pdf.getPageCount(), warnings: featureWarnings(pdf) };
}

async function runOperation({ mode, sources, pages, angle }, { read, save, progress }) {
  async function load(source) {
    try {
      const pdf = await loadPdf(await read(source.id));
      if (pdf.getPageCount() !== source.pages) throw new UserError('The page count changed. Select this file again.');
      return pdf;
    } catch (error) {
      throw new UserError(source.name + ' — ' + error.message);
    }
  }

  if (mode === 'merge') {
    const result = await PDFDocument.create();
    for (const [index, source] of sources.entries()) {
      progress(`Copying PDF ${index + 1} of ${sources.length}…`, index, sources.length);
      try {
        const pdf = await load(source);
        await appendPages(result, pdf, pdf.getPageIndices());
      } catch (error) {
        if (error instanceof UserError) throw error;
        throw new UserError(source.name + ' — pages could not be copied.');
      }
    }
    progress('Saving the merged PDF…');
    await save(null, await result.save());
    return;
  }

  progress('Reading the selected PDF…');
  const pdf = await load(sources[0]);
  if (mode === 'split') {
    for (const [index, page] of pages.entries()) {
      progress(`Splitting page ${index + 1} of ${pages.length}…`, index, pages.length);
      try {
        const result = await PDFDocument.create();
        await appendPages(result, pdf, [page - 1]);
        await save(page, await result.save());
      } catch (error) {
        const detail = error instanceof UserError ? ' ' + error.message : '';
        throw new UserError('Page ' + page + ' could not be saved.' + detail);
      }
    }
    return;
  }
  if (mode === 'rotate') {
    for (const number of pages) {
      const page = pdf.getPage(number - 1);
      const existing = page.getRotation().angle;
      if (!Number.isFinite(existing) || existing % 90 !== 0) {
        throw new UserError(`Page ${number} has unsupported rotation metadata.`);
      }
      page.setRotation(degrees(((existing + angle) % 360 + 360) % 360));
    }
    progress('Saving the rotated PDF…');
    await save(null, await pdf.save({ updateFieldAppearances: false }));
    return;
  }
  progress(`Copying ${pages.length} selected page(s)…`);
  const result = await PDFDocument.create();
  await appendPages(result, pdf, pages.map(number => number - 1));
  progress('Saving the extracted PDF…');
  await save(null, await result.save());
}

async function appendPages(target, source, indices) {
  const copied = await target.copyPages(source, indices);
  for (const page of copied) target.addPage(page);
}

async function sourceBytes(source) {
  const { bytes, identity } = await readPdf(source.input);
  if (!sameVersion(identity, source.identity)) throw new UserError('The source changed. Select it again.');
  return bytes;
}

async function protectedPdfOutput(destination, sources) {
  checkLocalPath(destination);
  const parent = await fs.realpath(path.dirname(destination));
  checkLocalPath(parent);
  const output = path.join(parent, path.basename(destination)).toLowerCase();
  if (sources.some(source => source.real.toLowerCase() === output)) {
    throw new UserError('Choose a different output file. The destination is an input PDF.');
  }
  return outputState(destination, sources.map(source => source.identity), '.pdf');
}

async function saveOrganizedPdf(destination, bytes, sources, approved) {
  checkPdfOutput(bytes);
  return publishFile(destination, bytes, approved, () => protectedPdfOutput(destination, sources));
}

module.exports = {
  limits, rotationAngles, inspect, runOperation, sourceBytes, protectedPdfOutput, saveOrganizedPdf,
};
