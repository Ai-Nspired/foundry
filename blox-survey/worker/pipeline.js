// R2 + Queue: the path for work that should not sit inside a request.
//
// An object lands in the bucket (posted here, or dropped in by anything with an S3 key),
// the bucket's event notification puts a message on the queue, and the consumer does the
// extraction. The caller stops waiting at "queued"; a slow or retried parse costs the
// caller nothing and cannot time out.
//
// The text-layer check is the cheap gate: pages with text never need OCR, so only the
// pages that come back empty are candidates for it later.

import { survey } from '../src/survey.js';
import { surveyPdf, looksLikePdf } from '../src/pdf.js';
import { pdfLib } from './pdf-runtime.js';
import taxonomy from '../src/taxonomy.json';
import grammar from '../src/grammar.json';

export const ANSWER_SUFFIX = '.survey.json';

// The fast text check. A page counts as text only if it carries a real amount of it:
// scanned pages routinely come back with a stray page number or a glyph, so "not empty"
// is not the same as "has a text layer". Pages below this are sent to OCR instead of
// being quietly accepted as read.
export const MIN_PAGE_CHARS = 24;

function scanPages(report) {
  const pages = report.pdf?.pages ?? [];
  const empty = [];
  const weak = [];

  for (const page of pages) {
    const meaningful = page.nonSpace ?? page.chars ?? 0;
    if (meaningful === 0) empty.push(page.index);
    else if (meaningful < MIN_PAGE_CHARS) weak.push(page.index);
  }

  return { empty, weak, ocr: [...empty, ...weak].sort((a, b) => a - b) };
}

export const answerKey = (key) => `${key}${ANSWER_SUFFIX}`;

// An object we wrote is not an object to survey. Without this the consumer would read its
// own output, write another, and never stop.
export function isJob(key) {
  return Boolean(key) && !key.endsWith(ANSWER_SUFFIX);
}

export function nameOf(key) {
  return String(key).split('/').pop() || key;
}

export async function surveyObject(env, key) {
  const object = await env.BUCKET.get(key);
  if (!object) throw new Error(`object not found: ${key}`);

  const data = await object.arrayBuffer();
  const name = nameOf(key);
  // pdf.js transfers the buffer to its worker, detaching it, so take the size from R2
  // rather than reading data.byteLength after the parse.
  const bytes = object.size ?? data.byteLength;

  const report = looksLikePdf(data, name)
    ? await surveyPdf(data, { path: name, taxonomy, grammar, lib: pdfLib() })
    : survey(new TextDecoder('utf-8').decode(data), { path: name, taxonomy, grammar });

  return { report, bytes };
}

export async function processKey(env, key) {
  const started = Date.now();

  // An upload both enqueues explicitly and trips the bucket's object-create rule, so the
  // same key can arrive here twice. A finished answer means the work is done; a failure
  // is deliberately not skipped, because that is what a retry is for.
  try {
    const existing = await readAnswer(env, key);
    if (existing?.ok) return existing;
  } catch {
    // An unreadable answer is not a reason to stop: fall through and write a fresh one.
  }

  try {
    const { report, bytes } = await surveyObject(env, key);
    const { empty, weak, ocr } = scanPages(report);
    const status = ocr.length ? 'needs-ocr' : 'done';

    const answer = {
      ok: true,
      key,
      status,
      bytes,
      ms: Date.now() - started,
      // The decision, stated instead of implied: these pages are the only ones OCR would
      // ever be asked to read, so a file with a full text layer costs nothing extra.
      emptyPages: empty,
      weakPages: weak,
      ocrPages: ocr,
      report,
    };

    await env.BUCKET.put(answerKey(key), JSON.stringify(answer), {
      httpMetadata: { contentType: 'application/json; charset=utf-8' },
    });

    return answer;
  } catch (error) {
    const answer = {
      ok: false,
      key,
      status: 'failed',
      ms: Date.now() - started,
      error: String((error && error.message) || error),
    };
    await env.BUCKET.put(answerKey(key), JSON.stringify(answer), {
      httpMetadata: { contentType: 'application/json; charset=utf-8' },
    });
    throw error;
  }
}

export async function readAnswer(env, key) {
  const object = await env.BUCKET.get(answerKey(key));
  if (!object) return null;
  return JSON.parse(await object.text());
}
