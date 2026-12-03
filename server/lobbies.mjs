import {freshWall} from '../public/fair.mjs';
import {ClientError, body, check, humanSeat, json, nickname, tokenDigest} from './rooms.mjs';

export async function handleLobbies(request, store) {
  try {
    const path = /^\/api\/lobbies(?:\/(\d{4})(?:\/(events|join|reserve|cancel|rules|preferences))?)?\/?$/.exec(new URL(request.url).pathname);
    check(path, 404, '没有这个個室');
    const [, code, op] = path;
    const post = request.method === 'POST';
    check(post || request.method === 'GET', 405, '请求方式无效');
    const auth = request.headers.get('authorization');
    const token = /^Bearer ([a-f0-9]{64})$/.exec(auth || '')?.[1];
    check(!auth || token, 401, '大厅凭证无效');
    const lobbies = store.lobbies;
    if (!post) {
      check(code && (!op || op === 'events'), 404, '没有这个地址');
      if (op === 'events') return store.lobbyEvents(code);
      return json(lobbies.read(code, token ? await tokenDigest(token) : null));
    }
    check(token, 401, '需要本机的大厅凭证');
    const data = await body(request);
    if (op === 'reserve') {
      check(['east','south'].includes(data.mode), 400, '请选择四人东或四人南');
      const player = await humanSeat(data, token);
      // The fourth reservation needs an asynchronous wall. Recheck all seats after
      // preparing it so a competing cancellation, match or retry is respected.
      const snapshot = lobbies.reserve(code, player, data.mode);
      return json(snapshot ?? lobbies.reserve(code, player, data.mode, await freshWall()));
    }
    const key = await tokenDigest(token);
    if (!code) {
      nickname(data.name);
      const id = data.idempotencyKey ?? null;
      check(id === null || (typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id)), 400, '创建请求标识无效');
      return json(lobbies.create(key, id), 201);
    }
    if (op === 'join') { nickname(data.name); return json(lobbies.join(code, key)); }
    if (op === 'cancel') return json(lobbies.cancel(code, key));
    if (op === 'preferences') {
      check(['east','south'].includes(data.mode) && ['original','female'].includes(data.voice) &&
        typeof data.autoSort === 'boolean', 400, '预约设置无效');
      return json(lobbies.preferences(code, key, data));
    }
    if (op === 'rules') return json(lobbies.rules(code, key, data));
    check(false, 404, '没有这个操作');
  } catch (error) {
    if (error instanceof ClientError) return json({error:error.message}, error.status);
    console.error('lobby handler failed', error instanceof Error ? error.message : 'unexpected error');
    return json({error:'大厅暂时无法响应，请重新连接'}, 500);
  }
}
