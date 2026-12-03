// The text reader: material becomes claims.
//
// Written new and deliberately small. It knows text and nothing else — no report, no
// taxonomy, no tree, no format dispatch. A unit of text is a paragraph: a run of lines that
// is not interrupted by a blank line. Its evidence is its span and the digest of that span;
// its container is unnamed, because paragraphs of one text do not nest.
//
// The disc reader will emit the same shape from frames — source, span, kind, digest, and the
// container the span sits in — and nothing above this file will need to know which domain it
// came from. That is the seam §4.1 and §16.2 leave open, and this is the smallest reader that
// occupies it without pretending to be the old one.

import { claim, digest } from '../lib/diffops/canon.js';

export function subject(name) {
  return name ? `path:${name}` : 'subject';
}

// A paragraph is a maximal run of one or more non-empty lines.
const PARAGRAPH = /[^\n]+(?:\n(?!\n)[^\n]+)*/g;

export async function claims(text, { name = null, kind = 'block', max = 20000 } = {}) {
  const source = subject(name);
  const body = typeof text === 'string' ? text : '';
  const list = [];

  let match;
  while (list.length < max && (match = PARAGRAPH.exec(body)) !== null) {
    const slice = match[0];
    const start = match.index;
    list.push(claim({
      source,
      start,
      end: start + slice.length,
      kind,
      hash: await digest(slice),
      path: [],
    }, `${source}#${list.length}`));
  }

  return list;
}

// A source is the container, and its digest is which state of it was read. Two pasted texts
// with no name are two versions of one unnamed subject.
export async function read(text, { name = null } = {}) {
  const body = typeof text === 'string' ? text : '';
  const source = subject(name);

  return {
    sources: [{
      id: source,
      name: name ?? null,
      unit: 'char',
      bytes: body.length,
      digest: await digest(body),
    }],
    claims: await claims(body, { name }),
  };
}
