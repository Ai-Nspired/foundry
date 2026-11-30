// HTML front end. A tag scanner that emits disjoint, ordered ranges:
// doctype / declaration / comment / open-tag / close-tag / text / raw-content.
// Raw-text elements (script, style, textarea, title) get their body as a separate
// range tagged with the language it holds, so the survey can recurse into it.

const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title']);
const LANGUAGE_OF = { script: 'js', style: 'css' };

export function parseHtml(source) {
  const nodes = [];
  const n = source.length;
  let i = 0;

  while (i < n) {
    if (source[i] !== '<') {
      let end = source.indexOf('<', i);
      if (end === -1) end = n;
      // Whitespace-only text is layout, not content: leave it in the gaps so it is
      // measured as trivia instead of inflating coverage to 100% by definition.
      if (/\S/.test(source.slice(i, end))) nodes.push({ type: 'text', start: i, end });
      i = end;
      continue;
    }

    if (source.startsWith('<!--', i)) {
      const close = source.indexOf('-->', i + 4);
      const end = close === -1 ? n : close + 3;
      nodes.push({ type: 'comment', start: i, end });
      i = end;
      continue;
    }

    if (source[i + 1] === '!' || source[i + 1] === '?') {
      const close = source.indexOf('>', i);
      const end = close === -1 ? n : close + 1;
      const head = source.slice(i, Math.min(end, i + 12));
      nodes.push({ type: /^<!doctype/i.test(head) ? 'doctype' : 'declaration', start: i, end });
      i = end;
      continue;
    }

    if (source[i + 1] === '/') {
      const close = source.indexOf('>', i);
      const end = close === -1 ? n : close + 1;
      nodes.push({ type: 'close-tag', start: i, end, tag: source.slice(i + 2, end - 1).trim().toLowerCase() });
      i = end;
      continue;
    }

    const m = /^<([a-zA-Z][^\s/>]*)/.exec(source.slice(i, Math.min(n, i + 96)));
    if (!m) {
      nodes.push({ type: 'text', start: i, end: i + 1 });
      i++;
      continue;
    }

    const tag = m[1].toLowerCase();
    let j = i + 1 + m[1].length;
    let quote = null;
    while (j < n) {
      const c = source[j];
      if (quote) { if (c === quote) quote = null; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === '>') break;
      j++;
    }
    const end = j < n ? j + 1 : n;
    const raw = source.slice(i, end);
    const selfClosing = /\/\s*>$/.test(raw);
    // No closing `>` before EOF means a quote opened and never closed. Record it: the
    // tag is swallowing whatever follows, and the report has to say so instead of
    // pretending this is a well-formed element.
    nodes.push({ type: 'open-tag', start: i, end, tag, selfClosing, unterminated: j >= n });
    i = end;

    if (RAW_TEXT.has(tag) && !selfClosing) {
      const lower = source.toLowerCase();
      const closeIdx = lower.indexOf('</' + tag, i);
      const contentEnd = closeIdx === -1 ? n : closeIdx;
                if (contentEnd > i) {
        nodes.push({
          type: 'raw-content',
          start: i,
          end: contentEnd,
          tag,
          language: LANGUAGE_OF[tag] || null,
          unterminated: closeIdx === -1,
        });
      }
      if (closeIdx === -1) {
        i = n;
      } else {
        let closeEnd = source.indexOf('>', closeIdx);
        closeEnd = closeEnd === -1 ? n : closeEnd + 1;
        nodes.push({ type: 'close-tag', start: closeIdx, end: closeEnd, tag });
        i = closeEnd;
      }
    }
  }

  return { nodes };
}
