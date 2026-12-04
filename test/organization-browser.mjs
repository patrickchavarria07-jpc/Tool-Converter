import { PDFWorker, getDocument } from '/pdf/build/pdf.mjs';

window.readOrganizationPdf = async data => {
  const port = new Worker(new URL('/pdf/build/pdf.worker.mjs', location.href), { type: 'module' });
  const worker = new PDFWorker({ port });
  const loading = getDocument({ data: Uint8Array.from(data), worker, verbosity: 0 });
  try {
    const document = await loading.promise;
    const result = [];
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      try {
        const { items } = await page.getTextContent();
        result.push(items.map(item => item.str).filter(Boolean).join(' '));
      } finally {
        page.cleanup();
      }
    }
    return result;
  } finally {
    await loading.destroy();
    worker.destroy();
    port.terminate();
  }
};
