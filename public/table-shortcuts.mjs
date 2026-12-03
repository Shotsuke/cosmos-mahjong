// Use the same action object as the table buttons. Distinct physical copies
// of a tile (including a red five) have distinct IDs.
export function shortcutAction(game, declarationOrder = null) {
  if (!game || game.result) return;
  if (game.phase !== 'claim' && !(game.phase === 'turn' && game.turn === game.seat)) return;
  const pass = game.actions.find(action => action.type === 'pass');
  if (pass || game.phase === 'claim') return pass;
  if (declarationOrder !== null) {
    for (let i = declarationOrder.length - 1; i >= 0; i--) {
      const riichi = game.actions.find(action => action.type === 'riichi' && action.tile === declarationOrder[i]);
      if (riichi) return riichi;
    }
    return;
  }
  const drawn = game.players[game.seat].drawnTile;
  if (drawn != null) return game.actions.find(action => action.type === 'discard' && action.tile === drawn);
}

export function bindTableShortcuts(felt, settings, currentGame, submit) {
  let firstClick = null, pointerType = '';
  const background = target => target === felt || target.matches('#felt-art, .corner, #seats, #rivers, #hud');
  const mouse = e => (e.pointerType || pointerType) !== 'touch' && !e.sourceCapabilities?.firesTouchEvents &&
    !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey;

  function offered(game) {
    const rack = felt.querySelector('#own-rack.choosing-riichi');
    if (!rack) return shortcutAction(game);
    if (settings.riichiShortcut !== 'rightmost') return;
    // The rendered rack already includes manual drags and reorders awaiting
    // acknowledgement. Read its tile IDs in the same order the player sees.
    const order = Array.from(rack.querySelectorAll('.riichi-candidate:not(:disabled)'), tile => Number(tile.dataset.tile));
    return shortcutAction(game, order);
  }

  function perform(event, game) {
    const action = offered(game);
    if (!action) return;
    event.preventDefault();
    submit(action);
  }

  felt.addEventListener('pointerdown', event => { pointerType = event.pointerType; }, true);
  felt.addEventListener('contextmenu', event => {
    if (!settings.rightClickShortcut || event.button !== 2 || !mouse(event) || (event.buttons & 1)) return;
    if (!background(event.target) && !event.target.closest('#own-rack')) return;
    if (felt.querySelector('.rack-dragging')) return;
    const game = currentGame();
    // A manual declaration stays on the rack, ready for the next left click.
    if (game && felt.querySelector('#own-rack.choosing-riichi')) event.preventDefault();
    perform(event, game);
  });

  // A first click on a hand tile or a button keeps its ordinary meaning.
  // It cannot become the first half of a shortcut if the board is repainted.
  felt.addEventListener('click', event => {
    if (!settings.doubleClickShortcut || event.button !== 0 || !mouse(event) || !background(event.target)) {
      firstClick = null;
    } else if (event.detail === 1) {
      const game = currentGame();
      firstClick = offered(game) ? game : null;
    }
  });
  felt.addEventListener('dblclick', event => {
    const first = firstClick;
    firstClick = null;
    if (!settings.doubleClickShortcut || !first || event.button !== 0 || !mouse(event) || !background(event.target)) return;
    const game = currentGame();
    // The two clicks must belong to the same decision, even if a bot moves
    // or a round times out between them.
    if (!game || game.commitment !== first.commitment || game.phase !== first.phase ||
        game.seat !== first.seat || game.publicLog.length !== first.publicLog.length) return;
    perform(event, game);
  });
}
