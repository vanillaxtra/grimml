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
 *
 * Window lines (one per scored 10 s window of a sent fight) add the play-style numbers in STATS (crosshair-to-hit
 * time, on-target hits, CPS, click rhythm, ...), two histograms, and where the crosshair sat on the opponent (the
 * plugin's aim zones: "z" a 10 x 20 grid of every tick near an opponent, 9 cm cells, plus an "off the grid" bin,
 * weighted by their fight's 1 / keep like everything else; "hp" every hit's exact x,y in cm, kept as the player's
 * last HITS hits).
 * Newer plugins add a play-style block (PlayStyle and PvpLog in the plugin): "x" sums and counts by name (SUMS; each
 * window counts only what is new since the player's previous window, so they add up), histograms "ts" turn speed,
 * "gl"/"gr" left/right click gaps, "hb" hotbar slots picked, "hl" the hotbar layout and "sens" [percent, fit]. DERIVED
 * turns the sums into the numbers the page shows, next to the STATS ones.
 * When VERSION changes, every profile is rebuilt from the stored uploads at start.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const readline = require('readline');

const SERVER = /^[0-9a-f]{32}$/;
const PLAYER = /^[0-9a-f]{16}$/;
const DAY_S = 86_400;
// days kept per player: PROFILE_KEEP_DAYS, 0 (the default) = for ever, so old profiles can still be looked at
const KEEP_DAYS = Math.max(0, Number(process.env.PROFILE_KEEP_DAYS) || 0);
const RECENT_ALERTS = 100;
const RECENT_FIGHTS = 40;
const RECENT_MARKS = 20;
const WINDOW_DAYS = 30; // the "now" numbers: last 30 days
const VERSION = '5';    // bump to rebuild every profile from the uploads (new fields read from old uploads)
const ZONES = 201;      // 10 x 20 grid + off the grid (Schema4Features.aimZones in the plugin)
const HITS = 3000;      // exact hit positions kept per player

// play-style numbers from the window features: [feature, multiplier] (ticks become ms)
const STATS = {
  reactMs: ['trig_entry_to_click_ticks_mean', 50],   // crosshair on the opponent -> the hit
  reactSdMs: ['trig_entry_to_click_ticks_std', 50],  // how much that varies inside a window
  onTarget: ['trig_on_target_frac', 1],              // hits with the crosshair on the hitbox
  aimErr: ['aim_err_yaw_abs_median', 1],             // degrees off the opponent's centre, sideways
  aimErrPitch: ['aim_err_pitch_abs_mean', 1],        // degrees off the centre, up/down
  trackLagMs: ['aim_track_lag_ticks', 50],           // how far the aim trails a moving opponent
  pull: ['aim_pull_share', 1],                       // turns that move toward the opponent
  cps: ['cps', 1],
  clickCv: ['click_gap_cv', 1],                      // spread of the gaps between clicks / their mean
  doubleClick: ['click_double_frac', 1],
  inHurt: ['trig_click_in_hurt_frac', 1],            // clicks while the opponent can't take damage
  wtap: ['wtap_rate', 1],
  wtapMs: ['wtap_reaction_ms_mean', 1],
  jumpReset: ['jr_reset_rate', 1],
  snap: ['yaw_snap_rate', 1],
  flick: ['flick_snap_frac', 1],
  pingMs: ['bt_rtt_mean', 1],
  crystalMs: ['crystal_break_ms_mean', 1],
  shieldMs: ['shield_axe_reaction_ms_mean', 1],
};
// the play-style block's sums and counts (names the plugin sends)
const SUMS = new Set(['flkN', 'flkOver', 'flkUnder', 'flkOn', 'flkEnd', 'jitS', 'jitN', 'acqN', 'mcS', 'swS', 'swN',
  'preN', 'preOn', 'preErrS', 'strS', 'fightT', 'holdS', 'holdN', 'cw', 'ccw', 'distS', 'distN', 'hdS', 'hdN', 'kbN',
  'jrS', 'jrN', 'wtS', 'wtN', 'swapN', 'keyN', 'scrollN', 'offN', 'lN', 'rN',
  'dmgOut', 'dmgIn', 'hitsOut', 'kills', 'deaths', 'hitsToKill', 'firstN', 'firstWon', 'comboS', 'comboN', 'pops',
  'retotS', 'retotN', 'retotMiss', 'pearlN', 'pearlHurtS', 'pearlHurtN', 'gapN', 'gapHpS', 'gapHurtS', 'gapHurtN',
  // crosshair -> hit with the opponent within 3 blocks: ms sum, squares, hits, and a 50 ms histogram r3h0..r3h15
  'r3S', 'r3Q', 'r3N', ...Array.from({ length: 16 }, (_, i) => 'r3h' + i)]);
// shown numbers from the sums: [top, bottom, multiplier]; bottom can be a list (added up)
const DERIVED = {
  // crosshair on the opponent within 3 blocks -> the hit. Replaces the model feature's number (which counts from the
  // crosshair landing at any distance) wherever a plugin sends it; older plugins keep the feature's.
  reactMs: ['r3S', 'r3N', 1],
  flickOver: ['flkOver', 'flkN', 1],          // flicks that went past the opponent
  flickUnder: ['flkUnder', 'flkN', 1],        // flicks that stopped short
  flickEnd: ['flkEnd', 'flkN', 1],            // where flicks stop, degrees (+ past, - short)
  jitter: ['jitS', 'jitN', 1],                // change of turn speed while on the opponent, degrees a tick
  microCorr: ['mcS', 'acqN', 1],              // direction changes in the half second after landing on them
  switchMs: ['swS', 'swN', 1],                // last hit on one opponent -> first hit on the next
  preAim: ['preOn', 'preN', 1],               // already within 10 degrees when an opponent came within 6 blocks
  preErr: ['preErrS', 'preN', 1],
  strafeHz: ['strS', 'fightT', 1],            // left <-> right strafe switches a second
  strafeHoldMs: ['holdS', 'holdN', 1],
  clockwise: ['cw', ['cw', 'ccw'], 1],        // circling the opponent clockwise (seen from above)
  fightDist: ['distS', 'distN', 1],           // blocks to the opponent while fighting
  hitDist: ['hdS', 'hdN', 1],                 // blocks to the opponent when hitting
  jumpResetMs: ['jrS', 'jrN', 1],             // knockback -> jump
  jumpResetShare: ['jrN', 'kbN', 1],
  wtapLenMs: ['wtS', 'wtN', 1],               // forward released -> pressed again
  keyShare: ['keyN', 'swapN', 1],             // hotbar changes by number key (2+ slots)
  scrollShare: ['scrollN', 'swapN', 1],
  offhandPerMin: ['offN', 'fightT', 60],
  leftCps: ['lN', 'fightT', 1],
  rightCps: ['rN', 'fightT', 1],              // right clicks (blocks, webs, items) a second while fighting
  combo: ['comboS', 'comboN', 1],             // hits in a row before the opponent hits back
  hitsPerKill: ['hitsToKill', 'kills', 1],
  firstHitWin: ['firstWon', 'firstN', 1],     // won the fights they opened
  dmgRatio: ['dmgOut', 'dmgIn', 1],
  kd: ['kills', 'deaths', 1],
  retotemMs: ['retotS', 'retotN', 1],         // off-hand totem popped -> a new one there
  retotemMiss: ['retotMiss', ['retotN', 'retotMiss'], 1],
  pearlHurtMs: ['pearlHurtS', 'pearlHurtN', 1], // hurt -> pearl
  gappleHp: ['gapHpS', 'gapN', 1],            // hearts when eating a golden apple
  gappleHurtMs: ['gapHurtS', 'gapHurtN', 1],
};
const TS_BINS = 10;   // turn speed a tick: <0.1, 0.1-0.2, ... doubling, 25.6+ degrees
const GAP_BINS = 20;  // click gaps, 25 ms bins
const SENS_BINS = 401; // 0..200% in 0.5% steps
const LAYOUTS = 30;   // hotbar layouts kept per day
const REACT_BINS = 16; // 0..15+ ticks (50 ms each)
const CPS_BINS = 21;   // 0..20+
// window stats also shown per fight in the recent-fights table (their mean over the fight's windows)
const FIGHT_STATS = ['reactMs', 'onTarget', 'cps', 'snap', 'flick', 'shieldMs'];
// derived per-fight numbers for the recent-fights table (reactMs here is the 3-block one and wins over the feature's)
const FIGHT_DERIVED = ['reactMs', 'combo', 'dmgRatio', 'switchMs', 'flickOver'];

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
    checks: {}, days: {}, alerts: [], fightsRecent: [], labels: [], bans: [], hits: [] };
}

function check(obj, name) {
  return obj[name] || (obj[name] = { sum: 0, w: 0, max: 0, alerts: 0, maxConf: 0 });
}

function day(prof, t) {
  const d = dayOf(t);
  const x = prof.days[d] || (prof.days[d] = { w: 0, wWin: 0, wFlag: 0, fights: 0, alerts: 0, checks: {} });
  return x;
}

function addTo(arr, len, i, v) {
  if (!arr) arr = new Array(len).fill(0);
  arr[i] += v;
  return arr;
}

// one window's play-style numbers into its day (wt = 1 / keep of its fight)
function addWindow(prof, t, wt, vals, z, hp, ps) {
  const d = day(prof, t);
  if (ps) addStyle(d, wt, ps);
  d.stats = d.stats || {};
  for (const [k, v] of Object.entries(vals)) {
    const s = d.stats[k] || (d.stats[k] = { w: 0, s: 0, q: 0 });
    s.w += wt; s.s += v * wt; s.q += v * v * wt;
  }
  if (vals.reactMs != null) d.react = addTo(d.react, REACT_BINS, Math.min(REACT_BINS - 1, Math.round(vals.reactMs / 50)), wt);
  if (vals.cps != null) d.cpsH = addTo(d.cpsH, CPS_BINS, Math.min(CPS_BINS - 1, Math.max(0, Math.round(vals.cps))), wt);
  if (z) for (let i = 0; i < ZONES; i++) d.z = addTo(d.z, ZONES, i, z[i] * wt);
  if (hp) {
    prof.hits = prof.hits || [];
    for (let i = 0; i + 1 < hp.length; i += 2) prof.hits.push([t, hp[i], hp[i + 1]]);
  }
}

// an "fsum" line (a fight the plugin did not send in full, its windows added together) into its day; col maps a
// stat to its feature index. Returns the per-fight numbers for the recent-fights table.
function addSum(prof, o, col) {
  const d = day(prof, o.t);
  const nums = (a, len) => (Array.isArray(a) && (len == null || a.length === len) && a.every((v) => Number.isFinite(v)) ? a : null);
  const ints = (a, len) => (nums(a, len) && a.every((v) => Number.isInteger(v) && v >= 0) ? a : null);
  const fs = nums(o.fs); const fq = nums(o.fq); const fn = ints(o.fn);
  const st = {};
  if (fs && fq && fn && fs.length === fq.length && fs.length === fn.length) {
    d.stats = d.stats || {};
    for (const [k, i] of Object.entries(col)) {
      const n = fn[i];
      if (!(i < fs.length) || !n) continue;
      const mul = STATS[k][1];
      const a = d.stats[k] || (d.stats[k] = { w: 0, s: 0, q: 0 });
      a.w += n; a.s += fs[i] * mul; a.q += fq[i] * mul * mul;
      if (FIGHT_STATS.includes(k)) st[k] = round((fs[i] * mul) / n);
    }
  }
  const rh = ints(o.rh, REACT_BINS); if (rh) for (let i = 0; i < REACT_BINS; i++) d.react = addTo(d.react, REACT_BINS, i, rh[i]);
  const ch = ints(o.ch, CPS_BINS); if (ch) for (let i = 0; i < CPS_BINS; i++) d.cpsH = addTo(d.cpsH, CPS_BINS, i, ch[i]);
  const z = ints(o.z, ZONES); if (z) for (let i = 0; i < ZONES; i++) d.z = addTo(d.z, ZONES, i, z[i]);
  if (Array.isArray(o.hp) && o.hp.length % 2 === 0 && o.hp.length <= 400 && o.hp.every((v) => Number.isInteger(v) && Math.abs(v) <= 300)) {
    prof.hits = prof.hits || [];
    for (let i = 0; i + 1 < o.hp.length; i += 2) prof.hits.push([o.t, o.hp[i], o.hp[i + 1]]);
  }
  // play style: the same checks as a window's, layouts and sensitivity estimates one by one
  const ps = readStyle({ x: o.x, ts: o.ts, gl: o.gl, gr: o.gr, hb: o.hb }) || {};
  if (ps.x || ps.ts || ps.gl || ps.gr || ps.hb) addStyle(d, 1, ps);
  if (Array.isArray(o.hls)) {
    for (const l of o.hls.slice(0, 3)) {
      if (!Array.isArray(l) || l.length !== 10) continue;
      const hl = ints(l.slice(0, 9), 9); const n = l[9];
      if (hl && hl.every((v) => v <= 63) && Number.isInteger(n) && n > 0) {
        const key = hl.join(',');
        d.hl = d.hl || {};
        if (d.hl[key] != null || Object.keys(d.hl).length < LAYOUTS) d.hl[key] = (d.hl[key] || 0) + n;
      }
    }
  }
  if (Array.isArray(o.sv)) {
    for (const v of o.sv.slice(0, 60)) if (Number.isFinite(v) && v >= 0 && v <= 200) d.sens = addTo(d.sens, SENS_BINS, Math.round(v * 2), 1);
  }
  const x = ps.x || {};
  for (const [k, v] of Object.entries(derive(x))) if (FIGHT_DERIVED.includes(k)) st[k] = v.mean;
  if (x.kills) st.kills = x.kills;
  if (x.deaths) st.deaths = x.deaths;
  return st;
}

// the play-style block of one window into its day
function addStyle(d, wt, ps) {
  if (ps.x) {
    d.x = d.x || {};
    for (const [k, v] of Object.entries(ps.x)) d.x[k] = (d.x[k] || 0) + v * wt;
    if (ps.comboMax) d.comboMax = Math.max(d.comboMax || 0, ps.comboMax);
  }
  for (const [k, len] of [['ts', TS_BINS], ['gl', GAP_BINS], ['gr', GAP_BINS], ['hb', 9]]) {
    if (ps[k]) for (let i = 0; i < len; i++) d[k] = addTo(d[k], len, i, ps[k][i] * wt);
  }
  if (ps.hl) {
    const key = ps.hl.join(',');
    d.hl = d.hl || {};
    if (d.hl[key] != null || Object.keys(d.hl).length < LAYOUTS) d.hl[key] = (d.hl[key] || 0) + wt;
  }
  if (ps.sens) d.sens = addTo(d.sens, SENS_BINS, Math.round(ps.sens[0] * 2), wt);
}

// a window's play-style block, checked: only known names and sane numbers
function readStyle(o) {
  const ps = {};
  let any = false;
  if (o.x && typeof o.x === 'object' && !Array.isArray(o.x)) {
    const x = {};
    for (const [k, v] of Object.entries(o.x)) {
      if (SUMS.has(k) && Number.isFinite(v) && Math.abs(v) < 1e7) x[k] = v;
    }
    if (Number.isFinite(o.x.comboMax) && o.x.comboMax > 0 && o.x.comboMax < 1000) ps.comboMax = o.x.comboMax;
    if (Object.keys(x).length) { ps.x = x; any = true; }
  }
  const ints = (a, len, max) => (Array.isArray(a) && a.length === len && a.every((v) => Number.isInteger(v) && v >= 0 && v <= max) ? a : null);
  for (const [k, len] of [['ts', TS_BINS], ['gl', GAP_BINS], ['gr', GAP_BINS], ['hb', 9]]) {
    const a = ints(o[k], len, 100000);
    if (a) { ps[k] = a; any = true; }
  }
  const hl = ints(o.hl, 9, 63);
  if (hl) { ps.hl = hl; any = true; }
  if (Array.isArray(o.sens) && o.sens.length === 2 && Number.isFinite(o.sens[0]) && Number.isFinite(o.sens[1])
    && o.sens[0] >= 0 && o.sens[0] <= 200 && o.sens[1] >= 0.8 && o.sens[1] <= 1) { ps.sens = o.sens; any = true; }
  return any ? ps : null;
}

const round = (v, n = 4) => (v == null ? null : +v.toFixed(n));

// the shown numbers from summed play-style sums
function derive(x, comboMax) {
  const out = {};
  const get = (k) => (Array.isArray(k) ? k.reduce((s, j) => s + (x[j] || 0), 0) : x[k] || 0);
  for (const [k, [top, bottom, mul]] of Object.entries(DERIVED)) {
    const b = get(bottom);
    if (b > 0) out[k] = { mean: round((get(top) / b) * mul), sd: null, w: round(b, 1) };
  }
  if (comboMax) out.comboMax = { mean: comboMax, sd: null, w: 1 };
  return out;
}

// the play-style numbers over days from..: per stat mean and spread across windows, the histograms and zone grids
function style(prof, from) {
  const acc = {};
  let react = null; let cpsH = null; let z = null;
  let y = null; let comboMax = 0; let ts = null; let gl = null; let gr = null; let hb = null; let sens = null;
  const layouts = {};
  const sensDays = {};
  const sum = (a, b, len) => { if (!b) return a; a = a || new Array(len).fill(0); for (let i = 0; i < len; i++) a[i] += b[i]; return a; };
  for (const [d, x] of Object.entries(prof.days)) {
    if (d < from) continue;
    for (const [k, s] of Object.entries(x.stats || {})) {
      const a = acc[k] || (acc[k] = { w: 0, s: 0, q: 0 });
      a.w += s.w; a.s += s.s; a.q += s.q;
    }
    react = sum(react, x.react, REACT_BINS); cpsH = sum(cpsH, x.cpsH, CPS_BINS);
    z = sum(z, x.z, ZONES);
    if (x.x) { y = y || {}; for (const [k, v] of Object.entries(x.x)) y[k] = (y[k] || 0) + v; }
    comboMax = Math.max(comboMax, x.comboMax || 0);
    ts = sum(ts, x.ts, TS_BINS); gl = sum(gl, x.gl, GAP_BINS); gr = sum(gr, x.gr, GAP_BINS); hb = sum(hb, x.hb, 9);
    sens = sum(sens, x.sens, SENS_BINS);
    for (const [k, v] of Object.entries(x.hl || {})) layouts[k] = (layouts[k] || 0) + v;
    if (x.sens) sensDays[d] = sensMode(x.sens).pct;
  }
  const stats = {};
  for (const [k, a] of Object.entries(acc)) {
    if (a.w <= 0) continue;
    const mean = a.s / a.w;
    stats[k] = { mean: round(mean), sd: round(Math.sqrt(Math.max(0, a.q / a.w - mean * mean))), w: round(a.w, 1) };
  }
  Object.assign(stats, derive(y || {}, comboMax));
  // crosshair -> hit within 3 blocks: per-hit spread and histogram, in place of the per-window feature's
  if (y && y.r3N > 0) {
    const m = y.r3S / y.r3N;
    stats.reactMs.sd = round(Math.sqrt(Math.max(0, (y.r3Q || 0) / y.r3N - m * m)));
    react = Array.from({ length: REACT_BINS }, (_, i) => y['r3h' + i] || 0);
  }
  const r = (arr) => (arr ? arr.map((v) => round(v, 2)) : null);
  const hits = (prof.hits || []).filter(([t]) => dayOf(t) >= from).map(([, hx, hy]) => [hx, hy]);
  const layout = Object.entries(layouts).sort((a, b) => b[1] - a[1]).slice(0, 3)
    .map(([k, v]) => ({ slots: k.split(',').map(Number), w: round(v, 1) }));
  // sensitivity: the most common estimate, how much of the estimates sit within 1% of it, and per day
  let sensOut = null;
  if (sens) {
    const m = sensMode(sens);
    const all = sens.reduce((s, v) => s + v, 0);
    let near = 0;
    for (let i = Math.max(0, m.i - 2); i <= Math.min(SENS_BINS - 1, m.i + 2); i++) near += sens[i];
    sensOut = { pct: m.pct, share: round(near / all, 3), windows: round(all, 1), days: sensDays,
      bins: trimBins(sens) };
  }
  return { stats, react: r(react), react3: !!(y && y.r3N > 0), cps: r(cpsH), z: r(z), hits, turn: r(ts), gapL: r(gl), gapR: r(gr), slots: r(hb),
    layout, sens: sensOut };
}

function sensMode(bins) {
  let i = 0;
  for (let j = 1; j < bins.length; j++) if (bins[j] > bins[i]) i = j;
  return { i, pct: i / 2 };
}

// the non-empty part of the sensitivity histogram: {from (percent), step 0.5, counts}
function trimBins(bins) {
  let a = 0; let b = bins.length - 1;
  while (a < b && !bins[a]) a++;
  while (b > a && !bins[b]) b--;
  return { from: a / 2, counts: bins.slice(a, b + 1).map((v) => round(v, 2)) };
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
  const statMeans = {};
  for (const [k, v] of Object.entries(style(prof, from).stats)) statMeans[k] = v.mean;
  const label = prof.labels.length ? prof.labels[prof.labels.length - 1] : null;
  const share = wWin > 0 ? wFlag / wWin : null;
  let top = null;
  for (const [c, v] of Object.entries(checkMeans)) if (!top || v > top.mean) top = { check: c, mean: v };
  return {
    p: prof.p, first: prof.first, last: prof.last, fights: prof.fights, alertsTotal: prof.alerts.length,
    fights30: fights, alerts30: alerts, share30: share == null ? null : +share.toFixed(4), checkMeans, statMeans, top,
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
  const versionFile = path.join(root, '_version');
  let had = null;
  try { had = fs.readFileSync(versionFile, 'utf8').trim(); } catch { /* none */ }
  if (had !== VERSION && fs.existsSync(root)) {
    // profiles are only ever built from the uploads, so starting over loses nothing
    log(`[grimml] profiles: rebuilding every profile from the uploads (format ${had || 1} -> ${VERSION})`);
    fs.rmSync(root, { recursive: true, force: true });
  }
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(versionFile, VERSION);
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
    let col = {};          // stat -> index in a window's f array, from the header's feature names
    const keep = new Map(); // fight g -> keep, for the windows
    const windows = [];     // read after every fight line is known
    const fightRefs = new Map(); // fight g -> its recent-fights entry
    for await (const line of lines) {
      if (!line) continue;
      let o;
      try { o = JSON.parse(line); } catch { continue; }
      if (first) {
        first = false;
        if (o && o.type === 'header') {
          const names = Array.isArray(o.features) ? o.features : [];
          for (const [k, [f]] of Object.entries(STATS)) { const i = names.indexOf(f); if (i >= 0) col[k] = i; }
          continue;
        }
      }
      if (!o || typeof o.p !== 'string' || !PLAYER.test(o.p) || !Number.isFinite(o.t)) continue;
      if (o.type === 'window') {
        const vals = {};
        if (Array.isArray(o.f)) {
          for (const [k, i] of Object.entries(col)) {
            const v = o.f[i];
            if (Number.isFinite(v)) vals[k] = v * STATS[k][1];
          }
        }
        const zone = (a) => (Array.isArray(a) && a.length === ZONES && a.every((v) => Number.isInteger(v) && v >= 0) ? a : null);
        const points = (a) => (Array.isArray(a) && a.length % 2 === 0 && a.length <= 400
          && a.every((v) => Number.isInteger(v) && Math.abs(v) <= 300) ? a : null);
        windows.push({ p: o.p, t: o.t, g: o.g, vals, z: zone(o.z), hp: points(o.hp), ps: readStyle(o) });
        continue;
      }
      if (o.type === 'fight' && o.g != null) keep.set(o.g, o.all === true ? 1 : Number(o.keep) > 0 ? Math.min(1, Number(o.keep)) : 1);
      const prof = get(o.p, o.t);
      prof.first = Math.min(prof.first, o.t);
      prof.last = Math.max(prof.last, o.end || o.t);
      if (o.type === 'fight') { const f = addFight(prof, o); if (o.g != null) fightRefs.set(o.g, f); }
      else if (o.type === 'fsum') { const f = addFight(prof, { ...o, all: true }); f.st = addSum(prof, o, col); f.sum = true; }
      else if (o.type === 'alert') addAlert(prof, o);
      else if (o.type === 'label' && (o.label === 'cheat' || o.label === 'legit')) {
        prof.labels.push({ t: o.t, label: o.label, kind: typeof o.kind === 'string' ? o.kind.slice(0, 20) : null });
        prof.labels = prof.labels.slice(-RECENT_MARKS);
      } else if (o.type === 'ban') {
        prof.bans.push({ t: o.t, how: String(o.how || '').slice(0, 20) });
        prof.bans = prof.bans.slice(-RECENT_MARKS);
      }
    }
    const perFight = new Map(); // g -> per-fight sums for the recent-fights table
    for (const w of windows) {
      addWindow(get(w.p, w.t), w.t, 1 / (keep.get(w.g) || 1), w.vals, w.z, w.hp, w.ps);
      const pf = perFight.get(w.g) || (perFight.set(w.g, { n: {}, s: {}, x: {} }), perFight.get(w.g));
      for (const k of FIGHT_STATS) {
        if (w.vals[k] != null) { pf.s[k] = (pf.s[k] || 0) + w.vals[k]; pf.n[k] = (pf.n[k] || 0) + 1; }
      }
      if (w.ps && w.ps.x) for (const [k, v] of Object.entries(w.ps.x)) pf.x[k] = (pf.x[k] || 0) + v;
    }
    for (const [g, pf] of perFight) {
      const f = fightRefs.get(g);
      if (!f) continue;
      f.st = {};
      for (const k of Object.keys(pf.s)) f.st[k] = round(pf.s[k] / pf.n[k]);
      for (const [k, v] of Object.entries(derive(pf.x))) {
        if (FIGHT_DERIVED.includes(k)) f.st[k] = v.mean;
      }
      if (pf.x.kills) f.st.kills = pf.x.kills;
      if (pf.x.deaths) f.st.deaths = pf.x.deaths;
    }
    const nowS = Math.floor(Date.now() / 1000);
    const cut = KEEP_DAYS ? dayOf(nowS - KEEP_DAYS * DAY_S) : '';
    const indexFile = path.join(dir, '_index.json');
    const index = readJson(indexFile, {});
    for (const [p, prof] of touched) {
      for (const d of Object.keys(prof.days)) if (d < cut) delete prof.days[d];
      if (prof.hits) prof.hits = prof.hits.sort((a, b) => a[0] - b[0]).slice(-HITS);
      writeAtomic(path.join(dir, `${p}.json`), JSON.stringify(prof));
      index[p] = summarise(prof, nowS);
    }
    writeAtomic(indexFile, JSON.stringify(index));
    return touched.size;
  }

  function addFight(prof, o) {
    // a plugin that sends every fight (in full or as an fsum) says "all": each counts once; older ones were sampled
    const keep = o.all === true ? 1 : Number(o.keep) > 0 ? Math.min(1, Number(o.keep)) : 1;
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
    const entry = prof.fightsRecent[prof.fightsRecent.length - 1];
    prof.fightsRecent.sort((x, y) => x.t - y.t);
    prof.fightsRecent = prof.fightsRecent.slice(-RECENT_FIGHTS);
    return entry;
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

  // where a value sits among the server's players: sorted values per check and per play-style stat (last 30 days)
  function cohort(server) {
    const all = Object.values(players(server));
    const per = {};
    const perStat = {};
    const shares = [];
    for (const s of all) {
      if (s.share30 != null) shares.push(s.share30);
      for (const [c, v] of Object.entries(s.checkMeans || {})) (per[c] || (per[c] = [])).push(v);
      for (const [k, v] of Object.entries(s.statMeans || {})) (perStat[k] || (perStat[k] = [])).push(v);
    }
    const sorted = (a) => a.sort((x, y) => x - y);
    const out = { players: all.length, share: sorted(shares), checks: {}, stats: {} };
    for (const [c, a] of Object.entries(per)) out.checks[c] = sorted(a);
    for (const [k, a] of Object.entries(perStat)) out.stats[k] = sorted(a);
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

module.exports = { create, summarise, style, derive, dayOf, PLAYER, SERVER, ZONES, WINDOW_DAYS, DAY_S };
