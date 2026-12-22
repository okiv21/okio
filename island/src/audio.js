// Procedural sound with the Web Audio API: no audio files.
// Contract: CONTRACTS.md -> "src/audio.js". Every method is a safe no-op before start().

const MASTER = 0.15;

export function createAudio() {
  let ctx = null;
  let master = null;
  let engine = null;
  let noiseBuf = null;
  let muted = false;
  let lastBump = 0;

  function start() {
    if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try { ctx = new AC(); } catch (e) { ctx = null; return; }
    if (ctx.state === 'suspended') ctx.resume();

    master = ctx.createGain();
    master.gain.value = muted ? 0 : MASTER;
    // Gentle compressor so overlapping bumps and chimes never clip.
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18; comp.ratio.value = 4;
    master.connect(comp).connect(ctx.destination);

    // Engine: detuned saw + square an octave below, through a lowpass, with a slow wobble.
    const saw = ctx.createOscillator(); saw.type = 'sawtooth'; saw.frequency.value = 55;
    const sq = ctx.createOscillator(); sq.type = 'square'; sq.frequency.value = 27.5;
    const sawG = ctx.createGain(); sawG.gain.value = 0.5;
    const sqG = ctx.createGain(); sqG.gain.value = 0.35;
    const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = 320; filter.Q.value = 2;
    const gain = ctx.createGain(); gain.gain.value = 0;
    const lfo = ctx.createOscillator(); lfo.frequency.value = 9;
    const lfoG = ctx.createGain(); lfoG.gain.value = 2.5;
    lfo.connect(lfoG); lfoG.connect(saw.frequency); lfoG.connect(sq.frequency);
    saw.connect(sawG).connect(filter);
    sq.connect(sqG).connect(filter);
    filter.connect(gain).connect(master);
    saw.start(); sq.start(); lfo.start();
    engine = { saw, sq, filter, gain, lfo };
    gain.gain.setTargetAtTime(0.25, ctx.currentTime, 0.4); // fade in at idle

    // One second of white noise, reused for every bump.
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

    document.addEventListener('visibilitychange', () => {
      if (!ctx) return;
      if (document.hidden) ctx.suspend(); else ctx.resume();
    });
  }

  function update(speed = 0, throttle = 0) {
    if (!engine) return;
    const s = Math.min(Math.abs(speed), 40);
    const th = Math.min(Math.abs(throttle), 1);
    const t = ctx.currentTime;
    // Fake gear shifts: pitch rises within a "gear" then drops back a bit.
    const gear = Math.min(3, Math.floor(s / 10));
    const inGear = (s - gear * 10) / 10;
    const base = 48 + gear * 14 + inGear * 34 + th * 8;
    engine.saw.frequency.setTargetAtTime(base, t, 0.08);
    engine.sq.frequency.setTargetAtTime(base / 2, t, 0.08);
    engine.lfo.frequency.setTargetAtTime(7 + s * 0.4, t, 0.1);
    engine.filter.frequency.setTargetAtTime(260 + s * 28 + th * 500, t, 0.08);
    engine.gain.gain.setTargetAtTime(0.22 + th * 0.28 + s * 0.006, t, 0.12);
  }

  function bump(intensity = 0.5) {
    if (!ctx) return;
    const t = ctx.currentTime;
    if (t - lastBump < 0.08) return;
    lastBump = t;
    const k = Math.max(0, Math.min(1, intensity));
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 300 + k * 1500;
    f.Q.value = 1;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.25 + k * 0.9, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.12 + k * 0.2);
    src.connect(f).connect(g).connect(master);
    src.start(t, Math.random() * 0.5);
    src.stop(t + 0.4);
    // A low thud underneath for heavier hits.
    const thud = ctx.createOscillator();
    thud.type = 'sine';
    thud.frequency.setValueAtTime(110, t);
    thud.frequency.exponentialRampToValueAtTime(40, t + 0.15);
    const tg = ctx.createGain();
    tg.gain.setValueAtTime(0.0001, t);
    tg.gain.exponentialRampToValueAtTime(0.1 + k * 0.6, t + 0.005);
    tg.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
    thud.connect(tg).connect(master);
    thud.start(t);
    thud.stop(t + 0.25);
  }

  function bell(freq, at, peak) {
    for (const [mult, amp] of [[1, 1], [2.76, 0.25], [5.4, 0.08]]) {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.value = freq * mult;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, at);
      g.gain.exponentialRampToValueAtTime(peak * amp, at + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, at + 1.2 / mult + 0.3);
      o.connect(g).connect(master);
      o.start(at);
      o.stop(at + 1.6);
    }
  }

  function chime() {
    if (!ctx) return;
    const t = ctx.currentTime + 0.01;
    bell(783.99, t, 0.45);        // G5
    bell(1174.66, t + 0.14, 0.35); // D6
  }

  /** One syllable of Byte's voice. */
  function blip() {
    if (!ctx || muted) return;
    const t = ctx.currentTime, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'triangle';
    const f = 520 + Math.random() * 260;
    o.frequency.setValueAtTime(f, t);
    o.frequency.exponentialRampToValueAtTime(f * 1.25, t + 0.05);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.22, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
    o.connect(g).connect(master);
    o.start(t); o.stop(t + 0.08);
  }

  function setMuted(m) {
    muted = !!m;
    if (!master) return;
    master.gain.setTargetAtTime(muted ? 0 : MASTER, ctx.currentTime, 0.05);
  }

  return { start, update, bump, chime, blip, setMuted };
}
