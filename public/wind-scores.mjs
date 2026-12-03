const signedPoints = new Intl.NumberFormat('en-US', {signDisplay: 'exceptZero'});

export function seatPointGap(ownPoints, seatPoints) {
  return signedPoints.format(seatPoints - ownPoints);
}

// The wind panel stays mounted while successive room updates replace its seats.
export function bindWindScoreHover(panel) {
  let timer;
  function reset() {
    clearTimeout(timer);
    panel.removeAttribute('data-show-gaps');
  }
  panel.addEventListener('pointerenter', event => {
    if (event.pointerType !== 'mouse') return;
    clearTimeout(timer);
    panel.setAttribute('data-show-gaps', '');
  });
  panel.addEventListener('pointerleave', event => {
    if (event.pointerType !== 'mouse') return;
    clearTimeout(timer);
    timer = setTimeout(reset, 1000);
  });
  return reset;
}
