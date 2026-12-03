import {test} from 'node:test';
import assert from 'node:assert/strict';
import {scoreHand, waits, isComplete, sequenceOptions, canRiichiKan} from '../game/scoring.mjs';

function tiles(notation) {
  const result = [];
  for (const [,ranks,suit] of notation.matchAll(/([0-9]+)([mpsz])/g)) {
    const base = {m:0,p:9,s:18,z:27}[suit];
    for (const rank of ranks) {
      assert.ok(suit !== 'z' || rank >= '1' && rank <= '7');
      const k = base + Number(rank === '0' ? '5' : rank) - 1;
      const copies = rank === '0' ? [0] : k < 27 && k % 9 === 4 ? [1,2,3,0] : [0,1,2,3];
      const copy = copies.find(index => !result.includes(k * 4 + index));
      assert.notEqual(copy, undefined, `Unavailable tile in ${notation}`);
      result.push(k * 4 + copy);
    }
  }
  return result;
}
function score(notation, extra = {}) {
  const hand = tiles(notation);
  return scoreHand({hand, winTile:hand.at(-1), seatWind:2, roundWind:0, ...extra});
}
const names = result => result?.yaku.map(y => y.name) || [];

test('PDF examples distinguish adjacent winds, opposite winds and dragon waits', () => {
  const first = '899112m56777s12z';
  for (const win of ['3z','4z']) assert.ok(names(score(first + win)).includes('平和'));
  assert.deepEqual(waits(tiles(first)), [29,30]);
  const second = '899991p12344s13z';
  for (const win of ['2z','4z']) {
    const result = score(second + win, {riichi:1});
    assert.equal(result.fu, 40);
    assert.ok(!names(result).includes('平和'));
  }
  assert.deepEqual(waits(tiles(second)), [28,30]);
  const third = '34445p12233457z';
  const dragonWin = score(third + '6z');
  assert.ok(names(dragonWin).includes('平和'));
  assert.deepEqual(dragonWin.winningGroup, {type:'chi', kinds:[33,31,32], wait:'ryanmen'});
  assert.deepEqual(waits(tiles(third)), [32]);
});

test('tile calls close the 9–1, four-wind, and three-dragon rings; include both red choices', () => {
  assert.deepEqual(sequenceOptions(tiles('89m'), tiles('1m')[0]), [tiles('89m')]);
  assert.equal(sequenceOptions(tiles('123z'), tiles('4z')[0]).length, 3);
  assert.equal(sequenceOptions(tiles('57z'), tiles('6z')[0]).length, 1);
  const choices = sequenceOptions([16,17,20], 12);
  assert.deepEqual(choices, [[16,20],[17,20]]);
  assert.deepEqual(sequenceOptions(tiles('47z'), tiles('1z')[0]), []);
});

test('12 and 89 give pinfu at either end and ordinary when the winning run is 123 or 789', () => {
  for (const [hand, kinds, edge, wrap] of [
    ['12456p12345677s', [11,17], '3p', '9p'],
    ['45689p12345677s', [9,15], '7p', '1p']
  ]) {
    assert.deepEqual(waits(tiles(hand)), kinds);
    const ordinary = score(hand + edge);
    assert.deepEqual(names(ordinary), ['平和','普通型']);
    assert.equal(ordinary.winningGroup.wait, 'ryanmen');
    assert.deepEqual([ordinary.han, ordinary.fu, ordinary.ron], [2,30,2000]);
    const tsumo = score(hand + edge, {tsumo:true});
    assert.deepEqual(names(tsumo), ['门前清自摸和','平和','普通型']);
    assert.deepEqual([tsumo.han,tsumo.fu,tsumo.tsumoDealer,tsumo.tsumoOther], [3,20,1300,700]);
    const cosmic = score(hand + wrap);
    assert.deepEqual(names(cosmic), ['平和']);
    assert.equal(cosmic.winningGroup.wait, 'ryanmen');
    assert.deepEqual([cosmic.han, cosmic.fu, cosmic.ron], [1,30,1000]);
  }
});

test('pinfu and ordinary combine when the winning tile completes a standard run at either end', () => {
  for (const [hand, win, groupStarts] of [
    ['23456p12345677s', '1p', [9]],        // 23p completes 123p.
    ['45678p12345677s', '9p', [15]],       // 78p completes 789p.
    ['12345p12345677s', '3p', [9,11]]      // 12p and 45p give equally scoring placements.
  ]) {
    const result = score(hand + win);
    assert.equal(result.winningGroup.wait, 'ryanmen');
    assert.ok(groupStarts.includes(result.winningGroup.kinds[0]));
    assert.deepEqual(names(result), ['平和','普通型']);
    assert.deepEqual([result.han, result.fu, result.ron], [2,30,2000]);
  }
});

test('a wrap in another suit keeps 12p on the cosmic two-sided interpretation even when 3p completes 123p', () => {
  const pinfu = score('12p891m234678s44z3p');
  assert.deepEqual(names(pinfu), ['平和']);
  assert.deepEqual([pinfu.winningGroup.wait, pinfu.fu, pinfu.ron], ['ryanmen',30,1000]);
  const triplet = score('12p891m111456s77z3p', {riichi:1});
  assert.deepEqual(names(triplet), ['立直']);
  // 20 base + 10 closed ron + 8 closed terminal triplet + 2 dragon pair.
  assert.deepEqual([triplet.winningGroup.wait, triplet.fu, triplet.ron], ['ryanmen',40,1300]);
});

test('the recorded 9m discard completes 8-9-1m in the middle for 4 han 40 fu', () => {
  const hand = [2,20,24,29,31,33,36,40,41,42,49,50,67,68];
  const winTile = 33;
  assert.deepEqual(waits(hand.filter(tile => tile !== winTile)), [8]);
  const result = scoreHand({hand, winTile, riichi:1, seatWind:2, uraIndicators:[39]});
  assert.deepEqual(result.winningGroup, {type:'chi', kinds:[7,8,0], wait:'kanchan'});
  assert.deepEqual(result.yaku, [{name:'立直', han:1}, {name:'里宝牌', han:3}]);
  assert.equal(result.fu, 40);
  assert.equal(result.ron, 8000);
  assert.equal(scoreHand({hand, winTile:32, riichi:1}), null);
});

test('one finished hand can score pinfu or a closed wait depending on its actual ron or tsumo tile', () => {
  const hand = tiles('891m345p456s234m44z');
  for (const tsumo of [false,true]) {
    const options = {hand, tsumo, seatWind:2, riichi:1};
    const closedWait = scoreHand({...options, winTile:hand[1]});
    assert.equal(closedWait.winningGroup.wait, 'kanchan');
    assert.equal(names(closedWait).includes('平和'), false);
    assert.equal(closedWait.fu, tsumo ? 30 : 40);
    const twoSided = scoreHand({...options, winTile:hand[2]});
    assert.equal(twoSided.winningGroup.wait, 'ryanmen');
    assert.ok(names(twoSided).includes('平和'));
    assert.equal(twoSided.fu, tsumo ? 20 : 30);
  }
});

test('both copies of 9m use the higher-paying endpoint of 789m when 891m is also possible', () => {
  const hand = tiles('891789m345p456s44z');
  for (const winTile of hand.filter(id => Math.floor(id / 4) === 8)) {
    const result = scoreHand({hand, winTile, seatWind:2, riichi:1});
    assert.deepEqual(result.winningGroup, {type:'chi', kinds:[6,7,8], wait:'ryanmen'});
    assert.ok(names(result).includes('平和'));
  }
});

test('open ordinary and dora alone cannot win; a separate yaku unlocks both', () => {
  const full = tiles('123m456p678s11s567m');
  const melds = [{type:'chi', tiles:full.slice(0,3), open:true}];
  const options = {hand:full.slice(3), melds, winTile:full.at(-1), seatWind:1, doraIndicators:tiles('4m')};
  assert.equal(scoreHand(options), null);
  assert.ok(isComplete(options.hand, options.melds));
  const result = scoreHand({...options, lastTile:true});
  assert.deepEqual(names(result), ['河底捞鱼','普通型','宝牌']);
  assert.equal(result.han, 3);
  assert.equal(result.fu, 30);
});

test('an open 12p wait earns ordinary on 3p without extra wait fu', () => {
  const full = tiles('555z222m456s77z12p3p');
  const melds = [{type:'pon', tiles:full.slice(0,3), open:true}];
  const result = scoreHand({hand:full.slice(3), melds, winTile:full.at(-1), seatWind:1});
  assert.deepEqual(names(result), ['役牌·白','普通型']);
  // 20 base + 4 white pon + 4 concealed 2m triplet + 2 dragon pair.
  assert.deepEqual([result.winningGroup.wait, result.han, result.fu, result.ron], ['ryanmen',2,30,2000]);
});

test('an open cosmic hand can win with just one last-tile or kan yaku', () => {
  const full = tiles('3333m891p234s78s44z6s');
  const melds = [{type:'kan', tiles:full.slice(0,4), open:true}];
  const hand = full.slice(4), winTile = hand.at(-1);
  const options = {hand, melds, winTile, seatWind:1, roundWind:0};
  assert.ok(isComplete(hand, melds));
  for (const tsumo of [false,true]) {
    assert.equal(scoreHand({...options, tsumo}), null);
    assert.equal(scoreHand({...options, tsumo, doraIndicators:tiles('2s')}), null);
  }
  const wins = [
    [{lastTile:true}, '河底捞鱼'],
    [{lastTile:true, tsumo:true}, '海底摸月'],
    [{chankan:true}, '抢杠'],
    [{rinshan:true, tsumo:true}, '岭上开花']
  ];
  for (const [circumstances, name] of wins) {
    const result = scoreHand({...options, ...circumstances});
    assert.deepEqual(result.yaku, [{name, han:1}]);
    assert.deepEqual([result.han, result.fu], [1,30]);
  }
});

test('seven distinct pairs earn three han plus ordinary; four-of-a-kind cannot count as two pairs', () => {
  const r = score('11m44m88p22s66s55z77z');
  assert.deepEqual(r.winningGroup, {type:'pair', kinds:[33,33], wait:'tanki'});
  assert.deepEqual(r.yaku, [{name:'七对子',han:3}, {name:'普通型',han:1}]);
  assert.equal(r.han,4); assert.equal(r.fu,25); assert.equal(r.ron,6400);
  const repeated = tiles('1111m44m88p22s55z77z');
  assert.equal(isComplete(repeated), false);
  assert.deepEqual(waits(repeated.slice(0,-1)), []);
  assert.equal(scoreHand({hand:repeated, winTile:repeated.at(-1)}), null);
  const fiveFamilies = score('11m44m88p22s66s11z55z');
  assert.deepEqual(fiveFamilies.yaku, [{name:'五门齐',han:1}, {name:'七对子',han:3}, {name:'普通型',han:1}]);
});

test('terminals and honors earn honroutou with closed or open wind runs and with seven pairs', () => {
  const closed = score('111p111s11223355z');
  assert.deepEqual(closed.yaku, [{name:'一杯口',han:1}, {name:'混全带幺九',han:1}, {name:'混老头',han:2}]);
  assert.equal(closed.fu,50); assert.equal(closed.ron,8000);
  const ordinaryChanta = names(score('123m789p111s999m55z'));
  assert.ok(ordinaryChanta.includes('混全带幺九'));
  assert.ok(!ordinaryChanta.includes('混老头'));
  const onlyTriplets = names(score('111m999p111s11z99m1z', {roundWind:1, seatWind:2}));
  assert.ok(onlyTriplets.includes('混老头') && onlyTriplets.includes('对对和'));
  assert.ok(!onlyTriplets.includes('混全带幺九'));
  const full = tiles('123z111p111s12355z');
  const melds = [{type:'chi', tiles:full.slice(0,3), open:true}];
  const hand = full.slice(3);
  assert.deepEqual(waits(hand.slice(0,-1), melds), [31]);
  assert.deepEqual(scoreHand({hand, melds, winTile:hand.at(-1)}).yaku, [{name:'混老头',han:2}]);
  const seven = score('11m99m11p99p11s99s55z');
  assert.deepEqual(seven.yaku, [{name:'七对子',han:3}, {name:'普通型',han:1}, {name:'混老头',han:2}]);
  assert.equal(seven.limit,'跳满');
});

test('mixed families, circle straight and rotated nine gates', () => {
  assert.ok(names(score('123m456p789s123z55z')).includes('五门齐'));
  const full = tiles('234891s11m345p567s');
  const melds = [0,3].map(i => ({type:'chi',tiles:full.slice(i,i+3),open:true}));
  const r = scoreHand({hand:full.slice(6), melds, winTile:full.at(-1)});
  assert.ok(names(r).includes('一气通贯'));
  assert.ok(!names(r).includes('普通型'));
  const gates = score('12333444556789s');
  assert.deepEqual(names(gates),['九莲宝灯']); assert.equal(gates.yakuman,1);
});

test('open orphans win through real honor calls only and always pay fixed haneman', () => {
  const full = tiles('123z19m19p19s44567z');
  const melds = [{type:'chi', tiles:full.slice(0,3), open:true}];
  const hand = full.slice(3), winTile = hand.at(-1);
  const r = scoreHand({hand, melds, winTile, seatWind:1, doraIndicators:tiles('8m4z'), lastTile:true});
  assert.equal(r.ron,12000); assert.equal(r.limit,'跳满'); assert.equal(r.yaku.length,1);
  assert.deepEqual(waits(hand.slice(0,-1), melds),[33]);
  assert.equal(scoreHand({hand,winTile,melds:[{...melds[0], type:'pon'}]}),null);
  const closed = score('19m19p19s12344567z', {tsumo:true,firstTurn:true});
  assert.deepEqual(names(closed),['地和','国士无双']);
});

test('select the highest paying interpretation across seven pairs and ordinary shapes', () => {
  const r = score('112233m445566p77s');
  assert.deepEqual(r.yaku, [{name:'二杯口',han:3}, {name:'普通型',han:1}]);
  assert.equal(r.han,4); assert.equal(r.fu,40); assert.equal(r.ron,8000);
  const overlaps = score('11122233344455m', {tsumo:true,riichi:1});
  assert.equal(overlaps.yakuman,1); assert.deepEqual(names(overlaps),['四暗刻']);
});

test('compare seven pairs with two pairs of 912 runs at the actual ron tile', () => {
  const red = score('112299m12299p50s1p');
  assert.deepEqual(red.yaku, [{name:'七对子',han:3}, {name:'普通型',han:1}, {name:'赤宝牌',han:1}]);
  assert.deepEqual([red.han,red.fu,red.ron,red.winningGroup.wait], [5,25,8000,'tanki']);

  const middle = score('112299m12299p11s1p');
  assert.deepEqual(middle.yaku, [{name:'二杯口',han:3}, {name:'纯全带幺九',han:1}]);
  assert.deepEqual([middle.han,middle.fu,middle.ron,middle.winningGroup.wait], [4,40,8000,'kanchan']);

  const end = score('112299m11299p11s2p');
  assert.deepEqual(end.yaku, [{name:'平和',han:1}, {name:'二杯口',han:3}, {name:'纯全带幺九',han:1}]);
  assert.deepEqual([end.han,end.fu,end.ron,end.winningGroup.wait], [5,30,8000,'ryanmen']);
});

test('three matching triplets require man, pin and sou, even with a non-value east triplet', () => {
  const ctx = {tsumo:true, seatWind:2, roundWind:1};
  const winds = score('111m111p111z4566s6s',ctx);
  assert.deepEqual(winds.yaku, [{name:'门前清自摸和',han:1}, {name:'三暗刻',han:2}, {name:'普通型',han:1}]);
  assert.deepEqual([winds.han,winds.fu,winds.tsumoDealer,winds.tsumoOther], [4,50,4000,2000]);
  assert.ok(names(score('111m111p111s4566s6s',ctx)).includes('三色同刻'));
});

test('a wind run cannot supply the third suit or count toward ordinary shape', () => {
  const r = score('123m123p123z4666s5s', {tsumo:true});
  assert.deepEqual(r.yaku, [{name:'门前清自摸和',han:1}]);
  assert.deepEqual(r.winningGroup, {type:'chi',kinds:[21,22,23],wait:'kanchan'});
  assert.deepEqual([r.han,r.fu], [1,30]); // 20 base + 2 tsumo + 2 closed wait
  assert.ok(names(score('123m123p123s4666s5s', {tsumo:true})).includes('三色同顺'));
});

test('the same 14 tiles receive wait fu according to the actual winning draw', () => {
  const threePin = score('111m12345p78999s3p', {tsumo:true});
  const nineSou = score('111m123345p7899s9s', {tsumo:true});
  const expected = [{name:'门前清自摸和',han:1}, {name:'普通型',han:1}];
  assert.deepEqual(threePin.yaku, expected);
  assert.deepEqual(nineSou.yaku, expected);
  assert.equal(threePin.winningGroup.wait, 'ryanmen'); // Both 12p and 45p complete at an endpoint.
  assert.deepEqual([threePin.han,threePin.fu,threePin.tsumoDealer,threePin.tsumoOther], [2,30,1000,500]);
  assert.deepEqual([nineSou.han,nineSou.fu,nineSou.winningGroup.wait], [2,40,'tanki']);
});

test('single yakuman stay single, different yakuman stack, no counted yakuman', () => {
  const r = score('11122233344455z', {tsumo:true, firstTurn:true, seatWind:0});
  assert.equal(r.yakuman,4); assert.deepEqual(new Set(names(r)),new Set(['天和','字一色','四暗刻','大四喜']));
  assert.equal(r.ron,192000);
  const high = score('23423445667822p',{tsumo:true,riichi:2,ippatsu:true,doraIndicators:tiles('111p')});
  assert.ok(high.han >= 13); assert.equal(high.limit,'三倍满'); assert.equal(high.yakuman,0);
});

test('fu, open all-triplets, kiriage and independent red, dora, ura', () => {
  const full = tiles('222m555p777s999m22p');
  const melds = [0,3,6].map(i => ({type:'pon',tiles:full.slice(i,i+3),open:true}));
  const r = scoreHand({hand:full.slice(9),melds, winTile:full.at(-1),seatWind:1});
  assert.deepEqual(r.yaku, [{name:'对对和',han:3}, {name:'普通型',han:1}]);
  assert.equal(r.han,4); assert.equal(r.fu,40); assert.equal(r.limit,'满贯');
  const sample = score('23m456p678s11s567m1m',{riichi:2});
  assert.equal(sample.fu,30); assert.equal(sample.han,4); assert.equal(sample.ron,8000);
  const closed = tiles('123m456p678s11s567m');
  closed[4] = 52;
  const d = scoreHand({hand:closed,winTile:closed.at(-1),riichi:1, doraIndicators:tiles('4p'),uraIndicators:tiles('4p')});
  for (const label of ['宝牌','里宝牌','赤宝牌']) assert.ok(names(d).includes(label));
});

test('riichi kan requires the fourth copy drawn and identical waits, even if the interpretation changes', () => {
  const hand = tiles('111z123m456p78s22p1z');
  assert.ok(canRiichiKan(hand, [], hand.at(-1)));
  assert.equal(canRiichiKan(hand, [], hand.at(-2)),false);
  const reinterpreted = tiles('111222333m123p1s1m');
  assert.ok(canRiichiKan(reinterpreted, [], reinterpreted.at(-1)));
  const changedWait = tiles('11123m123p123s22z1m');
  assert.equal(canRiichiKan(changedWait, [], changedWait.at(-1)),false);
});

test('room switches independently control ippatsu, red fives and kiriage', () => {
  const full = tiles('23m456p678s11s567m1m');
  full[3] = 52;
  const options = {hand:full, winTile:full.at(-1), seatWind:1, riichi:1, ippatsu:true};
  assert.ok(names(scoreHand(options)).includes('一发'));
  assert.ok(names(scoreHand(options)).includes('赤宝牌'));
  const redOff = scoreHand({...options, rules:{redFives:false}});
  assert.equal(redOff.han,4); assert.equal(redOff.ron,8000);
  assert.ok(names(redOff).includes('一发')); assert.ok(!names(redOff).includes('赤宝牌'));
  const single = scoreHand({...options,rules:{ippatsu:false,kiriageMangan:false}});
  assert.ok(!names(single).includes('一发')); assert.ok(names(single).includes('赤宝牌'));
  assert.equal(single.han,4); assert.equal(single.fu,30); assert.equal(single.ron,7700);
  const natural = scoreHand({...options,rules:{kiriageMangan:false}});
  assert.equal(natural.han,5); assert.equal(natural.ron,8000);
});

test('rooms can disable open tanyao without disabling closed tanyao or structural tenpai', () => {
  const full = tiles('456s234m678p55s234s');
  const melds = [{type:'chi', tiles:full.slice(0,3), open:true}];
  const open = {hand:full.slice(3), melds, winTile:full.at(-1)};
  assert.ok(names(scoreHand(open)).includes('断幺九'));
  assert.equal(scoreHand({...open, rules:{openTanyao:false}}),null);
  assert.deepEqual(waits(open.hand.slice(0,-1), melds),[18,21]);
  assert.ok(names(scoreHand({hand:full, winTile:full.at(-1), rules:{openTanyao:false}})).includes('断幺九'));
});

test('no-atozuke checks every wait on the pre-win open hand and excludes incidental yaku', () => {
  const full = tiles('456s234m678p55s234s');
  const melds = [{type:'chi', tiles:full.slice(0,3), open:true}];
  const open = {hand:full.slice(3), melds, winTile:full.at(-1)};
  assert.ok(scoreHand(open));
  assert.equal(scoreHand({...open, rules:{atozuke:false}}),null);
  assert.equal(scoreHand({...open, lastTile:true, tsumo:true, rules:{atozuke:false}}),null);
  const secured = tiles('555z234m678p55s234s');
  const confirmed = {hand:secured.slice(3), melds:[{type:'pon', tiles:secured.slice(0,3),open:true}],winTile:secured.at(-1)};
  assert.ok(scoreHand({...confirmed,rules:{atozuke:false}}));
  const orphan = tiles('123z19m19p19s44567z');
  assert.equal(scoreHand({hand:orphan.slice(3),melds:[{type:'chi',tiles:orphan.slice(0,3),open:true}],winTile:orphan.at(-1),rules:{atozuke:false}}).limit,'跳满');
});

test('counted yakuman remains independent of regular yakuman, doubling and stacking', () => {
  const ctx = {tsumo:true,riichi:2,ippatsu:true,doraIndicators:tiles('111p'),rules:{countedYakuman:true,stackYakuman:false}};
  const high = score('23423445667822p',ctx);
  assert.ok(high.han >= 13); assert.equal(high.yakuman,0);
  assert.equal(high.limit,'累计役满'); assert.equal(high.basePoints,8000);
  const both = score('11122233344455z', {tsumo:true,seatWind:0,firstTurn:true,rules:{doubleYakuman:true}});
  assert.equal(both.yakuman,6); assert.equal(both.basePoints,48000);
  const one = score('11122233344455z', {tsumo:true,seatWind:0,firstTurn:true,rules:{doubleYakuman:true,stackYakuman:false}});
  assert.deepEqual(one.yaku,[{name:'大四喜',han:0,yakuman:2}]);
  const simple = score('11122233344455z',{tsumo:true,seatWind:0,firstTurn:true,rules:{stackYakuman:false}});
  assert.equal(simple.yakuman,1);
  const alternate = score('22233344455566p',{tsumo:true,riichi:1,doraIndicators:tiles('111p'),rules:{countedYakuman:true}});
  assert.deepEqual(names(alternate), ['四暗刻']);
});

test('double yakuman distinguish natural waits, including rotated nine gates and heavenly hand', () => {
  const double = {rules:{doubleYakuman:true}};
  const pure = score('1233344456789s5s',double);
  assert.deepEqual(names(pure),['纯正九莲宝灯']); assert.equal(pure.yakuman,2);
  const single = score('1233344455678s9s',double);
  assert.deepEqual(names(single),['九莲宝灯']); assert.equal(single.yakuman,1);
  const thirteen = score('19m19p19s1234567z1m',double);
  assert.deepEqual(names(thirteen),['国士无双十三面']); assert.equal(thirteen.yakuman,2);
  assert.deepEqual(thirteen.winningGroup,{type:'orphans',kinds:[0],wait:'thirteenSided'});
  const missing = score('119m19p19s123456z7z',double);
  assert.deepEqual(names(missing),['国士无双']); assert.equal(missing.yakuman,1);
  const heaven = score('119m19p19s123456z7z',{...double,seatWind:0,tsumo:true,firstTurn:true});
  assert.deepEqual(names(heaven),['天和','国士无双十三面']); assert.equal(heaven.yakuman,3);
  assert.deepEqual(heaven.winningGroup,{type:'orphans',kinds:[33],wait:'singleMissing'});
  const concealed = score('111m555p222s777z44s',double);
  assert.deepEqual(names(concealed),['四暗刻单骑']); assert.equal(concealed.yakuman,2);
  const shanpon = score('111m555p222s44s777z',{...double,tsumo:true});
  assert.deepEqual(names(shanpon),['四暗刻']); assert.equal(shanpon.yakuman,1);
  assert.deepEqual(shanpon.winningGroup,{type:'pon',kinds:[33,33,33],wait:'shanpon'});
});
