const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const INPUT_LIMIT = 25_000_000;
const OUTPUT_LIMIT = 256 * 1024 * 1024;

class UserError extends Error {}

function checkLocalPath(filePath) {
  if (typeof filePath !== 'string' || !/^[a-z]:[\\/][^:\0]*$/i.test(filePath)) {
    throw new UserError('Choose a file on a local Windows drive.');
  }
}
async function readPdf(filePath) {
  checkLocalPath(filePath);
  if (path.extname(filePath).toLowerCase() !== '.pdf') throw new UserError('Choose a .pdf file.');
  const resolved = await fs.realpath(filePath);
  checkLocalPath(resolved);
  const file = await fs.open(resolved, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size === 0) throw new UserError('The PDF is empty or is not a regular file.');
    if (info.size > INPUT_LIMIT) throw new UserError('This PDF exceeds the 25 MB limit.');
    const data = Buffer.alloc(info.size + 1);
    let length = 0;
    while (length < data.length) {
      const { bytesRead } = await file.read(data, length, data.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    const latest = await file.stat();
    if (length !== info.size || !sameVersion(info, latest)) {
      throw new UserError('The PDF changed while it was being read. Select it again.');
    }
    if (!/%PDF-\d\.\d/.test(data.toString('latin1', 0, Math.min(length, 1024)))) {
      throw new UserError('This file does not have a valid PDF header.');
    }
    return { bytes: new Uint8Array(data.subarray(0, length)), identity: info };
  } finally {
    await file.close();
  }
}

function sameFile(a, b) {
  return a.ino !== 0 && a.dev === b.dev && a.ino === b.ino;
}

function sameVersion(a, b) {
  return sameFile(a, b) && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

async function outputState(destination, inputIdentity, extension = '.docx') {
  checkLocalPath(destination);
  checkLocalPath(await fs.realpath(path.dirname(destination)));
  if (path.extname(destination).toLowerCase() !== extension) {
    throw new UserError('Use a ' + extension + ' filename.');
  }
  const info = await fs.lstat(destination).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (info && (!info.isFile() || [inputIdentity].flat().some(identity => sameFile(info, identity)))) {
    throw new UserError('Choose a different output file. The selected destination is unsafe.');
  }
  return info;
}

function checkDocx(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 22 || bytes.byteLength > OUTPUT_LIMIT ||
      bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 3 || bytes[3] !== 4) {
    throw new UserError('The Word document is invalid or exceeds the 256 MiB output limit.');
  }
}

async function saveDocx(destination, bytes, inputIdentity, approved) {
  checkDocx(bytes);
  return publishFile(destination, bytes, approved, () => outputState(destination, inputIdentity));
}

async function publishFile(destination, bytes, approved, checkOutput) {
  await checkOutput();
  const temp = path.join(path.dirname(destination), '.converter-' + randomUUID() + '.tmp');
  const file = await fs.open(temp, 'wx', 0o600);
  try {
    try {
      await file.writeFile(bytes);
      await file.sync();
    } finally {
      await file.close();
    }
    const current = await checkOutput();
    if (approved && (!current || !sameVersion(current, approved))) {
      throw new UserError('The output file changed after confirmation. Choose the location again.');
    }
    if (approved) {
      await fs.rename(temp, destination);
    } else {
      // A hard link publishes the finished file without replacing a late arrival.
      await fs.link(temp, destination);
    }
  } catch (error) {
    if (error.code === 'EEXIST') throw new UserError('An output file appeared. Choose the location again to replace it.');
    throw error;
  } finally {
    await fs.unlink(temp).catch(() => {});
  }
}

module.exports = { checkLocalPath, publishFile, readPdf, outputState, saveDocx, checkDocx, sameFile, sameVersion, UserError, INPUT_LIMIT };
