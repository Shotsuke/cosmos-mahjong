import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {startLocalServer} from '../../server/local.mjs';

async function testTable(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'cosmos-live-'));
  let host;
  t.after(async () => {
    try {
      if (host) await new Promise(resolve => host.server.close(resolve));
    } finally {
      await rm(dataDir, {force:true, recursive:true});
    }
  });
  host = await startLocalServer({port:0, dataDir});
  let url = host.url + '/api/rooms';
  async function restart() {
    await new Promise(resolve => host.server.close(resolve));
    host = await startLocalServer({port:0,dataDir});
    url = host.url + '/api/rooms';
  }
  async function request(path, token, data, expected = 200) {
    const response = await fetch(url + path, {
      method:data ? 'POST' : 'GET',
      headers:{'Content-Type':'application/json', ...(token && {Authorization:'Bearer ' + token})},
      body:data ? JSON.stringify(data) : undefined, signal:AbortSignal.timeout(5000)
    });
    assert.equal(response.status, expected);
    return response.json();
  }
  async function watch(seat) {
    const disconnect = new AbortController();
    const response = await fetch(url + '/' + seat.code + '/events?since=' + seat.version, {
      headers:{Authorization:'Bearer ' + seat.token},
      signal:AbortSignal.any([disconnect.signal, AbortSignal.timeout(35000)])
    });
    assert.equal(response.headers.get('Content-Type'), 'text/event-stream');
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    async function next() {
      for (;;) {
        const end = buffer.indexOf('\n\n');
        if (end === -1) {
          const {done, value} = await reader.read();
          assert.ok(!done, '提前结束推送');
          buffer += value;
          continue;
        }
        const message = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (message.startsWith(':')) continue;
        const parts = /^id: (\d+)\nevent: version\ndata: (\d+)$/.exec(message);
        assert.ok(parts, '通知中应当只有房间版本号');
        assert.equal(parts[1], parts[2]);
        return Number(parts[1]);
      }
    }
    return {next, disconnect:() => disconnect.abort()};
  }
  const create = (practice = false) => request('', null, {mode:'east', practice, name:'房主'}, 201);
  return {request, watch, create, restart};
}

test('两个真人客户端同步入座时的固定声线，重连和服务器重启后仍保留', {timeout:10000}, async t => {
  const {request,watch,create,restart} = await testTable(t);
  const owner = await create(), path = '/' + owner.code;
  const one = await watch(owner);
  assert.equal(await one.next(),owner.version);
  const guest = await request(path+'/join',null,{name:'南',voice:'female'},201);
  const two = await watch(guest);
  assert.deepEqual(await Promise.all([one.next(),two.next()]), [guest.version,guest.version]);
  for (const token of [owner.token,guest.token]) await request(path+'/voice',token,{voice:'female'},404);
  const seated = await Promise.all([request(path,owner.token),request(path,guest.token)]);
  for (const view of seated) {
    assert.deepEqual(view.seats.slice(0,2).map(p => p.voice), ['original','female']);
    assert.equal(view.version,guest.version);
  }
  two.disconnect();
  const started = await request(path+'/start',owner.token,{version:guest.version});
  assert.equal(await one.next(), started.version);
  const resumed = await watch(guest);
  assert.equal(await resumed.next(), started.version);
  const rejoined = await request(path+'/join',guest.token,{name:'南',voice:'original'});
  assert.equal(rejoined.seats[1].voice,'female');
  await request(path+'/voice',guest.token,{voice:'original'},404);
  one.disconnect();
  resumed.disconnect();
  await restart();
  const restored = await Promise.all([request(path,owner.token),request(path,guest.token)]);
  assert.deepEqual(restored.map(r => r.seat), [0,1]);
  for (const room of restored) {
    assert.deepEqual(room.seats.map(p => p.voice), ['original','female','original','original']);
  }
});

test('订阅校验座位，推送本桌已提交的版本，重连补齐握手期间的变化', {timeout:10000}, async t => {
  const {request, watch, create} = await testTable(t);
  const [owner, other] = await Promise.all([create(), create()]);
  const room = '/' + owner.code, foreign = '/' + other.code;
  await request(room + '/events', null, null, 401);
  await request(room + '/events', other.token, null, 403);
  await request(foreign + '/join', null, {name:'甲'}, 201);
  const changes = await watch(owner);
  assert.equal(await changes.next(), owner.version);
  await request(foreign + '/join', null, {name:'乙'}, 201);
  const guest = await request(room + '/join', null, {name:'丙'}, 201);
  assert.equal(await changes.next(), guest.version);
  changes.disconnect();
  const [resumed, joined] = await Promise.all([
    watch(owner), request(room + '/join', null, {name:'丁'}, 201)
  ]);
  const first = await resumed.next();
  assert.ok(first === guest.version || first === joined.version);
  if (first < joined.version) assert.equal(await resumed.next(), joined.version);
  await request(room + '/start', owner.token, {version:owner.version}, 409);
  const started = await request(room + '/start', owner.token, {version:joined.version});
  assert.equal(started.version, joined.version + 1);
  assert.equal(await resumed.next(), started.version);
  // Leave the stream open: a normal server.close() must also release it.
});

test('仍在看牌的玩家只保持推送连接，结算到期自动进入下一局', {timeout:40000}, async t => {
  const {request, watch, create} = await testTable(t);
  const owner = await create(true);
  const room = '/' + owner.code;
  const changes = await watch(owner);
  let view = owner;
  for (let step = 0; view.status === 'playing'; step++) {
    assert.ok(step < 300);
    const action = ['tsumo','ron','pass','discard']
      .map(type => view.game.actions.find(a => a.type === type)).find(Boolean);
    if (action) {
      view = await request(room + '/action', owner.token, {
        version:view.version, commitment:view.game.commitment, decisionId:view.decisionClock.id, action
      });
    } else {
      let version;
      do { version = await changes.next(); } while (version <= view.version);
      view = await request(room, owner.token);
    }
  }
  assert.equal(view.status, 'result');
  let updated;
  do { updated = await changes.next(); } while (updated <= view.version);
  // The advancement was already committed and announced before this GET.
  const next = await request(room, owner.token);
  assert.equal(next.status, 'playing');
  assert.equal(next.version, updated);
  assert.notEqual(next.fair.commitment, view.fair.commitment);
});
