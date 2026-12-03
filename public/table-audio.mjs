// Start frame and frame count in the 44.1 kHz mono WAV. Source offsets are in
// seconds when passed to Web Audio, even on devices that resample to 48 kHz.
const sampleRate = 44100;
const originalRon = [104693, 16846];
const originalTsumo = [121980, 23241];
const clips = {
  discard:    [ 15890,  4087],
  chi:        [ 31267, 18081],
  pon:        [ 49789, 14288],
  kan:        [ 64518, 15082],
  riichi:     [ 80041, 24211],
  ron:        originalRon,
  tsumo:      originalTsumo,
  ronYakuman: originalRon,
  tsumoYakuman: originalTsumo,
  stick:      [145662, 11907],
  yaku:       [158010,  2602],
  clock:      [161053,  3616]
};
const sampleURL = new URL('./audio/table.wav', import.meta.url);
// とろちゃん recordings from the source pack's "wav/agari nado" directory.
const femaleClips = {
  chi:          [165110, 22932], // chii01
  pon:          [188483, 17507], // pon01
  kan:          [206431, 19316], // kan02
  riichi:       [226188, 37926], // riichi01
  ron:          [264555, 20551], // ron02
  tsumo:        [285547, 17993], // tsumo02
  ronYakuman:   [303981, 76672], // ron01
  tsumoYakuman: [381094, 72231]  // tsumo01
};
const voiceGap = .035;
// The single retained tile strike begins 175 frames into its recording.
const discardAttack = 175 / sampleRate;

// Give the mix 6 dB of headroom on the way into the shaper. It restores
// the original gain below .92 (including every solo cue, even when panned)
// and rounds only peaks where simultaneous sounds would otherwise clip.
const mixCurve = Float32Array.from({length:513}, (_, i) => {
  const x = (i - 256) / 128;
  const excess = Math.abs(x) - .92;
  return excess <= 0 ? x : Math.sign(x) * (1 - .08 / (1 + excess / .08));
});

export function createTableAudio(win, initiallyEnabled, {volume = 100} = {}) {
  const doc = win.document;
  const active = new Set();
  let enabled = Boolean(initiallyEnabled);
  let level = 1, audibleLevel = 1, context, master, scoreTapGain, fileRequest, decoding, buffer;
  let previewId = 0, audition, nextVoiceAt = 0;

  function fetchSamples() {
    fileRequest ??= Promise.resolve().then(async () => {
      const reply = await win.fetch(sampleURL);
      if (!reply.ok) throw new Error('Audio HTTP ' + reply.status);
      return reply.arrayBuffer();
    }).catch(() => {
      fileRequest = null;
      return null;
    });
    return fileRequest;
  }

  async function decodeSamples() {
    const bytes = await fetchSamples();
    try {
      if (bytes) buffer = await context.decodeAudioData(bytes);
    } finally {
      // decodeAudioData consumes the encoded buffer. Retry a failed download
      // or decode on the next gesture, with a new copy.
      fileRequest = null;
      decoding = null;
    }
  }

  async function unlock(forAudition = false) {
    if ((!forAudition && (!enabled || !level)) || doc.hidden) return;
    try {
      if (!context) {
        const Audio = win.AudioContext || win.webkitAudioContext;
        if (!Audio) return;
        context = new Audio({latencyHint:'interactive'});
        master = context.createGain();
        master.gain.value = audibleLevel;
        scoreTapGain = context.createGain();
        scoreTapGain.gain.value = .4;
        scoreTapGain.connect(master);
        const limiter = context.createWaveShaper?.();
        if (limiter) {
          const headroom = context.createGain();
          headroom.gain.value = .5;
          limiter.curve = mixCurve;
          master.connect(headroom);
          headroom.connect(limiter);
          limiter.connect(context.destination);
        } else {
          master.connect(context.destination);
        }
      }
      const resumed = context.state === 'running' ? undefined : context.resume();
      if (!buffer) decoding ??= decodeSamples();
      await Promise.all([resumed, decoding]);
    } catch { /* Playback can resume on a later gesture after a device interruption. */ }
  }

  function cancelPreview() {
    previewId++;
    if (audition) {
      audition.stop();
      active.delete(audition);
      audition = null;
    }
  }

  function stop() {
    cancelPreview();
    nextVoiceAt = 0;
    for (const source of active) source.stop();
    active.clear();
  }

  function canPlay(forAudition = false) {
    return (forAudition || (enabled && level > 0)) && !doc.hidden && buffer && context?.state === 'running';
  }

  function sound(clip, rel, contactMs, voice = 'original', forAudition = false) {
    const isVoice = Object.hasOwn(femaleClips, clip);
    const [start, length] = voice === 'female' && isVoice ? femaleClips[clip] : clips[clip];
    let when = context.currentTime;
    if (clip === 'discard' && Number.isFinite(contactMs)) {
      const outputLag = (context.baseLatency || 0) + (context.outputLatency || 0);
      when += Math.max(0, contactMs / 1000 - outputLag - discardAttack);
    }
    if (isVoice && !forAudition) {
      when = Math.max(when, nextVoiceAt);
      nextVoiceAt = when + length / sampleRate + voiceGap;
    }
    const source = context.createBufferSource();
    source.buffer = buffer;
    const output = clip === 'yaku' ? scoreTapGain : master;
    let pan;
    if ((rel === 1 || rel === 3) && context.createStereoPanner) {
      pan = context.createStereoPanner();
      pan.channelCount = 2;
      pan.channelCountMode = 'explicit';
      pan.pan.value = rel === 1 ? .25 : -.25;
      pan.connect(output);
    }
    source.connect(pan || output);
    source.onended = () => {
      active.delete(source);
      if (audition === source) audition = null;
      source.disconnect();
      pan?.disconnect();
    };
    source.start(when, start / sampleRate, length / sampleRate);
    active.add(source);
    if (forAudition) audition = source;
  }

  function play(event, rel = 0, contactMs = 0, voice = 'original') {
    // Live events are synchronous: never replay a past turn when audio unlocks.
    if (!canPlay()) return;
    const clip = event === 'ankan' || event === 'kakan' ? 'kan' : event;
    if (Object.hasOwn(clips, clip)) sound(clip, rel, contactMs, voice);
  }

  async function preview() {
    if (!enabled || !level) return;
    cancelPreview();
    const id = previewId;
    await unlock();
    if (id === previewId && canPlay()) sound('clock', 0);
  }

  async function previewVoice(voice = 'original') {
    cancelPreview();
    const id = previewId;
    await unlock(true);
    if (id === previewId && canPlay(true)) sound('riichi', 0, 0, voice, true);
  }

  function setEnabled(value) {
    enabled = Boolean(value);
    if (!enabled) return stop();
    return unlock();
  }

  function setVolume(value) {
    if (!Number.isFinite(value)) return;
    level = Math.max(0, Math.min(100, value)) / 100;
    if (level > 0) audibleLevel = level;
    if (master) master.gain.value = audibleLevel;
    if (!level) stop();
  }

  setVolume(volume);
  if (enabled && level) void fetchSamples();
  for (const gesture of ['pointerdown', 'click', 'keydown']) doc.addEventListener(gesture, () => unlock(), true);
  doc.addEventListener('visibilitychange', () => { if (doc.hidden) stop(); });
  return {play, preview, previewVoice, cancelPreview, stop, setEnabled, setVolume};
}
