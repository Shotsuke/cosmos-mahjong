// Shared with the server's bounded wait for the table to become actionable.
export const declarationMs = 560;
export const drawPauseMs = 120;
export const maxFlightMs = 158;
export const botDrawPauseMs = 420;
// Measured from the start of the discard flight, including the flight itself.
export const discardToDrawMs = 360;

export function motionBudgetMs(type, isBot, hasBots = true) {
  switch (type) {
    case 'draw':
    case 'rinshan': return isBot ? botDrawPauseMs : drawPauseMs;
    case 'discard':
    case 'riichi': return hasBots ? discardToDrawMs : maxFlightMs;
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
