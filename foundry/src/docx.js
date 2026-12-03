// Word (.docx): a ZIP holding word/document.xml, so the text is recovered from the XML.
//
// The paragraph is the unit, the way a page is the unit of a PDF. `survey` is handed
// paragraph hints (heading / list / body), so the range for a paragraph carries a kind
// instead of the bare text.block a pasted string would get.
//
// Nothing leaves the machine: this runs in the browser, in the Worker and in Node with the
// same code.

import { survey } from './survey.js';
import { parseText } from './lex-text.js';
import { readZip } from './unzip.js';
import { buildTree, retag } from './tree.js';

export function looksLikeDocx(bytes, name = '') {
  if (/\.docx$/i.test(String(name))) return true;
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (data.length < 4 || data[0] !== 0x50 || data[1] !== 0x4b) return false; // "PK"
  // The central directory carries the entry names; if any of it is in the sample, this is
  // a Word file rather than some other ZIP.
  const sample = new TextDecoder('latin1').decode(data.subarray(0, Math.min(data.length, 8192)));
  return sample.includes('word/document');
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

function decodeXml(text) {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X'
        ? parseInt(body.slice(2), 16)
        : parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[body] ?? whole;
  });
}

function styleOf(body) {
  const m = /<w:pStyle\s+w:val="([^"]+)"/.exec(body);
  return m ? m[1] : null;
}

function levelOf(style) {
  const m = /^Heading([1-6])$/i.exec(style ?? '');
  if (m) return Number(m[1]);
  if (/^Title$/i.test(style ?? '')) return 1;
  if (/^Subtitle$/i.test(style ?? '')) return 2;
  return null;
}

function textOf(body) {
  let out = '';
  const token = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:br\s*\/>|<w:cr\s*\/>/g;
  let m;
  while ((m = token.exec(body))) {
    if (m[1] != null) out += decodeXml(m[1]);
    else if (m[0].startsWith('<w:tab')) out += '\t';
    else out += '\n';
  }
  return out;
}

export async function extractDocx(bytes) {
  const zip = await readZip(bytes);
  const part = zip.entries.find((e) => e.name === 'word/document.xml')
    ?? zip.entries.find((e) => /^word\/document\d*\.xml$/.test(e.name));

  if (!part) throw new Error('not a Word document: no word/document.xml inside the archive');

  const xml = new TextDecoder('utf-8').decode(await zip.read(part.name));
  const paragraphs = [];

  const pTag = /<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g;
  let match;
  while ((match = pTag.exec(xml))) {
    const body = match[1];
    const text = textOf(body);
    const style = styleOf(body);
    const list = /<w:numPr[\s/>]/.test(body);
    paragraphs.push({ text, style, level: levelOf(style), list });
  }

  // Keep only paragraphs with something in them: a blank line between units is what makes
  // the text lexer give one range per paragraph, and it is also what a reader sees.
  const kept = paragraphs.filter((p) => p.text.trim() !== '');

  let text = '';
  for (const p of kept) {
    p.start = text.length;
    text += p.text;
    p.end = text.length;
    text += '\n\n';
  }

  return {
    text,
    paragraphs: kept,
    total: paragraphs.length,
    tables: (xml.match(/<w:tbl[\s>]/g) ?? []).length,
    headings: kept.filter((p) => p.level != null).length,
    lists: kept.filter((p) => p.list).length,
  };
}

function kindOf(paragraph) {
  if (!paragraph) return null;
  if (paragraph.level != null) return { kind: 'docx.heading', group: 'structure' };
  if (paragraph.list) return { kind: 'docx.list', group: 'content' };
  return { kind: 'docx.paragraph', group: 'content' };
}

function paragraphAt(paragraphs, offset) {
  for (const p of paragraphs) if (offset >= p.start && offset < p.end) return p;
  return null;
}

export async function surveyDocx(data, { path = '', taxonomy, grammar } = {}) {
  const fileBytes = data?.byteLength ?? data?.length ?? 0;
  const { text, paragraphs, total, tables, headings, lists } = await extractDocx(data);

  // Each blank-line block is one paragraph. The hint gives it a kind; without it every
  // paragraph would be an anonymous text.block.
  const hints = parseText(text).nodes.map((node) => kindOf(paragraphAt(paragraphs, node.start)));

  const report = survey(text, { language: 'text', path, taxonomy, grammar, hints });

  report.language = 'docx';
  report.docx = {
    fileBytes,
    extractedChars: text.length,
    paragraphs: total,
    kept: paragraphs.length,
    headings,
    lists,
    tables,
    records: paragraphs.slice(0, 1000).map((p, i) => ({
      index: i + 1,
      start: p.start,
      end: p.end,
      chars: p.text.length,
      nonSpace: p.text.replace(/\s+/g, '').length,
      style: p.style ?? null,
      level: p.level ?? null,
      list: p.list,
      head: p.text.replace(/\s+/g, ' ').trim().slice(0, 90),
    })),
  };

  report.rangeList = report.rangeList.map((range) => ({
    ...range,
    paragraph: paragraphs.findIndex((p) => range.start >= p.start && range.start < p.end) + 1 || null,
  }));

  // The paragraph levels only exist now, so the tree is rebuilt with them: headings
  // contain what follows them.
  report.tree = buildTree(report.rangeList, 'docx', { docx: report.docx });

  report.note =
    `Word document: ${paragraphs.length} paragraph(s), ${headings} heading(s), ${lists} list item(s), ` +
    `${tables} table(s), ${text.length} chars. Every range is one paragraph, so paragraph N, offset M points back at the source.`;


  Object.defineProperty(report, 'text', { value: text, enumerable: false, configurable: true });

  return retag(report, 'docx');
}
