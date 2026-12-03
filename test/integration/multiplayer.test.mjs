import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {verifyRecord} from '../../public/fair.mjs';
import {startLocalServer} from '../../server/local.mjs';

test('四人联机 · 同时入座、重连、打一局并共同确认下一局', {timeout:90000}, async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'cosmos-multiplayer-'));
  let host;
  t.after(async () => {
    try {
      if (host) await new Promise(resolve => host.server.close(resolve));
    } finally {
      await rm(dataDir, {recursive:true, force:true});
    }
  });
  host = await startLocalServer({dataDir, port:0});
  async function api(path, token, data, expected = 200) {
    const response = await fetch(host.url + '/api/rooms' + path, {
      method:data ? 'POST' : 'GET',
      headers:{'Content-Type':'application/json', ...(token ? {Authorization:'Bearer ' + token} : {})},
      body:data ? JSON.stringify(data) : undefined, signal:AbortSignal.timeout(10000)
    });
    const value = await response.json();
    assert.equal(response.status, expected, path + ' ' + (value.error ?? ''));
    return value;
  }

  const owner = await api('', null, {name:'房主', mode:'east', practice:false}, 201);
  const room = '/' + owner.code;
  const joinKeys = Array.from({length:3}, () => randomBytes(32).toString('hex'));
  const guests = await Promise.all(joinKeys.map((key, i) =>
    api(room + '/join', key, {name:'客人' + (i + 1)}, 201)));
  const seats = [owner, ...guests].sort((a, b) => a.seat - b.seat);
  assert.deepEqual(seats.map(s => s.seat), [0,1,2,3]);
  const overflow = await api(room + '/join', null, {name:'满桌'}, 409);
  assert.equal(overflow.error, '座位已满');
  const lobby = await api(room, owner.token);
  const started = await api(room + '/start', owner.token, {version:lobby.version});

  // Simulate a lost join response. This client has only its pre-join key
  // and must recover its original seat even if the host has already started.
  const restored = await api(room + '/join', joinKeys[0], {name:'客人1'});
  assert.equal(restored.seat, guests[0].seat);
  assert.equal(restored.token, guests[0].token);
  assert.equal(restored.version, started.version);
  const readAll = () => Promise.all(seats.map(s => api(room, s.token)));
  const wall = started.fair.commitment;
  let views = await readAll();
  const hands = views.flatMap(v => v.game.players[v.seat].hand);
  assert.equal(hands.length, 53);
  assert.equal(new Set(hands).size, 53);

  let decisions = 0;
  while (views[0].status === 'playing') {
    assert.ok(++decisions <= 350, '牌局未能推进到结算');
    const tables = views.map(({game:{seat, actions, controls, players, ...table}}) => {
      assert.deepEqual(players.flatMap((p, i) => p.hand ? [i] : []), [seat]);
      for (const event of table.publicLog) {
        if (event.type === 'draw' || event.type === 'rinshan') assert.ok(!Object.hasOwn(event, 'tile'));
      }
      const publicPlayers = players.map(({hand, drawnTile, ...visible}) => visible);
      return {table, publicPlayers};
    });
    for (const table of tables.slice(1)) assert.deepEqual(table, tables[0]);
    const actor = views.find(v => v.game.actions.length);
    assert.ok(actor, '无人能行动');
    const action = ['tsumo','ron','kan','pon','chi','riichi','discard','pass']
      .map(type => actor.game.actions.find(a => a.type === type)).find(Boolean);
    const payload = {version:actor.version, decisionId:actor.decisionClock.id, commitment:wall, action};
    const token = seats[actor.seat].token;
    await api(room + '/action', token, payload);
    if (decisions === 1) await api(room + '/action', token, payload, 409);
    views = await readAll();
  }

  const [ended] = views;
  assert.equal(ended.status, 'result');
  assert.equal(await verifyRecord(ended.records[0], wall), true);
  for (const view of views) {
    assert.deepEqual(view.game.result, ended.game.result);
    assert.deepEqual(view.records, ended.records);
  }
  const review = {version:ended.version, commitment:wall};
  const reviewDelay = Math.max(...views.map(v => v.settlement.confirmAt - v.settlement.serverNow));
  await sleep(Math.max(0, reviewDelay) + 25);
  await Promise.all(seats.map(s => api(room + '/presented', s.token, review)));
  await Promise.all(seats.map(s => api(room + '/next', s.token, review)));
  const next = await readAll();
  assert.notEqual(next[0].fair.commitment, wall);
  for (const v of next) {
    assert.equal(v.status, 'playing');
    assert.equal(v.fair.commitment, next[0].fair.commitment);
    assert.equal(v.records.length, 1);
  }
  t.diagnostic('四席完成 ' + decisions + ' 次操作，牌谱核验通过，已进入同一下一局。');
});
