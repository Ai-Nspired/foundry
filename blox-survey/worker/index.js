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
import { pdfLib } from './pdf-runtime.js';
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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    if (url.pathname === '/api/health') {
      return json({ ok: true, service: 'survey', version: VERSION, accepts: ['pdf', 'text', 'code', 'json', 'markdown'], maxBytes: MAX_BYTES });
    }

    if (url.pathname !== '/api/survey') return json({ error: 'not found', paths: ['/api/health', '/api/survey'] }, 404);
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
        ? await surveyPdf(data, { path: name, taxonomy, grammar, lib: pdfLib() })
        : survey(new TextDecoder('utf-8').decode(data), { path: name, taxonomy, grammar });

      return json({ ok: true, report });
    } catch (e) {
      return json({ ok: false, error: String((e && e.message) || e), path: name }, 500);
    }
  },
};
