// PDF: extract the text layer with unpdf, then survey it like any other text.
//
// One extractor for every door — see src/extract.js. There is no bundled pdf.js and no
// second copy for the browser, so the page, the CLI and the Worker cannot drift apart.

import { survey } from './survey.js';
import { retag } from './tree.js';
import { extractWithUnpdf } from './extract.js';

export function looksLikePdf(bytes, name = '') {
  if (/\.[pP][dD][fF]$/.test(String(name))) return true;
  const head = String.fromCharCode(...new Uint8Array(bytes.slice(0, 5)));
  return head === '%PDF-';
}

function pageAt(pages, offset) {
  for (const page of pages) if (offset >= page.start && offset <= page.end) return page.index;
  return pages.length ? pages[pages.length - 1].index : null;
}

export async function extractPdf(data) {
  return extractWithUnpdf(data);
}

export async function surveyPdf(data, { path = '', taxonomy, grammar } = {}) {
  // Read the size before extraction: the buffer can be transferred or detached by the
  // parser, so measuring it afterwards is unreliable.
  const fileBytes = data?.byteLength ?? data?.length ?? 0;
  const { text, pages, pageCount } = await extractWithUnpdf(data);

  const report = survey(text, { language: 'text', path, taxonomy, grammar });

  report.language = 'pdf';
  report.pdf = {
    pageCount,
    fileBytes,
    extractedChars: text.length,
    emptyPages: pages.filter((p) => p.chars === 0).map((p) => p.index),
    pages,
  };

  if (report.rangeList) {
    report.rangeList = report.rangeList.map((range) => ({ ...range, page: pageAt(pages, range.start) }));
  }

  // The extracted text is kept off the report itself (non-enumerable, so it never reaches
  // JSON): OCR needs it to replace one page without re-parsing the whole file.
  Object.defineProperty(report, 'text', { value: text, enumerable: false, configurable: true });

  report.note =
    `PDF text layer: ${pageCount} page(s), ${text.length} chars. Every range is cited against the extracted text, ` +
    `so page N, offset M points back at the source.`;

  return retag(report, 'pdf');
}
