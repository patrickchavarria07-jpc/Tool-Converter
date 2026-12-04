const fs = require('node:fs/promises');
const path = require('node:path');

const scheme = 'localdoc';
const origin = scheme + '://app';
const home = origin + '/';
const root = path.resolve(__dirname, '..');
const pdfRoot = path.join(root, 'node_modules', 'pdfjs-dist');
const csp = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; " +
  "worker-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self' blob: data:; " +
  "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
};

function serveAssets(session, smoke = false) {
  const routes = new Map([
    ['/', 'src/ui/index.html'],
    ['/style.css', 'src/ui/style.css'],
    ['/app.mjs', 'src/ui/app.mjs'],
    ['/conversion/pdf-to-word.mjs', 'src/conversion/pdf-to-word.mjs'],
    ['/conversion/layout.mjs', 'src/conversion/layout.mjs'],
    ['/docx.mjs', 'node_modules/docx/dist/index.mjs'],
    ['/pdf-lib.mjs', 'node_modules/pdf-lib/dist/pdf-lib.esm.min.js'],
    ['/ui/pdf-organization.mjs', 'src/ui/pdf-organization.mjs'],
    ['/conversion/rotation-preview.mjs', 'src/conversion/rotation-preview.mjs'],
    ['/ui/text-tool.mjs', 'src/ui/text-tool.mjs'],
    ['/ui/office-tool.mjs', 'src/ui/office-tool.mjs'],
    ['/ui/image-tools.mjs', 'src/ui/image-tools.mjs'],
    ['/conversion/image-info.mjs', 'src/conversion/image-info.mjs'],
    ['/conversion/images-to-pdf.mjs', 'src/conversion/images-to-pdf.mjs'],
    ['/conversion/pdf-to-images.mjs', 'src/conversion/pdf-to-images.mjs'],
    ['/conversion/image-pdf-worker.mjs', 'src/conversion/image-pdf-worker.mjs'],
    ['/conversion/start-image-pdf.mjs', 'src/conversion/start-image-pdf.mjs'],
    ['/conversion/page-range.mjs', 'src/conversion/page-range.mjs'],
  ]);
  if (smoke) {
    routes.set('/test', 'test/browser.html');
    routes.set('/test.mjs', 'test/browser.mjs');
    routes.set('/image-test.mjs', 'test/image-browser.mjs');
    routes.set('/organization-test.mjs', 'test/organization-browser.mjs');
  }
  session.protocol.handle(scheme, async request => {
    const url = new URL(request.url);
    if (request.method !== 'GET' || url.host !== 'app' || url.username || url.password) {
      return new Response(null, { status: 403 });
    }
    const route = routes.get(url.pathname);
    const assetPath = url.pathname.match(
      /^\/pdf\/(build\/pdf(?:\.worker)?\.mjs|(?:cmaps|standard_fonts|wasm|iccs)\/[a-z0-9_.-]+)$/i);
    if (!route && !assetPath) return new Response(null, { status: 404 });
    const source = route ? path.join(root, route) : path.join(pdfRoot, assetPath[1]);
    try {
      const body = await fs.readFile(source);
      return new Response(body, { headers: {
        'Content-Type': types[path.extname(source)] || 'application/octet-stream',
        'Content-Security-Policy': csp,
        'X-Content-Type-Options': 'nosniff',
      } });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
}

module.exports = { scheme, origin, home, serveAssets };
