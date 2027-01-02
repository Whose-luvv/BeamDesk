'use strict';
// BeamDesk rendezvous server.
// Introduces two devices to each other and relays their (small) handshake
// messages. Screen, input and files never pass through here: they go directly
// between the devices, or through a TURN relay, encrypted end to end.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { WebSocketServer } = require('ws');

const UI_DIR = path.join(__dirname, '..', 'app', 'ui');
const NOBLE_DIR = path.join(path.dirname(require.resolve('@noble/hashes/utils.js')));
const SITE_DIR = path.join(__dirname, 'site');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8' };
const SESSION_GRACE_MS = 60_000;
const SHARE_GRACE_MS = 30_000; // a browser that shares its screen may pick its ID up again this long after a network drop
const CSP = "default-src 'self'; script-src 'self' https://pagead2.googlesyndication.com https://*.googlesyndication.com https://*.doubleclick.net https://*.google.com https://www.googletagservices.com https://*.gstatic.com; frame-src https://googleads.g.doubleclick.net https://tpc.googlesyndication.com https://*.doubleclick.net https://*.google.com; connect-src 'self' ws: wss: https://*.googlesyndication.com https://*.google.com https://*.doubleclick.net; img-src 'self' data: blob: https://*.googlesyndication.com https://*.gstatic.com https://*.doubleclick.net; style-src 'self' 'unsafe-inline' https://*.gstatic.com; media-src 'self' blob: mediastream:";

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

/** Sliding-window limiter: at most `max` hits per `windowMs` for each key. */
class RateLimiter {
  constructor(max, windowMs) { this.max = max; this.windowMs = windowMs; this.hits = new Map(); }
  allow(key) {
    const now = Date.now();
    const list = (this.hits.get(key) || []).filter((t) => now - t < this.windowMs);
    const ok = list.length < this.max;
    if (ok) list.push(now);
    this.hits.set(key, list);
    return ok;
  }
  sweep() {
    const now = Date.now();
    for (const [k, l] of this.hits) if (!l.some((t) => now - t < this.windowMs)) this.hits.delete(k);
  }
}

function iceServers(opts, user) {
  const list = [];
  if (opts.stunUrls.length) list.push({ urls: opts.stunUrls });
  if (opts.turnUrls.length && opts.turnSecret) {
    // coturn "REST API" credentials: short-lived, so they are useless if leaked.
    const username = `${Math.floor(Date.now() / 1000) + 12 * 3600}:${user}`;
    const credential = crypto.createHmac('sha1', opts.turnSecret).update(username).digest('base64');
    list.push({ urls: opts.turnUrls, username, credential });
  } else if (opts.turnUrls.length && opts.turnUsername) {
    // A hosted relay with a fixed login.
    list.push({ urls: opts.turnUrls, username: opts.turnUsername, credential: opts.turnPassword });
  }
  return list;
}

const DOWNLOADS = [
  ['ubuntu', /\.deb$/], ['windows', /\.exe$/], ['android', /\.apk$/], ['mac', /\.dmg$/], ['appimage', /\.AppImage$/],
];
const hashes = new Map();
function hashFile(file, stamp) {
  if (!hashes.has(stamp)) {
    hashes.set(stamp, new Promise((resolve, reject) => {
      const h = crypto.createHash('sha256');
      fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
    }));
  }
  return hashes.get(stamp);
}
/** The newest installer of each kind. */
async function listDownloads(dir) {
  const out = {};
  let names = [];
  try { names = await fs.promises.readdir(dir); } catch { /* nothing built yet */ }
  for (const name of names) {
    const kind = DOWNLOADS.find(([, re]) => re.test(name))?.[0];
    if (!kind || !/^[\w.+-]+$/.test(name)) continue;
    const file = path.join(dir, name); const st = await fs.promises.stat(file);
    if (out[kind] && out[kind].time > st.mtimeMs) continue;
    if (st.size < 1024 && (await fs.promises.readFile(file, 'utf8')).startsWith('version https://git-lfs')) continue; // only a Git LFS pointer, not the file
    out[kind] = { name, size: st.size, time: st.mtimeMs, sha256: await hashFile(file, `${file}|${st.mtimeMs}|${st.size}`) };
  }
  return out;
}
// Hosts without room for the installers offer those of the newest GitHub release.
const RELEASE_TTL_MS = 10 * 60_000;
const RELEASE_RETRY_MS = 60_000; // after GitHub did not answer
// GitHub allows 60 API calls an hour from one address, and Render's free
// services share theirs, so it may refuse. Until it answers, the release named
// in release.json is offered (update that file with every release).
const KNOWN_RELEASE = require('./release.json');
const releases = new Map(); // repo -> { at, files }
const githubHeaders = (token, accept) => ({ 'user-agent': 'beamdesk-server', accept, ...(token ? { authorization: `Bearer ${token}` } : {}) });
async function releaseDownloads(repo, token, log = () => {}) {
  const known = releases.get(repo);
  if (known && Date.now() - known.at < (known.ok ? RELEASE_TTL_MS : RELEASE_RETRY_MS)) return known.files;
  let files = known?.files || (repo === KNOWN_RELEASE.repo ? KNOWN_RELEASE.files : {});
  let ok = false;
  try {
    const r = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers: githubHeaders(token, 'application/vnd.github+json'), signal: AbortSignal.timeout(10_000) });
    if (r.ok) { files = releaseFiles(await r.json()); ok = true; } else log(`GitHub release list: HTTP ${r.status}, ${r.headers.get('x-ratelimit-remaining') ?? '?'} calls left. Using the last known release.`);
  } catch (e) { log(`GitHub release list: ${e.message}. Using the last known release.`); }
  releases.set(repo, { at: Date.now(), ok, files });
  return files;
}
function releaseFiles(release) {
  const out = {};
  for (const a of release.assets || []) {
    const kind = DOWNLOADS.find(([, re]) => re.test(a.name))?.[0];
    if (!kind || !/^[\w.+-]+$/.test(a.name)) continue;
    out[kind] = { name: a.name, size: a.size, time: Date.parse(a.updated_at), sha256: /^sha256:([0-9a-f]{64})$/.exec(a.digest || '')?.[1] || '', url: a.browser_download_url, api: a.url };
  }
  return out;
}
async function allDownloads(opts) {
  return { ...(opts.releaseRepo ? await releaseDownloads(opts.releaseRepo, opts.releaseToken, opts.log) : {}), ...await listDownloads(opts.downloadsDir) };
}
async function download(opts, name, req, res) {
  const f = Object.values(await allDownloads(opts)).find((d) => d.name === name);
  if (f?.url) {
    let location = f.url;
    if (opts.releaseToken) { // private repository: GitHub answers with a short-lived public link
      const r = await fetch(f.api, { headers: githubHeaders(opts.releaseToken, 'application/octet-stream'), redirect: 'manual', signal: AbortSignal.timeout(10_000) });
      location = r.headers.get('location');
      if (!location) { res.writeHead(502).end('Download is not available right now'); return; }
    }
    res.writeHead(302, { location, 'cache-control': 'no-store' }).end();
  } else sendDownload(opts.downloadsDir, name, req, res);
}
function sendDownload(dir, name, req, res) {
  const file = path.join(dir, name);
  if (!/^[\w.+-]+$/.test(name) || !DOWNLOADS.some(([, re]) => re.test(name))) { res.writeHead(404).end('Not found'); return; }
  fs.stat(file, (err, st) => {
    if (err) { res.writeHead(404).end('Not found'); return; }
    const type = name.endsWith('.apk') ? 'application/vnd.android.package-archive' : 'application/octet-stream';
    res.writeHead(200, { 'content-type': type, 'content-length': st.size, 'content-disposition': `attachment; filename="${name}"`, 'x-content-type-options': 'nosniff' });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
  });
}

const FEEDBACK_TOPICS = ['idea', 'problem', 'question', 'praise', 'other'];
/**
 * Feedback from the website's form. Checked, then handed to opts.onFeedback
 * (e-mail later); until then it is written to the server log.
 */
function receiveFeedback(req, res, opts, ip) {
  const reply = (code, body) => res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
  if (!String(req.headers['content-type'] || '').startsWith('application/json')) return reply(415, { error: 'Send JSON.' });
  let size = 0; let over = false; const parts = [];
  req.on('data', (c) => {
    size += c.length;
    // Too long: answer, then read on and drop the rest. Closing at once would
    // reach a sender still uploading as a network error instead of the answer.
    if (over) { if (size > 1_048_576) req.destroy(); return; }
    if (size > 16_384) { over = true; parts.length = 0; res.setHeader('connection', 'close'); reply(413, { error: 'That message is too long.' }); } else parts.push(c);
  });
  req.on('end', () => {
    if (res.headersSent) return;
    let m;
    try { m = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { return reply(400, { error: 'That did not arrive in one piece. Try again.' }); }
    const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
    const fb = {
      topic: FEEDBACK_TOPICS.includes(m?.topic) ? m.topic : 'other',
      rating: Number.isInteger(m?.rating) && m.rating >= 1 && m.rating <= 5 ? m.rating : null,
      name: text(m?.name, 100), email: text(m?.email, 200), message: text(m?.message, 4000),
      page: text(m?.page, 200), at: new Date().toISOString(),
    };
    if (fb.message.length < 3) return reply(400, { error: 'Write a few words first.' });
    if (fb.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fb.email)) return reply(400, { error: 'That e-mail address does not look right.' });
    if (m?.website) return reply(200, { ok: true }); // a field people never see: only robots fill it in
    if (!opts.feedbackLimit.allow(ip)) return reply(429, { error: 'Too many messages from your network. Try again in an hour.' });
    Promise.resolve(opts.onFeedback ? opts.onFeedback(fb) : opts.log(`Feedback: ${JSON.stringify(fb)}`))
      .then(() => reply(200, { ok: true }), () => reply(502, { error: 'Your message could not be delivered. Try again later.' }));
  });
}

function serveStatic(req, res, opts) {
  let name;
  try { name = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400).end(); return; }
  if (name === '/health') { res.writeHead(200, { 'content-type': 'text/plain' }).end('ok'); return; }
  if (name === '/downloads.json') {
    allDownloads(opts).then((d) => res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-cache' }).end(JSON.stringify(d)), () => res.writeHead(500).end());
    return;
  }
  if (name.startsWith('/downloads/')) { download(opts, name.slice(11), req, res).catch(() => res.destroy()); return; }
  if (name === '/') name = '/site/index.html';
  if (name === '/share') name = '/site/share.html';
  if (name === '/privacy') name = '/site/privacy.html';
  if (name === '/ads.txt') name = '/site/ads.txt';
  if (name === '/robots.txt') name = '/site/robots.txt';
  if (name === '/sitemap.xml') name = '/site/sitemap.xml';
  let root = UI_DIR;
  if (name.startsWith('/site/')) { root = SITE_DIR; name = name.slice(5); } else if (name === '/icon.png') root = path.join(UI_DIR, '..');
  if (name.startsWith('/vendor/noble/')) { root = NOBLE_DIR; name = name.slice('/vendor/noble'.length); }
  const file = path.join(root, name);
  const type = MIME[path.extname(file)];
  if (!file.startsWith(root + path.sep) || !type || (req.method !== 'GET' && req.method !== 'HEAD')) { res.writeHead(404).end('Not found'); return; }
  fs.readFile(file, (err, body) => {
    if (err) { res.writeHead(404).end('Not found'); return; }
    res.writeHead(200, {
      'content-type': type, 'cache-control': type === 'font/woff2' ? 'public, max-age=2592000' : 'no-cache', 'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'content-security-policy': CSP,
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  });
}

function startServer(options = {}) {
  const list = (v) => (Array.isArray(v) ? v : String(v || '').split(',').map((s) => s.trim()).filter(Boolean));
  const opts = {
    port: options.port ?? 8420,
    host: options.host,
    dataFile: options.dataFile || null,
    stunUrls: list(options.stunUrls ?? 'stun:stun.l.google.com:19302,stun:stun.cloudflare.com:3478'),
    turnUrls: list(options.turnUrls),
    turnSecret: options.turnSecret || '',
    turnUsername: options.turnUsername || '',
    turnPassword: options.turnPassword || '',
    trustProxy: !!options.trustProxy,
    // Connection attempts per network address and minute. High enough for a
    // class or office behind one address to join a shared screen together;
    // password guessing is stopped by the host's own lockout.
    connectLimit: Number(options.connectLimit) || 200,
    ipHeader: String(options.ipHeader || '').toLowerCase(), // header in which the proxy names the client
    releaseToken: options.releaseToken || '',
    releaseRepo: /^[\w.-]+\/[\w.-]+$/.test(options.releaseRepo || '') ? options.releaseRepo : '',
    downloadsDir: options.downloadsDir || path.join(__dirname, '..', 'downloads'),
    log: options.log || (() => {}),
    onFeedback: options.onFeedback, // (feedback) => Promise: e-mail it, once SMTP is set up
  };

  let devices = {}; // id -> sha256(token)
  if (opts.dataFile) {
    try { devices = JSON.parse(fs.readFileSync(opts.dataFile, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  let saveTimer = null;
  const saveNow = () => {
    clearTimeout(saveTimer); saveTimer = null;
    fs.mkdirSync(path.dirname(opts.dataFile), { recursive: true });
    fs.writeFileSync(opts.dataFile + '.tmp', JSON.stringify(devices), { mode: 0o600 });
    fs.renameSync(opts.dataFile + '.tmp', opts.dataFile);
  };
  const saveSoon = () => { if (opts.dataFile && !saveTimer) saveTimer = setTimeout(saveNow, 300); };

  // IDs of browser tabs that share their screen. Never saved: closing the tab ends them.
  const shares = new Map(); // id -> { hash, ws, timer }
  const online = new Map(); // device id -> socket
  const watchers = new Map(); // device id -> sockets that show whether it is online
  const sessions = new Map(); // sid -> { hostId, host, viewer, key, timer }
  // Viewer-to-viewer links: a viewer passes the picture on to another viewer of
  // the same screen, so a browser can share with many people. Only the host
  // that both belong to can create one.
  const links = new Map(); // lid -> { p: parent sid, c: child sid }
  const connectLimit = new RateLimiter(opts.connectLimit, 60_000);
  const registerLimit = new RateLimiter(60, 60_000);
  const newIdLimit = new RateLimiter(20, 3600_000);
  const shareLimit = new RateLimiter(60, 3600_000);
  const watchLimit = new RateLimiter(30, 60_000);

  opts.feedbackLimit = new RateLimiter(5, 3600_000);
  const clientIp = (req) => {
    const fwd = opts.trustProxy && req.headers['x-forwarded-for'];
    const named = opts.ipHeader && req.headers[opts.ipHeader];
    return named ? String(named) : fwd ? String(fwd).split(',').pop().trim() : req.socket.remoteAddress;
  };
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/feedback') return receiveFeedback(req, res, opts, clientIp(req));
    serveStatic(req, res, opts);
  });
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 256 * 1024 });
  const send = (ws, msg) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); };

  const endSession = (sid, reason, extra = {}) => {
    const s = sessions.get(sid);
    if (!s) return;
    clearTimeout(s.timer);
    sessions.delete(sid);
    for (const [lid, l] of links) if (l.p === sid || l.c === sid) closeLink(lid);
    send(s.host, { t: 'ended', sid, reason, ...extra });
    send(s.viewer, { t: 'ended', sid, reason, ...extra });
  };

  function closeLink(lid) {
    const l = links.get(lid);
    if (!l) return;
    links.delete(lid);
    for (const sid of [l.p, l.c]) send(sessions.get(sid)?.viewer, { t: 'unlinked', lid });
  }

  // Online and offline dots: everyone watching an ID hears when it comes or goes.
  const tell = (id, on) => { for (const w of watchers.get(id) || []) send(w, { t: 'presence', states: { [id]: on } }); };
  const goOnline = (id, ws) => { const was = online.has(id); online.set(id, ws); if (!was) tell(id, true); };
  const goOffline = (id, ws) => { if (online.get(id) !== ws) return; online.delete(id); tell(id, false); };
  const unwatch = (ws) => {
    for (const id of ws.watching || []) { const set = watchers.get(id); set?.delete(ws); if (set && !set.size) watchers.delete(id); }
    ws.watching = null;
  };

  const newId = () => {
    for (;;) {
      const id = String(crypto.randomInt(100_000_000, 1_000_000_000));
      if (!devices[id] && !shares.has(id) && !online.has(id)) return id;
    }
  };

  const handlers = {
    register(ws, m) {
      if (typeof m.token !== 'string' || m.token.length < 32 || m.token.length > 128) return send(ws, { t: 'error', code: 'bad-request' });
      if (!registerLimit.allow(ws.ip)) return send(ws, { t: 'error', code: 'rate-limited' });
      const hash = sha256(m.token);
      let id = /^\d{9}$/.test(m.id || '') ? m.id : null;
      if (!id || devices[id] !== hash) {
        // Unknown device, or someone else's ID: hand out a new one. An ID this
        // server has never seen is accepted, so devices survive a data loss.
        if (!newIdLimit.allow(ws.ip)) return send(ws, { t: 'error', code: 'rate-limited' });
        if (!id || devices[id] || shares.has(id)) id = newId();
        devices[id] = hash;
        saveSoon();
      }
      const old = online.get(id);
      ws.deviceId = id;
      goOnline(id, ws);
      if (old && old !== ws) { send(old, { t: 'replaced' }); old.close(); }
      for (const s of sessions.values()) if (s.hostId === id) { s.host = ws; scheduleExpiry(s); }
      send(ws, { t: 'registered', id });
    },
    // A browser tab offers its screen under a short-lived ID. With the ID and
    // token it had, it gets the same ID back after a network drop; without, a new one.
    share(ws, m) {
      if (typeof m.token !== 'string' || m.token.length < 32 || m.token.length > 128) return send(ws, { t: 'error', code: 'bad-request' });
      if (ws.deviceId && !ws.shareId) return send(ws, { t: 'error', code: 'bad-request' }); // a device keeps its own ID
      const hash = sha256(m.token);
      const mine = shares.get(m.id);
      let id;
      if (m.id && mine && mine.hash === hash) id = m.id;
      else {
        if (!shareLimit.allow(ws.ip)) return send(ws, { t: 'error', code: 'rate-limited' });
        id = newId();
      }
      if (ws.shareId && ws.shareId !== id) releaseShare(ws.shareId);
      const old = shares.get(id)?.ws;
      clearTimeout(shares.get(id)?.timer);
      shares.set(id, { hash, ws, timer: null });
      ws.deviceId = id; ws.shareId = id;
      goOnline(id, ws);
      if (old && old !== ws) { send(old, { t: 'replaced' }); old.close(); }
      for (const s of sessions.values()) if (s.hostId === id) { s.host = ws; scheduleExpiry(s); }
      send(ws, { t: 'shared', id });
    },
    // A list of saved computers asks which of them are online, and keeps
    // hearing about changes. Each call replaces the previous list.
    watch(ws, m) {
      if (!Array.isArray(m.ids) || m.ids.length > 100) return send(ws, { t: 'error', code: 'bad-request' });
      if (!watchLimit.allow(ws.ip)) return send(ws, { t: 'error', code: 'rate-limited' });
      unwatch(ws);
      ws.watching = [...new Set(m.ids.map(String).filter((id) => /^\d{9}$/.test(id)))];
      for (const id of ws.watching) { if (!watchers.has(id)) watchers.set(id, new Set()); watchers.get(id).add(ws); }
      send(ws, { t: 'presence', states: Object.fromEntries(ws.watching.map((id) => [id, online.has(id)])) });
    },
    unshare(ws) {
      if (!ws.shareId) return;
      releaseShare(ws.shareId);
      ws.shareId = null; ws.deviceId = null;
    },
    connect(ws, m) {
      if (!connectLimit.allow(ws.ip)) return send(ws, { t: 'error', code: 'rate-limited' });
      const host = online.get(String(m.to));
      if (!host) return send(ws, { t: 'error', code: 'offline' });
      if (ws.sid) endSession(ws.sid, 'replaced');
      const sid = crypto.randomUUID();
      const key = crypto.randomBytes(24).toString('base64url');
      sessions.set(sid, { sid, hostId: host.deviceId, host, viewer: ws, key, timer: null });
      ws.sid = sid;
      send(ws, { t: 'session', sid, key, ice: iceServers(opts, sid.slice(0, 8)) });
      send(host, { t: 'incoming', sid, ice: iceServers(opts, sid.slice(0, 8)) });
    },
    // A viewer whose network changed picks its session up again.
    resume(ws, m) {
      const s = sessions.get(m.sid);
      if (!s || typeof m.key !== 'string' || sha256(m.key) !== sha256(s.key)) return send(ws, { t: 'error', code: 'no-session' });
      s.viewer = ws; ws.sid = s.sid;
      scheduleExpiry(s);
      send(ws, { t: 'resumed', sid: s.sid });
    },
    signal(ws, m) {
      const s = sessions.get(m.sid);
      if (!s) return send(ws, { t: 'error', code: 'no-session', sid: m.sid });
      if (ws === s.viewer) send(s.host, { t: 'signal', sid: s.sid, data: m.data });
      else if (ws === s.host) send(s.viewer, { t: 'signal', sid: s.sid, data: m.data });
    },
    // The host asks viewer `parent` to pass its picture on to viewer `child`.
    link(ws, m) {
      const p = sessions.get(m.parent); const c = sessions.get(m.child);
      if (!p || !c || p === c || p.host !== ws || c.host !== ws) return send(ws, { t: 'error', code: 'bad-request' });
      let given = 0;
      for (const [lid, l] of links) { if (l.c === c.sid) closeLink(lid); else if (l.p === p.sid) given++; }
      if (given >= 8) return send(ws, { t: 'error', code: 'bad-request' });
      const lid = crypto.randomUUID();
      links.set(lid, { p: p.sid, c: c.sid });
      const ice = iceServers(opts, lid.slice(0, 8));
      send(p.viewer, { t: 'link', lid, give: true, ice });
      send(c.viewer, { t: 'link', lid, give: false, ice });
    },
    unlink(ws, m) {
      for (const [lid, l] of links) if (l.c === m.child && sessions.get(l.c)?.host === ws) closeLink(lid);
    },
    lsignal(ws, m) {
      const l = links.get(m.lid);
      const p = l && sessions.get(l.p); const c = l && sessions.get(l.c);
      if (!p || !c) return;
      if (ws === p.viewer) send(c.viewer, { t: 'lsignal', lid: m.lid, data: m.data });
      else if (ws === c.viewer) send(p.viewer, { t: 'lsignal', lid: m.lid, data: m.data });
    },
    ping() {}, // keeps hosts that sleep without traffic awake
    end(ws, m) {
      const s = sessions.get(m.sid);
      if (!s || (ws !== s.viewer && ws !== s.host)) return;
      // A host that already has as many people as it takes says so, and how many that is.
      if (ws === s.host && m.reason === 'full') return endSession(s.sid, 'full', Number.isInteger(m.max) && m.max > 0 && m.max < 1000 ? { max: m.max } : {});
      endSession(s.sid, 'closed');
    },
  };

  function releaseShare(id) {
    const sh = shares.get(id);
    if (!sh) return;
    clearTimeout(sh.timer);
    shares.delete(id);
    goOffline(id, sh.ws);
    for (const s of [...sessions.values()]) if (s.hostId === id) endSession(s.sid, 'closed');
  }

  function scheduleExpiry(s) {
    clearTimeout(s.timer); s.timer = null;
    const alive = (w) => w && w.readyState === 1;
    if (!alive(s.host) || !alive(s.viewer)) {
      s.timer = setTimeout(() => endSession(s.sid, 'timeout'), SESSION_GRACE_MS);
      s.timer.unref();
    }
  }

  wss.on('connection', (ws, req) => {
    ws.ip = clientIp(req);
    ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => {});
    ws.on('message', (raw, isBinary) => {
      let m;
      try { m = isBinary ? null : JSON.parse(raw); } catch { m = null; }
      const fn = m && typeof m.t === 'string' && Object.hasOwn(handlers, m.t) ? handlers[m.t] : null;
      if (!fn) return send(ws, { t: 'error', code: 'bad-request' });
      fn(ws, m);
    });
    ws.on('close', () => {
      if (ws.deviceId) goOffline(ws.deviceId, ws);
      unwatch(ws);
      const sh = ws.shareId && shares.get(ws.shareId);
      if (sh && sh.ws === ws) { sh.timer = setTimeout(() => releaseShare(ws.shareId), SHARE_GRACE_MS); sh.timer.unref(); }
      for (const s of sessions.values()) if (s.host === ws || s.viewer === ws) scheduleExpiry(s);
    });
  });

  const beat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) { ws.terminate(); continue; }
      ws.alive = false;
      ws.ping();
    }
    for (const l of [connectLimit, registerLimit, newIdLimit, shareLimit, watchLimit, opts.feedbackLimit]) l.sweep();
  }, 15_000);
  beat.unref();

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    wss.on('error', () => {}); // ws re-emits the http server's errors
    server.listen(opts.port, opts.host, () => {
      server.off('error', reject);
      const port = server.address().port;
      opts.log(`BeamDesk server listening on port ${port}`);
      if (!opts.turnUrls.length) opts.log('No TURN relay configured: devices behind strict NATs may fail to connect (see README).');
      resolve({
        port,
        close: () => new Promise((done) => {
          clearInterval(beat);
          if (saveTimer) saveNow();
          for (const s of sessions.values()) clearTimeout(s.timer);
          for (const sh of shares.values()) clearTimeout(sh.timer);
          for (const ws of wss.clients) ws.terminate();
          wss.close(() => server.close(() => done()));
          server.closeAllConnections();
        }),
      });
    });
  });
}

// Builds the feedback e-mailer from RESEND_API_KEY, or null until it is set
// (the form then just writes to the log, as before). Sent over HTTPS, not raw
// SMTP: Render's free plan blocks outbound SMTP ports, so a direct SMTP
// connection (even with correct credentials) never completes. The API key
// lives only in Render's dashboard env vars, never in code.
function mailFeedback(env) {
  if (!env.RESEND_API_KEY) return null;
  const to = env.FEEDBACK_TO || 'lavsingh1612business@gmail.com';
  const from = env.FEEDBACK_FROM || 'BeamDesk <onboarding@resend.dev>';
  return (fb) => fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      from, to: [to], reply_to: fb.email || undefined,
      subject: `BeamDesk feedback: ${fb.topic}${fb.rating ? ` (${fb.rating}/5)` : ''}`,
      text: `${fb.message}\n\n— ${fb.name || 'Anonymous'}${fb.email ? ` <${fb.email}>` : ''}\nPage: ${fb.page}\nAt: ${fb.at}`,
    }),
  }).then(async (r) => { if (!r.ok) { console.error(`Resend ${r.status}: ${await r.text()}`); throw new Error(`Resend replied ${r.status}`); } });
}

function main() {
  const env = process.env;
  startServer({
    port: Number(env.PORT || 8420),
    host: env.HOST,
    dataFile: env.DATA_FILE || path.join(process.cwd(), 'data', 'devices.json'),
    stunUrls: env.STUN_URLS,
    turnUrls: env.TURN_URLS,
    turnSecret: env.TURN_SECRET,
    turnUsername: env.TURN_USERNAME,
    turnPassword: env.TURN_PASSWORD,
    trustProxy: env.TRUST_PROXY === '1',
    ipHeader: env.CLIENT_IP_HEADER,
    releaseRepo: env.RELEASE_REPO,
    releaseToken: env.RELEASE_TOKEN,
    downloadsDir: env.DOWNLOADS_DIR,
    onFeedback: mailFeedback(env),
    log: console.log,
  }).then((s) => {
    for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => s.close().then(() => process.exit(0)));
  }, (e) => { console.error(`Could not start: ${e.message}`); process.exit(1); });
}

module.exports = { startServer, RateLimiter, releaseFiles, main };
if (require.main === module) main();
