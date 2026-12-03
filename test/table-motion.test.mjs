import assert from 'node:assert/strict';
import test from 'node:test';
import { createTableMotion } from '../public/table-motion.mjs';
import {botDrawPauseMs, riverPauseMs} from '../public/table-timing.mjs';
import { createHandRack, moveTileBefore } from '../public/hand-rack.mjs';

test('pending rack edits move exact tile copies and leave a changed hand intact if an anchor is gone', () => {
  const hand = [16, 17, 21, 23];
  const first = moveTileBefore(hand, 23, 17);
  assert.deepEqual(first, [16, 23, 17, 21]);
  assert.deepEqual(moveTileBefore(first, 16, null), [23, 17, 21, 16]);
  assert.equal(moveTileBefore(first, 16, 90), first);
  assert.equal(moveTileBefore(first, 90, 23), first);
  assert.deepEqual(hand, [16, 17, 21, 23]);
});

// Use measured boxes and a controllable animation clock to check motion
// positions, event order and lifecycle across multiple server snapshots.
function fixture(count = 3, audio, onOwnDiscard) {
  const animations = [], targets = new Map(), listeners = new Map();
  function box(left = 0, top = 0, names = [], width = 20, height = 20) {
    const classes = new Set(names);
    return {
      style: { setProperty(key, value) { this[key] = value; } }, dataset: {}, children: [],
      getBoundingClientRect: () => ({ left, top, width, height }),
      classList: {
        add: name => classes.add(name), contains: name => classes.has(name),
        toggle: (name, on) => on ? classes.add(name) : classes.delete(name),
        remove: (...names) => names.forEach(name => classes.delete(name))
      },
      append(child) { this.children.push(child); },
      replaceChildren() { this.children = []; },
      setAttribute() {},
      animate(frames) {
        const { promise, resolve } = Promise.withResolvers();
        const animation = { frames, style: this.style, finished: promise, cancel: resolve };
        animations.push(animation);
        return animation;
      }
    };
  }
  const reduced = { matches: false, addEventListener: (name, cb) => listeners.set(name, cb) };
  const felt = box();
  const backs = Array.from({ length: count }, (_, i) => box(520, 300 - i * 20));
  const drawn = box(520, 220, ['drawn']);
  const document = {
    hidden: false, createElement: () => box(), addEventListener() {},
    defaultView: { matchMedia: () => reduced, addEventListener() {} }
  };
  felt.ownerDocument = document;
  felt.querySelectorAll = selector => {
    if (!selector.startsWith('.hand1')) return [];
    return selector.endsWith(':not(.drawn)') || !game.players[1].hasDrawnTile ? backs : [...backs, drawn];
  };
  felt.querySelector = selector => targets.get(selector);
  const rack = box(), controls = box(), wall = box();
  const directions = Array.from({length:4}, (_, rel) => {
    const node = box();
    targets.set('.hd' + rel, node);
    return node;
  });
  targets.set('.hud-wall b', wall);
  targets.set('#own-rack', rack);
  targets.set('#action-choices', controls);
  targets.set('.hand1 > .back.drawn', drawn);
  function renderOwnDraw() {
    const tile = box(440, 500, ['drawn']);
    targets.set('#own-rack .drawn', tile);
    return tile;
  }
  const game = {
    seat: 0, commitment: 'a', turn: 1, phase: 'turn', publicLog: [],
    players: Array.from({ length: 4 }, () => ({ discards: [], melds: [], hasDrawnTile: true }))
  };
  function discard(tile, tsumogiri) {
    game.publicLog.push({ type: 'discard', seat: 1, tile, tsumogiri });
    game.players[1].discards.push({ tile });
    const riverTile = box(400, 290);
    targets.set('.river1 [data-motion-tile="' + tile + '"]', riverTile);
    return riverTile;
  }
  function kan(tiles, kanType, fromDraw) {
    const added = kanType === 'kakan';
    const details = added ? { tile: tiles.at(-1) } : { kind: Math.floor(tiles[0] / 4) };
    game.publicLog.push({ type: 'kanComplete', seat: 1, kanType, fromDraw, ...details });
    game.players[1].melds.push({ type: 'kan', tiles, open: added, addedTile: details.tile });
    tiles.forEach((t, i) => targets.set('.meld1 [data-motion-tile="' + t + '"]',
      box(520, 40 + 20 * i, !added && (i === 0 || i === 3) ? ['back'] : [])));
  }
  function moving() { return animations.filter(a => a.frames[0].transform); }
  async function finishStep() {
    for (const animation of animations.splice(0)) animation.cancel();
    await new Promise(resolve => setImmediate(resolve));
  }
  const motion = createTableMotion(felt, audio, onOwnDiscard);
  const words = () => felt.children.at(-1).children.filter(node => node.className === 'motion-call')
    .map(node => [node.dataset.rel, node.textContent]);
  function reserveDraw(left, top) {
    targets.set('.hand1 > .rack-draw-slot', box(left, top));
  }
  function placeTile(zone, tile, left, top, names, width, height) {
    targets.set('.' + zone + ' [data-motion-tile="' + tile + '"]', box(left, top, names, width, height));
  }
  return { game, reduced, listeners, backs, drawn, discard, kan, moving, finishStep, rack, controls, renderOwnDraw, motion, words, reserveDraw, placeTile, wall, directions, box };
}

test('a reused concealed tile gains and loses its kuikae mark on the post-call discard', () => {
  const {rack,box} = fixture();
  const doc = new EventTarget(), win = new EventTarget();
  doc.defaultView = win;
  win.matchMedia = () => ({matches:true});
  rack.ownerDocument = doc;
  rack.addEventListener = rack.removeAttribute = () => {};
  rack.insertBefore = tile => rack.append(tile);
  let source;
  doc.createElement = () => ({content:{children:[source]}});
  const hand = createHandRack(rack, () => {});
  function render(blocked, manual = false) {
    source = box(0,0,blocked ? ['kuikae'] : []);
    source.dataset.tile = '16';
    source.disabled = blocked && !manual;
    source.hasAttribute = key => key === 'data-tile';
    source.removeAttribute = () => {};
    hand.render('same-hand', '', manual);
  }
  render(false);
  const tile = rack.children[0];
  render(true);
  assert.equal(rack.children[0],tile);
  assert.ok(tile.classList.contains('kuikae') && tile.disabled);
  render(true,true);
  assert.ok(tile.classList.contains('kuikae') && !tile.disabled);
  render(false);
  assert.equal(rack.children[0],tile);
  assert.ok(!tile.classList.contains('kuikae') && !tile.disabled);
});

async function settleDiscard(finishStep, timers) {
  await finishStep();
  timers.tick(riverPauseMs);
  await new Promise(resolve => setImmediate(resolve));
}

test('the wind cursor follows each discard and draw in a batch before returning to the live turn', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  for (const reduceMotion of [false, true]) {
    const {game, reduced, motion, discard, finishStep, directions} = fixture();
    reduced.matches = reduceMotion;
    const lit = () => directions.flatMap((node, rel) => node.classList.contains('motion-turn') ? [rel] : []);
    const before = motion.capture(structuredClone(game));
    discard(31, true);
    game.turn = 3;
    game.publicLog.push({type:'draw', seat:2}, {type:'discard', seat:2, tile:32, tsumogiri:true}, {type:'draw', seat:3});
    game.players[2].discards.push({tile:32});
    const playback = motion.play(before, game);
    assert.deepEqual(lit(), [1]);
    await finishStep();
    t.mock.timers.tick(riverPauseMs - 1);
    assert.deepEqual(lit(), [1]);
    t.mock.timers.tick(1);
    assert.deepEqual(lit(), [2]);
    t.mock.timers.tick(120);
    await settleDiscard(finishStep, t.mock.timers);
    await playback;
    assert.deepEqual(lit(), []);
  }
});

test('fold an own hand on its discard frame with the same flight duration, after earlier discards', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const folds = [];
  const {game, motion, discard, finishStep} = fixture(3, null, (tile, duration) => folds.push([tile, duration]));
  const before = motion.capture(structuredClone(game));
  discard(24, true);
  game.players[0].discards.push({tile:0});
  game.publicLog.push({type:'discard', seat:0, tile:0, tsumogiri:false});
  discard(28, false);
  const playback = motion.play(before, game);
  assert.deepEqual(folds, []);
  await settleDiscard(finishStep, t.mock.timers);
  assert.deepEqual(folds, [[0, 153]]);
  await settleDiscard(finishStep, t.mock.timers);
  await settleDiscard(finishStep, t.mock.timers);
  await playback;
});

test('wall counts follow individual draws across overlapping snapshots, including the last tile', async t => {
  t.mock.timers.enable({ apis:['setTimeout'] });
  const { game, motion, discard, finishStep, wall } = fixture();
  game.remaining = 4;
  function draw(seat) {
    game.publicLog.push({type:'draw', seat});
    game.remaining--;
  }
  const before = motion.capture(structuredClone(game));
  discard(28, true);
  draw(2);
  discard(31, true);
  draw(3);
  const first = motion.play(before, game);
  assert.equal(motion.remaining, 4);
  await settleDiscard(finishStep, t.mock.timers);
  assert.equal(wall.textContent, '3');
  const interleaved = motion.capture(structuredClone(game));
  draw(0);
  draw(1);
  const last = motion.play(interleaved, game);
  assert.equal(motion.remaining, 3);
  for (const value of [2, 1, 0]) {
    t.mock.timers.tick(120);
    await finishStep();
    if (value === 2) await settleDiscard(finishStep, t.mock.timers);
    assert.equal(wall.textContent, String(value));
  }
  await Promise.all([first,last]);
  assert.equal(motion.remaining, null);
  assert.equal(wall.textContent, '0');
});

test('reduced motion keeps wall steps readable and a cancelled queue synchronizes to the latest count', async t => {
  t.mock.timers.enable({ apis:['setTimeout'] });
  const { game, motion, reduced, finishStep, wall } = fixture();
  reduced.matches = true;
  game.remaining = 7;
  const before = motion.capture(structuredClone(game));
  game.publicLog.push({type:'ankan', seat:0}, {type:'rinshan', seat:0}, {type:'draw', seat:1}, {type:'draw', seat:2});
  game.remaining = 4;
  const done = motion.play(before, game);
  assert.equal(motion.remaining, 7);
  t.mock.timers.tick(560);
  await finishStep();
  assert.equal(wall.textContent, '6');
  t.mock.timers.tick(120);
  await finishStep();
  assert.equal(wall.textContent, '5');
  motion.cancel();
  await done;
  assert.equal(wall.textContent, '4');
  assert.equal(motion.remaining, null);
});

test('opponent cuts use an anonymous standing tile or the separate drawn tile, in server order', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const { game, backs, drawn, motion, discard, moving, finishStep } = fixture();
  const before = motion.capture(structuredClone(game));
  const first = discard(24, false), second = discard(31, true);
  const complete = motion.play(before, game);
  assert.ok(backs.some(node => node.classList.contains('motion-hand-gap')));
  assert.equal(drawn.classList.contains('motion-hand-gap'), false);
  assert.equal(moving().length, 1);
  assert.match(moving()[0].frames[0].transform, /^translate\(522.5px,(260|280|300)px\)/);
  assert.ok(second.classList.contains('motion-arriving'));
  await settleDiscard(finishStep, t.mock.timers);
  assert.equal(first.classList.contains('motion-arriving'), false);
  assert.match(moving()[0].frames[0].transform, /^translate\(522.5px,220px\)/);
  await settleDiscard(finishStep, t.mock.timers);
  await complete;
  assert.equal(second.classList.contains('motion-arriving'), false);
});

test('virtual drawn slot is beyond the hand, and cancellation drains pending snapshots', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const { game, motion, discard, moving, reduced, listeners, finishStep } = fixture();
  game.players[1].hasDrawnTile = false;
  const before = motion.capture(structuredClone(game));
  const first = discard(50, true), pending = discard(51, false);
  const finish = motion.play(before, game);
  const sameVersion = motion.play(motion.capture(structuredClone(game)), game);
  // The right player's local right points up. All three backs are at y >= 260.
  assert.ok(parseFloat(moving()[0].frames[0].transform.split(',')[1]) < 260);
  reduced.matches = true;
  listeners.get('change')();
  await Promise.all([finish, sameVersion]);
  for (const tile of [first, pending]) assert.equal(tile.classList.contains('motion-arriving'), false);
  await finishStep();
  const staticView = motion.capture(structuredClone(game));
  discard(52, true);
  const staticDiscard = motion.play(staticView, game);
  assert.equal(moving().length, 0);
  await settleDiscard(finishStep, t.mock.timers);
  await staticDiscard;
});

test('a batched opponent tsumogiri starts at the measured empty draw slot even after a meld', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const { game, motion, discard, moving, reserveDraw, finishStep } = fixture(10);
  game.players[1].hasDrawnTile = false;
  game.players[1].melds.push({ type:'chi', tiles:[12,16,20] });
  reserveDraw(520, 84);
  const before = motion.capture(structuredClone(game));
  discard(31, true);
  const done = motion.play(before, game);
  assert.match(moving()[0].frames[0].transform, /^translate\(522.5px,84px\)/);
  await settleDiscard(finishStep, t.mock.timers);
  await done;
});

test('concealed kan declares once, then the meld lands before the replacement draw appears', async t => {
  t.mock.timers.enable({ apis:['setTimeout'] });
  const heard = [];
  const { game, motion, drawn, words, kan, moving, finishStep } = fixture(4, {play:(...cue) => heard.push(cue)});
  const before = motion.capture(structuredClone(game));
  game.publicLog.push({ type:'ankan', seat:1, kind:24 });
  kan([96,97,98,99], 'ankan', true);
  game.publicLog.push({type:'rinshan', seat:1});
  const done = motion.play(before, game);
  assert.deepEqual(words(), [['1','杠']]);
  assert.equal(moving().length, 0);
  assert.ok(drawn.classList.contains('motion-deferred-draw'));
  t.mock.timers.tick(559);
  await finishStep();
  assert.deepEqual(words(), [['1','杠']]);
  t.mock.timers.tick(1);
  await finishStep();
  assert.deepEqual(words(), []);
  assert.equal(moving().length, 4);
  assert.ok(drawn.classList.contains('motion-deferred-draw'));
  await finishStep();
  await done;
  assert.equal(drawn.classList.contains('motion-deferred-draw'), false);
  assert.deepEqual(heard, [['ankan',1,0,'original']]);
});

test('a robbed kan announces kan then all winning seats, including with reduced motion', async t => {
  t.mock.timers.enable({ apis:['setTimeout'] });
  const heard = [];
  const { game, motion, words, reduced, finishStep } = fixture(3, {play:(...cue) => heard.push(cue)});
  reduced.matches = true;
  game.seat = 2;
  const seats = [{voice:'female'}, {voice:'female'}, {voice:'original'}, {}];
  const before = motion.capture(structuredClone(game));
  game.publicLog.push({ type:'kakan', seat:1, tile:24 });
  const pending = motion.play(before, game, seats);
  const declared = motion.capture(structuredClone(game));
  for (const seat of [2,0]) game.publicLog.push({ type:'ron', seat, from:1, tile:24 });
  const result = motion.play(declared, game, seats);
  seats[0].voice = 'original'; // A preference edit after the declaration is for future calls.
  assert.deepEqual(words(), [['3','杠']]);
  t.mock.timers.tick(560);
  await finishStep();
  assert.deepEqual(words(), [['0','荣'], ['2','荣']]);
  t.mock.timers.tick(560);
  await Promise.all([pending, result]);
  assert.deepEqual(words(), []);
  assert.deepEqual(heard, [['kakan',3,0,'female'], ['ron',0,0,'original'], ['ron',2,0,'female']]);
});

test('tsumo makes the newly dealt winning tile visible when its declaration starts', async t => {
  t.mock.timers.enable({ apis:['setTimeout'] });
  const heard = [];
  const { game, motion, discard, renderOwnDraw, words, finishStep } = fixture(3, {play:(type, rel) => heard.push([type, rel])});
  game.players[0].hasDrawnTile = false;
  const before = motion.capture(structuredClone(game));
  discard(7, false);
  game.players[0].hasDrawnTile = true;
  game.players[0].drawnTile = 47;
  const draw = renderOwnDraw();
  game.publicLog.push({ type:'tsumo', seat:0, from:0, tile:47 });
  const done = motion.play(before, game);
  assert.ok(draw.classList.contains('motion-deferred-draw'));
  await settleDiscard(finishStep, t.mock.timers);
  assert.deepEqual(words(), [['0','自摸']]);
  assert.equal(draw.classList.contains('motion-deferred-draw'), false);
  t.mock.timers.tick(560);
  await done;
  assert.deepEqual(heard, [['discard',1], ['tsumo',0]]);
});

test('all four listeners hear the declaring seat’s voice even when a later preference arrives in the same update', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const seats = [{voice:'original'}, {voice:'female'}, {voice:'original'}, {voice:'original'}];
  for (let viewer = 0; viewer < 4; viewer++) {
    const heard = [];
    const {game, motion} = fixture(3, {play:(...cue) => heard.push(cue)});
    game.seat = viewer;
    const before = motion.capture(structuredClone(game));
    game.publicLog.push({type:'ron', seat:1, from:0, tile:24, voice:'original'},
      {type:'ron', seat:3, from:0, tile:24, voice:'female'});
    const done = motion.play(before, game, seats);
    assert.deepEqual(heard, [
      ['ron', (5 - viewer) % 4, 0, 'original'],
      ['ron', (7 - viewer) % 4, 0, 'female']
    ]);
    t.mock.timers.tick(560);
    await done;
  }
});

test('the winning call uses the settled limit for each winner independently', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const counted = {han:13, yakuman:0, basePoints:8000};
  const capped = {han:14, yakuman:0, basePoints:6000};
  const double = {han:0, yakuman:2, basePoints:16000};
  for (const [type, scores, sounds] of [
    ['ron', [double, capped, counted], ['ronYakuman', 'ron', 'ronYakuman']],
    ['tsumo', [counted], ['tsumoYakuman']],
    ['tsumo', [capped], ['tsumo']]
  ]) {
    const heard = [];
    const {game, motion} = fixture(3, {play:(...cue) => heard.push(cue)});
    const before = motion.capture(structuredClone(game));
    const winners = scores.map((score, i) => ({seat:i + 1, score}));
    for (const {seat} of winners) game.publicLog.push({type, seat, voice:'female'});
    game.result = {reason:type, winners:winners.reverse()};
    const done = motion.play(before, game);
    assert.deepEqual(heard, sounds.map((sound, i) => [sound, i + 1, 0, 'female']));
    t.mock.timers.tick(560);
    await done;
  }
});

test('completed kans use the drawn slot only when it contributed to the set', () => {
  for (const kanType of ['ankan', 'kakan']) {
    for (const fromDraw of [false, true]) {
      const { game, motion, kan, moving } = fixture(4);
      const before = motion.capture(structuredClone(game));
      kan([96, 97, 98, 99], kanType, fromDraw);
      motion.play(before, game);
      const starts = moving().map(a => a.frames[0].transform);
      assert.equal(starts.length, kanType === 'ankan' ? 4 : 1);
      assert.equal(new Set(starts).size, starts.length);
      assert.equal(starts.some(s => s.startsWith('translate(522.5px,220px)')), fromDraw);
      motion.cancel();
    }
  }
});

test('a called tile and the added kan copy land sideways at their own stacked positions', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const {game, motion, moving, finishStep, placeTile} = fixture();
  const before = motion.capture(structuredClone(game));
  game.publicLog.push({type:'pon', seat:1, from:0, tile:17, tiles:[16,19]},
    {type:'kanComplete', seat:1, kanType:'kakan', tile:18, fromDraw:true});
  game.players[1].melds.push({type:'kan', open:true, from:0, calledTile:17, addedTile:18, tiles:[16,17,18,19]});
  placeTile('river0', 17, 320, 200, ['riichi'], 16, 12);
  // The right-hand player's rack is rotated -90°. Both transverse copies
  // therefore appear upright on screen, with the added copy to its left.
  placeTile('meld1', 17, 546, 70, ['meld-sideways'], 12, 16);
  placeTile('meld1', 18, 534, 70, ['meld-sideways'], 12, 16);
  placeTile('meld1', 16, 546, 86, [], 16, 12);
  placeTile('meld1', 19, 546, 98, [], 16, 12);
  const done = motion.play(before, game);
  const pon = moving();
  assert.equal(pon.length, 3);
  assert.equal(pon[0].frames[0].transform, 'translate(322px,198px) rotate(90deg) scale(1)');
  assert.equal(pon[0].frames[1].transform, 'translate(546px,70px) rotate(0deg) scale(1)');
  assert.ok(pon.slice(1).every(tile => tile.frames[1].transform.endsWith('rotate(-90deg) scale(1)')));
  t.mock.timers.tick(560);
  await finishStep();
  assert.equal(moving().length, 1);
  assert.equal(moving()[0].frames[1].transform, 'translate(534px,70px) rotate(0deg) scale(1)');
  await finishStep();
  await done;
});

test('the draw is silent and the declaration discard sounds once, including with reduced motion', async t => {
  t.mock.timers.enable({ apis:['setTimeout'] });
  for (const reducedMotion of [false, true]) {
    const heard = [];
    const audio = {play:(type, rel) => heard.push([type,rel]), stop() {}};
    const {game, motion, reduced, discard, finishStep} = fixture(3, audio);
    reduced.matches = reducedMotion;
    const original = motion.capture(structuredClone(game));
    game.publicLog.push({type:'draw', seat:1});
    discard(5, true);
    game.publicLog.at(-1).type = 'riichi';
    for (const seat of [2,3]) game.publicLog.push({type:'ron', from:1, seat, tile:5});
    const done = motion.play(original, game);
    assert.deepEqual(heard, []);
    t.mock.timers.tick(120);
    await finishStep();
    assert.deepEqual(heard, [['riichi',1],['discard',1]]);
    await settleDiscard(finishStep, t.mock.timers);
    assert.deepEqual(heard, [['riichi',1],['discard',1],['ron',2],['ron',3]]);
    const same = motion.play(motion.capture(structuredClone(game)), game);
    t.mock.timers.tick(560);
    await Promise.all([done, same]);
    await motion.play(null, game); // returning to this completed hand just synchronizes
    assert.equal(heard.length, 4);
  }
});

test('each confirmed discard schedules its audible contact from its own flight, with no delay for static tiles', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  for (const reducedMotion of [false, true]) {
    const cues = [];
    const {game, motion, reduced, discard, finishStep} = fixture(3, {
      play:(type, rel, delay) => cues.push([type, rel, delay]), stop() {}
    });
    reduced.matches = reducedMotion;
    const before = motion.capture(structuredClone(game));
    discard(5, true);
    discard(9, false);
    const playback = motion.play(before, game);
    assert.deepEqual(cues, [['discard', 1, reducedMotion ? 0 : 153 * .65]]);
    // A duplicate room update cannot schedule either tile an extra time.
    const duplicate = motion.play(motion.capture(structuredClone(game)), game);
    await settleDiscard(finishStep, t.mock.timers);
    await settleDiscard(finishStep, t.mock.timers);
    await Promise.all([playback, duplicate]);
    assert.deepEqual(cues[1], ['discard', 1, reducedMotion ? 0 : 158 * .65]);
    assert.equal(cues.length, 2);
  }
});

test('bot draw and discard beats follow the public order across updates, including static rivers', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  for (const staticTiles of [false, true]) {
    now = 0;
    const cues = [];
    const {game, motion, reduced, discard, finishStep, controls, wall} =
      fixture(3, {play:(type, rel) => cues.push([type, rel, now]), stop() {}});
    const advance = async ms => {
      now += ms;
      t.mock.timers.tick(ms);
      await finishStep();
    };
    reduced.matches = staticTiles;
    game.players[1].bot = game.players[2].bot = true;
    game.remaining = 40;
    const start = motion.capture(structuredClone(game));
    game.publicLog.push({type:'draw', seat:1});
    game.remaining--;
    const riverTile = discard(5, true);
    const first = motion.play(start, game);
    assert.equal(riverTile.classList.contains('motion-arriving'), true);
    assert.equal(wall.textContent, '39');
    assert.deepEqual(cues, []);
    await advance(botDrawPauseMs);
    await finishStep(); // Land the flight that the draw timer just started.
    assert.deepEqual(cues.at(-1), ['discard',1,botDrawPauseMs]);
    assert.equal(riverTile.classList.contains('motion-arriving'), false);
    assert.equal(controls.inert, true);

    await advance(200);
    const beforeDraw = motion.capture(structuredClone(game));
    game.publicLog.push({type:'draw', seat:2});
    game.remaining--;
    const next = motion.play(beforeDraw, game);
    const duplicate = motion.play(motion.capture(structuredClone(game)), game);
    await advance(riverPauseMs - 201);
    assert.equal(wall.textContent, '39');
    await advance(1);
    assert.equal(wall.textContent, '38');
    motion.cancel();
    await Promise.all([first, next, duplicate]);
    await advance(botDrawPauseMs);
    assert.deepEqual(cues, [['discard',1,botDrawPauseMs]]);
    assert.equal(controls.inert, false);
  }
});

test('an accepted riichi pays one stick after the discard lands and before the next draw', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  for (const acceptance of ['same update', 'in flight', 'during the river pause', 'after the pause']) {
    for (const reducedMotion of [false, true]) {
      const heard = [];
      const {game, motion, reduced, discard, finishStep} = fixture(3, {play:(type, rel) => heard.push([type, rel])});
      reduced.matches = reducedMotion;
      const initial = motion.capture(structuredClone(game));
      discard(5, true);
      game.publicLog.at(-1).type = 'riichi';
      game.phase = 'claim';
      let before = initial;
      if (acceptance !== 'same update') {
        const announcement = motion.play(initial, game);
        assert.deepEqual(heard, [['riichi',1], ['discard',1]]);
        if (acceptance === 'during the river pause' || acceptance === 'after the pause') {
          await finishStep();
          if (acceptance === 'after the pause') {
            t.mock.timers.tick(riverPauseMs);
            await announcement;
          }
          assert.deepEqual(heard, [['riichi',1], ['discard',1]]);
        }
        before = motion.capture(structuredClone(game));
      }
      game.players[1].riichi = 2;
      game.phase = 'turn';
      game.publicLog.push({type:'draw', seat:2});
      const playback = motion.play(before, game);
      const duplicate = motion.play(motion.capture(structuredClone(game)), game);
      await settleDiscard(finishStep, t.mock.timers);
      await Promise.all([playback, duplicate]);
      assert.deepEqual(heard, [['riichi',1], ['discard',1], ['stick',1]], acceptance);
    }
  }
});

test('a human claim window waits for the visible discard, then a later draw follows without a second pause', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const {game, motion, discard, finishStep, controls, wall, directions} = fixture();
  game.remaining = 20;
  const before = motion.capture(structuredClone(game));
  const tile = discard(5, false);
  game.phase = 'claim';
  const playback = motion.play(before, game);
  await finishStep();
  t.mock.timers.tick(riverPauseMs - 1);
  assert.equal(tile.classList.contains('motion-arriving'), false);
  assert.ok(directions[1].classList.contains('motion-turn'));
  assert.ok(controls.inert);
  t.mock.timers.tick(1);
  await playback;
  assert.equal(controls.inert, false);
  t.mock.timers.tick(800);
  const claimed = motion.capture(structuredClone(game));
  game.phase = 'turn';
  game.turn = 2;
  game.publicLog.push({type:'draw', seat:2});
  game.remaining--;
  await motion.play(claimed, game);
  assert.equal(wall.textContent, '19');
  assert.equal(controls.inert, false);
});

test('an accepted riichi pays the stick before chi, pon, open kan or a four-riichi abort', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  for (const response of ['chi', 'pon', 'kan', 'abort']) {
    const heard = [];
    const {game, motion, discard, finishStep} = fixture(3, {play:(type, rel) => heard.push([type, rel])});
    if (response === 'abort') [0,2,3].forEach(seat => { game.players[seat].riichi = 1; });
    const initial = motion.capture(structuredClone(game));
    discard(5, true);
    game.publicLog.at(-1).type = 'riichi';
    const declaration = motion.play(initial, game);
    await settleDiscard(finishStep, t.mock.timers);
    await declaration;
    const before = motion.capture(structuredClone(game));
    game.players[1].riichi = 1;
    if (response === 'abort') {
      game.publicLog.push({type:'abort', seat:1, reason:'fourRiichi'});
    } else {
      const tiles = response === 'chi' ? [9,13] : response === 'pon' ? [4,6] : [4,6,7];
      game.publicLog.push({type:response, seat:2, from:1, tile:5, tiles});
      game.players[2].melds.push({type:response, open:true, from:1, calledTile:5, tiles:[5,...tiles]});
      if (response === 'kan') game.publicLog.push({type:'rinshan', seat:2});
    }
    const playback = motion.play(before, game);
    t.mock.timers.tick(560);
    await playback;
    const expected = [['riichi',1], ['discard',1], ['stick',1]];
    if (response !== 'abort') expected.push([response,2]);
    assert.deepEqual(heard, expected);
  }
});

test('a draw returned with future turns stays hidden and actions inert through the last river pause', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const { game, motion, rack, controls, renderOwnDraw, discard, moving, finishStep } = fixture();
  game.players[0].drawnTile = 11;
  const before = motion.capture(structuredClone(game));
  discard(24, false);
  discard(31, true);
  game.players[0].drawnTile = 77;
  const draw = renderOwnDraw();
  const finish = motion.play(before, game);
  assert.equal(motion.playing, true);
  assert.equal(draw.classList.contains('motion-deferred-draw'), true);
  assert.equal(rack.inert, true);
  assert.equal(controls.inert, true);
  const flight = moving()[0];
  assert.equal(parseFloat(flight.style.width) / parseFloat(flight.style.height), .75);
  for (const frame of flight.frames) assert.match(frame.transform, /scale\([\d.]+\)$/);
  await settleDiscard(finishStep, t.mock.timers);
  const updatedDraw = renderOwnDraw();
  motion.refresh();
  const unchanged = motion.play(motion.capture(structuredClone(game)), game);
  assert.equal(updatedDraw.classList.contains('motion-deferred-draw'), true);
  assert.equal(controls.inert, true);
  await finishStep();
  t.mock.timers.tick(riverPauseMs - 1);
  assert.equal(updatedDraw.classList.contains('motion-deferred-draw'), true);
  assert.equal(rack.inert, true);
  t.mock.timers.tick(1);
  await Promise.all([finish, unchanged]);
  assert.equal(updatedDraw.classList.contains('motion-deferred-draw'), false);
  assert.equal(rack.inert, false);
  assert.equal(controls.inert, false);
  assert.equal(motion.playing, false);
});

test('a private draw arriving during an earlier flight waits, and cancel restores the controls', async () => {
  const { game, motion, rack, controls, renderOwnDraw, discard } = fixture();
  game.players[0].hasDrawnTile = false;
  const first = motion.capture(structuredClone(game));
  discard(24, false);
  const playback = motion.play(first, game);
  const waiting = motion.capture(structuredClone(game));
  // Another player passed. The log has no new public action on a private draw.
  game.players[0].hasDrawnTile = true;
  game.players[0].drawnTile = 40;
  const tile = renderOwnDraw();
  const updated = motion.play(waiting, game);
  assert.equal(tile.classList.contains('motion-deferred-draw'), true);
  motion.cancel();
  await Promise.all([updated, playback]);
  assert.equal(tile.classList.contains('motion-deferred-draw'), false);
  assert.equal(rack.inert || controls.inert || motion.playing, false);
});

test('only a newly dealt tile is held back when another snapshot extends a flight', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const { game, motion, drawn, renderOwnDraw, discard, finishStep } = fixture();
  game.players[0].drawnTile = 40;
  game.players[1].hasDrawnTile = false;
  const before = motion.capture(structuredClone(game));
  discard(24, false);
  const myExistingTile = renderOwnDraw();
  const first = motion.play(before, game);
  const previous = motion.capture(structuredClone(game));
  game.players[1].hasDrawnTile = true;
  const second = motion.play(previous, game);
  assert.equal(myExistingTile.classList.contains('motion-deferred-draw'), false);
  assert.equal(drawn.classList.contains('motion-deferred-draw'), true);
  await settleDiscard(finishStep, t.mock.timers);
  await Promise.all([first, second]);
  assert.equal(drawn.classList.contains('motion-deferred-draw'), false);
});

test('each concealed kan in a long batch can use four distinct slots before the rack shrinks', async () => {
  const { game, backs, motion, kan, moving, finishStep } = fixture(13);
  const before = motion.capture(structuredClone(game));
  for (const base of [0, 4, 8, 12]) kan([base, base + 1, base + 2, base + 3], 'ankan', false);
  backs.length = 1;
  const complete = motion.play(before, game);
  for (let group = 0; group < 4; group++) {
    const starts = moving().map(a => a.frames[0].transform);
    assert.equal(starts.length, 4);
    assert.equal(new Set(starts).size, 4);
    await finishStep();
  }
  await complete;
});
