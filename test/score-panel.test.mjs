import assert from 'node:assert/strict';
import test from 'node:test';
import {scorePanelHTML, setScoreStep} from '../public/score-panel.mjs';
import {createSettlementView} from '../public/settlement-view.mjs';
import {panelDelay, scoreDuration, scoreStepAt, scoreTimeline} from '../public/settlement-timing.mjs';

const players = ['东家', '西<风', '北家', '南家'].map((name, wind) => ({name, wind, points:25000}));
function winner(seat, from) {
  return {seat, from, winTile:20, hand:[0,4,8,12,20], melds:[], score:{
    han:2, fu:30, limit:'', tsumoDealer:1000, tsumoOther:500, ron:2000,
    yaku:[{name:'立直',han:1},{name:'里宝牌',han:1}]
  }};
}
function game(winners, reason = 'ron') {
  return {players, dealer:0, firstDealer:2, honba:0, doraIndicators:[0], publicLog:[],
    result:{winners, reason, deltas:[-4000,2000,2000,0], uraIndicators:[12]}};
}

test('each winner’s ordered yaku precede the final totals, with a separate physical winning tile and their own indicators', () => {
  const g = game([winner(1,0), winner(2,0)]);
  const html = scorePanelHTML(g, '东一局', 2);
  const steps = [...html.matchAll(/data-score-step="(\d+)" aria-hidden="(true|false)"/g)].map(m => [Number(m[1]), m[2]]);
  assert.deepEqual(steps, [[1,'false'],[2,'false'],[3,'true'],[4,'true'],[5,'true']]);
  assert.equal(scoreTimeline(g.result, g.players).length, 5);
  assert.match(html, /西&lt;风/);
  assert.equal((html.match(/class="result-winning-tile"/g) || []).length, 2);
  assert.equal((html.match(/里宝牌指示牌/g) || []).length, 2);
  assert.ok(html.indexOf('score-final') > html.lastIndexOf('score-yaku-row'));
  assert.ok(html.indexOf('score-payments') > html.lastIndexOf('score-total-value'));
  assert.ok(!scorePanelHTML(g, '东一局', Infinity).includes('aria-hidden="true"'));
});

function indicatorRows(g) {
  const html = scorePanelHTML(g, '东一局');
  return [...html.matchAll(/<section class="score-winner">(.*?)<\/section>/g)].map(([, section]) =>
    [...section.matchAll(/class="score-indicators"><span>(.*?)<\/span><div class="score-indicator-tiles">(.*?)<\/div>/g)]
      .map(([, label, tiles]) => [label, ...Array.from(tiles.matchAll(/aria-label="([^"]+)"/g), match => match[1])]));
}

test('five physical slots per row, with ura shown only for the riichi winner of a multiple ron', () => {
  const silent = winner(1,0), riichi = winner(2,0);
  silent.score.yaku = [{name:'断幺九',han:1}];
  riichi.score.yaku = [{name:'四暗刻',yakuman:1}];
  const g = game([silent,riichi]);
  g.players = g.players.map((p, seat) => ({...p, riichi:seat === 2 || seat === 3 ? 1 : 0}));
  g.doraIndicators = [0,4];
  g.result.uraIndicators = [12,8];
  const dora = ['宝牌指示牌','一万','二万','未翻开','未翻开','未翻开'];
  const ura = ['里宝牌指示牌','四万','三万','未翻开','未翻开','未翻开'];
  assert.deepEqual(indicatorRows(g), [[dora], [dora,ura]]);
});

test('an independently disabled base indicator stays covered, and missing saved arrays expose no faces', () => {
  const g = game([winner(1,1)], 'tsumo');
  g.rules = {dora:false, uraDora:true};
  g.doraIndicators = [0,4,8,12];
  g.result.uraIndicators = [20,24,28,32,36];
  assert.deepEqual(indicatorRows(g), [[
    ['宝牌指示牌','未翻开','一万','二万','三万','四万'],
    ['里宝牌指示牌','六万','七万','八万','九万','一筒']
  ]]);
  delete g.doraIndicators;
  delete g.result.uraIndicators;
  const covered = Array(5).fill('未翻开');
  assert.deepEqual(indicatorRows(g), [[['宝牌指示牌',...covered],['里宝牌指示牌',...covered]]]);
});

test('self draws report the actual rounded payments and a stacked yakuman shows its multiplier', () => {
  const w = winner(1,1);
  w.score = {...w.score, han:1, fu:30, tsumoOther:300, tsumoDealer:500};
  const g = game([w],'tsumo');
  assert.match(scorePanelHTML(g,'东一局'), /1,100<small> 点<\/small><\/strong><span>闲家 300 · 庄家 500/);
  w.score = {...w.score, han:0, fu:0, limit:'2倍役满', yaku:[{name:'大四喜', han:0, yakuman:2}]};
  assert.match(scorePanelHTML(g,'东一局'), /<dt>大四喜<\/dt><dd>2 倍役满<\/dd>/);
});

test('ura is the last row of each riichi winner, even with no hits, and the totals use the original score', () => {
  const first = winner(1,0), second = winner(2,0);
  first.score.yaku = [{name:'两立直',han:2}];
  second.score.yaku = [{name:'断幺九',han:1},{name:'平和',han:1}];
  const g = game([first,second]);
  const sections = html => [...html.matchAll(/<dl[^>]*>(.*?)<\/dl>/g)].map(s =>
    [...s[1].matchAll(/<dt>(.*?)<\/dt><dd>(.*?)<\/dd>/g)].map(row => row[1] + ' ' + row[2]));
  assert.deepEqual(sections(scorePanelHTML(g, '东一局')), [['两立直 2 番','里宝牌 0 番'],['断幺九 1 番','平和 1 番']]);
  assert.deepEqual(scoreTimeline(g.result, g.players), [800,2250,3050,3850,4650]);
  assert.equal(first.score.yaku.length, 1);
  assert.equal(first.score.han, 2);
  // Old results can list a positive ura ahead of red dora.
  first.score.yaku = [{name:'立直',han:1},{name:'里宝牌',han:2},{name:'赤宝牌',han:1}];
  assert.deepEqual(sections(scorePanelHTML(g,'东一局'))[0], ['立直 1 番','赤宝牌 1 番','里宝牌 2 番']);
  // The player still declared riichi even if a natural yakuman eclipses that yaku.
  first.score.yaku = [{name:'四暗刻',han:0,yakuman:1}];
  g.players = g.players.map((p, seat) => ({...p, riichi:seat === 1 ? 1 : 0}));
  assert.deepEqual(sections(scorePanelHTML(g,'东一局'))[0], ['四暗刻 役满','里宝牌 0 番']);
});

test('yaku keep their reading interval, including the last row before totals and the final fade before confirmation', () => {
  const g = game([winner(1,0)]);
  g.result.uraIndicators = [];
  const times = scoreTimeline(g.result);
  assert.deepEqual(times, [800, 1600, 2400]);
  for (const [i, start] of times.entries()) {
    assert.equal(scoreStepAt(times, start - 1), i);
    assert.equal(scoreStepAt(times, start), i + 1);
  }
  assert.equal(scoreDuration(times), 2650);
  g.result.uraIndicators = [12];
  assert.deepEqual(scoreTimeline(g.result), [800, 2250, 3050]);
  g.result.uraIndicators = [];
  g.result.winners[0].score.yaku = [{name:'字一色',yakuman:1},{name:'大三元',yakuman:1}];
  assert.deepEqual(scoreTimeline(g.result), [3000, 6550, 10100]);
  assert.equal(scoreDuration(scoreTimeline(game([], 'draw').result)), 0);
});

test('drawn hands have immediately available standings and retain tenpai and final ranking', () => {
  const g = game([], 'draw');
  g.result.tenpai = [1,2];
  g.result.matchOver = true;
  const html = scorePanelHTML(g, '南四局');
  assert.equal(scoreTimeline(g.result, g.players).length, 0);
  assert.match(html, /听牌 · 西&lt;风、北家/);
  assert.match(html, /data-score-step="0" aria-hidden="false"/);
  assert.match(html, /1 位<\/span><span class="score-player-name">北家/);
  assert.doesNotMatch(html, /score-trays/);
  const nagashi = {...winner(1,1), river:[0,32]};
  assert.deepEqual(indicatorRows(game([nagashi], 'nagashi')), [[]]);
});

test('every viewer sees payments in table positions even when final ranks differ from seat order', () => {
  const g = game([], 'draw');
  g.result.tenpai = [];
  g.players = [39000, 20000, 39000, 2000].map((points, seat) => ({wind:seat, points, name:'玩家' + seat}));
  const ranks = ['2 位', '3 位', '1 位', '4 位']; // Seats 0 and 2 tie; seat 2 was first dealer.
  const directions = ['bottom', 'right', 'top', 'left'];
  for (const matchOver of [false, true]) {
    g.result.matchOver = matchOver;
    for (g.seat = 0; g.seat < 4; g.seat++) {
      const html = scorePanelHTML(g, '南四局');
      directions.forEach((direction, offset) => {
        const seat = (g.seat + offset) % 4;
        const card = html.split('data-position="' + direction + '"')[1].split('data-position=')[0];
        const label = matchOver ? ranks[seat] : '东南西北'[seat];
        assert.ok(card.includes('class="score-seat">' + label + '</span><span class="score-player-name">玩家' + seat + '</span>'));
        assert.ok(card.includes('>' + ['-4,000', '+2,000', '+2,000', '0'][seat] + '</b>'));
        assert.ok(card.includes('class="score-balance">' + ['39,000', '20,000', '39,000', '2,000'][seat] + '</span>'));
      });
    }
  }
});

test('advancing a step leaves earlier rows untouched; repeated progress does not redisplay or scroll them', () => {
  const writes = [];
  const nodes = [1,2,3].map(step => ({
    dataset:{scoreStep:String(step)}, attr:'true',
    getAttribute(){ return this.attr; },
    setAttribute(key, value){ assert.equal(key, 'aria-hidden'); this.attr = value; writes.push(step); },
    closest(){ return null; }
  }));
  const root = {querySelectorAll:() => nodes};
  setScoreStep(root, 1);
  setScoreStep(root, 1);
  setScoreStep(root, 3);
  assert.deepEqual(writes, [1,2,3]);
});

function settlementFixture(t, g) {
  t.mock.timers.enable({apis:['Date','setTimeout'], now:10000});
  t.mock.method(performance, 'now', () => Date.now());
  const doc = Object.assign(new EventTarget(), {hidden:false, defaultView:new EventTarget()});
  const dialog = Object.assign(new EventTarget(), {
    dataset:{}, ownerDocument:doc, open:false, querySelector:() => null,
    querySelectorAll:() => rows, close() { this.open = false; this.dispatchEvent(new Event('close')); }
  });
  let rows = [];
  const heard = [];
  g.seat = 0;
  g.commitment = 'one';
  g.result.matchOver = true;
  const snapshot = {game:g};
  const view = createSettlementView({
    dialog, roundName:() => '东一局', renderBoard() {},
    openModal(kind, title, html) {
      dialog.dataset.kind = kind;
      dialog.open = true;
      rows = [...html.matchAll(/class="(score-yaku-row|score-final)"[^>]* data-score-step="(\d+)" aria-hidden="(true|false)"/g)].map(([,name,step,hidden]) => ({
        dataset:{scoreStep:step}, classList:{contains:cls => cls === name}, closest:() => null,
        getAttribute:() => hidden, setAttribute:(key,value) => { hidden = value; }
      }));
    },
    onYaku:() => heard.push(rows.filter(row => row.getAttribute('aria-hidden') === 'false').length)
  });
  t.after(() => view.reset());
  const delay = panelDelay(g, g.seat);
  const times = scoreTimeline(g.result, g.players);
  const tickTo = age => t.mock.timers.tick(10000 + delay + age - Date.now());
  async function open(options) {
    view.start(snapshot, Promise.resolve(), options);
    await Promise.resolve();
    tickTo(0);
  }
  function visible(value) {
    doc.hidden = !value;
    doc.dispatchEvent(new Event('visibilitychange'));
  }
  return {view, doc, dialog, delay, times, heard, snapshot, open, tickTo, visible};
}

test('each revealed yaku and bonus row of multiple winners sounds once; totals, refreshes and reopening are silent', async t => {
  const {view, times, heard, snapshot, open, tickTo} = settlementFixture(t, game([winner(1,0), winner(2,0)]));
  await open();
  for (const time of times) {
    tickTo(time);
    view.sync({...snapshot, settlement:{autoAt:9000, serverNow:1000, confirmed:Array(4).fill(false)}});
    view.open();
  }
  assert.deepEqual(heard, [1,2,3,4]);
});

test('peeking, suspended timers, and another modal consume hidden score steps silently', async t => {
  const g = game([winner(0,0)], 'tsumo');
  g.result.winners[0].score.yaku = ['立直','门前自摸','普通型','宝牌','赤宝牌'].map(name => ({name,han:1}));
  const {view, dialog, doc, times, delay, heard, open, tickTo, visible} = settlementFixture(t, g);
  await open();
  tickTo(times[0]);
  const press = type => Object.assign(new Event(type), {button:2, pointerId:1, pointerType:'mouse'});
  dialog.dispatchEvent(press('pointerdown'));
  tickTo(times[1]);
  doc.defaultView.dispatchEvent(press('pointerup'));
  tickTo(times[1] + 10);
  assert.equal(dialog.dataset.peek, undefined);
  visible(false);
  t.mock.timers.setTime(10000 + delay + times[2] + 1);
  visible(true);
  tickTo(times[3]);
  dialog.dataset.kind = 'records';
  tickTo(times[4]);
  view.open();
  tickTo(times[5]); // the automatically added zero-han ura row
  tickTo(times[6]);
  assert.deepEqual(heard, [1,4,6]);
});

test('historical settlements and catching up several overdue rows never replay their sounds', async t => {
  const {view, snapshot, times, heard, open, tickTo} = settlementFixture(t, game([winner(0,0)], 'tsumo'));
  await open();
  tickTo(times[1]); // both yaku rows become visible on a single delayed frame
  tickTo(times[2]);
  assert.deepEqual(heard, []);
  view.start(snapshot, Promise.resolve(), {silent:true});
  await Promise.resolve();
  t.mock.timers.tick(1000);
  let previous = 0;
  for (const time of times) {
    t.mock.timers.tick(time - previous);
    previous = time;
  }
  view.start({...snapshot, settlement:{presented:true, confirmed:Array(4).fill(true)}}, Promise.resolve());
  await Promise.resolve();
  assert.equal(view.complete, true);
  assert.deepEqual(heard, []);
});
