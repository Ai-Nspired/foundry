// Generic AST walk. No grammar knowledge: it descends every object/array field of a
// node that carries a string `type`, which is enough for ESTree-shaped trees.

const SKIP = new Set(['start', 'end', 'loc', 'range', 'type']);

export function walk(node, visit, parent = null, key = null) {
  if (!node || typeof node !== 'object') return;

  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit, parent, key);
    return;
  }

  if (typeof node.type !== 'string') return;

  visit(node, parent, key);

  for (const k of Object.keys(node)) {
    if (SKIP.has(k)) continue;
    const v = node[k];
    if (v && typeof v === 'object') walk(v, visit, node, k);
  }
}
