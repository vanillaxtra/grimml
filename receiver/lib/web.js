/*
 * Player profile pages for server staff and screensharers. There is no login and no URL to guess: the only way in is a
 * one-time link a staff member makes in game (/grimml web [player]), signed by that server's own web key.
 *
 *   POST /grimml/v1/web/register      the plugin binds its web key to its server id (first key wins, see below)
 *   GET  /grimml/v1/web               the page; the link's token is in the #fragment, so it never reaches logs
 *   POST /grimml/v1/web/session       {"token": ...}: checks the token once and sets an HttpOnly session cookie
 *   POST /grimml/v1/web/logout
 *   GET  /grimml/v1/web/api/me        what this session may see
 *   GET  /grimml/v1/web/api/players   server sessions only: every player of that server
 *   GET  /grimml/v1/web/api/player?p= one player: player sessions only their own player, server sessions any of theirs
 *
 * The receiver's admin panel can also open a server session (openAdmin below, after its own IP / token check): the same
 * view as /grimml web, without names, because names never reach the receiver.
 *
 * A token is base64url(json) "." base64url(HMAC-SHA256(web key, base64url(json))) with
 *   v 1, s server id, r "player" | "server", p player hash (player links), nh first 16 hex of sha256(lowercase name),
 *   nm first 16 hex of sha256(name list) (server links), by the staff member's salted hash, iat/exp unix seconds, n nonce.
 * Names never reach the receiver: they ride in the #fragment and the page checks them against nh / nm.
 * Each token works once and for 10 minutes; a session lasts 2 hours, or until "Sign out" or a receiver restart.
 *
 * Web keys live in DATA_DIR/web-keys.json ({"<server id>": "<64 hex>"}), re-read when it changes. The first key a
 * server id registers is kept; a different key for the same id is refused. To let a server re-register (it lost its
 * plugins/GrimML/telemetry folder), delete its line from that file.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const profilesLib = require('./profiles');
const { visitorIp } = require('./net');

const SERVER = /^[0-9a-f]{32}$/;
const PLAYER = profilesLib.PLAYER;
const KEY = /^[0-9a-f]{64}$/;
const HASH16 = /^[0-9a-f]{16}$/;
const NONCE = /^[0-9A-Za-z_-]{16,64}$/;
const TOKEN_MAX_AGE = 10 * 60;           // seconds a link may be opened after it was made
const CLOCK_SKEW = 120;                  // seconds a game server's clock may run ahead
const SESSION_S = 2 * 3600;
const MAX_SESSIONS = 5000;
const COOKIE = 'gml_web';
const BAD_PER_HOUR = 30;                 // wrong tokens and register attempts per IP per hour
const STATIC = {
  'index.html': 'text/html; charset=utf-8', 'app.js': 'text/javascript; charset=utf-8', 'app.css': 'text/css; charset=utf-8',
  'logo.png': 'image/png',
};

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const sha16 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > limit) { reject(new Error('too large')); req.destroy(); } });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

function create(ctx) {
  const dataDir = ctx.dataDir;
  const profiles = ctx.profiles;
  const keysFile = path.join(dataDir, 'web-keys.json');
  const usedFile = path.join(dataDir, 'web-used.jsonl');
  const auditFile = path.join(dataDir, 'web-access.jsonl');
  // the page's files, read once: they hold no data, every request for data goes through the session checks
  const files = Object.fromEntries(Object.keys(STATIC).map((f) => [f, fs.readFileSync(path.join(ctx.publicDir, f))]));
  const sessions = new Map(); // sid -> {s, r, p, nh, nm, by, exp}
  const used = new Map();     // nonce -> exp (unix s)
  const bad = new Map();      // ip -> count this hour
  let badHour = Math.floor(Date.now() / 3_600_000);
  let keys = { mtime: NaN, map: {} };

  // nonces used before a restart stay used until their token would have expired anyway
  {
    const now = Date.now() / 1000;
    let text = '';
    try { text = fs.readFileSync(usedFile, 'utf8'); } catch { /* none yet */ }
    for (const line of text.split('\n')) {
      try { const u = JSON.parse(line); if (u.exp > now) used.set(u.n, u.exp); } catch { /* skip */ }
    }
    fs.writeFileSync(usedFile, [...used].map(([n, exp]) => JSON.stringify({ n, exp }) + '\n').join(''));
  }

  function keyMap() {
    let mtime = -1;
    try { mtime = fs.statSync(keysFile).mtimeMs; } catch { /* none */ }
    if (mtime !== keys.mtime) {
      let map = {};
      if (mtime >= 0) {
        try { map = JSON.parse(fs.readFileSync(keysFile, 'utf8')) || {}; } catch (err) {
          console.warn(`[grimml] web-keys.json is not valid JSON (${err.message}): no web links work until it is fixed`);
        }
      }
      keys = { mtime, map };
    }
    return keys.map;
  }

  function tooManyBad(ip) {
    const h = Math.floor(Date.now() / 3_600_000);
    if (h !== badHour) { badHour = h; bad.clear(); }
    return (bad.get(ip) || 0) >= BAD_PER_HOUR;
  }
  const strike = (ip) => bad.set(ip, (bad.get(ip) || 0) + 1);

  function audit(entry) {
    fs.appendFile(auditFile, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n', () => {});
  }

  async function register(req, res) {
    const ip = visitorIp(req);
    if (tooManyBad(ip)) return ctx.json(res, 429, { error: 'too many tries' }, { 'Retry-After': '3600' });
    const server = String(req.headers['x-grimml-server'] || '').toLowerCase();
    let key;
    try { key = String(JSON.parse(await readBody(req, 1024)).key || '').toLowerCase(); } catch { key = ''; }
    if (!SERVER.test(server) || !KEY.test(key)) { strike(ip); return ctx.json(res, 400, { error: 'send X-GrimML-Server and {"key": "<64 hex>"}' }); }
    const map = keyMap();
    if (map[server] === key) return ctx.json(res, 200, { registered: true });
    if (map[server]) {
      strike(ip);
      return ctx.json(res, 409, { error: 'this server id already has a different web key (ask the receiver owner to reset it)' });
    }
    const next = { ...map, [server]: key };
    const tmp = `${keysFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 1));
    fs.renameSync(tmp, keysFile);
    console.log(`[grimml] web key registered for ${server.slice(0, 8)}`);
    ctx.json(res, 201, { registered: true });
  }

  // the token's claims, or a reason it is refused
  function verify(token) {
    const m = /^([A-Za-z0-9_-]{10,2000})\.([A-Za-z0-9_-]{43})$/.exec(String(token || ''));
    if (!m) return { error: 'not a GrimML link' };
    let c;
    try { c = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8')); } catch { return { error: 'not a GrimML link' }; }
    if (!c || c.v !== 1 || !SERVER.test(c.s) || (c.r !== 'player' && c.r !== 'server') || !NONCE.test(String(c.n))) {
      return { error: 'not a GrimML link' };
    }
    if (c.r === 'player' && !PLAYER.test(String(c.p))) return { error: 'not a GrimML link' };
    const key = keyMap()[c.s];
    if (!key) return { error: 'this server has no web key here yet (is telemetry on?)' };
    const want = crypto.createHmac('sha256', Buffer.from(key, 'hex')).update(m[1]).digest();
    const got = Buffer.from(m[2], 'base64url');
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return { error: 'this link was not made by that server' };
    const now = Math.floor(Date.now() / 1000);
    if (!Number.isFinite(c.iat) || !Number.isFinite(c.exp) || c.iat > now + CLOCK_SKEW
      || c.exp - c.iat > TOKEN_MAX_AGE || c.exp < now) {
      return { error: 'this link has expired: make a new one in game' };
    }
    if (used.has(c.n)) return { error: 'this link was already opened: make a new one in game' };
    return { claims: c };
  }

  async function session(req, res) {
    const ip = visitorIp(req);
    if (tooManyBad(ip)) return ctx.json(res, 429, { error: 'too many wrong links, try again later' }, { 'Retry-After': '3600' });
    let token;
    try { token = JSON.parse(await readBody(req, 8192)).token; } catch { token = ''; }
    const v = verify(token);
    if (v.error) { strike(ip); return ctx.json(res, 401, { error: v.error }); }
    const c = v.claims;
    const nowS = Date.now() / 1000;
    for (const [n, exp] of used) if (exp < nowS) used.delete(n); // expired tokens fail on their own
    used.set(c.n, c.exp);
    fs.appendFile(usedFile, JSON.stringify({ n: c.n, exp: c.exp }) + '\n', () => {});
    const s = { s: c.s, r: c.r, p: c.r === 'player' ? c.p : null,
      nh: HASH16.test(String(c.nh)) ? c.nh : null, nm: HASH16.test(String(c.nm)) ? c.nm : null,
      by: HASH16.test(String(c.by)) ? c.by : null, exp: Math.floor(Date.now() / 1000) + SESSION_S };
    audit({ server: c.s, scope: c.r, p: s.p, by: s.by });
    start(req, res, s);
  }

  // stores the session and sets its cookie
  function start(req, res, s) {
    const sid = crypto.randomBytes(32).toString('base64url');
    while (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
    sessions.set(sid, s);
    const secure = /https/i.test(String(req.headers['cf-visitor'] || req.headers['x-forwarded-proto'] || ''));
    ctx.json(res, 200, { ok: true }, {
      'Set-Cookie': `${COOKIE}=${sid}; Path=/grimml/v1/web; HttpOnly; SameSite=Strict; Max-Age=${SESSION_S}${secure ? '; Secure' : ''}`,
    });
  }

  // the admin panel, once it has checked the visitor: a server session for any server, marked as the admin's
  function openAdmin(req, res, server) {
    if (!SERVER.test(server)) return ctx.json(res, 400, { error: 'bad server id' });
    audit({ server, scope: 'server', p: null, by: 'admin' });
    start(req, res, { s: server, r: 'server', p: null, nh: null, nm: null, by: null, admin: true,
      exp: Math.floor(Date.now() / 1000) + SESSION_S });
  }

  function current(req) {
    const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([A-Za-z0-9_-]{43})`).exec(String(req.headers.cookie || ''));
    if (!m) return null;
    const s = sessions.get(m[1]);
    if (!s) return null;
    if (s.exp < Date.now() / 1000) { sessions.delete(m[1]); return null; }
    return { sid: m[1], ...s };
  }

  function logout(req, res) {
    const s = current(req);
    if (s) sessions.delete(s.sid);
    ctx.json(res, 200, { ok: true }, { 'Set-Cookie': `${COOKIE}=; Path=/grimml/v1/web; HttpOnly; SameSite=Strict; Max-Age=0` });
  }

  // the share of the sorted list below v, 0..1
  function below(sorted, v) {
    if (!sorted || !sorted.length || v == null) return null;
    let lo = 0; let hi = sorted.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < v) lo = mid + 1; else hi = mid; }
    return lo / sorted.length;
  }
  const median = (sorted) => (sorted && sorted.length ? sorted[Math.floor(sorted.length / 2)] : null);

  function playerData(s, p) {
    const prof = profiles.player(s.s, p);
    if (!prof) return null;
    const summary = profiles.summarise(prof, Math.floor(Date.now() / 1000));
    const co = profiles.cohort(s.s);
    const checks = {};
    for (const [c, v] of Object.entries(summary.checkMeans)) {
      checks[c] = { mean: v, p50: median(co.checks[c]), below: below(co.checks[c], v), n: (co.checks[c] || []).length };
    }
    const { days, hits, ...rest } = prof;
    const dayList = Object.entries(days).sort(([a], [b]) => a.localeCompare(b)).map(([d, x]) => {
      const means = {};
      for (const [c, v] of Object.entries(x.checks)) if (v.w > 0) means[c] = +(v.sum / v.w).toFixed(4);
      const st = {};
      for (const [k, v] of Object.entries(x.stats || {})) if (v.w > 0) st[k] = +(v.s / v.w).toFixed(4);
      for (const [k, v] of Object.entries(profilesLib.derive(x.x || {}, x.comboMax))) st[k] = v.mean;
      return { d, fights: x.fights, alerts: x.alerts, share: x.wWin > 0 ? +(x.wFlag / x.wWin).toFixed(4) : null, means, st };
    });
    // play-style numbers over the last 30 days, each against the server's other players
    const nowS = Math.floor(Date.now() / 1000);
    const play = profilesLib.style(prof, profilesLib.dayOf(nowS - profilesLib.WINDOW_DAYS * profilesLib.DAY_S));
    for (const [k, v] of Object.entries(play.stats)) {
      const list = co.stats[k];
      v.p50 = median(list); v.below = below(list, v.mean); v.n = (list || []).length;
    }
    // everything kept, for looking back: no comparison with other players (theirs is the last 30 days)
    const playAll = profilesLib.style(prof, '');
    return { ...rest, days: dayList, summary, play, playAll, cohort: { players: co.players, checks,
      share: { value: summary.share30, p50: median(co.share), below: below(co.share, summary.share30) } } };
  }

  function api(req, res, pathname, url) {
    const s = current(req);
    if (!s) return ctx.json(res, 401, { error: 'signed out: open a new link from in game' });
    if (pathname === '/grimml/v1/web/api/me') {
      return ctx.json(res, 200, { scope: s.r, server: s.s.slice(0, 8), p: s.p, nh: s.nh, nm: s.nm, exp: s.exp,
        admin: !!s.admin, processing: profiles.busy() });
    }
    if (pathname === '/grimml/v1/web/api/players') {
      if (s.r !== 'server') return ctx.json(res, 403, { error: 'this link only shows one player' });
      const list = Object.values(profiles.players(s.s));
      const rank = { banned: 0, cheat: 1, flagged: 2, review: 3, legit: 4, quiet: 5 };
      list.sort((a, b) => (rank[a.status] - rank[b.status]) || ((b.share30 || 0) - (a.share30 || 0)) || (b.last - a.last));
      return ctx.json(res, 200, { players: list.slice(0, 2000).map(({ checkMeans, ...x }) => x), total: list.length });
    }
    if (pathname === '/grimml/v1/web/api/player') {
      const p = String(url.searchParams.get('p') || (s.r === 'player' ? s.p : ''));
      if (!PLAYER.test(p)) return ctx.json(res, 400, { error: 'bad player' });
      if (s.r === 'player' && p !== s.p) return ctx.json(res, 403, { error: 'this link only shows one player' });
      const d = playerData(s, p);
      if (!d) return ctx.json(res, 404, { error: 'no telemetry for this player yet (only fights sent with telemetry show here)' });
      return ctx.json(res, 200, d);
    }
    return ctx.json(res, 404, { error: 'not found' });
  }

  function asset(req, res, name) {
    res.writeHead(200, { ...headers(STATIC[name]), 'Content-Length': files[name].length });
    res.end(req.method === 'HEAD' ? undefined : files[name]);
  }

  function headers(type) {
    return {
      'Content-Type': type,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; "
        + "img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    };
  }

  // true when it handled the request
  function handle(req, res, pathname) {
    if (pathname !== '/grimml/v1/web' && !pathname.startsWith('/grimml/v1/web/')) return false;
    const url = new URL(req.url, 'http://x');
    const name = pathname.slice('/grimml/v1/web/'.length);
    const get = req.method === 'GET' || req.method === 'HEAD';
    if ((pathname === '/grimml/v1/web' || pathname === '/grimml/v1/web/') && get) asset(req, res, 'index.html');
    else if (STATIC[name] && name !== 'index.html' && get) asset(req, res, name);
    else if (name === 'register' && req.method === 'POST') register(req, res).catch(() => ctx.json(res, 400, { error: 'bad request' }));
    else if (name === 'session' && req.method === 'POST') session(req, res).catch(() => ctx.json(res, 400, { error: 'bad request' }));
    else if (name === 'logout' && req.method === 'POST') logout(req, res);
    else if (name.startsWith('api/') && get) api(req, res, pathname, url);
    else ctx.json(res, 404, { error: 'not found' });
    return true;
  }

  return { handle, openAdmin };
}

module.exports = { create, sha16, b64u };
