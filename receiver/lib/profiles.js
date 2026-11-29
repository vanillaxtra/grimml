/*
 * Player profiles for the web pages (web.js): built from the uploads, one folder per server, one file per player.
 * Only ever keyed by the server id and the server's salted player hash, exactly as uploaded: no names, no UUIDs, and
 * nothing joins players across servers (each server salts its own hashes).
 *
 *   DATA_DIR/profiles/<server>/<p>.json     one player: totals, per check, per day (last 120), recent alerts/fights
 *   DATA_DIR/profiles/<server>/_index.json  one summary line per player, for the server list and the cohort numbers
 *   DATA_DIR/profiles/_done.txt             uploads already read (so a restart only reads new ones)
 *
 * Fights are a sample (every alerted and borderline fight, a matching number of quiet ones, a small random slice):
 * each fight line says the chance it had of being sent (keep), so shares are weighted by 1 / keep.
 * Uploads are read one at a time, off the request path; a profile can lag the game by one upload interval.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const readline = require('readline');

const SERVER = /^[0-9a-f]{32}$/;
const PLAYER = /^[0-9a-f]{16}$/;
const DAY_S = 86_400;
const KEEP_DAYS = 120;
const RECENT_ALERTS = 100;
const RECENT_FIGHTS = 40;
const RECENT_MARKS = 20;
const WINDOW_DAYS = 30; // the "now" numbers: last 30 days

function dayOf(t) {
  return new Date(t * 1000).toISOString().slice(0, 10);
}

function writeAtomic(file, text) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function blank(p, t) {
  return { p, first: t, last: t, fights: 0, windows: 0, flagged: 0, w: 0, wWin: 0, wFlag: 0,
    checks: {}, days: {}, alerts: [], fightsRecent: [], labels: [], bans: [] };
}

function check(obj, name) {
  return obj[name] || (obj[name] = { sum: 0, w: 0, max: 0, alerts: 0, maxConf: 0 });
}

function day(prof, t) {
  const d = dayOf(t);
  return prof.days[d] || (prof.days[d] = { w: 0, wWin: 0, wFlag: 0, fights: 0, alerts: 0, checks: {} });
}

// the numbers the list, the header and the cohort use; "now" = last WINDOW_DAYS days
function summarise(prof, nowS) {
  const from = dayOf(nowS - WINDOW_DAYS * DAY_S);
  let wWin = 0; let wFlag = 0; let alerts = 0; let fights = 0;
  const means = {};
  for (const [d, x] of Object.entries(prof.days)) {
    if (d < from) continue;
    wWin += x.wWin; wFlag += x.wFlag; alerts += x.alerts; fights += x.fights;
    for (const [c, v] of Object.entries(x.checks)) {
      const m = means[c] || (means[c] = { sum: 0, w: 0 });
      m.sum += v.sum; m.w += v.w;
    }
  }
  const checkMeans = {};
  for (const [c, m] of Object.entries(means)) if (m.w > 0) checkMeans[c] = +(m.sum / m.w).toFixed(4);
  const label = prof.labels.length ? prof.labels[prof.labels.length - 1] : null;
  const share = wWin > 0 ? wFlag / wWin : null;
  let top = null;
  for (const [c, v] of Object.entries(checkMeans)) if (!top || v > top.mean) top = { check: c, mean: v };
  return {
    p: prof.p, first: prof.first, last: prof.last, fights: prof.fights, alertsTotal: prof.alerts.length,
    fights30: fights, alerts30: alerts, share30: share == null ? null : +share.toFixed(4), checkMeans, top,
    label: label ? { label: label.label, kind: label.kind || null, t: label.t } : null,
    banned: prof.bans.length > 0, status: status(label, prof.bans.length > 0, alerts, share),
  };
}

// a word for the list; never "clean": quiet only means nothing was flagged in what was sampled
function status(label, banned, alerts30, share) {
  if (banned) return 'banned';
  if (label && label.label === 'cheat') return 'cheat';
  if (alerts30 > 0 && share != null && share >= 0.2) return 'flagged';
  if (alerts30 > 0) return 'review';
  if (label && label.label === 'legit') return 'legit';
  return 'quiet';
}

function create({ dataDir, log = console.log }) {
  const root = path.join(dataDir, 'profiles');
  fs.mkdirSync(root, { recursive: true });
  const doneFile = path.join(root, '_done.txt');
  const done = new Set(fs.existsSync(doneFile) ? fs.readFileSync(doneFile, 'utf8').split('\n').filter(Boolean) : []);
  const queue = [];
  let running = false;

  function serverDir(server) {
    if (!SERVER.test(server)) throw new Error('bad server id');
    return path.join(root, server);
  }

  // reads one stored upload (path relative to dataDir, as in index.jsonl) into the profiles
  async function ingestFile(rel) {
    const m = /^\d{4}-\d{2}-\d{2}\/([0-9a-f]{32})-\d+-[0-9a-f]{8}\.jsonl\.gz$/.exec(rel);
    if (!m) return;
    const server = m[1];
    const file = path.join(dataDir, ...rel.split('/'));
    if (!fs.existsSync(file)) return;
    const dir = serverDir(server);
    fs.mkdirSync(dir, { recursive: true });
    const touched = new Map(); // p -> profile
    const get = (p, t) => {
      if (!touched.has(p)) touched.set(p, readJson(path.join(dir, `${p}.json`), null) || blank(p, t));
      return touched.get(p);
    };
    const lines = readline.createInterface({ input: fs.createReadStream(file).pipe(zlib.createGunzip()), crlfDelay: Infinity });
    let first = true;
    for await (const line of lines) {
      if (first) { first = false; continue; } // header
      if (!line) continue;
      let o;
      try { o = JSON.parse(line); } catch { continue; }
      if (!o || typeof o.p !== 'string' || !PLAYER.test(o.p) || !Number.isFinite(o.t)) continue;
      if (o.type === 'window') continue; // per-window features: training data, not needed for profiles
      const prof = get(o.p, o.t);
      prof.first = Math.min(prof.first, o.t);
      prof.last = Math.max(prof.last, o.end || o.t);
      if (o.type === 'fight') addFight(prof, o);
      else if (o.type === 'alert') addAlert(prof, o);
      else if (o.type === 'label' && (o.label === 'cheat' || o.label === 'legit')) {
        prof.labels.push({ t: o.t, label: o.label, kind: typeof o.kind === 'string' ? o.kind.slice(0, 20) : null });
        prof.labels = prof.labels.slice(-RECENT_MARKS);
      } else if (o.type === 'ban') {
        prof.bans.push({ t: o.t, how: String(o.how || '').slice(0, 20) });
        prof.bans = prof.bans.slice(-RECENT_MARKS);
      }
    }
    const nowS = Math.floor(Date.now() / 1000);
    const cut = dayOf(nowS - KEEP_DAYS * DAY_S);
    const indexFile = path.join(dir, '_index.json');
    const index = readJson(indexFile, {});
    for (const [p, prof] of touched) {
      for (const d of Object.keys(prof.days)) if (d < cut) delete prof.days[d];
      writeAtomic(path.join(dir, `${p}.json`), JSON.stringify(prof));
      index[p] = summarise(prof, nowS);
    }
    writeAtomic(indexFile, JSON.stringify(index));
    return touched.size;
  }

  function addFight(prof, o) {
    const keep = Number(o.keep) > 0 ? Math.min(1, Number(o.keep)) : 1;
    const wt = 1 / keep;
    const windows = Math.max(0, Number(o.windows) || 0);
    const flagged = Math.max(0, Math.min(windows, Number(o.flagged) || 0));
    prof.fights++; prof.windows += windows; prof.flagged += flagged;
    prof.w += wt; prof.wWin += windows * wt; prof.wFlag += flagged * wt;
    const d = day(prof, o.t);
    d.fights++; d.w += wt; d.wWin += windows * wt; d.wFlag += flagged * wt;
    const max = o.max && typeof o.max === 'object' ? o.max : {};
    for (const [c, v] of Object.entries(max)) {
      if (!/^[A-Za-z0-9_]{1,40}$/.test(c) || !Number.isFinite(v)) continue;
      const a = check(prof.checks, c); a.sum += v * wt; a.w += wt; a.max = Math.max(a.max, v);
      const b = d.checks[c] || (d.checks[c] = { sum: 0, w: 0 }); b.sum += v * wt; b.w += wt;
    }
    prof.fightsRecent.push({ t: o.t, end: o.end || o.t, windows, flagged, band: String(o.band || ''),
      max, label: o.label || null, banned: o.banned === true });
    prof.fightsRecent.sort((x, y) => x.t - y.t);
    prof.fightsRecent = prof.fightsRecent.slice(-RECENT_FIGHTS);
  }

  function addAlert(prof, o) {
    const c = String(o.check || '').slice(0, 40);
    if (!c) return;
    const conf = Number.isFinite(o.conf) ? o.conf : 0;
    const a = check(prof.checks, c); a.alerts++; a.maxConf = Math.max(a.maxConf, conf);
    day(prof, o.t).alerts++;
    prof.alerts.push({ t: o.t, check: c, conf, flagged: o.flagged ?? null, windows: o.windows ?? null });
    prof.alerts.sort((x, y) => x.t - y.t);
    prof.alerts = prof.alerts.slice(-RECENT_ALERTS);
  }

  async function pump() {
    if (running) return;
    running = true;
    while (queue.length) {
      const rel = queue.shift();
      if (done.has(rel)) continue;
      try {
        await ingestFile(rel);
      } catch (err) {
        log(`[grimml] profiles: could not read ${rel}: ${err.message}`);
      }
      done.add(rel);
      fs.appendFileSync(doneFile, rel + '\n');
    }
    running = false;
  }

  // a stored upload: read it into the profiles soon (in order, one at a time)
  function add(rel) {
    if (!done.has(rel)) { queue.push(rel); pump(); }
  }

  // at start: every listed upload not read yet
  function backfill() {
    let text = '';
    try { text = fs.readFileSync(path.join(dataDir, 'index.jsonl'), 'utf8'); } catch { return 0; }
    let n = 0;
    for (const line of text.split('\n')) {
      try { const u = JSON.parse(line); if (u.file && !done.has(u.file)) { queue.push(u.file); n++; } } catch { /* skip */ }
    }
    if (n) log(`[grimml] profiles: reading ${n} stored upload${n === 1 ? '' : 's'}`);
    pump();
    return n;
  }

  // one player's whole profile, or null
  function player(server, p) {
    if (!SERVER.test(server) || !PLAYER.test(p)) return null;
    return readJson(path.join(serverDir(server), `${p}.json`), null);
  }

  // every player's summary on one server
  function players(server) {
    if (!SERVER.test(server)) return {};
    return readJson(path.join(serverDir(server), '_index.json'), {});
  }

  // where a value sits among the server's players: p50 and the share of players below it, per check (last 30 days)
  function cohort(server) {
    const all = Object.values(players(server));
    const per = {};
    const shares = [];
    for (const s of all) {
      if (s.share30 != null) shares.push(s.share30);
      for (const [c, v] of Object.entries(s.checkMeans || {})) (per[c] || (per[c] = [])).push(v);
    }
    const sorted = (a) => a.sort((x, y) => x - y);
    const out = { players: all.length, share: sorted(shares), checks: {} };
    for (const [c, a] of Object.entries(per)) out.checks[c] = sorted(a);
    return out;
  }

  function busy() {
    return running || queue.length > 0;
  }

  // every server that has profiles
  function servers() {
    try {
      return fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && SERVER.test(d.name)).map((d) => d.name);
    } catch {
      return [];
    }
  }

  // players on any server whose id starts with prefix (4-16 hex), most recent first, at most max
  function find(prefix, max) {
    const q = String(prefix).toLowerCase();
    if (!/^[0-9a-f]{4,16}$/.test(q)) return [];
    const out = [];
    for (const server of servers()) {
      for (const [p, s] of Object.entries(players(server))) {
        if (p.startsWith(q)) out.push({ server, p, status: s.status, share30: s.share30, alerts30: s.alerts30, last: s.last });
      }
    }
    return out.sort((a, b) => b.last - a.last).slice(0, max);
  }

  return { add, backfill, player, players, servers, find, cohort, summarise, busy, ingestFile };
}

module.exports = { create, summarise, PLAYER, SERVER };
