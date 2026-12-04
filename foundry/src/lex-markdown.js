// Markdown: ATX headings and fenced code, which is all a survey needs. Fences are
// tracked first so a "#" inside a code block cannot be mistaken for a heading.

import { splitLines } from './lex-text.js';

export function parseMarkdown(source) {
  const nodes = [];
  const lines = splitLines(source);
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const text = line.text;

    if (/^\s*(```|~~~)/.test(text)) {
      const marker = /^\s*(```|~~~)/.exec(text)[1];
      const info = text.trim().slice(marker.length).trim();
      const start = line.start;
      let j = i + 1;
      while (j < lines.length && !lines[j].text.trim().startsWith(marker)) j += 1;
      const end = j < lines.length ? lines[j].end : source.length;
      nodes.push({ type: 'fence', start, end, info });
      i = j + 1;
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(text);
    if (heading) {
      nodes.push({ type: 'heading', start: line.start, end: line.end, level: heading[1].length, text: heading[2].trim() });
      i += 1;
      continue;
    }

    if (!text.trim()) {
      i += 1;
      continue;
    }

    const start = line.start;
    let end = line.end;
    let j = i;
    while (j < lines.length) {
      const l = lines[j].text;
      if (!l.trim()) break;
      if (/^#{1,6}\s+/.test(l)) break;
      if (/^\s*(```|~~~)/.test(l)) break;
      end = lines[j].end;
      j += 1;
    }
    nodes.push({ type: 'block', start, end });
    i = j;
  }

  return { nodes };
}
