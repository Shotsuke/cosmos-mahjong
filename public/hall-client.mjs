import {followRoom} from './room-updates.mjs';

export const PUBLIC_HALL = '0001';
export const isHallCode = code => typeof code === 'string' && /^[0-9]{4}$/.test(code);

// One authenticated identity follows its own reservation and match assignment.
// Other players' changes arrive on the same version stream as the public counts.
export function createHallClient({initialCode, token, request, changed, missing}) {
  let code = isHallCode(initialCode) ? initialCode : PUBLIC_HALL;
  let state = null, watcher = null, leaseTimer, offline = false;

  function stop() {
    watcher?.close();
    watcher = null;
    clearInterval(leaseTimer);
  }
  function select(nextCode) {
    if (code === nextCode) return;
    stop();
    code = nextCode;
    state = null;
    offline = false;
  }
  function accept(snapshot) {
    if (snapshot.code !== code || (state && snapshot.version < state.version)) return;
    const previous = state;
    state = snapshot;
    offline = false;
    changed(previous);
  }
  function start() {
    if (watcher) return;
    const current = code;
    const disconnected = () => {
      if (current === code && !offline) {
        offline = true;
        changed(state);
      }
    };
    watcher = followRoom({code, token}, {
      base:'/api/lobbies',
      knownVersion:() => !state || offline ? -1 : state.version,
      async read(signal) {
        const snapshot = await request('/' + current, {token, signal});
        if (!signal.aborted) accept(snapshot);
        return snapshot.version;
      },
      readError(error) {
        if (code !== current) return;
        if (current !== PUBLIC_HALL && error.status === 404) missing();
        else disconnected();
      },
      disconnected
    });
    void watcher.refresh();
    leaseTimer = setInterval(() => {
      if (state?.reserved || offline || !state) void watcher?.refresh();
    }, 20000);
  }
  return {
    get code() { return code; },
    get state() { return state; },
    get offline() { return offline; },
    select, accept, start, stop,
    refresh() { return watcher?.refresh(); }
  };
}
