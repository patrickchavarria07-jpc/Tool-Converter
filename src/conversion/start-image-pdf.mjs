export async function startImagePdf(images, read, options, progress) {
  const worker = new Worker('/conversion/image-pdf-worker.mjs', { type: 'module' });
  try {
    return await new Promise((resolve, reject) => {
      worker.onerror = () => reject(new Error('The local image conversion worker stopped. Close and reopen the app.'));
      worker.onmessage = async ({ data }) => {
        switch (data.type) {
          case 'read':
            try {
              const { bytes } = await read(data.id);
              worker.postMessage({ type: 'image', bytes }, [bytes.buffer]);
            } catch (error) {
              worker.postMessage({ type: 'image', error: error.message });
            }
            break;
          case 'progress':
            progress(data.message, data.value, data.total);
            break;
          case 'done':
            resolve(data.bytes);
            break;
          case 'error':
            reject(new Error(data.message));
            break;
        }
      };
      // The worker needs opaque identifiers and format information only.
      worker.postMessage({ type: 'build', images: images.map(({ id, name, format }) => ({ id, name, format })), options });
    });
  } finally {
    worker.terminate();
  }
}
