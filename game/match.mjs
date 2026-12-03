import { normalizeRules, DEFAULT_RULES } from '../public/ruleset.mjs';
import { DEFAULT_HAND_CONTROLS } from '../public/hand-controls.mjs';
import { leadingSeat, planHandEnd } from './round-rules.mjs';
import { callCompletionKinds, canRiichiKan, isComplete, scoreHand, sequenceOptions, waits } from './scoring.mjs';

const SEATS = [0, 1, 2, 3];
const RED = new Set([16, 52, 88]);
const kind = tile => Math.floor(tile / 4);
const wind = (state, seat) => (seat - state.dealer + 4) % 4;
const remaining = state => state.liveEnd - state.cursor;
const sorted = tiles => [...tiles].sort((a, b) => a - b);
const without = (tiles, removed) => tiles.filter(tile => !removed.includes(tile));
const snapshot = value => value == null ? value : JSON.parse(JSON.stringify(value));
const turnCache = new WeakMap();
const rulesOf = state => state.rules ?? DEFAULT_RULES;
const outside = k => k >= 27 || k % 9 === 0 || k % 9 === 8;
const abortTitles = { nineTerminals: '九种九牌', fourWinds: '四风连打', fourRiichi: '四家立直', fourKans: '四杠散了' };

function verifyWall(wall) {
  if (!Array.isArray(wall) || wall.length !== 136 || new Set(wall).size !== 136 ||
      wall.some(tile => !Number.isInteger(tile) || tile < 0 || tile > 135)) {
    throw new Error('牌山必须恰好包含 136 张不同的实体牌');
  }
}

function declaredKans(state) {
  // Older in-progress saves only counted replacement draws. A pending added kan
  // has already been declared; an old, settled hand keeps its recorded outcome.
  return state.declaredKans ?? (state.kans + (state.pending?.chankan ? 1 : 0));
}

function indicators(state, ura = false) {
  const rules = rulesOf(state);
  const first = ura ? 131 : 130;
  const tiles = (ura ? rules.uraDora : rules.dora) ? [state.wall[first]] : [];
  if (ura ? rules.kanUraDora : rules.kanDora) {
    const count = rules.kanTiming === 'completion' ? state.kans : declaredKans(state);
    for (let i = 1; i <= count; i++) tiles.push(state.wall[first - 2 * i]);
  }
  return tiles;
}

function startHand(state, wall, commitment) {
  verifyWall(wall);
  Object.assign(state, {
    wall: [...wall], commitment: commitment ?? null, cursor: 0, liveEnd: 122, kans: 0, declaredKans: 0,
    turn: state.dealer, phase: 'turn', lastDiscard: null, pending: null, called: false,
    log: [], result: null, startPoints: state.players.map(p => p.points)
  });
  for (const p of state.players) {
    delete p.rackOrder;
    delete p.forbidden;
    Object.assign(p, {
      hand: [], drawnTile: null, melds: [], discards: [], riichi: 0, ippatsu: false,
      tempFuriten: false, riichiFuriten: false, rinshan: false,
      controls: {...DEFAULT_HAND_CONTROLS, autoSort:p.controls?.autoSort ?? DEFAULT_HAND_CONTROLS.autoSort}
    });
  }
  for (const packet of [4, 4, 4, 1]) {
    for (let offset = 0; offset < 4; offset++) {
      const seat = (state.dealer + offset) % 4;
      state.players[seat].hand.push(...wall.slice(state.cursor, state.cursor + packet));
      state.cursor += packet;
    }
  }
  state.log.push({ type: 'deal', dealer: state.dealer, hands: state.players.map(p => [...p.hand]) });
  draw(state, state.dealer);
  turnCache.delete(state);
  return state;
}

export function createMatch({ wall, commitment, mode = 'south', names, bots, autoSortBySeat, dealer = 0, rules = {} } = {}) {
  if (!['east', 'south'].includes(mode)) throw new Error('未知的场次');
  if (!SEATS.includes(dealer)) throw new Error('无效的起庄座次');
  return startHand({
    mode, rules: normalizeRules(rules), dealer, firstDealer: dealer, roundWind: 0, handNumber: 1, riichiSticks: 0, honba: 0,
    players: SEATS.map(seat => ({
      name: String(names?.[seat] ?? ['我', '南家', '西家', '北家'][seat]),
      bot: bots?.[seat] ?? (seat !== 0), points: 25000,
      controls: {autoSort:autoSortBySeat?.[seat] ?? DEFAULT_HAND_CONTROLS.autoSort}
    }))
  }, wall, commitment);
}

function draw(state, seat, rinshan = false) {
  const player = state.players[seat];
  const tile = rinshan ? state.wall[136 - state.kans] : state.wall[state.cursor++];
  player.hand.push(tile);
  Object.assign(player, { drawnTile: tile, tempFuriten: false, rinshan });
  state.phase = 'turn';
  state.turn = seat;
  state.log.push({ type: rinshan ? 'rinshan' : 'draw', seat, tile });
}

function winScore(state, seat, tile, tsumo, chankan = false) {
  const p = state.players[seat];
  if (tile == null) return null;
  return scoreHand({
    rules: rulesOf(state), hand: tsumo ? p.hand : [...p.hand, tile], melds: p.melds, winTile: tile, tsumo,
    seatWind: wind(state, seat), roundWind: state.roundWind, riichi: p.riichi,
    ippatsu: rulesOf(state).ippatsu && p.ippatsu, rinshan: tsumo && p.rinshan, chankan,
    lastTile: !chankan && remaining(state) === 0 && !(tsumo && p.rinshan),
    firstTurn: tsumo && !state.called && p.discards.length === 0,
    doraIndicators: indicators(state), uraIndicators: p.riichi ? indicators(state, true) : []
  });
}

function wallCanKan(state) { return state.kans < 4 && remaining(state) > 0; }

function turnActions(state) {
  if (turnCache.has(state)) return turnCache.get(state);
  const p = state.players[state.turn];
  const actions = [];
  const rules = rulesOf(state);
  const canRiichi = !p.riichi && p.melds.every(m => !m.open) && p.drawnTile != null &&
    (rules.lowPointRiichi || p.points >= 1000) && (rules.lastTurnRiichi || remaining(state) >= 4);
  if (rules.abortiveDraws && !state.called && !p.discards.length && p.drawnTile != null &&
      new Set(p.hand.map(kind).filter(outside)).size >= 9) actions.push({ type: 'abortNine' });
  const ready = new Map();
  const call = p.drawnTile == null ? state.log.at(-1) : null;
  let forbidden = call && (call.type === 'chi' || call.type === 'pon') ? callCompletionKinds(call.tiles) : [];
  // An older hand may already have committed a call that leaves no discard
  // under the corrected wind rule. Finish that one discard under its saved ruling.
  if (p.forbidden?.length && forbidden.length && !p.hand.some(tile => !forbidden.includes(kind(tile)))) {
    forbidden = p.forbidden;
  }
  for (const tile of p.hand) {
    if (forbidden.includes(kind(tile)) || (p.riichi && tile !== p.drawnTile)) continue;
    actions.push({ type: 'discard', tile });
    if (!canRiichi) continue;
    const k = kind(tile);
    if (!ready.has(k)) ready.set(k, waits(without(p.hand, [tile]), p.melds).length > 0);
    if (ready.get(k)) actions.push({ type: 'riichi', tile });
  }
  if (p.drawnTile != null && winScore(state, state.turn, p.drawnTile, true)) {
    actions.push({ type: 'tsumo' });
  }
  if (p.drawnTile != null && wallCanKan(state)) {
    for (const k of new Set(p.hand.map(kind))) {
      const tiles = sorted(p.hand.filter(tile => kind(tile) === k));
      if (tiles.length === 4 && (!p.riichi || canRiichiKan(p.hand, p.melds, p.drawnTile) && k === kind(p.drawnTile))) {
        actions.push({ type: 'ankan', tiles });
      }
      if (!p.riichi && p.melds.some(m => m.type === 'pon' && kind(m.tiles[0]) === k)) {
        for (const tile of tiles) actions.push({ type: 'kakan', tiles: [tile] });
      }
    }
  }
  turnCache.set(state, actions);
  return actions;
}

// Identical plain copies are interchangeable. Keep choices involving an aka five distinct.
function equivalentKey(tiles, redFives) {
  return sorted(tiles).map(tile => kind(tile) + (redFives && RED.has(tile) ? 'r' : 'n')).join(',');
}

function pairs(tiles) {
  return tiles.flatMap((tile, i) => tiles.slice(i + 1).map(other => [tile, other]));
}

function canDiscardAfterCall(hand, tiles) {
  const forbidden = callCompletionKinds(tiles);
  return hand.some(tile => !tiles.includes(tile) && !forbidden.includes(kind(tile)));
}

function fourKanDraw(state) {
  return rulesOf(state).abortiveDraws && state.kans === 4 &&
    state.players.filter(p => p.melds.some(m => m.type === 'kan')).length > 1;
}

function canRobConcealedKan(player, tile) {
  if (player.melds.length) return false;
  const kinds = new Set([...player.hand, tile].map(kind));
  return player.hand.length === 13 && kinds.size === 13 && [...kinds].every(outside);
}

function claimOptions(state, seat, from, tile, chankan, ankan) {
  const p = state.players[seat], k = kind(tile);
  const actions = [];
  if (ankan && !canRobConcealedKan(p, tile)) return actions;
  if (!p.tempFuriten && !p.riichiFuriten && isComplete([...p.hand, tile], p.melds)) {
    const waiting = waits(p.hand, p.melds);
    if (!p.discards.some(d => waiting.includes(kind(d.tile))) && winScore(state, seat, tile, false, chankan)) {
      actions.push({ type: 'ron' });
    } else {
      // Even a structurally winning tile without a yaku causes same-turn furiten.
      p.tempFuriten = true;
      if (p.riichi) p.riichiFuriten = true;
    }
  }
  if (!p.riichi && !chankan && remaining(state) > 0 && !fourKanDraw(state)) {
    const copies = p.hand.filter(id => kind(id) === k);
    const seen = new Set();
    function offer(type, tiles) {
      const key = type + equivalentKey(tiles, rulesOf(state).redFives);
      if (seen.has(key)) return;
      seen.add(key);
      if (type !== 'kan' && !canDiscardAfterCall(p.hand, tiles)) return;
      actions.push({ type, tiles: sorted(tiles) });
    }
    for (const pair of pairs(copies)) offer('pon', pair);
    if (copies.length === 3 && wallCanKan(state)) offer('kan', copies);
    if ((from + 1) % 4 === seat) {
      for (const pair of sequenceOptions(p.hand, tile)) offer('chi', pair);
    }
  }
  if (actions.length) actions.push({ type: 'pass' });
  return actions;
}

function beginClaims(state, from, tile, { declare = 0, chankan = false, ankan = false } = {}) {
  const options = SEATS.map(seat => seat === from ? [] : claimOptions(state, seat, from, tile, chankan, ankan));
  state.pending = { from, tile, declare, chankan, ankan, options, replies: [null, null, null, null], kuikaeChecked:true };
  state.phase = 'claim';
  resolveClaims(state);
}

function discard(state, seat, tile, declare) {
  const p = state.players[seat];
  const tsumogiri = tile === p.drawnTile;
  p.hand = without(p.hand, [tile]);
  p.drawnTile = null;
  delete p.forbidden;
  const riichi = declare && !p.discards.length && !state.called ? 2 : declare ? 1 : 0;
  p.discards.push({ tile, riichi: Boolean(riichi), called: false, tsumogiri });
  p.ippatsu = false;
  p.rinshan = false;
  state.lastDiscard = { seat, tile };
  state.log.push({ type: declare ? 'riichi' : 'discard', seat, tile, tsumogiri });
  beginClaims(state, seat, tile, { declare: riichi });
}

function breakIppatsu(state) {
  state.called = true;
  for (const p of state.players) p.ippatsu = false;
}

function replacementDraw(state, seat) {
  state.kans++;
  state.liveEnd--;
  breakIppatsu(state);
  draw(state, seat, true);
}

function finishAnkan(state, seat, tile) {
  const p = state.players[seat];
  const tiles = sorted(p.hand.filter(t => kind(t) === kind(tile)));
  p.melds.push({ type: 'kan', tiles, open: false, from: seat });
  p.hand = without(p.hand, tiles);
  replacementDraw(state, seat);
}

function finishKakan(state, seat, tile) {
  const p = state.players[seat];
  const m = p.melds.find(m => m.type === 'pon' && kind(m.tiles[0]) === kind(tile));
  p.hand = without(p.hand, [tile]);
  m.type = 'kan';
  m.tiles = sorted([...m.tiles, tile]);
  m.addedTile = tile;
  replacementDraw(state, seat);
}

function applyCall(state, seat, { type, tiles }, from, tile) {
  const p = state.players[seat], meld = { type, tiles: sorted([...tiles, tile]), open: true, from, calledTile: tile };
  p.melds.push(meld);
  p.hand = without(p.hand, tiles);
  p.drawnTile = null;
  p.rinshan = false;
  state.players[from].discards.at(-1).called = true;
  state.log.push({ type, seat, from, tile, tiles });
  breakIppatsu(state);
  state.phase = 'turn';
  state.turn = seat;
  if (type === 'kan') {
    state.declaredKans++;
    replacementDraw(state, seat);
  }
}

function checkedClaims(state) {
  const pending = state.pending;
  if (!pending.kuikaeChecked) {
    // Older saves cached their offers and may already have a reply queued.
    // Preserve pass so a waiting decision can resolve by the usual path.
    for (const seat of SEATS) {
      const legal = action => !['chi', 'pon'].includes(action.type) || canDiscardAfterCall(state.players[seat].hand, action.tiles);
      pending.options[seat] = pending.options[seat].filter(legal);
      if (pending.replies[seat] && !legal(pending.replies[seat])) pending.replies[seat] = {type:'pass'};
    }
    pending.kuikaeChecked = true;
  }
  return pending;
}

function resolveClaims(state) {
  const { options, replies, from, tile, declare, chankan, ankan } = checkedClaims(state);
  const rules = rulesOf(state);
  const order = [1, 2, 3].map(i => (from + i) % 4);
  // A lower-priority chi must not hold up a confirmed ron or pon. A closer seat
  // with a possible ron still gets its full opportunity under head-bump rules.
  const priority = { ron: 3, kan: 2, pon: 2, chi: 1, pass: 0 };
  const strength = (action, position) => action && priority[action.type]
    ? 4 * priority[action.type] - position : 0;
  const strongestReply = Math.max(...order.map((seat, i) => strength(replies[seat], i)));
  if (!rules.headBump && order.some(seat => !replies[seat] && options[seat].some(a => a.type === 'ron'))) return;
  if (order.some((seat, i) => !replies[seat] && options[seat].some(a => strength(a, i) > strongestReply))) return;
  state.pending = null;
  const winners = order.filter(seat => replies[seat]?.type === 'ron');
  if (winners.length) return settleWins(state, rules.headBump ? winners.slice(0,1) : winners, from, tile, chankan);
  if (ankan) return finishAnkan(state, from, tile);
  if (chankan) return finishKakan(state, from, tile);
  if (declare) {
    const p = state.players[from];
    p.riichi = declare;
    p.ippatsu = rules.ippatsu;
    p.points -= 1000;
    state.riichiSticks++;
  }
  if (rules.abortiveDraws && state.players.every(p => p.riichi)) return settleAbort(state, from, 'fourRiichi');
  if (fourKanDraw(state)) return settleAbort(state, from, 'fourKans');
  const caller = order.find(seat => ['pon', 'kan'].includes(replies[seat]?.type))
    ?? order.find(seat => replies[seat]?.type === 'chi');
  if (caller != null) return applyCall(state, caller, replies[caller], from, tile);
  if (rules.abortiveDraws && !state.called && kind(tile) >= 27 && kind(tile) <= 30 &&
      state.players.every(p => p.discards.length === 1 && kind(p.discards[0].tile) === kind(tile))) {
    return settleAbort(state, from, 'fourWinds');
  }
  if (!remaining(state)) return settleDraw(state);
  draw(state, (from + 1) % 4);
}

function actionsFor(state, seat) {
  if (!SEATS.includes(seat)) return [];
  const player = state.players[seat];
  const controls = player.controls ?? DEFAULT_HAND_CONTROLS;
  if (state.phase === 'claim' && !state.pending.replies[seat]) {
    const offers = checkedClaims(state).options[seat];
    return controls.noCalls ? offers.filter(a => a.type === 'ron' || a.type === 'pass') : offers;
  }
  if (state.phase !== 'turn' || state.turn !== seat) return [];
  let choices = turnActions(state);
  if (controls.noCalls) choices = choices.filter(a => a.type !== 'kakan');
  if (controls.autoDiscard && player.drawnTile != null) {
    choices = choices.filter(a => a.type === 'tsumo' || a.type === 'ankan' || a.type === 'kakan' ||
      a.type === 'discard' && a.tile === player.drawnTile);
  }
  return choices;
}

// A timeout is an ordinary pass or discard, with the same furiten and
// kuikae checks as a click. After chi/pon there is no separate drawn tile.
export function timeoutAction(state, seat) {
  const choices = actionsFor(state, seat);
  if (state.phase === 'claim') return choices.find(a => a.type === 'pass');
  const legal = new Map(choices.filter(a => a.type === 'discard').map(a => [a.tile, a]));
  const player = state.players[seat];
  if (legal.has(player.drawnTile)) return legal.get(player.drawnTile);
  for (const tile of visibleHand(player).reverse()) {
    if (legal.has(tile)) return legal.get(tile);
  }
}

export function updateHandControls(state, seat, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('无效的牌桌开关');
  const keys = Object.keys(patch);
  if (!keys.length || keys.some(key => !Object.hasOwn(DEFAULT_HAND_CONTROLS, key) || typeof patch[key] !== 'boolean')) {
    throw new Error('无效的牌桌开关');
  }
  const player = state.players[seat];
  const current = player.controls ?? DEFAULT_HAND_CONTROLS;
  if (keys.every(key => current[key] === patch[key])) return false;
  if (Object.hasOwn(patch, 'autoSort') && patch.autoSort !== current.autoSort) setAutomaticSort(player, patch.autoSort);
  player.controls = {...current, ...patch};
  return true;
}

function matchesAction(expected, received) {
  if (!received || expected.type !== received.type || expected.tile !== received.tile) return false;
  if (expected.tiles) {
    if (!Array.isArray(received.tiles) || expected.tiles.length !== received.tiles.length) return false;
    const receivedTiles = sorted(received.tiles);
    return expected.tiles.every((tile, i) => tile === receivedTiles[i]);
  }
  return received.tiles == null;
}

export function applyAction(state, seat, action) {
  const accepted = actionsFor(state, seat).find(candidate => matchesAction(candidate, action));
  if (!accepted) throw new Error('当前不能执行这个操作');
  turnCache.delete(state);
  state.declaredKans = declaredKans(state);
  const p = state.players[seat];
  if (state.phase === 'claim') {
    const { options, replies } = state.pending;
    if (accepted.type !== 'ron' && options[seat].some(a => a.type === 'ron')) {
      p.tempFuriten = true;
      if (p.riichi) p.riichiFuriten = true;
    }
    replies[seat] = accepted;
    state.log.push({ type: 'reply', seat, action: accepted });
    resolveClaims(state);
  } else if (accepted.type === 'tsumo') {
    settleWins(state, [seat], seat, p.drawnTile);
  } else if (accepted.type === 'abortNine') {
    settleAbort(state, seat, 'nineTerminals');
  } else if (accepted.type === 'ankan') {
    state.declaredKans++;
    const tile = accepted.tiles.includes(p.drawnTile) ? p.drawnTile : accepted.tiles[0];
    state.log.push({ type: 'ankan', seat, tiles: accepted.tiles, tile });
    if (rulesOf(state).robAnkan) beginClaims(state, seat, tile, { chankan: true, ankan: true });
    else finishAnkan(state, seat, tile);
  } else if (accepted.type === 'kakan') {
    const tile = accepted.tiles[0];
    state.declaredKans++;
    state.log.push({ type: 'kakan', seat, tile });
    beginClaims(state, seat, tile, { chankan: true });
  } else {
    discard(state, seat, accepted.tile, accepted.type === 'riichi');
  }
  return state;
}

function liability(player, score) {
  for (const [name, start, end, needed] of [['大三元', 31, 33, 3], ['大四喜', 27, 30, 4]]) {
    const value = score.yaku.find(y => y.name === name)?.yakuman;
    if (!value) continue;
    const sets = player.melds.filter(m => m.type !== 'chi' && kind(m.tiles[0]) >= start && kind(m.tiles[0]) <= end);
    if (sets.length === needed && sets.at(-1).open) return { seat: sets.at(-1).from, value };
  }
  return null;
}

function settleWinner(state, seat, from, tile, chankan, honba) {
  const tsumo = seat === from, p = state.players[seat];
  const score = winScore(state, seat, tile, tsumo, chankan);
  const liable = liability(p, score);
  const pay = (who, amount) => { state.players[who].points -= amount; p.points += amount; };
  if (tsumo) {
    for (const other of SEATS.filter(other => other !== seat)) {
      const original = other === state.dealer ? score.tsumoDealer : score.tsumoOther;
      const covered = liable ? liable.value * (seat === state.dealer || other === state.dealer ? 16000 : 8000) : 0;
      pay(other, original - covered + (liable ? 0 : honba * 100));
      if (liable) pay(liable.seat, covered);
    }
  } else {
    const shared = liable ? liable.value * (seat === state.dealer ? 24000 : 16000) : 0;
    pay(from, score.ron - shared + (liable ? 0 : honba * 300));
    if (liable) pay(liable.seat, shared);
  }
  if (liable) pay(liable.seat, honba * 300);
  state.log.push({ type: tsumo ? 'tsumo' : 'ron', seat, from, tile });
  return { seat, from, score, hand: sorted(tsumo ? p.hand : [...p.hand, tile]), winTile: tile, melds: snapshot(p.melds), liable: liable?.seat ?? null };
}

function settleWins(state, seats, from, tile, chankan = false) {
  const tsumo = seats[0] === from;
  const winners = seats.map((seat, i) => settleWinner(state, seat, from, tile, chankan, i === 0 ? state.honba : 0));
  state.players[seats[0]].points += 1000 * state.riichiSticks;
  state.riichiSticks = 0;
  endHand(state, {
    title: tsumo ? '自摸' : '荣和', reason: tsumo ? 'tsumo' : 'ron', winners, chankan,
    uraIndicators: seats.some(seat => state.players[seat].riichi) ? indicators(state, true) : []
  }, rulesOf(state).dealerWinRepeat && seats.includes(state.dealer));
}

function settleAbort(state, seat, reason) {
  const title = abortTitles[reason];
  state.log.push({ type: 'abort', seat, reason, title });
  endHand(state, { title, reason: 'abort', abort: reason, winners: [], uraIndicators: [] }, true);
}

function nagashiWinner(state, seat) {
  const p = state.players[seat];
  const dealer = seat === state.dealer;
  const score = { han:5, fu:0, yakuman:0, limit:'满贯', basePoints:2000,
    ron:dealer ? 12000 : 8000, tsumoDealer:4000, tsumoOther:dealer ? 4000 : 2000, yaku:[{name:'流局满贯',han:5}] };
  for (const other of SEATS.filter(i => i !== seat)) {
    const amount = other === state.dealer ? score.tsumoDealer : score.tsumoOther;
    state.players[other].points -= amount;
    p.points += amount;
  }
  return { seat, from:seat, score, hand:[], winTile:null, melds:[], river:p.discards.map(d => d.tile), liable:null };
}

function settleDraw(state) {
  const tenpai = SEATS.filter(seat => {
    const p = state.players[seat];
    return waits(p.hand, p.melds).length > 0;
  });
  const repeat = rulesOf(state).dealerTenpaiRepeat && tenpai.includes(state.dealer);
  const nagashi = rulesOf(state).nagashiMangan ? SEATS.filter(seat => {
    const river = state.players[seat].discards;
    return river.length && river.every(d => !d.called && outside(kind(d.tile)));
  }) : [];
  if (nagashi.length) {
    const winners = nagashi.map(seat => nagashiWinner(state, seat));
    state.log.push({ type:'drawGame', tenpai, nagashi });
    return endHand(state, { title:'流局满贯', reason:'nagashi', winners, tenpai, uraIndicators:[] }, repeat);
  }
  if (tenpai.length && tenpai.length !== 4) {
    for (const seat of SEATS) {
      state.players[seat].points += tenpai.includes(seat) ? 3000 / tenpai.length : -3000 / (4 - tenpai.length);
    }
  }
  state.log.push({ type: 'drawGame', tenpai });
  endHand(state, { title: '荒牌流局', reason: 'draw', winners: [], tenpai, uraIndicators: [] }, repeat);
}

function endHand(state, result, proposedRepeat) {
  const { matchOver, repeat } = planHandEnd(state, { reason:result.reason, repeat:proposedRepeat });
  if (matchOver && state.riichiSticks) {
    const top = leadingSeat(state);
    state.players[top].points += state.riichiSticks * 1000;
    state.riichiSticks = 0;
  }
  Object.assign(result, { repeat, matchOver, deltas: state.players.map((p, i) => p.points - state.startPoints[i]) });
  state.result = result;
  state.phase = matchOver ? 'finished' : 'result';
  state.pending = null;
}

export function nextHand(state, { wall, commitment }) {
  if (state.phase !== 'result') throw new Error('当前不能开始下一局');
  verifyWall(wall);
  const { repeat, reason } = state.result;
  state.honba = repeat || reason === 'draw' || reason === 'nagashi' ? state.honba + 1 : 0;
  if (!repeat) {
    state.dealer = (state.dealer + 1) % 4;
    if (state.handNumber === 4) state.roundWind++;
    state.handNumber = state.handNumber % 4 + 1;
  }
  return startHand(state, wall, commitment);
}

// The public prefix survives batched turns and reconnects. Draw identities and
// unconfirmed call choices stay private, even during the interval for robbing a kan.
function publicEvents(log) {
  const result = [];
  let drawnTile = null;
  let pendingKanCompletion = null;
  for (const event of log) {
    const { type, seat, from, tile } = event;
    switch (type) {
      case 'discard':
      case 'riichi':
        result.push({ type, seat, tile, tsumogiri: event.tsumogiri ?? (tile === drawnTile) });
        drawnTile = null;
        break;
      case 'kakan':
      case 'ankan': {
        const announced = type === 'ankan' ? { kind: kind(event.tiles[0]) } : { tile };
        const fromDraw = type === 'ankan' ? event.tiles.includes(drawnTile) : tile === drawnTile;
        result.push({ type, seat, ...announced });
        pendingKanCompletion = { type:'kanComplete', seat, kanType:type, ...announced, fromDraw };
        break;
      }
      case 'draw':
      case 'rinshan':
        if (type === 'rinshan') {
          if (pendingKanCompletion) result.push(pendingKanCompletion);
          pendingKanCompletion = null;
        }
        // Both consume one live-wall tile. Only the act of drawing is public.
        result.push({ type, seat });
        drawnTile = tile;
        break;
      case 'chi':
      case 'pon':
      case 'kan':
        result.push({ type, seat, from, tile, tiles: [...event.tiles] });
        drawnTile = null;
        break;
      case 'tsumo':
      case 'ron':
        result.push({ type, seat, from, tile });
        break;
      case 'abort':
        result.push({type, seat, title:event.title, reason:event.reason});
        break;
      case 'drawGame':
        result.push(event.nagashi ? {type, nagashi:[...event.nagashi], title:'流局满贯'} : {type});
        break;
    }
  }
  return result;
}

function resultForDisplay(state) {
  const result = snapshot(state.result);
  if (result?.reason !== 'ron' && result?.reason !== 'tsumo') return result;
  const tsumo = result.reason === 'tsumo';
  if (!tsumo && result.chankan == null) {
    const source = state.log.findLast(e => ['discard', 'riichi', 'ankan', 'kakan'].includes(e.type));
    result.chankan = source?.type === 'ankan' || source?.type === 'kakan';
  }
  for (const winner of result.winners) {
    const saved = winner.score;
    if (saved.winningGroup || !Number.isInteger(winner.winTile)) continue;
    // Earlier saves kept the physical winning tile and the score, but not its placement.
    const replay = winScore(state, winner.seat, winner.winTile, tsumo, result.chankan);
    if (replay?.winningGroup && replay.fu === saved.fu && replay.basePoints === saved.basePoints &&
        replay.han === saved.han && replay.yakuman === saved.yakuman &&
        replay.yaku.length === saved.yaku.length && replay.yaku.every((y, i) =>
          y.name === saved.yaku[i].name && y.han === saved.yaku[i].han && y.yakuman === saved.yaku[i].yakuman)) {
      saved.winningGroup = replay.winningGroup;
    }
  }
  return result;
}

function visibleHand(player) {
  if (player.controls?.autoSort === false) {
    // Newly acquired tiles follow the saved order; calls and discards drop out.
    const order = player.rackOrder ?? [];
    return [...order.filter(tile => player.hand.includes(tile)), ...player.hand.filter(tile => !order.includes(tile))];
  }
  const hand = sorted(player.hand.filter(tile => tile !== player.drawnTile));
  if (player.drawnTile != null) hand.push(player.drawnTile);
  return hand;
}

export function moveRackTile(state, seat, tile, before) {
  const player = state.players[seat];
  if (player.controls?.autoSort !== false) throw new Error('请先关闭自动理牌');
  const order = visibleHand(player);
  const from = order.indexOf(tile);
  if (from < 0 || (before !== null && !order.includes(before))) throw new Error('手牌已变化，请重新移动');
  if (before === tile || (order[from + 1] ?? null) === before) return false;
  order.splice(from, 1);
  order.splice(before === null ? order.length : order.indexOf(before), 0, tile);
  player.rackOrder = order;
  return true;
}

function setAutomaticSort(player, enabled) {
  if (enabled) delete player.rackOrder;
  else player.rackOrder = visibleHand(player);
}

export function viewMatch(state, seat) {
  const { phase, mode, roundWind, handNumber, dealer, turn, honba, riichiSticks, commitment } = state;
  const players = state.players.map((p, i) => {
    const out = {
      name: p.name, bot: p.bot, points: p.points, wind: wind(state, i), riichi: p.riichi,
      handCount: p.hand.length, hasDrawnTile: p.drawnTile != null,
      discards: snapshot(p.discards), melds: snapshot(p.melds)
    };
    if (seat === i) {
      out.hand = visibleHand(p);
      out.drawnTile = p.drawnTile;
    } else if (['draw', 'nagashi'].includes(state.result?.reason) && state.result.tenpai?.includes(i)) {
      out.hand = sorted(p.hand);
    }
    return out;
  });
  return {
    seat, phase, mode, rules: snapshot(rulesOf(state)), roundWind, handNumber, dealer, firstDealer: state.firstDealer, turn, honba, riichiSticks, commitment,
    controls: {...DEFAULT_HAND_CONTROLS, ...state.players[seat].controls},
    remaining: remaining(state), doraIndicators: indicators(state), players, publicLog: publicEvents(state.log),
    lastDiscard: snapshot(state.lastDiscard), actions: snapshot(actionsFor(state, seat)), result: resultForDisplay(state),
    addedKan: state.pending?.chankan ? { seat: state.pending.from, tile: state.pending.tile, ...(state.pending.ankan ? {type:'ankan'} : {}) } : null
  };
}

// The practice opponents only use their own tiles and information visible at the table.
function discardValue(p, tile, state, seat) {
  const k = kind(tile), rankStart = k < 27 ? Math.floor(k / 9) * 9 : k < 31 ? 27 : 31;
  const size = k < 27 ? 9 : k < 31 ? 4 : 3;
  const cyclic = d => rankStart + (k - rankStart + size + d) % size;
  const counts = Array(34).fill(0);
  for (const t of p.hand) counts[kind(t)]++;
  let value = [0, 0, 3, 8, 8][counts[k]];
  if (rulesOf(state).redFives && RED.has(tile)) value += 2.5;
  if (counts[k] >= 2 && (k >= 31 || k === 27 + wind(state, seat) || k === 27 + state.roundWind)) value += 2;
  for (const other of new Set([cyclic(-1), cyclic(1)])) if (counts[other]) value += 1.6;
  for (const other of new Set([cyclic(-2), cyclic(2)])) if (counts[other]) value += 0.6;
  if (counts[cyclic(-1)] && counts[cyclic(1)]) value += 2;
  if (counts[cyclic(-1)] && counts[cyclic(-2)]) value += 2;
  if (counts[cyclic(1)] && counts[cyclic(2)]) value += 2;
  return value;
}

function botDecision(state, seat, actions) {
  const win = actions.find(a => a.type === 'ron' || a.type === 'tsumo');
  if (win) return win;
  const p = state.players[seat];
  if (state.phase === 'claim') {
    const k = kind(state.pending.tile);
    const valueSet = t => t >= 31 || t === 27 + wind(state, seat) || t === 27 + state.roundWind;
    const worthwhile = valueSet(k) || p.melds.some(m => m.type !== 'chi' && valueSet(kind(m.tiles[0])));
    const call = worthwhile && actions.find(a => a.type === 'kan' || a.type === 'pon' || (a.type === 'chi' && p.melds.some(m => m.open)));
    return call || actions.find(a => a.type === 'pass');
  }
  const abort = actions.find(a => a.type === 'abortNine');
  if (abort) return abort;
  const kan = actions.find(a => a.type === 'ankan' || a.type === 'kakan');
  if (kan) return kan;
  const riichi = actions.filter(a => a.type === 'riichi');
  const cuts = riichi.length ? riichi : actions.filter(a => a.type === 'discard');
  return cuts.reduce((best, a) => discardValue(p, a.tile, state, seat) < discardValue(p, best.tile, state, seat) ? a : best);
}

function automaticHumanAction(state, seat, actions) {
  const player = state.players[seat];
  const controls = player.controls ?? DEFAULT_HAND_CONTROLS;
  const win = actions.find(a => a.type === 'ron' || a.type === 'tsumo');
  if (win) return controls.autoWin ? win : null;
  if (state.phase === 'claim') return controls.noCalls || actions.length === 1 ? actions.find(a => a.type === 'pass') : null;
  if ((player.riichi || controls.autoDiscard) && actions.length === 1 &&
      actions[0].type === 'discard' && actions[0].tile === player.drawnTile) return actions[0];
  return null;
}

export function decisionMode(state, seat) {
  const actions = actionsFor(state, seat);
  if (!actions.length) return null;
  return state.players[seat].bot || automaticHumanAction(state, seat, actions) ? 'automatic' : 'manual';
}

export function advanceAutomaticTurns(state) {
  let advanced = false, playedAutoDiscard = false, playedAction = false;
  while (state.phase === 'turn' || state.phase === 'claim') {
    const seats = state.phase === 'turn' ? [state.turn] : SEATS;
    let moved = false;
    for (const seat of seats) {
      const actions = actionsFor(state, seat);
      if (!actions.length) continue;
      const player = state.players[seat];
      const action = player.bot ? botDecision(state, seat, actions) : automaticHumanAction(state, seat, actions);
      if (!action) continue;
      // A human in riichi still controls sorting and automatic wins. Publish
      // each play before resolving the next one, including at a table of bots.
      if (action.type !== 'pass') {
        if (playedAction && state.players.some(p => !p.bot && p.riichi)) return advanced;
        playedAction = true;
      }
      // Yield between voluntary automatic cuts so a practice table doesn't
      // finish the whole hand before its player can turn the switch off.
      if (!player.bot && player.controls?.autoDiscard && action.type === 'discard') {
        if (playedAutoDiscard) return advanced;
        playedAutoDiscard = true;
      }
      applyAction(state, seat, action);
      moved = advanced = true;
      break;
    }
    if (!moved) break;
  }
  return advanced;
}

export function runBots(state) {
  advanceAutomaticTurns(state);
  return state;
}
