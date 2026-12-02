/*
 * GrimML profile page. The link from in game carries #t=<token> and the player's name (n=) or a name list (m=); the
 * token is traded once for an HttpOnly session cookie and then wiped from the address bar. Names stay in this tab
 * (sessionStorage) and are only shown when they match the hash the server signed into the token.
 * Everything is built with textContent: no HTML from data.
 */
'use strict';

const $ = (id) => document.getElementById(id);
const FRIENDLY = {
  MLKillAura: 'Kill Aura', MLAimAssist: 'Aim Assist', MLTriggerbot: 'Triggerbot', MLSilentAim: 'Silent Aim',
  AimGrid: 'Aim Grid', LungeRate: 'Instant Lunge', LungeHold: 'Lunge Hold', SwapOrder: 'Swap Macro',
  AxeHold: 'Shield Breaker', StunRepeat: 'Stun Macro', SlamRepeat: 'Stun Slam', WebRepeat: 'Stun Web',
};
const STATUS = { quiet: 'Quiet', legit: 'Legit', review: 'Review', flagged: 'Flagged', cheat: 'Labelled cheat', banned: 'Banned' };
const SVG = 'http://www.w3.org/2000/svg';
const names = new Map(); // p -> name, only verified ones
let me = null;
let playerName = null;   // verified name for a player link
let nameOk = false;
let all = [];
let picked = null;

function el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else e.setAttribute(k, v);
  }
  for (const k of kids) if (k != null) e.append(k);
  return e;
}
function svg(tag, attrs) {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v);
  return e;
}
const friendly = (c) => FRIENDLY[c] || c;
const pct = (v, d = 0) => (v == null ? '–' : (v * 100).toFixed(d) + '%');
const fix = (v, d = 2) => (v == null ? '–' : Number(v).toFixed(d));
const when = (t) => new Date(t * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const date = (t) => new Date(t * 1000).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
function ago(t) {
  const s = Date.now() / 1000 - t;
  return s < 90 ? 'just now' : s < 5400 ? Math.round(s / 60) + ' min ago' : s < 129600 ? Math.round(s / 3600) + ' h ago' : Math.round(s / 86400) + ' d ago';
}
// "top 4%" reads better than "above 96%"; null when there are too few players to compare
function rankText(below, n) {
  if (below == null || n < 10) return null;
  const top = 1 - below;
  return top <= 0.5 ? 'top ' + Math.max(1, Math.round(top * 100)) + '%' : 'bottom ' + Math.max(1, Math.round(below * 100)) + '%';
}
async function sha16(text) {
  if (!window.crypto || !crypto.subtle) return ''; // only on https or localhost: names then show as unverified
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
}
function displayName(p) {
  if (me && me.scope === 'player') return nameOk ? playerName : 'player ' + p.slice(0, 8);
  return names.get(p) || 'player ' + p.slice(0, 8);
}

async function api(path, opt) {
  const r = await fetch(path, { credentials: 'same-origin', ...opt });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(body.error || 'HTTP ' + r.status); e.status = r.status; throw e; }
  return body;
}

function gate(title, msg, bad) {
  $('app').hidden = true;
  $('gate').hidden = false;
  $('gate-title').textContent = title;
  if (msg) $('gate-msg').textContent = msg;
  $('gate').firstElementChild.classList.toggle('bad', !!bad);
  $('who').replaceChildren();
}

async function start() {
  const frag = new URLSearchParams(location.hash.slice(1));
  if (frag.get('t')) {
    history.replaceState(null, '', location.pathname); // the token is single use, but keep it off screen anyway
    try {
      if (frag.get('n')) sessionStorage.setItem('gml-n', frag.get('n')); else sessionStorage.removeItem('gml-n');
      if (frag.get('m')) sessionStorage.setItem('gml-m', frag.get('m')); else sessionStorage.removeItem('gml-m');
    } catch { /* private mode: names just won't survive a reload */ }
    try {
      await api('/grimml/v1/web/session', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: frag.get('t') }) });
    } catch (e) {
      return gate('This link does not work', e.message + '.', true);
    }
  }
  try {
    me = await api('/grimml/v1/web/api/me');
  } catch (e) {
    return gate('Open a link from in game', e.status === 401 ? null : e.message);
  }
  await loadNames();
  $('gate').hidden = true;
  $('app').hidden = false;
  header();
  if (me.scope === 'server') {
    $('side').hidden = false;
    await loadList();
  } else {
    await openPlayer(me.p);
  }
}

async function loadNames() {
  let n = null; let m = null;
  try { n = sessionStorage.getItem('gml-n'); m = sessionStorage.getItem('gml-m'); } catch { /* none */ }
  if (me.scope === 'player' && n && me.nh) {
    nameOk = (await sha16(n.toLowerCase())) === me.nh;
    playerName = n;
  }
  if (me.scope === 'server' && m && me.nm && (await sha16(m)) === me.nm) {
    for (const pair of m.split(',')) {
      const [p, name] = pair.split(':');
      if (/^[0-9a-f]{16}$/.test(p) && /^[A-Za-z0-9_.]{1,20}$/.test(name || '')) names.set(p, name);
    }
  }
}

function header() {
  const mins = Math.max(0, Math.floor((me.exp - Date.now() / 1000) / 60));
  $('crumbs').textContent = (me.admin ? 'Admin view · ' : '') + 'Server ' + me.server + ' · ' + (me.scope === 'server' ? 'all players' : 'one player');
  const out = el('button', { text: 'Sign out', type: 'button', class: 'link' });
  out.onclick = async () => { await api('/grimml/v1/web/logout', { method: 'POST' }).catch(() => {}); gate('Signed out'); };
  $('who').replaceChildren(el('span', { text: 'session ends in ' + (mins >= 60 ? Math.floor(mins / 60) + ' h ' : '') + (mins % 60) + ' min' }), out);
}

async function loadList() {
  try {
    const d = await api('/grimml/v1/web/api/players');
    all = d.players;
    $('side-count').textContent = String(d.total);
    renderList();
    const want = wanted();
    if (want) openPlayer(want);
    else if (!picked && all.length) openPlayer(all[0].p);
    if (!all.length) $('placeholder').textContent = 'No telemetry from this server yet. Profiles fill in after the next upload.';
  } catch (e) {
    $('placeholder').textContent = e.message;
  }
}

function renderList() {
  const q = $('search').value.trim().toLowerCase();
  const rows = all.filter((s) => !q || s.p.startsWith(q) || displayName(s.p).toLowerCase().includes(q)).slice(0, 400);
  $('queue').replaceChildren(...rows.map((s) => {
    const li = el('li', { tabindex: '0', class: s.p === picked ? 'on' : null },
      el('span', { class: 'nm', text: displayName(s.p) }),
      el('span', { class: 'sc num', text: s.share30 == null ? '–' : pct(s.share30, 1) }),
      el('span', { class: 'sub' }, statusWord(s.status), el('span', { class: 'dim', text: ago(s.last) })));
    li.onclick = () => openPlayer(s.p);
    li.onkeydown = (e) => { if (e.key === 'Enter') openPlayer(s.p); };
    return li;
  }));
  scrollbars();
}
$('search').oninput = renderList;

async function openPlayer(p) {
  picked = p;
  if (me.scope === 'server') renderList();
  $('main').replaceChildren(el('div', { class: 'empty dim', text: 'Loading…' }));
  let d;
  try {
    d = await api('/grimml/v1/web/api/player?p=' + encodeURIComponent(p));
  } catch (e) {
    $('main').replaceChildren(el('div', { class: 'empty dim', text: e.message + (me.processing ? ' (the receiver is still reading uploads, try again in a minute)' : '') }));
    return;
  }
  renderPlayer(d);
}

// ---------------------------------------------------------------- play-style numbers

// how each number reads: group, label, unit, decimals, pct (stored as 0..1), what it means
const GROUPS = ['Aim', 'Movement', 'Clicking and hotbar', 'Fights', 'Items'];
const STATS = {
  reactMs: { g: 'Aim', label: 'Crosshair → hit', unit: 'ms', d: 0, help: 'Time from the crosshair being on the opponent within 3 blocks (in reach) to the hit. It starts when both are true, so walking up while aiming at them does not count. Very low and very steady is what a triggerbot looks like.' },
  reactSdMs: { g: 'Aim', label: 'Hit timing spread', unit: 'ms', d: 0, help: 'How much that time varies inside a window. Humans wobble; a macro or triggerbot is near 0.' },
  onTarget: { g: 'Aim', label: 'Hits on target', unit: '%', d: 0, pct: true, help: 'Hits where the crosshair was actually on the opponent’s hitbox.' },
  aimErr: { g: 'Aim', label: 'Aim error', unit: '°', d: 1, help: 'Median angle between the crosshair and the opponent’s centre, sideways, while fighting.' },
  aimErrPitch: { g: 'Aim', label: 'Vertical aim error', unit: '°', d: 1, help: 'Average angle off the opponent’s centre, up or down.' },
  trackLagMs: { g: 'Aim', label: 'Tracking lag', unit: 'ms', d: 0, help: 'How far the aim trails a moving opponent. Aim assist trails less.' },
  pull: { g: 'Aim', label: 'Turns toward target', unit: '%', d: 0, pct: true, help: 'Share of mouse movements that move the crosshair toward the opponent.' },
  snap: { g: 'Aim', label: 'Yaw snap rate', unit: '%', d: 1, pct: true, help: 'Ticks with a very fast sideways turn (over 15° in one tick).' },
  flick: { g: 'Aim', label: 'Flick snaps', unit: '%', d: 1, pct: true, help: 'Fast flicks that land straight on the target.' },
  flickOver: { g: 'Aim', label: 'Flicks past target', unit: '%', d: 0, pct: true, help: 'Fast turns toward an opponent (from 12°+ away) that went past them and had to come back. People overshoot a lot; aim assist rarely does.' },
  flickUnder: { g: 'Aim', label: 'Flicks short', unit: '%', d: 0, pct: true, help: 'Fast turns that stopped before reaching the opponent.' },
  flickEnd: { g: 'Aim', label: 'Flick landing', unit: '°', d: 1, help: 'Where flicks stop on average: + past the opponent, − short of them.' },
  jitter: { g: 'Aim', label: 'Aim jitter', unit: '°/t²', d: 2, help: 'How much the turn speed changes from tick to tick while on or near the opponent. Smooth aim is low; shaky hands are high; some aim assists are oddly smooth.' },
  microCorr: { g: 'Aim', label: 'Micro-corrections', unit: '', d: 2, help: 'Direction changes in the half second after the crosshair lands on the opponent. People make small corrections; locked-on aim makes none.' },
  switchMs: { g: 'Aim', label: 'Target switch', unit: 'ms', d: 0, help: 'Time from the last hit on one opponent to the first hit on the next.' },
  preAim: { g: 'Aim', label: 'Pre-aim', unit: '%', d: 0, pct: true, help: 'How often the crosshair was already within 10° of an opponent at the moment they came within 6 blocks.' },
  preErr: { g: 'Aim', label: 'Pre-aim error', unit: '°', d: 1, help: 'How far off the crosshair was when an opponent came within 6 blocks.' },
  strafeHz: { g: 'Movement', label: 'Strafe switches', unit: '/s', d: 2, help: 'Left ↔ right strafe changes a second while fighting.' },
  strafeHoldMs: { g: 'Movement', label: 'Strafe hold', unit: 'ms', d: 0, help: 'How long a left or right strafe key is held.' },
  clockwise: { g: 'Movement', label: 'Circles clockwise', unit: '%', d: 0, pct: true, help: 'Share of circling around the opponent that goes clockwise, seen from above. Most players have a strong side.' },
  fightDist: { g: 'Movement', label: 'Fighting distance', unit: 'blocks', d: 2, help: 'Average distance to the opponent while fighting (within 6 blocks).' },
  hitDist: { g: 'Movement', label: 'Hit distance', unit: 'blocks', d: 2, help: 'Distance to the opponent at the moment of each hit (horizontal, feet to feet).' },
  wtap: { g: 'Movement', label: 'W-tap rate', unit: '%', d: 0, pct: true, help: 'Hits followed by a sprint reset.' },
  wtapMs: { g: 'Movement', label: 'W-tap speed', unit: 'ms', d: 0, help: 'Time from the hit to the sprint reset.' },
  wtapLenMs: { g: 'Movement', label: 'W-tap length', unit: 'ms', d: 0, help: 'How long forward is let go during a w-tap.' },
  jumpReset: { g: 'Movement', label: 'Jump resets', unit: '%', d: 0, pct: true, help: 'Knockbacks answered with a well-timed jump.' },
  jumpResetShare: { g: 'Movement', label: 'Jumps after knockback', unit: '%', d: 0, pct: true, help: 'Knockbacks followed by a jump within 600 ms.' },
  jumpResetMs: { g: 'Movement', label: 'Jump timing', unit: 'ms', d: 0, help: 'Knockback to the jump key, when they jump.' },
  cps: { g: 'Clicking and hotbar', label: 'CPS', unit: '', d: 1, help: 'Attack clicks a second while fighting.' },
  clickCv: { g: 'Clicking and hotbar', label: 'Click rhythm', unit: 'CV', d: 2, help: 'Spread of the gaps between clicks divided by their average. Lower is more even; autoclickers are very low.' },
  doubleClick: { g: 'Clicking and hotbar', label: 'Double clicks', unit: '%', d: 1, pct: true, help: 'Click gaps short enough to be a double click.' },
  inHurt: { g: 'Clicking and hotbar', label: 'Clicks in hurt time', unit: '%', d: 0, pct: true, help: 'Hits sent while the opponent could not take damage yet (wasted hits).' },
  rightCps: { g: 'Clicking and hotbar', label: 'Right clicks', unit: '/s', d: 1, help: 'Right clicks a second while fighting: blocks, cobwebs, crystals, items.' },
  keyShare: { g: 'Clicking and hotbar', label: 'Number keys', unit: '%', d: 0, pct: true, help: 'Hotbar changes that jump 2+ slots at once: a number key. One-slot changes could be either.' },
  scrollShare: { g: 'Clicking and hotbar', label: 'Scrolling', unit: '%', d: 0, pct: true, help: 'Hotbar changes that step one slot at a time in quick succession: the scroll wheel.' },
  offhandPerMin: { g: 'Clicking and hotbar', label: 'Off-hand swaps', unit: '/min', d: 1, help: 'Swap-hands key (F) presses a minute while fighting.' },
  combo: { g: 'Fights', label: 'Combo length', unit: 'hits', d: 1, help: 'Hits in a row before the opponent hits back.' },
  comboMax: { g: 'Fights', label: 'Longest combo', unit: 'hits', d: 0, help: 'The longest run of hits without being hit back.' },
  hitsPerKill: { g: 'Fights', label: 'Hits per kill', unit: '', d: 1, help: 'Their hits on someone in a fight that ended with that player dying.' },
  firstHitWin: { g: 'Fights', label: 'Wins after first hit', unit: '%', d: 0, pct: true, help: 'Of the fights they opened with the first hit and that ended in a death, how many they won.' },
  dmgRatio: { g: 'Fights', label: 'Damage dealt ÷ taken', unit: '×', d: 2, help: 'Damage they did to players (after armour) divided by damage players did to them.' },
  kd: { g: 'Fights', label: 'Kills ÷ deaths', unit: '', d: 2, help: 'Kills and deaths in fights between players.' },
  pingMs: { g: 'Fights', label: 'Ping', unit: 'ms', d: 0, help: 'Round-trip time to the server while fighting.' },
  retotemMs: { g: 'Items', label: 'Re-totem', unit: 'ms', d: 0, help: 'Off-hand totem popped → a new one in the off hand. Under about 150 ms again and again is hard by hand (auto-totem).' },
  retotemMiss: { g: 'Items', label: 'No re-totem', unit: '%', d: 0, pct: true, help: 'Pops with no new off-hand totem within 10 s.' },
  pearlHurtMs: { g: 'Items', label: 'Pearl after hit', unit: 'ms', d: 0, help: 'Time from taking a hit to throwing a pearl, when it was within 10 s.' },
  gappleHp: { g: 'Items', label: 'Gapple at', unit: '♥', d: 1, help: 'Hearts when they eat a golden apple.' },
  gappleHurtMs: { g: 'Items', label: 'Gapple after hit', unit: 'ms', d: 0, help: 'Time from taking a hit to finishing a golden apple.' },
  crystalMs: { g: 'Items', label: 'Crystal break', unit: 'ms', d: 0, help: 'Time from an end crystal spawning to breaking it.' },
  shieldMs: { g: 'Items', label: 'Shield → axe', unit: 'ms', d: 0, help: 'Time from the opponent raising a shield to swapping to an axe.' },
};
const fmtStat = (k, v) => {
  const s = STATS[k];
  if (v == null) return '–';
  return (s.pct ? (v * 100).toFixed(s.d) : Number(v).toFixed(s.d));
};
const unitOf = (k) => STATS[k].unit;
// item kinds in the hotbar layout (PlayStyle.KINDS in the plugin)
const KINDS = ['', 'sword', 'axe', 'mace', 'spear', 'bow', 'crossbow', 'trident', 'pearl', 'gapple', 'god apple', 'totem',
  'potion', 'cobweb', 'blocks', 'food', 'shield', 'water', 'lava', 'crystal', 'obsidian', 'anchor', 'glowstone',
  'wind charge', 'rod', 'tnt', 'pickaxe', 'other'];

// ---------------------------------------------------------------- tooltip

const tip = $('tip');
function showTip(e, ...rows) {
  tip.replaceChildren(...rows.filter(Boolean));
  tip.hidden = false;
  const x = Math.min(window.innerWidth - tip.offsetWidth - 10, e.clientX + 14);
  const y = e.clientY - tip.offsetHeight - 12;
  tip.style.left = Math.max(8, x) + 'px';
  tip.style.top = (y < 8 ? e.clientY + 18 : y) + 'px';
}
const hideTip = () => { tip.hidden = true; };
const tipTitle = (t) => el('div', { class: 't', text: t });
const tipRow = (k, v) => el('div', { class: 'r' }, el('span', { text: k }), el('b', { text: v }));
const tipNote = (t) => el('p', { text: t });
function hoverTip(node, rows) {
  node.addEventListener('pointermove', (e) => showTip(e, ...rows()));
  node.addEventListener('pointerleave', hideTip);
}

// ---------------------------------------------------------------- the player page

let range = '30'; // '30' = last 30 days, 'all' = everything kept for the player
function renderPlayer(d, keepScroll) {
  const s = d.summary;
  const all = range === 'all' && d.playAll;
  const play = (all ? d.playAll : d.play) || { stats: {} };
  const name = displayName(d.p);
  const main = $('main');
  const y = window.scrollY;
  main.replaceChildren();
  window.scrollTo({ top: keepScroll ? y : 0 });
  const span = all ? 'all time' : 'last 30 days';
  const rangeSeg = el('div', { class: 'seg' }, ...[['30', 'Last 30 days'], ['all', 'All time']].map(([m, t]) => {
    const b = el('button', { type: 'button', class: m === range ? 'on' : null, text: t });
    b.onclick = () => { if (range !== m) { range = m; renderPlayer(d, true); } };
    return b;
  }));

  const verify = me.scope === 'player'
    ? el('span', { class: 'verify ' + (nameOk ? 'ok' : 'no'), text: nameOk ? 'name signed by the server' : 'name not verified' })
    : names.has(d.p) ? el('span', { class: 'verify ok', text: 'name signed by the server' }) : null;
  const meta = el('div', { class: 'meta' },
    el('span', { class: 'mono', text: d.p }),
    el('span', { text: 'first seen ' + date(d.first) }),
    el('span', { text: 'last fight ' + ago(d.last) }),
    el('span', { text: d.fights + ' fights recorded' }),
    s.label ? el('span', { text: 'staff label: ' + s.label.label + (s.label.kind ? ' (' + s.label.kind + ')' : '') + ', ' + date(s.label.t) }) : null);
  const react = play.stats.reactMs;
  const big = (v, k, c, hot) => el('div', null, el('div', { class: 'v' + (hot ? ' hot' : ''), text: v }), el('div', { class: 'k', text: k }), c ? el('div', { class: 'c', text: c }) : null);
  main.append(el('section', { class: 'head' },
    el('div', { class: 'ident' }, el('h1', null, el('span', { text: name }), statusWord(s.status), verify), meta),
    el('div', { class: 'big3' },
      big(pct(s.share30, 1), 'flagged windows · 30 d', rankText(d.cohort.share.below, d.cohort.players), s.status === 'flagged' || s.status === 'cheat'),
      big(String(s.alerts30), 'alerts · 30 d', s.top ? 'top: ' + friendly(s.top.check) : null),
      big(react ? Math.round(react.mean) + ' ms' : '–', 'crosshair → hit', react && react.p50 != null ? 'server p50 ' + Math.round(react.p50) + ' ms' : null))));
  main.append(el('p', { class: 'note', text: 'Built from every fight this server recorded with telemetry (before this update only a sample was sent, weighted back to all fights). A score is a model’s output, not proof: use it to decide where to look.' }));

  // aim: where on the body, and how fast the hit follows the crosshair
  main.append(el('h2', null, el('span', { text: 'Aim' }), el('span', { class: 'dim', text: span }), rangeSeg));
  main.append(el('div', { class: 'row aim' }, bodyCard(play), reactCard(play)));

  // play-style cards
  main.append(el('div', { class: 'row two' }, sensCard(play), turnCard(play)));
  const keys = Object.keys(STATS).filter((k) => play.stats[k]);
  if (keys.length) {
    main.append(el('h2', null, el('span', { text: 'Play style' }), el('span', { class: 'dim', text: all ? 'average over all time · ± spread between windows · server comparison is for the last 30 days' : 'average over 30 days · ± spread between windows · marker = where they sit among this server’s players' })));
    for (const g of GROUPS) {
      const inG = keys.filter((k) => STATS[k].g === g);
      if (!inG.length) continue;
      main.append(el('h4', { class: 'grp', text: g }), el('div', { class: 'stats' }, ...inG.map((k) => statCard(k, play.stats[k]))));
    }
  }
  main.append(el('h2', null, el('span', { text: 'Clicks and hotbar' }), el('span', { class: 'dim', text: span })));
  main.append(el('div', { class: 'row two' }, clicksCard(play), hotbarCard(play)));

  // trends
  main.append(el('h2', null, el('span', { text: 'Over time' }), el('span', { class: 'dim', text: (all ? 'per day, every day kept' : 'per day, last 60 days') + ' · dashed = server p50' })));
  main.append(trendCard(d, all));

  main.append(el('div', { class: 'row two' }, cpsCard(play), checksCard(d)));

  // lists
  const marks = [...d.labels.map((l) => [when(l.t), 'Staff label', l.label + (l.kind ? ' (' + l.kind + ')' : '')]),
    ...d.bans.map((b) => [when(b.t), 'Banned', b.how === 'vanilla' ? 'server ban list' : 'kicked with a ban message'])];
  const alerts = d.alerts.slice().reverse().slice(0, 30);
  main.append(el('div', { class: 'row two' },
    section('Recent alerts', alerts.length ? 'newest ' + alerts.length : null, alerts.length
      ? table(['When', 'Check', 'Conf.', 'Flagged'], alerts.map((a) => [when(a.t), friendly(a.check), a.conf + '%',
        a.windows == null ? '–' : a.flagged + ' / ' + a.windows]), [2, 3])
      : el('div', { class: 'empty dim', text: 'No alerts.' })),
    section('Labels and bans', null, marks.length ? table(['When', 'What', 'Detail'], marks) : el('div', { class: 'empty dim', text: 'None.' }))));

  const fights = d.fightsRecent.slice().reverse();
  main.append(section('Recent fights', fights.length ? 'newest ' + fights.length + ' · hover a row for every check' : null, fights.length
    ? fightTable(fights)
    : el('div', { class: 'empty dim', text: 'No fights.' })));

  main.append(el('p', { class: 'foot', text: 'Quiet means nothing was flagged in the fights that were sent, not that the player is clean. Players with grimml.bypass.telemetry never show here. Profiles update after each upload from the server.' }));
  scrollbars();
}

function statusWord(status) {
  return el('span', { class: 'st ' + status, text: STATUS[status] || status });
}

function section(title, sub, body) {
  return el('section', null, el('h2', null, el('span', { text: title }), sub ? el('span', { class: 'dim', text: sub }) : null),
    el('div', { class: 'card flush' }, body));
}
function table(cols, rows, right = []) {
  const thead = el('thead', null, el('tr', null, ...cols.map((c, i) => el('th', { class: right.includes(i) ? 'r' : null, text: c }))));
  const tbody = el('tbody', null, ...rows.map((r) => el('tr', null, ...r.map((v, i) => {
    const td = el('td', { class: right.includes(i) ? 'r num' : null });
    if (v instanceof Node) td.append(v); else td.textContent = String(v);
    return td;
  }))));
  return el('table', null, thead, tbody);
}
function meter(v) {
  const m = el('span', { class: 'meter', 'aria-hidden': 'true' });
  const i = el('i');
  i.style.width = Math.max(0, Math.min(1, v)) * 100 + '%';
  m.append(i);
  return m;
}

function fightTable(fights) {
  const one = (f, k) => (f.st && f.st[k] != null ? fmtStat(k, f.st[k]) + (STATS[k].unit === '%' ? '%' : STATS[k].unit ? ' ' + STATS[k].unit : '') : '–');
  const t = table(['Started', 'Length', 'Flagged', 'Band', 'Top check', 'Snap turns', 'Flick snaps', 'Shield → axe', 'Combo'], fights.map((f) => {
    const top = Object.entries(f.max || {}).sort(([, a], [, b]) => b - a)[0];
    return [when(f.t), Math.max(1, Math.round(f.end - f.t)) + ' s', f.flagged + ' / ' + f.windows, f.band + (f.banned ? ' · banned' : ''),
      top ? friendly(top[0]) + ' ' + fix(top[1]) : '–', one(f, 'snap'), one(f, 'flick'), one(f, 'shieldMs'), one(f, 'combo')];
  }), [1, 2, 5, 6, 7, 8]);
  [...t.tBodies[0].rows].forEach((tr, i) => {
    const f = fights[i];
    const st = Object.entries(f.st || {}).filter(([k]) => STATS[k]);
    hoverTip(tr, () => [tipTitle('Fight ' + when(f.t)),
      ...Object.entries(f.max || {}).sort(([, a], [, b]) => b - a).map(([c, v]) => tipRow(friendly(c), fix(v))),
      tipNote('Highest window score per check in this fight.'),
      ...st.map(([k, v]) => tipRow(STATS[k].label, fmtStat(k, v) + (STATS[k].unit ? ' ' + STATS[k].unit : ''))),
      f.st && f.st.kills != null ? tipRow('kills / deaths', f.st.kills + ' / ' + (f.st.deaths || 0)) : null]);
  });
  return t;
}

// ---------------------------------------------------------------- body heatmap

// positions are in cm on a plane through the opponent facing the attacker: x sideways (+ = right as the attacker
// sees it), y height above their feet. The figure is 16 x 32 units for 90 x 180 cm, so 1 unit = 5.625 cm.
const ZCOLS = 10; const ZROWS = 20; const ZOFF = ZCOLS * ZROWS; const CELL = 9; const U = 5.625;
const partOf = (y) => (y >= 135 ? 'head' : y >= 67.5 ? 'body' : 'legs');
const onBody = (x, y) => Math.abs(x) <= 30 && y >= 0 && y <= 180; // the real hitbox: 60 x 180 cm
const PART_NAME = { head: 'Head', body: 'Body', legs: 'Legs', off: 'Off the hitbox' };
const sum = (a) => (a ? a.reduce((x, y) => x + y, 0) : 0);
const ux = (x) => 8 + x / U;
const uy = (y) => 32 - y / U;

function bodyCard(play) {
  const card = el('div', { class: 'card' });
  let mode = play.hits && play.hits.length ? 'hits' : 'aim';
  const seg = el('div', { class: 'seg' });
  const holder = el('div');
  const draw = () => {
    seg.replaceChildren(...[['hits', 'Hits'], ['aim', 'All aim']].map(([m, t]) => {
      const b = el('button', { type: 'button', class: m === mode ? 'on' : null, text: t });
      b.onclick = () => { mode = m; draw(); };
      return b;
    }));
    holder.replaceChildren(...bodyView(play, mode));
  };
  card.append(el('h3', null, el('span', { text: 'Where they aim' }), seg),
    el('div', { class: 'sub', text: 'Exact crosshair position on the opponent, as the attacker sees them (left/right is the attacker’s view)' }), holder);
  draw();
  return card;
}

// weighted points [x, y, weight] for either mode: every hit, or the centre of each aim grid cell
function pointsFor(play, mode) {
  if (mode === 'hits') return { pts: (play.hits || []).map(([x, y]) => [x, y, 1]), off: 0, what: 'hits' };
  const z = play.z || [];
  const pts = [];
  for (let i = 0; i < ZOFF; i++) {
    if (z[i] > 0) pts.push([((i % ZCOLS) - ZCOLS / 2 + 0.5) * CELL, (Math.floor(i / ZCOLS) + 0.5) * CELL, z[i]]);
  }
  return { pts, off: z[ZOFF] || 0, what: 'aim ticks' };
}

function bodyView(play, mode) {
  const { pts, off, what } = pointsFor(play, mode);
  const total = sum(pts.map((p) => p[2])) + off;
  if (!total) {
    return [el('div', { class: 'empty dim', text: mode === 'hits' ? 'No hits recorded yet. They come with fights uploaded by the newest GrimML.' : 'No aim data yet.' })];
  }

  const s = svg('svg', { viewBox: '-4 -3 24 38', role: 'img', 'aria-label': 'Where the crosshair landed on a player figure' });
  const uid = 'b' + Math.random().toString(36).slice(2, 8);
  const PARTS = [[4, 0, 8, 8], [4, 8, 8, 12, 1], [0, 8, 4, 12], [12, 8, 4, 12], [4, 20, 4, 12, 1], [8, 20, 4, 12]];
  const defs = svg('defs');
  const clip = svg('clipPath', { id: uid + 'c' });
  for (const [x, y, w, h] of PARTS) clip.append(svg('rect', { x, y, width: w, height: h }));
  const blur = svg('filter', { id: uid + 'f', x: '-30%', y: '-30%', width: '160%', height: '160%' });
  blur.append(svg('feGaussianBlur', { stdDeviation: mode === 'hits' ? 0.9 : 0.6 }));
  defs.append(clip, blur);
  s.append(defs);
  for (const [x, y, w, h, alt] of PARTS) s.append(svg('rect', { x, y, width: w, height: h, class: 'part' + (alt ? ' alt' : '') }));

  // heat: a soft glow from every point, kept inside the figure
  const heat = svg('g', { 'clip-path': `url(#${uid}c)` });
  const soft = svg('g', { filter: `url(#${uid}f)` });
  heat.append(soft);
  const maxW = Math.max(...pts.map((p) => p[2]));
  if (mode === 'hits') {
    const a = Math.min(0.5, Math.max(0.06, 12 / pts.length));
    for (const [x, y] of pts) soft.append(svg('circle', { cx: ux(x), cy: uy(y), r: 1.3, fill: 'var(--acc)', 'fill-opacity': a }));
  } else {
    for (const [x, y, w] of pts) {
      soft.append(svg('rect', { x: ux(x) - 0.9, y: uy(y) - 0.9, width: 1.8, height: 1.8, fill: 'var(--acc)', 'fill-opacity': (0.1 + 0.9 * w / maxW).toFixed(3) }));
    }
  }
  s.append(heat);
  for (const [x, y, w, h] of PARTS) s.append(svg('rect', { x, y, width: w, height: h, class: 'edge' }));
  s.append(svg('rect', { x: ux(-30), y: 0, width: 60 / U, height: 32, class: 'hit' }));
  s.append(svg('line', { x1: 8, x2: 8, y1: -1.5, y2: 33.5, class: 'hit' })); // centre line

  // every hit as a dot at its exact place (also the ones that missed the figure)
  if (mode === 'hits') {
    const dots = svg('g', { 'pointer-events': 'none' });
    const show = pts.length > 1500 ? pts.slice(-1500) : pts;
    for (const [x, y] of show) dots.append(svg('circle', { cx: ux(x), cy: uy(y), r: 0.28, class: 'pt' + (onBody(x, y) ? '' : ' miss') }));
    s.append(dots);
  }

  // hover: 9 cm squares, what share landed there
  const cells = new Map();
  for (const [x, y, w] of pts) {
    const k = Math.floor(x / CELL) + ':' + Math.floor(y / CELL);
    cells.set(k, (cells.get(k) || 0) + w);
  }
  const hover = svg('rect', { class: 'hov', width: CELL / U, height: CELL / U, visibility: 'hidden' });
  s.append(hover);
  const hit = svg('rect', { x: -4, y: -3, width: 24, height: 38, fill: 'transparent' });
  s.append(hit);
  hit.addEventListener('pointermove', (e) => {
    const box = s.getBoundingClientRect();
    const sx = -4 + ((e.clientX - box.left) / box.width) * 24;
    const sy = -3 + ((e.clientY - box.top) / box.height) * 38;
    const cx = Math.floor(((sx - 8) * U) / CELL); const cy = Math.floor(((32 - sy) * U) / CELL);
    const n = cells.get(cx + ':' + cy) || 0;
    hover.setAttribute('x', ux(cx * CELL)); hover.setAttribute('y', uy((cy + 1) * CELL)); hover.setAttribute('visibility', 'visible');
    const x0 = cx * CELL; const y0 = cy * CELL;
    const side = x0 + CELL / 2 < -1 ? Math.abs(x0 + CELL / 2).toFixed(0) + ' cm left' : x0 + CELL / 2 > 1 ? (x0 + CELL / 2).toFixed(0) + ' cm right' : 'centre';
    showTip(e, tipTitle((onBody(x0 + CELL / 2, y0 + CELL / 2) ? PART_NAME[partOf(y0 + CELL / 2)] : 'Off the hitbox') + ' · ' + side + ', ' + Math.round(y0 + CELL / 2) + ' cm up'),
      tipRow(what, Math.round(n).toLocaleString()), tipRow('share', (100 * n / total).toFixed(1) + '%'));
  });
  hit.addEventListener('pointerleave', () => { hover.setAttribute('visibility', 'hidden'); hideTip(); });

  return [el('div', { class: 'body' }, s, breakdown(pts, off, total, what))];
}

// height parts, then left / centre / right with the average offset and a sideways histogram
function breakdown(pts, off, total, what) {
  const parts = { head: 0, body: 0, legs: 0, off };
  let sx = 0; let sxx = 0; let sw = 0;
  const side = { left: 0, centre: 0, right: 0 };
  const SB = 13; const hist = new Array(SB).fill(0); // -58.5..58.5 cm in 9 cm bins, ends catch the rest
  for (const [x, y, w] of pts) {
    parts[onBody(x, y) ? partOf(y) : 'off'] += w;
    sx += x * w; sxx += x * x * w; sw += w;
    side[x < -6 ? 'left' : x > 6 ? 'right' : 'centre'] += w;
    hist[Math.max(0, Math.min(SB - 1, Math.floor((x + SB * CELL / 2) / CELL)))] += w;
  }
  const bar = (k, label, n, cls) => {
    const f = n / total;
    const b = el('span', { class: 'b' }, el('i'));
    b.firstChild.style.width = (f * 100).toFixed(1) + '%';
    const row = el('div', { class: 'z' + (cls ? ' ' + cls : '') }, el('span', { class: 'k', text: label }), b, el('span', { class: 'v', text: Math.round(f * 100) + '%' }));
    hoverTip(row, () => [tipTitle(label), tipRow(what, Math.round(n).toLocaleString()), tipRow('share', (f * 100).toFixed(1) + '%')]);
    return row;
  };
  const mean = sw ? sx / sw : 0;
  const sd = sw ? Math.sqrt(Math.max(0, sxx / sw - mean * mean)) : 0;
  const lean = Math.abs(mean) < 1 ? 'dead centre' : Math.abs(mean).toFixed(1) + ' cm ' + (mean < 0 ? 'left' : 'right');

  // sideways histogram
  const W = 260; const H = 64; const bw = W / SB; const hmax = Math.max(...hist, 1e-9);
  const hs = svg('svg', { class: 'chart side', viewBox: `0 0 ${W} ${H + 14}`, role: 'img', 'aria-label': 'Left to right spread' });
  const rects = hist.map((v, i) => {
    const h = Math.max(v > 0 ? 2 : 0, (H - 4) * v / hmax);
    const r = svg('rect', { class: 'barf', x: i * bw + 1.5, y: H - h, width: bw - 3, height: h, rx: 1.5 });
    hs.append(r);
    return r;
  });
  hs.append(svg('line', { class: 'ref', x1: W / 2, x2: W / 2, y1: 0, y2: H }));
  for (const [x, t, a] of [[0, 'left', 'start'], [W / 2, 'centre', 'middle'], [W, 'right', 'end']]) {
    const tx = svg('text', { class: 'axis', x, y: H + 12, 'text-anchor': a });
    tx.textContent = t;
    hs.append(tx);
  }
  const hz = svg('rect', { x: 0, y: 0, width: W, height: H + 14, fill: 'transparent' });
  hs.append(hz);
  hz.addEventListener('pointermove', (e) => {
    const box = hs.getBoundingClientRect();
    const i = Math.max(0, Math.min(SB - 1, Math.floor(((e.clientX - box.left) / box.width) * SB)));
    rects.forEach((r, j) => r.setAttribute('class', 'barf' + (j === i ? ' hov' : ' dim')));
    const a = (i - SB / 2) * CELL; const b = a + CELL;
    const range = i === 0 ? 'more than ' + Math.abs(b).toFixed(0) + ' cm left' : i === SB - 1 ? 'more than ' + a.toFixed(0) + ' cm right'
      : (a < 0 && b <= 0 ? Math.abs(b).toFixed(1) + '–' + Math.abs(a).toFixed(1) + ' cm left' : a >= 0 ? a.toFixed(1) + '–' + b.toFixed(1) + ' cm right' : 'centre ±' + (CELL / 2).toFixed(1) + ' cm');
    showTip(e, tipTitle(range), tipRow(what, Math.round(hist[i]).toLocaleString()), tipRow('share', (100 * hist[i] / Math.max(1, sw)).toFixed(1) + '%'));
  });
  hz.addEventListener('pointerleave', () => { rects.forEach((r) => r.setAttribute('class', 'barf')); hideTip(); });

  return el('div', { class: 'zones' },
    bar('head', PART_NAME.head, parts.head), bar('body', PART_NAME.body, parts.body), bar('legs', PART_NAME.legs, parts.legs),
    bar('off', PART_NAME.off, parts.off, 'off'),
    el('div', { class: 'sep' }),
    bar('left', 'Left side', side.left), bar('centre', 'Centre', side.centre), bar('right', 'Right side', side.right),
    el('div', { class: 'lean' }, el('span', { class: 'dim', text: 'average ' }), el('b', { class: 'num', text: lean }),
      el('span', { class: 'dim', text: ' · spread ±' + sd.toFixed(1) + ' cm' })),
    hs,
    el('div', { class: 'legend', text: Math.round(total).toLocaleString() + ' ' + what + (what === 'hits' ? ' · dots = each hit' : ' · 9 cm squares') + ' · dashed = real hitbox' }));
}

// ---------------------------------------------------------------- crosshair -> hit histogram

function reactCard(play) {
  const card = el('div', { class: 'card' });
  const st = play.stats.reactMs;
  const on = play.stats.onTarget;
  // newer plugins: per hit, counted from the crosshair being on them within 3 blocks; older: per window, any distance
  const r3 = play.react3;
  const sd = r3 ? (st && st.sd != null ? { mean: st.sd } : null) : play.stats.reactSdMs;
  card.append(el('h3', null, el('span', { text: 'Crosshair → hit' }),
    el('span', { class: 'dim num', text: st ? Math.round(st.mean) + ' ms avg' + (sd ? ' · ±' + Math.round(sd.mean) + (r3 ? ' ms' : ' ms in a window') : '') : '' })),
  el('div', { class: 'sub', text: (r3 ? 'How long the crosshair was on the opponent, within 3 blocks, before each hit'
    : 'How long the crosshair was on the opponent before each hit, per 10 s window (older plugin: any distance)')
    + (on ? ' · ' + Math.round(on.mean * 100) + '% of hits on target' : '') }));
  if (!play.react || !sum(play.react)) {
    card.append(el('div', { class: 'empty dim', text: 'No hits with the crosshair on target yet.' }));
    return card;
  }
  const labels = play.react.map((_, i) => (i === play.react.length - 1 ? i * 50 + '+' : String(i * 50)));
  card.append(bars(play.react, labels, 'ms', (i, v, tot) => [tipTitle(labels[i] + ' ms' + (i < play.react.length - 1 ? ' – ' + (i * 50 + 49) + ' ms' : '')),
    tipRow(r3 ? 'hits' : 'windows', (100 * v / tot).toFixed(1) + '%'),
    i === 0 ? tipNote(r3 ? 'Hit on the same tick the crosshair was on them in reach: rare for people, common for triggerbots.'
      : 'Hit on the same tick the crosshair arrived: rare for people, common for triggerbots.') : null], st && st.p50 != null ? st.p50 / 50 : null));
  return card;
}

function cpsCard(play) {
  const card = el('div', { class: 'card' });
  const st = play.stats.cps;
  const cv = play.stats.clickCv;
  card.append(el('h3', null, el('span', { text: 'Clicks per second' }),
    el('span', { class: 'dim num', text: st ? st.mean.toFixed(1) + ' avg · ±' + st.sd.toFixed(1) : '' })),
  el('div', { class: 'sub', text: 'Spread of CPS across fight windows' + (cv ? ' · click rhythm CV ' + cv.mean.toFixed(2) + ' (lower = more even)' : '') }));
  if (!play.cps || !sum(play.cps)) {
    card.append(el('div', { class: 'empty dim', text: 'No click data yet.' }));
    return card;
  }
  // trim empty high bins
  let last = play.cps.length - 1;
  while (last > 8 && !play.cps[last]) last--;
  const data = play.cps.slice(0, last + 1);
  const labels = data.map((_, i) => (i === play.cps.length - 1 ? i + '+' : String(i)));
  card.append(bars(data, labels, 'CPS', (i, v, tot) => [tipTitle(labels[i] + ' CPS'), tipRow('windows', (100 * v / tot).toFixed(1) + '%')], st && st.p50 != null ? st.p50 : null));
  return card;
}

// a bar chart with hover; ref = a dashed marker at that bin position (server p50)
function bars(values, labels, unit, tipFor, ref) {
  const W = 520; const H = 170; const L = 30; const B = 20; const T = 8;
  const tot = sum(values) || 1;
  const max = Math.max(...values) / tot || 1;
  const s = svg('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Histogram' });
  const bw = (W - L) / values.length;
  const y = (f) => T + (H - T - B) * (1 - f / max);
  for (const g of [0.5, 1]) {
    s.append(svg('line', { class: 'grid', x1: L, x2: W, y1: y(max * g), y2: y(max * g) }));
    const t = svg('text', { class: 'axis', x: L - 4, y: y(max * g) + 3, 'text-anchor': 'end' });
    t.textContent = Math.round(max * g * 100) + '%';
    s.append(t);
  }
  s.append(svg('line', { class: 'grid', x1: L, x2: W, y1: H - B, y2: H - B }));
  const step = Math.ceil(values.length / 10);
  const rects = values.map((v, i) => {
    const f = v / tot;
    const h = Math.max(f > 0 ? 2 : 0, (H - T - B) * (f / max));
    const r = svg('rect', { class: 'barf', x: L + i * bw + 2, y: H - B - h, width: Math.max(1, bw - 4), height: h, rx: 2 });
    s.append(r);
    if (i % step === 0) {
      const t = svg('text', { class: 'axis', x: L + i * bw + bw / 2, y: H - 5, 'text-anchor': 'middle' });
      t.textContent = labels[i];
      s.append(t);
    }
    return r;
  });
  if (ref != null) {
    const x = L + (ref + 0.5) * bw;
    s.append(svg('line', { class: 'ref', x1: x, x2: x, y1: T, y2: H - B }));
  }
  const hit = svg('rect', { x: L, y: 0, width: W - L, height: H, fill: 'transparent' });
  s.append(hit);
  hit.addEventListener('pointermove', (e) => {
    const box = s.getBoundingClientRect();
    const i = Math.max(0, Math.min(values.length - 1, Math.floor((((e.clientX - box.left) / box.width) * W - L) / bw)));
    rects.forEach((r, j) => r.setAttribute('class', 'barf' + (j === i ? ' hov' : ' dim')));
    showTip(e, ...tipFor(i, values[i], tot), ref != null ? tipRow('server p50', unit === 'ms' ? Math.round(ref * 50) + ' ms' : ref.toFixed(1)) : null);
  });
  hit.addEventListener('pointerleave', () => { rects.forEach((r) => r.setAttribute('class', 'barf')); hideTip(); });
  return s;
}

// ---------------------------------------------------------------- mouse: sensitivity and turn speed

function sensCard(play) {
  const card = el('div', { class: 'card' });
  const s = play.sens;
  card.append(el('h3', null, el('span', { text: 'Mouse sensitivity' }), el('span', { class: 'dim', text: 'estimate' })),
    el('div', { class: 'sub', text: 'Every turn is a whole number of mouse counts times one step, and the step gives the in-game slider' }));
  if (!s) {
    card.append(el('div', { class: 'empty dim', text: 'No clean estimate yet. It needs fights from the newest GrimML, and up/down mouse movement.' }));
    return card;
  }
  const changes = [];
  let prev = null;
  for (const [d, v] of Object.entries(s.days).sort(([a], [b]) => a.localeCompare(b))) {
    if (prev != null && Math.abs(v - prev) >= 1) changes.push([d, prev, v]);
    prev = v;
  }
  card.append(el('div', { class: 'sens' },
    el('div', { class: 'big' }, el('b', { class: 'num', text: s.pct.toFixed(1) }), el('small', { text: '%' })),
    el('div', { class: 'dim', text: Math.round(s.share * 100) + '% of ' + Math.round(s.windows) + ' window estimates within ±1%'
      + (changes.length ? ' · changed ' + changes.length + '×' : ' · steady') })));
  const c = s.bins;
  if (c.counts.length > 1) {
    const labels = c.counts.map((_, i) => (c.from + i * 0.5).toFixed(1));
    card.append(bars(c.counts, labels, '%', (i, v, tot) => [tipTitle(labels[i] + '%'), tipRow('windows', (100 * v / tot).toFixed(1) + '%')]));
  }
  if (changes.length) {
    card.append(el('div', { class: 'changes' }, ...changes.slice(-4).map(([d, a, b]) =>
      el('div', null, el('span', { class: 'dim', text: d + ' ' }), el('b', { class: 'num', text: a.toFixed(1) + '% → ' + b.toFixed(1) + '%' })))));
  }
  card.append(el('p', { class: 'note', text: 'No clean step at all (a low share) fits smoothing: cinematic camera, some mods, or aim assist moving the view. '
    + 'Mouse acceleration is not visible here: the server sees how far the view turned, not how fast the hand moved, so an acceleration curve can’t be drawn. The turn-speed chart is the closest view.' }));
  return card;
}

function turnCard(play) {
  const card = el('div', { class: 'card' });
  card.append(el('h3', null, el('span', { text: 'Turn speed' }), el('span', { class: 'dim', text: 'degrees a tick, near an opponent' })),
    el('div', { class: 'sub', text: 'How fast the view moves each tick. Each bar is double the one before, so slow tracking sits left and flicks sit right' }));
  if (!play.turn || !sum(play.turn)) {
    card.append(el('div', { class: 'empty dim', text: 'No turn data yet.' }));
    return card;
  }
  const edges = [0, 0.1, 0.2, 0.4, 0.8, 1.6, 3.2, 6.4, 12.8, 25.6];
  const labels = edges.map((e, i) => (i === 0 ? '<0.1' : i === edges.length - 1 ? '25.6+' : String(e)));
  card.append(bars(play.turn, labels, '°', (i, v, tot) => [
    tipTitle(i === 0 ? 'under 0.1° a tick' : i === edges.length - 1 ? '25.6°+ a tick' : edges[i] + '–' + edges[i + 1] + '° a tick'),
    tipRow('ticks', (100 * v / tot).toFixed(1) + '%'),
    tipNote(i <= 1 ? 'Holding still or tiny corrections.' : i <= 5 ? 'Tracking a moving opponent.' : 'Flicks and fast turns.')]));
  return card;
}

// ---------------------------------------------------------------- click gaps

// what the gap shape looks like; a hint, not a verdict
function clickShape(h) {
  const tot = sum(h);
  if (!tot) return null;
  const part = (a, b) => h.slice(a, b + 1).reduce((x, y) => x + y, 0) / tot;
  const fast = part(0, 1); const held = part(7, 8);
  const top = Math.max(...h) / tot;
  if (held >= 0.5) return 'Mostly a held button: Minecraft repeats a held right click every 200 ms.';
  if (fast >= 0.2) return 'Many gaps under 50 ms: butterfly or double-clicking.';
  if (top >= 0.6) return 'One gap length dominates: a very even rhythm. Worth a look if it is not a held button.';
  return 'Spread-out gaps: ordinary clicking by hand.';
}

function clicksCard(play) {
  const card = el('div', { class: 'card' });
  let side = play.gapR && sum(play.gapR) > (play.gapL ? sum(play.gapL) : 0) ? 'r' : 'l';
  const seg = el('div', { class: 'seg' });
  const holder = el('div');
  const draw = () => {
    seg.replaceChildren(...[['l', 'Left'], ['r', 'Right']].map(([m, t]) => {
      const b = el('button', { type: 'button', class: m === side ? 'on' : null, text: t });
      b.onclick = () => { side = m; draw(); };
      return b;
    }));
    const h = side === 'l' ? play.gapL : play.gapR;
    if (!h || !sum(h)) {
      holder.replaceChildren(el('div', { class: 'empty dim', text: 'No ' + (side === 'l' ? 'left' : 'right') + ' clicks yet.' }));
      return;
    }
    const labels = h.map((_, i) => String(i * 25));
    holder.replaceChildren(
      bars(h, labels, 'ms', (i, v, tot) => [tipTitle(i * 25 + '–' + (i * 25 + 24) + ' ms between clicks'), tipRow('gaps', (100 * v / tot).toFixed(1) + '%'),
        i <= 1 ? tipNote('Shorter than a normal click: butterfly or double-click.') : (i === 7 || i === 8) && side === 'r' ? tipNote('The 200 ms repeat of a held right click.') : null]),
      el('p', { class: 'note', text: clickShape(h) }));
  };
  card.append(el('h3', null, el('span', { text: 'Click gaps' }), seg),
    el('div', { class: 'sub', text: 'Time between one click and the next. The shape tells held buttons, butterfly, jitter and very even (macro-like) clicking apart' }), holder);
  draw();
  return card;
}

// ---------------------------------------------------------------- hotbar

function hotbarCard(play) {
  const card = el('div', { class: 'card' });
  const st = play.stats;
  card.append(el('h3', null, el('span', { text: 'Hotbar' }),
    el('span', { class: 'dim num', text: [st.keyShare ? Math.round(st.keyShare.mean * 100) + '% number keys' : null,
      st.scrollShare ? Math.round(st.scrollShare.mean * 100) + '% scroll' : null].filter(Boolean).join(' · ') })),
  el('div', { class: 'sub', text: 'Which slots they pick, and what usually sits in each one' }));
  const picks = play.slots;
  const layout = play.layout && play.layout[0] ? play.layout[0].slots : null;
  if ((!picks || !sum(picks)) && !layout) {
    card.append(el('div', { class: 'empty dim', text: 'No hotbar data yet.' }));
    return card;
  }
  const tot = picks ? sum(picks) || 1 : 1;
  const max = picks ? Math.max(...picks) / tot || 1 : 1;
  const row = el('div', { class: 'hotbar' });
  for (let i = 0; i < 9; i++) {
    const f = picks ? picks[i] / tot : 0;
    const bar = el('span', { class: 'b' }, el('i'));
    bar.firstChild.style.height = (f / max * 100).toFixed(1) + '%';
    const item = layout ? KINDS[layout[i]] || '' : '';
    const slot = el('div', { class: 'slot' }, bar, el('span', { class: 'n num', text: String(i + 1) }), el('span', { class: 'it', text: item || '·' }));
    hoverTip(slot, () => [tipTitle('Slot ' + (i + 1) + (item ? ' · ' + item : '')), tipRow('picked', (f * 100).toFixed(1) + '% of changes'),
      play.layout && play.layout.length > 1 ? tipNote('Other common layouts: ' + play.layout.slice(1).map((l) => KINDS[l.slots[i]] || 'empty').join(', ')) : null]);
    row.append(slot);
  }
  card.append(row);
  return card;
}

// ---------------------------------------------------------------- stat cards

function statCard(k, v) {
  const def = STATS[k];
  const card = el('div', { class: 'card stat' },
    el('div', { class: 'k', text: def.label }),
    el('div', { class: 'v' }, el('span', { text: fmtStat(k, v.mean) }), def.unit ? el('small', { text: def.unit }) : null),
    el('div', { class: 'c', text: (v.sd != null ? '± ' + fmtStat(k, v.sd) + ' ' + def.unit : 'from ' + Math.round(v.w || 0) + ' samples')
      + (v.p50 != null ? ' · p50 ' + fmtStat(k, v.p50) : '') }));
  const pos = el('div', { class: 'pos' }, el('span', { class: 'h' }));
  if (v.below != null && v.n >= 3) {
    const m = el('span', { class: 'm' });
    m.style.left = (v.below * 100).toFixed(1) + '%';
    pos.append(m);
  }
  card.append(pos);
  hoverTip(card, () => [tipTitle(def.label),
    tipRow('this player', fmtStat(k, v.mean) + ' ' + def.unit),
    v.sd != null ? tipRow('spread (±)', fmtStat(k, v.sd) + ' ' + def.unit) : tipRow('samples', String(Math.round(v.w || 0))),
    v.p50 != null ? tipRow('server p50', fmtStat(k, v.p50) + ' ' + def.unit) : null,
    v.below != null && v.n >= 3 ? tipRow('higher than', Math.round(v.below * 100) + '% of ' + v.n + ' players') : null,
    tipNote(def.help)]);
  return card;
}

// ---------------------------------------------------------------- trend chart with metric tabs

function trendCard(d, all) {
  const card = el('div', { class: 'card' });
  const days = all ? d.days : d.days.slice(-60);
  const metrics = [{ id: 'share', label: 'Flagged windows', get: (x) => x.share, fmt: (v) => pct(v, 1), ref: d.cohort.share.p50 }];
  for (const c of Object.keys(d.cohort.checks).sort((a, b) => d.cohort.checks[b].mean - d.cohort.checks[a].mean)) {
    metrics.push({ id: 'c:' + c, label: friendly(c), get: (x) => x.means[c] ?? null, fmt: (v) => fix(v), ref: d.cohort.checks[c].p50 });
  }
  for (const k of ['reactMs', 'onTarget', 'aimErr', 'flickOver', 'switchMs', 'cps', 'clickCv', 'fightDist', 'strafeHz', 'wtap', 'jumpReset', 'combo', 'dmgRatio']) {
    if (!d.play || !d.play.stats[k]) continue;
    metrics.push({ id: 's:' + k, label: STATS[k].label, get: (x) => (x.st || {})[k] ?? null, fmt: (v) => fmtStat(k, v) + (STATS[k].unit ? ' ' + STATS[k].unit : ''), ref: d.play.stats[k].p50 });
  }
  let cur = metrics[0];
  const tabs = el('div', { class: 'tabs' });
  const holder = el('div');
  const draw = () => {
    tabs.replaceChildren(...metrics.map((m) => {
      const b = el('button', { type: 'button', class: m === cur ? 'on' : null, text: m.label });
      b.onclick = () => { cur = m; draw(); };
      return b;
    }));
    holder.replaceChildren(line(days, cur));
  };
  card.append(tabs, holder);
  draw();
  return card;
}

function line(days, m) {
  const W = 1000; const H = 220; const L = 44; const B = 22; const T = 10; const R = 8;
  const s = svg('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': m.label + ' per day' });
  const pts = days.map((x) => ({ d: x.d, v: m.get(x), n: x.fights, a: x.alerts }));
  const vals = pts.map((p) => p.v).filter((v) => v != null);
  if (!vals.length) {
    const t = svg('text', { class: 'axis', x: W / 2, y: H / 2, 'text-anchor': 'middle' });
    t.textContent = 'No data for this in the last 60 days';
    s.append(t);
    return s;
  }
  const hi = Math.max(...vals, m.ref || 0) * 1.15 || 1;
  const x = (i) => (pts.length === 1 ? (L + W - R) / 2 : L + (i / (pts.length - 1)) * (W - L - R));
  const y = (v) => T + (H - T - B) * (1 - v / hi);
  for (const g of [0, 0.5, 1]) {
    s.append(svg('line', { class: 'grid', x1: L, x2: W - R, y1: y(hi * g), y2: y(hi * g) }));
    const t = svg('text', { class: 'axis', x: L - 6, y: y(hi * g) + 3, 'text-anchor': 'end' });
    t.textContent = m.fmt(hi * g);
    s.append(t);
  }
  const step = Math.max(1, Math.ceil(pts.length / 8));
  pts.forEach((p, i) => {
    if (i % step) return;
    const t = svg('text', { class: 'axis', x: x(i), y: H - 5, 'text-anchor': 'middle' });
    t.textContent = p.d.slice(5);
    s.append(t);
  });
  if (m.ref != null) s.append(svg('line', { class: 'ref', x1: L, x2: W - R, y1: y(m.ref), y2: y(m.ref) }));
  let dl = ''; let area = ''; let pen = false; let start = 0; let prev = -1;
  const flush = () => { if (prev >= 0 && start !== prev) area += `L${x(prev).toFixed(1)} ${H - B}L${x(start).toFixed(1)} ${H - B}Z`; };
  pts.forEach((p, i) => {
    if (p.v == null) { if (pen) flush(); pen = false; return; }
    if (!pen) { start = i; area += `M${x(i).toFixed(1)} ${y(p.v).toFixed(1)}`; } else area += `L${x(i).toFixed(1)} ${y(p.v).toFixed(1)}`;
    dl += (pen ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(p.v).toFixed(1);
    pen = true; prev = i;
  });
  if (pen) flush();
  s.append(svg('path', { class: 'area', d: area }), svg('path', { class: 'ln', d: dl }));
  pts.forEach((p, i) => { if (p.v != null && (i === 0 || pts[i - 1].v == null) && (i === pts.length - 1 || pts[i + 1].v == null)) s.append(svg('circle', { class: 'dot', cx: x(i), cy: y(p.v), r: 3.5 })); });
  const cross = svg('line', { class: 'cross', y1: T, y2: H - B, visibility: 'hidden' });
  const dot = svg('circle', { class: 'dot', r: 5, visibility: 'hidden' });
  s.append(cross, dot);
  const hit = svg('rect', { x: L, y: 0, width: W - L, height: H, fill: 'transparent' });
  s.append(hit);
  hit.addEventListener('pointermove', (e) => {
    const box = s.getBoundingClientRect();
    const fx = ((e.clientX - box.left) / box.width) * W;
    let best = -1; let bd = Infinity;
    pts.forEach((p, i) => { if (p.v != null && Math.abs(x(i) - fx) < bd) { bd = Math.abs(x(i) - fx); best = i; } });
    if (best < 0) return;
    const p = pts[best];
    cross.setAttribute('x1', x(best)); cross.setAttribute('x2', x(best)); cross.setAttribute('visibility', 'visible');
    dot.setAttribute('cx', x(best)); dot.setAttribute('cy', y(p.v)); dot.setAttribute('visibility', 'visible');
    showTip(e, tipTitle(p.d), tipRow(m.label, m.fmt(p.v)), m.ref != null ? tipRow('server p50', m.fmt(m.ref)) : null,
      tipRow('fights sampled', String(p.n)), tipRow('alerts', String(p.a)));
  });
  hit.addEventListener('pointerleave', () => { hideTip(); cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); });
  return s;
}

// ---------------------------------------------------------------- per-check breakdown

function checksCard(d) {
  const card = el('div', { class: 'card' });
  card.append(el('h3', null, el('span', { text: 'Checks' })), el('div', { class: 'sub', text: 'Average peak score per fight (30 days) and alerts (all time). Hover for the server comparison.' }));
  const det = Object.entries(d.checks).sort(([, a], [, b]) => b.alerts - a.alerts || b.max - a.max);
  if (!det.length) { card.append(el('div', { class: 'empty dim', text: 'No checks yet.' })); return card; }
  const t = table(['Check', 'Avg', '', 'Alerts', 'Top'], det.map(([c, v]) => {
    const co = d.cohort.checks[c];
    return [friendly(c), co ? fix(co.mean) : '–', meter(co ? co.mean : 0), v.alerts, v.alerts ? v.maxConf + '%' : '–'];
  }), [1, 3, 4]);
  [...t.tBodies[0].rows].forEach((tr, i) => {
    const [c, v] = det[i];
    const co = d.cohort.checks[c];
    hoverTip(tr, () => [tipTitle(friendly(c)),
      co ? tipRow('avg peak score', fix(co.mean)) : null, co ? tipRow('server p50', fix(co.p50)) : null,
      co && rankText(co.below, co.n) ? tipRow('rank', rankText(co.below, co.n)) : null,
      tipRow('highest window', v.w ? fix(v.max) : '–'), tipRow('alerts', String(v.alerts))]);
  });
  card.append(t);
  return card;
}

// ---------------------------------------------------------------- custom scrollbars

// a thin thumb that shows while scrolling or hovering the edge and can be dragged; the native bars are hidden in CSS
const bars_ = new Map();
function scrollbar(target, host) {
  if (bars_.has(target)) { bars_.get(target)(); return; }
  const isPage = target === document.scrollingElement;
  const thumb = el('div', { class: 'sbar' + (isPage ? '' : ' in'), 'aria-hidden': 'true' });
  (isPage ? document.body : host).append(thumb);
  let hideT = 0;
  const box = () => (isPage ? { top: 52, height: window.innerHeight - 52 } : { top: 0, height: host.clientHeight });
  const update = (show) => {
    const { top, height } = box();
    const total = target.scrollHeight; const view = target.clientHeight;
    if (total <= view + 1) { thumb.hidden = true; return; }
    thumb.hidden = false;
    const h = Math.max(30, (height * view) / total);
    const y = top + ((height - h) * target.scrollTop) / (total - view);
    thumb.style.height = h + 'px';
    thumb.style.top = y + 'px';
    if (show) {
      thumb.classList.add('on');
      clearTimeout(hideT);
      hideT = setTimeout(() => thumb.classList.remove('on'), 900);
    }
  };
  (isPage ? window : target).addEventListener('scroll', () => update(true), { passive: true });
  window.addEventListener('resize', () => update(false));
  thumb.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    thumb.setPointerCapture(e.pointerId);
    thumb.classList.add('drag');
    const y0 = e.clientY; const s0 = target.scrollTop;
    const { height } = box();
    const ratio = (target.scrollHeight - target.clientHeight) / (height - thumb.offsetHeight);
    const move = (ev) => { target.scrollTop = s0 + (ev.clientY - y0) * ratio; };
    const up = () => { thumb.classList.remove('drag'); thumb.removeEventListener('pointermove', move); thumb.removeEventListener('pointerup', up); };
    thumb.addEventListener('pointermove', move);
    thumb.addEventListener('pointerup', up);
  });
  bars_.set(target, () => update(false));
  update(false);
}
function scrollbars() {
  scrollbar(document.scrollingElement);
  if (!$('side').hidden) scrollbar($('queue'), $('queue').parentElement);
}

// #p=<id> (from the admin panel's search) opens that player in a server session
function wanted() {
  const p = new URLSearchParams(location.hash.slice(1)).get('p');
  return me && me.scope === 'server' && /^[0-9a-f]{16}$/.test(p || '') ? p : null;
}

// a new link opened in the same tab only changes the #fragment, which does not reload the page
window.addEventListener('hashchange', () => {
  if (location.hash.includes('t=')) location.reload();
  else if (wanted()) openPlayer(wanted());
});
start();
