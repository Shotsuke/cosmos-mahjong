const encoder = new TextEncoder();
const heartbeat = encoder.encode(': heartbeat\n\n');

// Only notify seats that their snapshot is stale. Each seat still fetches its
// own authenticated hand, choices and clock via the usual room endpoint.
export function createRoomEvents() {
  const rooms = new Map();
  function open(code) {
    const listeners = rooms.get(code) ?? new Set();
    rooms.set(code, listeners);
    let controller, sent = 0, latest = 0;
    function flush() {
      if (latest > sent && controller.desiredSize > 0) {
        sent = latest;
        controller.enqueue(encoder.encode('id: ' + sent + '\nevent: version\ndata: ' + sent + '\n\n'));
      }
    }
    function detach() {
      listeners.delete(peer);
      if (!listeners.size) rooms.delete(code);
    }
    const peer = {
      notify(version) {
        latest = Math.max(latest, version);
        flush();
      },
      pulse() {
        if (controller.desiredSize > 0) controller.enqueue(heartbeat);
      },
      close() {
        detach();
        controller.close();
      }
    };
    const body = new ReadableStream({
      start(sink) { controller = sink; },
      pull:flush,
      cancel:detach
    });
    listeners.add(peer);
    return {peer, response:new Response(body, {headers:{
      'Content-Type':'text/event-stream',
      'Cache-Control':'private, no-store, no-transform',
      'X-Accel-Buffering':'no',
      'Connection':'close'
    }})};
  }
  // Comments keep idle connections alive without fetching the room or its state.
  const timer = setInterval(() => {
    for (const listeners of rooms.values()) for (const peer of listeners) peer.pulse();
  }, 15000).unref();
  return {
    open,
    watching:code => rooms.has(code),
    publish(code, version) { for (const peer of rooms.get(code) ?? []) peer.notify(version); },
    close() {
      clearInterval(timer);
      for (const listeners of rooms.values()) for (const peer of listeners) peer.close();
    }
  };
}
