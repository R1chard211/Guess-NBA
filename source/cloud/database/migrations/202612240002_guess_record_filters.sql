-- 猜球星：比赛记录记下这一局最终使用的筛选标签（逗号分隔，空表示无筛选）
ALTER TABLE guess_match_records ADD COLUMN IF NOT EXISTS filters TEXT NOT NULL DEFAULT '';
