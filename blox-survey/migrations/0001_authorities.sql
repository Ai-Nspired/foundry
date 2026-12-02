-- One table per authority. A decision and a memory are different claims, so they do not
-- share a row shape and cannot be mistaken for each other in a query.
--
-- ARA decides what is presented. Her table holds the decision itself: the move, the domain
-- she filed it under, what she cost, and the specimen the question was asked of.
CREATE TABLE IF NOT EXISTS ara_decisions (
  id TEXT PRIMARY KEY,              -- ARA's decision id, or the question's id when she gave none
  question TEXT NOT NULL,
  move TEXT,
  domain TEXT,
  target TEXT,
  cost REAL,
  notes TEXT,
  specimen TEXT,                    -- the file the question was asked of
  plan_sha TEXT,                    -- the extraction plan that was handed over
  input_hash TEXT,                  -- the bytes' own hash
  layer TEXT,                       -- the truth layer the answer landed on, if any
  verified INTEGER NOT NULL DEFAULT 0,
  decided_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ara_decisions_at ON ara_decisions (decided_at);

-- Pulse's context. A memory is not a decision and not a truth: it is what the next turn
-- will be read with. Written as a candidate a model produced, with the specimen that
-- produced it, so nothing here can be mistaken for something he said.
CREATE TABLE IF NOT EXISTS pulse_memories (
  id TEXT PRIMARY KEY,              -- sha256 of the memory text, the same id Memoria keys on
  question TEXT NOT NULL,
  text TEXT NOT NULL,
  kind TEXT NOT NULL,               -- model_suggested
  status TEXT NOT NULL,             -- candidate
  source TEXT NOT NULL,             -- survey
  specimen TEXT,
  plan_sha TEXT,
  input_hash TEXT,
  via TEXT,                         -- truth or ara: who answered
  layer TEXT,                       -- the layer carried on the answer
  memoria_key TEXT,                 -- pref:<id> in Pulse's store
  wrote_kv INTEGER NOT NULL DEFAULT 0,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS pulse_memories_at ON pulse_memories (at);
