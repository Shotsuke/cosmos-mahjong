// The stream carries only persisted room versions. Fetch the private seat
// snapshot on a change, coalescing notices received during an in-flight GET.
export function followRoom(seat, {knownVersion, read, readError, disconnected, base = '/api/rooms'}) {
  let stopped = false, wanted = 0, pending = null, snapshotRequest = null;
  let stream = null, retryTimer = 0, silenceTimer = 0, backoff = 250;

  function refresh(version) {
    if (stopped) return;
    if (version != null) {
      wanted = Math.max(wanted, version);
      if (knownVersion() >= wanted) return;
    }
    if (pending) return pending;
    pending = (async () => {
      try {
        let received;
        do {
          snapshotRequest = new AbortController();
          const timeout = setTimeout(() => snapshotRequest.abort(), 12000);
          try {
            received = await read(snapshotRequest.signal);
          } finally {
            clearTimeout(timeout);
          }
        } while (!stopped && Math.max(received, knownVersion()) < wanted);
      } catch (error) {
        if (!stopped) {
          readError(error);
          stream?.abort(); // The reconnect handshake retries any missed version.
        }
      } finally {
        pending = snapshotRequest = null;
      }
    })();
    return pending;
  }

  async function connect() {
    stream = new AbortController();
    const wakeOnSilence = () => {
      clearTimeout(silenceTimer);
      silenceTimer = setTimeout(() => stream.abort(), 45000);
    };
    wakeOnSilence();
    try {
      const response = await fetch(base + '/' + seat.code + '/events', {
        headers:{...(seat.token ? {Authorization:'Bearer ' + seat.token} : {}), Accept:'text/event-stream'},
        cache:'no-store', signal:stream.signal
      });
      if (!response.ok || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
        // Only a failed seat snapshot can invalidate a saved seat.
        if ([401,403,404].includes(response.status)) void refresh();
        return;
      }
      const reader = response.body.getReader(), decoder = new TextDecoder();
      let partial = '';
      try {
        while (!stopped) {
          const {value, done} = await reader.read();
          if (done) break;
          wakeOnSilence();
          const lines = (partial + decoder.decode(value, {stream:true})).split('\n');
          partial = lines.pop();
          for (const line of lines) {
            // Heartbeats are SSE comments. The only data field is a version.
            const match = /^data: *(\d+)\r?$/.exec(line);
            if (match && Number.isSafeInteger(Number(match[1]))) {
              backoff = 250;
              void refresh(Number(match[1]));
            }
          }
        }
      } finally {
        reader.releaseLock();
      }
    } catch {
      // EOF, an aborted fetch and a sleeping network all reconnect below.
    } finally {
      clearTimeout(silenceTimer);
      if (!stopped) {
        disconnected();
        retryTimer = setTimeout(connect, backoff);
        backoff = Math.min(backoff * 2, 5000);
      }
    }
  }

  void connect();
  return {seat, refresh, close() {
    stopped = true;
    clearTimeout(retryTimer);
    clearTimeout(silenceTimer);
    stream?.abort();
    snapshotRequest?.abort();
  }};
}
