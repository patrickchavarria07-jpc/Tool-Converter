const fs = require('node:fs/promises');
const path = require('node:path');

const image = 'q 180 0 0 120 50 130 cm /Pic Do Q\n';
const text = value => `BT /F1 16 Tf 55 260 Td (${value}) Tj ET\n`;
const table = [
  '50 150 m 250 150 l 250 245 l 50 245 l h S',
  '150 150 m 150 245 l S 50 197 m 250 197 l S',
  'BT /F1 13 Tf 60 220 Td (Item) Tj 100 0 Td (Count) Tj',
  '-100 -47 Td (Books) Tj 100 0 Td (Three) Tj ET',
].join('\n');
const chart = [
  '50 100 m 250 100 l S 50 160 m 250 160 l S 50 230 m 250 230 l S',
  '0.1 0.5 0.8 rg 65 100 25 52 re f 120 100 25 78 re f 180 100 25 124 re f',
].join('\n');

function stream(data, options = '') {
  return `<< /Length ${Buffer.byteLength(data, 'latin1')} ${options} >>\nstream\n${data}\nendstream`;
}

function pdf(pages, { locked = false } = {}) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pages.map((_, index) => `${5 + index * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>',
    stream(Buffer.from([25, 65, 170, 210, 95, 20, 44, 190, 120, 150, 32, 77]).toString('latin1'),
      '/Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8'),
  ];
  for (const content of pages) {
    const contentId = objects.length + 2;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 3 0 R >> /XObject << /Pic 4 0 R >> >> /Contents ${contentId} 0 R >>`, stream(content));
  }
  let encryption = '';
  if (locked) {
    // Synthetic encryption dictionary for exercising the password prompt path.
    const zeros = '00'.repeat(32);
    const id = '01'.repeat(16);
    objects.push(`<< /Filter /Standard /V 1 /R 2 /O <${zeros}> /U <${zeros}> /P -4 >>`);
    encryption = ` /Encrypt ${objects.length} 0 R /ID [<${id}><${id}>]`;
  }
  let output = '%PDF-1.4\n';
  const offsets = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(String(output.length).padStart(10, '0') + ' 00000 n \n');
    output += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = output.length;
  output += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R${encryption} >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(output, 'latin1');
}

const fixtures = {
  text: pdf([text('Local test text')]),
  image: pdf([text('Image below') + image]),
  table: pdf([table]),
  scan: pdf([image]),
  chart: pdf([chart]),
  mixed: pdf([text('First page'), '', image]),
  blank: pdf(['']),
  unsupported: pdf(['30 30 m 45 100 65 200 120 250 c S']),
  corrupt: Buffer.from('%PDF-1.4\nCorrupt sample\n'),
  locked: pdf([text('Locked sample')], { locked: true }),
};

async function writeFixtures(directory) {
  await fs.mkdir(directory, { recursive: true });
  for (const [name, data] of Object.entries(fixtures)) {
    await fs.writeFile(path.join(directory, name + '.pdf'), data);
  }
}

if (require.main === module) {
  writeFixtures(path.join(__dirname, 'fixtures')).catch(() => { process.exitCode = 1; });
}
module.exports = { fixtures };
