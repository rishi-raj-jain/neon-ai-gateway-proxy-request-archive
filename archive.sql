-- Teams whose requests are archived. A key's meta.archive (true or false) overrides its team.
CREATE TABLE IF NOT EXISTS archive_teams (
  team       text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- One row per archived request. The full record is the JSON object at object_key.
CREATE TABLE IF NOT EXISTS archive_records (
  request_id    text PRIMARY KEY,
  created_at    timestamptz NOT NULL,
  object_key    text NOT NULL,
  key_id        text NOT NULL,
  user_id       text,
  team          text,
  dialect       text NOT NULL,
  model         text,
  stream        boolean NOT NULL,
  status        int NOT NULL,
  input_tokens  int,
  output_tokens int,
  first_byte_ms int,
  duration_ms   int NOT NULL,
  tags          jsonb NOT NULL DEFAULT '{}',
  preview       text,
  search        tsvector
);

CREATE INDEX IF NOT EXISTS archive_records_created_at_idx ON archive_records (created_at);
CREATE INDEX IF NOT EXISTS archive_records_key_idx ON archive_records (key_id, created_at);
CREATE INDEX IF NOT EXISTS archive_records_tags_idx ON archive_records USING gin (tags);
CREATE INDEX IF NOT EXISTS archive_records_search_idx ON archive_records USING gin (search);
