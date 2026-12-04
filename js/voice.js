// The Countess's voice on the phone: fetches lines from the voice Worker and
// plays them one at a time. Ready-made lines are prefetched so reactions to
// driving events play instantly; live lines (written by Claude) are used for
// the greeting, style changes, idle jabs and the verdict, with a ready-made
// line as fallback when the network or the Worker fails.

const LIVE_TIMEOUT_MS = 9000;
const BANK_TIMEOUT_MS = 6000;
// If a clip neither ends nor fails (the phone paused it for a call, another
// app's sound or a new Bluetooth speaker), she is given up on once it has
// stood still past its length plus a margin. Otherwise she would count as
// talking for the rest of the drive.
const CLIP_MARGIN_MS = 3000;
const CLIP_MAX_MS = 90000;
const errText = e => (e?.name === 'AbortError' ? 'timeout' : e?.message || String(e));
// A short silent MP3, played on the Start tap so iPhone allows audio later.
const SILENCE = 'data:audio/mpeg;base64,SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjYwLjE2LjEwMAAAAAAAAAAAAAAA//NwwAAAAAAAAAAAAEluZm8AAAAPAAAABgAAAykAWlpaWlpaWlpaWlpaWlpaWnt7e3t7e3t7e3t7e3t7e3t7nJycnJycnJycnJycnJycnL29vb29vb29vb29vb29vb293t7e3t7e3t7e3t7e3t7e3t7/////////////////////AAAAAExhdmM2MC4zMQAAAAAAAAAAAAAAACQCowAAAAAAAAMpso+sIAAAAAAAAAAAAAAAAAD/80DEAAAAA0gAAAAATEFNRTMuMTAwVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/zQsRbAAADSAAAAABVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/zQMSkAAADSAAAAABVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//NCxKMAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//NAxKQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/80LEowAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVU=';

export class Voice {
  /**
   * url = the Worker's address; onLine({text, source, kind}) is told what is said.
   * onLog({what, kind, ...}) gets every decision for the drive's journal:
   * requests that failed, lines that were skipped and how each clip ended.
   */
  constructor({ url, app = 'the-driver', onLine = () => {}, onLog = () => {} } = {}) {
    this.url = (url || '').replace(/\/$/, '');
    this.app = app;
    this.onLine = onLine;
    this.onLog = onLog;
    this.enabled = !!this.url;
    this.audio = null;
    this.ready = {};           // kind → {blobUrl, text, id}
    this.fetching = {};        // kind → promise
    this.usedIds = [];
    this.recent = [];          // recent texts, so Claude does not repeat itself
    this.queue = [];
    this.playing = false;
    this.current = null;       // {clip, finish} while a clip is playing
    this.gen = 0;              // bumps on stop() to cancel pending work
    this.tripsBefore = 0;      // unlocks ready-made lines from later backstory chapters
    this.tripSeed = undefined; // picks her mood for the trip (the Worker owns the moods)
  }

  log(what, data = {}) {
    try { this.onLog({ what, ...data }); } catch { /* the journal must never stop her */ }
  }

  /** Must be called directly from the Start tap (iPhone audio rules). */
  unlock() {
    if (!this.enabled) return;
    if (!this.audio) {
      this.audio = new Audio();
      this.audio.preload = 'auto';
      this.audio.setAttribute('playsinline', '');
    }
    if (this.current) this.interrupt();
    this.audio.src = SILENCE;
    // AbortError only means her first line started before the silence had played
    this.audio.play().catch(e => { if (e?.name !== 'AbortError') this.log('unlock failed', { error: e?.name || String(e) }); });
    try {
      this.ctx = this.ctx || new (window.AudioContext || window.webkitAudioContext)();
      this.ctx.resume();
    } catch { /* no Web Audio: the call simply starts without a ring */ }
  }

  /** An old British telephone: brr-brr, pause, brr-brr. Resolves when done. */
  ring() {
    const ctx = this.ctx;
    if (!ctx) return Promise.resolve();
    const t0 = ctx.currentTime + 0.05;
    const bursts = [0, 0.6, 2.6, 3.2];   // each 0.4 s
    const end = 3.6;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, t0);
    gain.connect(ctx.destination);
    for (const f of [400, 450]) {
      const o = ctx.createOscillator();
      o.frequency.value = f;
      o.connect(gain);
      o.start(t0);
      o.stop(t0 + end);
    }
    for (const b of bursts) {
      gain.gain.setValueAtTime(0.18, t0 + b);
      gain.gain.setValueAtTime(0, t0 + b + 0.4);
    }
    return new Promise(r => setTimeout(r, (end + 0.6) * 1000));
  }

  /** Fetch a ready-made line for later, so it plays without delay. */
  prefetch(kind) {
    if (!this.enabled || this.ready[kind] || this.fetching[kind]) return this.fetching[kind];
    const gen = this.gen;
    this.fetching[kind] = this.request('/bank', { app: this.app, kind, exclude: this.usedIds.slice(-30), tripsBefore: this.tripsBefore }, BANK_TIMEOUT_MS)
      .then(clip => { if (gen === this.gen) this.ready[kind] = { ...clip, kind }; else URL.revokeObjectURL(clip.blobUrl); })
      .catch(e => this.log('prefetch failed', { kind, error: errText(e) }))
      .finally(() => { delete this.fetching[kind]; });
    return this.fetching[kind];
  }

  /** React to a driving event at once with a ready-made line. */
  async react(kind) {
    if (!this.enabled) return;
    // She does not talk over herself
    if (this.playing || this.queue.length) { this.log('skipped', { kind, why: 'talking' }); return; }
    let clip = this.take(kind);
    if (!clip) { await this.prefetch(kind); clip = this.take(kind); }
    if (clip) this.enqueue(clip); else this.log('skipped', { kind, why: 'no clip' });
    this.prefetch(kind);
  }

  /**
   * A live line written for this moment. payload = {kind, event?, trip?, ...}.
   * Falls back to a ready-made line of the same kind.
   */
  async live(kind, payload = {}, { priority = false, before = null } = {}) {
    if (!this.enabled) return;
    if (!priority && (this.playing || this.queue.length)) { this.log('skipped', { kind, why: 'talking' }); return; }
    const gen = this.gen;
    const t0 = Date.now();
    const pre = before ? before() : null;   // e.g. the phone ringing while the line is written
    let clip = null;
    try {
      clip = await this.request('/live', {
        app: this.app, kind, ...payload,
        localTime: new Date().toTimeString().slice(0, 5),
        tripSeed: this.tripSeed,
        recentLines: this.recent.slice(-4),
      }, LIVE_TIMEOUT_MS);
      clip.kind = kind;
      this.log('live', { kind, ms: Math.round(Date.now() - t0) });
    } catch (e) {
      this.log('live failed', { kind, error: errText(e), ms: Math.round(Date.now() - t0) });
      clip = this.take(kind);
      if (!clip) { await this.prefetch(kind); clip = this.take(kind); }
    }
    await pre;
    if (!clip) { this.log('skipped', { kind, why: 'no clip' }); return; }
    if (gen !== this.gen) { URL.revokeObjectURL(clip.blobUrl); this.log('skipped', { kind, why: 'drive ended' }); return; }
    if (priority) this.interrupt();
    this.enqueue(clip);
  }

  /** Plays a ready-made line and resolves when it has been said (or failed). */
  async sayAndWait(kind, maxMs = 12000) {
    if (!this.enabled) return false;
    let clip = this.take(kind);
    if (!clip) { await this.prefetch(kind); clip = this.take(kind); }
    if (!clip) { this.log('skipped', { kind, why: 'no clip' }); return false; }
    this.interrupt();
    return new Promise(resolve => {
      const t = setTimeout(() => resolve(true), maxMs);
      clip.done = () => { clearTimeout(t); resolve(true); };
      this.enqueue(clip);
    });
  }

  take(kind) {
    const c = this.ready[kind];
    delete this.ready[kind];
    return c || null;
  }

  async request(path, body, timeoutMs) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetch(this.url + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: ctl.signal,
      });
      if (!res.ok) throw new Error(`voice ${res.status}`);
      const text = decodeURIComponent(res.headers.get('X-Line') || '');
      const id = res.headers.get('X-Line-Id');
      const source = res.headers.get('X-Source') || 'bank';
      const blob = await res.blob();
      if (id) this.usedIds.push(id);
      return { blobUrl: URL.createObjectURL(blob), text, id, source };
    } finally { clearTimeout(timer); }
  }

  enqueue(clip) {
    this.queue.push(clip);
    if (!this.playing) this.next();
  }

  next() {
    const clip = this.queue.shift();
    if (!clip) { this.playing = false; return; }
    this.playing = true;
    this.recent.push(clip.text);
    this.onLine({ text: clip.text.replace(/\s*\[[^\]]*\]\s*/g, ' ').trim(), source: clip.source, kind: clip.kind });
    this.log('say', { kind: clip.kind, source: clip.source, text: clip.text });
    const a = this.audio || (this.audio = new Audio());
    let timer = null;
    // Runs once per clip, however it ends. A late answer from an older clip
    // (its play() failing after the next one has started) is ignored.
    const finish = (end, advance = true) => {
      if (this.current?.clip !== clip) return;
      this.current = null;
      clearTimeout(timer);
      a.onended = a.onerror = a.onpause = a.onloadedmetadata = null;
      this.log('said', { kind: clip.kind, end, s: Math.round((a.currentTime || 0) * 10) / 10 });
      URL.revokeObjectURL(clip.blobUrl);
      clip.done?.();
      if (advance) this.next();
    };
    let heardTo = 0;
    const giveUpAfter = ms => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        // Still moving forward (the clip was longer than its header said): let her finish
        if (!a.paused && a.currentTime > heardTo) { heardTo = a.currentTime; giveUpAfter(CLIP_MARGIN_MS); return; }
        try { a.pause(); } catch { /* nothing to pause */ }
        finish('gave up');
      }, ms);
    };
    this.current = { clip, finish };
    a.onended = () => finish('ended');
    a.onerror = () => finish('error');
    a.onpause = () => { if (!a.ended) this.log('paused', { kind: clip.kind, s: Math.round((a.currentTime || 0) * 10) / 10 }); };
    a.onloadedmetadata = () => {
      if (Number.isFinite(a.duration) && a.duration > 0) giveUpAfter(Math.min(CLIP_MAX_MS, a.duration * 1000 + CLIP_MARGIN_MS));
    };
    giveUpAfter(CLIP_MAX_MS);
    a.src = clip.blobUrl;
    try {
      const p = a.play();
      if (p?.catch) p.catch(e => finish(`not played: ${e?.name || e}`));
    } catch (e) { finish(`not played: ${e?.name || e}`); }
  }

  /** Stops what she is saying and drops what was waiting. */
  interrupt() {
    this.queue.forEach(c => { URL.revokeObjectURL(c.blobUrl); c.done?.(); });
    this.queue = [];
    if (this.current) {
      const { finish } = this.current;
      try { this.audio.pause(); } catch { /* nothing to pause */ }
      finish('interrupted', false);
    }
    this.playing = false;
  }

  /** Forget prefetched clips (end of a drive). Lines already playing finish. */
  reset() {
    this.gen++;
    for (const c of Object.values(this.ready)) URL.revokeObjectURL(c.blobUrl);
    this.ready = {};
  }
}
