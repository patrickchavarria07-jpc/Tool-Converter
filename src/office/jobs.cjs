const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { dialog, shell } = require('electron');
const { checkLocalPath, UserError } = require('../files.cjs');
const { completeOfficeExport, formatDiagnostics } = require('./conversion-result.cjs');
const { formats, engineNames, chooseEngine, otherEngine, discover, runHelper, libreOfficeArguments } = require('./engine.cjs');
const {
  selectInput, checkDestination, prepareJob, jobLocations, validatedOutput,
  publishOfficePdf, removeJob, checkInputVersion,
} = require('./office-files.cjs');

const retryable = ['startup', 'session', 'output', 'export', 'timeout', 'chartsheets'];

function registerOfficeJobs(endpoint, getWindow, checkIdle) {
  let input;
  let output;
  let manual;

  function sanitized(detected) {
    return { microsoft: detected.microsoft, libreoffice: !!detected.libreoffice };
  }

  async function select(file) {
    const details = await selectInput(file);
    input = { ...details, id: randomUUID() };
    output = undefined;
    return { id: input.id, name: input.name, type: input.type };
  }

  endpoint('office-detect', 'Could not check Office installations. Verify that the desktop applications are installed.', async () => {
    checkIdle();
    return sanitized(await discover(manual));
  });
  endpoint('office-locate', 'Could not verify the selected LibreOffice installation.', async () => {
    checkIdle();
    const choice = await dialog.showOpenDialog(getWindow(), {
      title: 'Locate the LibreOffice soffice executable',
      filters: [{ name: 'LibreOffice launcher', extensions: ['exe', 'com'] }],
      properties: ['openFile', 'dontAddToRecent'],
    });
    if (choice.canceled) return null;
    const candidate = choice.filePaths[0];
    checkLocalPath(candidate);
    const resolved = await require('node:fs/promises').realpath(candidate);
    checkLocalPath(resolved);
    const verified = await runHelper({ action: 'probe', executable: resolved }, { limit: 10000 });
    if (!verified) throw new UserError('Choose soffice.exe or soffice.com in the program folder of an installed LibreOffice copy.');
    manual = verified;
    return sanitized(await discover(manual));
  });
  endpoint('office-browse', 'Could not open that Office document.', async () => {
    checkIdle();
    const choice = await dialog.showOpenDialog(getWindow(), {
      title: 'Choose an Office document',
      filters: [{ name: 'Word, Excel, and PowerPoint', extensions: ['docx', 'xlsx', 'pptx'] }],
      properties: ['openFile', 'dontAddToRecent'],
    });
    return choice.canceled ? null : select(choice.filePaths[0]);
  });
  endpoint('office-drop', 'Could not open the dropped Office document.', file => {
    checkIdle();
    return select(file);
  });
  endpoint('office-clear', 'Could not clear the selected Office document.', id => {
    checkIdle();
    if (input?.id === id) {
      input = undefined;
      output = undefined;
    }
    return { ok: true };
  });
  endpoint('office-convert', 'Could not complete Office export. Check the source and output folder.', async (id, preference) => {
    checkIdle();
    if (typeof id !== 'string' || input?.id !== id) throw new UserError('Choose an Office document first.');
    const current = input;
    const report = message => {
      const contents = getWindow()?.webContents;
      if (contents && !contents.isDestroyed()) contents.send('office-progress', message);
    };
    report('Checking installed engines…');
    const detected = await discover(manual);
    const engine = chooseEngine(preference, detected, current.type);
    if (!engine) {
      const name = formats[current.type].name;
      throw new UserError(preference === 'microsoft' ? 'Microsoft ' + name + ' is unavailable.' :
        preference === 'libreoffice' ? 'LibreOffice is unavailable.' : 'Install Microsoft ' + name + ' or LibreOffice to export this file.');
    }
    const label = engineNames[engine];
    report('Choose where to save the PDF…');
    const choice = await dialog.showSaveDialog(getWindow(), {
      title: 'Save exported PDF',
      defaultPath: path.join(path.dirname(current.input), path.parse(current.name).name + '.pdf'),
      filters: [{ name: 'PDF document', extensions: ['pdf'] }],
      properties: ['dontAddToRecent'],
    });
    if (choice.canceled) return null;
    const destination = path.extname(choice.filePath) ? choice.filePath : choice.filePath + '.pdf';
    let approved;
    try {
      approved = await checkDestination(destination, current);
    } catch (error) {
      if (error instanceof UserError) throw error;
      throw new UserError('The output folder is unavailable. Choose a writable local folder.');
    }
    if (approved) {
      const confirm = await dialog.showMessageBox(getWindow(), {
        type: 'warning', title: 'Replace PDF?', message: 'A file with this name already exists.',
        detail: path.basename(destination), buttons: ['Keep Existing', 'Replace'], defaultId: 0, cancelId: 0, noLink: true,
      });
      if (confirm.response !== 1) return { canceled: true };
    }

    let job;
    let conversion;
    let diagnostics;
    let cleanup;
    let retry;

    try {
      report('Preparing a private export folder…');
      await checkInputVersion(current);
      job = await prepareJob(current.type, engine);
      const locations = await jobLocations(job);
      const request = {
        action: 'convert', engine, type: current.type, input: current.input, output: locations.output,
      };
      if (engine === 'libreoffice') {
        request.executable = detected.libreoffice;
        request.staged = locations.staged;
        request.arguments = libreOfficeArguments(current.type, locations.profileUrl, locations.outputDirectory, locations.staged);
      }
      report('Opening the document with ' + label + '…');
      const progress = {
        opening: 'Checking the source document…',
        exporting: 'Exporting PDF with ' + label + '…',
        validating: 'Validating the temporary PDF…',
        closing: 'Closing only the conversion document…',
        releasing: 'Releasing Office automation resources…',
      };
      conversion = await completeOfficeExport({
        request,
        onStage: stage => report(progress[stage]),
        validate: () => validatedOutput(locations.output),
        commit: async bytes => {
          await checkInputVersion(current, 'after-export');
          report('Saving the validated PDF to the chosen destination…');
          try {
            await publishOfficePdf(destination, current, approved, bytes);
          } catch (error) {
            if (error instanceof UserError) throw error;
            throw new UserError('Could not write the PDF. Choose a writable local NTFS folder or close the existing PDF.');
          }
          output = { id: randomUUID(), directory: path.dirname(destination) };
          return { id: output.id, displayPath: destination };
        },
      });
      diagnostics = formatDiagnostics(request, conversion);
      if (retryable.includes(conversion.code)) retry = otherEngine(engine, detected, current.type);
    } catch (error) {
      conversion = {
        outcome: 'export-failed',
        problem: error instanceof UserError ? error.message : 'Could not prepare the local export.',
      };
    } finally {
      if (job) {
        try { await removeJob(job); }
        catch {
          cleanup = 'The private job folder could not be fully removed. After closing the conversion document, check ' +
            path.basename(job.directory) + ' in %TEMP%.';
        }
      }
    }
    return {
      ...conversion.destination,
      outcome: conversion.outcome,
      problem: conversion.problem,
      warning: conversion.warning,
      cleanup, diagnostics, retry, engine: label,
    };

  });

  endpoint('office-open-output', 'Could not open the output folder.', async id => {
    if (!output || output.id !== id || await shell.openPath(output.directory)) {
      throw new UserError('Could not open the output folder.');
    }
    return { ok: true };
  });
}

module.exports = { registerOfficeJobs };
