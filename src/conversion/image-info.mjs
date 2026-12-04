export const IMAGE_LIMITS = {
  files: 50,
  fileBytes: 20_000_000,
  jobBytes: 75_000_000,
  imagePixels: 30_000_000,
  jobPixels: 100_000_000,
  dimension: 16_000,
};
export const FIT_DPI = 150;

function text(bytes, offset, value) {
  return [...value].every((letter, index) => bytes[offset + index] === letter.charCodeAt(0));
}

function density(x, y) {
  return x >= 36 && x <= 1200 && Math.abs(x - y) <= x * 0.01 ? x : undefined;
}

function exif(bytes) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    const little = text(bytes, 0, 'II');
    if ((!little && !text(bytes, 0, 'MM')) || data.getUint16(2, little) !== 42) return {};
    const ifd = data.getUint32(4, little);
    const count = data.getUint16(ifd, little);
    const entries = new Map();
    const end = Math.min(ifd + 2 + count * 12, data.byteLength - 3);
    for (let offset = ifd + 2; offset + 12 <= end; offset += 12) {
      if (data.getUint32(offset + 4, little) !== 1) continue;
      const tag = data.getUint16(offset, little);
      const type = data.getUint16(offset + 2, little);
      if (type === 3) entries.set(tag, data.getUint16(offset + 8, little));
      if (type === 5) {
        const value = data.getUint32(offset + 8, little);
        if (value + 8 <= data.byteLength) {
          entries.set(tag, data.getUint32(value, little) / data.getUint32(value + 4, little));
        }
      }
    }
    const orientation = entries.get(0x0112);
    const units = entries.get(0x0128);
    const factor = units === 3 ? 2.54 : units === 2 ? 1 : 0;
    return {
      orientation: orientation >= 1 && orientation <= 8 ? orientation : undefined,
      dpi: density(entries.get(0x011a) * factor, entries.get(0x011b) * factor),
    };
  } catch {
    return {};
  }
}

function readPng(bytes, data) {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (!signature.every((value, index) => bytes[index] === value) || data.getUint32(8) !== 13 ||
      !text(bytes, 12, 'IHDR')) throw new Error('The file is not a valid PNG.');
  const width = data.getUint32(16);
  const height = data.getUint32(20);
  let physical;
  let metadata = {};
  let hasImage = false;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = data.getUint32(offset);
    const end = offset + 12 + length;
    if (end > bytes.length) break;
    if (text(bytes, offset + 4, 'acTL')) throw new Error('Choose a still PNG. Animated PNG is unsupported.');
    if (text(bytes, offset + 4, 'pHYs') && length === 9 && bytes[offset + 16] === 1) {
      physical = density(data.getUint32(offset + 8) * 0.0254, data.getUint32(offset + 12) * 0.0254);
    }
    if (text(bytes, offset + 4, 'eXIf')) metadata = exif(bytes.subarray(offset + 8, end - 4));
    if (text(bytes, offset + 4, 'IDAT')) hasImage = true;
    if (text(bytes, offset + 4, 'IEND') && hasImage) {
      return { width, height, orientation: metadata.orientation ?? 1, dpi: physical ?? metadata.dpi };
    }
    offset = end;
  }
  throw new Error('The PNG is incomplete or damaged.');
}

function readJpeg(bytes, data) {
  if (data.getUint16(0) !== 0xffd8) throw new Error('The file is not a valid JPEG.');
  let width;
  let height;
  let physical;
  let metadata = {};
  const exifSegments = [];
  for (let offset = 2; offset + 4 <= bytes.length;) {
    const start = offset;
    if (bytes[offset++] !== 0xff) break;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xda && width && height) {
      return { width, height, orientation: metadata.orientation ?? 1, dpi: metadata.dpi ?? physical, exifSegments };
    }
    if (offset + 2 > bytes.length) break;
    const length = data.getUint16(offset);
    const end = offset + length;
    const payload = offset + 2;
    if (length < 2 || end > bytes.length) break;
    if ([0xc0, 0xc1, 0xc2].includes(marker) && length >= 8) {
      height = data.getUint16(payload + 1);
      width = data.getUint16(payload + 3);
    }
    if (marker === 0xe0 && length >= 14 && text(bytes, payload, 'JFIF\0')) {
      const units = bytes[payload + 7];
      const factor = units === 2 ? 2.54 : units === 1 ? 1 : 0;
      physical = density(data.getUint16(payload + 8) * factor, data.getUint16(payload + 10) * factor);
    }
    if (marker === 0xe1 && length >= 8 && text(bytes, payload, 'Exif\0\0')) {
      metadata = exif(bytes.subarray(payload + 6, end));
      exifSegments.push([start, end]);
    }
    offset = end;
  }
  throw new Error('The JPEG is incomplete, damaged, or uses an unsupported encoding.');
}

export function inspectImage(bytes, format) {
  if (bytes.length < 33) throw new Error('The image is empty or incomplete.');
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const info = format === 'png' ? readPng(bytes, data) : readJpeg(bytes, data);
  const { width, height } = info;
  if (!width || !height || width > IMAGE_LIMITS.dimension || height > IMAGE_LIMITS.dimension ||
      width * height > IMAGE_LIMITS.imagePixels) {
    throw new Error('The image exceeds 30 megapixels or 16,000 pixels on one side, or has invalid dimensions.');
  }
  return info;
}

export function jpegWithoutExif(bytes, segments) {
  if (!segments.length) return bytes;
  const length = bytes.length - segments.reduce((total, [start, end]) => total + end - start, 0);
  const result = new Uint8Array(length);
  let offset = 0;
  let written = 0;
  for (const [start, end] of segments) {
    result.set(bytes.subarray(offset, start), written);
    written += start - offset;
    offset = end;
  }
  result.set(bytes.subarray(offset), written);
  return result;
}
