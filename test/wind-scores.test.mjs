import test from 'node:test';
import assert from 'node:assert/strict';
import {bindWindScoreHover, seatPointGap} from '../public/wind-scores.mjs';

test('a rival ahead of the viewer has a positive gap, including below zero', () => {
  const scores = [14000, 43000, 43000, -2000];
  assert.deepEqual(scores.map(points => seatPointGap(scores[2], points)), ['-29,000', '0', '0', '-45,000']);
  assert.deepEqual(scores.map(points => seatPointGap(scores[3], points)), ['+16,000', '+45,000', '+45,000', '0']);
});

test('mouse entry shows gaps immediately and only a full second outside restores scores', t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const panel = new EventTarget(), attrs = new Set();
  panel.setAttribute = name => attrs.add(name);
  panel.removeAttribute = name => attrs.delete(name);
  const reset = bindWindScoreHover(panel);
  const shown = () => attrs.has('data-show-gaps');
  const fire = (name, pointerType = 'mouse') =>
    panel.dispatchEvent(Object.assign(new Event(name), {pointerType}));

  fire('pointerenter', 'touch');
  assert.equal(shown(), false);
  fire('pointerenter');
  assert.equal(shown(), true);
  fire('pointerleave');
  t.mock.timers.tick(999);
  assert.equal(shown(), true);
  fire('pointerenter');
  t.mock.timers.tick(1001);
  assert.equal(shown(), true);
  fire('pointerleave');
  t.mock.timers.tick(1000);
  assert.equal(shown(), false);

  fire('pointerenter');
  fire('pointerleave');
  reset();
  assert.equal(shown(), false);
  fire('pointerenter');
  t.mock.timers.tick(1000);
  assert.equal(shown(), true);
});
