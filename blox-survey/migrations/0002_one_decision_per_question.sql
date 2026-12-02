-- ARA gets a new decision id on every pass, so keying her table on it made one row per ask.
-- The decision is about a question asked of a specimen, so that is the key: the same
-- question about the same file updates its row, and her latest id rides in decision_id.
CREATE TABLE IF NOT EXISTS ara_decisions_next (
  id TEXT PRIMARY KEY,              -- lower(question) | specimen
  decision_id TEXT,                 -- ARA's id for the latest pass
  question TEXT NOT NULL,
  move TEXT,
  domain TEXT,
  target TEXT,
  cost REAL,
  notes TEXT,
  specimen TEXT,
  plan_sha TEXT,
  input_hash TEXT,
  layer TEXT,
  verified INTEGER NOT NULL DEFAULT 0,
  decided_at TEXT NOT NULL
);

-- Carry the history forward, keeping only the newest pass per question and specimen.
INSERT INTO ara_decisions_next (id, decision_id, question, move, domain, target, cost, notes, specimen, plan_sha, input_hash, layer, verified, decided_at)
SELECT lower(question) || '|' || coalesce(specimen, 'upload'), id, question, move, domain, target, cost, notes, specimen, plan_sha, input_hash, layer, verified, decided_at
FROM ara_decisions a
WHERE a.decided_at = (
  SELECT MAX(b.decided_at) FROM ara_decisions b
  WHERE lower(b.question) || '|' || coalesce(b.specimen, 'upload') = lower(a.question) || '|' || coalesce(a.specimen, 'upload')
);

DROP TABLE ara_decisions;
ALTER TABLE ara_decisions_next RENAME TO ara_decisions;
CREATE INDEX IF NOT EXISTS ara_decisions_at ON ara_decisions (decided_at);
