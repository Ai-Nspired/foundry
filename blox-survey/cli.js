#!/usr/bin/env node
// survey — compute-only pre-determination: parse, walk, classify, measure.
//   node cli.js <file...>          human report
//   node cli.js --json <file...>   machine report
//   node cli.js --reconstruct <file...>  prove the file can be rebuilt byte for byte

import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { VERSION } from './src/survey.js';
import { surveyAny } from './src/ingest.js';
import { scanPages } from './src/ocr-gate.js';
import { reconstruct } from './src/reconstruct.js';

const taxonomy = JSON.parse(readFileSync(new URL('./src/taxonomy.json', import.meta.url), 'utf8'));
const grammar = JSON.parse(readFileSync(new URL('./src/grammar.json', import.meta.url), 'utf8'));

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const plain = args.includes('--plain');
const checkRebuild = args.includes('--reconstruct');
const files = args.filter((a) => !a.startsWith('--'));

if (!files.length) {
  console.error('usage: node cli.js [--json] <file...>');
  process.exit(2);
}

// The programmatic entry point. Same engine the page uses, so an agent and a person
// get the same report from the same bytes.
const reports = [];
for (const file of files) {
  const bytes = readFileSync(file);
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

if (asJson) {
  process.stdout.write(JSON.stringify({ version: VERSION, reports }, null, 2) + '\n');
  process.exit(gate(reports));
}

const bar = (pct) => {
  const filled = Math.round((pct / 100) * 24);
  return '[' + '#'.repeat(filled) + '-'.repeat(24 - filled) + ']';
};

const num = (n) => n.toLocaleString('en-US');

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

console.log('');
exitAfterGate(reports);

// The gate is narrow on purpose: it fails only when the extractor's own ranges stop
// round-tripping. Findings in the surveyed files (a truncated tag, a script that will
// not parse) are reported but do not block a static deploy.
function gate(reports) {
  return reports.every((r) => r.selftest?.pass) ? 0 : 1;
}

function exitAfterGate(reports) {
  const broken = reports.filter((r) => !r.selftest?.pass);
  const notExact = reports.filter((r) => r.rebuild?.supported && !r.rebuild.exact);

  if (broken.length) {
    console.error(`gate FAILED: ${broken.map((r) => r.path).join(', ')} did not round-trip`);
  } else {
    console.error(`gate PASS: ${reports.length} file(s) round-tripped`);
  }

  if (notExact.length) {
    console.error(`rebuild FAILED: ${notExact.map((r) => r.path).join(', ')} did not come back byte for byte`);
  }

  process.exit(broken.length || notExact.length ? 1 : 0);
}
