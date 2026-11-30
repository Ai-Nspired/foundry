// One definition of "this page has text", shared by every door.
//
// The page, the CLI, the synchronous API and the queue consumer all answer the same
// question — which pages need OCR — so they all ask it here. Keeping this in the consumer
// alone is how two callers end up disagreeing about the same file.

// A page has to carry a real amount of text to count as read. Scanned pages routinely
// come back with a stray page number or a glyph, so "not empty" is not "has a text layer":
// that page would be accepted as read and OCR would never be asked for it.
export const MIN_PAGE_CHARS = 24;

export function scanPages(report) {
  const pages = report?.pdf?.pages ?? [];
  const empty = [];
  const weak = [];

  for (const page of pages) {
    const meaningful = page.nonSpace ?? page.chars ?? 0;
    if (meaningful === 0) empty.push(page.index);
    else if (meaningful < MIN_PAGE_CHARS) weak.push(page.index);
  }

  const ocr = [...empty, ...weak].sort((a, b) => a - b);

  return {
    // Pages with nothing at all.
    empty,
    // Pages with something, but not enough to trust as text.
    weak,
    // The only pages OCR would ever be asked to read.
    ocr,
    status: ocr.length ? 'needs-ocr' : 'done',
    minPageChars: MIN_PAGE_CHARS,
  };
}
