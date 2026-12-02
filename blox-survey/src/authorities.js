// What the survey asks of the authorities it is bound to, and what it writes back.
//
// Truth is not a cache in front of a model. It is the ledger of what is held true and of
// who was allowed to say so: every hit arrives with its layer, whether it was verified,
// which verifier signed it, and what it cites. That record is passed through whole — a
// flattened string would throw away the only part that says what the words are worth.
//
// ARA decides what is presented. When the ledger holds nothing, she is asked what the
// question calls for, with the specimen and Pulse's standing memory beside it — and her
// answer is a decision, never a truth, so it carries layer "none" and verified false.
//
// Pulse's context is Memoria. It is read for standing records only, and written back as a
// candidate a model produced (`model_suggested`, `candidate`); standing memory is his to
// grant, never a parser's. Both authorities get a row in the D1 ledger — one table each —
// so what was decided and what was remembered can be queried instead of inferred.

const TRUTH_READ_TIMEOUT_MS = 4_000;
const TRUTH_WRITE_TIMEOUT_MS = 6_000;
const ARA_TIMEOUT_MS = 8_000;
const MAX_ANSWER_CHARS = 1_200;
export const MAX_ASK_CHARS = 4_000;
const MAX_MEMORY_WRITE_CHARS = 500;

const MEMORIA_PREFIX = 'pref:';
const MEMORIA_LIST_LIMIT = 60;
const MEMORIA_TAKE = 6;
const MAX_MEMORY_CHARS = 1_200;
const STOP_WORDS = new Set(('the and what which was were has have had for from that this with who whom whose ' +
  'when where why how not are is of in on to a an it its be been by as at or if then than do does did can ' +
  'could should would will there their about into over under out up down all any some such no nor only own').split(' '));

function bound(env, name) {
  const binding = env && env[name];
  return binding && typeof binding.fetch === 'function' ? binding : null;
}

function enquiryTerms(text) {
  return [...new Set(String(text || '').toLowerCase().split(/[^a-z0-9]+/)
    .filter((word) => word.length > 3 && !STOP_WORDS.has(word)))];
}

// A record is quotable only when it is active and was not inferred. That is Pulse's own
// rule, read here rather than restated: an inference is a conclusion drawn from what he
// did, and it is never quoted back as something he said.
function standing(record) {
  return !!record && (record.status || 'active') === 'active' && (record.kind || 'stated') !== 'inferred';
}

export async function memoriesFor(env, question) {
  const store = env && env.MEMORIA && typeof env.MEMORIA.get === 'function' && typeof env.MEMORIA.list === 'function' ? env.MEMORIA : null;
  if (!store) return { bound: false, listed: 0, used: [] };
  const asked = enquiryTerms(question);
  if (!asked.length) return { bound: true, listed: 0, used: [] };
  const listed = await store.list({ prefix: MEMORIA_PREFIX, limit: MEMORIA_LIST_LIMIT }).catch(() => null);
  const keys = (listed && listed.keys) || [];
  const reads = await Promise.all(keys.map((entry) => store.get(entry.name).catch(() => null)));
  const scored = [];
  for (const raw of reads) {
    if (!raw) continue;
    let record = null;
    try {
      record = JSON.parse(raw);
    } catch (error) {
      record = { text: raw };
    }
    if (!record || typeof record.text !== 'string' || !record.text.trim()) continue;
    if (!standing(record)) continue;
    const lower = record.text.toLowerCase();
    const score = asked.filter((term) => lower.includes(term)).length;
    if (!score) continue;
    scored.push({ score, id: record.id || null, text: record.text.trim(), kind: record.kind || 'stated', at: record.at || null });
  }
  scored.sort((a, b) => b.score - a.score || String(b.at || '').localeCompare(String(a.at || '')));
  const used = [];
  let chars = 0;
  for (const memory of scored) {
    if (used.length >= MEMORIA_TAKE) break;
    if (chars + memory.text.length > MAX_MEMORY_CHARS) break;
    chars += memory.text.length;
    used.push(memory);
  }
  return { bound: true, listed: keys.length, used };
}

// ---- the D1 ledger: one table per authority ------------------------------------

function ledgerDb(env) {
  const db = env && env.LEDGER;
  return db && typeof db.prepare === 'function' ? db : null;
}

async function writeMemoryRow(env, row) {
  const db = ledgerDb(env);
  if (!db) return { wrote: false, reason: 'ledger_unbound' };
  try {
    const result = await db.prepare('INSERT INTO pulse_memories (id, question, text, kind, status, source, specimen, plan_sha, input_hash, via, layer, memoria_key, wrote_kv, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING')
      .bind(row.id, row.question, row.text, row.kind, row.status, row.source, row.specimen, row.plan_sha, row.input_hash, row.via, row.layer, row.memoria_key, row.wrote_kv ? 1 : 0, row.at)
      .run();
    // `changes` is how a repeat is told apart from a write: ON CONFLICT DO NOTHING reports
    // zero, and a row that already existed must not claim it was just written.
    const changes = result && result.meta && typeof result.meta.changes === 'number' ? result.meta.changes : 1;
    return changes > 0 ? { wrote: true, reason: null } : { wrote: false, reason: 'already_held' };
  } catch (error) {
    return { wrote: false, reason: 'ledger_write_failed' };
  }
}

async function writeDecisionRow(env, row) {
  const db = ledgerDb(env);
  if (!db) return { wrote: false, reason: 'ledger_unbound' };
  try {
    await db.prepare('INSERT INTO ara_decisions (id, decision_id, question, move, domain, target, cost, notes, specimen, plan_sha, input_hash, layer, verified, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET decision_id = excluded.decision_id, move = excluded.move, domain = excluded.domain, target = excluded.target, cost = excluded.cost, notes = excluded.notes, plan_sha = excluded.plan_sha, input_hash = excluded.input_hash, layer = excluded.layer, verified = excluded.verified, decided_at = excluded.decided_at')
      .bind(row.id, row.decision_id, row.question, row.move, row.domain, row.target, row.cost, row.notes, row.specimen, row.plan_sha, row.input_hash, row.layer, row.verified ? 1 : 0, row.at)
      .run();
    return { wrote: true, reason: null };
  } catch (error) {
    return { wrote: false, reason: 'ledger_write_failed' };
  }
}

async function recordDecision(env, { question, decision, evidence }) {
  const at = new Date().toISOString();
  // The row is the question asked of a specimen, not the pass that answered it: ARA mints a
  // new id every time, so keying on it made one row per ask. Her id rides in decision_id.
  const specimen = (evidence && evidence.name) || 'upload';
  return writeDecisionRow(env, {
    id: `${question.toLowerCase()}|${specimen}`,
    decision_id: decision.id != null ? String(decision.id) : null,
    question,
    move: decision.move || null,
    domain: decision.domain || null,
    target: decision.target || null,
    cost: typeof decision.cost === 'number' ? decision.cost : null,
    notes: decision.notes || null,
    specimen: (evidence && evidence.name) || null,
    plan_sha: (evidence && evidence.planSha) || null,
    input_hash: (evidence && evidence.inputHash) || null,
    layer: null,
    verified: false,
    at,
  });
}

// ---- writing the context back ---------------------------------------------------

async function memoryId(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text).toLowerCase()));
  return [...new Uint8Array(digest)].slice(0, 8).map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function remember(env, { question, answered, via, layer, evidence }) {
  const store = env && env.MEMORIA && typeof env.MEMORIA.get === 'function' ? env.MEMORIA : null;
  const said = String(answered || '').replace(/\s+/g, ' ').trim();
  if (!said) return { bound: !!store, wrote: false, id: null, reason: 'nothing_to_remember', kv: null, d1: null };
  const where = [evidence && evidence.name ? evidence.name : 'upload', evidence && evidence.planSha ? `@${evidence.planSha}` : null].filter(Boolean).join('');
  const text = `${question} — ${said} [survey:${where}; ${via}${layer ? `:${layer}` : ''}${evidence && evidence.inputHash ? `#${evidence.inputHash}` : ''}]`.slice(0, MAX_MEMORY_WRITE_CHARS);
  const id = await memoryId(text);
  const key = `pref:${id}`;
  const at = new Date().toISOString();

  let kv = { wrote: false, reason: null };
  if (!store) kv = { wrote: false, reason: 'memoria_unbound' };
  else if (typeof store.put !== 'function') kv = { wrote: false, reason: 'memoria_read_only' };
  else {
    // A repeat is not a revision: the stored record stays as it stands, whichever hand
    // wrote it — including one he promoted to standing.
    const held = await store.get(key).catch(() => null);
    if (held) kv = { wrote: false, reason: 'already_held' };
    else {
      const record = { id, text, kind: 'model_suggested', status: 'candidate', source: 'survey', actor: 'survey', at };
      try {
        await store.put(key, JSON.stringify(record));
        kv = { wrote: true, reason: null };
      } catch (error) {
        kv = { wrote: false, reason: 'memoria_write_failed' };
      }
    }
  }

  const d1 = await writeMemoryRow(env, {
    id,
    question,
    text,
    kind: 'model_suggested',
    status: 'candidate',
    source: 'survey',
    specimen: (evidence && evidence.name) || null,
    plan_sha: (evidence && evidence.planSha) || null,
    input_hash: (evidence && evidence.inputHash) || null,
    via,
    layer: layer || 'none',
    memoria_key: store ? key : null,
    wrote_kv: kv.wrote,
    at,
  });

  return { bound: !!store, wrote: kv.wrote || d1.wrote, id, reason: kv.wrote ? null : kv.reason, kv, d1 };
}

// ---- what is handed over, and what comes back -----------------------------------

// What she is handed: the question, the words the selection carries, and what Pulse holds
// that bears on it. The material is extracted text, never a summary, so she reads the same
// bytes the answer quotes; memory is labelled as memory, because what he said before is not
// what the specimen says now.
export function askText(question, material, memories = []) {
  const asked = String(question || '').trim();
  const body = String(material || '').trim().slice(0, MAX_ASK_CHARS);
  const held = (memories || []).length
    ? '\n\nwhat is held in memory:\n' + memories.map((memory) => `- ${memory.text} (${memory.kind}${memory.at ? `, ${memory.at}` : ''})`).join('\n')
    : '';
  return body ? `${asked}\n\n${body}${held}` : `${asked}${held}`;
}

export function evidenceOf({ name, report, extracted, question }) {
  const plan = (extracted && extracted.plan) || {};
  const selected = plan.selected || {};
  return {
    source: 'survey',
    name: String(name || 'upload'),
    format: (report && report.language) || null,
    planSha: plan.sha ?? null,
    inputHash: plan.inputHash ?? null,
    units: selected.units ?? null,
    bytes: selected.bytes ?? null,
    chars: typeof extracted?.chars === 'number' ? extracted.chars : null,
    truncated: extracted?.truncated === true,
    question: String(question || '') || null,
  };
}

function ledgerRecord(data) {
  return {
    status: (data && data.status) ?? null,
    layer: (data && data.layer) || 'none',
    id: (data && data.id) ?? null,
    source: (data && data.source) || 'none',
    verified: data?.verified === true,
    provisional: data?.provisional === true,
    eitl: (data && data.eitl) ?? null,
    meta: (data && data.meta) ?? null,
  };
}

// Four outcomes, kept apart on purpose. A stored answer is fast; an unknown question makes
// the ledger generate one (measured at 28s, and one never finished inside 60s); a refusal
// and a silence are different again. Only `miss` licenses a nomination.
async function lookUp(env, question) {
  const binding = bound(env, 'TRUTH');
  if (!binding) return { outcome: 'unbound', hit: false, miss: false, reason: 'truth_unbound', record: null, answer: '' };
  try {
    const response = await binding.fetch(new Request('https://truth/api/truth/resolve', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input: question }),
      signal: AbortSignal.timeout(TRUTH_READ_TIMEOUT_MS),
    }));
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      return { outcome: 'error', hit: false, miss: false, reason: `truth_${response.status}`, record: data ? ledgerRecord(data) : null, answer: '' };
    }
    const record = ledgerRecord(data);
    const answer = String((data && data.answer) || '').trim();
    if (answer && record.layer !== 'none') {
      return { outcome: 'hit', hit: true, miss: false, reason: null, record, answer };
    }
    return {
      outcome: 'miss',
      hit: false,
      miss: true,
      reason: (data && data.meta && data.meta.reason) || 'truth_miss',
      record,
      answer: '',
    };
  } catch (error) {
    const name = error && error.name;
    if (name === 'TimeoutError' || name === 'AbortError') {
      return { outcome: 'slow', hit: false, miss: false, reason: 'truth_generating', record: null, answer: '' };
    }
    return { outcome: 'error', hit: false, miss: false, reason: 'truth_unreachable', record: null, answer: '' };
  }
}

async function decide(env, text) {
  const binding = bound(env, 'ARA');
  if (!binding) return { ok: false, reason: 'ara_unbound', decision: null };
  try {
    const response = await binding.fetch(new Request('https://ara/decide', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(ARA_TIMEOUT_MS),
    }));
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || data.error) {
      return { ok: false, reason: (data && data.error) || `ara_${response.status}`, decision: null };
    }
    const decision = {
      id: data.id ?? null,
      move: data.move ?? null,
      domain: data.domain ?? null,
      target: data.target ?? null,
      cost: data.cost ?? null,
      notes: typeof data.notes === 'string' ? data.notes.slice(0, MAX_ANSWER_CHARS) : null,
      clarify: data.clarify ?? null,
    };
    if (!decision.move && !decision.clarify) return { ok: false, reason: 'ara_nothing_decided', decision };
    return { ok: true, reason: null, decision };
  } catch (error) {
    return { ok: false, reason: 'ara_unreachable', decision: null };
  }
}

// What is carried forward is the decision, not her working. Her notes can be a statistics
// dump ("result 314; unclear 164 ..."); that belongs in the answer and in the decision row,
// but a memory built from it is noise in the next turn's context — and it made the same
// question look new every time, so every repeat wrote another record.
function decisionLine(decision) {
  const parts = [];
  if (decision.move) parts.push(`move: ${decision.move}`);
  if (decision.domain) parts.push(`domain: ${decision.domain}`);
  if (decision.target) parts.push(`target: ${decision.target}`);
  return parts.join(' · ');
}

// The provisional layer, and the only part of truth this Worker writes. qc_passed is sent
// false on purpose — the schema defaults it to true, and a record that never met a verifier
// must not read as if it had. The names are exact: ARA is JUSTICE, uppercase, the deciding
// authority; the operator is justice, lowercase, the person who decides what becomes master
// truth. Nothing here promotes — `promotion` says whose decision it is waiting for and which
// authority that decision is taken through.
async function postProvisional(env, question, answer, evidence, meta = {}, moreCitations = []) {
  const key = env && env.TRUTH_KEY ? String(env.TRUTH_KEY) : '';
  if (!key) return { recorded: false, reason: 'truth_key_unset', record: null };
  const binding = bound(env, 'TRUTH');
  if (!binding) return { recorded: false, reason: 'truth_unbound', record: null };
  const said = String(answer || '').trim();
  if (!said) return { recorded: false, reason: 'nothing_to_record', record: null };
  const citation = `survey:${evidence.name}@${evidence.planSha || 'no-plan'}${evidence.inputHash ? `#${evidence.inputHash}` : ''}`;
  try {
    const response = await binding.fetch(new Request('https://truth/api/truth/provisional/update', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-admin-key': key },
      body: JSON.stringify({
        input: question,
        answer: said,
        meta: { ...meta, citations: [citation, ...moreCitations], qc_passed: false, evidence },
      }),
      signal: AbortSignal.timeout(TRUTH_WRITE_TIMEOUT_MS),
    }));
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) {
      return { recorded: false, reason: `truth_${response.status}`, record: data ? ledgerRecord(data) : null };
    }
    return { recorded: true, reason: null, record: ledgerRecord(data) };
  } catch (error) {
    return { recorded: false, reason: 'truth_unreachable', record: null };
  }
}

// The nomination. answer is what ARA decided, not a sentence she wrote: the survey has no pen.
function recordProvisional(env, question, decision, evidence) {
  return postProvisional(env, question, decisionLine(decision), evidence || {}, {
    model: 'survey+ara',
    confidence: null,
    promotion: 'operator (justice)',
    promotes_via: 'JUSTICE (ARA)',
  });
}

// A question the ledger is still writing is one nobody has answered yet, so it is the one case
// worth teaching. TRNV is the communicator: it asks, and what comes back is a pair — the
// question, and the words that answered it. A move that is not `question` is not an enquiry, so
// nothing is handed over for it.
const TRNV_TIMEOUT_MS = 12_000;

async function teach(env, question, evidence, decision) {
  const binding = bound(env, 'TRNV');
  if (!binding) return { ok: false, reason: 'trnv_unbound', card: null, answer: '' };
  const clue = decision && decision.clarify ? String(decision.clarify).slice(0, 300) : '';
  try {
    const response = await binding.fetch(new Request('https://trnv/api/ask', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        text: question,
        context: clue ? `survey:${evidence.name || 'upload'}\n${clue}` : `survey:${evidence.name || 'upload'}`,
      }),
      signal: AbortSignal.timeout(TRNV_TIMEOUT_MS),
    }));
    const data = await response.json().catch(() => null);
    const card = data && data.card && typeof data.card === 'object' ? data.card : null;
    if (!response.ok || !data || data.ok === false || !card) {
      return { ok: false, reason: `trnv_${response.status}`, card, answer: '' };
    }
    const answer = String(card.answer || '').trim().slice(0, MAX_ANSWER_CHARS);
    if (!answer) return { ok: false, reason: 'trnv_no_answer', card, answer: '' };
    // The communicator is a dial, not an encyclopaedia: asked a question it does not hold, it
    // asks him what he wants done and offers the moves. That card is a turn in a conversation,
    // not an answer, so it is carried back for him to see and never written into the ledger —
    // only an answer with no choices offered is an answer.
    const choices = Array.isArray(card.options) ? card.options.filter(Boolean) : [];
    if (choices.length) return { ok: false, reason: 'trnv_asked_back', card, answer };
    return { ok: true, reason: null, card, answer };
  } catch (error) {
    return { ok: false, reason: 'trnv_unreachable', card: null, answer: '' };
  }
}

// ---- the card -------------------------------------------------------------------

// The surface is CODS, and what a surface exchanges is a card: one question, one answer, and
// the stamp that says who was allowed to say it. TRNV already carries a card — question,
// answer, options — and CODS composes from `q` and `a`, so the card is written in both
// spellings rather than making either surface translate. Two short strings repeated is
// cheaper than a second contract, and neither reader can drop the half it does not use.
//
// TRNV's store keeps exactly question, answer and options, so the authority has to be in one
// of them or a card that travels comes back anonymous. The stamp rides in `options`, the only
// free field that survives the trip; `authority` is there for the surfaces that can hold it.
const CARD_STAMP_LIMIT = 7;

export function cardOf(answer) {
  if (!answer || answer.via === 'none') return null;
  // A decision is not prose: when the ledger held nothing, the card says what was decided and
  // carries the layer it actually reached, rather than inventing a sentence the survey has no
  // pen to write.
  const text = String(answer.answer || (answer.decided ? decisionLine(answer.decided) : '')).trim();
  if (!text) return null;
  const delta = answer.via === 'truth'
    ? 'held'
    : (answer.teaching && answer.teaching.truth && answer.teaching.truth.recorded === true) ||
      (answer.ledger && answer.ledger.recorded === true)
      ? 'nominated'
      : answer.truth && answer.truth.status === 'pending' ? 'generating' : 'unheld';
  const stamp = [`layer ${answer.layer || 'none'}`, delta, `via ${answer.via}`];
  if (answer.verified === true) stamp.push('verified');
  if (answer.provisional === true) stamp.push('provisional');
  // A card that says provisional has to say whose hand can change that, or it reads as final.
  if (answer.promotion) stamp.push('justice (operator) promotes');
  const evidence = answer.evidence || {};
  if (evidence.name) {
    stamp.push(`specimen ${evidence.name}${evidence.planSha ? '@' + String(evidence.planSha).slice(0, 16) : ''}`);
  }
  return {
    q: answer.question,
    a: text,
    question: answer.question,
    answer: text,
    options: stamp.slice(0, CARD_STAMP_LIMIT),
    authority: {
      via: answer.via,
      layer: answer.layer || 'none',
      delta,
      source: answer.source || null,
      id: answer.id || null,
      verified: answer.verified === true,
      provisional: answer.provisional === true,
      specimen: evidence.name || null,
      planSha: evidence.planSha ?? null,
      // Her notes are a statistics dump of what she has chosen before; a card that travels
      // carries the decision, not the ledger she read it out of.
      decision: answer.decided
        ? {
          id: answer.decided.id ?? null,
          move: answer.decided.move || null,
          domain: answer.decided.domain || null,
          target: answer.decided.target ?? null,
          cost: answer.decided.cost ?? null,
        }
        : null,
      promotion: answer.promotion || null,
    },
  };
}

export async function answerFor(env, question, { material = '', evidence = null } = {}) {
  const asked = String(question || '').trim();
  if (!asked) return null;
  const looked = await lookUp(env, asked);

  // Three states, carried honestly: the ledger answered, it definitively does not hold the
  // question, or it is still generating an answer for it.
  const truthState = looked.outcome === 'slow'
    ? { status: 'pending', layer: 'none', reason: 'truth_generating', retry: { path: '/api/truth/resolve', input: asked } }
    : { status: (looked.record && looked.record.status) || 'miss', layer: (looked.record && looked.record.layer) || 'none', reason: looked.reason };

  if (looked.hit) {
    const remembered = await remember(env, { question: asked, answered: looked.answer, via: 'truth', layer: looked.record.layer, evidence });
    const held = {
      via: 'truth',
      question: asked,
      ...looked.record,
      answer: looked.answer.slice(0, MAX_ANSWER_CHARS),
      memoria: { bound: remembered.bound, used: [], ...remembered },
      evidence,
    };
    return { ...held, card: cardOf(held) };
  }

  // The ledger needs no memory to read; only a question it did not answer goes out to her
  // with what Pulse holds beside the specimen.
  const memoria = await memoriesFor(env, asked);
  const decided = await decide(env, askText(asked, material, memoria.used));

  if (!decided.ok) {
    return {
      via: 'none',
      question: asked,
      layer: 'none',
      verified: false,
      provisional: false,
      reason: `${looked.reason}; ${decided.reason}`,
      decision: decided.decision,
      memoria: { ...memoria, wrote: false, id: null, reason: 'no_answer', kv: null, d1: null },
      truth: truthState,
      evidence,
    };
  }

  // What is presented was decided here, so the decision row is written either way — a
  // pending ledger does not erase her decision.
  const decisionRow = await recordDecision(env, { question: asked, decision: decided.decision, evidence });

  const written = looked.miss
    ? await recordProvisional(env, asked, decided.decision, evidence || { source: 'survey', name: 'upload', planSha: null })
    : { recorded: false, reason: looked.reason, record: null };
  const record = written.record;

  // Only a generating ledger has nothing to answer with, and only her question is an enquiry.
  // The taught pair goes into the ledger at the provisional layer with the specimen's own
  // citation, and stops there: diff nominates, and only the operator (justice, lowercase) can
  // promote it to master truth, taking that decision through JUSTICE (ARA).
  let teaching = null;
  if (truthState.status === 'pending' && decided.decision && decided.decision.move === 'question') {
    const stamp = evidence || { source: 'survey', name: 'upload', planSha: null };
    const handed = await teach(env, asked, stamp, decided.decision);
    if (!handed.ok) {
      // What it said back is kept, so the surface can put his question to him; it is not truth.
      teaching = {
        trnv: {
          ok: false,
          reason: handed.reason,
          ...(handed.card ? { card: handed.card, prompt: handed.answer } : {}),
        },
        truth: null,
      };
    } else {
      const landed = await postProvisional(env, asked, handed.answer, stamp, {
        model: 'survey+trnv',
        confidence: null,
        taught_by: 'trnv',
        promotion: 'operator (justice)',
        promotes_via: 'JUSTICE (ARA)',
      }, [`trnv:${handed.card && handed.card.decisionId != null ? handed.card.decisionId : 'ask'}`]);
      teaching = { trnv: { ok: true, answer: handed.answer, card: handed.card }, truth: landed };
    }
  }
  const heldby = teaching && teaching.truth && teaching.truth.recorded === true ? teaching.truth.record : null;

  const remembered = await remember(env, {
    question: asked,
    answered: heldby ? teaching.trnv.answer : decisionLine(decided.decision),
    via: heldby ? 'trnv' : 'ara',
    layer: heldby ? heldby.layer : record ? record.layer : 'none',
    evidence,
  });

  const nominated = {
    via: heldby ? 'trnv' : 'ara',
    question: asked,
    // The layer is the ledger's to grant: if it did not accept the entry, this answer is
    // held nowhere, and says so instead of borrowing a layer it was never given.
    layer: heldby ? heldby.layer : record ? record.layer : 'none',
    verified: heldby ? heldby.verified === true : record ? record.verified === true : false,
    provisional: heldby ? heldby.provisional === true : record ? record.provisional === true : false,
    id: heldby ? heldby.id : record ? record.id : null,
    // The words that answered it, when the communicator supplied them. A decision line is not
    // an answer, and the card says which one it is holding.
    ...(heldby ? { answer: teaching.trnv.answer } : {}),
    // justice lowercase is the operator, JUSTICE uppercase is ARA: the promotion is his
    // decision, and JUSTICE is the authority he takes it through. No Worker promotes on its own.
    promotion: { by: 'operator (justice)', via: 'JUSTICE (ARA)', route: '/api/ai/truth' },
    teaching,
    decided: decided.decision,
    decision_row: decisionRow,
    ledger: { recorded: written.recorded, reason: written.reason, record },
    truth: truthState,
    memoria: { ...memoria, ...remembered },
    evidence,
  };
  return { ...nominated, card: cardOf(nominated) };
}
