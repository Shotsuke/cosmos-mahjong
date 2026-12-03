// Map server deadlines to monotonic time so changing the device clock cannot
// refill a decision. The server alone chooses and applies the timeout action.
export function createDecisionClock(node, {ready, expired, warning}) {
  const freeLabel = node.querySelector('[data-free]');
  const reserveLabel = node.querySelector('[data-reserve]');
  let current = null, timer = 0;

  function clear() {
    clearTimeout(timer);
    current = null;
    node.hidden = true;
  }

  function tick(v) {
    if (current !== v || v.playback || document.hidden) return;
    clearTimeout(timer);
    const now = performance.now();
    const remaining = Math.max(0, v.deadline - now);
    const free = Math.min(8, Math.max(0, Math.ceil((v.freeUntil - now) / 1000)));
    const reserve = Math.ceil(Math.min(v.reserveMs, remaining) / 1000);
    const total = Math.ceil(remaining / 1000);
    freeLabel.textContent = String(free);
    reserveLabel.textContent = String(reserve);
    node.dataset.phase = free ? 'free' : 'reserve';
    node.toggleAttribute('data-urgent', total <= 3);
    node.setAttribute('aria-label', '本手剩余 ' + free + ' 秒，本小局长考剩余 ' + reserve + ' 秒');
    node.hidden = false;
    if (total > 0 && total <= 3 && v.lastTotal > total) warning();
    v.lastTotal = total;
    if (!remaining) {
      if (!v.expired) {
        v.expired = true;
        expired();
      }
      return;
    }
    if (!v.ready && !v.sending && now >= v.retryAt) {
      v.sending = true;
      v.retryAt = now + 1000;
      void ready(v.hand, v.id).catch(() => {}).finally(() => { v.sending = false; });
    }
    // Fractional reserve survives between turns; wake at either next digit.
    const boundary = ms => ms % 1000 || 1000;
    const delay = Math.min(boundary(remaining), free ? boundary(v.freeUntil - now) : 1000);
    timer = setTimeout(() => tick(v), Math.max(16, delay));
  }

  function sync(hand, clock, playback = null) {
    if (!clock?.id || clock.deadline == null || document.hidden) {
      clear();
      return;
    }
    if (!current || current.hand !== hand || current.id !== clock.id) {
      clear();
      current = {hand, id:clock.id, retryAt:0};
    }
    const v = current;
    if (clock.serverNow < v.serverNow) return;
    if (v.serverDeadline !== clock.deadline) {
      const offset = performance.now() - clock.serverNow;
      Object.assign(v, {serverDeadline:clock.deadline, freeUntil:clock.freeUntil + offset,
        deadline:clock.deadline + offset, reserveMs:clock.reserveMs});
    }
    v.serverNow = clock.serverNow;
    v.ready = clock.ready;
    if (playback) {
      clearTimeout(timer);
      v.playback = playback;
      node.hidden = true;
      void playback.then(() => {
        if (current !== v || v.playback !== playback) return;
        v.playback = null;
        tick(v);
      });
    } else if (!v.playback) tick(v);
  }
  return {clear, sync};
}
