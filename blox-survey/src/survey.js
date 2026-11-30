// The survey: parse → walk → classify → measure. Compute only.
// No model, no network, no randomness. Same source in, same report out.

import { parseJs } from './lex-js.js';
import { parseCss, atRuleName, countDeclarations } from './lex-css.js';
import { parseHtml } from './lex-html.js';
import { walk } from './walk.js';
import { hash } from './hash.js';

export const VERSION = '0.1.0';

export function detectLanguage(source, path = '') {
  const p = String(path).toLowerCase();
  if (/\.(mjs|cjs|js|jsx|ts|tsx)$/.test(p)) return 'js';
  if (/\.css$/.test(p)) return 'css';
  if (/\.html?$|\.htm$/.test(p)) return 'html';

  const head = source.slice(0, 512).trim().toLowerCase();
  if (head.startsWith('<!doctype') || head.startsWith('<html')) return 'html';
  if (/^[@.:#a-z][^{};]*\{/i.test(source.slice(0, 512)) && !/=>|\bfunction\b|\bconst\b|\blet\b/.test(source.slice(0, 512))) {
    return 'css';
  }
  return 'js';
}

export function survey(source, { language, path = '', taxonomy } = {}) {
  const lang = language || detectLanguage(source, path);

  let report;
  if (lang === 'js') report = surveyJs(source, taxonomy, path);
  else if (lang === 'css') report = surveyCss(source, taxonomy, path);
  else if (lang === 'html') report = surveyHtml(source, taxonomy, path);
  else report = finish(source, lang, path, [], { unsupported: true });

  report.version = VERSION;
  report.taxonomyVersion = taxonomy?.version ?? null;
  return report;
}

/* ------------------------------------------------------------------ js */

function surveyJs(source, tax, path) {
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

  return finish(source, 'js', path, ranges, {
    sourceType: parsed.sourceType,
    tokens: parsed.tokens.length,
    comments: parsed.comments.length,
    identifiers: uses.size,
    bindings: bound.size,
    unresolved,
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

  const tagGroups = new Map();
  for (const [kind, tags] of Object.entries(tax?.languages?.html?.tags ?? {})) {
    for (const tag of tags) tagGroups.set(String(tag).toLowerCase(), kind);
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
        kind = tagGroups.get(node.tag) ?? null;
        group = 'element';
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
    anonymousCount: anonymous.length,
    anonymous: anonymous.slice(0, 50),
    selftest: reassemble(source, ranges),
    complete: !extra.parseError,
    ...extra,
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
