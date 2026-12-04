// Asking the driver's name: the browser's own speech recognition (Chrome on
// Android, Safari on iPhone). The name stays on the phone.

const SR = typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null;

export const canListen = () => !!SR;

/** "My name is Pär", "Jag heter Pär", "Pär" → "Pär". Returns null if no plausible name. */
export function extractName(said) {
  if (typeof said !== 'string') return null;
  let s = said.normalize('NFC').trim().toLowerCase()
    .replace(/[.,!?;:"]/g, ' ')
    .replace(/^(well|um+|uh+|eh+|öh+|hmm+|ja|yes|ok|okay|hello|hi|hej)\s+/, '')
    .replace(/^(my name is|my name's|i am|i'm|it's|it is|this is|call me|they call me|name's|jag heter|jag är|det är|mitt namn är|kalla mig)\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  const words = s.split(' ').filter(w => /^[\p{L}][\p{L}'’-]*$/u.test(w));
  if (!words.length || words.length > 3) return null;
  const cap = w => w.split('-').map(p => (p ? p[0].toUpperCase() + p.slice(1) : p)).join('-');
  const name = words.slice(0, 2).map(cap).join(' ');
  return name.length <= 20 ? name : null;
}

/** Listens once for a few seconds. Resolves with a name, or null. */
export function listenForName({ timeoutMs = 6000, lang = navigator.language || 'sv-SE' } = {}) {
  if (!SR) return Promise.resolve(null);
  return new Promise(resolve => {
    let done = false;
    const rec = new SR();
    const finish = v => { if (done) return; done = true; clearTimeout(timer); try { rec.abort(); } catch { /* already stopped */ } resolve(v); };
    rec.lang = lang;
    rec.interimResults = false;
    rec.maxAlternatives = 3;
    rec.onresult = e => {
      const alts = [...(e.results[0] || [])].map(a => a.transcript);
      finish(alts.map(extractName).find(Boolean) || null);
    };
    rec.onerror = () => finish(null);
    rec.onend = () => finish(null);
    const timer = setTimeout(() => finish(null), timeoutMs);
    try { rec.start(); } catch { finish(null); }
  });
}
