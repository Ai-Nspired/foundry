// The text reader: a survey report becomes claims.
//
// This is the only file in the instrument that knows what a report is — records, tree,
// selftest, taxonomy stamps. WEAVE does not, RIPPLE does not, and the core is therefore
// portable: the disc supplies its own reader and nothing above this line changes.
//
// Two facts are kept apart, because collapsing them is what made every edit look like a
// replaced source (§9.3):
//
//   source — the container the evidence lives in. A document answers to its path; two
//            pasted texts with no path are versions of one unnamed subject.
//   digest — which state of that container this is.
//
// A claim's path is its ancestor kinds, excluding itself: where it sits, not what it is.

import { claim } from '../../lib/diffops/weave.js';

export function source(report) {
  return Object.freeze({
    id: report?.path ? `path:${report.path}` : 'subject',
    name: report?.name ?? report?.path ?? null,
    digest: report?.selftest?.inputHash ?? null,
    // The instruments that took the snapshot. A comparison across schema versions compares
    // instruments, not states, so each one is recorded rather than inferred later.
    version: report?.version ?? null,
    taxonomyVersion: report?.taxonomyVersion ?? null,
    grammarVersion: report?.grammarVersion ?? null,
    language: report?.language ?? null,
    unit: report?.tree?.unit ?? report?.records?.[0]?.unit ?? null,
    bytes: report?.bytes ?? null,
    ranges: report?.ranges ?? null,
    roundTrip: report?.selftest?.pass ?? null,
  });
}

// Ancestor chain by index, walked once: containment is recursive and re-deriving it per claim
// would be quadratic for nothing.
function chain(tree) {
  const nodes = new Map((tree?.nodes ?? []).map((node) => [node.index, node]));
  const memo = new Map();

  const up = (index, seen) => {
    if (memo.has(index)) return memo.get(index);
    const node = nodes.get(index);
    if (!node || !node.parent || seen.has(node.parent)) return [];
    seen.add(index);
    const parents = up(node.parent, seen);
    const list = [...parents, index];
    memo.set(index, list);
    return list;
  };

  return (index) => up(index, new Set());
}

// A report's records, in the core's claim shape. `hash` is already the instrument's digest of
// the span; this function does not re-hash anything.
export function claims(report) {
  const records = report?.records ?? [];
  const byIndex = new Map(records.map((record) => [record.index, record]));
  const ancestors = chain(report?.tree);
  const id = source(report).id;

  return records.map((record) => claim({
    source: id,
    start: record.start,
    end: record.end,
    kind: record.kind ?? null,
    hash: record.hash ?? null,
    path: ancestors(record.index)
      .slice(0, -1)
      .map((index) => byIndex.get(index)?.kind ?? '∅'),
  }));
}
