// The differential-operations gate.
//
// Every case is one claim from the specification made checkable: a move is not a drop plus an
// invention, a duplicate import is spurious, a vanished container is silent drift, and the
// derived sequence reproduces the destination when replayed. Nothing is asserted that the
// core does not do; if a case fails, the derivation is wrong, not the test.
//
// Runs against lib/diffops — the app's engine — not against a copy inside the instrument.
// No dependencies, no network, no model. Run: node foundry/scripts/checkdiffops.mjs

import { readFileSync } from 'node:fs';

import { diffops, assess, snapshot } from '../../lib/diffops/diffops.js';
import { NAMES, STEPS, tally, verb } from '../../lib/diffops/names.js';
import { buildPlan } from '../src/plan.js';
import { read } from '../reader.js';

let pass = 0;
const failures = [];
const is = (ok, label, detail = '') => {
  if (ok) pass += 1;
  else failures.push(`${label}${detail ? ` — ${detail}` : ''}`);
};

const c = (start, end, hash, path = [], source = 'doc', kind = 'p') => ({ source, start, end, kind, hash, path });
const doc = (list, { unit = 'char', sources = [{ id: 'doc', digest: 'v1' }], domain = 'text' } = {}) =>
  ({ claims: list, sources, unit, domain });

// 1 — nothing happened
{
  const r = await diffops(doc([c(0, 5, 'A'), c(7, 12, 'B')]), doc([c(0, 5, 'A'), c(7, 12, 'B')], { sources: [{ id: 'doc', digest: 'v2' }] }));
  is(r.counts.carriedfrwrd === 2, 'identical: both carried forward', JSON.stringify(r.counts));
  is(r.counts.justifiedfrctn === 1, 'identical: accounted share is 1', String(r.counts.justifiedfrctn));
  is(r.exact === true, 'identical: exact');
  is(r.proof.reproduction.reproduced === true, 'identical: replay reproduces');
  is(r.proof.irredundance.redundant.length === 0, 'identical: nothing redundant');
  is(r.steps.every((s) => s.step === 'keep'), 'identical: keep is emitted per §9.2');
}

// 2 — a move is not a drop plus an invention
{
  const r = await diffops(doc([c(0, 5, 'A'), c(7, 12, 'B')]), doc([c(0, 5, 'Z'), c(7, 12, 'A'), c(14, 19, 'B')]));
  is(r.counts.relocated === 2, 'shifted: two claims moved', JSON.stringify(r.counts));
  is(r.counts.justifiednnvtn === 1, 'shifted: one new claim', JSON.stringify(r.counts));
  is(r.counts.reconsideredrtnd === 0, 'shifted: not read as reconsidered', JSON.stringify(r.counts));
  is(r.proof.reproduction.reproduced === true, 'shifted: replay reproduces');
  const moved = r.steps.filter((s) => s.name === 'relocated');
  is(moved.every((s) => s.from && s.to && s.from.start !== s.to.start), 'shifted: each carries both spans');
}

// 3 — reconsidered and retained (same span, new content)
{
  const r = await diffops(doc([c(0, 5, 'A')]), doc([c(0, 5, 'B')]));
  is(r.counts.reconsideredrtnd === 1, 'reconsidered: one claim', JSON.stringify(r.counts));
  is(r.steps[0].step === 'swap', 'reconsidered: replays as swap', r.steps[0].step);
  is(r.proof.reproduction.reproduced === true, 'reconsidered: replay reproduces');
}

// 4 — spurious innovation
{
  const r = await diffops(doc([c(0, 5, 'A')]), doc([c(0, 5, 'A'), c(7, 12, 'A')]));
  is(r.counts.spuriousnnvtn === 1, 'duplicate: spurious', JSON.stringify(r.counts));
  is(r.residual.unaccounted === 1, 'duplicate: counted as unaccounted');
}

// 5 — justified drop
{
  const r = await diffops(doc([c(0, 5, 'A'), c(7, 12, 'B')]), doc([c(0, 5, 'A')]));
  is(r.counts.justifieddrp === 1, 'drop: justified', JSON.stringify(r.counts));
  is(r.counts.silentdrft === 0, 'drop: not silent drift');
  is(r.counts.monotonevdnc === false, 'drop: evidence did not only accumulate');
}

// 6 — silent drift: the container the claim cited is gone
{
  const r = await diffops(
    doc([c(0, 5, 'A')]),
    doc([c(0, 5, 'Q', [], 'other')], { sources: [{ id: 'other', digest: 'x' }] }),
  );
  is(r.counts.silentdrft === 1, 'drift: silent', JSON.stringify(r.counts));
  is(r.counts.justifieddrp === 0, 'drift: none called justified');
}

// 7 — stale carryover replays as swap, no sixth verb
{
  const r = await diffops(doc([c(0, 5, 'A', ['section'])]), doc([c(0, 5, 'A', ['appendix'])]));
  is(r.counts.stalecrrvr === 1, 'stale: carried into a changed container', JSON.stringify(r.counts));
  is(r.steps[0].step === 'swap', 'stale: replays as swap', r.steps[0].step);
  is(r.residual.approximate === true, 'stale: result marked approximate');
  is(r.proof.reproduction.reproduced === true, 'stale: replay reproduces');
}

// 8 — two claims can share a span; neither may be invented or dropped for it
{
  const r = await diffops(
    doc([c(0, 5, 'A'), c(0, 5, 'A')]),
    doc([c(0, 5, 'A'), c(0, 5, 'A')]),
  );
  is(r.counts.carriedfrwrd === 2, 'shared span: both carried', JSON.stringify(r.counts));
  is(r.counts.justifiednnvtn === 0 && r.counts.justifieddrp === 0, 'shared span: no false drop plus invention', JSON.stringify(r.counts));
  is(r.exact === true, 'shared span: exact');
  is(r.proof.reproduction.reproduced === true, 'shared span: replay reproduces');
}

// 9 — a move between two same-kind siblings is a move, not "nothing happened"
{
  const r = await diffops(doc([c(0, 5, 'A', ['row#0'])]), doc([c(0, 5, 'A', ['row#1'])]));
  is(r.counts.stalecrrvr === 1, 'sibling move: detected as stale carryover', JSON.stringify(r.counts));
  is(r.counts.carriedfrwrd === 0, 'sibling move: not called carried forward', JSON.stringify(r.counts));
  is(r.proof.reproduction.reproduced === true, 'sibling move: replay reproduces');
}

// 10 — equality is measured over the whole pair, never the returned prefix
{
  const r = await assess(
    doc([c(0, 5, 'A'), c(7, 12, 'B'), c(14, 19, 'C')]),
    doc([c(0, 5, 'A'), c(7, 12, 'B'), c(14, 19, 'Z')]),
    { limit: 1 },
  );
  is(r.exact === false, 'prefix: exact is false when the whole pair differs', String(r.exact));
  is(r.cut === true, 'prefix: the answer says it was cut', String(r.cut));
  is(r.steps.length === 1, 'prefix: only the limit is returned', String(r.steps.length));
}

// 11 — the same evidence is the same state, whatever order it arrived in
{
  const a = await snapshot([c(0, 5, 'A'), c(7, 12, 'B')]);
  const b = await snapshot([c(7, 12, 'B'), c(0, 5, 'A')]);
  is(a.digest === b.digest, 'order: digest does not depend on the reader’s order', a.digest);
  const one = await assess(doc([c(0, 5, 'A'), c(7, 12, 'B')]), doc([c(0, 5, 'A')]));
  const two = await assess(doc([c(7, 12, 'B'), c(0, 5, 'A')]), doc([c(0, 5, 'A')]));
  is(JSON.stringify(one.counts) === JSON.stringify(two.counts), 'order: same counts for the same pair');
}

// 12 — the disc seam: frames, PCM digests, same vocabulary
{
  const disc = (list, digest) => ({ claims: list, sources: [{ id: 'disc:1', digest }], unit: 'frame', domain: 'disc' });
  const take = (start, end, hash) => ({ source: 'disc:1', start, end, kind: 'take', hash });
  const r = await diffops(
    disc([take(0, 44100, 'pcm-a'), take(44100, 88200, 'pcm-b')], 'v1'),
    disc([take(0, 44100, 'pcm-a'), take(44100, 88200, 'pcm-c')], 'v2'),
    { domain: 'disc' },
  );
  is(r.unit === 'frame', 'disc: unit is frames', String(r.unit));
  is(r.counts.carriedfrwrd === 1 && r.counts.reconsideredrtnd === 1, 'disc: same vocabulary', JSON.stringify(r.counts));
  is(r.proof.reproduction.reproduced === true, 'disc: replay reproduces in frames');

  const grown = await diffops(
    disc([take(0, 44100, 'pcm-a'), take(44100, 88200, 'pcm-b')], 'v1'),
    disc([take(0, 44100, 'pcm-a'), take(44100, 132300, 'pcm-c')], 'v2'),
    { domain: 'disc' },
  );
  is(grown.counts.justifiednnvtn === 1 && grown.counts.justifieddrp === 1, 'disc: a grown take is a drop and an add', JSON.stringify(grown.counts));
}

// 13 — the core refuses material by name
{
  let said = '';
  try {
    await diffops({ records: [] }, { records: [] });
  } catch (error) {
    said = String(error.message);
  }
  is(/reader/.test(said), 'boundary: material must pass through its reader', said);
}

// 14 — irredundance is claimed over operation steps, and says so
{
  const r = await diffops(doc([c(0, 5, 'A')]), doc([c(0, 5, 'A'), c(7, 12, 'B')]));
  is(r.proof.irredundance.basis === 'operation steps', 'irredundance: basis stated', r.proof.irredundance.basis);
  is(r.proof.irredundance.checked === r.steps.filter((s) => s.step !== 'keep').length, 'irredundance: every operation tested');
  is(r.proof.irredundance.redundant.length === 0, 'irredundance: none redundant', JSON.stringify(r.proof.irredundance.redundant));
}

// 15 — the vocabulary is closed and five verbs wide
{
  is(NAMES.length === 10, 'names: ten, closed');
  is(STEPS.length === 5, 'steps: five', STEPS.join(','));
  is(verb('stalecrrvr') === 'swap', 'steps: stale carryover is a swap');
  is(tally([]).justifiednnvtn === 0, 'names: absent names still report zero');
}

// 16 — the fresh text reader: material becomes claims, and a block that moved is a move
{
  const left = await read('alpha\n\nbravo\n', { name: 'note.md' });
  const right = await read('zero!\n\nalpha\n\nbravo\n', { name: 'note.md' });
  is(left.claims.length === 2, 'reader: two blocks', String(left.claims.length));
  is(right.claims.length === 3, 'reader: three blocks', String(right.claims.length));
  is(left.sources[0].id === right.sources[0].id, 'reader: one document, two versions');

  const r = await diffops(
    { claims: left.claims, sources: left.sources },
    { claims: right.claims, sources: right.sources },
  );
  is(r.counts.relocated === 2, 'reader: both blocks moved', JSON.stringify(r.counts));
  is(r.counts.justifiednnvtn === 1, 'reader: one block added', JSON.stringify(r.counts));
  is(r.exact === false, 'reader: the two texts are not equal');
  is(r.proof.reproduction.reproduced === true, 'reader: replay reproduces the later text');
}

// 17 — the reader on the same text twice is the same state
{
  const one = await read('the same text\n', { name: 'a.txt' });
  const two = await read('the same text\n', { name: 'a.txt' });
  const r = await diffops({ claims: one.claims, sources: one.sources }, { claims: two.claims, sources: two.sources });
  is(r.exact === true, 'reader: identical text is exact');
  is(r.counts.carriedfrwrd === 1, 'reader: one block carried', JSON.stringify(r.counts));
}

// 18 — selection tokens: `kind:` and `group:` name their namespace, and the bare name is the
// same token. This is the drift it guards: /api/health advertised the prefixes while the parser
// only matched a bare name, so `?select=kind:text.block` failed E_SELECT and `?select=text.block`
// worked. Both are now the same selection, and the document is read here to stay in step.
{
  const report = {
    kinds: { 'md.block': 3 },
    records: [
      { index: 1, start: 0, end: 10, kind: 'md.block', group: 'content', hash: 'a' },
      { index: 2, start: 10, end: 20, kind: 'md.heading', group: 'structure', hash: 'b' },
      { index: 3, start: 20, end: 30, kind: 'md.block', group: 'content', hash: 'c' },
    ],
    tree: { nodes: [{ index: 1, depth: 0 }, { index: 2, depth: 1 }, { index: 3, depth: 0 }] },
  };
  const units = (spec) => JSON.stringify(buildPlan(report, spec).units.map((unit) => unit.index));
  const unknown = (spec) => JSON.stringify(buildPlan(report, spec).selection.unknown);

  is(units('kind:md.block') === '[1,3]', 'select: kind: names the kind', units('kind:md.block'));
  is(units('group:content') === '[1,3]', 'select: group: names the group', units('group:content'));
  is(units('kind:md.block') === units('md.block'), 'select: the bare name is the same token', units('md.block'));
  is(units('group:content') === units('content'), 'select: the bare group is the same token', units('content'));
  is(units('KIND:MD.BLOCK') === '[1,3]', 'select: a prefixed token folds case like a bare one', units('KIND:MD.BLOCK'));
  is(units('group:structure') === '[2]', 'select: a group selects only its own records', units('group:structure'));
  is(units('all,-kind:md.block') === '[2]', 'select: a prefixed token negates', units('all,-kind:md.block'));
  is(unknown('kind:nope') === '["kind:nope"]', 'select: a miss is reported against the kind namespace', unknown('kind:nope'));
  is(unknown('group:md.block') === '["group:md.block"]', 'select: a kind is not accepted as a group', unknown('group:md.block'));
  is(units('#2') === '[2]' && units('#1-3') === '[1,2,3]', 'select: record numbers still select');

  const health = readFileSync(new URL('../worker/index.js', import.meta.url), 'utf8');
  is(/tokens: \['kind:NAME', 'group:NAME'/.test(health), 'health: the document advertises the form the parser takes');
}

console.log(`diffops: ${pass} passed, ${failures.length} failed`);
for (const failure of failures) console.log(`  FAIL ${failure}`);
process.exit(failures.length ? 1 : 0);
