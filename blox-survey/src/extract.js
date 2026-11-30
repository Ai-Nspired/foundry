// PDF text extraction, in one place, for the browser, the CLI and the Worker.
//
// unpdf runs as-is in all three, so there is no second implementation and no vendored
// worker bundle. In the page it resolves through the import map in index.html; in Node it
// resolves from node_modules; in the Worker it is bundled.

import { extractText, getDocumentProxy } from 'unpdf';

function clean(text) {
  return String(text ?? '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n');
}

export async function extractWithUnpdf(data) {
  // unpdf wants a plain Uint8Array: a Node Buffer is one by prototype but not by its own
  // check, and a detached ArrayBuffer has no length. Copy into a clean view.
  const view = data instanceof Uint8Array ? data : new Uint8Array(data);
  const bytes = new Uint8Array(view.byteLength);
  bytes.set(view);

  const pdf = await getDocumentProxy(bytes);
  const { totalPages, text } = await extractText(pdf, { mergePages: false });

  const pages = [];
  let joined = '';

  for (let i = 0; i < totalPages; i += 1) {
    const pageText = clean(text[i]);
    const start = joined.length;
    joined += pageText;

    pages.push({
      index: i + 1,
      start,
      end: joined.length,
      chars: pageText.length,
      // The OCR gate reads this: a scanned page can still yield a stray digit.
      nonSpace: pageText.replace(/\s+/g, '').length,
      head: pageText.replace(/\s+/g, ' ').trim().slice(0, 90),
    });

    if (i < totalPages - 1) joined += '\n\n';
  }

  return { text: joined, pages, pageCount: totalPages };
}
