const { parentPort, workerData } = require('node:worker_threads');
const { UserError } = require('./files.cjs');
const { makeTextDocument } = require('./conversion/text-to-document.cjs');

makeTextDocument(workerData.text, workerData.options).then(output => {
  const bytes = Uint8Array.from(output);
  parentPort.postMessage({ bytes }, [bytes.buffer]);
}).catch(error => {
  parentPort.postMessage({ error: error instanceof UserError ? error.message : 'Could not generate the document.' });
});
