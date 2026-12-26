-- 猜球星：单机（单人模式）每局记录。只做统计，不影响本机排行榜
-- filters 与 guess_match_records.filters 一致：逗号分隔的筛选标签，空表示无筛选
CREATE TABLE IF NOT EXISTS guess_solo_records (
  id BIGSERIAL PRIMARY KEY,
  user_id TEXT NOT NULL,
  nickname TEXT NOT NULL DEFAULT '',
  difficulty TEXT NOT NULL CHECK (difficulty IN ('free', 'easy', 'medium', 'hard')),
  max_tries INTEGER,
  result TEXT NOT NULL CHECK (result IN ('win', 'loss', 'giveup')),
  tries INTEGER NOT NULL DEFAULT 0,
  answer_name TEXT NOT NULL DEFAULT '',
  answer_en TEXT NOT NULL DEFAULT '',
  filters TEXT NOT NULL DEFAULT '',
  round_id TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS guess_solo_records_created_idx ON guess_solo_records (created_at DESC);
CREATE INDEX IF NOT EXISTS guess_solo_records_user_idx ON guess_solo_records (user_id, created_at DESC);
-- 同一玩家同一局（round_id）只记一次，客户端重发不会重复入库
CREATE UNIQUE INDEX IF NOT EXISTS guess_solo_records_round_uidx ON guess_solo_records (user_id, round_id) WHERE round_id <> '';
