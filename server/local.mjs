import { Server } from 'node:http';
import { mkdir, readFile, realpath, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openLocalStore } from './local-store.mjs';
import { advanceTimedRoom, handleRooms, MAX_ROOM_BODY, nextSettlementDeadline, settleRoom } from './rooms.mjs';
import { createRoomEvents } from './room-events.mjs';
import { handleLobbies } from './lobbies.mjs';

const publicDir = await realpath(fileURLToPath(new URL('../public/', import.meta.url)));
const defaultDataDir = fileURLToPath(new URL('../data/', import.meta.url));
const mime = {
  '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8',
  '.mjs':'text/javascript; charset=utf-8', '.js':'text/javascript; charset=utf-8',
  '.png':'image/png', '.webp':'image/webp', '.svg':'image/svg+xml', '.wav':'audio/wav',
  '.txt':'text/plain; charset=utf-8', '.md':'text/plain; charset=utf-8', '.json':'application/json'
};

async function publicFile(pathname, method) {
  const missing = () => new Response(null, {status:404});
  let path;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    return new Response(null, {status:400});
  }
  if (path.includes('\0') || path.includes('\\') || path.split('/').some(part => part.startsWith('.'))) return missing();
  if (path === '/') path = '/index.html';
  try {
    const file = await realpath(resolve(publicDir, '.' + path));
    if (!file.startsWith(publicDir + sep)) return missing();
    const info = await stat(file);
    if (!info.isFile()) return missing();
    return new Response(method === 'HEAD' ? null : await readFile(file), {
      headers: {
        'Content-Type': mime[extname(file)] ?? 'application/octet-stream',
        'Content-Length': String(info.size),
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff'
      }
    });
  } catch (error) {
    if (['ENOENT','ENOTDIR','EACCES','ENAMETOOLONG'].includes(error.code)) return missing();
    throw error;
  }
}

function oversized(request) {
  request.resume();
  return Response.json({error:'请求过大'}, {status:413, headers:{Connection:'close'}});
}

async function route(request, store) {
  if (!['GET','HEAD','POST'].includes(request.method)) return new Response(null, {status:405});
  if (!request.url.startsWith('/') || request.url.startsWith('//')) return new Response(null, {status:400});
  const url = new URL(request.url, 'http://127.0.0.1');
  const api = /^\/api\/(rooms|lobbies)(?:\/|$)/.exec(url.pathname)?.[1];
  if (!api) {
    if (request.method === 'POST') return new Response(null, {status:405});
    return publicFile(url.pathname, request.method);
  }
  let body;
  if (request.method === 'POST') {
    if (Number(request.headers['content-length']) > MAX_ROOM_BODY) return oversized(request);
    let length = 0;
    const chunks = [];
    for await (const chunk of request.iterator({destroyOnReturn:false})) {
      length += chunk.length;
      if (length > MAX_ROOM_BODY) return oversized(request);
      chunks.push(chunk);
    }
    body = Buffer.concat(chunks, length);
  }
  const handle = api === 'lobbies' ? handleLobbies : handleRooms;
  return handle(new Request(url, {method:request.method, headers:request.headers, body}), store);
}

async function serve(incoming, outgoing, store, shutdown) {
  try {
    const response = await route(incoming, store);
    if (outgoing.destroyed) {
      await response.body?.cancel();
      return;
    }
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.headers.get('content-type') === 'text/event-stream') {
      // pipeline cancels the Web stream when its individual browser disconnects.
      await pipeline(Readable.fromWeb(response.body), outgoing, {signal:shutdown});
    } else {
      const body = response.body && incoming.method !== 'HEAD' ? Buffer.from(await response.arrayBuffer()) : undefined;
      outgoing.end(body);
    }
  } catch (error) {
    if (outgoing.destroyed || shutdown.aborted) return;
    console.error('本机服务请求失败', error.message);
    if (outgoing.headersSent) outgoing.destroy();
    else {
      outgoing.writeHead(500, {'Content-Type':'text/plain; charset=utf-8'});
      outgoing.end('本机服务暂时无法响应');
    }
  }
}

class TableServer extends Server {
  #shutdown = new AbortController();
  constructor(store) {
    super((request, response) => serve(request, response, store, this.#shutdown.signal));
  }
  close(callback) {
    this.#shutdown.abort();
    return super.close(callback);
  }
}

// Each local room has one alarm for its next deadline. The same guarded
// transaction is used by a racing browser request and by this alarm.
function runClocks(local, events) {
  const alarms = new Map();
  let stopped = false;
  const store = {...local.store, lobbies:local.lobbies};
  function wakeAt(room) {
    return room.clock?.wakeAt ?? ((room.lobby || events.watching(room.code)) ? nextSettlementDeadline(room) : null);
  }
  function schedule(code, due) {
    if (stopped) return;
    const old = alarms.get(code);
    if (old && old.due === due) return;
    clearTimeout(old?.timer);
    alarms.delete(code);
    if (due == null) return;
    const timer = setTimeout(async () => {
      alarms.delete(code);
      try {
        let room = await store.read(code);
        if (room?.match?.phase === 'result' && (room.lobby || events.watching(code))) room = await settleRoom(store, room);
        else room = await advanceTimedRoom(store, room);
        if (room && !alarms.has(code)) schedule(code, wakeAt(room));
      } catch (error) {
        if (!stopped) {
          console.error('本机牌局计时更新失败', error.message);
          schedule(code, Date.now() + 1000);
        }
      }
    }, Math.max(0, due - Date.now()));
    alarms.set(code, {timer:timer.unref(), due});
  }
  for (const method of ['create','update']) {
    store[method] = async (room, ...args) => {
      const saved = await local.store[method](room, ...args);
      if (saved) {
        schedule(room.code, wakeAt(room));
        events.publish(room.code, room.version);
        if (room.lobby && room.match?.phase === 'finished') {
          events.publish(room.lobby, local.lobbies.version(room.lobby));
        }
      }
      return saved;
    };
  }
  store.events = async code => {
    // Register before reading: a change committed during authentication or
    // subscription setup is covered by either this initial read or publish().
    const {peer, response} = events.open(code);
    try {
      const room = await store.read(code);
      peer.notify(room.version);
      if (!alarms.has(code)) schedule(code, wakeAt(room));
      return response;
    } catch (error) {
      peer.close();
      throw error;
    }
  };
  store.lobbyEvents = code => {
    const version = local.lobbies.version(code);
    const {peer, response} = events.open(code);
    peer.notify(version);
    return response;
  };
  local.lobbies.onChange = (code, version) => events.publish(code, version);
  local.lobbies.onStart = room => schedule(room.code, wakeAt(room));
  const sweep = setInterval(() => {
    try { local.lobbies.sweep(); } catch (error) { console.error('大厅预约清理失败', error.message); }
  }, 15000).unref();
  for (const {code, due} of local.pendingClocks()) schedule(code, due);
  return {store, stop() {
    stopped = true;
    clearInterval(sweep);
    for (const {timer} of alarms.values()) clearTimeout(timer);
    alarms.clear();
  }};
}

export async function startLocalServer({port = 5187, dataDir = defaultDataDir} = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT 需要是 0 至 65535 的整数');
  const directory = resolve(dataDir);
  await mkdir(directory, {recursive:true, mode:0o700});
  const database = join(directory, 'cosmos.sqlite');
  const local = openLocalStore(database);
  const events = createRoomEvents();
  const clocks = runClocks(local, events);
  const server = new TableServer(clocks.store);
  const close = () => { clocks.stop(); events.close(); local.close(); };
  server.once('close', close);
  try {
    await new Promise((ready, fail) => {
      server.once('error', fail);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', fail);
        ready();
      });
    });
  } catch (error) {
    close();
    throw error;
  }
  return {server, database, url:'http://127.0.0.1:' + server.address().port};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const {server, database, url} = await startLocalServer({
      port:Number(process.env.PORT || 5187), dataDir:process.env.COSMOS_DATA_DIR || defaultDataDir
    });
    console.log('宇宙麻将  ' + url + '/\n本机牌局  ' + database);
    for (const signal of ['SIGINT','SIGTERM']) process.once(signal, () => server.close());
  } catch (error) {
    console.error('本机服务启动失败', error.message);
    process.exitCode = 1;
  }
}
