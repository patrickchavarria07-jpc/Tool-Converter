const fs = require('node:fs/promises');
const path = require('node:path');
const fontkit = require('@pdf-lib/fontkit');
const { PDFDocument } = require('pdf-lib');
const docx = require('docx');
const { UserError } = require('../files.cjs');
const { validateText } = require('../text-input.cjs');

const FONT_NAME = 'Noto Sans';
const fontPath = path.resolve(__dirname, '../../assets/fonts/NotoSans-Regular.ttf');
const paper = { a4: [595.2756, 841.8898], letter: [612, 792] };
const margins = { normal: 72, narrow: 36 };
const fontSizes = [10, 11, 12, 14, 16, 18];
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const features = { liga: false, clig: false };
const twips = points => Math.round(points * 20);
let fontPromise;

function validateOptions(options) {
  if (!options || !['docx', 'pdf'].includes(options.format) ||
      typeof options.paper !== 'string' || !Object.hasOwn(paper, options.paper) || !['portrait', 'landscape'].includes(options.orientation) ||
      typeof options.margin !== 'string' || !Object.hasOwn(margins, options.margin) || !fontSizes.includes(options.size) ||
      !['left', 'center', 'right'].includes(options.alignment) || ![1, 1.5].includes(options.spacing)) {
    throw new UserError('Choose supported formatting and output options.');
  }
  const { format, paper: sheet, orientation, margin, size, alignment, spacing } = options;
  return { format, paper: sheet, orientation, margin, size, alignment, spacing };
}

function expandTabs(text) {
  return text.split('\n').map(line => {
    if (!line.includes('\t')) return line;
    const columns = [];
    let column = 0;
    for (const { segment } of segmenter.segment(line)) {
      if (segment === '\t') {
        const spaces = 4 - column % 4;
        columns.push(' '.repeat(spaces));
        column += spaces;
      } else {
        columns.push(segment);
        column++;
      }
    }
    return columns.join('');
  });
}

function validateCoverage(text, font) {
  const seen = new Set();
  const unsupported = [];
  for (const letter of text) {
    if (seen.has(letter) || letter === '\n' || letter === '\t') continue;
    seen.add(letter);
    const point = letter.codePointAt(0);
    if (point === 0xfffd || /\p{Cf}|\p{Variation_Selector}/u.test(letter) ||
        !font.hasGlyphForCodePoint(point)) {
      unsupported.push('U+' + point.toString(16).toUpperCase().padStart(4, '0'));
      if (unsupported.length === 5) break;
    }
  }
  if (unsupported.length) {
    throw new UserError('Noto Sans cannot reliably export these characters: ' + unsupported.join(', ') +
      '. Remove or replace them. This font mainly covers Latin, Greek, Cyrillic, and common symbols.');
  }
  for (const { segment } of segmenter.segment(text)) {
    if (segment.length > 32) {
      throw new UserError('A character has too many combining marks. Replace it with a simpler form.');
    }
  }
}

function wrapLine(line, width, measure) {
  if (!line) return [''];
  const units = Array.from(segmenter.segment(line), item => item.segment);
  const output = [];
  for (let start = 0; start < units.length;) {
    let end = start;
    let amount = 0;
    let breakAt = start;
    let hasVisible = false;
    while (end < units.length) {
      const unit = units[end];
      const next = amount + measure(unit);
      if (next > width && end > start) break;
      amount = next;
      end++;
      if (unit === ' ' && hasVisible) breakAt = end;
      if (unit !== ' ') hasVisible = true;
    }
    let stop = end < units.length && breakAt > start ? breakAt : end;
    let wrapped = units.slice(start, stop).join('');
    while (measure(wrapped) > width && stop > start + 1) {
      stop--;
      wrapped = units.slice(start, stop).join('');
    }
    if (measure(wrapped) > width + 0.01) {
      throw new UserError('A character is too wide for these page settings. Try a smaller font size.');
    }
    output.push(wrapped);
    start = stop;
  }
  return output;
}

async function makeTextDocument(text, rawOptions) {
  const input = validateText(text);
  const options = validateOptions(rawOptions);
  fontPromise ??= fs.readFile(fontPath).then(bytes => ({ bytes, font: fontkit.create(bytes) }));
  const { bytes, font } = await fontPromise;
  // Canonical composition keeps equivalent styled letters searchable and avoids
  // decomposed sequences being assigned inconsistent glyph-to-Unicode mappings.
  const composed = input.normalize('NFC');
  const content = options.format === 'pdf' ? composed : input;
  validateCoverage(content, font);
  const lines = expandTabs(content);
  const [width, height] = paper[options.paper];
  const margin = margins[options.margin];
  if (options.format === 'docx') return makeWord(lines, options, width, height, margin);
  return makePdf(lines, options, width, height, margin, bytes);
}

async function makeWord(lines, options, width, height, margin) {
  const paragraph = {
    alignment: options.alignment,
    spacing: { before: 0, after: 0, line: 240 * options.spacing, lineRule: docx.LineRuleType.AUTO },
    wordWrap: true,
  };
  const run = { font: FONT_NAME, size: options.size * 2 };
  const document = new docx.Document({
    styles: { default: { document: { run, paragraph } } },
    sections: [{
      properties: {
        page: {
          size: { width: twips(width), height: twips(height), orientation: options.orientation },
          margin: { top: twips(margin), bottom: twips(margin), left: twips(margin), right: twips(margin) },
        },
      },
      children: lines.map(text => new docx.Paragraph({ ...paragraph, children: [new docx.TextRun({ ...run, text })] })),
    }],
  });
  return docx.Packer.toBuffer(document);
}

async function makePdf(lines, options, width, height, margin, fontBytes) {
  if (options.orientation === 'landscape') [width, height] = [height, width];
  const document = await PDFDocument.create();
  document.registerFontkit(fontkit);
  const font = await document.embedFont(fontBytes, { subset: true, features });
  const { size, alignment, spacing } = options;
  const usableWidth = width - 2 * margin;
  const lineHeight = font.heightAtSize(size) * spacing;
  const ascent = font.heightAtSize(size, { descender: false });
  const linesPerPage = Math.floor((height - 2 * margin) / lineHeight);
  const measurements = new Map();
  const measure = value => {
    if (value.length === 1 && measurements.has(value)) return measurements.get(value);
    const result = font.widthOfTextAtSize(value, size);
    if (value.length === 1) measurements.set(value, result);
    return result;
  };
  let row = 0;
  let page;
  for (const line of lines) {
    for (const wrapped of wrapLine(line, usableWidth, measure)) {
      if (row % linesPerPage === 0) {
        if (document.getPageCount() >= 500) throw new UserError('The PDF would exceed 500 pages. Shorten the document or use smaller text.');
        page = document.addPage([width, height]);
      }
      if (wrapped.trim()) {
        const remaining = Math.max(0, usableWidth - measure(wrapped));
        const offset = alignment === 'right' ? remaining : alignment === 'center' ? remaining / 2 : 0;
        page.drawText(wrapped, { x: margin + offset, y: height - margin - ascent - (row % linesPerPage) * lineHeight, font, size });
      }
      row++;
    }
  }
  return document.save();
}

module.exports = { FONT_NAME, expandTabs, validateOptions, wrapLine, makeTextDocument };
