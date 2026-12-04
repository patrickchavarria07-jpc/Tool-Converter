// PDF.js supplies coordinates in points. Word uses twentieths of a point.
const pdfWordLayout = (() => {
  const twips = points => Math.round(points * 20);
  const near = (a, b, tolerance = 1.5) => Math.abs(a - b) <= tolerance;
  const point = ([a, b, c, d, e, f], x, y) => [a * x + c * y + e, b * x + d * y + f];

  function fontProperties(name, family) {
    const clean = (name || '').replace(/^[A-Z]{6}\+/, '');
    const base = clean.replace(/[-,](?:bold|italic|oblique|regular|roman|medium|light|black|semibold|demi).*$/i, '')
      .replace(/(?:Bold|Italic|Oblique|MT|PS)+$/g, '');
    const aliases = {
      Helvetica: 'Arial', Times: 'Times New Roman', Courier: 'Courier New',
      Arial: 'Arial', TimesNewRoman: 'Times New Roman', CourierNew: 'Courier New',
      LiberationSans: 'Arial', LiberationSerif: 'Times New Roman', LiberationMono: 'Courier New',
    };
    const fallback = { serif: 'Times New Roman', 'sans-serif': 'Arial', monospace: 'Courier New' };
    return {
      font: aliases[base] || base || fallback[family] || family || 'Arial',
      bold: /bold|black|demi/i.test(clean),
      italics: /italic|oblique/i.test(clean),
    };
  }

  function findLines(items, styles, viewport, util, fontNames) {
    const runs = items.filter(item => item.str?.trim()).map(item => {
      const [a, b, c, d, x, baseline] = util.transform(viewport.transform, item.transform);
      const size = Math.hypot(c, d) || Math.hypot(a, b) || 10;
      const style = styles[item.fontName] || {};
      const ascent = Number.isFinite(style.ascent) ? style.ascent : 0.8;
      const descent = Number.isFinite(style.descent) ? Math.abs(style.descent) : 0.2;
      const bullet = /^[\uf0b7\u2022]$/.test(item.str.trim());
      const font = fontProperties(fontNames.get(item.fontName), style.fontFamily);
      return {
        text: bullet ? '•' : item.str, bullet, x, baseline, size, rtl: item.dir === 'rtl',
        right: x + item.width * viewport.scale,
        top: baseline - size * ascent,
        bottom: baseline + size * descent,
        ...font,
        font: bullet ? 'Arial' : font.font,
      };
    });
    const groups = [];
    for (const run of runs.sort((a, b) => a.baseline - b.baseline)) {
      const previous = groups.at(-1);
      if (previous && near(previous[0].baseline, run.baseline, Math.max(1.5, run.size * 0.2))) {
        previous.push(run);
      } else {
        groups.push([run]);
      }
    }
    return groups.map(group => {
      group.sort((a, b) => a.x - b.x);
      return {
        runs: group,
        x: group[0].x,
        right: group.reduce((right, run) => Math.max(right, run.right), -Infinity),
        top: group.reduce((top, run) => Math.min(top, run.top), Infinity),
        bottom: group.reduce((bottom, run) => Math.max(bottom, run.bottom), -Infinity),
        size: group.reduce((size, run) => Math.max(size, run.size), 0),
      };
    }).sort((a, b) => a.top - b.top);
  }

  function pageObjects({ fnArray, argsArray }, ops, util, viewport) {
    const horizontal = [];
    const vertical = [];
    const images = [];
    const filledRects = [];
    const stack = [];
    let matrix = viewport.transform;

    function boundsOf(corners) {
      const xs = corners.map(([x]) => x);
      const ys = corners.map(([, y]) => y);
      const left = Math.max(0, Math.min(...xs));
      const top = Math.max(0, Math.min(...ys));
      const right = Math.min(viewport.width, Math.max(...xs));
      const bottom = Math.min(viewport.height, Math.max(...ys));
      return { left, top, right, bottom };
    }

    function addImage(transform) {
      const rectangle = boundsOf([[0, 0], [0, 1], [1, 0], [1, 1]].map(corner => point(transform, ...corner)));
      const { left, top, right, bottom } = rectangle;
      if (right - left < 1 || bottom - top < 1) return;
      if (!images.some(image => [left, top, right, bottom].every((edge, i) =>
        near(edge, [image.left, image.top, image.right, image.bottom][i], 0.25)))) {
        images.push(rectangle);
      }
    }

    function addFilledRect(vertices) {
      const corners = vertices.map(vertex => point(matrix, ...vertex));
      if (corners.length === 5 && corners[0].every((coordinate, i) => near(coordinate, corners[4][i], 0.05))) {
        corners.pop();
      }
      if (corners.length !== 4 || !corners.every(([x, y], i) => {
        const [nextX, nextY] = corners[(i + 1) % 4];
        return near(x, nextX, 0.05) !== near(y, nextY, 0.05);
      })) return;
      const rect = boundsOf(corners);
      if (rect.right - rect.left >= 2 && rect.bottom - rect.top >= 3) filledRects.push(rect);
    }
    function addSegment(from, to) {
      const [x1, y1] = point(matrix, ...from);
      const [x2, y2] = point(matrix, ...to);
      if (near(y1, y2, 0.6) && Math.abs(x1 - x2) >= 8) {
        horizontal.push({ axis: y1, start: Math.min(x1, x2), end: Math.max(x1, x2) });
      }
      if (near(x1, x2, 0.6) && Math.abs(y1 - y2) >= 8) {
        vertical.push({ axis: x1, start: Math.min(y1, y2), end: Math.max(y1, y2) });
      }
    }
    for (let index = 0; index < fnArray.length; index++) {
      const args = argsArray[index];
      switch (fnArray[index]) {
        case ops.save: stack.push(matrix); break;
        case ops.restore: matrix = stack.pop() || viewport.transform; break;
        case ops.transform: matrix = util.transform(matrix, args); break;
        case ops.paintFormXObjectBegin:
          stack.push(matrix);
          if (args[0]) matrix = util.transform(matrix, args[0]);
          break;
        case ops.paintFormXObjectEnd:
          matrix = stack.pop() || viewport.transform;
          break;
        case ops.paintImageXObject:
        case ops.paintInlineImageXObject:
          addImage(matrix);
          break;
        case ops.paintImageXObjectRepeat: {
          const [, scaleX, scaleY, positions] = args;
          for (let i = 0; i < positions.length; i += 2) {
            addImage(util.transform(matrix, [scaleX, 0, 0, scaleY, positions[i], positions[i + 1]]));
          }
          break;
        }
        case ops.paintInlineImageXObjectGroup:
          for (const entry of args[1]) addImage(util.transform(matrix, entry.transform));
          break;
        case ops.constructPath: {
          // ConstructPath in the pinned PDF.js build uses packed DrawOPS.
          const [paint, [path], bounds] = args;
          if (!path || !bounds || paint === ops.endPath) break;
          const stroked = [ops.stroke, ops.closeStroke, ops.fillStroke, ops.eoFillStroke,
            ops.closeFillStroke, ops.closeEOFillStroke].includes(paint);
          const filled = paint !== ops.stroke && paint !== ops.closeStroke;
          if (!stroked) {
            const [x1, y1, x2, y2] = bounds;
            if (y2 - y1 <= 2) addSegment([x1, (y1 + y2) / 2], [x2, (y1 + y2) / 2]);
            if (x2 - x1 <= 2) addSegment([(x1 + x2) / 2, y1], [(x1 + x2) / 2, y2]);
          }
          let start;
          let previous;
          let vertices = [];
          for (let i = 0; i < path.length;) {
            const command = path[i++];
            if (command === 4) {
              if (stroked && previous && start) addSegment(previous, start);
              previous = start;
              continue;
            }
            const length = command === 2 ? 6 : command === 3 ? 4 : 2;
            const end = [path[i + length - 2], path[i + length - 1]];
            if (command === 0) {
              if (filled) addFilledRect(vertices);
              vertices = [];
              start = end;
            }
            if (command === 1 && previous && stroked) addSegment(previous, end);
            if (command === 0 || command === 1) vertices.push(end);
            else vertices.push([NaN, NaN]);
            previous = end;
            i += length;
          }
          if (filled) addFilledRect(vertices);
          break;
        }
      }
    }
    return { horizontal: mergeRules(horizontal), vertical: mergeRules(vertical), images, filledRects };
  }

  function barCharts({ horizontal, filledRects }, runs, viewport) {
    const charts = [];
    for (const axis of horizontal) {
      const plotWidth = axis.end - axis.start;
      if (plotWidth < 50) continue;
      const bars = filledRects.filter(rect => near(rect.bottom, axis.axis, 2) &&
        rect.left >= axis.start - 1 && rect.right <= axis.end + 1 &&
        rect.right - rect.left <= plotWidth * 0.27);
      if (bars.length < 3) continue;
      const barTop = Math.min(...bars.map(bar => bar.top));
      const grid = horizontal.filter(rule => rule.axis < axis.axis - 2 &&
        rule.axis >= barTop - plotWidth * 0.45 &&
        near(rule.start, axis.start, 2) && near(rule.end, axis.end, 2));
      if (grid.length < 2 || grid[0].axis > barTop + 2) continue;
      const plotTop = grid[0].axis;
      const labels = runs.filter(run => {
        const nearPlot = run.x >= axis.start - 30 && run.right <= axis.end + 100;
        if (!nearPlot || run.baseline < plotTop - 2 || run.baseline > axis.axis + 19) return false;
        // Tick labels sit beside/below the plot; short legend entries sit to its right.
        return run.right <= axis.start + 2 ||
          (run.baseline >= axis.axis && run.right <= axis.end + 6) ||
          (run.x >= axis.end - 1 && run.x <= axis.end + 30 && run.text.trim().length <= 32);
      });
      charts.push({
        left: Math.max(0, Math.min(axis.start, ...labels.map(run => run.x)) - 3),
        top: Math.max(0, Math.min(plotTop, ...labels.map(run => run.top)) - 2),
        right: Math.min(viewport.width, Math.max(axis.end, ...labels.map(run => run.right)) + 3),
        bottom: Math.min(viewport.height, Math.max(axis.axis, ...labels.map(run => run.bottom)) + 3),
      });
    }
    return charts;
  }

  async function imageRuns(page, images, viewport, pdf, docx, createCanvas) {
    if (!images.length) return [];
    // Render once so image masks, colour spaces and clipping match the PDF.
    const scale = Math.min(3, 4096 / Math.max(viewport.width, viewport.height));
    const imageViewport = page.getViewport({ scale, rotation: 0 });
    const canvas = createCanvas();
    const crop = createCanvas();
    canvas.width = Math.ceil(imageViewport.width);
    canvas.height = Math.ceil(imageViewport.height);
    try {
      await page.render({ canvas, viewport: imageViewport, annotationMode: pdf.AnnotationMode.DISABLE,
        background: 'rgba(0,0,0,0)' }).promise;
      const runs = [];
      for (const { left, top, right, bottom } of images) {
        const width = right - left;
        const height = bottom - top;
        crop.width = Math.max(1, Math.round(width * scale));
        crop.height = Math.max(1, Math.round(height * scale));
        crop.getContext('2d').drawImage(canvas, left * scale, top * scale, width * scale, height * scale,
          0, 0, crop.width, crop.height);
        const blob = await new Promise(resolve => crop.toBlob(resolve, 'image/png'));
        if (!blob) throw new Error('Could not copy an image from the PDF.');
        runs.push(new docx.ImageRun({
          type: 'png', data: new Uint8Array(await blob.arrayBuffer()),
          // docx expects 96-DPI pixels for dimensions, and EMUs for offsets.
          transformation: { width: width * 96 / 72, height: height * 96 / 72 },
          floating: {
            horizontalPosition: { relative: docx.HorizontalPositionRelativeFrom.PAGE, offset: Math.round(left * 12700) },
            verticalPosition: { relative: docx.VerticalPositionRelativeFrom.PAGE, offset: Math.round(top * 12700) },
            allowOverlap: true, behindDocument: true, layoutInCell: false,
            wrap: { type: docx.TextWrappingType.NONE },
          },
        }));
      }
      return runs;
    } finally {
      canvas.width = canvas.height = crop.width = crop.height = 0;
    }
  }

  function mergeRules(rules) {
    const groups = [];
    for (const rule of rules.sort((a, b) => a.axis - b.axis)) {
      const last = groups.at(-1);
      if (last && near(last[0].axis, rule.axis)) last.push(rule);
      else groups.push([rule]);
    }
    return groups.flatMap(group => {
      const merged = [];
      const axis = group[0].axis;
      for (const { start, end } of group.sort((a, b) => a.start - b.start)) {
        const last = merged.at(-1);
        if (last && start <= last.end + 1.5) last.end = Math.max(last.end, end);
        else merged.push({ axis, start, end });
      }
      return merged;
    });
  }

  function findGrids({ horizontal, vertical }) {
    const grids = [];
    for (const top of horizontal) {
      if (grids.some(grid => top.axis >= grid.y[0] - 1.5 && top.axis < grid.y.at(-1) - 1.5 &&
          near(grid.x[0], top.start) && near(grid.x.at(-1), top.end))) continue;
      const sides = vertical.filter(rule => rule.start <= top.axis + 1.5 && rule.end > top.axis + 4 &&
        rule.axis >= top.start - 1.5 && rule.axis <= top.end + 1.5);
      const left = sides.find(rule => near(rule.axis, top.start));
      const right = sides.find(rule => near(rule.axis, top.end));
      if (!left || !right) continue;
      const bottom = Math.min(left.end, right.end);
      const y = horizontal.filter(rule => rule.axis >= top.axis && rule.axis <= bottom + 1.5 &&
        near(rule.start, top.start) && near(rule.end, top.end)).map(rule => rule.axis);
      if (y.length < 2 || !near(y.at(-1), bottom)) continue;
      const x = sides.filter(rule => rule.end >= y.at(-1) - 1.5).map(rule => rule.axis);
      if (x.length >= 3 && near(x[0], left.axis) && near(x.at(-1), right.axis)) grids.push({ x, y });
    }
    return grids;
  }

  const contains = (grid, run) => run.x >= grid.x[0] - 1.5 && run.right <= grid.x.at(-1) + 1.5 &&
    run.baseline > grid.y[0] && run.baseline <= grid.y.at(-1);

  const largeGap = (left, right) => left.bullet || right.x - left.right >= Math.max(10, right.size * 1.25);

  function appendRuns(line, docx, children, tabStops, rtl) {
    const runs = rtl ? [...line.runs].reverse() : line.runs;
    for (const [index, run] of runs.entries()) {
      const previous = runs[index - 1];
      const gap = previous ? (rtl ? previous.x - run.right : run.x - previous.right) : 0;
      if (!rtl && previous && largeGap(previous, run)) {
        children.push(new docx.TextRun({ children: [new docx.Tab()] }));
        tabStops.push({ type: docx.TabStopType.LEFT, position: twips(run.x - line.x) });
      } else if (previous && gap > run.size * 0.13 && !/\s$/.test(previous.text) && !/^\s/.test(run.text)) {
        children.push(new docx.TextRun({ text: ' ', font: previous.font, size: Math.round(previous.size * 2) }));
      }
      children.push(new docx.TextRun({
        text: run.text, font: run.font, size: Math.max(2, Math.round(run.size * 2)),
        bold: run.bold, italics: run.italics, rightToLeft: run.rtl,
      }));
    }
  }

  function paragraph(line, bounds, docx, before = 0, continuation = []) {
    const insetLeft = line.x - bounds.left;
    const insetRight = bounds.right - line.right;
    const centered = insetLeft > 6 && insetRight > 6 &&
      line.right - line.x < (bounds.right - bounds.left) * 0.86 && near(insetLeft, insetRight, 8);
    const rightAligned = !centered && near(line.right, bounds.right, 3) &&
      insetLeft >= (bounds.right - bounds.left) * 0.3;
    const children = [];
    const tabStops = [];
    const rtl = line.runs.every(run => run.rtl);
    appendRuns(line, docx, children, tabStops, rtl);
    for (const next of continuation) {
      children.push(new docx.TextRun({ break: 1, size: Math.round(next.size * 2) }));
      appendRuns(next, docx, children, tabStops, rtl);
    }
    const justified = continuation.length && [line, ...continuation.slice(0, -1)]
      .every(entry => near(entry.right, bounds.right, 4));
    const alignment = justified ? docx.AlignmentType.JUSTIFIED :
      !tabStops.length && centered ? docx.AlignmentType.CENTER :
      !tabStops.length && (rightAligned || rtl) ? docx.AlignmentType.RIGHT : docx.AlignmentType.LEFT;
    const left = alignment === docx.AlignmentType.LEFT || justified ? Math.max(0, insetLeft) : 0;
    const lineHeight = continuation.length
      ? (continuation.at(-1).top - line.top) / continuation.length : line.bottom - line.top;
    return new docx.Paragraph({
      children, alignment, tabStops, bidirectional: rtl, widowControl: false,
      indent: { left: twips(left) },
      spacing: { before: twips(before), after: 0, line: Math.max(20, twips(lineHeight)), lineRule: docx.LineRuleType.EXACT },
    });
  }

  function continuesParagraph(first, previous, next, bounds) {
    if (next.grid || first.runs[0].rtl || next.runs[0].rtl) return false;
    const leading = next.top - previous.top;
    const occupiedWidth = previous.right - previous.x;
    return near(first.x, next.x, 2) && near(first.x, bounds.left, 5) &&
      near(first.size, next.size, 0.5) && first.runs[0].font === next.runs[0].font &&
      occupiedWidth >= (bounds.right - first.x) * 0.72 &&
      leading >= previous.size * 0.9 && leading <= previous.size * 1.5 &&
      ![previous, next].some(line => line.runs.some((run, i) => i > 0 && largeGap(line.runs[i - 1], run)));
  }

  function table(grid, runs, margin, docx) {
    const columnWidths = grid.x.slice(1).map((edge, i) => twips(edge) - twips(grid.x[i]));
    const width = (size) => ({ size, type: docx.WidthType.DXA });
    const cells = grid.y.slice(1).map(() => columnWidths.map(() => []));
    for (const run of runs) {
      const col = grid.x.slice(1).findIndex(edge => (run.x + run.right) / 2 < edge);
      const row = grid.y.slice(1).findIndex(edge => run.baseline <= edge);
      if (col >= 0 && row >= 0) cells[row][col].push(run);
    }
    const rows = cells.map((row, i) => new docx.TableRow({
      cantSplit: true,
      height: { value: twips(grid.y[i + 1] - grid.y[i]), rule: docx.HeightRule.ATLEAST },
      children: row.map((entries, column) => {
        const lines = [];
        for (const entry of entries.sort((a, b) => a.baseline - b.baseline || a.x - b.x)) {
          const last = lines.at(-1);
          if (last && near(last[0].baseline, entry.baseline)) last.push(entry);
          else lines.push([entry]);
        }
        let cursor = grid.y[i];
        const children = lines.map(group => {
          const line = {
            runs: group, x: group[0].x, right: Math.max(...group.map(run => run.right)),
            top: Math.min(...group.map(run => run.top)), bottom: Math.max(...group.map(run => run.bottom)),
          };
          const result = paragraph(line, { left: grid.x[column], right: grid.x[column + 1] },
            docx, Math.max(0, line.top - cursor));
          cursor = line.bottom;
          return result;
        });
        return new docx.TableCell({
          width: width(columnWidths[column]),
          children: children.length ? children : [new docx.Paragraph({
            children: [new docx.TextRun({ text: '', size: 2 })],
            spacing: { before: 0, after: 0, line: 20, lineRule: docx.LineRuleType.EXACT },
          })],
        });
      }),
    }));
    return new docx.Table({
      rows, columnWidths, layout: docx.TableLayoutType.FIXED,
      width: width(columnWidths.reduce((sum, value) => sum + value, 0)),
      indent: width(twips(grid.x[0] - margin)),
      margins: { left: 0, right: 0, top: 0, bottom: 0 },
    });
  }

  async function pageSection(page, pdf, docx, createCanvas = () => document.createElement('canvas')) {
    // Work in the PDF's unrotated coordinate space so a page rotation does not mix baselines.
    const viewport = page.getViewport({ scale: 1, rotation: 0 });
    const { items, styles } = await page.getTextContent();
    const operators = await page.getOperatorList();
    const objects = pageObjects(operators, pdf.OPS, pdf.Util, viewport);
    const fontNames = new Map();
    for (const name of Object.keys(styles)) {
      const font = page.commonObjs.has(name) ? page.commonObjs.get(name) : null;
      if (font?.name) fontNames.set(name, font.name);
    }
    const initialLines = findLines(items, styles, viewport, pdf.Util, fontNames);
    const charts = barCharts(objects, initialLines.flatMap(line => line.runs), viewport);
    let pictures = [];
    let imageFailure = false;
    try {
      pictures = await imageRuns(page, [...objects.images, ...charts], viewport, pdf, docx, createCanvas);
    } catch {
      // Keep editable text when an image or chart cannot be rendered.
      imageFailure = true;
    }
    const lines = charts.length && !imageFailure ? findLines(items.filter(item => {
      if (!item.transform) return true;
      const { 4: x, 5: y } = pdf.Util.transform(viewport.transform, item.transform);
      return !charts.some(chart => x >= chart.left && x + item.width <= chart.right &&
        y >= chart.top && y <= chart.bottom);
    }), styles, viewport, pdf.Util, fontNames) : initialLines;
    const allRuns = lines.flatMap(line => line.runs);
    const tables = findGrids(objects).map(grid => ({
      grid, runs: allRuns.filter(run => contains(grid, run)),
      x: grid.x[0], right: grid.x.at(-1), top: grid.y[0], bottom: grid.y.at(-1),
    })).filter(entry => entry.runs.length);
    const prose = lines.map(line => {
      const runs = line.runs.filter(run => !tables.some(entry => contains(entry.grid, run)));
      if (!runs.length) return null;
      return { ...line, runs, x: runs[0].x, right: Math.max(...runs.map(run => run.right)) };
    }).filter(Boolean);
    const blocks = [...prose, ...tables].sort((a, b) => a.top - b.top);
    const { width, height } = viewport;
    const left = Math.max(0, blocks.reduce((edge, block) => Math.min(edge, block.x),
      blocks.length ? width / 2 : Math.min(72, width / 4)));
    const right = Math.max(left + 1, blocks.reduce((edge, block) => Math.max(edge, block.right), width - left));
    const top = Math.max(0, blocks[0]?.top ?? Math.min(72, height / 4));
    const lastEdge = blocks.reduce((edge, block) => Math.max(edge, block.bottom), top);
    const bottom = Math.min(top, Math.max(0, height - lastEdge - 6));
    let cursor = top;
    const children = pictures.length ? [new docx.Paragraph({
      children: pictures,
      spacing: { before: 0, after: 0, line: 1, lineRule: docx.LineRuleType.EXACT },
    })] : [];
    for (let index = 0; index < blocks.length; index++) {
      const block = blocks[index];
      const gap = Math.max(0, block.top - cursor);
      if (block.grid) {
        if (gap >= 1) children.push(new docx.Paragraph({
          spacing: { before: 0, after: 0, line: twips(gap), lineRule: docx.LineRuleType.EXACT },
        }));
        children.push(table(block.grid, block.runs, left, docx));
      } else {
        const continuation = [];
        const bounds = { left, right };
        while (blocks[index + 1] &&
            continuesParagraph(block, continuation.at(-1) || block, blocks[index + 1], bounds)) {
          continuation.push(blocks[++index]);
        }
        children.push(paragraph(block, bounds, docx, gap, continuation));
        if (continuation.length) {
          const last = continuation.at(-1);
          cursor = last.top + (last.top - block.top) / continuation.length;
          continue;
        }
      }
      cursor = Math.max(cursor, block.bottom);
    }
    const landscape = width > height;
    const unsupportedOps = [pdf.OPS.shadingFill, pdf.OPS.paintImageMaskXObject,
      pdf.OPS.paintImageMaskXObjectGroup, pdf.OPS.paintImageMaskXObjectRepeat,
      pdf.OPS.paintSolidColorImageMask, pdf.OPS.beginAnnotation];
    const hasUnmatchedPaths = !charts.length && operators.fnArray.includes(pdf.OPS.constructPath) &&
      (!tables.length || objects.filledRects.length > 0);
    const partial = imageFailure || page.rotate !== 0 || hasUnmatchedPaths ||
      operators.fnArray.some(op => unsupportedOps.includes(op));
    return {
      partial,
      hasText: lines.length > 0,
      hasImages: pictures.length > 0,
      section: {
        properties: {
          type: docx.SectionType.NEXT_PAGE,
          page: {
            size: {
              width: twips(Math.min(width, height)), height: twips(Math.max(width, height)),
              orientation: landscape ? docx.PageOrientation.LANDSCAPE : docx.PageOrientation.PORTRAIT,
            },
            margin: { left: twips(left), right: twips(Math.max(0, width - right)),
              top: twips(top), bottom: twips(bottom), header: 0, footer: 0 },
          },
        },
        children: children.length ? children : [new docx.Paragraph('')],
      },
    };
  }

  return { pageSection };
})();

export const { pageSection } = pdfWordLayout;
