const { test } = require('node:test');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const { PassThrough } = require('node:stream');
const { EventEmitter } = require('node:events');
const { runHelper } = require('../src/office/engine.cjs');
const { completeOfficeExport, formatDiagnostics } = require('../src/office/conversion-result.cjs');
const { prepareJob, removeJob, selectInput, publishOfficePdf, validatedOutput } = require('../src/office/office-files.cjs');
const { officeFixtures } = require('./office-fixtures.cjs');
const { fixtures } = require('./fixtures.cjs');

const closeFailure = {
  operation: 'Document.Close',
  line: 350,
  exceptions: [{ type: 'System.Runtime.InteropServices.COMException', hresult: '0x80020005' }],
  stack: ['Close-OwnedDocument:220', 'Invoke-Microsoft:345', 'C:\\Private\\notes.ps1:11'],
  message: 'C:\\Private\\do-not-leak.docx',
};

function helperResult(success, cleanup) {
  return {
    outcome: !success ? 'export-failed' : cleanup.length ? 'exported-with-cleanup-warning' : 'exported',
    engine: 'microsoft', application: 'word', opened: true, exported: success, validated: success,
    primary: success ? null : 'export',
    failure: success ? null : { operation: 'Word.ExportAsFixedFormat', line: 314 },
    cleanup,
  };
}

async function runScenario(t, success, cleanup, occupyDestination = false) {
  const job = await prepareJob('docx', 'microsoft');
  t.after(() => removeJob(job));
  const input = path.join(job.directory, 'Private source.docx');
  const temporary = path.join(job.directory, 'private result.pdf');
  const output = path.join(job.directory, 'public result.pdf');
  await fs.writeFile(input, (await officeFixtures()).docx);
  const source = await selectInput(input);
  // Presence of plausible PDF bytes is deliberately insufficient when the API failed.
  await fs.writeFile(temporary, fixtures.text);
  if (occupyDestination) await fs.writeFile(output, 'previous result');
  const request = { action: 'convert', engine: 'microsoft', type: 'docx', input, output: temporary };
  const events = [];
  const report = await completeOfficeExport({
    request,
    onStage: stage => events.push(stage),
    validate: async () => {
      events.push('validation callback');
      return validatedOutput(temporary);
    },
    commit: async bytes => {
      events.push('commit callback');
      await publishOfficePdf(output, source, null, bytes);
      return { displayPath: output };
    },
    run: (message, options) => runHelper(message, {
      ...options,
      launch: () => protocolChild(request, helperResult(success, cleanup), success, events),
    }),
  });
  return { report, request, events, output };
}

test('PowerShell adapts the three application close signatures without emitting return values', async () => {
  const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const { stdout, stderr } = await promisify(execFile)(executable, [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File',
    path.join(__dirname, 'office-close-signatures.ps1'),
  ], { windowsHide: true });
  assert.equal(stdout.trim(), '');
  assert.equal(stderr.trim(), '');
});

test('a validated PDF is committed after a close failure and reported with a warning', async t => {
  const { report, request, events, output } = await runScenario(t, true, [closeFailure]);
  assert.equal(report.outcome, 'exported-with-cleanup-warning');
  assert.match(report.warning, /^PDF created, but the conversion document could not be closed automatically\./);
  assert.deepEqual(await fs.readFile(output), fixtures.text);
  assert.deepEqual(events, ['opening', 'exporting', 'validating', 'validation callback', 'closing', 'releasing', 'commit callback']);
  const diagnostics = formatDiagnostics(request, report);
  assert.match(diagnostics, /Microsoft Office \/ Word/);
  assert.match(diagnostics, /PDF committed: yes/);
  assert.match(diagnostics, /Document.Close/);
  assert.match(diagnostics, /0x80020005/);
  assert.match(diagnostics, /Ignored unexpected helper output lines: 2/);
  assert.doesNotMatch(diagnostics, /Private|do-not-leak/);
});

test('an export error remains primary when cleanup also fails, even when a temporary PDF exists', async t => {
  const { report, request, events, output } = await runScenario(t, false, [closeFailure], true);
  assert.equal(report.outcome, 'export-failed');
  assert.match(report.problem, /could not export/);
  assert.equal(report.warning, undefined);
  assert.equal(report.details.cleanup[0].operation, 'Document.Close');
  assert.equal(await fs.readFile(output, 'utf8'), 'previous result');
  assert.deepEqual(events, ['opening', 'exporting', 'closing', 'releasing']);
  const diagnostics = formatDiagnostics(request, report);
  assert.match(diagnostics, /Primary error: export/);
  assert.match(diagnostics, /PDF committed: no/);
});

test('normal export validates before cleanup and reports success only after the destination is published', async t => {
  const { report, output, events } = await runScenario(t, true, []);
  assert.equal(report.outcome, 'exported');
  assert.equal(report.warning, undefined);
  assert.deepEqual(events, ['opening', 'exporting', 'validating', 'validation callback', 'closing', 'releasing', 'commit callback']);
  assert.deepEqual(await fs.readFile(output), fixtures.text);
});

test('a validated export is never reported as saved when final publication fails', async t => {
  const { report, output } = await runScenario(t, true, [closeFailure], true);
  assert.equal(report.outcome, 'export-failed');
  assert.equal(report.destination, undefined);
  assert.match(report.problem, /appeared/);
  assert.equal(report.details.cleanup[0].operation, 'Document.Close');
  assert.equal(await fs.readFile(output, 'utf8'), 'previous result');
});

function protocolChild(request, result, success) {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  let pending = '';
  let sent = false;
  child.stdin.setEncoding('utf8');
  const send = data => child.stdout.write(JSON.stringify(data) + '\n');
  const finish = () => {
    send({ stage: 'closing' });
    send({ stage: 'releasing' });
    send({ kind: 'conversion-result', value: result });
    child.emit('close', 0);
  };
  child.stdin.on('data', chunk => {
    pending += chunk;
    const split = pending.indexOf('\n');
    if (split < 0) return;
    const message = JSON.parse(pending.slice(0, split));
    pending = pending.slice(split + 1);
    if (sent) {
      assert.equal(message.ok, true);
      finish();
      return;
    }
    assert.deepEqual(message, { ...request, validateOutput: true });
    sent = true;
    send({ stage: 'opening' });
    child.stdout.write('C:\\Private\\do-not-leak.docx\n' + 'x'.repeat(40000) + '\n');
    send({ stage: 'exporting' });
    if (success) {
      send({ stage: 'validating' });
      send({ kind: 'export-ready' });
    } else finish();
  });
  child.kill = () => child.emit('close', 1);
  return child;
}
