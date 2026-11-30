// OCR that never leaves the tab: Tesseract's WASM engine, driven by the page, reading only
// the pages the gate already isolated.
//
// Only a browser can do this. A scanned page has to be rasterised through a canvas before
// any engine can read it, and a Worker has no canvas — so this module is imported by the
// page alone, never by the Worker, the CLI or the queue consumer.
//
// Nothing is uploaded, no account exists, and no model vendor is involved: the worker, the
// WASM core and the English data are served from this origin (see scripts/build-public.mjs).

import { getDocumentProxy, renderPageAsImage } from 'unpdf';
import Tesseract from '../vendor/tesseract/tesseract.esm.min.js';
import { mergeOcrText } from './ocr-merge.js';

const VENDOR = new URL('../vendor/tesseract/', import.meta.url);

// The engine is compiled twice — with and without SIMD — and both builds are shipped, so
// a browser without SIMD still works. This is the one-byte-ish wasm feature probe for
// v128/i8x16 support.
const SIMD_PROBE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11,
]);

function corePath() {
  let simd = false;
  try {
    simd = WebAssembly.validate(SIMD_PROBE);
  } catch {
    simd = false;
  }
  return new URL(`core/tesseract-core${simd ? '-simd' : ''}-lstm.wasm.js`, VENDOR).href;
}

// Tesseract's own mean for the page. When it is absent, the words are averaged instead —
// the number is what decides whether the page is trusted, so it is worth computing twice.
function pageConfidence(result) {
  if (Number.isFinite(result?.confidence) && result.confidence > 0) return result.confidence;
  let sum = 0;
  let count = 0;
  for (const block of result?.blocks ?? []) {
    for (const paragraph of block.paragraphs ?? []) {
      for (const line of paragraph.lines ?? []) {
        for (const word of line.words ?? []) {
          if (Number.isFinite(word.confidence)) {
            sum += word.confidence;
            count += 1;
          }
        }
      }
    }
  }
  return count ? sum / count : null;
}

// Render just the pages that need it and read them on this device.
export async function readPages(buffer, pages, { onProgress } = {}) {
  const data = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const pdf = await getDocumentProxy(data);

  const worker = await Tesseract.createWorker('eng', 1, {
    workerPath: new URL('worker.min.js', VENDOR).href,
    corePath: corePath(),
    langPath: new URL('lang', VENDOR).href,
    gzip: true,
    logger: (message) => onProgress?.(message),
  });

  const texts = new Map();
  try {
    for (const pageNumber of pages) {
      onProgress?.({ status: `rendering page ${pageNumber}`, progress: 0 });
      const image = await renderPageAsImage(pdf, pageNumber, { scale: 2.5, toDataURL: true });
      onProgress?.({ status: `reading page ${pageNumber}`, progress: 0 });
      const { data: result } = await worker.recognize(image, {}, { text: true, blocks: true });
      texts.set(pageNumber, { text: result.text ?? '', confidence: pageConfidence(result) });
    }
  } finally {
    await worker.terminate();
  }

  return texts;
}

// Put the OCR text back into the page it belongs to and survey the file again, so the
// report after OCR has the same shape as the report before it.
export async function ocrPdf(report, buffer, { pages, path = '', taxonomy, grammar, onProgress } = {}) {
  const texts = await readPages(buffer, pages, { onProgress });
  return mergeOcrText(report, texts, { path, taxonomy, grammar });
}
