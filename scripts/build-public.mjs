// Assemble ./public from an explicit allowlist.
//
// Why not point Wrangler at the repo root and ignore files? Because there is nothing to
// ignore with: `.assetsignore` was not honoured in testing (4.169.1 still counted every
// file), and a deploy that ships `.git` is a leak, not a style issue. An allowlist cannot
// fail open — a new file stays unpublished until it is named here.

import { cp, mkdir, rm, readdir, stat } from 'node:fs/promises';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(ROOT, 'public');

const FILES = ['index.html', 'code-blox.html', 'code-blox-js.html', 'snapshot.html', 'LICENSE'];
const DIRS = ['foundry', 'snapshot'];
// cli.js and the API worker are server/host code: they are bundled into the Worker by
// Wrangler, not published as files. src/bundle.js is host code too — it reads directories
// from disk, which a page cannot do.
// Fixtures and their checker stay in the repo: they are test inputs, not site assets.
const EXCLUDE = new Set(['foundry/cli.js', 'foundry/src/bundle.js', 'foundry/worker', 'foundry/fixtures', 'foundry/scripts']);

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });

for (const file of FILES) {
  await cp(join(ROOT, file), join(OUT, file));
}

for (const dir of DIRS) {
  await cp(join(ROOT, dir), join(OUT, dir), {
    recursive: true,
    filter: (src) => !EXCLUDE.has(relative(ROOT, src)),
  });
}

// OCR runs in the tab, so Tesseract's worker, its WASM core and the English data are
// served from this origin. A CDN would mean a third party seeing every visitor who
// reads a scan, which defeats the point.
const VENDOR = [
  ['node_modules/tesseract.js/dist/tesseract.esm.min.js', 'foundry/vendor/tesseract/tesseract.esm.min.js'],
  ['node_modules/tesseract.js/dist/worker.min.js', 'foundry/vendor/tesseract/worker.min.js'],
  ['node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js', 'foundry/vendor/tesseract/core/tesseract-core-simd-lstm.wasm.js'],
  ['node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js', 'foundry/vendor/tesseract/core/tesseract-core-lstm.wasm.js'],
  ['node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', 'foundry/vendor/tesseract/lang/eng.traineddata.gz'],
  // LAME, built to JS: the MP3 encoder behind "save A" and "save B". Served from this
  // origin rather than a CDN for the same reason the OCR is — what you compare stays here.
  // Qualifies under the LGPL by being served as its own file, with its licence beside it.
  ['node_modules/@breezystack/lamejs/dist/lamejs.js', 'foundry/vendor/lamejs/lamejs.js'],
  ['node_modules/@breezystack/lamejs/LICENSE', 'foundry/vendor/lamejs/LICENSE'],
];

for (const [from, to] of VENDOR) {
  const target = join(OUT, to);
  await mkdir(dirname(target), { recursive: true });
  await cp(join(ROOT, from), target);
}

async function walk(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full)));
    else out.push(full);
  }
  return out;
}

const files = await walk(OUT);
let bytes = 0;
for (const f of files) bytes += (await stat(f)).size;

console.log(`public/: ${files.length} files, ${(bytes / 1024).toFixed(1)} KiB`);
for (const f of files.sort()) console.log(`  ${relative(OUT, f)}`);
