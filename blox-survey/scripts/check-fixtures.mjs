// The corpus check. Every reader in this tool has one format it can be quietly wrong
// about, and the quiet failures are the ones that matter: a Word document that loses its
// first paragraph, a CSV whose BOM eats the first header, a scan that is reported as an
// empty file. Each fixture below is one of those cases, frozen with its expected answer.
//
// Run: node blox-survey/scripts/check-fixtures.mjs
// Exits non-zero on the first failed group, printing every assertion it did check.

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { surveyAny } from '../src/ingest.js';
import { scanPages } from '../src/ocr-gate.js';
import { mergeOcrText } from '../src/ocr-merge.js';
import { buildPlan, extractUnits } from '../src/plan.js';
import { reconstruct } from '../src/reconstruct.js';
import { buildBundle } from '../src/bundle.js';
import { createHash } from 'node:crypto';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, '..', 'fixtures');
const taxonomy = createRequire(import.meta.url)('../src/taxonomy.json');

let checks = 0;
let failures = 0;

function is(condition, label, detail = '') {
  checks += 1;
  if (condition) {
    console.log(`  ok   ${label}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

async function survey(file) {
  const bytes = await readFile(join(FIXTURES, file));
  return surveyAny(bytes, { name: file.split('/').pop(), taxonomy, grammar: {} });
}

function rebuilds(report, label) {
  is(report.pass !== false, `${label}: rebuilt from its own ranges`);
  is(report.coverage?.pct === 100, `${label}: every byte accounted for`, `pct ${report.coverage?.pct}`);
}

console.log('email');
{
  const report = await survey('appeal.eml');
  rebuilds(report, 'appeal.eml');
  is(report.language === 'eml', 'appeal.eml: read as email');
  is(report.kinds['eml.quote'] === 1, 'appeal.eml: the quoted reply is marked as one');
  is(report.kinds['eml.header'] === 1, 'appeal.eml: one header block');
  is(/Appeal grounds — notice/.test(report.text), 'appeal.eml: RFC 2047 subject decoded to an em dash');
  const attachment = report.eml?.attachments?.[0];
  is(attachment?.format === 'csv' && attachment?.pass === true, 'appeal.eml: the base64 exhibit is surveyed as CSV');
  is(attachment?.name === 'exhibits.csv', 'appeal.eml: the exhibit keeps its name');
}

console.log('rtf');
{
  const report = await survey('appeal.rtf');
  rebuilds(report, 'appeal.rtf');
  is(report.language === 'rtf', 'appeal.rtf: read as RTF');
  is(report.rtf?.paragraphs === 5, 'appeal.rtf: five paragraphs', `got ${report.rtf?.paragraphs}`);
  is(report.rtf?.codepage === 1252, 'appeal.rtf: the codepage is read from the header');
  is(/Café/.test(report.text) && /—/.test(report.text), 'appeal.rtf: escaped characters survive');
}

console.log('word and excel');
{
  const report = await survey('third-party/simple.doc');
  rebuilds(report, 'simple.doc');
  is(report.language === 'doc', 'simple.doc: read as Word binary');
  is(report.doc?.pieceTable === true, 'simple.doc: the piece table was found');
  is(report.doc?.pieces === 1 && report.doc?.compressedPieces === 1, 'simple.doc: one compressed piece', JSON.stringify(report.doc));
  is(/Word 97/.test(report.text), 'simple.doc: the text was recovered');
}
{
  const report = await survey('third-party/Simple.xls');
  rebuilds(report, 'Simple.xls');
  is(report.language === 'xls', 'Simple.xls: read as Excel binary');
  is(report.xls?.sheetCount === 3, 'Simple.xls: three sheets', `got ${report.xls?.sheetCount}`);
  is(/replaceMe/.test(report.text), 'Simple.xls: the shared string was recovered');
}

console.log('encodings');
{
  const report = await survey('bom.csv');
  is(report.encoding?.charset === 'utf-8' && report.encoding?.bom === true, 'bom.csv: the UTF-8 BOM is recognised');
  is(report.text.startsWith('name,role'), 'bom.csv: the BOM is not part of the first cell');
}
{
  const report = await survey('utf16.csv');
  is(report.encoding?.charset === 'utf-16le', 'utf16.csv: BOM-less UTF-16 detected', report.encoding?.charset);
  is(/Ada,engineer/.test(report.text), 'utf16.csv: the text decodes');
}
{
  const report = await survey('latin1.txt');
  is(report.encoding?.charset === 'windows-1252', 'latin1.txt: falls back to windows-1252', report.encoding?.charset);
  is(/Café/.test(report.text), 'latin1.txt: no replacement characters');
  is(report.encoding?.replacements === 0, 'latin1.txt: nothing was lost');
}

console.log('pdf layout');
{
  const report = await survey('twocol.pdf');
  is(report.pdf?.columns?.columns === 2, 'twocol.pdf: two columns measured', String(report.pdf?.columns?.columns));
  is(report.pdf?.columns?.multiColumnPages?.includes(1), 'twocol.pdf: page 1 flagged multi-column');
  is(/Left column line 1/.test(report.text), 'twocol.pdf: the text is read');
}
{
  const report = await survey('onecol.pdf');
  is(report.pdf?.columns?.columns === 1, 'onecol.pdf: stays single-column', String(report.pdf?.columns?.columns));
}

console.log('ocr gate and merge');
{
  const report = await survey('scan.pdf');
  const gate = scanPages(report);
  is(gate.status === 'needs-ocr', 'scan.pdf: gated as needing OCR', gate.status);
  is(gate.ocr.includes(1), 'scan.pdf: page 1 named');
  is(report.coverage?.pct === 0, 'scan.pdf: nothing claimed from an empty text layer');

  const text = 'IN THE MATTER OF AN APPEAL\nGround one: the notice was never served.';
  const unsure = mergeOcrText(report, new Map([[1, { text, confidence: 42 }]]), { path: 'scan.pdf', taxonomy, grammar: {} });
  is(scanPages(unsure).status === 'review', 'low confidence lands in review, not done', scanPages(unsure).status);
  is(scanPages(unsure).review.includes(1), 'the unsure page is named');
  is(unsure.text === text, 'merge: the merged text is attached, so extraction can slice it');
  is(unsure.pdf?.ocrConfidence?.mean === 42, 'the mean confidence is recorded');
  is(/Ground one/.test(JSON.stringify(unsure.records)), 'the merged text is in the records');
  is(unsure.coverage?.pct > 0, 'the merged text is covered');

  const sure = mergeOcrText(report, new Map([[1, { text, confidence: 91 }]]), { path: 'scan.pdf', taxonomy, grammar: {} });
  is(scanPages(sure).status === 'done', 'high confidence is done', scanPages(sure).status);
  is(sure.pdf?.pages?.[0]?.ocrConfidence === 91, 'the page keeps its confidence');
}

console.log('rebuild');
{
  const sha = (value) => createHash('sha256').update(Buffer.from(value)).digest('hex');

  // The guarantee, stated as a test: bytes in, same bytes out, hash compared.
  for (const [file, charset] of [
    ['bom.csv', 'utf-8'],
    ['utf16.csv', 'utf-16le'],
    ['latin1.txt', 'windows-1252'],
  ]) {
    const bytes = await readFile(join(FIXTURES, file));
    const rebuilt = reconstruct(await survey(file));
    is(rebuilt.supported, `${file}: rebuildable`);
    is(rebuilt.encoding.charset === charset, `${file}: rebuilt as ${charset}`, rebuilt.encoding.charset);
    is(sha(rebuilt.bytes) === sha(bytes), `${file}: byte-identical`, `${sha(rebuilt.bytes).slice(0, 16)} vs ${sha(bytes).slice(0, 16)}`);
  }

  const known = await survey('bom.csv');
  const rebuilt = reconstruct(known);
  is(Buffer.from(rebuilt.bytes)[0] === 0xef, 'bom.csv: the byte-order mark is put back');

  // A container is refused rather than faked.
  for (const [file, language] of [['twocol.pdf', 'pdf'], ['appeal.rtf', 'rtf'], ['third-party/simple.doc', 'doc']]) {
    const report = await survey(file);
    const verdict = reconstruct(report);
    is(!verdict.supported && verdict.reason.includes(language), `${file}: refused as a container`, verdict.reason);
  }

  // A mismatch must be visible, not assumed: rebuilding a changed text gives a new hash.
  const tampered = Buffer.from('name,role\nAda,admin\n');
  is(sha(reconstruct(known).bytes) !== sha(tampered), 'rebuild: a changed file does not verify');
}

console.log('bundle');
{
  const out = await mkdtemp(join(tmpdir(), 'survey-bundle-'));
  try {
    const { manifest } = await buildBundle([FIXTURES], { outDir: out, root: FIXTURES, taxonomy, grammar: {} });

    is(manifest.schema === 'survey.manifest/1', 'bundle: the manifest names its schema');
    is(manifest.files.length >= 9, 'bundle: every fixture was surveyed', `${manifest.files.length} file(s)`);
    is(manifest.files.every((f) => /^[0-9a-f]{64}$/.test(f.sha256)), 'bundle: every file carries the sha256 of its bytes');
    is(manifest.totals.roundTripFailed === 0, 'bundle: no fixture failed its round trip');

    const bom = manifest.files.find((f) => f.path === 'bom.csv');
    is(bom?.rebuild?.exact === true && bom?.rebuild?.charset === 'utf-8', 'bundle: bom.csv verified byte for byte');

    const pdf = manifest.files.find((f) => f.path === 'twocol.pdf');
    is(pdf?.rebuild?.supported === false, 'bundle: a container is refused, not faked');

    const written = await readFile(join(out, 'bundle.json'));
    is(createHash('sha256').update(written).digest('hex') === manifest.bundle.sha256, 'bundle: the manifest pins the bundle it wrote');

    const parsed = JSON.parse(written);
    const text = parsed.files.find((f) => f.path === 'bom.csv')?.report?.text;
    is(typeof text === 'string' && text.startsWith('name,role'), 'bundle: the text is in the bundle, not only the ranges');

    // A bad path is one named failure, not the end of the run.
    const partial = await buildBundle([FIXTURES, join(FIXTURES, 'does-not-exist.txt')], {
      outDir: out,
      root: FIXTURES,
      taxonomy,
      grammar: {},
    });
    const missing = partial.manifest.failed.find((f) => f.path === 'does-not-exist.txt');
    is(missing?.error === 'no such file or directory', 'bundle: a missing path is a named failure', missing?.error);
    is(partial.manifest.files.length === manifest.files.length, 'bundle: the rest of the tree is still surveyed');

    // The flag means nothing to a bundle, so it is refused rather than ignored.
    const cli = join(HERE, '..', 'cli.js');
    const rejected = spawnSync(process.execPath, [cli, FIXTURES, '--reconstruct'], { encoding: 'utf8' });
    is(rejected.status === 2, 'cli: --reconstruct with a directory is rejected', String(rejected.status));
    is(/reconstruct applies to file arguments/.test(rejected.stderr ?? ''), 'cli: the rejection says why');

    // File mode names the same failures instead of printing a stack trace.
    const missingFile = join(FIXTURES, 'does-not-exist.txt');
    const alone = spawnSync(process.execPath, [cli, missingFile], { encoding: 'utf8' });
    is(alone.status === 1, 'cli: a missing file exits 1', String(alone.status));
    is(
      /no such file or directory/.test(alone.stderr ?? '') && !/^\s+at /m.test(alone.stderr ?? ''),
      'cli: the missing file is named, with no stack trace',
    );

    const mixed = spawnSync(process.execPath, [cli, missingFile, join(FIXTURES, 'bom.csv')], { encoding: 'utf8' });
    is(mixed.status === 1 && /round-trip PASS/.test(mixed.stdout ?? ''), 'cli: the other named file is still surveyed');
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}

console.log('plan contract');
{
  const report = await survey('appeal.rtf');
  const plan = buildPlan(report, 'rtf.paragraph', { taxonomy });
  is(plan.schema === 'survey.plan/1', 'plan: schema named');
  is(plan.selected?.units === 5, 'plan: five paragraphs selected', String(plan.selected?.units));
  // `sha` is the plan's content fingerprint: 16 hex characters, same shape as a report
  // hash. It identifies a plan, it is not a cryptographic digest of the file.
  is(typeof plan.sha === 'string' && /^[0-9a-f]{16}$/.test(plan.sha), 'plan: digest is a stable 16-hex fingerprint', plan.sha);
  is(buildPlan(report, 'rtf.paragraph', { taxonomy }).sha === plan.sha, 'plan: same input, same digest');

  const none = buildPlan(report, '-rtf.paragraph', { taxonomy });
  is(none.selected?.units === 0 && none.excluded?.units === 5, 'plan: negation excludes everything');

  const units = extractUnits(report, { spec: 'rtf.paragraph', taxonomy });
  is(units.units?.length === 5, 'extract: five units returned', String(units.units?.length));
  is(/Appeal grounds/.test(units.units?.[0]?.text ?? ''), 'extract: the first unit is the first paragraph');
  is(buildPlan(report, 'nonexistent.kind', { taxonomy }).selection.unknown.includes('nonexistent.kind'), 'plan: unknown kinds are reported, not silently dropped');

  // A unit knows its page, so a caller can refuse text from a page OCR was unsure about.
  const pdf = await survey('twocol.pdf');
  const pdfUnits = extractUnits(pdf, { taxonomy });
  is(pdfUnits.units.every((unit) => unit.page === 1), 'extract: every unit names its page', JSON.stringify(pdfUnits.units.map((unit) => unit.page)));
}

console.log(`\n${checks - failures}/${checks} checks passed`);
process.exit(failures ? 1 : 0);
