// Putting OCR text back into a PDF report, with no engine involved.
//
// Kept apart from src/ocr.js on purpose: that module can only run in a browser (it needs a
// canvas to rasterise a page), while this one is pure and can be tested anywhere. The
// report it returns has exactly the shape the text-layer path produces, so nothing
// downstream has to know a page was read by OCR.

import { survey } from './survey.js';
import { joinPages } from './extract.js';
import { unitOf } from './tree.js';
import { MIN_OCR_CONFIDENCE } from './ocr-gate.js';

function pageAt(pages, offset) {
  for (const page of pages) if (offset >= page.start && offset <= page.end) return page.index;
  return pages.length ? pages[pages.length - 1].index : null;
}

export function mergeOcrText(report, texts, { path = '', taxonomy, grammar } = {}) {
  // An empty text layer is the normal case here, not a missing one: a fully scanned PDF
  // has no text at all, which is exactly what OCR is for. Only a missing string is an error.
  if (!report?.pdf || typeof report?.text !== 'string') throw new Error('no extracted text to replace: survey the PDF first');

  const pageTexts = report.pdf.pages.map((page) => report.text.slice(page.start, page.end));
  const confidence = new Map();

  // A caller may send text alone or text with the engine's confidence. Both are accepted:
  // the text is what changes, the confidence is what decides whether to trust it.
  for (const [pageNumber, value] of texts) {
    if (pageNumber < 1 || pageNumber > pageTexts.length) continue;
    const text = typeof value === 'string' ? value : value?.text ?? '';
    pageTexts[pageNumber - 1] = text;
    const score = typeof value === 'object' && value ? value.confidence : null;
    if (Number.isFinite(score)) confidence.set(pageNumber, score);
  }

  const { text, pages } = joinPages(pageTexts);
  // OCR replaces characters, not geometry: the columns measured before OCR still hold.
  for (const page of pages) {
    const before = report.pdf.pages.find((candidate) => candidate.index === page.index);
    page.columns = before?.columns ?? null;
    page.columnConfidence = before?.columnConfidence ?? null;
    page.ocrConfidence = confidence.has(page.index) ? Number(confidence.get(page.index).toFixed(1)) : null;
  }
  const next = survey(text, { language: 'text', path, taxonomy, grammar });
  // Same contract as ingest: `.text` is reachable by callers and stays out of JSON reports.
  // survey() alone does not attach it, so without this the merged answer had text in its
  // records and nowhere to slice from — which broke both ?key= extraction and the page.
  Object.defineProperty(next, 'text', { value: text, enumerable: false, configurable: true });

  const ocrPages = [...texts.keys()].filter((n) => n >= 1 && n <= pages.length).sort((a, b) => a - b);
  const unit = unitOf('pdf');
  for (const record of next.records ?? []) record.unit = unit;

  next.language = 'pdf';
  next.pdf = {
    ...report.pdf,
    pages,
    extractedChars: text.length,
    emptyPages: pages.filter((page) => page.chars === 0).map((page) => page.index),
    ocrPages,
    ocrSource: 'tesseract-wasm, on this device',
  };
  const scores = [...confidence.entries()]
    .filter(([page]) => pages.some((candidate) => candidate.index === page))
    .map(([page, score]) => ({ page, confidence: Number(score.toFixed(1)) }))
    .sort((a, b) => a.page - b.page);

  next.pdf.ocrConfidence = {
    perPage: scores,
    mean: scores.length ? Number((scores.reduce((sum, entry) => sum + entry.confidence, 0) / scores.length).toFixed(1)) : null,
    lowPages: scores.filter((entry) => entry.confidence < MIN_OCR_CONFIDENCE).map((entry) => entry.page),
    minConfidence: MIN_OCR_CONFIDENCE,
  };

  next.rangeList = (next.rangeList ?? []).map((range) => ({ ...range, page: pageAt(pages, range.start) }));
  if (next.tree) next.tree.unit = unit;

  next.note =
    `${pages.length} page(s), ${text.length} chars. Page(s) ${ocrPages.join(', ')} had no usable text layer ` +
    `and were read by OCR — Tesseract in this browser, on this device. The file was not uploaded anywhere.`;

  return next;
}
