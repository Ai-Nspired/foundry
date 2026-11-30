// POST /api/survey — the programmatic door.
//
// Same engine as the page and the CLI: the only difference is where the bytes come from.
// Anything that is not /api/* is handed straight to the static assets, so a visitor
// reading the page costs no Worker invocation.
//
//   curl --data-binary @file.pdf \
//     'https://<host>/api/survey?name=file.pdf' | jq .report.pdf

import { survey, VERSION } from '../src/survey.js';
import { surveyPdf, looksLikePdf } from '../src/pdf.js';
import { surveyDocx, looksLikeDocx } from '../src/docx.js';
import { processKey, readAnswer, isJob } from './pipeline.js';
import { scanPages } from '../src/ocr-gate.js';
import taxonomy from '../src/taxonomy.json';
import grammar from '../src/grammar.json';

const MAX_BYTES = 10 * 1024 * 1024;

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type',
};

function json(body, status = 200) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS },
  });
}

// Optional gate. With no SURVEY_TOKEN set the API behaves exactly as before, so nothing
// breaks; set the secret and every write requires `Authorization: Bearer <token>`. Worth
// doing before handing the URL to anything that runs unattended: /api/upload writes into
// the bucket, and an open endpoint is somebody else's storage bill.
function denied(request, env) {
  if (!env.SURVEY_TOKEN) return null;
  const given = (request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  const want = env.SURVEY_TOKEN;
  if (given.length !== want.length) return json({ error: 'unauthorized' }, 401);

  let diff = 0;
  for (let i = 0; i < want.length; i += 1) diff |= given.charCodeAt(i) ^ want.charCodeAt(i);
  return diff === 0 ? null : json({ error: 'unauthorized' }, 401);
}

function safeName(name) {
  return String(name).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'upload';
}

export default {
  // Queue consumer: extraction happens here, off the request path, with retries.
  async queue(batch, env) {
    for (const message of batch.messages) {
      const key = message.body?.object?.key ?? message.body?.key;
      if (!isJob(key)) {
        message.ack();
        continue;
      }
      try {
        await processKey(env, key);
        message.ack();
      } catch {
        // A retry is right here: the failure was transient (R2 read, parse blow-up on a
        // truncated file) and the answer object records the last error either way.
        message.retry();
      }
    }
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    if (url.pathname === '/api/health') {
      return json({
        ok: true,
        service: 'survey',
        version: VERSION,
        accepts: ['pdf', 'text', 'code', 'json', 'markdown'],
        maxBytes: MAX_BYTES,
        auth: Boolean(env.SURVEY_TOKEN),
        routes: {
          'POST /api/survey': 'bytes in, report out, parsed in the request',
          'POST /api/upload': 'bytes in, 202 queued; consumer parses via R2 + Queue',
          'GET /api/result?key=': 'the stored answer for a queued key',
        },
      });
    }

    // Async door: store, enqueue, return immediately. This is the one to use when the
    // caller cannot hold a connection open, and it is what R2 event notifications feed.
    if (url.pathname === '/api/upload') {
      if (request.method !== 'POST') return json({ error: 'POST the file bytes as the request body' }, 405);
      const blocked = denied(request, env);
      if (blocked) return blocked;

      const data = await request.arrayBuffer();
      if (!data.byteLength) return json({ error: 'empty body: send the file bytes' }, 400);
      if (data.byteLength > MAX_BYTES) return json({ error: `body too large: ${data.byteLength} B, limit ${MAX_BYTES} B` }, 413);

      const name = safeName(url.searchParams.get('name') || request.headers.get('x-filename') || 'upload');
      const key = `inbox/${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${name}`;

      await env.BUCKET.put(key, data, {
        httpMetadata: { contentType: 'application/octet-stream' },
        customMetadata: { name, uploadedAt: new Date().toISOString() },
      });

      await env.JOBS.send({ key, name, source: 'api' });

      return json(
        { ok: true, key, status: 'queued', poll: `/api/result?key=${encodeURIComponent(key)}` },
        202,
      );
    }

    // Read back what the consumer produced.
    if (url.pathname === '/api/result') {
      const key = url.searchParams.get('key');
      if (!key) return json({ error: 'pass ?key= exactly as returned by /api/upload' }, 400);

      const answer = await readAnswer(env, key);
      if (answer) return json(answer);

      const source = await env.BUCKET.head(key);
      if (!source) return json({ error: `no such job: ${key}` }, 404);

      return json({ ok: true, key, status: 'queued', note: 'the consumer has not written a result yet' }, 202);
    }

    const guarded = denied(request, env);
    if (guarded) return guarded;

    if (url.pathname !== '/api/survey') return json({ error: 'not found', paths: ['/api/health', '/api/survey', '/api/upload', '/api/result'] }, 404);
    if (request.method !== 'POST') return json({ error: 'POST the file bytes as the request body' }, 405);

    const declared = Number(request.headers.get('content-length') ?? 0);
    if (declared > MAX_BYTES) return json({ error: `body too large: ${declared} B, limit ${MAX_BYTES} B` }, 413);

    let data;
    try {
      data = await request.arrayBuffer();
    } catch (e) {
      return json({ error: `could not read body: ${e.message}` }, 400);
    }

    if (!data.byteLength) return json({ error: 'empty body: send the file bytes' }, 400);
    if (data.byteLength > MAX_BYTES) return json({ error: `body too large: ${data.byteLength} B, limit ${MAX_BYTES} B` }, 413);

    const name = url.searchParams.get('name') || (request.headers.get('x-filename') ?? '') || 'upload';

    try {
      const report = looksLikePdf(data, name)
        ? await surveyPdf(data, { path: name, taxonomy, grammar })
        : looksLikeDocx(data, name)
          ? await surveyDocx(data, { path: name, taxonomy, grammar })
          : survey(new TextDecoder('utf-8').decode(data), { path: name, taxonomy, grammar });

      // Same gate as the queue consumer, so a file surveyed through this door reports the
      // same status, the same pages, and the same OCR decision as one sent through R2.
      const gate = scanPages(report);

      return json({
        ok: true,
        status: gate.status,
        emptyPages: gate.empty,
        weakPages: gate.weak,
        ocrPages: gate.ocr,
        report,
      });
    } catch (e) {
      return json({ ok: false, error: String((e && e.message) || e), path: name }, 500);
    }
  },
};
