import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {startLocalServer} from '../../server/local.mjs';

test('公共房与個室分场匹配，八人同场开两桌，重启可以回到原座位', {timeout:20000}, async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'cosmos-reservations-'));
  let host = await startLocalServer({dataDir, port:0});
  const close = () => new Promise(resolve => host.server.close(resolve));
  const stream = new AbortController();
  t.after(async () => {
    stream.abort();
    await close();
    await rm(dataDir, {force:true, recursive:true});
  });
  async function api(path, player, data) {
    const response = await fetch(host.url + '/api/' + path, {
      method:data ? 'POST' : 'GET',
      headers:{'Content-Type':'application/json', ...(player && {Authorization:'Bearer ' + player.token})},
      body:data && JSON.stringify(data),
      signal:AbortSignal.timeout(5000)
    });
    const result = await response.json();
    assert.ok(response.ok, path + ' ' + response.status + ' ' + (result.error || ''));
    return result;
  }
  const players = Array.from({length:10}, (_, i) => ({
    name:'客' + (i+1), token:randomBytes(32).toString('hex')
  }));
  const publicRoom = 'lobbies/0001';
  const idle = {waiting:0, playing:0};
  assert.deepEqual((await api(publicRoom)).queues, {east:idle, south:idle});
  const create = {name:players[0].name, idempotencyKey:randomUUID()};
  const {code} = await api('lobbies', players[0], create);
  assert.match(code, /^\d{4}$/);
  assert.notEqual(code, '0001');
  assert.equal((await api('lobbies', players[0], create)).code, code);
  const privateRoom = 'lobbies/' + code;
  const reserve = (path, player, mode) => api(path + '/reserve', player, {name:player.name, mode});
  await Promise.all(players.slice(1,9).map(p => api(privateRoom+'/join', p, {name:p.name})));
  const watching = await fetch(host.url + '/api/' + privateRoom + '/events', {
    headers:{Authorization:'Bearer ' + players[0].token}, signal:stream.signal
  });
  assert.match(watching.headers.get('content-type'), /^text\/event-stream/);
  const reader = watching.body.pipeThrough(new TextDecoderStream()).getReader();
  let frames = '';
  async function observeAtLeast(version) {
    while (![...frames.matchAll(/^data: (\d+)$/gm)].some(m => Number(m[1]) >= version)) {
      const {value, done} = await reader.read();
      assert.equal(done, false);
      frames += value;
    }
  }
  await reserve(publicRoom, players[9], 'east');
  const pendingSouth = await reserve(privateRoom, players[8], 'south');
  await observeAtLeast(pendingSouth.version);
  await reserve(privateRoom, players[0], 'east');
  await reserve(privateRoom, players[0], 'east');
  const three = await Promise.all(players.slice(1,3).map(p => reserve(privateRoom, p, 'east')));
  assert.equal(Math.max(...three.map(s => s.queues.east.waiting)), 3);
  const edited = await api(privateRoom+'/preferences', players[0], {mode:'east', voice:'female', autoSort:false});
  assert.deepEqual(edited.preferences, {voice:'female', autoSort:false});
  assert.equal(edited.queues.east.waiting, 3);
  assert.equal((await api(privateRoom)).preferences, null);
  const lateEdit = {mode:'east', voice:'original', autoSort:true};
  await api(publicRoom+'/preferences', players[0], lateEdit);
  await api(privateRoom+'/preferences', players[0], {...lateEdit, mode:'south'});
  const fourth = await reserve(privateRoom, players[3], 'east');
  assert.deepEqual(fourth.queues.east, {waiting:0, playing:4});
  const frozen = await api(privateRoom+'/preferences', players[0], lateEdit);
  assert.equal(frozen.match.seat, 0);
  assert.equal(frozen.preferences, null);
  const game = await api('rooms/' + frozen.match.code, players[0]);
  assert.equal(game.seats[0].voice, 'female');
  assert.equal(game.game.controls.autoSort, false);
  await Promise.all(players.slice(4,8).map(p => reserve(privateRoom, p, 'east')));
  const privateState = await api(privateRoom, players[8]);
  await observeAtLeast(privateState.version);
  stream.abort();
  assert.deepEqual(privateState.queues, {east:{waiting:0,playing:8}, south:{waiting:1,playing:0}});
  assert.equal(privateState.reserved, 'south');
  assert.equal(privateState.match, null);
  assert.deepEqual((await api(publicRoom)).queues, {east:{waiting:1,playing:0}, south:idle});
  const before = await Promise.all(players.slice(0,8).map(p => api(privateRoom, p)));
  const tableCodes = [...new Set(before.map(s => s.match.code))];
  assert.equal(tableCodes.length, 2);
  for (const gameCode of tableCodes) {
    const seats = before.filter(s => s.match.code === gameCode).map(s => s.match.seat);
    assert.deepEqual(seats.sort(), [0,1,2,3]);
  }
  await close();
  host = await startLocalServer({dataDir, port:0});
  for (const [index, p] of players.slice(0,8).entries()) {
    const {match, reserved} = await api(privateRoom, p);
    assert.deepEqual(match, before[index].match);
    assert.equal(reserved, null);
    const view = await api('rooms/' + match.code, p);
    assert.equal(view.seat, match.seat);
    assert.equal(view.game.players[match.seat].name, p.name);
    assert.deepEqual(view.seats.map(s => s.bot), [false,false,false,false]);
    assert.deepEqual(view.game.players.map((s,i)=>s.hand ? i : null).filter(i=>i !== null), [match.seat]);
  }
  assert.deepEqual((await api(privateRoom+'/cancel', players[8], {})).queues.south, idle);
  const afterCancel = await api(privateRoom+'/preferences', players[8], {...lateEdit,mode:'south'});
  assert.equal(afterCancel.reserved, null);
  assert.deepEqual(afterCancel.queues.south, idle);
  assert.deepEqual((await api(publicRoom+'/cancel', players[9], {})).queues.east, idle);
});
