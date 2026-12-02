// The corpus check. Every reader in this tool has one format it can be quietly wrong
// about, and the quiet failures are the ones that matter: a Word document that loses its
// first paragraph, a CSV whose BOM eats the first header, a scan that is reported as an
// empty file. Each fixture below is one of those cases, frozen with its expected answer.
//
// Run: node blox-survey/scripts/check-fixtures.mjs
// Exits non-zero on the first failed group, printing every assertion it did check.

import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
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
const CLI = join(HERE, '..', 'cli.js');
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
    const { manifest } = await buildBundle([FIXTURES], { outDir: out, taxonomy, grammar: {} });
    // The walk canonicalises: compare against what the fixtures directory really is.
    const fixturesReal = await realpath(FIXTURES);

    is(manifest.schema === 'survey.manifest/1', 'bundle: the manifest names its schema');

    // The corpus is fixed, so the walk is compared to it exactly: a fixture dropped from
    // the bundle fails here instead of quietly shrinking the count.
    const expected = [
      'README.md', 'appeal.eml', 'appeal.rtf', 'bom.csv', 'latin1.txt', 'onecol.pdf',
      'scan.pdf', 'third-party/Simple.xls', 'third-party/simple.doc', 'twocol.pdf', 'utf16.csv',
    ].sort();
    is(
      JSON.stringify(manifest.files.map((f) => f.path)) === JSON.stringify(expected),
      'bundle: exactly the fixture corpus was surveyed',
      manifest.files.map((f) => f.path).join(', '),
    );

    // The digest has to be the file's own, not merely 64 hex characters.
    const misreported = [];
    for (const file of manifest.files) {
      const bytes = await readFile(join(FIXTURES, file.path));
      if (file.sha256 !== createHash('sha256').update(bytes).digest('hex')) misreported.push(`${file.path} (sha256)`);
      if (file.bytes !== bytes.length) misreported.push(`${file.path} (size)`);
    }
    is(misreported.length === 0, 'bundle: every sha256 and size is the file\'s own', misreported.join(', '));

    is(manifest.totals.roundTripFailed === 0, 'bundle: no fixture failed its round trip');
    is(
      manifest.totals.files === manifest.files.length
        && manifest.totals.bytes === manifest.files.reduce((n, f) => n + f.bytes, 0)
        && Object.values(manifest.totals.languages).reduce((n, c) => n + c, 0) === manifest.files.length,
      'bundle: the totals agree with the file list',
    );
    is(
      manifest.totals.rebuildExact === 4 && manifest.totals.rebuildRefused === 7 && manifest.totals.rebuildMismatched === 0,
      'bundle: rebuild verdicts are the expected 4 exact and 7 refused',
      `${manifest.totals.rebuildExact} exact / ${manifest.totals.rebuildRefused} refused`,
    );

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
      taxonomy,
      grammar: {},
    });
    const missing = partial.manifest.failed.find((f) => f.path === 'does-not-exist.txt');
    is(missing?.error === 'no such file or directory', 'bundle: a missing path is a named failure', missing?.error);
    is(partial.manifest.files.length === manifest.files.length, 'bundle: the rest of the tree is still surveyed');

    // The flag means nothing to a bundle, so it is refused rather than ignored.
    const rejected = spawnSync(process.execPath, [CLI, FIXTURES, '--reconstruct'], { encoding: 'utf8' });
    is(rejected.status === 2, 'cli: --reconstruct with a directory is rejected', String(rejected.status));
    is(/reconstruct applies to file arguments/.test(rejected.stderr ?? ''), 'cli: the rejection says why');

    // File mode names the same failures instead of printing a stack trace.
    const missingFile = join(FIXTURES, 'does-not-exist.txt');
    const alone = spawnSync(process.execPath, [CLI, missingFile], { encoding: 'utf8' });
    is(alone.status === 1, 'cli: a missing file exits 1', String(alone.status));
    is(
      /no such file or directory/.test(alone.stderr ?? '') && !/^\s+at /m.test(alone.stderr ?? ''),
      'cli: the missing file is named, with no stack trace',
    );

    const mixed = spawnSync(process.execPath, [CLI, missingFile, join(FIXTURES, 'bom.csv')], { encoding: 'utf8' });
    is(mixed.status === 1 && /round-trip PASS/.test(mixed.stdout ?? ''), 'cli: the other named file is still surveyed');
    // One verdict per run: the passing file is still reported, but the summary may not
    // claim a pass for a run that also failed to read a file it was handed.
    is(
      !/gate PASS/.test(mixed.stderr ?? '') && /^survey FAILED: .*does-not-exist\.txt/m.test(mixed.stderr ?? ''),
      'cli: a partly unreadable run prints the failure, not a pass above it',
      (mixed.stderr ?? '').replace(/\n/g, ' | '),
    );

    // The hash identifies the tree's content, not the moment of the run.
    is(parsed.generatedAt === undefined, 'bundle: the timestamp lives in the manifest, not the hashed body');
    const again = await buildBundle([FIXTURES], { outDir: out, taxonomy, grammar: {} });
    is(
      again.manifest.bundle.sha256 === manifest.bundle.sha256,
      'bundle: the same tree hashes the same twice',
      `${again.manifest.bundle.sha256.slice(0, 8)} vs ${manifest.bundle.sha256.slice(0, 8)}`,
    );

    // The root follows the tree that was walked, not the shell it was run from.
    is(manifest.root === fixturesReal, 'bundle: root is the tree that was walked', manifest.root);

    const cwdA = await mkdtemp(join(tmpdir(), 'survey-cwd-a-'));
    const cwdB = await mkdtemp(join(tmpdir(), 'survey-cwd-b-'));
    const fromRepo = spawnSync(process.execPath, [CLI, FIXTURES, '--out', cwdA], { cwd: join(FIXTURES, '..'), encoding: 'utf8' });
    const fromTmp = spawnSync(process.execPath, [CLI, FIXTURES, '--out', cwdB], { cwd: tmpdir(), encoding: 'utf8' });
    is(fromRepo.status === 0 && fromTmp.status === 0, 'cli: the same tree surveys from two working directories');

    const manifestA = JSON.parse(await readFile(join(cwdA, 'manifest.json'), 'utf8'));
    const manifestB = JSON.parse(await readFile(join(cwdB, 'manifest.json'), 'utf8'));
    is(
      manifestA.root === manifestB.root && manifestA.root === fixturesReal,
      'bundle: another working directory does not move the root',
      `${manifestA.root} vs ${manifestB.root}`,
    );
    is(manifestA.bundle.sha256 === manifestB.bundle.sha256, 'bundle: another working directory does not change the hash');
    is(manifestA.files.every((f) => !f.path.startsWith('..')), 'bundle: no path escapes the root');

    await rm(cwdA, { recursive: true, force: true });
    await rm(cwdB, { recursive: true, force: true });

    // --out is honest in every form it can arrive in.
    const equals = spawnSync(process.execPath, [CLI, FIXTURES, `--out=${out}`], { encoding: 'utf8' });
    is(equals.status === 2, 'cli: --out=DIR is rejected', String(equals.status));

    const fileModeOut = spawnSync(process.execPath, [CLI, join(FIXTURES, 'bom.csv'), '--out', out], { encoding: 'utf8' });
    is(fileModeOut.status === 2, 'cli: --out in file mode is rejected', String(fileModeOut.status));

    const blockedDir = await mkdtemp(join(tmpdir(), 'survey-out-'));
    const blockedPath = join(blockedDir, 'not-a-directory');
    await writeFile(blockedPath, '');
    const blocked = spawnSync(process.execPath, [CLI, FIXTURES, '--out', blockedPath], { encoding: 'utf8' });
    is(
      blocked.status === 1 && /survey FAILED: .* — already exists and is not a directory/.test(blocked.stderr ?? ''),
      'cli: a failed write is one named line and exit 1',
      (blocked.stderr ?? '').split('\n')[0],
    );
    is(!/^\s+at /m.test(blocked.stderr ?? ''), 'cli: a failed write prints no stack trace');
    await rm(blockedDir, { recursive: true, force: true });

    const emptyDir = await mkdtemp(join(tmpdir(), 'survey-empty-'));
    const emptyOut = await mkdtemp(join(tmpdir(), 'survey-empty-out-'));
    const empty = spawnSync(process.execPath, [CLI, emptyDir, '--out', emptyOut], { encoding: 'utf8' });
    is(empty.status === 0 && !/gate PASS/.test(empty.stderr ?? ''), 'cli: an empty directory does not claim a pass');
    await rm(emptyDir, { recursive: true, force: true });
    await rm(emptyOut, { recursive: true, force: true });
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}

console.log('bundle skips and dedupe');
{
  const tree = await mkdtemp(join(tmpdir(), 'survey-tree-'));
  try {
    await mkdir(join(tree, 'node_modules'));
    await writeFile(join(tree, 'node_modules', 'pkg.js'), 'export const x = 1;\n');
    await writeFile(join(tree, 'empty.txt'), '');
    await writeFile(join(tree, 'small.txt'), 'hello\n');
    await writeFile(join(tree, 'big.txt'), 'x'.repeat(200));
    await symlink(join(tree, 'small.txt'), join(tree, 'link.txt'));

    const out = join(tree, 'out');
    const first = await buildBundle([tree], { outDir: out, maxBytes: 64, taxonomy, grammar: {} });
    is(
      JSON.stringify(first.manifest.files.map((f) => f.path)) === JSON.stringify(['empty.txt', 'small.txt']),
      'bundle: only the small regular files are surveyed',
      first.manifest.files.map((f) => f.path).join(', '),
    );

    const reasons = Object.fromEntries(first.manifest.skipped.map((s) => [s.path, s.reason]));
    is(reasons['big.txt'] === 'over 64 bytes', 'bundle: the size ceiling names what it skipped', reasons['big.txt']);
    is(reasons['link.txt'] === 'symlink: not followed', 'bundle: a symlink is named, not followed', reasons['link.txt']);
    is(reasons['node_modules'] === 'directory skipped by name', 'bundle: node_modules is skipped by name', reasons['node_modules']);

    const emptyFile = first.manifest.files.find((f) => f.path === 'empty.txt');
    is(emptyFile?.ranges === 0 && emptyFile?.roundTrip === true, 'bundle: an empty file surveys cleanly');

    // The same tree named twice is walked once, and a rerun does not survey its own output.
    const second = await buildBundle([tree, tree], { outDir: out, maxBytes: 64, taxonomy, grammar: {} });
    is(second.manifest.files.length === 2, 'bundle: the same tree twice is surveyed once', String(second.manifest.files.length));
    is(
      second.manifest.skipped.some((s) => s.path === 'out' && s.reason === 'output directory'),
      'bundle: a rerun skips the output directory it wrote',
      second.manifest.skipped.map((s) => s.path).join(', '),
    );
  } finally {
    await rm(tree, { recursive: true, force: true });
  }
}

console.log('bundle root is canonical');
{
  const tree = await mkdtemp(join(tmpdir(), 'survey-canon-'));
  try {
    await mkdir(join(tree, 'a'));
    await writeFile(join(tree, 'a', 'x.txt'), 'hello\n');
    await symlink(join(tree, 'a'), join(tree, 'link'));

    const plain = await buildBundle([join(tree, 'a')], { outDir: join(tree, 'out-plain'), taxonomy, grammar: {} });
    const viaLink = await buildBundle([join(tree, 'link')], { outDir: join(tree, 'out-link'), taxonomy, grammar: {} });
    is(viaLink.manifest.root === plain.manifest.root, 'bundle: a symlinked directory keeps the root', `${viaLink.manifest.root} vs ${plain.manifest.root}`);
    is(viaLink.manifest.bundle.sha256 === plain.manifest.bundle.sha256, 'bundle: a symlinked directory keeps the hash');

    // A relative path that does not exist is a failure, not a candidate for the root.
    const elsewhere = await mkdtemp(join(tmpdir(), 'survey-elsewhere-'));
    const run = spawnSync(
      process.execPath,
      [CLI, join(tree, 'a'), 'missing.txt', '--out', join(tree, 'out-missing')],
      { cwd: elsewhere, encoding: 'utf8' },
    );
    is(run.status === 1, 'cli: a missing relative path still exits 1', String(run.status));

    const withMissing = JSON.parse(await readFile(join(tree, 'out-missing', 'manifest.json'), 'utf8'));
    is(withMissing.root === plain.manifest.root, 'bundle: a missing relative path cannot move the root', withMissing.root);
    is(withMissing.bundle.sha256 === plain.manifest.bundle.sha256, 'bundle: a missing relative path cannot change the hash');
    is(/missing\.txt$/.test(withMissing.failed[0]?.path ?? ''), 'bundle: the missing path is still named', withMissing.failed[0]?.path);
    await rm(elsewhere, { recursive: true, force: true });

    // A write that fails leaves nothing behind that looks like a finished bundle.
    const blocked = join(tree, 'out-blocked');
    await mkdir(join(blocked, 'manifest.json'), { recursive: true });
    const failedWrite = spawnSync(process.execPath, [CLI, join(tree, 'a'), '--out', blocked], { encoding: 'utf8' });
    is(failedWrite.status === 1, 'cli: a failed write exits 1', String(failedWrite.status));
    is(
      /survey FAILED: .*manifest\.json — is a directory, not a file/.test(failedWrite.stderr ?? ''),
      'cli: EISDIR reads as a sentence, not a Node error dump',
      (failedWrite.stderr ?? '').split('\n')[0],
    );
    is(!/^\s+at /m.test(failedWrite.stderr ?? ''), 'cli: a failed write prints no stack trace');
    is(!existsSync(join(blocked, 'bundle.json')), 'bundle: a failed write leaves no unpinned bundle');
  } finally {
    await rm(tree, { recursive: true, force: true });
  }
}

console.log('unnamed modules and parse errors');
{
  // The sources are written here rather than kept in fixtures/: the bundle group below
  // asserts the fixture corpus exactly, and these are about the door with no filename —
  // a fixture's own extension would answer the question for it.
  const module = [
    'import { readFile } from "node:fs/promises";',
    '',
    'const QUERY = `select id, name from users where active = 1;`;',
    '',
    'export const load = async (file) => readFile(file, "utf8") + QUERY;',
    '',
  ].join('\n');
  const surveyBytes = (source, name = '') => surveyAny(new TextEncoder().encode(source), { name, taxonomy, grammar: {} });

  // A module's own syntax outranks a family guess. The guess scans for `select … from`
  // anywhere in the first 8 KB, so a SQL string inside a template literal used to report
  // a whole module as "looks like sql" and survey it as text.
  const report = await surveyBytes(module);
  is(report.language === 'js', 'module with a SQL template: module syntax wins over the SQL-shaped string', report.language);
  is(report.looks === undefined, 'module with a SQL template: no other family is claimed', String(report.looks));
  is(report.kinds['js.module'] === 2, 'module with a SQL template: both module statements are classified', JSON.stringify(report.kinds));

  // A truncated module fails in module mode for its own reason (here, the cut inside
  // `export const`). The script attempt fails at the first `import`, and reporting that
  // error would point at a line that is perfectly valid.
  // Named, deliberately: the parse path is what is under test here, and an unnamed file
  // would be answering the detection question instead.
  const truncated = await surveyBytes(module.slice(0, module.indexOf('export const load') + 'export const'.length), 'truncated.js');
  is(truncated.language === 'js', 'truncated module: still read as js', truncated.language);
  is(truncated.complete === false, 'truncated module: the report says it is not complete');
  is(truncated.parseError?.line === 5, 'truncated module: the fault lands on the line that was cut', String(truncated.parseError?.line));
  is(
    !/may appear only with 'sourceType: module'/.test(truncated.parseError?.message ?? ''),
    "truncated module: the script attempt's error is not the one reported",
    truncated.parseError?.message,
  );
  is(/^Unexpected token/.test(truncated.parseError?.message ?? ''), 'truncated module: the module parse error is reported', truncated.parseError?.message);

  // A plain script has no import/export to name it, so the family guess is what has to
  // yield: `select … from` inside a string used to relabel the whole file "looks like sql"
  // and survey it as text.
  const script = [
    '// builds the query the report runs',
    'function queryFor(name) {',
    '  const sql = "select id, name from users where active = 1";',
    '  return sql;',
    '}',
    '',
  ].join('\n');
  const plain = await surveyBytes(script);
  is(plain.language === 'js', 'plain script with a SQL string: read as js, not sql', plain.language);
  is(plain.looks === undefined, 'plain script with a SQL string: no family is claimed', String(plain.looks));
  is(plain.kinds['js.function'] === 1, 'plain script with a SQL string: the function is classified', JSON.stringify(plain.kinds));

  // A script whose only JS marker is a global call still outranks the SQL in its template
  // literal, where the statement sits on its own line and reads like a statement.
  const logged = await surveyBytes([
    'console.log(`',
    '  select id, name from users where active = 1;',
    '`);',
    '',
  ].join('\n'));
  is(logged.language === 'js', 'script whose only marker is console.log: read as js, not sql', logged.language);
  is(logged.looks === undefined, 'script whose only marker is console.log: no family is claimed', String(logged.looks));
  is(logged.kinds['js.expression'] === 1, 'script whose only marker is console.log: the call is classified', JSON.stringify(logged.kinds));

  // And the guess still has to work where it is right: a real statement, nothing of JS.
  const sql = await surveyBytes('select id, name from users where active = 1;\n');
  is(sql.language === 'text', 'a genuine SQL statement is still surveyed as text', sql.language);
  is(sql.looks === 'sql', 'a genuine SQL statement still names its family', String(sql.looks));

  // A class declaration is syntax; a selector is punctuation at the start of a line. The
  // stylesheet test reads the shape of the first line (`public class A {`), so it used to
  // claim a one-line Java class as CSS before any family was consulted — while the same
  // class written over two lines was named properly.
  const java = await surveyBytes('public class A { void f() { } }\n');
  is(java.language === 'text', 'one-line Java class: not claimed as css', java.language);
  is(java.looks === 'java', 'one-line Java class: its family is named instead', String(java.looks));
  is(java.kinds['text.block'] === 1, 'one-line Java class: surveyed as one text block', JSON.stringify(java.kinds));

  // A stylesheet is still read as one. `.foo:hover { … }` also reads like YAML, so the
  // content families now sit behind this test rather than in front of it.
  for (const [label, sheet, kind] of [
    ['a bare rule', 'a { color: red; }\n', 'css.rule'],
    ['a pseudo-class selector that reads like yaml', '.foo:hover { color: blue; }\n', 'css.rule'],
    ['a media query', '@media (min-width: 10px) { a { color: red } }\n', 'css.at-block'],
  ]) {
    const css = await surveyBytes(sheet);
    is(css.language === 'css', `stylesheet with ${label}: still read as css`, css.language);
    is(css.looks === undefined, `stylesheet with ${label}: no other family is claimed`, String(css.looks));
    is(css.kinds[kind] === 1, `stylesheet with ${label}: classified as ${kind}`, JSON.stringify(css.kinds));
  }

  // A script whose only marker is a call has no import, no declaration and no family to
  // name it: `console.log("\u2026")` matched no keyword branch either, so it fell through
  // every check to text. The call is the evidence, and it needs its parentheses.
  for (const [label, source] of [
    ['console.log with a plain string', 'console.log("hello");\n'],
    ['console.log without a semicolon', 'console.log("hello")'],
    ['a different console method', 'console.warn("careful");\n'],
  ]) {
    const call = await surveyBytes(source);
    is(call.language === 'js', `a script whose only marker is ${label}: read as js`, call.language);
    is(call.looks === undefined, `a script whose only marker is ${label}: no family is claimed`, String(call.looks));
    is(call.kinds['js.expression'] === 1, `a script whose only marker is ${label}: the call is classified`, JSON.stringify(call.kinds));
  }

  // The name without the call is prose, and has to stay prose.
  const prose = await surveyBytes('The docs say to call console.log with a string.\n');
  is(prose.language === 'text', 'a sentence naming console.log is not read as js', prose.language);
  is(prose.kinds['text.block'] === 1, 'a sentence naming console.log: surveyed as one text block', JSON.stringify(prose.kinds));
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

// Pass 2 classified every HTML element into one 'element' group that names nothing in the
// taxonomy: a form and a table read the same, neither carried a definition, and a plan
// could not ask for either by the word that means it. The tag's domain is the group now,
// and it travels with the unit into extraction together with the units that contain it.
console.log('pass 2: domains, and what extraction is handed');
{
  const bytesOf = (source, name) => surveyAny(new TextEncoder().encode(source), { name, taxonomy, grammar: {} });

  const HTML = `<!doctype html>
<html><head><title>Petition</title></head>
<body>
<section><h1>Petition for change of name</h1><p>Case 2026-4471</p></section>
<form action="/submit">
<label for="name">Petitioner</label>
<input id="name" name="name" value="R. Pettigrew">
<button type="submit">File</button>
</form>
<table><caption>Amounts</caption><tr><th>Field</th><th>Value</th></tr><tr><td>Amount</td><td>4820.00</td></tr></table>
</body></html>
`;
  const petition = await bytesOf(HTML, 'petition.html');
  rebuilds(petition, 'petition.html');

  is(petition.kinds['html.element.form'] === 4, 'petition.html: four form controls classified', JSON.stringify(petition.kinds));
  is(petition.kinds['html.element.table'] === 8, 'petition.html: eight table elements classified', JSON.stringify(petition.kinds));

  // The domain is the group. 'element' is not a word in the taxonomy, and it is gone.
  const groupOf = new Map(petition.records.filter((r) => r.kind).map((r) => [r.kind, r.group]));
  is(groupOf.get('html.element.form') === 'form', 'petition.html: a form is filed under the form domain', String(groupOf.get('html.element.form')));
  is(groupOf.get('html.element.table') === 'table', 'petition.html: a table is filed under the table domain', String(groupOf.get('html.element.table')));
  is(groupOf.get('html.element.sectioning') === 'sectioning', 'petition.html: a section is filed under the sectioning domain', String(groupOf.get('html.element.sectioning')));
  is(groupOf.get('html.element.text') === 'content', 'petition.html: a paragraph is filed under content', String(groupOf.get('html.element.text')));
  is(!petition.records.some((r) => r.group === 'element'), 'petition.html: nothing lands in the old element bucket');
  is(typeof taxonomy.groups.form === 'string' && typeof taxonomy.groups.table === 'string', 'taxonomy: every html domain has a definition');

  // A record carries the name it already answered to, so extraction reads a field's tag.
  is(petition.records.find((r) => r.kind === 'html.element.form')?.name === 'form', 'petition.html: the record keeps the element name');

  const form = buildPlan(petition, 'form', { taxonomy });
  is(form.selection.unknown.length === 0, 'plan: the form domain is a word the taxonomy knows', JSON.stringify(form.selection.unknown));
  is(form.selected.units === 4, 'plan: selecting form takes exactly the form controls', String(form.selected.units));
  is(form.units.every((u) => u.group === 'form' && u.kind === 'html.element.form'), 'plan: every selected unit is in the form domain');
  is(form.kinds.find((k) => k.kind === 'html.element.form')?.definition === taxonomy.groups.form, 'plan: the form row carries the taxonomy definition');
  is(form.units[1]?.name === 'label', 'plan: a selected unit names the element it is', String(form.units[1]?.name));
  is(form.units.every((u) => typeof u.depth === 'number' && typeof u.parent === 'number'), 'plan: every selected unit knows its depth and parent', JSON.stringify(form.units.map((u) => [u.depth, u.parent])));

  // A domain the taxonomy names but this file does not carry selects nothing, and is not
  // reported as an unknown word: the difference between "no svg here" and "no such word".
  const svg = buildPlan(petition, 'svg', { taxonomy });
  is(svg.selected.units === 0 && svg.selection.unknown.length === 0, 'plan: a known domain the file lacks selects nothing and stays known', JSON.stringify(svg.selection));

  // Extraction hands back the section a unit sits in, not only its offset.

  const cells = extractUnits(petition, { spec: 'html.element.table', taxonomy, text: petition.text });
  const td = cells.units.find((u) => u.name === 'td');
  is(td?.context?.[0]?.name === 'tr' && td?.context?.[1]?.name === 'table', 'extract: a cell arrives under its row and its table', JSON.stringify(td?.context));
  is(td?.context?.[0]?.kind === 'html.element.table', 'extract: the containing row is classified in the table domain', String(td?.context?.[0]?.kind));

  // The budget caps the text, not the selection: the plan still lists every picked unit,
  // and the answer says where it stopped instead of handing back units that look empty.
  const tight = extractUnits(petition, { spec: 'form', taxonomy, text: petition.text, maxChars: 12 });
  is(tight.chars <= 12 && tight.truncated, 'extract: a 12-char budget stops the text and says so', `${tight.chars} chars, truncated ${tight.truncated}`);
  is(tight.plan.units.length === form.units.length, 'extract: the budget does not shrink the selection', `${tight.plan.units.length} vs ${form.units.length}`);
  is(tight.maxChars === 12, 'extract: the answer reports the budget it was given', String(tight.maxChars));

  // The same seam on a document: a paragraph is handed the heading that names it.
  const dates = await bytesOf('# Notice\n\n## Dates\n\nFiled 2026-11-02.\n', 'dates.md');
  const blocks = extractUnits(dates, { spec: 'md.block', taxonomy, text: dates.text });
  is(blocks.units[0]?.context?.[0]?.name === 'h2 Dates', 'extract: a paragraph arrives under its heading', JSON.stringify(blocks.units[0]?.context));

  // A tag the taxonomy does not name is still a gap, and it is not filed anywhere.
  const odd = await bytesOf('<marquee>hail</marquee>\n', 'odd.html');
  is(!odd.records.some((r) => r.group === 'element'), 'odd.html: an unnamed tag is not filed in a group it was never given', JSON.stringify(odd.records.map((r) => [r.kind, r.group])));
  is(odd.anonymousCount >= 1, 'odd.html: the unnamed tag is reported as a taxonomy gap', String(odd.anonymousCount));
}

// ---- authorities: the ledger, and the decider -------------------------------------
console.log('authorities');
{
  const { answerFor, cardOf } = await import('../src/authorities.js');
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const calls = [];
  const fakeTruth = (handler) => ({
    fetch: async (request) => {
      calls.push({ kind: 'truth', url: request.url, body: await request.clone().json().catch(() => null), key: request.headers.get('x-admin-key') });
      return handler(request);
    },
  });
  const fakeAra = (handler) => ({
    fetch: async (request) => {
      calls.push({ kind: 'ara', url: request.url, body: await request.clone().json().catch(() => null) });
      return handler(request);
    },
  });
  const fakeTrnv = (handler) => ({
    fetch: async (request) => {
      calls.push({ kind: 'trnv', url: request.url, body: await request.clone().json().catch(() => null) });
      return handler(request);
    },
  });
  const master = {
    status: 'ok', layer: 'master', id: 'case-number', source: 'master_truth', verified: true, provisional: false,
    eitl: { verifier: 'justice', last_editor: 'justice' }, meta: { confidence: 0.9, citations: ['filing:9'] },
    answer: 'Case 4471.',
  };

  // A ledger hit is the ledger's record, whole: layer, verifier and citations survive the trip.
  calls.length = 0;
  const held = await answerFor({ TRUTH: fakeTruth(() => reply(master)) }, 'what is the case number?', { material: 'Case number 4471' });
  is(held.via === 'truth' && held.layer === 'master', 'authorities: a ledger hit comes back as the ledger answered it', JSON.stringify(held).slice(0, 160));
  is(held.verified === true && held.eitl?.verifier === 'justice', 'authorities: the hit keeps its verifier', JSON.stringify(held.eitl));
  is(held.answer === 'Case 4471.' && held.meta?.citations?.[0] === 'filing:9', 'authorities: the words and their citation arrive together');
  is(!calls.some((call) => call.kind === 'ara'), 'authorities: a hit never wakes ARA');

  // A miss hands the question and the extracted words to ARA, and the nomination is written
  // with provenance and qc_passed false — never as something already held true.
  calls.length = 0;
  const miss = { status: 'miss', layer: 'none', id: 'what-is-the-case-number', source: 'none', verified: false, provisional: false, meta: { reason: 'no_match' }, answer: null };
  const decided = await answerFor({
    TRUTH: fakeTruth((request) => request.url.endsWith('/resolve')
      ? reply(miss)
      : reply({ status: 'ok', layer: 'curated', id: 'what-is-the-case-number', source: 'admin_curated', verified: false, provisional: true, eitl: null, meta: {}, answer: 'move: diagnose' })),
    ARA: fakeAra(() => reply({ id: 'd-1', move: 'diagnose', domain: 'case', target: null, cost: 0, notes: 'read the filing' })),
    TRUTH_KEY: 'test-key',
  }, 'what is the case number?', { material: 'Case number 4471', evidence: { source: 'survey', name: 'filing.txt', planSha: 'abc123', inputHash: 'h1' } });
  is(decided.via === 'ara' && decided.decided?.move === 'diagnose', 'authorities: a miss is decided by ARA', JSON.stringify(decided.decided));
  is(decided.layer === 'curated' && decided.provisional === true && decided.verified === false, 'authorities: the layer is the one the ledger granted, not one invented here', JSON.stringify([decided.layer, decided.provisional, decided.verified]));
  const ask = calls.find((call) => call.kind === 'ara');
  is(ask.body.text.includes('what is the case number?') && ask.body.text.includes('Case number 4471'), 'authorities: she reads the question and the extracted words', String(ask?.body?.text).slice(0, 80));
  const write = calls.find((call) => call.kind === 'truth' && call.url.includes('/provisional/update'));
  is(write?.key === 'test-key', 'authorities: the nomination carries the ledger key');
  is(write?.body?.meta?.qc_passed === false, 'authorities: a nomination is not signed as checked', JSON.stringify(write?.body?.meta?.qc_passed));
  is(write?.body?.meta?.citations?.[0] === 'survey:filing.txt@abc123#h1', 'authorities: the entry cites the specimen it came from', String(write?.body?.meta?.citations?.[0]));

  // Without the key the survey is read-only: ARA still decides, nothing is written, and the
  // answer says it is held nowhere instead of borrowing the ledger's name.
  calls.length = 0;
  const readOnly = await answerFor({
    TRUTH: fakeTruth(() => reply(miss)),
    ARA: fakeAra(() => reply({ id: 'd-2', move: 'answer', domain: 'case', cost: 0 })),
  }, 'what is the case number?', { material: 'Case number 4471' });
  is(readOnly.via === 'ara' && readOnly.ledger.recorded === false && readOnly.ledger.reason === 'truth_key_unset', 'authorities: without the key nothing is written', JSON.stringify(readOnly.ledger));
  is(readOnly.layer === 'none' && !calls.some((call) => call.url.includes('/provisional/update')), 'authorities: an unwritten answer claims no layer');

  // Memoria: standing memory rides beside the specimen; candidates and inferences do not.
  calls.length = 0;
  const records = {
    'pref:a1': JSON.stringify({ id: 'a1', text: 'Case number format is four digits.', kind: 'stated', status: 'active', at: '2026-11-01T00:00:00Z' }),
    'pref:a2': JSON.stringify({ id: 'a2', text: 'A candidate note about case numbers.', kind: 'stated', status: 'candidate' }),
    'pref:a3': JSON.stringify({ id: 'a3', text: 'Case numbers start at 4000, inferred.', kind: 'inferred', status: 'active' }),
    'pref:a4': JSON.stringify({ id: 'a4', text: 'The accent colour is blue.', kind: 'stated', status: 'active' }),
  };
  const memoria = {
    list: async () => ({ keys: Object.keys(records).map((name) => ({ name })) }),
    get: async (key) => records[key] ?? null,
  };
  const withMemory = await answerFor({
    TRUTH: fakeTruth(() => reply(miss)),
    ARA: fakeAra(() => reply({ id: 'd-4', move: 'answer', domain: 'case', cost: 0 })),
    MEMORIA: memoria,
  }, 'what is the case number?', { material: 'Case number 4471' });
  is(withMemory.memoria?.used?.length === 1 && /four digits/.test(withMemory.memoria.used[0].text), 'memoria: only the standing, relevant memory is used', JSON.stringify(withMemory.memoria));
  is(withMemory.memoria?.listed === 4, 'memoria: every record is read before filtering', String(withMemory.memoria?.listed));
  const memoryAsk = calls.filter((call) => call.kind === 'ara').pop();
  is(/what is held in memory/.test(memoryAsk.body.text) && /four digits/.test(memoryAsk.body.text), 'memoria: standing memory is handed to ARA, labelled as memory');
  is(!/candidate note/.test(memoryAsk.body.text) && !/start at 4000/.test(memoryAsk.body.text), 'memoria: a candidate and an inference are never quoted');

  // A ledger that is still generating is pending, not unreachable — and pending nominates
  // nothing, because there is no verdict to act on yet.
  calls.length = 0;
  const pending = await answerFor({
    TRUTH: fakeTruth(() => { const timeout = new Error('timed out'); timeout.name = 'TimeoutError'; throw timeout; }),
    ARA: fakeAra(() => reply({ id: 'd-8', move: 'answer', domain: 'case', cost: 0 })),
  }, 'what is the case number?', { material: 'Case number 4471' });
  is(pending.truth?.status === 'pending' && pending.truth?.reason === 'truth_generating', 'authorities: a generating ledger is pending, not unreachable', JSON.stringify(pending.truth));
  is(pending.truth?.retry?.path === '/api/truth/resolve' && pending.truth?.retry?.input === 'what is the case number?', 'authorities: pending says where to read again', JSON.stringify(pending.truth?.retry));
  is(pending.ledger?.recorded === false, 'authorities: pending licenses no nomination');

  // One table per authority: the decision and the memory are separate rows.
  const sql = [];
  const ledger = { prepare: (statement) => ({ bind: (...args) => ({ run: async () => { sql.push({ statement, args }); return { success: true }; } }) }) };
  const both = await answerFor({
    TRUTH: fakeTruth(() => reply(miss)),
    ARA: fakeAra(() => reply({ id: 'd-9', move: 'answer', domain: 'case', cost: 0 })),
    LEDGER: ledger,
  }, 'what is the case number?', { material: 'Case number 4471', evidence: { source: 'survey', name: 'filing.txt', planSha: 'abc123', inputHash: 'h1' } });
  const decisionInsert = sql.find((call) => /INSERT INTO ara_decisions/.test(call.statement));
  const memoryInsert = sql.find((call) => /INSERT INTO pulse_memories/.test(call.statement));
  is(!!decisionInsert && decisionInsert.args.includes('what is the case number?'), 'd1: the decision lands in ara_decisions', JSON.stringify(decisionInsert && decisionInsert.args.slice(0, 3)));
  is(!!memoryInsert && memoryInsert.args.includes('filing.txt'), 'd1: the memory lands in pulse_memories with its specimen', JSON.stringify(memoryInsert && memoryInsert.args.slice(0, 8)));
  is(both.decision_row?.wrote === true && both.memoria?.d1?.wrote === true, 'd1: both rows report that they landed', JSON.stringify([both.decision_row, both.memoria?.d1]));

  // A repeat of the same question updates one row: the key is the question and specimen,
  // and ARA's own id rides in decision_id rather than being the key.
  const decisionRows = [];
  const countingLedger = { prepare: (statement) => ({ bind: (...args) => ({ run: async () => { decisionRows.push({ statement, args }); return { success: true, meta: { changes: 1 } }; } }) }) };
  const askTwice = () => answerFor({
    TRUTH: fakeTruth(() => reply(miss)),
    ARA: fakeAra(() => reply({ id: String(Math.floor(Math.random() * 100000)), move: 'answer', domain: 'case', cost: 0 })),
    LEDGER: countingLedger,
  }, 'what is the case number?', { material: 'Case number 4471', evidence: { source: 'survey', name: 'filing.txt', planSha: 'abc123' } });
  await askTwice();
  await askTwice();
  const keys = decisionRows.filter((call) => /INSERT INTO ara_decisions/.test(call.statement)).map((call) => call.args[0]);
  is(keys.length === 2 && keys[0] === keys[1], 'd1: one decision row per question, not per ask', JSON.stringify(keys));
  is(keys[0] === 'what is the case number?|filing.txt', 'd1: the decision key is the question and the specimen', String(keys[0]));

  // An unreachable ledger licenses no nomination: a timeout must never overwrite a curated
  // answer with a parser's guess.
  calls.length = 0;
  const unreachable = await answerFor({
    TRUTH: fakeTruth(() => { throw new Error('aborted'); }),
    ARA: fakeAra(() => reply({ id: 'd-3', move: 'answer', domain: 'case', cost: 0 })),
    TRUTH_KEY: 'test-key',
  }, 'what is the case number?', { material: 'Case number 4471' });
  is(unreachable.via === 'ara' && unreachable.ledger.recorded === false && unreachable.ledger.reason === 'truth_unreachable', 'authorities: a timed-out ledger writes nothing', JSON.stringify(unreachable.ledger));
  is(!calls.some((call) => call.url.includes('/provisional/update')), 'authorities: no nomination follows an unanswered lookup');

  // Nothing bound is said plainly, never answered from nowhere.
  const nowhere = await answerFor({}, 'what is the case number?', { material: '' });
  is(nowhere.via === 'none' && /truth_unbound/.test(nowhere.reason) && /ara_unbound/.test(nowhere.reason), 'authorities: unbound is reported, not answered', nowhere.reason);

  // The card is the surface's unit: CODS composes from q/a, TRNV carries question/answer and
  // keeps nothing else besides options, so the authority has to ride in options or a card that
  // travels comes back anonymous.
  const heldCard = cardOf(held);
  is(heldCard && heldCard.q === 'what is the case number?' && heldCard.a === held.answer, 'card: q/a carry the question and the answer', JSON.stringify([heldCard && heldCard.q, heldCard && heldCard.a]));
  is(heldCard.question === heldCard.q && heldCard.answer === heldCard.a, 'card: the TRNV spelling is the same card, not a second one');
  is(heldCard.authority.delta === 'held', 'card: a ledger hit is stamped held', heldCard.authority.delta);
  const stamped = cardOf({ via: 'truth', question: 'who signed it?', answer: 'Judge Alvarez.', layer: 'curated', verified: true, provisional: false, id: 't-9', evidence: { name: 'notice.txt', planSha: 'b07f107db63731be11' } });
  is(stamped.options.includes('layer curated') && stamped.options.includes('verified') && stamped.options.includes('specimen notice.txt@b07f107db63731be'), 'card: layer, verification and the specimen ride in options', JSON.stringify(stamped.options));
  is(stamped.options.length <= 6 && stamped.authority.specimen === 'notice.txt', 'card: the stamp is bounded and the specimen is named', String(stamped.options.length));
  const nominatedCard = cardOf({ via: 'ara', question: 'who signed it?', decided: { id: 926, move: 'question', domain: 'case', notes: 'result 314; unclear 164; answer 65' }, layer: 'none', ledger: { recorded: true, record: {} }, truth: { status: 'miss' }, evidence: { name: 'notice.txt' } });
  is(nominatedCard.a === 'move: question \u00b7 domain: case' && nominatedCard.authority.delta === 'nominated', 'card: a nomination says what was decided, not prose it cannot write', nominatedCard.a);
  is(nominatedCard.authority.decision && !('notes' in nominatedCard.authority.decision) && nominatedCard.authority.decision.move === 'question', 'card: the decision travels without her statistics dump', JSON.stringify(nominatedCard.authority.decision));
  const generatingCard = cardOf({ via: 'ara', question: 'who signed it?', decided: { move: 'question' }, layer: 'none', ledger: { recorded: false }, truth: { status: 'pending' } });
  is(generatingCard.authority.delta === 'generating', 'card: a pending ledger is stamped generating', generatingCard.authority.delta);
  is(cardOf({ via: 'none' }) === null && cardOf(null) === null, 'card: nothing bound makes no card');

  // A question the ledger is still writing has no answer anywhere, so it is handed to the
  // communicator; the pair comes back and goes into the ledger provisional, carrying the
  // specimen's stamp. Nothing here promotes: Justice promotes, and the operator decides.
  calls.length = 0;
  const blurts = () => { const t = new Error('timed out'); t.name = 'TimeoutError'; throw t; };
  const taught = await answerFor({
    TRUTH: fakeTruth((request) => request.url.includes('/resolve') ? blurts()
      : reply({ status: 'ok', layer: 'provisional', id: 'taught-1', verified: false, provisional: true, source: 'op_candidate', meta: {} })),
    ARA: fakeAra(() => reply({ id: 'd-7', move: 'question', domain: 'case', clarify: 'which order?', cost: 0 })),
    TRNV: fakeTrnv(() => reply({ ok: true, card: { question: 'who signs the order?', answer: 'Judge Alvarez signs the continued-date orders.', options: [], decisionId: 501 }, move: 'answer' })),
    TRUTH_KEY: 'test-key',
  }, 'who signs the order?', { material: 'Judge Alvarez signs continued-date orders.', evidence: { source: 'survey', name: 'notice.txt', planSha: 'b07f107d', inputHash: 'h1' } });
  const handed = calls.find((call) => call.kind === 'trnv');
  is(handed?.url.endsWith('/api/ask') && handed?.body?.text === 'who signs the order?', 'teach: a generating question is handed to the communicator', JSON.stringify(handed?.body));
  is(/which order\?/.test(String(handed?.body?.context)), 'teach: what she asked is handed over with it', String(handed?.body?.context));
  const taughtWrite = calls.find((call) => call.kind === 'truth' && call.url.includes('/provisional/update'));
  is(taughtWrite?.body?.answer === 'Judge Alvarez signs the continued-date orders.', 'teach: the taught words are the answer, not a decision line', String(taughtWrite?.body?.answer));
  is(taughtWrite?.body?.meta?.qc_passed === false && taughtWrite?.body?.meta?.citations?.[0] === 'survey:notice.txt@b07f107d#h1', 'teach: the write carries the specimen stamp and no verification', JSON.stringify(taughtWrite?.body?.meta?.citations));
  is(taughtWrite?.body?.meta?.taught_by === 'trnv' && taughtWrite?.body?.meta?.citations?.includes('trnv:501'), 'teach: the entry says who taught it and which card', JSON.stringify(taughtWrite?.body?.meta));
  is(taughtWrite?.body?.meta?.promotion === 'operator (justice)' && taughtWrite?.body?.meta?.promotes_via === 'JUSTICE (ARA)', 'teach: promotion waits on the operator, through JUSTICE', JSON.stringify([taughtWrite?.body?.meta?.promotion, taughtWrite?.body?.meta?.promotes_via]));
  is(!calls.some((call) => /promote|master/i.test(call.url)), 'teach: nothing is promoted from here');
  is(taught.via === 'trnv' && taught.provisional === true && taught.promotion?.by === 'operator (justice)' && taught.promotion?.via === 'JUSTICE (ARA)', 'teach: the answer says whose hand can still change it', JSON.stringify(taught.promotion));
  is(taught.card.authority.delta === 'nominated' && taught.card.a === 'Judge Alvarez signs the continued-date orders.' && taught.card.options.includes('justice (operator) promotes'), 'teach: the card carries the taught words and says whose hand promotes', JSON.stringify(taught.card));

  // An unbound communicator is reported, and her decision stands on its own.
  calls.length = 0;
  const noTrnv = await answerFor({
    TRUTH: fakeTruth(blurts),
    ARA: fakeAra(() => reply({ id: 'd-9', move: 'question', domain: 'case', cost: 0 })),
  }, 'who signs the order?', { material: 'x', evidence: { source: 'survey', name: 'notice.txt', planSha: 'p' } });
  is(noTrnv.teaching?.trnv?.reason === 'trnv_unbound' && noTrnv.via === 'ara', 'teach: an unbound communicator is reported, not invented around', JSON.stringify(noTrnv.teaching));

  // A move that is not a question is not an enquiry, so nothing goes out.
  calls.length = 0;
  await answerFor({
    TRUTH: fakeTruth(blurts),
    ARA: fakeAra(() => reply({ id: 'd-10', move: 'answer', domain: 'case', cost: 0 })),
    TRNV: fakeTrnv(() => reply({ ok: true, card: { answer: 'x' } })),
  }, 'who signs the order?', { material: 'x' });
  is(!calls.some((call) => call.kind === 'trnv'), 'teach: only a question is taught');

  // The communicator asks him back rather than answering, which is a turn in a conversation and
  // not an answer: the card he is shown is carried, and nothing is written into the ledger.
  calls.length = 0;
  const askedBack = await answerFor({
    TRUTH: fakeTruth(blurts),
    ARA: fakeAra(() => reply({ id: 'd-11', move: 'question', domain: 'case', cost: 0 })),
    TRNV: fakeTrnv(() => reply({ ok: true, card: { question: 'who signs it?', answer: 'What does he want done?', options: ['show what is recorded', 'say more'] }, move: 'answer' })),
    TRUTH_KEY: 'test-key',
  }, 'who signs the order?', { material: 'x', evidence: { source: 'survey', name: 'notice.txt', planSha: 'p' } });
  is(askedBack.teaching?.trnv?.reason === 'trnv_asked_back' && askedBack.teaching?.trnv?.prompt === 'What does he want done?', 'teach: a card that asks him back is not an answer', JSON.stringify(askedBack.teaching));
  is(!calls.some((call) => call.kind === 'truth' && call.url.includes('/provisional/update')) && askedBack.card.authority.delta === 'generating', 'teach: nothing is written from a question back, and the card keeps her decision', JSON.stringify(askedBack.card));
}

console.log(`\n${checks - failures}/${checks} checks passed`);
process.exit(failures ? 1 : 0);
