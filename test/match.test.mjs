import test from 'node:test';
import assert from 'node:assert/strict';
import { advanceAutomaticTurns, applyAction, createMatch, moveRackTile, nextHand, runBots, timeoutAction, updateHandControls, viewMatch } from '../game/match.mjs';
import {acknowledgeDecision, decisionClockView, expireDecisions, syncDecisionClock} from '../server/decision-clock.mjs';
import {dealWall} from '../public/fair.mjs';

const seats = [0, 1, 2, 3];
const allHuman = [false, false, false, false];
function shuffled(seed) {
  const wall = Array.from({ length: 136 }, (_, i) => i);
  for (let i = wall.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = seed % (i + 1);
    [wall[i], wall[j]] = [wall[j], wall[i]];
  }
  return wall;
}

// Construct a reproducible 136-tile wall; reserve requested hands before filling other seats.
function fixture(hands = [], firstDraw, reserved = {}, rules = {}) {
  const pool = shuffled(82367);
  const take = k => {
    const index = pool.findIndex(t => Math.floor(t / 4) === k);
    assert(index >= 0, 'Fixture consumes a fifth copy');
    return pool.splice(index, 1)[0];
  };
  const tiles = seats.map(seat => (hands[seat] ?? []).map(take));
  const drawn = firstDraw == null ? null : take(firstDraw);
  const reservedTiles = Object.entries(reserved).map(([index, k]) => [Number(index), take(k)]);
  for (const hand of tiles) while (hand.length < 13) hand.push(pool.pop());
  const wall = [];
  for (let start = 0; start < 12; start += 4) {
    for (const hand of tiles) wall.push(...hand.slice(start, start + 4));
  }
  wall.push(...tiles.map(hand => hand[12]), drawn ?? pool.pop());
  const tail = new Map(reservedTiles);
  while (wall.length < 136) wall.push(tail.get(wall.length) ?? pool.pop());
  return createMatch({ wall, bots: allHuman, mode: 'east', rules });
}
function actions(state, seat) { return viewMatch(state, seat).actions; }
function available(state, seat, type) { return actions(state, seat).find(a => a.type === type); }
function passOthers(state) {
  if (state.phase !== 'claim') return;
  for (const seat of seats) {
    const pass = available(state, seat, 'pass');
    if (pass) applyAction(state, seat, pass);
    if (state.phase !== 'claim') return;
  }
}
const a = [0,1,2,9,10,11,18,19,20,31,31,31,33];
const b = [3,4,5,12,13,14,21,22,23,32,32,32,33];
const c = [6,7,8,15,16,17,24,25,26,27,27,27,30];

test('simultaneous claim clocks charge independently; a timed-out ron uses normal furiten rules', () => {
  const g = fixture([[],a,b],33);
  const room = {match:g};
  applyAction(g,0,{type:'discard',tile:g.players[0].drawnTile});
  assert(available(g,1,'ron'));
  assert(available(g,2,'ron'));
  syncDecisionClock(room,100);
  acknowledgeDecision(room,1,100);
  acknowledgeDecision(room,2,100);
  const second = decisionClockView(room,2,100);
  applyAction(g,1,{type:'pass'});
  syncDecisionClock(room,12100);
  assert.equal(room.clock.reserve[1],26000);
  assert.equal(decisionClockView(room,2,12100).id,second.id);
  assert.equal(decisionClockView(room,2,12100).deadline,second.deadline);
  assert.equal(expireDecisions(room,second.deadline),true);
  assert(g.players[2].tempFuriten);
  assert.equal(room.clock.reserve[2],0);
  assert.equal(g.log.filter(e => e.type === 'reply' && e.seat === 2).length,1);
});

test('timed-out tsumo and kan discard the drawn tile; after a pon the rightmost legal tile is cut', () => {
  const g = fixture([a],33), room = {match:g};
  assert(available(g,0,'tsumo'));
  const drawn = g.players[0].drawnTile;
  syncDecisionClock(room,100);
  expireDecisions(room,room.clock.wakeAt);
  assert.deepEqual(g.players[0].discards[0],{tile:drawn,riichi:false,called:false,tsumogiri:true});
  const kan = fixture([[33,33,33]],33);
  assert(available(kan,0,'ankan'));
  const kanRoom = {match:kan}, kanDraw = kan.players[0].drawnTile;
  syncDecisionClock(kanRoom,100);
  expireDecisions(kanRoom,kanRoom.clock.wakeAt);
  assert.equal(kan.players[0].discards[0].tile,kanDraw);
  assert.equal(kan.kans,0);

  const pon = fixture([[],[33,33,33]],33), called = {match:pon};
  applyAction(pon,0,{type:'discard',tile:pon.players[0].drawnTile});
  applyAction(pon,1,available(pon,1,'pon'));
  passOthers(pon);
  assert.equal(pon.turn,1);
  assert.equal(pon.players[1].drawnTile,null);
  const v = viewMatch(pon,1);
  const legal = new Set(v.actions.filter(a => a.type === 'discard').map(a => a.tile));
  assert(!legal.has(v.players[1].hand.at(-1))); // The last red dragon is kuikae.
  const last = v.players[1].hand.findLast(tile => legal.has(tile));
  syncDecisionClock(called,100);
  expireDecisions(called,called.clock.wakeAt);
  assert.deepEqual(pon.players[1].discards.at(-1),{tile:last,riichi:false,called:false,tsumogiri:false});
});

test('a disconnected player can time out a chankan, and the next hand restores both clocks', () => {
  const orphan = [0,8,9,17,18,26,28,29,30,31,32,33,33];
  const g = fixture([[27,27,27],orphan],27,{}, {robAnkan:true});
  const room = {match:g};
  applyAction(g,0,available(g,0,'ankan'));
  assert(available(g,1,'ron'));
  syncDecisionClock(room,100);
  const old = decisionClockView(room,1,100);
  assert.equal(old.ready,false);
  assert.equal(expireDecisions(room,old.deadline-1),false);
  // A late ready acknowledgement cannot extend the fallback deadline.
  acknowledgeDecision(room,1,old.deadline-1);
  assert.equal(decisionClockView(room,1,old.deadline-1).deadline,old.deadline);
  assert.equal(expireDecisions(room,old.deadline),true);
  assert.equal(g.players[1].tempFuriten,true);
  assert.equal(room.clock.reserve[1],0);
  assert.equal(g.kans,1);
  assert.equal(g.players[0].drawnTile,g.wall[135]);

  room.match = createMatch({wall:g.wall,commitment:'new-hand',bots:allHuman,dealer:1});
  syncDecisionClock(room,old.deadline+500);
  const reset = decisionClockView(room,1,old.deadline+500);
  assert.equal(reset.reserveMs,30000);
  assert.notEqual(reset.id,old.id);
});

function declareAndCycle(g) {
  applyAction(g, 0, {type:'riichi', tile:g.players[0].drawnTile});
  passOthers(g);
  for (const seat of [1,2,3]) {
    assert.equal(g.turn, seat);
    applyAction(g, seat, {type:'discard', tile:g.players[seat].drawnTile});
    passOthers(g);
  }
  assert.equal(g.turn, 0);
  assert.equal(g.players[0].riichi, 2);
}

test('switching sorting off freezes the visible rack and appends retained draws until sorting resumes', () => {
  const g = fixture([[6,1,21,7,12,25,29,16,23,32,8,30,3]], 2, {56:0});
  const viewHand = () => viewMatch(g,0).players[0].hand;
  const initial = viewHand();
  const original = [...g.players[0].hand];
  updateHandControls(g,0,{autoSort:false});
  assert.deepEqual(viewHand(), initial);
  assert.deepEqual(g.players[0].hand, original);
  const observers = viewMatch(g,1);
  assert.equal(observers.players[0].hand, undefined);
  assert.equal(observers.players[0].rackOrder, undefined);
  const discard = initial.at(-2);
  applyAction(g,0,{type:'discard',tile:discard});
  passOthers(g);
  const frozen = initial.filter(tile => tile !== discard);
  assert.deepEqual(viewHand(), frozen);
  for (const seat of [1,2,3]) {
    discardDrawn(g,seat);
    passOthers(g);
  }
  const latest = g.players[0].drawnTile;
  assert.equal(latest,g.wall[56]);
  const nextView = viewMatch(JSON.parse(JSON.stringify(g)),0);
  assert.deepEqual(nextView.players[0].hand,[...frozen,latest]);
  updateHandControls(g,0,{autoSort:true});
  assert.deepEqual(viewHand(),[...frozen.sort((a,b) => a-b), latest]);
  assert.equal(g.players[0].rackOrder, undefined);
});

test('each seat keeps only its sorting preference across hands and starts from the new wall’s deal order', () => {
  for (const repeat of [true, false]) {
    const g = repeat ? fixture([a],33) : fixture([[],a],33);
    for (const seat of seats) assert.equal(viewMatch(g,seat).controls.autoSort,true);
    for (const seat of [0,1,2]) {
      updateHandControls(g,seat,{autoSort:false,autoWin:true,autoDiscard:true,noCalls:true});
      const hand = viewMatch(g,seat).players[seat].hand;
      moveRackTile(g,seat,hand.at(-1),hand[0]);
    }
    updateHandControls(g,2,{autoSort:true});
    delete g.players[3].controls; // Old saves without the per-seat switches.
    if (repeat) applyAction(g,0,{type:'tsumo'});
    else {
      applyAction(g,0,{type:'discard',tile:g.players[0].drawnTile});
      applyAction(g,1,{type:'ron'});
    }
    assert.equal(g.result.repeat,repeat);
    const restored = JSON.parse(JSON.stringify(g)), wall = shuffled(109);
    nextHand(restored,{wall,commitment:'following-hand'});
    const dealer = repeat ? 0 : 1, dealt = dealWall(wall,dealer);
    assert.equal(restored.dealer,dealer);
    for (const seat of seats) {
      const view = viewMatch(restored,seat);
      const raw = dealt[seat], autoSort = seat >= 2;
      assert.deepEqual(restored.players[seat].hand,raw);
      assert.deepEqual(view.controls,{autoSort,noCalls:false,autoWin:false,autoDiscard:false});
      assert.equal(restored.players[seat].rackOrder,undefined);
      assert.equal(view.players[seat].drawnTile,seat === dealer ? wall[52] : null);
      assert.deepEqual(view.players[seat].hand,autoSort ? [...raw].sort((a,b) => a-b) : raw);
      assert.notDeepEqual(raw,[...raw].sort((a,b) => a-b));
    }
  }
});

test('a manually moved draw keeps its physical discard identity and survives a cut from the standing hand', () => {
  const g = fixture([[6,1,21,7,12,25,29,16,23,32,8,30,3]], 6);
  updateHandControls(g, 0, {autoSort:false});
  const initial = viewMatch(g,0).players[0].hand;
  const drawn = g.players[0].drawnTile;
  const sameFace = initial.find(t => t !== drawn && Math.floor(t / 4) === Math.floor(drawn / 4));
  const canonical = [...g.players[0].hand];
  assert(moveRackTile(g,0,drawn,initial[0]));
  assert(!moveRackTile(g,0,drawn,initial[0]));
  assert(moveRackTile(g,0,initial[1],null));
  const arranged = [drawn, ...initial.filter(t => t !== drawn && t !== initial[1]), initial[1]];
  assert.deepEqual(viewMatch(g,0).players[0].hand,arranged);
  assert.deepEqual(g.players[0].hand,canonical);
  const timed = structuredClone(g);
  assert.deepEqual(timeoutAction(timed,0), {type:'discard',tile:drawn});
  applyAction(timed,0,timeoutAction(timed,0));
  assert(timed.players[0].discards.at(-1).tsumogiri);
  applyAction(g,0,{type:'discard',tile:sameFace});
  assert(!g.players[0].discards.at(-1).tsumogiri);
  assert.deepEqual(viewMatch(g,0).players[0].hand,arranged.filter(t => t !== sameFace));
});

test('after calling pon, the timeout follows the rightmost legal tile in the manual order', () => {
  const g = fixture([[],[33,33,33]],33);
  updateHandControls(g,1,{autoSort:false});
  applyAction(g,0,{type:'discard',tile:g.players[0].drawnTile});
  applyAction(g,1,available(g,1,'pon'));
  passOthers(g);
  const v = viewMatch(g,1);
  const tile = v.actions.find(a => a.type === 'discard').tile;
  assert(moveRackTile(g,1,tile,null));
  assert.deepEqual(timeoutAction(g,1),{type:'discard',tile});
  assert.deepEqual(v.players[1].melds,viewMatch(g,1).players[1].melds);
  assert.equal(g.players[1].drawnTile,null);
});

test('a riichi kan must preserve cosmic waits and the server rejects a kan that removes them', () => {
  const examples = [
    // 777z 123m 456p 89s 22p: a fourth red dragon preserves both 7s and 1s.
    { hand:[33,33,33,0,1,2,12,13,14,25,26,10,10], draw:33, allowed:true },
    // 88891m 123p 123s 22z: a fourth 8m removes the 8m and south waits.
    { hand:[7,7,7,8,0,9,10,11,18,19,20,28,28], draw:7, allowed:false }
  ];
  for (const {hand,draw,allowed} of examples) {
    const g = fixture([hand],32,{53:3,54:12,55:23,56:draw});
    declareAndCycle(g);
    const action = available(g,0,'ankan');
    assert.equal(Boolean(action),allowed);
    if (allowed) {
      assert.equal(advanceAutomaticTurns(g),false);
      applyAction(g,0,action);
      assert.equal(g.players[0].melds.at(-1).open,false);
      assert.equal(g.players[0].drawnTile,g.wall[135]);
    } else {
      const tiles = g.players[0].hand.filter(t => t >> 2 === draw);
      assert.equal(tiles.length,4);
      assert.throws(() => applyAction(g,0,{type:'ankan',tiles}));
    }
  }
});

test('a locked hand automatically discards the drawn copy and leaves the next player their call', () => {
  const g = fixture([c,[4,5]],33,{53:1,54:10,55:20,56:6});
  declareAndCycle(g);
  const p = g.players[0], drawn = p.drawnTile;
  const heldCopy = p.hand.find(id => (id >> 2) === (drawn >> 2) && id !== drawn);
  assert.ok(Number.isInteger(heldCopy));
  updateHandControls(g,0,{autoSort:false});
  assert(moveRackTile(g,0,drawn,heldCopy));
  assert.deepEqual(actions(g,0),[{type:'discard',tile:drawn}]);
  assert.throws(() => applyAction(g,0,{type:'discard',tile:heldCopy}));
  assert.equal(advanceAutomaticTurns(g),true);
  assert.deepEqual(p.discards.at(-1),{tile:drawn,riichi:false,called:false,tsumogiri:true});
  assert(p.hand.includes(heldCopy));
  assert(available(g,1,'chi'));
  assert.equal(advanceAutomaticTurns(g),false);
});

test('automatic play waits for a riichi kan, then waits again on a winning replacement draw', () => {
  const hand = [0,0,0,9,9,9,18,18,18,27,27,27,31];
  const g = fixture([hand],33,{53:1,54:10,55:20,56:0,135:31});
  declareAndCycle(g);
  assert.equal(advanceAutomaticTurns(g),false);
  const declined = structuredClone(g);
  applyAction(declined,0,available(declined,0,'discard'));
  assert.equal(declined.players[0].discards.at(-1).tile,g.wall[56]);
  assert.equal(declined.kans,0);
  applyAction(g,0,available(g,0,'ankan'));
  assert.equal(advanceAutomaticTurns(g),false);
  assert(available(g,0,'tsumo'));
  const passed = structuredClone(g);
  applyAction(passed,0,available(passed,0,'discard'));
  assert.equal(passed.players[0].discards.at(-1).tile,g.wall[135]);
  applyAction(g,0,{type:'tsumo'});
  assert.equal(g.result.winners[0].winTile,g.wall[135]);
});

test('a riichi player keeps the decision to ron or pass on another player’s discard', () => {
  const g = fixture([c],33,{53:30});
  applyAction(g,0,{type:'riichi',tile:g.players[0].drawnTile});
  passOthers(g);
  applyAction(g,1,{type:'discard',tile:g.players[1].drawnTile});
  assert.equal(advanceAutomaticTurns(g),false);
  assert.deepEqual(actions(g,0),[{type:'ron'},{type:'pass'}]);
  const declined = structuredClone(g);
  applyAction(declined,0,{type:'pass'});
  assert.equal(declined.players[0].riichiFuriten,true);
  applyAction(g,0,{type:'ron'});
  passOthers(g);
  assert.equal(g.result.winners[0].seat,0);
});

test('auto discard cuts the drawn copy even with riichi available, but pauses for tsumo unless auto win is on', () => {
  const g = fixture([c], 6);
  const held = g.players[0].hand.find(tile => (tile >> 2) === 6 && tile !== g.players[0].drawnTile);
  assert(available(g,0,'riichi'));
  updateHandControls(g,0,{autoDiscard:true});
  assert.throws(() => applyAction(g,0,{type:'discard',tile:held}));
  assert(advanceAutomaticTurns(g));
  assert(g.players[0].hand.includes(held));
  assert.deepEqual(g.players[0].discards[0], {tile:g.wall[52], tsumogiri:true, riichi:false, called:false});

  const win = fixture([c],30);
  updateHandControls(win,0,{autoDiscard:true,noCalls:true});
  assert.deepEqual(actions(win,0), [{type:'discard',tile:win.wall[52]}, {type:'tsumo'}]);
  assert.equal(advanceAutomaticTurns(win),false);
  const declined = structuredClone(win);
  applyAction(declined,0,{type:'discard',tile:declined.wall[52]});
  assert.equal(declined.players[0].discards[0].tile,declined.wall[52]);
  updateHandControls(win,0,{autoWin:true});
  assert(advanceAutomaticTurns(win));
  assert.equal(win.result.reason,'tsumo');
  assert.equal(win.result.winners[0].winTile,win.wall[52]);
  nextHand(win,{wall:shuffled(6),commitment:'following-hand'});
  assert.deepEqual(viewMatch(win,0).controls,{autoSort:true,noCalls:false,autoWin:false,autoDiscard:false});
});

test('no calls passes all open claims but still waits for ron, including while another seat is on auto win', () => {
  const g = fixture([[],[29,29,29,2,2,9,9,14,14,17,17,20,22]],29);
  applyAction(g,0,{type:'discard',tile:g.wall[52]});
  const pon = available(g,1,'pon');
  assert(pon && available(g,1,'kan'));
  updateHandControls(g,1,{noCalls:true});
  assert.deepEqual(actions(g,1), [{type:'pass'}]);
  assert.throws(() => applyAction(g,1,pon));
  assert(advanceAutomaticTurns(g));
  assert.equal(g.players[1].melds.length,0);

  const both = fixture([c,a,b],33);
  updateHandControls(both,1,{noCalls:true,autoDiscard:true});
  updateHandControls(both,2,{noCalls:true,autoWin:true});
  applyAction(both,0,{type:'discard',tile:both.wall[52]});
  assert(advanceAutomaticTurns(both));
  assert.deepEqual(both.pending.replies[2], {type:'ron'});
  assert.deepEqual(actions(both,1), [{type:'ron'},{type:'pass'}]);
  applyAction(both,1,{type:'pass'});
  assert.equal(both.players[1].tempFuriten,true);
  assert.equal(both.result.winners[0].seat,2);
});

test('auto discard alone allows a chi, then leaves the mandatory post-call hand discard to the player', () => {
  const g = fixture([[],[27,28,29,30]],29);
  updateHandControls(g,1,{autoDiscard:true});
  applyAction(g,0,{type:'discard',tile:g.wall[52]});
  assert.equal(advanceAutomaticTurns(g),false);
  applyAction(g,1,available(g,1,'chi'));
  passOthers(g);
  assert.equal(g.players[1].drawnTile,null);
  assert.equal(advanceAutomaticTurns(g),false);
  assert(actions(g,1).filter(a => a.type === 'discard').length > 1);
});

test('no calls and auto discard defer a legal riichi concealed kan and honor the replacement-draw settings', () => {
  const g = fixture([[0,0,0,9,9,9,18,18,18,27,27,27,31]],33,{53:1,54:10,55:20,56:0,135:31});
  declareAndCycle(g);
  updateHandControls(g,0,{noCalls:true,autoDiscard:true,autoWin:true});
  assert.equal(advanceAutomaticTurns(g),false);
  const kan = available(g,0,'ankan');
  assert(kan);
  applyAction(g,0,kan);
  assert(advanceAutomaticTurns(g));
  assert.equal(g.result.winners[0].winTile,g.wall[135]);
});

test('an automatic practice rotation yields before the next voluntary cut so it can be turned off', () => {
  const g = createMatch({wall:shuffled(0)});
  updateHandControls(g,0,{noCalls:true,autoDiscard:true});
  assert(advanceAutomaticTurns(g));
  assert.equal(g.turn,0);
  assert.equal(g.players[0].discards.length,1);
  assert.deepEqual(actions(g,0),[{type:'discard',tile:g.players[0].drawnTile}]);
  const restored = structuredClone(g);
  assert(advanceAutomaticTurns(restored));
  assert.equal(restored.players[0].discards.length,2);
  updateHandControls(g,0,{autoDiscard:false});
  assert.equal(advanceAutomaticTurns(g),false);
  assert(actions(g,0).filter(a => a.type === 'discard').length > 1);
});

test('dealer packet order, draw bounds, indicators and private views', () => {
  const wall = shuffled(49);
  const g = createMatch({ wall, dealer: 3, commitment: 'xyz', bots: allHuman });
  const initial = viewMatch(g, 3);
  assert.deepEqual(g.players[3].hand, [...wall.slice(0,4), ...wall.slice(16,20), ...wall.slice(32,36), wall[48], wall[52]]);
  assert.equal(initial.players[3].hand.at(-1), wall[52]);
  assert.deepEqual(initial.doraIndicators, [wall[130]]);
  assert.equal(initial.remaining, 69);
  assert.deepEqual(initial.publicLog, [{type:'draw', seat:3}]);
  assert.equal(initial.players[0].wind, 1);
  for (const key of ['wall', 'pending', 'log', 'uraIndicators']) assert(!(key in initial));
  const observer = viewMatch(g, 1);
  assert.deepEqual(observer.players.map(p => p.hasDrawnTile), [false, false, false, true]);
  assert(!('drawnTile' in observer.players[3]));
  for (const seat of [0,1,2]) assert(!('hand' in initial.players[seat]));
  assert.throws(() => applyAction(g, 2, {type:'discard', tile:wall[52]}));
  assert.throws(() => applyAction(g, 3, {type:'discard', tile:wall[135]}));
  initial.players[3].hand.length = 0;
  assert.equal(g.players[3].hand.length, 14);
  assert.throws(() => createMatch({wall: wall.map(() => 0)}));
});

test('head bump uses turn order even when farther player responds first; ron cancels new riichi stick', () => {
  const g = fixture([c, a, b], 33);
  const tile = g.players[0].drawnTile;
  const before = g.players.map(p => p.points);
  applyAction(g, 0, {type:'riichi', tile});
  assert.equal(g.riichiSticks, 0);
  assert.equal(g.players[0].points, before[0]);
  assert(available(g, 1, 'ron'));
  assert(available(g, 2, 'ron'));
  applyAction(g, 2, {type:'ron'});
  assert.equal(g.phase, 'claim');
  assert.deepEqual(viewMatch(g, 3).publicLog, [{type:'draw', seat:0}, {type:'riichi', seat:0, tile, tsumogiri:true}]);
  applyAction(g, 1, {type:'ron'});
  passOthers(g);
  assert.equal(g.result.winners[0].seat, 1);
  assert.equal(g.result.winners[0].from, 0);
  assert.equal(g.players[0].riichi, 0);
  assert.equal(g.riichiSticks, 0);
  assert.equal(g.players[0].points, before[0] - g.result.winners[0].score.ron);
  assert.equal(g.result.deltas.reduce((sum, d) => sum + d), 0);
});

test('discard and riichi distinguish two identical-looking physical tiles without exposing a hand slot', () => {
  for (const type of ['discard','riichi']) {
    for (const tsumogiri of [true,false]) {
      const g = fixture([c], 30);
      const drawn = g.players[0].drawnTile;
      const tile = tsumogiri ? drawn : g.players[0].hand.find(t => (t >> 2) === 30 && t !== drawn);
      applyAction(g, 0, {type, tile});
      assert.deepEqual(viewMatch(g, 2).publicLog.find(e => e.type === type), {type, seat:0, tile, tsumogiri});
    }
  }
});

test('ron on 3p after 12456p 12345677s pays for both pinfu and ordinary', () => {
  const waiting = [9,10,12,13,14,18,19,20,21,22,23,24,24];
  const g = fixture([[],waiting], 11, {}, {redFives:false, dora:false});
  const tile = g.players[0].drawnTile;
  applyAction(g,0,{type:'discard', tile});
  applyAction(g,1,{type:'ron'});
  passOthers(g);
  const {winners:[winner], deltas} = viewMatch(g,1).result;
  assert.equal(winner.winTile, tile);
  assert.deepEqual(winner.score.yaku, [{name:'平和', han:1}, {name:'普通型', han:1}]);
  assert.deepEqual([winner.score.han,winner.score.fu,winner.score.ron], [2,30,2000]);
  assert.deepEqual(deltas, [-2000,2000,0,0]);
});

test('viewing an older settlement recovers the winning placement only when the saved score agrees', () => {
  const g = fixture([c,a],33);
  applyAction(g,0,{type:'discard', tile:g.players[0].drawnTile});
  applyAction(g,1,{type:'ron'});
  passOthers(g);
  const expected = structuredClone(g.result);
  assert.ok(expected.winners[0].score.winningGroup);
  delete g.result.winners[0].score.winningGroup;
  delete g.result.chankan;
  assert.deepEqual(viewMatch(g,0).result, expected);
  assert.equal(g.result.winners[0].score.winningGroup, undefined);
  g.result.winners[0].score.fu += 10;
  const shown = viewMatch(g,0).result.winners[0];
  assert.equal(shown.score.winningGroup, undefined);
  assert.equal(shown.winTile, expected.winners[0].winTile);
});

test('riichi can be declared below 1000 points without another draw; ready dealer repeats the final hand', () => {
  const g = fixture([c], 33);
  g.players[0].points = 400;
  g.startPoints[0] = 400;
  g.handNumber = 4;
  g.liveEnd = g.cursor;
  applyAction(g, 0, {type:'riichi', tile:g.players[0].drawnTile});
  passOthers(g);
  assert.equal(g.phase, 'result');
  assert.equal(g.result.reason, 'draw');
  assert(g.result.tenpai.includes(0));
  assert.equal(g.riichiSticks, 1);
  assert.equal(g.players[0].riichi, 2);
  nextHand(g, {wall:shuffled(892)});
  assert.equal(g.handNumber, 4);
  assert.equal(g.honba, 1);
  assert.equal(g.dealer, 0);
  assert.equal(g.riichiSticks, 1);
});

test('cosmos chi accepts adjacent honors, disallows alternative-end kuikae and marks the river', () => {
  const g = fixture([[], [27,28,29,30]], 29);
  const tile = g.players[0].drawnTile;
  applyAction(g, 0, {type:'discard',tile});
  const chi = actions(g, 1).find(a => a.type === 'chi' && a.tiles.map(id => Math.floor(id / 4)).join(',') === '27,28');
  assert(chi);
  assert(!actions(g, 2).some(a => a.type === 'chi'));
  applyAction(g, 1, chi);
  passOthers(g);
  assert.equal(g.turn, 1);
  assert(g.players[0].discards[0].called);
  assert.equal(g.players[1].melds[0].from, 0);
  assert.equal(g.players[1].drawnTile, null);
  const afterCall = viewMatch(g, 2);
  assert.equal(afterCall.players[1].hasDrawnTile, false);
  assert.deepEqual(afterCall.publicLog.at(-1), {type:'chi', seat:1, from:0, tile, tiles:chi.tiles});
  const list = actions(g, 1);
  assert(list.length > 0);
  assert(list.every(a => a.type === 'discard' && ![29,30].includes(Math.floor(a.tile/4))));
  applyAction(g, 1, list[0]);
  const afterDiscard = viewMatch(g, 2);
  assert.deepEqual(afterDiscard.publicLog.slice(0, afterCall.publicLog.length), afterCall.publicLog);
  assert.deepEqual(afterDiscard.publicLog[afterCall.publicLog.length], {type:'discard', seat:1, tile:list[0].tile, tsumogiri:false});
});

test('the first post-call discard excludes exactly the kinds that complete the two exposed tiles', () => {
  for (const [type, offered, pair, banned, held] of [
    ['chi',0,[1,2],[0,3],[0,3]],
    ['chi',2,[1,3],[2],[2,0,4]],
    ['pon',2,[2,2],[2],[2,0,4]],
    ['chi',1,[2,3],[1,4],[1,4,4,4,4]], // Includes the red five and all three plain fives.
    ['chi',0,[7,8],[0,6],[0,6]],
    ['chi',28,[27,29],[28,30],[28,30]],
    ['chi',32,[31,33],[32],[32,31,33]]
  ]) {
    const g = fixture([[],[...pair,...held]], offered);
    discardDrawn(g,0);
    const call = actions(g,1).find(a => a.type === type && a.tiles.every((id,i) => (id >> 2) === pair[i]));
    assert.ok(call);
    applyAction(g,1,call);
    passOthers(g);
    const saved = structuredClone(g);
    if (offered === 28) saved.players[1].forbidden = [28]; // Old saves missed the alternative north wind.
    const hand = saved.players[1].hand;
    const legal = actions(saved,1).map(a => a.tile);
    assert.deepEqual(legal, hand.filter(t => !banned.includes(t >> 2)));
    for (const tile of hand.filter(t => banned.includes(t >> 2))) {
      assert.throws(() => applyAction(saved,1,{type:'discard',tile}));
    }
    assert.ok(legal.includes(timeoutAction(saved,1).tile));
    saved.players[1].bot = true;
    runBots(saved);
    assert.ok(legal.includes(saved.players[1].discards[0].tile));
    applyAction(g,1,{type:'discard',tile:legal[0]});
    passOthers(g);
    for (const seat of [2,3,0]) {
      discardDrawn(g,seat);
      passOthers(g);
    }
    assert.ok(actions(g,1).some(a => a.type === 'discard' && banned.includes(a.tile >> 2)));
  }
});

test('a chi with no possible following cut is withheld, including when restoring an older claim window', () => {
  const oldClaim = {type:'chi',tiles:[]};
  const g = fixture([[],[27,29,30,30,0,0,0,1,1,1,2,2,2],[28,28,28]],28);
  const p = g.players[1];
  for (const k of [0,1,2]) {
    const tiles = p.hand.filter(t => t >> 2 === k);
    p.melds.push({type:'pon',open:true,tiles,calledTile:tiles[0],from:0});
    p.hand = p.hand.filter(t => !tiles.includes(t));
  }
  oldClaim.tiles = p.hand.slice(0,2);
  discardDrawn(g,0);
  assert.ok(available(g,2,'pon'));
  assert.ok(!actions(g,1).some(a => a.type === 'chi' && a.tiles.every((id,i) => id === oldClaim.tiles[i])));
  for (const queued of [false,true]) {
    const old = structuredClone(g);
    delete old.pending.kuikaeChecked;
    old.pending.options[1] = [oldClaim,{type:'pass'}];
    if (queued) old.pending.replies[1] = oldClaim;
    else {
      assert.deepEqual(actions(old,1),[{type:'pass'}]);
      assert.throws(() => applyAction(old,1,oldClaim));
    }
    advanceAutomaticTurns(old);
    applyAction(old,2,{type:'pass'});
    passOthers(old);
    assert.equal(old.turn,1);
    assert.ok(old.players[1].drawnTile != null);
    assert.equal(old.players[1].melds.length,3);
  }
  // If an older table already physically exposed this call, allow its original
  // single discard only when applying the correction would otherwise strand it.
  const old = structuredClone(g);
  old.phase = 'turn';
  old.pending = null;
  old.turn = 1;
  const caller = old.players[1], offered = g.lastDiscard.tile;
  caller.melds.push({type:'chi',open:true,tiles:[...oldClaim.tiles,offered],from:0,calledTile:offered});
  caller.hand = caller.hand.filter(t => !oldClaim.tiles.includes(t));
  caller.forbidden = [28];
  old.log.push({type:'chi',seat:1,from:0,tile:offered,tiles:oldClaim.tiles});
  assert.deepEqual(actions(old,1).map(a => a.tile), caller.hand);
  applyAction(old,1,timeoutAction(old,1));
  assert.equal(caller.discards.length,1);
});

test('kan draws first rinshan, freezes a live tile, flips the extra indicator immediately', () => {
  const g = fixture([[9,9,9]], 9);
  const before = viewMatch(g, 0);
  const kan = available(g, 0, 'ankan');
  assert(kan);
  applyAction(g, 0, kan);
  const after = viewMatch(g, 0);
  assert.equal(after.remaining, before.remaining - 1);
  assert.deepEqual(after.doraIndicators, [g.wall[130], g.wall[128]]);
  assert.equal(after.players[0].drawnTile, g.wall[135]);
  assert.equal(after.players[0].melds[0].open, false);
});

test('exhausting the live wall leaves exactly fourteen undrawn tiles after zero to four kans', () => {
  const hand = [0,0,0,9,9,9,18,18,18,27,27,27,31];
  for (let kans = 0; kans <= 4; kans++) {
    const g = fixture([hand], 0, {135:9, 134:18, 133:27, 132:31});
    for (let i = 0; i < kans; i++) {
      applyAction(g, 0, available(g, 0, 'ankan'));
      assert.equal(viewMatch(g, 0).remaining, 69 - (i + 1));
      assert.equal(g.players[0].drawnTile, g.wall[135 - i]);
    }
    for (let left = 69 - kans; left >= 0; left--) {
      assert.equal(viewMatch(g, g.turn).remaining, left);
      discardDrawn(g, g.turn);
      passOthers(g);
    }
    assert.equal(g.result.reason, 'draw');
    const drawn = g.log.filter(e => e.type === 'draw' || e.type === 'rinshan').map(e => e.tile);
    const used = new Set([...g.log[0].hands.flat(), ...drawn]);
    const undrawn = g.wall.filter(tile => !used.has(tile));
    assert.deepEqual(undrawn, g.wall.slice(122 - kans, 136 - kans));
  }
});

// 89m 123p 123s 白白白 发发 can win on 7m or the cosmic wraparound 1m.
const cosmicTwoSided = [7,8, 9,10,11, 18,19,20, 31,31,31, 32,32];

function discardDrawn(g, seat) {
  applyAction(g, seat, {type:'discard', tile:g.players[seat].drawnTile});
}

test('discard furiten covers the other end of a cosmic wait even after the discard is called; tsumo stays legal', () => {
  const g = fixture([cosmicTwoSided, [0,0,6]], 0, {53:13,54:14,55:6});
  discardDrawn(g, 0);
  applyAction(g, 1, available(g, 1, 'pon'));
  passOthers(g);
  assert(g.players[0].discards[0].called);
  applyAction(g, 1, {type:'discard', tile:g.players[1].hand.find(id => (id >> 2) === 6)});
  assert(!available(g, 0, 'ron'));
  passOthers(g);
  for (const seat of [2,3]) {
    discardDrawn(g, seat);
    passOthers(g);
  }
  applyAction(g, 0, {type:'tsumo'});
  assert.equal(g.result.winners[0].winTile, g.wall[55]);
});

test('temporary furiten survives other draws, chi and pon until the player actually draws', () => {
  for (const call of ['chi','pon']) {
    const caller = call === 'chi' ? [4,5,0] : [6,6,0];
    const g = fixture([[],[],caller,cosmicTwoSided], 0, {53:6,54:13,55:6});
    discardDrawn(g, 0);
    assert(available(g, 3, 'ron'));
    applyAction(g, 3, {type:'pass'});
    passOthers(g);
    assert(g.players[3].tempFuriten);
    discardDrawn(g, 1);
    assert(!available(g, 3, 'ron'));
    applyAction(g, 2, available(g, 2, call));
    passOthers(g);
    assert(g.players[3].tempFuriten);
    applyAction(g, 2, {type:'discard', tile:g.players[2].hand.find(id => (id >> 2) === 0)});
    assert(!available(g, 3, 'ron'));
    passOthers(g);
    assert.equal(g.players[3].drawnTile, g.wall[54]);
    assert(!g.players[3].tempFuriten);
    discardDrawn(g, 3);
    passOthers(g);
    discardDrawn(g, 0);
    applyAction(g, 3, {type:'ron'});
    passOthers(g);
    assert.equal(g.result.winners[0].winTile, g.wall[55]);
  }
});

test('choosing chi over ron and discarding after the call does not clear same-turn furiten', () => {
  const g = fixture([[],cosmicTwoSided], 0, {53:32,54:15,55:12,56:16});
  discardDrawn(g, 0);
  assert(available(g, 1, 'ron'));
  applyAction(g, 1, available(g, 1, 'chi'));
  passOthers(g);
  assert(g.players[1].tempFuriten);
  assert.equal(g.players[1].drawnTile, null);
  const white = g.players[1].hand.find(id => (id >> 2) === 31);
  applyAction(g, 1, {type:'discard', tile:white});
  passOthers(g);
  // After discarding one white, white or green can complete the two pairs.
  // The green is a structural wait, but white in our river would also block ron.
  discardDrawn(g, 2);
  assert(!available(g, 1, 'ron'));
  assert(g.players[1].tempFuriten);
  passOthers(g);
  for (const seat of [3,0]) {
    discardDrawn(g, seat);
    passOthers(g);
  }
  assert.equal(g.players[1].drawnTile, g.wall[56]);
  assert(!g.players[1].tempFuriten);
});

test('passing ron then calling an open kan clears temporary furiten on the replacement draw', () => {
  const g = fixture([[],[],[],cosmicTwoSided], 0, {53:31,54:6,135:13});
  discardDrawn(g, 0);
  assert(available(g, 3, 'ron'));
  applyAction(g, 3, {type:'pass'});
  passOthers(g);
  discardDrawn(g, 1);
  assert(g.players[3].tempFuriten);
  applyAction(g, 3, available(g, 3, 'kan'));
  passOthers(g);
  assert.equal(g.players[3].drawnTile, g.wall[135]);
  assert(!g.players[3].tempFuriten);
  discardDrawn(g, 3);
  passOthers(g);
  discardDrawn(g, 0);
  applyAction(g, 3, {type:'ron'});
  passOthers(g);
  assert.equal(g.result.winners[0].winTile, g.wall[54]);
});

test('riichi pass blocks later ron through another draw, allows tsumo, and resets next hand', () => {
  const g = fixture([cosmicTwoSided], 13, {53:0,54:6,55:10,56:14,57:0,58:6,59:10,60:6});
  applyAction(g, 0, {type:'riichi', tile:g.players[0].drawnTile});
  passOthers(g);
  discardDrawn(g, 1);
  assert(available(g, 0, 'ron'));
  applyAction(g, 0, {type:'pass'});
  passOthers(g);
  for (const seat of [2,3,0,1,2,3]) {
    discardDrawn(g, seat);
    assert(!available(g, 0, 'ron'));
    passOthers(g);
  }
  assert(g.players[0].riichiFuriten);
  applyAction(g, 0, {type:'tsumo'});
  assert.equal(g.result.winners[0].winTile, g.wall[60]);
  nextHand(g, {wall:g.wall});
  discardDrawn(g, 0);
  passOthers(g);
  discardDrawn(g, 1);
  assert(available(g, 0, 'ron'));
});

test('practice bots complete four full matches, conserve stakes and physically held or discarded tiles', () => {
  let seed = 24;
  for (const mode of ['east', 'south', 'east', 'south']) {
    const g = createMatch({wall:shuffled(++seed), bots:seats.map(() => true), mode, dealer:seed % 4});
    let count = 0;
    while (g.phase !== 'finished') {
      runBots(g);
      assert(['result','finished'].includes(g.phase));
      const {publicLog, remaining} = viewMatch(g, 0);
      const isDraw = e => e.type === 'draw' || e.type === 'rinshan';
      const draws = publicLog.filter(isDraw);
      assert.deepEqual(draws, g.log.filter(isDraw).map(({type, seat}) => ({type, seat})));
      assert.equal(70 - draws.length, remaining); // 136 minus the dead wall and four initial 13-tile hands.
      for (const seat of seats) {
        const cuts = publicLog.filter(e => e.seat === seat && (e.type === 'discard' || e.type === 'riichi'));
        assert.deepEqual(cuts, g.players[seat].discards.map(({tile, riichi, tsumogiri}) =>
          ({type: riichi ? 'riichi' : 'discard', seat, tile, tsumogiri})));
      }
      const physicallyUsed = g.players.flatMap(p => [
        ...p.hand, ...p.melds.flatMap(m => m.tiles), ...p.discards.filter(d => !d.called).map(d => d.tile)
      ]);
      assert.equal(new Set(physicallyUsed).size, physicallyUsed.length);
      assert.equal(physicallyUsed.length, g.cursor + g.kans);
      assert.equal(g.players.reduce((sum,p) => sum + p.points, 1000*g.riichiSticks), 100000);
      assert(++count < 100);
      if (g.phase === 'result') nextHand(g, {wall:shuffled(++seed)});
    }
    assert.equal(g.roundWind, mode === 'east' ? 0 : 1);
    assert(count >= (mode === 'east' ? 4 : 8));
    assert.equal(g.riichiSticks, 0);
  }
});

test('added kan reveals dora on declaration, survives a robbery and only draws when all players pass', () => {
  const g = fixture([[33,33,33], [0,1,2,9,10,11,18,19,20,31,32,25,25]], 33,
    {130:3,131:4,128:24,129:8});
  const p = g.players[0], tile = p.drawnTile;
  const pon = p.hand.filter(t => Math.floor(t/4) === 33 && t !== tile);
  p.melds.push({type:'pon', open:true, tiles:pon, from:2, calledTile:pon[0]});
  p.hand = p.hand.filter(t => !pon.includes(t));
  g.called = true;
  g.players[1].riichi = 1;
  const liveEnd = g.liveEnd, cursor = g.cursor;
  const auto = structuredClone(g);
  updateHandControls(auto,0,{autoDiscard:true});
  assert(available(auto,0,'kakan'));
  assert.equal(advanceAutomaticTurns(auto),false);
  updateHandControls(auto,0,{noCalls:true});
  assert(!available(auto,0,'kakan'));
  assert.throws(() => applyAction(auto,0,{type:'kakan',tiles:[tile]}));
  applyAction(g, 0, {type:'kakan',tiles:[tile]});
  const autoRob = structuredClone(g);
  updateHandControls(autoRob,1,{noCalls:true,autoWin:true});
  assert(advanceAutomaticTurns(autoRob));
  assert.equal(autoRob.result.chankan,true);
  assert.equal(autoRob.result.winners[0].winTile,tile);
  const front = [g.wall[130],g.wall[128]], back = [g.wall[131],g.wall[129]];
  assert.deepEqual(viewMatch(g, 1).addedKan, {seat:0,tile});
  assert.equal(g.declaredKans, 1);
  assert.equal(g.kans, 0);
  assert.equal(g.liveEnd, liveEnd);
  for (const seat of seats) {
    const v = viewMatch(g, seat);
    assert.deepEqual(v.doraIndicators, front);
    assert.deepEqual(v.publicLog, [{type:'draw', seat:0}, {type:'kakan', seat:0, tile}]);
    assert(!('uraIndicators' in v));
  }

  const legacy = JSON.parse(JSON.stringify(g));
  delete legacy.declaredKans;
  delete legacy.rules;
  assert.deepEqual(viewMatch(legacy, 1), viewMatch(g, 1));
  for (const pending of [g, legacy]) {
    const passed = JSON.parse(JSON.stringify(pending));
    passOthers(passed);
    assert.equal(passed.players[0].melds[0].type, 'kan');
    assert.equal(passed.players[0].drawnTile, passed.wall[135]);
    assert.equal(passed.kans, 1);
    assert.equal(passed.declaredKans, 1);
    assert.equal(passed.liveEnd, liveEnd - 1);
    assert.deepEqual(viewMatch(passed, 1).publicLog.slice(-2),
      [{type:'kanComplete', seat:0, kanType:'kakan', tile, fromDraw:true}, {type:'rinshan',seat:0}]);
    for (const seat of seats) assert.deepEqual(viewMatch(passed, seat).doraIndicators, front);

    applyAction(pending, 1, {type:'ron'});
    assert.equal(pending.phase, 'result');
    assert.equal(pending.players[0].melds[0].type, 'pon');
    assert.equal(pending.kans, 0);
    assert.equal(pending.liveEnd, liveEnd);
    assert.equal(pending.cursor, cursor);
    assert.deepEqual(viewMatch(pending, 2).publicLog.map(e => e.type), ['draw','kakan','ron']);
    for (const seat of seats) {
      const view = viewMatch(pending, seat);
      assert.deepEqual(view.doraIndicators, front);
      assert.deepEqual(view.result.uraIndicators, back);
    }
    const yaku = pending.result.winners[0].score.yaku;
    assert(yaku.some(y => y.name === '抢杠'));
    assert.equal(yaku.find(y => y.name === '宝牌')?.han, 2);
    assert.equal(yaku.find(y => y.name === '里宝牌')?.han, 1);
  }
  nextHand(g, {wall:shuffled(541)});
  assert.equal(g.kans, 0);
  assert.equal(g.declaredKans, 0);
  assert.deepEqual(viewMatch(g, 0).doraIndicators, [g.wall[130]]);
});

test('last rinshan gives rinshan only; the final normal draw gives haitei, and the final discard gives houtei', () => {
  const g = fixture([[0,1,2,9,9,9,18,19,20,31,31,31,33]], 9, {135:33});
  g.liveEnd = g.cursor + 1;
  applyAction(g, 0, available(g, 0, 'ankan'));
  assert.equal(viewMatch(g, 0).remaining, 0);
  applyAction(g, 0, {type:'tsumo'});
  const names = g.result.winners[0].score.yaku.map(y => y.name);
  assert(names.includes('岭上开花'));
  assert(!names.includes('海底摸月'));

  const normal = fixture([c,a], 12, {53:33});
  normal.liveEnd = normal.cursor + 1;
  normal.called = true; // a later turn, no first-turn yakuman
  applyAction(normal, 0, {type:'discard', tile:normal.players[0].drawnTile});
  passOthers(normal);
  assert.equal(viewMatch(normal, 1).remaining, 0);
  applyAction(normal, 1, {type:'tsumo'});
  assert(normal.result.winners[0].score.yaku.some(y => y.name === '海底摸月'));

  const final = fixture([c,a], 33);
  final.liveEnd = final.cursor;
  applyAction(final, 0, {type:'discard', tile:final.players[0].drawnTile});
  assert(actions(final, 1).every(a => a.type === 'ron' || a.type === 'pass'));
  applyAction(final, 1, {type:'ron'});
  assert(final.result.winners[0].score.yaku.some(y => y.name === '河底捞鱼'));
});

// South calls 1m with 89m, leaving 33m 234p 24888s waiting on 3s.
// North indicator(s) give no dora, and the open cyclic sequence rules out ordinary form.
function openSituationalWait(reserved, {spare = 33, north = []} = {}) {
  const south = [7,8,2,2,10,11,12,19,21,25,25,25,spare];
  const g = fixture([[],south,[],north], 0, {130:30,128:30,...reserved});
  discardDrawn(g, 0);
  applyAction(g, 1, actions(g, 1).find(a => a.type === 'chi' && a.tiles.every(t => [7,8].includes(t >> 2))));
  passOthers(g);
  const tile = g.players[1].hand.find(id => (id >> 2) === spare);
  applyAction(g, 1, {type:'discard', tile});
  passOthers(g);
  return g;
}

test('the final discard supplies the only yaku for ron, subject to discard and same-turn furiten', () => {
  for (const spare of [33,20]) {
    const g = openSituationalWait({53:20,54:20}, {spare});
    const final = structuredClone(g);
    final.liveEnd = final.cursor;
    discardDrawn(final, 2);
    if (spare === 20) {
      assert(!available(final, 1, 'ron')); // South previously cut 3s.
      assert.throws(() => applyAction(final, 1, {type:'ron'}));
    } else {
      applyAction(final, 1, {type:'ron'});
      passOthers(final);
      assert.deepEqual(final.result.winners[0].score.yaku, [{name:'河底捞鱼', han:1}]);

      g.liveEnd = g.cursor + 1;
      discardDrawn(g, 2); // West cuts the same 3s one draw earlier, without a yaku.
      assert(!available(g, 1, 'ron'));
      assert(g.players[1].tempFuriten);
      passOthers(g);
      discardDrawn(g, 3); // North now cuts the final 3s before South draws again.
      assert(!available(g, 1, 'ron'));
      assert.throws(() => applyAction(g, 1, {type:'ron'}));
    }
  }
});

test('a yaku-less open hand can tsumo with only haitei or only rinshan', () => {
  const g = openSituationalWait({53:25,54:26,55:26,56:20,135:20}, {spare:20});
  const rinshan = structuredClone(g);
  discardDrawn(rinshan, 2);
  applyAction(rinshan, 1, available(rinshan, 1, 'kan'));
  passOthers(rinshan);
  applyAction(rinshan, 1, {type:'tsumo'});
  assert.deepEqual(rinshan.result.winners[0].score.yaku, [{name:'岭上开花', han:1}]);

  for (const seat of [2,3]) {
    discardDrawn(g, seat);
    passOthers(g);
  }
  for (const last of [false,true]) {
    const draw = structuredClone(g);
    if (last) draw.liveEnd = draw.cursor + 1;
    discardDrawn(draw, 0);
    passOthers(draw);
    assert.equal(Boolean(available(draw, 1, 'tsumo')), last);
    if (last) {
      applyAction(draw, 1, {type:'tsumo'});
      assert.deepEqual(draw.result.winners[0].score.yaku, [{name:'海底摸月', han:1}]);
    }
  }
});

test('robbing an added kan supplies the only yaku after temporary furiten clears', () => {
  const g = openSituationalWait({53:20,54:26,55:26,56:26,57:20}, {north:[20,20]});
  discardDrawn(g, 2);
  assert(g.players[1].tempFuriten);
  applyAction(g, 3, available(g, 3, 'pon'));
  passOthers(g);
  applyAction(g, 3, available(g, 3, 'discard'));
  passOthers(g);
  for (const seat of [0,1,2]) {
    discardDrawn(g, seat);
    passOthers(g);
  }
  assert(!g.players[1].tempFuriten);
  applyAction(g, 3, available(g, 3, 'kakan'));
  applyAction(g, 1, {type:'ron'});
  passOthers(g);
  assert.deepEqual(g.result.winners[0].score.yaku, [{name:'抢杠', han:1}]);
});

test('the final live draw cannot complete a concealed or added kan', () => {
  for (const type of ['ankan', 'kakan']) {
    const south = [3,3,8,8,8,9,10,11,24,25,26,28,28];
    const fourth = type === 'ankan' ? 8 : 3;
    const g = fixture([[],south], 3, {56:fourth});
    discardDrawn(g, 0);
    applyAction(g, 1, available(g, 1, 'pon'));
    passOthers(g);
    const spare = g.players[1].hand.find(t => (t >> 2) === 28);
    applyAction(g, 1, {type:'discard', tile:spare});
    passOthers(g);
    for (const seat of [2,3]) {
      discardDrawn(g, seat);
      passOthers(g);
    }
    for (const left of [1,0]) {
      const round = structuredClone(g);
      // East is about to discard; South's next draw is the fourth copy.
      round.liveEnd = round.cursor + 1 + left;
      discardDrawn(round, 0);
      passOthers(round);
      const draw = round.players[1].drawnTile;
      assert.equal(draw, round.wall[56]);
      assert.equal(viewMatch(round, 1).remaining, left);
      const tiles = type === 'ankan' ? round.players[1].hand.filter(t => (t >> 2) === fourth) : [draw];
      assert.equal(tiles.length, type === 'ankan' ? 4 : 1);
      if (left) {
        applyAction(round, 1, {type, tiles});
        passOthers(round);
        assert.equal(round.players[1].drawnTile, round.wall[135]);
      } else {
        assert(!available(round, 1, type));
        assert.throws(() => applyAction(round, 1, {type, tiles}));
        assert.equal(round.declaredKans, 0);
      }
    }
  }
});

test('the last discard, including after a replacement draw, allows ron alone even when all three calls fit', () => {
  // 44435m 123p 789s 22z can use a discarded 4m for chi, pon, kan or ron.
  const waiting = [3,3,3,2,4,9,10,11,24,25,26,28,28];
  for (const replacement of [false,true]) {
    const g = replacement
      ? fixture([[8,8,8],waiting], 8, {135:3})
      : fixture([[],[],waiting], 8, {53:3});
    const from = replacement ? 0 : 1, receiver = from + 1;
    const penultimateCalls = [];
    for (const left of [1,0]) {
      const round = structuredClone(g);
      round.liveEnd = round.cursor + 1 + left;
      if (replacement) applyAction(round, 0, available(round, 0, 'ankan'));
      else discardDrawn(round, 0);
      passOthers(round);
      const tile = round.players[from].drawnTile;
      assert.equal(tile >> 2, 3);
      assert.equal(viewMatch(round, from).remaining, left);
      if (!left) {
        const furiten = structuredClone(round);
        furiten.players[receiver].tempFuriten = true;
        discardDrawn(furiten, from);
        assert.equal(furiten.result?.reason, 'draw');
      }
      discardDrawn(round, from);
      if (left) {
        for (const type of ['chi','pon','kan']) {
          const action = available(round, receiver, type);
          assert.ok(action, type);
          penultimateCalls.push(action);
        }
        continue;
      }
      assert.deepEqual(actions(round, receiver), [{type:'ron'}, {type:'pass'}]);
      for (const action of penultimateCalls) assert.throws(() => applyAction(round, receiver, action));
      const passed = structuredClone(round);
      passOthers(passed);
      assert.equal(passed.result.reason, 'draw');
      applyAction(round, receiver, {type:'ron'});
      passOthers(round);
      const [winner] = round.result.winners;
      assert.equal(winner.winTile, tile);
      assert.equal(winner.from, from);
      assert(winner.score.yaku.some(y => y.name === '河底捞鱼'));
    }
  }
});

test('first-lap riichi keeps ippatsu until an intervening pon; immediate pon swap is forbidden', () => {
  for (const interrupted of [false, true]) {
    const g = fixture([c, [33,33,33,30]], 33);
    applyAction(g, 0, {type:'riichi', tile:g.players[0].drawnTile});
    const pon = interrupted && available(g, 1, 'pon');
    if (interrupted) applyAction(g, 1, pon);
    passOthers(g);
    assert.equal(g.players[0].riichi, 2);
    assert.equal(g.riichiSticks, 1);
    assert.equal(g.players[0].points, 24000);
    assert.equal(g.players[0].ippatsu, !interrupted);
    if (interrupted) {
      assert.deepEqual(viewMatch(g, 3).publicLog.at(-1),
        {type:'pon',seat:1,from:0,tile:g.players[0].discards[0].tile,tiles:pon.tiles});
      const red = g.players[1].hand.find(t => Math.floor(t/4) === 33);
      assert.notEqual(red, undefined);
      assert.throws(() => applyAction(g, 1, {type:'discard', tile:red}));
    }
    const north = g.players[1].hand.find(t => Math.floor(t/4) === 30);
    applyAction(g, 1, {type:'discard',tile:north});
    assert(available(g, 0, 'ron'));
    applyAction(g, 0, {type:'ron'});
    passOthers(g);
    assert.deepEqual(g.result.winners[0].score.yaku.filter(y => y.name.includes('立直')), [{name:'两立直',han:2}]);
    assert.equal(g.result.winners[0].score.yaku.some(y => y.name === '一发'), !interrupted);
    assert.equal(g.riichiSticks, 0);
  }
});

test('a non-dealer can double riichi on their own first discard and scores it once', () => {
  const g = fixture([[],[],c], 1, {53:18,54:33,55:30});
  for (const seat of [0,1]) {
    applyAction(g,seat,{type:'discard',tile:g.players[seat].drawnTile});
    passOthers(g);
  }
  applyAction(g,2,{type:'riichi',tile:g.players[2].drawnTile});
  passOthers(g);
  assert.equal(g.players[2].riichi,2);
  assert.equal(g.players[2].points,24000);
  assert.equal(g.riichiSticks,1);
  applyAction(g,3,{type:'discard',tile:g.players[3].drawnTile});
  applyAction(g,2,{type:'ron'});
  passOthers(g);
  assert.deepEqual(g.result.winners[0].score.yaku.filter(y => y.name.includes('立直')), [{name:'两立直',han:2}]);
  assert.equal(g.riichiSticks,0);
});

test('a chi, pon, open kan, or concealed kan before the first discard makes a later declaration ordinary', () => {
  for (const call of ['chi','pon','kan','ankan']) {
    const closed = call === 'ankan';
    const g = closed ? fixture([[9,9,9],[],c], 9, {54:33})
      : fixture([[],call === 'chi' ? [11,13] : [12,12,12],c], 12, {53:33});
    if (closed) {
      applyAction(g,0,available(g,0,'ankan'));
      applyAction(g,0,{type:'discard',tile:g.players[0].drawnTile});
      passOthers(g);
    } else {
      applyAction(g,0,{type:'discard',tile:g.players[0].drawnTile});
      applyAction(g,1,available(g,1,call));
      passOthers(g);
    }
    applyAction(g,1,available(g,1,'discard'));
    passOthers(g);
    applyAction(g,2,{type:'riichi',tile:g.players[2].drawnTile});
    passOthers(g);
    assert.equal(g.players[2].riichi,1,call);
  }
});

test('without any calls a second-discard declaration is still ordinary riichi', () => {
  const g = fixture([c], 5, {53:1,54:10,55:20,56:33});
  for (const seat of seats) {
    applyAction(g,seat,{type:'discard',tile:g.players[seat].drawnTile});
    passOthers(g);
  }
  applyAction(g,0,{type:'riichi',tile:g.players[0].drawnTile});
  passOthers(g);
  assert.equal(g.players[0].riichi,1);
});

test('exhaustive draw splits exactly 3000 points; final table awards outstanding riichi sticks in initial dealer order', () => {
  const loose = [0,3,6,9,12,15,18,21,24,27,28,29,31];
  const loose2 = [1,4,7,10,13,16,19,22,25,28,29,30,32];
  const g = fixture([c,a,loose,loose2], 33);
  g.liveEnd = g.cursor;
  for (const viewer of seats) {
    const {players} = viewMatch(g,viewer);
    assert.deepEqual(seats.filter(i => players[i].hand), [viewer]);
  }
  applyAction(g, 0, {type:'discard',tile:g.players[0].drawnTile});
  passOthers(g);
  assert.deepEqual(g.result.tenpai, [0,1]);
  for (const viewer of seats) {
    const {players} = viewMatch(g, viewer);
    for (const i of seats.filter(i => i !== viewer)) {
      assert.deepEqual(players[i].hand, g.result.tenpai.includes(i) ? [...g.players[i].hand].sort((a,b) => a-b) : undefined);
    }
  }
  assert.deepEqual(viewMatch(g, 0).result.uraIndicators, []);
  assert.deepEqual(g.result.deltas, [1500,1500,-1500,-1500]);
  const last = fixture([loose,loose2,a,c], 33);
  last.liveEnd = last.cursor;
  last.handNumber = 4;
  last.riichiSticks = 1;
  last.firstDealer = 3;
  for (const p of last.players) p.points = 24000;
  applyAction(last, 0, {type:'discard',tile:last.players[0].drawnTile});
  passOthers(last);
  assert.equal(last.phase, 'finished');
  assert.deepEqual(last.result.tenpai, [2,3]);
  assert.deepEqual(last.players.map(p => p.points), [22500,22500,25500,26500]);
});

test('liability charges the player who provided the last dragon meld, including honba in full', () => {
  const g = fixture([[31,31,31,32,32,32,33,33,33,0,1,2,10]], 10);
  const p = g.players[0];
  for (const [i, k] of [31,32,33].entries()) {
    const tiles = p.hand.filter(t => Math.floor(t/4) === k);
    p.melds.push({type:'pon',open:true,tiles,from:i + 1,calledTile:tiles[0]});
    p.hand = p.hand.filter(t => !tiles.includes(t));
  }
  g.called = true;
  g.honba = 2;
  applyAction(g, 0, {type:'tsumo'});
  assert.equal(g.result.winners[0].liable, 3);
  assert.deepEqual(g.result.deltas, [48600,0,0,-48600]);
});

test('persisted human turn and claim states can resume every legal decision with identical results', () => {
  const g = createMatch({wall:shuffled(3658),bots:allHuman});
  let restored = JSON.parse(JSON.stringify(g));
  const seen = new Set();
  while (g.phase === 'claim' || g.phase === 'turn') {
    seen.add(g.phase);
    const seat = seats.find(i => actions(g,i).length);
    const next = actions(g,seat);
    assert.deepEqual(actions(restored,seat), next);
    const selected = next.find(a => a.type === 'ron' || a.type === 'tsumo') ?? next.find(a => a.type === 'pass') ?? next[0];
    applyAction(g,seat,selected);
    applyAction(restored,seat,selected);
    restored = JSON.parse(JSON.stringify(restored));
  }
  assert.deepEqual(g, restored);
  assert.deepEqual([...seen].sort(), ['claim','turn']);
});

test('a yaku-less low end of a two-sided wait causes furiten on the high end before the next draw', () => {
  const g = fixture([[],[21],[21,22,23,1,2,3,14,15,16,22,22,19,20]], 18);
  const p = g.players[2], tiles = p.hand.slice(0,3);
  p.melds.push({type:'chi', open:true, tiles, from:1, calledTile:tiles[0]});
  p.hand = p.hand.slice(3);
  g.called = true;
  applyAction(g, 0, {type:'discard',tile:g.players[0].drawnTile});
  assert(!available(g, 2, 'ron'));
  assert(p.tempFuriten);
  passOthers(g);
  const four = g.players[1].hand.find(t => Math.floor(t/4) === 21);
  const control = JSON.parse(JSON.stringify(g));
  control.players[2].tempFuriten = false;
  applyAction(control, 1, {type:'discard',tile:four});
  assert(available(control, 2, 'ron'));
  applyAction(g, 1, {type:'discard',tile:four});
  assert(!available(g, 2, 'ron'));
  passOthers(g);
  assert(!p.tempFuriten);
});

test('public history keeps draw order after reconnect without exposing tile identities, deals or replies', () => {
  const g = fixture([[9,9,9]], 9);
  assert.deepEqual(viewMatch(g, 1).publicLog, [{type:'draw',seat:0}]);
  const kan = available(g, 0, 'ankan');
  applyAction(g, 0, kan);
  const kanLog = [{type:'draw',seat:0}, {type:'ankan', seat:0, kind:9},
    {type:'kanComplete', seat:0, kanType:'ankan', kind:9, fromDraw:true}, {type:'rinshan', seat:0}];
  assert.deepEqual(viewMatch(g, 1).publicLog, kanLog);
  const tile = g.players[0].drawnTile;
  applyAction(g, 0, {type:'discard', tile});
  passOthers(g);
  const publicLog = [...kanLog, {type:'discard',seat:0,tile,tsumogiri:true}, {type:'draw',seat:1}];
  for (const seat of seats) {
    assert.deepEqual(viewMatch(JSON.parse(JSON.stringify(g)), seat).publicLog, publicLog);
  }
  g.log.push({type:'unknown-internal', hand:g.players[0].hand});
  assert.deepEqual(viewMatch(g, 2).publicLog, publicLog);
});

test('legacy logs distinguish an already-held quad from a quad completed by the replacement draw', () => {
  const g = fixture([[0,0,0,0,9,9,9]], 33, {135:9});
  for (const k of [0,9]) {
    applyAction(g, 0, actions(g,0).find(a => a.type === 'ankan' && a.tiles[0] >> 2 === k));
  }
  const restored = JSON.parse(JSON.stringify(g));
  // Original ankan entries had all four physical tiles but no single offered tile.
  for (const event of restored.log) if (event.type === 'ankan') delete event.tile;
  assert.deepEqual(viewMatch(restored,2).publicLog, [
    {type:'draw',seat:0},
    {type:'ankan',seat:0,kind:0}, {type:'kanComplete',seat:0,kanType:'ankan',kind:0,fromDraw:false},
    {type:'rinshan',seat:0},
    {type:'ankan',seat:0,kind:9}, {type:'kanComplete',seat:0,kanType:'ankan',kind:9,fromDraw:true},
    {type:'rinshan',seat:0}
  ]);
});

test('supplementing a pon with an already-held tile flies from the concealed rack', () => {
  const g = fixture([[],[33,33,33]], 33);
  applyAction(g,0,{type:'discard',tile:g.players[0].drawnTile});
  applyAction(g,1,available(g,1,'pon'));
  passOthers(g);
  applyAction(g,1,available(g,1,'discard'));
  passOthers(g);
  for (const seat of [2,3,0]) {
    applyAction(g,seat,{type:'discard',tile:g.players[seat].drawnTile});
    passOthers(g);
  }
  const kan = available(g,1,'kakan');
  applyAction(g,1,kan);
  passOthers(g);
  assert.deepEqual(viewMatch(g,3).publicLog.slice(-2),
    [{type:'kanComplete',seat:1,kanType:'kakan',tile:kan.tiles[0],fromDraw:false}, {type:'rinshan',seat:1}]);
});

test('open kan exposes the second indicator to every seat only after the claim succeeds', () => {
  const g = fixture([[],[27,27,27]], 27);
  const tile = g.players[0].drawnTile;
  applyAction(g, 0, {type:'discard',tile});
  const kan = available(g, 1, 'kan');
  assert(kan);
  for (const seat of seats) assert.deepEqual(viewMatch(g, seat).doraIndicators, [g.wall[130]]);
  applyAction(g, 1, kan);
  passOthers(g);
  assert.equal(g.players[1].melds[0].open, true);
  for (const seat of seats) {
    const view = viewMatch(g, seat);
    assert.deepEqual(view.doraIndicators, [g.wall[130],g.wall[128]]);
    assert.deepEqual(view.publicLog, [{type:'draw',seat:0}, {type:'discard',seat:0,tile,tsumogiri:true},
      {type:'kan',seat:1,from:0,tile,tiles:kan.tiles}, {type:'rinshan',seat:1}]);
    assert.equal(view.players[1].hasDrawnTile, true);
    assert.equal(view.result, null);
    assert(!('uraIndicators' in view));
  }
});

test('four open kans by one player use all replacement tiles and forbid every kind of fifth kan', () => {
  // South has four triplets; East holds the fourth copy of each. West keeps
  // fourth copies for a concealed and an added kan, plus three red dragons.
  const offered = [0,9,18,27];
  const south = [...offered.flatMap(k => [k,k,k]),28];
  const west = [31,31,31,32,32,32,32,33,33,33,12,14,16];
  const g = fixture([offered,south,west],31,{132:33,67:28},{abortiveDraws:true});
  const cut = (seat, k) => applyAction(g,seat,{
    type:'discard',tile:g.players[seat].hand.find(t => (t >> 2) === k)
  });
  const passDraw = seat => { discardDrawn(g,seat); passOthers(g); };
  discardDrawn(g,0);
  applyAction(g,2,available(g,2,'pon'));
  passOthers(g);
  cut(2,12);
  passOthers(g);
  passDraw(3);

  for (const [i, k] of offered.entries()) {
    cut(0,k);
    const open = available(g,1,'kan');
    assert.ok(open);
    applyAction(g,1,open);
    passOthers(g);
    assert.equal(g.kans,i + 1);
    assert.equal(g.players[1].drawnTile,g.wall[135-i]);
    if (i === 3) break;
    passDraw(1);
    assert.ok(available(g,2,'ankan'));
    assert.ok(available(g,2,'kakan'));
    passDraw(2);
    passDraw(3);
  }
  assert.equal(g.players[1].melds.filter(m => m.type === 'kan' && m.open).length,4);
  assert.equal(g.players[1].hand.length,2); // A singleton plus the fourth replacement draw.
  const reject = (type, tiles) => {
    assert.ok(!available(g,2,type));
    const before = structuredClone(g);
    assert.throws(() => applyAction(g,2,{type,tiles}), /当前不能执行/);
    assert.deepEqual(g,before);
  };
  discardDrawn(g,1); // Fourth replacement is red dragon. West can still pon it.
  assert.ok(available(g,2,'pon'));
  reject('kan',g.players[2].hand.filter(t => (t >> 2) === 33));
  passOthers(g);
  reject('ankan',g.players[2].hand.filter(t => (t >> 2) === 32));
  reject('kakan',g.players[2].hand.filter(t => (t >> 2) === 31));
  assert.equal(viewMatch(g,2).doraIndicators.length,5);
  assert.equal(g.log.filter(e => e.type === 'rinshan').length,4);
  for (const seat of [2,3,0]) passDraw(seat);
  applyAction(g,1,{type:'tsumo'}); // A single player's four kans can win even with abortive draws on.
  nextHand(g,{wall:fixture([[0,0,0]],0).wall});
  assert.equal(g.kans,0);
  assert.equal(g.declaredKans,0);
  assert.equal(viewMatch(g,g.dealer).doraIndicators.length,1);
  applyAction(g,g.dealer,available(g,g.dealer,'ankan'));
  assert.equal(g.kans,1);
});

test('the four-kan cap counts all seats regardless of the optional abortive draw', () => {
  for (const abortiveDraws of [false,true]) {
    const g = fixture([[0,0,0],[9,9,9],[18,18,18],[27,27,27,31,31,31,31]],0,
      {53:9,54:18,55:27},{abortiveDraws});
    for (const seat of seats) {
      const kan = actions(g,seat).find(a => a.type === 'ankan' && (a.tiles[0] >> 2) === 9 * seat);
      assert.ok(kan);
      applyAction(g,seat,kan);
      assert.equal(g.kans,seat+1);
      if (seat === 3) {
        assert.ok(!available(g,3,'ankan')); // North still holds all four white dragons.
        assert.throws(() => applyAction(g,3,{type:'ankan',tiles:g.players[3].hand.filter(t => (t >> 2) === 31)}));
      }
      discardDrawn(g,seat);
      passOthers(g);
    }
    if (abortiveDraws) assert.equal(g.result.abort,'fourKans');
    else {
      assert.equal(g.phase,'turn');
      assert.equal(g.turn,0);
    }
  }
});

test('another player’s kan adds ura for each riichi winner, and a second riichi adds no indicator', () => {
  for (const secondWinnerDeclares of [false, true]) {
    // West kan by East. South and West both win on a pair of red dragons.
    // The base ura (8p) misses both hands; only the kan ura (green dragon) hits.
    const g = fixture([[29,29,29],a,b],29,{53:6,54:7,55:33,129:32,131:16,135:7},{headBump:false});
    applyAction(g,0,available(g,0,'ankan'));
    discardDrawn(g,0);
    passOthers(g);
    applyAction(g,1,{type:'riichi',tile:g.players[1].drawnTile});
    passOthers(g);
    applyAction(g,2,{type:secondWinnerDeclares ? 'riichi' : 'discard',tile:g.players[2].drawnTile});
    passOthers(g);
    discardDrawn(g,3);
    applyAction(g,1,{type:'ron'});
    applyAction(g,2,{type:'ron'});

    const view = viewMatch(g,3);
    assert.deepEqual(view.doraIndicators,[g.wall[130],g.wall[128]]);
    assert.deepEqual(view.result.uraIndicators,[g.wall[131],g.wall[129]]);
    assert.deepEqual(view.result.winners.map(w => w.seat),[1,2]);
    const uraHan = view.result.winners.map(w => w.score.yaku.find(y => y.name === '里宝牌')?.han ?? 0);
    assert.deepEqual(uraHan,[2,secondWinnerDeclares ? 2 : 0]);
  }
});

test('four completed kans reveal exactly five dora; hidden indicators cannot change any client view', () => {
  const g = fixture([[0,0,0,9,9,9,18,18,18,27,27,27,31]], 0, {135:9,134:18,133:27,132:31});
  // Start at a riichi player's turn with four isolated triplets and a single white dragon.
  g.players[0].riichi = 1;
  const front = [130,128,126,124,122], back = [131,129,127,125,123];
  for (let completed = 0; completed <= 4; completed++) {
    const alternate = JSON.parse(JSON.stringify(g));
    const hiddenSlots = [...front.slice(completed + 1), ...back];
    // Rotate every hidden indicator, leaving the wall and every active hand physically valid.
    hiddenSlots.forEach((slot, index) => {
      alternate.wall[slot] = g.wall[hiddenSlots[(index + 1) % hiddenSlots.length]];
    });
    for (const seat of seats) {
      const original = viewMatch(g, seat);
      assert.deepEqual(original.doraIndicators, front.slice(0, completed + 1).map(i => g.wall[i]));
      assert.deepEqual(original, viewMatch(alternate, seat));
    }
    if (completed < 4) {
      const kan = available(g, 0, 'ankan');
      assert(kan);
      applyAction(g, 0, kan);
    }
  }
  applyAction(g, 0, {type:'tsumo'});
  for (const seat of seats) {
    const view = viewMatch(g, seat);
    assert.deepEqual(view.doraIndicators, front.map(i => g.wall[i]));
    assert.deepEqual(view.result.uraIndicators, back.map(i => g.wall[i]));
  }
});

test('multiple ron waits for every eligible seat and pays honba and deposits to the nearest winner once', () => {
  const g = fixture([c,a,b],33,{}, {headBump:false});
  const tile = g.players[0].drawnTile;
  g.honba = 3;
  g.riichiSticks = 2;
  applyAction(g,0,{type:'discard',tile});
  applyAction(g,1,{type:'ron'});
  assert.equal(g.phase,'claim');
  applyAction(g,2,{type:'ron'});
  assert.deepEqual(g.result.winners.map(w => w.seat),[1,2]);
  const [first,second] = g.result.winners.map(w => w.score.ron);
  assert.deepEqual(g.result.deltas,[-first-second-900,first+900+2000,second,0]);
  assert.equal(g.riichiSticks,0);
});

test('room indicator switches independently select base and kan slots, with optional completion timing', () => {
  for (const kanTiming of ['declaration','completion']) {
    const rules = {dora:false,uraDora:true,kanDora:true,kanUraDora:false,kanTiming};
    const g = fixture([[33,33,33], [0,1,2,9,10,11,18,19,20,31,32,25,25]], 33,{},rules);
    const p = g.players[0], tile = p.drawnTile;
    const pon = p.hand.filter(t => Math.floor(t/4) === 33 && t !== tile);
    p.melds.push({type:'pon',open:true,tiles:pon,from:2,calledTile:pon[0]});
    p.hand = p.hand.filter(t => !pon.includes(t));
    g.players[1].riichi = 1;
    g.called = true;
    assert.deepEqual(viewMatch(g,0).doraIndicators,[]);
    applyAction(g,0,{type:'kakan',tiles:[tile]});
    const expected = kanTiming === 'declaration' ? [g.wall[128]] : [];
    assert.deepEqual(viewMatch(g,0).doraIndicators,expected);
    const pass = JSON.parse(JSON.stringify(g));
    passOthers(pass);
    assert.deepEqual(viewMatch(pass,0).doraIndicators,[g.wall[128]]);
    applyAction(g,1,{type:'ron'});
    assert.deepEqual(viewMatch(g,0).doraIndicators,expected);
    assert.deepEqual(g.result.uraIndicators,[g.wall[131]]);
    nextHand(g,{wall:shuffled(290)});
    assert.equal(g.rules.kanTiming,kanTiming);
    assert.deepEqual(viewMatch(g,0).doraIndicators,[]);
  }
  const g = fixture([[9,9,9]],9,{},{kanDora:false,uraDora:false,kanUraDora:true});
  applyAction(g,0,available(g,0,'ankan'));
  assert.deepEqual(viewMatch(g,0).doraIndicators,[g.wall[130]]);
});

test('nine terminals, four first winds, four riichi and multi-player four kans are optional abortive draws', () => {
  const orphans = [0,8,9,17,18,26,27,28,29,30,31,32,33];
  const nine = fixture([orphans],6,{}, {abortiveDraws:true});
  assert(available(nine,0,'abortNine'));
  applyAction(nine,0,{type:'abortNine'});
  assert.equal(nine.result.abort,'nineTerminals');
  assert(nine.result.repeat);
  assert.deepEqual(nine.result.deltas,[0,0,0,0]);
  assert(!available(fixture([orphans],6),0,'abortNine'));

  const four = fixture([[27],[27],[27],[27]],5,{}, {abortiveDraws:true});
  for (const seat of seats) {
    const tile = four.players[seat].hand.find(t => Math.floor(t/4) === 27);
    applyAction(four,seat,{type:'discard',tile});
    passOthers(four);
  }
  assert.equal(four.result.abort,'fourWinds');
  assert.equal(four.result.winners.length,0);

  const riichi = fixture([c],14,{}, {abortiveDraws:true});
  for (const seat of [1,2,3]) riichi.players[seat].riichi = 1;
  applyAction(riichi,0,{type:'riichi',tile:riichi.players[0].drawnTile});
  passOthers(riichi);
  assert.equal(riichi.result.abort,'fourRiichi');
  assert.equal(riichi.riichiSticks,1);

  const fourKan = fixture([[9,9,9]],9,{}, {abortiveDraws:true});
  // Three kans were made by another player before the current turn.
  const oldQuads = [22,27,31].map(k => ({type:'kan',open:false,tiles:[0,1,2,3].map(c => 4*k+c)}));
  fourKan.players[2].melds.push(...oldQuads);
  fourKan.kans = fourKan.declaredKans = 3;
  fourKan.liveEnd -= 3;
  applyAction(fourKan,0,available(fourKan,0,'ankan'));
  assert.equal(fourKan.phase,'turn');
  applyAction(fourKan,0,{type:'discard',tile:fourKan.players[0].drawnTile});
  passOthers(fourKan);
  assert.equal(fourKan.result.abort,'fourKans');
  assert.deepEqual(viewMatch(fourKan,3).publicLog.map(e => e.type), ['draw','ankan','kanComplete','rinshan','discard','abort']);
});

test('two honor chis can complete open thirteen orphans on a live draw and pay fixed haneman', () => {
  // South keeps 19m 19p 19s and East, calls 123z and 567z, then draws North.
  const south = [0,8,9,17,18,26,27, 27,28,31,32, 1,2];
  const g = fixture([[],south],29,{55:33,59:30});
  for (const spare of [1,2]) {
    discardDrawn(g,0);
    applyAction(g,1,available(g,1,'chi'));
    passOthers(g);
    const discard = actions(g,1).find(a => a.type === 'discard' && (a.tile >> 2) === spare);
    applyAction(g,1,discard);
    passOthers(g);
    for (const seat of [2,3]) {
      discardDrawn(g,seat);
      passOthers(g);
    }
  }
  discardDrawn(g,0);
  passOthers(g);
  const before = viewMatch(g,1);
  assert.deepEqual(before.players[1].melds.map(m => [m.type,m.from,m.tiles.map(t => t >> 2)]),
    [['chi',0,[27,28,29]],['chi',0,[31,32,33]]]);
  const tsumo = before.actions.find(a => a.type === 'tsumo');
  assert.ok(tsumo);
  applyAction(g,1,tsumo);
  const {winners:[winner], deltas} = viewMatch(g,1).result;
  assert.equal(winner.winTile,g.wall[59]);
  assert.equal(winner.score.limit,'跳满');
  assert.deepEqual(winner.score.yaku,[{name:'国士无双（副露）',han:6}]);
  assert.deepEqual(deltas,[-6000,12000,-3000,-3000]);
});

test('only closed orphans can rob a concealed kan when enabled, and winning prevents the replacement draw', () => {
  const orphansMissingEast = [0,8,9,17,18,26,28,29,30,31,32,33,33];
  for (const enabled of [true,false]) {
    const g = fixture([[27,27,27],orphansMissingEast,[0,1,2,9,10,11,18,19,20,28,29,25,25]],27,{}, {robAnkan:enabled});
    applyAction(g,0,available(g,0,'ankan'));
    if (enabled) {
      assert.equal(viewMatch(g,1).addedKan.type,'ankan');
      assert.deepEqual(viewMatch(g,2).publicLog, [{type:'draw',seat:0}, {type:'ankan',seat:0,kind:27}]);
      assert(!available(g,2,'ron'));
      assert(available(g,1,'ron'));
      const passed = JSON.parse(JSON.stringify(g));
      passOthers(passed);
      assert.equal(passed.kans,1);
      applyAction(g,1,{type:'ron'});
      assert(g.result.winners[0].score.yaku.some(y => y.name.startsWith('国士无双')));
      assert.equal(g.kans,0);
      assert.equal(g.players[0].melds.length,0);
      assert.deepEqual(viewMatch(g,2).publicLog.map(e => e.type), ['draw','ankan','ron']);
      assert.equal(g.result.chankan, true);
      const old = structuredClone(g);
      delete old.result.chankan;
      delete old.result.winners[0].score.winningGroup;
      assert.deepEqual(viewMatch(old,2).result, g.result);
    } else {
      assert.equal(g.phase,'turn');
      assert.equal(g.kans,1);
    }
  }
});

test('nagashi changes exhaustive payments, keeps deposits, and pays multiple qualifying rivers independently', () => {
  const g = fixture([c],27,{}, {nagashiMangan:true});
  g.liveEnd = g.cursor;
  g.riichiSticks = 1;
  g.players[1].discards.push({tile:36,called:false});
  g.players[2].discards.push({tile:4,called:false});
  g.players[3].discards.push({tile:104,called:true});
  applyAction(g,0,{type:'discard',tile:g.players[0].drawnTile});
  passOthers(g);
  assert.equal(g.result.reason,'nagashi');
  assert.deepEqual(g.result.winners.map(w => w.seat),[0,1]);
  const {players} = viewMatch(g, 3);
  for (const i of [0,1,2]) assert.equal(Array.isArray(players[i].hand), g.result.tenpai.includes(i));
  assert.deepEqual(g.result.deltas,[8000,4000,-6000,-6000]);
  assert.equal(g.riichiSticks,1);
  assert.deepEqual(viewMatch(g,3).publicLog.at(-1),{type:'drawGame',nagashi:[0,1],title:'流局满贯'});
});

test('strict riichi and dealer repeat options govern legal actions and following hand, including legacy saves', () => {
  const rules = {lowPointRiichi:false,lastTurnRiichi:false,ippatsu:false,dealerTenpaiRepeat:false,dealerWinRepeat:false};
  const locked = fixture([c],14,{},rules);
  locked.players[0].points = 900;
  assert(!available(locked,0,'riichi'));
  const late = fixture([c],14,{},rules);
  late.liveEnd = late.cursor+3;
  assert(!available(late,0,'riichi'));
  const g = fixture([c],14,{},rules);
  applyAction(g,0,{type:'riichi',tile:g.players[0].drawnTile});
  passOthers(g);
  assert.equal(g.players[0].ippatsu,false);
  const last = fixture([c],14,{},rules);
  last.liveEnd = last.cursor;
  applyAction(last,0,{type:'discard',tile:last.players[0].drawnTile});
  passOthers(last);
  assert(last.result.tenpai.includes(0));
  assert(!last.result.repeat);
  const dealerWin = fixture([c],30,{},rules);
  applyAction(dealerWin,0,{type:'tsumo'});
  assert(!dealerWin.result.repeat);
  nextHand(dealerWin,{wall:shuffled(23)});
  assert.equal(dealerWin.dealer,1);
  assert.equal(dealerWin.rules.dealerWinRepeat,false);
  const legacy = fixture([c],30);
  delete legacy.rules;
  applyAction(legacy,0,{type:'tsumo'});
  assert(legacy.result.repeat);
});

test('double big four winds liability follows the room multiplier and charges the last provider', () => {
  for (const doubleYakuman of [true,false]) {
    const g = fixture([[27,27,27,28,28,28,29,29,29,30,30,30,13]],13,{}, {doubleYakuman,stackYakuman:false});
    const p = g.players[0];
    for (const [i,k] of [27,28,29,30].entries()) {
      const tiles = p.hand.filter(t => Math.floor(t/4) === k);
      p.melds.push({type:'pon',open:true,tiles,from:[1,2,3,2][i],calledTile:tiles[0]});
      p.hand = p.hand.filter(t => !tiles.includes(t));
    }
    g.called = true;
    applyAction(g,0,{type:'tsumo'});
    const amount = doubleYakuman ? 96000 : 48000;
    assert.equal(g.result.winners[0].liable,2);
    assert.deepEqual(g.result.deltas,[amount,0,-amount,0]);
  }
});
