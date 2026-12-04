// PDF text extraction, in one place, for the browser, the CLI and the Worker.
//
// unpdf runs as-is in all three, so there is no second implementation and no vendored
// worker bundle. In the page it resolves through the import map in index.html; in Node it
// resolves from node_modules; in the Worker it is bundled.
//
// Beside the text, the page layout is measured: where each text item starts, clustered into
// columns. A two-column appeal reads as interleaved lines if extraction ignores that, so
// the survey states it as a fact about the page instead of leaving it to be discovered
// after the text has already been scrambled.

import { extractText, getDocumentProxy } from 'unpdf';

function clean(text) {
  return String(text ?? '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n');
}

// Left edges, clustered. Two things are deliberately conservative: clusters closer than
// 12% of the page width are merged (that is an indent, not a column), and a cluster only
// counts if it holds at least 15% of the page's items and three items outright.
export function columnStats(items, pageWidth) {
  const xs = items
    .filter((item) => item && typeof item.str === 'string' && item.str.trim())
    .map((item) => (Array.isArray(item.transform) ? item.transform[4] : NaN))
    .filter((x) => Number.isFinite(x))
    .sort((a, b) => a - b);

  if (xs.length < 8) return { columns: 1, confidence: 0.2, gap: 0, share: 1, items: xs.length };

  const tol = Math.max(6, pageWidth * 0.02);
  const clusters = [];
  for (const x of xs) {
    const last = clusters[clusters.length - 1];
    if (last && x - last.max <= tol) {
      last.max = x;
      last.n += 1;
    } else {
      clusters.push({ min: x, max: x, n: 1 });
    }
  }

  const merged = [];
  for (const cluster of clusters) {
    const last = merged[merged.length - 1];
    if (last && cluster.min - last.max < pageWidth * 0.12) {
      last.max = cluster.max;
      last.n += cluster.n;
    } else {
      merged.push({ ...cluster });
    }
  }

  const significant = merged.filter((cluster) => cluster.n >= Math.max(3, xs.length * 0.15));
  const columns = Math.max(1, Math.min(3, significant.length));

  const gaps = [];
  for (let i = 1; i < significant.length; i += 1) {
    gaps.push(significant[i].min - significant[i - 1].max);
  }

  const gap = gaps.length ? Math.min(...gaps) : 0;
  const share = significant.length
    ? Math.min(...significant.map((cluster) => cluster.n)) / xs.length
    : 1;

  const confidence = columns === 1
    ? 0.5
    : Math.max(0, Math.min(1, Math.min(1, gap / (pageWidth * 0.25)) * Math.min(1, share / 0.25)));

  return {
    columns,
    confidence: Number(confidence.toFixed(2)),
    gap: Math.round(gap),
    share: Number(share.toFixed(2)),
    items: xs.length,
  };
}

// A second pass over the pages, only for geometry. Failure here must not fail the survey:
// a PDF with an odd text layer still has text.
async function pageLayouts(pdf, totalPages) {
  const pages = [];
  try {
    for (let i = 1; i <= totalPages; i += 1) {
      const page = await pdf.getPage(i);
      const width = page.getViewport({ scale: 1 }).width || 612;
      const content = await page.getTextContent();
      const stats = columnStats(content.items ?? [], width);
      pages.push({ index: i, width: Math.round(width), ...stats });
    }
  } catch (error) {
    return { pages, columns: null, mixed: false, error: String((error && error.message) || error) };
  }

  const counts = new Map();
  for (const page of pages) counts.set(page.columns, (counts.get(page.columns) ?? 0) + 1);
  const columns = counts.size ? [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0] : null;

  return {
    pages,
    columns,
    mixed: counts.size > 1,
    multiColumnPages: pages.filter((page) => page.columns > 1).map((page) => page.index),
  };
}

// One page text per page, joined the way a reader sees them: a blank line between pages,
// which is what makes the text lexer produce exactly one range per page.
export function joinPages(pageTexts, layout = null) {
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
      // Null when the layout pass did not run (OCR merges text without re-reading layout).
      columns: layout?.pages?.[i]?.columns ?? null,
      columnConfidence: layout?.pages?.[i]?.confidence ?? null,
    });

    if (i < pageTexts.length - 1) text += '\n\n';
  });

  return { text, pages, pageCount: pageTexts.length, layout };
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

  const layout = await pageLayouts(pdf, totalPages);
  return joinPages(pageTexts, layout);
}
