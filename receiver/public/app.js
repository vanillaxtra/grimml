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
  const out = el('button', { text: 'Sign out', type: 'button' });
  out.onclick = async () => { await api('/grimml/v1/web/logout', { method: 'POST' }).catch(() => {}); gate('Signed out'); };
  $('who').replaceChildren(el('span', { class: 'dim', text: 'expires in ' + (mins >= 60 ? Math.floor(mins / 60) + ' h ' : '') + (mins % 60) + ' min' }), out);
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
      el('span', { class: 'sub' }, chip(s.status), el('span', { class: 'dim', text: ago(s.last) })));
    li.onclick = () => openPlayer(s.p);
    li.onkeydown = (e) => { if (e.key === 'Enter') openPlayer(s.p); };
    return li;
  }));
}
$('search').oninput = renderList;

function chip(status) {
  return el('span', { class: 'chip ' + status, text: STATUS[status] || status });
}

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

function renderPlayer(d) {
  const s = d.summary;
  const name = displayName(d.p);
  const main = $('main');
  main.replaceChildren();
  main.scrollTop = 0;

  // header card
  const verify = me.scope === 'player'
    ? el('span', { class: 'verify ' + (nameOk ? 'ok' : 'no'), text: nameOk ? 'name signed by the server' : 'name not verified' })
    : names.has(d.p) ? el('span', { class: 'verify ok', text: 'name signed by the server' }) : null;
  const meta = el('div', { class: 'meta' },
    el('span', { class: 'mono', text: 'id ' + d.p }),
    el('span', { text: 'first seen ' + date(d.first) }),
    el('span', { text: 'last fight ' + ago(d.last) }),
    el('span', { text: d.fights + ' fights sampled' }),
    s.label ? el('span', { text: 'staff label: ' + s.label.label + (s.label.kind ? ' (' + s.label.kind + ')' : '') + ', ' + date(s.label.t) }) : null);
  const head = el('section', { class: 'card head' },
    el('div', { class: 'avatar', text: name.replace(/^player /, '').slice(0, 2).toUpperCase() }),
    el('div', { class: 'ident' },
      el('h1', null, el('span', { text: name }), chip(s.status), verify),
      el('div', { class: 'dim', text: s.alerts30 + ' alert' + (s.alerts30 === 1 ? '' : 's') + ' and ' + s.fights30 + ' sampled fight' + (s.fights30 === 1 ? '' : 's') + ' in the last 30 days' }),
      meta),
    el('div', { class: 'rings' },
      ring(s.share30, pct(s.share30, 1), 'Flagged windows', rankText(d.cohort.share.below, d.cohort.players), s.status),
      ring(null, String(s.alerts30), 'Alerts · 30 d', s.top ? 'top score: ' + friendly(s.top.check) : null, null)));
  main.append(head);
  main.append(el('p', { class: 'note', text: 'Built from the fights this server sent with telemetry: every alerted and borderline fight, a matching number of quiet ones and a small random slice, weighted back to all fights. A score is a model’s output, not proof: use it to decide where to look, then check the player yourself.' }));

  // per check tiles
  const checks = Object.keys(d.cohort.checks).sort((a, b) => (d.cohort.checks[b].mean - d.cohort.checks[a].mean));
  main.append(el('h2', null, el('span', { text: 'Checks' }), el('span', { class: 'dim', text: 'average peak score per fight, last 30 days, vs the ' + d.cohort.players + ' players on this server' })));
  const tiles = el('div', { class: 'tiles' });
  const days = d.days.slice(-60);
  tiles.append(tile('Flagged windows', pct(s.share30, 1), d.cohort.share.p50 == null ? null : pct(d.cohort.share.p50, 1),
    rankText(d.cohort.share.below, d.cohort.players), days.map((x) => ({ d: x.d, v: x.share, n: x.fights })), d.cohort.share.p50, (v) => pct(v, 1)));
  for (const c of checks) {
    const co = d.cohort.checks[c];
    tiles.append(tile(friendly(c), fix(co.mean), fix(co.p50), rankText(co.below, co.n),
      days.map((x) => ({ d: x.d, v: x.means[c] ?? null, n: x.fights })), co.p50, (v) => fix(v)));
  }
  if (!checks.length) tiles.append(el('div', { class: 'dim', text: 'No fights in the last 30 days.' }));
  main.append(tiles);

  // detectors + labels side by side
  const grid = el('div', { class: 'grid2' });
  const det = Object.entries(d.checks).sort(([, a], [, b]) => b.alerts - a.alerts || b.max - a.max);
  grid.append(section('Alerts by check', 'all time', table(['Check', 'Alerts', 'Top conf.', 'Highest score', ''],
    det.map(([c, v]) => [friendly(c), v.alerts, v.alerts ? v.maxConf + '%' : '–', v.w ? fix(v.max) : '–', meter(v.w ? v.max : 0)]), [1, 2, 3])));
  const marks = [...d.labels.map((l) => [when(l.t), 'Staff label', l.label + (l.kind ? ' (' + l.kind + ')' : '')]),
    ...d.bans.map((b) => [when(b.t), 'Banned', b.how === 'vanilla' ? 'server ban list' : 'kicked with a ban message'])];
  grid.append(section('Labels and bans', null, marks.length ? table(['When', 'What', 'Detail'], marks) : el('div', { class: 'empty dim', text: 'None.' })));
  main.append(grid);

  const alerts = d.alerts.slice().reverse().slice(0, 30);
  main.append(section('Recent alerts', alerts.length ? 'newest ' + alerts.length : null, alerts.length
    ? table(['When', 'Check', 'Confidence', 'Flagged windows'], alerts.map((a) => [when(a.t), friendly(a.check), a.conf + '%',
      a.windows == null ? '–' : a.flagged + ' / ' + a.windows]), [2, 3])
    : el('div', { class: 'empty dim', text: 'No alerts.' })));

  const fights = d.fightsRecent.slice().reverse();
  main.append(section('Recent sampled fights', fights.length ? 'newest ' + fights.length : null, fights.length
    ? table(['Started', 'Length', 'Windows', 'Flagged', 'Band', 'Top check'], fights.map((f) => {
      const top = Object.entries(f.max || {}).sort(([, a], [, b]) => b - a)[0];
      return [when(f.t), Math.max(1, Math.round((f.end - f.t))) + ' s', f.windows, f.flagged, f.band + (f.banned ? ' · banned' : ''),
        top ? friendly(top[0]) + ' ' + fix(top[1]) : '–'];
    }), [1, 2, 3])
    : el('div', { class: 'empty dim', text: 'No fights.' })));

  main.append(el('p', { class: 'foot', text: 'Quiet means nothing was flagged in the fights that were sent, not that the player is clean. Players with grimml.bypass.telemetry never show here. Profiles update after each upload from the server (every upload-every-minutes).' }));
}

function section(title, sub, body) {
  return el('section', null, el('h2', null, el('span', { text: title }), sub ? el('span', { class: 'dim', text: sub }) : null),
    el('div', { class: 'card tw' }, body));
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

function ring(frac, big, label, cap, status) {
  const r = 38; const c = 2 * Math.PI * r;
  const s = svg('svg', { width: 92, height: 92, viewBox: '0 0 92 92', role: 'img', 'aria-label': label + ' ' + big });
  s.append(svg('circle', { cx: 46, cy: 46, r, fill: 'none', stroke: 'var(--line)', 'stroke-width': 6 }));
  if (frac != null) {
    const color = status === 'cheat' || status === 'banned' || status === 'flagged' ? 'var(--crit)' : status === 'review' ? 'var(--warn)' : 'var(--acc)';
    s.append(svg('circle', { cx: 46, cy: 46, r, fill: 'none', stroke: color, 'stroke-width': 6, 'stroke-linecap': 'round',
      'stroke-dasharray': `${Math.max(0.001, Math.min(1, frac)) * c} ${c}`, transform: 'rotate(-90 46 46)' }));
  }
  const t = svg('text', { x: 46, y: 53, 'text-anchor': 'middle', class: 'big' });
  t.textContent = big;
  s.append(t);
  return el('div', { class: 'ring' }, s, el('div', { class: 'lab', text: label }), cap ? el('div', { class: 'cap', text: cap }) : null);
}

// one check: the big number, the server median and rank, and a 60-day line with the median dashed
function tile(title, value, p50, rank, points, ref, format) {
  const t = el('div', { class: 'card tile' },
    el('div', { class: 'k' }, el('span', { text: title })),
    el('div', { class: 'v', text: value }),
    el('div', { class: 's' }, el('span', { text: 'p50 ' }), el('b', { text: p50 ?? '–' }), rank ? el('span', { text: '  ·  ' + rank }) : null));
  t.append(spark(points, ref, format, title));
  return t;
}

function spark(points, ref, format, title) {
  const W = 220; const H = 46; const pad = 4;
  const s = svg('svg', { class: 'spark', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', role: 'img',
    'aria-label': title + ' per day, last ' + points.length + ' days' });
  const vals = points.map((p) => p.v).filter((v) => v != null);
  s.append(svg('line', { class: 'base', x1: 0, x2: W, y1: H - 0.5, y2: H - 0.5 }));
  if (!vals.length) return s;
  const hi = Math.max(...vals, ref || 0) * 1.1 || 1;
  const x = (i) => (points.length === 1 ? W / 2 : pad + (i / (points.length - 1)) * (W - 2 * pad));
  const y = (v) => H - 2 - (v / hi) * (H - 8);
  if (ref != null) s.append(svg('line', { class: 'ref', x1: 0, x2: W, y1: y(ref), y2: y(ref) }));
  let dpath = ''; let pen = false; let lastI = -1;
  points.forEach((p, i) => {
    if (p.v == null) { pen = false; return; }
    dpath += (pen ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(p.v).toFixed(1);
    pen = true; lastI = i;
  });
  s.append(svg('path', { class: 'ln', d: dpath, 'vector-effect': 'non-scaling-stroke' }));
  if (lastI >= 0) s.append(svg('circle', { class: 'end', cx: x(lastI), cy: y(points[lastI].v), r: 3.5 }));
  // hover: nearest day with a value
  const cross = svg('line', { class: 'cross', y1: 0, y2: H, visibility: 'hidden' });
  const dot = svg('circle', { class: 'hov', r: 4, visibility: 'hidden' });
  s.append(cross, dot);
  const hit = svg('rect', { x: 0, y: 0, width: W, height: H, fill: 'transparent' });
  s.append(hit);
  const tip = $('tip');
  hit.addEventListener('pointermove', (e) => {
    const box = s.getBoundingClientRect();
    const fx = ((e.clientX - box.left) / box.width) * W;
    let best = -1; let bd = Infinity;
    points.forEach((p, i) => { if (p.v != null && Math.abs(x(i) - fx) < bd) { bd = Math.abs(x(i) - fx); best = i; } });
    if (best < 0) return;
    const p = points[best];
    cross.setAttribute('x1', x(best)); cross.setAttribute('x2', x(best)); cross.setAttribute('visibility', 'visible');
    dot.setAttribute('cx', x(best)); dot.setAttribute('cy', y(p.v)); dot.setAttribute('visibility', 'visible');
    tip.replaceChildren(el('div', null, el('b', { text: p.d })),
      el('div', { class: 'r' }, el('span', { text: title }), el('b', { text: format(p.v) })),
      ref != null ? el('div', { class: 'r' }, el('span', { text: 'server p50' }), el('b', { text: format(ref) })) : null,
      el('div', { class: 'r' }, el('span', { text: 'fights' }), el('b', { text: String(p.n) })));
    tip.hidden = false;
    tip.style.left = Math.min(window.innerWidth - tip.offsetWidth - 8, e.clientX + 14) + 'px';
    tip.style.top = (e.clientY - tip.offsetHeight - 10) + 'px';
  });
  hit.addEventListener('pointerleave', () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); });
  return s;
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
