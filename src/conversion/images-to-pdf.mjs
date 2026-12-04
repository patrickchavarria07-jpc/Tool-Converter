import {
  PDFDocument, rgb, pushGraphicsState, popGraphicsState, concatTransformationMatrix,
} from '/pdf-lib.mjs';
import { FIT_DPI, inspectImage, jpegWithoutExif } from '/conversion/image-info.mjs';

const sizes = { a4: [595.2756, 841.8898], letter: [612, 792] };
const orientations = [
  [1, 0, 0, 1, 0, 0], [-1, 0, 0, 1, 1, 0],
  [-1, 0, 0, -1, 1, 1], [1, 0, 0, -1, 0, 1],
  [0, -1, -1, 0, 1, 1], [0, -1, 1, 0, 0, 1],
  [0, 1, 1, 0, 0, 0], [0, 1, -1, 0, 1, 0],
];

export function placement(info, options) {
  const rotated = info.orientation >= 5;
  const [imageWidth, imageHeight] = rotated ? [info.height, info.width] : [info.width, info.height];
  const margin = options.margin === 'standard' ? 36 : 0;
  let width;
  let height;
  if (options.size === 'fit') {
    const scale = 72 / (info.dpi ?? FIT_DPI);
    width = imageWidth * scale + 2 * margin;
    height = imageHeight * scale + 2 * margin;
  } else {
    [width, height] = sizes[options.size];
    if (options.orientation === 'landscape') [width, height] = [height, width];
  }
  if (Math.max(width, height) > 14400) {
    throw new Error('The image metadata produces a page over 200 inches wide or tall. Choose A4 or Letter.');
  }
  const scale = Math.min((width - 2 * margin) / imageWidth, (height - 2 * margin) / imageHeight);
  const w = imageWidth * scale;
  const h = imageHeight * scale;
  const [a, b, c, d, e, f] = orientations[info.orientation - 1];
  return { width, height, matrix: [a * w, b * h, c * w, d * h, (width - w) / 2 + e * w, (height - h) / 2 + f * h] };
}

export async function buildImagePdf(images, read, options, progress) {
  const pdf = await PDFDocument.create();
  for (const [index, image] of images.entries()) {
    progress(`Adding image ${index + 1} of ${images.length}…`, index, images.length);
    const { bytes } = await read(image.id);
    let info;
    let embedded;
    try {
      info = inspectImage(bytes, image.format);
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/' + image.format }));
      bitmap.close();
      embedded = image.format === 'png'
        ? await pdf.embedPng(bytes)
        : await pdf.embedJpg(jpegWithoutExif(bytes, info.exifSegments));
      await embedded.embed();
    } catch {
      throw new Error(`Could not read “${image.name}”. The image may be damaged or unsupported.`);
    }
    const { width, height, matrix } = placement(info, options);
    const page = pdf.addPage([width, height]);
    page.drawRectangle({ x: 0, y: 0, width, height, color: rgb(1, 1, 1), borderWidth: 0 });
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...matrix));
    page.drawImage(embedded, { x: 0, y: 0, width: 1, height: 1 });
    page.pushOperators(popGraphicsState());
  }
  progress('Building the PDF…');
  return pdf.save();
}
