// 单机记录房间：前端单机一局结束时加入并发送 'solo'，服务端校验后写入 guess_solo_records。
// 身份优先取平台校验过的虎扑账号；没有登录时用客户端匿名 id（anon: 前缀）或 guest。
// 任何错误都只回一条结果消息，不影响 match/private 房间。
import { Room } from '@colyseus/core';
import { readPlayer } from '@hupu-tech/shaper-cloud';
import { recordSoloGame } from '../db.js';
import { sanitizeSoloRecord } from '../solo.js';

export class SoloRoom extends Room {
  maxClients = 500;
  autoDispose = true;
  handled = new Set();

  static onAuth(_token, _options, context) {
    try {
      return readPlayer(context?.headers) || null;
    } catch (_) {
      return null;
    }
  }

  onLeave(client) {
    this.handled.delete(client.sessionId);
  }

  onCreate() {
    // 没人发消息时也尽快回收
    this.clock.setTimeout(() => { try { this.disconnect(); } catch (_) {} }, 30000);
    this.onMessage('solo', (client, payload) => this.handleSolo(client, payload));
    this.onMessage('*', () => {});
  }

  async handleSolo(client, payload) {
    if (this.handled.has(client.sessionId)) {
      try { client.send('solo_result', { ok: true, duplicate: true }); } catch (_) {}
      return;
    }
    this.handled.add(client.sessionId);
    let reply;
    try {
      const checked = sanitizeSoloRecord(payload, client.auth);
      if (!checked.ok) {
        reply = { ok: false, reason: checked.reason };
      } else {
        const saved = await recordSoloGame(checked.record);
        reply = saved.ok ? { ok: true, duplicate: !saved.inserted } : { ok: false, reason: 'db_unavailable' };
      }
    } catch (e) {
      console.error('[battle] solo record failed:', e?.code || e?.message || e);
      reply = { ok: false, reason: 'error' };
    }
    try { client.send('solo_result', reply); } catch (_) {}
    this.clock.setTimeout(() => { try { client.leave(); } catch (_) {} }, 200);
  }
}
