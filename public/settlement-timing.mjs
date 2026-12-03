export const WIN_TILE_STEP_MS = 32;
export const WIN_TILE_FLIP_MS = 160;
export const WIN_PAUSE_MS = 1000;
export const SCORE_FADE_MS = 250;
export const YAKUMAN_FADE_MS = 3000;
const SCORE_FIRST_MS = 800;
const SCORE_HOLD_MS = 550;
export const AUTO_CONFIRM_MS = 8000;

// Revealed seats flip in parallel. The discarded ron tile stays in the river.
export function panelDelay({result, players}, seat = -1) {
  let lengths;
  if (result.reason === 'ron' || result.reason === 'tsumo') {
    lengths = result.winners.filter(w => w.seat !== seat)
      .map(w => w.hand.length - Number(result.reason === 'ron'));
  } else if ((result.reason === 'draw' || result.reason === 'nagashi') && result.tenpai?.length) {
    lengths = result.tenpai.filter(s => s !== seat).map(s => players[s].hand?.length ?? 0);
  } else {
    return 0;
  }
  const count = Math.max(0, ...lengths);
  return WIN_PAUSE_MS + (count ? (count - 1) * WIN_TILE_STEP_MS + WIN_TILE_FLIP_MS : 0);
}

// Ura is the last presentation row for each riichi winner, even at zero han.
// Keep it separate from scoring: yakuman and saved records retain their awarded yaku.
export function settlementYaku(result, winner, player) {
  const rows = winner.score.yaku;
  if (result.reason !== 'ron' && result.reason !== 'tsumo') return rows;
  const ura = rows.find(row => row.name === '里宝牌');
  if (!ura && !player?.riichi && !rows.some(row => ['立直','两立直','双立直'].includes(row.name))) return rows;
  return [...rows.filter(row => row.name !== '里宝牌'), ura ?? {name:'里宝牌', han:0}];
}

// Start times of the individual rows, followed by the combined totals.
// Desktop4K uses a 250 ms reveal and 550 ms hold for ordinary yaku.
export function scoreTimeline(result, players) {
  const times = [];
  let next = SCORE_FIRST_MS;
  for (const winner of result.winners) {
    const rows = settlementYaku(result, winner, players?.[winner.seat]);
    if (rows.some(row => row.yakuman)) next += YAKUMAN_FADE_MS - SCORE_FIRST_MS;
    for (const row of rows) {
      if (row.name === '里宝牌' && result.uraIndicators?.length) next += 650;
      times.push(next);
      next += (row.yakuman ? YAKUMAN_FADE_MS : SCORE_FADE_MS) + SCORE_HOLD_MS;
    }
  }
  if (result.winners.length) times.push(next);
  return times;
}

export function scoreStepAt(times, elapsed) {
  const upcoming = times.findIndex(time => time > elapsed);
  return upcoming === -1 ? times.length : upcoming;
}

export function scoreDuration(times) {
  return times.length ? times.at(-1) + SCORE_FADE_MS : 0;
}

export function settlementDuration(game, seat = -1) {
  return panelDelay(game, seat) + scoreDuration(scoreTimeline(game.result, game.players));
}
