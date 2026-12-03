import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {startLocalServer} from '../../server/local.mjs';
import {openLocalStore} from '../../server/local-store.mjs';
import {freshWall} from '../../public/fair.mjs';

test('预约对局在局间重启且全员断开时照常发下一局', async t => {
  const directory = mkdtempSync(join(tmpdir(),'cosmos-offline-match-'));
  t.after(() => rmSync(directory, {recursive:true,force:true}));
  const filename = join(directory,'cosmos.sqlite');
  const prep = openLocalStore(filename);
  const wall = await freshWall();
  let code;
  try {
    for (const key of ['north','east','south','west']) {
      const state = prep.lobbies.reserve('0001',{key,name:key,bot:false,autoSort:true,voice:'original'},'east',wall);
      if (state.match) code = state.match.code;
    }
    const room = await prep.store.read(code);
    delete room.clock;
    room.match.phase = 'result';
    room.match.result = {reason:'draw',repeat:false};
    room.settlement = {startedAt:0, confirmAt:[0,0,0,0], presentedAt:[null,null,null,null], confirmed:[false,false,false,false]};
    room.version = 2;
    assert.equal(await prep.store.update(room,1),true);
  } finally { prep.close(); }
  const host = await startLocalServer({port:0,dataDir:directory});
  const observer = openLocalStore(filename);
  try {
    const deadline = Date.now()+3000;
    let room;
    do {
      await delay(10);
      room = await observer.store.read(code);
    } while (room.version === 2 && Date.now() < deadline);
    assert.notEqual(room.match.commitment,wall.commitment);
    assert.equal(room.match.handNumber,2);
    assert.equal(room.match.phase,'turn');
    assert.deepEqual(observer.lobbies.read('0001',null).queues.east,{waiting:0,playing:4});
  } finally {
    observer.close();
    await new Promise(resolve => host.server.close(resolve));
  }
});
