/**
 * Render the learner-hours infographic HTML to PNG for the public site.
 * Requires Playwright and poppler-utils:
 *   npm install -D playwright && node scripts/render-infographics.mjs
 * Intermediate PDFs stay in the temp directory and are deleted. They are not
 * written to public/resources.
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

async function renderPng(browser, { html, png }) {
  const pdf = join(tmpdir(), `passplus-infographic-${Date.now()}-${Math.random().toString(16).slice(2)}.pdf`);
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
  try {
    await run('pdftoppm', ['-png', '-r', '200', '-singlefile', pdf, png.replace(/\.png$/, '')]);
  } finally {
    await rm(pdf, { force: true });
  }
}

const browser = await chromium.launch({
  executablePath: '/usr/local/bin/google-chrome',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

await mkdir(outDir, { recursive: true });

await renderPng(browser, {
  html: resolve(root, 'infographics/learner-riding-hours-en.html'),
  png: resolve(outDir, 'learner-riding-hours-en.png'),
});

await renderPng(browser, {
  html: resolve(root, 'infographics/learner-riding-hours-zh.html'),
  png: resolve(outDir, 'learner-riding-hours-zh.png'),
});

await browser.close();
console.log('Rendered learner riding hours infographic PNGs.');
