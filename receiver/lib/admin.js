/*
 * Admin panel for the telemetry receiver. Nobody gets in until admin.json (next to receiver.js) or the environment
 * allows them; until then the page only shows the visitor's own IP, to paste into admin.json.
 *
 *   admin.json   {"ips": ["203.0.113.7"], "token": ""}   re-read when it changes, no restart needed
 *   ips          IPs (or CIDR ranges) that open the panel with no token. Behind Cloudflare the visitor's IP is read
 *                from CF-Connecting-IP, but only when the connection really comes from Cloudflare's ranges, so it
 *                can't be faked by connecting to the receiver's port directly.
 *   token        16+ characters (use 32+ random ones): works from any IP.
 *   ADMIN_IPS / ADMIN_TOKEN environment variables are added to the file's values, for hosts that allow them.
 *
 *   GET  /grimml/v1/admin               the page (asks for the token, keeps it for the browser tab only)
 *   GET  /grimml/v1/admin/data          JSON: storage, limits, servers, recent uploads      (Bearer token)
 *   GET  /grimml/v1/admin/file?f=<file> download one upload, <file> as listed in index.jsonl (Bearer token)
 *   POST /grimml/v1/admin/pause         {"paused": true|false}: stop or resume taking uploads (Bearer token)
 *   GET  /grimml/v1/admin/find?q=<hex>  players on any server whose id starts with q (4-16 hex)    (Bearer token)
 *   POST /grimml/v1/admin/open          {"server": "<32 hex>"}: opens the profile pages for that server in this browser,
 *                                       the same view as /grimml web but without names (Bearer token)
 * Names never reach the receiver, so players are looked up by id: /grimml web <player> in game shows it.
 * POSTs must be sent as application/json, so another site can't make an admin's browser send one (it would need CORS).
 *
 * Wrong tokens are limited to 20 per IP per hour.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { blockList, has, visitorIp } = require('./net');

const FILE = /^\d{4}-\d{2}-\d{2}\/[0-9a-f]{32}-\d{1,16}-[0-9a-f]{8}\.jsonl\.gz$/;
const BAD_PER_HOUR = 20;

// admin.json next to receiver.js ({"ips": ["1.2.3.4"], "token": "..."}) plus ADMIN_IPS / ADMIN_TOKEN. The file is
// re-read whenever it changes, so editing it in the host's file manager needs no restart.
let configFile = null;
let cfg = { mtime: NaN };

function settings() {
  let mtime = -1;
  try { mtime = fs.statSync(configFile).mtimeMs; } catch { /* no file */ }
  if (mtime === cfg.mtime) return cfg;
  let file = {};
  if (mtime >= 0) {
    try { file = JSON.parse(fs.readFileSync(configFile, 'utf8')); } catch (err) {
      console.warn(`[grimml] admin.json is not valid JSON (${err.message}): ignored`);
    }
  }
  const ips = [...(Array.isArray(file.ips) ? file.ips : []),
    ...String(process.env.ADMIN_IPS || '').split(',')].map((s) => String(s).trim()).filter(Boolean);
  let allowed = null;
  const good = ips.filter((ip) => { try { blockList([ip]); return true; } catch { return false; } });
  if (good.length !== ips.length) console.warn(`[grimml] admin IPs ignored (not IPs): ${ips.filter((i) => !good.includes(i)).join(', ')}`);
  if (good.length) allowed = blockList(good);
  const token = String(file.token || process.env.ADMIN_TOKEN || '');
  if (token && token.length < 16) console.warn('[grimml] admin token is shorter than 16 characters: ignored');
  const useToken = token.length >= 16;
  cfg = { mtime, allowed, useToken, want: crypto.createHash('sha256').update(useToken ? token : crypto.randomBytes(32)).digest() };
  console.log(`[grimml] admin panel: ${good.length} allowed IP${good.length === 1 ? '' : 's'}, token ${useToken ? 'on' : 'off'}`);
  return cfg;
}

function create(ctx) {
  configFile = path.join(ctx.configDir, 'admin.json');
  settings();
  const bad = new Map(); // ip -> wrong tokens this hour
  let badHour = Math.floor(Date.now() / 3_600_000);
  const started = Date.now();

  function authorised(req, res) {
    const { allowed, useToken, want } = settings();
    const h = Math.floor(Date.now() / 3_600_000);
    if (h !== badHour) { badHour = h; bad.clear(); }
    const ip = visitorIp(req);
    if (allowed && has(allowed, ip)) return true;
    if ((bad.get(ip) || 0) >= BAD_PER_HOUR) {
      ctx.json(res, 429, { error: 'too many wrong tokens, try again later' }, { 'Retry-After': '3600' });
      return false;
    }
    const m = /^Bearer (.+)$/.exec(String(req.headers.authorization || ''));
    if (!m) { // not a guess: just not on the list, and no token sent
      ctx.json(res, 401, { error: 'this IP is not allowed (add it to admin.json)', yourIp: ip, token: useToken });
      return false;
    }
    const got = crypto.createHash('sha256').update(m[1]).digest();
    if (useToken && crypto.timingSafeEqual(got, want)) return true;
    bad.set(ip, (bad.get(ip) || 0) + 1);
    ctx.json(res, 401, { error: 'wrong token', yourIp: ip, token: useToken });
    return false;
  }

  function index() {
    let text = '';
    try { text = fs.readFileSync(path.join(ctx.dataDir, 'index.jsonl'), 'utf8'); } catch { /* none yet */ }
    const out = [];
    for (const line of text.split('\n')) {
      if (!line) continue;
      try { out.push(JSON.parse(line)); } catch { /* half-written line */ }
    }
    return out;
  }

  function data() {
    const uploads = index();
    const today = new Date().toISOString().slice(0, 10);
    const servers = new Map();
    const days = new Map();
    for (const u of uploads) {
      const s = servers.get(u.server) || { server: u.server, uploads: 0, bytes: 0, today: 0, first: u.at, last: u.at,
        version: u.version };
      s.uploads++;
      s.bytes += u.bytes || 0;
      if (String(u.at).startsWith(today)) s.today++;
      s.last = u.at;
      s.version = u.version || s.version;
      if (fs.existsSync(path.join(ctx.dataDir, u.file || ''))) s.stored = (s.stored || 0) + 1;
      servers.set(u.server, s);
      const d = String(u.at).slice(0, 10);
      const dd = days.get(d) || { day: d, uploads: 0, bytes: 0, servers: new Set() };
      dd.uploads++;
      dd.bytes += u.bytes || 0;
      dd.servers.add(u.server);
      days.set(d, dd);
    }
    // profile counts, also for servers whose uploads have all been deleted
    for (const id of ctx.profiles.servers()) {
      const s = servers.get(id) || { server: id, uploads: 0, bytes: 0, today: 0, first: null, last: null };
      const list = Object.values(ctx.profiles.players(id));
      s.players = list.length;
      s.flagged = list.filter((x) => x.status === 'flagged' || x.status === 'cheat' || x.status === 'banned').length;
      servers.set(id, s);
    }
    return {
      now: new Date().toISOString(),
      upSeconds: Math.round((Date.now() - started) / 1000),
      accepting: ctx.accepting(),
      paused: ctx.paused(),
      storage: { used: ctx.totalBytes(), max: ctx.maxTotal, free: ctx.freeBytes(), minFree: ctx.minFree },
      limits: { maxUpload: ctx.maxUpload, perServerPerDay: ctx.perServerPerDay, perIpPerHour: ctx.perIpPerHour },
      servers: [...servers.values()].sort((a, b) => String(b.last || '').localeCompare(String(a.last || ''))),
      days: [...days.values()].map((d) => ({ ...d, servers: d.servers.size }))
        .sort((a, b) => b.day.localeCompare(a.day)).slice(0, 30),
      recent: uploads.slice(-50).reverse(),
    };
  }

  function sendFile(req, res, url) {
    const f = url.searchParams.get('f') || '';
    if (!FILE.test(f)) return ctx.json(res, 400, { error: 'bad file name' });
    const p = path.join(ctx.dataDir, ...f.split('/'));
    fs.stat(p, (err, st) => {
      if (err || !st.isFile()) return ctx.json(res, 404, { error: 'not stored (deleted?)' });
      res.writeHead(200, {
        'Content-Type': 'application/gzip',
        'Content-Length': st.size,
        'Content-Disposition': `attachment; filename="${path.basename(p)}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      fs.createReadStream(p).pipe(res);
    });
  }

  const isJson = (req) => /^application\/json\b/i.test(String(req.headers['content-type'] || ''));

  function find(res, url) {
    const q = String(url.searchParams.get('q') || '').trim().toLowerCase();
    if (!/^[0-9a-f]{4,16}$/.test(q)) return ctx.json(res, 400, { error: 'type at least 4 characters of a player id (0-9, a-f)' });
    ctx.json(res, 200, { players: ctx.profiles.find(q, 50) });
  }

  function open(req, res) {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 1024) req.destroy(); });
    req.on('end', () => {
      let server = '';
      try { server = String(JSON.parse(body).server || '').toLowerCase(); } catch { /* refused below */ }
      ctx.web.openAdmin(req, res, server);
    });
  }

  function pause(req, res) {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 1024) req.destroy(); });
    req.on('end', () => {
      let want;
      try { want = JSON.parse(body).paused; } catch { /* below */ }
      if (typeof want !== 'boolean') return ctx.json(res, 400, { error: 'send {"paused": true|false}' });
      ctx.setPaused(want);
      console.log(`[grimml] uploads ${want ? 'paused' : 'resumed'} from the admin panel`);
      ctx.json(res, 200, { paused: ctx.paused(), accepting: ctx.accepting() });
    });
  }

  function page(res) {
    const nonce = crypto.randomBytes(16).toString('base64');
    const html = PAGE.replace(/__NONCE__/g, nonce);
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': Buffer.byteLength(html),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; `
        + "connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    });
    res.end(html);
  }

  // true when it handled the request
  return function handle(req, res, pathname) {
    if (!pathname.startsWith('/grimml/v1/admin')) return false;
    const url = new URL(req.url, 'http://x');
    if (pathname === '/grimml/v1/admin' && req.method === 'GET') page(res);
    else if (pathname === '/grimml/v1/admin/data' && req.method === 'GET') { if (authorised(req, res)) ctx.json(res, 200, data()); }
    else if (pathname === '/grimml/v1/admin/file' && req.method === 'GET') { if (authorised(req, res)) sendFile(req, res, url); }
    else if (req.method === 'POST' && !isJson(req)) ctx.json(res, 415, { error: 'send application/json' });
    else if (pathname === '/grimml/v1/admin/pause' && req.method === 'POST') { if (authorised(req, res)) pause(req, res); }
    else if (pathname === '/grimml/v1/admin/find' && req.method === 'GET') { if (authorised(req, res)) find(res, url); }
    else if (pathname === '/grimml/v1/admin/open' && req.method === 'POST') { if (authorised(req, res)) open(req, res); }
    else ctx.json(res, 404, { error: 'not found' });
    return true;
  };
}

const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>GrimML Receiver</title>
<style nonce="__NONCE__">
:root{--bg:#f6f7f9;--card:#fff;--fg:#1b1f24;--mute:#5d6673;--line:#e3e6ea;--ok:#1a7f37;--bad:#c2362b;--warn:#9a6700;--acc:#3456d1}
@media (prefers-color-scheme:dark){:root{--bg:#0f1216;--card:#171b21;--fg:#e6e9ee;--mute:#98a2b0;--line:#283039;--ok:#3fb950;--bad:#f0645a;--warn:#d4a72c;--acc:#7d9bff}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.45 system-ui,-apple-system,Segoe UI,sans-serif}
main{max-width:1100px;margin:0 auto;padding:20px 16px 40px}h1{font-size:20px;margin:0 0 2px}h2{font-size:15px;margin:24px 0 8px}
.sub{color:var(--mute);margin-bottom:16px}.row{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px}
.k{color:var(--mute);font-size:12px;text-transform:uppercase;letter-spacing:.04em}.v{font-size:22px;font-weight:600;margin-top:4px;font-variant-numeric:tabular-nums}
.bar{height:6px;background:var(--line);border-radius:3px;margin-top:8px;overflow:hidden}.bar>i{display:block;height:100%;background:var(--acc)}
.ok{color:var(--ok)}.bad{color:var(--bad)}.warn{color:var(--warn)}
.tw{overflow-x:auto;background:var(--card);border:1px solid var(--line);border-radius:10px}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th,td{text-align:left;padding:7px 10px;border-bottom:1px solid var(--line);white-space:nowrap}
th{color:var(--mute);font-weight:500;font-size:12px}tr:last-child td{border-bottom:0}code{font-size:12px}
button,input{font:inherit;border-radius:8px;border:1px solid var(--line);background:var(--card);color:var(--fg);padding:7px 12px}
button{cursor:pointer}button.primary{background:var(--acc);border-color:var(--acc);color:#fff}a{color:var(--acc)}
#login{max-width:380px;margin:12vh auto}#login input{width:100%;margin:10px 0}.err{color:var(--bad);min-height:20px}
.top{display:flex;gap:8px;align-items:center;flex-wrap:wrap;justify-content:space-between}
.find{display:flex;gap:8px}.find input{flex:1;max-width:340px;font-family:ui-monospace,Consolas,monospace}.small{font-size:12px;margin:8px 0 0}#found{margin-top:10px}
.st{font-size:12px;padding:1px 8px;border-radius:10px;border:1px solid var(--line)}.st.flagged,.st.cheat,.st.banned{color:var(--bad);border-color:var(--bad)}.st.review{color:var(--warn);border-color:var(--warn)}
</style></head><body><main>
<div id="login" class="card"><h1>GrimML Receiver</h1><div class="sub">Admin token (ADMIN_TOKEN on the receiver)</div>
<form id="f"><input id="tok" type="password" autocomplete="current-password" placeholder="token"><button class="primary" type="submit">Open</button></form><div class="err" id="lerr"></div></div>
<div id="app" hidden>
<div class="top"><div><h1>GrimML Receiver</h1><div class="sub" id="sub"></div></div>
<div><button id="pause"></button> <button id="refresh">Refresh</button> <button id="out">Sign out</button></div></div>
<div class="row" id="cards"></div>
<h2>Player profiles</h2><div class="card"><form id="ff" class="find"><input id="q" placeholder="Player id, e.g. 171a68de" autocomplete="off" spellcheck="false" maxlength="16"><button class="primary" type="submit">Find</button></form>
<div class="sub small">Names never reach the receiver, so look players up by id: <code>/grimml web &lt;player&gt;</code> in game shows it (click it to copy). Or open a whole server from the table below.</div><div class="err" id="ferr"></div>
<div class="tw" id="found" hidden><table><thead><tr><th>Player id</th><th>Server</th><th>Status</th><th>Flagged windows</th><th>Alerts · 30 d</th><th>Last fight</th><th></th></tr></thead><tbody id="foundrows"></tbody></table></div></div>
<h2>Servers</h2><div class="tw"><table><thead><tr><th>Server id</th><th>Plugin</th><th>Uploads</th><th>Today</th><th>Size</th><th>First</th><th>Last seen</th><th>Players</th><th></th></tr></thead><tbody id="servers"></tbody></table></div>
<h2>Per day (last 30)</h2><div class="tw"><table><thead><tr><th>Day (UTC)</th><th>Uploads</th><th>Servers</th><th>Size</th></tr></thead><tbody id="days"></tbody></table></div>
<h2>Latest uploads</h2><div class="tw"><table><thead><tr><th>At</th><th>Server</th><th>Plugin</th><th>Size</th><th></th></tr></thead><tbody id="recent"></tbody></table></div>
</div></main>
<script nonce="__NONCE__">
const $=(id)=>document.getElementById(id);let token='';try{token=sessionStorage.getItem('grimml-admin')||''}catch{}
const size=(b)=>b>=1073741824?(b/1073741824).toFixed(2)+' GiB':b>=1048576?(b/1048576).toFixed(1)+' MiB':b>=1024?(b/1024).toFixed(0)+' KiB':b+' B';
const ago=(iso)=>{const s=(Date.now()-Date.parse(iso))/1000;return s<90?Math.round(s)+' s ago':s<5400?Math.round(s/60)+' min ago':s<129600?Math.round(s/3600)+' h ago':Math.round(s/86400)+' d ago'};
function el(tag,text,cls){const e=document.createElement(tag);if(text!=null)e.textContent=text;if(cls)e.className=cls;return e}
function row(cells){const tr=el('tr');for(const c of cells){const td=el('td');if(c instanceof Node)td.append(c);else td.textContent=c;tr.append(td)}return tr}
async function api(p,opt={}){const r=await fetch(p,{...opt,headers:{...(opt.headers||{}),...(token?{Authorization:'Bearer '+token}:{})}});
 if(r.status===401){const b=await r.json().catch(()=>({}));signOut((token?'Wrong token. ':'')+'Your IP as the receiver sees it: '+(b.yourIp||'?')+(b.token?'':' (add this IP to admin.json next to receiver.js)'));throw new Error('401')}if(!r.ok)throw new Error((await r.json().catch(()=>({}))).error||r.status);return r}
function signOut(msg){token='';try{sessionStorage.removeItem('grimml-admin')}catch{}$('app').hidden=true;$('login').hidden=false;$('lerr').textContent=msg||''}
function card(k,v,cls,frac){const c=el('div',null,'card');c.append(el('div',k,'k'),el('div',v,'v '+(cls||'')));if(frac!=null){const b=el('div',null,'bar'),i=el('i');i.style.width=Math.min(100,frac*100).toFixed(1)+'%';b.append(i);c.append(b)}return c}
async function load(){let d;try{d=await (await api('/grimml/v1/admin/data')).json()}catch(e){if(e.message!=='401')$('sub').textContent='Could not load: '+e.message;return}
 $('login').hidden=true;$('app').hidden=false;
 $('sub').textContent='Updated '+new Date(d.now).toLocaleString()+' · up '+Math.round(d.upSeconds/3600)+' h · limits: '+size(d.limits.maxUpload)+' per upload, '+d.limits.perServerPerDay+' per server per day, '+d.limits.perIpPerHour+' per IP per hour';
 const st=d.storage,today=d.days[0]&&d.days[0].day===d.now.slice(0,10)?d.days[0]:{uploads:0,servers:0,bytes:0};
 $('cards').replaceChildren(
  card('Status',d.paused?'Paused':d.accepting?'Accepting':'Full',d.paused?'warn':d.accepting?'ok':'bad'),
  card('Stored',size(st.used)+' of '+size(st.max),st.used/st.max>.9?'bad':'',st.used/st.max),
  card('Disk free',st.free==null||st.free>1e18?'unknown':size(st.free),st.free<st.minFree*2?'warn':''),
  card('Servers',String(d.servers.length)),
  card('Today',today.uploads+' uploads · '+today.servers+' servers'));
 $('pause').textContent=d.paused?'Resume uploads':'Pause uploads';$('pause').dataset.paused=d.paused?'1':'';
 $('servers').replaceChildren(...d.servers.map(s=>row([el('code',s.server),s.version||'',String(s.uploads),String(s.today),size(s.bytes),s.first?new Date(s.first).toLocaleDateString():'–',s.last?ago(s.last):'–',
  s.players?s.players+(s.flagged?' ('+s.flagged+' flagged)':''):'–',s.players?openBtn('Profiles',s.server):''])));
 $('days').replaceChildren(...d.days.map(x=>row([x.day,String(x.uploads),String(x.servers),size(x.bytes)])));
 $('recent').replaceChildren(...d.recent.map(u=>{const b=el('button','Download');b.onclick=()=>download(u.file);return row([new Date(u.at).toLocaleString(),el('code',String(u.server).slice(0,8)),u.version||'',size(u.bytes||0),b])}));}
function openBtn(label,server,p){const b=el('button',label);b.onclick=()=>openProfiles(server,p);return b}
// a server session for the profile pages, in a new tab (opened before the request, so it isn't blocked as a popup)
async function openProfiles(server,p){const w=window.open('','_blank');
 try{await api('/grimml/v1/admin/open',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({server})});
  const url='/grimml/v1/web/'+(p?'#p='+p:'');if(w){w.opener=null;w.location.href=url}else location.href=url}
 catch(e){if(w)w.close();if(e.message!=='401')alert('Could not open: '+e.message)}}
const STATUS={quiet:'Quiet',legit:'Legit',review:'Review',flagged:'Flagged',cheat:'Labelled cheat',banned:'Banned'};
$('ff').onsubmit=async(e)=>{e.preventDefault();const q=$('q').value.trim().toLowerCase();$('ferr').textContent='';$('found').hidden=true;
 try{const d=await (await api('/grimml/v1/admin/find?q='+encodeURIComponent(q))).json();
  if(!d.players.length)$('ferr').textContent='No player with an id starting '+q+' (profiles only exist for players with uploaded fights).';
  $('found').hidden=!d.players.length;
  $('foundrows').replaceChildren(...d.players.map(x=>row([el('code',x.p),el('code',x.server.slice(0,8)),el('span',STATUS[x.status]||x.status,'st '+x.status),
   x.share30==null?'–':(x.share30*100).toFixed(1)+'%',String(x.alerts30||0),ago(new Date(x.last*1000).toISOString()),openBtn('Open',x.server,x.p)])))}
 catch(err){if(err.message!=='401')$('ferr').textContent=err.message}};
async function download(f){try{const r=await api('/grimml/v1/admin/file?f='+encodeURIComponent(f));const a=el('a');a.href=URL.createObjectURL(await r.blob());a.download=f.split('/').pop();document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),5000)}catch(e){if(e.message!=='401')alert('Download failed: '+e.message)}}
$('f').onsubmit=(e)=>{e.preventDefault();token=$('tok').value.trim();try{sessionStorage.setItem('grimml-admin',token)}catch{};$('tok').value='';load()};
$('refresh').onclick=load;$('out').onclick=()=>signOut('');
$('pause').onclick=async()=>{const p=!$('pause').dataset.paused;if(p&&!confirm('Stop taking uploads? Servers keep their data and retry later.'))return;
 try{await api('/grimml/v1/admin/pause',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({paused:p})});load()}catch(e){if(e.message!=='401')alert(e.message)}};
load();setInterval(()=>{if(!$('app').hidden&&!document.hidden)load()},60000);
</script></body></html>`;

module.exports = { create };
