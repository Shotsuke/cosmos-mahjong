import assert from 'node:assert/strict';
import test from 'node:test';
import {createTableAudio} from '../public/table-audio.mjs';

test('only discards use the tile strike, including after enabling or previewing audio', async () => {
  const clips = [];
  class AudioContext {
    state = 'running';
    currentTime = 1;
    createGain() { return {gain:{}, connect() {}}; }
    async decodeAudioData(bytes) { return bytes; }
    createBufferSource() {
      return {connect() {}, stop() {}, start(when, offset, duration) { clips.push([offset, duration]); }};
    }
  }
  const audio = createTableAudio({
    document:new EventTarget(), AudioContext,
    fetch:async () => new Response(new Uint8Array([1]))
  }, false);
  await audio.setEnabled(true);
  for (const event of ['select','pass','draw','rinshan']) audio.play(event);
  assert.deepEqual(clips, []);

  audio.play('discard');
  audio.play('discard', 1, 100);
  assert.equal(clips.length, 2);
  assert.deepEqual(clips[0], clips[1]);
  for (const event of ['chi','pon','kan','riichi','ron','tsumo','stick','yaku','clock']) {
    const count = clips.length;
    audio.play(event);
    assert.equal(clips.length, count + 1, event);
    assert.notDeepEqual(clips.at(-1), clips[0], event);
  }
  const clock = clips.at(-1), count = clips.length;
  await audio.preview();
  assert.equal(clips.length, count + 1);
  assert.deepEqual(clips.at(-1), clock);
});

function voiceFixture(fetch) {
  const calls = [];
  class AudioContext {
    state = 'running';
    currentTime = 0;
    createGain() { return {gain:{}, connect() {}}; }
    async decodeAudioData(bytes) { return bytes; }
    createBufferSource() {
      return {
        connect() {},
        start(when, offset, duration) { calls.push({source:this, when, offset, duration}); },
        stop() { this.stopped = true; }
      };
    }
  }
  const document = new EventTarget();
  const audio = createTableAudio({AudioContext, document, fetch}, false);
  return {audio, calls, document};
}

test('riichi and every simultaneous ron play in order using each speaker’s own clip length', async () => {
  const {audio, calls} = voiceFixture(async () => new Response(new Uint8Array([1])));
  await audio.setEnabled(true);
  audio.play('riichi');
  audio.play('ron', 1, 0, 'female');
  audio.play('ron', 2);
  audio.play('ron', 3, 0, 'female');
  assert.equal(calls.length, 4);
  assert.equal(calls[1].offset, calls[3].offset);
  assert.notEqual(calls[1].offset, calls[2].offset);
  assert.notEqual(calls[1].duration, calls[2].duration);
  for (const [i, call] of calls.entries()) {
    assert.ok(!call.source.stopped);
    if (i > 0) assert.ok(Math.abs(call.when - calls[i-1].when - calls[i-1].duration - .035) < 1e-6);
  }
  audio.stop();
  assert.ok(calls.every(call => call.source.stopped));
  audio.play('tsumo', 0, 0, 'female');
  assert.equal(calls.at(-1).when, 0);
});

test('yakuman uses alternate ron and tsumo only for the female voice', async () => {
  const {audio, calls} = voiceFixture(async () => new Response(new Uint8Array([1])));
  await audio.setEnabled(true);
  const femaleOffsets = new Set();
  for (const event of ['ron', 'tsumo']) {
    for (const voice of ['original', 'female']) {
      audio.play(event, 3, 0, voice);
      audio.play(event + 'Yakuman', 3, 0, voice);
      const [normal, yakuman] = calls.slice(-2);
      if (voice === 'female') {
        femaleOffsets.add(normal.offset);
        femaleOffsets.add(yakuman.offset);
      } else {
        assert.equal(normal.offset, yakuman.offset);
        assert.equal(normal.duration, yakuman.duration);
      }
    }
  }
  assert.equal(calls.length, 8);
  assert.equal(femaleOffsets.size, 4);
});

test('explicit voice audition while muted only plays the latest request and never enables game audio', async () => {
  let resolve;
  const response = new Promise(done => { resolve = done; });
  const {audio, calls} = voiceFixture(() => response);
  const older = audio.previewVoice('original');
  const latest = audio.previewVoice('female');
  audio.play('pon');
  resolve(new Response(new Uint8Array([1])));
  await Promise.all([older, latest]);
  assert.equal(calls.length, 1);
  audio.play('ron');
  assert.equal(calls.length, 1);
  const previous = calls[0];
  await audio.previewVoice('original');
  assert.equal(calls.length, 2);
  assert.ok(previous.source.stopped);
  assert.notEqual(previous.offset, calls[1].offset);
  audio.cancelPreview();
  assert.ok(calls[1].source.stopped);
  const closed = audio.previewVoice('female');
  audio.cancelPreview();
  await closed;
  assert.equal(calls.length, 2);
});
