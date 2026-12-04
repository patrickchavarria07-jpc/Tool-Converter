const { runHelper, helperError, formats, engineNames } = require('./engine.cjs');
const { UserError } = require('../files.cjs');

const closeWarning = 'PDF created, but the conversion document could not be closed automatically.';

async function completeOfficeExport({ request, validate, commit, onStage, run = runHelper }) {
  let bytes;
  let validationWarning;
  let details;
  try {
    details = await run(request, {
      onStage,
      validateOutput: async () => {
        try {
          bytes = await validate();
        } catch (error) {
          validationWarning = error;
          throw error;
        }
      },
    });
    if (details?.outcome === 'export-failed') {
      const failure = details.primary === 'output' && validationWarning instanceof UserError
        ? validationWarning : helperError(details.primary || 'export');
      return { outcome: 'export-failed', problem: failure.message, code: details.primary, details };
    }
    if (!bytes || details?.exported !== true || details?.validated !== true ||
        !['exported', 'exported-with-cleanup-warning'].includes(details.outcome)) {
      throw helperError('output');
    }
    const destination = await commit(bytes);
    const cleanup = details.cleanup || [];
    const warned = details.outcome === 'exported-with-cleanup-warning' || cleanup.length > 0;
    const closeFailed = cleanup.some(item => item.operation === 'Document.Close' ||
      (item.operation?.startsWith('Helper.Cleanup') && item.stage === 'closing'));
    let warning;
    if (warned) {
      warning = closeFailed ? closeWarning + ' If it is still open, close only the conversion document without saving.' :
        'PDF created, but Office automation cleanup was incomplete. Check the relevant Office window before retrying.';
    }
    return { outcome: warned ? 'exported-with-cleanup-warning' : 'exported', destination, warning, details };
  } catch (error) {
    const failure = error instanceof UserError ? error.message : 'Could not prepare or finish the local export.';
    return { outcome: 'export-failed', problem: failure, code: error.officeCode, details };
  }
}

function formatDiagnostics(request, result) {
  const { details } = result;
  const label = engineNames[request.engine] || 'Office';
  const application = formats[request.type]?.name || 'Office';
  const yesNo = (key, fallback = 'unknown') => details?.[key] === true ? 'yes'
    : details?.[key] === false ? 'no' : fallback;
  const lines = [
    'Engine: ' + label + ' / ' + application,
    'Open completed: ' + yesNo('opened'),
    'Export API completed: ' + yesNo('exported'),
    'Temporary PDF validated: ' + yesNo('validated'),
    'PDF committed: ' + (result.destination ? 'yes' : 'no'),
  ];
  if (result.code && /^[a-z-]+$/.test(result.code)) lines.push('Primary error: ' + result.code);
  if (details?.failure) addStep(lines, 'Failure', details.failure);
  for (const step of (Array.isArray(details?.cleanup) ? details.cleanup.slice(0, 12) : [])) addStep(lines, 'Cleanup', step);
  if (Number.isInteger(details?.unexpectedLines) && details.unexpectedLines > 0) {
    lines.push('Ignored unexpected helper output lines: ' + details.unexpectedLines);
  }
  return lines.join('\n');
}

function addStep(lines, label, step) {
  if (!step || typeof step.operation !== 'string' || !/^[A-Za-z][A-Za-z.]{1,60}$/.test(step.operation)) return;
  const line = Number.isInteger(step.line) && step.line > 0 ? ' (helper line ' + step.line + ')' : '';
  lines.push(label + ': ' + step.operation + line);
  for (const error of (Array.isArray(step.exceptions) ? step.exceptions.slice(0, 4) : [])) {
    if (error && /^[A-Za-z][A-Za-z0-9_.+]{1,100}$/.test(error.type) && /^0x[A-Fa-f0-9]{8}$/.test(error.hresult)) {
      lines.push('  ' + error.type + ' ' + error.hresult);
    }
  }
  const stack = (Array.isArray(step.stack) ? step.stack : [])
    .filter(frame => typeof frame === 'string' && /^[A-Za-z0-9_.:<>-]{1,70}:[0-9]+$/.test(frame))
    .slice(0, 5);
  if (stack.length) lines.push('  Stack: ' + stack.join(' → '));
}

module.exports = { completeOfficeExport, formatDiagnostics };
