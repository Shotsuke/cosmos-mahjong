import assert from 'node:assert/strict';
import test from 'node:test';
import { meldTilesHTML, setTileRules, tileHTML, winnerHandHTML } from '../public/art.mjs';

test('the exact winning copy is displayed once, with its method, in each winner’s hand', () => {
  const hand = [0, 4, 8, 16, 17, 20, 24, 28, 32, 36, 40, 44, 48, 52];
  for (const winTile of [16, 17]) {
    for (const [reason, from, label] of [['ron', 0, '荣和牌'], ['tsumo', 2, '自摸牌']]) {
      const html = winnerHandHTML({ hand, melds:[], seat:2, from, winTile }, { reason });
      const [concealed, winning] = html.split('class="result-hand-group result-winning"');
      assert.equal((concealed.match(/role="img"/g) || []).length, 13);
      assert.ok(concealed.includes(tileHTML(winTile === 16 ? 17 : 16)));
      assert.ok(!concealed.includes(tileHTML(winTile)));
      assert.ok(winning.includes(tileHTML(winTile)));
      assert.ok(winning.includes('>' + label + '<'));
      assert.equal((winning.match(/role="img"/g) || []).length, 1);
    }
  }
});

test('the physical win tile stays separate from melds without adding a wait explanation', () => {
  const hand = [0, 20, 24, 28, 29, 32, 36, 40, 41, 44, 45];
  const score = { winningGroup:{ type:'chi', kinds:[7, 8, 0], wait:'kanchan' } };
  const melds = [{ type:'kan', open:false, tiles:[124, 125, 126, 127] }];
  const html = winnerHandHTML({ seat:1, from:0, hand, melds, score, winTile:32 }, { reason:'ron' });
  assert.ok(!html.includes('和牌拆法') && !html.includes('嵌张'));
  assert.equal((html.match(/role="img"/g) || []).length, 15);
  assert.ok(html.includes('<span class="result-meld">' + meldTilesHTML(melds[0], 1) + '</span>'));
});

function meldTiles(html) {
  return [...html.matchAll(/<span class="tile ([^"]*)"[^>]*data-motion-tile="(\d+)"[^>]*>/g)].map(match => ({
    tile:Number(match[2]), sideways:match[1].includes('meld-sideways'), back:match[1] === 'back'
  }));
}

test('the exact called tile faces sideways at the source seat, for every caller and set size', () => {
  for (let seat = 0; seat < 4; seat++) {
    const chi = {type:'chi', tiles:[80,76,84], open:true, calledTile:80, from:(seat + 3) % 4};
    const chiTiles = meldTiles(meldTilesHTML(chi, seat));
    assert.deepEqual(chiTiles.map(t => t.tile), [80, 76, 84]); // 2s + 4s calling 3s.
    assert.deepEqual(chiTiles.filter(t => t.sideways).map(t => t.tile), [80]);
    for (const type of ['pon', 'kan']) {
      const tiles = type === 'pon' ? [42,40,41] : [42,40,43,41];
      for (const [from, pos] of [[3, 0], [2, 1], [1, tiles.length - 1]]) {
        const m = {type, tiles, open:true, calledTile:42, from:(seat + from) % 4};
        const faces = meldTiles(meldTilesHTML(m, seat));
        assert.equal(faces.length, tiles.length);
        assert.equal(faces[pos].tile, 42);
        assert.deepEqual(faces.filter(t => t.sideways).map(t => t.tile), [42]);
        assert.deepEqual(faces.map(t => t.tile).sort((a,b) => a-b), [...tiles].sort((a,b) => a-b));
      }
    }
  }
});

test('adding a red five to a pon stacks that exact copy above the original called tile', () => {
  for (const [source, index] of [[3, 0], [2, 1], [1, 2]]) {
    const m = {type:'kan', open:true, from:source, tiles:[16,17,18,19], calledTile:18, addedTile:16};
    const html = meldTilesHTML(m, 0);
    const faces = meldTiles(html);
    assert.equal((html.match(/class="meld-stack"/g) || []).length, 1);
    assert.equal(faces[index].tile, 18);
    assert.equal(faces[index + 1].tile, 16);
    assert.deepEqual(faces.filter(t => t.sideways).map(t => t.tile), [18,16]);
    assert.match(html, /class="meld-stack".*?data-motion-tile="18".*?aria-label="赤五万".*?data-motion-tile="16"/);
  }
});

test('concealed kans put each red five between the face-down ends and keep room red-five settings', () => {
  for (const red of [16,52,88]) {
    const tiles = [red + 2, red + 1, red + 3, red];
    const m = {type:'kan', open:false, tiles, from:2};
    const faces = meldTiles(meldTilesHTML(m, 2));
    assert.deepEqual(faces.map(t => t.back), [true, false, false, true]);
    assert.deepEqual(faces.map(t => t.tile), [red+1, red, red+2, red+3]);
    assert.deepEqual(m.tiles, tiles);
  }
  try {
    setTileRules({redFives:false});
    const html = meldTilesHTML({type:'kan', open:false, tiles:[16,17,18,19]}, 0);
    assert.deepEqual(meldTiles(html).map(t => t.tile), [16,17,18,19]);
    assert.ok(!html.includes('赤五'));
  } finally {
    setTileRules();
  }
});

test('seven pairs and thirteen orphans show the physical winning tile once', () => {
  const cases = [
    { hand:[0, 1, 8, 9, 16, 17, 24, 25, 32, 33, 40, 41, 48, 49], winTile:49 },
    { hand:[0, 32, 36, 68, 72, 104, 108, 112, 116, 120, 124, 128, 132, 133], winTile:133 }
  ];
  for (const { hand, winTile } of cases) {
    const html = winnerHandHTML({ seat:0, from:0, hand, melds:[], winTile }, { reason:'tsumo' });
    const [concealed, winning] = html.split('class="result-hand-group result-winning"');
    assert.equal((concealed.match(/role="img"/g) || []).length, 13);
    assert.equal((winning.match(/role="img"/g) || []).length, 1);
    assert.ok(winning.includes(tileHTML(winTile)));
  }
});

test('legacy results use the winning event for that seat and source; nagashi displays only its river', () => {
  const winner = { seat:1, from:2, hand:[0, 1, 4], melds:[] };
  const events = [{ type:'ron', seat:1, from:2, tile:0 }, { type:'ron', seat:3, from:2, tile:0 }];
  const html = winnerHandHTML(winner, { reason:'ron', chankan:true }, events);
  assert.ok(html.includes('>抢杠荣和牌<'));
  assert.ok(html.split('class="result-winning-tile">')[1].startsWith(tileHTML(0)));
  assert.ok(!winnerHandHTML(winner, { reason:'ron' }, [{ type:'ron', seat:3, from:2, tile:4 }]).includes('result-winning'));
  const river = winnerHandHTML({ river:[0, 4] }, { reason:'nagashi' });
  assert.ok(river.includes('>舍牌<'));
  assert.ok(!river.includes('result-winning'));
  assert.equal((river.match(/role="img"/g) || []).length, 2);
});
