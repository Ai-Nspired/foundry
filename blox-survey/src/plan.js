// What survives the survey: selection, extraction and comparison, in one place.
//
// The report says where every unit is and what it is. This module answers the next
// question — which units should extraction read — and answers it as plain JSON with a
// digest, so a check made in the page, an API call and a diff all describe the same
// choice in the same words. No model is involved: a token is a kind, a group or a record
// number, and the decision is set arithmetic.

import { hash } from './hash.js';

const RECORD = /^#(\d+)(?:-(\d+))?$/;
const SPECIAL = new Set(['all', 'none']);

// Acceps "csv.row,-csv.header,#3-9", an array of the same, or {include, exclude}.
export function parseSelection(spec) {
  const include = [];
  const exclude = [];

  const add = (value) => {
    if (value == null) return;
    let token = String(value).trim();
    if (!token) return;

    let list = include;
    if (token[0] === '-' || token[0] === '!') {
      list = exclude;
      token = token.slice(1).trim();
    }
    if (!token) return;

    token = RECORD.test(token) ? token : token.toLowerCase();
    if (!list.includes(token)) list.push(token);
  };

  if (Array.isArray(spec)) for (const value of spec) add(value);
  else if (typeof spec === 'string') for (const value of spec.split(/[\s,]+/)) add(value);
  else if (spec && typeof spec === 'object') {
    for (const value of spec.include ?? []) add(value);
    for (const value of spec.exclude ?? []) add(value);
  }

  return { include, exclude };
}

function inRecordRange(token, index) {
  const match = RECORD.exec(token);
  if (!match) return false;
  const from = Number(match[1]);
  const to = match[2] ? Number(match[2]) : from;
  return index >= Math.min(from, to) && index <= Math.max(from, to);
}

function matches(tokens, record) {
  return tokens.some((token) =>
    token === 'all' ||
    token === record.kind ||
    (record.group != null && token === record.group) ||
    inRecordRange(token, record.index));
}

// kind → group, from the taxonomy, falling back to what the report recorded. The
// taxonomy is the authority; the report only knows the kinds it actually produced.
function kindGroups(report, taxonomy) {
  const map = new Map();
  for (const language of Object.values(taxonomy?.languages ?? {})) {
    for (const spec of language.kinds ?? []) {
      if (spec.kind && spec.group) map.set(spec.kind, spec.group);
    }
    // HTML files its element kinds under the tag domains rather than under `kinds`: the
    // tag says which domain it belongs to, and that domain is the group a plan selects
    // by. Reading only `kinds` left every HTML domain unresolvable.
    for (const [kind, spec] of Object.entries(language.tags ?? {})) {
      if (kind && spec && typeof spec === 'object' && spec.group) map.set(kind, spec.group);
    }
  }
  for (const record of report?.records ?? []) {
    if (record.kind && record.group) map.set(record.kind, record.group);
  }
  return map;
}

export function buildPlan(report, spec = null, { taxonomy = null, limit = 1000 } = {}) {
  const selection = parseSelection(spec);
  const records = (report?.records ?? []).slice(0, limit);
  const groups = kindGroups(report, taxonomy);
  // Containment, by index, so a selected unit carries the section it sits in.
  const places = new Map((report?.tree?.nodes ?? []).map((node) => [node.index, node]));

  const knownKinds = new Set(Object.keys(report?.kinds ?? {}));
  for (const record of records) if (record.kind) knownKinds.add(record.kind);
  const knownGroups = new Set([...groups.values(), ...records.map((r) => r.group).filter(Boolean)]);

  const unknown = [...selection.include, ...selection.exclude].filter((token) => {
    if (SPECIAL.has(token) || RECORD.test(token)) return false;
    return !knownKinds.has(token) && !knownGroups.has(token);
  });

  const kinds = new Map();
  const selectedUnits = [];
  let selectedBytes = 0;
  let excludedUnits = 0;
  let excludedBytes = 0;

  for (const record of records) {
    const kind = record.kind ?? null;
    const group = record.group ?? groups.get(kind) ?? null;
    const bytes = Math.max(0, (record.end ?? 0) - (record.start ?? 0));

    const included = (selection.include.length ? matches(selection.include, record) : true) &&
      !matches(selection.exclude, record);

    const key = kind ?? '(unclaimed)';
    const entry = kinds.get(key) ?? {
      kind,
      group,
      definition: group ? taxonomy?.groups?.[group] ?? null : null,
      count: 0,
      bytes: 0,
      selected: 0,
      selectedBytes: 0,
    };
    entry.count += 1;
    entry.bytes += bytes;

    if (included) {
      entry.selected += 1;
      entry.selectedBytes += bytes;
      selectedBytes += bytes;
      selectedUnits.push({
        index: record.index,
        start: record.start,
        end: record.end,
        kind,
        group,
        name: record.name ?? null,
        // Depth and parent are the tree pass-2 already built: a caller extracting a field
        // wants the row or section it is under, and an offset alone cannot say that.
        depth: places.get(record.index)?.depth ?? null,
        parent: places.get(record.index)?.parent ?? null,
        hash: record.hash ?? null,
      });
    } else {
      excludedUnits += 1;
      excludedBytes += bytes;
    }

    kinds.set(key, entry);
  }

  const total = report?.bytes ?? 0;
  const list = [...kinds.values()].sort((a, b) => b.count - a.count || String(a.kind).localeCompare(String(b.kind)));

  const plan = {
    schema: 'survey.plan/1',
    version: report?.version ?? null,
    taxonomyVersion: report?.taxonomyVersion ?? null,
    path: report?.path ?? null,
    language: report?.language ?? null,
    unit: report?.tree?.unit ?? records[0]?.unit ?? null,
    inputHash: report?.selftest?.inputHash ?? null,
    selection: { include: selection.include, exclude: selection.exclude, unknown },
    records: {
      considered: records.length,
      available: report?.ranges ?? records.length,
      truncated: Boolean(report?.recordsTruncated) || records.length < (report?.ranges ?? 0),
    },
    selected: {
      units: selectedUnits.length,
      bytes: selectedBytes,
      pctOfFile: total ? Number(((selectedBytes / total) * 100).toFixed(1)) : 0,
      kinds: [...new Set(selectedUnits.map((unit) => unit.kind).filter(Boolean))].sort(),
    },
    excluded: {
      units: excludedUnits,
      bytes: excludedBytes,
      kinds: list.filter((entry) => entry.selected === 0 && entry.kind).map((entry) => entry.kind),
    },
    kinds: list,
    // One row per selected unit, so the plan is actionable on its own: index into the
    // report, exact span, exact content hash, and the kind the taxonomy claimed.
    units: selectedUnits,
  };

  plan.sha = hash(JSON.stringify(plan));
  return plan;
}

// The text of each selected unit. `report.text` is attached non-enumerably by ingest, so
// it never travels in the JSON but is available wherever the bytes already are.
export function extractUnits(report, { spec = null, taxonomy = null, text = null, maxChars = 2_000_000, limit = 1000 } = {}) {
  // The plan always considers the whole report: capping the *output* must not change
  // which units were selected, or `?limit=1` would answer a different question.
  const plan = buildPlan(report, spec, { taxonomy });
  const source = typeof text === 'string' ? text : (typeof report?.text === 'string' ? report.text : null);
  const chosen = plan.units.slice(0, Math.max(0, limit));

  let budget = maxChars;
  let chars = 0;
  let truncated = false;

  // A unit says which page it came from, so a caller holding an OCR confidence per page
  // can tell whether the text it is about to use came off a page worth trusting.
  const pages = report?.pdf?.pages ?? [];
  const pageOf = (offset) => {
    for (const page of pages) if (offset >= page.start && offset <= page.end) return page.index;
    return null;
  };

  // The enclosing units, nearest first: a cell under its row under its table, a paragraph
  // under the heading that names it. Extraction reads a value in the section it is in, so
  // the chain travels with the unit instead of being rebuilt by every caller.
  const places = new Map((report?.tree?.nodes ?? []).map((node) => [node.index, node]));
  const named = new Map((report?.records ?? []).map((record) => [record.index, record]));
  const under = (unit) => {
    const chain = [];
    const seen = new Set([unit.index]);
    let node = places.get(unit.index);
    while (node && node.parent && !seen.has(node.parent)) {
      seen.add(node.parent);
      node = places.get(node.parent);
      if (!node) break;
      const record = named.get(node.index);
      chain.push({ index: node.index, kind: record?.kind ?? null, name: record?.name ?? null });
      if (chain.length >= 4) break;
    }
    return chain;
  };

  const units = [];
  for (const unit of chosen) {
    if (source == null) {
      units.push({ ...unit, page: pageOf(unit.start), context: under(unit), chars: null, text: null });
      continue;
    }
    // Once the budget is spent, stop: an entry with empty text reads like an empty unit,
    // which is a different claim from "the answer was cut off here".
    if (budget <= 0) {
      truncated = true;
      break;
    }
    let body = source.slice(unit.start, unit.end);
    if (body.length > budget) {
      body = body.slice(0, budget);
      truncated = true;
    }
    budget -= body.length;
    chars += body.length;
    units.push({ ...unit, page: pageOf(unit.start), context: under(unit), chars: body.length, text: body });
  }

  return {
    plan,
    textAvailable: source != null,
    units,
    returned: units.length,
    omitted: plan.units.length - units.length,
    chars,
    truncated,
    maxChars,
  };
}

// Trimming is for the wire, not the engine: the page and the CLI keep every record, and
// the API can say "counts only" without re-running the survey.
export function trimReport(report, { limit = null, units = true } = {}) {
  if (!report || typeof report !== 'object') return report;

  const cap = limit == null ? (units ? null : 0) : Math.max(0, Number(limit) || 0);
  if (cap == null) return report;

  const out = { ...report };
  const cut = (list) => (Array.isArray(list) ? list.slice(0, cap) : list);
  const omit = (target, key) => { if (target && Array.isArray(target[key])) delete target[key]; };

  // `units=0` removes the lists rather than emptying them: an absent key cannot be
  // mistaken for "this file has no units".
  if (cap === 0) {
    omit(out, 'records');
    omit(out, 'rangeList');
    omit(out, 'anonymous');
    if (out.csv) { out.csv = { ...out.csv }; omit(out.csv, 'records'); }
    if (out.docx) { out.docx = { ...out.docx }; omit(out.docx, 'records'); }
    if (out.tree) { out.tree = { ...out.tree }; omit(out.tree, 'nodes'); }
  } else {
    if (Array.isArray(out.records)) out.records = cut(out.records);
    if (Array.isArray(out.rangeList)) out.rangeList = cut(out.rangeList);
    if (Array.isArray(out.anonymous)) out.anonymous = cut(out.anonymous);
    if (out.csv && Array.isArray(out.csv.records)) out.csv = { ...out.csv, records: cut(out.csv.records) };
    if (out.docx && Array.isArray(out.docx.records)) out.docx = { ...out.docx, records: cut(out.docx.records) };
    if (out.tree && Array.isArray(out.tree.nodes)) out.tree = { ...out.tree, nodes: cut(out.tree.nodes) };
  }

  out.trimmed = cap === 0 ? 'units omitted' : `first ${cap} unit(s)`;
  if (report.recordsTruncated !== undefined) out.recordsTruncated = Boolean(report.recordsTruncated) || cap === 0;
  return out;
}

// A one-screen answer for `Accept: text/plain`, so a phone terminal can read a survey
// without a JSON viewer.
export function textSummary(payload) {
  const report = payload?.report ?? payload;
  const lines = [];
  const num = (n) => Number(n ?? 0).toLocaleString('en-US');

  lines.push(`survey ${report.version ?? ''} · ${report.path ?? '(unnamed)'}`);
  lines.push(`${report.language} · ${num(report.bytes)} B · ${num(report.ranges)} range(s) · coverage ${report.coverage?.pct ?? 0}%`);
  lines.push(`round-trip ${report.selftest?.pass ? 'PASS' : 'FAIL'} · h=${report.selftest?.inputHash ?? '-'} · drift ${num(report.selftest?.drift)}`);

  const kinds = Object.entries(report.kinds ?? {}).sort((a, b) => b[1] - a[1]);
  if (kinds.length) lines.push('kinds: ' + kinds.map(([kind, count]) => `${kind}×${count}`).join('  '));

  if (report.tree) {
    lines.push(`tree: ${report.tree.unit} unit · depth ${report.tree.maxDepth} · ${num(report.tree.edges)} edge(s) · ${report.tree.roots} root(s)`);
    for (const group of (report.tree.summary ?? []).slice(0, 10)) {
      lines.push(`  ${'  '.repeat(group.depth)}${group.kind ?? 'unclaimed'} ×${num(group.count)}${group.count > 1 ? ` (${group.from}–${group.to})` : ''}`);
    }
  }

  if (report.pdf) lines.push(`pdf: ${report.pdf.pageCount} page(s) · ${num(report.pdf.extractedChars)} chars extracted`);
  if (report.docx) lines.push(`docx: ${report.docx.kept} paragraph(s) · ${report.docx.headings} heading(s) · ${report.docx.tables} table(s)`);
  if (report.xlsx) lines.push(`xlsx: ${report.xlsx.sheetCount} sheet(s) · ${num(report.xlsx.rows)} row(s)`);
  if (report.pptx) lines.push(`pptx: ${report.pptx.slideCount} slide(s) · ${num(report.pptx.paragraphs)} paragraph(s)`);
  if (report.csv && !report.xlsx) lines.push(`csv: ${report.csv.rows} row(s) · ${report.csv.delimiterName} · ${report.csv.columns.length} column(s)`);

  if (payload?.status) {
    lines.push(`status: ${payload.status}${payload.ocrPages?.length ? ` · ocr pages ${payload.ocrPages.join(', ')}` : ''}`);
  }

  return lines.join('\n') + '\n';
}

// Two surveys, compared by unit content rather than by position: a paragraph that moved
// is not a paragraph that changed, and an inserted row must not shift every line after it.
export function diffReports(a, b, { limit = 200 } = {}) {
  const bucket = (report) => {
    const map = new Map();
    for (const record of report?.records ?? []) {
      const key = `${record.kind ?? '∅'}\u0000${record.hash ?? `${record.start}:${record.end}`}`;
      const list = map.get(key) ?? [];
      list.push(record);
      map.set(key, list);
    }
    return map;
  };

  const left = bucket(a);
  const right = bucket(b);

  const added = [];
  const removed = [];
  const moved = [];
  let unchanged = 0;

  for (const [key, records] of left) {
    const other = right.get(key) ?? [];
    const spare = [...other];
    for (const record of records) {
      const at = spare.findIndex((candidate) => candidate.index !== record.index || spare.length === 1);
      if (at === -1) {
        removed.push({ index: record.index, kind: record.kind, head: record.head, hash: record.hash });
        continue;
      }
      const match = spare.splice(at, 1)[0];
      if (match.index !== record.index) {
        moved.push({ kind: record.kind, from: record.index, to: match.index, hash: record.hash });
      } else {
        unchanged += 1;
      }
    }
  }

  for (const [key, records] of right) {
    const other = left.get(key) ?? [];
    if (records.length > other.length) {
      for (const record of records.slice(other.length)) {
        added.push({ index: record.index, kind: record.kind, head: record.head, hash: record.hash });
      }
    }
  }

  const byIndex = (x, y) => x.index - y.index;
  const kindsDelta = {};
  for (const kind of new Set([...Object.keys(a?.kinds ?? {}), ...Object.keys(b?.kinds ?? {})])) {
    const was = a?.kinds?.[kind] ?? 0;
    const now = b?.kinds?.[kind] ?? 0;
    if (was !== now) kindsDelta[kind] = { a: was, b: now, delta: now - was };
  }

  return {
    schema: 'survey.diff/1',
    a: { path: a?.path ?? null, language: a?.language ?? null, hash: a?.selftest?.inputHash ?? null, ranges: a?.ranges ?? 0 },
    b: { path: b?.path ?? null, language: b?.language ?? null, hash: b?.selftest?.inputHash ?? null, ranges: b?.ranges ?? 0 },
    same: (a?.selftest?.inputHash ?? null) === (b?.selftest?.inputHash ?? null) && a?.ranges === b?.ranges,
    summary: { added: added.length, removed: removed.length, moved: moved.length, unchanged },
    coverage: { a: a?.coverage?.pct ?? null, b: b?.coverage?.pct ?? null },
    kinds: kindsDelta,
    added: added.sort(byIndex).slice(0, limit),
    removed: removed.sort(byIndex).slice(0, limit),
    moved: moved.slice(0, limit),
    truncated: added.length > limit || removed.length > limit || moved.length > limit,
  };
}
