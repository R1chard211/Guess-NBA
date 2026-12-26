import { Client, Callbacks } from '@colyseus/sdk';


function makeRoomCode(len = 5) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < len; i++) out += chars[(Math.random() * chars.length) | 0];
  return out;
}

function $(id) {
  return document.getElementById(id);
}

async function getBattleConnection() {
  const params = new URLSearchParams(location.search);
  const server = params.get('server');
  if (server) {
    return { url: server.replace(/\/$/, ''), headers: {} };
  }
  if (window.__SHAPER_DEV__?.battleUrl) {
    return { url: window.__SHAPER_DEV__.battleUrl, headers: window.__SHAPER_DEV__.headers || {} };
  }
  const cloud = window.ShaperAI?.cloud;
  if (cloud?.getService) {
    return cloud.getService('battle');
  }
  throw new Error('联机服务未就绪：请用 shaper dev 打开，或在地址后加 ?server=服务地址。上线前还需要开通云服务并部署 battle。');
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

const MATCH_MAX_TRIES = 30; // 匹配模式固定每人 30 次，不选难度

function diffLabel(maxTries) {
  if (!maxTries) return '体验（不限次数）';
  if (maxTries === 30) return '简单 30 次';
  if (maxTries === 15) return '中等 15 次';
  if (maxTries === 8) return '困难 8 次';
  return maxTries + ' 次';
}

const FILTER_TAGS = ['全明星', '名人堂', '21世纪', '现役', '退役', '国际球员', '后卫', '前锋', '中锋', '20年代', '10年代', '00年代', '90年代', '东部', '西部', '总冠军球员'];

function splitTags(s) {
  return String(s || '').split(',').filter(Boolean);
}

function parseLog(s) {
  try {
    const a = JSON.parse(s || '[]');
    return Array.isArray(a) ? a : [];
  } catch (_) {
    return [];
  }
}

function draftLogHtml(log, players, mySession, curTurn, phase) {
  const rows = [];
  for (let i = 1; i <= 4; i++) {
    const e = log.find((x) => x.turn === i);
    if (e) {
      const who = esc(e.name) + (e.isBot ? '（电脑）' : '') + (e.sid === mySession ? '（你）' : '');
      if (e.tag) rows.push('<li>第 ' + i + ' 轮 · ' + who + ' 选了 <b>' + esc(e.tag) + '</b></li>');
      else rows.push('<li class="skip">第 ' + i + ' 轮 · ' + who + (e.reason === 'timeout' ? ' 超时未选，放弃' : ' 放弃') + '</li>');
    } else if (phase === 'draft' && i === curTurn) {
      rows.push('<li class="cur">第 ' + i + ' 轮 · 进行中…</li>');
    } else {
      rows.push('<li class="skip">第 ' + i + ' 轮 · 待进行</li>');
    }
  }
  return '<b>选筛选过程</b><ol>' + rows.join('') + '</ol>';
}

function currentMax() {
  const m = window.getMAX ? window.getMAX() : 15;
  return m === Infinity ? 0 : m;
}

function renderCells(cells) {
  return cells
    .map((c) => '<div class="' + (c.cls || '') + '"><small>' + c.k + '</small>' + c.v + '</div>')
    .join('');
}

const normName = (s) => String(s || '').toLowerCase().replace(/[^a-z\u4e00-\u9fff]/g, '');
// 与单机一致：中文名、英文名和别名都参与匹配
const searchNames = (p) => [p.n, p.e, ...(p.al || [])].map(normName);
const matchesSearch = (p, v) => searchNames(p).some((s) => s.includes(v));

function playerListHtml(players, myId) {
  const arr = [];
  players.forEach((p, sid) => {
    const you = sid === myId ? '（你）' : '';
    const bot = p.isBot ? ' · 电脑' : '';
    const st = p.done ? (p.won ? (p.tries ? '已猜中' : '获胜') : '未猜中') : p.tries + ' 次';
    arr.push('<li><b>' + p.nickname + you + bot + '</b><span>' + st + '</span></li>');
  });
  return '<ul class="mp-players">' + arr.join('') + '</ul>';
}

export function initMultiplayer() {
  let client = null;
  let room = null;
  let mySession = '';
  let mode = 'private';

  const ui = {
    setStatus(text) {
      const el = $('mp-status');
      if (el) el.textContent = text || '';
    },
    setError(text) {
      const el = $('mp-error');
      if (el) {
        el.hidden = !text;
        el.textContent = text || '';
      }
    },
  };

  function leaveRoom() {
    try {
      room?.leave();
    } catch (_) {}
    room = null;
    mySession = '';
    { const rp = $('mp-result'); if (rp) rp.hidden = true; }
    if (mode === 'private') {
      if ($('mp-create-row')) $('mp-create-row').hidden = false;
      if ($('mp-join-row')) $('mp-join-row').hidden = false;
    }
    $('mp-race')?.classList.remove('on');
    $('mp-lobby')?.classList.add('on');
  }

  async function ensureClient() {
    if (client) return client;
    const { url, headers } = await getBattleConnection();
    client = new Client(url, { headers });
    return client;
  }

  function bindRoom(r) {
    room = r;
    mySession = r.sessionId;
    const $cb = Callbacks.get(r);
    const players = new Map();

    const syncPlayers = () => {
      const html = playerListHtml(players, mySession);
      const box = $('mp-playerbox');
      if (box) box.innerHTML = html;
      const box2 = $('mp-race-players');
      if (box2) box2.innerHTML = html;
      renderRival();
    };
    // 自己已结束（用完次数，或匹配中对方先猜中）时收起输入框
    const syncGuessWrap = () => {
      const meP = players.get(mySession);
      const gw = $('mp-guess-wrap');
      if (gw) gw.hidden = r.state.phase === 'finished' || !!(meP && meP.done);
    };

    $cb.onAdd('players', (player, sessionId) => {
      const sync = () => {
        players.set(sessionId, {
          userId: player.userId,
          nickname: player.nickname,
          isBot: !!player.isBot,
          ready: !!player.ready,
          tries: player.tries || 0,
          done: !!player.done,
          won: !!player.won,
        });
        syncPlayers();
        syncGuessWrap();
      };
      sync();
      ['nickname', 'isBot', 'ready', 'tries', 'done', 'won'].forEach((k) => $cb.listen(player, k, sync));
    });
    $cb.onRemove('players', (_p, sessionId) => {
      players.delete(sessionId);
      syncPlayers();
      setTimeout(() => { if (room === r) refreshState(); }, 0);
    });


    // ---------- 每局 UI：双方记录分两边、搜索候选、结果弹窗 ----------
    let rivalMarks = []; // 对方每一次猜测：只记录是否猜中，不记录猜了谁

    function resetRoundUI() {
      rivalMarks = [];
      if ($('mp-mylist')) $('mp-mylist').innerHTML = '';
      if ($('mp-feed')) $('mp-feed').innerHTML = '';
      if ($('mp-end')) { $('mp-end').hidden = true; $('mp-end').innerHTML = ''; }
      if ($('mp-record')) { $('mp-record').hidden = true; $('mp-record').textContent = ''; }
      if ($('mp-guess')) $('mp-guess').value = '';
      if ($('mp-sug')) $('mp-sug').innerHTML = '';
      if ($('mp-guess-wrap')) $('mp-guess-wrap').hidden = false;
      ui.setError('');
      hideResult();
      renderRival();
    }

    function rivalEntry() {
      const st = r.state;
      if (!st.players) return null;
      let found = null;
      st.players.forEach((p, sid) => { if (sid !== mySession && !found) found = { sid, p }; });
      return found;
    }

    function renderRival() {
      const list = $('mp-rival-list');
      if (!list) return;
      const st = r.state;
      const rv = rivalEntry();
      const me = players.get(mySession);
      const nameEl = $('mp-rival-name');
      const statusEl = $('mp-rival-status');
      const max = st.mode === 'match' ? MATCH_MAX_TRIES : (st.maxTries || 0);
      const myCount = $('mp-my-count');
      if (myCount) {
        const mine = $('mp-mylist') ? $('mp-mylist').children.length : 0;
        const myEnd = me && me.done ? (me.won ? ' · 已猜中' : (max && (me.tries || 0) >= max ? ' · 已用完次数，未猜中' : ' · 未猜中')) : '';
        myCount.textContent = myEnd + ' · 已猜 ' + mine + ' 次' +
          (max ? '，共 ' + max + ' 次' : '');
      }
      const empty = $('mp-mylist-empty');
      if (empty) empty.hidden = !!($('mp-mylist') && $('mp-mylist').children.length);
      if (!rv) {
        if (nameEl) nameEl.textContent = '';
        if (statusEl) statusEl.textContent = '对方已离开';
        list.innerHTML = '';
        return;
      }
      const p = rv.p;
      const tries = p.tries || 0;
      while (rivalMarks.length < tries) rivalMarks.push(false);
      if (p.done && p.won && tries > 0) rivalMarks[tries - 1] = true;
      const nm = (p.isBot ? '电脑对手（电脑）' : p.nickname) || '对方';
      if (nameEl) nameEl.textContent = nm;
      let status;
      if (p.done && p.won) status = p.isBot && !tries ? '对方获胜' : '对方已猜中（第 ' + tries + ' 次）';
      else if (p.done && max && tries >= max) status = '对方已用完 ' + max + ' 次，未猜中';
      else if (p.done && st.phase === 'finished') status = '对方未猜中 · 共猜了 ' + tries + ' 次';
      else if (p.done) status = '对方已结束 · 共猜了 ' + tries + ' 次';
      else status = '对方已猜 ' + tries + ' 次' + (max ? '，共 ' + max + ' 次' : '');
      if (statusEl) statusEl.textContent = status;
      const rows = [];
      for (let i = tries; i >= 1; i--) {
        const ok = !!rivalMarks[i - 1];
        rows.push('<li class="' + (ok ? 'ok' : '') + '">第 ' + i + ' 次' + (ok ? ' · 猜中' : ' · 已猜') + '</li>');
      }
      if (!rows.length) rows.push('<li>对方还没有猜</li>');
      list.innerHTML = rows.join('');
    }

    function resultKey() {
      return (r.state.guessCount || 0) + ':' + (r.state.revealName || '') + ':' + (r.state.winnerId || '');
    }

    function hideResult() {
      const pop = $('mp-result');
      if (pop) pop.hidden = true;
    }

    function maybeShowResult() {
      const st = r.state;
      if (st.phase !== 'finished' || room !== r) return;
      const pop = $('mp-result');
      if (!pop) return;
      const key = resultKey();
      if (r._closedResultKey === key) return;
      const me = st.players?.get ? st.players.get(mySession) : null;
      const rv = rivalEntry();
      const winnerId = st.winnerId || '';
      const myName = me ? me.nickname : '你';
      const rvName = rv ? (rv.p.isBot ? '电脑对手（电脑）' : rv.p.nickname) : '对方';
      const title = $('mp-result-title');
      const sub = $('mp-result-sub');
      let cls = 'draw';
      let t = '';
      let subT = '';
      if (!winnerId) {
        cls = 'draw';
        t = '平局';
        subT = st.mode === 'match' ? '双方都用完 30 次机会仍未猜中，双方都不加分' : '本局无人猜中';
      } else if (me && winnerId === me.userId) {
        cls = 'win';
        t = '你获胜！';
        subT = myName + ' 获胜';
      } else {
        cls = 'lose';
        t = rvName + ' 获胜';
        subT = '你输了';
      }
      if (title) { title.textContent = t; title.className = 'mp-result-title ' + cls; }
      if (sub) sub.textContent = subT;
      const card = $('mp-result-card');
      if (card) {
        card.innerHTML = st.revealName
          ? '<div class="card"><b>' + esc(st.revealNo || '') + '</b>' + esc(st.revealName) + '<br>' + esc(st.revealEn || '') + '</div>'
          : '';
      }
      const detail = $('mp-result-detail');
      if (detail) {
        const bits = [];
        bits.push('答案：' + (st.revealName || '未揭晓'));
        if (me) bits.push('你猜了 ' + (me.tries || 0) + ' 次');
        if (rv) bits.push('对方猜了 ' + (rv.p.tries || 0) + ' 次');
        if (st.statusText) bits.push(st.statusText);
        detail.textContent = bits.join(' · ');
      }
      pop.hidden = false;
      pop.dataset.key = key;
    }

    // 搜索候选：与单机一致，按当前筛选范围匹配中文名或英文名
    function suggestionPool() {
      const all = window.P || [];
      const tags = splitTags(r.state.filters);
      if (!tags.length) return all;
      return all.filter((p) => tags.every((tg) => p.tags && p.tags[tg]));
    }
    function renderSuggestions() {
      const box = $('mp-sug');
      const input = $('mp-guess');
      if (!box || !input) return;
      box.innerHTML = '';
      const wrap = $('mp-guess-wrap');
      if (r.state.phase !== 'playing' || (wrap && wrap.hidden)) return;
      const v = normName(input.value);
      if (!v) return;
      suggestionPool()
        .filter((p) => matchesSearch(p, v))
        .slice(0, 6)
        .forEach((p) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.textContent = p.n + '  ' + p.e;
          b.dataset.name = p.n;
          box.append(b);
        });
    }
    function syncSuggestions() {
      const wrap = $('mp-guess-wrap');
      if (r.state.phase !== 'playing' || (wrap && wrap.hidden)) {
        if ($('mp-sug')) $('mp-sug').innerHTML = '';
      }
    }
    r._renderSuggestions = renderSuggestions;

    const refreshState = () => {
      const st = r.state;
      ui.setStatus(st.statusText || '');
      const codeEl = $('mp-code');
      if (codeEl) {
        codeEl.textContent = st.roomCode || '—';
        codeEl.dataset.code = st.roomCode || '';
      }
      $('mp-meta').textContent =
        '模式：' +
        (st.mode === 'private' ? '好友房' : '匹配') +
        ' · ' +
        (st.mode === 'match' ? '每人 ' + MATCH_MAX_TRIES + ' 次，先猜中者获胜' : '难度：' + diffLabel(st.maxTries)) +
        (st.filters ? ' · 筛选：' + st.filters : '');
      const hostControls = $('mp-host-controls');
      if (hostControls) {
        hostControls.hidden = !(st.phase === 'waiting' && st.mode === 'private');
      }
      const startBtn = $('mp-start');
      if (startBtn) {
        const n = st.players ? st.players.size : 0;
        // Schema Map may not expose size on proxy — count via playerbox list length fallback
        startBtn.hidden = !(st.hostId === mySession && st.phase === 'waiting' && st.mode === 'private');
      }
      const readyWrap = $('mp-ready-wrap');
      if (readyWrap) readyWrap.hidden = true; // 好友房由房主开始，不再需要「准备」
      const readyBtn = $('mp-ready');
      if (readyBtn) readyBtn.hidden = false;
      const shared = $('mp-shared');
      if (shared) shared.hidden = !(st.phase === 'waiting' && st.mode === 'private');
      if (st.phase === 'draft') {
        $('mp-lobby')?.classList.remove('on');
        $('mp-race')?.classList.remove('on');
        $('mp-draft')?.classList.add('on');
      } else {
        $('mp-draft')?.classList.remove('on');
      }
      if (st.phase === 'playing' || st.phase === 'finished') {
        $('mp-lobby')?.classList.remove('on');
        $('mp-race')?.classList.add('on');
      } else if (st.phase === 'waiting' && $('mp-race')?.classList.contains('on')) {
        // 联机好友房「再来一局」：从结算页回到房间等待
        $('mp-race')?.classList.remove('on');
        $('mp-lobby')?.classList.add('on');
        resetRoundUI();
      }
      const isHost = st.hostId === mySession;
      const guestWait = $('mp-guest-wait');
      if (guestWait) guestWait.hidden = !(st.phase === 'waiting' && st.mode === 'private' && !isHost);
      const hostHint = $('mp-host-controls')?.querySelector('p');
      if (hostHint && st.mode === 'private') hostHint.hidden = !isHost;
      // 已在好友房里时，收起「创建房间 / 加入房间」，避免误点离开当前房间
      if (st.mode === 'private') {
        if ($('mp-create-row')) $('mp-create-row').hidden = true;
        if ($('mp-join-row')) $('mp-join-row').hidden = true;
      }
      const rematchRow = $('mp-rematch-row');
      if (rematchRow) {
        const showRematch = st.phase === 'finished' && st.mode === 'private';
        rematchRow.hidden = !showRematch;
        const rb = $('mp-rematch');
        const note = $('mp-rematch-note');
        const mine = isHost ? st.rematchHost : st.rematchGuest;
        const theirs = isHost ? st.rematchGuest : st.rematchHost;
        let pc = 0; if (st.players) st.players.forEach(() => { pc += 1; });
        const alone = pc < 2;
        if (rb) {
          rb.disabled = !!mine || alone;
          rb.textContent = mine ? '已选择再来一局' : '再来一局';
        }
        if (note) {
          note.textContent = alone ? '对方已离开，无法再来一局'
            : mine && !theirs ? '等待对方也点「再来一局」'
            : !mine && theirs ? '对方想再来一局，点「再来一局」继续'
            : '双方都点「再来一局」后回到房间，可重新选筛选';
        }
      }
      renderFilterUI();
      // 自己已经结束（例如用完次数）但比赛还没结束时，收起输入框，等对方
      const meP = players.get(mySession);
      const gw = $('mp-guess-wrap');
      syncGuessWrap();
      if (st.phase === 'finished') {
        const end = $('mp-end');
        if (end) {
          end.hidden = false;
          end.innerHTML =
            (st.revealName
              ? '<div class="card"><b>' +
                (st.revealNo || '') +
                '</b>' +
                (st.revealName || '') +
                '<br>' +
                (st.revealEn || '') +
                '</div>'
              : '') +
            '<p>' +
            (st.statusText || '') +
            '</p>';
        }
        $('mp-guess-wrap').hidden = true;
        renderRival();
        maybeShowResult();
      } else {
        if (st.phase !== 'finished') hideResult();
      }
      if (st.phase === 'playing') {
        const key = st.guessCount || 0;
        if (r._roundKey !== key) {
          r._roundKey = key;
          resetRoundUI();
        }
        renderRival();
      }
      syncSuggestions();
    };

    $cb.listen(r.state, 'statusText', refreshState);
    $cb.listen(r.state, 'phase', refreshState);
    $cb.listen(r.state, 'roomCode', refreshState);
    $cb.listen(r.state, 'maxTries', refreshState);
    $cb.listen(r.state, 'filters', refreshState);
    $cb.listen(r.state, 'revealName', refreshState);
    $cb.listen(r.state, 'hostId', refreshState);
    ['draftTurn', 'draftSid', 'draftDeadline', 'draftLog', 'poolSize', 'blocked', 'rematchHost', 'rematchGuest', 'guessCount', 'winnerId'].forEach((k) => $cb.listen(r.state, k, refreshState));
    refreshState();

    // ---------- 筛选 UI ----------
    function serverNow() {
      const st = r.state;
      // 用服务端时间校正本机时钟偏差
      if (st.draftNow) return Date.now() + (st.draftNow - (r._draftNowLocal || Date.now()));
      return Date.now();
    }
    let lastDraftNow = 0;
    function offsetNow() {
      const st = r.state;
      if (st.draftNow !== lastDraftNow) {
        lastDraftNow = st.draftNow;
        r._draftNowLocal = Date.now();
      }
      return st.draftNow ? st.draftNow + (Date.now() - r._draftNowLocal) : Date.now();
    }

    function renderFilterUI() {
      const st = r.state;
      const tags = splitTags(st.filters);
      const blocked = splitTags(st.blocked);
      // 联机好友房：共同选筛选
      const sbox = $('mp-shared-tags');
      if (sbox && st.mode === 'private') {
        const html = FILTER_TAGS.map((tg) => {
          const on = tags.includes(tg);
          const blk = !on && blocked.includes(tg);
          return '<button type="button" data-tag="' + tg + '" class="' + (on ? 'on' : '') + (blk ? ' blocked' : '') + '"' +
            (blk ? ' disabled title="加上后没有符合的球员"' : '') + ' aria-pressed="' + on + '">' + tg +
            (blk ? '<small>无候选</small>' : '') + '</button>';
        }).join('');
        if (sbox._html !== html) {
          sbox._html = html;
          sbox.innerHTML = html;
        }
        const info = $('mp-shared-info');
        if (info) {
          info.textContent = (tags.length ? '当前筛选：' + tags.join(' + ') + '（同时满足）' : '当前没有筛选，从全部球员中抽取') +
            ' · 候选 ' + (st.poolSize ?? '') + ' 人' + (blocked.length ? ' · 划线的标签加上后没有球员，不能选' : '');
        }
      }
      // 匹配：选筛选阶段
      if (st.mode === 'match') {
        const log = parseLog(st.draftLog);
        const myTurn = st.phase === 'draft' && st.draftSid === mySession;
        const dbox = $('mp-draft-tags') || $('draft-tags');
        if (dbox) {
          dbox.innerHTML = FILTER_TAGS.map((tg) => {
            const on = tags.includes(tg);
            const blk = !on && blocked.includes(tg);
            const dis = !myTurn || on || blk;
            return '<button type="button" data-tag="' + tg + '" class="' + (on ? 'on' : '') + (blk ? ' blocked' : '') + '"' +
              (dis ? ' disabled' : '') + '>' + tg + (on ? '<small>已选</small>' : blk ? '<small>无候选</small>' : '') + '</button>';
          }).join('');
        }
        const pool = $('draft-pool');
        if (pool) {
          pool.textContent = (tags.length ? '已选筛选：' + tags.join(' + ') + '（同时满足）' : '还没有选出筛选') +
            ' · 候选 ' + (st.poolSize ?? '') + ' 人';
        }
        const rnd = $('draft-round');
        if (rnd) rnd.textContent = '选筛选 · 第 ' + (st.draftTurn || 1) + ' / 4 轮';
        const turnEl = $('draft-turn');
        if (turnEl) {
          const tp = st.players?.get ? st.players.get(st.draftSid) : null;
          const nm = tp ? (tp.isBot ? '电脑对手（电脑）' : tp.nickname) : '…';
          turnEl.textContent = myTurn ? '轮到你选！请在 5 秒内点一个标签' : '轮到 ' + nm + ' 选' + (tp?.isBot ? '' : '');
          turnEl.classList.toggle('mine', myTurn);
        }
        // 双方各自的机会
        const dp = $('draft-players');
        if (dp && st.players) {
          const arr = [];
          st.players.forEach((p, sid) => {
            const used = log.filter((e) => e.sid === sid).length;
            const mine = log.filter((e) => e.sid === sid && e.tag).map((e) => e.tag);
            arr.push('<div class="' + (st.phase === 'draft' && st.draftSid === sid ? 'turn' : '') + '"><b>' + esc(p.nickname) +
              (sid === mySession ? '（你）' : '') + (p.isBot ? ' · 电脑' : '') + '</b>已用 ' + used + '/2 次机会' +
              (mine.length ? '<br>选了：' + esc(mine.join('、')) : '') + '</div>');
          });
          dp.innerHTML = arr.join('');
        }
        const dl = $('draft-log');
        if (dl) dl.innerHTML = draftLogHtml(log, st.players, mySession, st.draftTurn, st.phase);
        const rl = $('mp-race-draftlog');
        if (rl) {
          rl.hidden = !log.length;
          rl.innerHTML = log.length ? draftLogHtml(log, st.players, mySession, 0, st.phase) : '';
        }
      }
      const rf = $('mp-race-filters');
      if (rf && (st.phase === 'playing' || st.phase === 'finished')) {
        rf.innerHTML = '<b>本局筛选：</b>' + (tags.length
          ? tags.map((tg) => '<span class="tag">' + esc(tg) + '</span>').join('') + '<small>（同时满足）</small>'
          : '无筛选（全部球员）');
      }
      tickDraft();
    }

    function tickDraft() {
      const st = r.state;
      const tEl = $('draft-timer');
      const bar = $('draft-bar');
      if (!tEl) return;
      if (st.phase !== 'draft' || !st.draftDeadline) {
        tEl.textContent = '–';
        return;
      }
      const leftMs = Math.max(0, st.draftDeadline - offsetNow());
      tEl.textContent = String(Math.ceil(leftMs / 1000));
      tEl.classList.toggle('urgent', leftMs <= 2000);
      if (bar) bar.style.width = Math.min(100, (leftMs / 5000) * 100) + '%';
    }
    const draftTicker = setInterval(() => {
      if (room !== r) { clearInterval(draftTicker); return; }
      if (r.state.phase === 'draft') tickDraft();
    }, 200);
    r._renderFilterUI = renderFilterUI;

    $('draft-tags')?.replaceWith($('draft-tags').cloneNode(true));
    $('draft-tags')?.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-tag]');
      if (!b || b.disabled || room !== r) return;
      ui.setError('');
      r.send('draftPick', { tag: b.dataset.tag, turn: r.state.draftTurn });
    });
    $('mp-shared-tags')?.replaceWith($('mp-shared-tags').cloneNode(true));
    $('mp-shared-tags')?.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-tag]');
      if (!b || b.disabled || room !== r) return;
      ui.setError('');
      r.send('toggleFilter', { tag: b.dataset.tag });
    });
    r.onMessage('draftError', (msg) => ui.setError(msg?.message || '选择失败'));
    r.onMessage('filterError', (msg) => ui.setError(msg?.message || '不能选择这个标签'));

    r.onMessage('guessResult', (msg) => {
      const list = $('mp-mylist');
      if (!list || !msg) return;
      const el = document.createElement('div');
      el.className = 'g';
      el.innerHTML =
        '<b>' +
        msg.name +
        ' · ' +
        msg.en +
        '</b><div class="c">' +
        renderCells(msg.cells || []) +
        '</div>';
      list.prepend(el);
      renderRival();
      if (msg.correct) ui.setStatus(r.state.mode === 'match' ? '你先猜中了！' : '你猜中了！等待结算…');
    });
    r.onMessage('matchRecorded', (msg) => {
      const box = $('mp-record');
      if (!box || !msg) return;
      const resText = { win: '胜利', loss: '失败', draw: '平局', unfinished: '未完成' }[msg.result] || '';
      let txt = '本局已记入比赛记录 · 结果：' + resText;
      if (msg.mode === 'match') {
        txt += ' · 匹配积分 ' + (msg.points > 0 ? '+' + msg.points : '+0');
      } else {
        txt += ' · 联机模式不计匹配积分';
      }
      if (!msg.saved) txt = '本局结果：' + resText + '（比赛记录暂时无法保存）';
      box.textContent = txt;
      box.hidden = false;
      cachedStats = null;
    });

    r.onMessage('guessError', (msg) => ui.setError(msg?.message || '猜测失败'));
    r.onMessage('rivalGuess', (msg) => {
      if (!msg || msg.sessionId === mySession) return;
      // 对方猜了什么不显示，只记录对方进行到第几次
      const k = Number(msg.tries) || 0;
      if (k > 0) {
        while (rivalMarks.length < k) rivalMarks.push(false);
        if (msg.correct) rivalMarks[k - 1] = true;
      }
      renderRival();
    });
    r.onMessage('startError', (msg) => ui.setError(msg?.message || '不能开始'));

    r.onDrop(() => ui.setStatus('连接中断，正在重连…'));
    r.onReconnect(() => ui.setStatus('已重连'));
    r.onLeave(() => {
      ui.setStatus('已离开房间');
      leaveRoom();
    });

    // 联机好友房：难度沿用房主在「开始游戏」页的设置；筛选由房间内双方共同点选
    // 刚进房时 hostId 可能还没同步到客户端，所以改为 hostId 一确定就补发一次
    let hostCfgSent = false;
    const sendHostCfg = () => {
      if (hostCfgSent || r.state.mode !== 'private' || r.state.hostId !== mySession) return;
      hostCfgSent = true;
      r.send('setConfig', { maxTries: currentMax() || 0 });
    };
    sendHostCfg();
    $cb.listen(r.state, 'hostId', sendHostCfg);
  }

  async function createPrivate() {
    ui.setError('');
    try {
      const c = await ensureClient();
      leaveRoom();
      mode = 'private';
      const code = makeRoomCode(5);
      const r = await c.create('guess', { mode: 'private', roomCode: code });
      bindRoom(r);
      $('mp-lobby')?.classList.add('on');
      ui.setStatus('房间已创建，把房间码发给好友');
    } catch (e) {
      ui.setError(e?.message || String(e));
    }
  }

  async function joinPrivate() {
    ui.setError('');
    const code = ($('mp-join-code')?.value || '').trim().toUpperCase();
    if (!code) {
      ui.setError('请输入房间码');
      return;
    }
    try {
      const c = await ensureClient();
      leaveRoom();
      mode = 'private';
      const r = await c.join('guess', { mode: 'private', roomCode: code });
      bindRoom(r);
    } catch (e) {
      ui.setError(e?.message || String(e));
    }
  }

  async function quickMatch() {
    ui.setError('');
    try {
      const c = await ensureClient();
      leaveRoom();
      mode = 'match';
      showMpShell('match');
      ui.setStatus('正在匹配…超过约 12 秒会匹配电脑对手（会标明是电脑）');
      const r = await c.joinOrCreate('guess', { mode: 'match', roomCode: '' });
      bindRoom(r);
    } catch (e) {
      ui.setError(e?.message || String(e));
    }
  }

  function showMpShell(kind) {
    window.showPanel?.(kind === 'match' ? 'panel-match' : 'panel-online');
    const root = $('mp-root');
    const host = kind === 'match' ? $('panel-match') : $('panel-online');
    if (root && host) {
      host.appendChild(root);
      root.style.display = 'block';
    }
    if ($('mp-title')) $('mp-title').textContent = kind === 'match' ? '匹配模式' : '联机模式';
    if ($('mp-join-row')) $('mp-join-row').hidden = kind === 'match';
    if ($('mp-create-row')) $('mp-create-row').hidden = kind === 'match';
    const rp = $('mp-result'); if (rp) rp.hidden = true;
    if ($('mp-sug')) $('mp-sug').innerHTML = '';
    if ($('mp-rival-list')) $('mp-rival-list').innerHTML = '';
    if ($('mp-rematch-row')) $('mp-rematch-row').hidden = true;
    if ($('mp-code-row')) $('mp-code-row').hidden = kind === 'match';
    if ($('mp-match-row')) $('mp-match-row').hidden = kind !== 'match';
    $('mp-lobby')?.classList.add('on');
    $('mp-race')?.classList.remove('on');
    $('mp-draft')?.classList.remove('on');
    if ($('mp-race-draftlog')) { $('mp-race-draftlog').hidden = true; $('mp-race-draftlog').innerHTML = ''; }
    if ($('mp-end')) { $('mp-end').hidden = true; $('mp-end').innerHTML = ''; }
    if ($('mp-record')) { $('mp-record').hidden = true; $('mp-record').innerHTML = ''; }
    if ($('mp-mylist')) $('mp-mylist').innerHTML = '';
    if ($('mp-feed')) $('mp-feed').innerHTML = '';
    if ($('mp-guess-wrap')) $('mp-guess-wrap').hidden = false;
  }

  $('btn-online')?.addEventListener('click', () => {
    showMpShell('private');
    ui.setError('');
    ui.setStatus('可创建房间或输入房间码加入。进房后两人一起选筛选，由房主点开始；难度沿用房主设置。');
  });
  $('btn-match')?.addEventListener('click', () => {
    showMpShell('match');
    ui.setError('');
    ui.setStatus('点「开始匹配」寻找对手；若暂时没人，会匹配标明身份的电脑对手。匹配成功后双方轮流选筛选（每人两次机会，每轮 5 秒），然后开始比赛。匹配固定每人 30 次机会，谁先猜中谁获胜；双方都用完 30 次则平局。');
  });
  $('mp-create')?.addEventListener('click', createPrivate);
  $('mp-join')?.addEventListener('click', joinPrivate);
  $('mp-match')?.addEventListener('click', quickMatch);
  $('mp-start')?.addEventListener('click', () => {
    if (!room) return;
    room.send('setConfig', { maxTries: currentMax() });
    room.send('start');
  });
  $('mp-rematch')?.addEventListener('click', () => {
    if (!room) return;
    ui.setError('');
    room.send('rematch');
  });
  // 好友房不再使用「准备」按钮
  $('mp-leave')?.addEventListener('click', () => {
    leaveRoom();
    const root = $('mp-root');
    if (root) root.style.display = 'none';
    window.showPanel?.('panel-home');
  });
  $('mp-leave3')?.addEventListener('click', () => {
    leaveRoom();
    const root = $('mp-root');
    if (root) root.style.display = 'none';
    window.showPanel?.('panel-home');
  });
  $('mp-leave2')?.addEventListener('click', () => {
    leaveRoom();
    const root = $('mp-root');
    if (root) root.style.display = 'none';
    window.showPanel?.('panel-home');
  });
  $('mp-guess-btn')?.addEventListener('click', sendGuess);
  $('mp-guess')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') sendGuess();
  });

  function sendGuess(name) {
    ui.setError('');
    let q = typeof name === 'string' ? name : ($('mp-guess')?.value || '').trim();
    if (!q || !room) return;
    if (typeof name !== 'string') {
      // 输入的不是完整名字时，若候选里只有一位或有完全同名的，按候选提交
      const sug = [...($('mp-sug')?.querySelectorAll('button[data-name]') || [])];
      const v = normName(q);
      const exact = sug.find((b) => normName(b.dataset.name) === v);
      if (exact) q = exact.dataset.name;
      else {
        // 输入的是别名（如「伦纳德」「vj」）时，换成该球员的正式中文名再提交
        const byAlias = (window.P || []).filter((p) => (p.al || []).some((a) => normName(a) === v));
        if (byAlias.length === 1) q = byAlias[0].n;
      }
    }
    room.send('guess', { query: q });
    if ($('mp-guess')) $('mp-guess').value = '';
    if ($('mp-sug')) $('mp-sug').innerHTML = '';
  }

  $('mp-guess')?.addEventListener('input', () => room?._renderSuggestions?.());
  $('mp-sug')?.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-name]');
    if (!b) return;
    sendGuess(b.dataset.name);
  });
  $('mp-result-close')?.addEventListener('click', () => {
    const pop = $('mp-result');
    if (!pop) return;
    if (room) room._closedResultKey = pop.dataset.key || '';
    pop.hidden = true;
  });

  // select room code text for manual copy (no clipboard API)
  $('mp-code')?.addEventListener('click', () => {
    const el = $('mp-code');
    if (!el) return;
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  });
}

// ---------- 匹配积分榜 & 比赛记录（服务端按虎扑账号保存） ----------
let cachedStats = null;
let statsClient = null;

function fmtTime(t) {
  const d = new Date(Number(t) || 0);
  const z = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + z(d.getMonth() + 1) + '-' + z(d.getDate()) + ' ' + z(d.getHours()) + ':' + z(d.getMinutes());
}

async function fetchStats() {
  const c = statsClient || (statsClient = new Client((await getBattleConnection()).url, { headers: (await getBattleConnection()).headers }));
  const room = await c.joinOrCreate('records', {});
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout')), 8000);
      room.onMessage('stats', (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      room.send('fetch');
    });
  } finally {
    try { room.leave(); } catch (_) {}
  }
}

function renderStatsError(text) {
  const a = $('points-lb');
  const b = $('records-list');
  if (a) a.innerHTML = '<div class="empty">' + esc(text) + '</div>';
  if (b) b.innerHTML = '<div class="empty">' + esc(text) + '</div>';
  if ($('points-me')) $('points-me').textContent = '';
}

function renderStats(data) {
  const board = $('points-lb');
  const me = $('points-me');
  if (board) {
    const rows = data.leaderboard || [];
    board.innerHTML = rows.length
      ? '<ol>' + rows.map((r, i) =>
          '<li><span><b>#' + (i + 1) + '</b> ' + esc(r.nickname) + (r.me ? '（我）' : '') +
          ' <small>胜 ' + r.wins + ' / ' + r.games + ' 局</small></span><span class="pts">' + r.points + ' 分</span></li>').join('') + '</ol>'
      : '<div class="empty">还没有人获得匹配积分。去「匹配模式」赢一局吧。</div>';
  }
  if (me && data.me) {
    me.textContent = '我的匹配积分：' + data.me.points + ' 分' +
      (data.me.games ? ' · ' + data.me.games + ' 局 · 胜 ' + data.me.wins + ' 局' : ' · 还没打过匹配') +
      (data.me.rank ? ' · 第 ' + data.me.rank + ' 名' : '');
  }
  const list = $('records-list');
  if (list) {
    const recs = data.records || [];
    if (!recs.length) {
      list.innerHTML = '<div class="empty">还没有比赛记录。打一局匹配或联机后会出现在这里。</div>';
    } else {
      const resText = { win: '胜', loss: '负', draw: '平', unfinished: '未完成' };
      list.innerHTML = recs.map((r) => {
        const modeText = r.mode === 'private' ? '联机' : '匹配';
        const opp = r.opponentIsBot ? '电脑对手' : r.opponent;
        const pts = r.mode === 'match' ? '+' + (r.points || 0) + ' 分' : '不计积分';
        const triesText = r.mode === 'match' && r.maxTries === 30 ? '30 次' : diffLabel(r.maxTries);
        return '<div class="rec">' +
          '<div class="rec-top"><span class="rec-res ' + esc(r.result) + '">' + (resText[r.result] || esc(r.result)) + '</span>' +
          '<span><span class="tag">' + modeText + '</span><span class="tag">' + esc(triesText) + '</span></span>' +
          '<span class="rec-pts">' + pts + '</span></div>' +
          '<div class="rec-line">对手：' + esc(opp) + ' · 我猜了 ' + r.tries + ' 次</div>' +
          '<div class="rec-line">筛选：' + (r.filters ? esc(splitTags(r.filters).join(' + ')) : '无筛选') + '</div>' +
          '<div class="rec-line">答案：' + esc(r.answer || '—') + (r.answerEn ? ' · ' + esc(r.answerEn) : '') + '</div>' +
          '<div class="rec-time">' + fmtTime(r.t) + '</div>' +
          '</div>';
      }).join('');
    }
  }
}

let statsSeq = 0;
async function refreshRecords() {
  const seq = ++statsSeq;
  if (!cachedStats) renderStatsError('正在读取比赛记录…');
  try {
    const data = await fetchStats();
    if (seq !== statsSeq) return;
    if (!data || !data.ok) {
      renderStatsError('比赛记录暂时读取不到（服务端记录暂不可用），请稍后再试。');
      return;
    }
    cachedStats = data;
    renderStats(data);
  } catch (e) {
    if (seq !== statsSeq) return;
    const msg = String(e?.message || e);
    renderStatsError(/登录|auth|AUTH|401/i.test(msg) ? '请先登录虎扑后查看匹配积分和比赛记录。' : '比赛记录暂时读取不到，请稍后再试。');
  }
}
window.refreshRecords = refreshRecords;

// 单机记录上报：后台静默发送，任何失败都吞掉，不影响游戏。
const SOLO_ANON_KEY = 'guessnba_anon_v1';
function soloAnonId() {
  try {
    let id = localStorage.getItem(SOLO_ANON_KEY);
    if (!id) {
      id = (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2)).replace(/[^A-Za-z0-9_-]/g, '');
      localStorage.setItem(SOLO_ANON_KEY, id);
    }
    return id;
  } catch (_) {
    return '';
  }
}

async function reportSoloGame(rec) {
  let room = null;
  try {
    const conn = await getBattleConnection();
    const c = new Client(conn.url, { headers: conn.headers || {} });
    room = await Promise.race([
      c.joinOrCreate('solo', {}),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 8000)),
    ]);
    const r = room;
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 5000);
      r.onMessage('solo_result', () => { clearTimeout(timer); resolve(); });
      r.onLeave(() => { clearTimeout(timer); resolve(); });
      r.send('solo', { ...rec, anonId: soloAnonId() });
    });
  } catch (_) {
    // 静默失败
  } finally {
    try { room?.leave(); } catch (_) {}
  }
}
window.reportSoloGame = reportSoloGame;
