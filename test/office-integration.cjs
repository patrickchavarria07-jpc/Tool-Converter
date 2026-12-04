const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { PDFDocument } = require('pdf-lib');
const { officeFixtures } = require('./office-fixtures.cjs');
const { discover, libreOfficeArguments } = require('../src/office/engine.cjs');
const { completeOfficeExport, formatDiagnostics } = require('../src/office/conversion-result.cjs');
const { prepareJob, jobLocations, validatedOutput, removeJob, selectInput, publishOfficePdf, checkInputVersion } = require('../src/office/office-files.cjs');

async function run() {
  const engine = process.argv[2];
  if (!['microsoft', 'libreoffice'].includes(engine)) throw new Error('Pass microsoft or libreoffice to this manual integration test.');
  const found = await discover();
  const types = process.argv[3] ? process.argv[3].split(',') : ['docx', 'xlsx', 'pptx'];
  const fixtures = await officeFixtures();
  const root = path.resolve('.build');
  await fs.mkdir(root, { recursive: true });
  let failed = false;
  for (const type of types) {
    const job = await prepareJob(type, engine);
    try {
      const locations = await jobLocations(job);
      const input = path.join(job.directory, 'Fixture José 学校.' + type);
      await fs.writeFile(input, fixtures[type]);
      const request = { action: 'convert', engine, type, input, output: locations.output };
      if (engine === 'libreoffice') {
        request.executable = found.libreoffice;
        request.staged = locations.staged;
        request.arguments = libreOfficeArguments(type, locations.profileUrl, locations.outputDirectory, locations.staged);
      }
      const selected = await selectInput(input);
      await checkInputVersion(selected);
      const finalPath = path.join(job.directory, 'published fixture.pdf');
      const report = await completeOfficeExport({
        request,
        onStage: stage => console.log(type + ' ' + stage),
        validate: () => validatedOutput(locations.output),
        commit: async bytes => {
          await checkInputVersion(selected, 'after-export');
          await publishOfficePdf(finalPath, selected, null, bytes);
          return finalPath;
        },
      });
      console.log(formatDiagnostics(request, report));
      if (report.problem) throw new Error(report.problem);
      if (report.warning) console.warn(report.warning);
      const pdf = await fs.readFile(report.destination);
      assert.equal((await PDFDocument.load(pdf)).getPageCount(), type === 'xlsx' ? 2 : 1);
      assert.deepEqual(await fs.readFile(input), fixtures[type]);
      console.log('PASS actual ' + engine + ' export for ' + type);
    } catch (error) {
      failed = true;
      console.error('FAIL actual ' + engine + ' export for ' + type + ': ' + error.message);
    } finally {
      try { await removeJob(job); }
      catch {
        failed = true;
        console.error('The fixture folder could not be removed: ' + job.directory);
      }
    }
  }
  if (failed) process.exitCode = 1;
}

run().catch(error => { console.error(error.message); process.exitCode = 1; });
