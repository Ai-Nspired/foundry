// The published surface for the differential-operations core. §4.1, §5.3.
//
// DIFF is the component that contains WEAVE and RIPPLE, and "diffops" is the combined
// capability they provide; both are spelled that way in this file. The full deployment
// (`wrangler.jsonc`) binds R2, D1, a KV store, a queue and the service authorities. Sites
// attaches none of those, and this Worker does not pretend otherwise. What it publishes is
// the part that is complete on its own:
//
//   two snapshots in → steps from the closed vocabulary, residual, replay verdict out.
//
// DIFF does not judge the destination (§4.1, §4.8), so nothing here ranks one.
//
// Everything that is not /api/* is handed to the static assets, which is the survey page
// itself — the same engine, running in the browser, no server in the loop (§11.4).
//
// The input is a snapshot, a report, or a bare claim array, because that is the seam a disc
// reader meets: it has claims in frames and needs no survey to hand them over (§8.4).
//
// It imports `lib/diffops` — the one core. The `foundry/src` copy these imports used to name
// was deleted in 008931a, which left this entry point unbuildable; there is no second engine.

import { diffops, domains } from '../lib/diffops/diffops.js';
import { lines } from '../lib/diffops/ripple.js';
import { NAMES, STEPS, MEASURES } from '../lib/diffops/names.js';
import { digest } from '../lib/diffops/canon.js';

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

// A domain the core does not state is not accepted: the core supplies no reader for one
// (§9.3), so inventing a name here would publish a domain nothing can measure.
const domainOf = (value) => (domains.some((entry) => entry.name === value) ? value : null);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    if (url.pathname === '/api/health') {
      return json({
        ok: true,
        service: 'diffops',
        publishing: 'sites: pure core only — no bucket, ledger, queue or authorities',
        domains,
        vocabulary: { names: NAMES, steps: STEPS, measures: MEASURES },
      });
    }

    if (url.pathname === '/api/vocabulary') {
      return json({ ok: true, names: NAMES, steps: STEPS, measures: MEASURES, domains });
    }

    if (url.pathname === '/api/diffops' || url.pathname === '/api/diff') {
      if (request.method !== 'POST') return fail('E_METHOD', 'POST two snapshots', 405);

      let body;
      try {
        body = await request.json();
      } catch (error) {
        return fail('E_JSON', 'body must be JSON');
      }

      const origin = body?.origin ?? body?.a ?? null;
      const destination = body?.destination ?? body?.b ?? null;
      if (!origin || !destination) return fail('E_INPUT', 'origin and destination are required');

      const stated = typeof body?.domain === 'string' ? body.domain : 'text';
      const domain = domainOf(stated);
      if (!domain) {
        return fail('E_DOMAIN', `unknown domain: ${stated}`, 400);
      }

      try {
        const limit = Number(url.searchParams.get('limit'));
        // diffops is asynchronous: WEAVE digests, RIPPLE walks, dspps replays. Awaiting it is
        // the difference between publishing a result and publishing a promise.
        const result = await diffops(origin, destination, {
          limit: Number.isFinite(limit) && limit > 0 ? limit : 1000,
          domain,
          unit: typeof body?.unit === 'string' ? body.unit : null,
        });
        // Named for what it is: a digest of this result, not `fingerprint`, which the core
        // already uses for a snapshot's claim list (canon.js:76).
        const contentDigest = await digest(result);

        if ((request.headers.get('accept') ?? '').includes('text/plain')) {
          const proof = result.proof ?? {};
          return text(
            lines(result) +
              `replay ${proof.reproduction?.reproduced ? 'PASS' : 'FAIL'} · digest ${contentDigest}\n`,
          );
        }

        return json({ ok: true, diff: result, digest: contentDigest });
      } catch (error) {
        return fail('E_DIFFOPS', String((error && error.message) || error), 400);
      }
    }

    return env.ASSETS.fetch(request);
  },
};
