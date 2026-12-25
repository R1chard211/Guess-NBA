import { Room } from '@colyseus/core';
import { schema, t } from '@colyseus/schema';
import { readPlayer, pickBotProfiles } from '@hupu-tech/shaper-cloud';
import { saveMatchRecords, matchPoints } from '../db.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA = JSON.parse(readFileSync(join(__dirname, '../data/players.json'), 'utf8'));
const PLAYERS = DATA.players;
const DIED = DATA.died || {};
const YEAR = 2026;

const FILTER_TAGS = ['全明星', '名人堂', '21世纪', '现役', '退役', '国际球员', '后卫', '前锋', '中锋', '20年代', '10年代', '00年代', '90年代', '东部', '西部', '总冠军球员'];
const DRAFT_TURNS = 4; // 匹配选筛选：双方各两次，共四轮
const DRAFT_TURN_MS = 5000; // 每轮 5 秒
const MATCH_MAX_TRIES = 30; // 匹配模式固定每人 30 次

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function makeCode(len = 5) {
  let out = '';
  for (let i = 0; i < len; i++) out += CODE_CHARS[(Math.random() * CODE_CHARS.length) | 0];
  return out;
}

function norm(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z\u4e00-\u9fff]/g, '');
}

function ageOf(p) {
  return DIED[p.n] || YEAR - p.y;
}

function findPlayer(query) {
  const v = norm(query);
  if (!v) return null;
  const exact = PLAYERS.find((p) => norm(p.n) === v || norm(p.e) === v);
  if (exact) return exact;
  // 别名：如「伦纳德」→ 莱昂纳德，「vj」「埃奇库姆」→ VJ埃奇库姆
  const byAlias = PLAYERS.filter((p) => (p.al || []).some((a) => norm(a) === v));
  return byAlias.length === 1 ? byAlias[0] : null;
}

function compare(guess, target) {
  const same = (a, b) => a === b;
  const nearNum = (a, b, near) => Math.abs(a - b) <= near;
  const arrow = (a, b) => (a < b ? ' ↑' : a > b ? ' ↓' : '');
  const cells = [
    { k: '国籍', v: guess.c, cls: same(guess.c, target.c) ? 'y' : '' },
    { k: '状态', v: guess.on ? '现役' : '非现役', cls: same(!!guess.on, !!target.on) ? 'y' : '' },
    { k: '球队', v: guess.t, cls: same(guess.t, target.t) ? 'y' : '' },
    { k: '位置', v: guess.p, cls: same(guess.p, target.p) ? 'y' : '' },
    {
      k: '年龄',
      v: ageOf(guess) + (DIED[guess.n] ? '（享年）' : '岁') + arrow(ageOf(guess), ageOf(target)),
      cls: same(ageOf(guess), ageOf(target)) ? 'y' : nearNum(ageOf(guess), ageOf(target), 2) ? 'n' : '',
    },
    {
      k: '号码',
      v: String(guess.no) + arrow(guess.no, target.no),
      cls: same(guess.no, target.no) ? 'y' : nearNum(guess.no, target.no, 3) ? 'n' : '',
    },
    {
      k: '身高',
      v: guess.h + 'cm' + arrow(guess.h, target.h),
      cls: same(guess.h, target.h) ? 'y' : nearNum(guess.h, target.h, 4) ? 'n' : '',
    },
  ];
  return cells;
}

function filterPool(tagList) {
  const tags = (tagList || []).filter(Boolean);
  if (!tags.length) return PLAYERS.slice();
  return PLAYERS.filter((p) => tags.every((t) => p.tags && p.tags[t]));
}

// ---- 电脑对手的推理：只看筛选池和自己每次猜测拿到的提示，不看答案 ----
function arrowOf(v) {
  const s = String(v);
  return s.includes('↑') ? 'up' : s.includes('↓') ? 'down' : '';
}

// 把 compare 返回的提示整理成结构化记录：是否相同、是否接近、箭头方向
function readClue(guess, cells) {
  const by = Object.fromEntries(cells.map((c) => [c.k, c]));
  const num = (k) => ({ same: by[k].cls === 'y', near: by[k].cls === 'n', dir: arrowOf(by[k].v) });
  return {
    guess,
    nation: by['国籍'].cls === 'y',
    status: by['状态'].cls === 'y',
    team: by['球队'].cls === 'y',
    pos: by['位置'].cls === 'y',
    age: num('年龄'),
    no: num('号码'),
    h: num('身高'),
  };
}

function numFits(clue, a, b, near) {
  if (clue.same) return a === b;
  if (a === b) return false;
  if ((Math.abs(a - b) <= near) !== clue.near) return false;
  if (clue.dir === 'up') return a < b; // 猜测值偏小，答案更大
  if (clue.dir === 'down') return a > b; // 猜测值偏大，答案更小
  return false;
}

// 候选 p 是否能让「clue.guess」得到与电脑当时看到的完全相同的提示
function fitsClue(clue, p) {
  const g = clue.guess;
  if ((g.c === p.c) !== clue.nation) return false;
  if ((!!g.on === !!p.on) !== clue.status) return false;
  if ((g.t === p.t) !== clue.team) return false;
  if ((g.p === p.p) !== clue.pos) return false;
  if (!numFits(clue.age, ageOf(g), ageOf(p), 2)) return false;
  if (!numFits(clue.no, g.no, p.no, 3)) return false;
  if (!numFits(clue.h, g.h, p.h, 4)) return false;
  return true;
}

const Player = schema({
  userId: t.string(),
  nickname: t.string(),
  isBot: t.boolean(),
  ready: t.boolean(),
  tries: t.number(),
  done: t.boolean(),
  won: t.boolean(),
  finishOrder: t.number(),
  lastGuessName: t.string(), // 不再写入球员名：同步状态双方都能看到，写名字会泄露对方猜了谁
  guessCount: t.number(), // 本房间已进行到第几局（联机好友房「再来一局」用）
});

const GameState = schema({
  phase: t.string(),
  mode: t.string(),
  roomCode: t.string(),
  maxTries: t.number(),
  filters: t.string(),
  hostId: t.string(),
  revealName: t.string(),
  revealEn: t.string(),
  revealNo: t.number(),
  winnerId: t.string(),
  statusText: t.string(),
  players: t.map(Player),
  // 匹配模式选筛选阶段（服务端权威）
  draftTurn: t.number(), // 当前第几轮，1..4
  draftSid: t.string(), // 当前轮到的玩家 sessionId
  draftDeadline: t.number(), // 当前轮截止时间（服务端毫秒时间戳）
  draftNow: t.number(), // 服务端当前时间，客户端用来校正时钟偏差
  draftLog: t.string(), // JSON：每轮 {turn, sid, name, isBot, tag|null, reason}
  rematchHost: t.boolean(), // 联机好友房：房主已点「再来一局」，回到等待开始
  rematchGuest: t.boolean(), // 联机好友房：非房主已点「再来一局」，回到等待开始
  poolSize: t.number(), // 当前已选筛选下的候选球员数
  blocked: t.string(), // 加上后候选会变成 0 的标签，逗号分隔
});

export function normalizeMaxTries(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const i = n | 0;
  return [30, 15, 8].includes(i) ? i : 0;
}

/** roomId lookup for join-by-code without exposing all rooms to matchmaking noise */
export const roomCodeIndex = new Map();

export class GuessRoom extends Room {
  maxClients = 2;
  state = new GameState({
    phase: 'waiting',
    mode: 'match',
    roomCode: '',
    maxTries: 0,
    filters: '',
    hostId: '',
    revealName: '',
    revealEn: '',
    revealNo: 0,
    winnerId: '',
    statusText: '等待玩家加入',
    draftTurn: 0,
    draftSid: '',
    draftDeadline: 0,
    draftNow: 0,
    draftLog: '[]',
    poolSize: PLAYERS.length,
    blocked: '',
    rematchHost: false,
    rematchGuest: false,
  });

  target = null;
  lastGuess = new Map(); // sessionId -> 最近一次猜的球员名，只在服务端保存
  finishCount = 0;
  botTimer = null;
  matchFillTimer = null;
  botGuessTimer = null;
  roundNo = 0;
  matchId = '';
  recorded = false;
  participants = null;
  savePromise = null;
  draftTimer = null;
  draftBotTimer = null;
  draftClockTimer = null;
  draftOrder = [];
  draftHistory = [];

  static onAuth(_token, _options, context) {
    const player = readPlayer(context.headers);
    if (!player) throw new Error('PLAYER_AUTH_REQUIRED');
    return player;
  }

  onCreate(options = {}) {
    const mode = options.mode === 'private' ? 'private' : 'match';
    this.state.mode = mode;
    if (mode === 'private') {
      let code = String(options.roomCode || '').toUpperCase().replace(/[^A-Z2-9]/g, '');
      if (code.length < 4 || code.length > 8) {
        code = makeCode(5);
      }
      // 避免冲突：若码已被占用则换一个（客户端应重试展示）
      if (roomCodeIndex.has(code)) code = makeCode(5);
      while (roomCodeIndex.has(code)) code = makeCode(5);
      this.state.roomCode = code;
      roomCodeIndex.set(code, this.roomId);
      this.state.statusText = '房间已创建，等待好友加入';
    } else {
      this.state.roomCode = '';
      // 匹配模式固定每人 30 次机会，不再按难度配对，忽略客户端传来的 maxTries
      this.state.maxTries = MATCH_MAX_TRIES;
      this.state.statusText = '正在匹配对手…';
      this.matchFillTimer = this.clock.setTimeout(() => this.tryFillBot(), 12000);
    }
    this.setMetadata({
      mode: this.state.mode,
      roomCode: this.state.roomCode,
      phase: this.state.phase,
      maxTries: this.state.maxTries,
    });

    this.onMessage('setConfig', (client, payload) => this.handleSetConfig(client, payload));
    this.onMessage('ready', (client, payload) => this.handleReady(client, payload));
    this.onMessage('start', (client) => this.handleStart(client));
    this.onMessage('guess', (client, payload) => this.handleGuess(client, payload));
    this.onMessage('draftPick', (client, payload) => this.handleDraftPick(client, payload));
    this.onMessage('toggleFilter', (client, payload) => this.handleToggleFilter(client, payload));
    this.onMessage('rematch', (client) => this.handleRematch(client));
  }

  patchMeta() {
    this.setMetadata({
      mode: this.state.mode,
      roomCode: this.state.roomCode,
      phase: this.state.phase,
      maxTries: this.state.maxTries,
    });
  }

  humanCount() {
    return [...this.state.players.values()].filter((p) => !p.isBot).length;
  }

  tryFillBot() {
    if (this.state.phase !== 'waiting' || this.state.mode !== 'match') return;
    if (this.state.players.size >= 2) return;
    let bots = [];
    try {
      bots = pickBotProfiles(1, {
        excludeNames: [...this.state.players.values()].map((p) => p.nickname),
      });
    } catch (_) {
      bots = [];
    }
    const profile = bots[0] || {
      userid: 'bot_local_cpu',
      nickname: '电脑对手',
      isBot: true,
    };
    const sid = 'bot_' + Math.random().toString(36).slice(2, 10);
    this.state.players.set(
      sid,
      new Player({
        userId: profile.userid || sid,
        nickname: '电脑对手',
        isBot: true,
        ready: true,
        tries: 0,
        done: false,
        won: false,
        finishOrder: 0,
        lastGuessName: '',
      }),
    );
    this.state.statusText = '已匹配到电脑对手（不是真人）';
    this.maybeAutoStart();
  }

  handleSetConfig(client, payload) {
    if (this.state.phase !== 'waiting') return;
    if (this.state.mode === 'match') return; // 匹配模式固定 30 次，不接受改难度
    if (client.sessionId !== this.state.hostId) return;
    if (!payload || typeof payload !== 'object') return;
    // 联机好友房的筛选改为房间内双方共同点选（toggleFilter），不再采用房主单机设置页的筛选
    if (Number.isFinite(payload.maxTries)) {
      const n = Number(payload.maxTries);
      this.state.maxTries = n === Infinity || n <= 0 ? 0 : Math.max(1, Math.min(99, n | 0));
    }
  }

  handleReady(client, payload) {
    const player = this.state.players.get(client.sessionId);
    if (!player || this.state.phase !== 'waiting') return;
    // 联机好友房不再用「准备」决定开局：由房主点「开始对战」。
    // 旧版页面加入房间时会自动发 ready，若双方 ready 就自动开局，房主来不及选筛选，所以这里忽略。
    if (this.state.mode === 'private') return;
    player.ready = Boolean(payload?.ready);
    this.maybeAutoStart();
  }

  maybeAutoStart() {
    if (this.state.phase !== 'waiting') return;
    if (this.state.players.size < 2) return;
    if (this.state.mode === 'match') {
      this.beginDraft();
      return;
    }
    if (this.state.mode === 'private') return; // 好友房只由房主开始
    const allReady = [...this.state.players.values()].every((p) => p.ready || p.isBot);
    if (allReady) this.beginGame();
  }

  handleStart(client) {
    if (this.state.mode !== 'private') return;
    if (client.sessionId !== this.state.hostId) {
      client.send('startError', { message: '只有房主能开始对战' });
      return;
    }
    if (this.state.phase !== 'waiting') return;
    if (this.state.players.size < 2) {
      client.send('startError', { message: '好友还没加入，至少需要 2 名玩家' });
      this.state.statusText = '至少需要 2 名玩家';
      return;
    }
    this.beginGame();
  }

  // 联机好友房：一局结束后点「再来一局」回到房间等待状态，可重新一起选筛选，再由房主开始
  handleRematch(client) {
    if (this.state.mode !== 'private' || this.state.phase !== 'finished') return;
    const me = this.state.players.get(client.sessionId);
    if (!me) return;
    if (this.state.players.size < 2) {
      client.send('startError', { message: '对方已离开，无法再来一局' });
      return;
    }
    if (client.sessionId === this.state.hostId) this.state.rematchHost = true;
    else this.state.rematchGuest = true;
    if (this.state.rematchHost && this.state.rematchGuest) {
      this.resetToLobby();
      return;
    }
    this.state.statusText = me.nickname + ' 想再来一局，等待对方同意';
  }

  resetToLobby() {
    this.state.phase = 'waiting';
    this.state.revealName = '';
    this.state.revealEn = '';
    this.state.revealNo = 0;
    this.state.winnerId = '';
    this.state.rematchHost = false;
    this.state.rematchGuest = false;
    for (const p of this.state.players.values()) {
      p.tries = 0;
      p.done = false;
      p.won = false;
      p.finishOrder = 0;
      p.ready = false;
      p.lastGuessName = '';
    }
    this.lastGuess.clear();
    this.finishCount = 0;
    this.target = null;
    this.refreshPoolInfo();
    this.state.statusText = '再来一局：两人可以重新一起选筛选，选好后由房主点开始';
    this.patchMeta();
  }

  // ---------------- 匹配模式：轮流选筛选 ----------------
  currentTags() {
    return this.state.filters ? this.state.filters.split(',').filter(Boolean) : [];
  }

  refreshPoolInfo() {
    const tags = this.currentTags();
    this.state.poolSize = filterPool(tags).length;
    this.state.blocked = FILTER_TAGS.filter(
      (tg) => !tags.includes(tg) && filterPool([...tags, tg]).length === 0,
    ).join(',');
  }

  nameOf(sid) {
    const p = this.state.players.get(sid);
    if (!p) return '对手';
    return p.isBot ? '电脑对手' : p.nickname;
  }

  beginDraft() {
    if (this.state.phase !== 'waiting' || this.state.mode !== 'match') return;
    const sids = [...this.state.players.keys()];
    if (sids.length < 2) return;
    this.lock();
    if (this.matchFillTimer) {
      this.matchFillTimer.clear();
      this.matchFillTimer = null;
    }
    // 记录参赛者快照：选筛选阶段有人离开也能结算比赛记录
    this.roundNo += 1;
    this.matchId = this.roomId + ':' + this.roundNo + ':' + Date.now();
    this.recorded = false;
    this.savePromise = null;
    this.participants = new Map();
    for (const [sid, p] of this.state.players.entries()) {
      this.participants.set(sid, { userId: p.userId, nickname: p.nickname, isBot: !!p.isBot, left: false });
    }
    this.state.filters = '';
    this.draftHistory = [];
    this.state.draftLog = '[]';
    // 先后手随机
    this.draftOrder = Math.random() < 0.5 ? [sids[0], sids[1]] : [sids[1], sids[0]];
    this.state.phase = 'draft';
    this.refreshPoolInfo();
    this.draftClockTimer = this.clock.setInterval(() => {
      this.state.draftNow = Date.now();
    }, 1000);
    this.patchMeta();
    this.startDraftTurn(1);
  }

  startDraftTurn(turn) {
    this.clearDraftTimers(false);
    if (turn > DRAFT_TURNS) {
      this.finishDraft();
      return;
    }
    const sid = this.draftOrder[(turn - 1) % 2];
    this.state.draftTurn = turn;
    this.state.draftSid = sid;
    const now = Date.now();
    this.state.draftNow = now;
    this.state.draftDeadline = now + DRAFT_TURN_MS;
    const p = this.state.players.get(sid);
    this.state.statusText = '选筛选 · 第 ' + turn + '/' + DRAFT_TURNS + ' 轮 · 轮到 ' + this.nameOf(sid) + (p?.isBot ? '（电脑）' : '');
    this.draftTimer = this.clock.setTimeout(() => this.resolveDraftTurn(turn, null, 'timeout'), DRAFT_TURN_MS);
    if (p?.isBot) {
      const delay = 1200 + Math.random() * 1800; // 电脑在 1.2~3 秒内行动
      this.draftBotTimer = this.clock.setTimeout(() => this.botDraft(turn, sid), delay);
    }
  }

  botDraft(turn, sid) {
    if (this.state.phase !== 'draft' || this.state.draftTurn !== turn || this.state.draftSid !== sid) return;
    const tags = this.currentTags();
    const options = FILTER_TAGS.filter((tg) => !tags.includes(tg) && filterPool([...tags, tg]).length > 0);
    // 电脑多数时候选一个不会让候选为 0 的标签；约 25% 概率放弃（没有可选标签时只能放弃）
    if (!options.length || Math.random() < 0.25) {
      this.resolveDraftTurn(turn, null, 'pass');
      return;
    }
    this.resolveDraftTurn(turn, options[(Math.random() * options.length) | 0], 'pick');
  }

  handleDraftPick(client, payload) {
    if (this.state.phase !== 'draft') {
      client.send('draftError', { message: '现在不是选筛选阶段' });
      return;
    }
    const turn = this.state.draftTurn;
    if (payload && Number.isFinite(Number(payload.turn)) && Number(payload.turn) !== turn) {
      client.send('draftError', { message: '这一轮已经结束了' });
      return;
    }
    if (client.sessionId !== this.state.draftSid) {
      client.send('draftError', { message: '还没轮到你选' });
      return;
    }
    if (Date.now() > this.state.draftDeadline) {
      // 超时后提交无效：按放弃处理当前轮
      this.resolveDraftTurn(turn, null, 'timeout');
      client.send('draftError', { message: '已超时，这一轮算放弃' });
      return;
    }
    const tag = payload && typeof payload.tag === 'string' ? payload.tag : '';
    if (!FILTER_TAGS.includes(tag)) {
      client.send('draftError', { message: '没有这个筛选标签' });
      return;
    }
    const tags = this.currentTags();
    if (tags.includes(tag)) {
      client.send('draftError', { message: '「' + tag + '」已经选过了' });
      return;
    }
    if (filterPool([...tags, tag]).length === 0) {
      client.send('draftError', { message: '加上「' + tag + '」后没有符合的球员，换一个吧' });
      return;
    }
    this.resolveDraftTurn(turn, tag, 'pick');
  }

  resolveDraftTurn(turn, tag, reason) {
    if (this.state.phase !== 'draft' || this.state.draftTurn !== turn) return;
    this.clearDraftTimers(false);
    const sid = this.state.draftSid;
    const p = this.state.players.get(sid);
    if (tag) this.state.filters = [...this.currentTags(), tag].join(',');
    this.draftHistory.push({
      turn,
      sid,
      name: this.nameOf(sid),
      isBot: !!p?.isBot,
      tag: tag || null,
      reason: tag ? 'pick' : reason,
    });
    this.state.draftLog = JSON.stringify(this.draftHistory);
    this.refreshPoolInfo();
    this.startDraftTurn(turn + 1);
  }

  clearDraftTimers(all = true) {
    if (this.draftTimer) { this.draftTimer.clear(); this.draftTimer = null; }
    if (this.draftBotTimer) { this.draftBotTimer.clear(); this.draftBotTimer = null; }
    if (all && this.draftClockTimer) { this.draftClockTimer.clear(); this.draftClockTimer = null; }
  }

  finishDraft() {
    if (this.state.phase !== 'draft') return;
    this.clearDraftTimers(true);
    this.state.draftSid = '';
    this.state.draftDeadline = 0;
    this.state.phase = 'waiting'; // beginGame 从 waiting 开始
    this.beginGame(true);
  }

  // ---------------- 联机好友房：双方共同选筛选 ----------------
  handleToggleFilter(client, payload) {
    if (this.state.mode !== 'private' || this.state.phase !== 'waiting') return;
    const me = this.state.players.get(client.sessionId);
    if (!me) return;
    const tag = payload && typeof payload.tag === 'string' ? payload.tag : '';
    if (!FILTER_TAGS.includes(tag)) return;
    const tags = this.currentTags();
    if (tags.includes(tag)) {
      this.state.filters = tags.filter((x) => x !== tag).join(',');
    } else {
      if (filterPool([...tags, tag]).length === 0) {
        client.send('filterError', { message: '加上「' + tag + '」后没有符合的球员，不能选' });
        return;
      }
      this.state.filters = [...tags, tag].join(',');
    }
    this.refreshPoolInfo();
    const now = this.currentTags();
    this.state.statusText = me.nickname + (tags.includes(tag) ? ' 取消了' : ' 选择了') + '「' + tag + '」' +
      (now.length ? '，当前筛选：' + now.join(' + ') : '，当前没有筛选');
  }

  beginGame(fromDraft = false) {
    if (this.state.phase !== 'waiting') return;
    const tags = this.state.filters ? this.state.filters.split(',').filter(Boolean) : [];
    const pool = filterPool(tags);
    if (!pool.length) {
      this.state.statusText = '当前筛选下没有球员，请调整后重试';
      return;
    }
    this.target = pool[(Math.random() * pool.length) | 0];
    this.finishCount = 0;
    if (!fromDraft) {
      this.roundNo += 1;
      this.matchId = this.roomId + ':' + this.roundNo + ':' + Date.now();
      this.recorded = false;
      this.savePromise = null;
      this.participants = new Map();
      for (const [sid, p] of this.state.players.entries()) {
        this.participants.set(sid, {
          userId: p.userId,
          nickname: p.nickname,
          isBot: !!p.isBot,
          left: false,
        });
      }
    }
    this.state.revealName = '';
    this.state.revealEn = '';
    this.state.revealNo = 0;
    this.state.winnerId = '';
    for (const p of this.state.players.values()) {
      p.tries = 0;
      p.done = false;
      p.won = false;
      p.finishOrder = 0;
      p.lastGuessName = '';
      p.ready = true;
    }
    this.lock();
    this.state.rematchHost = false;
    this.state.rematchGuest = false;
    this.state.guessCount = (this.state.guessCount || 0) + 1;
    this.state.phase = 'playing';
    const finalTags = this.currentTags();
    this.state.statusText = (this.state.mode === 'match'
      ? '比赛开始！每人 30 次机会，谁先猜中谁获胜'
      : '比赛开始！同一位球星，比谁先猜中') + (finalTags.length ? '（筛选：' + finalTags.join(' + ') + '）' : '（无筛选）');
    this.patchMeta();
    if (this.matchFillTimer) {
      this.matchFillTimer.clear();
      this.matchFillTimer = null;
    }
    this.scheduleBotPlay();
  }

  scheduleBotPlay() {
    // 电脑不再自己按时间猜。每一轮等玩家猜完之后，再由 replyAfterPlayer 让电脑猜一次。
    this.botPending = 0;
    this.botGuessed = new Set(); // 电脑本局猜过的球员
    this.botClues = []; // 电脑本局每次猜测拿到的提示
    if (this.botGuessTimer) {
      this.botGuessTimer.clear();
      this.botGuessTimer = null;
    }
  }

  replyAfterPlayer(playerSid) {
    const player = this.state.players.get(playerSid);
    if (!player || player.isBot || !this.target) return;
    const botEntry = [...this.state.players.entries()].find(([, p]) => p.isBot);
    if (!botEntry) return;
    if (this.state.phase !== 'playing' || botEntry[1].done) return;
    this.botPending = (this.botPending || 0) + 1;
    if (this.botGuessTimer) return;
    this.scheduleBotReply();
  }

  // 电脑像普通玩家一样推理：从当前筛选后的球员池里，排除自己猜过的，
  // 只保留仍符合自己此前所有提示的候选，再从中随机选一个。
  chooseBotGuess() {
    const pool = filterPool(this.currentTags());
    const guessed = this.botGuessed || new Set();
    const clues = this.botClues || [];
    const candidates = pool.filter((p) => !guessed.has(p.n) && clues.every((clue) => fitsClue(clue, p)));
    // 只从仍符合提示的候选里选；候选为空时不猜，绝不退回去直接提交答案
    if (!candidates.length) return null;
    return candidates[(Math.random() * candidates.length) | 0];
  }

  scheduleBotReply() {
    const botEntry = [...this.state.players.entries()].find(([, p]) => p.isBot);
    if (!botEntry || !this.target) return;
    const [botSid, bot] = botEntry;
    this.botGuessTimer = this.clock.setTimeout(() => {
      this.botGuessTimer = null;
      if (this.state.phase !== 'playing' || bot.done) {
        this.botPending = 0;
        return;
      }
      this.botPending = Math.max(0, (this.botPending || 1) - 1);
      const pick = this.chooseBotGuess();
      if (pick) {
        if (!this.botGuessed) this.botGuessed = new Set();
        if (!this.botClues) this.botClues = [];
        this.botGuessed.add(pick.n);
        // 和普通玩家一样，提交后拿到 compare 的提示并记住
        this.botClues.push(readClue(pick, compare(pick, this.target)));
        this.applyGuess(botSid, pick);
      }
      if (this.botPending > 0 && this.state.phase === 'playing' && !bot.done) this.scheduleBotReply();
    }, 700 + Math.random() * 600);
  }

  handleGuess(client, payload) {
    if (this.state.phase !== 'playing') return;
    const player = this.state.players.get(client.sessionId);
    if (!player || player.done || player.isBot) return;
    const q = payload && typeof payload.query === 'string' ? payload.query : '';
    const guess = findPlayer(q);
    if (!guess) {
      client.send('guessError', { message: '找不到这位球员，试试中文名或英文名' });
      return;
    }
    const last = this.lastGuess.get(client.sessionId);
    if (last && norm(last) === norm(guess.n)) {
      client.send('guessError', { message: '已经猜过这一位了' });
      return;
    }
    // prevent duplicate exact same player in tries list - track via last only is weak; use tries + name log on client
    this.applyGuess(client.sessionId, guess, client);
  }

  applyGuess(sessionId, guess, client = null) {
    const player = this.state.players.get(sessionId);
    if (!player || player.done || this.state.phase !== 'playing' || !this.target) return;
    player.tries += 1;
    this.lastGuess.set(sessionId, guess.n);
    const cells = compare(guess, this.target);
    const correct = guess.n === this.target.n;
    const payload = {
      name: guess.n,
      en: guess.e,
      cells,
      correct,
      tries: player.tries,
    };
    if (client) client.send('guessResult', payload);
    else {
      // bot: no private UI needed; humans see tries via state
    }
    // 只告诉其他人「对方猜了第几次」，不带球员名和对比结果，避免泄露对方猜了谁
    const pub = {
      sessionId,
      nickname: player.nickname,
      isBot: !!player.isBot,
      correct,
      tries: player.tries,
    };
    for (const c of this.clients) {
      if (c.sessionId === sessionId) continue;
      try { c.send('rivalGuess', pub); } catch (_) {}
    }

    const max = this.state.maxTries; // 0 = unlimited
    if (correct) {
      this.finishPlayer(sessionId, true);
    } else if (max > 0 && player.tries >= max) {
      this.finishPlayer(sessionId, false);
    }
    if (!player.isBot) this.replyAfterPlayer(sessionId);
  }

  finishPlayer(sessionId, won) {
    const player = this.state.players.get(sessionId);
    if (!player || player.done) return;
    player.done = true;
    player.won = won;
    this.finishCount += 1;
    player.finishOrder = this.finishCount;
    if (won && !this.state.winnerId) {
      this.state.winnerId = player.userId;
    }
    if (won && this.state.mode === 'match') {
      // 匹配模式：先猜中者立刻获胜，比赛马上结束，对方不能再继续猜
      for (const p of this.state.players.values()) {
        if (!p.done) {
          p.done = true;
          p.won = false;
          p.finishOrder = ++this.finishCount;
        }
      }
      this.endGame();
      return;
    }
    if (won) {
      for (const p of this.state.players.values()) {
        if (p.isBot && !p.done) {
          p.done = true;
          p.won = false;
          p.finishOrder = ++this.finishCount;
        }
      }
    }
    if ([...this.state.players.values()].every((p) => p.done)) {
      this.endGame();
    } else if (won) {
      this.state.statusText = (player.isBot ? '电脑对手' : player.nickname) + ' 已猜中！对方还可继续';
    } else if (this.state.mode === 'match') {
      this.state.statusText = (player.isBot ? '电脑对手' : player.nickname) + ' 已用完 30 次机会仍未猜中，等对方猜完';
    }
  }

  endGame() {
    if (this.state.phase === 'finished') return;
    this.state.phase = 'finished';
    if (this.target) {
      this.state.revealName = this.target.n;
      this.state.revealEn = this.target.e;
      this.state.revealNo = this.target.no;
    }
    const ranked = [...this.state.players.values()].slice().sort((a, b) => {
      if (a.won !== b.won) return a.won ? -1 : 1;
      if (a.won && b.won) return a.tries - b.tries || a.finishOrder - b.finishOrder;
      return a.finishOrder - b.finishOrder;
    });
    const top = ranked[0];
    const isMatch = this.state.mode === 'match';
    if (top?.won) {
      this.state.winnerId = top.userId;
      const topSid = [...this.state.players.entries()].find(([, p]) => p === top)?.[0];
      const guessed = !!(this.target && this.lastGuess.get(topSid) === this.target.n);
      if (isMatch) {
        if (top.isBot) {
          this.state.statusText = guessed ? '电脑对手先猜中了，电脑对手获胜（这是电脑，不是真人）' : '电脑对手获胜（这是电脑，不是真人）';
        } else {
          this.state.statusText = guessed ? top.nickname + ' 先猜中，获胜' : top.nickname + ' 获胜';
        }
      } else {
        this.state.statusText = top.isBot
          ? '电脑对手猜中了（这是电脑，不是真人）'
          : top.nickname + ' 获胜（更少次数或更快）';
      }
    } else {
      this.state.statusText = isMatch ? '双方都用完 30 次机会仍未猜中，平局，双方都不加分' : '本局无人猜中';
    }
    this.patchMeta();
    if (this.botGuessTimer) {
      this.botGuessTimer.clear();
      this.botGuessTimer = null;
    }
    this.recordMatch();
  }

  /** 服务端权威结算：只在一局真正结束（phase 变为 finished）时执行一次 */
  recordMatch() {
    if (this.recorded) return;
    this.recorded = true;
    const parts = this.participants;
    if (!parts || !parts.size) return;
    // 用当前房间内玩家的最终数据补全快照
    for (const [sid, p] of this.state.players.entries()) {
      const snap = parts.get(sid);
      if (!snap) continue;
      snap.tries = p.tries;
      snap.won = p.won;
      snap.done = p.done;
    }
    const all = [...parts.entries()];
    const winnerId = this.state.winnerId || '';
    const mode = this.state.mode === 'private' ? 'private' : 'match';
    const maxTries = this.state.maxTries | 0;
    const entries = [];
    for (const [sid, me] of all) {
      if (me.isBot) continue; // 电脑对手不进记录、不进榜
      const opp = all.find(([osid]) => osid !== sid)?.[1] || null;
      let result;
      if (winnerId && me.userId === winnerId) result = 'win';
      else if (me.left && !me.done) result = 'unfinished';
      else if (!winnerId) result = 'draw';
      else result = 'loss';
      entries.push({
        sid,
        userId: me.userId,
        nickname: me.nickname,
        mode,
        maxTries,
        opponentName: opp ? (opp.isBot ? '电脑对手' : opp.nickname) : '（无对手）',
        opponentIsBot: !!(opp && opp.isBot),
        result,
        tries: me.tries | 0,
        answerName: this.target ? this.target.n : '',
        answerEn: this.target ? this.target.e : '',
        filters: this.state.filters || '',
        points: matchPoints(mode, maxTries, result, !!(opp && opp.isBot)),
      });
    }
    if (!entries.length) return;
    const matchId = this.matchId;
    this.savePromise = saveMatchRecords(matchId, entries)
      .then((res) => {
        for (const e of entries) {
          const client = this.clients.find((c) => c.sessionId === e.sid);
          if (!client) continue;
          try {
            client.send('matchRecorded', {
              saved: !!res.ok,
              matchId,
              mode: e.mode,
              result: e.result,
              points: e.points,
            });
          } catch (_) {}
        }
      })
      .catch((err) => console.error('[battle] recordMatch error', err));
  }

  onJoin(client, _options, auth) {
    if (this.state.phase !== 'waiting') {
      throw new Error('GAME_ALREADY_STARTED');
    }
    const isFirst = this.state.players.size === 0;
    const player = new Player({
      userId: auth.userid,
      nickname: auth.nickname || '虎扑玩家',
      isBot: false,
      ready: this.state.mode === 'match',
      tries: 0,
      done: false,
      won: false,
      finishOrder: 0,
      lastGuessName: '',
    });
    this.state.players.set(client.sessionId, player);
    if (isFirst) this.state.hostId = client.sessionId;
    if (this.state.mode === 'private') {
      this.state.statusText =
        this.state.players.size < 2 ? '等待好友加入，房间码 ' + this.state.roomCode : '两人已到齐，两人可一起选筛选，由房主点开始';
    } else {
      this.state.statusText = this.state.players.size < 2 ? '正在匹配对手…' : '匹配成功，即将开始';
      if (this.state.players.size >= 2 && this.matchFillTimer) {
        this.matchFillTimer.clear();
        this.matchFillTimer = null;
      }
      this.maybeAutoStart();
    }
  }

  onDrop(client) {
    this.allowReconnection(client, 30);
    const player = this.state.players.get(client.sessionId);
    if (player) this.state.statusText = player.nickname + ' 连接中断，正在重连…';
  }

  onReconnect(client) {
    const player = this.state.players.get(client.sessionId);
    if (player) this.state.statusText = player.nickname + ' 已重连';
  }

  onLeave(client) {
    const player = this.state.players.get(client.sessionId);
    const wasPlaying = this.state.phase === 'playing' && player && !player.done;
    const leftDuringDraft = this.state.phase === 'draft' && !!player;
    const leftDuringGame = this.state.phase === 'playing' && player;
    if ((leftDuringGame || leftDuringDraft) && this.participants && this.participants.has(client.sessionId)) {
      const snap = this.participants.get(client.sessionId);
      snap.left = leftDuringDraft ? true : !player.done;
      if (leftDuringDraft) { snap.tries = 0; snap.won = false; snap.done = false; }
      snap.tries = player.tries;
      snap.won = player.won;
      snap.done = player.done;
    }
    this.state.players.delete(client.sessionId);
    this.lastGuess.delete(client.sessionId);
    if (this.state.mode === 'private') {
      this.state.rematchHost = false;
      this.state.rematchGuest = false;
    }
    if (this.state.hostId === client.sessionId) {
      const next = [...this.state.players.entries()].find(([id, p]) => !p.isBot)?.[0];
      this.state.hostId = next || '';
    }
    if (leftDuringDraft) {
      this.clearDraftTimers(true);
      const others = [...this.state.players.values()];
      if (others.length >= 1) {
        // 与对局中离开一致：留下的一方获胜
        const other = others[0];
        other.won = true;
        other.done = true;
        other.finishOrder = other.finishOrder || ++this.finishCount;
        this.state.winnerId = other.userId;
        this.state.draftSid = '';
        this.state.draftDeadline = 0;
        this.state.phase = 'playing';
        this.endGame();
        this.state.statusText = (player?.nickname || '对手') + ' 在选筛选阶段离开，' + (other.isBot ? '电脑对手' : other.nickname) + ' 获胜';
      } else {
        this.state.phase = 'waiting';
      }
    }
    if (wasPlaying) {
      const alive = [...this.state.players.values()].filter((p) => !p.done);
      if (alive.length === 1) {
        const other = alive[0];
        other.won = true;
        other.done = true;
        other.finishOrder = other.finishOrder || ++this.finishCount;
        this.state.winnerId = other.userId;
        this.endGame();
      } else if (alive.length === 0) {
        this.endGame();
      } else {
        this.state.statusText = (player?.nickname || '对手') + ' 已离开';
      }
    }
    if (this.state.players.size === 0) {
      this.state.phase = 'waiting';
      this.state.statusText = '房间已空';
    }
  }

  onDispose() {
    if (this.state.roomCode) roomCodeIndex.delete(this.state.roomCode);
    if (this.matchFillTimer) this.matchFillTimer.clear();
    if (this.botGuessTimer) this.botGuessTimer.clear();
    this.clearDraftTimers(true);
  }
}
