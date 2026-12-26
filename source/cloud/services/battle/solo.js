// 单机记录：校验与清洗客户端上报的数据（纯函数，便于单测）。
export const SOLO_DIFFICULTIES = { free: null, easy: 30, medium: 15, hard: 8 };
export const SOLO_RESULTS = ['win', 'loss', 'giveup'];
export const SOLO_FILTER_TAGS = ['全明星', '名人堂', '21世纪', '现役', '退役', '国际球员', '后卫', '前锋', '中锋', '20年代', '10年代', '00年代', '90年代', '东部', '西部', '总冠军球员'];

const MAX_TRIES_CAP = 10000;

function cleanText(v, max) {
  if (typeof v !== 'string' && typeof v !== 'number') return '';
  // 去掉控制字符，截断长度
  return String(v).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
}

function cleanAnonId(v) {
  const s = typeof v === 'string' ? v.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) : '';
  return s;
}

/**
 * 返回 { ok: true, record } 或 { ok: false, reason }。
 * player 为平台校验过的虎扑身份（readPlayer 结果），没有时用客户端匿名 id（加 anon: 前缀，避免冒充虎扑账号），再没有记为 guest。
 */
export function sanitizeSoloRecord(payload, player) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { ok: false, reason: 'bad_payload' };
  const difficulty = typeof payload.difficulty === 'string' ? payload.difficulty : '';
  if (!Object.prototype.hasOwnProperty.call(SOLO_DIFFICULTIES, difficulty)) return { ok: false, reason: 'bad_difficulty' };
  const result = typeof payload.result === 'string' ? payload.result : '';
  if (!SOLO_RESULTS.includes(result)) return { ok: false, reason: 'bad_result' };

  const tries = payload.tries;
  if (typeof tries !== 'number' || !Number.isInteger(tries) || tries < 0 || tries > MAX_TRIES_CAP) return { ok: false, reason: 'bad_tries' };
  // 放弃（看答案）前至少猜过 1 次才记录
  if (result === 'giveup' && tries < 1) return { ok: false, reason: 'giveup_without_guess' };

  const answerName = cleanText(payload.answerName, 64);
  if (!answerName) return { ok: false, reason: 'bad_answer' };
  const answerEn = cleanText(payload.answerEn, 96);

  let filters = [];
  if (payload.filters != null) {
    if (!Array.isArray(payload.filters)) return { ok: false, reason: 'bad_filters' };
    const seen = new Set();
    for (const f of payload.filters.slice(0, 32)) {
      if (typeof f !== 'string') continue;
      const t = f.trim();
      if (SOLO_FILTER_TAGS.includes(t)) seen.add(t);
    }
    // 按固定标签顺序保存，便于统计
    filters = SOLO_FILTER_TAGS.filter((t) => seen.has(t));
  }

  const roundId = typeof payload.roundId === 'string' ? payload.roundId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) : '';

  let userId;
  let nickname = '';
  if (player && typeof player.userid === 'string' && player.userid) {
    userId = player.userid.slice(0, 128);
    nickname = cleanText(player.nickname, 64);
  } else {
    const anon = cleanAnonId(payload.anonId);
    userId = anon ? 'anon:' + anon : 'guest';
  }

  return {
    ok: true,
    record: {
      userId,
      nickname,
      difficulty,
      maxTries: SOLO_DIFFICULTIES[difficulty],
      result,
      tries,
      answerName,
      answerEn,
      filters: filters.join(','),
      roundId,
    },
  };
}
