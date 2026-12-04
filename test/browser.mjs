import { convertPdf } from '/conversion/pdf-to-word.mjs';

window.runConversion = async data => {
  const status = [];
  try {
    const result = await convertPdf(Uint8Array.from(data), message => status.push(message));
    return { bytes: Array.from(result.bytes), warnings: result.warnings, status };
  } catch (error) {
    return { error: error.message };
  }
};

window.checkLocalAssets = async () => {
  const resources = [
    '/pdf/cmaps/78-EUC-H.bcmap',
    '/pdf/standard_fonts/LiberationSans-Regular.ttf',
    '/pdf/wasm/openjpeg.wasm',
    '/pdf/iccs/CGATS001Compat-v2-micro.icc',
  ];
  return Promise.all(resources.map(async path => {
    const response = await fetch(path);
    return response.ok && (await response.arrayBuffer()).byteLength > 0;
  }));
};
