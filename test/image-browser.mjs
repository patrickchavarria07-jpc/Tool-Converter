import { exportPdfImages } from '/conversion/pdf-to-images.mjs';

async function encodeFixture(width, height, format, draw) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  draw(context);
  const blob = await new Promise(resolve => canvas.toBlob(resolve, format, 1));
  return new Uint8Array(await blob.arrayBuffer());
}

function addOrientation(jpeg) {
  // Little-endian TIFF IFD storing EXIF orientation 6 (90 degrees clockwise).
  const segment = Uint8Array.of(255, 225, 0, 34, 69, 120, 105, 102, 0, 0,
    73, 73, 42, 0, 8, 0, 0, 0, 1, 0, 18, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0);
  const bytes = new Uint8Array(jpeg.length + segment.length);
  bytes.set(jpeg.subarray(0, 2));
  bytes.set(segment, 2);
  bytes.set(jpeg.subarray(2), 2 + segment.length);
  return bytes;
}

window.makeImageFixtures = async () => {
  const portrait = await encodeFixture(40, 80, 'image/png', context => {
    context.fillStyle = '#ff0000';
    context.fillRect(0, 0, 20, 40);
  });
  const landscape = await encodeFixture(80, 40, 'image/jpeg', context => {
    context.fillStyle = '#00ff00';
    context.fillRect(0, 0, 40, 40);
    context.fillStyle = '#0000ff';
    context.fillRect(40, 0, 40, 40);
  });
  // Store the photo at 300 DPI to exercise the physical-size metadata path.
  const data = new DataView(landscape.buffer);
  landscape[13] = 1;
  data.setUint16(14, 300);
  data.setUint16(16, 300);
  return {
    portrait: Array.from(portrait),
    landscape: Array.from(landscape),
    oriented: Array.from(addOrientation(landscape)),
  };
};

async function examine(bytes, type, points) {
  const bitmap = await createImageBitmap(new Blob([bytes], { type }));
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext('2d');
  context.drawImage(bitmap, 0, 0);
  try {
    return {
      width: bitmap.width,
      height: bitmap.height,
      samples: points.map(([x, y]) => Array.from(context.getImageData(
        Math.floor(x * bitmap.width), Math.floor(y * bitmap.height), 1, 1).data)),
    };
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}

window.examineImage = (input, type, points) => examine(Uint8Array.from(input), type, points);

window.examinePdf = async (input, points) => {
  const result = [];
  await exportPdfImages(Uint8Array.from(input), { range: null, dpi: 150, format: 'png', quality: 90 },
    () => {}, async (_number, bytes) => result.push(await examine(bytes, 'image/png', points)), () => {});
  return result;
};
