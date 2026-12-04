const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { checkLocalPath, UserError } = require('../files.cjs');

const formats = Object.freeze({
  docx: { name: 'Word', application: 'word', filter: 'writer_pdf_Export' },
  xlsx: { name: 'Excel', application: 'excel', filter: 'calc_pdf_Export' },
  pptx: { name: 'PowerPoint', application: 'powerpoint', filter: 'impress_pdf_Export' },
});
const engineNames = { microsoft: 'Microsoft Office', libreoffice: 'LibreOffice' };
const helper = path.join(__dirname, '../../scripts/office-export.ps1');
const timeout = 120_000;

function chooseEngine(preference, detected, type) {
  if (preference === 'automatic') {
    if (detected.microsoft[formats[type].application]) return 'microsoft';
    return detected.libreoffice ? 'libreoffice' : null;
  }
  if (!Object.hasOwn(engineNames, preference)) throw new UserError('Choose a supported Office engine.');
  return preference === 'microsoft'
    ? (detected.microsoft[formats[type].application] ? preference : null)
    : (detected.libreoffice ? preference : null);
}

function otherEngine(selected, detected, type) {
  return chooseEngine(selected === 'microsoft' ? 'libreoffice' : 'microsoft', detected, type);
}

function libreOfficeArguments(type, profileUrl, outputDirectory, input) {
  const disabled = { type: 'boolean', value: 'false' };
  const properties = type === 'xlsx' ? { SinglePageSheets: disabled }
    : type === 'pptx' ? { ExportHiddenSlides: disabled, ExportNotesPages: disabled, ExportOnlyNotesPages: disabled }
      : null;
  const filter = 'pdf:' + formats[type].filter + (properties ? ':' + JSON.stringify(properties) : '');
  return [
    '-env:UserInstallation=' + profileUrl, '--headless', '--nologo', '--nodefault',
    '--nofirststartwizard', '--norestore', '--convert-to', filter,
    '--outdir', outputDirectory, input,
  ];
}

function powershellSpec() {
  const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return { executable, args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'RemoteSigned', '-File', helper] };
}

function helperError(code) {
  const messages = {
    unsupported: 'The file is corrupt or is not a supported .docx, .xlsx, or .pptx document.',
    encrypted: 'This file appears password-protected or encrypted. Choose an unlocked, authorized copy.',
    blocked: 'The file is blocked by security settings or has restricted content. Review it in its Office application and use a trusted, authorized copy if permitted.',
    active: 'This document contains active or externally linked content. Use an authorized copy with those features removed.',
    chartsheets: 'This workbook contains visible chart sheets. Use Microsoft Excel or choose a copy containing visible worksheets only.',
    worksheets: 'The workbook has no visible worksheets to export.',
    session: 'This Microsoft Office application is already running or could not be isolated. Save your work and close that application before retrying.',
    startup: 'The selected engine could not start. Open the application yourself to check its installation, activation, and first-run prompts, then close it and retry.',
    missing: 'The selected engine or Office component is no longer available.',
    output: 'The engine did not create a PDF. Check whether the document opens normally and is allowed to export.',
    open: 'The engine could not open this document read-only. It may be damaged, password-protected, or blocked by Office settings.',
    export: 'The engine could not export this document. Check whether it is damaged, password-protected, or blocked by an Office policy.',
    cleanup: 'The engine could not close its conversion document cleanly. Check the Office window before retrying.',
    timeout: 'The engine timed out. Check for an Office prompt or a blocked file. A Microsoft Office session may need to be closed manually.',
  };
  const error = new UserError(messages[code] || messages.export);
  error.officeCode = code;
  return error;
}

function runHelper(request, { limit = timeout, launch = spawn, onStage = () => {}, validateOutput } = {}) {
  const { executable, args } = powershellSpec();
  return new Promise((resolve, reject) => {
    const child = launch(executable, args, {
      shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    });
    let result;
    let buffered = '';
    let discardingLine = false;
    let unexpectedLines = 0;
    let lastStage;
    let timedOut = false;
    let finished = false;
    let validationStarted = false;
    let validated = false;
    let graceTimer;
    const timer = setTimeout(() => {
      timedOut = true;
      // Only the exact helper is terminated. LibreOffice has its own Windows Job Object.
      child.kill();
      graceTimer = setTimeout(() => conclude(), 4000);
    }, limit);

    function finish(error, value) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(graceTimer);
      if (error) reject(error);
      else resolve(value);
    }

    function conclude(exitCode) {
      const closing = lastStage === 'closing' || lastStage === 'releasing';
      if (timedOut && !(validated && closing && validateOutput)) return finish(helperError('timeout'));
      if (result?.kind === 'conversion-result' && result.value && exitCode === 0) {
        const { value } = result;
        if (!validateOutput && value.primary) return finish(helperError(value.primary));
        return finish(null, { ...value, unexpectedLines });
      }
      if (validated && closing && validateOutput) {
        return finish(null, {
          outcome: 'exported-with-cleanup-warning', engine: request.engine,
          application: formats[request.type]?.application, opened: true, exported: true, validated: true,
          cleanup: [{ operation: timedOut ? 'Helper.CleanupTimeout' : 'Helper.CleanupInterrupted', stage: lastStage }],
          unexpectedLines,
        });
      }
      if (result?.error) return finish(helperError(result.error));
      if (exitCode === 0 && result?.kind === 'result') return finish(null, result.value);
      finish(helperError('export'));
    }

    async function verify() {
      if (validationStarted || finished || !validateOutput) return;
      validationStarted = true;
      try {
        await validateOutput();
        validated = true;
      } catch {
        // The parent retains the validation error, which may include a more precise cause.
      }
      if (!finished) child.stdin.end(JSON.stringify({ ok: validated }) + '\n', 'utf8');
    }

    function readLine(line) {
      if (!line.trim()) return;
      let event;
      try { event = JSON.parse(line); } catch {
        unexpectedLines++;
        return;
      }
      if (!event || typeof event !== 'object') {
        unexpectedLines++;
      } else if (['opening', 'exporting', 'validating', 'closing', 'releasing'].includes(event.stage)) {
        lastStage = event.stage;
        onStage(event.stage);
      } else if (event.kind === 'export-ready' && validateOutput && !validationStarted) {
        void verify();
      } else if (['result', 'conversion-result'].includes(event.kind) && !result) {
        result = event;
      } else {
        unexpectedLines++;
      }
    }

    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      let start = 0;
      while (start < chunk.length) {
        const newline = chunk.indexOf('\n', start);
        const end = newline === -1 ? chunk.length : newline;
        if (!discardingLine && buffered.length + end - start > 32768) {
          unexpectedLines++;
          buffered = '';
          discardingLine = true;
        }
        if (!discardingLine) buffered += chunk.slice(start, end);
        if (newline === -1) break;
        if (!discardingLine) readLine(buffered);
        buffered = '';
        discardingLine = false;
        start = newline + 1;
      }
    });
    child.once('error', () => finish(helperError('startup')));
    child.once('close', conclude);
    if (validateOutput) {
      child.stdin.write(JSON.stringify({ ...request, validateOutput: true }) + '\n', 'utf8');
    } else {
      child.stdin.end(JSON.stringify(request) + '\n', 'utf8');
    }
  });
}


async function discover(manual, run = runHelper) {
  const candidates = [manual];
  if (process.env.LOCALAPPDATA) {
    candidates.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'LibreOffice', 'program', 'soffice.exe'));
  }
  for (const root of [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]) {
    if (root) candidates.push(path.join(root, 'LibreOffice', 'program', 'soffice.exe'));
  }
  for (const dir of (process.env.PATH || '').split(path.delimiter).slice(0, 150)) {
    const clean = dir.trim().replace(/^"|"$/g, '');
    if (/^[a-z]:[\\/]/i.test(clean)) candidates.push(path.join(clean, 'soffice.exe'));
  }
  const paths = [];
  for (const file of new Set(candidates.filter(Boolean))) {
    try {
      checkLocalPath(file);
      const real = await fs.realpath(file);
      checkLocalPath(real);
      paths.push(real);
    } catch {}
  }
  const result = await run({ action: 'detect', paths }, { limit: 12000 });
  return result;
}

module.exports = {
  formats, engineNames, chooseEngine, otherEngine, libreOfficeArguments, runHelper, discover, helperError,
};
