import {botDrawPauseMs, declarationMs, discardToDrawMs, drawPauseMs, maxFlightMs} from './table-timing.mjs';

// Positions are in the felt's coordinate system. Keeping the seat angle separate
// lets a flying tile follow the orientation of its source and destination.
const angles = [0, -90, 180, 90];
const tileAspect = 3 / 4;
const declarationText = { chi:'吃', pon:'碰', kan:'杠', ankan:'杠', kakan:'杠', ron:'荣', tsumo:'自摸' };

export function declarationSound(event, result) {
  const {type, seat} = event;
  if ((type !== 'ron' && type !== 'tsumo') || result?.reason !== type) return type;
  const winner = result.winners.find(player => player.seat === seat);
  // Both natural and counted yakuman settle at 8,000 base points or more.
  return winner?.score?.basePoints >= 8000 ? type + 'Yakuman' : type;
}

function measure(node, angle, board) {
  const rect = node.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const sideways = Math.abs(angle % 180) === 90;
  return {
    x: rect.left - board.left + rect.width / 2,
    y: rect.top - board.top + rect.height / 2,
    width: sideways ? rect.height : rect.width,
    height: sideways ? rect.width : rect.height,
    angle
  };
}

function virtualDraw(slots, rel, reference) {
  const last = slots.at(-1)?.pose;
  if (!last) return null;
  const original = reference?.slots.at(-1)?.pose;
  if (original && reference.drawn) {
    return { ...last, x:last.x + reference.drawn.x - original.x, y:last.y + reference.drawn.y - original.y };
  }
  const step = last.width * 1.36 + 1;
  return { ...last, x: last.x + [1, 0, -1, 0][rel] * step, y: last.y + [0, -1, 0, 1][rel] * step };
}

function readRacks(felt, game) {
  const board = felt.getBoundingClientRect();
  return game.players.map((player, seat) => {
    const rel = (seat - game.seat + 4) % 4;
    const nodes = felt.querySelectorAll(rel ? '.hand' + rel + ' > .back' : '#own-rack [data-tile]');
    const slots = [], own = new Map();
    let drawn = null;
    for (const node of nodes) {
      const pose = measure(node, angles[rel], board);
      if (!pose) continue;
      if (!rel) own.set(Number(node.dataset.tile), pose);
      if (node.classList.contains('drawn')) drawn = pose;
      else slots.push({ pose });
    }
    if (!drawn) {
      const emptySlot = felt.querySelector((rel ? '.hand' + rel : '#own-rack') + ' > .rack-draw-slot');
      if (emptySlot) drawn = measure(emptySlot, angles[rel], board);
    }
    return { rel, own, slots, drawn: drawn || virtualDraw(slots, rel) };
  });
}

function target(rel, zone, tile) {
  return '.' + zone + rel + ' [data-motion-tile="' + tile + '"]';
}

function rackOrigin(rack, tile, tsumogiri, available = rack.slots.slice()) {
  if (rack.rel === 0) return { pose: rack.own.get(tile) || rack.drawn };
  if (tsumogiri) return { pose: rack.drawn, concealed: true };
  // Only the positions of anonymous backs participate. Each seat's client
  // independently chooses a slot, with no identities transmitted or inferred.
  const slot = available.splice(Math.floor(Math.random() * available.length), 1)[0];
  return { pose: slot?.pose, concealed: true, gap: rack.rel };
}

function intermediateRack(first, last, count) {
  if (last.slots.length >= count || !first.slots.length) return last;
  const start = first.slots[0].pose, end = last.slots[0]?.pose || start;
  // Consecutive calls can shrink a 13-tile rack to a single tile in one poll.
  // Keep the in-between rack's length and interpolate where its row begins.
  const removed = first.slots.length - count;
  const progress = removed > 0 ? removed / (first.slots.length - last.slots.length) : 0;
  const slots = first.slots.slice(0, count).map(({ pose }) => ({
    pose: { ...pose, x: pose.x + (end.x - start.x) * progress, y: pose.y + (end.y - start.y) * progress }
  }));
  return { ...first, slots, drawn: virtualDraw(slots, first.rel, first) };
}

function planGroups(before, next, finalRacks, seats) {
  const groups = [];
  const racks = before.racks.slice();
  const meldCounts = before.game.players.map(p => p.melds.length);
  const afterCall = before.game.players.map((p, i) =>
    before.game.phase === 'turn' && before.game.turn === i && p.hasDrawnTile === false);
  const events = next.publicLog.slice(before.game.publicLog.length);
  let remaining = before.game.remaining;
  for (const event of events) {
    const { seat, type, tile } = event;
    let rack = racks[seat];
    if (!rack) continue;
    const { rel } = rack;
    const call = { type, rel, sound:declarationSound(event, next.result), voice:event.voice ?? seats[seat]?.voice ?? 'original' };
    if (type === 'ankan' || type === 'kakan' || type === 'ron' || type === 'tsumo') {
      const previous = groups.at(-1);
      if (type === 'ron' && previous?.calls?.[0].type === 'ron') {
        previous.calls.push(call);
      } else {
        groups.push({ flights:[], calls:[call] });
      }
      continue;
    }
    if (rel && rack !== before.racks[seat]) {
      const count = 13 - 3 * meldCounts[seat] + Number(afterCall[seat]);
      rack = intermediateRack(before.racks[seat], finalRacks[seat], count);
    }
    if (type === 'draw' || type === 'rinshan') {
      remaining--;
      groups.push({ flights:[], bot:next.players[seat].bot, drawRel:rel, drawPose:rack.drawn, remaining });
      continue;
    }
    const player = next.players[seat];
    if (type === 'riichi' || type === 'discard') {
      const discard = player.discards.find(d => d.tile === tile);
      if (!discard) continue;
      const tsumogiri = event.tsumogiri ?? discard.tsumogiri;
      const origin = rackOrigin(rack, tile, tsumogiri);
      const spare = rel && !afterCall[seat] && tsumogiri === false ? rack.drawn : null;
      const paysStick = type === 'riichi' && Boolean(player.riichi);
      groups.push({ flights: [{ origin, dest: target(rel, 'river', tile), rel }], bot:player.bot, spare, discard:{...call, tile, paysStick} });
      afterCall[seat] = false;
      continue;
    }
    const openCall = type === 'chi' || type === 'pon' || type === 'kan';
    if (!openCall && type !== 'kanComplete') continue;
    const closedKan = event.kanType === 'ankan';
    const meld = player.melds.find(m => openCall ? m.calledTile === tile :
      closedKan ? !m.open && Math.floor(m.tiles[0] / 4) === event.kind : m.addedTile === tile);
    if (!meld) continue;
    const available = rack.slots.slice();
    const tiles = openCall ? [tile, ...(event.tiles || meld.tiles.filter(t => t !== tile && t !== meld.addedTile))] :
      closedKan ? meld.tiles : [tile];
    const fromRel = (event.from - next.seat + 4) % 4;
    const claimed = openCall ? target(fromRel, 'river', tile) : null;
    // For another seat's closed kan, route the anonymous drawn copy to a
    // face-down end of the set so its sprite stays concealed.
    const drawIndex = closedKan ? tiles.length - 1 : 0;
    const flights = tiles.map((t, i) => {
      const origin = openCall && t === tile ? { source: claimed, rel: fromRel } :
        rackOrigin(rack, t, type === 'kanComplete' && event.fromDraw && i === drawIndex, available);
      return { origin, dest: target(rel, 'meld', t), rel };
    });
    groups.push({ flights, claimed, calls:openCall ? [call] : [] });
    afterCall[seat] = type === 'chi' || type === 'pon';
    if (openCall || closedKan) meldCounts[seat]++;
    // Melds shorten the rack and move it away from the exposed tiles.
    const updated = finalRacks[seat];
    // A second action from our seat can already have removed another tile in
    // this snapshot. Retain its last measured slot if the new rack lacks it.
    racks[seat] = rel ? updated : { ...updated, own: new Map([...rack.own, ...updated.own]) };
  }
  return groups;
}

function rotationNear(start, end) {
  return start + ((end - start + 540) % 360) - 180;
}

function tileSize(pose) {
  const width = Math.min(pose.width, pose.height * tileAspect);
  return { width, height: width / tileAspect };
}

function riverFaceVisible(node) {
  const extension = node.closest?.('.river-extension');
  if (!extension) return true;
  const bounds = extension.getBoundingClientRect(), face = node.getBoundingClientRect();
  const x = (face.left + face.right) / 2, y = (face.top + face.bottom) / 2;
  return x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom;
}

function transform(pose, size, angle = pose.angle) {
  const scale = Math.min(pose.width / size.width, pose.height / size.height);
  return 'translate(' + (pose.x - size.width / 2) + 'px,' + (pose.y - size.height / 2) + 'px) ' +
    'rotate(' + angle + 'deg) scale(' + scale + ')';
}

export function createTableMotion(felt, audio, onOwnDiscard) {
  const doc = felt.ownerDocument, win = doc.defaultView;
  const reduced = win.matchMedia('(prefers-reduced-motion: reduce)');
  const layer = doc.createElement('div');
  layer.className = 'table-motion-layer';
  layer.setAttribute('aria-hidden', 'true');
  felt.append(layer);
  const pending = [], waiters = [], marked = new Set(), deferredDraws = new Set();
  let active = null, shownRemaining = null, latestRemaining = null;
  let lastDiscard = null;

  function capture(game) {
    if (!game || doc.hidden) return null;
    shownRemaining ??= game.remaining;
    return { game, racks: readRacks(felt, game) };
  }

  function showRemaining(value) {
    if (!Number.isInteger(value)) return;
    shownRemaining = value;
    const node = felt.querySelector('.hud-wall b');
    if (node && node.textContent !== String(value)) node.textContent = String(value);
  }

  function finishRemaining() {
    showRemaining(latestRemaining);
    shownRemaining = latestRemaining = null;
  }

  function mark(node, cls) {
    if (node) {
      node.classList.add(cls);
      marked.add(node);
    }
  }

  function findGap(origin, board) {
    if (origin.gap == null || !origin.pose) return null;
    const nodes = felt.querySelectorAll('.hand' + origin.gap + ' > .back:not(.drawn)');
    let closest = null, distance = origin.pose.width * .87;
    for (const node of nodes) {
      if (node.classList.contains('motion-hand-gap')) continue;
      const slot = measure(node, angles[origin.gap], board);
      if (!slot) continue;
      const diff = Math.hypot(slot.x - origin.pose.x, slot.y - origin.pose.y);
      if (diff <= distance) {
        closest = node;
        distance = diff;
      }
    }
    return closest;
  }

  function deferNewDraws(before, next) {
    const events = next.publicLog.slice(before.publicLog.length);
    next.players.forEach((player, seat) => {
      const rel = (seat - next.seat + 4) % 4;
      if (!player.hasDrawnTile) {
        deferredDraws.delete(rel);
      } else if (rel === 0) {
        if (player.drawnTile !== before.players[seat].drawnTile) deferredDraws.add(rel);
      } else if (!before.players[seat].hasDrawnTile || events.some(e => e.seat === seat &&
          ['discard', 'riichi', 'kan', 'kanComplete'].includes(e.type))) {
        deferredDraws.add(rel);
      }
    });
  }

  function refresh() {
    for (const node of marked) node.classList.remove('motion-arriving', 'motion-unclaimed', 'motion-hand-gap', 'motion-deferred-draw', 'motion-turn');
    marked.clear();
    const playing = Boolean(active || pending.length);
    felt.classList.toggle('motion-playing', playing);
    for (const selector of ['#own-rack', '#action-choices']) {
      const controls = felt.querySelector(selector);
      if (controls) controls.inert = playing;
    }
    if (!playing) deferredDraws.clear();
    for (const rel of deferredDraws) {
      mark(felt.querySelector(rel ? '.hand' + rel + ' > .back.drawn' : '#own-rack .drawn'), 'motion-deferred-draw');
    }
    for (const group of pending) {
      for (const { dest } of group.flights) mark(felt.querySelector(dest), 'motion-arriving');
      if (group.claimed) mark(felt.querySelector(group.claimed), 'motion-unclaimed');
    }
    if (active) {
      const board = felt.getBoundingClientRect();
      const { calls, flights } = active.group;
      const seat = active.group.drawRel ?? active.group.discard?.rel ?? active.group.holdRel ?? flights[0]?.rel;
      if (calls?.length) {
        for (const call of calls) mark(felt.querySelector('.hd' + call.rel), 'motion-turn');
      } else if (seat != null) mark(felt.querySelector('.hd' + seat), 'motion-turn');
      for (const { dest, origin } of active.group.staticTiles ? [] : flights) {
        mark(felt.querySelector(dest), 'motion-arriving');
        mark(findGap(origin, board), 'motion-hand-gap');
      }
    }
  }

  function resolveWaiters() {
    for (const resolve of waiters.splice(0)) resolve();
  }

  function cancel() {
    audio?.stop();
    const previous = active;
    active = null;
    lastDiscard = null;
    pending.length = 0;
    clearTimeout(previous?.timer);
    for (const animation of previous?.animations || []) animation.cancel();
    layer.replaceChildren();
    finishRemaining();
    refresh();
    resolveWaiters();
  }

  function back() {
    const tile = doc.createElement('span');
    tile.className = 'motion-back';
    return tile;
  }

  function sprite(pose) {
    const node = doc.createElement('span');
    node.className = 'motion-piece';
    node.style.width = pose.width + 'px';
    node.style.height = pose.height + 'px';
    layer.append(node);
    return node;
  }

  function fly(flight, board, duration, animations) {
    const to = felt.querySelector(flight.dest);
    if (!to || !riverFaceVisible(to)) return;
    const { origin } = flight;
    const sideways = to.classList.contains('riichi') || to.classList.contains('meld-sideways');
    const dest = measure(to, angles[flight.rel] + (sideways ? 90 : 0), board);
    let start = origin.pose;
    if (origin.source) {
      const node = felt.querySelector(origin.source);
      if (node) {
        if (!riverFaceVisible(node)) return;
        start = measure(node, angles[origin.rel] + (node.classList.contains('riichi') ? 90 : 0), board);
      }
    }
    if (!start || !dest) return;
    const size = tileSize(dest);
    const piece = sprite(size);
    if (to.classList.contains('back')) piece.append(back());
    else {
      const face = doc.createElement('span');
      face.className = 'tile motion-face';
      face.style.cssText = to.style.cssText;
      piece.append(face);
      if (origin.concealed) {
        const cover = back();
        piece.append(cover);
        animations.push(cover.animate([{ opacity: 1 }, { opacity: 1, offset: .18 }, { opacity: 0, offset: .48 }, { opacity: 0 }],
          { duration, fill: 'forwards' }));
      }
    }
    animations.push(piece.animate([
      { transform: transform(start, size) },
      { transform: transform(dest, size, rotationNear(start.angle, dest.angle)) }
    ], { duration, easing: 'cubic-bezier(.25,.64,.27,1)', fill: 'both' }));
  }

  function run() {
    if (active) return;
    if (!pending.length) {
      finishRemaining();
      refresh();
      resolveWaiters();
      return;
    }
    const group = pending[0];
    // The following draw may arrive in another SSE update. Count time already
    // spent at the river and leave human claim buttons available between updates.
    if (lastDiscard && (lastDiscard.bot || group.bot) && (group.drawRel != null || group.discard && group.bot)) {
      const wait = lastDiscard.at + discardToDrawMs - performance.now();
      if (wait > 0) {
        const hold = {group:{flights:[], holdRel:lastDiscard.rel}, animations:[]};
        active = hold;
        refresh();
        hold.timer = setTimeout(() => {
          if (active !== hold) return;
          active = null;
          run();
        }, Math.ceil(wait));
        // This timer owns the remainder even if the queue grows while waiting.
        lastDiscard = null;
        return;
      }
    }
    lastDiscard = null;
    pending.shift();
    const frame = { group, animations: [] };
    active = frame;
    try {
      if (group.drawRel != null) {
        showRemaining(group.remaining);
        // Only the last draw at this seat corresponds to its currently rendered tile.
        if (!pending.some(g => g.drawRel === group.drawRel)) deferredDraws.delete(group.drawRel);
      }
      for (const call of group.calls || []) {
        if (call.type === 'tsumo') deferredDraws.delete(call.rel);
      }
      const declarations = group.discard?.type === 'riichi' ? [group.discard] : group.calls || [];
      for (const call of declarations) audio?.play(call.sound, call.rel, 0, call.voice);
      refresh();
      const board = felt.getBoundingClientRect();
      const duration = group.bot ? maxFlightMs : Math.max(80, maxFlightMs - pending.length * 5);
      if (group.discard?.rel === 0) onOwnDiscard?.(group.discard.tile, duration);
      // A bot can draw and discard within one update, leaving no real back in
      // the final rack. Show its anonymous draw while the counter takes this step.
      const temporaryDraw = group.drawRel > 0 && (deferredDraws.has(group.drawRel) ||
        !felt.querySelector('.hand' + group.drawRel + ' > .back.drawn'));
      const extraBack = temporaryDraw ? group.drawPose : group.spare;
      if (extraBack) {
        const size = tileSize(extraBack);
        const drawn = sprite(size);
        drawn.style.transform = transform(extraBack, size);
        drawn.append(back());
      }
      if (!group.staticTiles) {
        for (const flight of group.flights) fly(flight, board, duration, frame.animations);
      }
      if (group.discard) {
        // With this easing the tile has covered 96% of the distance at 65%
        // of the flight. Start the recording in time for its knock to land there.
        const contactMs = frame.animations.length ? duration * .65 : 0;
        lastDiscard = {at:performance.now(), bot:group.bot, rel:group.discard.rel};
        audio?.play('discard', group.discard.rel, contactMs);
      }
      const waits = frame.animations.map(animation => animation.finished);
      for (const call of group.calls || []) {
        const word = doc.createElement('span');
        word.className = 'motion-call';
        word.dataset.call = call.type;
        word.dataset.rel = String(call.rel);
        word.textContent = declarationText[call.type];
        word.style.setProperty('--call-duration', declarationMs + 'ms');
        layer.append(word);
      }
      let pause = group.calls?.length ? declarationMs : 0;
      if (group.drawRel != null) pause = group.bot ? botDrawPauseMs : pending.length ? drawPauseMs : 0;
      if (pause) {
        waits.push(new Promise(resolve => { frame.timer = setTimeout(resolve, pause); }));
      }
      Promise.allSettled(waits).then(() => {
        if (active !== frame) return;
        if (group.discard?.paysStick) audio?.play('stick', group.discard.rel);
        active = null;
        layer.replaceChildren();
        run();
      });
    } catch {
      // Restore the static table if the board disappears during the flight.
      cancel();
    }
  }

  function play(before, next, seats = []) {
    latestRemaining = next?.remaining;
    if (!before || !next || doc.hidden || before.game.commitment !== next.commitment ||
        before.game.seat !== next.seat || next.publicLog.length < before.game.publicLog.length) {
      cancel();
      return Promise.resolve();
    }
    // Other players can reply to the declaration in a later update. If the
    // discard is still in flight, pay the stick when it lands.
    const previous = before.game.publicLog.at(-1);
    if (previous?.type === 'riichi' && !before.game.players[previous.seat].riichi && next.players[previous.seat].riichi) {
      const rel = before.racks[previous.seat].rel;
      const declaration = [active?.group, ...pending].find(g => g?.discard?.type === 'riichi' && g.discard.tile === previous.tile);
      if (declaration) declaration.discard.paysStick = true;
      else audio?.play('stick', rel);
    }
    if (next.publicLog.length > before.game.publicLog.length) {
      const groups = planGroups(before, next, readRacks(felt, next), seats);
      if (reduced.matches || typeof layer.animate !== 'function') {
        for (const group of groups) {
          if (group.drawRel != null || group.calls?.length || group.discard) pending.push({ ...group, staticTiles:true, spare:null, claimed:null });
        }
      } else {
        pending.push(...groups);
      }
    }
    if (!active && !pending.length) {
      finishRemaining();
      return Promise.resolve();
    }
    // The server may have run every computer seat before returning our next
    // draw. Keep that tile and the next decision behind the preceding flights.
    deferNewDraws(before.game, next);
    const finished = new Promise(resolve => waiters.push(resolve));
    if (active) refresh();
    else run();
    return finished;
  }

  win.addEventListener('resize', cancel);
  doc.addEventListener('visibilitychange', () => { if (doc.hidden) cancel(); });
  reduced.addEventListener?.('change', cancel);
  return { capture, play, refresh, cancel, get remaining() { return shownRemaining; },
    get playing() { return Boolean(active || pending.length); } };
}
