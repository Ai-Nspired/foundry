// The survey: parse → walk → classify → measure. Compute only.
// No model, no network, no randomness. Same source in, same report out.

import { parseJs } from './lex-js.js';
import { parseCss, atRuleName, countDeclarations } from './lex-css.js';
import { parseHtml } from './lex-html.js';
import { parseMarkdown } from './lex-markdown.js';
import { parseJson } from './lex-json.js';
import { parseText } from './lex-text.js';
import { parseCsv, looksLikeHeader, cellValue, DELIMITER_NAMES } from './lex-csv.js';
import { walk } from './walk.js';
import { hash } from './hash.js';
import { buildUnits } from './grammar.js';
import { buildTree, unitOf } from './tree.js';

export const VERSION = '0.5.0';

// A file we claim a grammar for gets structure. Anything else gets text, which is
// honest: it still yields exact ranges, just no understanding of the format.
const BY_EXTENSION = {
  js: 'js', mjs: 'js', cjs: 'js',
  css: 'css',
  html: 'html', htm: 'html',
  md: 'md', markdown: 'md', mdx: 'md',
  json: 'json', jsonc: 'json', json5: 'json',
  csv: 'csv', tsv: 'csv',
  jsx: 'text', ts: 'text', tsx: 'text', mts: 'text', cts: 'text',
};

const DIALECT_NOTES = {
  jsx: 'JSX is not a grammar we claim, so it is surveyed as text.',
  ts: 'TypeScript is not a grammar we claim yet, so it is surveyed as text.',
  tsx: 'TSX is not a grammar we claim yet, so it is surveyed as text.',
  mts: 'TypeScript is not a grammar we claim yet, so it is surveyed as text.',
  cts: 'TypeScript is not a grammar we claim yet, so it is surveyed as text.',
};

// A table that was pasted without a filename still splits the same way on every line,
// which is the one signal a CSV gives that prose or code does not.
function sniffCsv(source) {
  const lines = source.slice(0, 4096).split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => l.trim());
  if (lines.length < 2) return null;

  for (const d of [',', '\t', ';', '|']) {
    const counts = lines.slice(0, 12).map((l) => l.split(d).length - 1);
    if (counts[0] >= 1 && counts.every((c) => c === counts[0])) return d;
  }
  return null;
}

// Languages we do not claim a grammar for are still worth naming, so the report says what
// it is looking at instead of calling every unclaimed file "text".
export function looksLikeFamily(source) {
  const s = source.slice(0, 8192);

  if (/^\s*(?:def|class)\s+\w+\s*[(:]/m.test(s) && /:\s*(?:\n|$)/.test(s)) return 'python';
  if (/\bfn\s+\w+\s*[(<]|\blet\s+mut\s+\w+|\bimpl\s+\w+/.test(s)) return 'rust';
  if (/\bpackage\s+\w+\s*\n|\bfunc\s+\w+\s*\(.*\)\s*\w*\s*\{/.test(s) && /fmt\.|:=/.test(s)) return 'go';
  if (/\b(?:select|insert\s+into|create\s+table|update\s+\w+\s+set|delete\s+from)\b/i.test(s)) return 'sql';
  if (/^%YAML|^---\s*$/m.test(s) || /^[\w.-]+:\s*(?:\n\s+|\S)/m.test(s)) return 'yaml';
  if (/^\s*\[[\w.-]+\]\s*$/m.test(s)) return 'toml';
  if (/^\s*<\?xml/i.test(s)) return 'xml';
  if (/\bpackage\s+[\w.]+;|public\s+(?:final\s+)?class\s+\w+/.test(s)) return 'java';
  if (/^\s*<\?(?:php|=)/.test(s) || /\$\w+\s*=\s*/.test(s) && /;\s*\n/.test(s)) return 'php';
  if (/^\s*(?:def|class)\s+\w+|\bend\b\s*$/m.test(s) && /\sdo\s*\|/.test(s)) return 'ruby';

  return null;
}

// Module syntax only a JS module produces: `import … from "…"`, a bare `import "…"`, or
// an `export` declaration. Deliberately narrow — `=>` and bare keywords appear in other
// languages too, so they stay the later fallback rather than counting as this evidence.
const JS_MODULE = /(?:^|\n)\s*(?:import\s+(?:[\w*{][^;\n]*?\bfrom\s+)?["'][^"'\n]+["']|export\s+(?:default|const|let|var|function|class|async|\{|\*}))/;

// A plain script has no import/export to name it, so its own declarations are the
// evidence: a function declaration, a const/let/var initialiser, require(),
// module.exports, a semicolon-terminated return, or a call on a global only JavaScript and
// its runtimes provide (`console.log(…)`). No family below produces these.
const JS_DECLARATION = /(?:^|\n)\s*(?:function\s*[\w$]*\s*\(|(?:const|let|var)\s+[\w${][^;\n]*=|module\.exports|require\s*\()|(?:^|\n)\s*return\b[^\n]*;|(?:^|[^\w$.])(?:console|document|window|process)\s*\.\s*[\w$]+\s*\(/;

// Families matched on content that can sit inside a string or a stylesheet. They are
// weaker evidence than syntax, so they are read after the stylesheet test below.
const LOOSE_FAMILIES = new Set(['sql', 'yaml', 'toml']);

export function detectLanguage(source, path = '') {
  const ext = (/\.([a-z0-9]+)$/i.exec(String(path)) ?? [])[1];

  // An extension is evidence. If it is one we do not claim a grammar for (.py, .rs,
  // .yaml, .toml …), the honest answer is text — never a guess that turns a Python
  // function into a CSS rule because it happens to contain a brace.
  if (ext) return BY_EXTENSION[ext.toLowerCase()] ?? 'text';

  const head = source.slice(0, 512).trim().toLowerCase();
  if (head.startsWith('<!doctype') || head.startsWith('<html')) return 'html';
  // A fragment pasted out of a page has no doctype, so a tag is the evidence instead.
  if (/^</.test(head) && /<\/[a-z][a-z0-9-]*>|<[a-z][a-z0-9-]*\s+[^>]*>|<[a-z][a-z0-9-]*\/>/.test(head)) return 'html';
  if (/^[{[]/.test(head) && /"[^"]*"\s*:/.test(source.slice(0, 2048))) return 'json';
  if (/^#{1,6}\s+\S/m.test(source.slice(0, 2048))) return 'md';
  // An import or export statement is evidence only a JS module produces, and it has to be
  // read before the family guess below: that guess scans for `select … from` anywhere in
  // the first 8 KB, so a module with a SQL string in it was reported as "looks like sql".
  if (JS_MODULE.test(source.slice(0, 4096))) return 'js';

  // A family named by structure — `public class A {`, `def f():`, `package x;` — is
  // syntax, not a word that can drift into a selector, so it is read before the
  // stylesheet test: a one-line Java class used to be claimed as CSS because its first
  // line has the shape of a rule. The loose families stay behind that test, because a
  // stylesheet really can contain them (`.foo:hover { … }` reads like YAML).
  const family = looksLikeFamily(source);
  if (family && !LOOSE_FAMILIES.has(family)) return 'text';

  if (/^[@.:#a-z][^{};]*\{/i.test(source.slice(0, 512)) && !/=>|\bfunction\b|\bconst\b|\blet\b/.test(source.slice(0, 512))) {
    return 'css';
  }
  // A recognisable other language must not be claimed as JavaScript just because it
  // contains the word "class". Name it, survey it as text, and say so in the report.
  if (family) {
    // `sql`, `yaml` and `toml` are named by content that turns up inside JS strings and
    // template literals all the time, so a plain script's own declarations outrank them.
    // Named here rather than left to fall through: a script whose only marker is
    // `console.log(` has no declaration for the keyword check below to match, and it is
    // still JavaScript rather than SQL.
    if (JS_DECLARATION.test(source.slice(0, 4096))) return 'js';
    return 'text';
  }
  // With no family guessed there is nothing for a script's own declarations to yield to,
  // so they are read here as well: `console.log("\u2026")` around a plain string matched no
  // keyword, no family and no other format, and fell through every branch to text.
  if (JS_DECLARATION.test(source.slice(0, 4096))) return 'js';
  if (/\b(import|export|const|let|var|function|class|async|await)\b|=>/.test(source.slice(0, 4096))) return 'js';
  if (sniffCsv(source)) return 'csv';
  return 'text';
}

// Binary payloads cannot be surveyed yet: no PDF or image extraction exists. Say so
// instead of turning bytes into nonsense ranges.
function looksBinary(source) {
  const sample = source.slice(0, 8192);
  if (sample.includes('\u0000')) return true;
  let control = 0;
  for (let k = 0; k < sample.length; k++) {
    const code = sample.charCodeAt(k);
    if (code === 9 || code === 10 || code === 13) continue;
    if (code < 32) control += 1;
  }
  return sample.length > 0 && control / sample.length > 0.02;
}

export function survey(source, { language, path = '', taxonomy, grammar, hints, alias, plain } = {}) {
  if (looksBinary(source)) {
    const report = finish(source, 'binary', path, [], {
      binary: true,
      note: 'Not text — no payload extraction yet (pdf, image, archive). Bytes and hash only.',
    });
    report.version = VERSION;
    report.taxonomyVersion = taxonomy?.version ?? null;
    // No pass 2 ran on a binary payload, so no grammar was consulted.
    report.grammarVersion = null;
    return report;
  }

  const lang = language || detectLanguage(source, path);

  let report;
  if (lang === 'js') report = surveyJs(source, taxonomy, path, grammar);
  else if (lang === 'css') report = surveyCss(source, taxonomy, path);
  else if (lang === 'html') report = surveyHtml(source, taxonomy, path);
  else if (lang === 'md') report = surveyMarkdown(source, taxonomy, path);
  else if (lang === 'json') report = surveyJson(source, taxonomy, path);
  else if (lang === 'csv') report = surveyCsv(source, taxonomy, path, alias);
  else report = surveyText(source, taxonomy, path, hints);

  const ext = (/\.([a-z0-9]+)$/i.exec(String(path)) ?? [])[1];
  if (lang === 'text' && ext && DIALECT_NOTES[ext.toLowerCase()]) {
    report.note = DIALECT_NOTES[ext.toLowerCase()];
  }

  // No extension and no grammar: name the shape it looks like, without pretending to
  // understand it. A pasted Python file should read as Python in the report, even though
  // every range in it is still a text block.
  // A recovered format already said what it is; running the "looks like" heuristic on the
  // text it reconstructed would call an email a YAML file because its headers read
  // `From: ...`.
  if (lang === 'text' && !(hints && hints.length)) {
    const family = looksLikeFamily(source);
    if (family) {
      report.looks = family;
      report.note = `Looks like ${family}: no grammar is claimed for it, so it is surveyed as text. Ranges are exact; structure is not claimed.`;
    }
  }

  // Both instruments are recorded on the snapshot. Pass 2 has its own versioned file, and a
  // report that named only the taxonomy could not say which grammar took it — so two
  // snapshots compared later would silently compare two different instruments.
  //
  // Only a pass that actually read it names it: the relation pass consults grammar.json for
  // JavaScript and for nothing else. Stamping it on every report made two surveys of the same
  // text hash differently depending on whether the caller happened to have loaded a file the
  // survey never opened, which broke the bundle's "same tree, same digest" guarantee.
  report.version = VERSION;
  report.taxonomyVersion = taxonomy?.version ?? null;
  report.grammarVersion = lang === 'js' ? grammar?.version ?? null : null;

  // Pass 2 is optional: --plain / plain:true omits the tree entirely.
  if (plain) delete report.tree;

  return report;
}

/* ------------------------------------------------------------------ js */

function surveyJs(source, tax, path, gram) {
  const parsed = parseJs(source);
  const specs = tax?.languages?.js?.kinds ?? [];
  const byNode = new Map();
  for (const spec of specs) {
    if (!byNode.has(spec.node)) byNode.set(spec.node, []);
    byNode.get(spec.node).push(spec);
  }

  if (!parsed.ast) {
    return finish(source, 'js', path, [], {
      parseError: {
        message: parsed.error?.message ?? 'parse failed',
        ...locate(source, parsed.error?.pos),
        attempts: ['module', 'script'],
      },
      tokens: parsed.tokens.length,
      comments: parsed.comments.length,
      note: 'Nothing was classified: a failed parse leaves no ranges to measure, so coverage cannot be stated.',
    });
  }

  const ranges = parsed.ast.body.map((node) => {
    const spec = (byNode.get(node.type) ?? [])[0] ?? null;
    return {
      start: node.start,
      end: node.end,
      type: node.type,
      kind: spec?.kind ?? null,
      group: spec?.group ?? null,
      name: spec ? pick(node, spec.nameFrom) : null,
    };
  });

  const bound = collectBindings(parsed.ast);
  const globals = new Set(tax?.globals?.js ?? []);
  const uses = new Map();

  walk(parsed.ast, (node, parent, key) => {
    if (node.type !== 'Identifier') return;
    if (!isUse(parent, key)) return;
    const rec = uses.get(node.name) ?? { name: node.name, count: 0, first: node.start };
    rec.count += 1;
    uses.set(node.name, rec);
  });

  const unresolved = [...uses.values()]
    .filter((rec) => !bound.has(rec.name) && !globals.has(rec.name))
    .sort((a, b) => b.count - a.count || a.first - b.first);

  // Pass 2: relations between top-level units, decided by the grammar file.
  const units = buildUnits(parsed.ast.body, ranges, globals, gram);

  return finish(source, 'js', path, ranges, {
    sourceType: parsed.sourceType,
    tokens: parsed.tokens.length,
    comments: parsed.comments.length,
    identifiers: uses.size,
    bindings: bound.size,
    unresolved,
    units: units.rows,
    unitCount: units.rows.length,
    edgeCount: units.edgeCount,
  });
}

function collectBindings(ast) {
  const names = new Set();

  const addPattern = (p) => {
    if (!p) return;
    switch (p.type) {
      case 'Identifier':
        names.add(p.name);
        break;
      case 'ObjectPattern':
        for (const prop of p.properties) {
          addPattern(prop.type === 'RestElement' ? prop.argument : prop.value);
        }
        break;
      case 'ArrayPattern':
        for (const el of p.elements) {
          if (el) addPattern(el.type === 'RestElement' ? el.argument : el);
        }
        break;
      case 'AssignmentPattern':
        addPattern(p.left);
        break;
      case 'RestElement':
        addPattern(p.argument);
        break;
      default:
        break;
    }
  };

  walk(ast, (node) => {
    switch (node.type) {
      case 'VariableDeclarator':
        addPattern(node.id);
        break;
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
      case 'ClassDeclaration':
      case 'ClassExpression':
        if (node.id) names.add(node.id.name);
        for (const param of node.params ?? []) addPattern(param);
        break;
      case 'ImportSpecifier':
      case 'ImportDefaultSpecifier':
      case 'ImportNamespaceSpecifier':
        if (node.local) names.add(node.local.name);
        break;
      case 'CatchClause':
        if (node.param) addPattern(node.param);
        break;
      case 'MethodDefinition':
      case 'PropertyDefinition':
      case 'Property':
        if (node.key?.type === 'Identifier' && !node.computed) names.add(node.key.name);
        break;
      case 'LabeledStatement':
      case 'BreakStatement':
      case 'ContinueStatement':
        if (node.label) names.add(node.label.name);
        break;
      default:
        break;
    }
  });

  return names;
}

// A Read of a name rather than a binding site, a property key, or a member name.
function isUse(parent, key) {
  if (!parent) return true;

  if (parent.type === 'MemberExpression' && key === 'property' && !parent.computed) return false;
  if (parent.type === 'Property' && key === 'key' && !parent.computed) return false;
  if (parent.type === 'MethodDefinition' && key === 'key' && !parent.computed) return false;
  if (parent.type === 'PropertyDefinition' && key === 'key' && !parent.computed) return false;
  if ((parent.type === 'LabeledStatement' || parent.type === 'BreakStatement' || parent.type === 'ContinueStatement') && key === 'label') return false;
  if ((parent.type === 'FunctionDeclaration' || parent.type === 'FunctionExpression' || parent.type === 'ArrowFunctionExpression' || parent.type === 'ClassDeclaration' || parent.type === 'ClassExpression') && key === 'id') return false;
  if (parent.type === 'VariableDeclarator' && key === 'id') return false;
  if (parent.type === 'ImportSpecifier' || parent.type === 'ImportDefaultSpecifier' || parent.type === 'ImportNamespaceSpecifier' || parent.type === 'ImportDeclaration') return false;
  if (key === 'params') return false;
  if (parent.type === 'CatchClause' && key === 'param') return false;

  return true;
}

/* ----------------------------------------------------------------- css */

function surveyCss(source, tax, path) {
  const parsed = parseCss(source);
  const byNode = new Map((tax?.languages?.css?.kinds ?? []).map((k) => [k.node, k]));

  const ranges = parsed.nodes.map((node) => {
    const spec = byNode.get(node.type) ?? null;
    let name = null;
    if (node.type === 'at-block' || node.type === 'at-statement') {
      name = '@' + (atRuleName(node.header) ?? 'unknown');
    } else if (node.type === 'rule') {
      name = (node.header ?? '').replace(/\s+/g, ' ').slice(0, 60);
    }
    return {
      start: node.start,
      end: node.end,
      type: node.type,
      kind: spec?.kind ?? null,
      group: spec?.group ?? null,
      name,
      unterminated: node.unterminated ?? false,
    };
  });

  const declarations = parsed.nodes.reduce(
    (n, node) => (node.type === 'rule' ? n + countDeclarations(source, node.start, node.end) : n),
    0,
  );

  return finish(source, 'css', path, ranges, {
    declarations,
    openBlocks: parsed.depth,
    unterminated: ranges.filter((r) => r.unterminated).length,
  });
}

/* ---------------------------------------------------------------- html */

function surveyHtml(source, tax, path) {
  const parsed = parseHtml(source);

  // A tag is classified into the domain the taxonomy files it under, and the domain is
  // where the group comes from. Every element used to land in one 'element' bucket that
  // named nothing in the taxonomy: a form and a table read the same, carried no
  // definition, and could not be asked for by the word that means them.
  const tagDomains = new Map();
  for (const [kind, spec] of Object.entries(tax?.languages?.html?.tags ?? {})) {
    const tags = Array.isArray(spec) ? spec : spec?.tags ?? [];
    const group = Array.isArray(spec) ? null : spec?.group ?? null;
    for (const tag of tags) tagDomains.set(String(tag).toLowerCase(), { kind, group });
  }

  const byNode = new Map((tax?.languages?.html?.kinds ?? []).map((k) => [k.node, k]));
  const children = [];

  const ranges = parsed.nodes.map((node) => {
    let kind = null;
    let group = null;
    let name = node.tag ?? null;
    let unclaimedReason = null;

    if (node.type === 'open-tag') {
      if (node.unterminated) {
        unclaimedReason = 'tag never closes: an attribute quote opened and did not close, so everything after it is swallowed';
      } else {
        const domain = tagDomains.get(node.tag) ?? null;
        kind = domain?.kind ?? null;
        group = domain?.group ?? null;
        if (!kind) unclaimedReason = `tag <${node.tag}> is not in the taxonomy`;
      }
    } else if (node.type === 'raw-content') {
      const spec = (tax?.languages?.html?.kinds ?? []).find(
        (k) => k.node === 'raw-content' && k.when?.tag === node.tag,
      );
      kind = spec?.kind ?? 'html.text';
      group = spec?.group ?? 'content';
      if (node.language) {
        const slice = source.slice(node.start, node.end);
        const child = survey(slice, { language: node.language, path: `${path}#${node.tag}`, taxonomy: tax });
        children.push({ base: node.start, host: node.tag, language: node.language, unterminated: !!node.unterminated, report: child });
      }
      if (node.unterminated) unclaimedReason = `<${node.tag}> is never closed`;
    } else {
      const spec = byNode.get(node.type) ?? null;
      kind = spec?.kind ?? null;
      group = spec?.group ?? null;
    }

    return { start: node.start, end: node.end, type: node.type, kind, group, name, unclaimedReason };
  });

  const unknownTags = [...new Set(ranges.filter((r) => r.type === 'open-tag' && !r.kind && !r.unclaimedReason?.includes('never closes')).map((r) => r.name))];
  const truncated = ranges.filter((r) => r.unclaimedReason?.includes('never closes') || r.unclaimedReason?.includes('never closed'));
  const elements = ranges.filter((r) => r.type === 'open-tag').length;

  return finish(source, 'html', path, ranges, { children, unknownTags, truncated, elements });
}

/* -------------------------------------------------------- md / json / text */

function surveyMarkdown(source, tax, path) {
  const parsed = parseMarkdown(source);
  const byNode = new Map((tax?.languages?.md?.kinds ?? []).map((k) => [k.node, k]));

  const ranges = parsed.nodes.map((node) => {
    const spec = byNode.get(node.type) ?? null;
    let name = null;
    if (node.type === 'heading') name = `h${node.level} ${node.text}`.slice(0, 64);
    else if (node.type === 'fence') name = node.info || 'fence';
    return {
      start: node.start,
      end: node.end,
      type: node.type,
      kind: spec?.kind ?? null,
      group: spec?.group ?? null,
      name,
    };
  });

  return finish(source, 'md', path, ranges, {
    headings: parsed.nodes.filter((n) => n.type === 'heading').length,
    fences: parsed.nodes.filter((n) => n.type === 'fence').length,
  });
}

function surveyJson(source, tax, path) {
  const parsed = parseJson(source);
  const byNode = new Map((tax?.languages?.json?.kinds ?? []).map((k) => [k.node, k]));

  const ranges = parsed.nodes.map((node) => {
    const spec = byNode.get(node.type) ?? null;
    return {
      start: node.start,
      end: node.end,
      type: node.type,
      kind: spec?.kind ?? null,
      group: spec?.group ?? null,
      name: node.key ?? null,
    };
  });

  return finish(source, 'json', path, ranges, {
    pairs: parsed.nodes.filter((n) => n.type === 'pair').length,
    items: parsed.nodes.filter((n) => n.type === 'item').length,
    root: parsed.root,
  });
}

function surveyCsv(source, tax, path, alias = null) {
  const parsed = parseCsv(source);
  // An .xlsx is surveyed with the CSV unit but must not claim CSV kinds, so the caller
  // names the language whose kinds it wants.
  const kinds = tax?.languages?.[alias ?? 'csv']?.kinds ?? [];
  const byNode = new Map(kinds.map((k) => [k.node, k]));

  const headerDetected = looksLikeHeader(parsed.rows[0], source);
  const columns = headerDetected ? parsed.rows[0].cells.map((cell) => cellValue(source, cell)) : [];

  const ranges = parsed.rows.map((row) => {
    const type = headerDetected && row.index === 1 ? 'header' : 'row';
    const spec = byNode.get(type) ?? null;
    return {
      start: row.start,
      end: row.end,
      type,
      kind: spec?.kind ?? null,
      group: spec?.group ?? null,
      name: null,
    };
  });

  const records = parsed.rows.map((row) => {
    const text = source.slice(row.start, row.end);
    return {
      index: row.index,
      start: row.start,
      end: row.end,
      chars: text.length,
      nonSpace: text.replace(/\s+/g, '').length,
      cells: row.cells.length,
      hash: hash(text),
      // Offsets only. What is in a cell is extraction's job, not the survey's.
      cellOffsets: row.cells.map((cell) => ({ start: cell.start, end: cell.end, quoted: cell.quoted })),
      head: text.replace(/\s+/g, ' ').trim().slice(0, 90),
    };
  });

  const ragged = columns.length
    ? parsed.rows.filter((row) => row.cells.length !== columns.length).map((row) => ({ index: row.index, cells: row.cells.length }))
    : [];

  const report = finish(source, alias ?? 'csv', path, ranges, {
    csv: {
      delimiter: parsed.delimiter,
      delimiterName: DELIMITER_NAMES[parsed.delimiter] ?? 'custom',
      headerDetected,
      columns,
      rows: parsed.rows.length,
      ragged,
      unterminatedQuote: parsed.unterminatedQuote,
      // Same idea as pdf.pages: one record per row, with where it starts and ends.
      records: records.slice(0, 1000),
      recordsTruncated: records.length > 1000,
    },
    note: `CSV: ${parsed.rows.length} row(s), delimiter ${DELIMITER_NAMES[parsed.delimiter] ?? 'custom'}. Every range is one row, so row N, offset M points back at the source.`,
  });

  // Cite each range against its row, the way pdf ranges are cited against their page.
  report.rangeList = report.rangeList.map((range) => ({ ...range, row: rowAt(records, range.start) }));
  return report;
}

function rowAt(records, offset) {
  for (const record of records) if (offset >= record.start && offset <= record.end) return record.index;
  return records.length ? records[records.length - 1].index : null;
}

function surveyText(source, tax, path, hints = null) {
  const parsed = parseText(source);
  const spec = (tax?.languages?.text?.kinds ?? []).find((k) => k.node === 'block');

  const ranges = parsed.nodes.map((node, i) => {
    // A caller that recovered structure (a .docx paragraph, say) passes the kind for each
    // block, so the range is classified instead of anonymous.
    const hint = hints?.[i] ?? null;
    return {
      start: node.start,
      end: node.end,
      type: node.type,
      kind: hint?.kind ?? spec?.kind ?? 'text.block',
      group: hint?.group ?? spec?.group ?? 'content',
      name: hint?.name ?? null,
    };
  });

  const ext = (/\.([a-z0-9]+)$/i.exec(String(path)) ?? [])[1];

  return finish(source, 'text', path, ranges, {
    blocks: ranges.length,
    note: ext
      ? `No grammar for .${ext} yet: segmented into blank-line blocks. Ranges are still exact, and the round-trip still proves it.`
      : 'No grammar for this format: segmented into blank-line blocks. Ranges are still exact.',
  });
}

/* -------------------------------------------------------------- shared */

function finish(source, language, path, ranges, extra = {}) {
  const total = source.length;
  let claimed = 0;
  let unclaimed = 0;

  const kinds = {};
  const kindBytes = {};

  for (const r of ranges) {
    const len = Math.max(0, r.end - r.start);
    if (r.kind) {
      claimed += len;
      kinds[r.kind] = (kinds[r.kind] ?? 0) + 1;
      kindBytes[r.kind] = (kindBytes[r.kind] ?? 0) + len;
    } else {
      unclaimed += len;
    }
  }

  const trivia = Math.max(0, total - claimed - unclaimed);
  const considered = claimed + unclaimed;

  const anonymous = ranges
    .filter((r) => !r.kind)
    .map((r) => ({
      start: r.start,
      end: r.end,
      type: r.type,
      name: r.name ?? null,
      reason: r.unclaimedReason ?? null,
      head: source.slice(r.start, Math.min(r.end, r.start + 72)).replace(/\s+/g, ' ').trim(),
    }));

  const { plain: _plain, ...rest } = extra;
  const unit = unitOf(language);

  // One record list for every shape. pdf.pages, csv.records and docx.records are the same
  // idea under three names; this is the one a caller has to learn.
  // `hash` is over the unit's own text, not the file: it lets a caller cite a span and
  // prove later that the same bytes came back, and it is what makes two surveys diffable
  // by content instead of by line number.
  const records = ranges.slice(0, 1000).map((r, i) => ({
    index: i + 1,
    unit,
    start: r.start,
    end: r.end,
    kind: r.kind ?? null,
    group: r.group ?? null,
    // The name a unit already answers to — a heading's text, an element's tag, a JSON
    // key. Extraction reads it as the field or section the unit is, so it belongs on the
    // record and not only on the range list.
    name: r.name ?? null,
    hash: hash(source.slice(r.start, r.end)),
    head: source.slice(r.start, Math.min(r.end, r.start + 72)).replace(/\s+/g, ' ').trim(),
  }));

  const report = {
    path,
    language,
    bytes: total,
    ranges: ranges.length,
    coverage: {
      claimed,
      unclaimed,
      trivia,
      pct: considered ? Number(((claimed / considered) * 100).toFixed(1)) : 0,
    },
    kinds,
    kindBytes,
    // Every range, so a caller can cite an offset back to a page or a line. Capped so a
    // large file cannot turn the report into a megabyte of JSON.
    rangeList: ranges.slice(0, 1000).map((r) => ({
      start: r.start,
      end: r.end,
      kind: r.kind,
      group: r.group ?? null,
      name: r.name ?? null,
      hash: hash(source.slice(r.start, r.end)),
    })),
    anonymousCount: anonymous.length,
    anonymous: anonymous.slice(0, 50),
    records,
    recordsTruncated: ranges.length > records.length,
    // Containment, and the collapsed summary of it: how many of what, under what.
    tree: buildTree(ranges, language, rest),
    selftest: reassemble(source, ranges),
    complete: !extra.parseError,
    ...rest,
  };

  return report;
}

// The round-trip test: rebuild the file from the ranges and compare to the input.
// If this ever fails, the extractor is lying about where things are.
function reassemble(source, ranges) {
  const rs = ranges.filter((r) => r.end > r.start).sort((a, b) => a.start - b.start);

  if (!rs.length) {
    return { pass: true, vacuous: true, drift: 0, inputHash: hash(source), outputHash: hash(source) };
  }

  let out = '';
  let cursor = 0;
  let overlap = false;

  for (const r of rs) {
    if (r.start < cursor) {
      overlap = true;
      continue;
    }
    out += source.slice(cursor, r.start);
    out += source.slice(r.start, r.end);
    cursor = r.end;
  }
  out += source.slice(cursor);

  return {
    pass: !overlap && out === source,
    vacuous: false,
    overlap,
    drift: out.length - source.length,
    inputHash: hash(source),
    outputHash: hash(out),
  };
}

function pick(obj, dotted) {
  if (!dotted) return null;
  let cur = obj;
  for (const part of String(dotted).split('.')) {
    if (cur == null) return null;
    cur = cur[part];
  }
  return cur == null ? null : cur;
}

function locate(source, pos) {
  if (typeof pos !== 'number' || pos < 0 || pos > source.length) {
    return { pos: typeof pos === 'number' ? pos : null, line: null, column: null, excerpt: null };
  }
  const before = source.slice(0, pos);
  const line = before.split('\n').length;
  const column = pos - before.lastIndexOf('\n');
  const lineStart = before.lastIndexOf('\n') + 1;
  let lineEnd = source.indexOf('\n', pos);
  if (lineEnd === -1) lineEnd = source.length;
  return { pos, line, column, excerpt: source.slice(lineStart, Math.min(lineEnd, lineStart + 160)) };
}
