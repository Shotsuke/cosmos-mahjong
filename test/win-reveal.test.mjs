import assert from 'node:assert/strict';
import test from 'node:test';
import { panelDelay, WIN_PAUSE_MS, WIN_TILE_FLIP_MS, WIN_TILE_STEP_MS } from '../public/settlement-timing.mjs';
import { opponentHandHTML } from '../public/win-reveal.mjs';

function table(reason, winners) {
  const players = Array.from({length:4}, (_, i) => {
    const w = winners.find(winner => winner.seat === i);
    return {handCount:w ? w.hand.length - Number(reason === 'ron') : 13, hasDrawnTile:w?.from === i};
  });
  return {seat:0, players, result:{reason, winners}, publicLog:[]};
}

const labels = html => [...html.matchAll(/aria-label="([^"]+)"/g)].map(match => match[1]);
const ron = {seat:1, from:0, winTile:16, hand:[0, 16, 17, 80]};

test('only winners reveal, after playback, excluding the exact claimed copy for every ron seat', () => {
  const second = {...ron, seat:3, hand:[4, 16, 20, 28]};
  const game = table('ron', [ron, second]);
  assert.equal(opponentHandHTML(game,1), '<span class="back"></span>'.repeat(3));
  assert.deepEqual(labels(opponentHandHTML(game,1,Infinity)), ['一万','五万','三索']);
  assert.deepEqual(labels(opponentHandHTML(game,3,Infinity)), ['二万','六万','八万']);
  assert.equal(opponentHandHTML(game,2,Infinity), '<span class="back"></span>'.repeat(13));
  assert.deepEqual(labels(opponentHandHTML({...game,seat:1},1,0)), []);
  assert.deepEqual(labels(opponentHandHTML({...game,result:null},1,0)), []);
  assert.deepEqual(labels(opponentHandHTML({...game,result:{reason:'nagashi',winners:[ron]}},1,0)), []);
});

test('tsumo flips left to right with the winning draw last, and redraws resume elapsed time', () => {
  const game = table('tsumo', [{...ron, from:1}]);
  assert.ok(opponentHandHTML(game,1).endsWith('<span class="back drawn"></span>'));
  const html = opponentHandHTML(game,1,WIN_TILE_STEP_MS);
  assert.deepEqual(labels(html), ['一万','五万','三索','赤五万']);
  assert.deepEqual([...html.matchAll(/--flip-delay:(-?\d+)ms/g)].map(m => Number(m[1])),
    [-WIN_TILE_STEP_MS,0,WIN_TILE_STEP_MS,2*WIN_TILE_STEP_MS]);
  assert.match(html, /class="win-slot drawn win-flipping"/);
  const done = opponentHandHTML(game,1,3*WIN_TILE_STEP_MS+WIN_TILE_FLIP_MS);
  assert.ok(!done.includes('win-flipping'));
  assert.match(done, /class="tile win-slot drawn"[^>]+aria-label="赤五万"/);
});

test('legacy ron uses the public winning event and never guesses a tile from an unidentified copy', () => {
  const game = table('ron', [{...ron, winTile:undefined}]);
  game.publicLog = [{type:'ron', seat:3, from:0, tile:17}];
  assert.deepEqual(labels(opponentHandHTML(game,1,Infinity)), []);
  game.publicLog.push({type:'ron', seat:1, from:0, tile:16});
  assert.deepEqual(labels(opponentHandHTML(game,1,Infinity)), ['一万','五万','三索']);
});

test('all tenpai opponents reveal their standing tiles together after the last flight, including on nagashi', () => {
  for (const reason of ['draw','nagashi']) {
    const game = table(reason, []);
    game.result.tenpai = [0,1,2];
    const hands = [[16],[0,4,8,12,16,20,24,28,32,36],[108,112,116,120]];
    hands.forEach((hand, seat) => Object.assign(game.players[seat], {handCount:hand.length, hand}));
    assert.deepEqual(labels(opponentHandHTML(game,1,-1)), []);
    assert.equal(labels(opponentHandHTML(game,1,0)).length, 10);
    assert.deepEqual(labels(opponentHandHTML(game,2,0)), ['东','南','西','北']);
    assert.deepEqual(labels(opponentHandHTML(game,3,Infinity)), []);
    assert.deepEqual(labels(opponentHandHTML(game,0,0)), []);
    const html = opponentHandHTML(game,2,Infinity);
    assert.doesNotMatch(html, /win-flipping| drawn/);
    assert.equal(panelDelay(game,0), WIN_PAUSE_MS + 9 * WIN_TILE_STEP_MS + WIN_TILE_FLIP_MS);
    assert.equal(panelDelay(game,1), WIN_PAUSE_MS + 3 * WIN_TILE_STEP_MS + WIN_TILE_FLIP_MS);
    delete game.players[1].hand; // Old clients could have only the standing-tile count.
    assert.deepEqual(labels(opponentHandHTML(game,1,0)), []);
    assert.equal(panelDelay(game,0), WIN_PAUSE_MS + 3 * WIN_TILE_STEP_MS + WIN_TILE_FLIP_MS);
    game.result.tenpai = [0];
    assert.equal(panelDelay(game,0), WIN_PAUSE_MS);
    game.result.tenpai = [];
    assert.equal(panelDelay(game,0), 0);
    assert.deepEqual(labels(opponentHandHTML(game,1,Infinity)), []);
    game.result = {reason:'abort', winners:[]};
    assert.equal(panelDelay(game,0), 0);
    assert.deepEqual(labels(opponentHandHTML(game,2,Infinity)), []);
  }
});
