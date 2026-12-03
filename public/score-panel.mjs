import {tileHTML, winds, winnerHandHTML} from './art.mjs';
import {SCORE_FADE_MS, YAKUMAN_FADE_MS, settlementYaku} from './settlement-timing.mjs';

const format = new Intl.NumberFormat('zh-CN');
const escape = text => String(text ?? '').replace(/[&<>"']/g, character => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
})[character]);

function stepAttributes(step, shownSteps) {
  return ' data-score-step="' + step + '" aria-hidden="' + (step > shownSteps) + '"';
}

function indicators(label, tiles = [], firstEnabled = true) {
  // With the initial indicator disabled, the first kan still belongs in slot two.
  const start = firstEnabled ? 0 : 1;
  const slots = Array.from({length:5}, (_, i) =>
    tileHTML(tiles[i - start], 'indicator-face') ||
    '<span class="indicator-back" role="img" aria-label="未翻开"></span>');
  return '<div class="score-indicators"><span>' + label + '</span><div class="score-indicator-tiles">' +
    slots.join('') + '</div></div>';
}

function yakuValue(yaku) {
  if (yaku.yakuman) return yaku.yakuman === 1 ? '役满' : yaku.yakuman + ' 倍役满';
  return yaku.han + ' 番';
}

function winnerMethod(game, winner) {
  if (game.result.reason === 'nagashi') return '流局满贯';
  if (winner.seat === winner.from) return '自摸';
  return escape(game.players[winner.from].name) + ' 放铳';
}

function scoreTotal(game, winner, multiple) {
  const {score, seat, from, liable} = winner;
  const selfDraw = seat === from;
  const isDealer = seat === game.dealer;
  const points = selfDraw ? (isDealer ? 3 * score.tsumoOther : 2 * score.tsumoOther + score.tsumoDealer) : score.ron;
  const detail = [score.han ? score.han + ' 番' : '', score.fu ? score.fu + ' 符' : '', escape(score.limit)].filter(Boolean).join(' · ');
  let payment = '';
  if (liable != null) payment = '包牌 · ' + escape(game.players[liable].name);
  else if (selfDraw) payment = isDealer ? '每家 ' + format.format(score.tsumoOther) :
    '闲家 ' + format.format(score.tsumoOther) + ' · 庄家 ' + format.format(score.tsumoDealer);
  return '<div class="score-total"><div>' +
    (multiple ? '<strong class="score-total-name">' + escape(game.players[seat].name) + '</strong>' : '') +
    '<span class="score-fan">' + detail + '</span></div><div class="score-total-value"><strong>' +
    format.format(points) + '<small> 点</small></strong>' + (payment ? '<span>' + payment + '</span>' : '') + '</div></div>';
}

function standings(game) {
  const {matchOver, deltas} = game.result;
  const ranking = matchOver ? [0, 1, 2, 3].sort((a, b) => game.players[b].points - game.players[a].points ||
    (a - game.firstDealer + 4) % 4 - (b - game.firstDealer + 4) % 4) : [];
  const positions = [[2, 'top', '对家'], [3, 'left', '上家'], [1, 'right', '下家'], [0, 'bottom', '自家']];
  return '<div class="score-payments" role="group" aria-label="四家点数收支">' + positions.map(([offset, position, label]) => {
    const seat = ((game.seat ?? 0) + offset) % 4;
    const player = game.players[seat];
    const prefix = matchOver ? (ranking.indexOf(seat) + 1) + ' 位' : winds[player.wind];
    const delta = deltas[seat];
    return '<div class="score-player" data-position="' + position + '" role="group" aria-label="' + label + '">' +
      '<div class="score-player-label"><span class="score-seat">' + prefix + '</span><span class="score-player-name">' +
      escape(player.name) + '</span></div><div class="score-player-points"><b class="score-delta ' + (delta > 0 ? 'positive' : delta < 0 ? 'negative' : '') +
      '">' + (delta > 0 ? '+' : '') + format.format(delta) + '</b><span class="score-balance">' +
      format.format(player.points) + '</span></div></div>';
  }).join('') + '</div>';
}

export function scorePanelHTML(game, roundLabel, shownSteps = 0) {
  const result = game.result;
  const {winners} = result;
  let step = 0;
  const hands = winners.map(winner => {
    const {seat} = winner;
    const yaku = settlementYaku(result, winner, game.players[seat]);
    const rows = yaku.map(y => '<div class="score-yaku-row"' + (y.yakuman ? ' style="--score-fade:' + YAKUMAN_FADE_MS + 'ms"' : '') + stepAttributes(++step, shownSteps) +
      '><dt>' + escape(y.name) + '</dt><dd>' + yakuValue(y) + '</dd></div>');
    const trays = result.reason === 'ron' || result.reason === 'tsumo' ?
      '<div class="score-trays">' + indicators('宝牌指示牌', game.doraIndicators, game.rules?.dora) +
      (yaku.some(y => y.name === '里宝牌') ? indicators('里宝牌指示牌', result.uraIndicators, game.rules?.uraDora) : '') +
      '</div>' : '';
    return '<section class="score-winner"><h3><b>' + escape(game.players[seat].name) + '</b><span>' +
      winnerMethod(game, winner) + '</span></h3>' + winnerHandHTML(winner, result, game.publicLog) +
      trays + '<dl class="score-yaku" aria-label="和牌役与番数">' + rows.join('') + '</dl></section>';
  }).join('');
  const draw = result.reason === 'draw' ? '<p class="score-draw">' + (result.tenpai.length ?
    '听牌 · ' + result.tenpai.map(seat => escape(game.players[seat].name)).join('、') : '四家未听') + '</p>' : '';
  const totals = winners.map(winner => scoreTotal(game, winner, winners.length > 1)).join('');
  return '<div class="score-sheet" style="--score-fade:' + SCORE_FADE_MS + 'ms"><div class="score-metadata"><span>' + escape(roundLabel) + ' · ' + game.honba + ' 本场</span>' +
    (result.repeat && !result.matchOver ? '<span>庄家连庄</span>' : '') + '</div>' +
    hands + draw +
    '<div class="score-final"' + stepAttributes(winners.length ? step + 1 : 0, shownSteps) + '>' + totals + standings(game) + '</div></div>';
}

export function setScoreStep(root, shownSteps) {
  let latest;
  for (const node of root.querySelectorAll('[data-score-step]')) {
    const visible = Number(node.dataset.scoreStep) <= shownSteps;
    if (node.getAttribute('aria-hidden') === String(!visible)) continue;
    node.setAttribute('aria-hidden', String(!visible));
    if (visible) latest = node;
  }
  const sheet = latest?.closest('.score-sheet');
  if (sheet && sheet.scrollHeight > sheet.clientHeight && !root.closest('[data-peek="true"]')) {
    const box = sheet.getBoundingClientRect(), row = latest.getBoundingClientRect();
    if (row.top < box.top || row.height > sheet.clientHeight) sheet.scrollTop += row.top - box.top;
    else if (row.bottom > box.bottom) sheet.scrollTop += row.bottom - box.bottom;
  }
  return latest;
}
