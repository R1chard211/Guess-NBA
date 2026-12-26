// 比赛记录与匹配积分的数据库读写。数据库不可用时不抛到房间逻辑，游戏照常进行。
import { createClient } from '@hupu-tech/shaper-cloud';

let cloud = null;
let cloudFailed = false;

function db() {
  if (cloud) return cloud.db;
  if (cloudFailed) return null;
  try {
    cloud = createClient();
    return cloud.db;
  } catch (e) {
    cloudFailed = true;
    console.warn('[battle] database not configured:', e?.code || e?.message || e);
    return null;
  }
}

/** 匹配模式积分：固定 30 次，先猜中获胜 +2；失败/平局/退出 0。联机好友房不计分。
 *  匹配中对手是电脑时，即使获胜也不加分（0 分）。 */
export function matchPoints(mode, maxTries, result, opponentIsBot = false) {
  if (mode !== 'match' || result !== 'win' || opponentIsBot) return 0;
  return 2;
}

/**
 * 一局结束时写入所有真人玩家的记录。以 (match_id, user_id) 唯一约束保证幂等：
 * 重复调用不会重复记分。返回 Map<userId, {saved, points}>。
 */
export async function saveMatchRecords(matchId, entries) {
  const out = new Map();
  const d = db();
  if (!d) return { ok: false, results: out };
  try {
    await d.transaction(async (tx) => {
      for (const e of entries) {
        const ins = await tx.query(
          `INSERT INTO guess_match_records
             (match_id, user_id, nickname, mode, max_tries, opponent_name, opponent_is_bot, result, tries, answer_name, answer_en, points, filters)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
           ON CONFLICT (match_id, user_id) DO NOTHING
           RETURNING id`,
          [
            matchId, e.userId, e.nickname || '', e.mode, e.maxTries | 0,
            e.opponentName || '', !!e.opponentIsBot, e.result, e.tries | 0,
            e.answerName || '', e.answerEn || '', e.points | 0, e.filters || '',
          ],
        );
        const inserted = ins.rows.length > 0;
        if (inserted && e.mode === 'match') {
          await tx.query(
            `INSERT INTO guess_match_points (user_id, nickname, points, wins, games, updated_at)
             VALUES ($1, $2, $3, $4, 1, now())
             ON CONFLICT (user_id) DO UPDATE SET
               nickname = EXCLUDED.nickname,
               points = guess_match_points.points + EXCLUDED.points,
               wins = guess_match_points.wins + EXCLUDED.wins,
               games = guess_match_points.games + 1,
               updated_at = now()`,
            // 打电脑获胜不计排行榜胜场，避免同分时靠打电脑往前排；场次 games 照常 +1
            [e.userId, e.nickname || '', e.points | 0, e.result === 'win' && !e.opponentIsBot ? 1 : 0],
          );
        }
        out.set(e.userId, { inserted, points: e.points | 0 });
      }
    });
    return { ok: true, results: out };
  } catch (e) {
    console.error('[battle] saveMatchRecords failed:', e?.code || e?.message || e);
    return { ok: false, results: out };
  }
}

export async function loadPlayerStats(userId) {
  const d = db();
  if (!d) return { ok: false };
  try {
    const rec = await d.query(
      `SELECT match_id, mode, max_tries, opponent_name, opponent_is_bot, result, tries, answer_name, answer_en, points, filters,
              (EXTRACT(EPOCH FROM created_at) * 1000)::bigint AS t
         FROM guess_match_records WHERE user_id = $1
         ORDER BY created_at DESC, id DESC LIMIT 50`,
      [userId],
    );
    const board = await d.query(
      `SELECT user_id, nickname, points, wins, games FROM guess_match_points
         WHERE games > 0
         ORDER BY points DESC, wins DESC, updated_at ASC LIMIT 50`,
    );
    const mine = await d.query(
      `SELECT points, wins, games FROM guess_match_points WHERE user_id = $1`,
      [userId],
    );
    let rank = null;
    if (mine.rows.length) {
      const m = mine.rows[0];
      const r = await d.query(
        `SELECT COUNT(*)::int AS n FROM guess_match_points
           WHERE games > 0 AND (points > $1 OR (points = $1 AND wins > $2))`,
        [m.points, m.wins],
      );
      rank = (r.rows[0]?.n || 0) + 1;
    }
    return {
      ok: true,
      records: rec.rows.map((r) => ({
        matchId: r.match_id,
        mode: r.mode,
        maxTries: Number(r.max_tries),
        opponent: r.opponent_name,
        opponentIsBot: !!r.opponent_is_bot,
        result: r.result,
        tries: Number(r.tries),
        answer: r.answer_name,
        answerEn: r.answer_en,
        points: Number(r.points),
        filters: r.filters || '',
        t: Number(r.t),
      })),
      leaderboard: board.rows.map((r) => ({
        nickname: r.nickname || '虎扑玩家',
        points: Number(r.points),
        wins: Number(r.wins),
        games: Number(r.games),
        me: r.user_id === userId,
      })),
      me: mine.rows.length
        ? { points: Number(mine.rows[0].points), wins: Number(mine.rows[0].wins), games: Number(mine.rows[0].games), rank }
        : { points: 0, wins: 0, games: 0, rank: null },
    };
  } catch (e) {
    console.error('[battle] loadPlayerStats failed:', e?.code || e?.message || e);
    return { ok: false };
  }
}

/** 写入一局单机记录。同一 (user_id, round_id) 重复上报时忽略。数据库不可用时返回 ok:false，不抛错。 */
export async function recordSoloGame(rec) {
  const d = db();
  if (!d) return { ok: false, inserted: false };
  try {
    const ins = await d.query(
      `INSERT INTO guess_solo_records
         (user_id, nickname, difficulty, max_tries, result, tries, answer_name, answer_en, filters, round_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (user_id, round_id) WHERE round_id <> '' DO NOTHING
       RETURNING id`,
      [
        rec.userId, rec.nickname || '', rec.difficulty,
        rec.maxTries == null ? null : rec.maxTries | 0,
        rec.result, rec.tries | 0, rec.answerName || '', rec.answerEn || '',
        rec.filters || '', rec.roundId || '',
      ],
    );
    return { ok: true, inserted: ins.rows.length > 0 };
  } catch (e) {
    console.error('[battle] recordSoloGame failed:', e?.code || e?.message || e);
    return { ok: false, inserted: false };
  }
}

export async function closeDb() {
  if (cloud) {
    try { await cloud.close(); } catch (_) {}
    cloud = null;
  }
}
