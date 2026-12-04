// One drive's log as a single JSON file: an overview, the trip summary, the
// journal (what the app decided and what she said) and the raw GPS and motion
// recordings. Pure logic without DOM, so it runs in tests.

/** When a recording started, from its id ('trip-<ISO time>'), or null. */
export function logStartedAt(id) {
  const d = new Date(String(id).replace(/^trip-/, ''));
  return Number.isNaN(d.getTime()) ? null : d;
}

const two = n => String(n).padStart(2, '0');

/** File name with the local start time, e.g. the-driver-2026-12-04-1305.json */
export function exportFileName(id) {
  const d = logStartedAt(id);
  if (!d) return 'the-driver-log.json';
  return `the-driver-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}.json`;
}

/** Label for the list of drives: start time, then length and distance when the drive was stopped properly. */
export function logLabel(id, trip = null, locale = undefined) {
  const d = logStartedAt(id);
  const when = d
    ? d.toLocaleString(locale, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    : String(id);
  if (!trip) return `${when} · not stopped`;
  return `${when} · ${trip.duration} · ${trip.distanceKm} km`;
}

/**
 * How well a table of samples covers the drive. rows[i][0] is the time in
 * seconds. A long gap means the phone was not delivering data, usually
 * because the screen was off or another app was in front.
 */
export function coverage(rows) {
  const n = rows.length;
  if (!n) return { samples: 0 };
  let gap = 0, at = null;
  for (let i = 1; i < n; i++) {
    const d = rows[i][0] - rows[i - 1][0];
    if (d > gap) { gap = d; at = rows[i - 1][0]; }
  }
  const r1 = x => Math.round(x * 10) / 10;
  const span = rows[n - 1][0] - rows[0][0];
  return {
    samples: n,
    firstS: r1(rows[0][0]),
    lastS: r1(rows[n - 1][0]),
    perSecond: span > 0 ? r1((n - 1) / span) : null,
    longestGapS: r1(gap),
    longestGapAtS: at == null ? null : r1(at),
  };
}

/** What she said and what she did not, counted from the journal. */
function voiceOverview(log) {
  const v = log.filter(e => e.k === 'voice');
  const count = what => v.filter(e => e.what === what).length;
  return {
    spoken: v.filter(e => e.what === 'say').map(e => ({ t: e.t, kind: e.kind, source: e.source, text: e.text })),
    skipped: count('skipped'),
    liveFailed: count('live failed'),
    cutOff: v.filter(e => e.what === 'said' && e.end !== 'ended' && e.end !== 'interrupted').length,
  };
}

/**
 * The export document. trip = the summary saved at Stop (null when the drive
 * was never stopped), raw = readRaw()'s result, env = facts about the phone.
 */
export function buildExport({ id, trip = null, raw, env = {}, now = new Date() }) {
  const log = raw.log || [];
  const started = logStartedAt(id);
  return {
    app: 'the-driver',
    format: 1,
    id,
    startedAt: started ? started.toISOString() : null,
    exportedAt: now.toISOString(),
    ...env,
    overview: {
      gps: coverage(raw.gps.rows),
      motion: coverage(raw.motion.rows),
      voice: log.length ? voiceOverview(log) : null,   // null: recorded before the journal existed
    },
    trip,
    // Seconds since 1970 at time 0 in the gps and motion tables (null in older recordings)
    rawT0: raw.t0 ?? null,
    log,
    gps: raw.gps,
    motion: raw.motion,
  };
}

/** JSON that can be read by eye: one journal entry and one sample per line. */
export function toJson(doc) {
  const { log, gps, motion, ...head } = doc;
  const lines = arr => (arr.length ? `[\n${arr.map(x => JSON.stringify(x)).join(',\n')}\n]` : '[]');
  const table = t => `{"fields":${JSON.stringify(t.fields)},"rows":${lines(t.rows)}}`;
  return `${JSON.stringify(head, null, 1).replace(/\n}$/, '')},\n "log": ${lines(log)},\n "gps": ${table(gps)},\n "motion": ${table(motion)}\n}\n`;
}
