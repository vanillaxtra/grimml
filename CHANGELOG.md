# Changelog

All notable changes to GrimML (the detector plugin), grimmlrecorder and the published models.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the plugins use
[Semantic Versioning](https://semver.org/). Model versions (`models/manifest.json`) are counted separately and reach
servers through auto-update, so they are listed under the plugin release they shipped with.

## [Unreleased]

## [1.4.0] - 2026-12-04

### Added

- **Punishments weigh how clearly a fight was flagged.** New `punishments.weakest-fight` (default 0.35, also per
  group): a flagged ML fight adds 0.35 violations when it only just crossed its alert line, 1 when every window was
  flagged, and scales in between with the flagged share. Rule-check alerts still add 1. Replayed on 9 days of
  real-server telemetry, recorded cheat fights still add ~0.8-1.0 each, while real players' highest counts drop
  (Kill Aura 1.9 -> 1.1, Aim Assist 4.3 -> 3.6). `weakest-fight: 1` restores the old counting. Thresholds are now
  fired whenever the count passes them, so no threshold is skipped. `config-version` 6.

- **GrimML kick and ban screen.** Punishment groups take `[kick]`, `[ban]` and `[ban 7d]` next to console commands.
  The player sees a short GrimML screen: "Unfair advantage: <check>", when the ban ends and how to appeal, all
  editable under `punishments.screen` (MiniMessage or & colours). Kicks and bans go to LiteBans or AdvancedBan
  (AdvancedBan, AdvancedBanZ, AdvancedBanX, AdvancedBanC) when one is installed, with the reason `Unfair advantage:
  Kill Aura (GrimML)`, so they are in its history; the player still sees GrimML's screen (GrimML swaps it in when the
  plugin kicks, and kicks itself if the plugin has not within 5 s); otherwise to the server's own ban list, so vanilla `/pardon`, `/banlist` and EssentialsX see them, and
  a GrimML-banned player trying to rejoin gets the same screen. The default punishment groups now use `[kick]` and
  `[ban]`; existing groups and their commands are kept as they are.
- **config.yml updates and repairs itself.** On start and on `/grimml reload`, an older config.yml (any version,
  including files from before `config-version` existed) is brought up to date: new settings are added in their place
  with their comments and defaults, your values are kept, and the previous file is saved as
  `config_backup_v<version>.yml`. Your `punishments.groups` are copied line for line, comments included, and the
  default groups are never added back. Settings renamed before version 1 are moved (`alerts.webhook-url` ->
  `webhook.url`, `alerts.use-grim-webhook` -> `webhook.use-grim-webhook`, the old flat `punishments.at-violations` ->
  `punishments.groups.all`).
- **Common config mistakes are fixed instead of silently ignored**, each listed in the console: tab indents, colour
  codes and placeholders left unquoted (`prefix: &bName` loads as a YAML anchor and loses its text), numbers or
  true/false written as text, `yes`/`on`/`off`, one line where a list goes, numbers out of range, bad hex colours,
  `delay-seconds` min above max, and settings that do not exist (with a "did you mean" for typos). A file that
  still cannot be read is left untouched and GrimML runs on the defaults, with the YAML error in the console.
  `/grimml reload` says when it changed the file.

### Changed

- **Default punishment thresholds re-tuned on 9 days of real-server data** (2,351 players, models v13, weakest-fight
  0.35): macro kick 5 / ban 20 (ban was 10), aim-grid kick 10 / ban 25 (was 8 / 15), kill-aura kick 4 / ban 15
  (kick was 6), aim kick 5 / ban 20 (kick was 8), silent-aim kick 8 (was 10). Bans are set to almost never hit a legit
  player; kicks may now and then. On that server the ML groups kick and ban nobody; macro bans 9 players (all also
  tripped StunRepeat) and aim-grid bans 1. Existing configs keep their own groups; the update prints the new numbers.

- **Models v13: Triggerbot retrained** with two new sessions: humanised Triggerbot (50-150 ms delay, 15% miss) and a
  duel against a second player who was also cheating. Held out, it catches 10 of 11 Triggerbot sessions (8 of 9
  before) and flags 5% of real-server players at its alert line. Aim Assist, Silent Aim and Kill Aura are unchanged.

- **ML checks flag far fewer legit players: fights are judged with overlapping windows counted correctly.** Windows are
  8 s long and scored every 2 s, so neighbouring windows share most of their ticks, but the early alert and the
  block/fight-end verdict treated each one as independent evidence. Both now count n windows as n / 4 samples, and a
  block or fight alerts only when the low end of its flagged share (Wilson, z 1.64) reaches the line. Replayed on a
  week of real-server telemetry (2,351 players), flagged players fall from 23.5% to 1.2% (Triggerbot), 12.3% to 3.2%
  (Silent Aim), 6.6% to 1.0% (Kill Aura) and 4.7% to 1.0% (Aim Assist). On the recorded cheat sessions, 32 of 38 are
  still caught (Triggerbot 6 of 10, was 9). Early alerts come after 30-80 s of clear cheating instead of 20-30 s.
  New settings `scan.window-overlap: 4.0` and `scan.judge-z: 1.64` (`1.0` and `0` restore the old rule);
  `config-version` is now 5.

- **Profile page: crosshair → hit is now a reaction time within reach.** It counts from the moment the opponent became
  hittable (crosshair on them *and* within 3 blocks of their hitbox) to the hit, so walking up while aiming at someone
  no longer reads as a slow reaction, and hits while already tracking them (no new reaction) are left out. Fight
  windows carry it as play-style sums (`r3S`, `r3Q`, `r3N`, `r3h0`–`r3h15`); not a model input, so the models and
  `trig_entry_to_click_ticks_*` are unchanged. Profiles from older plugins keep showing the old per-window number.

## [1.3.1] - 2026-12-01

### Fixed

- **GrimML would not start on GrimAC 2.3.75.** It failed at load with `NoClassDefFoundError:
  ac/grim/grimac/shaded/com/github/retrooper/packetevents/event/PacketListenerCommon`, because GrimAC 2.3.75 moved its
  bundled PacketEvents to `ac.grim.grimac.shaded.packetevents`. GrimML now finds the package at startup (see below)
  and, if it finds none, turns itself off with a readable message instead of a class-loading error.

### Added

- **LightningGrim support.** GrimML now runs on [LightningGrim](https://modrinth.com/plugin/lightning-grim-anticheat)
  2.3.75+, the GrimAC fork that keeps Grim's plugin name and API. Grim bundles PacketEvents under its own package, and
  that package changed in 2.3.75 (GrimAC and LightningGrim both ship the new one). GrimML used to fix one package at
  build time, so it would not start on these builds. Now it finds the right package at startup and logs which one it
  uses, so one jar works on GrimAC 2.3.74 and older, on 2.3.75 and newer, and on Grim builds that use the separate
  packetevents plugin. When Grim bundles PacketEvents and the packetevents plugin is installed too, GrimML hooks Grim's
  copy.

### Changed

- **Default punishment groups tuned on a real server.** Replaying one server (about 300 players, 19 hours) through
  the checks and the violation counters set the numbers: `macro` (Swap Macro + Instant Lunge) kicks at 5 and bans at
  10, `aim-grid` (AimGrid) kicks at 8 and bans at 15, `kill-aura` kicks at 6 and bans at 15, `aim` (MLAimAssist +
  MLTriggerbot) kicks at 8 and bans at 20, `silent-aim` kicks at 10 and never bans. Each ban sits at 2x or more of
  what ordinary players reached; there they ban 3 players (two macro users, one player who tripped six checks).
  Shield Breaker has no group any more (the old one would have banned players who tripped only that check), and
  AimGrid is no longer counted with the Aim Assist model. Only new configs get these; punishments still ship off.

## [1.3.0] - 2026-11-30

**Update needed for models v11 and later.** The next Silent Aim model uses the new flick features, which 1.1.0 does
not compute. A 1.1.0 server that downloads it refuses the whole model set and keeps running the models it already has
(v10), so it also misses the Kill Aura, Aim Assist and Triggerbot updates.

### Added

- **Player profile pages** (`/grimml web [player]`, `grimml.web` / `grimml.web.server`): a one-time link (10 minutes,
  single use, 2-hour session) to a player's profile on the receiver, built from telemetry: flagged-window share over
  30 days weighted by each fight's `keep`, per-check scores against the server's other players, alerts, labels, bans
  and recent fights. `[Copy]` hands the link to a screensharer. Links are signed with a new per-server
  `telemetry/web-key`, registered with the receiver once; names stay in the link's `#fragment` and never reach it.
- **Receiver admin panel: player lookup.** Find a player on any server by id, or open a whole server, in the same
  profile view (marked "Admin view"). `/grimml web <player>` now also shows the player's id, click to copy.
- **Profile page: aim and play-style stats.** A player figure with every hit at its exact spot (head / body / legs,
  left / centre / right, average sideways offset), crosshair-to-hit times, a play-style row (consistency, hits on target,
  aim error, CPS, click rhythm, w-tap, ...) against the server's players, and charts over time with hover. Fight
  windows in telemetry now carry `"z"` (a 10 x 20 aim grid over the opponent) and `"hp"` (exact hit positions in cm);
  not model inputs. The page has a new look with the GrimML logo. Profiles rebuild once on the first receiver start.
- **Every fight on the profile pages, for good.** Fights the sampler does not send in full now still go to the
  receiver as one small summary line (`fsum`), so profiles cover every fight, not a sample; training data is unchanged.
  Profile days are no longer dropped after 120 days (`PROFILE_KEEP_DAYS` caps them if wanted) and the page has an
  *All time* view. `/grimml web <player>` first sends the fights the plugin is still holding for that player, so the
  page shows the last few minutes too. Profiles rebuild once (format 5).
- **Play-style profiling.** Fight windows now also carry play-style numbers (not model inputs): flick overshoot,
  aim jitter and micro-corrections, target switch time, pre-aim, strafe rhythm and circling direction, fighting and hit
  distance, jump-reset and w-tap timing, left/right click-gap histograms, hotbar slots and layout, number keys vs scroll,
  a turn-speed histogram and a mouse sensitivity estimate from the turn step. A new fight log adds combos, hits per
  kill, first-hit wins, damage dealt vs taken, kills / deaths, re-totem time (off hand), and pearl and gapple timing.
  The profile page shows them grouped, with sensitivity, turn speed, click gap and hotbar cards, and snap turns, flick
  snaps, shield → axe and combo per fight. Profiles rebuild once (format 4).
- **Staff overlay** (`/grimml overlay`, `grimml.overlay`): a hologram riding on flagged players' heads, seen only by
  staff who turned it on. One line per check: red for alerts in the last `overlay.keep-minutes` (confidence and
  flagged/total fight windows, or `x<count>` for rule checks), yellow for a fight in progress with flagged windows.
  It exists only in the staff member's client (packets, no server entity), so it follows the head with no extra
  packets and never blocks teleports. New `overlay` section in `config.yml` (MiniMessage formats);
  `config-version` is now 2.
- **Alert history** (`/grimml history <player> [days]`, `grimml.history`): every alert and punishment is saved to
  `plugins/GrimML/history/<date>.jsonl` and kept for `history.keep-days` (14). Works for offline players and after
  restarts.
- **Missed alerts on join**: staff with `grimml.alerts` see the alerts and punishments from while they were away
  (at most `history.on-join.max-minutes` back), grouped per player and check; click a line for that player's history.
- **Punishment delay** (`punishments.delay-seconds`, default 10–45 s): each punishment waits a random time so a
  cheater can't tell which hit caught them. It is posted to the webhook when it runs.
- **Telemetry, opt-in** (`telemetry` section, off by default): uploads scored fight windows and alerts, anonymous
  (salted player hash, random server id; no names, UUIDs, IPs, chat or coordinates), every 60 minutes over HTTPS
  (port 443, so hosts that block other outgoing ports still reach it) to the GrimML receiver at
  `telemetry.notauthorised.lol`. `/grimml telemetry` to check and send now (a failed upload shows the network error),
  `grimml.bypass.telemetry` to leave a player out.
  Fights are sampled the same way on every server: every alerted and borderline fight, a matching number of quiet ones and
  a 3% random slice, each tagged with its band and keep chance. `/grimml label <player> cheat|legit [kind]`
  (`grimml.label`) and `grimml.telemetry.trusted` add labels for training. Each window also carries its attack and
  event counts, and a ban (the server's ban list, or a kick whose message mentions a ban) is sent as a `ban` line with
  the player's waiting fights kept; the kick message itself is never sent.
  Receiver in `receiver/` (Node, no dependencies, stops at 8 GiB). `config-version` is now 4.
- **Flick features** (`flick_one_tick_frac`, `flick_return_frac`, `flick_snap_frac`) for the ML checks: for every hit,
  how the view turned over the 3 client ticks before and after it. Silent aim, snap kill auras and knockback
  displacement turn onto the target on the hit tick and straight back; a real flick builds up over several ticks and
  keeps tracking. Needs 1.21.2+ clients (client ticks).

### Changed

- Hit dots on the profile page no longer count each hit up to four times: telemetry windows overlap, so each window now
  sends only hits newer than the previous window.
- The telemetry receiver now lives in `receiver/` (was `tools/receiver`, untracked): `receiver.js` and `run-both.js` at
  the top, modules in `lib/`, the profile page in `public/`, `npm test` for end-to-end checks. Its per-IP upload limit
  now trusts `CF-Connecting-IP` only from Cloudflare's ranges, like the admin panel already did.
- **Kill Aura model (models v12)** now uses the aim, grid, trigger, click and flick features. On real servers it
  flags 4% of players instead of 20%; it alerts at 37% of a fight's windows (was 28%).
- **AimGrid no longer flags non-linear mice** (Enhance pointer precision, Raw Accel, custom curves): each player's
  own off-grid rate outside fights sets their legit rate, fights are only tested once that baseline exists, players
  over 8% are skipped, and flicks over 20 steps per tick are ignored. New `aim-grid` settings: `baseline-margin`,
  `baseline-max`, `baseline-samples`, `max-steps`.

## [1.1.0] - unreleased

First public release.

### Added

- **ML checks** (LightGBM, scored off the main thread every 2 s on the last 8 s of a fight): Kill Aura, Aim Assist,
  Triggerbot, Silent Aim. A fight is flagged only when enough of its windows look like cheating.
- **Rule checks**: AimGrid (off-grid mouse rotation toward the opponent), Instant Lunge (`LungeRate`, `LungeHold`),
  Swap Macro (`SwapOrder`), Auto Shield Breaker (`AxeHold`), and combo repeat checks (`StunRepeat`, `SlamRepeat`,
  `WebRepeat`): the same stun, stun slam or stun web timed to the client tick again and again (macros).
  `AxeHold`, `StunRepeat` and `SlamRepeat` are off by default: strong players stun on the same tick pattern as the
  cheat.
- **Alerts** through Grim: one line with a confidence %, hover details, click to teleport, sound for
  `grimml.alerts.sound`, `/grimml alerts` toggle. Grim's `FlagEvent` is fired, so other Grim add-ons see GrimML flags.
- **Discord webhook** laid out like Grim's own, using Grim's webhook URL by default.
- **Punishments** (off by default): groups of checks with their own violation counts, decay and console commands;
  counts survive relogs; every punishment is posted to the webhook as a red embed; `/grimml status <player>` shows
  the counts.
- **Model auto-update**: new models are downloaded from this repository, checked with sha256 and switched in without
  a restart. A broken download keeps the old models running.
- **Update checker** for new GrimML releases on Modrinth and GitHub (console and `grimml.update.notify`, at most once a
  day). The download link is Modrinth's whenever Modrinth has the newest version.
- Staff with `grimml.notify` are told about a model update once each: at once if online, else when they next join.
- **bStats** (plugin id 35441): models version, punishments on/off, webhook on/off.
- `config-version` in `config.yml`, with a startup warning when the file is older than the plugin.
- `training/`: the `grimml-train` command (`train`, `loco`, `publish`, `parity`, `sessions`, `modules`), one module
  at a time, with labels and module settings in `training/config/`.
- CI: every push builds both plugins, runs the Java self-checks (including Java/Python feature and score parity) and
  the Python tests. Pushing a `v*` tag publishes a GitHub release with the GrimML jar.

### Changed

- ML checks judge a fight once per 4-minute block and once when it ends, instead of re-testing it after every
  window. Long legit fights no longer cross the alert line by chance (`scan.fight-block-windows`,
  `scan.fight-min-windows`).
- A fight that is clearly over the line is flagged early, after ~20 s of fighting, instead of waiting for the block
  to end (`scan.early-alert-z`, `scan.early-alert-min-windows`).
- Models are under the [GrimML Model License](models/LICENSE.md): free to run through the official plugin on any
  server, no paid use, redistribution or derived models. Models published before this (models v9 and earlier) keep
  the license they were published with.
- The recorder's self-checks moved to `src/test` and are no longer shipped inside the jar.

### Known issues

- The ML checks are in beta and have flagged legit players on servers unlike the training data (other clients,
  versions and play styles). Use their alerts to decide who to watch; keep punishments for them off.

[Unreleased]: https://github.com/vanillaxtra/grimml/compare/v1.4.0...HEAD
[1.4.0]: https://github.com/vanillaxtra/grimml/compare/v1.3.1...v1.4.0
[1.3.1]: https://github.com/vanillaxtra/grimml/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/vanillaxtra/grimml/compare/v1.1.0...v1.3.0
[1.1.0]: https://github.com/vanillaxtra/grimml/releases/tag/v1.1.0
