/**
 * Render the learner-hours infographic HTML to PDF and PNG.
 * Requires Playwright and poppler-utils:
 *   npm install -D playwright && node scripts/render-infographics.mjs
 * Does not overwrite public/resources/learner-riding-hours-en.pdf (the published English sheet).
 */
import { chromium } from 'playwright';
import { mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = resolve(root, 'public/resources');

function run(cmd, args) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(cmd, args, { stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`${cmd} exited with ${code}`));
    });
  });
}

async function renderSheet(browser, { html, pdf, png }) {
  const page = await browser.newPage();
  await page.goto(pathToFileURL(html).href, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
  await page.pdf({
    path: pdf,
    format: 'A4',
    printBackground: true,
    preferCSSPageSize: true,
    margin: { top: '0', right: '0', bottom: '0', left: '0' },
  });
  await page.close();
  await run('pdftoppm', ['-png', '-r', '200', '-singlefile', pdf, png.replace(/\.png$/, '')]);
}

const browser = await chromium.launch({
  executablePath: '/usr/local/bin/google-chrome',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

await mkdir(outDir, { recursive: true });

const enPdfTmp = join(tmpdir(), 'learner-riding-hours-en.pdf');
await renderSheet(browser, {
  html: resolve(root, 'infographics/learner-riding-hours-en.html'),
  pdf: enPdfTmp,
  png: resolve(outDir, 'learner-riding-hours-en.png'),
});
await rm(enPdfTmp, { force: true });

await renderSheet(browser, {
  html: resolve(root, 'infographics/learner-riding-hours-zh.html'),
  pdf: resolve(outDir, 'learner-riding-hours-zh.pdf'),
  png: resolve(outDir, 'learner-riding-hours-zh.png'),
});

await browser.close();
console.log('Rendered learner riding hours infographics.');
