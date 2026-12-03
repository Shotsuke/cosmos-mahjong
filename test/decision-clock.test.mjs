import assert from 'node:assert/strict';
import test from 'node:test';
import {createMatch} from '../game/match.mjs';
import {drawPauseMs, maxFlightMs, motionBudgetMs, riverPauseMs} from '../public/table-timing.mjs';
import {acknowledgeDecision, canAdvanceOnPoll, decisionClockView, markTableSeen, syncDecisionClock} from '../server/decision-clock.mjs';

function roomWith(bots, dealer = 0) {
  const wall = Array.from({length:136}, (_, i) => i);
  const room = {match:createMatch({wall, bots, dealer, commitment:'budget-test'})};
  syncDecisionClock(room, 1000);
  return room;
}

test('both live claimants retain their own eight seconds and bank after several computer turns in one update', () => {
  const room = roomWith([false,true,true,false]);
  const g = room.match;
  g.log.push({type:'discard',seat:0}, {type:'draw',seat:1}, {type:'discard',seat:1},
    {type:'draw',seat:2}, {type:'riichi',seat:2});
  g.phase = 'claim';
  const offer = [{type:'ron'}, {type:'pass'}];
  g.pending = {from:2, replies:[null,null,null,null], options:[offer,[],[],offer]};
  syncDecisionClock(room, 2000);
  const finished = 2000 + motionBudgetMs('discard',false) + 2 * motionBudgetMs('draw',true) +
    motionBudgetMs('discard',true) + motionBudgetMs('riichi',true);
  assert.equal(room.clock.visibleAt[0], finished);
  const early = decisionClockView(room, 0, 2000), other = decisionClockView(room, 3, 2000);
  assert.equal(early.freeUntil, other.freeUntil);
  assert.ok(other.freeUntil >= finished + 8000);
  acknowledgeDecision(room, 0, 2100); // reduced-motion client
  assert.equal(decisionClockView(room, 0, 2100).deadline, 2100 + 38000);
  assert.deepEqual(decisionClockView(room, 3, 2000), other);
  g.log.push({type:'reply',seat:0,action:{type:'pass'}});
  g.pending.replies[0] = {type:'pass'};
  syncDecisionClock(room, 2200);
  assert.equal(decisionClockView(room, 3, 2200).id, other.id);
  assert.equal(room.clock.visibleAt[3], finished);
  assert.equal(room.clock.visibleAt[0], 2200);
  acknowledgeDecision(room, 3, finished);
  assert.equal(decisionClockView(room, 3, finished).deadline, finished + 38000);
});

test('kan completion, simultaneous ron and consecutive automatic batches reserve their actual animation groups', () => {
  const room = roomWith([false,true,true,false], 1);
  const g = room.match;
  g.log.push({type:'kakan',seat:1});
  syncDecisionClock(room, 2000);
  let finish = 2000 + motionBudgetMs('kakan',true);
  assert.equal(room.clock.visibleAt[0], finish);
  g.log.push({type:'reply',seat:0,action:{type:'pass'}}, {type:'rinshan',seat:1}, {type:'discard',seat:1},
    {type:'kan',seat:2}, {type:'rinshan',seat:2}, {type:'ankan',seat:2}, {type:'rinshan',seat:2});
  syncDecisionClock(room, 2010);
  finish += 2 * motionBudgetMs('kanComplete',true) + 3 * motionBudgetMs('rinshan',true) +
    motionBudgetMs('discard',true) + motionBudgetMs('kan',true) + motionBudgetMs('ankan',true);
  assert.equal(room.clock.visibleAt[0], finish);
  assert.equal(room.clock.autoAt, finish);
  assert.equal(canAdvanceOnPoll(room, finish - 1), false);
  assert.equal(canAdvanceOnPoll(room, finish), true);
  g.log.push({type:'kakan',seat:2}, {type:'reply',seat:0,action:{type:'ron'}},
    {type:'ron',seat:3}, {type:'ron',seat:0});
  g.phase = 'result';
  syncDecisionClock(room, 2020);
  assert.equal(room.clock.visibleAt[0], finish + motionBudgetMs('kakan',true) + motionBudgetMs('ron',false));
  assert.equal(room.clock.wakeAt, null);
});

test('the next human receives the full eight seconds after the discard lands and the river pause finishes', () => {
  for (const type of ['discard', 'riichi']) {
    const room = roomWith([false,false,false,false]);
    room.match.log.push({type,seat:0}, {type:'draw',seat:1});
    room.match.turn = 1;
    syncDecisionClock(room, 2000);
    const end = 2000 + maxFlightMs + riverPauseMs + drawPauseMs;
    assert.equal(room.clock.visibleAt[1], end);
    assert.ok(decisionClockView(room, 1, end).freeUntil >= end + 8000);
    acknowledgeDecision(room, 1, end);
    assert.equal(decisionClockView(room, 1, end).freeUntil, end + 8000);
  }
});

test('a saved single estimate migrates independently for each viewer, including an action received before ready', () => {
  const room = roomWith([false,true,true,false]);
  room.clock.visibleAt = 5000;
  markTableSeen(room, 0, 3000);
  assert.deepEqual(room.clock.visibleAt, [3000,5000,5000,5000]);
  room.match.log.push({type:'discard', seat:0});
  syncDecisionClock(room, 3100);
  const flight = motionBudgetMs('discard', false);
  assert.deepEqual(room.clock.visibleAt, [3100 + flight,3100,3100,5000 + flight]);
});
