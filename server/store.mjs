// Mutations and their hand records commit together, guarded by the version the player saw.
export function d1Store(db) {
  return {
    async read(code) {
      const row = await db.prepare('SELECT state FROM rooms WHERE code = ?').bind(code).first();
      return row && JSON.parse(row.state);
    },
    async records(code, version) {
      const {
        results
      } = await db.prepare('SELECT record FROM hand_records WHERE code = ? AND version <= ? ORDER BY version').bind(code, version).all();
      return results.map(row => JSON.parse(row.record));
    },
    async create(room) {
      const result = await db.prepare('INSERT OR IGNORE INTO rooms (code, version, state) VALUES (?, ?, ?)').bind(room.code, room.version, JSON.stringify(room)).run();
      return result.meta.changes === 1;
    },
    async update(room, previous, record) {
      const statements = [];
      if (record) statements.push(db.prepare('INSERT INTO hand_records (code, version, record) SELECT code, ?, ? FROM rooms WHERE code = ? AND version = ?').bind(room.version, JSON.stringify(record), room.code, previous));
      statements.push(db.prepare('UPDATE rooms SET version = ?, state = ? WHERE code = ? AND version = ?').bind(room.version, JSON.stringify(room), room.code, previous));
      const result = await db.batch(statements);
      return result.at(-1).meta.changes === 1;
    }
  };
}
