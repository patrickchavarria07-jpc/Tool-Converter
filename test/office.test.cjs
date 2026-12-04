const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const JSZip = require('jszip');
const { chooseEngine, otherEngine, runHelper, libreOfficeArguments } = require('../src/office/engine.cjs');
const {
  selectInput, checkDestination, prepareJob, jobLocations, validatedOutput, publishOfficePdf, removeJob, checkInputVersion,
} = require('../src/office/office-files.cjs');
const { fixtures } = require('./fixtures.cjs');
const { officeFixtures } = require('./office-fixtures.cjs');

test('automatic engine selection checks each Microsoft component and explicit choices never fall back', () => {
  const detected = { microsoft: { word: true, excel: false, powerpoint: true }, libreoffice: 'installed' };
  assert.equal(chooseEngine('automatic', detected, 'docx'), 'microsoft');
  assert.equal(chooseEngine('automatic', detected, 'xlsx'), 'libreoffice');
  assert.equal(chooseEngine('automatic', detected, 'pptx'), 'microsoft');
  assert.equal(chooseEngine('microsoft', detected, 'xlsx'), null);
  assert.equal(chooseEngine('libreoffice', detected, 'docx'), 'libreoffice');
  assert.equal(otherEngine('microsoft', detected, 'docx'), 'libreoffice');
  assert.equal(otherEngine('libreoffice', detected, 'xlsx'), null);
  assert.equal(chooseEngine('automatic', { microsoft: {}, libreoffice: null }, 'docx'), null);
  assert.throws(() => chooseEngine('unknown', detected, 'docx'), /supported Office engine/);
});

test('helper uses a fixed script, structured UTF-8 input and discrete LibreOffice arguments', async () => {
  const input = 'C:\\Résumé & $draft\\学校.xlsx';
  const output = 'C:\\New folder\\price & report.pdf';
  const stages = [];
  const argumentsList = libreOfficeArguments('xlsx', 'file:///C:/Private%20Profile/', 'C:\\New folder', input);
  const [command, filter, outdir, folder, filename] = argumentsList.slice(-5);
  assert.deepEqual([command, outdir, folder, filename], ['--convert-to', '--outdir', 'C:\\New folder', input]);
  assert.match(filter, /^pdf:calc_pdf_Export:\{"SinglePageSheets":\{"type":"boolean","value":"false"\}\}$/);
  const request = { action: 'convert', input, output, arguments: argumentsList };
  const result = await runHelper(request, {
    launch: (executable, args, options) => {
      assert.match(executable, /WindowsPowerShell\\v1\.0\\powershell\.exe$/i);
      assert.equal(options.shell, false);
      assert.equal(options.windowsHide, true);
      assert.match(args.at(-1), /scripts\\office-export\.ps1$/i);
      assert.ok(!args.includes(input) && !args.includes(output));
      return mockChild(value => {
        assert.deepEqual(value, request);
        return [{ stage: 'exporting' }, { kind: 'result', value: true }];
      });
    },
    onStage: stage => stages.push(stage),
  });
  assert.equal(result, true);
  assert.deepEqual(stages, ['exporting']);
});

test('runner reports helper errors and a timeout only terminates its stored helper', async () => {
  await assert.rejects(runHelper({}, { launch: () => mockChild(() => [{ kind: 'result', error: 'blocked' }]) }),
    /blocked by security/);
  let kills = 0;
  await assert.rejects(runHelper({}, { limit: 20, launch: () => mockChild(() => null, () => { kills++; }) }),
    /timed out/);
  assert.equal(kills, 1);
});

test('private profiles, readable output validation, aliases, and safe replacement', async t => {
  const job = await prepareJob('docx', 'libreoffice');
  t.after(() => removeJob(job));
  const locations = await jobLocations(job);
  assert.match(locations.profileUrl, /^file:\/\/\/.*localdoc-office-/i);
  const settings = await fs.readFile(path.join(job.directory, 'profile/user/registrymodifications.xcu'), 'utf8');
  assert.match(settings, /MacroSecurityLevel.*<value>3/);
  assert.match(settings, /DisableMacrosExecution.*<value>true/);
  await assert.rejects(validatedOutput(locations.output), /non-empty PDF/);
  await fs.writeFile(locations.output, '%PDF-1.7\nnot a PDF\n%%EOF');
  await assert.rejects(validatedOutput(locations.output), /could not be opened/);
  await fs.writeFile(locations.output, fixtures.text);
  const bytes = await validatedOutput(locations.output);
  assert.deepEqual(bytes, fixtures.text);

  const original = path.join(job.directory, 'Résumé 学校.docx');
  const fixture = (await officeFixtures()).docx;
  await fs.writeFile(original, fixture);
  const source = await selectInput(original);
  assert.equal(source.name, 'Résumé 学校.docx');
  const alias = path.join(job.directory, 'Original alias.pdf');
  await fs.link(original, alias);
  await assert.rejects(checkDestination(alias, source), /unsafe/);
  await assert.rejects(checkDestination(original, source), /overwrite the source/);
  const output = path.join(job.directory, 'Existing result.pdf');
  await fs.writeFile(output, 'existing');
  await assert.rejects(publishOfficePdf(output, source, null, bytes), /appeared/);
  assert.equal(await fs.readFile(output, 'utf8'), 'existing');
  await publishOfficePdf(output, source, await checkDestination(output, source), bytes);
  assert.deepEqual(await fs.readFile(output), fixtures.text);
  assert.deepEqual(await fs.readFile(original), fixture);
  const encrypted = path.join(job.directory, 'Encrypted.docx');
  await fs.writeFile(encrypted, Buffer.from('d0cf11e0a1b11ae101', 'hex'));
  await assert.rejects(selectInput(encrypted), /unlocked, authorized/);
});

test('Windows package preflight rejects active content and blocked origins before engine startup', async t => {
  const job = await prepareJob('docx', 'microsoft');
  t.after(() => removeJob(job));
  const input = path.join(job.directory, 'Fixture.docx');
  const output = path.join(job.directory, 'output.pdf');
  const regular = (await officeFixtures()).docx;
  const archive = await JSZip.loadAsync(regular);
  archive.file('word/_rels/document.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="one" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/attachedTemplate" Target="https://example.invalid/template.dotx" TargetMode="External"/></Relationships>');
  const request = { action: 'convert', engine: 'microsoft', type: 'docx', input, output };
  await fs.writeFile(input, await archive.generateAsync({ type: 'nodebuffer' }));
  await assert.rejects(runHelper(request), /active or externally linked/);
  await fs.writeFile(input, regular);
  await fs.writeFile(input + ':Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\n');
  await assert.rejects(runHelper(request), /blocked by security/);
  await assert.rejects(fs.stat(output), { code: 'ENOENT' });
});

function mockChild(respond, killed = () => {}) {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  let bytes = '';
  child.stdin.setEncoding('utf8');
  child.stdin.on('data', part => { bytes += part; });
  child.stdin.on('end', () => {
    const replies = respond(JSON.parse(bytes));
    if (!replies) return;
    const body = replies.map(reply => JSON.stringify(reply) + '\n').join('');
    child.stdout.write(body.slice(0, 7));
    child.stdout.write(body.slice(7));
    child.emit('close', replies.at(-1).error ? 1 : 0);
  });
  child.kill = () => { killed(); setImmediate(() => child.emit('close', 1)); };
  return child;
}


test('Office version checks allow metadata-only changes but reject same-size edits and file replacement', async t => {
  const job = await prepareJob('docx', 'microsoft');
  t.after(() => removeJob(job));
  const input = path.join(job.directory, 'Source.docx');
  const bytes = (await officeFixtures()).docx;
  await fs.writeFile(input, bytes);
  const selected = await selectInput(input);
  const changedTime = new Date(selected.identity.mtimeMs - 10000);
  await fs.utimes(input, changedTime, changedTime);
  await checkInputVersion(selected);

  const modified = Buffer.from(bytes);
  modified[modified.length - 1] ^= 1;
  await fs.writeFile(input, modified);
  await fs.utimes(input, changedTime, changedTime);
  await assert.rejects(checkInputVersion(selected, 'after-export'), /changed during export/);

  await fs.rename(input, input + '.previous');
  await fs.writeFile(input, bytes);
  await assert.rejects(checkInputVersion(selected), /changed after selection/);
});