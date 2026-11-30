// PowerPoint (.pptx): a ZIP of slide XML. A paragraph is the unit, as in a Word document;
// the slide is the container the tree pass groups them under.

import { survey } from './survey.js';
import { parseText } from './lex-text.js';
import { readZip } from './unzip.js';
import { buildTree, retag } from './tree.js';

export function looksLikePptx(bytes, name = '') {
  if (/\.pptx$/i.test(String(name))) return true;
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (data.length < 4 || data[0] !== 0x50 || data[1] !== 0x4b) return false;
  const head = new TextDecoder('latin1').decode(data.subarray(0, Math.min(data.length, 8192)));
  return head.includes('ppt/presentation') || head.includes('ppt/slides/');
}

function decodeXml(text) {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function paragraphsOf(xml) {
  const out = [];
  const paragraphs = xml.matchAll(/<a:p>([\s\S]*?)<\/a:p>/g);
  for (const paragraph of paragraphs) {
    const body = paragraph[1];
    const runs = [...body.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((m) => decodeXml(m[1]));
    const text = runs.join('');
    if (!text.trim()) continue;
    const title = /<p:ph[^>]*type="(?:title|ctrTitle)"/.test(body);
    out.push({ text, title });
  }
  return out;
}

export async function extractPptx(bytes) {
  const zip = await readZip(bytes);
  const decoder = new TextDecoder('utf-8');

  const slides = zip.entries
    .filter((e) => /^ppt\/slides\/slide\d+\.xml$/.test(e.name))
    .sort((a, b) => Number(/(\d+)\.xml$/.exec(a.name)[1]) - Number(/(\d+)\.xml$/.exec(b.name)[1]));

  if (!slides.length) throw new Error('not a presentation: no ppt/slides/slideN.xml inside the archive');

  let text = '';
  const meta = [];
  const paragraphs = [];

  for (let s = 0; s < slides.length; s += 1) {
    const xml = decoder.decode(await zip.read(slides[s].name));
    const found = paragraphsOf(xml);
    const start = text.length;

    for (const paragraph of found) {
      paragraphs.push({ text: paragraph.text, start: text.length, end: text.length + paragraph.text.length, title: paragraph.title, slide: s + 1 });
      text += paragraph.text + '\n\n';
    }

    meta.push({
      index: s + 1,
      start,
      end: text.length,
      paragraphs: found.length,
      title: found.find((p) => p.title)?.text ?? found[0]?.text ?? null,
    });
  }

  return { text, slides: meta, paragraphs };
}

function kindOf(paragraph) {
  if (!paragraph) return null;
  return paragraph.title
    ? { kind: 'pptx.title', group: 'structure' }
    : { kind: 'pptx.body', group: 'content' };
}

function paragraphAt(paragraphs, offset) {
  for (const p of paragraphs) if (offset >= p.start && offset < p.end) return p;
  return null;
}

export async function surveyPptx(data, { path = '', taxonomy, grammar } = {}) {
  const fileBytes = data?.byteLength ?? data?.length ?? 0;
  const { text, slides, paragraphs } = await extractPptx(data);

  const hints = parseText(text).nodes.map((node) => kindOf(paragraphAt(paragraphs, node.start)));

  const report = survey(text, { language: 'text', path, taxonomy, grammar, hints });

  report.language = 'pptx';
  report.pptx = {
    fileBytes,
    extractedChars: text.length,
    slideCount: slides.length,
    paragraphs: paragraphs.length,
    titles: slides.map((s) => s.title).slice(0, 200),
    slides: slides.slice(0, 1000),
  };

  report.rangeList = report.rangeList.map((range) => {
    const slide = slides.find((s) => range.start >= s.start && range.start < s.end);
    return { ...range, slide: slide?.index ?? null };
  });

  // Slides are known only now, so the tree is rebuilt to group paragraphs under them.
  report.tree = buildTree(report.rangeList, 'pptx', { pptx: report.pptx });

  report.note =
    `Presentation: ${slides.length} slide(s), ${paragraphs.length} paragraph(s), ${text.length} chars. ` +
    `Every range is one paragraph, so paragraph N, offset M points back at the source; the slide is in pptx.slides.`;


  Object.defineProperty(report, 'text', { value: text, enumerable: false, configurable: true });

  return retag(report, 'pptx');
}
