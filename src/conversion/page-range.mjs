export const MAX_EXPORT_PAGES = 500;
export const MAX_CANVAS_PIXELS = 24_000_000;

export function pageRange(input, pageCount) {
  if (!Number.isSafeInteger(pageCount) || pageCount < 1) throw new Error('This PDF has no pages.');
  if (input === null) {
    if (pageCount > MAX_EXPORT_PAGES) throw new Error('Choose a range of 500 pages or fewer.');
    return Array.from({ length: pageCount }, (_, index) => index + 1);
  }
  const pages = new Set();
  for (const part of input.split(',')) {
    const match = part.trim().match(/^(\d+)\s*(?:-\s*(\d+))?$/);
    if (!match) throw new Error('Enter a page range such as 1-3,5.');
    const first = Number(match[1]);
    const last = Number(match[2] ?? match[1]);
    if (!Number.isSafeInteger(last) || first < 1 || last < first || last > pageCount) {
      throw new Error(`Use increasing ranges with page numbers from 1 to ${pageCount}.`);
    }
    if (last - first >= MAX_EXPORT_PAGES) throw new Error('Choose a range of 500 pages or fewer.');
    for (let page = first; page <= last; page++) pages.add(page);
    if (pages.size > MAX_EXPORT_PAGES) throw new Error('Choose a range of 500 pages or fewer.');
  }
  return [...pages].sort((a, b) => a - b);
}

export function canvasSize(viewport) {
  const width = Math.ceil(viewport.width);
  const height = Math.ceil(viewport.height);
  if (!Number.isFinite(width * height) || width < 1 || height < 1 ||
      width > 16000 || height > 16000 || width * height > MAX_CANVAS_PIXELS) {
    throw new Error('The page is too large to render at this DPI. Try 150 DPI or export a smaller page.');
  }
  return { width, height };
}
