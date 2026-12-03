import assert from 'node:assert/strict';
import test from 'node:test';
import {createDecisionClock} from '../public/decision-clock.mjs';

function fixture(t) {
  const labels = {'[data-free]':{}, '[data-reserve]':{}};
  const node = {dataset:{}, querySelector:key => labels[key], toggleAttribute() {}, setAttribute() {}};
  const calls = {ready:[], warnings:0, expired:0};
  t.mock.timers.enable({apis:['Date','setTimeout'], now:10000});
  t.mock.method(performance, 'now', () => Date.now());
  const clock = createDecisionClock(node, {
    ready:async (hand, id) => { calls.ready.push([hand, id]); },
    warning:() => { calls.warnings++; }, expired:() => { calls.expired++; }
  });
  globalThis.document = {hidden:false};
  t.after(() => { clock.clear(); delete globalThis.document; });
  return {clock, node, calls, digits:() => Object.values(labels).map(label => label.textContent)};
}

test('table playback gates the decision clock and a stale animation cannot acknowledge a replaced prompt', async t => {
  const {clock, node, calls} = fixture(t);
  const view = {id:'discard', serverNow:10000, freeUntil:18000, deadline:48000, reserveMs:30000, ready:false};
  const oldPlayback = Promise.withResolvers();
  const newPlayback = Promise.withResolvers();
  clock.sync('east1', view, oldPlayback.promise);
  clock.sync('east1', {...view, id:'claim'}, newPlayback.promise);
  clock.sync('east1', {...view, id:'claim'});
  oldPlayback.resolve();
  await oldPlayback.promise;
  assert.equal(node.hidden, true);
  assert.deepEqual(calls.ready, []);
  newPlayback.resolve();
  await newPlayback.promise;
  assert.equal(node.hidden, false);
  assert.deepEqual(calls.ready, [['east1','claim']]);
});

test('polling preserves fractional reserve and the last three seconds sound and expire only once', t => {
  const {clock, calls, digits} = fixture(t);
  const view = {id:'discard', serverNow:10000, freeUntil:18000, deadline:21450, reserveMs:3450, ready:true};
  clock.sync('east2', view);
  assert.deepEqual(digits(), ['8','4']);
  t.mock.timers.tick(8000);
  clock.sync('east2', {...view, serverNow:18000});
  assert.deepEqual(digits(), ['0','4']);
  for (const ms of [450, 1000, 1000]) t.mock.timers.tick(ms);
  assert.deepEqual(digits(), ['0','1']);
  assert.equal(calls.warnings, 3);
  t.mock.timers.tick(1000);
  clock.sync('east2', {...view, serverNow:21450});
  assert.deepEqual(digits(), ['0','0']);
  assert.equal(calls.expired, 1);
});
