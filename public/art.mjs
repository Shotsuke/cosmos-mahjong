const paths = {
  table: '<rect x="4" y="3" width="10" height="14" rx="2"/><path d="m10 20 6 1a2 2 0 0 0 2-1.5L21 8a2 2 0 0 0-1.5-2.5l-2-.5M8 7h2m-3 4h4"/>',
  book: '<path d="M3 4.5c4-1 6-.5 9 1.5 3-2 5-2.5 9-1.5v14c-4-1-6-.5-9 1.5-3-2-5-2.5-9-1.5zM12 6v14"/>',
  shield: '<path d="m12 2.5 8 3.3v6.1c0 4.5-3.6 7.8-8 9.6-4.4-1.8-8-5.1-8-9.6V5.8z"/><path d="m8.5 11.9 2.3 2.4 4.8-5"/>',
  users: '<circle cx="9" cy="8" r="3.2"/><path d="M2.5 20v-2c0-3.3 3.1-5 6.5-5s6.4 1.7 6.4 5v2M16 4.8a3.1 3.1 0 0 1 0 6m1 2.6c2.7.5 4.4 2 4.4 4.5v2"/>',
  mute: '<path d="M3 9h4l5-4.3v14.6L7 15H3zM16 9l5 6m0-6-5 6"/>',
  volume: '<path d="M3 9h4l5-4.3v14.6L7 15H3zM16 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>',
  settings: '<path d="m9.5 3-.7 2.3-1.8.9-2.3-.6-2.2 3.9 1.7 1.7v1.8l-1.7 1.7 2.2 3.9 2.3-.6 1.8.9.7 2.2h4.7l.7-2.2 1.8-.9 2.3.6 2.2-3.9-1.7-1.7v-1.8l1.7-1.7L19 5.6l-2.3.6-1.8-.9-.7-2.3z"/><circle cx="12" cy="12" r="3"/>',
  play: '<path d="m7 4 12 8-12 8z" fill="currentColor" stroke-width="1"/>',
  layers: '<rect x="4" y="4" rx="2" width="11" height="15"/><path d="M18 7h1a1 1 0 0 1 1 1v13H9v-1"/>',
  activity: '<path d="M2 12h5l3-7 4 14 3-7h5"/>',
  orbit: '<circle cx="12" cy="12" r="6"/><ellipse cx="12" cy="12" rx="11" ry="3.7" transform="rotate(-29 12 12)"/>',
  out: '<path d="M14 4h6v6m0-6-9 9M10 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-4"/>',
  hand: '<path d="M8 11V6.2a1.5 1.5 0 0 1 3 0v4.4-6.1a1.5 1.5 0 0 1 3 0v6.1-4.8a1.5 1.5 0 0 1 3 0V12 9.5a1.5 1.5 0 0 1 3 0v5c0 4-2.8 7-6.7 7h-1.5c-2.3 0-3.1-.9-4.5-2.7L3.8 14a1.7 1.7 0 0 1 2.6-2.2L8.8 14"/>',
  x: '<path d="m5 5 14 14m0-14L5 19"/>',
  copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 8V4H4v12h4"/>',
  key: '<circle cx="8" cy="9" r="4.5"/><path d="m11.5 12.5 7.9 8 2.1-2.1-2-2 1-1-2-2-1 1"/>',
  log: '<path d="M5 3h14v18H5zM8 7h8m-8 4h8m-8 4h5"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v.3"/>',
  pause: '<path d="M8 4v16m8-16v16"/>'
};
export function icon(type) {
  return '<i data-icon="' + type + '" aria-hidden="true"><svg focusable="false" viewBox="0 0 24 24">' + (paths[type] || '') + '</svg></i>';
}
export function mountIcons(root = document) {
  root.querySelectorAll('i[data-icon]:empty').forEach(i => {
    i.innerHTML = '<svg aria-hidden="true" focusable="false" viewBox="0 0 24 24">' + (paths[i.dataset.icon] || '') + '</svg>';
  });
}
const numbers = '一二三四五六七八九';
export const winds = '东南西北';
let showRedFives = true;
export function setTileRules(rules = {}) {
  showRedFives = rules.redFives ?? true;
}
const isRedFive = tile => showRedFives && [16, 52, 88].includes(tile);
export function tileName(tile) {
  const k = Math.floor(tile / 4);
  return k < 27 ? (isRedFive(tile) ? '赤' : '') + numbers[k % 9] + '万筒索'[Math.floor(k / 9)] : '东南西北白发中'[k - 27];
}
// Atlas rows are man, pin, sou, and honors. Each suit places its red five after its normal five.
export function tileHTML(tile, cls = '', attrs = '') {
  if (!Number.isInteger(tile) || tile < 0 || tile > 135) return '';
  const kind = Math.floor(tile / 4);
  const row = Math.floor(kind / 9);
  const rank = kind % 9;
  const redFive = isRedFive(tile);
  const col = row < 3 && (rank > 4 || redFive) ? rank + 1 : rank;
  const label = tileName(tile);
  const isButton = cls.split(' ').includes('hand-tile');
  const tag = isButton ? 'button' : 'span';
  const role = isButton ? 'type="button"' : 'role="img"';
  const position = `--tile-x:${col * 100 / 9}%;--tile-y:${row * 100 / 3}%`;
  return `<${tag} class="tile ${cls}" ${role} aria-label="${label}" title="${label}" style="${position}" ${attrs}></${tag}>`;
}

// Positions are always in the caller's own left-to-right order. The live rack
// rotates the entire group to its seat, including the horizontal claimed tile.
export function meldTilesHTML(meld, seat) {
  const tiles = [...meld.tiles].sort((a, b) => a - b);
  const face = (tile, sideways = false) => tileHTML(tile, sideways ? 'meld-tile meld-sideways' : 'meld-tile',
    'data-motion-tile="' + tile + '"');
  if (meld.type === 'kan' && !meld.open) {
    const red = tiles.findIndex(isRedFive);
    if (red === 0 || red === 3) [tiles[1], tiles[red]] = [tiles[red], tiles[1]];
    return tiles.map((tile, i) => i === 0 || i === 3
      ? '<span class="tile back" data-motion-tile="' + tile + '" role="img" aria-label="暗杠牌背"></span>'
      : face(tile)).join('');
  }
  const source = (meld.from - seat + 4) % 4;
  if (![1, 2, 3].includes(source) || !tiles.includes(meld.calledTile)) {
    return tiles.map(tile => face(tile)).join('');
  }
  const sideSlot = tile => '<span class="meld-side-slot">' + face(tile, true) + '</span>';
  const standing = tiles.filter(tile => tile !== meld.calledTile && tile !== meld.addedTile).map(tile => face(tile));
  const called = sideSlot(meld.calledTile);
  const column = Number.isInteger(meld.addedTile)
    ? '<span class="meld-stack">' + called + sideSlot(meld.addedTile) + '</span>' : called;
  const position = source === 3 ? 0 : source === 2 ? 1 : standing.length;
  standing.splice(position, 0, column);
  return standing.join('');
}

export function riverLayout(discards, lastTile) {
  const rows = [discards.slice(0, 6), discards.slice(6, 12), discards.slice(12)];
  // A sideways 3:4 tile occupies four thirds of an upright tile's width.
  const thirdRowWidth = rows[2].reduce((width, d) => width + (d.riichi ? 4 / 3 : 1), 0);
  const lastDiscard = discards.at(-1);
  const html = rows.filter(row => row.length).map((row, index) => {
    const faces = row.map(d => {
      const last = d === lastDiscard && d.tile === lastTile;
      const classes = 'river-tile' + (d.riichi ? ' riichi' : '') + (d.called ? ' called' : '') + (last ? ' last' : '');
      return tileHTML(d.tile, classes, 'data-motion-tile="' + d.tile + '"');
    });
    const extension = index === 2 && faces.length > 6 ? '<span class="river-extension">' + faces.splice(6).join('') + '</span>' : '';
    return '<span class="river-row">' + faces.join('') + extension + '</span>';
  }).join('');
  return { html, thirdRowWidth };
}

export function winnerTile(winner, publicLog = []) {
  const eventType = winner.seat === winner.from ? 'tsumo' : 'ron';
  return winner.winTile ?? publicLog.findLast(e =>
    e.type === eventType && e.seat === winner.seat && e.from === winner.from)?.tile;
}

export function winnerHandHTML(winner, result, publicLog = []) {
  if (result.reason === 'nagashi') {
    return '<p>舍牌</p><div class="result-tiles">' + winner.river.map(t => tileHTML(t)).join('') + '</div>';
  }
  const tsumo = winner.seat === winner.from;
  const winTile = winnerTile(winner, publicLog);
  const hasWinTile = Number.isInteger(winTile) && winTile >= 0 && winTile < 136;
  const hand = winner.hand.filter(t => t !== winTile).map(t => tileHTML(t)).join('');
  const groups = [
    '<div class="result-hand-group"><span class="result-group-label">手牌</span><div class="result-tiles">' + hand + '</div></div>'
  ];
  if (hasWinTile) {
    const label = result.chankan ? '抢杠荣和牌' : tsumo ? '自摸牌' : '荣和牌';
    groups.push('<div class="result-hand-group result-winning"><span class="result-group-label">' + label +
      '</span><div class="result-winning-tile">' + tileHTML(winTile) + '<strong>' + tileName(winTile) + '</strong></div></div>');
  }
  if (winner.melds.length) {
    const melds = winner.melds.map(m => '<span class="result-meld">' + meldTilesHTML(m, winner.seat) + '</span>');
    groups.push('<div class="result-hand-group"><span class="result-group-label">副露与杠</span><div class="result-melds">' +
      melds.join('') + '</div></div>');
  }
  return '<div class="result-hand"><div class="result-hand-row">' + groups.join('') + '</div></div>';
}

// Closed slots are plain backs. The client receives only the indicators that have been turned.
export function doraPanelHTML(indicators, revealFrom = 5, rules = {}) {
  const first = (rules.dora ?? true) ? 1 : 0;
  const capacity = first + ((rules.kanDora ?? true) ? 4 : 0);
  if (!capacity) return '';
  const slots = Array.from({length: capacity}, (_, i) => {
    if (i < indicators.length) return tileHTML(indicators[i], i >= revealFrom ? 'indicator-face turning' : 'indicator-face');
    return `<span class="indicator-back" role="img" aria-label="第 ${i + 1 - first} 张杠宝指示牌未翻开"></span>`;
  });
  return `<div class="indicator-tiles">${slots.join('')}</div>`;
}

export function renderDoraPanel(panel, indicators, handKey, rules = {}) {
  const signature = `${handKey}/${rules.dora}/${rules.kanDora}/${showRedFives}/${indicators.join(',')}`;
  if (panel.dataset.signature === signature) return;
  const revealFrom = panel.dataset.hand === handKey ? Number(panel.dataset.count) : 5;
  panel.innerHTML = doraPanelHTML(indicators, revealFrom, rules);
  panel.hidden = !panel.innerHTML;
  panel.dataset.signature = signature;
  panel.dataset.count = String(indicators.length);
  panel.dataset.hand = handKey;
}

export function drawFelt() {
  const el = document.querySelector('#felt-art');
  let frame;
  function paint() {
    const {
      width: w,
      height: h
    } = el.getBoundingClientRect();
    if (!w || !h) return;
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    el.width = Math.round(w * scale);
    el.height = Math.round(h * scale);
    const c = el.getContext('2d');
    c.scale(scale, scale);
    let s = 52304;
    const rnd = () => {
      s = 1664525 * s + 1013904223 >>> 0;
      return s / 4294967296;
    };
    const cx = w * .5,
      cy = h * .43,
      r = Math.min(w * .265, h * .405),
      tau = Math.PI * 2;
    // Small flecks give the cloth a woven surface, without moving behind the tiles.
    for (let i = 0; i < w * h / 31; i++) {
      c.fillStyle = i % 2 ? 'rgba(217,239,204,.075)' : 'rgba(1,21,19,.10)';
      c.fillRect(rnd() * w, rnd() * h, .8, .65);
    }
    c.save();
    c.translate(cx, cy);
    c.strokeStyle = '#a2bd9926';
    c.lineWidth = .8;
    for (const radius of [.56, .88, 1, 1.035]) {
      c.beginPath();
      c.arc(0, 0, r * radius, 0, tau);
      c.stroke();
    }
    c.strokeStyle = '#b0c39e25';
    for (let i = 0; i < 120; i++) {
      let a = i / 120 * tau;
      let size = i % 10 === 0 ? .047 : i % 5 === 0 ? .031 : .012;
      c.beginPath();
      c.moveTo(Math.cos(a) * r, Math.sin(a) * r);
      c.lineTo(Math.cos(a) * r * (1 - size), Math.sin(a) * r * (1 - size));
      c.stroke();
    }
    for (let i = 0; i < 16; i++) {
      let a = i / 16 * tau;
      c.beginPath();
      c.moveTo(Math.cos(a) * r * .55, Math.sin(a) * r * .55);
      c.lineTo(Math.cos(a) * r * .86, Math.sin(a) * r * .86);
      c.stroke();
    }
    c.strokeStyle = '#a5c39d1a';
    c.beginPath();
    c.ellipse(0, 0, 1.42 * r, .70 * r, -.32, 0, tau);
    c.stroke();
    c.restore();
    const constellations = [[[.07, .15], [.14, .1], [.195, .13], [.24, .075], [.285, .1]], [[.73, .105], [.79, .16], [.836, .12], [.88, .165], [.922, .13]], [[.085, .67], [.145, .62], [.185, .67], [.225, .60]], [[.74, .72], [.80, .67], [.855, .68], [.89, .62], [.935, .64]]];
    for (const pts of constellations) {
      c.beginPath();
      c.strokeStyle = '#bacda544';
      pts.forEach(([x, y], i) => i ? c.lineTo(x * w, y * h) : c.moveTo(x * w, y * h));
      c.stroke();
      for (const [x, y] of pts) {
        c.fillStyle = '#b3c49a85';
        c.beginPath();
        c.arc(x * w, y * h, w * .00155, 0, tau);
        c.fill();
      }
    }
    for (let i = 0; i < 78; i++) {
      const x = w * (.025 + .95 * rnd()),
        y = h * (.03 + .93 * rnd()),
        sz = rnd() * 1.1 + .5;
      c.fillStyle = '#d3dec15c';
      c.fillRect(x, y, sz, sz);
      if (i % 17 === 0) {
        c.fillRect(x - sz, y, sz * 3, .6);
        c.fillRect(x, y - sz, .6, sz * 3);
      }
    }
  }
  const ro = new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(paint);
  });
  ro.observe(el);
  paint();
}
