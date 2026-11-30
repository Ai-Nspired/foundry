// Assemble ./public from an explicit allowlist.
//
// Why not point Wrangler at the repo root and ignore files? Because there is nothing to
// ignore with: `.assetsignore` was not honoured in testing (4.169.1 still counted every
// file), and a deploy that ships `.git` is a leak, not a style issue. An allowlist cannot
// fail open — a new file stays unpublished until it is named here.

import { cp, mkdir, rm, readdir, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(ROOT, 'public');

const FILES = ['index.html', 'code-blox.html', 'code-blox-js.html', 'LICENSE'];
const DIRS = ['blox-survey'];
// cli.js and the API worker are server/host code: they are bundled into the Worker by
// Wrangler, not published as files.
const EXCLUDE = new Set(['blox-survey/cli.js', 'blox-survey/worker']);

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
