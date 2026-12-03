import { DEFAULT_RULES } from '../public/ruleset.mjs';

// Ties are resolved in initial seat order, just as in the final standings.
export function leadingSeat(state) {
  let leader = state.firstDealer;
  for (let offset = 1; offset < 4; offset++) {
    const seat = (state.firstDealer + offset) % 4;
    if (state.players[seat].points > state.players[leader].points) leader = seat;
  }
  return leader;
}

export function planHandEnd(state, {reason, repeat}) {
  const rules = {...DEFAULT_RULES, ...state.rules};
  const finish = {matchOver:true, repeat:false};
  const carryOn = {matchOver:false, repeat};
  if (rules.tobi && state.players.some(p => p.points < 0)) return finish;

  const finalWind = state.mode === 'east' ? 0 : 1;
  const overtime = state.roundWind > finalWind;
  if (!overtime && (state.roundWind < finalWind || state.handNumber < 4)) return carryOn;
  const leader = leadingSeat(state);
  const reachedTarget = state.players[leader].points >= 30000;
  if (overtime && reachedTarget) return finish;
  if (repeat) {
    const dealerMayEnd = (reason === 'draw' || reason === 'nagashi') ? rules.tenpaiYame
      : (reason === 'ron' || reason === 'tsumo') && rules.agariYame;
    if (dealerMayEnd && leader === state.dealer && (!rules.roundExtension || reachedTarget)) return finish;
    return carryOn;
  }
  if (overtime) return state.handNumber === 4 ? finish : carryOn;
  return rules.roundExtension && !reachedTarget ? carryOn : finish;
}
