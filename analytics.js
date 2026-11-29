// ===================================================================
// ANALYTICS & ERROR MONITORING (optional)
// -------------------------------------------------------------------
// Off unless config.js sets umamiWebsiteId and/or sentryDsn.
//
// Privacy rules (see privacy.html):
//  - Tree links are keys: ?sheet=<id> lets anyone open the tree. So no
//    address with its query (?sheet, &person) or hash (#request=…, which
//    holds a change request's names) is ever sent. Visits are counted as "/".
//  - A tree is counted by a short one-way fingerprint of its sheet ID
//    (first 12 hex chars of SHA-256), never the ID itself. It tells how many
//    different trees are opened, not which ones.
//  - Error reports are scrubbed: URL queries/hashes, IDs and tokens (any
//    25+ character code), and email addresses are removed before sending.
//  - Umami uses no cookies and stores no personal data.
//
// Other files call:  ftTrack(name, data)   and   ftTreeFingerprint(id)
// ===================================================================
(function () {
  const cfg = window.FREEMILY_CONFIG || {};
  const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  let debug = false;
  try { debug = localStorage.getItem('ftAnalyticsDebug') === '1'; } catch { /* storage blocked */ }
  // Don't count the developer's own testing on localhost (unless debugging this file)
  const enabled = !isLocal || debug;

  // ── Scrubbing ───────────────────────────────────────────────────────
  const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
  const URL_QUERY_RE = /(https?:\/\/[^\s?#"'<>]*)[?#][^\s"'<>]*/g;
  const LONG_CODE_RE = /[A-Za-z0-9_-]{25,}/g; // sheet IDs (44), tokens, file IDs

  function scrubString(s) {
    return s.replace(URL_QUERY_RE, '$1').replace(LONG_CODE_RE, '[id]').replace(EMAIL_RE, '[email]');
  }
  function deepScrub(v, depth = 0) {
    if (typeof v === 'string') return scrubString(v);
    if (!v || typeof v !== 'object' || depth > 12) return v;
    if (Array.isArray(v)) return v.map(x => deepScrub(x, depth + 1));
    const out = {};
    for (const k of Object.keys(v)) out[k] = deepScrub(v[k], depth + 1);
    return out;
  }

  // Where the visitor came from, without any path or query (e.g. "https://www.google.com")
  function cleanReferrer() {
    try {
      if (!document.referrer) return '';
      const r = new URL(document.referrer);
      return r.origin === location.origin ? '' : r.origin;
    } catch { return ''; }
  }
  const cleanPath = () => location.pathname || '/';

  async function treeFingerprint(id) {
    try {
      const bytes = new TextEncoder().encode(String(id));
      const hash = await crypto.subtle.digest('SHA-256', bytes);
      return [...new Uint8Array(hash)].slice(0, 6).map(b => b.toString(16).padStart(2, '0')).join('');
    } catch { return 'unknown'; }
  }
  window.ftTreeFingerprint = treeFingerprint;

  // ── Umami (visits + events) ─────────────────────────────────────────
  const queue = [];
  let umamiReady = false;

  function send(payload) {
    // Function form: overrides the url/referrer Umami would read from the address bar
    window.umami.track(props => ({ ...props, url: cleanPath(), referrer: cleanReferrer(), title: 'Freemily Tree', ...payload }));
  }

  window.ftTrack = function (name, data) {
    if (!enabled || !cfg.umamiWebsiteId) return;
    const payload = name ? { name, data: data ? deepScrub(data) : undefined } : {};
    if (debug) console.info('[analytics]', name || 'pageview', payload.data || '');
    if (umamiReady) send(payload); else queue.push(payload);
  };

  if (enabled && cfg.umamiWebsiteId) {
    const s = document.createElement('script');
    s.src = cfg.umamiScriptUrl || 'https://cloud.umami.is/script.js';
    s.defer = true;
    s.dataset.websiteId = cfg.umamiWebsiteId;
    s.dataset.autoTrack = 'false';   // we send the page view ourselves, with a clean address
    s.dataset.excludeSearch = 'true';
    s.dataset.excludeHash = 'true';
    s.onload = () => {
      if (!window.umami) return;
      umamiReady = true;
      send({}); // the page view
      queue.splice(0).forEach(send);
    };
    document.head.appendChild(s);
  }

  // ── Sentry (errors) ─────────────────────────────────────────────────
  if (enabled && cfg.sentryDsn) {
    // Errors that happen before the Sentry library arrives are kept and sent after
    const early = [];
    const keep = e => early.push(e.reason || e.error || new Error(e.message || 'Unknown error'));
    window.addEventListener('error', keep);
    window.addEventListener('unhandledrejection', keep);

    const s = document.createElement('script');
    s.src = 'https://browser.sentry-cdn.com/8.33.0/bundle.min.js';
    s.crossOrigin = 'anonymous';
    s.onload = () => {
      window.removeEventListener('error', keep);
      window.removeEventListener('unhandledrejection', keep);
      const Sentry = window.Sentry;
      if (!Sentry) return;
      Sentry.init({
        dsn: cfg.sentryDsn,
        environment: isLocal ? 'local' : 'production',
        sendDefaultPii: false,
        // No console breadcrumbs: logs may contain people's names
        integrations: [Sentry.breadcrumbsIntegration({ console: false })],
        ignoreErrors: ['ResizeObserver loop', 'Non-Error promise rejection captured'],
        beforeBreadcrumb: b => deepScrub(b),
        beforeSend: event => {
          const clean = deepScrub(event);
          if (clean.request) { delete clean.request.cookies; clean.request.url = location.origin + cleanPath(); }
          delete clean.user;
          if (debug) console.info('[sentry]', clean);
          return clean;
        },
      });
      early.forEach(err => Sentry.captureException(err));
    };
    document.head.appendChild(s);
  }
})();
