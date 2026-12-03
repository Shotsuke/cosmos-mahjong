import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openLocalStore } from '../server/local-store.mjs';

test('reopening a local database preserves its room version and matching hand record', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'cosmos-sqlite-'));
  t.after(() => rmSync(directory, {force:true, recursive:true}));
  const filename = join(directory, 'cosmos.sqlite');
  const room = {code:'ABCDEF', version:1};
  const updated = {...room, version:2};
  const record = {round:'东一局'};
  const first = openLocalStore(filename);
  try {
    assert.equal(await first.store.create(room), true);
    assert.equal(await first.store.update(updated, 1, record), true);
  } finally {
    first.close();
  }
  const second = openLocalStore(filename);
  try {
    assert.deepEqual(await second.store.read(room.code), updated);
    assert.deepEqual(await second.store.records(room.code, 2), [record]);
    assert.equal(await second.store.update({...room, version:3}, 1, {round:'旧记录'}), false);
    assert.deepEqual(await second.store.records(room.code, 3), [record]);
  } finally {
    second.close();
  }
});
