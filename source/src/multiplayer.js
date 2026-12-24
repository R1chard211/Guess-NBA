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

let matchDiff = 15; // 匹配模式难度：默认中等 15 次

function diffLabel(maxTries) {
  if (!maxTries) return '体验（不限次数）';
  if (maxTries === 30) return '简单 30 次';
  if (maxTries === 15) return '中等 15 次';
  if (maxTries === 8) return '困难 8 次';
  return maxTries + ' 次';
}

const FILTER_TAGS = ['全明星', '名人堂', '21世纪', '现役', '退役', '国际球员', '后卫', '前锋', '中锋'];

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
      };
      sync();
      ['nickname', 'isBot', 'ready', 'tries', 'done', 'won'].forEach((k) => $cb.listen(player, k, sync));
    });
    $cb.onRemove('players', (_p, sessionId) => {
      players.delete(sessionId);
      syncPlayers();
    });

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
        ' · 难度：' +
        diffLabel(st.maxTries) +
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
      if (readyWrap) readyWrap.hidden = !(st.phase === 'waiting' && st.mode === 'private');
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
      }
      renderFilterUI();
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
      }
    };

    $cb.listen(r.state, 'statusText', refreshState);
    $cb.listen(r.state, 'phase', refreshState);
    $cb.listen(r.state, 'roomCode', refreshState);
    $cb.listen(r.state, 'maxTries', refreshState);
    $cb.listen(r.state, 'filters', refreshState);
    $cb.listen(r.state, 'revealName', refreshState);
    $cb.listen(r.state, 'hostId', refreshState);
    ['draftTurn', 'draftSid', 'draftDeadline', 'draftLog', 'poolSize', 'blocked'].forEach((k) => $cb.listen(r.state, k, refreshState));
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
        sbox.innerHTML = FILTER_TAGS.map((tg) => {
          const on = tags.includes(tg);
          const blk = !on && blocked.includes(tg);
          return '<button type="button" data-tag="' + tg + '" class="' + (on ? 'on' : '') + (blk ? ' blocked' : '') + '"' +
            (blk ? ' disabled title="加上后没有符合的球员"' : '') + ' aria-pressed="' + on + '">' + tg +
            (blk ? '<small>无候选</small>' : '') + '</button>';
        }).join('');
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
      if (msg.correct) ui.setStatus('你猜中了！等待结算…');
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
      const feed = $('mp-feed');
      if (!feed) return;
      const line = document.createElement('div');
      line.className = 'mp-feed-line';
      line.textContent =
        (msg.isBot ? '电脑对手' : msg.nickname) +
        (msg.correct ? ' 猜中了！' : ' 猜了 ' + msg.name + '（第 ' + msg.tries + ' 次）');
      feed.prepend(line);
    });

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
      r.send('ready', { ready: true });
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
      const r = await c.joinOrCreate('guess', { mode: 'match', roomCode: '', maxTries: matchDiff });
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
    ui.setStatus('点「开始匹配」寻找对手；若暂时没人，会匹配标明身份的电脑对手。匹配成功后双方轮流选筛选（每人两次机会，每轮 5 秒），然后开始竞速。');
  });
  $('mp-create')?.addEventListener('click', createPrivate);
  $('mp-join')?.addEventListener('click', joinPrivate);
  $('mp-match')?.addEventListener('click', quickMatch);
  $('mp-start')?.addEventListener('click', () => {
    if (!room) return;
    room.send('setConfig', { maxTries: currentMax() });
    room.send('ready', { ready: true });
    room.send('start');
  });
  $('mp-ready')?.addEventListener('click', () => room?.send('ready', { ready: true }));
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

  function sendGuess() {
    ui.setError('');
    const q = ($('mp-guess')?.value || '').trim();
    if (!q || !room) return;
    room.send('guess', { query: q });
    if ($('mp-guess')) $('mp-guess').value = '';
  }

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
        return '<div class="rec">' +
          '<div class="rec-top"><span class="rec-res ' + esc(r.result) + '">' + (resText[r.result] || esc(r.result)) + '</span>' +
          '<span><span class="tag">' + modeText + '</span><span class="tag">' + esc(diffLabel(r.maxTries)) + '</span></span>' +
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

// 匹配模式难度选择
(function initMatchDiff() {
  const box = $('mp-diff-btns');
  if (!box) return;
  [['体验', 0, '不加分'], ['简单', 30, '+2'], ['中等', 15, '+5'], ['困难', 8, '+10']].forEach(([name, n, pts]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.n = String(n);
    b.textContent = name + (n ? ' ' + n + '次' : '') + ' ' + pts;
    b.onclick = () => {
      matchDiff = n;
      [...box.children].forEach((x) => x.classList.toggle('on', x === b));
    };
    if (n === matchDiff) b.classList.add('on');
    box.append(b);
  });
})();
