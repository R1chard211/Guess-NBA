// 战绩查询房间：前端加入后，服务端按可信身份（onAuth 读取的虎扑账号）返回
// 本人的比赛记录（匹配 + 联机）和全服匹配积分榜。只读，不接受客户端传来的用户标识。
import { Room } from '@colyseus/core';
import { readPlayer } from '@hupu-tech/shaper-cloud';
import { loadPlayerStats } from '../db.js';

export class RecordsRoom extends Room {
  maxClients = 200;
  autoDispose = true;

  static onAuth(_token, _options, context) {
    const player = readPlayer(context.headers);
    if (!player) throw new Error('PLAYER_AUTH_REQUIRED');
    return player;
  }

  onCreate() {
    this.onMessage('fetch', (client) => this.sendStats(client));
  }

  async sendStats(client) {
    const userId = client.auth?.userid;
    if (!userId) {
      client.send('stats', { ok: false, reason: 'no_identity' });
      return;
    }
    const data = await loadPlayerStats(userId);
    try {
      client.send('stats', data.ok ? data : { ok: false, reason: 'db_unavailable' });
    } catch (_) {}
  }

  onJoin(client) {
    this.sendStats(client);
  }
}
