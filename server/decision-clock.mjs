import {advanceAutomaticTurns, applyAction, decisionMode, timeoutAction} from '../game/match.mjs';
import {motionBudgetMs} from '../public/table-timing.mjs';

const FREE_MS = 8000;
const RESERVE_MS = 30000;
// Until the seat acknowledges its rendered prompt, allow for delivery,
// reconnection and any table animations queued ahead of that prompt.
const DELIVERY_GRACE_MS = 2200;

function budgetSince(game, start) {
  let duration = 0;
  const log = game.log;
  const hasBots = game.players.some(p => p.bot);
  for (let i = start; i < log.length; i++) {
    const {type, seat} = log[i];
    const bot = Boolean(game.players[seat]?.bot);
    if (type === 'rinshan' || type === 'ron') {
      // Public playback merges simultaneous ron, and moving an upgraded or
      // concealed kan into its slots is a separate step before the rinshan.
      let prior = i - 1;
      while (log[prior]?.type === 'reply') prior--;
      const previous = log[prior]?.type;
      if (type === 'ron' && previous === 'ron') continue;
      if (type === 'rinshan' && (previous === 'kakan' || previous === 'ankan')) {
        duration += motionBudgetMs('kanComplete', bot, hasBots);
      }
    }
    duration += motionBudgetMs(type, bot, hasBots);
  }
  return duration;
}

function deadline(clock, seat) {
  return clock.prompts[seat].start + FREE_MS + clock.reserve[seat];
}

function updateDeadline(clock) {
  const due = clock.prompts.flatMap((p, seat) => p ? [deadline(clock, seat)] : []);
  if (clock.autoAt != null) due.push(clock.autoAt);
  clock.wakeAt = due.length ? Math.min(...due) : null;
}

function playbackEnds(room) {
  const clock = room.clock;
  // Older saved hands kept a single estimate for all viewers.
  if (!Array.isArray(clock.visibleAt)) {
    const end = Number.isFinite(clock.visibleAt) ? clock.visibleAt : 0;
    clock.visibleAt = room.match.players.map(() => end);
  }
  return clock.visibleAt;
}

export function markTableSeen(room, seat, now) {
  // A ready acknowledgement or a manual action confirms this viewer has
  // finished the preceding animations. The other seats may still be watching.
  const ends = playbackEnds(room);
  ends[seat] = Math.min(ends[seat], now);
}

export function canAdvanceOnPoll(room, now) {
  return room.clock?.autoAt != null && playbackEnds(room).every(end => end <= now);
}

export function syncDecisionClock(room, now = Date.now()) {
  const g = room.match;
  const playing = g?.phase === 'turn' || g?.phase === 'claim';
  if (!g || (!playing && (!room.clock || room.clock.hand !== g.commitment))) {
    delete room.clock;
    return;
  }
  if (!room.clock || room.clock.hand !== g.commitment) {
    room.clock = {hand:g.commitment, reserve:g.players.map(() => RESERVE_MS),
      prompts:g.players.map(() => null), logLength:g.log.length, visibleAt:g.players.map(() => now)};
  }
  const clock = room.clock;
  const ends = playbackEnds(room);
  if (clock.logLength < g.log.length) {
    const duration = budgetSince(g, clock.logLength);
    for (const [seat, player] of g.players.entries()) {
      ends[seat] = player.bot ? now : Math.max(ends[seat], now) + duration;
    }
    clock.logLength = g.log.length;
  }
  if (!playing) {
    // finishRecord transfers the outstanding playback budget to settlement.
    clock.wakeAt = null;
    return;
  }
  // Other seats' replies to the same discard never restart an open claim.
  const actionIndex = g.log.findLastIndex(e => e.type !== 'reply');
  const key = g.phase + '/' + actionIndex;
  const modes = g.players.map((_, seat) => decisionMode(g, seat));
  // A bot starting the hand, or a voluntary automatic cut yielded by the
  // engine, gets another tick without spending anyone's manual time.
  clock.autoAt = modes.includes('automatic') ? Math.max(now + 1100, ...ends) : null;
  for (const [seat, mode] of modes.entries()) {
    const waiting = mode === 'manual';
    const current = clock.prompts[seat];
    if (current && (!waiting || current.key !== key)) {
      const excess = Math.max(0, now - current.start - FREE_MS);
      clock.reserve[seat] = Math.max(0, clock.reserve[seat] - excess);
      clock.prompts[seat] = null;
    }
    if (waiting && !clock.prompts[seat]) {
      clock.prompts[seat] = {id:crypto.randomUUID(), key, ready:false,
        start:Math.max(now, ends[seat]) + DELIVERY_GRACE_MS};
    }
  }
  updateDeadline(clock);
}

export function decisionClockView(room, seat, now = Date.now()) {
  if (!room.clock) return null;
  const clock = room.clock, p = clock.prompts[seat];
  return {id:p?.id ?? null, ready:p?.ready ?? false, serverNow:now,
    freeUntil:p ? p.start + FREE_MS : null, deadline:p ? deadline(clock, seat) : null,
    reserveMs:clock.reserve[seat]};
}

export function acknowledgeDecision(room, seat, now) {
  const clock = room.clock, p = clock.prompts[seat];
  if (p.ready) return false;
  markTableSeen(room, seat, now);
  p.start = Math.min(p.start, now);
  p.ready = true;
  updateDeadline(clock);
  return true;
}

// Process in deadline order, including when the server resumes after sleep.
// Passed ron opportunities go through the engine's normal furiten handling.
export function expireDecisions(room, now = Date.now()) {
  let changed = false;
  while (room.clock?.wakeAt != null && room.clock.wakeAt <= now) {
    const clock = room.clock, due = clock.wakeAt;
    if (clock.autoAt !== due) {
      const seat = clock.prompts.findIndex((p, s) => p && deadline(clock, s) === due);
      const action = timeoutAction(room.match, seat);
      if (!action) throw new Error('计时到期时没有可执行的跳过或舍牌');
      applyAction(room.match, seat, action);
    }
    advanceAutomaticTurns(room.match);
    syncDecisionClock(room, due);
    changed = true;
  }
  return changed;
}
