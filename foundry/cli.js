#!/usr/bin/env node
// survey — compute-only pre-determination: parse, walk, classify, measure.
//   node cli.js <file...>          human report
//   node cli.js --json <file...>   machine report
//   node cli.js --reconstruct <file...>  prove the file can be rebuilt byte for byte
//   node cli.js --diff <a> <b>     derive the steps between two files, then replay them
//   node cli.js <dir...>           survey a directory into bundle.json + manifest.json
//                                  (--out <dir> chooses where; default ./survey-bundle)

import { readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { VERSION } from './src/survey.js';
import { surveyAny } from './src/ingest.js';
import { scanPages } from './src/ocr-gate.js';
import { reconstruct } from './src/reconstruct.js';
import { buildBundle, reasonFor } from './src/bundle.js';
import { diffops } from '../lib/diffops/diffops.js';
import { lines } from '../lib/diffops/ripple.js';
import { claims, source } from './src/claims.js';

const taxonomy = JSON.parse(readFileSync(new URL('./src/taxonomy.json', import.meta.url), 'utf8'));
const grammar = JSON.parse(readFileSync(new URL('./src/grammar.json', import.meta.url), 'utf8'));

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const plain = args.includes('--plain');
const checkRebuild = args.includes('--reconstruct');
const checkDiff = args.includes('--diff');

// `--out` is the one flag that owns the argument after it, so it is taken out before the
// rest are read as paths.
let outDir = 'survey-bundle';
let outGiven = false;
const files = [];
for (let i = 0; i < args.length; i += 1) {
  // `--out=dir` would otherwise be skipped as an unknown flag and the run would quietly
  // write to the default directory instead of the one asked for.
  if (args[i].startsWith('--out=')) {
    console.error('usage: --out takes a separate directory argument, e.g. --out survey-bundle');
    process.exit(2);
  }
  if (args[i] === '--out') {
    outGiven = true;
    outDir = args[i + 1];
    i += 1;
    if (!outDir || outDir.startsWith('--')) {
      console.error('usage: --out needs a directory');
      process.exit(2);
    }
    continue;
  }
  if (args[i].startsWith('--')) continue;
  files.push(args[i]);
}

if (!files.length) {
  console.error('usage: node cli.js [--json|--plain|--reconstruct] [--out <dir>] <file|dir...>');
  process.exit(2);
}

const num = (n) => n.toLocaleString('en-US');
const size = (bytes) => (bytes >= 1024 * 1024
  ? `${(bytes / 1024 / 1024).toFixed(1)} MiB`
  : `${(bytes / 1024).toFixed(1)} KiB`);

// A directory argument means bundle mode: every path is walked and surveyed into one
// artifact, instead of printing a report per file. Files named beside it are taken as given.
const isDirectory = (path) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

if (files.some(isDirectory)) {
  // A bundle already records a rebuild verdict for every file, so the flag cannot add
  // anything here. Rejecting it is better than accepting it and doing nothing.
  if (checkRebuild) {
    console.error('--reconstruct applies to file arguments; a directory run already records a rebuild for every file in manifest.json');
    process.exit(2);
  }

  const result = await buildBundle(files, { outDir, taxonomy, grammar, plain });

  // Nothing reached the disk, so there is no bundle to describe: one named line, exit 1.
  if (result.failure) {
    console.error(`survey FAILED: ${result.failure.path} — ${result.failure.error}`);
    process.exit(1);
  }

  if (asJson) process.stdout.write(`${JSON.stringify(result.manifest, null, 2)}\n`);
  else printBundle(result);

  exitWithGate({ files: result.manifest.files, failed: result.manifest.failed });
}

// File mode writes nothing, so the flag is refused rather than accepted and ignored.
if (outGiven) {
  console.error('--out only applies when a directory is surveyed; file mode writes no bundle');
  process.exit(2);
}

// A diff compares two files instead of reporting on each. Nothing is written, and the exit
// status is the proof: 0 only when replaying the derived steps against the first file's
// snapshot reproduces the second file's. A derivation that cannot reproduce its own
// destination is a failure, not a warning.
if (checkDiff) {
  if (files.length !== 2) {
    console.error('usage: node cli.js --diff [--json] <origin> <destination>');
    process.exit(2);
  }

  let pair;
  try {
    pair = files.map((file) => readFileSync(file));
  } catch (error) {
    console.error(`survey FAILED: ${reasonFor(error)}`);
    process.exit(1);
  }

  const [left, right] = await Promise.all(files.map((file, i) =>
    surveyAny(pair[i], { name: file, taxonomy, grammar })));

  const result = await diffops(
    { claims: claims(left), sources: [source(left)] },
    { claims: claims(right), sources: [source(right)] },
    { limit: 200 },
  );

  if (asJson) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(lines(result));
    const proof = result.proof ?? {};
    const replay = proof.reproduction ?? {};
    const irredundance = proof.irredundance ?? {};
    process.stdout.write(
      `replay ${replay.reproduced ? 'PASS' : 'FAIL'} · ` +
      `irredundance ${irredundance.established ? (irredundance.redundant.length ? `FAIL (${irredundance.redundant.length} redundant)` : 'PASS') : 'not attempted'}\n`,
    );
  }

  process.exit(result.proof?.reproduction?.reproduced ? 0 : 1);
}

// The programmatic entry point. Same engine the page uses, so an agent and a person
// get the same report from the same bytes.
const reports = [];
const unreadable = [];
for (const file of files) {
  let bytes;
  try {
    bytes = readFileSync(file);
  } catch (error) {
    // Named, not a stack trace; the other files named on the command line are still
    // surveyed, because one typo should not hide them.
    unreadable.push({ path: file, error: reasonFor(error) });
    continue;
  }

  const report = await surveyAny(bytes, { name: file, taxonomy, grammar });
  if (plain) delete report.tree;

  if (checkRebuild) {
    const built = reconstruct(report);
    if (!built.supported) {
      report.rebuild = { supported: false, reason: built.reason };
    } else {
      const sha = (value) => createHash('sha256').update(Buffer.from(value)).digest('hex');
      report.rebuild = {
        supported: true,
        exact: sha(built.bytes) === sha(bytes),
        charset: built.encoding.charset,
        bom: built.encoding.bom,
        lossy: built.lossy,
        bytes: built.bytes.length,
        sha256: sha(built.bytes),
      };
    }
  }

  reports.push(report);
}

// The same three failures are visible in both modes — file mode works from reports,
// bundle mode from manifest entries — so both are reduced to one shape here.
const reportedFiles = reports.map((r) => ({
  path: r.path,
  roundTrip: Boolean(r.selftest?.pass),
  rebuild: r.rebuild,
}));

if (asJson) {
  process.stdout.write(JSON.stringify({ version: VERSION, reports }, null, 2) + '\n');
  process.exit(gateCode({ files: reportedFiles, failed: unreadable }));
}

const bar = (pct) => {
  const filled = Math.round((pct / 100) * 24);
  return '[' + '#'.repeat(filled) + '-'.repeat(24 - filled) + ']';
};

for (const r of reports) {
  console.log('');
  console.log(`${r.path}   ${r.language}   ${num(r.bytes)} B   ${num(r.ranges)} ranges`);

  if (r.looks) {
    console.log(`  looks like ${r.looks}: no grammar claimed, surveyed as text`);
  }

  if (r.parseError) {
    console.log(`  PARSE FAILED  ${r.parseError.message}`);
    if (r.parseError.line != null) {
      console.log(`  at line ${r.parseError.line}:${r.parseError.column}  (offset ${r.parseError.pos})`);
    }
    if (r.parseError.excerpt) console.log(`  > ${r.parseError.excerpt}`);
    console.log(`  tokens seen before the failure: ${num(r.tokens ?? 0)}`);
  }

  if (r.pdf) {
    const gate = scanPages(r);
    console.log(`  pdf: ${r.pdf.pageCount} page(s) · ${num(r.pdf.fileBytes)} B file · ${num(r.pdf.extractedChars)} chars extracted`);
    console.log(`  ocr: ${gate.status}${gate.ocr.length ? ` · page(s) ${gate.ocr.join(', ')} — empty ${gate.empty.join(', ') || 'none'}, weak ${gate.weak.join(', ') || 'none'}` : ''}${gate.review.length ? ` · review page(s) ${gate.review.join(', ')} (OCR confidence below ${gate.minOcrConfidence})` : ''}`);
    if (r.pdf.columns?.multiColumnPages?.length) {
      console.log(`  columns: ${r.pdf.columns.columns} on page(s) ${r.pdf.columns.multiColumnPages.join(', ')} — measured from text positions, so plain extraction interleaves them`);
    }
  }
  if (r.doc) {
    const d = r.doc;
    console.log(`  doc: ${d.paragraphs} paragraph(s) · ${d.pieces} piece(s)${d.pieceTable ? ' via the piece table' : ' (Word 6/95 layout)'} · ${num(d.extractedChars)} chars extracted`);
  }
  if (r.rtf) {
    console.log(`  rtf: ${r.rtf.paragraphs} paragraph(s) · codepage ${r.rtf.codepage} · ${num(r.rtf.controlWords)} control word(s) read as markup`);
  }
  if (r.eml) {
    const e = r.eml;
    console.log(`  eml: ${e.partCount} part(s) · ${e.attachments.length} attachment(s) · subject ${JSON.stringify(e.subject)}${e.htmlOnly ? ' · html only' : ''}`);
    for (const attachment of e.attachments) {
      console.log(`    attachment ${attachment.name}  ${attachment.format ?? '?'}  ${num(attachment.bytes)} B${attachment.pass === false ? '  ROUND-TRIP FAIL' : ''}`);
    }
  }
  if (r.xls) {
    const x = r.xls;
    console.log(`  xls: ${x.sheetCount} sheet(s) · ${num(x.rows)} row(s) · sheets ${x.sheets.map((s) => `${s.name}[${num(s.rows)}]`).join(', ')}`);
  }
  if (r.docx) {
    const d = r.docx;
    console.log(`  docx: ${d.kept} of ${d.paragraphs} paragraph(s) · ${d.headings} heading(s) · ${d.lists} list item(s) · ${d.tables} table(s) · ${num(d.extractedChars)} chars extracted`);
  }
  if (r.xlsx) {
    const x = r.xlsx;
    console.log(`  xlsx: ${x.sheetCount} sheet(s) · ${num(x.rows)} row(s) · sheets ${x.sheets.map((s) => `${s.name}[${num(s.rows)}]`).join(', ')}`);
  }
  if (r.pptx) {
    const p = r.pptx;
    console.log(`  pptx: ${p.slideCount} slide(s) · ${num(p.paragraphs)} paragraph(s) · first ${JSON.stringify(p.titles[0] ?? null)}`);
  }
  if (r.csv && !r.xlsx && !r.xls) {
    const c = r.csv;
    console.log(`  csv: ${c.rows} row(s) · ${c.delimiterName} separated · ${c.columns.length} column(s)${c.headerDetected ? ' (header)' : ''}${c.ragged.length ? ` · ragged ${c.ragged.length}` : ''}`);
  }

  const c = r.coverage;
  console.log(`  coverage ${String(c.pct).padStart(5)}%  ${bar(c.pct)}  claimed ${num(c.claimed)}  unclaimed ${num(c.unclaimed)}  trivia ${num(c.trivia)}`);
  console.log(`  round-trip ${r.selftest.pass ? 'PASS' : 'FAIL'}  h=${r.selftest.inputHash}${r.selftest.vacuous ? '  (vacuous: no ranges)' : ''}  drift ${r.selftest.drift}`);

  if (r.rebuild) {
    if (!r.rebuild.supported) {
      console.log(`  rebuild n/a — ${r.rebuild.reason}`);
    } else {
      console.log(`  rebuild ${r.rebuild.exact ? 'EXACT' : 'DIFFERS'}  ${r.rebuild.charset}${r.rebuild.bom ? ' + BOM' : ''}  ${num(r.rebuild.bytes)} B  sha ${r.rebuild.sha256.slice(0, 16)}${r.rebuild.lossy ? '  (lossy: substitutions)' : ''}`);
    }
  }

  const kinds = Object.entries(r.kinds).sort((a, b) => b[1] - a[1]);
  if (kinds.length) {
    console.log('  kinds: ' + kinds.map(([k, n]) => `${k}×${n}`).join('  '));
  }

  // Pass 2, collapsed: consecutive nodes of the same depth and kind become one line, so
  // eight hundred rows do not print eight hundred times.
  if (r.tree) {
    console.log(`  tree: ${r.tree.unit} unit · depth ${r.tree.maxDepth} · ${num(r.tree.edges)} edge(s) · ${r.tree.roots} root(s)`);
    for (const group of r.tree.summary.slice(0, 12)) {
      console.log(`    ${'  '.repeat(group.depth)}${group.kind ?? 'unclaimed'} ×${num(group.count)}${group.count > 1 ? ` (${group.from}–${group.to})` : ''}`);
    }
    if (r.tree.summary.length > 12) console.log(`    … ${r.tree.summary.length - 12} more group(s)`);
  }

  if (r.unresolved?.length) {
    console.log(`  unresolved edges (${r.unresolved.length}): ` +
      r.unresolved.slice(0, 8).map((u) => `${u.name}×${u.count}`).join('  '));
  }

  if (r.unknownTags?.length) {
    console.log(`  unknown tags (${r.unknownTags.length}): ${r.unknownTags.join(', ')}`);
  }

  if (r.units?.length) {
    console.log(`  units — pass 2: ${r.unitCount} unit(s), ${r.edgeCount} edge(s)`);
    for (const u of r.units.slice(0, 10)) {
      const label = String(u.name ?? `@${u.start}`).slice(0, 26).padEnd(26);
      const reads = u.reads.length ? u.reads.slice(0, 4).join(',') : '—';
      console.log(`    ${label} ${String(u.role).padEnd(9)} out ${u.fanOut}  in ${u.fanIn}  reads ${reads}`);
    }
  }

  if (r.truncated?.length) {
    console.log(`  TRUNCATED (${r.truncated.length}): a quote never closed, so the following bytes sit inside that tag`);
    for (const t of r.truncated.slice(0, 3)) {
      console.log(`    ${String(t.start).padStart(6)}..${String(t.end).padStart(6)}  ${t.type} <${t.name}>  ${t.unclaimedReason}`);
    }
  }

  if (r.anonymous?.length) {
    console.log(`  unclaimed ranges (${r.anonymousCount}):`);
    for (const a of r.anonymous.slice(0, 5)) {
      console.log(`    ${String(a.start).padStart(6)}..${String(a.end).padStart(6)}  ${a.type.padEnd(12)} ${a.head.slice(0, 58)}`);
      if (a.reason) console.log(`      why: ${a.reason}`);
    }
  }

  for (const child of r.children ?? []) {
    const cc = child.report.coverage;
    console.log(`  └ ${child.host} @${num(child.base)}  ${child.report.language}  coverage ${cc.pct}%  ranges ${num(child.report.ranges)}  round-trip ${child.report.selftest.pass ? 'PASS' : 'FAIL'}`);
    if (child.report.unresolved?.length) {
      console.log(`      unresolved: ${child.report.unresolved.slice(0, 6).map((u) => u.name).join(', ')}`);
    }
    if (child.report.parseError) {
      console.log(`      PARSE FAILED: ${child.report.parseError.message}`);
    }
  }
}

if (reports.length) console.log('');
exitWithGate({ files: reportedFiles, failed: unreadable });

// The gate is narrow on purpose: it fails only when the extractor's own ranges stop
// round-tripping, when a rebuildable file does not come back byte for byte, or when a
// named path could not be read. Findings in the surveyed files (a truncated tag, a script
// that will not parse) are reported but do not block a static deploy.
//
// One implementation for both modes: a report and a manifest entry describe the same three
// failures, so they are counted, worded and turned into an exit code in one place.
function gateCode({ files, failed = [] }) {
  const broken = files.some((file) => !file.roundTrip);
  const mismatched = files.some((file) => file.rebuild?.supported && !file.rebuild.exact);
  return broken || mismatched || failed.length ? 1 : 0;
}

function exitWithGate({ files, failed = [] }) {
  const broken = files.filter((file) => !file.roundTrip).map((file) => file.path);
  const mismatched = files
    .filter((file) => file.rebuild?.supported && !file.rebuild.exact)
    .map((file) => file.path);

  if (broken.length) {
    console.error(`gate FAILED: ${broken.join(', ')} did not round-trip`);
  } else if (files.length && !failed.length) {
    // A verdict line speaks for every file named. "PASS: 1 file(s)" printed above a survey
    // FAILED line is two verdicts in one run, and the reader keeps whichever they read
    // last. Nothing to say when no file was read (0 files) or when one of them was not
    // (failed): the failure line is the whole story then.
    console.error(`gate PASS: ${files.length} file(s) round-tripped`);
  }

  if (mismatched.length) {
    console.error(`rebuild FAILED: ${mismatched.join(', ')} did not come back byte for byte`);
  }

  if (failed.length) {
    console.error(`survey FAILED: ${failed.map((f) => `${f.path} — ${f.error}`).join(', ')}`);
  }

  process.exit(gateCode({ files, failed }));
}

function printBundle({ manifest, bundlePath, manifestPath, bundleSha }) {
  const t = manifest.totals;
  const languages = Object.keys(t.languages).length;

  console.log('');
  console.log(`bundle  ${num(t.files)} file(s) · ${size(t.bytes)} · ${languages} language(s) · ${num(t.skipped)} skipped`);

  for (const [language, count] of Object.entries(t.languages)) {
    console.log(`  ${String(language).padEnd(10)} ${String(num(count)).padStart(5)} file(s)`);
  }

  console.log(`  round-trip  ${num(t.files - t.roundTripFailed)} pass · ${num(t.roundTripFailed)} FAIL`);
  console.log(`  rebuild     ${num(t.rebuildExact)} exact · ${num(t.rebuildLossy)} lossy · ${num(t.rebuildRefused)} refused${t.rebuildMismatched ? ` · ${num(t.rebuildMismatched)} DIFFER` : ''}`);
  console.log(`  wrote ${bundlePath}  ${size(manifest.bundle.bytes)}  sha ${bundleSha.slice(0, 16)}`);
  console.log(`        ${manifestPath}`);

  for (const failure of manifest.failed.slice(0, 8)) {
    console.log(`  FAILED  ${failure.path} — ${failure.error}`);
  }

  if (manifest.skipped.length) {
    const shown = manifest.skipped.slice(0, 8).map((entry) => `${entry.path} (${entry.reason})`);
    const rest = manifest.skipped.length - shown.length;
    console.log(`  skipped ${shown.join(', ')}${rest > 0 ? ` … ${rest} more` : ''}`);
  }
}
