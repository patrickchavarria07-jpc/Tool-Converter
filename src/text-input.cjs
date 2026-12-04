const fs = require('node:fs/promises');
const path = require('node:path');
const { checkLocalPath, sameVersion, UserError } = require('./files.cjs');

const TEXT_LIMIT = 100_000;
const LINE_LIMIT = 4_000;
const TXT_BYTES_LIMIT = 400_000;

function normalizeText(text) {
  if (typeof text !== 'string' || !text.isWellFormed() ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufffe\uffff]/u.test(text)) {
    throw new UserError('This input contains binary or unsupported control characters. Use a plain-text copy.');
  }
  return text.replace(/\r\n?|\u2028|\u2029/g, '\n');
}

function validateText(text) {
  if (typeof text !== 'string' || text.length > TEXT_LIMIT) {
    throw new UserError('Text is limited to 100,000 UTF-16 units. Use a shorter document.');
  }
  const normalized = normalizeText(text);
  if (!normalized.trim()) throw new UserError('Enter or load some text before exporting.');
  if (normalized.split('\n', LINE_LIMIT + 1).length > LINE_LIMIT) {
    throw new UserError('Text is limited to 4,000 lines. Use a shorter document.');
  }
  return normalized;
}

function decodeText(bytes) {
  if (bytes.length > TXT_BYTES_LIMIT) throw new UserError('The TXT file exceeds 400 KB.');
  let encoding = 'utf-8';
  let start = 0;
  const signature = Buffer.from(bytes.subarray(0, 4)).toString('hex');
  if (signature === 'fffe0000' || signature === '0000feff') {
    throw new UserError('UTF-32 is unsupported. Save the file as UTF-8 or BOM-marked UTF-16.');
  }
  if (signature.startsWith('efbbbf')) start = 3;
  else if (signature.startsWith('fffe') || signature.startsWith('feff')) {
    encoding = signature.startsWith('fffe') ? 'utf-16le' : 'utf-16be';
    start = 2;
  }
  let text;
  try {
    text = new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(bytes.subarray(start));
  } catch {
    throw new UserError('This TXT encoding is invalid or unsupported. Save it as UTF-8 or BOM-marked UTF-16.');
  }
  return validateText(text);
}

async function readTxt(input) {
  checkLocalPath(input);
  if (path.extname(input).toLowerCase() !== '.txt') throw new UserError('Choose a plain-text .txt file.');
  const real = await fs.realpath(input);
  checkLocalPath(real);
  const file = await fs.open(real, 'r');
  try {
    const identity = await file.stat();
    if (!identity.isFile()) throw new UserError('Choose a regular TXT file.');
    if (identity.size > TXT_BYTES_LIMIT) throw new UserError('The TXT file exceeds 400 KB.');
    const bytes = Buffer.alloc(identity.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length !== identity.size || !sameVersion(identity, await file.stat())) {
      throw new UserError('The TXT file changed while it was being read. Load it again.');
    }
    return { text: decodeText(bytes.subarray(0, length)), name: path.basename(input), real, identity };
  } finally {
    await file.close();
  }
}

module.exports = { TEXT_LIMIT, LINE_LIMIT, normalizeText, validateText, decodeText, readTxt };
