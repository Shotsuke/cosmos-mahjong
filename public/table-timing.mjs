// Shared with the server's bounded wait for the table to become actionable.
export const declarationMs = 560;
export const drawPauseMs = 120;
export const maxFlightMs = 158;
export const botDrawPauseMs = 420;
// Begins once the discarded tile is visibly at rest in its river.
export const riverPauseMs = 400;

export function motionBudgetMs(type, isBot) {
  switch (type) {
    case 'draw':
    case 'rinshan': return isBot ? botDrawPauseMs : drawPauseMs;
    case 'discard':
    case 'riichi': return maxFlightMs + riverPauseMs;
    case 'kanComplete': return maxFlightMs;
    case 'chi':
    case 'pon':
    case 'kan':
    case 'ankan':
    case 'kakan':
    case 'ron':
    case 'tsumo': return declarationMs;
    default: return 0;
  }
}
