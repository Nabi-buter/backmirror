// Fully procedural Web Audio sound design. No audio files are loaded.
import { clamp } from './util.js';

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.ready = false;
    this.driving = false;
    this.nextBeat = 0;
    this.musicTimer = 0;
    this.musicNote = 0;
    this.menuOn = false;
  }

  init() {
    if (this.ctx) { this.ctx.resume?.(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = this.ctx = new AC();
    this.master = ctx.createGain();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.knee.value = 8; comp.ratio.value = 6; comp.attack.value = 0.003; comp.release.value = 0.25;
    this.master.connect(comp).connect(ctx.destination);
    this.sfx = ctx.createGain(); this.sfx.connect(this.master);
    this.amb = ctx.createGain(); this.amb.connect(this.master);

    // white noise buffer
    const len = ctx.sampleRate * 2;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    // brown noise
    this.brown = ctx.createBuffer(1, len, ctx.sampleRate);
    const b = this.brown.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) { last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02; b[i] = last * 3.5; }

    // reverb
    this.reverb = ctx.createConvolver();
    const rl = ctx.sampleRate * 3.2;
    const ir = ctx.createBuffer(2, rl, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const ch = ir.getChannelData(c);
      for (let i = 0; i < rl; i++) ch[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / rl, 3.2);
    }
    this.reverb.buffer = ir;
    this.revGain = ctx.createGain(); this.revGain.gain.value = 0.55;
    this.reverb.connect(this.revGain).connect(this.sfx);

    this.distCurve = (() => {
      const n = 1024, c = new Float32Array(n);
      for (let i = 0; i < n; i++) { const x = (i / n) * 2 - 1; c[i] = Math.tanh(x * 3); }
      return c;
    })();
    this.ready = true;
    this._buildAmbience();
  }

  setVolumes(master, sfx, amb) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(master, t, 0.05);
    this.sfx.gain.setTargetAtTime(sfx, t, 0.05);
    this.amb.gain.setTargetAtTime(amb, t, 0.05);
  }

  suspend() { this.ctx?.suspend(); }
  resume() { this.ctx?.resume(); }

  // -------------------------------------------------------------- helpers
  _noiseSrc(buf = this.noise) {
    const s = this.ctx.createBufferSource();
    s.buffer = buf; s.loop = true;
    s.loopStart = Math.random(); s.loopEnd = s.loopStart + 0.9;
    return s;
  }
  _filter(type, freq, q = 1) { const f = this.ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q; return f; }
  _gain(v = 0) { const g = this.ctx.createGain(); g.gain.value = v; return g; }
  _osc(type, freq) { const o = this.ctx.createOscillator(); o.type = type; o.frequency.value = freq; return o; }
  _env(g, t, a, peak, dcy, end = 0.0001) {
    g.gain.cancelScheduledValues(t);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + a);
    g.gain.exponentialRampToValueAtTime(end, t + a + dcy);
  }

  // ------------------------------------------------------------- ambience
  _buildAmbience() {
    const ctx = this.ctx;
    // deep drone
    this.drone = this._gain(0);
    const lp = this._filter('lowpass', 180, 0.5);
    for (const f of [41.2, 41.7, 61.8, 82.0]) {
      const o = this._osc(f > 80 ? 'triangle' : 'sine', f);
      const g = this._gain(f > 80 ? 0.12 : 0.4);
      o.connect(g).connect(lp); o.start();
    }
    const dn = this._noiseSrc(this.brown); const dng = this._gain(0.25);
    dn.connect(dng).connect(lp); dn.start();
    lp.connect(this.drone).connect(this.amb);

    // forest wind (always, quiet)
    this.forest = this._gain(0);
    const fw = this._noiseSrc(); const fbp = this._filter('bandpass', 500, 0.4);
    const lfo = this._osc('sine', 0.07); const lfoG = this._gain(260);
    lfo.connect(lfoG).connect(fbp.frequency); lfo.start();
    fw.connect(fbp).connect(this.forest).connect(this.amb); fw.start();

    // dissonant tension cluster, rises with fear
    this.tension = this._gain(0);
    const tlp = this._filter('lowpass', 900, 0.8);
    for (const f of [110, 116.5, 155.6, 233.1, 246.9]) {
      const o = this._osc('sawtooth', f);
      const vib = this._osc('sine', 0.15 + Math.random() * 0.3); const vg = this._gain(f * 0.006);
      vib.connect(vg).connect(o.frequency); vib.start();
      const g = this._gain(0.06);
      o.connect(g).connect(tlp); o.start();
    }
    tlp.connect(this.tension).connect(this.amb);
    this.tensionLP = tlp;

    // rain on the roof
    this.rain = this._gain(0);
    const rn = this._noiseSrc(); const rhp = this._filter('highpass', 1800, 0.3); const rlp = this._filter('lowpass', 7000, 0.3);
    rn.connect(rhp).connect(rlp).connect(this.rain).connect(this.amb); rn.start();
  }

  menuAmbience(on) {
    if (!this.ready) return;
    this.menuOn = on;
    const t = this.ctx.currentTime;
    this.drone.gain.setTargetAtTime(on ? 0.5 : 0.35, t, 1.5);
    this.forest.gain.setTargetAtTime(on ? 0.12 : 0.05, t, 1.5);
    this.rain.gain.setTargetAtTime(on ? 0.06 : 0.1, t, 1.5);
    if (on) this.tension.gain.setTargetAtTime(0, t, 0.5);
  }

  // music box in the menu
  _musicTick(dt) {
    if (!this.menuOn) return;
    this.musicTimer -= dt;
    if (this.musicTimer > 0) return;
    const scale = [0, 3, 5, 7, 10, 12, 15];
    this.musicNote = clamp(this.musicNote + Math.floor(Math.random() * 5) - 2, 0, scale.length - 1);
    const midi = 69 + scale[this.musicNote] - (Math.random() < 0.15 ? 1 : 0); // occasional sour note
    const f = 440 * Math.pow(2, (midi - 69) / 12);
    const t = this.ctx.currentTime;
    const o = this._osc('sine', f), o2 = this._osc('triangle', f * 2.01);
    const g = this._gain(0), g2 = this._gain(0);
    o.connect(g); o2.connect(g2);
    g.connect(this.reverb); g2.connect(this.reverb);
    g.connect(this.amb);
    this._env(g, t, 0.005, 0.05, 1.6); this._env(g2, t, 0.003, 0.02, 0.6);
    o.start(t); o2.start(t); o.stop(t + 2); o2.stop(t + 1);
    this.musicTimer = Math.random() < 0.2 ? 1.6 : 0.55 + Math.random() * 0.3;
  }

  // --------------------------------------------------------------- driving
  startDrive() {
    if (!this.ready || this.driving) return;
    this.driving = true;
    const ctx = this.ctx, t = ctx.currentTime;
    const n = this.nodes = {};
    // engine
    n.engine = this._gain(0);
    n.engLP = this._filter('lowpass', 600, 2);
    n.ws = ctx.createWaveShaper(); n.ws.curve = this.distCurve;
    n.o1 = this._osc('sawtooth', 30); n.o2 = this._osc('square', 15); n.o3 = this._osc('sine', 60);
    const g1 = this._gain(0.35), g2 = this._gain(0.25), g3 = this._gain(0.4);
    n.o1.connect(g1).connect(n.ws); n.o2.connect(g2).connect(n.ws); n.o3.connect(g3).connect(n.ws);
    const roughStage = this._gain(0.8);
    n.ws.connect(n.engLP).connect(roughStage).connect(n.engine).connect(this.sfx);
    // roughness LFO on amplitude (modulates a fixed stage, never the master engine gain)
    n.rough = this._osc('sine', 13); n.roughG = this._gain(0.2);
    n.rough.connect(n.roughG).connect(roughStage.gain);
    // road noise
    n.road = this._gain(0);
    const rs = this._noiseSrc(this.brown); n.roadBP = this._filter('lowpass', 400, 0.7);
    rs.connect(n.roadBP).connect(n.road).connect(this.sfx);
    // wind
    n.wind = this._gain(0);
    const ws = this._noiseSrc(); const whp = this._filter('bandpass', 1200, 0.3);
    ws.connect(whp).connect(n.wind).connect(this.sfx);
    // gravel
    n.gravel = this._gain(0);
    const gs = this._noiseSrc(); const ghp = this._filter('highpass', 2500, 0.5);
    n.gravLfo = this._osc('square', 23); const glg = this._gain(0.5);
    const gravStage = this._gain(0.5);
    n.gravLfo.connect(glg).connect(gravStage.gain);
    gs.connect(ghp).connect(gravStage).connect(n.gravel).connect(this.sfx);
    n.rumble = this._gain(0);
    const rb = this._noiseSrc(this.brown); const rlp = this._filter('lowpass', 90, 1);
    rb.connect(rlp).connect(n.rumble).connect(this.sfx);
    // tyre squeal
    n.squeal = this._gain(0);
    n.sq = this._osc('sawtooth', 820); const sqbp = this._filter('bandpass', 1400, 6);
    const sqv = this._osc('sine', 9); const sqvg = this._gain(40); sqv.connect(sqvg).connect(n.sq.frequency); sqv.start();
    n.sq.connect(sqbp).connect(n.squeal).connect(this.sfx);
    // radio static
    n.stat = this._gain(0);
    const st = this._noiseSrc(); const stbp = this._filter('bandpass', 3000, 0.8);
    st.connect(stbp).connect(n.stat).connect(this.sfx);
    // monster breathing / growl
    n.growl = this._gain(0);
    const gn = this._noiseSrc(this.brown); const gbp = this._filter('bandpass', 260, 3);
    const gl = this._osc('sine', 0.6); const glg2 = this._gain(120); gl.connect(glg2).connect(gbp.frequency); gl.start();
    n.go = this._osc('sawtooth', 43); const gog = this._gain(0.25);
    const gws = ctx.createWaveShaper(); gws.curve = this.distCurve;
    const gpan = ctx.createStereoPanner(); n.growlPan = gpan;
    gn.connect(gbp).connect(n.growl);
    n.go.connect(gog).connect(gws).connect(this._filter('lowpass', 300)).connect(n.growl);
    n.growl.connect(gpan); gpan.connect(this.sfx); gpan.connect(this.reverb);
    // horn
    n.horn = this._gain(0);
    const h1 = this._osc('square', 392), h2 = this._osc('square', 494); const hlp = this._filter('lowpass', 1600, 1);
    h1.connect(hlp); h2.connect(hlp); hlp.connect(n.horn).connect(this.sfx);
    n.h1 = h1; n.h2 = h2;

    for (const k of ['o1', 'o2', 'o3', 'rough', 'gravLfo', 'sq', 'go', 'h1', 'h2']) n[k].start(t);
    for (const s of [rs, ws, gs, rb, st, gn]) s.start(t);
    n.sources = [rs, ws, gs, rb, st, gn, sqv, gl];
    this.nextBeat = t + 1;
  }

  stopDrive(fade = 0.3) {
    if (!this.driving) return;
    this.driving = false;
    const n = this.nodes, t = this.ctx.currentTime;
    for (const k of ['engine', 'road', 'wind', 'gravel', 'rumble', 'squeal', 'stat', 'growl', 'horn']) n[k].gain.setTargetAtTime(0, t, fade / 3);
    setTimeout(() => {
      for (const k of ['o1', 'o2', 'o3', 'rough', 'gravLfo', 'sq', 'go', 'h1', 'h2']) { try { n[k].stop(); } catch { /* */ } }
      for (const s of n.sources) { try { s.stop(); } catch { /* */ } }
    }, fade * 1000 + 200);
    this.tension.gain.setTargetAtTime(0, t, 0.3);
  }

  /**
   * s: { rpm, throttle, speed, offroad, slip, fear, closeness, pan, horn, engineOn, dt }
   */
  update(s) {
    if (!this.ready) return;
    this._musicTick(s.dt || 0.016);
    if (!this.driving) return;
    const n = this.nodes, t = this.ctx.currentTime, k = 0.06;
    const f0 = Math.max(s.rpm, 1) / 60 * 2;
    n.o1.frequency.setTargetAtTime(f0, t, k);
    n.o2.frequency.setTargetAtTime(f0 * 0.5, t, k);
    n.o3.frequency.setTargetAtTime(f0 * 2, t, k);
    n.rough.frequency.setTargetAtTime(f0 * 0.25, t, k);
    n.engLP.frequency.setTargetAtTime(280 + s.throttle * 1400 + s.rpm * 0.12, t, k);
    n.engine.gain.setTargetAtTime(s.rpm > 100 ? 0.16 + s.throttle * 0.1 : 0, t, 0.1);
    const v = Math.abs(s.speed);
    const air = s.air ? 0.15 : 1;
    n.road.gain.setTargetAtTime(clamp(v / 40, 0, 1) * 0.55 * air, t, k);
    n.roadBP.frequency.setTargetAtTime(150 + v * 12, t, k);
    // wind is the sound of speed: it swells hard toward the top end
    n.wind.gain.setTargetAtTime(Math.pow(clamp(v / 44, 0, 1), 2.2) * 0.26, t, k);
    n.gravel.gain.setTargetAtTime(s.offroad * clamp(v / 10, 0, 1) * 0.12, t, 0.03);
    n.rumble.gain.setTargetAtTime(s.offroad * clamp(v / 10, 0, 1) * 1.2, t, 0.03);
    n.squeal.gain.setTargetAtTime(s.slip * 0.09, t, 0.03);
    n.stat.gain.setTargetAtTime(Math.pow(s.fear, 2) * 0.08 * (Math.random() < 0.15 ? 0.2 : 1), t, 0.02);
    n.growl.gain.setTargetAtTime(Math.pow(s.closeness, 2.5) * 0.9, t, 0.08);
    n.growlPan.pan.setTargetAtTime(clamp(s.pan, -0.8, 0.8), t, 0.1);
    n.horn.gain.setTargetAtTime(s.horn ? 0.12 : 0, t, 0.01);
    this.tension.gain.setTargetAtTime(Math.pow(s.fear, 1.5) * 0.5, t, 0.3);
    this.tensionLP.frequency.setTargetAtTime(300 + s.fear * 1600, t, 0.3);
    this.drone.gain.setTargetAtTime(0.3 + s.fear * 0.3, t, 0.5);

    // heartbeat
    if (s.fear > 0.12) {
      const bpm = 62 + s.fear * 95;
      if (t > this.nextBeat - 0.05) {
        const at = Math.max(t, this.nextBeat);
        const vol = clamp((s.fear - 0.1) * 1.3, 0, 1) * 0.9;
        this._thump(at, vol);
        this._thump(at + 0.22 * (70 / bpm), vol * 0.7);
        this.nextBeat = at + 60 / bpm;
      }
    } else this.nextBeat = t + 0.5;
  }

  _thump(t, vol) {
    const o = this._osc('sine', 62);
    const g = this._gain(0);
    o.frequency.setValueAtTime(70, t);
    o.frequency.exponentialRampToValueAtTime(38, t + 0.15);
    o.connect(g).connect(this.sfx);
    this._env(g, t, 0.01, Math.max(vol, 0.0002), 0.2);
    o.start(t); o.stop(t + 0.3);
  }

  // ---------------------------------------------------------------- one-shots
  crash(intensity = 1) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const ns = this._noiseSrc(); const lp = this._filter('lowpass', 1800); const g = this._gain(0);
    ns.connect(lp).connect(g).connect(this.sfx);
    this._env(g, t, 0.005, 0.9 * intensity, 0.5);
    ns.start(t); ns.stop(t + 0.7);
    const o = this._osc('sine', 80); const og = this._gain(0);
    o.frequency.exponentialRampToValueAtTime(30, t + 0.3);
    o.connect(og).connect(this.sfx);
    this._env(og, t, 0.005, 1.0 * intensity, 0.4);
    o.start(t); o.stop(t + 0.5);
    for (const f of [523, 787, 1210, 1730]) {
      const m = this._osc('sine', f * (0.95 + Math.random() * 0.1)); const mg = this._gain(0);
      m.connect(mg).connect(this.sfx); mg.connect(this.reverb);
      this._env(mg, t, 0.002, 0.05 * intensity, 0.9);
      m.start(t); m.stop(t + 1);
    }
  }

  // start-light beeps: three low, one high
  beep(go = false) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const o = this._osc('square', go ? 880 : 440); const lp = this._filter('lowpass', 2200); const g = this._gain(0);
    o.connect(lp).connect(g).connect(this.sfx); g.connect(this.reverb);
    this._env(g, t, 0.004, go ? 0.13 : 0.1, go ? 0.7 : 0.25);
    o.start(t); o.stop(t + (go ? 0.8 : 0.3));
  }

  // wood creak + rush of air as the wheels leave the ramp
  jump(k = 1) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const n = this._noiseSrc(); const bp = this._filter('bandpass', 700, 1.2); const g = this._gain(0);
    n.connect(bp).connect(g).connect(this.sfx);
    bp.frequency.setValueAtTime(500, t); bp.frequency.exponentialRampToValueAtTime(1800, t + 0.5);
    this._env(g, t, 0.05, 0.25 * k, 0.6);
    n.start(t); n.stop(t + 0.8);
    if (k > 0.5) {
      const o = this._osc('sawtooth', 120); const og = this._gain(0); const lp = this._filter('lowpass', 500, 4);
      o.frequency.exponentialRampToValueAtTime(70, t + 0.12);
      o.connect(lp).connect(og).connect(this.sfx);
      this._env(og, t, 0.003, 0.12, 0.12);
      o.start(t); o.stop(t + 0.2);
    }
  }

  land(k = 1) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const o = this._osc('sine', 70); const og = this._gain(0);
    o.frequency.exponentialRampToValueAtTime(32, t + 0.25);
    o.connect(og).connect(this.sfx);
    this._env(og, t, 0.004, 0.9 * k, 0.3);
    o.start(t); o.stop(t + 0.4);
    const n = this._noiseSrc(this.brown); const lp = this._filter('lowpass', 700); const g = this._gain(0);
    n.connect(lp).connect(g).connect(this.sfx);
    this._env(g, t, 0.004, 0.6 * k, 0.25);
    n.start(t); n.stop(t + 0.4);
  }

  shift() {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const n = this._noiseSrc(); const bp = this._filter('bandpass', 900, 2); const g = this._gain(0);
    n.connect(bp).connect(g).connect(this.sfx);
    this._env(g, t, 0.003, 0.04, 0.06);
    n.start(t); n.stop(t + 0.1);
  }

  step(vol, pan = 0) {
    if (!this.ready || vol < 0.02) return;
    const t = this.ctx.currentTime;
    const p = this.ctx.createStereoPanner(); p.pan.value = clamp(pan, -0.9, 0.9);
    p.connect(this.sfx);
    const n = this._noiseSrc(this.brown); const lp = this._filter('lowpass', 160 + Math.random() * 80, 2); const g = this._gain(0);
    n.connect(lp).connect(g).connect(p);
    this._env(g, t, 0.004, vol * 1.4, 0.18);
    n.start(t); n.stop(t + 0.25);
    // wet click
    const c = this._noiseSrc(); const hp = this._filter('bandpass', 1800 + Math.random() * 1500, 4); const cg = this._gain(0);
    c.connect(hp).connect(cg).connect(p);
    this._env(cg, t + 0.01, 0.002, vol * 0.25, 0.05);
    c.start(t); c.stop(t + 0.1);
  }

  sting(vol = 1) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    // sub boom
    const o = this._osc('sine', 55); const og = this._gain(0);
    o.frequency.exponentialRampToValueAtTime(28, t + 1.2);
    o.connect(og).connect(this.sfx);
    this._env(og, t, 0.01, 0.9 * vol, 1.4);
    o.start(t); o.stop(t + 1.6);
    // screeching strings cluster
    for (const f of [622, 659, 698, 932, 988]) {
      const s = this._osc('sawtooth', f); const g = this._gain(0); const bp = this._filter('bandpass', f * 1.5, 1.5);
      const v = this._osc('sine', 6 + Math.random() * 3); const vg = this._gain(f * 0.02); v.connect(vg).connect(s.frequency);
      s.connect(bp).connect(g); g.connect(this.sfx); g.connect(this.reverb);
      this._env(g, t, 0.02, 0.05 * vol, 1.6);
      s.start(t); v.start(t); s.stop(t + 1.8); v.stop(t + 1.8);
    }
  }

  surge() {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const s = this._osc('sawtooth', 180); const s2 = this._osc('sawtooth', 187);
    s.frequency.exponentialRampToValueAtTime(900, t + 0.9); s2.frequency.exponentialRampToValueAtTime(960, t + 0.9);
    const bp = this._filter('bandpass', 700, 2); const g = this._gain(0);
    const ws = this.ctx.createWaveShaper(); ws.curve = this.distCurve;
    s.connect(ws); s2.connect(ws); ws.connect(bp).connect(g);
    g.connect(this.sfx); g.connect(this.reverb);
    this._env(g, t, 0.15, 0.22, 1.1);
    s.start(t); s2.start(t); s.stop(t + 1.4); s2.stop(t + 1.4);
  }

  whisper(pan = 0) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const p = this.ctx.createStereoPanner(); p.pan.value = pan;
    p.connect(this.sfx); p.connect(this.reverb);
    for (let i = 0; i < 3; i++) {
      const n = this._noiseSrc(); const bp = this._filter('bandpass', 1200, 8); const g = this._gain(0);
      const st = t + i * 0.35 + Math.random() * 0.1;
      bp.frequency.setValueAtTime(800 + Math.random() * 1500, st);
      bp.frequency.linearRampToValueAtTime(600 + Math.random() * 2500, st + 0.3);
      n.connect(bp).connect(g).connect(p);
      this._env(g, st, 0.05, 0.35, 0.3);
      n.start(st); n.stop(st + 0.5);
    }
  }

  thunder(delay = 0) {
    if (!this.ready) return;
    const t = this.ctx.currentTime + delay;
    const n = this._noiseSrc(this.brown); const lp = this._filter('lowpass', 300, 0.5); const g = this._gain(0);
    lp.frequency.setValueAtTime(900, t); lp.frequency.exponentialRampToValueAtTime(80, t + 3);
    n.connect(lp).connect(g).connect(this.amb);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(1.2, t + 0.05);
    g.gain.exponentialRampToValueAtTime(0.4, t + 0.6);
    g.gain.exponentialRampToValueAtTime(0.7, t + 1.0);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 4.5);
    n.start(t); n.stop(t + 4.6);
  }

  jumpscare() {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const out = this._gain(1);
    const ws = this.ctx.createWaveShaper(); ws.curve = this.distCurve;
    ws.connect(out); out.connect(this.sfx); out.connect(this.reverb);
    for (let i = 0; i < 7; i++) {
      const f = 220 + Math.random() * 700;
      const o = this._osc(i % 2 ? 'sawtooth' : 'square', f);
      o.frequency.setValueAtTime(f * 0.6, t);
      o.frequency.exponentialRampToValueAtTime(f * 1.6, t + 0.25);
      o.frequency.exponentialRampToValueAtTime(f * 0.8, t + 1.6);
      const v = this._osc('sine', 18 + Math.random() * 20); const vg = this._gain(f * 0.08); v.connect(vg).connect(o.frequency);
      const g = this._gain(0);
      o.connect(g).connect(ws);
      this._env(g, t, 0.02, 0.18, 1.8);
      o.start(t); v.start(t); o.stop(t + 2); v.stop(t + 2);
    }
    const n = this._noiseSrc(); const bp = this._filter('bandpass', 2500, 0.7); const ng = this._gain(0);
    n.connect(bp).connect(ng).connect(out);
    this._env(ng, t, 0.01, 0.8, 1.4);
    n.start(t); n.stop(t + 1.6);
    const boom = this._osc('sine', 60); const bg = this._gain(0);
    boom.frequency.exponentialRampToValueAtTime(25, t + 1);
    boom.connect(bg).connect(this.sfx);
    this._env(bg, t, 0.005, 1.2, 1.2);
    boom.start(t); boom.stop(t + 1.3);
  }

  // wet crunch for the game-over cut
  devour() {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    for (let i = 0; i < 5; i++) {
      const st = t + i * 0.18 + Math.random() * 0.05;
      const n = this._noiseSrc(); const bp = this._filter('bandpass', 400 + Math.random() * 900, 1.5); const g = this._gain(0);
      n.connect(bp).connect(g).connect(this.sfx); g.connect(this.reverb);
      this._env(g, st, 0.005, 0.5 - i * 0.07, 0.15);
      n.start(st); n.stop(st + 0.25);
    }
  }

  engineStart() {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const o = this._osc('sawtooth', 18); const g = this._gain(0); const lp = this._filter('lowpass', 400);
    o.frequency.setValueAtTime(14, t); o.frequency.linearRampToValueAtTime(30, t + 0.9);
    const am = this._osc('square', 9); const amg = this._gain(0.5); am.connect(amg).connect(g.gain);
    o.connect(lp).connect(g).connect(this.sfx);
    this._env(g, t, 0.05, 0.35, 0.9);
    o.start(t); am.start(t); o.stop(t + 1); am.stop(t + 1);
  }

  sputter() {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    for (let i = 0; i < 4; i++) {
      const o = this._osc('sawtooth', 35); const g = this._gain(0); const lp = this._filter('lowpass', 300);
      o.connect(lp).connect(g).connect(this.sfx);
      this._env(g, t + i * 0.22, 0.01, 0.3 / (i + 1), 0.12);
      o.start(t + i * 0.22); o.stop(t + i * 0.22 + 0.2);
    }
  }

  ui(kind = 'click') {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const o = this._osc('sine', kind === 'hover' ? 220 : 140); const g = this._gain(0);
    o.connect(g).connect(this.sfx); g.connect(this.reverb);
    this._env(g, t, 0.005, kind === 'hover' ? 0.03 : 0.08, kind === 'hover' ? 0.15 : 0.4);
    o.start(t); o.stop(t + 0.5);
  }
}
