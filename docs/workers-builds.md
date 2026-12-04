# Workers Builds: why a pull request's build check is red

Written 2026-12-04, after PR #1. Keep this file until the upstream issue is closed — see
"Deleting this file" at the end.

## Symptom

A pull request carries one failing check, `Workers Builds: foundry` (Cloudflare Workers &
Pages app), while on the same commit:

- `.github/workflows/test.yml` passes (install, diffops gate, fixtures, worker syntax, both builds), and
- a push of the same tree to `main` builds and deploys cleanly.

The failing build's deploy step stops at wrangler's worker-identity check with:

```
✘ [ERROR] The name in your wrangler.json file (foundry) must match the name of your
  Worker. Please update the name field in your wrangler.json file.
```

`wrangler.jsonc` is not wrong. The name is not the problem, and changing it will not help.

(The message above is quoted from the upstream report; this repository's build log itself is
only readable from the Cloudflare dashboard, which needs an account sign-in.)

## Cause

Every Worker has a `script_tag`. On a **non-production branch** build, Workers Builds passes
`WRANGLER_CI_MATCH_TAG` a script tag that belongs to **no Worker in the account**, so
wrangler's `verifyWorkerMatchesCITag` fetches the Worker's real tag, never matches it, and
refuses before any upload happens. Production builds receive the real tag, which is exactly
why `main` succeeds with an identical config.

The build command itself completes; only this identity check refuses.

Filed upstream as [cloudflare/workers-sdk#15682](https://github.com/cloudflare/workers-sdk/issues/15682)
("Workers Builds: non-production branch builds pass a WRANGLER_CI_MATCH_TAG that belongs to no
Worker, so every preview deploy fails"), reported against wrangler 4.97.0 and confirmed by a
second account on wrangler 4.139.0 with a plain `wrangler.jsonc` and an assets-only Worker — so
it is not specific to a framework, a redirected config, or this repository.

## Fix

This is a setting on the Cloudflare project, not a file in this repository, so no commit can
apply it. In the Cloudflare dashboard, for the `foundry` Worker:

**Settings → Build → Branch control → non-production / Preview command:**

```
env -u WRANGLER_CI_MATCH_TAG npx wrangler versions upload
```

With the variable absent, wrangler skips the identity check and the branch uploads a version,
printing a Version URL. `npx wrangler preview` is the alternative now that Workers Previews are
generally available.

Until that command is set, every pull request will carry that one red check even when the
change is good. It is safe to merge on the code checks; `main` is unaffected.

## Telling this apart from a real regression

- `differential gates` green on the same commit → the code and its gates are fine.
- The failure names the identity check above, rather than a compile, upload, binding or
  migration error → this defect, not the change under review.
- A push of the same tree to `main` deploys → the config is fine; only branch builds are hit.

> 2026-12-04: PR #1 (`fix/select-kind-group-tokens`) showed exactly this, merged on the green
> code checks, and the resulting `main` build deployed (Version ID `9a72764b`).

## Deleting this file

Delete it when the upstream issue is closed and a branch build passes without the `env -u`
prefix. Leaving it after that would point the next reader at a workaround that is no longer
needed.
