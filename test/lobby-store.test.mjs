import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openLocalStore} from '../server/local-store.mjs';
import {freshWall} from '../public/fair.mjs';
import {RESERVATION_LEASE_MS} from '../server/lobby-store.mjs';

function database(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cosmos-lobbies-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  return join(dir,'cosmos.sqlite');
}
const human = key => ({key, bot:false, name:key, voice:'original', autoSort:true});

test('leases expire without events, refresh only the owner, preserve active matches, and release only at game end', async t => {
  const filename = database(t);
  const db = openLocalStore(filename);
  t.after(() => db.close());
  const {lobbies} = db;
  const updated = [];
  lobbies.onChange = (code, version) => updated.push([code,version]);
  const {code} = lobbies.create('host','create-1');
  assert.notEqual(code,'0001');
  const wall = await freshWall();
  t.mock.timers.enable({apis:['Date'], now:1000000});
  const reserve = (key, mode='east') => lobbies.reserve(code, human(key), mode, wall);
  reserve('a'); reserve('b');
  t.mock.timers.tick(RESERVATION_LEASE_MS - 1);
  lobbies.read('0001','a'); // viewing another lobby mustn't keep this seat alive
  lobbies.read(code,'b');
  t.mock.timers.tick(2);
  lobbies.sweep();
  assert.equal(lobbies.read(code,'a').reserved,null);
  assert.equal(lobbies.read(code,'b').reserved,'east');
  reserve('c'); reserve('d');
  const last = reserve('e');
  assert.deepEqual(last.queues.east,{waiting:0,playing:4});
  const room = await db.store.read(last.match.code);
  assert.deepEqual(room.seats.map(s=>s.key),['b','c','d','e']);
  assert.ok(lobbies.cancel(code,'e').match);
  assert.ok(lobbies.reserve(code,human('e'),'south',wall).match);
  assert.equal(lobbies.read(code,null).match,null);
  assert.equal(lobbies.read('0001','e').match,null);
  assert.throws(()=>lobbies.reserve('0001',human('e'),'east',wall), e=>e.status===409);
  t.mock.timers.tick(2*RESERVATION_LEASE_MS);
  lobbies.sweep();
  assert.equal(lobbies.read(code,'c').match.seat,1);
  delete room.clock;
  room.match.phase='result';
  room.version++;
  assert.equal(await db.store.update(room,1),true);
  assert.equal(lobbies.read(code,'c').queues.east.playing,4);
  assert.ok(db.pendingClocks().some(e=>e.code===room.code && e.due===0));
  const before = lobbies.version(code);
  room.match.phase='finished';
  room.version++;
  assert.equal(await db.store.update(room,1),false);
  assert.equal(lobbies.version(code),before);
  assert.equal(await db.store.update(room,2,{round:'东四局'}),true);
  const done=lobbies.read(code,'c');
  assert.equal(done.match,null);
  assert.equal(done.version,before+1);
  assert.equal(done.queues.east.playing,0);
  assert.equal(reserve('c','south').reserved,'south');
  assert.ok(updated.every(([c],i)=>c===code || !i));
});

test('creating, switching, retrying and cancelling leave one waiting identity across all pools', async t=>{
  const db=openLocalStore(database(t)); t.after(()=>db.close());
  const {lobbies}=db;
  const a=lobbies.create('owner','request-1');
  assert.equal(lobbies.create('owner','request-1').code,a.code);
  const b=lobbies.create('other','request-1');
  assert.notEqual(b.code,a.code);
  assert.throws(()=>lobbies.rules('0001','owner',{rules:{redFives:false}}), e=>e.status===403);
  assert.throws(()=>lobbies.rules(a.code,'other',{rules:{redFives:false}}), e=>e.status===403);
  const edit=lobbies.rules(a.code,'owner',{rules:{redFives:false},version:a.version});
  assert.equal(edit.rules.redFives,false);
  assert.throws(()=>lobbies.rules(a.code,'owner',{rules:{redFives:true},version:a.version}),e=>e.status===409);
  const wall=await freshWall();
  const one=lobbies.reserve(a.code,human('x'),'east',wall);
  assert.equal(lobbies.reserve(a.code,human('x'),'east',wall).version,one.version);
  const result=lobbies.reserve(a.code,human('x'),'south',wall);
  assert.equal(result.queues.east.waiting,0);
  assert.equal(result.queues.south.waiting,1);
  lobbies.reserve(b.code,human('x'),'east',wall);
  assert.equal(lobbies.read(a.code,null).queues.south.waiting,0);
  lobbies.cancel(a.code,'x');
  assert.equal(lobbies.read(b.code,'x').reserved,'east');
  lobbies.join(a.code,'x');
  assert.equal(lobbies.read(b.code,null).queues.east.waiting,0);
});

test('the last free four-digit code can be allocated without losing existing private rooms', t=>{
  const filename=database(t);
  const host=openLocalStore(filename);t.after(()=>host.close());
  const other=new DatabaseSync(filename);
  other.exec(`WITH RECURSIVE ids(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM ids WHERE n<9999)
    INSERT INTO lobby_spaces(code,owner,rules)
    SELECT printf('%04d',n),'filled','{}' FROM ids WHERE n NOT IN (1,284)`);
  other.close();
  const last=host.lobbies.create('owner','one');
  assert.equal(last.code,'0284');
  assert.throws(()=>host.lobbies.create('owner','two'),e=>e.status===503);
  assert.equal(host.lobbies.create('owner','one').code,last.code);
});

test('a cancelled seat is rechecked when a fourth player finishes preparing the wall', async t=>{
  const db=openLocalStore(database(t)); t.after(()=>db.close());
  const {lobbies}=db;
  const wall=await freshWall();
  for (const key of ['a','b','c']) lobbies.reserve('0001',human(key),'east');
  assert.equal(lobbies.reserve('0001',human('d'),'east'),null);
  lobbies.cancel('0001','b');
  const after=lobbies.reserve('0001',human('d'),'east',wall);
  assert.equal(after.reserved,'east');
  assert.deepEqual(after.queues.east,{waiting:3,playing:0});
  const matched=lobbies.reserve('0001',human('e'),'east',wall);
  assert.deepEqual((await db.store.read(matched.match.code)).seats.map(s=>s.key),['a','c','d','e']);
  assert.equal(lobbies.read('0001','b').match,null);
});
