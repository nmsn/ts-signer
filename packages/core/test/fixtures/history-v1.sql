CREATE TABLE sign_state (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  last_signed_date TEXT,
  last_signed_at TEXT
);

CREATE TABLE sign_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  trigger TEXT NOT NULL CHECK (trigger IN ('scheduled', 'manual')),
  execution_status TEXT NOT NULL CHECK (
    execution_status IN ('running', 'success', 'partial', 'failed')
  )
);

CREATE TABLE sign_run_chats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES sign_runs(id) ON DELETE CASCADE,
  chat_id TEXT NOT NULL,
  chat_name TEXT,
  position INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  action_status TEXT NOT NULL CHECK (action_status IN ('success', 'failed')),
  confirmation_status TEXT NOT NULL DEFAULT 'unverified'
    CHECK (confirmation_status IN ('unverified', 'confirmed', 'rejected', 'timeout')),
  error TEXT,
  UNIQUE (run_id, position)
);

CREATE TABLE sign_run_replies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_run_id INTEGER NOT NULL REFERENCES sign_run_chats(id) ON DELETE CASCADE,
  sent_message_id INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  received_at TEXT NOT NULL,
  sender_id INTEGER,
  sender_name TEXT NOT NULL,
  sender_type TEXT NOT NULL CHECK (
    sender_type IN ('bot', 'human', 'channel', 'anonymous', 'unknown')
  ),
  reply_to_message_id INTEGER,
  relation TEXT NOT NULL CHECK (relation IN ('direct_reply', 'time_window')),
  text TEXT NOT NULL
);

INSERT INTO sign_state VALUES (1, '2026-12-16', '2026-12-16T08:00:00.000Z');
INSERT INTO sign_runs VALUES
  (7, '2026-12-16T08:00:00.000Z', '2026-12-16T08:00:02.000Z', 'manual', 'success');
INSERT INTO sign_run_chats VALUES
  (9, 7, '-1001234567890', 'Fixture group', 0,
   '2026-12-16T08:00:00.000Z', '2026-12-16T08:00:02.000Z',
   'success', 'unverified', NULL);
PRAGMA user_version = 1;
