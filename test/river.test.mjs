import assert from 'node:assert/strict';
import test from 'node:test';
import { riverLayout } from '../public/art.mjs';

test('the first two river rows hold six tiles and every further discard continues the third row', () => {
  for (const count of [0, 1, 6, 7, 12, 13, 18, 19, 20, 21, 27, 32]) {
    const discards = Array.from({ length: count }, (_, tile) => ({ tile }));
    const { html, thirdRowWidth } = riverLayout(discards, count - 1);
    const rows = html.split('<span class="river-row">').slice(1).map(row =>
      [...row.matchAll(/data-motion-tile="(\d+)"/g)].map(match => Number(match[1])));
    assert.deepEqual(rows.map(row => row.length),
      [Math.min(count, 6), Math.max(0, Math.min(count - 6, 6)), Math.max(count - 12, 0)].filter(Boolean));
    assert.deepEqual(rows.flat(), discards.map(d => d.tile));
    assert.equal(thirdRowWidth, Math.max(count - 12, 0));
    const [fixed, extension] = html.split('<span class="river-extension">');
    const ids = markup => [...markup.matchAll(/data-motion-tile="(\d+)"/g)].map(m => Number(m[1]));
    assert.deepEqual(ids(fixed), discards.slice(0, 18).map(d => d.tile));
    assert.deepEqual(ids(extension ?? ''), discards.slice(18).map(d => d.tile));
    assert.equal(extension !== undefined, count > 18);
  }
});

test('the third row reserves the full sideways width of its riichi tile and keeps its river markers', () => {
  const discards = Array.from({ length: 21 }, (_, tile) => ({ tile, riichi: tile === 20, called: tile === 20 }));
  const { html, thirdRowWidth } = riverLayout(discards, 20);
  assert.match(html, /class="tile river-tile riichi called last"[^>]*data-motion-tile="20"/);
  assert.ok(Math.abs(thirdRowWidth - (9 + 1 / 3)) < 1e-10);
  discards[20].riichi = false;
  discards[5].riichi = true;
  assert.equal(riverLayout(discards, null).thirdRowWidth, 9);
});
