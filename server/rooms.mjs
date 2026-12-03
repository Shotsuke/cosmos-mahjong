import { createMatch, viewMatch, applyAction, nextHand, advanceAutomaticTurns, decisionMode, updateHandControls, moveRackTile } from '../game/match.mjs';
import { freshWall, hex } from '../public/fair.mjs';
import { DEFAULT_RULES, normalizeRules } from '../public/ruleset.mjs';
import { settlementDuration, AUTO_CONFIRM_MS } from '../public/settlement-timing.mjs';
import {acknowledgeDecision, canAdvanceOnPoll, decisionClockView, expireDecisions, markTableSeen, syncDecisionClock} from './decision-clock.mjs';
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const declarations = new Set(['chi','pon','kan','ankan','kakan','riichi','ron','tsumo']);
const randomCode = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), n => alphabet[n % 32]).join('');
const makeToken = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const tokenDigest = async token => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))));
class ClientError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
function check(value, status, message) {
  if (!value) throw new ClientError(status, message);
}
const json = (value, status = 200) => Response.json(value, {
  status,
  headers: {
    'Cache-Control': 'private, no-store',
    'Referrer-Policy': 'same-origin'
  }
});
function nickname(value) {
  const name = typeof value === 'string' ? value.normalize('NFC').trim() : '';
  check(name && [...name].length <= 12 && !/[\u0000-\u001f\u007f]/u.test(name), 400, '昵称需为 1 至 12 个字');
  return name;
}
function voicePreference(value) {
  check(value === 'original' || value === 'female', 400, '宣言语音无效');
  return value;
}
async function humanSeat(data, token) {
  check(data.autoSort === undefined || typeof data.autoSort === 'boolean', 400, '自动理牌设置无效');
  const voice = voicePreference(data.voice === undefined ? 'original' : data.voice);
  return {name:nickname(data.name), autoSort:data.autoSort !== false, voice, bot:false, key:await tokenDigest(token)};
}
function statusOf(room) {
  if (!room.match) return 'lobby';
  return ['result', 'finished'].includes(room.match.phase) ? room.match.phase : 'playing';
}
function startSettlement(room, motionEnds = []) {
  const startedAt = Date.now();
  const confirmAt = room.seats.map((_, seat) => startedAt + settlementDuration(room.match, seat));
  return {
    startedAt, confirmAt,
    fallbackConfirmAt:confirmAt.map((time, seat) => time + Math.max(0, (motionEnds[seat] ?? 0) - startedAt)),
    presentedAt:room.seats.map(() => null),
    confirmed:room.seats.map(p => p.bot)
  };
}
function autoConfirmAt(progress, seat) {
  const earliest = progress.confirmAt[seat];
  // A seat that actually finished the panel, including with reduced motion,
  // gets its full reading time without waiting out the estimated animation queue.
  const finished = progress.presentedAt[seat] ?? progress.fallbackConfirmAt?.[seat] ?? earliest;
  return Math.max(earliest, finished) + AUTO_CONFIRM_MS;
}
export function nextSettlementDeadline(room) {
  if (statusOf(room) !== 'result') return null;
  const progress = room.settlement;
  if (!progress) return Date.now();
  const pending = progress.confirmed.flatMap((confirmed, seat) => confirmed ? [] : [autoConfirmAt(progress, seat)]);
  return pending.length ? Math.min(...pending) : Date.now();
}
function settlementView(room, seat) {
  const progress = room.settlement;
  if (!progress) return null;
  return {
    startedAt:progress.startedAt, confirmAt:progress.confirmAt[seat], autoAt:autoConfirmAt(progress, seat),
    presented:progress.presentedAt[seat] != null, confirmed:progress.confirmed, serverNow:Date.now()
  };
}
function gameView(room, seat) {
  if (!room.match) return null;
  const game = viewMatch(room.match, seat);
  // Older rooms allowed a seated player to switch voice and kept the previous
  // declarations by public event index. Preserve those samples until the next deal.
  const history = room.declarationVoices;
  const byEvent = history && history.hand === game.commitment ? history.byEvent : null;
  for (const [i, event] of game.publicLog.entries()) {
    if (declarations.has(event.type)) event.voice = byEvent?.[i] ?? room.seats[event.seat].voice ?? 'original';
  }
  return game;
}
async function snapshot(room, seat, store) {
  return {
    code: room.code,
    version: room.version,
    seat,
    host: seat === 0,
    mode: room.mode,
    ...(room.lobby && {lobby:room.lobby}),
    practice: room.practice,
    rules: room.rules ?? DEFAULT_RULES,
    status: statusOf(room),
    decisionClock: decisionClockView(room, seat),
    settlement: settlementView(room, seat),
    seats: room.seats.map(p => p && {
      name: p.name,
      bot: p.bot,
      voice: p.voice ?? 'original'
    }),
    game: gameView(room, seat),
    fair: room.proof ? {
      algorithm: room.proof.algorithm,
      commitment: room.proof.commitment
    } : null,
    records: await store.records(room.code, room.version)
  };
}
async function begin(room) {
  dealHand(room, await freshWall());
}
function dealHand(room, preparedWall) {
  const {
    wall,
    seed,
    commitment,
    algorithm
  } = preparedWall;
  const bots = room.seats.map(p => p.bot);
  if (!room.match) {
    room.match = createMatch({
      wall: [...wall],
      commitment,
      mode: room.mode,
      rules: room.rules ?? DEFAULT_RULES,
      names: room.seats.map(p => p.name),
      autoSortBySeat: room.seats.map(p => p.autoSort),
      bots,
      dealer: crypto.getRandomValues(new Uint8Array(1))[0] % 4
    });
  } else {
    nextHand(room.match, {
      wall: [...wall],
      commitment
    });
  }
  const m = room.match;
  delete room.settlement;
  delete room.declarationVoices;
  syncDecisionClock(room);
  const round = `${'东南西北'[m.roundWind]}${'一二三四'[m.handNumber - 1]}局${m.honba ? ` · ${m.honba} 本场` : ''}`;
  room.proof = {
    round,
    rules: room.rules ?? DEFAULT_RULES,
    algorithm,
    seed,
    commitment,
    wall,
    dealer: m.dealer,
    initialHands: m.players.map(p => [...p.hand])
  };
}
export function createReservedRoom(lobby, mode, seats, rules, wall) {
  const room = {code:randomCode(), version:1, lobby, mode, seats, rules, practice:false, match:null, proof:null};
  dealHand(room, wall);
  return room;
}
export {ClientError, body, check, humanSeat, json, nickname, tokenDigest, randomCode};
function finishRecord(room, previousStatus) {
  if (previousStatus !== 'playing' || statusOf(room) === 'playing') return null;
  room.settlement = startSettlement(room, room.clock?.visibleAt);
  delete room.clock;
  return {
    ...room.proof,
    log: room.match.log,
    result: room.match.result
  };
}
export const MAX_ROOM_BODY = 8192;
async function body(request) {
  check((request.headers.get('content-type') || '').split(';')[0].trim() === 'application/json', 415, '请求需要 JSON 数据');
  check(Number(request.headers.get('content-length') || 0) <= MAX_ROOM_BODY, 413, '请求过大');
  const raw = await request.text();
  check(raw.length <= MAX_ROOM_BODY, 413, '请求过大');
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new ClientError(400, 'JSON 格式无效');
  }
  check(value && typeof value === 'object' && !Array.isArray(value), 400, '请求格式无效');
  return value;
}
function fillBots(room) {
  const names = ['织女星', '天琴星', '参宿七', '天狼星'];
  room.seats = room.seats.map((p, i) => p || {
    name: names[i],
    bot: true,
    voice: 'original'
  });
}
async function change(store, room, record) {
  const previous = room.version++;
  check(await store.update(room, previous, record), 409, '牌桌已更新，请刷新后重试');
}

async function joinRoom(store, room, data, joinToken) {
  const token = joinToken ?? makeToken();
  const player = await humanSeat(data, token);
  for (let attempt = 0; attempt < 8; attempt++) {
    if (joinToken) {
      const existing = room.seats.findIndex(p => p?.key === player.key);
      if (existing >= 0) return json({...(await snapshot(room, existing, store)), token});
    }
    check(!room.match, 409, '这桌已经开局');
    const seat = room.seats.indexOf(null);
    check(seat >= 0, 409, '座位已满');
    room.seats[seat] = player;
    const previous = room.version++;
    if (await store.update(room, previous)) {
      return json({...(await snapshot(room, seat, store)), token}, 201);
    }
    // A competing join can take this seat while leaving another seat open.
    room = await store.read(room.code);
  }
  throw new ClientError(409, '牌桌已更新，请重试入座');
}

// Timeout and normal action writes share the version check and the same
// hand-record transaction. A second tab or timer will read the winner's state.
export async function advanceTimedRoom(store, room, automatic = false) {
  for (let attempt = 0; attempt < 8; attempt++) {
    if (!room || statusOf(room) !== 'playing') return room;
    const now = Date.now();
    const initialize = !room.clock || room.clock.hand !== room.match.commitment;
    if (initialize) syncDecisionClock(room, now);
    const expired = expireDecisions(room, now);
    // Local automatic turns have their own alarm. A GET after a version
    // notification must not itself cause an immediate chain of automatic cuts.
    const advanced = automatic && !store.events && canAdvanceOnPoll(room, now) && advanceAutomaticTurns(room.match);
    if (!expired && !advanced && !(automatic && initialize)) return room;
    syncDecisionClock(room, now);
    const previous = room.version++;
    if (await store.update(room, previous, finishRecord(room, 'playing'))) return room;
    room = await store.read(room.code);
  }
  throw new ClientError(409, '牌桌已更新，请刷新后重试');
}

async function decide(store, room, seat, data, ready) {
  for (let attempt = 0; attempt < 8; attempt++) {
    room = await advanceTimedRoom(store, room);
    check(statusOf(room) === 'playing', 409, '本局已结束');
    const prompt = room.clock.prompts[seat];
    const scoped = data.decisionId != null || ready;
    if (scoped) {
      check(prompt && data.commitment === room.match.commitment && data.decisionId === prompt.id,
        409, '当前操作时机已变更');
    } else {
      check(data.version === room.version, 409, '牌桌已更新，请刷新后重试');
    }
    const now = Date.now();
    if (room.clock.wakeAt != null && now >= room.clock.wakeAt) continue;
    if (ready) {
      if (!acknowledgeDecision(room, seat, now)) return json(await snapshot(room, seat, store));
    } else {
      check(data.action && typeof data.action === 'object' && !Array.isArray(data.action), 400, '请选择牌桌上的操作');
      try {
        applyAction(room.match, seat, data.action);
      } catch {
        throw new ClientError(400, '当前轮次不允许这个操作');
      }
      markTableSeen(room, seat, now);
      advanceAutomaticTurns(room.match);
      syncDecisionClock(room, now);
    }
    const previous = room.version++;
    if (await store.update(room, previous, finishRecord(room, 'playing'))) return json(await snapshot(room, seat, store));
    room = await store.read(room.code);
  }
  throw new ClientError(409, '牌桌已更新，请刷新后重试');
}

// Keep each seat's first presentation and confirmation across reloads. Deadlines
// are absolute, so the next authenticated request also catches up a sleeping table.
export async function settleRoom(store, room, seat, op, data) {
  const commitment = room.match.commitment;
  if (op) {
    check(typeof data.commitment === 'string' && data.commitment === commitment, 409, '当前小局已变更');
    check(Number.isSafeInteger(data.version) && data.version > 0 && data.version <= room.version, 409, '牌桌版本无效');
  }
  for (let attempt = 0; attempt < 10; attempt++) {
    // Another request already dealt the next wall. Never apply this command to it.
    if (room.match.commitment !== commitment) return room;
    let changed = !room.settlement;
    const progress = room.settlement ??= startSettlement(room);
    const now = Date.now();
    for (let i = 0; i < progress.confirmed.length; i++) {
      if (!progress.confirmed[i] && now >= autoConfirmAt(progress, i)) {
        progress.confirmed[i] = true;
        changed = true;
      }
    }
    if (op && !progress.confirmed[seat]) {
      if (op === 'presented' && progress.presentedAt[seat] == null) {
        progress.presentedAt[seat] = now;
        changed = true;
      } else if (op === 'next') {
        check(progress.presentedAt[seat] != null && now >= progress.confirmAt[seat], 409, '请先看完本局结算');
        progress.confirmed[seat] = true;
        changed = true;
      }
    }
    if (progress.confirmed.every(Boolean) && statusOf(room) === 'result') {
      await begin(room);
      changed = true;
    }
    if (!changed) return room;
    const previous = room.version++;
    if (await store.update(room, previous)) return room;
    room = await store.read(room.code);
  }
  throw new ClientError(409, '牌桌已更新，请重试确认');
}

async function changeHandSettings(store, room, seat, data, op) {
  // Both requests belong to one seat and hand. Apply switches and tile moves
  // against the latest state if another player acts before the write succeeds.
  for (let attempt = 0; attempt < 4; attempt++) {
    room = await advanceTimedRoom(store, room);
    check(room && statusOf(room) === 'playing' && typeof data.commitment === 'string' && data.commitment === room.match.commitment,
      409, '当前小局已变更');
    check(Number.isSafeInteger(data.version) && data.version > 0 && data.version <= room.version, 409, '牌桌版本无效');
    const now = Date.now();
    if (room.clock.wakeAt != null && now >= room.clock.wakeAt) continue;
    let changed;
    if (op === 'rack-order') {
      const isTile = value => Number.isInteger(value) && value >= 0 && value < 136;
      check(isTile(data.tile) && (data.before === null || isTile(data.before)), 400, '请指定手牌和插入位置');
      try {
        changed = moveRackTile(room.match, seat, data.tile, data.before);
      } catch (e) {
        throw new ClientError(409, e.message);
      }
    } else {
      const previousMode = decisionMode(room.match, seat);
      try {
        changed = updateHandControls(room.match, seat, data.controls);
      } catch {
        throw new ClientError(400, '无效的牌桌开关');
      }
      const mode = changed ? decisionMode(room.match, seat) : previousMode;
      if (mode !== previousMode) {
        // Only a newly automatic decision needs to run now. Toggling a
        // preference between turns must not play or delay the next discard.
        if (mode === 'automatic') advanceAutomaticTurns(room.match);
        syncDecisionClock(room, now);
      }
    }
    if (!changed) return json(await snapshot(room, seat, store));
    const previous = room.version++;
    if (await store.update(room, previous, finishRecord(room, 'playing'))) return json(await snapshot(room, seat, store));
    room = await store.read(room.code);
  }
  throw new ClientError(409, '牌桌已更新，请重试');
}

async function route(request, store) {
  const path = new URL(request.url).pathname.replace(/\/$/, '').split('/');
  const [, api, rooms, code, op] = path;
  check(api === 'api' && rooms === 'rooms' && path.length <= 5, 404, '没有这个地址');
  const post = request.method === 'POST';
  check(post || request.method === 'GET', 405, '请求方式无效');
  const data = post ? await body(request) : {};
  if (!code) {
    check(post, 405, '请通过创建房间入座');
    check(['east', 'south'].includes(data.mode) && typeof data.practice === 'boolean', 400, '请选择场制和房间类型');
    const token = makeToken();
    const anonymousPractice = data.practice && (data.name == null || (typeof data.name === 'string' && !data.name.trim()));
    const owner = await humanSeat(anonymousPractice ? {...data, name:'旅行者'} : data, token);
    const room = {
      code: randomCode(),
      version: 1,
      seats: [owner, null, null, null],
      mode: data.mode,
      rules: {...DEFAULT_RULES},
      practice: data.practice,
      match: null,
      proof: null
    };
    if (room.practice) {
      fillBots(room);
      await begin(room);
    }
    for (let i = 0; i < 5; i++) {
      if (await store.create(room)) return json({
        ...(await snapshot(room, 0, store)),
        token
      }, 201);
      room.code = randomCode();
    }
    throw new ClientError(503, '暂时无法分配房间码，请重试');
  }
  check(/^[A-HJ-NP-Z2-9]{6}$/.test(code), 404, '房间码无效');
  let room = await store.read(code);
  check(room, 404, '找不到这个房间');
  const authorization = request.headers.get('authorization');
  const token = /^Bearer ([a-f0-9]{64})$/.exec(authorization || '')?.[1];
  if (post && op === 'join') {
    check(!authorization || token, 401, '入座凭证无效');
    return joinRoom(store, room, data, token);
  }
  check(token, 401, '需要本机保存的座位凭证');
  const key = await tokenDigest(token);
  const seat = room.seats.findIndex(p => p && p.key === key);
  check(seat >= 0, 403, '座位凭证不属于这桌');
  if (!post && op === 'events' && store.events) return store.events(code);
  const reviewing = post && (op === 'presented' || op === 'next');
  if (post && !reviewing) {
    check(['rules','start','action','controls','rack-order','decision-ready'].includes(op), 404, '操作不存在');
  }
  if (room.match?.result) {
    room = await settleRoom(store, room, seat, reviewing ? op : null, data);
    if (reviewing || (!post && !op)) return json(await snapshot(room, seat, store));
  } else if (reviewing) {
    throw new ClientError(409, '当前小局尚未结算或已变更');
  }
  if (!post && !op) {
    room = await advanceTimedRoom(store, room, true);
    return json(await snapshot(room, seat, store));
  }
  check(post, 404, '操作不存在');
  if (op === 'controls' || op === 'rack-order') return changeHandSettings(store, room, seat, data, op);
  if (op === 'action' || op === 'decision-ready') return decide(store, room, seat, data, op === 'decision-ready');
  check(data.version === room.version, 409, '牌桌已更新，请刷新后重试');
  const previousStatus = statusOf(room);
  if (op === 'rules') {
    check(seat === 0, 403, '只有房主可以修改房间规则');
    check(previousStatus === 'lobby' && !room.practice, 409, '开局后房间规则已锁定');
    check(data.rules && typeof data.rules === 'object' && !Array.isArray(data.rules), 400, '请选择房间规则');
    try {
      room.rules = normalizeRules({...room.rules, ...data.rules});
    } catch {
      throw new ClientError(400, '房间规则选项无效');
    }
  } else {
    check(seat === 0 && previousStatus === 'lobby', 403, '请由房主在开局前操作');
    fillBots(room);
    await begin(room);
  }
  await change(store, room, finishRecord(room, previousStatus));
  return json(await snapshot(room, seat, store));
}
export async function handleRooms(request, store) {
  try {
    return await route(request, store);
  } catch (e) {
    if (e instanceof ClientError) return json({
      error: e.message
    }, e.status);
    console.error('room handler failed', e instanceof Error ? e.message : 'unexpected error');
    return json({
      error: '牌桌暂时无法响应，请重新连接'
    }, 500);
  }
}
