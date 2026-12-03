import { DEFAULT_RULES, normalizeRules } from '../public/ruleset.mjs';

// Physical tile ids are 4 * kind + copy. Kinds are 1–9m, 1–9p, 1–9s, E/S/W/N, white/green/red.
const kindOf = id => Math.floor(id / 4);
const allKinds = Array.from({length: 34}, (_, i) => i);
const orphans = [0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33];
const greens = new Set([19, 20, 21, 23, 25, 32]);
const redIds = new Set([16, 52, 88]);
const dragons = ['白', '发', '中'];
const winds = ['东', '南', '西', '北'];
const isTerminal = k => k < 27 && (k % 9 === 0 || k % 9 === 8);
const isOutside = k => k >= 27 || isTerminal(k);
const run = (base, size, start) => [0, 1, 2].map(offset => base + (start + offset) % size);
const chiGroups = [];
for (const [base, size] of [[0,9], [9,9], [18,9], [27,4], [31,3]]) {
  const starts = size === 3 ? 1 : size;
  for (let start = 0; start < starts; start++) {
    chiGroups.push({type: 'chi', base, start, kinds: run(base, size, start), ordinary: base < 27 && start < 7});
  }
}
const ponGroups = allKinds.map(k => ({type: 'pon', kinds: [k,k,k], ordinary: true}));
const withKind = allKinds.map(k => [ponGroups[k], ...chiGroups.filter(g => g.kinds.includes(k))]);

function countKinds(ids) {
  const counts = new Uint8Array(34);
  for (const id of ids) counts[kindOf(id)]++;
  return counts;
}

function validateTiles(ids) {
  return ids.every(id => Number.isInteger(id) && id >= 0 && id < 136) && new Set(ids).size === ids.length;
}

function parseMeld(meld) {
  if (!meld || !Array.isArray(meld.tiles)) return null;
  const kinds = meld.tiles.map(kindOf);
  const k = kinds[0];
  if (meld.type === 'chi' && kinds.length === 3) {
    const match = chiGroups.find(g => g.kinds.every(v => kinds.includes(v)));
    return match ? {...match, open:true, fixed:true} : null;
  }
  if (meld.type === 'pon' && kinds.length === 3 && kinds.every(v => v === k)) return {...ponGroups[k], open:true, fixed:true};
  if (meld.type === 'kan' && kinds.length === 4 && kinds.every(v => v === k)) return {type:'kan', kinds, ordinary:true, open:meld.open !== false, fixed:true};
  return null;
}

function readHand(hand, melds, length) {
  if (!Array.isArray(hand) || !Array.isArray(melds) || melds.length > 4 || hand.length + 3 * melds.length !== length) return null;
  const sets = melds.map(parseMeld);
  if (sets.some(g => !g)) return null;
  const ids = [...hand, ...melds.flatMap(g => g.tiles)];
  if (!validateTiles(ids)) return null;
  return {sets, ids, closed:sets.every(g => !g.open), counts:countKinds(hand), all:countKinds(ids)};
}

function hasSevenPairs(counts) {
  return counts.filter(count => count === 2).length === 7;
}

function hasOrphans(counts) {
  return orphans.every(k => counts[k] > 0) && orphans.some(k => counts[k] === 2);
}

// Discover a structure by consuming a group containing the first remaining kind.
// Return true early when the caller needs only a structural wait.
function decompose(counts, onShape) {
  // Runs never cross the five families. Only the family holding the pair may
  // have a remainder of two, which rules out most candidates before recursion.
  let pairStart = -1, pairEnd = -1;
  for (const [start,end] of [[0,9],[9,18],[18,27],[27,31],[31,34]]) {
    let sum = 0;
    for (let i = start; i < end; i++) sum += counts[i];
    if (sum % 3 === 0) continue;
    if (sum % 3 !== 2 || pairStart !== -1) return false;
    pairStart = start;
    pairEnd = end;
  }
  if (pairStart < 0) return false;
  const groups = [];
  function takeGroups(pair) {
    const k = counts.findIndex(n => n > 0);
    if (k < 0) return onShape(pair, groups);
    for (const group of withKind[k]) {
      if (group.type === 'pon' ? counts[k] < 3 : !group.kinds.every(t => counts[t] > 0)) continue;
      for (const t of group.kinds) counts[t]--;
      groups.push(group);
      const done = takeGroups(pair);
      groups.pop();
      for (const t of group.kinds) counts[t]++;
      if (done) return true;
    }
    return false;
  }
  for (let pair = pairStart; pair < pairEnd; pair++) {
    if (counts[pair] < 2) continue;
    counts[pair] -= 2;
    const done = takeGroups(pair);
    counts[pair] += 2;
    if (done) return true;
  }
  return false;
}

/** Mahjong Soul allows a different decomposition after a riichi kan if the waits and their copy counts stay the same. */
export function canRiichiKan(hand, melds, drawnTile) {
  const state = readHand(hand, melds, 14);
  if (!state || !state.closed || !hand.includes(drawnTile)) return false;
  const quadKind = kindOf(drawnTile);
  if (state.counts[quadKind] !== 4) return false;
  const beforeHand = hand.filter(id => id !== drawnTile);
  const beforeWaits = waits(beforeHand, melds);
  if (!beforeWaits.length) return false;
  const kan = {type:'kan', tiles:hand.filter(id => kindOf(id) === quadKind), open:false};
  const afterWaits = waits(hand.filter(id => kindOf(id) !== quadKind), [...melds,kan]);
  // The only kind whose available copy count could change is the drawn kind.
  // All four copies are in the declared kan, so it cannot be in afterWaits.
  return beforeWaits.join(',') === afterWaits.join(',');
}

/** All physical pairs the player can consume to chi this discard, including a red/normal five choice. */
export function sequenceOptions(hand, discard) {
  const k = kindOf(discard);
  if (!withKind[k]) return [];
  const result = [];
  for (const group of withKind[k]) {
    if (group.type !== 'chi') continue;
    const [a,b] = group.kinds.filter(t => t !== k);
    for (const x of hand.filter(id => kindOf(id) === a)) {
      for (const y of hand.filter(id => kindOf(id) === b)) result.push([x,y]);
    }
  }
  return result;
}

// Kinds that could complete the two physical tiles exposed from hand in a chi or pon.
export function callCompletionKinds(tiles) {
  const [a,b] = tiles.map(kindOf);
  if (a === b) return [a];
  return withKind[a].filter(group => group.kinds.includes(b))
    .map(group => group.kinds.find(k => k !== a && k !== b));
}

function completeShape(state) {
  return (!state.sets.some(g => g.type === 'kan') && hasOrphans(state.all)) ||
    (!state.sets.length && hasSevenPairs(state.counts)) || decompose(state.counts, () => true);
}

/** True for structurally complete hands, including a no-yaku tile passed before one's next draw. */
export function isComplete(hand, melds = []) {
  const state = readHand(hand, melds, 14);
  return Boolean(state && completeShape(state));
}

/** Structural waits, in kinds (0..33). Yaku and remaining wall visibility do not affect furiten. */
export function waits(hand, melds = []) {
  const state = readHand(hand, melds, 13);
  if (!state) return [];
  const out = [];
  for (const k of allKinds) {
    if (state.all[k] === 4) continue;
    state.counts[k]++;
    state.all[k]++;
    if (completeShape(state)) out.push(k);
    state.counts[k]--;
    state.all[k]--;
  }
  return out;
}

function doraFrom(indicator) {
  const k = kindOf(indicator);
  if (k < 27) return k - k % 9 + (k % 9 + 1) % 9;
  const base = k < 31 ? 27 : 31;
  return base + (k - base + 1) % (k < 31 ? 4 : 3);
}

function nineGates(counts, winningKind) {
  let strength = 0;
  for (const base of [0,9,18]) {
    const suit = counts.slice(base, base + 9);
    if (suit.includes(0)) continue;
    // The two triple endpoints on a nine-tile circle are neighbours.
    for (let i = 0; i < 9; i++) {
      const previous = (i + 8) % 9;
      if (suit[i] < 3 || suit[previous] < 3) continue;
      strength = 1;
      const rank = winningKind - base;
      if (rank >= 0 && rank < 9 && suit[rank] > (rank === i || rank === previous ? 3 : 1)) return 2;
    }
  }
  return strength;
}

function add(list, name, han) { list.push({name, han}); }
function addYakuman(list, name, multiple = 1) { list.push({name, han:0, yakuman:multiple}); }

function tileYaku(state, ctx) {
  const yaku = [], top = [];
  const kinds = allKinds.filter(k => state.all[k]);
  const suits = new Set(kinds.filter(k => k < 27).map(k => Math.floor(k/9)));
  const honors = kinds.some(k => k >= 27);
  if (ctx.tsumo && ctx.firstTurn && state.closed) addYakuman(top, ctx.seatWind === 0 ? '天和' : '地和');
  if (kinds.every(k => k >= 27)) addYakuman(top, '字一色');
  if (kinds.every(isTerminal)) addYakuman(top, '清老头');
  if (kinds.every(k => greens.has(k))) addYakuman(top, '绿一色');
  const gates = !state.sets.length && nineGates(state.counts, kindOf(ctx.winTile));
  if (gates) {
    const pure = ctx.rules.doubleYakuman && (gates === 2 || ctx.heavenly);
    addYakuman(top, pure ? '纯正九莲宝灯' : '九莲宝灯', pure ? 2 : 1);
  }
  if (ctx.riichi && state.closed) {
    add(yaku, ctx.riichi === 2 ? '两立直' : '立直', ctx.riichi === 2 ? 2 : 1);
    if (ctx.ippatsu && ctx.rules.ippatsu) add(yaku, '一发', 1);
  }
  if (ctx.tsumo && state.closed) add(yaku, '门前清自摸和', 1);
  if (ctx.tsumo && ctx.rinshan) add(yaku, '岭上开花', 1);
  if (!ctx.tsumo && ctx.chankan) add(yaku, '抢杠', 1);
  if (ctx.lastTile && !ctx.rinshan && !ctx.chankan) add(yaku, ctx.tsumo ? '海底摸月' : '河底捞鱼', 1);
  if ((state.closed || ctx.rules.openTanyao) && kinds.every(k => !isOutside(k))) add(yaku, '断幺九', 1);
  if (suits.size === 3 && kinds.some(k => k >= 27 && k <= 30) && kinds.some(k => k >= 31)) add(yaku, '五门齐', 1);
  if (suits.size === 1) {
    if (honors) add(yaku, '混一色', state.closed ? 3 : 2);
    else add(yaku, '清一色', state.closed ? 6 : 5);
  }
  const honroutou = honors && suits.size > 0 && kinds.every(isOutside);
  return {yaku, top, honroutou};
}

function bonusYaku(state, ctx) {
  const yaku = [];
  const dora = ctx.doraIndicators.reduce((n,id) => n + state.all[doraFrom(id)], 0);
  const ura = ctx.riichi && state.closed ? ctx.uraIndicators.reduce((n,id) => n + state.all[doraFrom(id)], 0) : 0;
  const red = ctx.rules.redFives ? state.ids.filter(id => redIds.has(id)).length : 0;
  if (dora) add(yaku, '宝牌', dora);
  if (red) add(yaku, '赤宝牌', red);
  if (ura) add(yaku, '里宝牌', ura);
  return yaku;
}

function resultFor(yaku, fu, ctx, winningGroup) {
  const {seatWind,rules} = ctx;
  if (!rules.stackYakuman && yaku.length > 1 && yaku.every(y => y.yakuman)) {
    const strongest = Math.max(...yaku.map(y => y.yakuman));
    const choices = yaku.filter(y => y.yakuman === strongest);
    // Keep a liable yakuman identifiable when two equally valued yakuman overlap.
    yaku = [choices.find(y => y.name === '大四喜' || y.name === '大三元') ?? choices[0]];
  }
  const yakuman = yaku.reduce((n,y) => n + (y.yakuman || 0), 0);
  const han = yaku.reduce((n,y) => n + y.han, 0);
  let basePoints, limit = '';
  if (yakuman) {
    basePoints = yakuman * 8000;
    limit = yakuman === 1 ? '役满' : `${yakuman}倍役满`;
    fu = 0;
  } else if (rules.countedYakuman && han >= 13) { basePoints = 8000; limit = '累计役满'; }
  else if (han >= 11) { basePoints = 6000; limit = '三倍满'; }
  else if (han >= 8) { basePoints = 4000; limit = '倍满'; }
  else if (han >= 6) { basePoints = 3000; limit = '跳满'; }
  else {
    basePoints = fu * 2 ** (han + 2);
    if (han >= 5 || basePoints >= 2000 || (rules.kiriageMangan && basePoints === 1920)) { basePoints = 2000; limit = '满贯'; }
  }
  const pay = factor => Math.ceil(basePoints * factor / 100) * 100;
  return {han, fu, yakuman, yaku, basePoints, limit, ron:pay(seatWind === 0 ? 6 : 4), tsumoDealer:pay(2), tsumoOther:pay(seatWind === 0 ? 2 : 1), winningGroup};
}

function outsideYaku(sets, pair, state, yaku) {
  if (!isOutside(pair) || !sets.every(g => g.kinds.some(isOutside))) return;
  if (!sets.some(g => g.type === 'chi')) return;
  if (!state.closed) return;
  const hasHonor = state.all.slice(27).some(n => n > 0);
  add(yaku, hasHonor ? '混全带幺九' : '纯全带幺九', 1);
}

function sequenceYaku(sequences, closed, yaku) {
  const duplicates = new Map();
  const starts = [new Set(), new Set(), new Set()];
  for (const g of sequences) {
    const key = g.base + g.start;
    duplicates.set(key, (duplicates.get(key) || 0) + 1);
    if (g.base < 27) starts[g.base / 9].add(g.start);
  }
  const doubleSequences = [...duplicates.values()].reduce((n,v) => n + Math.floor(v/2), 0);
  if (closed && doubleSequences) add(yaku, doubleSequences === 2 ? '二杯口' : '一杯口', doubleSequences === 2 ? 3 : 1);
  if ([...starts[0]].some(s => starts[1].has(s) && starts[2].has(s))) add(yaku,'三色同顺',closed ? 2 : 1);
  if (starts.some(group => [...group].some(s => group.has((s+3)%9) && group.has((s+6)%9)))) add(yaku, '一气通贯', closed ? 2 : 1);
}

function tripletYaku(triplets, pair, concealedCount, tanki, ctx, yaku, top) {
  const kinds = new Set(triplets.map(g => g.kinds[0]));
  const bigDragons = [31,32,33].filter(k => kinds.has(k)).length;
  const bigWinds = [27,28,29,30].filter(k => kinds.has(k)).length;
  if (bigDragons === 3) addYakuman(top, '大三元');
  if (bigWinds === 4) addYakuman(top, '大四喜', ctx.rules.doubleYakuman ? 2 : 1);
  if (bigWinds === 3 && pair >= 27 && pair <= 30) addYakuman(top, '小四喜');
  if (concealedCount === 4) {
    const double = ctx.rules.doubleYakuman && (tanki || ctx.heavenly);
    addYakuman(top, double ? '四暗刻单骑' : '四暗刻', double ? 2 : 1);
  }
  const kans = triplets.filter(g => g.type === 'kan').length;
  if (kans === 4) addYakuman(top, '四杠子');
  if (bigDragons === 2 && pair >= 31) add(yaku, '小三元', 2);
  if (triplets.length === 4) add(yaku, '对对和', 3);
  if (concealedCount === 3) add(yaku, '三暗刻', 2);
  if (kans === 3) add(yaku, '三杠子', 2);
  if (allKinds.slice(0,9).some(k => kinds.has(k) && kinds.has(k+9) && kinds.has(k+18))) add(yaku, '三色同刻', 2);
  for (const k of [31,32,33]) if (kinds.has(k)) add(yaku, `役牌·${dragons[k-31]}`, 1);
  if (kinds.has(27 + ctx.seatWind)) add(yaku, `自风·${winds[ctx.seatWind]}`, 1);
  if (kinds.has(27 + ctx.roundWind)) add(yaku, `场风·${winds[ctx.roundWind]}`, 1);
}

function winningPlacement(group, winningKind) {
  if (!group) return {type:'pair', kinds:[winningKind, winningKind], wait:'tanki'};
  const kinds = [...group.kinds];
  if (group.type === 'pon') return {type:'pon', kinds, wait:'shanpon'};
  // Rotate this ring so the displayed dragon sequence shows the two-sided placement being scored.
  if (group.base === 31 && kinds[1] === winningKind) kinds.unshift(kinds.pop());
  return {type:'chi', kinds, wait:kinds[1] === winningKind ? 'kanchan' : 'ryanmen'};
}

function scoreShape(sets, pair, winningIndex, placement, ordinary, state, ctx, common, bonus) {
  const waitFu = ['tanki','kanchan','penchan'].includes(placement.wait) ? 2 : 0;
  const sequences = sets.filter(g => g.type === 'chi');
  const pairFu = (pair >= 31 ? 2 : 0) + (pair === 27 + ctx.seatWind ? 2 : 0) + (pair === 27 + ctx.roundWind ? 2 : 0);
  const pinfu = state.closed && sequences.length === 4 && !pairFu && !waitFu;
  const yaku = [...common.yaku], top = [...common.top];
  if (pinfu) add(yaku, '平和', 1);
  sequenceYaku(sequences, state.closed, yaku);
  // An honor run can satisfy chanta even when the whole hand is terminals and honors.
  outsideYaku(sets, pair, state, yaku);
  if (common.honroutou) add(yaku, '混老头', 2);
  let setFu = 0, concealedCount = 0;
  for (let i = 0; i < sets.length; i++) {
    const g = sets[i];
    if (g.type === 'chi') continue;
    const exposed = g.open || (!ctx.tsumo && i === winningIndex);
    if (!exposed) concealedCount++;
    setFu += 2 * (g.type === 'kan' ? 4 : 1) * (isOutside(g.kinds[0]) ? 2 : 1) * (exposed ? 1 : 2);
  }
  tripletYaku(sets.filter(g => g.type !== 'chi'), pair, concealedCount, winningIndex === -1, ctx, yaku, top);
  if (top.length) return resultFor(top, 0, ctx, placement);
  if (!yaku.length && (!state.closed || !ordinary)) return null;
  if (ordinary) add(yaku, '普通型', 1);
  let fu = 20 + pairFu + setFu + waitFu;
  if (state.closed && !ctx.tsumo) fu += 10;
  if (ctx.tsumo && !pinfu) fu += 2;
  if (!ctx.tsumo && !state.closed && fu === 20) fu = 30;
  return resultFor([...yaku, ...bonus], Math.ceil(fu / 10) * 10, ctx, placement);
}

function scoreComplete(state, ctx) {
  const common = tileYaku(state, ctx);
  const bonus = bonusYaku(state, ctx);
  let best = null;
  function consider(score) {
    if (!score) return;
    if (best) {
      // Prefer a natural yakuman to an equally paying counted yakuman.
      const field = ['basePoints', 'yakuman', 'han', 'fu'].find(key => score[key] !== best[key]);
      if (!field || score[field] < best[field]) return;
    }
    best = score;
  }
  if (state.ids.length === 14 && hasOrphans(state.all)) {
    const kind = kindOf(ctx.winTile);
    const placement = {type:'orphans', kinds:[kind], wait:state.all[kind] === 2 ? 'thirteenSided' : 'singleMissing'};
    if (state.closed) {
      const top = [...common.top];
      const thirteen = ctx.rules.doubleYakuman && (state.all[kindOf(ctx.winTile)] === 2 || ctx.heavenly);
      addYakuman(top, thirteen ? '国士无双十三面' : '国士无双', thirteen ? 2 : 1);
      consider(resultFor(top, 0, ctx, placement));
    } else {
      consider(resultFor([{name:'国士无双（副露）',han:6}], 0, ctx, placement));
    }
  }
  if (!state.sets.length && hasSevenPairs(state.counts)) {
    const yaku = [...common.yaku];
    add(yaku, '七对子', 3);
    add(yaku, '普通型', 1);
    if (common.honroutou) add(yaku, '混老头', 2);
    consider(resultFor(common.top.length ? common.top : [...yaku, ...bonus], 25, ctx, winningPlacement(null, kindOf(ctx.winTile))));
  }
  decompose(state.counts, (pair, groups) => {
    const sets = [...state.sets, ...groups];
    const ordinary = sets.every(g => g.ordinary);
    const k = kindOf(ctx.winTile);
    function considerPlacement(i) {
      const group = sets[i];
      const placement = winningPlacement(group, k);
      const ordinaryEdge = ordinary && group?.type === 'chi' &&
        ((group.start === 0 && k === group.kinds[2]) || (group.start === 6 && k === group.kinds[0]));
      // 12 winning on 3 (or 89 on 7) is an edge wait under ordinary rules.
      // Its two-sided interpretation relies on the circle and cannot earn ordinary.
      if (ordinaryEdge) {
        const edge = {...placement, wait:'penchan'};
        consider(scoreShape(sets, pair, i, edge, true, state, ctx, common, bonus));
      }
      consider(scoreShape(sets, pair, i, placement, ordinary && !ordinaryEdge, state, ctx, common, bonus));
    }
    if (pair === k) considerPlacement(-1);
    for (let i = state.sets.length; i < sets.length; i++) {
      if (sets[i].kinds.includes(k)) considerPlacement(i);
    }
    return false;
  });
  return best;
}

// In a no-atozuke room every structural wait in an open hand must offer a
// permanent yaku, including on ron. A different permanent yaku may qualify each wait.
function hasYakuOnEveryWait(ctx) {
  const before = ctx.hand.filter(id => id !== ctx.winTile);
  const occupied = new Set([...before, ...ctx.melds.flatMap(m => m.tiles)]);
  const neutral = {...ctx, tsumo:false, riichi:0, heavenly:false, ippatsu:false,
    firstTurn:false, rinshan:false, chankan:false, lastTile:false, doraIndicators:[], uraIndicators:[]};
  return waits(before, ctx.melds).every(kind => {
    let tile = kind * 4;
    while (occupied.has(tile)) tile++;
    const hand = [...before, tile];
    return Boolean(scoreComplete(readHand(hand, ctx.melds, 14), {...neutral, hand, winTile:tile}));
  });
}

/** Score each legal decomposition and placement of the winning tile, then choose the highest payment. */
export function scoreHand(options) {
  const ctx = {melds:[], tsumo:false, seatWind:0, roundWind:0, riichi:0, doraIndicators:[], uraIndicators:[], ...options};
  ctx.rules = options.rules ? normalizeRules(options.rules) : DEFAULT_RULES;
  ctx.heavenly = ctx.firstTurn && ctx.tsumo && ctx.seatWind === 0;
  const state = readHand(ctx.hand, ctx.melds, 14);
  if (!state || !ctx.hand.includes(ctx.winTile)) return null;
  const result = scoreComplete(state, ctx);
  if (result && !state.closed && !ctx.rules.atozuke && !hasYakuOnEveryWait(ctx)) return null;
  return result;
}
