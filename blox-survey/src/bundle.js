// A directory as one artifact: walk it, survey every file, write a bundle and a manifest.
//
// The bundle is the reading half — each file's text and the ranges into it. The manifest is
// the checkable half: the sha256 of every input, whether its ranges round-tripped, whether
// it rebuilt byte for byte, and the sha256 of the bundle itself, so a caller can verify
// rather than trust.
//
// Nothing here pretends a directory is a git repository. There is no history, no mode
// bits, and no .gitignore parsing: the walk has a small named skip list, and everything it
// skipped is listed by path and reason instead of disappearing.

import { mkdir, readdir, readFile, lstat, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, relative, resolve, sep } from 'node:path';
import { surveyAny } from './ingest.js';
import { reconstruct } from './reconstruct.js';
import { VERSION } from './survey.js';

export const BUNDLE_SCHEMA = 'survey.bundle/1';
export const MANIFEST_SCHEMA = 'survey.manifest/1';

// One file, not a corpus: the same ceiling the upload door enforces, so a bundle cannot
// quietly carry something the API would refuse.
export const MAX_FILE_BYTES = 25 * 1024 * 1024;

// Version control and installed packages have no content of their own, and walking them
// costs minutes to report dependencies the caller did not write.
const SKIP_DIRS = new Set(['.git', 'node_modules']);

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

const posixPath = (absolute, root) => relative(root, absolute).split(sep).join('/');

// A path that will not open must not take the whole run down with it, so the error is
// reduced to a sentence a manifest can hold. Exported because file mode names the same
// failures the same way.
export const reasonFor = (error) => {
  if (error?.code === 'ENOENT') return 'no such file or directory';
  if (error?.code === 'EACCES' || error?.code === 'EPERM') return 'permission denied';
  if (error?.code === 'ELOOP') return 'too many symbolic links';
  return error?.message ?? String(error);
};

async function collect(paths, { root, skipDirs, skipPaths, maxBytes }) {
  const files = [];
  const skipped = [];
  const failed = [];
  const seen = new Set();

  async function visit(absolute, explicit) {
    let info;
    try {
      // An explicitly named file is surveyed even when it is a symlink; one found during
      // the walk is not, because following links can loop and can leave the directory
      // asked for.
      info = explicit ? await stat(absolute) : await lstat(absolute);
    } catch (error) {
      failed.push({ path: posixPath(absolute, root), error: reasonFor(error) });
      return;
    }

    if (info.isSymbolicLink()) {
      skipped.push({ path: posixPath(absolute, root), reason: 'symlink: not followed' });
      return;
    }

    if (info.isDirectory()) {
      if (skipPaths.has(resolve(absolute))) {
        skipped.push({ path: posixPath(absolute, root), reason: 'output directory' });
        return;
      }
      if (!explicit && skipDirs.has(absolute.split(sep).pop())) {
        skipped.push({ path: posixPath(absolute, root), reason: 'directory skipped by name' });
        return;
      }
      let entries;
      try {
        entries = await readdir(absolute, { withFileTypes: true });
      } catch (error) {
        // An unreadable directory is one named failure; its siblings are still surveyed.
        failed.push({ path: posixPath(absolute, root), error: reasonFor(error) });
        return;
      }
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const entry of entries) await visit(join(absolute, entry.name), false);
      return;
    }

    if (!info.isFile()) {
      skipped.push({ path: posixPath(absolute, root), reason: 'not a regular file' });
      return;
    }

    if (info.size > maxBytes) {
      skipped.push({ path: posixPath(absolute, root), reason: `over ${maxBytes} bytes` });
      return;
    }

    // The same file reached twice (a directory and a file argument) is surveyed once.
    const key = resolve(absolute);
    if (seen.has(key)) return;
    seen.add(key);

    files.push({ absolute, path: posixPath(absolute, root) });
  }

  for (const path of paths) await visit(resolve(path), true);

  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { files, skipped, failed };
}

function summarise(manifestFiles) {
  const languages = {};
  for (const file of manifestFiles) {
    languages[file.language] = (languages[file.language] ?? 0) + 1;
  }

  const sorted = Object.fromEntries(
    Object.entries(languages).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)),
  );

  return {
    files: manifestFiles.length,
    bytes: manifestFiles.reduce((total, file) => total + file.bytes, 0),
    languages: sorted,
    roundTripFailed: manifestFiles.filter((file) => !file.roundTrip).length,
    rebuildExact: manifestFiles.filter((file) => file.rebuild.supported && file.rebuild.exact).length,
    rebuildLossy: manifestFiles.filter((file) => file.rebuild.supported && file.rebuild.lossy).length,
    rebuildMismatched: manifestFiles.filter((file) => file.rebuild.supported && !file.rebuild.exact).length,
    rebuildRefused: manifestFiles.filter((file) => !file.rebuild.supported).length,
    skipped: 0,
    failed: 0,
  };
}

export async function buildBundle(paths, {
  outDir = 'survey-bundle',
  root = process.cwd(),
  taxonomy,
  grammar,
  plain = false,
  skipDirs = SKIP_DIRS,
  maxBytes = MAX_FILE_BYTES,
} = {}) {
  const out = resolve(outDir);
  const { files, skipped, failed: unreadable } = await collect(paths, {
    root,
    skipDirs,
    skipPaths: new Set([out]),
    maxBytes,
  });

  const generatedAt = new Date().toISOString();
  const entries = [];
  const manifestFiles = [];
  const failed = [...unreadable];

  for (const file of files) {
    try {
      const bytes = await readFile(file.absolute);
      const report = await surveyAny(bytes, { name: file.path, taxonomy, grammar });
      const sha256 = digest(bytes);
      const rebuilt = reconstruct(report);

      // Rebuild now, while the bytes are in hand: `exact` is the tool's own claim being
      // checked against the file it was made from, not a promise about it.
      const rebuild = rebuilt.supported
        ? {
            supported: true,
            exact: digest(rebuilt.bytes) === sha256,
            bytes: rebuilt.bytes.length,
            sha256: digest(rebuilt.bytes),
            charset: rebuilt.encoding.charset,
            bom: rebuilt.encoding.bom,
            lossy: rebuilt.lossy,
          }
        : { supported: false, reason: rebuilt.reason };

      const body = { ...report, text: report.text };
      if (plain) delete body.tree;

      entries.push({
        path: file.path,
        bytes: bytes.length,
        sha256,
        language: report.language,
        report: body,
      });

      manifestFiles.push({
        path: file.path,
        bytes: bytes.length,
        sha256,
        language: report.language,
        ranges: report.ranges,
        coveragePct: report.coverage?.pct ?? 0,
        roundTrip: Boolean(report.selftest?.pass),
        rebuild,
      });
    } catch (error) {
      failed.push({ path: file.path, error: reasonFor(error) });
    }
  }

  failed.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const totals = summarise(manifestFiles);
  totals.skipped = skipped.length;
  totals.failed = failed.length;

  const bundle = {
    schema: BUNDLE_SCHEMA,
    version: VERSION,
    root,
    generatedAt,
    files: entries,
  };

  const bundleText = `${JSON.stringify(bundle, null, 2)}\n`;
  const bundleSha = digest(Buffer.from(bundleText, 'utf8'));

  const manifest = {
    schema: MANIFEST_SCHEMA,
    version: VERSION,
    root,
    generatedAt,
    bundle: { file: 'bundle.json', bytes: Buffer.byteLength(bundleText), sha256: bundleSha },
    totals,
    files: manifestFiles,
    skipped,
    failed,
  };

  await mkdir(out, { recursive: true });
  await writeFile(join(out, 'bundle.json'), bundleText);
  await writeFile(join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  return {
    manifest,
    bundlePath: join(out, 'bundle.json'),
    manifestPath: join(out, 'manifest.json'),
    bundleSha,
  };
}
