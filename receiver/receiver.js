/*
 * GrimML telemetry receiver: Minecraft servers that opted in upload anonymous fight data here.
 * Its own program on its own port, separate from any website. Zero dependencies, Node 18+.
 *
 *   POST /grimml/v1/upload   gzipped JSON lines (first line: {"type":"header", ...}), max 8 MB per upload
 *   GET  /grimml/v1/status   {"accepting": true|false, "maxUploadBytes": n}
 *   GET  /grimml/v1/admin    admin panel, once admin.json or ADMIN_IPS / ADMIN_TOKEN allow someone (lib/admin.js)
 *   /grimml/v1/web/...       player profile pages for staff, opened with one-time links from in game (lib/web.js)
 *
 * Files land in DATA_DIR/<yyyy-mm-dd>/<server>-<time>-<rand>.jsonl.gz, one line per upload in DATA_DIR/index.jsonl.
 * To delete one server's data (a removal request): delete the files that start with its server id.
 *
 * Environment variables (all optional):
 *   RECEIVER_PORT           Port to listen on. Default 19993.
 *   RECEIVER_HOST           Interface to bind. Default 0.0.0.0.
 *   TELEMETRY_DIR           Where uploads are stored. Default ./telemetry-data (next to this file)
 *   TELEMETRY_MAX_BYTES     Stop accepting once stored uploads reach this. Default 8 GiB.
 *   TELEMETRY_MIN_FREE      Also stop when the disk has less free space than this. Default 500 MiB.
 *   ADMIN_IPS / ADMIN_TOKEN Added to admin.json's values (see lib/admin.js).
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { visitorIp } = require('./lib/net');

const GiB = 1024 ** 3;
const MiB = 1024 ** 2;
const DATA_DIR = path.resolve(process.env.TELEMETRY_DIR || path.join(__dirname, 'telemetry-data'));
const MAX_TOTAL = Number(process.env.TELEMETRY_MAX_BYTES || 8 * GiB);
const MIN_FREE = Number(process.env.TELEMETRY_MIN_FREE || 500 * MiB);
const PORT = Number(process.env.RECEIVER_PORT || 19993);
const HOST = process.env.RECEIVER_HOST || '0.0.0.0';

const MAX_UPLOAD = 8 * MiB;          // compressed bytes per upload
const MAX_UNZIPPED = 128 * MiB;      // decompressed bytes per upload (stops gzip bombs)
const PER_SERVER_PER_DAY = 48;       // uploads per server id per UTC day
const PER_IP_PER_HOUR = 60;          // uploads per IP per hour
const SERVER_ID = /^[0-9a-f]{32}$/;  // the plugin makes a random id per server and keeps it

let totalBytes = 0;
let paused = false;          // from the admin panel; not kept over a restart
const perServer = new Map(); // id -> count today
const perIp = new Map();     // ip -> count this hour
let day = utcDay();
let hour = Math.floor(Date.now() / 3_600_000);

function utcDay() {
  return new Date().toISOString().slice(0, 10);
}

// adds up what is already stored, once at start
function scan(dir) {
  let sum = 0;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) sum += scan(p);
    else if (e.isFile()) { try { sum += fs.statSync(p).size; } catch { /* gone */ } }
  }
  return sum;
}

function freeBytes() {
  try {
    const s = fs.statfsSync(DATA_DIR);
    return s.bavail * s.bsize;
  } catch {
    return Infinity; // statfs needs Node 18.15+; the byte cap still applies
  }
}

// room for one more full-size upload under the cap and the disk floor
function accepting() {
  return !paused && totalBytes + MAX_UPLOAD <= MAX_TOTAL && freeBytes() - MAX_UPLOAD >= MIN_FREE;
}

function json(res, status, body, extra = {}) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extra,
  });
  res.end(text);
}

function rollWindows() {
  const d = utcDay();
  if (d !== day) { day = d; perServer.clear(); }
  const h = Math.floor(Date.now() / 3_600_000);
  if (h !== hour) { hour = h; perIp.clear(); }
}

// checks the upload is gzip, unzips under MAX_UNZIPPED and starts with a JSON header line
function validate(file) {
  return new Promise((resolve) => {
    let seen = 0;
    let first = '';
    let haveFirst = false;
    let done = false;
    const finish = (err) => { if (!done) { done = true; resolve(err); } };
    const gunzip = zlib.createGunzip();
    gunzip.on('data', (chunk) => {
      seen += chunk.length;
      if (seen > MAX_UNZIPPED) { gunzip.destroy(); return finish('unzipped data too large'); }
      if (!haveFirst) {
        first += chunk.toString('utf8');
        const nl = first.indexOf('\n');
        if (nl >= 0 || first.length > 64 * 1024) {
          haveFirst = true;
          try {
            const h = JSON.parse(nl >= 0 ? first.slice(0, nl) : first);
            if (!h || h.type !== 'header') return finish('first line must be {"type":"header",...}');
          } catch {
            return finish('first line is not JSON');
          }
        }
      }
    });
    gunzip.on('error', () => finish('not valid gzip'));
    gunzip.on('end', () => finish(haveFirst || first.length ? (haveFirst ? null : headerOnly(first)) : 'empty upload'));
    fs.createReadStream(file).on('error', () => finish('read failed')).pipe(gunzip);
  });
}

function headerOnly(text) {
  try { return JSON.parse(text).type === 'header' ? null : 'first line must be {"type":"header",...}'; }
  catch { return 'first line is not JSON'; }
}

function upload(req, res) {
  rollWindows();
  const server = String(req.headers['x-grimml-server'] || '').toLowerCase();
  const version = String(req.headers['x-grimml-version'] || '').slice(0, 32).replace(/[^\w.+-]/g, '');
  if (!SERVER_ID.test(server)) return json(res, 400, { error: 'X-GrimML-Server must be 32 hex characters' });
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > MAX_UPLOAD) return json(res, 413, { error: 'upload too large', maxUploadBytes: MAX_UPLOAD });
  if (paused) return json(res, 503, { error: 'uploads paused, try again later' }, { 'Retry-After': '3600' });
  if (!accepting()) return json(res, 507, { error: 'not accepting uploads right now' }, { 'Retry-After': '86400' });
  const ip = visitorIp(req);
  if ((perServer.get(server) || 0) >= PER_SERVER_PER_DAY || (perIp.get(ip) || 0) >= PER_IP_PER_HOUR) {
    return json(res, 429, { error: 'too many uploads' }, { 'Retry-After': '3600' });
  }

  const dir = path.join(DATA_DIR, day);
  fs.mkdirSync(dir, { recursive: true });
  const name = `${server}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.jsonl.gz`;
  const tmp = path.join(DATA_DIR, `.part-${name}`);
  const out = fs.createWriteStream(tmp, { flags: 'wx' });
  let size = 0;
  let failed = false;
  const fail = (status, error) => {
    if (failed) return;
    failed = true;
    out.destroy();
    fs.rm(tmp, { force: true }, () => {});
    if (!res.headersSent) json(res, status, { error });
    req.resume();
  };

  req.on('data', (chunk) => {
    size += chunk.length;
    if (size > MAX_UPLOAD) fail(413, 'upload too large');
  });
  req.on('aborted', () => fail(400, 'upload aborted'));
  req.on('error', () => fail(400, 'upload failed'));
  out.on('error', () => fail(500, 'could not store upload'));
  req.pipe(out);
  out.on('finish', async () => {
    if (failed) return;
    const problem = await validate(tmp);
    if (problem) return fail(400, problem);
    const file = path.join(dir, name);
    fs.rename(tmp, file, (err) => {
      if (err) return fail(500, 'could not store upload');
      totalBytes += size;
      perServer.set(server, (perServer.get(server) || 0) + 1);
      perIp.set(ip, (perIp.get(ip) || 0) + 1);
      const line = JSON.stringify({ at: new Date().toISOString(), server, version, bytes: size,
        file: path.relative(DATA_DIR, file).split(path.sep).join('/') });
      fs.appendFile(path.join(DATA_DIR, 'index.jsonl'), line + '\n', () => {});
      profiles.add(path.relative(DATA_DIR, file).split(path.sep).join('/'));
      console.log(`[grimml] stored ${size} bytes from ${server.slice(0, 8)} (${(totalBytes / GiB).toFixed(2)} GiB used)`);
      json(res, 201, { stored: true });
    });
  });
}

const profiles = require('./lib/profiles').create({ dataDir: DATA_DIR });
const web = require('./lib/web').create({ dataDir: DATA_DIR, publicDir: path.join(__dirname, 'public'), profiles, json });

const admin = require('./lib/admin').create({
  configDir: __dirname, dataDir: DATA_DIR, maxTotal: MAX_TOTAL, minFree: MIN_FREE, maxUpload: MAX_UPLOAD,
  perServerPerDay: PER_SERVER_PER_DAY, perIpPerHour: PER_IP_PER_HOUR,
  totalBytes: () => totalBytes, freeBytes, accepting, paused: () => paused, setPaused: (p) => { paused = p; },
  json, profiles, web,
});

const server = http.createServer((req, res) => {
  req.setTimeout(30_000, () => req.destroy());
  const pathname = (req.url || '').split('?')[0];
  try {
    if (pathname === '/grimml/v1/status' && (req.method === 'GET' || req.method === 'HEAD')) {
      json(res, 200, { accepting: accepting(), maxUploadBytes: MAX_UPLOAD });
    } else if (pathname === '/grimml/v1/upload' && req.method === 'POST') {
      upload(req, res);
    } else if (web.handle(req, res, pathname)) {
      // handled
    } else if (admin && admin(req, res, pathname)) {
      // handled
    } else {
      json(res, 404, { error: 'not found' });
    }
  } catch (err) {
    console.error('[grimml]', err);
    if (!res.headersSent) json(res, 500, { error: 'server error' });
  }
});

fs.mkdirSync(DATA_DIR, { recursive: true });
for (const f of fs.readdirSync(DATA_DIR)) {
  if (f.startsWith('.part-')) fs.rmSync(path.join(DATA_DIR, f), { force: true }); // half uploads from a crash
}
totalBytes = scan(DATA_DIR);
profiles.backfill();
server.listen(PORT, HOST, () => {
  console.log(`[grimml] receiver on http://${HOST}:${PORT}/grimml/v1/upload, `
    + `${(totalBytes / GiB).toFixed(2)} of ${(MAX_TOTAL / GiB).toFixed(2)} GiB used`
    + (admin ? ', admin panel at /grimml/v1/admin' : '') + ', profile pages at /grimml/v1/web');
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close(() => process.exit(0)));
