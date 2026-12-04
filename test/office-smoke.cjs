const assert = require('node:assert/strict');
const path = require('node:path');

async function inspectOfficeTool(window, home, waitFor) {
  const { dialog } = require('electron');
  const original = dialog.showOpenDialog;
  dialog.showOpenDialog = async () => ({
    canceled: false,
    filePaths: [path.join(__dirname, 'fixtures', 'office-visible-worksheets.xlsx')],
  });
  const js = code => window.webContents.executeJavaScript(code);
  try {
    await window.loadURL(home);
    await js("document.querySelector('[data-tool=office]').click()");
    await waitFor(() => js("!document.getElementById('office-browse').disabled"));
    const availability = await js("document.getElementById('office-availability').textContent");
    assert.match(availability, /Word .*Excel .*PowerPoint .*LibreOffice/i);
    assert.equal(await js("document.getElementById('office-convert').disabled"), true);
    await js("document.getElementById('office-browse').click()");
    await waitFor(() => js("!document.getElementById('office-browse').disabled"));
    assert.match(await js("document.getElementById('office-input').textContent"), /office-visible-worksheets.xlsx.*Excel/);
    assert.equal(await js("document.getElementById('office-excel-note').hidden"), false);
    if (availability.includes('LibreOffice unavailable')) {
      assert.equal(await js(`(() => {
        const picker = document.getElementById('office-engine');
        picker.value = 'libreoffice';
        picker.dispatchEvent(new Event('change'));
        return document.getElementById('office-convert').disabled;
      })()`), true);
    }
    await js("document.querySelector('[data-tool=word]').click()");
    assert.equal(await js("document.getElementById('tool-word').hidden"), false);
    console.log('PASS Office tool selection, engine detection, unavailable-engine controls, and Excel guidance (file dialog mocked)');
  } finally {
    dialog.showOpenDialog = original;
  }
}

module.exports = { inspectOfficeTool };
