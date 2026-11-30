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

// One page text per page, joined the way a reader sees them: a blank line between pages,
// which is what makes the text lexer produce exactly one range per page.
export function joinPages(pageTexts) {
  const pages = [];
  let text = '';

  pageTexts.forEach((raw, i) => {
    const pageText = clean(raw);
    const start = text.length;
    text += pageText;

    pages.push({
      index: i + 1,
      start,
      end: text.length,
      chars: pageText.length,
      // The OCR gate reads this: a scanned page can still yield a stray digit.
      nonSpace: pageText.replace(/\s+/g, '').length,
      head: pageText.replace(/\s+/g, ' ').trim().slice(0, 90),
    });

    if (i < pageTexts.length - 1) text += '\n\n';
  });

  return { text, pages, pageCount: pageTexts.length };
}

export async function extractWithUnpdf(data) {
  // unpdf wants a plain Uint8Array: a Node Buffer is one by prototype but not by its own
  // check, and a detached ArrayBuffer has no length. Copy into a clean view.
  const view = data instanceof Uint8Array ? data : new Uint8Array(data);
  const bytes = new Uint8Array(view.byteLength);
  bytes.set(view);

  const pdf = await getDocumentProxy(bytes);
  const { totalPages, text } = await extractText(pdf, { mergePages: false });

  const pageTexts = [];
  for (let i = 0; i < totalPages; i += 1) pageTexts.push(text[i]);

  return joinPages(pageTexts);
}
