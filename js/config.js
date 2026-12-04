// Address of the Worker (see README, "Voice setup"), for example
// 'https://the-driver-voice.yourname.workers.dev'. It serves her voice and the
// speed limits. Leave empty to drive in silence and without speed limits.
export const VOICE_URL = 'https://the-driver-voice.passanger-voice.workers.dev';

// For testing another Worker without a commit: open the app once with
// ?voice=https://... (saved on this phone), or ?voice=off to go back.
export function voiceUrl() {
  try {
    const q = new URLSearchParams(location.search).get('voice');
    if (q === 'off') localStorage.removeItem('thedriver.voiceUrl');
    else if (q && /^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)/.test(q)) localStorage.setItem('thedriver.voiceUrl', q);
    if (q) history.replaceState(null, '', location.pathname);
    return localStorage.getItem('thedriver.voiceUrl') || VOICE_URL;
  } catch { return VOICE_URL; }
}
