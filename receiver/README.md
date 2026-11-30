# GrimML telemetry receiver

A tiny Node 18+ program, with no dependencies, that stores the anonymous fight data GrimML servers choose to upload.
It is **separate from any website**: its own port, its own files, its own process.

| File | What it is |
|---|---|
| `receiver.js` | The receiver. `node receiver.js` (or `npm start`) |
| `lib/admin.js` | The admin panel. Who may open it is set in `admin.json` next to `receiver.js` (you create it). |
| `lib/profiles.js` | Reads stored uploads into per-player profiles. |
| `lib/web.js` | The player profile pages: one-time links, sessions, the data API. |
| `lib/net.js` | The visitor's IP, trusting Cloudflare's header only from Cloudflare. |
| `public/` | The profile page itself (HTML, CSS, JS). Holds no data. |
| `test/` | `npm test`: end-to-end checks against a real receiver on a temp folder. |
| `run-both.js` | Optional: starts a website **and** the receiver as two separate processes, for hosts that run a single command (Pterodactyl). |

Nothing here is secret: `admin.json` and `telemetry-data/` (uploads, web keys, sessions log) are never committed.

## Endpoints

- `POST /grimml/v1/upload`: gzipped JSON lines whose first line is `{"type":"header",...}`, with the header
  `X-GrimML-Server: <32 hex>` (a random id each server keeps). Optional `X-GrimML-Version`.
  Replies 201 stored · 400 bad data · 413 over 8 MB · 429 too many · 503 paused from the admin panel · 507 storage full.
- `GET /grimml/v1/status` → `{"accepting": true, "maxUploadBytes": 8388608}`
- `GET /grimml/v1/admin`: the admin panel (below).

## What an upload holds (schema 5)

One JSON object per line. `p` is the server's salted player hash, `t` is unix seconds.

- `header`: `schema`, `plugin`, `mc`, `models` (model version), `features` (names for `f` below), `lines`.
- `alert`: `p`, `t`, `check`, `conf`; ML checks also `flagged` and `windows`.
- `label`: `p`, `t`, `label` (`cheat` or `legit`), optional `kind`. Staff said so with `/grimml label`.
- `fight`: `g` (fight id), `p`, `t`, `end`, `windows`, `flagged`, `band` (`high`, `unsure`, `low`), `keep` (the chance
  it had of being sent: weight it by 1 / keep), `rand` (true = part of the unbiased random slice), `max` (highest score
  per check), and `label` + `by` (`staff` or `trusted`) + `kind` when labelled.
- `window`: `g` (its fight), `p`, `t`, `a` (attack packets) and `e` (tracked events) in the window, `f` (features,
  `null` = not computed), `s` (score per check). They follow their fight line. `a`/`e` are missing before 1.2.0.
- `ban`: `p`, `t`, `how` (`vanilla` = the server's ban list, `kick-message` = kicked with a message mentioning a ban,
  which is how ban plugins kick). Not proof of cheating. That player's waiting fights are sent with `"banned":true`.

## Storage cap

It stops accepting (507) once the stored uploads reach **8 GiB** (`TELEMETRY_MAX_BYTES`), or when the disk has less than
**500 MiB** free (`TELEMETRY_MIN_FREE`), whichever comes first. It never goes over: an upload is only taken if a full
8 MB one would still fit. To make room, download and delete old `telemetry-data/<date>/` folders, then restart it
(it re-counts what is on disk at start).

Other limits: 128 MB unzipped per upload, 48 uploads per server per day, 60 per IP per hour.

## Settings (environment variables, all optional)

| Variable | Default | |
|---|---|---|
| `RECEIVER_PORT` | `19993` | port to listen on |
| `RECEIVER_HOST` | `0.0.0.0` | interface to bind |
| `TELEMETRY_DIR` | `./telemetry-data` | where uploads go |
| `TELEMETRY_MAX_BYTES` | `8589934592` (8 GiB) | stop accepting at this many stored bytes |
| `TELEMETRY_MIN_FREE` | `524288000` (500 MiB) | also stop below this much free disk |
| `ADMIN_IPS` | unset | IPs that open the admin panel without a token |
| `ADMIN_TOKEN` | unset | admin panel token from any IP; 16+ characters, use 32+ random ones |
| `SITE_SCRIPT` | `../server.js` | `run-both.js` only: the website's entry file |

## Running it next to a website on one Pterodactyl server (10 GB disk)

1. Panel → **Network**: the receiver needs its own allocation, **19993** (Cloudflare forwards `https://telemetry.notauthorised.lol` to `<server IP>:19993`, see below).
   The website keeps its own port (the primary allocation, `SERVER_PORT`).
2. Upload this folder as `/home/container/gml/` (the website stays where it is; nothing in it changes). `test/` can
   stay behind.
3. **Startup**: set the main file to `gml/run-both.js` (the egg allows at most 16 characters). The receiver listens on 19993 by default.
   If 19993 is the website's primary port instead, give the website another allocation first: the two must not share.
4. Restart. The console shows both `... site running ...` and `[grimml] receiver on ...`.
5. Check it from anywhere: `https://telemetry.notauthorised.lol/grimml/v1/status` should show `{"accepting":true,...}`.
   GrimML sends to `https://telemetry.notauthorised.lol/grimml/v1/upload` (`Telemetry.URL`, fixed in the plugin).

If one of the two crashes, `run-both.js` restarts just that one after 3 seconds.

Back up the data with SFTP or the file manager: `gml/telemetry-data/`.

## Cloudflare in front of the receiver

Many game hosts block outgoing connections on ports other than 80/443, so GrimML sends to HTTPS on 443 and
Cloudflare (free plan) forwards to the receiver's port:

- DNS: `A telemetry -> <server IP>`, **Proxied**. Keep that IP out of anything public: Cloudflare only protects
  the receiver while nobody knows where it really is.
- Rules -> Origin Rules: hostname `telemetry.notauthorised.lol` -> rewrite destination port to `19993`.
- SSL for that hostname: **Flexible** (the receiver speaks plain HTTP; a Configuration Rule, or the zone's SSL mode).
  Full gives error 525.
- Security -> Bots: Bot Fight Mode **off**, or uploads may get a browser challenge instead of reaching the receiver.

The receiver takes the real client IP from `CF-Connecting-IP`, so the per-IP rate limit still counts each server.

## Admin panel

1. Upload the folder and restart. The console shows `[grimml] admin panel: ...`.
2. Open `https://telemetry.notauthorised.lol/grimml/v1/admin`. It refuses you and shows **your IP as the receiver
   sees it**.
3. In the host's file manager, create `gml/admin.json` next to `receiver.js`:

   ```json
   {"ips": ["<the IP the page showed>"], "token": ""}
   ```

4. Reload the page. No restart needed: the file is re-read whenever it changes.

More IPs or CIDR ranges (`"203.0.113.0/24"`) go in the same list. Home IPs can change; the page shows the new one
when it does. `token` (16+ characters, e.g. `node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"`)
opens it from any IP; leave it empty to allow only the listed IPs. Hosts that allow your own environment variables
can use `ADMIN_IPS` / `ADMIN_TOKEN` instead; they are added to the file's values.

Behind Cloudflare, the visitor's IP comes from the `CF-Connecting-IP` header, which the receiver only believes when
the connection itself comes from one of Cloudflare's ranges (listed in `lib/net.js`, from cloudflare.com/ips). So
someone connecting straight to the receiver's port can't fake your IP with that header. The per-IP upload limit and
the wrong-link limit use the same IP.

It shows storage (used, cap, free disk), whether uploads are accepted, every server id with its plugin version,
upload counts (total and today), size and when it was last seen, uploads per day, and the latest 50 uploads with a
**Download** button (so you can fetch data without the host's file manager). **Pause uploads** answers servers with
503 and a 1-hour retry until you resume; a pause is forgotten on restart.

Wrong tokens are limited to 20 per IP per hour. Until an IP or token is set, nobody gets in; the page only shows
the visitor their own IP.

## Player profile pages (`/grimml web`)

`lib/profiles.js` reads every stored upload into per-player profiles, and `lib/web.js` serves them at
`https://telemetry.notauthorised.lol/grimml/v1/web/` (same port, same Cloudflare rule; nothing new to open).

**Who gets in.** Nobody, unless they hold a one-time link made in game:

1. The plugin makes a random web key (`plugins/GrimML/telemetry/web-key`) and sends it once to
   `POST /grimml/v1/web/register`. The receiver keeps the **first** key per server id in `telemetry-data/web-keys.json`
   and refuses a different one (409). To let a server re-register (it lost its telemetry folder), delete its line from
   that file; it is re-read when it changes.
2. `/grimml web <player>` (or `/grimml web` for the whole server) signs a token with that key: server id, player
   hash, the hash of the name, expiry (10 minutes) and a random nonce. The link is
   `.../grimml/v1/web/#t=<token>&n=<name>`. Everything after `#` stays in the browser.
3. The page trades the token for an HttpOnly, SameSite=Strict cookie (2 hours) and wipes it from the address bar.
   Each nonce works once, also across restarts (`telemetry-data/web-used.jsonl`). Sessions are in memory: a restart
   signs everyone out.
4. Every API call is checked against the session: a player link reads only its player, a server link only its own
   server's folder. Typing another player id gets 403; no cookie gets 401.

Every session opened is logged to `telemetry-data/web-access.jsonl` (time, server, scope, player hash, and the staff
member's salted hash, which the server owner can map back to a name).

**From the admin panel.** The admin panel's *Player profiles* box finds a player on any server by id (the first 4+
characters), and each server row has a *Profiles* button. Both open the same profile view as `/grimml web`, marked
"Admin view", after the panel's own IP / token check (`POST /grimml/v1/admin/open`, logged with `by: "admin"`). Names
never reach the receiver, so there is no name search: `/grimml web <player>` in game shows that player's id (click it
to copy) and the admin view shows players by id.

**What the page shows.** Besides the flag share and checks: a *Where they aim* figure (every hit as a dot at its
exact spot, with head / body / legs and left / centre / right shares, the average sideways offset in cm and a sideways
histogram; *All aim* switches to every tick the crosshair was near the opponent, in 9 cm squares; left and right are
as the attacker sees the opponent), crosshair-to-hit times, a *Play style* row (crosshair to hit and its spread, hits on
target, aim error, tracking lag, CPS and click rhythm, w-tap, jump resets, ping, ...) with where each sits among the
server's players, and a chart over time for any of them. Everything is hoverable. These come from the fight windows
(`"type":"window"` lines: their features, plus `"z"`, the aim grid, and `"hp"`, exact hit positions as x,y cm pairs),
weighted by the fight's `keep`. Uploads from plugins older than this have no `z`/`hp`, so the figure fills only from
newer fights.

Play style is grouped into Aim (flicks past / short of the target, jitter, micro-corrections, target switch time,
pre-aim), Movement (strafe switches and hold, clockwise share, fighting and hit distance, w-tap, jump resets),
Clicking and hotbar (left and right clicks, number keys vs scroll, off-hand swaps), Fights (combo length, longest
combo, hits per kill, wins after the first hit, damage dealt / taken, kills / deaths) and Items (re-totem, pearl and
gapple timing). There are also cards for the mouse sensitivity estimate (in-game %, how steady it is, and when it
changed), turn speed, click gaps (left / right, with a pattern hint) and the hotbar (slots picked and what usually sits in
them). The fight table adds snap turns, flick snaps, shield → axe and combo per fight. These come from the window's `"x"`
sums and the `"ts"`, `"gl"`, `"gr"`, `"hb"`, `"hl"` and `"sens"` fields; each window counts only what is new since the
last window, because windows overlap. Mouse acceleration curves can't be shown: the server sees how far the view
turned, not how fast the hand moved.

**Every fight, kept for good.** The plugin still samples which fights it sends in full (that is the training data), but
since this version every other fight is sent too, as one small `"type":"fsum"` line: the fight's windows added together
(per feature sum, sum of squares and count, crosshair-to-hit and CPS histograms, aim grid, up to 200 hit positions,
play-style sums, top hotbar layouts, sensitivity estimates). Fight lines from such plugins say `"all":true`, so each
fight counts once instead of 1 / keep. Training ignores `fsum` lines. Profile days are kept for ever
(`PROFILE_KEEP_DAYS` to cap them), and the page has *Last 30 days* / *All time*. Making a `/grimml web <player>` link
also sends that player's fights the plugin is still holding (`"view":true`), so the page is up to date.

**Files.** `telemetry-data/profiles/<server>/<player>.json` and `_index.json`; `profiles/_done.txt` lists the uploads
already read, so a restart reads only new ones (delete `profiles/` to rebuild them all;
a new profile format, `profiles/_version`, does that by itself at start). A removal request for one server
also means deleting `profiles/<server>/`. Profiles count towards the storage cap.

**Test it:** `npm test` starts the receiver on a temp folder and checks registration, uploads, good and bad
links (expired, reused, tampered, wrong key), scoping, sign-out and the admin panel's id search and admin view. With the detector built (`mvn test` in `detector/`)
it also opens a link made by the Java plugin code.

Upload the folder (without `test/`) and restart.
