// R2 + background parse: the path for work that should not sit inside a request.
//
// An object lands in the bucket and this Worker parses it after the response is sent
// (ctx.waitUntil from /api/upload), so the caller stops waiting at "queued" and polls the
// answer instead. The bucket's object-create rule still feeds survey-jobs for objects
// written straight into R2, and that queue's one consumer is diff, not this Worker.
//
// The text-layer check is the cheap gate: pages with text never need OCR, so only the
// pages that come back empty are candidates for it later. The reading itself happens in
// the visitor's browser (see src/ocr.js); this file only merges the text that comes back,
// because the answer lives here and the report must keep its shape.

import { scanPages } from '../src/ocr-gate.js';
import { surveyAny } from '../src/ingest.js';
import { mergeOcrText } from '../src/ocr-merge.js';
import taxonomy from '../src/taxonomy.json';
import grammar from '../src/grammar.json';

export const ANSWER_SUFFIX = '.survey.json';

export { MIN_PAGE_CHARS } from '../src/ocr-gate.js';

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
  // Keys are content-addressed, so the original filename lives in metadata. Falling back
  // to the key keeps objects written before that change surveyable.
  const name = object.customMetadata?.name || nameOf(key);
  // The parsers can transfer the buffer to their worker, detaching it, so take the size
  // from R2 rather than reading data.byteLength after the parse.
  const bytes = object.size ?? data.byteLength;

  const report = await surveyAny(data, { name, taxonomy, grammar });

  return { report, bytes, name };
}

// One writer for every path: the queue, a re-parse for OCR, anything added later. The
// answer's metadata is what /api/jobs reads, so it is written here and nowhere else.
export async function storeAnswer(env, key, { report, bytes, name, started = Date.now() }) {
  const { empty, weak, ocr, review, status } = scanPages(report);

  // A report carries its text as a non-enumerable property: JSON reports stay small, and
  // the engine can still slice it. That means JSON.stringify(report) drops it — which is
  // exactly what a stored answer is. Keeping it here is what lets ?key= extraction return
  // the text of a unit instead of a range and a null.
  const text = typeof report.text === 'string' ? report.text : null;

  const answer = {
    ok: true,
    key,
    name,
    status,
    bytes,
    ms: Date.now() - started,
    // The decision, stated instead of implied: these pages are the only ones OCR would
    // ever be asked to read, so a file with a full text layer costs nothing extra.
    emptyPages: empty,
    weakPages: weak,
    ocrPages: ocr,
    reviewPages: review,
    text,
    report,
  };

  await env.BUCKET.put(answerKey(key), JSON.stringify(answer), {
    httpMetadata: { contentType: 'application/json; charset=utf-8' },
    customMetadata: { status, ok: 'true', ms: String(answer.ms), name },
  });

  return answer;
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
    const { report, bytes, name } = await surveyObject(env, key);
    return await storeAnswer(env, key, { report, bytes, name, started });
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
      customMetadata: {
        status: 'failed',
        ok: 'false',
        ms: String(answer.ms),
        error: answer.error.slice(0, 900),
      },
    });
    throw error;
  }
}

// OCR was read in a browser; this puts the text into the stored answer. The report keeps
// its shape and the gate is re-run, so a page that was weak becomes complete.
export async function ocrAnswer(env, key, texts, engine = null) {
  const started = Date.now();
  const { report, bytes, name } = await surveyObject(env, key);

  if (!report.pdf) throw new Error('OCR text can only be merged into a PDF');
  if (typeof report.text !== 'string') throw new Error('no extracted text to merge into: survey the PDF again');

  const merged = mergeOcrText(report, texts, { path: name, taxonomy, grammar });
  if (engine) merged.pdf.ocrSource = engine;

  return storeAnswer(env, key, { report: merged, bytes, name, started });
}

export async function readAnswer(env, key) {
  const object = await env.BUCKET.get(answerKey(key));
  if (!object) return null;
  return JSON.parse(await object.text());
}
