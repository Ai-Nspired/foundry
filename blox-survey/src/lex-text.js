// Plain text: no grammar, so the honest unit is the block — consecutive non-blank
// lines. Ranges stay exact, so the round-trip selftest still means something.

export function splitLines(source) {
  const out = [];
  let i = 0;
  for (;;) {
    let nl = source.indexOf('\n', i);
    if (nl === -1) nl = source.length;
    let end = nl;
    if (end > i && source[end - 1] === '\r') end -= 1;
    out.push({ start: i, end, text: source.slice(i, end) });
    if (nl >= source.length) break;
    i = nl + 1;
  }
  return out;
}

export function parseText(source) {
  const nodes = [];
  const all = splitLines(source);
  let i = 0;

  while (i < all.length) {
    if (!all[i].text.trim()) {
      i += 1;
      continue;
    }
    const start = all[i].start;
    let end = all[i].end;
    let j = i;
    while (j < all.length && all[j].text.trim()) {
      end = all[j].end;
      j += 1;
    }
    nodes.push({ type: 'block', start, end });
    i = j;
  }

  return { nodes };
}
