-- 猜球星：匹配/联机比赛记录 + 匹配模式积分（按虎扑账号）
CREATE TABLE IF NOT EXISTS guess_match_records (
  id BIGSERIAL PRIMARY KEY,
  match_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  nickname TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL CHECK (mode IN ('match', 'private')),
  max_tries INTEGER NOT NULL DEFAULT 0,
  opponent_name TEXT NOT NULL DEFAULT '',
  opponent_is_bot BOOLEAN NOT NULL DEFAULT FALSE,
  result TEXT NOT NULL CHECK (result IN ('win', 'loss', 'draw', 'unfinished')),
  tries INTEGER NOT NULL DEFAULT 0,
  answer_name TEXT NOT NULL DEFAULT '',
  answer_en TEXT NOT NULL DEFAULT '',
  points INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (match_id, user_id)
);
CREATE INDEX IF NOT EXISTS guess_match_records_user_idx ON guess_match_records (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS guess_match_points (
  user_id TEXT PRIMARY KEY,
  nickname TEXT NOT NULL DEFAULT '',
  points INTEGER NOT NULL DEFAULT 0,
  wins INTEGER NOT NULL DEFAULT 0,
  games INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS guess_match_points_rank_idx ON guess_match_points (points DESC, wins DESC, updated_at ASC);
