import test from 'node:test';
import assert from 'node:assert/strict';
import {ALGORITHM, deriveWall, verifyRecord, wallCommitment} from '../public/fair.mjs';
import {applyAction, createMatch, runBots, viewMatch} from '../game/match.mjs';

// All scenarios use the published shuffle and the normal match API; no dealt tiles are swapped.
async function hand(number, rules, bots = true) {
  const seed = number.toString(16).padStart(64,'0');
  const wall = await deriveWall(seed), commitment = await wallCommitment(seed, wall);
  const game = createMatch({wall,commitment,mode:'east',rules,bots:Array(4).fill(bots)});
  const record = {algorithm:ALGORITHM,seed,wall,commitment,rules:game.rules,dealer:game.dealer,
    initialHands:game.players.map(p => [...p.hand])};
  return {game, record:() => ({...record,log:game.log,result:game.result})};
}

async function rejectsChanges(record, ...edits) {
  const answers = await Promise.all(edits.map(edit => {
    const copy = structuredClone(record);
    edit(copy);
    return verifyRecord(copy,record.commitment);
  }));
  assert.deepEqual(answers,edits.map(() => false));
}

function tsumogiriUntil(game, stopTile) {
  while (!game.result) {
    if (game.phase === 'turn') {
      const tile = game.players[game.turn].drawnTile;
      if (tile === stopTile) return;
      applyAction(game, game.turn, {type:'discard', tile});
    } else {
      const seat = game.players.findIndex((_, s) => viewMatch(game, s).actions.length);
      applyAction(game, seat, {type:'pass'});
    }
  }
}

test('the last live tile can fill the dead wall but cannot subsequently be drawn', async () => {
  const {game, record} = await hand(205, {}, false);
  tsumogiriUntil(game, game.wall[120]);
  const seat = game.turn;
  assert.equal(viewMatch(game, seat).remaining, 1);
  applyAction(game, seat, viewMatch(game, seat).actions.find(a => a.type === 'ankan'));
  assert.equal(game.players[seat].drawnTile, game.wall[135]);
  assert.equal(viewMatch(game, seat).remaining, 0);
  tsumogiriUntil(game);
  const data = record();
  assert.equal(data.log.at(-1).type, 'drawGame');
  assert.equal(await verifyRecord(data, data.commitment), true);
  await rejectsChanges(data, r => {
    const next = (seat + 1) % 4, tile = r.wall[121];
    r.result = null;
    r.log.splice(-1, 1, {type:'draw', seat:next, tile}, {type:'tsumo', seat:next, from:next, tile});
  });
});

test('a kan declared after the last ordinary draw cannot yield a replacement or be robbed', async () => {
  const {game, record} = await hand(103, {robAnkan:true}, false);
  tsumogiriUntil(game, game.wall[121]);
  const seat = game.turn, handTiles = game.players[seat].hand;
  const tiles = handTiles.filter(t => t >> 2 === 33);
  assert.equal(tiles.length, 4);
  assert.equal(viewMatch(game, seat).remaining, 0);
  assert.ok(!viewMatch(game, seat).actions.some(a => a.type === 'ankan'));
  const tile = tiles[0], data = record();
  const declared = [...data.log, {type:'ankan', seat, tiles, tile}];
  const replacement = game.wall[135], rival = (seat + 1) % 4;
  const illegalEndings = [
    [{type:'rinshan', seat, tile:replacement}, {type:'tsumo', seat, from:seat, tile:replacement}],
    [{type:'ron', seat:rival, from:seat, tile}]
  ];
  for (const ending of illegalEndings) {
    assert.equal(await verifyRecord({...data, log:[...declared, ...ending]}, data.commitment), false);
  }
});

test('the final discard cannot be called even when other seats hold a sequence or all three copies', async () => {
  const {game, record} = await hand(4800, {}, false);
  tsumogiriUntil(game);
  const data = record(), discard = data.log.findLast(e => e.type === 'discard');
  assert.equal(discard.tile, 8);
  assert.equal(data.result.reason, 'draw');
  assert.equal(await verifyRecord(data, data.commitment), true);

  const calls = [
    {type:'chi', seat:2, tiles:[6,15]},
    {type:'pon', seat:0, tiles:[10,11]},
    {type:'kan', seat:0, tiles:[10,11,9]}
  ];
  for (const call of calls) {
    const {type, seat, tiles} = call;
    const concealed = game.players[seat].hand;
    assert.ok(tiles.every(id => concealed.includes(id)));
    await rejectsChanges(data,
      r => r.log.splice(-1, 0, {type:'reply', seat, action:{type, tiles}}),
      r => {
        const meld = {...call, from:discard.seat, tile:discard.tile};
        if (type === 'kan') {
          const tile = r.wall[135];
          r.result = null;
          r.log.splice(-1, 1, meld, {type:'rinshan', seat, tile}, {type:'tsumo', seat, from:seat, tile});
        } else {
          const tile = concealed.find(id => !tiles.includes(id) && (id >> 2) !== (discard.tile >> 2));
          r.log.splice(-1, 0, meld, {type:'discard', seat, tile, tsumogiri:false});
        }
      });
  }
});

test('a legal ron on a hand discard after the last draw verifies', async () => {
  const {game, record} = await hand(1818, {}, false);
  tsumogiriUntil(game, game.wall[121]);
  assert.equal(viewMatch(game, game.turn).remaining, 0);
  assert.notEqual(game.players[game.turn].drawnTile, 32);
  applyAction(game, game.turn, {type:'discard', tile:32});
  applyAction(game, 0, {type:'ron'});
  assert.equal(game.result.reason, 'ron');
  assert.equal(game.result.winners[0].winTile, 32);
  const data = record();
  assert.equal(await verifyRecord(data, game.commitment), true);
  await rejectsChanges(data, r => r.log.splice(-1, 0, {type:'reply', seat:2, action:{type:'pon'}}));
});

test('two ron winners share one discarded physical tile; both hands and the source are checked', async () => {
  const {game,record} = await hand(147,{headBump:false,abortiveDraws:true});
  runBots(game);
  assert.equal(game.result.reason,'ron');
  assert.deepEqual(game.result.winners.map(w => [w.seat,w.from]),[[3,2],[1,2]]);
  const data = record();
  assert.equal(await verifyRecord(data,data.commitment),true);
  await rejectsChanges(data,
    r => { r.log.at(-1).seat = r.log.at(-2).seat; },
    r => { r.log.at(-1).tile = r.wall[133]; },
    r => { r.result.winners[1].hand[0] = r.wall[133]; },
    r => { r.log.at(-1).from = 0; },
    r => { r.rules.headBump = true; });
});

test('verification rejects a same-kind hand discard substituted for a riichi tsumogiri', async () => {
  const {game,record} = await hand(26,{});
  runBots(game);
  const data = record();
  const lastCut = r => r.log.findLast(e => e.seat === 1 && e.type === 'discard');
  assert.equal(lastCut(data).tile,38);
  assert.ok(game.players[1].riichi && game.players[1].hand.includes(37));
  assert.equal(await verifyRecord(data,data.commitment),true);
  await rejectsChanges(data,
    r => { lastCut(r).tsumogiri = false; },
    r => { Object.assign(lastCut(r),{tile:37,tsumogiri:false}); });
});

test('nine-terminals abort agrees with the declared rule, the dealer’s real hand and its terminal event', async () => {
  const {game,record} = await hand(7,{abortiveDraws:true});
  runBots(game);
  assert.equal(game.result.abort,'nineTerminals');
  const data = record();
  assert.equal(await verifyRecord(data,data.commitment),true);
  await rejectsChanges(data,
    r => { r.log.at(-1).reason = 'fourWinds'; },
    r => { r.log.at(-1).seat = (r.log.at(-1).seat + 1) % 4; },
    r => { r.rules.abortiveDraws = false; },
    r => { r.log.push({type:'draw',seat:1,tile:r.wall[53]}); });
});

const orphans = [0,8,9,17,18,26,27,28,29,30,31,32,33];
function preserveOrphans(ids) {
  const keep = new Set();
  for (const k of orphans) {
    const tile = ids.find(id => id >> 2 === k);
    if (tile != null) keep.add(tile);
  }
  // Hold one pair, and keep the other 12 kinds as they are drawn.
  const extra = ids.find(id => orphans.includes(id >> 2) && !keep.has(id));
  if (extra != null) keep.add(extra);
  return ids.find(id => !keep.has(id));
}

test('a real thirteen-orphans hand robs a concealed kan before any replacement draw', async () => {
  const {game,record} = await hand(558,{robAnkan:true},false);
  const winner = 1, caller = 3, missing = 18;
  for (let i = 0; i < 450 && ['turn','claim'].includes(game.phase); i++) {
    if (game.phase === 'claim') {
      const seat = [0,1,2,3].find(s => viewMatch(game,s).actions.length);
      const options = viewMatch(game,seat).actions;
      const ron = seat === winner && game.pending.ankan && options.find(a => a.type === 'ron');
      if (ron) {
        const view = viewMatch(game, winner);
        assert.deepEqual(view.publicLog.at(-1), {type:'ankan', seat:caller, kind:missing});
        assert.deepEqual(view.doraIndicators, [game.wall[130], game.wall[128]]);
      }
      applyAction(game,seat,ron || options.find(a => a.type === 'pass'));
      continue;
    }
    const seat = game.turn, player = game.players[seat], options = viewMatch(game,seat).actions;
    const handKinds = game.players[winner].hand.map(id => id >> 2);
    const ready = orphans.every(k => k === missing || handKinds.includes(k)) && handKinds.every(k => orphans.includes(k));
    const kan = seat === caller && ready && options.find(a => a.type === 'ankan' && a.tiles[0] >> 2 === missing);
    let tile = player.drawnTile;
    if (seat === winner) tile = preserveOrphans(player.hand);
    if (seat === caller) tile = player.hand.find(id => id >> 2 !== missing);
    applyAction(game,seat,kan || {type:'discard',tile});
  }
  assert.equal(game.result?.reason,'ron');
  assert.deepEqual(game.result.winners.map(w => w.seat),[winner]);
  assert.ok(game.result.winners[0].score.yaku.some(y => y.name === '国士无双'));
  const data = record();
  const tile = game.result.winners[0].winTile;
  for (const seat of [0,1,2,3]) {
    const view = viewMatch(game, seat);
    assert.deepEqual(view.publicLog.slice(-2), [{type:'ankan', seat:caller, kind:missing}, {type:'ron', seat:winner, from:caller, tile}]);
    assert.deepEqual(view.doraIndicators, [game.wall[130], game.wall[128]]);
  }
  const declaration = data.log.findLastIndex(e => e.type === 'ankan');
  assert.ok(declaration > 0);
  assert.ok(data.log.slice(declaration + 1).every(e => ['reply','ron'].includes(e.type)));
  assert.equal(await verifyRecord(data,data.commitment),true);
  await rejectsChanges(data,
    r => { r.log[declaration].tiles[0] = r.wall[130]; },
    r => { r.log[declaration].tile = r.wall[131]; },
    r => { r.log.at(-1).tile = r.log[declaration].tiles.find(id => id !== r.log.at(-1).tile); },
    r => { r.rules.robAnkan = false; });
});

test('four first-discard winds are verified against each actual river before aborting', async () => {
  const {game,record} = await hand(6,{abortiveDraws:true},false);
  while (game.phase === 'turn' || game.phase === 'claim') {
    if (game.phase === 'turn') {
      const seat = game.turn, north = game.players[seat].hand.find(id => (id >> 2) === 30);
      applyAction(game,seat,{type:'discard',tile:north});
    } else {
      const seat = [0,1,2,3].find(s => viewMatch(game,s).actions.length);
      applyAction(game,seat,{type:'pass'});
    }
  }
  assert.equal(game.result.abort,'fourWinds');
  const data = record();
  assert.equal(await verifyRecord(data,data.commitment),true);
  await rejectsChanges(data,
    r => { r.log.at(-1).seat = 0; },
    r => { const e = r.log.find(event => event.type === 'discard'); e.tile = r.initialHands[0].find(id => (id >> 2) !== 30); });
});
