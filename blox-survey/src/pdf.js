// PDF: extract the text layer, then survey it like any other text.
//
// pdf.js is loaded on demand (dynamic import) so the page does not pay ~1.8 MB for a
// feature nobody used yet. Nothing leaves the browser: the file is read with
// File.arrayBuffer() and parsed in this tab.

import { survey } from './survey.js';

const VENDOR = new URL('../vendor/', import.meta.url);

let libPromise = null;
let libBase = null;

// vendorBase exists so a test harness can point at its own copy (Node resolves the
// worker relative to pdf.min.mjs and needs the unminified name beside it).
async function pdfjs(vendorBase = VENDOR, injected = null) {
  // A host without a runtime import (Cloudflare Workers) passes its own copy.
  if (injected) return injected;
  const key = vendorBase.href;
  if (libPromise && libBase === key) return libPromise;
  libBase = key;

  libPromise = import(new URL('pdf.min.mjs', vendorBase).href).then((lib) => {
    // Works in both environments: a browser starts a real worker from this URL, and
    // Node imports the same file as its fake worker. Leaving it unset makes Node look
    // for an unminified pdf.worker.mjs that does not ship.
    if (lib.GlobalWorkerOptions) {
      lib.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.min.mjs', vendorBase).href;
    }
    return lib;
  });
  return libPromise;
}

export function looksLikePdf(bytes, name = '') {
  if (/\.[pP][dD][fF]$/.test(String(name))) return true;
  const head = String.fromCharCode(...new Uint8Array(bytes.slice(0, 5)));
  return head === '%PDF-';
}

function joinItems(items) {
  let out = '';
  for (const item of items) {
    if (typeof item.str === 'string') out += item.str;
    if (item.hasEOL) out += '\n';
  }
  return out;
}

export async function extractPdf(data, { vendorBase, lib: injected } = {}) {
  const lib = await pdfjs(vendorBase, injected);
  const doc = await lib.getDocument({
    data: new Uint8Array(data),
    isEvalSupported: false,
    useSystemFonts: true,
  }).promise;

  const pages = [];
  let text = '';

  for (let index = 1; index <= doc.numPages; index += 1) {
    const page = await doc.getPage(index);
    const content = await page.getTextContent();
    const pageText = joinItems(content.items).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');

    const start = text.length;
    text += pageText;
    pages.push({
      index,
      start,
      end: text.length,
      chars: pageText.length,
      // The OCR gate looks at this, not at chars: a scanned page usually still yields a
      // stray page number, so a non-zero length proves nothing about a text layer.
      nonSpace: pageText.replace(/\s+/g, '').length,
      head: pageText.replace(/\s+/g, ' ').trim().slice(0, 90),
    });
    if (index < doc.numPages) text += '\n\n';
  }

  return { text, pages, pageCount: doc.numPages };
}

function pageAt(pages, offset) {
  for (const page of pages) if (offset >= page.start && offset <= page.end) return page.index;
  return pages.length ? pages[pages.length - 1].index : null;
}

export async function surveyPdf(data, { path = '', taxonomy, grammar, vendorBase, lib } = {}) {
  // Read the size before extraction: pdf.js transfers the buffer to its worker, which
  // detaches it, so byteLength is 0 by the time the report is assembled.
  const fileBytes = data?.byteLength ?? data?.length ?? 0;
  const { text, pages, pageCount } = await extractPdf(data, { vendorBase, lib });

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

  report.note =
    `PDF text layer: ${pageCount} page(s), ${text.length} chars. Every range is cited against the extracted text, ` +
    `so page N, offset M points back at the source. Scanned pages come back empty until OCR exists.`;

  return report;
}
