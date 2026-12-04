const fs = require('node:fs/promises');
const path = require('node:path');
const { checkLocalPath, sameVersion, UserError } = require('./files.cjs');
const { IMAGE_LIMITS, inspectImage } = require('./conversion/image-info.mjs');

async function readImage(input) {
  checkLocalPath(input);
  const name = path.basename(input);
  const extension = path.extname(input).toLowerCase();
  const format = { '.jpg': 'jpeg', '.jpeg': 'jpeg', '.png': 'png' }[extension];
  if (!format) throw new UserError('Choose JPG, JPEG, or PNG images.');
  const resolved = await fs.realpath(input);
  checkLocalPath(resolved);
  const file = await fs.open(resolved, 'r');
  try {
    const identity = await file.stat();
    if (!identity.isFile() || !identity.size) throw new UserError('The image is empty or is not a regular file.');
    if (identity.size > IMAGE_LIMITS.fileBytes) throw new UserError('The image exceeds the 20 MB limit.');
    const data = Buffer.alloc(identity.size + 1);
    let size = 0;
    while (size < data.length) {
      const { bytesRead } = await file.read(data, size, data.length - size, size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size !== identity.size || !sameVersion(identity, await file.stat())) {
      throw new UserError('The image changed while it was being read. Select it again.');
    }
    const bytes = new Uint8Array(data.subarray(0, size));
    try {
      const { width, height } = inspectImage(bytes, format);
      return { name, format, identity, bytes, pixels: width * height };
    } catch (error) {
      throw new UserError(error.message);
    }
  } finally {
    await file.close();
  }
}

function checkPdfOutput(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > 256 * 1024 * 1024 ||
      bytes.length < 10 || Buffer.from(bytes.subarray(0, 5)).toString('ascii') !== '%PDF-') {
    throw new UserError('The generated PDF is invalid or exceeds the 256 MiB output limit.');
  }
}

function checkPageOutput(bytes, format) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > 100 * 1024 * 1024 || bytes.length < 20) {
    throw new UserError('The encoded page is invalid or exceeds the 100 MiB output limit.');
  }
  const expected = format === 'png' ? [137, 80, 78, 71, 13, 10, 26, 10] : [255, 216, 255];
  if (!expected.every((value, index) => bytes[index] === value)) {
    throw new UserError('The encoded page did not match the selected image format.');
  }
}

async function localFolder(folder) {
  checkLocalPath(folder);
  const real = await fs.realpath(folder);
  checkLocalPath(real);
  if (!(await fs.stat(real)).isDirectory()) throw new UserError('Choose a local folder.');
  return real;
}

function exportStem(input) {
  const stem = Array.from(path.parse(input).name).slice(0, 80).join('').replace(/[. ]+$/, '');
  return stem || 'document';
}

async function createExportFolder(parent, stem) {
  return fs.mkdtemp(path.join(await localFolder(parent), stem + '-pages-'));
}

module.exports = { readImage, checkPdfOutput, checkPageOutput, localFolder, exportStem, createExportFolder };
