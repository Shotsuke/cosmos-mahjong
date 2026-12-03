/** Cosmos Mahjong wall protocol v1. Runs unchanged in a browser, a Worker or Node. */
export const ALGORITHM = 'cosmos-wall-v1';
const utf8 = new TextEncoder();
const hash = async text => new Uint8Array(await crypto.subtle.digest('SHA-256', utf8.encode(text)));
export const hex = bytes => Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
export async function deriveWall(seed) {
  if (typeof seed !== 'string' || !/^[0-9a-f]{64}$/.test(seed)) throw new Error('种子必须是 64 位小写十六进制字符串');
  const wall = Array.from({
    length: 136
  }, (_, id) => id);
  let block,
    offset = 32,
    counter = 0;
  for (let i = wall.length - 1; i > 0; i--) {
    const range = i + 1;
    const bound = Math.floor(2 ** 32 / range) * range;
    let value;
    do {
      if (offset === 32) {
        const digest = await hash(`${ALGORITHM}/random/${seed}/${counter++}`);
        block = new DataView(digest.buffer);
        offset = 0;
      }
      value = block.getUint32(offset, false);
      offset += 4;
    } while (value >= bound);
    const j = value % range;
    [wall[i], wall[j]] = [wall[j], wall[i]];
  }
  return wall;
}
export async function wallCommitment(seed, wall) {
  return hex(await hash(`${ALGORITHM}/commit/${seed}/${wall.join(',')}`));
}
export async function freshWall() {
  const seed = hex(crypto.getRandomValues(new Uint8Array(32)));
  const wall = await deriveWall(seed);
  return {
    algorithm: ALGORITHM,
    seed,
    wall,
    commitment: await wallCommitment(seed, wall)
  };
}
export function dealWall(wall, dealer) {
  if (!Number.isInteger(dealer) || dealer < 0 || dealer > 3) throw new Error('庄家座次无效');
  const hands = [[], [], [], []];
  let cursor = 0;
  for (const packet of [4, 4, 4, 1]) {
    for (let offset = 0; offset < 4; offset++) {
      hands[(dealer + offset) % 4].push(...wall.slice(cursor, cursor + packet));
      cursor += packet;
    }
  }
  hands[dealer].push(wall[cursor]);
  return hands;
}

function sameTiles(expected, actual) {
  if (!Array.isArray(actual) || expected.length !== actual.length) return false;
  const ordered = [...expected].sort((a, b) => a - b);
  return [...actual].sort((a, b) => a - b).every((id, i) => id === ordered[i]);
}

export async function verifyRecord(record, savedCommitment) {
  try {
    if (record.algorithm !== ALGORITHM || !Array.isArray(record.wall) || record.wall.length !== 136) return false;
    const derived = await deriveWall(record.seed);
    if (!derived.every((id, i) => id === record.wall[i])) return false;
    const commitment = await wallCommitment(record.seed, derived);
    if (record.commitment !== commitment || savedCommitment != null && savedCommitment !== commitment) return false;
    const hands = dealWall(derived, record.dealer);
    if (!Array.isArray(record.initialHands) || record.initialHands.length !== 4 || !hands.every((tiles, i) => sameTiles(tiles, record.initialHands[i]))) return false;
    if (!Array.isArray(record.log) || record.log[0]?.type !== 'deal' || record.log[0].dealer !== record.dealer) return false;
    hands[record.dealer].pop();
    if (!Array.isArray(record.log[0].hands) || !hands.every((tiles, i) => sameTiles(tiles, record.log[0].hands[i]))) return false;
    if (record.log[1]?.type !== 'draw' || record.log[1].seat !== record.dealer) return false;
    return verifyDraws(record, derived, hands);
  } catch {
    return false;
  }
}

// Follow physical tiles through the log. The scorer determines yaku and payments separately.
function verifyDraws(record, wall, initialHands) {
  const {log, dealer, rules = {}, result} = record;
  const held = initialHands.map(tiles => new Set(tiles));
  const rivers = [[], [], [], []], melds = [[], [], [], []];
  const calledDiscards = new Set();
  const riichi = new Set();
  const kanSeats = [];
  let called = false;
  let normal = 52,
    turn = dealer,
    step = 'draw', drawn = null,
    offered = null;
  // Each replacement draw moves one tile from the live tail into the dead wall.
  const liveTilesLeft = () => 122 - kanSeats.length - normal;
  function agreesWithWin(event, winner) {
    if (!winner || event.seat !== winner.seat || event.from !== winner.from || event.tile !== winner.winTile) return false;
    const {seat,tile,type} = event;
    const hand = [...held[seat]];
    if (type === 'ron') hand.push(tile);
    return sameTiles(hand, winner.hand) && Array.isArray(winner.melds) && winner.melds.length === melds[seat].length &&
      melds[seat].every((m,i) => m.type === winner.melds[i].type && m.open === winner.melds[i].open && sameTiles(m.tiles, winner.melds[i].tiles));
  }
  for (let index = 1; index < log.length; index++) {
    const event = log[index];
    const {
      seat,
      tile,
      type
    } = event;
    const action = type === 'reply' ? event.action?.type : type;
    const isKan = ['kan','ankan','kakan'].includes(action);
    if (isKan && kanSeats.length >= 4) return false;
    if ((isKan || action === 'chi' || action === 'pon') && liveTilesLeft() <= 0) return false;
    if (type === 'reply') continue;
    if (type === 'drawGame') {
      if (index !== log.length - 1 || step !== 'claim' || liveTilesLeft() !== 0) return false;
      const qualifying = rules.nagashiMangan ? [0,1,2,3].filter(s => rivers[s].length && rivers[s].every(id => {
        const k = Math.floor(id / 4);
        return !calledDiscards.has(id) && (k >= 27 || k % 9 === 0 || k % 9 === 8);
      })) : [];
      if (!sameTiles(qualifying,event.nagashi ?? [])) return false;
      return !result || (result.reason === (qualifying.length ? 'nagashi' : 'draw') &&
        result.winners.length === qualifying.length && qualifying.every((s,i) =>
          result.winners[i].seat === s && sameTiles(rivers[s],result.winners[i].river)));
    }
    if (!Number.isInteger(seat) || seat < 0 || seat > 3) return false;
    if (type === 'abort') {
      if (!rules.abortiveDraws || index !== log.length - 1 ||
          (result && (result.reason !== 'abort' || result.abort !== event.reason))) return false;
      if (event.reason === 'nineTerminals') {
        if (called || step !== 'discard' || seat !== turn || rivers[seat].length) return false;
        const unique = new Set(Array.from(held[seat], id => Math.floor(id / 4)));
        return [...unique].filter(k => k >= 27 || k % 9 === 0 || k % 9 === 8).length >= 9;
      }
      if (step !== 'claim' || seat !== offered?.seat) return false;
      if (event.reason === 'fourRiichi') return riichi.size === 4;
      if (event.reason === 'fourKans') return kanSeats.length === 4 && new Set(kanSeats).size > 1;
      if (event.reason === 'fourWinds') {
        const first = Math.floor(rivers[0][0] / 4);
        return !called && first >= 27 && first <= 30 && rivers.every(r => r.length === 1 && Math.floor(r[0] / 4) === first);
      }
      return false;
    }
    if (type === 'tsumo') return index === log.length - 1 && step === 'discard' && seat === turn && event.from === seat &&
      tile === drawn && (!result || (result.reason === 'tsumo' && result.winners.length === 1 && agreesWithWin(event,result.winners[0])));
    if (type === 'ron') {
      if (!['claim','addedKan','kan'].includes(step) || !offered) return false;
      if (step === 'kan' && !rules.robAnkan) return false;
      const claims = log.slice(index);
      if (claims.length > 1 && rules.headBump !== false) return false;
      if (result && (result.reason !== 'ron' || !Array.isArray(result.winners) || result.winners.length !== claims.length)) return false;
      const winners = new Set();
      return claims.every((e,i) => {
        if (e.type !== 'ron' || !Number.isInteger(e.seat) || e.seat < 0 || e.seat > 3 ||
            e.seat === offered.seat || winners.has(e.seat) || e.from !== offered.seat || e.tile !== offered.tile) return false;
        winners.add(e.seat);
        return !result || agreesWithWin(e,result.winners[i]);
      });
    }
    if (type === 'draw' || type === 'rinshan') {
      if (seat !== turn) return false;
      if (type === 'draw') {
        if (!['claim', 'draw'].includes(step) || liveTilesLeft() <= 0 || tile !== wall[normal++]) return false;
      } else {
        if (!['kan', 'addedKan'].includes(step) || tile !== wall[135 - kanSeats.length]) return false;
        kanSeats.push(seat);
      }
      held[seat].add(tile);
      drawn = tile;
      step = 'discard';
      offered = null;
    } else if (type === 'discard' || type === 'riichi') {
      if (step !== 'discard' || seat !== turn || !held[seat].delete(tile)) return false;
      if (riichi.has(seat) && (type !== 'discard' || tile !== drawn)) return false;
      if (event.tsumogiri != null && event.tsumogiri !== (tile === drawn)) return false;
      rivers[seat].push(tile);
      drawn = null;
      if (type === 'riichi') riichi.add(seat);
      offered = {
        seat,
        tile
      };
      turn = (seat + 1) % 4;
      step = 'claim';
    } else if (['chi', 'pon', 'kan'].includes(type)) {
      if (step !== 'claim' || offered.tile !== tile || offered.seat !== event.from || seat === event.from) return false;
      if (!Array.isArray(event.tiles) || event.tiles.length !== (type === 'kan' ? 3 : 2) || !event.tiles.every(id => held[seat].delete(id))) return false;
      const claimed = [...event.tiles,tile];
      if (type === 'chi') {
        if (seat !== (event.from + 1) % 4 || !isSequence(claimed)) return false;
      } else if (!claimed.every(id => (id >> 2) === (tile >> 2))) return false;
      melds[seat].push({type,tiles:claimed,open:true});
      calledDiscards.add(tile);
      called = true;
      turn = seat;
      offered = null;
      step = type === 'kan' ? 'kan' : 'discard';
    } else if (type === 'ankan') {
      if (step !== 'discard' || turn !== seat || !Array.isArray(event.tiles) || event.tiles.length !== 4 || !event.tiles.every(id => held[seat].delete(id))) return false;
      if (!event.tiles.every(id => (id >> 2) === (event.tiles[0] >> 2)) || (tile != null && !event.tiles.includes(tile))) return false;
      melds[seat].push({type:'kan',tiles:[...event.tiles],open:false});
      called = true;
      offered = event.tiles.includes(tile) ? {seat, tile} : null;
      step = 'kan';
    } else if (type === 'kakan') {
      if (step !== 'discard' || turn !== seat || !held[seat].delete(tile)) return false;
      const pon = melds[seat].find(m => m.type === 'pon' && m.tiles[0] >> 2 === tile >> 2);
      if (!pon) return false;
      pon.type = 'kan';
      pon.tiles.push(tile);
      called = true;
      offered = {
        seat,
        tile
      };
      step = 'addedKan';
    } else return false;
  }
  return false;
}

function isSequence(ids) {
  const kinds = ids.map(id => id >> 2);
  const k = kinds[0], base = k < 27 ? Math.floor(k/9)*9 : k < 31 ? 27 : 31;
  const size = base < 27 ? 9 : base === 27 ? 4 : 3;
  return kinds.every(v => v >= base && v < base + size) && kinds.some(start =>
    [0,1,2].every(offset => kinds.includes(base + (start - base + offset) % size)));
}
