import {randomInt} from 'node:crypto';
import {DEFAULT_RULES, normalizeRules} from '../public/ruleset.mjs';
import {check, ClientError, createReservedRoom, randomCode} from './rooms.mjs';

export const RESERVATION_LEASE_MS = 90000;

// Additive, local matchmaking tables. Older game releases can still open the
// room schema and finish hands after a rollback.
export function openLobbyStore(db, atomic) {
  atomic(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS lobby_spaces (
        code TEXT PRIMARY KEY, owner TEXT, creation_id TEXT, version INTEGER NOT NULL DEFAULT 1,
        rules TEXT NOT NULL, UNIQUE(owner, creation_id)
      );
      CREATE TABLE IF NOT EXISTS lobby_seats (
        key TEXT PRIMARY KEY, lobby TEXT NOT NULL, mode TEXT NOT NULL, profile TEXT NOT NULL,
        seen INTEGER NOT NULL, room TEXT, seat INTEGER
      );
      CREATE INDEX IF NOT EXISTS lobby_queue ON lobby_seats(lobby, mode, room);
      CREATE INDEX IF NOT EXISTS lobby_match ON lobby_seats(room);
      CREATE INDEX IF NOT EXISTS lobby_expiry ON lobby_seats(seen) WHERE room IS NULL;
      CREATE TRIGGER IF NOT EXISTS lobby_match_finished AFTER UPDATE OF state ON rooms
      WHEN EXISTS (SELECT 1 FROM lobby_seats WHERE room = NEW.code)
        AND json_extract(NEW.state, '$.match.phase') = 'finished'
      BEGIN
        UPDATE lobby_spaces SET version = version + 1 WHERE code =
          (SELECT lobby FROM lobby_seats WHERE room = NEW.code LIMIT 1);
        DELETE FROM lobby_seats WHERE room = NEW.code;
      END;
    `);
    db.prepare('INSERT OR IGNORE INTO lobby_spaces(code,rules) VALUES(?,?)')
      .run('0001', JSON.stringify(DEFAULT_RULES));
  });
  const space = db.prepare('SELECT * FROM lobby_spaces WHERE code = ?');
  const seatByKey = db.prepare('SELECT lobby, mode, room, seat, profile FROM lobby_seats WHERE key = ?');
  const counts = db.prepare(`SELECT mode, COUNT(room) AS playing, COUNT(*)-COUNT(room) AS waiting
      FROM lobby_seats WHERE lobby = ? GROUP BY mode`);
  const bump = db.prepare('UPDATE lobby_spaces SET version = version+1 WHERE code = ?');
  const expired = db.prepare('DELETE FROM lobby_seats WHERE room IS NULL AND seen <= ? RETURNING lobby');
  const heartbeat = db.prepare('UPDATE lobby_seats SET seen = ? WHERE key = ? AND lobby = ? AND room IS NULL');
  const editProfile = db.prepare('UPDATE lobby_seats SET profile = ?, seen = ? WHERE key = ? AND lobby = ? AND mode = ? AND room IS NULL');
  const leaveQueue = db.prepare('DELETE FROM lobby_seats WHERE key = ? AND room IS NULL');
  const queue = db.prepare('INSERT INTO lobby_seats(key,lobby,mode,profile,seen) VALUES(?,?,?,?,?)');
  const firstFour = db.prepare(`SELECT profile FROM lobby_seats WHERE lobby = ? AND mode = ? AND room IS NULL
      ORDER BY rowid LIMIT 4`);
  const assign = db.prepare('UPDATE lobby_seats SET room = ?, seat = ? WHERE key = ?');
  const createGame = db.prepare('INSERT OR IGNORE INTO rooms(code,version,state) VALUES(?,?,?)');
  const createSpace = db.prepare('INSERT INTO lobby_spaces(code, owner, creation_id, rules) VALUES(?,?,?,?)');
  const creation = db.prepare('SELECT code FROM lobby_spaces WHERE owner = ? AND creation_id = ?');
  const edit = db.prepare('UPDATE lobby_spaces SET rules=? WHERE code=?');

  function getSpace(code) {
    const value = space.get(code);
    check(value, 404, '没有这个個室');
    return value;
  }
  function snapshot(code, key) {
    const lobby = getSpace(code);
    const queues = {east:{waiting:0,playing:0}, south:{waiting:0,playing:0}};
    for (const {mode, waiting, playing} of counts.all(code)) queues[mode] = {waiting, playing};
    const own = key ? seatByKey.get(key) : null;
    const here = own?.lobby === code;
    const profile = here && !own.room ? JSON.parse(own.profile) : null;
    return {code, version:lobby.version, host:Boolean(key && lobby.owner === key), rules:JSON.parse(lobby.rules),
      preferences:profile ? {voice:profile.voice, autoSort:profile.autoSort} : null,
      queues, reserved:here && !own.room ? own.mode : null, match:here && own.room ? {code:own.room, seat:own.seat} : null};
  }
  function removeWaiting(changed, key, own) {
    if (own && !own.room) {
      leaveQueue.run(key);
      changed.add(own.lobby);
    }
  }
  function mutate(action) {
    const changed = new Set();
    let started;
    const result = atomic(() => {
      for (const row of expired.all(Date.now() - RESERVATION_LEASE_MS)) changed.add(row.lobby);
      const value = action(changed, room => { started = room; });
      for (const code of changed) bump.run(code);
      return value;
    });
    for (const code of changed) store.onChange?.(code, space.get(code).version);
    if (started) store.onStart?.(started);
    return result;
  }
  function newCode() {
    const format = value => String(value).padStart(4, '0');
    for (let n = 0; n < 12; n++) {
      const code = format(randomInt(10000));
      if (!space.get(code)) return code;
    }
    const used = new Set(db.prepare('SELECT code FROM lobby_spaces').all().map(row => row.code));
    const available = [];
    for (let n = 0; n < 10000; n++) {
      const code = format(n);
      if (!used.has(code)) available.push(code);
    }
    check(available.length, 503, '個室号码已满');
    return available[randomInt(available.length)];
  }
  const store = {
    sweep() { mutate(() => {}); },
    version(code) { return getSpace(code).version; },
    read(code, key) {
      mutate(() => { if (key) heartbeat.run(Date.now(), key, code); });
      return snapshot(code, key);
    },
    create(key, requestId) {
      const code = mutate(changed => {
        const prior = requestId && creation.get(key, requestId);
        if (prior) return prior.code;
        const own = seatByKey.get(key);
        check(!own?.room, 409, '你已有进行中的对局');
        const code = newCode();
        createSpace.run(code, key, requestId, JSON.stringify(DEFAULT_RULES));
        removeWaiting(changed, key, own);
        return code;
      });
      return snapshot(code, key);
    },
    join(code, key) {
      mutate(changed => {
        getSpace(code);
        const own = seatByKey.get(key);
        if (own?.lobby === code) heartbeat.run(Date.now(), key, code);
        else {
          check(!own?.room, 409, '你在其他房间有进行中的对局');
          removeWaiting(changed, key, own);
        }
      });
      return snapshot(code, key);
    },
    cancel(code, key) {
      mutate(changed => {
        getSpace(code);
        const own = seatByKey.get(key);
        if (own?.lobby === code) removeWaiting(changed, key, own);
      });
      return snapshot(code, key);
    },
    preferences(code, key, {mode, voice, autoSort}) {
      mutate(changed => {
        getSpace(code);
        const own = seatByKey.get(key);
        if (own?.lobby !== code || own.room || own.mode !== mode) return;
        const profile = JSON.parse(own.profile);
        if (profile.voice === voice && profile.autoSort === autoSort) return;
        editProfile.run(JSON.stringify({...profile, voice, autoSort}), Date.now(), key, code, mode);
        changed.add(code);
      });
      return snapshot(code, key);
    },
    rules(code, key, data) {
      mutate(changed => {
        const lobby = getSpace(code);
        check(lobby.owner === key, 403, '只有個室房主可以修改规则');
        check(data.version === undefined || data.version === lobby.version, 409, '個室已更新，请刷新后重试');
        check(data.rules && typeof data.rules === 'object' && !Array.isArray(data.rules), 400, '请选择房间规则');
        let rules;
        try { rules = normalizeRules({...JSON.parse(lobby.rules), ...data.rules}); }
        catch { throw new ClientError(400, '房间规则选项无效'); }
        const encoded = JSON.stringify(rules);
        if (encoded !== lobby.rules) { edit.run(encoded, code); changed.add(code); }
      });
      return snapshot(code, key);
    },
    reserve(code, player, mode, wall) {
      const needsWall = mutate((changed, start) => {
        const lobby = getSpace(code);
        const own = seatByKey.get(player.key);
        if (own?.room) {
          check(own.lobby === code, 409, '你在其他房间有进行中的对局');
          return;
        }
        if (own?.lobby === code && own.mode === mode) {
          heartbeat.run(Date.now(), player.key, code);
          return;
        }
        if (!wall && firstFour.all(code, mode).length >= 3) return true;
        removeWaiting(changed, player.key, own);
        queue.run(player.key, code, mode, JSON.stringify(player), Date.now());
        changed.add(code);
        const group = firstFour.all(code, mode);
        if (group.length < 4) return;
        const players = group.map(row => JSON.parse(row.profile));
        const room = createReservedRoom(code, mode, players, JSON.parse(lobby.rules), wall);
        for (let attempt = 0; attempt < 8; attempt++) {
          if (createGame.run(room.code, room.version, JSON.stringify(room)).changes === 1) {
            players.forEach((p, seat) => assign.run(room.code, seat, p.key));
            start(room);
            return;
          }
          room.code = randomCode();
        }
        throw new ClientError(503, '暂时无法分配牌桌，请重试');
      });
      return needsWall ? null : snapshot(code, player.key);
    }
  };
  return store;
}
