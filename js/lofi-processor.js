/**
 * [INPUT]: an AudioContext only (no DOM, no MIDI engine); native Web Audio nodes
 * [OUTPUT]: GA.LofiProcessor — one global lo-fi insert: high/low pass, soft saturation, wow/flutter, vinyl noise and a Schroeder room, with a click-free dry/wet bypass
 * [POS]: effect layer after the piano voice mixer. Presets and setParams only automate AudioParams; the MIDI timeline is never touched.
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
(function () {
  'use strict';

  const GA = window.GA = window.GA || {};

  // All presets share one parameter shape. `lofi` is the fixed default the
  // player applies; Clean stays available to callers that want a reference.
  const PRESETS = {
    clean: {
      label: 'Clean Piano',
      params: { highpass: 35, lowpass: 8500, drive: 0, wow: 0, noise: 0, crackle: 0, reverb: 0, reverbDry: 1 }
    },
    lofi: {
      label: 'Lo-Fi',
      params: { highpass: 70, lowpass: 4800, drive: 0.28, wow: 0.45, noise: 0.07, crackle: 0.24, reverb: 0.34, reverbDry: 0.88 }
    },
    warm: {
      label: 'Warm Piano',
      params: { highpass: 45, lowpass: 5600, drive: 0.16, wow: 0.10, noise: 0.02, crackle: 0.01, reverb: 0.12, reverbDry: 0.98 }
    },
    vinyl: {
      label: 'Vintage Vinyl',
      params: { highpass: 120, lowpass: 4600, drive: 0.30, wow: 0.50, noise: 0.07, crackle: 0.22, reverb: 0.08, reverbDry: 1 }
    },
    dreamy: {
      label: 'Dreamy Lo-Fi',
      params: { highpass: 170, lowpass: 3100, drive: 0.14, wow: 0.75, noise: 0.04, crackle: 0.03, reverb: 0.45, reverbDry: 0.85 }
    }
  };

  const PRESET_ORDER = ['clean', 'lofi', 'warm', 'vinyl', 'dreamy'];

  // Four parallel combs and two series allpasses: a cheap Schroeder room.
  // Delay times are in seconds so the room does not change with sample rate.
  const COMB_TIMES = [0.0297, 0.0371, 0.0411, 0.0437];
  const ALLPASS_TIMES = [0.0050, 0.0037];
  const ALLPASS_GAIN = 0.5;
  const COMB_FEEDBACK = 0.84;
  const COMB_DAMPING = 4200;

  // Upper bounds on the audible effect, chosen to stay subtle.
  const WOW_DEPTH = 0.0009;     // 0.9 ms of wow at full depth
  const FLUTTER_DEPTH = 0.00012; // 0.12 ms of flutter at full depth
  const PINK_LEVEL = 0.06;
  const CRACKLE_LEVEL = 0.16;
  const REVERB_LEVEL = 0.85;

  const DEFAULTS = Object.freeze({
    highpass: 35,
    lowpass: 8500,
    drive: 0,
    wow: 0,
    noise: 0,
    crackle: 0,
    reverb: 0,
    reverbDry: 1
  });

  // Cost: about 40 native nodes, one 2048-point curve and two looping mono
  // noise buffers (5 s pink + 8 s crackle, roughly 2.5 MB at 44.1 kHz), all
  // allocated once. No JS runs over an audio sample after construction. The
  // wet path carries a 4 ms wow delay; the bypass path is unity, so the
  // piano's note timing and scheduling latency are untouched.

  // Deterministic PRNG: the noise bed is identical on every load and no
  // external audio file is fetched.
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function LofiProcessor(context, options) {
    if (!context) throw new Error('LofiProcessor needs an AudioContext');
    options = options || {};

    this.ctx = context;
    this.enabled = false;
    this.preset = 'clean';
    this.params = Object.assign({}, DEFAULTS);
    this._oscillators = [];
    this._sources = [];

    this._build();
    this._buildNoise();
    this._connect();
    this.setPreset(options.preset || 'clean', true);
    this.setEnabled(!!options.enabled, true);
  }

  // ------------------------------------------------------------------------
  // Graph
  // ------------------------------------------------------------------------
  LofiProcessor.prototype._build = function () {
    const ctx = this.ctx;

    this.input = ctx.createGain();
    this.output = ctx.createGain();
    this.dry = ctx.createGain();
    this.wet = ctx.createGain();
    this.dry.gain.value = 1;
    this.wet.gain.value = 0;

    this.highpass = ctx.createBiquadFilter();
    this.highpass.type = 'highpass';
    this.highpass.frequency.value = DEFAULTS.highpass;
    this.highpass.Q.value = 0.6;

    this.lowpass = ctx.createBiquadFilter();
    this.lowpass.type = 'lowpass';
    this.lowpass.frequency.value = DEFAULTS.lowpass;
    this.lowpass.Q.value = 0.5;

    // Saturation: one precomputed curve, a pre/post gain pair and a parallel
    // dry path so drive can go to zero without rebuilding anything.
    this.satPre = ctx.createGain();
    this.satPost = ctx.createGain();
    this.satDry = ctx.createGain();
    this.satWet = ctx.createGain();
    this.satShaper = ctx.createWaveShaper();
    this.satShaper.curve = this._makeCurve();
    this.satShaper.oversample = '2x';
    this.satDry.gain.value = 1;
    this.satWet.gain.value = 0;

    // Wow and flutter are one DelayNode whose delayTime is modulated by two
    // slow oscillators. DelayNode interpolates fractional delays internally,
    // so no per-sample JS and no note playbackRate changes are involved.
    this.wowDelay = ctx.createDelay(0.05);
    this.wowDelay.delayTime.value = 0.004;
    this.wowDepth = ctx.createGain();
    this.wowDepth.gain.value = 0;
    this.flutterDepth = ctx.createGain();
    this.flutterDepth.gain.value = 0;
    this.wowLfo = ctx.createOscillator();
    this.wowLfo.frequency.value = 0.37;
    this.flutterLfo = ctx.createOscillator();
    this.flutterLfo.frequency.value = 5.3;

    this.mixBus = ctx.createGain();

    this.pinkFilter = ctx.createBiquadFilter();
    this.pinkFilter.type = 'lowpass';
    this.pinkFilter.frequency.value = 6800;
    this.pinkFilter.Q.value = 0.4;
    this.pinkGain = ctx.createGain();
    this.pinkGain.gain.value = 0;

    this.crackleFilter = ctx.createBiquadFilter();
    this.crackleFilter.type = 'highpass';
    this.crackleFilter.frequency.value = 1400;
    this.crackleFilter.Q.value = 0.4;
    this.crackleGain = ctx.createGain();
    this.crackleGain.gain.value = 0;

    this.reverbDry = ctx.createGain();
    this.reverbSend = ctx.createGain();
    this.reverbWet = ctx.createGain();
    this.reverbSum = ctx.createGain();
    this.reverbSum.gain.value = 0.22;
    this.reverbSend.gain.value = 1;
    this.reverbWet.gain.value = 0;

    this._buildReverb();
  };

  LofiProcessor.prototype._makeCurve = function () {
    // y = tanh(1.8x) / 1.8 keeps unity slope near zero and only rounds the
    // peaks; 2048 points is plenty for a WaveShaper.
    const size = 2048;
    const curve = new Float32Array(size);
    for (let i = 0; i < size; i++) {
      const x = (i * 2) / (size - 1) - 1;
      curve[i] = Math.tanh(1.8 * x) / 1.8;
    }
    return curve;
  };

  LofiProcessor.prototype._buildReverb = function () {
    const ctx = this.ctx;
    this.combs = [];

    // Parallel damped combs: delay -> damping -> feedback -> delay.
    for (let i = 0; i < COMB_TIMES.length; i++) {
      const delay = ctx.createDelay(0.1);
      delay.delayTime.value = COMB_TIMES[i];
      const damping = ctx.createBiquadFilter();
      damping.type = 'lowpass';
      damping.frequency.value = COMB_DAMPING;
      damping.Q.value = 0.4;
      const feedback = ctx.createGain();
      feedback.gain.value = COMB_FEEDBACK;

      delay.connect(damping);
      damping.connect(feedback);
      feedback.connect(delay);
      delay.connect(this.reverbSum);
      this.reverbSend.connect(delay);

      this.combs.push({ delay: delay, damping: damping, feedback: feedback });
    }

    // Two series Schroeder allpasses. Delays stay above a render quantum so
    // the cycle minimum never dominates the intended time.
    this.allpasses = [];
    let last = this.reverbSum;
    for (let i = 0; i < ALLPASS_TIMES.length; i++) {
      const sum = ctx.createGain();
      const delay = ctx.createDelay(0.05);
      delay.delayTime.value = ALLPASS_TIMES[i];
      const feedback = ctx.createGain();
      feedback.gain.value = ALLPASS_GAIN;
      const feedforward = ctx.createGain();
      feedforward.gain.value = -ALLPASS_GAIN;
      const out = ctx.createGain();

      last.connect(sum);
      sum.connect(delay);
      delay.connect(feedback);
      feedback.connect(sum);
      delay.connect(out);
      sum.connect(feedforward);
      feedforward.connect(out);

      this.allpasses.push({ sum: sum, delay: delay, feedback: feedback, feedforward: feedforward, out: out });
      last = out;
    }
    last.connect(this.reverbWet);
  };

  LofiProcessor.prototype._connect = function () {
    const ctx = this.ctx;

    // Bypass path and wet path meet at output.
    this.input.connect(this.dry);
    this.dry.connect(this.output);

    this.input.connect(this.highpass);
    this.highpass.connect(this.lowpass);

    // Saturation wet/dry split.
    this.lowpass.connect(this.satPre);
    this.satPre.connect(this.satShaper);
    this.satShaper.connect(this.satPost);
    this.satPost.connect(this.satWet);
    this.lowpass.connect(this.satDry);
    this.satWet.connect(this.wowDelay);
    this.satDry.connect(this.wowDelay);

    // Wow/flutter is global; the note voices never see it.
    this.wowLfo.connect(this.wowDepth);
    this.wowDepth.connect(this.wowDelay.delayTime);
    this.flutterLfo.connect(this.flutterDepth);
    this.flutterDepth.connect(this.wowDelay.delayTime);
    this.wowLfo.start(0);
    this.flutterLfo.start(0);
    this._oscillators.push(this.wowLfo, this.flutterLfo);

    this.wowDelay.connect(this.mixBus);
    this.pinkFilter.connect(this.pinkGain);
    this.pinkGain.connect(this.mixBus);
    this.crackleFilter.connect(this.crackleGain);
    this.crackleGain.connect(this.mixBus);

    // Reverb is a send off the mixed wet signal; its dry signal stays parallel.
    this.mixBus.connect(this.reverbDry);
    this.reverbDry.connect(this.wet);
    this.mixBus.connect(this.reverbSend);
    this.reverbWet.connect(this.wet);

    this.wet.connect(this.output);
  };

  // ------------------------------------------------------------------------
  // Noise: generated once at construction, then looped by native buffer
  // sources. Nothing runs in JS during playback.
  // ------------------------------------------------------------------------
  LofiProcessor.prototype._buildNoise = function () {
    const ctx = this.ctx;

    this.pinkSource = ctx.createBufferSource();
    this.pinkSource.buffer = this._makePinkBuffer(5);
    this.pinkSource.loop = true;
    this.pinkSource.connect(this.pinkFilter);

    this.crackleSource = ctx.createBufferSource();
    this.crackleSource.buffer = this._makeCrackleBuffer(8);
    this.crackleSource.loop = true;
    this.crackleSource.connect(this.crackleFilter);

    this.pinkSource.start(0);
    this.crackleSource.start(0);
    this._sources.push(this.pinkSource, this.crackleSource);
  };

  LofiProcessor.prototype._makePinkBuffer = function (seconds) {
    const sr = this.ctx.sampleRate;
    const length = Math.max(1, Math.floor(sr * seconds));
    const buffer = this.ctx.createBuffer(1, length, sr);
    const data = buffer.getChannelData(0);
    const rng = mulberry32(0x51ed270b);

    // Paul Kellet's economy pink filter.
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < length; i++) {
      const white = rng() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
      b6 = white * 0.115926;
    }

    let peak = 0;
    for (let i = 0; i < length; i++) peak = Math.max(peak, Math.abs(data[i]));
    const scale = peak > 0 ? 0.5 / peak : 0;
    const fade = Math.min(length >> 2, Math.floor(sr * 0.02));
    for (let i = 0; i < length; i++) {
      let gain = 1;
      if (i < fade) gain = i / fade;
      else if (i >= length - fade) gain = (length - 1 - i) / fade;
      data[i] *= scale * gain;
    }
    return buffer;
  };

  LofiProcessor.prototype._makeCrackleBuffer = function (seconds) {
    const sr = this.ctx.sampleRate;
    const length = Math.max(1, Math.floor(sr * seconds));
    const buffer = this.ctx.createBuffer(1, length, sr);
    const data = buffer.getChannelData(0);
    const rng = mulberry32(0x2c1b3c6d);
    const last = Math.floor(length - sr * 0.12);

    for (let i = 0; i < last; i++) {
      if (rng() > 0.00004) continue;
      const amplitude = 0.15 + rng() * 0.65;
      const sign = rng() < 0.5 ? -1 : 1;
      const tail = Math.max(2, Math.floor(sr * (0.001 + rng() * 0.004)));
      const decay = Math.max(1, tail * 0.22);
      for (let j = 0; j < tail && i + j < last; j++) {
        data[i + j] += sign * amplitude * Math.exp(-j / decay) * (rng() * 2 - 1);
      }
      i += tail;
    }

    // A handful of larger pops, still sparse and random.
    for (let i = 0; i < last; i++) {
      if (rng() > 0.0000015) continue;
      const amplitude = 0.35 + rng() * 0.45;
      const sign = rng() < 0.5 ? -1 : 1;
      const tail = Math.max(4, Math.floor(sr * (0.004 + rng() * 0.01)));
      for (let j = 0; j < tail && i + j < last; j++) {
        data[i + j] += sign * amplitude * Math.exp(-j / (tail * 0.3)) * (0.4 + rng() * 0.6);
      }
      i += tail;
    }

    for (let i = 0; i < length; i++) data[i] = clamp(data[i], -1, 1);

    // The loop restarts at sample 0, so fade the head in and keep the tail
    // silent; the two ends then meet at zero and never click.
    const fade = Math.min(length >> 2, Math.floor(sr * 0.005));
    for (let i = 0; i < fade; i++) data[i] *= i / fade;
    const moon = Math.floor(length - sr * 0.12);
    for (let i = moon; i < length; i++) data[i] = 0;

    return buffer;
  };

  // ------------------------------------------------------------------------
  // Parameter automation
  // ------------------------------------------------------------------------
  LofiProcessor.prototype._set = function (param, value, immediate) {
    const now = this.ctx.currentTime;
    if (immediate) {
      param.cancelScheduledValues(now);
      param.setValueAtTime(value, now);
      return;
    }
    if (typeof param.cancelAndHoldAtTime === 'function') {
      param.cancelAndHoldAtTime(now);
    } else {
      param.cancelScheduledValues(now);
      param.setValueAtTime(param.value, now);
    }
    param.setTargetAtTime(value, now, 0.035);
  };

  LofiProcessor.prototype._fade = function (param, value, seconds, immediate) {
    const now = this.ctx.currentTime;
    if (immediate) {
      param.cancelScheduledValues(now);
      param.setValueAtTime(value, now);
      return;
    }
    if (typeof param.cancelAndHoldAtTime === 'function') {
      param.cancelAndHoldAtTime(now);
    } else {
      param.cancelScheduledValues(now);
      param.setValueAtTime(param.value, now);
    }
    param.linearRampToValueAtTime(value, now + seconds);
  };

  LofiProcessor.prototype._apply = function (immediate) {
    const p = this.params;
    this._set(this.highpass.frequency, clamp(p.highpass, 10, 20000), immediate);
    this._set(this.lowpass.frequency, clamp(p.lowpass, 200, 20000), immediate);

    const drive = clamp(p.drive, 0, 1);
    this._set(this.satPre.gain, 1 + drive * 1.2, immediate);
    this._set(this.satPost.gain, 1 - drive * 0.08, immediate);
    this._set(this.satWet.gain, drive, immediate);
    this._set(this.satDry.gain, 1 - drive, immediate);

    const wow = clamp(p.wow, 0, 1);
    this._set(this.wowDepth.gain, wow * WOW_DEPTH, immediate);
    this._set(this.flutterDepth.gain, wow * FLUTTER_DEPTH, immediate);

    this._set(this.pinkGain.gain, clamp(p.noise, 0, 1) * PINK_LEVEL, immediate);
    this._set(this.crackleGain.gain, clamp(p.crackle, 0, 1) * CRACKLE_LEVEL, immediate);

    this._set(this.reverbWet.gain, clamp(p.reverb, 0, 1) * REVERB_LEVEL, immediate);
    this._set(this.reverbDry.gain, clamp(p.reverbDry, 0, 1), immediate);
  };

  LofiProcessor.prototype.setParams = function (partial, immediate) {
    if (partial) {
      const keys = Object.keys(DEFAULTS);
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        if (partial[key] != null) this.params[key] = Number(partial[key]);
      }
    }
    this.preset = 'custom';
    this._apply(!!immediate);
    return this.getParams();
  };

  LofiProcessor.prototype.getParams = function () {
    return Object.assign({}, this.params);
  };

  LofiProcessor.prototype.setPreset = function (name, immediate) {
    const preset = PRESETS[name];
    if (!preset) return this.getParams();
    this.preset = name;
    this.params = Object.assign({}, DEFAULTS, preset.params);
    this._apply(!!immediate);
    return this.getParams();
  };

  LofiProcessor.prototype.setEnabled = function (enabled, immediate) {
    this.enabled = !!enabled;
    this._fade(this.dry.gain, this.enabled ? 0 : 1, 0.08, !!immediate);
    this._fade(this.wet.gain, this.enabled ? 1 : 0, 0.08, !!immediate);
    return this.enabled;
  };

  LofiProcessor.prototype.dispose = function () {
    const sources = this._sources.concat(this._oscillators);
    for (let i = 0; i < sources.length; i++) {
      try { sources[i].stop(); } catch (error) { /* already stopped */ }
      try { sources[i].disconnect(); } catch (error) { /* already gone */ }
    }
    try { this.output.disconnect(); } catch (error) { /* already gone */ }
    try { this.input.disconnect(); } catch (error) { /* already gone */ }
  };

  LofiProcessor.PRESETS = PRESETS;
  LofiProcessor.PRESET_ORDER = PRESET_ORDER;
  LofiProcessor.DEFAULTS = DEFAULTS;

  GA.LofiProcessor = LofiProcessor;
})();
