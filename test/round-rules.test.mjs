import test from 'node:test';
import assert from 'node:assert/strict';
import {planHandEnd} from '../game/round-rules.mjs';

function game(rules, options = {}, points = [25000,25000,25000,25000]) {
  return {mode:'east', handNumber:4, roundWind:0, firstDealer:2, dealer:2, rules,
    players:points.map(points => ({points})), ...options};
}
const end = (g, reason = 'ron', repeat = false) => planHandEnd(g, {reason, repeat});

test('default last dealer repeats; a dealer change ends an east or south match', () => {
  for (const [mode, roundWind] of [['east', 0], ['south', 1]]) {
    const state = game({}, {mode, roundWind});
    assert.deepEqual(end(state, 'draw', true), {matchOver:false, repeat:true});
    assert.equal(end(state).matchOver, true);
  }
});

test('extension reaches the next wind only below 30,000 and lasts at most one extra wind', () => {
  for (const [mode, roundWind] of [['east', 0], ['south', 1]]) {
    const state = game({roundExtension:true}, {mode, roundWind});
    assert.equal(end(state).matchOver, false);
    state.players[1].points = 30000;
    assert.equal(end(state).matchOver, true);
    state.roundWind++;
    state.handNumber = 1;
    assert.deepEqual(end(state, 'tsumo', true), {matchOver:true, repeat:false});
    state.players[1].points = 29900;
    assert.equal(end(state).matchOver, false);
    state.handNumber = 4;
    assert.equal(end(state).matchOver, true);
  }
});

test('first-place dealer win/tenpai endings are independent, observe ties, target and aborts', () => {
  const state = game({agariYame:true});
  assert.equal(end(state,'ron',true).matchOver,true);
  assert.equal(end(state,'draw',true).matchOver,false);
  state.rules = {tenpaiYame:true};
  assert.equal(end(state,'ron',true).matchOver,false);
  assert.equal(end(state,'draw',true).matchOver,true);
  assert.equal(end(state,'abort',true).matchOver,false);
  state.firstDealer = 0;
  assert.equal(end(state,'draw',true).matchOver,false);
  state.players[2].points = 29000;
  state.rules.roundExtension = true;
  assert.equal(end(state,'draw',true).matchOver,false);
  state.players[2].points = 30000;
  assert.equal(end(state,'draw',true).matchOver,true);
});

test('bankruptcy is checked after settlement and requires a strictly negative balance', () => {
  const state = game({tobi:true}, {handNumber:1}, [40000,40000,20000,0]);
  assert.equal(end(state).matchOver,false);
  state.players[3].points = -100;
  assert.equal(end(state,'draw',true).matchOver,true);
  state.rules.tobi = false;
  assert.equal(end(state).matchOver,false);
});
