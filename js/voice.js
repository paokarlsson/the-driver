// The Countess's voice on the phone: fetches lines from the voice Worker and
// plays them one at a time. Ready-made lines are prefetched so reactions to
// driving events play instantly; live lines (written by Claude) are used for
// the greeting, style changes, idle jabs and the verdict, with a ready-made
// line as fallback when the network or the Worker fails.

const LIVE_TIMEOUT_MS = 9000;
const BANK_TIMEOUT_MS = 6000;
// A short silent MP3, played on the Start tap so iPhone allows audio later.
const SILENCE = 'data:audio/mpeg;base64,SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjYwLjE2LjEwMAAAAAAAAAAAAAAA//NwwAAAAAAAAAAAAEluZm8AAAAPAAAABgAAAykAWlpaWlpaWlpaWlpaWlpaWnt7e3t7e3t7e3t7e3t7e3t7nJycnJycnJycnJycnJycnL29vb29vb29vb29vb29vb293t7e3t7e3t7e3t7e3t7e3t7/////////////////////AAAAAExhdmM2MC4zMQAAAAAAAAAAAAAAACQCowAAAAAAAAMpso+sIAAAAAAAAAAAAAAAAAD/80DEAAAAA0gAAAAATEFNRTMuMTAwVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/zQsRbAAADSAAAAABVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/zQMSkAAADSAAAAABVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//NCxKMAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//NAxKQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/80LEowAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVU=';

export class Voice {
  /** url = the Worker's address; onLine({text, source, kind}) is told what is said. */
  constructor({ url, app = 'the-driver', onLine = () => {} } = {}) {
    this.url = (url || '').replace(/\/$/, '');
    this.app = app;
    this.onLine = onLine;
    this.enabled = !!this.url;
    this.audio = null;
    this.ready = {};           // kind → {blobUrl, text, id}
    this.fetching = {};        // kind → promise
    this.usedIds = [];
    this.recent = [];          // recent texts, so Claude does not repeat itself
    this.queue = [];
    this.playing = false;
    this.gen = 0;              // bumps on stop() to cancel pending work
    this.tripsBefore = 0;      // unlocks ready-made lines from later backstory chapters
    this.tripSeed = undefined; // picks her mood for the trip (the Worker owns the moods)
  }

  /** Must be called directly from the Start tap (iPhone audio rules). */
  unlock() {
    if (!this.enabled) return;
    if (!this.audio) {
      this.audio = new Audio();
      this.audio.preload = 'auto';
      this.audio.setAttribute('playsinline', '');
    }
    this.audio.src = SILENCE;
    this.audio.play().catch(() => {});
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
      .catch(() => {})
      .finally(() => { delete this.fetching[kind]; });
    return this.fetching[kind];
  }

  /** React to a driving event at once with a ready-made line. */
  async react(kind) {
    if (!this.enabled) return;
    if (this.playing || this.queue.length) return; // she does not talk over herself
    let clip = this.take(kind);
    if (!clip) { await this.prefetch(kind); clip = this.take(kind); }
    if (clip) this.enqueue(clip);
    this.prefetch(kind);
  }

  /**
   * A live line written for this moment. payload = {kind, event?, trip?, ...}.
   * Falls back to a ready-made line of the same kind.
   */
  async live(kind, payload = {}, { priority = false, before = null } = {}) {
    if (!this.enabled) return;
    if (!priority && (this.playing || this.queue.length)) return;
    const gen = this.gen;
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
    } catch {
      clip = this.take(kind);
      if (!clip) { await this.prefetch(kind); clip = this.take(kind); }
    }
    await pre;
    if (!clip || gen !== this.gen) return;
    if (priority) this.interrupt();
    this.enqueue(clip);
  }

  /** Plays a ready-made line and resolves when it has been said (or failed). */
  async sayAndWait(kind, maxMs = 12000) {
    if (!this.enabled) return false;
    let clip = this.take(kind);
    if (!clip) { await this.prefetch(kind); clip = this.take(kind); }
    if (!clip) return false;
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
    const a = this.audio || (this.audio = new Audio());
    const done = () => {
      a.onended = a.onerror = null;
      URL.revokeObjectURL(clip.blobUrl);
      clip.done?.();
      this.next();
    };
    a.onended = done;
    a.onerror = done;
    a.src = clip.blobUrl;
    a.play().catch(done);
  }

  interrupt() {
    this.queue.forEach(c => { URL.revokeObjectURL(c.blobUrl); c.done?.(); });
    this.queue = [];
    if (this.audio && this.playing) { this.audio.pause(); this.audio.onended = this.audio.onerror = null; }
    this.playing = false;
  }

  /** Forget prefetched clips (end of a drive). Lines already playing finish. */
  reset() {
    this.gen++;
    for (const c of Object.values(this.ready)) URL.revokeObjectURL(c.blobUrl);
    this.ready = {};
  }
}
