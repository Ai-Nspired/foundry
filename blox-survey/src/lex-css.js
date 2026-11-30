// CSS front end. A character scanner, not a grammar: it finds top-level ranges
// (rules and at-statements) while never mistaking a `}` inside a string or a
// comment for structure. Nested blocks stay inside their parent's range.

export function parseCss(source) {
  const nodes = [];
  const n = source.length;
  const stack = [];
  let i = 0;
  let segStart = -1;
  let header = '';

  const firstNonSpace = (from) => {
    let j = from;
    while (j < n && /\s/.test(source[j])) j++;
    return j;
  };

  while (i < n) {
    const c = source[i];

    if (c === '/' && source[i + 1] === '*') {
      const close = source.indexOf('*/', i + 2);
      const end = close === -1 ? n : close + 2;
      // Only top-level comments become ranges. A comment inside a rule already sits
      // inside that rule's range, and emitting it again would make ranges overlap.
      if (stack.length === 0) nodes.push({ type: 'comment', start: i, end });
      i = end;
      continue;
    }

    if (c === '"' || c === "'") {
      const q = c;
      let j = i + 1;
      while (j < n) {
        if (source[j] === '\\') { j += 2; continue; }
        if (source[j] === q) { j++; break; }
        j++;
      }
      i = j;
      continue;
    }

    if (stack.length === 0 && segStart < 0 && !/\s/.test(c)) segStart = i;

    if (c === '{') {
      if (stack.length === 0) header = source.slice(segStart, i);
      stack.push(i);
      i++;
      continue;
    }

    if (c === '}') {
      i++;
      stack.pop();
      if (stack.length === 0 && segStart >= 0) {
        nodes.push({ type: isAtRule(header) ? 'at-block' : 'rule', start: segStart, end: i, header: header.trim() });
        segStart = -1;
        header = '';
      }
      continue;
    }

    if (c === ';' && stack.length === 0) {
      if (segStart >= 0) {
        const raw = source.slice(segStart, i);
        nodes.push({ type: isAtRule(raw) ? 'at-statement' : 'rule', start: segStart, end: i + 1, header: raw.trim() });
        segStart = -1;
        header = '';
      }
      i++;
      continue;
    }

    i++;
  }

  // Unterminated tail: keep it visible rather than dropping it on the floor.
  if (segStart >= 0) {
    const start = firstNonSpace(segStart);
    nodes.push({ type: isAtRule(header) ? 'at-block' : 'rule', start, end: n, header: header.trim(), unterminated: true });
  }

  return { nodes, depth: stack.length };
}

function isAtRule(header) {
  return /^\s*@/.test(header || '');
}

export function atRuleName(header) {
  const m = /^\s*@([\w-]+)/.exec(header || '');
  return m ? m[1].toLowerCase() : null;
}

export function countDeclarations(source, start, end) {
  let count = 0;
  let depth = 0;
  for (let i = start; i < end; i++) {
    const c = source[i];
    if (c === '/' && source[i + 1] === '*') {
      const close = source.indexOf('*/', i + 2);
      i = close === -1 ? end : close + 1;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < end) {
        if (source[j] === '\\') { j += 2; continue; }
        if (source[j] === c) break;
        j++;
      }
      i = j;
      continue;
    }
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ';' && depth === 0) count++;
  }
  return count;
}
