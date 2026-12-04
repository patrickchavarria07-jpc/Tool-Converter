const fs = require('node:fs/promises');
const path = require('node:path');
const { PDFDocument, StandardFonts, degrees } = require('pdf-lib');

async function organizationFixtures() {
  const build = async specs => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    for (const [text, size, angle] of specs) {
      const page = pdf.addPage(size);
      page.setRotation(degrees(angle));
      page.drawText(text, { x: 18, y: 18, size: 14, font });
      page.drawLine({ start: { x: 6, y: 6 }, end: { x: 120, y: 8 } });
    }
    return pdf.save();
  };
  return {
    'organize-alpha.pdf': await build([['Alpha one', [200, 300], 90], ['Alpha two', [300, 180], 0]]),
    'organize-beta.pdf': await build([['Beta one', [400, 200], 180]]),
  };
}

if (require.main === module) {
  organizationFixtures().then(async files => {
    for (const [name, bytes] of Object.entries(files)) {
      await fs.writeFile(path.join(__dirname, 'fixtures', name), bytes);
    }
  }).catch(() => { process.exitCode = 1; });
}

module.exports = { organizationFixtures };
