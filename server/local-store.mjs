import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { d1Store } from './store.mjs';
import { openLobbyStore } from './lobby-store.mjs';

const migrations = new URL('../drizzle/', import.meta.url);

// The room store uses one transaction to save a room version and its hand
// record. Keep that contract with synchronous SQLite statements on the desktop.
export function openLocalStore(filename) {
  const db = new DatabaseSync(filename);
  function atomic(operation) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  let lobbies;
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec('PRAGMA journal_mode = WAL');
    const files = readdirSync(migrations).filter(name => name.endsWith('.sql')).sort();
    atomic(() => {
      const {user_version: version} = db.prepare('PRAGMA user_version').get();
      if (version > files.length) throw new Error('本机牌局数据库由更高版本创建');
      for (const file of files.slice(version)) db.exec(readFileSync(new URL(file, migrations), 'utf8'));
      db.exec('PRAGMA user_version = ' + files.length);
    });
    lobbies = openLobbyStore(db, atomic);
  } catch (error) {
    db.close();
    throw error;
  }
  const store = d1Store({
    prepare(sql) {
      const statement = db.prepare(sql);
      return {
        bind(...args) {
          return {
            first: () => statement.get(...args),
            all: () => ({results: statement.all(...args)}),
            run: () => ({meta: statement.run(...args)})
          };
        }
      };
    },
    batch: queries => atomic(() => queries.map(query => query.run()))
  });
  // Reserved matches also advance between hands when all four seats are offline.
  const pendingClocks = () => db.prepare(
    `SELECT code, COALESCE(json_extract(state, '$.clock.wakeAt'),0) AS due FROM rooms
      WHERE json_extract(state, '$.clock.wakeAt') IS NOT NULL
      OR (json_extract(state, '$.lobby') IS NOT NULL AND json_extract(state, '$.match.phase') = 'result')`
  ).all();
  return {store, lobbies, pendingClocks, close: () => db.close()};
}
