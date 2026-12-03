import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleRooms } from '../server/rooms.mjs';
import { openLocalStore } from '../server/local-store.mjs';
import { applyAction, createMatch, viewMatch } from '../game/match.mjs';
import { verifyRecord, deriveWall, dealWall, wallCommitment } from '../public/fair.mjs';
import { DEFAULT_RULES, RULE_FIELDS } from '../public/ruleset.mjs';

function setup(t, {store, close} = openLocalStore(':memory:')) {
  t.after(close);
  return async (route, data, token) => {
    const request = new Request('https://table.invalid/api/rooms' + route, {
      method: data ? 'POST' : 'GET',
      headers: {
        ...(token ? {
          Authorization: `Bearer ${token}`
        } : {}),
        'Content-Type': 'application/json'
      },
      body: data ? JSON.stringify(data) : undefined
    });
    const res = await handleRooms(request, store);
    return {
      status: res.status,
      ...(await res.json())
    };
  };
}
test('protocol v1 fixed reference vector', async () => {
  const seed = '00'.repeat(32),
    wall = await deriveWall(seed);
  assert.deepEqual(wall.slice(0, 12), [62, 67, 46, 50, 101, 73, 15, 90, 23, 117, 110, 96]);
  assert.equal(await wallCommitment(seed, wall), 'f1fc3e0c4730d4057b872264c618ae3486922d4d5449d754740aa9b21cbfc8c3');
});

test('the voice selected when taking a seat survives reconnection; older seats and bots default to original', async t => {
  const db = openLocalStore(':memory:'), api = setup(t,db);
  const create = {name:'房主', mode:'east', practice:false};
  assert.equal((await api('', {...create, voice:null})).status, 400);
  const practice = await api('', {...create, practice:true, voice:'female'});
  assert.deepEqual(practice.seats.map(p => p.voice), ['female','original','original','original']);
  assert(practice.game.players.every(p => !('voice' in p)));
  const owner = await api('', create), path = '/' + owner.code;
  assert.deepEqual(owner.seats.map(p => p?.voice), ['original',undefined,undefined,undefined]);
  assert.equal((await api(path+'/join', {name:'甲', voice:'other'})).status, 400);
  const guest = await api(path+'/join', {name:'甲', voice:'female'});
  const change = (token, data) => api(path+'/voice', data, token);
  assert.equal((await change(null,{voice:'female'})).status,401);
  assert.equal((await change(practice.token,{voice:'female'})).status,403);
  assert.equal((await change(owner.token,{voice:'original',seat:1})).status,404);
  assert.equal((await change(guest.token,{voice:'original'})).status,404);
  assert.equal((await api(path+'/join', {name:'甲',voice:'original'}, guest.token)).seats[1].voice,'female');
  const older = await db.store.read(owner.code);
  delete older.seats[0].voice;
  const previous = older.version++;
  assert(await db.store.update(older,previous));
  const joined = await api(path+'/join', {name:'房主',voice:'female'}, owner.token);
  assert.deepEqual(joined.seats.map(p => p?.voice), ['original','female',undefined,undefined]);
  assert.equal(joined.version, older.version);
});

test('obsolete voice writes cannot alter a live decision, its deadline, or the room version', async t => {
  t.mock.timers.enable({apis:['Date'],now:1700000000000});
  const db = openLocalStore(':memory:'), api = setup(t,db);
  const owner = await api('', {name:'东', mode:'east', practice:false});
  const path = '/' + owner.code, tokens = [owner.token];
  let joined = owner;
  for (const name of ['南','西','北']) {
    joined = await api(path+'/join',{name});
    tokens.push(joined.token);
  }
  const start = await api(path+'/start',{version:joined.version},owner.token);
  const dealer = start.game.dealer;
  const offer = await api(path,undefined,tokens[dealer]);
  const decision = {commitment:offer.game.commitment, decisionId:offer.decisionClock.id};
  const ready = await api(path+'/decision-ready', decision, tokens[dealer]);
  const before = await db.store.read(owner.code);
  const results = await Promise.all(tokens.slice(0,2).map(token => api(path+'/voice', {voice:'female'}, token)));
  assert(results.every(result => result.status === 404));
  const saved = await db.store.read(owner.code);
  assert.deepEqual(saved,before);
  const latest = await api(path,undefined,tokens[dealer]);
  assert.deepEqual(latest.game, ready.game);
  assert.deepEqual(latest.decisionClock, ready.decisionClock);
  assert.deepEqual(latest.seats.map(p => p.voice), Array(4).fill('original'));
  const action = ready.game.actions.find(a => a.type === 'discard');
  const played = await api(path+'/action', {...decision, version:ready.version, action}, tokens[dealer]);
  assert.equal(played.status,'playing');
  assert.equal(played.game.players[dealer].discards.at(-1).tile, action.tile);
});

test('an old room retains a recorded declaration voice, uses its locked voice for later calls, and clears old history on a new deal', async t => {
  t.mock.timers.enable({apis:['Date'],now:1700000000000});
  const db = openLocalStore(':memory:'), api = setup(t,db);
  const owner = await api('', {name:'东', mode:'east', practice:false, voice:'female'});
  const path = '/' + owner.code, tokens = [owner.token];
  for (const name of ['南','西','北']) tokens.push((await api(path+'/join',{name})).token);
  const lobby = await api(path,undefined,owner.token);
  await api(path+'/start',{version:lobby.version},owner.token);
  // This wall gives East a riichi discard, then a legal ron when the other
  // seats pass calls and discard their draws.
  const room = await db.store.read(owner.code), seed = (418).toString(16).padStart(64,'0');
  const wall = await deriveWall(seed), commitment = await wallCommitment(seed,wall);
  room.match = createMatch({wall,commitment,mode:'east',bots:[false,false,false,false]});
  Object.assign(room.proof,{seed,wall,commitment,dealer:0,initialHands:room.match.players.map(p=>[...p.hand])});
  const oldVersion = room.version++;
  assert(await db.store.update(room,oldVersion));
  const get = seat => api(path,undefined,tokens[seat]);
  const submit = (snap,action) => api(path+'/action',{version:snap.version,commitment,decisionId:snap.decisionClock.id,action},tokens[snap.seat]);
  const initial = await get(0);
  const riichi = await submit(initial,initial.game.actions.find(a=>a.type==='riichi'));
  const eventVoices = snap => snap.game.publicLog.filter(e=>e.voice).map(e=>[e.type,e.voice]);
  assert.deepEqual(eventVoices(riichi), [['riichi','female']]);
  // A persisted hand from the earlier version switched voice immediately
  // after this riichi, before another client had received the declaration.
  const oldRoom = await db.store.read(owner.code);
  const riichiIndex = riichi.game.publicLog.findIndex(e=>e.type==='riichi');
  oldRoom.declarationVoices = {hand:commitment,byEvent:{[riichiIndex]:'female'}};
  oldRoom.seats[0].voice = 'original';
  const previous = oldRoom.version++;
  assert(await db.store.update(oldRoom,previous));
  assert.deepEqual(eventVoices(await get(2)), [['riichi','female']]);
  let position = riichi;
  for (let n = 0; n < 48 && position.status === 'playing'; n++) {
    const views = await Promise.all(tokens.map((_,seat)=>get(seat)));
    const acting = views.find(s=>s.game.actions.length);
    const actions = acting.game.actions;
    const choice = (acting.seat === 0 && actions.find(a=>a.type==='ron')) || actions.find(a=>a.type==='pass') ||
      actions.find(a=>a.type==='discard' && a.tile === acting.game.players[acting.seat].drawnTile);
    position = await submit(acting,choice);
  }
  assert.equal(position.status,'result');
  assert.equal((await api(path+'/voice',{voice:'female'},tokens[0])).status,404);
  const after = await get(1);
  assert.equal(after.version,position.version);
  assert.deepEqual(eventVoices(after), [['riichi','female'],['ron','original']]);
  assert.deepEqual(eventVoices(after),eventVoices(position));
  assert(after.records[0].log.every(e=>!('voice' in e)));
  assert(await verifyRecord(after.records[0],commitment));
  const views = await Promise.all(tokens.map((_,seat)=>get(seat)));
  t.mock.timers.setTime(Math.max(...views.map(s=>s.settlement.confirmAt)) + 1);
  for (const token of tokens) {
    const payload = {version:after.version,commitment};
    await api(path+'/presented',payload,token);
    await api(path+'/next',payload,token);
  }
  const next = await get(1);
  assert.notEqual(next.game.commitment,commitment);
  assert.equal((await db.store.read(owner.code)).declarationVoices,undefined);
  assert.equal(next.seats[0].voice,'original');
});

test('the initial sorting preference applies from the first deal in practice and private rooms', async t => {
  const db = openLocalStore(':memory:'), api = setup(t,db);
  assert.equal((await api('', {name:'甲',mode:'east',practice:true,autoSort:'off'})).status,400);
  const practice = await api('', {name:'甲',mode:'east',practice:true,autoSort:false});
  const practiceRoom = await db.store.read(practice.code);
  assert.equal(practice.game.controls.autoSort,false);
  assert.deepEqual(practice.game.players[0].hand, dealWall(practiceRoom.proof.wall, practice.game.dealer)[0]);
  const owner = await api('', {name:'房主',mode:'east',practice:false,autoSort:false});
  const path = '/' + owner.code, tokens = [owner.token];
  assert.equal((await api(path+'/join',{name:'乙',autoSort:1})).status,400);
  for (const options of [{name:'乙',autoSort:false},{name:'丙',autoSort:true},{name:'丁'}]) {
    tokens.push((await api(path+'/join',options)).token);
  }
  // An existing lobby created before per-seat preferences were stored.
  const lobby = await db.store.read(owner.code);
  delete lobby.seats[3].autoSort;
  const previous = lobby.version++;
  assert(await db.store.update(lobby,previous));
  const started = await api(path+'/start',{version:lobby.version},owner.token);
  const {wall,dealer} = (await db.store.read(owner.code)).proof;
  const hands = dealWall(wall,dealer);
  for (const [seat,token] of tokens.entries()) {
    const view = await api(path,undefined,token);
    const expected = [...hands[seat]], draw = seat === dealer ? expected.pop() : null;
    if (seat >= 2) expected.sort((a,b) => a-b);
    if (draw !== null) expected.push(draw);
    assert.equal(view.game.controls.autoSort,seat >= 2);
    assert.deepEqual(view.game.players[seat].hand,expected);
    assert(view.seats.every(p => !('autoSort' in p)));
  }
  const manual = await api(path+'/join',{name:'乙',autoSort:true},tokens[1]);
  assert.equal(manual.game.controls.autoSort,false);
  assert.deepEqual(manual.game.players[1].hand,hands[1]);
  await api(path+'/controls',{version:manual.version,commitment:started.game.commitment,controls:{autoSort:true}},tokens[1]);
  const rejoin = await api(path+'/join',{name:'乙',autoSort:false},tokens[1]);
  assert.equal(rejoin.game.controls.autoSort,true);
});

test('private decision deadlines survive refresh, charge just the overrun, and timeout exactly once', async t => {
  t.mock.timers.enable({apis:['Date'], now:1700000000000});
  const db = openLocalStore(':memory:');
  const api = setup(t, db);
  const owner = await api('', {name:'房主', mode:'east', practice:false});
  const path = '/' + owner.code, tokens = [owner.token];
  let snap = owner;
  for (const name of ['南','西','北']) {
    snap = await api(path + '/join', {name});
    tokens.push(snap.token);
  }
  snap = await api(path + '/start', {version:snap.version}, tokens[0]);
  const hand = snap.game.commitment, dealer = snap.game.dealer;
  const get = seat => api(path, undefined, tokens[seat]);
  const ready = (seat, id) => api(path + '/decision-ready', {commitment:hand,decisionId:id}, tokens[seat]);
  const act = (seat, v, action) => api(path + '/action',
    {version:v.version,commitment:hand,decisionId:v.decisionClock.id,action}, tokens[seat]);
  let dealerView = await get(dealer);
  const other = await get((dealer + 1) % 4);
  assert.equal(other.decisionClock.id, null);
  assert.equal(other.decisionClock.deadline, null);
  const id = dealerView.decisionClock.id;
  assert.equal((await ready((dealer+1)%4,id)).status,409);
  dealerView = await ready(dealer,id);
  const clock = dealerView.decisionClock;
  assert.equal(clock.freeUntil, Date.now() + 8000);
  assert.equal(clock.deadline, Date.now() + 38000);
  t.mock.timers.tick(12500);
  assert.equal((await ready(dealer,id)).decisionClock.deadline, clock.deadline);
  // Unrelated changes do not restart the window or invalidate its action token.
  await api(path + '/controls', {version:snap.version,commitment:hand,controls:{autoSort:false}}, tokens[(dealer+1)%4]);
  const discard = dealerView.game.actions.find(a => a.type === 'discard');
  assert.equal((await act(dealer,dealerView, discard)).status, 'playing');
  assert.equal((await get(dealer)).decisionClock.reserveMs, 25500);
  assert.equal((await ready(dealer,id)).status, 409);
  assert.equal((await act(dealer,dealerView,discard)).status, 409);
  // Cycle without using anybody else's bank. A new turn restores the free 8s.
  for (let i = 0; i < 20; i++) {
    dealerView = await get(dealer);
    if (dealerView.game.phase === 'turn' && dealerView.game.turn === dealer) break;
    const views = await Promise.all(tokens.map((_, s) => get(s)));
    const current = views.find(v => v.game.actions.length);
    const action = current.game.actions.find(a => a.type === 'pass') ||
      current.game.actions.find(a => a.type === 'discard' && a.tile === current.game.players[current.seat].drawnTile);
    await act(current.seat, current, action);
  }
  assert.equal(dealerView.game.phase,'turn');
  assert.equal(dealerView.game.turn,dealer);
  const drawn = dealerView.game.players[dealer].drawnTile;
  const shown = await ready(dealer,dealerView.decisionClock.id);
  assert.equal(shown.decisionClock.freeUntil, Date.now()+8000);
  assert.equal(shown.decisionClock.deadline, Date.now()+8000+25500);
  t.mock.timers.setTime(shown.decisionClock.deadline - 1);
  assert.equal((await get(dealer)).decisionClock.id, shown.decisionClock.id);
  t.mock.timers.tick(1);
  const [late, latest] = await Promise.all([
    act(dealer, shown, shown.game.actions.find(a => a.type === 'discard' && a.tile !== drawn)), get(dealer)
  ]);
  assert.equal(late.status,409);
  assert.equal(latest.decisionClock.reserveMs,0);
  assert.deepEqual(latest.game.players[dealer].discards.at(-1),{tile:drawn,tsumogiri:true,called:false,riichi:false});
  assert.equal(latest.game.players[dealer].discards.length,2);
  assert.equal((await get((dealer+1)%4)).decisionClock.reserveMs,30000);
});

test('hand controls persist privately, merge simultaneous updates within a hand, and reject stale hands', async t => {
  const api = setup(t);
  const owner = await api('',{name:'东',mode:'east',practice:false});
  const path = '/' + owner.code, tokens = [owner.token];
  let snap = owner;
  for (const name of ['南','西','北']) {
    snap = await api(path+'/join',{name});
    tokens.push(snap.token);
  }
  snap = await api(path+'/start',{version:snap.version},tokens[0]);
  const {version} = snap, {commitment} = snap.game;
  const set = (seat,controls,hand = commitment) => api(path+'/controls',{version,commitment:hand,controls},tokens[seat]);
  for (const invalid of [{}, {autoWin:'on'}, {noCalls:0}, {other:true}]) assert.equal((await set(0,invalid)).status,400);
  assert.equal((await set(0,{noCalls:true},'previous-hand')).status,409);

  const changed = await Promise.all([set(0,{noCalls:true}),set(1,{autoSort:false})]);
  assert(changed.every(v => v.status === 'playing'));
  assert.equal((await set(0,{autoSort:false})).game.controls.noCalls,true);
  const seat0 = await api(path,undefined,tokens[0]), seat1 = await api(path,undefined,tokens[1]);
  assert.deepEqual(seat0.game.controls,{autoSort:false,noCalls:true,autoWin:false,autoDiscard:false});
  assert.deepEqual(seat1.game.controls,{autoSort:false,noCalls:false,autoWin:false,autoDiscard:false});
  assert(seat1.game.players.every(p => !('controls' in p)));
  assert.equal((await set(0,{autoSort:false})).version,seat0.version);
  assert.equal((await api(path+'/action',{version,action:{type:'discard',tile:0}},tokens[0])).status,409);
});

test('rack moves merge by physical tile, stay private on reload and preserve a running decision deadline', async t => {
  t.mock.timers.enable({apis:['Date'], now:1700000000000});
  const api = setup(t);
  const owner = await api('', {name:'房主', mode:'east', practice:false});
  const path = '/' + owner.code, tokens = [owner.token];
  let snap = owner;
  for (const name of ['南','西','北']) {
    snap = await api(path + '/join', {name});
    tokens.push(snap.token);
  }
  snap = await api(path + '/start', {version:snap.version}, tokens[0]);
  const seat = snap.game.dealer, other = (seat + 1) % 4;
  const token = tokens[seat], {version} = snap, {commitment} = snap.game;
  const get = seat => api(path, undefined, tokens[seat]);
  const move = (tile, before, hand = commitment) => api(path + '/rack-order', {commitment:hand, version, tile, before}, token);
  const sort = autoSort => api(path + '/controls', {version, commitment, controls:{autoSort}}, token);
  snap = await get(seat);
  const original = snap.game.players[seat].hand;
  const [first, second] = original, drawn = snap.game.players[seat].drawnTile;
  assert.equal((await move(drawn,first)).status,409);
  await sort(false);
  const ready = await api(path + '/decision-ready', {commitment,decisionId:snap.decisionClock.id}, token);
  const observer = await get(other);
  const foreign = observer.game.players[other].hand[0];
  assert.equal((await move(drawn,foreign)).status,409);
  assert.equal((await move(foreign,null)).status,409);
  assert.equal((await move(first,undefined)).status,400);
  assert.equal((await move(first,null,'previous-hand')).status,409);
  const moved = await Promise.all([move(drawn,first),move(second,null)]);
  assert(moved.every(v => v.status === 'playing'));
  snap = await get(seat);
  assert.deepEqual(snap.game.players[seat].hand, [drawn, ...original.filter(t => t !== second && t !== drawn), second]);
  assert.equal(snap.game.players[seat].drawnTile,drawn);
  assert.deepEqual(snap.decisionClock,ready.decisionClock);
  assert.deepEqual(snap.game.publicLog,observer.game.publicLog);
  assert.deepEqual((await get(other)).game,observer.game);
  assert.equal((await move(drawn,first)).version,snap.version);
  assert.deepEqual((await sort(true)).game.players[seat].hand,original);
});

test('a human can toggle all four controls between bot discards after declaring riichi', async t => {
  t.mock.timers.enable({apis:['Date'], now:1700000000000});
  const db = openLocalStore(':memory:'), api = setup(t, db);
  const owner = await api('', {name:'东', mode:'east', practice:true});
  const path = '/' + owner.code, room = await db.store.read(owner.code);
  const wall = await deriveWall('75'.padStart(64, '0')), commitment = room.match.commitment;
  room.match = createMatch({wall, commitment, mode:'east', dealer:0});
  delete room.clock;
  const previous = room.version++;
  assert(await db.store.update(room, previous));
  const declaration = viewMatch(room.match, 0).actions.find(action => action.type === 'riichi');
  const declared = await api(path + '/action', {version:room.version, action:declaration}, owner.token);
  assert.equal(declared.game.players[0].riichi, 2);
  assert.equal(declared.game.players.flatMap(p => p.discards).length, 2);
  const nextPlay = (await db.store.read(owner.code)).clock.autoAt;
  let snap = declared;
  for (const key of ['autoSort','noCalls','autoWin','autoDiscard']) {
    for (let i = 0; i < 2; i++) {
      const controls = {[key]:!snap.game.controls[key]};
      snap = await api(path + '/controls', {version:snap.version, commitment, controls}, owner.token);
      assert.equal(snap.status, 'playing');
      assert.equal(snap.game.controls[key], controls[key]);
      assert.deepEqual(snap.game.publicLog, declared.game.publicLog);
      assert.equal((await db.store.read(owner.code)).clock.autoAt, nextPlay);
    }
  }
  t.mock.timers.setTime(nextPlay);
  const next = await api(path, undefined, owner.token);
  assert.equal(next.game.players.flatMap(p => p.discards).length, 3);
});

test('a forced riichi discard advances once after an action or when seats reconnect to an older save', async t => {
  for (const reconnect of [false,true]) {
    const db = openLocalStore(':memory:');
    const api = setup(t,db);
    const owner = await api('', {name:'东', mode:'east', practice:false});
    const path = '/' + owner.code, tokens = [owner.token];
    for (const name of ['南','西','北']) tokens.push((await api(path+'/join',{name})).token);
    const room = await db.store.read(owner.code);
    const wall = await deriveWall('75'.padStart(64,'0'));
    const game = createMatch({wall,mode:'east',bots:[false,false,false,false]});
    let before, last;
    function act(seat,action) {
      before = structuredClone(game);
      last = {seat,action};
      applyAction(game,seat,action);
    }
    act(0,viewMatch(game,0).actions.find(a => a.type === 'riichi'));
    while (game.phase === 'claim' || game.turn !== 0) {
      if (game.phase === 'turn') act(game.turn,{type:'discard',tile:game.players[game.turn].drawnTile});
      else {
        const seat = [0,1,2,3].find(i => viewMatch(game,i).actions.some(a => a.type === 'pass'));
        act(seat,{type:'pass'});
      }
    }
    const drawn = game.players[0].drawnTile;
    assert.deepEqual(viewMatch(game,0).actions,[{type:'discard',tile:drawn}]);
    room.match = reconnect ? game : before;
    room.needsBots = false; // A table saved before automatic human discards.
    const previous = room.version++;
    assert(await db.store.update(room,previous));
    const views = reconnect
      ? await Promise.all(tokens.map(token => api(path,undefined,token)))
      : [await api(path+'/action',{version:room.version,action:last.action},tokens[last.seat])];
    for (const view of views) {
      assert.equal(view.version,room.version+1);
      assert.equal(view.game.players[0].discards.length,2);
      assert.deepEqual(view.game.players[0].discards.at(-1),{tile:drawn,riichi:false,called:false,tsumogiri:true});
    }
    assert.equal((await api(path,undefined,tokens[0])).version,room.version+1);
    assert.equal((await api(path+'/action',{version:room.version,action:{type:'discard',tile:drawn}},tokens[0])).status,409);
  }
});
test('only a waiting host can configure the PDF suggestions and the game gets the same settings', async t => {
  const api = setup(t);
  const owner = await api('', {name:'房主', mode:'south', practice:false});
  const path = '/' + owner.code;
  const edit = (version, rules, token = owner.token) => api(path + '/rules', {version, rules}, token);
  assert.deepEqual(owner.rules, DEFAULT_RULES);
  assert.equal(RULE_FIELDS.length, Object.keys(DEFAULT_RULES).length);
  const guest = await api(path + '/join', {name:'客人'});
  assert.equal((await edit(guest.version, {redFives:false}, guest.token)).status, 403);
  assert.equal((await edit(owner.version, {redFives:false})).status, 409);
  for (const invalid of [null, [], {openTanyao:'false'}, {kanTiming:'later'}, {sevenPairsHan:2}, {constructor:'x'}]) {
    assert.equal((await edit(guest.version, invalid)).status, 400);
  }
  const changed = {kanTiming:'completion', redFives:false, ippatsu:false, dora:false, kanDora:false};
  const saved = await edit(guest.version, changed);
  const expected = {...DEFAULT_RULES, ...changed};
  assert.deepEqual(saved.rules, expected);
  assert.deepEqual((await api(path, undefined, guest.token)).rules, expected);
  assert.equal((await api(path + '/start', {version:guest.version}, owner.token)).status, 409);
  const playing = await api(path + '/start', {version:saved.version}, owner.token);
  assert.deepEqual(playing.game.rules, expected);
  assert.deepEqual(playing.game.doraIndicators, []);
  assert.equal((await edit(playing.version, {kanTiming:'declaration'})).status, 409);
  assert.deepEqual((await api(path, undefined, guest.token)).rules, expected);
});
test('four browsers can join, race for seats, play to settlement, verify, and continue', async t => {
  t.mock.timers.enable({apis:['Date'], now:1700000000000});
  const api = setup(t);
  const owner = await api('', {
    name: '房主',
    mode: 'east',
    practice: false
  });
  assert.equal(owner.host, true);
  const path = '/' + owner.code,
    tokens = [owner.token];
  for (let i = 1; i < 3; i++) tokens.push((await api(path + '/join', {
    name: '玩家' + i
  })).token);
  const joiners = await Promise.all([api(path + '/join', {
    name: '甲'
  }), api(path + '/join', {
    name: '乙'
  })]);
  const joined = joiners.find(j => j.token);
  assert.ok(joined);
  assert.equal(joiners.filter(j => j.token).length, 1);
  tokens.push(joined.token);
  assert.equal((await api(path + '/join', {
    name: '满员'
  })).error, '座位已满');
  assert.equal((await api(path)).error, '需要本机保存的座位凭证');
  assert.ok((await api(path + '/start', {
    version: joined.version
  }, tokens[1])).error);
  let snap = await api(path + '/start', {
    version: (await api(path + '/rules', {version:joined.version, rules:{redFives:false}}, tokens[0])).version
  }, tokens[0]);
  assert.equal(snap.status, 'playing');
  assert.equal(snap.records.length, 0);
  assert.equal(snap.seats.filter(p => !p.bot).length, 4);
  const commitment = snap.fair.commitment;
  for (let i = 0; i < 4; i++) {
    const own = await api(path, undefined, tokens[i]);
    assert.equal(own.game.players.filter(p => p.hand).length, 1);
    assert.ok(own.game.players[i].hand);
    assert.equal(own.fair.seed, undefined);
    assert.ok(!('wall' in own.game));
    assert.equal(own.seats.some(p => p.key), false);
  }
  const dealer = snap.game.dealer;
  assert.ok((await api(path + '/action', {
    version: snap.version,
    action: {
      type: 'tsumo'
    }
  }, tokens[(dealer + 1) % 4])).error);
  let steps = 0;
  while (snap.status === 'playing' && steps++ < 400) {
    let acting = snap.game.turn;
    if (snap.game.phase === 'claim') {
      for (let i = 0; i < 4; i++) {
        const v = await api(path, undefined, tokens[i]);
        if (v.game.actions.length) {
          acting = i;
          break;
        }
      }
    }
    const view = await api(path, undefined, tokens[acting]);
    const action = ['tsumo', 'ron', 'pass', 'discard'].map(kind => view.game.actions.find(a => a.type === kind)).find(Boolean);
    assert.ok(action);
    const payload = {
      version: view.version,
      action
    };
    snap = await api(path + '/action', payload, tokens[acting]);
    if (steps === 1) assert.ok((await api(path + '/action', payload, tokens[acting])).error);
    assert.ok(!snap.error, snap.error);
  }
  assert.equal(snap.status, 'result');
  const [record] = snap.records;
  assert.deepEqual(record.rules, snap.rules);
  assert.equal(record.round, '东一局');
  assert.equal(record.rules.redFives, false);
  assert.equal(await verifyRecord(record, commitment), true);
  assert.equal(await verifyRecord(record, '00'.repeat(32)), false);
  for (const mutate of [r => r.log[1].tile = -1, r => {
    const draw = r.log.find((event, index) => index > 1 && event.type === "draw");
    if (draw) draw.seat = (draw.seat + 1) % 4;else r.log[1].seat = -1;
  }, r => r.wall.reverse(), r => r.initialHands[0].pop(), r => r.seed = '00'.repeat(32)]) {
    const altered = structuredClone(record);
    mutate(altered);
    assert.equal(await verifyRecord(altered, commitment), false);
  }
  const payload = {version:snap.version, commitment};
  const review = (seat, op, args = payload) => api(path + '/' + op, args, tokens[seat]);
  assert.deepEqual(snap.settlement.confirmed, [false, false, false, false]);
  assert.equal((await review(0, 'next')).status, 409);
  assert.equal((await review(0, 'presented', {...payload, commitment:'another hand'})).status, 409);
  const views = await Promise.all(tokens.map(token => api(path, undefined, token)));
  // No simulated time passed during play. The queued table motions give
  // watching browsers time to finish before the fallback auto-confirmation.
  assert(views.some(v => v.settlement.autoAt > v.settlement.confirmAt + 8000));
  t.mock.timers.setTime(Math.max(...views.map(v => v.settlement.confirmAt)) + 150);
  const fast = await review(0, 'presented');
  assert.equal(fast.settlement.autoAt, Date.now() + 8000);
  const watching = await api(path, undefined, tokens[1]);
  assert.equal(watching.settlement.autoAt, views[1].settlement.autoAt);
  const shown = await Promise.all(tokens.map((_, seat) => review(seat, 'presented')));
  assert(shown.every(s => s.status === 'result' && s.settlement.presented && s.settlement.autoAt === Date.now() + 8000));
  const first = await review(1, 'next');
  assert.deepEqual(first.settlement.confirmed, [false, true, false, false]);
  assert.equal((await review(1, 'next')).version, first.version);
  assert.equal((await review(2, 'next')).status, 'result');
  const final = await Promise.all([review(0, 'next'), review(3, 'next')]);
  const next = final.find(s => s.status === 'playing');
  assert(next);
  assert.equal(next.status, 'playing');
  assert.notEqual(next.fair.commitment, commitment);
  assert.equal(next.settlement, null);
  assert.equal((await review(0, 'next')).status, 409);
  assert.equal((await review(3, 'presented')).status, 409);
  assert.equal((await api(path, undefined, tokens[2])).fair.commitment, next.fair.commitment);
  assert.equal(next.records.length, 1);
  assert.deepEqual(next.game.rules, record.rules);
});
test('a private practice seat can play repeatedly against three bots', async t => {
  t.mock.timers.enable({apis:['Date'], now:1700000000000});
  const db = openLocalStore(':memory:'), api = setup(t, db);
  let snap = await api('', {
    name: '试打',
    mode: 'south',
    practice: true
  });
  assert.equal(snap.seats.filter(p => p.bot).length, 3);
  const {
    token,
    code
  } = snap;
  let turns = 0;
  while (snap.status === 'playing' && turns++ < 180) {
    snap = await api('/' + code, undefined, token);
    if (snap.status !== 'playing') break;
    if (!snap.decisionClock.id) {
      // After riichi, the server schedules each automatic play separately.
      const {clock} = await db.store.read(code);
      assert.ok(clock.autoAt > Date.now(), 'Expected a scheduled automatic play');
      t.mock.timers.setTime(clock.autoAt);
      continue;
    }
    const action = ['ron', 'tsumo', 'riichi', 'pass', 'discard'].map(type => snap.game.actions.find(a => a.type === type)).find(Boolean);
    assert.ok(action);
    snap = await api('/' + code + '/action', {
      version: snap.version,
      action
    }, token);
    assert.ok(!snap.error, snap.error);
  }
  assert.equal(snap.status, 'result');
  assert.ok(await verifyRecord(snap.records[0], snap.fair.commitment));
  assert.deepEqual(snap.settlement.confirmed, [false, true, true, true]);
  const payload = {version:snap.version, commitment:snap.fair.commitment};
  const presented = () => api('/' + code + '/presented', payload, token);
  // The client saw a queued discard animation before it could display the score.
  t.mock.timers.setTime(snap.settlement.autoAt - 1);
  const seen = await presented();
  assert.equal(seen.settlement.autoAt, Date.now() + 8000);
  t.mock.timers.setTime(seen.settlement.autoAt - 1);
  assert.equal((await presented()).version, seen.version);
  assert.equal((await api('/' + code, undefined, token)).settlement.autoAt, seen.settlement.autoAt);
  t.mock.timers.tick(1);
  const latest = await Promise.all([api('/' + code, undefined, token), api('/' + code, undefined, token)]);
  assert(latest.every(v => v.status === 'playing' && v.records.length === 1 && v.fair.commitment !== payload.commitment));
  assert.equal(latest[0].fair.commitment, latest[1].fair.commitment);
});

test('a sleeping guest auto-confirms, a late presenter gets eight seconds, and a final result stays available', async t => {
  t.mock.timers.enable({apis:['Date'], now:1700000000000});
  const db = openLocalStore(':memory:');
  const api = setup(t,db);
  const owner = await api('', {name:'房主',mode:'east',practice:false});
  const path = '/' + owner.code;
  const guest = await api(path + '/join', {name:'客人'});
  await api(path + '/start', {version:guest.version}, owner.token);
  // Results from older versions have no presentation metadata. The first
  // viewer starts their review window without changing the saved score.
  for (const finished of [false,true]) {
    const room = await db.store.read(owner.code);
    room.match.phase = finished ? 'finished' : 'result';
    room.match.result = {title:'荒牌流局', reason:'draw', repeat:true, matchOver:finished,
      tenpai:[], winners:[], uraIndicators:[], deltas:[0,0,0,0]};
    const previous = room.version++;
    assert(await db.store.update(room,previous));
    const views = await Promise.all([api(path, undefined, owner.token), api(path, undefined, guest.token)]);
    assert.equal(views[0].version, views[1].version);
    const snap = views[0];
    assert.equal(snap.settlement.startedAt, Date.now());
    assert.equal(snap.settlement.confirmAt, snap.settlement.startedAt);
    assert.equal(snap.settlement.autoAt, snap.settlement.startedAt + 8000);
    const payload = {version:snap.version, commitment:snap.fair.commitment};
    t.mock.timers.tick(1000);
    const shown = await api(path + '/presented', payload, owner.token);
    assert.equal(shown.settlement.autoAt, Date.now() + 8000);
    t.mock.timers.tick(7000);
    const pending = await api(path, undefined, guest.token);
    assert.deepEqual(pending.settlement.confirmed, [false,true,true,true]);
    assert.equal(pending.settlement.presented, false);
    t.mock.timers.tick(1000);
    const next = await api(path, undefined, owner.token);
    if (finished) {
      assert.equal(next.status, 'finished');
      assert.equal(next.fair.commitment, payload.commitment);
      assert.deepEqual(next.settlement.confirmed, [true,true,true,true]);
      assert.equal((await api(path + '/next', payload, owner.token)).version, next.version);
    } else {
      assert.equal(next.status, 'playing');
      assert.notEqual(next.fair.commitment, payload.commitment);
      assert.equal(next.settlement, null);
    }
  }
});
