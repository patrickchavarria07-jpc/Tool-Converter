const { parentPort, workerData } = require('node:worker_threads');
const { inspect, runOperation } = require('./pdf-organization.cjs');
const { UserError } = require('./files.cjs');

function request(type, data, transfer = []) {
  return new Promise((resolve, reject) => {
    parentPort.once('message', reply => {
      if (reply.error) reject(new UserError(reply.error));
      else resolve(reply.bytes);
    });
    parentPort.postMessage({ type, ...data }, transfer);
  });
}

async function start() {
  if (workerData.kind === 'inspect') return inspect(workerData.bytes);
  await runOperation(workerData.params, {
    read: id => request('read', { id }),
    save: (page, bytes) => request('save', { page, bytes }, [bytes.buffer]),
    progress: (message, value, total) => parentPort.postMessage({ type: 'progress', message, value, total }),
  });
}

start().then(result => {
  parentPort.postMessage({ type: 'done', result });
}).catch(error => {
  parentPort.postMessage({
    type: 'failed',
    error: error instanceof UserError ? error.message : 'The PDF operation could not be completed.',
  });
});
