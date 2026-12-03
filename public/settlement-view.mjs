import {scorePanelHTML, setScoreStep} from './score-panel.mjs';
import {AUTO_CONFIRM_MS, panelDelay, scoreDuration, scoreStepAt, scoreTimeline} from './settlement-timing.mjs';

export function createSettlementView({dialog, roundName, openModal, renderBoard, send, refresh, notice, onYaku}) {
  let view = null, timer = 0;
  const doc = dialog.ownerDocument;
  let background = doc.hidden;

  function catchUpRows() {
    if (view?.openedAt != null) updateRows(view, performance.now() - view.openedAt, false);
  }
  doc.addEventListener('visibilitychange', () => {
    background = doc.hidden;
    catchUpRows();
  });
  bindScorePeek(dialog, catchUpRows);

  function reset() {
    clearTimeout(timer);
    view = null;
    delete dialog.dataset.peek;
    if (dialog.open && dialog.dataset.kind === 'result') dialog.close();
  }

  function elapsed(game) {
    return view?.game.commitment === game.commitment && view.revealAt != null
      ? performance.now() - view.revealAt : -1;
  }

  function sync(snapshot) {
    if (!view || snapshot.game?.commitment !== view.game.commitment || !snapshot.settlement) return;
    const info = snapshot.settlement;
    view.remote = info;
    // Server timestamps are sent together; local clock skew cannot shorten the countdown.
    view.remoteDue = performance.now() + info.autoAt - info.serverNow;
    updateFooter(view);
  }

  function deadline(v) {
    return v.remote?.presented ? v.remoteDue : v.readyAt + AUTO_CONFIRM_MS;
  }

  function holdsNext() {
    return view && !doc.hidden && !view.released && !view.confirming &&
      !(view.remote?.presented && view.remote.confirmed[view.game.seat]) &&
      (view.readyAt == null || performance.now() < deadline(view));
  }

  function queueNext() {
    view.queuedNext = true;
    updateFooter(view);
  }

  function footer(v) {
    const finish = v.game.result.matchOver ? '<button class="btn primary" data-cmd="home" data-score-home>返回大厅</button>' :
      '<button class="btn primary" data-cmd="confirm-score" disabled>确认</button>';
    return '<div class="modal-controls score-actions">' + finish +
      '<button class="btn subtle small" data-cmd="records">查看牌谱</button>' +
      '<span class="score-status" role="status"></span></div>';
  }

  function open() {
    const v = view;
    if (!v || v.openedAt == null) return;
    const g = v.game;
    v.step = scoreStepAt(v.times, performance.now() - v.openedAt);
    openModal('result', (g.result.matchOver ? '终局 · ' : '') + g.result.title,
      scorePanelHTML(g, roundName(g), v.step) + footer(v));
    updateFooter(v);
  }

  function updateFooter(v) {
    if (!dialog.open || dialog.dataset.kind !== 'result') return;
    const complete = v.readyAt != null;
    const home = dialog.querySelector('[data-score-home]');
    if (home) home.disabled = !complete;
    const button = dialog.querySelector('[data-cmd="confirm-score"]');
    if (!button) return;
    const confirmed = v.remote?.confirmed[v.game.seat] && !v.queuedNext;
    const canConfirm = complete && (v.queuedNext || v.remote?.presented) && !confirmed;
    button.disabled = !canConfirm || v.confirming;
    const seconds = complete ? Math.max(0, Math.ceil((deadline(v) - performance.now()) / 1000)) : 0;
    const label = confirmed ? '已确认' : canConfirm ? '确认（' + seconds + 's）' : '确认';
    if (button.textContent !== label) button.textContent = label;
    const status = dialog.querySelector('.score-status');
    const message = complete && v.remote ? '已确认 ' + v.remote.confirmed.filter(Boolean).length + ' / 4' : '';
    if (status.textContent !== message) status.textContent = message;
  }

  async function presented(v) {
    if (v.posting || v.queuedNext || v.remote?.presented || v.remote?.confirmed[v.game.seat] || v.game.result.matchOver) return;
    v.posting = true;
    try {
      await send('presented', v.game.commitment);
    } catch {
      // Repeat on the next tick. The server stores only the first acknowledgement.
    } finally {
      v.posting = false;
    }
  }

  async function confirm() {
    const v = view;
    if (!v || v.confirming || v.readyAt == null || v.game.result.matchOver) return;
    if (v.queuedNext) {
      v.released = true;
      refresh();
      return;
    }
    if (!v.remote?.presented || v.remote.confirmed[v.game.seat]) return;
    v.confirming = true;
    updateFooter(v);
    try {
      await send('next', v.game.commitment);
    } catch (error) {
      if (view === v) {
        if (error.status !== 409) notice(error.message);
        refresh();
      }
    } finally {
      v.confirming = false;
      if (view === v) updateFooter(v);
    }
  }

  function updateRows(v, age, live) {
    const step = scoreStepAt(v.times, age);
    const previous = v.step;
    if (previous !== step) {
      v.step = step;
      if (dialog.open && dialog.dataset.kind === 'result') {
        const row = setScoreStep(dialog, step);
        if (live && !v.silent && !background && !doc.hidden && !dialog.dataset.peek &&
            step === previous + 1 && row?.classList.contains('score-yaku-row')) onYaku?.();
      }
    }
    return step;
  }

  function tick(v) {
    if (view !== v) return;
    const now = performance.now(), r = v.game.result;
    if (v.openedAt == null) {
      const remaining = v.revealAt + panelDelay(v.game, v.game.seat) - now;
      if (remaining > 1) {
        timer = setTimeout(() => tick(v), remaining);
        return;
      }
      v.openedAt = v.resumeComplete ? now - v.duration : now;
      open();
      renderBoard();
    }
    const age = now - v.openedAt;
    const step = updateRows(v, age, true);
    if (age < v.duration) {
      const nextStep = v.times[step] ?? v.duration;
      timer = setTimeout(() => tick(v), Math.max(1, nextStep - age));
      return;
    }
    if (v.readyAt == null) {
      v.readyAt = now;
      renderBoard();
    }
    updateFooter(v);
    if (r.matchOver) return;
    if (!v.remote?.presented && now >= v.retryAt) {
      v.retryAt = now + 1000;
      void presented(v);
    }
    if (now >= deadline(v) && (!v.checkedDeadline || v.queuedNext)) {
      v.checkedDeadline = true;
      refresh();
    }
    if (view === v) timer = setTimeout(() => tick(v), 150);
  }

  function start(snapshot, playback, {silent = false} = {}) {
    reset();
    const g = snapshot.game;
    const times = scoreTimeline(g.result, g.players);
    const v = {game:g, times, duration:scoreDuration(times), revealAt:null, openedAt:null, readyAt:null, step:0, retryAt:0, checkedDeadline:false, silent,
      resumeComplete:Boolean(snapshot.settlement?.presented || snapshot.settlement?.confirmed[g.seat])};
    view = v;
    sync(snapshot);
    void playback.then(() => {
      if (view !== v) return;
      v.revealAt = performance.now() - (v.resumeComplete ? panelDelay(g, g.seat) : 0);
      renderBoard();
      tick(v);
    });
  }

  return {start, sync, reset, elapsed, open, confirm, holdsNext, queueNext,
    get canOpen() { return view?.openedAt != null; },
    get complete() { return view?.readyAt != null; }};
}

// Keep the dialog modal during a peek so the press cannot reach a discard or
// an action underneath. A short tap also gives the river time to be seen.
function bindScorePeek(dialog, catchUpRows) {
  const win = dialog.ownerDocument.defaultView;
  let pointer = null, started = 0, restore = 0, hold = 0, touchX = 0, touchY = 0;
  const clear = () => {
    clearTimeout(hold);
    clearTimeout(restore);
    hold = 0;
    pointer = null;
    if (dialog.dataset.peek) {
      catchUpRows();
      delete dialog.dataset.peek;
    }
  };
  function showRiver() {
    hold = 0;
    clearTimeout(restore);
    dialog.dataset.peek = 'true';
    started = performance.now();
  }
  dialog.addEventListener('pointerdown', e => {
    if (dialog.dataset.kind !== 'result' || pointer != null || (e.button !== 0 && e.button !== 2)) return;
    if (e.button === 0 && e.target.closest('button,a')) return;
    clear();
    pointer = e.pointerId;
    if (e.pointerType === 'touch') {
      // A stationary long press peeks; ordinary swipes scroll the score sheet.
      touchX = e.clientX;
      touchY = e.clientY;
      hold = setTimeout(showRiver, 300);
      return;
    }
    showRiver();
    if (e.isTrusted) dialog.setPointerCapture?.(pointer);
    e.preventDefault();
  });
  win.addEventListener('pointermove', e => {
    if (hold && pointer === e.pointerId && Math.hypot(e.clientX - touchX, e.clientY - touchY) > 8) clear();
  }, true);
  win.addEventListener('pointerup', e => {
    if (pointer !== e.pointerId) return;
    if (!dialog.dataset.peek || e.pointerType === 'touch') { clear(); return; }
    pointer = null;
    restore = setTimeout(clear, Math.max(0, 450 - (performance.now() - started)));
  }, true);
  dialog.addEventListener('contextmenu', e => {
    if (dialog.dataset.kind === 'result') e.preventDefault();
  });
  win.addEventListener('pointercancel', clear, true);
  win.addEventListener('blur', clear);
  dialog.addEventListener('close', clear);
}
