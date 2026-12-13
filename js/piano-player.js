/**
 * [INPUT]: DOM declared on any page (#piano-player and its .piano-toggle, .piano-progress-fill, .piano-time); data-midi-dir on the root and its manifest.json, or a single data-midi URL; assets/vendor/spessasynth/spessasynth.bundle.js + processor; assets/soundfonts/GeneralUser-GS.sf3
 * [OUTPUT]: GA.PianoPlayer — a shuffled MIDI playlist rendered by SpessaSynth: play/pause, elapsed time, read-only progress, automatic hand-off; load(url) switches to a single file and announces it with a piano:track event; the SpessaSynth bundle is fetched on first playback, not at page load
 * [POS]: audio layer, independent of app.js and of the standard edition. Asset URLs are resolved from this script's own location, so the same file serves the atlas at / and the site under /standard/. SpessaSynth's WorkletSynthesizer and Sequencer own parsing, voice allocation and timing. Instrument program/bank/SysEx changes are stripped from the playback copy only, and every channel is forced to bank 0 / program 0 (Grand Piano).
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
(function () {
  'use strict';

  const GA = window.GA = window.GA || {};

  // Resolve assets from the script, not the page: /js/piano-player.js -> /.
  const SELF = document.currentScript;
  const BASE = SELF ? new URL('../', SELF.src).href : new URL('./', location.href).href;
  const WORKLET_URL = BASE + 'assets/vendor/spessasynth/spessasynth_processor.min.js';
  const SOUNDFONT_URL = BASE + 'assets/soundfonts/GeneralUser-GS.sf3';
  const BUNDLE_URL = BASE + 'assets/vendor/spessasynth/spessasynth.bundle.js';
  const CACHE_NAME = 'eridane-audio-v1';
  const VOICE_CAP = 350;
  const MASTER_GAIN = 5;

  let bundlePromise = null;

  // The atlas loads the bundle with a <script> tag; the standard edition does
  // not, so the first play fetches it. Either way _initSynth awaits this.
  function loadBundle() {
    if (window.SpessaSynth) return Promise.resolve(window.SpessaSynth);
    if (!bundlePromise) {
      bundlePromise = new Promise(function (resolve, reject) {
        const script = document.createElement('script');
        script.src = BUNDLE_URL;
        script.onload = function () {
          if (window.SpessaSynth) resolve(window.SpessaSynth);
          else reject(new Error('SpessaSynth bundle did not initialise'));
        };
        script.onerror = function () { reject(new Error('SpessaSynth bundle could not be loaded')); };
        document.head.appendChild(script);
      });
    }
    return bundlePromise;
  }

  function clock(seconds) {
    const whole = Math.max(0, Math.floor(seconds));
    return Math.floor(whole / 60) + ':' + String(whole % 60).padStart(2, '0');
  }

  function trackLabel(name) {
    let base = String(name || '').split('/').pop().replace(/\.midi?$/i, '');
    try { base = decodeURIComponent(base); } catch (error) { /* keep raw */ }
    return base.replace(/[_-]+/g, ' ').trim() || 'Untitled';
  }

  // The site's playback rule: every channel is Grand Piano. Apply it to a
  // throwaway copy so the parsed original stays available to the analyser.
  function preparePlaybackMidi(midi) {
    if (!midi) return midi;
    if (midi.embeddedSoundBank) midi.embeddedSoundBank = undefined;
    for (let t = 0; t < midi.tracks.length; t++) {
      const track = midi.tracks[t];
      track.events = track.events.filter(function (event) {
        const status = event.statusByte & 0xf0;
        if (status === 0xc0) return false;
        if (status === 0xb0 && (event.data[0] === 0 || event.data[0] === 32)) return false;
        if (event.statusByte === 0xf0) return false;
        return true;
      });
    }
    midi.flush(true);
    return midi;
  }

  // ------------------------------------------------------------------------
  // Player
  // ------------------------------------------------------------------------
  function PianoPlayer(root) {
    this.root = root;
    this.button = root.querySelector('.piano-toggle');
    this.fill = root.querySelector('.piano-progress-fill');
    this.timeEl = root.querySelector('.piano-time');
    if (!this.button || !this.fill || !this.timeEl) return;

    this.midiUrl = root.getAttribute('data-midi') || '';
    this.midiDir = (root.getAttribute('data-midi-dir') || '').replace(/\/+$/, '');

    this.ctx = null;
    this.master = null;
    this.synth = null;
    this.seq = null;

    this.playing = false;
    this.ready = false;
    this.busy = false;
    this.workletReady = false;
    this.raf = 0;
    this.suspendTask = null;
    this.lastRatio = -1;
    this.currentUrl = '';
    this.urlByName = {};

    this._bind();
    this._setPlaying(false);
    this._writeTime(0);
  }

  PianoPlayer.prototype._bind = function () {
    const self = this;
    this.button.addEventListener('click', function () {
      self.toggle().catch(function (error) {
        console.error('[piano]', error);
        self.busy = false;
        self.button.removeAttribute('aria-busy');
        self._writeTime(self._currentTime());
      });
    });
  };

  // ------------------------------------------------------------------------
  // Audio graph: synth -> master -> existing compressor -> destination
  // ------------------------------------------------------------------------
  PianoPlayer.prototype._ensureAudio = async function () {
    if (!this.ctx) {
      const Ctor = window.AudioContext || window.webkitAudioContext;
      if (!Ctor) throw new Error('Web Audio is not supported');
      try {
        this.ctx = new Ctor({ latencyHint: 'interactive' });
      } catch (error) {
        this.ctx = new Ctor();
      }

      const compressor = this.ctx.createDynamicsCompressor();
      compressor.threshold.value = -16;
      compressor.knee.value = 24;
      compressor.ratio.value = 4;
      compressor.attack.value = 0.004;
      compressor.release.value = 0.28;

      this.master = this.ctx.createGain();
      this.master.gain.value = MASTER_GAIN;

      this.master.connect(compressor);
      compressor.connect(this.ctx.destination);
    }

    // A pause is asynchronous; let a pending suspend land before resuming so a
    // fast double click cannot end with a running UI over a suspended clock.
    if (this.suspendTask) {
      await this.suspendTask;
      this.suspendTask = null;
    }
    if (this.ctx.state === 'suspended') await this.ctx.resume();
  };

  // The 8.4 MB SF3 is fetched once and kept in Cache Storage; every later
  // visit reads it from disk instead of the network.
  PianoPlayer.prototype._loadSoundFont = async function () {
    const url = SOUNDFONT_URL;
    if (window.caches) {
      try {
        const cache = await caches.open(CACHE_NAME);
        const hit = await cache.match(url);
        if (hit) return hit.arrayBuffer();
        const response = await fetch(url);
        if (!response.ok) throw new Error(url + ' · ' + response.status);
        await cache.put(url, response.clone());
        return response.arrayBuffer();
      } catch (error) {
        console.warn('[piano] soundfont cache unavailable:', error);
      }
    }
    const response = await fetch(url);
    if (!response.ok) throw new Error(url + ' · ' + response.status);
    return response.arrayBuffer();
  };

  PianoPlayer.prototype._initSynth = async function () {
    if (this.synth) return;
    if (!this.ctx || !this.ctx.audioWorklet) {
      throw new Error('AudioWorklet is not supported');
    }
    const lib = await loadBundle();
    if (!lib || !lib.WorkletSynthesizer || !lib.Sequencer) {
      throw new Error('SpessaSynth bundle is missing');
    }

    this._writeTime(0, true);
    if (!this.workletReady) {
      await this.ctx.audioWorklet.addModule(WORKLET_URL);
      this.workletReady = true;
    }

    const synth = new lib.WorkletSynthesizer(this.ctx);
    const soundfont = await this._loadSoundFont();
    await synth.soundBankManager.addSoundBank(soundfont, 'generaluser');
    await synth.isReady;
    synth.setSystemParameter('voiceCap', VOICE_CAP);
    synth.connect(this.master);
    this.synth = synth;

    const self = this;
    this._forceGrandPiano();
    synth.eventHandler.addEvent('channelAdded', 'eridane-grand', function () {
      self._forceGrandPiano();
    });

    const seq = new lib.Sequencer(synth);
    // 0 means "do not loop the current file"; the sequencer still walks the
    // shuffled playlist and wraps at the end.
    seq.loopCount = 0;
    seq.shuffleSongs = false;
    seq.eventHandler.addEvent('songChange', 'eridane-player', function (data) {
      const midi = data && data.midiData;
      const displayName = midi && (midi.name || midi.fileName);
      const named = (midi && midi._eridaneUrl) || (displayName && self.urlByName[displayName]) || '';
      if (named) self.currentUrl = named;
      // A manually loaded track has its own title from load(); only the
      // playlist needs the sequencer's file label.
      if (displayName && (self.midiDir || named)) self.root.title = 'Now playing · ' + displayName;
      self._forceGrandPiano();
      self.root.dispatchEvent(new CustomEvent('piano:track', {
        detail: { url: named || '', name: displayName || '' }
      }));
    });
    this.seq = seq;
  };

  // Hard requirement: no matter what the MIDI asks for, every channel plays
  // GeneralUser GS bank 0 / program 0 (Grand Piano). Program, bank and drum
  // flags are set once and then locked so the sequence cannot change them.
  PianoPlayer.prototype._forceGrandPiano = function () {
    const synth = this.synth;
    if (!synth || !synth.midiChannels) return;
    for (let i = 0; i < synth.midiChannels.length; i++) {
      const channel = synth.midiChannels[i];
      if (!channel) continue;
      synth.controllerChange(i, 0, 0);   // bank MSB
      synth.controllerChange(i, 32, 0);  // bank LSB
      synth.programChange(i, 0);         // Grand Piano
      channel.setDrums(false);
      channel.lockController(0, true);   // block any residual bank select
      channel.lockController(32, true);
    }
  };

  // ------------------------------------------------------------------------
  // MIDI playlist
  // ------------------------------------------------------------------------
  PianoPlayer.prototype._fetchMidi = async function (url, label) {
    const response = await fetch(url, { cache: 'force-cache' });
    if (!response.ok) throw new Error(url + ' · ' + response.status);
    const binary = await response.arrayBuffer();
    const name = trackLabel(label || url);
    const lib = window.SpessaSynth;

    if (!lib || !lib.BasicMIDI) {
      return { binary, fileName: name };
    }

    // Parse once and strip the instrument changes from the playback copy.
    try {
      const playback = lib.BasicMIDI.fromArrayBuffer(binary, name);
      preparePlaybackMidi(playback);
      playback._eridaneUrl = url;
      return playback;
    } catch (error) {
      console.warn('[piano] could not prepare ' + name + ':', error);
      return { binary, fileName: name, _eridaneUrl: url };
    }
  };

  PianoPlayer.prototype._fetchPlaylist = async function () {
    const dir = this.midiDir;
    const response = await fetch(dir + '/manifest.json', { cache: 'no-cache' });
    if (!response.ok) throw new Error(dir + '/manifest.json · ' + response.status);
    const data = await response.json();
    const files = (Array.isArray(data) ? data : (data && Array.isArray(data.files) ? data.files : []))
      .filter(function (name) { return typeof name === 'string' && /\.midi?$/i.test(name); });

    const self = this;
    const settled = await Promise.allSettled(files.map(function (name) {
      return self._fetchMidi(dir + '/' + name.replace(/^\.?\//, ''), name);
    }));
    return settled
      .filter(function (item) { return item.status === 'fulfilled'; })
      .map(function (item) { return item.value; });
  };

  PianoPlayer.prototype._initPlaylist = async function () {
    if (!this.seq || this.seq.songCount > 0) return;
    let list = [];

    if (this.midiDir) {
      try {
        list = await this._fetchPlaylist();
      } catch (error) {
        console.warn('[piano] no MIDI playlist:', error);
      }
    }
    if (!list.length && this.midiUrl) {
      try {
        list = [await this._fetchMidi(this.midiUrl)];
      } catch (error) {
        console.warn('[piano] could not load ' + this.midiUrl + ':', error);
      }
    }
    if (!list.length) throw new Error('No MIDI files available');

    this.seq.shuffleSongs = !!this.midiDir && list.length > 1;
    this.urlByName = {};
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (!item || !item._eridaneUrl) continue;
      if (item.name) this.urlByName[item.name] = item._eridaneUrl;
      if (item.fileName) this.urlByName[item.fileName] = item._eridaneUrl;
    }
    this.seq.loadNewSongList(list);
    this.seq.loopCount = 0;
    this._forceGrandPiano();
    this.root.title = 'Piano playlist · ' + (list[0].fileName || list[0].name || 'Piano');
  };

  // ------------------------------------------------------------------------
  // Transport
  // ------------------------------------------------------------------------
  PianoPlayer.prototype.play = async function () {
    if (!this.seq || this.seq.songCount === 0) return;
    await this._ensureAudio();
    if (this.seq.paused) this.seq.play();
    this.playing = true;
    this._setPlaying(true);
    this._startFrame();
  };

  PianoPlayer.prototype.pause = function () {
    if (this.seq) this.seq.pause();
    this.playing = false;
    this._setPlaying(false);
    this._stopFrame();
    // Suspending the context stops the transport clock while paused.
    if (this.ctx && this.ctx.state === 'running') {
      this.suspendTask = this.ctx.suspend().catch(function () { /* interrupted */ });
    }
    this._writeTime(this._currentTime());
  };

  PianoPlayer.prototype.toggle = async function () {
    if (this.busy) return;
    this.busy = true;
    this.button.setAttribute('aria-busy', 'true');
    try {
      await this._ensureAudio();
      if (!this.synth) await this._initSynth();
      if (this.seq.songCount === 0) await this._initPlaylist();
      this.ready = true;
      if (this.playing) this.pause();
      else await this.play();
    } finally {
      this.busy = false;
      this.button.removeAttribute('aria-busy');
    }
  };

  PianoPlayer.prototype.load = async function (url) {
    if (!url) return;
    // Serialise loads: a second click while the first is still fetching or
    // building the synth replaces the pending request instead of racing it.
    if (this.busy) { this.queuedUrl = url; return; }
    this.busy = true;
    this.queuedUrl = '';
    this.button.setAttribute('aria-busy', 'true');
    try {
      if (this.playing) this.pause();
      this.midiUrl = url;
      this.midiDir = '';
      await this._ensureAudio();
      if (!this.synth) await this._initSynth();
      const track = await this._fetchMidi(url);
      this.seq.shuffleSongs = false;
      this.seq.loadNewSongList([track]);
      this.seq.loopCount = 0;
      this._forceGrandPiano();
      this.ready = true;
      this.currentUrl = url;
      this.root.title = 'Now playing · ' + (track.fileName || track.name || trackLabel(url));
      this.root.dispatchEvent(new CustomEvent('piano:track', {
        detail: { url: url, name: track.fileName || '' }
      }));
      await this.play();
    } finally {
      this.busy = false;
      this.button.removeAttribute('aria-busy');
      const next = this.queuedUrl;
      this.queuedUrl = '';
      if (next) this.load(next);
    }
  };


  // ------------------------------------------------------------------------
  // Readout
  // ------------------------------------------------------------------------
  PianoPlayer.prototype._frame = function () {
    if (!this.playing || !this.seq) return;
    const duration = this.seq.duration || 0;
    const time = Math.min(this.seq.currentHighResolutionTime, duration);
    this._writeTime(time);
    this._setProgress(duration ? time / duration : 0);
  };

  PianoPlayer.prototype._startFrame = function () {
    const self = this;
    this._stopFrame();
    this._frame();
    this.raf = requestAnimationFrame(function loop() {
      self._frame();
      if (self.playing) self.raf = requestAnimationFrame(loop);
    });
  };

  PianoPlayer.prototype._stopFrame = function () {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  };

  PianoPlayer.prototype._currentTime = function () {
    if (!this.seq) return 0;
    const duration = this.seq.duration || 0;
    return Math.max(0, Math.min(duration, this.seq.currentHighResolutionTime));
  };

  PianoPlayer.prototype._writeTime = function (seconds, loading) {
    if (!this.timeEl) return;
    this.timeEl.textContent = loading ? '···' : clock(seconds);
  };

  PianoPlayer.prototype._setProgress = function (ratio) {
    ratio = Math.max(0, Math.min(1, ratio || 0));
    if (Math.abs(ratio - this.lastRatio) < 0.0005) return;
    this.lastRatio = ratio;
    this.fill.style.transform = 'scaleX(' + ratio.toFixed(4) + ')';
  };

  PianoPlayer.prototype._setPlaying = function (playing) {
    this.root.classList.toggle('is-playing', !!playing);
    this.button.setAttribute('aria-pressed', playing ? 'true' : 'false');
    this.button.setAttribute('aria-label', playing ? 'Pause the piano playlist' : 'Play the piano playlist');
  };

  GA.PianoPlayer = PianoPlayer;
  PianoPlayer.preparePlayback = preparePlaybackMidi;

  function boot() {
    const root = document.getElementById('piano-player');
    if (root) GA.piano = new PianoPlayer(root);
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
  }
})();
