import { icon, mountIcons, tileName, tileHTML, meldTilesHTML, riverLayout, winds, drawFelt, renderDoraPanel, setTileRules } from './art.mjs';
import { hex, verifyRecord } from './fair.mjs';
import { RULE_FIELDS, DEFAULT_RULES, normalizeRules } from './ruleset.mjs';
import { createTableMotion, declarationSound } from './table-motion.mjs';
import { createHandRack, moveTileBefore } from './hand-rack.mjs';
import { createTableAudio } from './table-audio.mjs';
import { DEFAULT_HAND_CONTROLS } from './hand-controls.mjs';
import { bindTableShortcuts } from './table-shortcuts.mjs';
import { ruleExamplesHTML } from './rule-examples.mjs';
import { opponentHandHTML } from './win-reveal.mjs';
import { createSettlementView } from './settlement-view.mjs';
import { createDecisionClock } from './decision-clock.mjs';
import { followRoom } from './room-updates.mjs';
import {createHallClient, isHallCode, PUBLIC_HALL} from './hall-client.mjs';
import { bindWindScoreHover, seatPointGap } from './wind-scores.mjs';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, x => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
})[x]);
const labels = {
  discard: '打出',
  riichi: '立直',
  chi: '吃',
  pon: '碰',
  kan: '明杠',
  ankan: '暗杠',
  kakan: '加杠',
  ron: '荣和',
  tsumo: '自摸',
  pass: '跳过',
  abortNine: '九种九牌流局'
};
const fmt = n => Number(n).toLocaleString('en-US');
const roundName = g => winds[g.roundWind] + '一二三四'[g.handNumber - 1] + '局';
const modes = {
  east: '四人东风',
  south: '四人半庄'
};
const codes = /^[A-HJ-NP-Z2-9]{6}$/;
function read(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem('cosmos:' + key)) ?? fallback;
  } catch {
    return fallback;
  }
}
function save(key, value) {
  try {
    if (value === null) localStorage.removeItem('cosmos:' + key);
    else localStorage.setItem('cosmos:' + key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
const savedSettings = read('settings', {});
const oldNickname = savedSettings.name === '旅行者' ? '' : savedSettings.name || '';
const nicknameField = $('hall-nickname');
nicknameField.value = read('nickname', oldNickname);
const nickname = () => nicknameField.value.normalize('NFC').trim();
const validNickname = () => nickname().length > 0 && [...nickname()].length <= 12 && !/[\u0000-\u001f\u007f]/u.test(nickname());
// Older versions persisted the old click default when saving an unrelated setting.
// Only the new explicit choice overrides single-click play.
const settings = {
  mode: 'east',
  ...savedSettings,
  sound: savedSettings.sound === true && savedSettings.volume !== 0,
  voice: savedSettings.voice === 'female' ? 'female' : 'original',
  autoSort: savedSettings.autoSort !== false,
  volume: Number.isFinite(savedSettings.volume) && savedSettings.volume > 0 ? Math.min(100, savedSettings.volume) : 100,
  rightClickShortcut: savedSettings.rightClickShortcut === true,
  doubleClickShortcut: savedSettings.doubleClickShortcut === true,
  riichiShortcut: savedSettings.riichiShortcut === 'rightmost' ? 'rightmost' : 'manual',
  discardMode: savedSettings.discardMode === 'confirm' ? 'confirm' : 'single'
};
delete settings.quick;
delete settings.voiceEnabled;
// The old pass-only option never authorized discarding a tile.
delete settings.rightClickPass;
const tableAudio = createTableAudio(window, settings.sound, settings);
const handRack = createHandRack($('own-rack'), moveRackTile);
const tableMotion = createTableMotion($('felt'), tableAudio, handRack.releaseDiscard);
const resetWindScoreHover = bindWindScoreHover($('hud'));
const rackEdits = [];
let sessions = read('sessions', {}),
  session = null,
  room = null,
  busy = false,
  roomUpdates = null,
  selected = null,
  choosingRiichi = false,
  choosingMeld = null,
  controlEdit = null,
  lastSubmittedClick = null,
  modalKind = '',
  toastTimer,
  offline = false,
  resyncTable = false,
  deferredRoom = null;
const hallToken = read('hall-player', null) || hex(crypto.getRandomValues(new Uint8Array(32)));
save('hall-player', hallToken);
let invitedHall = '';
let syncingHallPreferences = false;
let dismissedMatch = '';
try { dismissedMatch = sessionStorage.getItem('cosmos:returned-from') || ''; } catch {}
function rememberReturn(code) {
  dismissedMatch = code;
  try { sessionStorage.setItem('cosmos:returned-from', code); } catch {}
}
const hall = createHallClient({
  initialCode:read('hall-code', PUBLIC_HALL), token:hallToken, request:hallRequest,
  changed(previous) {
    if (session) return;
    renderHall();
    if ($('modal').open && modalKind === 'room-rules') syncRuleDialog(previous, hall.state);
    enterAssignedMatch();
    void syncHallPreferences();
  },
  missing() {
    toast('这个個室已不存在');
    selectHall(PUBLIC_HALL);
  }
});
const settlement = createSettlementView({
  dialog:$('modal'), roundName, openModal, notice:toast,
  onYaku:() => tableAudio.play('yaku'),
  renderBoard:() => { if (game()?.result) render(); },
  send:sendSettlement, refresh:resumeSettlement
});
const decisionTimer = createDecisionClock($('decision-clock'), {
  ready:sendDecisionReady, expired:() => refresh(true), warning:() => tableAudio.play('clock')
});
const tipList = [{
  name: '数牌循环',
  desc: '同一花色的九与一首尾相接。八、九、一也能组成顺子。',
  tiles: [7 * 4, 8 * 4, 0]
}, {
  name: '风牌成顺',
  desc: '东、南、西、北按次序循环。北、东、南可以成顺，也可以吃。',
  tiles: [30 * 4, 27 * 4, 28 * 4]
}, {
  name: '三元牌成顺',
  desc: '白、发、中各一张可成顺。任意两种三元牌等待第三种，视为两面。',
  tiles: [31 * 4, 32 * 4, 33 * 4]
}];
function game() {
  return room?.game;
}
function renderHallVoice() {
  for (const button of $('hall-screen').querySelectorAll('button[data-voice]')) {
    button.setAttribute('aria-pressed', String(button.dataset.voice === settings.voice));
    button.disabled = busy;
  }
}
function storeSeat(seat) {
  sessions = { ...read('sessions', sessions), [seat.code]: seat };
  save('sessions', sessions);
}
function setAddress(screen, code, replace = false) {
  const url = new URL(location.href);
  url.searchParams.delete('room');
  url.hash = screen + (code ? '/' + code : '');
  if (url.href !== location.href) history[replace ? 'replaceState' : 'pushState'](null, '', url);
}
function showScreen(screen) {
  if (screen !== 'game') {
    handRack.reset();
    resetWindScoreHover();
  }
  document.body.dataset.screen = screen;
  const title = { hall: '牌桌大厅', lobby: '個室候场', game: '实战牌桌' }[screen];
  document.title = '宇宙麻将 · ' + title;
}
function renderHall() {
  renderHallVoice();
  const state = hall.state;
  const publicRoom = hall.code === PUBLIC_HALL;
  const named = validNickname();
  const nameError = nickname() && !named ? '昵称需为 1 至 12 个字' : '';
  nicknameField.setCustomValidity(nameError);
  $('hall-room-name').textContent = publicRoom ? '公共房' : '個室';
  $('hall-room-code').textContent = hall.code;
  $('hall-private-actions').hidden = publicRoom;
  nicknameField.readOnly = Boolean(state?.reserved);
  for (const button of $('hall-screen').querySelectorAll('[data-cmd^="hall-"]')) {
    const cmd = button.dataset.cmd;
    if (cmd === 'hall-reserve') {
      const mode = button.dataset.mode, waiting = mode === state?.reserved;
      button.textContent = waiting ? '取消予約' : '予約';
      button.setAttribute('aria-pressed', String(waiting));
      button.disabled = busy || !state || hall.offline || (!waiting && (!named || Boolean(state.match)));
    } else if (cmd === 'hall-create' || cmd === 'hall-join') {
      button.disabled = busy || !named || Boolean(state?.match);
    } else if (cmd === 'hall-rules') {
      button.disabled = busy || !state;
      button.textContent = state?.host ? '设置房规' : '查看房规';
    } else if (cmd === 'hall-public') {
      button.disabled = busy || Boolean(state?.match);
    }
  }
  for (const count of $('hall-screen').querySelectorAll('[data-count]')) {
    const totals = state?.queues[count.dataset.count];
    count.textContent = totals ? totals.waiting + ':' + totals.playing : '—:—';
  }
  const note = $('hall-queue-message');
  note.textContent = nameError || (hall.offline ? '大厅连接中断，正在重连。' : invitedHall ? '個室邀请 · ' + invitedHall : '');
  note.hidden = !note.textContent;
  const latest = sessions[state?.match?.code] || sessions[read('active', '')];
  const box = $('hall-resume');
  box.hidden = !latest;
  if (!latest) return;
  const label = latest.status === 'finished' ? '查看终局' : latest.status === 'lobby' ? '返回候场' : '继续对局';
  box.innerHTML = '<div><strong>' + seatLabel(latest) + '</strong><p>' +
    esc([modes[latest.mode], latest.round, latest.lobbyCode || latest.code].filter(Boolean).join(' · ')) + '</p></div>' +
    '<button class="btn subtle" data-resume="' + esc(latest.code) + '">' + icon('table') + label + '</button>';
}
function seatLabel(seat) {
  return seat.practice ? '人机练习' : seat.lobbyCode === PUBLIC_HALL ? '公共房' : '個室';
}
function setHallAddress(replace = false) {
  setAddress('hall', hall.code === PUBLIC_HALL ? null : hall.code, replace);
}
function selectHall(code, snapshot) {
  hall.select(code);
  save('hall-code', code);
  invitedHall = '';
  if ($('modal').open) closeModal();
  setHallAddress();
  if (snapshot) hall.accept(snapshot);
  if (!session) {
    renderHall();
    hall.start();
  }
}
function enterAssignedMatch() {
  const match = hall.state?.match;
  if (session || busy || !match || match.code === dismissedMatch) return;
  if (sessions[match.code]?.token !== hallToken) {
    storeSeat({code:match.code, token:hallToken, lobbyCode:hall.code, practice:false});
  }
  if ($('modal').open) closeModal();
  void resume(match.code);
}
function renderLobby() {
  const changes = changedRuleCount(roomRules(), DEFAULT_RULES);
  $('lobby-rule-summary').textContent = changes ? '自定义房规 · 已调整 ' + changes + ' 项' : '默认宇宙规则';
  $('lobby-rule-button').querySelector('span').textContent = room.host ? '设置房规' : '查看房规';
  const occupancy = room.seats.filter(Boolean).length;
  $('lobby-format').textContent = modes[room.mode] + ' / 候场中';
  $('lobby-code').textContent = room.code;
  $('lobby-count').textContent = occupancy + ' / 4 已入座';
  $('lobby-seats').innerHTML = room.seats.map((p,i) => {
    const avatar = p ? '<span class="avatar" style="background-image:url(/avatar-'+i+'.png)"></span>' : '<span class="avatar">'+icon('users')+'</span>';
    const role = p ? [i === room.seat ? '你' : '', i === 0 ? '房主' : '已入座'].filter(Boolean).join(' · ') : '等待好友';
    return '<div class="waiting-seat '+(p ? '' : 'empty')+'">'+avatar+'<b>'+esc(p?.name || '空位')+'</b><small>'+role+'</small></div>';
  }).join('');
  $('lobby-prompt').textContent = offline ? '连接中断，正在重试。' : room.host ? (occupancy===4 ? '四席均已入座。' : '现在开桌，电脑将补齐空位。') : '已入座，等待房主开桌。';
  $('lobby-controls').innerHTML = offline ? btn('refresh', '重新连接') : room.host ? btn('start', '开始对局', 'primary', 'play') : '';
  $('lobby-controls').querySelectorAll('button').forEach(b => b.disabled = busy);
}
function btn(cmd, label, style = 'subtle', kind = '') {
  return '<button class="btn ' + style + '" data-cmd="' + cmd + '">' + (kind ? icon(kind) : '') + label + '</button>';
}
function toast(message) {
  clearTimeout(toastTimer);
  $('toasts').innerHTML = '<div class="toast">' + esc(message) + '</div>';
  toastTimer = setTimeout(() => $('toasts').replaceChildren(), 3200);
}
function setBusy(value) {
  busy = value;
  document.body.toggleAttribute('data-busy', value);
  document.querySelectorAll('.form button[type=submit]').forEach(b => b.disabled = value);
  if (room) render();
  else if (!session) {
    renderHall();
    if (!value) enterAssignedMatch();
  }
}
function currentActions() {
  return room?.game?.actions || [];
}
function formError(message) {
  const error = $('form-error');
  if (error && $('modal').open) error.textContent = message;else toast(message);
}
function clearChoice() {
  selected = null;
  choosingRiichi = false;
  choosingMeld = null;
}
function settingsIcons() {
  const b = $('sound');
  b.innerHTML = icon(settings.sound ? 'volume' : 'mute');
  b.title = b.ariaLabel = settings.sound ? '关闭音效' : '开启音效';
  b.setAttribute('aria-pressed', String(settings.sound));
}
function tablePoints(g, seat) {
  const p = g.players[seat];
  return g.result && !settlement.complete ? p.points - g.result.deltas[seat] - (p.riichi ? 1000 : 0) : p.points;
}

function renderHud(g) {
  // Claim choices belong to their recipient. Other seats see the public
  // discarder (or kan declarer) until the next call or draw is announced.
  const turn = g.phase === 'claim' && g.actions.length ? g.seat : g.turn;
  const live = !offline && !g.result && (g.phase === 'turn' || g.phase === 'claim');
  const ownPoints = tablePoints(g, g.seat);
  const seats = g.players.map((p, seat) => {
    const rel = (seat - g.seat + 4) % 4;
    const seatPoints = tablePoints(g, seat);
    const gap = seat === g.seat ? '' : seatPointGap(ownPoints, seatPoints);
    const wind = winds[p.wind], name = esc(p.name), points = fmt(seatPoints);
    const label = wind + '家 · ' + name + ' · ' + points + ' 点';
    return '<button type="button" class="hud-direction hd' + rel + (live && turn === seat ? ' hd-active' : '') +
      '" data-seat="' + seat + '" aria-label="' + label + '"' +
      (gap ? ' aria-description="该席点数减去自家点数为 ' + gap + ' 点"' : '') + '>' +
      '<span class="hud-wind">' + wind + '</span>' +
      '<span class="hud-name">' + name + '</span><b class="hud-points' + (points.length >= 9 ? ' wide-score' : '') + '">' + points +
      '</b>' + (gap ? '<b class="hud-gap' + (gap.length >= 9 ? ' wide-score' : '') + '">' + gap + '</b>' : '') +
      '</button><span class="hud-turn-light" aria-hidden="true"></span>';
  });
  $('hud').innerHTML = seats.join('') + '<div class="hud-centre"><strong class="hud-round">' + roundName(g) + '</strong><span class="hud-wall">余 <b>' + (tableMotion.remaining ?? g.remaining) + '</b> 张</span><div class="hud-sticks"><span title="本场"><i class="honba-stick"></i>' + g.honba + '</span><span title="供托立直棒"><i class="point-stick"></i>' + g.riichiSticks + '</span></div></div>';
}
// Between draws, keep the space for the next tile beside the standing hand.
// After chi or pon the extra tile is already in the standing hand until the discard.
function emptyDrawSlot(player) {
  return player.handCount % 3 === 1 && !player.hasDrawnTile
    ? '<span class="rack-draw-slot" aria-hidden="true"></span>' : '';
}

// Keep the river rows, scrollers and existing tile elements in place, including
// when a later discard changes a tile's highlight or a call marks it as taken.
function updateRiverChildren(container, source) {
  let current = container.firstElementChild;
  for (const child of Array.from(source.children)) {
    if (!current) {
      container.append(child);
      continue;
    }
    const next = current.nextElementSibling;
    if (child.dataset.motionTile != null && current.dataset.motionTile === child.dataset.motionTile) {
      for (const name of ['riichi','called','last']) current.classList.toggle(name, child.classList.contains(name));
    } else if (child.dataset.motionTile == null && current.className === child.className) {
      updateRiverChildren(current, child);
    } else {
      current.replaceWith(child);
    }
    current = next;
  }
  while (current) {
    const next = current.nextElementSibling;
    current.remove();
    current = next;
  }
}

let riverView = null;
const riverContents = new WeakMap();
function renderRivers(g) {
  const container = $('rivers');
  if (!riverView || riverView.code !== room.code || riverView.hand !== g.commitment || riverView.seat !== g.seat) {
    container.replaceChildren();
    riverView = {code:room.code, hand:g.commitment, seat:g.seat};
  }
  g.players.forEach((player, seat) => {
    let river = container.children[seat];
    if (!river) {
      river = document.createElement('div');
      river.setAttribute('role', 'group');
      river.className = 'discard-river river' + (seat - g.seat + 4) % 4;
      river.dataset.riverSeat = seat;
      container.append(river);
    }
    river.setAttribute('aria-label', player.name + '的牌河');
    const {html} = riverLayout(player.discards, g.lastDiscard?.seat === seat ? g.lastDiscard.tile : null);
    if (riverContents.get(river) === html) return;
    const previous = river.querySelector('.river-extension');
    const follow = !previous || previous.scrollWidth - previous.clientWidth - previous.scrollLeft <= 1;
    const template = document.createElement('template');
    template.innerHTML = html;
    updateRiverChildren(river, template.content);
    riverContents.set(river, html);
    const extension = river.querySelector('.river-extension');
    if (follow && extension) extension.scrollLeft = extension.scrollWidth;
  });
}

// Turn a mouse wheel or trackpad along the row in each seat's orientation.
$('rivers').addEventListener('wheel', event => {
  const extension = event.target.closest('.river-extension');
  if (!extension || event.ctrlKey || extension.scrollWidth <= extension.clientWidth) return;
  const seat = Number(extension.closest('[data-river-seat]').dataset.riverSeat);
  const rel = (seat - room.game.seat + 4) % 4;
  const {deltaX, deltaY} = event;
  const along = [deltaX, -deltaY, -deltaX, deltaY][rel];
  const across = rel % 2 ? deltaX : deltaY;
  const distance = Math.abs(along) >= Math.abs(across) ? along : across;
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? extension.clientWidth : 1;
  extension.scrollLeft += distance * unit;
  event.preventDefault();
}, {passive:false});

function renderTable(g, foldingDiscard = null) {
  renderHud(g);
  const racks = [];
  g.players.forEach((p, i) => {
    const rel = (i - g.seat + 4) % 4;
    const melds = p.melds.map(m => '<div title="' + esc(labelsForMeld(m)) + '">' + meldTilesHTML(m, i) + '</div>').join('');
    if (rel) {
      const hand = opponentHandHTML(g, i, settlement.elapsed(g)) + emptyDrawSlot(p);
      racks.push('<div class="seat-line seat-line' + rel + '"><div aria-label="' + esc(p.name) + '的手牌" class="opponent-hand hand' + rel + '">' + hand + '</div>' +
        '<div class="seat-melds meld' + rel + '" role="group" aria-label="' + esc(p.name) + '的副露">' + melds + '</div></div>');
    } else {
      $('meld0').innerHTML = melds;
    }
  });
  $('seats').innerHTML = racks.join('');
  renderRivers(g);
  renderDoraPanel($('indicator'), g.doraIndicators, g.commitment || '', roomRules());
  const player = g.players[g.seat];
  const cutType = choosingRiichi ? 'riichi' : 'discard';
  const cuts = new Set(g.actions.filter(a => a.type === cutType).map(a => a.tile));
  const postCallDiscard = g.turn === g.seat && g.phase === 'turn' && player.drawnTile == null;
  const automaticCut = g.controls?.autoDiscard && player.drawnTile != null;
  const rack = $('own-rack');
  rack.classList.toggle('choosing-riichi', choosingRiichi);
  rack.setAttribute('role', 'group');
  rack.setAttribute('aria-label', choosingRiichi ? '选择立直宣言牌' : '我的手牌');
  const manual = g.controls?.autoSort === false && !g.result;
  const sortable = manual && !busy && !offline;
  let order = player.hand;
  if (manual) {
    for (const edit of rackEdits) {
      if (edit.cohort === session && edit.commitment === g.commitment) order = moveTileBefore(order, edit.tile, edit.before);
    }
  }
  const html = order.map(tile => {
    const legal = !player.riichi && !automaticCut && !choosingMeld && cuts.has(tile);
    const classes = ['hand-tile'];
    if (postCallDiscard && !cuts.has(tile)) classes.push('kuikae');
    if (tile === player.drawnTile) classes.push('drawn');
    if (tile === selected) classes.push('selected');
    if (choosingRiichi && legal) classes.push('riichi-candidate');
    const pressed = settings.discardMode === 'confirm' && !choosingRiichi && !player.riichi ? ' aria-pressed="' + (selected === tile) + '"' : '';
    const attrs = 'data-tile="' + tile + '"' + pressed + ((legal || sortable) && !busy && !offline ? '' : ' disabled');
    return tileHTML(tile, classes.join(' '), attrs);
  }).join('') + emptyDrawSlot(player);
  handRack.render(room.code + '/' + g.seat + '/' + g.commitment, html, sortable, foldingDiscard);
  tableMotion.refresh();
}
function seatModal(seat) {
  const g = game(),
    p = g.players[seat];
  if (!p) return;
  const declaration = p.riichi === 2 ? '双立直' : '立直';
  const discards = p.discards.map(d => '<span class="expanded-tile">' + tileHTML(d.tile) + (d.riichi ? '<small>' + declaration + '</small>' : d.called ? '<small>已鸣</small>' : '') + '</span>').join('');
  const melds = p.melds.map(m => '<div class="expanded-meld"><span>' + labelsForMeld(m) + '</span>' + meldTilesHTML(m, seat) + '</div>').join('');
  openModal('seat', '座位详情', '<p>' + winds[p.wind] + '家 · ' + esc(p.name) + (p.points != null ? ' · ' + fmt(tablePoints(g, seat)) + ' 点' : '') + '</p><h3>牌河</h3>' + (discards ? '<div class="expanded-river">' + discards + '</div>' : '<p>尚未打出手牌。</p>') + '<h3>副露与杠</h3>' + (melds || '<p>尚无副露或杠。</p>'));
}
function labelsForMeld(m) {
  if (m.type !== 'kan') return labels[m.type];
  if (!m.open) return '暗杠';
  return Number.isInteger(m.addedTile) ? '加杠' : '大明杠';
}
function meldChoices(g, type) {
  const options = [];
  g.actions.forEach((action, i) => {
    if (action.type !== type) return;
    const tiles = action.tiles;
    const name = labels[type] + ' · ' + tiles.map(tileName).join('、');
    options.push('<button type="button" class="meld-option" data-act="' + i + '" aria-label="' + esc(name) + '" title="' + esc(name) + '">' +
      tiles.map(t => tileHTML(t, 'choice-tile')).join('') + '</button>');
  });
  const pass = g.actions.findIndex(a => a.type === 'pass');
  const skip = pass === -1 ? '' : '<button class="btn subtle small" data-action="pass" data-act="' + pass + '">跳过</button>';
  return '<div class="meld-options" role="group" aria-label="选择' + labels[type] + '的手牌">' + options.join('') + '</div>' +
    '<div class="meld-navigation">' + btn('cancel-meld', '返回', 'subtle small') + skip + '</div>';
}
function actionButtons(g) {
  if (choosingRiichi) return btn('cancel-riichi', '取消立直', 'subtle small');
  if (choosingMeld) return meldChoices(g, choosingMeld);
  const actions = g.actions, parts = [];
  if (settings.discardMode === 'confirm' && selected != null) {
    const idx = actions.findIndex(a => a.type === 'discard' && a.tile === selected);
    if (idx >= 0) parts.push('<button class="btn primary small" data-act="' + idx + '">打出 ' + tileName(selected) + '</button>');
  }
  const types = [...new Set(actions.map(a => a.type).filter(t => t !== 'discard'))];
  const offered = g.phase === 'claim' ? g.addedKan || g.lastDiscard : null;
  for (const type of types) {
    const group = actions.filter(a => a.type === type),
      idx = actions.indexOf(group[0]),
      many = group.length > 1 || type === 'riichi';
    const style = ['tsumo', 'ron', 'riichi'].includes(type) ? 'primary' : 'subtle';
    const label = type === 'ron' && g.addedKan ? '抢杠和' : labels[type];
    let context = '';
    if (offered && type !== 'pass') {
      const source = g.addedKan ? g.addedKan.type === 'ankan' ? '暗杠' : '加杠' : '打出';
      const description = esc(label + ' · ' + g.players[offered.seat].name + source + tileName(offered.tile));
      context = ' title="' + description + '" aria-label="' + description + '"';
    }
    parts.push('<button class="btn ' + style + ' small" data-action="' + type + '"' + context + ' ' + (many ? 'data-group="' + type + '"' : 'data-act="' + idx + '"') + '>' + label + '</button>');
  }
  const player = g.players[g.seat];
  if ((player.riichi || g.controls?.autoDiscard) && g.phase === 'turn' &&
      types.some(type => ['tsumo', 'ankan', 'kakan'].includes(type))) {
    const idx = actions.findIndex(a => a.type === 'discard' && a.tile === player.drawnTile);
    if (idx >= 0) parts.push('<button class="btn subtle small" data-action="tsumogiri" data-act="' + idx +
      '" title="摸切' + tileName(player.drawnTile) + '">跳过</button>');
  }
  return parts.join('');
}
function renderHandControls(g) {
  const editing = controlEdit?.cohort === session && controlEdit.commitment === g.commitment;
  for (const button of $('hand-controls').children) {
    const key = button.dataset.handControl;
    const value = (editing ? controlEdit.desired[key] : undefined) ?? g.controls?.[key] ?? DEFAULT_HAND_CONTROLS[key];
    button.setAttribute('aria-pressed', String(value));
    button.disabled = offline || Boolean(g.result);
  }
}

function renderControls(g) {
  if (!g) return;
  renderHandControls(g);
  let control;
  if (offline) {
    control = btn('refresh', '重新连接', 'subtle small');
  } else if (g.result) {
    control = settlement.canOpen ? btn('result', '查看结算', 'subtle small') : '';
  } else {
    control = actionButtons(g);
  }
  $('game-title').textContent = modes[room.mode];
  $('action-choices').classList.toggle('choosing-meld', Boolean(choosingMeld));
  $('action-choices').innerHTML = control;
  if (busy) $('action-choices').querySelectorAll('button').forEach(b => b.disabled = true);
}
function render(foldingDiscard = null) {
  if (!room) {
    setTileRules();
    showScreen('hall');
    renderHall();
    return;
  }
  if (!room.game) {
    showScreen('lobby');
    renderLobby();
    return;
  }
  showScreen('game');
  renderTable(room.game, foldingDiscard);
  renderControls(room.game);
}

function openModal(kind, title, body) {
  if (kind !== modalKind) tableAudio.cancelPreview();
  if (kind !== 'result') delete $('modal').dataset.peek;
  modalKind = kind;
  $('modal').dataset.kind = kind;
  $('modal-title').textContent = title;
  $('modal-body').innerHTML = '<div class="modal-content">' + body + '</div>';
  if (!$('modal').open) $('modal').showModal();
}
function closeModal() {
  $('modal').close();
}
function rememberCommitment(s) {
  if (!s.fair?.commitment || s.status !== 'playing') return;
  const index = s.records.length,
    key = 'proofs:' + s.code,
    proofs = read(key, {});
  if (!proofs[index]) {
    proofs[index] = s.fair.commitment;
    save(key, proofs);
  }
}
function accept(s, cohort, newPractice = false) {
  if (cohort !== session || s.code !== cohort.code) return;
  if (room && s.version < room.version) return;
  if (room?.game?.result && s.game?.commitment !== room.game.commitment && settlement.holdsNext()) {
    // A late observer may still be reading the scored hand when another
    // connection receives the next deal. Keep the newest snapshot for later.
    if (!deferredRoom || s.version >= deferredRoom.version) deferredRoom = s;
    settlement.queueNext();
    return;
  }
  const syncOnly = offline || resyncTable || document.hidden;
  resyncTable = document.hidden;
  if (!offline && room?.version === s.version) {
    decisionTimer.sync(s.game?.commitment, s.decisionClock);
    return;
  }
  offline = false;
  const prev = room;
  if (prev?.game?.result && s.game?.result && prev.game.commitment === s.game.commitment) {
    room = s;
    settlement.sync(s);
    renderControls(s.game);
    if (deferredRoom && !settlement.holdsNext()) resumeSettlement();
    return;
  }
  // A ready acknowledgement only changes the room version and deadlines.
  // Keep the current tile selection, riichi choices and any running animations.
  if (!syncOnly && prev?.status === 'playing' && s.status === 'playing' &&
      prev.game.commitment === s.game.commitment && prev.game.publicLog.length === s.game.publicLog.length &&
      JSON.stringify(prev.game) === JSON.stringify(s.game)) {
    room = s;
    decisionTimer.sync(s.game.commitment, s.decisionClock);
    return;
  }
  if (prev?.game?.commitment !== s.game?.commitment) resetSettlement();
  const sameHand = !syncOnly && prev?.code === s.code && prev.game?.seat === s.game?.seat &&
    s.game?.commitment && prev.game?.commitment === s.game.commitment;
  const before = sameHand ? tableMotion.capture(prev.game) : null;
  if (!sameHand) {
    tableMotion.cancel();
    handRack.reset();
  }
  // A reply from another seat updates the room version even while the same
  // discard is still available. Keep this selector open for that discard alone.
  const sameCall = choosingMeld && prev?.game?.phase === 'claim' && s.game?.phase === 'claim' &&
    s.game.commitment === prev.game.commitment && !s.game.addedKan &&
    s.game.lastDiscard?.tile === prev.game.lastDiscard?.tile &&
    s.game.actions.some(action => action.type === choosingMeld);
  // A manual reorder can be acknowledged while a tile is selected or a
  // riichi discard is being chosen. The legal play has not changed.
  const rackOnly = sameHand && s.game.controls?.autoSort === false &&
    prev.game.controls?.autoSort === false && prev.game.publicLog.length === s.game.publicLog.length &&
    prev.game.players[s.game.seat].hand.some((tile, i) => tile !== s.game.players[s.game.seat].hand[i]) &&
    JSON.stringify(prev.game.actions) === JSON.stringify(s.game.actions);
  if (!sameCall && !rackOnly) clearChoice();
  room = s;
  setTileRules(roomRules(s));
  const screen = s.status === 'lobby' ? 'lobby' : 'game';
  setAddress(screen, s.code, true);
  Object.assign(cohort, {mode:s.mode, status:s.status, round:s.game ? roundName(s.game) : null});
  storeSeat(cohort);
  rememberCommitment(s);
  const ownDiscard = before && s.game.publicLog.slice(before.game.publicLog.length).find(event =>
    event.seat === s.game.seat && (event.type === 'discard' || event.type === 'riichi'));
  render(ownDiscard?.tile ?? null);
  // The opening snapshot has no prior rack to animate. Sound the move shown
  // on a newly dealt table, while a reconnect only restores its latest state.
  const freshDeal = !syncOnly && s.game &&
    (newPractice || prev?.code === s.code && prev.game?.commitment !== s.game.commitment);
  if (freshDeal) {
    const events = s.game.publicLog;
    const opening = events.at(-1)?.type === 'ron'
      ? events.slice(events.findLastIndex(event => event.type !== 'ron') + 1) : events.slice(-1);
    for (const move of opening) {
      if (!Number.isInteger(move.seat) || !['discard','riichi','chi','pon','kan','ankan','kakan','ron','tsumo'].includes(move.type)) continue;
      const rel = (move.seat - s.game.seat + 4) % 4;
      tableAudio.play(declarationSound(move, s.game.result), rel, 0, move.voice ?? s.seats[move.seat]?.voice);
      if (move.type === 'riichi') tableAudio.play('discard', rel);
    }
  }
  const playback = before ? tableMotion.play(before, s.game, s.seats) : Promise.resolve();
  if (ownDiscard) void playback.then(() => handRack.releaseDiscard(ownDiscard.tile));
  decisionTimer.sync(s.game?.commitment, s.decisionClock, tableMotion.playing ? playback : null);
  if (s.game?.result) {
    settlement.start(s, playback, {silent: !sameHand && !freshDeal});
  } else if ($('modal').open) {
    if (modalKind === 'room-rules') syncRuleDialog(prev, s);
  }
}

function resetSettlement() {
  deferredRoom = null;
  settlement.reset();
  decisionTimer.clear();
}

function resumeSettlement() {
  if (deferredRoom && !settlement.holdsNext()) {
    const s = deferredRoom;
    deferredRoom = null;
    accept(s, session);
  } else {
    void refresh(true);
  }
}

async function sendSettlement(op, commitment) {
  const cohort = session;
  if (!cohort || game()?.commitment !== commitment) return;
  const snapshot = await request('/' + cohort.code + '/' + op, {
    token:cohort.token, data:{version:room.version, commitment}
  });
  if (session === cohort) accept(snapshot, cohort);
}

async function sendDecisionReady(commitment, decisionId) {
  const cohort = session;
  if (!cohort || document.hidden || game()?.commitment !== commitment) return;
  const s = await request('/' + cohort.code + '/decision-ready', {
    token:cohort.token, data:{commitment, decisionId}
  });
  if (session === cohort) accept(s, cohort);
}

async function request(path, {
  token,
  data,
  signal,
  base = '/api/rooms'
} = {}) {
  let res;
  try {
    res = await fetch(base + path, {
      method: data ? 'POST' : 'GET',
      headers: {
        ...(data ? {
          'Content-Type': 'application/json'
        } : {}),
        ...(token ? {
          Authorization: 'Bearer ' + token
        } : {})
      },
      ...(data ? {
        body: JSON.stringify(data)
      } : {}),
      cache: 'no-store', signal
    });
  } catch {
    throw new Error('无法连接牌桌，请检查网络后重试');
  }
  let j;
  try {
    j = await res.json();
  } catch {
    throw new Error('牌桌服务暂时不可用，请稍后重试');
  }
  if (!res.ok) {
    const err = new Error(j.error || '牌桌请求失败');
    err.status = res.status;
    throw err;
  }
  return j;
}
function hallRequest(path, options) {
  return request(path, {...options, base:'/api/lobbies'});
}
async function syncHallPreferences() {
  const state = hall.state;
  if (session || syncingHallPreferences || !state?.reserved || !state.preferences || hall.offline) return;
  const {voice, autoSort} = settings;
  if (state.preferences.voice === voice && state.preferences.autoSort === autoSort) return;
  syncingHallPreferences = true;
  try {
    const updated = await hallRequest('/' + state.code + '/preferences', {
      token:hallToken, data:{mode:state.reserved, voice, autoSort}
    });
    if (!session) hall.accept(updated);
  } catch {
    // The lease heartbeat reads the committed preferences and retries on reconnect.
    return;
  } finally {
    syncingHallPreferences = false;
  }
  // A second click or another tab can change the desired settings in flight.
  void syncHallPreferences();
}
function markDisconnected() {
  if (offline) return;
  offline = true;
  decisionTimer.clear();
  tableMotion.cancel();
  clearChoice();
  render();
}

function watchRoom(cohort) {
  if (roomUpdates?.seat === cohort) return;
  roomUpdates?.close();
  roomUpdates = null;
  if (!cohort) return;
  roomUpdates = followRoom(cohort, {
    knownVersion:() => offline ? 0 : Math.max(room?.version ?? 0, deferredRoom?.version ?? 0),
    read:async signal => {
      const s = await request('/' + cohort.code, {token:cohort.token, signal});
      if (!signal.aborted) accept(s, cohort);
      return s.version;
    },
    disconnected:markDisconnected,
    readError:e => {
      if (cohort !== session) return;
      if ([401,403,404].includes(e.status)) {
        sessions = read('sessions', sessions);
        if (sessions[cohort.code]?.token === cohort.token) delete sessions[cohort.code];
        save('sessions', sessions);
        tableMotion.cancel();
        resetSettlement();
        session = room = null;
        watchRoom(null);
        save('active', '');
        setHallAddress(true);
        toast(e.message);
        render();
        hall.start();
      } else if (e.status !== 409) markDisconnected();
    }
  });
}

function refresh(force = false) {
  if (session && !document.hidden && (!busy || force)) {
    watchRoom(session);
    return roomUpdates.refresh();
  }
}
async function leaveWaitingQueue() {
  if (!hall.state) await hall.refresh();
  if (!hall.state?.reserved) return !hall.state?.match || hall.state.match.code === dismissedMatch;
  const snapshot = await hallRequest('/' + hall.code + '/cancel', {token:hallToken, data:{}});
  hall.accept(snapshot);
  return !snapshot.match;
}
async function enterPractice(form) {
  if (busy) return;
  const name = nickname() || '你';
  const mode = String(form.get('mode') || settings.mode);
  if (nickname() && !validNickname()) {
    formError('昵称需为 1 至 12 个字');
    return;
  }
  setBusy(true);
  try {
    if (!await leaveWaitingQueue()) return;
    const s = await request('', {
      data:{name, autoSort:settings.autoSort, voice:settings.voice, mode, practice:true}
    });
    const next = {
      code: s.code,
      token: s.token,
      practice: s.practice
    };
    storeSeat(next);
    save('active', s.code);
    settings.mode = mode;
    save('settings', settings);
    hall.stop();
    session = next;
    room = null;
    resetSettlement();
    if ($('modal').open) closeModal();
    setAddress(s.status === 'lobby' ? 'lobby' : 'game', s.code);
    accept(s, next, true);
    if (!document.hidden) watchRoom(next);
  } catch (e) {
    formError(e.message);
  } finally {
    setBusy(false);
  }
}
async function mutate(op, action) {
  if (busy || !room) return;
  if (tableMotion.playing && op === 'action') return;
  const cohort = session;
  setBusy(true);
  try {
    const s = await request('/' + room.code + '/' + op, {
      token: cohort.token,
      data: {
        version: room.version,
        ...(op === 'action' && room.decisionClock?.id ? {
          commitment:room.game.commitment, decisionId:room.decisionClock.id
        } : {}),
        ...(action ? {
          action
        } : {})
      }
    });
    if (cohort !== session) return;
    if ($('modal').open) closeModal();
    clearChoice();
    accept(s, cohort);
  } catch (e) {
    if (e.status === 409) {
      toast('牌桌已更新，请按当前牌面操作。');
      void refresh(true);
    } else formError(e.message);
  } finally {
    setBusy(false);
  }
}

async function toggleHandControl(key) {
  const g = game();
  if (!Object.hasOwn(DEFAULT_HAND_CONTROLS, key) || !g || g.result || offline) return;
  const cohort = session, commitment = g.commitment;
  const existing = controlEdit?.cohort === cohort && controlEdit.commitment === commitment;
  const edit = existing ? controlEdit : {cohort, commitment, desired:{}};
  const actual = g.controls ?? DEFAULT_HAND_CONTROLS;
  edit.desired[key] = !(edit.desired[key] ?? actual[key]);
  if (existing) {
    renderHandControls(g);
    return;
  }

  controlEdit = edit;
  renderHandControls(g);
  try {
    while (session === cohort && game()?.commitment === commitment && !game().result) {
      const current = game().controls ?? DEFAULT_HAND_CONTROLS;
      const patch = Object.fromEntries(Object.entries(edit.desired).filter(([k, value]) => current[k] !== value));
      if (!Object.keys(patch).length) break;
      const updated = await request('/' + cohort.code + '/controls', {
        token:cohort.token, data:{version:room.version, commitment, controls:patch}
      });
      if (session === cohort && controlEdit === edit && Object.hasOwn(patch, 'autoSort') && updated.game?.commitment === commitment) {
        settings.autoSort = updated.game.controls.autoSort;
        save('settings', settings);
      }
      accept(updated, cohort);
    }
  } catch (error) {
    if (session === cohort && game()?.commitment === commitment && !game().result) {
      toast(error.message);
      await refresh(true);
    }
  } finally {
    if (controlEdit === edit) {
      controlEdit = null;
      if (game()) renderHandControls(game());
    }
  }
}
async function moveRackTile(tile, before) {
  const cohort = session, commitment = game()?.commitment;
  if (!cohort || !commitment || busy || offline || game().result || game().controls?.autoSort !== false) return;
  rackEdits.push({cohort, commitment, tile, before});
  renderTable(game());
  if (rackEdits.length !== 1) return;
  // Serialize this seat's moves. Meanwhile newer snapshots can advance the
  // round and the rack can still preview follow-up drags or submit a discard.
  while (rackEdits.length) {
    const edit = rackEdits[0];
    let snapshot;
    try {
      if (edit.cohort === session && edit.commitment === game()?.commitment && !game().result && game().controls?.autoSort === false) {
        snapshot = await request('/' + edit.cohort.code + '/rack-order', {
          token:edit.cohort.token, data:{version:room.version, commitment:edit.commitment, tile:edit.tile, before:edit.before}
        });
      }
    } catch (error) {
      if (edit.cohort === session && game()?.commitment === edit.commitment) {
        if (error.status !== 409) toast(error.message);
        await refresh(true);
      }
    }
    rackEdits.shift();
    if (edit.cohort !== session || !game()) continue;
    if (snapshot) accept(snapshot, edit.cohort);
    renderTable(game());
  }
}
async function resume(code = read('active', ''), replace = false) {
  if (!sessions[code]) return;
  const cohort = sessions[code];
  hall.stop();
  if (dismissedMatch === code) rememberReturn('');
  setAddress(cohort.status === 'lobby' ? 'lobby' : 'game', code, replace);
  if (session === cohort && room) { render(); return; }
  tableMotion.cancel();
  session = cohort;
  if (cohort.lobbyCode) hall.select(cohort.lobbyCode);
  room = null;
  resetSettlement();
  save('active', code);
  await refresh(true);
  if (session === cohort && !room && offline) {
    render();
    toast('正在尝试恢复对局。');
  }
}
function home(update = true) {
  tableMotion.cancel();
  resetSettlement();
  if ($('modal').open) closeModal();
  if (session) {
    save('active', session.code);
    if (session.lobbyCode) {
      rememberReturn(session.code);
      hall.select(session.lobbyCode);
      save('hall-code', hall.code);
    }
  }
  session = room = null;
  watchRoom(null);
  offline = false;
  clearChoice();
  lastSubmittedClick = null;
  if (update) setHallAddress();
  render();
  hall.start();
  window.scrollTo(0, 0);
}
function route() {
  if ($('modal').open) closeModal();
  const hash = location.hash.slice(1);
  const matched = /^(?:game|lobby)\/([A-HJ-NP-Z2-9]{6})$/.exec(hash);
  if (matched && sessions[matched[1]]) { void resume(matched[1], true); return; }
  const invite = new URL(location.href).searchParams.get('room')?.toUpperCase();
  const desired = /^hall\/([0-9]{4})$/.exec(hash)?.[1] || invite;
  home(false);
  if (invite && sessions[invite]) { void resume(invite, true); return; }
  if (desired && (isHallCode(desired) || codes.test(desired)) && desired !== hall.code) {
    invitedHall = desired;
    if (validNickname()) joinModal(desired);
    else { renderHall(); nicknameField.focus(); }
    return;
  }
  setHallAddress(true);
}

function joinModal(code = invitedHall) {
  if (!validNickname()) { nicknameField.focus(); return; }
  const legacy = codes.test(code);
  openModal('join', '加入個室', '<form id="enter-form" class="form" data-kind="' +
    (legacy ? 'legacy' : 'join') + '"><label>房间码<input name="code" value="' + esc(code) +
    '" required ' + (legacy ? 'readonly' : 'maxlength="4" inputmode="numeric" pattern="[0-9]{4}" placeholder="4 位数字"') +
    ' autocomplete="off"></label><div id="form-error" class="modal-error" role="alert"></div>' +
    '<button class="btn primary wide" type="submit">加入個室</button></form>');
  $('enter-form').elements.code.focus();
}
function practiceModal() {
  openModal('practice', '人机练习', '<form id="enter-form" class="form" data-kind="practice">' +
    '<label>场制<select name="mode"><option value="east"' + (settings.mode === 'east' ? ' selected' : '') +
    '>四人东</option><option value="south"' + (settings.mode === 'south' ? ' selected' : '') +
    '>四人南</option></select></label><div id="form-error" class="modal-error" role="alert"></div>' +
    '<button class="btn primary wide" type="submit">开始练习</button></form>' + savedRooms());
}
async function changeHall(action, value) {
  if (busy || session) return;
  const cancelling = action === 'reserve' && hall.state?.reserved === value;
  const returning = action === 'join' && value === PUBLIC_HALL;
  if (!validNickname() && !cancelling && !returning) return formError('昵称需为 1 至 12 个字');
  if (action === 'join' && !isHallCode(value)) return formError('请输入 4 位数字房间码');
  const name = nickname();
  setBusy(true);
  try {
    if (returning && !name && !hall.state?.reserved) {
      selectHall(PUBLIC_HALL);
    } else if (action === 'create') {
      let key = read('creating-hall', null);
      if (!key) {
        key = crypto.randomUUID();
        save('creating-hall', key);
      }
      const next = await hallRequest('', {token:hallToken, data:{name, idempotencyKey:key}});
      save('creating-hall', null);
      selectHall(next.code, next);
    } else if (action === 'join') {
      const next = await hallRequest('/' + value + '/join', {token:hallToken, data:{name}});
      selectHall(next.code, next);
    } else {
      const next = await hallRequest('/' + hall.code + (cancelling ? '/cancel' : '/reserve'), {
        token:hallToken, data:cancelling ? {} : {mode:value, name, voice:settings.voice, autoSort:settings.autoSort}
      });
      hall.accept(next);
    }
  } catch (error) {
    formError(error.message);
    void hall.refresh();
  } finally {
    setBusy(false);
  }
}
async function joinLegacy(code) {
  if (busy || !codes.test(code) || !validNickname()) return;
  setBusy(true);
  try {
    if (!await leaveWaitingQueue()) return;
    const token = read('joining:' + code, null) || hex(crypto.getRandomValues(new Uint8Array(32)));
    save('joining:' + code, token);
    const snapshot = await request('/' + code + '/join', {
      token, data:{name:nickname(), voice:settings.voice, autoSort:settings.autoSort}
    });
    storeSeat({code, token:snapshot.token, practice:false, status:snapshot.status});
    save('joining:' + code, null);
    closeModal();
    await resume(code);
  } catch (error) {
    formError(error.message);
  } finally {
    setBusy(false);
  }
}
function savedRooms() {
  const list = Object.values(sessions).reverse().filter(s => s.code !== room?.code);
  if (!list.length) return '';
  return '<details class="saved-rooms"><summary>本机已有的牌桌（' + list.length + '）</summary><div class="modal-controls">' + list.map(s => '<button class="btn subtle small" data-resume="' + esc(s.code) + '">' + seatLabel(s) + ' ' + esc(s.lobbyCode || s.code) + '</button>').join('') + '</div></details>';
}
function rulesModal() {
  const groups = tipList.map(t => '<h3>' + t.name + '</h3><div class="tip-example">' + t.tiles.map(x => tileHTML(x)).join('') + '</div><p>' + t.desc + '</p>').join('');
  openModal('rules', '默认宇宙麻将规则',
    '<p>以四人立直麻将为基础，数牌、风牌、三元牌各自循环。個室的实际配置可在「房间规则」查看。</p>' +
    ruleExamplesHTML() +
    '<h3>循环顺子的组成</h3>' + groups +
    '<h3>禁止食替</h3><p>吃、碰后立即打出的那张牌，不能与刚从手里拿出的两张牌再组成顺子或刻子。用二三万吃一万，这一打禁一万和四万；用二四万吃三万，或用两张三万碰三万，这一打只禁三万。循环顺子也按此判定，赤五与普通五视为同一种牌。</p>' +
    '<h3>宝牌与计点</h3><p>开局翻开一张表宝指示牌。任何一家宣告杠，立即再翻一张，至多四杠、五张指示牌。抢杠也按新指示牌结算。立直和牌时，每张已翻开的表宝指示牌下方都翻开一张里宝指示牌。例如上家开过一杠，你立直自摸或荣和时，就看两张表宝、两张里宝。</p>' +
    '<p>有一发、食断、后付、切上满贯。五万、五筒、五索各有 1 张赤牌。支持复合役满，单项役满计一倍，其余役合计上限为三倍满。</p>' +
    '<h3>思考时间</h3><p>每次操作有 8 秒，超出后扣本小局共用的 30 秒长考。超时会摸切，吃碰后打出右起第一张合法舍牌。等待鸣牌或荣和时超时视作跳过。每小局重新补满长考。</p>' +
    '<h3>对局进程</h3><p>起始每家 25,000 点。荣和采用头跳。无途中流局、流局满贯、暗杠抢杠。点数不足 1,000 或已无自摸巡仍可立直。</p><p>庄家和牌或流局听牌时连庄。无击飞、无和牌终了、无听牌终了。东风场无南入，半庄无西入。</p>' +
    '<p><a href="/audio/CREDITS.txt" target="_blank" rel="noopener">音效与语音来源</a></p>');
}
let rulesAtOpen;
function roomRules(snapshot = room || hall.state) {
  return normalizeRules(snapshot?.rules ?? {});
}
function canEditRoomRules() {
  if (!session) return hall.code !== PUBLIC_HALL && hall.state?.host;
  return room?.status === 'lobby' && room.host && !room.practice;
}
function readRuleDraft(form) {
  const draft = {};
  for (const field of RULE_FIELDS) {
    const control = form.elements.namedItem(field.key);
    draft[field.key] = field.options[control.selectedIndex].value;
  }
  return draft;
}
function fillRuleDraft(form, values) {
  for (const field of RULE_FIELDS) {
    form.elements.namedItem(field.key).selectedIndex =
      field.options.findIndex(option => option.value === values[field.key]);
  }
}
function roomRulesModal() {
  if (!room && !hall.state) return;
  const editable = canEditRoomRules();
  rulesAtOpen = roomRules();
  const description = !session ? '予約开局时使用当前個室的房规。' : editable ? '设置保存后对全桌生效，开局时锁定。' :
    room.practice ? '本场使用默认宇宙麻将规则。' :
    room.status === 'lobby' ? '房主可在开局前修改以下规则。' : '以下是本场开局时锁定的规则。';
  const groups = new Map();
  for (const field of RULE_FIELDS) {
    const { key, label, group, help, options } = field;
    const value = rulesAtOpen[key];
    let control;
    if (editable) {
      const choices = options.map((option, i) => '<option value="'+i+'"'+
        (option.value === value ? ' selected' : '')+'>'+esc(option.label)+'</option>').join('');
      control = '<select id="rule-'+esc(key)+'" name="'+esc(key)+'">'+choices+'</select>';
    } else {
      const choice = options.find(option => option.value === value);
      control = '<output>'+esc(choice.label)+'</output>';
    }
    const name = editable ? '<label for="rule-'+esc(key)+'">'+esc(label)+'</label>' : '<strong>'+esc(label)+'</strong>';
    const line = '<div class="rule-setting"><div>'+name+(help ? '<small>'+esc(help)+'</small>' : '')+
      '</div>'+control+'</div>';
    if (!groups.has(group)) groups.set(group, { lines: [], changed: false });
    const section = groups.get(group);
    section.lines.push(line);
    section.changed ||= value !== DEFAULT_RULES[key];
  }
  const fields = [...groups].map(([group, section], index) =>
    '<details class="rule-group"' + (index === 0 || section.changed ? ' open' : '') + '><summary>' +
    esc(group) + '<small>' + section.lines.length + ' 项</small></summary>' + section.lines.join('') + '</details>'
  ).join('');
  const controls = editable ? '<div class="rule-actions"><div id="rule-message" class="rule-message" role="status"></div>'+
    '<div class="modal-controls"><button type="button" data-cmd="reset-rules" class="btn subtle small">恢复默认</button>'+
    '<button id="reload-rules" type="button" class="btn subtle" data-cmd="reload-rules" hidden>载入最新配置</button>'+
    '<button id="rule-submit" type="submit" class="btn primary">保存房规</button></div></div>' :
    '<div id="rule-message" class="rule-message" role="status"></div>';
  openModal('room-rules', editable ? '设置房间规则' : '本桌规则',
    '<p>'+description+'</p><form id="room-rules-form">'+fields+controls+'</form>');
}
function changedRuleCount(left, right) {
  return Object.keys(DEFAULT_RULES).filter(key => left[key] !== right[key]).length;
}
function ruleMessage(message) {
  const target = $('rule-message');
  if (target) target.textContent = message;
}
function conflictNotice() {
  ruleMessage('房规已在另一页面更改。载入最新配置后可继续编辑。');
  $('rule-submit').disabled = true;
  $('reload-rules').hidden = false;
}
function syncRuleDialog(previous, next) {
  if (previous?.status !== next.status || previous?.host !== next.host) {
    roomRulesModal();
    return;
  }
  const rules = roomRules(next);
  if (changedRuleCount(rulesAtOpen, rules) === 0) return;
  if (!canEditRoomRules() || changedRuleCount(readRuleDraft($('room-rules-form')), rulesAtOpen) === 0) {
    roomRulesModal();
  } else {
    conflictNotice();
  }
}
function resetRuleDraft() {
  if (!canEditRoomRules() || modalKind !== 'room-rules') return;
  fillRuleDraft($('room-rules-form'), DEFAULT_RULES);
  if (!changedRuleCount(rulesAtOpen, roomRules())) {
    ruleMessage('已恢复默认值，保存后生效。');
  }
}
async function saveRoomRules(form) {
  if (busy || !canEditRoomRules()) return;
  if (changedRuleCount(rulesAtOpen, roomRules())) {
    conflictNotice();
    return;
  }
  const cohort = session;
  const rules = readRuleDraft(form);
  const submit = $('rule-submit');
  const controls = [...form.querySelectorAll('select,button')];
  for (const control of controls) control.disabled = true;
  setBusy(true);
  try {
    const updated = cohort ? await request('/' + cohort.code + '/rules', {
      token:cohort.token, data:{version:room.version, rules}
    }) : await hallRequest('/' + hall.code + '/rules', {
      token:hallToken, data:{version:hall.state.version, rules}
    });
    if (session !== cohort) return;
    if (modalKind === 'room-rules') closeModal();
    if (cohort) accept(updated, cohort);
    else hall.accept(updated);
    toast('房间规则已保存');
  } catch (error) {
    if (session !== cohort) return;
    if (error.status === 409 || error.status === 403) {
      try {
        if (cohort) accept(await request('/' + cohort.code, {token:cohort.token}), cohort);
        else hall.accept(await hallRequest('/' + hall.code, {token:hallToken}));
      } catch {
        await refresh(true);
      }
    }
    if (session !== cohort || modalKind !== 'room-rules') return;
    if (canEditRoomRules() && changedRuleCount(rulesAtOpen, roomRules())) {
      conflictNotice();
    } else {
      ruleMessage(error.status === 409 && canEditRoomRules() ? '房间状态已更新，请再次保存。' : error.message);
    }
  } finally {
    setBusy(false);
    if ($('rule-submit') === submit && canEditRoomRules()) {
      for (const control of controls) control.disabled = false;
      submit.disabled = Boolean(changedRuleCount(rulesAtOpen, roomRules()));
    }
  }
}
function settingsModal(inGame = false) {
  const toggle = (key, label, checked) => '<label class="settings-row">' + label +
    '<input class="setting-option" type="checkbox" data-setting="' + key + '"' + (checked ? ' checked' : '') + '></label>';
  const level = settings.sound ? settings.volume : 0;
  const footer = inGame ? '<div class="game-menu-links">' +
    btn('room-rules', '本桌规则', 'subtle small') + btn('rules', '规则手册', 'subtle small') +
    btn('home', '返回大厅', 'subtle small') + '</div>' : savedRooms();
  openModal(inGame ? 'game-menu' : 'settings', inGame ? '对局菜单' : '牌桌设置',
    '<div class="table-settings">' +
    (!room ? toggle('initial-sort', '新牌桌自动理牌', settings.autoSort) : '') +
    toggle('single-discard', '单击直接出牌', settings.discardMode === 'single') +
    toggle('right-click-shortcut', '右键摸切/跳过', settings.rightClickShortcut) +
    toggle('double-click-shortcut', '左键双击摸切/跳过', settings.doubleClickShortcut) +
    '<label class="settings-row rule-setting">选择立直宣言牌时双击/右键<select data-setting="riichi-shortcut">' +
    '<option value="manual"' + (settings.riichiShortcut === 'manual' ? ' selected' : '') + '>不响应</option>' +
    '<option value="rightmost"' + (settings.riichiShortcut === 'rightmost' ? ' selected' : '') + '>打出最右侧合法宣言牌</option>' +
    '</select></label>' +
    '<label class="settings-row">音效音量<span class="volume-setting"><input type="range" min="0" max="100" step="1" data-setting="volume" value="' +
    level + '"><output>' + level + '%</output></span></label>' +
    '<details class="audio-credits"><summary>音源出处</summary><dl>' +
    '<dt>舍牌、供托棒、报役音与男声</dt><dd><a href="https://tnosite.com/board-game_casino_mahjong_sound-effects-2/" target="_blank" rel="noopener">T-STUDIO</a></dd>' +
    '<dt>倒计时与音量提示音</dt><dd><a href="https://tnosite.com/staging-se/" target="_blank" rel="noopener">T-STUDIO</a></dd>' +
    '<dt>女声</dt><dd><a href="https://booth.pm/ja/items/5063296" target="_blank" rel="noopener">とろちゃん</a></dd>' +
    '</dl><a href="/audio/CREDITS.txt" target="_blank" rel="noopener">音源明细</a></details></div>' + footer);
}
function menuModal() {
  if (room?.game) settingsModal(true);
}

function recordsModal() {
  if (!room) return;
  const key = read('proofs:' + room.code, {});
  openModal('records', '本桌牌谱', (room.records.length ? '' : '<p>每局结束后，这里会显示随机种子、初始牌山和行动记录。</p>') + room.records.map((rec, i) => '<section class="history-record"><h3>' + esc(rec.round) + '</h3><p>' + (key[i] ? '本机留有开局承诺，可比对后复算。' : '本机未留存开局承诺，可复算牌山。') + '</p><div class="modal-controls"><button class="btn subtle small" data-download="' + i + '">下载牌谱</button><button class="btn subtle small" data-verify="' + i + '">核验本局</button></div><p id="verify-' + i + '" role="status"></p></section>').join('') + proofLink());
}
function proofLink() {
  return '<div class="modal-controls"><a href="/fairness.html">查看可公开复算的发牌算法</a></div>';
}
async function verify(i) {
  const current = room,
    record = current?.records[i],
    out = $('verify-' + i);
  if (!record || !out) return;
  out.textContent = '正在复算…';
  try {
    const anchor = read('proofs:' + current.code, {})[i],
      ok = await verifyRecord(record, anchor);
    out.textContent = ok ? anchor ? '通过：开局承诺、牌山、起手牌和摸牌顺序均一致。' : '通过：牌山、起手牌和摸牌顺序均可复算。' : '核验失败，请检查记录和开局承诺。';
  } catch {
    out.textContent = '当前环境未能完成核验，可下载牌谱后离线复核。';
  }
}
function download(i) {
  const r = room?.records[i];
  if (!r) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(r, null, 2)], {
    type: 'application/json'
  }));
  a.download = room.code + '-' + String(i + 1) + '.json';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
async function copyRoom(code) {
  if (!code) return;
  const url = new URL(location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('room', code);
  const invite = '来打宇宙麻将！房间码 ' + code + ' ' + url.toString();
  try {
    await navigator.clipboard.writeText(invite);
    toast('邀请链接和房间码已复制');
  } catch {
    openModal('invite', '复制邀请', '<p>选中并复制以下邀请。</p><div class="code-block">' + esc(invite) + '</div>');
  }
}
async function command(cmd, mode) {
  if (busy && !['sound', 'rules', 'settings', 'close', 'players'].includes(cmd)) return;
  switch (cmd) {
    case 'home':
      home();
      break;
    case 'practice':
    case 'new-practice':
      practiceModal();
      break;
    case 'resume':
      await resume();
      break;
    case 'hall-create':
      await changeHall('create');
      break;
    case 'hall-join':
      joinModal();
      break;
    case 'hall-public':
      await changeHall('join', PUBLIC_HALL);
      break;
    case 'hall-reserve':
      if (mode === 'east' || mode === 'south') await changeHall('reserve', mode);
      break;
    case 'hall-copy':
      await copyRoom(hall.code);
      break;
    case 'hall-rules':
    case 'room-rules':
    case 'reload-rules':
      roomRulesModal();
      break;
    case 'reset-rules':
      resetRuleDraft();
      break;
    case 'settings':
      settingsModal();
      break;
    case 'rules':
      rulesModal();
      break;
    case 'close':
      closeModal();
      break;
    case 'sound':
      settings.sound = !settings.sound;
      save('settings', settings);
      settingsIcons();
      tableAudio.setEnabled(settings.sound);
      toast(settings.sound ? '音效已开启' : '音效已关闭');
      break;
    case 'start':
      await mutate(cmd);
      break;
    case 'confirm-score':
      await settlement.confirm();
      break;
    case 'game-menu':
      menuModal();
      break;
    case 'cancel-riichi':
      clearChoice();
      render();
      $('action-choices').querySelector('[data-action="riichi"]')?.focus();
      break;
    case 'cancel-meld': {
      const previous = choosingMeld;
      clearChoice();
      render();
      $('action-choices').querySelector('[data-group="' + previous + '"]')?.focus();
      break;
    }
    case 'records':
      recordsModal();
      break;
    case 'result':
      settlement.open();
      break;
    case 'copy-room':
      await copyRoom(room?.code);
      break;
    case 'refresh':
      await refresh(true);
      break;
  }
}
document.addEventListener('click', e => {
  const target = e.target.closest('button,a.brand');
  if (!target || target.disabled) return;
  if (target.classList.contains('brand')) {
    e.preventDefault();
    home();
    return;
  }
  const d = target.dataset;
  if (d.voice) {
    if (session || busy || document.body.dataset.screen !== 'hall') return;
    if (['original','female'].includes(d.voice) && settings.voice !== d.voice) {
      settings.voice = d.voice;
      save('settings', settings);
      renderHallVoice();
      void syncHallPreferences();
    }
    return;
  }
  if (d.handControl) {
    void toggleHandControl(d.handControl);
    return;
  }
  if (d.cmd) {
    void command(d.cmd, d.mode);
    return;
  }
  if (d.download != null) {
    download(Number(d.download));
    return;
  }
  if (d.verify != null) {
    void verify(Number(d.verify));
    return;
  }
  if (d.resume) {
    if ($('modal').open) closeModal();
    void resume(d.resume);
    return;
  }
  if (busy || offline) return;
  if (d.seat != null) {
    seatModal(Number(d.seat));
    return;
  }
  if (tableMotion.playing) return;
  if (d.group) {
    if (d.group === 'riichi' && currentActions().some(a => a.type === 'riichi')) {
      selected = null;
      choosingRiichi = true;
      render();
      if (e.detail === 0) $('own-rack').querySelector('.riichi-candidate:not(:disabled)')?.focus();
    } else if (currentActions().some(action => action.type === d.group && action.tiles)) {
      clearChoice();
      choosingMeld = d.group;
      render();
      if (e.detail === 0) $('action-choices').querySelector('.meld-option')?.focus();
    }
    return;
  }
  if (d.act != null) {
    const act = currentActions()[Number(d.act)];
    if (act) void mutate('action', act);
    return;
  }
  if (d.tile != null) {
    const g = game(), player = g.players[g.seat];
    if (choosingMeld || player.riichi || (g.controls?.autoDiscard && player.drawnTile != null)) return;
    const tile = Number(d.tile),
      type = choosingRiichi ? 'riichi' : 'discard',
      cut = currentActions().find(a => a.type === type && a.tile === tile);
    if (!cut) return;
    // Bots can complete a rotation between the two clicks of a double-click.
    // Replacing the DOM can reset click.detail, even at the same screen position.
    const previous = lastSubmittedClick;
    if (e.detail > 0 && previous?.room === room.code &&
        Math.hypot(e.clientX - previous.x, e.clientY - previous.y) <= 6 &&
        (e.detail > 1 || e.timeStamp - previous.time < 500)) return;
    if (choosingRiichi || settings.discardMode === 'single' || selected === tile) {
      lastSubmittedClick = e.detail > 0 ? {room:room.code, x:e.clientX, y:e.clientY, time:e.timeStamp} : null;
      void mutate('action', cut);
      return;
    }
    // This click started a new, explicit confirmation on the current hand.
    // A discard previously made at this screen position has already finished.
    lastSubmittedClick = null;
    selected = tile;
    renderTable(game());
    renderControls(game());
    if (e.detail === 0) $('own-rack').querySelector('[data-tile="' + tile + '"]')?.focus();
  }
});
document.addEventListener('submit', e => {
  if (e.target.id === 'room-rules-form') {
    e.preventDefault();
    void saveRoomRules(e.target);
  }
  if (e.target.id === 'enter-form') {
    e.preventDefault();
    const form = new FormData(e.target);
    if (e.target.dataset.kind === 'practice') void enterPractice(form);
    else if (e.target.dataset.kind === 'legacy') void joinLegacy(String(form.get('code')));
    else void changeHall('join', String(form.get('code')).trim());
  }
});
bindTableShortcuts($('felt'), settings, () => {
  if (!busy && !offline && !document.hidden && !$('modal').open && !tableMotion.playing) return game();
}, action => { void mutate('action', action); });
$('modal').addEventListener('input', e => {
  if (e.target.dataset.setting !== 'volume') return;
  const level = e.target.valueAsNumber;
  e.target.nextElementSibling.value = level + '%';
  if (level > 0) {
    settings.volume = level;
    tableAudio.setVolume(level);
  }
  if (settings.sound !== (level > 0)) {
    settings.sound = level > 0;
    tableAudio.setEnabled(settings.sound);
    settingsIcons();
  }
});
document.addEventListener('change', e => {
  const key = e.target.dataset.setting;
  if (key === 'single-discard') {
    settings.discardMode = e.target.checked ? 'single' : 'confirm';
    clearChoice();
    render();
  } else if (key === 'initial-sort') {
    settings.autoSort = e.target.checked;
  } else if (key === 'right-click-shortcut') {
    settings.rightClickShortcut = e.target.checked;
  } else if (key === 'double-click-shortcut') {
    settings.doubleClickShortcut = e.target.checked;
  } else if (key === 'riichi-shortcut') {
    settings.riichiShortcut = e.target.value === 'rightmost' ? 'rightmost' : 'manual';
  } else if (key === 'volume') {
    void tableAudio.preview();
  } else return;
  save('settings', settings);
  if (key === 'initial-sort') void syncHallPreferences();
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && (choosingRiichi || choosingMeld) && !busy && !$('modal').open) {
    e.preventDefault();
    void command(choosingMeld ? 'cancel-meld' : 'cancel-riichi');
  }
});
$('modal').addEventListener('click', e => {
  if (e.target !== $('modal') || modalKind === 'result') return;
  const r = $('modal').getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) closeModal();
});
$('modal').addEventListener('close', () => {
  if (!$('modal').open) {
    tableAudio.cancelPreview();
    modalKind = '';
  }
});
nicknameField.addEventListener('input', () => {
  save('nickname', nicknameField.value);
  renderHall();
});
window.addEventListener('storage', event => {
  if (!session && event.key === 'cosmos:hall-code') {
    const code = read('hall-code', PUBLIC_HALL);
    if (isHallCode(code) && hall.code !== code) selectHall(code);
  }
  if (event.key === 'cosmos:nickname') {
    nicknameField.value = read('nickname', '');
    if (!session) renderHall();
  }
  if (event.key === 'cosmos:settings') {
    const latest = read('settings', {});
    settings.autoSort = latest.autoSort !== false;
    settings.voice = latest.voice === 'female' ? 'female' : 'original';
    if (!session) {
      renderHallVoice();
      void syncHallPreferences();
    }
    const initialSort = $('modal').querySelector('[data-setting="initial-sort"]');
    if (initialSort) initialSort.checked = settings.autoSort;
  }
  if (!session && (event.key === 'cosmos:sessions' || event.key === 'cosmos:active')) {
    sessions = read('sessions', {});
    renderHall();
  }
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    watchRoom(null);
    resyncTable = true;
    decisionTimer.clear();
    tableMotion.cancel();
  } else if (session) void refresh(true);
  else { hall.start(); void hall.refresh(); }
});
window.addEventListener('pagehide', () => { watchRoom(null); hall.stop(); });
window.addEventListener('pageshow', event => {
  if (!event.persisted) return;
  if (session) void refresh(true);
  else hall.start();
});
mountIcons();
settingsIcons();
drawFelt();
route();
window.addEventListener('popstate', route);
