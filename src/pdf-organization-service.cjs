const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { UserError } = require('./files.cjs');

async function useOrganizationWorker(workerData, respond, transferList = []) {
  const worker = new Worker(path.join(__dirname, 'pdf-organization-worker.cjs'), {
    workerData,
    transferList,
    stdout: true,
    stderr: true,
    resourceLimits: { maxOldGenerationSizeMb: 512 },
  });
  // Some malformed PDFs cause parser diagnostics with raw PDF objects.
  worker.stdout.resume();
  worker.stderr.resume();

  let timer;
  let handling;
  const timeout = workerData.kind === 'inspect' ? 30_000 : 180_000;
  try {
    return await new Promise((resolve, reject) => {
      const stopped = () => reject(new UserError('Processing stopped. The PDF may be damaged or too complex.'));
      timer = setTimeout(() => reject(new UserError('Processing took too long. Try a smaller PDF or page range.')), timeout);
      worker.once('error', stopped);
      worker.once('exit', stopped);
      worker.on('message', message => {
        if (message.type === 'done') return resolve(message.result);
        if (message.type === 'failed') return reject(new UserError(message.error));
        if (message.type === 'progress') {
          respond?.progress(message);
          return;
        }
        handling = answer(message);
      });
    });
  } finally {
    clearTimeout(timer);
    await worker.terminate();
    // A timed-out worker may have requested a write that is already in progress.
    await handling;
  }

  async function answer(message) {
    try {
      if (message.type === 'read') {
        const bytes = await respond.read(message.id);
        worker.postMessage({ bytes }, [bytes.buffer]);
      } else if (message.type === 'save') {
        await respond.save(message.page, message.bytes);
        worker.postMessage({ ok: true });
      }
    } catch (error) {
      worker.postMessage({ error: error instanceof UserError ? error.message : 'Could not access the input or output file.' });
    }
  }
}

module.exports = { useOrganizationWorker };
