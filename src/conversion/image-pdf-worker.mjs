import { buildImagePdf } from '/conversion/images-to-pdf.mjs';

let pending;
self.onmessage = async ({ data }) => {
  if (data.type === 'image') {
    const resolve = pending;
    pending = undefined;
    resolve?.(data);
    return;
  }
  if (data.type !== 'build') return;
  try {
    const bytes = await buildImagePdf(data.images, async id => {
      const reply = await new Promise(resolve => {
        pending = resolve;
        self.postMessage({ type: 'read', id });
      });
      if (reply.error) throw new Error(reply.error);
      return { bytes: reply.bytes };
    }, data.options, (message, value, total) => self.postMessage({ type: 'progress', message, value, total }));
    self.postMessage({ type: 'done', bytes }, [bytes.buffer]);
  } catch (error) {
    self.postMessage({ type: 'error', message: error.message });
  }
};
