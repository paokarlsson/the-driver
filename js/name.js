// The driver's name, typed once before the first drive. It stays on the
// phone; only plain letters are kept, so nothing else can ride along with it.

/** "  pär " → "Pär", "anna-karin" → "Anna-Karin". Returns null if not a plausible first name. */
export function cleanTypedName(typed) {
  if (typeof typed !== 'string') return null;
  const words = typed.normalize('NFC').trim().replace(/\s+/g, ' ').split(' ').filter(Boolean);
  if (!words.length || words.length > 2) return null;
  if (!words.every(w => /^[\p{L}][\p{L}'’-]*$/u.test(w))) return null;
  const cap = w => w.split('-').map(p => (p ? p[0].toUpperCase() + p.slice(1).toLowerCase() : p)).join('-');
  const name = words.map(cap).join(' ');
  return name.length <= 20 ? name : null;
}
