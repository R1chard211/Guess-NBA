import { defineServer, defineRoom } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';
import { runtime } from '@hupu-tech/shaper-cloud';
import { clusterOptions } from '@hupu-tech/shaper-colyseus';
import { GuessRoom } from './rooms/GuessRoom.js';
import { RecordsRoom } from './rooms/RecordsRoom.js';
import { closeDb } from './db.js';

const server = defineServer({
  transport: new WebSocketTransport(),
  rooms: {
    // private：用房间码分桶；match：roomCode 固定为空串，走 joinOrCreate
    // match：固定 30 次，不再按难度分桶
    guess: defineRoom(GuessRoom).filterBy(['mode', 'roomCode']),
    records: defineRoom(RecordsRoom),
  },
  ...clusterOptions(),
});

await server.listen(runtime.port, runtime.host);
console.log(`[battle] guess service listening on ${runtime.host}:${runtime.port}`);
process.once('SIGTERM', () => { closeDb(); });
