const fs = require('node:fs/promises');
const path = require('node:path');
const { Document, Paragraph, Packer } = require('docx');

async function officeFixtures() {
  const directory = path.join(__dirname, 'fixtures');
  return {
    docx: await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('Office fixture Word document')] }] })),
    xlsx: await fs.readFile(path.join(directory, 'office-visible-worksheets.xlsx')),
    pptx: await fs.readFile(path.join(directory, 'office-slides.pptx')),
  };
}

module.exports = { officeFixtures };
