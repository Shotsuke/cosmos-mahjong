import test from 'node:test';
import assert from 'node:assert/strict';
import {bindTableShortcuts, shortcutAction} from '../public/table-shortcuts.mjs';

const cut = {type:'discard', tile:0};
const otherCopy = {type:'discard', tile:1};
const pass = {type:'pass'};

function onTurn() {
  return {seat:0, turn:0, phase:'turn', commitment:'first hand', publicLog:[],
    players:[{drawnTile:0}], actions:[otherCopy, {type:'tsumo'}, {type:'ankan', tiles:[0,1,2,3]}, cut]};
}

test('pass uses the offered action; a self draw can only discard that exact physical copy', () => {
  const g = onTurn();
  assert.equal(shortcutAction(g), cut);
  for (const actions of [[cut], [otherCopy, {type:'kakan'}, cut]]) {
    assert.equal(shortcutAction({...g, actions}), cut);
  }
  assert.equal(shortcutAction({...g, phase:'claim', actions:[{type:'ron'}, {type:'chi'}, pass]}), pass);
  assert.equal(shortcutAction({...g, actions:[cut, pass]}), pass);
  for (const view of [{...g, actions:[otherCopy]}, {...g, players:[{drawnTile:null}]},
    {...g, turn:1}, {...g, phase:'claim'}, {...g, result:{}}, null]) {
    assert.equal(shortcutAction(view), undefined);
  }
});

test('rightmost declaration follows displayed order, preserves physical fives, and never falls back to discarding', () => {
  const red = {type:'riichi', tile:16}, plain = {type:'riichi', tile:17};
  const g = {...onTurn(), actions:[plain, cut, red]};
  assert.equal(shortcutAction(g, [16, 17, 0]), plain);
  assert.equal(shortcutAction(g, [17, 16, 0]), red);
  assert.equal(shortcutAction(g, [0]), undefined);
  assert.equal(shortcutAction(g, []), undefined);
});

function table() {
  const handlers = {}, submissions = [];
  const settings = {rightClickShortcut:false, doubleClickShortcut:false};
  const state = {game:onTurn()};
  const felt = {addEventListener:(name, fn) => { handlers[name] = fn; },
    querySelector:selector => selector === '#own-rack.choosing-riichi' ? state.declarationRack : null};
  const tile = {matches:() => false, closest:selector => selector === '#own-rack'};
  const button = {matches:() => false, closest:() => null};
  bindTableShortcuts(felt, settings, () => state.game, a => submissions.push(a));
  function fire(name, values = {}) {
    const event = {target:felt, button:0, detail:1, preventDefault() { this.defaultPrevented = true; }, ...values};
    handlers[name](event);
    return event;
  }
  function twice(target = felt) {
    fire('click', {target});
    fire('click', {target, detail:2});
    fire('dblclick', {target, detail:2});
  }
  return {settings, state, submissions, fire, twice, tile, button};
}

test('mouse shortcuts are independent, leave tile clicks alone, and ignore touch or active drags', () => {
  const {settings, submissions, fire, twice, tile, button} = table();
  twice();
  assert.ok(!fire('contextmenu', {button:2}).defaultPrevented);
  settings.rightClickShortcut = true;
  twice();
  assert.ok(!fire('contextmenu', {button:2,target:button}).defaultPrevented);
  assert.ok(!fire('contextmenu', {button:2,buttons:3,target:tile}).defaultPrevented);
  assert.ok(fire('contextmenu', {button:2,target:tile}).defaultPrevented);
  assert.deepEqual(submissions, [cut]);
  settings.rightClickShortcut = false;
  settings.doubleClickShortcut = true;
  twice(tile);
  twice(button);
  fire('click', {target:tile});
  fire('dblclick', {detail:2});
  fire('contextmenu', {button:2});
  twice();
  fire('pointerdown', {pointerType:'touch'});
  twice();
  assert.deepEqual(submissions, [cut, cut]);
});

test('a double click cannot skip a newer decision or act after a modal, disconnect or animation starts', () => {
  const {settings, state, submissions, fire} = table();
  settings.doubleClickShortcut = true;
  for (const replace of [g => ({...g, commitment:'new hand'}), g => ({...g, publicLog:[{}]}),
    g => ({...g, phase:'claim', actions:[pass]}), () => undefined]) {
    state.game = onTurn();
    fire('click');
    state.game = replace(state.game);
    fire('dblclick', {detail:2});
  }
  assert.deepEqual(submissions, []);
});

test('right-click leaves manual or empty riichi selection open without opening a browser menu', () => {
  const {settings, state, submissions, fire} = table();
  const rightClick = () => fire('contextmenu', {button:2}).defaultPrevented;
  state.declarationRack = {querySelectorAll:() => [{dataset:{tile:'0'}}]};
  assert.ok(!rightClick(), 'disabled shortcut leaves the browser menu alone');
  settings.rightClickShortcut = true;
  assert.ok(rightClick(), 'manual selection consumes the secondary click');
  settings.riichiShortcut = 'rightmost';
  assert.ok(rightClick(), 'empty legal candidate set also consumes it');
  assert.deepEqual(submissions, []);
  const declare = {type:'riichi', tile:0};
  state.game.actions.push(declare);
  assert.ok(rightClick());
  assert.deepEqual(submissions, [declare]);
});
