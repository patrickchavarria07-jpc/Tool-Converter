const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const runtime = path.resolve(__dirname, '../node_modules/electron/dist/electron.exe');
if (!fs.existsSync(runtime)) {
  console.error('Electron is missing. While online, run npm ci and then npm run setup.');
  process.exitCode = 1;
} else {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(runtime, ['.', ...process.argv.slice(2)], { env, stdio: 'inherit' });
  child.once('error', () => {
    console.error('Could not launch Electron. Check the terminal and Windows permissions.');
    process.exitCode = 1;
  });
  child.once('exit', code => { process.exitCode = code ?? 1; });
  process.once('SIGINT', () => child.kill());
}
