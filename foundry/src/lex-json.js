// JSON / JSONC: a small hand-written parser, because JSON.parse throws away the
// offsets that everything else in the survey depends on. Ranges are the root's
// own children — one per top-level key or array element.
//
// Comments are skipped rather than emitted: a comment inside a pair would overlap
// that pair's range, and overlapping ranges break the round-trip test.

export function parseJson(source) {
  const nodes = [];
  const n = source.length;
  let i = 0;
  let root = null;

  const skip = () => {
    for (;;) {
      while (i < n && /\s/.test(source[i])) i += 1;
      if (i >= n) return;
      if (source[i] === '/' && source[i + 1] === '/') {
        const nl = source.indexOf('\n', i);
        i = nl === -1 ? n : nl;
        continue;
      }
      if (source[i] === '/' && source[i + 1] === '*') {
        const close = source.indexOf('*/', i + 2);
        i = close === -1 ? n : close + 2;
        continue;
      }
      return;
    }
  };

  const parseString = () => {
    const start = i;
    i += 1;
    while (i < n) {
      if (source[i] === '\\') { i += 2; continue; }
      if (source[i] === '"') { i += 1; break; }
      i += 1;
    }
    return { start, end: i, value: source.slice(start + 1, Math.max(start + 1, i - 1)) };
  };

  function parseValue(depth) {
    skip();
    if (i >= n) return i;
    const c = source[i];
    const start = i;

    if (c === '{') {
      i += 1;
      for (;;) {
        skip();
        if (i >= n) break;
        if (source[i] === '}') { i += 1; break; }
        if (source[i] === ',') { i += 1; continue; }
        if (source[i] === '"') {
          const key = parseString();
          skip();
          if (source[i] === ':') i += 1;
          const valueEnd = parseValue(depth + 1);
          if (depth === 0) nodes.push({ type: 'pair', start: key.start, end: Math.max(valueEnd, key.end), key: key.value });
          continue;
        }
        i += 1; // unparseable token: step over it rather than hang
      }
      return i;
    }

    if (c === '[') {
      i += 1;
      for (;;) {
        skip();
        if (i >= n) break;
        if (source[i] === ']') { i += 1; break; }
        if (source[i] === ',') { i += 1; continue; }
        const itemStart = i;
        const itemEnd = parseValue(depth + 1);
        if (depth === 0) nodes.push({ type: 'item', start: itemStart, end: itemEnd });
        if (i === itemStart) i += 1;
      }
      return i;
    }

    if (c === '"') return parseString().end;

    while (i < n && !/[\s,\]}]/.test(source[i])) i += 1;
    return i === start ? start + 1 : i;
  }

  skip();
  if (i < n) {
    root = source[i] === '{' ? 'object' : source[i] === '[' ? 'array' : 'value';
    parseValue(0);
  }

  return { nodes, root };
}
