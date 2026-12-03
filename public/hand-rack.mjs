import {maxFlightMs} from './table-timing.mjs';

export function moveTileBefore(tiles, tile, before) {
  if (!tiles.includes(tile) || before === tile || (before !== null && !tiles.includes(before))) return tiles;
  const order = tiles.filter(id => id !== tile);
  order.splice(before === null ? order.length : order.indexOf(before), 0, tile);
  return order;
}

const sameOrder = (a, b) => a.length === b.length && a.every((id, i) => id === b[i]);

// Keep physical tile elements alive through clock updates, drags and sorting.
// Layout uses their actual positions, including the gap before a fresh draw.
export function createHandRack(rack, commit) {
  const doc = rack.ownerDocument, win = doc.defaultView;
  const reduced = win.matchMedia('(prefers-reduced-motion: reduce)');
  const animations = new Map();
  let key, sortable = false, gesture, suppressClick = false, heldDiscard = null;
  const tiles = () => Array.from(rack.querySelectorAll('[data-tile]'));
  const id = node => Number(node.dataset.tile);
  const positions = () => new Map(tiles().map(node => [node, node.getBoundingClientRect().left]));

  function stopAnimations() {
    for (const animation of animations.values()) animation.cancel();
    animations.clear();
    heldDiscard = null;
  }

  function glide(before, hold = null) {
    if (doc.hidden || reduced.matches || !rack.animate) return;
    for (const node of tiles()) {
      if (!before.has(node) || (gesture?.moving && node === gesture.tile)) continue;
      const dx = before.get(node) - node.getBoundingClientRect().left;
      if (Math.abs(dx) < .5) continue;
      const animation = node.animate([{translate:dx + 'px 0'}, {translate:'0px 0'}],
        {duration:maxFlightMs, easing:'cubic-bezier(.25,.64,.27,1)'});
      animations.set(node, animation);
      animation.onfinish = () => { if (animations.get(node) === animation) animations.delete(node); };
      if (hold !== null) {
        animation.pause();
        animation.currentTime = 0;
        heldDiscard = hold;
      }
    }
  }

  function releaseDiscard(tile, duration = maxFlightMs) {
    if (heldDiscard === null || tile !== heldDiscard) return;
    heldDiscard = null;
    for (const animation of animations.values()) {
      animation.effect.updateTiming({duration});
      animation.play();
    }
  }

  function place(nodes) {
    let next = rack.firstElementChild;
    for (const node of nodes) {
      if (node !== next) rack.insertBefore(node, next);
      next = node.nextElementSibling;
    }
    while (next) {
      const sibling = next.nextElementSibling;
      next.remove();
      next = sibling;
    }
  }

  function finish(commitMove) {
    const drag = gesture;
    gesture = null;
    if (!drag?.moving) return;
    suppressClick = true;
    const old = positions();
    stopAnimations();
    drag.tile.style.removeProperty('translate');
    drag.tile.classList.remove('rack-dragging');
    if (rack.hasPointerCapture?.(drag.pointer)) rack.releasePointerCapture(drag.pointer);
    if (!commitMove) place([...drag.nodes, ...rack.querySelectorAll('.rack-draw-slot')]);
    glide(old);
    const nodeAfter = drag.tile.nextElementSibling;
    if (commitMove && !sameOrder(drag.nodes, tiles())) {
      commit(id(drag.tile), nodeAfter?.hasAttribute('data-tile') ? id(nodeAfter) : null);
    }
  }

  function reset() {
    finish(false);
    stopAnimations();
    key = undefined;
    sortable = false;
  }

  function render(handKey, html, allowSort, hold = null) {
    const first = key !== handKey;
    if (first) {
      reset();
      key = handKey;
      rack.replaceChildren();
    }
    const template = doc.createElement('template');
    template.innerHTML = html;
    const desired = [...template.content.children];
    const orderedIds = desired.filter(node => node.hasAttribute('data-tile')).map(id);
    if (gesture && (!allowSort || !sameOrder(gesture.nodes.map(id), orderedIds))) finish(false);
    sortable = allowSort;
    rack.classList.toggle('rack-sortable', sortable);
    if (sortable) rack.setAttribute('aria-description', '可拖动手牌，也可聚焦一张牌后按 Alt 加左右方向键移动。');
    else rack.removeAttribute('aria-description');

    const current = new Map(Array.from(rack.children, node => [node.dataset.tile, node]));
    const nodes = desired.map(source => current.get(source.dataset.tile) || source);
    // Changing the marked draw also changes the separator, even if order is identical.
    const changed = !gesture?.moving && (!sameOrder(nodes, Array.from(rack.children)) ||
      desired.some((source, i) => source.classList.contains('drawn') !== nodes[i].classList.contains('drawn')));
    const before = changed && !first ? positions() : null;
    if (changed) stopAnimations();
    for (const [i, node] of nodes.entries()) {
      const source = desired[i];
      if (node === source || !source.hasAttribute('data-tile')) continue;
      for (const cls of ['drawn','selected','riichi-candidate','kuikae']) node.classList.toggle(cls, source.classList.contains(cls));
      node.disabled = source.disabled;
      if (source.hasAttribute('aria-pressed')) node.setAttribute('aria-pressed', source.getAttribute('aria-pressed'));
      else node.removeAttribute('aria-pressed');
    }
    if (changed) place(nodes);
    if (before) glide(before, hold);
  }

  rack.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    suppressClick = false;
    const tile = event.target.closest('[data-tile]');
    if (!sortable || rack.inert || !tile || tile.disabled) return;
    const nodes = tiles();
    const boxes = nodes.map(node => node.getBoundingClientRect());
    const start = boxes[nodes.indexOf(tile)];
    gesture = {tile, nodes, pointer:event.pointerId, x:event.clientX, y:event.clientY,
      left:start.left, center:start.left + start.width / 2, centers:boxes.map(b => b.left + b.width / 2)};
  });

  win.addEventListener('pointermove', event => {
    const drag = gesture;
    if (!drag || drag.pointer !== event.pointerId) return;
    if (rack.inert || !sortable) { finish(false); return; }
    const dx = event.clientX - drag.x;
    if (!drag.moving) {
      if (Math.hypot(dx, event.clientY - drag.y) < 6) return;
      drag.moving = true;
      // Window handlers still finish the gesture if the pointer has left its
      // active document by the time capture is requested.
      try { rack.setPointerCapture?.(drag.pointer); } catch { /* pointer already released */ }
      drag.tile.classList.add('rack-dragging');
    }
    if (event.cancelable) event.preventDefault();
    const center = drag.center + dx;
    const nearest = drag.centers.reduce((best, x, i) =>
      Math.abs(x - center) < Math.abs(drag.centers[best] - center) ? i : best, 0);
    if (tiles()[nearest] !== drag.tile) {
      const old = positions();
      stopAnimations();
      const nodes = drag.nodes.filter(n => n !== drag.tile);
      nodes.splice(nearest, 0, drag.tile);
      place([...nodes, ...rack.querySelectorAll('.rack-draw-slot')]);
      glide(old);
    }
    animations.get(drag.tile)?.cancel();
    drag.tile.style.removeProperty('translate');
    const left = drag.left + dx - drag.tile.getBoundingClientRect().left;
    drag.tile.style.translate = left + 'px 0';
  }, {passive:false});

  win.addEventListener('pointerup', event => {
    if (gesture?.pointer === event.pointerId) finish(!rack.inert && sortable);
  });
  win.addEventListener('pointercancel', event => { if (gesture?.pointer === event.pointerId) finish(false); });
  rack.addEventListener('lostpointercapture', event => {
    if (event.target === rack && gesture?.pointer === event.pointerId) finish(false);
  });
  doc.addEventListener('click', event => {
    if (!suppressClick || !rack.contains(event.target) || event.detail === 0) return;
    suppressClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  rack.addEventListener('keydown', event => {
    if (!sortable || rack.inert || !event.altKey || !['ArrowLeft','ArrowRight'].includes(event.key)) return;
    const tile = event.target.closest('[data-tile]'), nodes = tiles(), index = nodes.indexOf(tile);
    const target = index + (event.key === 'ArrowRight' ? 1 : -1);
    if (index < 0 || target < 0 || target >= nodes.length) return;
    event.preventDefault();
    const next = nodes[target < index ? target : target + 1];
    commit(id(tile), next ? id(next) : null);
    tile.focus({preventScroll:true});
  });
  win.addEventListener('blur', () => finish(false));
  win.addEventListener('resize', () => { finish(false); stopAnimations(); });
  doc.addEventListener('visibilitychange', () => { if (doc.hidden) reset(); });
  reduced.addEventListener?.('change', stopAnimations);
  return {render, reset, releaseDiscard};
}
