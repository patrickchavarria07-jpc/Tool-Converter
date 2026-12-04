const fs = require('node:fs/promises');
const { createHash } = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { checkLocalPath, outputState, publishFile, sameFile, UserError } = require('../files.cjs');
const { useOrganizationWorker } = require('../pdf-organization-service.cjs');

const inputLimit = 50_000_000;
const outputLimit = 100_000_000;
const loSettings = `<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry">
  <item oor:path="/org.openoffice.Office.Common/Security/Scripting">
    <prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop>
    <prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop>
  </item>
  <item oor:path="/org.openoffice.Office.Writer/Content/Update">
    <prop oor:name="Link" oor:op="fuse"><value>1</value></prop>
  </item>
  <item oor:path="/org.openoffice.Office.Calc/Content/Update">
    <prop oor:name="Link" oor:op="fuse"><value>1</value></prop>
  </item>
</oor:items>
`;

async function selectInput(input) {
  checkLocalPath(input);
  const name = path.basename(input);
  const type = path.extname(input).slice(1).toLowerCase();
  if (!['docx', 'xlsx', 'pptx'].includes(type)) {
    throw new UserError('Choose a .docx, .xlsx, or .pptx file. Legacy and macro-enabled formats are unsupported.');
  }
  const real = await fs.realpath(input);
  checkLocalPath(real);
  const handle = await fs.open(real, 'r');
  try {
    const identity = await handle.stat();
    if (!identity.isFile() || identity.size < 8) throw new UserError('The Office file is empty or damaged.');
    if (identity.size > inputLimit) throw new UserError('This Office file exceeds 50 MB.');
    const header = Buffer.alloc(8);
    await handle.read(header, 0, header.length, 0);
    if (header.equals(Buffer.from('d0cf11e0a1b11ae1', 'hex'))) {
      throw new UserError('This file appears encrypted or password-protected. Choose an unlocked, authorized copy.');
    }
    if (header[0] !== 0x50 || header[1] !== 0x4b) {
      throw new UserError('The file does not appear to be a supported Office document.');
    }
    const digest = await fingerprint(handle, identity, 'The Office document changed while being selected. Choose it again.');
    return { input: real, name, type, identity, digest };
  } finally {
    await handle.close();
  }
}

async function checkDestination(destination, source) {
  checkLocalPath(destination);
  const { dir, base } = path.parse(destination);
  const resolved = path.join(await fs.realpath(dir), base);
  if (resolved.toLowerCase() === source.input.toLowerCase()) {
    throw new UserError('The destination would overwrite the source document. Choose a different file.');
  }
  return outputState(resolved, source.identity, '.pdf');
}

async function prepareJob(type, engine) {
  const parent = await fs.realpath(os.tmpdir());
  checkLocalPath(parent);
  const directory = await fs.mkdtemp(path.join(parent, 'localdoc-office-'));
  return { directory, type, engine };
}

async function jobLocations(job) {
  const { directory, type, engine } = job;
  const outputDirectory = path.join(directory, 'pdf');
  await fs.mkdir(outputDirectory);
  if (engine === 'microsoft') return { output: path.join(outputDirectory, 'output.pdf'), outputDirectory };
  const profile = path.join(directory, 'profile');
  const profileUser = path.join(profile, 'user');
  await fs.mkdir(profile);
  await fs.mkdir(profileUser);
  await fs.writeFile(path.join(profileUser, 'registrymodifications.xcu'), loSettings, { flag: 'wx' });
  return {
    profileUrl: pathToFileURL(profile).href,
    staged: path.join(directory, 'source.' + type),
    output: path.join(outputDirectory, 'source.pdf'),
    outputDirectory,
  };
}

async function validatedOutput(file, inspect = useOrganizationWorker) {
  const info = await fs.lstat(file).catch(() => null);
  if (!info?.isFile() || info.size < 20) throw new UserError('The engine did not produce a non-empty PDF.');
  if (info.size > outputLimit) throw new UserError('The exported PDF exceeds 100 MB.');
  const bytes = await fs.readFile(file);
  if (bytes.length !== info.size || !/^%PDF-\d\.\d/.test(bytes.toString('ascii', 0, 8)) ||
      !/%%EOF\s*$/.test(bytes.toString('latin1', Math.max(0, bytes.length - 1024)))) {
    throw new UserError('The engine returned an incomplete or invalid PDF.');
  }
  try {
    const copy = new Uint8Array(bytes);
    const result = await inspect({ kind: 'inspect', bytes: copy }, null, [copy.buffer]);
    if (!result?.pages) throw new Error();
  } catch (error) {
    if (/500 pages/.test(error.message)) throw new UserError('The exported PDF exceeds 500 pages.');
    throw new UserError('The engine created a PDF that could not be opened or has no pages.');
  }
  return bytes;
}

async function publishOfficePdf(destination, source, approved, bytes) {
  return publishFile(destination, bytes, approved, () => checkDestination(destination, source));
}

async function removeJob(job) {
  await fs.rm(job.directory, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
}

async function fingerprint(handle, identity, changed) {
  const hash = createHash('sha256');
  let length = 0;
  for await (const chunk of handle.createReadStream({ start: 0, end: identity.size - 1, autoClose: false })) {
    length += chunk.length;
    hash.update(chunk);
  }
  const after = await handle.stat();
  if (length !== identity.size || after.size !== identity.size || after.mtimeMs !== identity.mtimeMs) {
    throw new UserError(changed);
  }
  return hash.digest('hex');
}

async function checkInputVersion(source, phase = 'before-export') {
  const changed = phase === 'after-export'
    ? 'The Office source changed during export. The PDF was not saved. Select the current file and retry.'
    : 'The Office source changed after selection. Select the current file and retry.';
  const handle = await fs.open(source.input, 'r').catch(error => {
    if (error.code === 'ENOENT') throw new UserError(changed);
    throw error;
  });
  try {
    const current = await handle.stat();
    if (!current.isFile() || !sameFile(source.identity, current) || current.size !== source.identity.size ||
        await fingerprint(handle, current, changed) !== source.digest) {
      throw new UserError(changed);
    }
  } finally {
    await handle.close();
  }
}

module.exports = { selectInput, checkDestination, prepareJob, jobLocations, validatedOutput, publishOfficePdf, removeJob, checkInputVersion };
