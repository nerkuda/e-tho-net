-- attachment_action_tokens (0.17.2, task 0ba37e4d; entity fccf782d,
-- ADR f11571a2, requirements 5803470a / e29146c5 / 0ed20f4e).
--
-- Short-lived action tokens that allow an agent to run exactly one REST file
-- exchange with a one-line shell command, without putting a long-lived API key
-- into the command:
--
--   download — GET /api/v1/networks/{nid}/attachments/{id}/raw (3 uses);
--   upload   — POST /api/v1/networks/{nid}/{owner_type}/{owner_id}/attachments
--              (multipart, 1 use).
--
-- Only the SHA-256 of the token value is stored (`token_hash`); the value
-- itself (`etn_at_` + 32 random bytes, base64url) is returned once by
-- `issueAttachmentToken` and never written to logs, audit_log or error bodies
-- (requirement 0ed20f4e).
--
-- One token = one action, one object, one network, one session layer. The
-- columns describing the action target are immutable: a token is never reused
-- between actions or objects.
--
-- Retention (revision 2026-12-15): rows are NOT deleted on issue — deleting
-- them would erase the difference between `expired_token` and `token_exhausted`
-- in the rejection matrix. Rows live 24 hours past `expires_at_ms` and are
-- swept by the background cleanup modelled on `event-log-cleanup`. The limit of
-- 50 active tokens per key is a plain query
-- (`uses_left > 0 AND expires_at_ms > now`), not a pre-issue cleanup.
--
-- No FOREIGN KEYs: a deleted user/key must leave the row in place so the token
-- is rejected with `user_inactive` / `key_missing` instead of an anonymous
-- `invalid_token`.

CREATE TABLE IF NOT EXISTS attachment_action_tokens (
  id            TEXT    PRIMARY KEY,           -- token row uuid (not the value)
  token_hash    TEXT    NOT NULL UNIQUE,       -- SHA-256 hex of the value
  action        TEXT    NOT NULL,              -- download | upload
  network_id    TEXT    NOT NULL,              -- network the token is bound to
  user_id       TEXT    NOT NULL,              -- key owner at issue time
  key_id        TEXT    NOT NULL,              -- api_keys.id that issued the token
  layer_id      TEXT    NOT NULL,              -- issuing MCP key's session layer
  attachment_id TEXT,                          -- target attachment (download)
  owner_type    TEXT,                          -- thought | link | publication (upload)
  owner_id      TEXT,                          -- target owner (upload)
  created_at    TEXT    NOT NULL,              -- ISO-8601 UTC
  expires_at    TEXT    NOT NULL,              -- ISO-8601 UTC (TTL 10 minutes)
  expires_at_ms INTEGER NOT NULL,              -- epoch ms; cleanup index
  max_uses      INTEGER NOT NULL,              -- download 3, upload 1
  uses_left     INTEGER NOT NULL               -- atomically decremented
);

-- The unique key_hash lookup is the only authentication path (`token_hash`
-- UNIQUE above); a named unique index also keeps the plan stable across
-- SQLite versions that rename the implicit autoindex.
CREATE UNIQUE INDEX IF NOT EXISTS idx_attachment_action_tokens_hash
  ON attachment_action_tokens (token_hash);

-- Retention sweep and the "active tokens of this key" limit both scan by time.
CREATE INDEX IF NOT EXISTS idx_attachment_action_tokens_expires
  ON attachment_action_tokens (expires_at_ms);

CREATE INDEX IF NOT EXISTS idx_attachment_action_tokens_key
  ON attachment_action_tokens (key_id);
