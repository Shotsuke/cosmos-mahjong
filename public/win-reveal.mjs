import { tileHTML, winnerTile } from './art.mjs';
import { WIN_TILE_FLIP_MS, WIN_TILE_STEP_MS } from './settlement-timing.mjs';

// A negative elapsed time keeps the hands face down until the last action lands.
// Infinity shows the settled table immediately when returning to inspect the river.
export function opponentHandHTML(game, seat, elapsedMs = -1) {
  const player = game.players[seat];
  const drawnBack = player.hasDrawnTile && player.handCount > 0;
  const backs = '<span class="back"></span>'.repeat(player.handCount - Number(Boolean(drawnBack))) +
    (drawnBack ? '<span class="back drawn"></span>' : '');
  const result = game.result;
  if (elapsedMs < 0 || seat === game.seat || !result) return backs;

  let tiles, hasDraw = false;
  if (result.reason === 'ron' || result.reason === 'tsumo') {
    const winner = result.winners.find(w => w.seat === seat);
    if (!winner || !Array.isArray(winner.hand)) return backs;
    const win = winnerTile(winner, game.publicLog);
    tiles = winner.hand.filter(tile => tile !== win);
    hasDraw = winner.from === seat && winner.hand.includes(win);
    if (hasDraw) tiles.push(win);
  } else if ((result.reason === 'draw' || result.reason === 'nagashi') && result.tenpai?.includes(seat)) {
    tiles = player.hand;
  }
  // Legacy results can lack both the winning tile and its event. Do not add a
  // fourteenth slot for ron or guess which same-face physical copy was discarded.
  if (!tiles || tiles.length !== player.handCount) return backs;

  return tiles.map((tile, i) => {
    const slot = 'win-slot' + (hasDraw && i === tiles.length - 1 ? ' drawn' : '');
    const delay = i * WIN_TILE_STEP_MS - elapsedMs;
    if (delay <= -WIN_TILE_FLIP_MS) return tileHTML(tile, slot);
    return '<span class="' + slot + ' win-flipping" style="--flip-delay:' + delay + 'ms;--flip-duration:' + WIN_TILE_FLIP_MS + 'ms">' +
      tileHTML(tile, 'win-front') + '<span class="motion-back win-back" aria-hidden="true"></span></span>';
  }).join('');
}
