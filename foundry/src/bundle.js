// A directory as one artifact: walk it, survey every file, write a bundle and a manifest.
//
// The bundle is the reading half — each file's text and the ranges into it. The manifest is
// the checkable half: the sha256 of every input, whether its ranges round-tripped, whether
// it rebuilt byte for byte, and the sha256 of the bundle itself, so a caller can verify
// rather than trust. Paths are relative to `root`, the tree that was walked, so the
// manifest describes the same bytes from any working directory.
//
// Nothing here pretends a directory is a git repository. There is no history, no mode
// bits, and no .gitignore parsing: the walk has a small named skip list, and everything it
// skipped is listed by path and reason instead of disappearing.

import { mkdir, readdir, readFile, lstat, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { surveyAny } from './ingest.js';
import { reconstruct } from './reconstruct.js';
import { VERSION } from './survey.js';

const BUNDLE_SCHEMA = 'survey.bundle/1';
const MANIFEST_SCHEMA = 'survey.manifest/1';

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
  // Writing fails for its own reasons, and those deserve the same short sentence.
  if (error?.code === 'EEXIST') return 'already exists and is not a directory';
  if (error?.code === 'EISDIR') return 'is a directory, not a file';
  if (error?.code === 'ENOTDIR') return 'not a directory';
  if (error?.code === 'ENOSPC') return 'no space left on device';
  if (error?.code === 'EROFS') return 'read-only filesystem';
  return error?.message ?? String(error);
};

const inside = (root, target) => {
  const rel = relative(root, target);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};

// The deepest directory that holds every argument: the tree that was actually walked. It is
// derived from the arguments, never from process.cwd(), so the same tree yields the same
// root — and therefore the same bundle hash — from any working directory.
function commonRoot(dirs) {
  let root = dirs[0];
  for (const dir of dirs.slice(1)) {
    while (root !== dirname(root) && !inside(root, dir)) root = dirname(root);
  }
  return root;
}

async function collect(paths, { skipDirs, skipPaths, maxBytes }) {
  const files = [];
  const skipped = [];
  const failed = [];
  const candidates = [];
  const seen = new Set();

  async function visit(absolute, explicit) {
    // Identity, not spelling: a symlink and its target are one tree with one root and one
    // hash. Only a path that resolves contributes a candidate, so a typo cannot move the
    // root out to a shared ancestor.
    let target = absolute;
    if (explicit) {
      try {
        target = await realpath(absolute);
      } catch (error) {
        failed.push({ absolute, error: reasonFor(error) });
        return;
      }
    }

    let info;
    try {
      // A named path is surveyed even when it is a symlink, as its canonical target; one
      // found during the walk is not, because following links can loop and can leave the
      // directory asked for.
      info = explicit ? await stat(target) : await lstat(target);
    } catch (error) {
      failed.push({ absolute, error: reasonFor(error) });
      return;
    }

    if (explicit) candidates.push(info.isDirectory() ? target : dirname(target));

    if (info.isSymbolicLink()) {
      skipped.push({ absolute: target, reason: 'symlink: not followed' });
      return;
    }

    if (info.isDirectory()) {
      if (skipPaths.has(target)) {
        skipped.push({ absolute: target, reason: 'output directory' });
        return;
      }
      if (!explicit && skipDirs.has(target.split(sep).pop())) {
        skipped.push({ absolute: target, reason: 'directory skipped by name' });
        return;
      }
      let entries;
      try {
        entries = await readdir(target, { withFileTypes: true });
      } catch (error) {
        // An unreadable directory is one named failure; its siblings are still surveyed.
        failed.push({ absolute: target, error: reasonFor(error) });
        return;
      }
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const entry of entries) await visit(join(target, entry.name), false);
      return;
    }

    if (!info.isFile()) {
      skipped.push({ absolute: target, reason: 'not a regular file' });
      return;
    }

    if (info.size > maxBytes) {
      skipped.push({ absolute: target, reason: `over ${maxBytes} bytes` });
      return;
    }

    // The same file reached twice (a directory and a file argument) is surveyed once.
    if (seen.has(target)) return;
    seen.add(target);

    files.push({ absolute: target });
  }

  // Every argument is resolved to what it is, not how it was spelled, before the walk.
  for (const path of paths) await visit(resolve(path), true);

  const root = commonRoot(candidates.length ? candidates : [process.cwd()]);
  const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

  // Paths are named once, against the root the walk just chose.
  return {
    root,
    files: files.map((file) => ({ absolute: file.absolute, path: posixPath(file.absolute, root) })).sort(byPath),
    skipped: skipped.map((entry) => ({ path: posixPath(entry.absolute, root), reason: entry.reason })),
    failed: failed.map((entry) => ({ path: posixPath(entry.absolute, root), error: entry.error })),
  };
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
  };
}

export async function buildBundle(paths, {
  outDir = 'survey-bundle',
  taxonomy,
  grammar,
  plain = false,
  skipDirs = SKIP_DIRS,
  maxBytes = MAX_FILE_BYTES,
} = {}) {
  const out = resolve(outDir);
  // realpath only resolves once the directory exists, and the case that matters is a
  // previous run's output, so both spellings are skipped.
  const outCanonical = await realpath(out).catch(() => out);

  // The root is whatever the walk resolved, never the caller's working directory.
  const { root, files, skipped, failed: unreadable } = await collect(paths, {
    skipDirs,
    skipPaths: new Set([out, outCanonical]),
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
      let rebuild;
      if (rebuilt.supported) {
        const rebuiltSha = digest(rebuilt.bytes);
        rebuild = {
          supported: true,
          exact: rebuiltSha === sha256,
          bytes: rebuilt.bytes.length,
          sha256: rebuiltSha,
          charset: rebuilt.encoding.charset,
          bom: rebuilt.encoding.bom,
          lossy: rebuilt.lossy,
        };
      } else {
        rebuild = { supported: false, reason: rebuilt.reason };
      }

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

  // The walk's own counts belong to the same summary, not assigned onto it afterwards.
  const totals = { ...summarise(manifestFiles), skipped: skipped.length, failed: failed.length };

  // No timestamp in the bundle: its sha256 is meant to identify this tree's content, and a
  // clock inside the hashed bytes would make an unchanged tree hash differently on every
  // run. The manifest keeps the timestamp, outside the hash.
  const bundle = {
    schema: BUNDLE_SCHEMA,
    version: VERSION,
    root,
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

  const bundlePath = join(out, 'bundle.json');
  const manifestPath = join(out, 'manifest.json');
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;

  // Writing is the one step that touches the caller's disk, and it fails for reasons the
  // survey cannot foresee: an existing file where a directory was asked for, a read-only
  // parent, a full disk. It gets the same named failure the walk does, and no stack trace.
  try {
    await mkdir(out, { recursive: true });
  } catch (error) {
    return { manifest, bundlePath, manifestPath, bundleSha, failure: { path: out, error: reasonFor(error) } };
  }

  // Staged and renamed into place, so a failure partway through cannot leave a bundle.json
  // that no manifest pins. The staged names carry the pid so two runs cannot collide.
  const stagedBundle = `${bundlePath}.${process.pid}.tmp`;
  const stagedManifest = `${manifestPath}.${process.pid}.tmp`;
  const discard = async (path) => { await unlink(path).catch(() => {}); };

  let target = bundlePath;
  let placed = false;
  try {
    await writeFile(stagedBundle, bundleText);
    target = manifestPath;
    await writeFile(stagedManifest, manifestText);
    target = bundlePath;
    await rename(stagedBundle, bundlePath);
    placed = true;
    target = manifestPath;
    await rename(stagedManifest, manifestPath);
  } catch (error) {
    await discard(stagedBundle);
    await discard(stagedManifest);
    // A placed bundle without its manifest is the artifact this ordering exists to avoid.
    if (placed) await discard(bundlePath);
    return { manifest, bundlePath, manifestPath, bundleSha, failure: { path: target, error: reasonFor(error) } };
  }

  return { manifest, bundlePath, manifestPath, bundleSha, failure: null };
}
