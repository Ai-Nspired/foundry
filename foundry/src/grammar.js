// Pass 2 over the AST.
//
// Pass 1 answers "what is where": ranges and kinds. This answers "what relates to
// what": which top-level unit declares a name, which unit reads it, and therefore an
// edge between them. Roles are then decided by shape through grammar.json, not by
// node type, so a function's role depends on the file it sits in rather than on how
// it was written.

import { walk } from './walk.js';

function addPattern(p, out) {
  if (!p) return;
  switch (p.type) {
    case 'Identifier':
      out.add(p.name);
      break;
    case 'ObjectPattern':
      for (const prop of p.properties) addPattern(prop.type === 'RestElement' ? prop.argument : prop.value, out);
      break;
    case 'ArrayPattern':
      for (const el of p.elements) if (el) addPattern(el.type === 'RestElement' ? el.argument : el, out);
      break;
    case 'AssignmentPattern':
      addPattern(p.left, out);
      break;
    case 'RestElement':
      addPattern(p.argument, out);
      break;
    default:
      break;
  }
}

// Same rule as the pass-1 edge scan: a read of a name, not a binding site, a property
// key, or a member name.
function isRead(parent, key) {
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

export function unitFacts(node) {
  const declares = new Set();
  const uses = new Set();

  walk(node, (n, parent, key) => {
    switch (n.type) {
      case 'VariableDeclarator':
        addPattern(n.id, declares);
        break;
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
      case 'ClassDeclaration':
      case 'ClassExpression':
        if (n.id) declares.add(n.id.name);
        for (const p of n.params ?? []) addPattern(p, declares);
        break;
      case 'ImportSpecifier':
      case 'ImportDefaultSpecifier':
      case 'ImportNamespaceSpecifier':
        if (n.local) declares.add(n.local.name);
        break;
      case 'CatchClause':
        if (n.param) addPattern(n.param, declares);
        break;
      // Only destructuring binds names here. A class member or an object literal key
      // is not a file-scope name, and treating one as a name invents edges.
      case 'Property':
        if (parent?.type === 'ObjectPattern' && n.key?.type === 'Identifier' && !n.computed) declares.add(n.key.name);
        break;
      case 'LabeledStatement':
      case 'BreakStatement':
      case 'ContinueStatement':
        if (n.label) declares.add(n.label.name);
        break;
      case 'Identifier':
        if (isRead(parent, key)) uses.add(n.name);
        break;
      default:
        break;
    }
  });

  return { declares, uses };
}

export function buildUnits(body, ranges, globals, grammar) {
  const facts = body.map((node) => unitFacts(node));

  const ownerOf = new Map();
  facts.forEach((fact, index) => {
    for (const name of fact.declares) if (!ownerOf.has(name)) ownerOf.set(name, index);
  });

  const rows = ranges.map((range, index) => {
    const { declares, uses } = facts[index];
    const targets = new Set();
    const reads = new Set();

    for (const name of uses) {
      if (declares.has(name)) continue; // its own local
      if (ownerOf.has(name)) {
        const target = ownerOf.get(name);
        if (target !== index) {
          targets.add(target);
          reads.add(name);
        }
        continue;
      }
      if (globals.has(name)) continue;
      reads.add(name); // read from outside this file, nothing here declares it
    }

    return {
      index,
      start: range.start,
      end: range.end,
      kind: range.kind,
      name: range.name,
      declares: [...declares].slice(0, 16),
      reads: [...reads].slice(0, 16),
      edges: [...targets],
      fanOut: targets.size,
      fanIn: 0,
      role: 'isolated',
    };
  });

  for (const row of rows) for (const target of row.edges) rows[target].fanIn += 1;

  const rules = grammar?.js?.roles ?? [];
  const fallback = grammar?.js?.defaultRole ?? 'isolated';
  for (const row of rows) row.role = pickRole(row, rules, fallback);

  return { rows, edgeCount: rows.reduce((n, row) => n + row.edges.length, 0) };
}

function pickRole(row, rules, fallback) {
  const facts = { fanIn: row.fanIn, fanOut: row.fanOut, declares: row.declares.length };
  for (const rule of rules) if (matches(facts, rule.when)) return rule.role;
  return fallback;
}

function matches(facts, when) {
  for (const [key, value] of Object.entries(when ?? {})) {
    if (key === 'fanIn' && facts.fanIn !== value) return false;
    else if (key === 'fanOut' && facts.fanOut !== value) return false;
    else if (key === 'fanInAtLeast' && !(facts.fanIn >= value)) return false;
    else if (key === 'fanOutAtLeast' && !(facts.fanOut >= value)) return false;
    else if (key === 'declaresAtLeast' && !(facts.declares >= value)) return false;
  }
  return true;
}
