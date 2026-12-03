// The published surface for the differential-operations core.
//
// The full deployment (`wrangler.jsonc`) binds R2, D1, a KV store, a queue and three service
// authorities. Sites does not attach those, and this Worker does not pretend it does. What
// it publishes is the part that is pure and complete on its own:
//
//   two snapshots in → steps from the closed vocabulary, residue, replay verdict out.
//
// Everything that is not /api/* is handed to the static assets, which is the survey page
// itself — the same engine, running in the browser, no server in the loop.
//
// The input is a survey report, a snapshot, or a bare claim array, because that is the seam
// the disc reader will meet: it has claims in frames and needs no survey to hand them over.

import { diffOps, describeDomains, diffDigest } from '../foundry/src/diffops.js';
import { textSteps } from '../foundry/src/ripple.js';
import { NAMES, STEPS } from '../foundry/src/names.js';
import { DOMAINS } from '../foundry/src/diffops.js';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type',
};

const json = (body, status = 200) =>
  new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS },
  });

const text = (body, status = 200) =>
  new Response(body, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...CORS },
  });

const fail = (code, error, status = 400) => json({ ok: false, code, error }, status);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    if (url.pathname === '/api/health') {
      return json({
        ok: true,
        service: 'diffops',
        publishing: 'sites: pure core only — no bucket, ledger, queue or authorities',
        domains: describeDomains(),
        vocabulary: { names: NAMES, steps: STEPS },
      });
    }

    if (url.pathname === '/api/vocabulary') {
      return json({ ok: true, names: NAMES, steps: STEPS, domains: DOMAINS });
    }

    if (url.pathname === '/api/diffops' || url.pathname === '/api/diff') {
      if (request.method !== 'POST') return fail('E_METHOD', 'POST two snapshots', 405);
      if (!env || typeof env.ASSETS?.fetch !== 'function') {
        // Only reachable if the binding is missing; the API does not depend on the assets.
      }

      let body;
      try {
        body = await request.json();
      } catch (error) {
        return fail('E_JSON', 'body must be JSON');
      }

      const origin = body?.origin ?? body?.a ?? null;
      const destination = body?.destination ?? body?.b ?? null;
      if (!origin || !destination) return fail('E_INPUT', 'origin and destination are required');

      try {
        const limit = Number(url.searchParams.get('limit'));
        const result = diffOps(origin, destination, {
          limit: Number.isFinite(limit) && limit > 0 ? limit : 1000,
          domain: body?.domain === 'audio' ? 'audio' : 'text',
          unit: typeof body?.unit === 'string' ? body.unit : null,
          sourceIds: [body?.sourceIds?.[0] ?? null, body?.sourceIds?.[1] ?? null],
        });

        if ((request.headers.get('accept') ?? '').includes('text/plain')) {
          const proof = result.proof ?? {};
          return text(
            textSteps(result) +
              `replay ${proof.reproduction?.reproduced ? 'PASS' : 'FAIL'} · digest ${diffDigest(result)}\n`,
          );
        }

        return json({ ok: true, diff: result, digest: diffDigest(result) });
      } catch (error) {
        return fail('E_DIFFOPS', String((error && error.message) || error), 400);
      }
    }

    return env.ASSETS.fetch(request);
  },
};
