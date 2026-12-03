import assert from 'node:assert/strict';
import test from 'node:test';
import {renderDoraPanel, setTileRules, tileName, tileHTML} from '../public/art.mjs';

test('the dora tray turns only newly revealed indicators and resets on the next hand', () => {
  const panel = {dataset: {}, innerHTML: ''};
  const indicators = [0, 16, 52, 88, 132];
  for (let count = 1; count <= 5; count++) {
    renderDoraPanel(panel, indicators.slice(0, count), 'first-hand');
    assert.equal((panel.innerHTML.match(/aria-label="第 \d 张杠宝指示牌未翻开"/g) ?? []).length, 5 - count);
    assert.equal((panel.innerHTML.match(/class="tile indicator-face/g) ?? []).length, count);
    assert.equal((panel.innerHTML.match(/indicator-face turning/g) ?? []).length, count === 1 ? 0 : 1);
    for (const [back] of panel.innerHTML.matchAll(/<span class="indicator-back"[^>]+>/g)) {
      assert.doesNotMatch(back, /title=|style=|data-tile=/);
    }
  }
  renderDoraPanel(panel, [112], 'next-hand');
  assert.equal((panel.innerHTML.match(/class="indicator-back"/g) ?? []).length, 4);
  assert.doesNotMatch(panel.innerHTML, /turning/);
  assert.match(panel.innerHTML, /aria-label="南"/);
});

test('the tray shows only available slots and can start with four unrevealed kan indicators', () => {
  const panel = {dataset:{}, innerHTML:''};
  renderDoraPanel(panel, [], 'kan-only', {dora:false});
  assert.equal(panel.innerHTML.replace(/<[^>]*>/g, ''), '');
  assert.equal((panel.innerHTML.match(/class="indicator-back"/g) ?? []).length, 4);
  assert.match(panel.innerHTML, /第 1 张杠宝/);
  assert.match(panel.innerHTML, /第 4 张杠宝/);
  renderDoraPanel(panel, [24], 'kan-only', {dora:false});
  assert.match(panel.innerHTML, /indicator-face turning/);
  renderDoraPanel(panel, [16], 'base-only', {kanDora:false});
  assert.doesNotMatch(panel.innerHTML, /indicator-back/);
  renderDoraPanel(panel, [], 'off', {dora:false, kanDora:false});
  assert.equal(panel.innerHTML, '');
  assert.equal(panel.hidden, true);
});

test('the three physical red fives share ordinary five artwork and names when disabled', () => {
  try {
    setTileRules({redFives:false});
    for (const tile of [16, 52, 88]) {
      assert.equal(tileName(tile), tileName(tile + 1));
      assert.equal(tileHTML(tile), tileHTML(tile + 1));
    }
    setTileRules();
    assert.match(tileHTML(52), /赤五筒/);
  } finally {
    setTileRules();
  }
});
