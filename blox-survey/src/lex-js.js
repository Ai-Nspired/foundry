// JS front end: acorn for tokens + AST, both carrying byte offsets.
// Modules are tried first, then scripts, because a bare `import` fails in script mode
// and a bare top-level `await` is legal in neither unless module.

import * as acorn from '../vendor/acorn.mjs';

export function parseJs(source) {
  const tokens = [];
  const comments = [];
  const base = {
    ecmaVersion: 'latest',
    allowHashBang: true,
    allowAwaitOutsideFunction: true,
    onToken: (t) => tokens.push({ type: t.type.label, value: t.value, start: t.start, end: t.end }),
    onComment: (block, text, start, end) =>
      comments.push({ type: block ? 'Block' : 'Line', start, end }),
  };

  let lastError = null;
  let moduleError = null;

  for (const sourceType of ['module', 'script']) {
    tokens.length = 0;
    comments.length = 0;
    try {
      const ast = acorn.parse(source, { ...base, sourceType });
      return { ast, tokens, comments, sourceType, error: null };
    } catch (e) {
      const failure = { message: e.message, pos: typeof e.pos === 'number' ? e.pos : null };
      // acorn reports one error per attempt; keep the first (module) failure, it is
      // usually the more informative one for modern code. The script attempt always
      // fails at the first `import`, wherever the real fault is, so it is only the
      // fallback for a source that failed in neither mode for a reason it can state.
      if (!moduleError) moduleError = failure;
      lastError = failure;
    }
  }

  return { ast: null, tokens, comments, sourceType: null, error: moduleError ?? lastError };
}
