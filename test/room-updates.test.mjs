import assert from 'node:assert/strict';
import test from 'node:test';
import {setImmediate as nextTask} from 'node:timers/promises';
import {followRoom} from '../public/room-updates.mjs';

function mockStream(t) {
  const connections = [];
  const encode = new TextEncoder();
  t.mock.method(globalThis, 'fetch', async (path, {headers, signal}) => {
    assert.equal(path, '/api/rooms/ABCDEF/events');
    assert.equal(headers.Authorization, 'Bearer seat-token');
    const stream = new ReadableStream({start(controller) {
      connections.push({
        send:chunk => controller.enqueue(encode.encode(chunk)),
        end:() => controller.close()
      });
      signal.addEventListener('abort', () => controller.error(signal.reason), {once:true});
    }});
    return new Response(stream, {headers:{'Content-Type':'text/event-stream'}});
  });
  return connections;
}
const seat = {code:'ABCDEF', token:'seat-token'};

test('version notifications coalesce, including updates received during a snapshot read', async t => {
  const connections = mockStream(t), reads = [];
  let local = 1;
  const live = followRoom(seat, {
    knownVersion:() => local,
    read:async () => {
      const read = Promise.withResolvers();
      reads.push(read);
      local = await read.promise;
      return local;
    },
    readError:assert.fail, disconnected:assert.fail
  });
  t.after(() => live.close());
  const [peer] = connections;
  peer.send(': heartbeat\n\nid: 1\nevent: version\ndata: 1\n\n');
  await nextTask();
  assert.equal(reads.length, 0);
  peer.send('id: 2\r\nevent: version\r\nda');
  peer.send('ta: 2\r\n\r\n');
  await nextTask();
  assert.equal(reads.length, 1);
  peer.send('data: 3\n\ndata: 4\n\n');
  await nextTask();
  assert.equal(reads.length, 1);
  reads[0].resolve(2);
  await nextTask();
  assert.equal(reads.length, 2);
  reads[1].resolve(4);
  peer.send('data: 4\n\n: heartbeat\n\n');
  await nextTask();
  assert.equal(reads.length, 2);
});

test('a reconnect gets the current version and a closed room stops reconnecting', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const connections = mockStream(t);
  let local = 7, disconnects = 0, reads = 0;
  const live = followRoom(seat, {
    knownVersion:() => local,
    read:async () => { reads++; return local = 8; },
    readError:assert.fail, disconnected:() => { disconnects++; }
  });
  t.after(() => live.close());
  connections[0].send('data: 7\n\n');
  connections[0].end();
  await nextTask();
  assert.equal(disconnects, 1);
  t.mock.timers.tick(250);
  connections[1].send('data: 8\n\n');
  await nextTask();
  assert.equal(reads, 1);
  live.close();
  await nextTask();
  t.mock.timers.tick(60000);
  assert.equal(connections.length, 2);
  assert.equal(disconnects, 1);
});
