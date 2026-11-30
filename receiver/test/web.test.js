/*
 * End-to-end check of the profile pages: starts the real receiver on a temp folder, registers a web key, uploads
 * fights, then opens sessions with good and bad links and checks what each session may see.
 *   npm test
 * If the detector has been built (mvn test in detector/), it also checks a link made by the Java plugin code.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { spawn, execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grimml-web-'));
const PORT = 20000 + Math.floor(Math.random() * 20000);
const BASE = `http://127.0.0.1:${PORT}/grimml/v1`;
const S = crypto.randomBytes(16).toString('hex');
const KEY = crypto.randomBytes(32).toString('hex');
const A = 'aaaaaaaaaaaaaaaa';
const B = 'bbbbbbbbbbbbbbbb';
const ADMIN = crypto.randomBytes(24).toString('hex');

const sha16 = (t) => crypto.createHash('sha256').update(t).digest('hex').slice(0, 16);
function token(claims, key = KEY) {
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return body + '.' + crypto.createHmac('sha256', Buffer.from(key, 'hex')).update(body).digest('base64url');
}
function claims(extra) {
  const now = Math.floor(Date.now() / 1000);
  return { v: 1, s: S, r: 'player', p: A, nh: sha16('steve'), iat: now, exp: now + 600, n: crypto.randomBytes(18).toString('base64url'), ...extra };
}
const check = (ok, what) => assert.ok(ok, what);
const bins = (len, i, v) => { const a = new Array(len).fill(0); a[i] = v; return a; };
const zone = (i, n) => { const a = new Array(201).fill(0); a[i] = n; return a; };
async function req(p, { method = 'GET', body, cookie, headers = {} } = {}) {
  const r = await fetch(BASE + p, { method, body, headers: { ...headers, ...(cookie ? { Cookie: cookie } : {}) } });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* html */ }
  return { status: r.status, json, text, cookie: (r.headers.get('set-cookie') || '').split(';')[0], headers: r.headers };
}
const open = (t) => req('/web/session', { method: 'POST', body: JSON.stringify({ token: t }), headers: { 'Content-Type': 'application/json' } });
const register = (server, key) => req('/web/register', { method: 'POST', body: JSON.stringify({ key }), headers: { 'X-GrimML-Server': server } });

test('profile pages: links, sessions and scoping', async (t) => {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'receiver.js')], {
    env: { ...process.env, TELEMETRY_DIR: dir, RECEIVER_PORT: String(PORT), RECEIVER_HOST: '127.0.0.1',
      ADMIN_TOKEN: ADMIN, ADMIN_IPS: '' }, stdio: ['ignore', 'pipe', 'inherit'] });
  child.stdout.on('data', () => {});
  try {
    for (let i = 0; i < 50; i++) {
      try { if ((await req('/status')).status === 200) break; } catch { /* not up yet */ }
      await new Promise((r) => setTimeout(r, 100));
    }

    // page and assets are public (they hold no data) and locked down
    const page = await req('/web/');
    check(page.status === 200 && page.text.includes('app.js') && /script-src 'self'/.test(page.headers.get('content-security-policy')), 'page served with CSP');

    // admin panel: page served, data refused without the token and the visitor's IP shown
    check((await req('/admin')).status === 200, 'admin page served');
    const ad = await req('/admin/data');
    check(ad.status === 401 && ad.json.yourIp === '127.0.0.1', 'admin data refused without the token, shows your IP');

    // register: first key wins
    check((await register(S, KEY)).status === 201, 'register new key');
    check((await register(S, KEY)).status === 200, 'register same key again');
    check((await register(S, crypto.randomBytes(32).toString('hex'))).status === 409, 'different key refused');
    check((await register('nothex', KEY)).status === 400, 'bad server id refused');

    // upload: A has one alerted fight (all sent) and one quiet fight sent with keep 0.5; B one quiet fight
    const now = Math.floor(Date.now() / 1000);
    const lines = [
      { type: 'header', schema: 5, plugin: 'test', mc: '1.21', models: 12, features: ['trig_entry_to_click_ticks_mean', 'cps', 'x'], lines: 6 },
      { type: 'fight', g: 1, p: A, t: now - 3600, end: now - 3500, windows: 10, flagged: 5, band: 'high', keep: 1, rand: false, max: { MLKillAura: 0.9 } },
      { type: 'window', g: 1, p: A, t: now - 3600, a: 3, e: 9, f: [3, 12.4, 1], s: { MLKillAura: 0.9 }, z: zone(115, 6), hp: [-12, 140, 20, 95],
        // play style: unknown names are dropped, sensitivity estimates under 0.8 fit are ignored
        x: { flkN: 2, flkOver: 1, comboS: 5, comboN: 2, comboMax: 3, bogus: 5 }, ts: bins(10, 3, 4), gr: bins(20, 8, 3),
        hb: bins(9, 2, 1), hl: [1, 0, 0, 0, 0, 0, 0, 0, 11], sens: [87.5, 0.93] },
      { type: 'window', g: 2, p: A, t: now - 1800, a: 3, e: 9, f: [1, null, 1], s: { MLKillAura: 0.1 }, z: zone(200, 2),
        x: { flkN: 1, flkOver: 1 }, sens: [90, 0.5] },
      { type: 'alert', p: A, t: now - 3550, check: 'MLKillAura', conf: 87, flagged: 5, windows: 10 },
      { type: 'fight', g: 2, p: A, t: now - 1800, end: now - 1700, windows: 10, flagged: 0, band: 'low', keep: 0.5, rand: false, max: { MLKillAura: 0.1 } },
      { type: 'label', p: A, t: now - 1000, label: 'cheat', kind: 'killaura' },
      { type: 'fight', g: 3, p: B, t: now - 900, end: now - 850, windows: 8, flagged: 0, band: 'low', keep: 1, rand: true, max: { MLKillAura: 0.05 } },
      // a plugin that reports every fight ("all"): a fight not sent in full arrives as one fsum line; both count once
      { type: 'fsum', g: 4, p: B, t: now - 600, end: now - 540, windows: 4, flagged: 2, band: 'low', keep: 0.25, rand: false,
        max: { MLKillAura: 0.6 }, all: true, n: 4, fs: [8, 40, 0], fq: [20, 410, 0], fn: [4, 4, 0], rh: bins(16, 2, 4),
        ch: bins(21, 10, 4), z: zone(50, 3), hp: [5, 100], x: { flkN: 4, flkOver: 2 }, hls: [[1, 2, 0, 0, 0, 0, 0, 0, 11, 4]], sv: [100, 100.5] },
      { type: 'fight', g: 5, p: B, t: now - 300, end: now - 280, windows: 2, flagged: 0, band: 'low', keep: 0.25, rand: false, max: {}, all: true },
      { type: 'window', g: 5, p: B, t: now - 300, a: 1, e: 2, f: [4, 8, 1], s: { MLKillAura: 0.1 } },
    ];
    // window 1 (keep 1): 150 ms, 12.4 CPS; window 2 (keep 0.5, so weight 2): 50 ms -> mean (150 + 2 * 50) / 3
    const gz = zlib.gzipSync(lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    const up = await fetch(BASE + '/upload', { method: 'POST', body: gz, headers: { 'X-GrimML-Server': S, 'Content-Type': 'application/gzip' } });
    check(up.status === 201, 'upload stored');

    // nothing without a session
    check((await req('/web/api/me')).status === 401, 'no cookie: me refused');
    check((await req('/web/api/player?p=' + A)).status === 401, 'no cookie: typing a player id gets nothing');
    check((await req('/web/api/player?p=' + A, { cookie: 'gml_web=' + 'x'.repeat(43) })).status === 401, 'made-up cookie refused');

    // bad links
    check((await open(token(claims(), crypto.randomBytes(32).toString('hex')))).status === 401, 'link signed with another key refused');
    const old = claims({ iat: now - 2000, exp: now - 1400 });
    check((await open(token(old))).json.error.includes('expired'), 'expired link refused');
    check((await open(token(claims({ exp: now + 99999 })))).status === 401, 'link valid too long refused');
    check((await open(token(claims({ s: crypto.randomBytes(16).toString('hex') })))).json.error.includes('no web key'), 'unknown server refused');
    const good = token(claims());
    check((await open(good.slice(0, -2) + (good.endsWith('AA') ? 'BB' : 'AA'))).status === 401, 'tampered signature refused');

    // a player link: one use, sees only that player
    const s1 = await open(good);
    check(s1.status === 200 && /HttpOnly/.test(s1.headers.get('set-cookie')) && /SameSite=Strict/.test(s1.headers.get('set-cookie')), 'player link opens an HttpOnly session');
    check((await open(good)).json.error.includes('already opened'), 'same link twice refused');
    const me = (await req('/web/api/me', { cookie: s1.cookie })).json;
    check(me.scope === 'player' && me.p === A && me.nh === sha16('steve'), 'me: player scope with signed name hash');

    let pa;
    for (let i = 0; i < 50; i++) { // the upload is read just after it is stored
      pa = await req('/web/api/player', { cookie: s1.cookie });
      if (pa.status === 200) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    check(pa.status === 200, 'player profile loads');
    const sm = pa.json.summary;
    // weighted: windows 10*1 + 10*2 = 30, flagged 5*1 + 0 = 5
    check(Math.abs(sm.share30 - 5 / 30) < 1e-3, `flagged share weighted by 1/keep (${sm.share30})`);
    check(sm.status === 'cheat' && sm.alerts30 === 1 && pa.json.fights === 2, `status ${sm.status}, alerts ${sm.alerts30}, fights ${pa.json.fights}`);
    check(pa.json.cohort.checks.MLKillAura && pa.json.cohort.players === 2, 'cohort numbers present');
    const play = pa.json.play;
    check(Math.abs(play.stats.reactMs.mean - 250 / 3) < 0.01 && play.stats.cps.mean === 12.4, `play stats from windows, weighted (${JSON.stringify(play.stats)})`);
    check(play.react[3] === 1 && play.react[1] === 2 && play.cps[12] === 1, 'histograms');
    check(play.z[115] === 6 && play.z[200] === 4 && play.z.length === 201, 'aim grid summed, weighted by 1 / keep');
    check(JSON.stringify(play.hits) === '[[-12,140],[20,95]]' && pa.json.hits === undefined, 'exact hit positions, without times');
    // play style: g 1 counts once, g 2 (keep 0.5) twice
    check(play.stats.flickOver.mean === 0.75 && play.stats.combo.mean === 2.5 && play.stats.comboMax.mean === 3
      && play.stats.bogus === undefined, `play-style sums turned into shares (${JSON.stringify(play.stats.flickOver)})`);
    check(play.turn[3] === 4 && play.gapR[8] === 3 && play.slots[2] === 1, 'turn speed, click gap and hotbar histograms');
    check(play.layout[0].slots[8] === 11 && play.sens.pct === 87.5 && play.sens.share === 1, `layout and sensitivity (${JSON.stringify(play.sens)})`);
    const f1 = pa.json.fightsRecent.find((f) => f.band === 'high');
    check(f1.st && f1.st.cps === 12.4 && f1.st.combo === 2.5, `per-fight numbers (${JSON.stringify(f1.st)})`);
    check(pa.json.days.some((x) => x.st && x.st.reactMs > 50 && x.st.reactMs < 150), 'per-day play stats for the trend chart');
    check((await req('/web/api/player?p=' + B, { cookie: s1.cookie })).status === 403, 'player link cannot open another player');
    check((await req('/web/api/players', { cookie: s1.cookie })).status === 403, 'player link cannot list players');

    // a server link sees every player of its own server, and nothing of another server
    const list = 'aaaaaaaaaaaaaaaa:Steve';
    const s2 = await open(token(claims({ r: 'server', p: undefined, nh: undefined, nm: sha16(list) })));
    check(s2.status === 200, 'server link opens');
    const pl = (await req('/web/api/players', { cookie: s2.cookie })).json;
    check(pl.total === 2 && pl.players[0].p === A, 'server list: both players, flagged first');
    const pb = await req('/web/api/player?p=' + B, { cookie: s2.cookie });
    check(pb.status === 200, 'server link opens any of its players');
    // B: fight 3 (8 windows, old style), the fsum (4) and a full fight (2), all weight 1 -> 2 flagged of 14
    const bp = pb.json.play;
    check(Math.abs(pb.json.summary.share30 - 2 / 14) < 1e-3 && pb.json.fights === 3, `fsum and "all" fights count once (${pb.json.summary.share30})`);
    check(bp.stats.reactMs.mean === 120 && bp.stats.reactMs.sd === 60 && bp.stats.cps.mean === 9.6,
      `stats from the summed fight and the window (${JSON.stringify(bp.stats.reactMs)})`);
    check(bp.react[2] === 4 && bp.react[4] === 1 && bp.cps[10] === 4 && bp.z[50] === 3 && JSON.stringify(bp.hits) === '[[5,100]]',
      'fsum histograms, aim grid and hits');
    check(bp.stats.flickOver.mean === 0.5 && bp.layout[0].slots[8] === 11 && bp.sens.pct === 100, 'fsum play style');
    const fsum = pb.json.fightsRecent.find((f) => f.sum);
    check(fsum && fsum.st.reactMs === 100 && fsum.st.cps === 10, `summed fight in the fight table (${JSON.stringify(fsum)})`);
    check(pb.json.playAll && pb.json.playAll.stats.reactMs.mean === 120, 'all-time play style');
    check((await req('/web/api/player?p=../../x', { cookie: s2.cookie })).status === 400, 'path tricks refused');

    // admin panel: find a player by id on any server, open that server's profile pages
    const bearer = { Authorization: 'Bearer ' + ADMIN };
    const asJson = { ...bearer, 'Content-Type': 'application/json' };
    check((await req('/admin/find?q=aaaa')).status === 401, 'admin find refused without the token');
    const found = (await req('/admin/find?q=AAAA', { headers: bearer })).json;
    check(found.players.length === 1 && found.players[0].p === A && found.players[0].server === S && found.players[0].status === 'cheat',
      'admin find: id prefix on any server');
    check((await req('/admin/find?q=zz', { headers: bearer })).status === 400, 'admin find: too short / not hex refused');
    const srv = (await req('/admin/data', { headers: bearer })).json.servers.find((x) => x.server === S);
    check(srv.players === 2 && srv.flagged === 1, 'admin data: profile counts per server');
    check((await req('/admin/open', { method: 'POST', body: JSON.stringify({ server: S }), headers: { 'Content-Type': 'application/json' } })).status === 401, 'admin open refused without the token');
    check((await req('/admin/open', { method: 'POST', body: JSON.stringify({ server: S }), headers: { ...bearer, 'Content-Type': 'text/plain' } })).status === 415,
      'admin open: a form-style POST (another site) refused');
    check((await req('/admin/open', { method: 'POST', body: JSON.stringify({ server: 'x' }), headers: asJson })).status === 400, 'admin open: bad server id');
    const s3 = await req('/admin/open', { method: 'POST', body: JSON.stringify({ server: S }), headers: asJson });
    check(s3.status === 200 && /Path=\/grimml\/v1\/web; HttpOnly/.test(s3.headers.get('set-cookie')), 'admin open: web session cookie');
    const me3 = (await req('/web/api/me', { cookie: s3.cookie })).json;
    check(me3.admin === true && me3.scope === 'server' && me3.nm === null, 'admin session: server scope, marked admin, no names');
    check((await req('/web/api/players', { cookie: s3.cookie })).json.total === 2, 'admin session lists the server');
    check((await req('/web/api/player?p=' + B, { cookie: s3.cookie })).status === 200, 'admin session opens any player there');

    // sign out
    await req('/web/logout', { method: 'POST', cookie: s2.cookie });
    check((await req('/web/api/me', { cookie: s2.cookie })).status === 401, 'signed out session refused');

    // a link made by the Java plugin code works here
    const classes = path.join(__dirname, '..', '..', 'detector', 'target');
    const javaLink = fs.existsSync(path.join(classes, 'test-classes', 'dev', 'grimml', 'detect', 'telemetry', 'WebLinkSelfCheck.class'));
    if (javaLink) {
      const tdir = fs.mkdtempSync(path.join(os.tmpdir(), 'grimml-jt-'));
      const S2 = crypto.randomBytes(16).toString('hex');
      const K2 = crypto.randomBytes(32).toString('hex');
      fs.writeFileSync(path.join(tdir, 'server-id'), S2);
      fs.writeFileSync(path.join(tdir, 'web-key'), K2);
      await register(S2, K2);
      const cp = [path.join(classes, 'classes'), path.join(classes, 'test-classes')].join(path.delimiter);
      const link = execFileSync('java', ['-cp', cp, 'dev.grimml.detect.telemetry.WebLinkSelfCheck', tdir, BASE + '/upload',
        crypto.randomUUID(), 'Jeb_'], { encoding: 'utf8' }).trim().split('\n').pop();
      const frag = new URLSearchParams(link.slice(link.indexOf('#') + 1));
      const sj = await open(frag.get('t'));
      const mj = sj.status === 200 ? (await req('/web/api/me', { cookie: sj.cookie })).json : {};
      check(link.startsWith(BASE + '/web/#t=') && sj.status === 200 && mj.nh === sha16(frag.get('n').toLowerCase()) && frag.get('n') === 'Jeb_',
        'Java-made link opens a session here and its name checks out');
    } else {
      t.diagnostic('skipped the Java link check (build detector first: mvn test in detector/)');
    }

    // one line per session: player link, server link, admin open, and the Java-made link when the detector is built
    // (a clean checkout, like CI, has no detector/target). The receiver appends without waiting, so give it a moment.
    const sessions = javaLink ? 4 : 3;
    const readAudit = () => fs.readFileSync(path.join(dir, 'web-access.jsonl'), 'utf8').trim().split('\n');
    for (let i = 0; i < 20 && readAudit().length < sessions; i++) await new Promise((r) => setTimeout(r, 50));
    const audit = readAudit();
    check(audit.length >= sessions && !audit.join('').includes('Steve'), 'every session audited, no names in the log');
    check(audit.some((l) => JSON.parse(l).by === 'admin'), 'admin sessions audited as admin');
  } finally {
    child.kill();
    await new Promise((r) => child.once('exit', r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
