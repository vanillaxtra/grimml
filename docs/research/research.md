# GrimML research log

Findings about cheat clients and modules (Prestige, Grim, Vape, Doomsday and others): how each one shows up in the recordings, and which checks catch it.

**Rules**
- Every new finding goes here, with a date and the mark ids it came from.
- Mark ids only; player names stay in the local `CHEATTRAINING.md`.
- Anything not checked against data is marked **UNVERIFIED**.
- Numbers are from the recordings, almost all against a bot. They rank signals; they don't measure live accuracy.

Related docs:
- [telemetry-findings-2026-12.md](../telemetry-findings-2026-12.md): real-server telemetry analysis.
- [schema4.md](../schema4.md): what the schema 4 recorder captures.
- [known-issues.md](../known-issues.md) and [decisions.md](../decisions.md).

Glossary:
- **Alert line:** the share of a fight's windows that must be flagged. It sits at the worst legit fight + 4 points.
- **Shortcut AUC:** how well window length, ping and counts alone separate cheat from legit. At 0.75 or more the report says LEAK RISK.
- **Setup check:** how well a classifier tells recorded legit from real-server windows.
- **bot / bot2:** the old pvp bot (≤ 16 Nov) and the orbit-balanced one (from 24 Nov).

---

## 1. By client and module

### Prestige

**Aim Assist, normal mode**
- Easy to catch. Sessions score 97–100% of windows on the ML model.
- Mouse grid: 22–25% of rotation is off-grid, against 0.2% for legit (2026-11).

**Aim Assist, ONLY_ON_ROTATE**
- Hardest case so far:
  - v10 caught m0ee3763e at only 12%.
  - Retrained with m23f2b7a7, m37c52816 and me775aea8, these sessions scored 14–23%.
  - Excluded from training on 2026-11-24 (`labels.yaml`).
- **Rotation is exactly on the mouse grid**, so AimGrid can't see it. The assist moves in whole pixel steps.
- Training on both modes does not blur them. Normal-mode sessions stayed at 98–100% after the ONLY_ON_ROTATE ones were added (2026-11-24).
- Smoothing 75 is a blind spot even at speed 100 (2026-12-04 retrain).
- **Aim-signature probe (2026-12-04):** 7 rotate-only sessions against legit. Script: `aim_probe.py`, method in section 5. The rotate-only sessions are mostly against the bot, so "vs bot legit" means compared only with legit fights against the bot.

| Measure | Rotate-only | Legit | AUC (all legit / vs bot legit) |
|---|---|---|---|
| Crosshair-still share (`still_frac`) | 0.25 | 0.17 | 0.90 / 0.80 |
| Short-lag tracking corr (0–1 tick) | 0.05 | 0.12–0.15 | — / 0.23 |
| Tracking gain (yaw follows opponent's sideways motion) | 0.11 | 0.24–0.30 | — / 0.19 |
| Fast reaction share (≤ 2 ticks after a strafe reversal) | higher | lower | — / 0.81 |
| Turn speed toward / away from the target | 0.61 | 0.97 | 0.32 vs bot legit (mostly a bot effect) |
| Median lag | no difference | | |

  - The starting idea was that the assist tracks the target faster. That was **wrong**: rotate-only follows the opponent's motion *less* than a legit player. A likely reason is that the player trusts the assist and moves the mouse less. **UNVERIFIED.**
  - Caveats: 7 sessions, one client, mostly against the bot.
  - Candidate features: `still_frac`, short-lag tracking corr and gain, fast-reaction share. None is built yet.

**Kill Aura**
- Mouse grid: 17% off-grid.
- Probe (2026-12-04):
  - The aim error while turning is the same as when the mouse is still (`err_ratio` ~1.0). Legit is ~1.66 (AUC 0.01–0.06).
  - Median reaction is 1 tick, and 0.70–0.80 of reactions come within 2 ticks. The highest legit is 0.53.
- HUMANIZED:TRUE ROTATIONS:SNAP scored 16% on the core-feature model, so it was missed (2026-11-24/25).
- The 2026-11-29 recordings (humanized on and off) score 99–100% on the schema 4 model.
- m4ca53577 scored 91% on Aim Assist and 69% on Triggerbot. Whether another module was on is unanswered.

**Silent Aim**
- CONTINOUS_TRACKING:TRUE: caught every time (30–84% on the core model).
- CONTINOUS_TRACKING:FALSE: missed on the core model (9–11%; mb6d13c08, mcebfac2b, mc723710d 8%).
- **Schema 4 catches all 7 schema 4 recordings (86–100%)**, mostly through `grid_off_frac` (59% of the model). Silent Aim turns the head by amounts a real mouse can't make (2026-11-25).
- Probe (2026-12-04): `still_frac` high (0.91) and `err_ratio` low.
- Flick shape (2026-11-25 prototype): the one-tick flick share is 12–31%, against 0.6–7.5% for legit.
- Nothing extra shows up in the packets on the hit tick, and the aim error at the hit doesn't separate cheat from legit.
- The 18/11 recordings scored 57–67% on Aim Assist; the 24/11 ones scored 26–33%. So the 18/11 overlap came from that day's setup or the old bot, not from Silent Aim itself.

**Triggerbot**
- DELAY 0/0: 66% (m3bd5b753). DELAY 15/40: 47% (m20c1d5c4) (2026-11-25).
- Humanised, 50–150 ms delay with a 15% miss chance (m3a6ac317): trained in for v13.
- Against real players it scores near the line:
  - md837c8ae: 17–20%.
  - m2693c4b6: 20%.
  - Bot sessions score 48–83%.
- See bot bias in section 2.

**Instant Lunge, Auto Mace, Stun Slam (spear/mace)**
- The lunge chain takes about 200 ms; legit takes ≥ 345 ms (median 400 ms).
- Axe → mace takes about 30 ms, always 1 tick.
- Next-tick axe swap in 63–98% of chains.
- Spear held for 1 tick (LungeHold):

| Delay setting | 1-tick hold |
|---|---|
| 0–0 | 100% |
| 20–70 | 63% |
| 30–90 | 34% / 0% |

- SwapOrder: only 2 events seen, both in m040a616d.

**Shield Breaker**
- Shield reaction time is useless: 412 ms cheat vs 462 ms legit.
- The ML attempt had shortcut AUC 0.92, i.e. a setup leak. The Shield Breaker punish group was removed 2026-11-30 after 45 real players tripped it.

### Grim (client)
- Kill Aura SNAP: snaps back on 83% of flicked hits; legit ≤ 14%.
- SMOOTH STUN:FALSE: borderline (26–37%; m8ec6ae7a scored 37%).
- Auto Stun: swaps 2 ticks after the hit. About 65% of fast legit hand stuns do the same, so AxeHold is off by default.

### Vape
- Kill Aura ALL:0 (me72e2db4 plus one 2026-11-29 session):
  - The core model scored 4–7%; a model trained without Vape scored 0.54 (a coin flip).
  - On the schema 4 v12 model both sessions score 27%, under the 37% line. Settings that loose barely change the aim.
- Triggerbot: mb6f7372c, trained in for v13.

### Doomsday
- Aim Assist:
  - Rotation is exactly on the mouse grid, like Prestige ONLY_ON_ROTATE.
  - SPEED:1 is missed (17–35% across runs).
  - SPEED:3 is borderline (41%, then 55% after the old-bot legit fights were dropped).
- m5a6d93c9 (SPEED:8) scored 62% on Triggerbot.
- No Kill Aura recordings yet.

### Unknown "newclient" (fabric, 2026-11-21)
- Triggerbot m40fa3bb0 and m29a86dee, both recorded by the second player.
- A model trained without this client still separates it: AUC 0.76–0.79 from the aim and click features, against 0.52–0.60 for the shortcut features. It's catching the cheat, not the setup.
- Both sessions come from another PC, which pushed Triggerbot's shortcut AUC to 0.87–0.89.

### LiquidBounce
- Kill Aura m84b086b9, REACH:3 HUMANIZED:TRUE ROTATION:SMOOTH. Added 2026-12-04, not analysed yet.

---

## 1b. Pattern probe: simple tells per client and module (2026-12-04)

**Question:** is there anything simpler than the ML models? I looked for a single number per fight that separates a client/module from every legit session.

**Setup**
- Every labelled schema 4 session: 41 legit and 62 cheat, multi-module sessions left out.
- Each session was decoded once into per-tick frames plus gameplay events, then 30 simple measures were computed per session.
- Scripts: [scripts/all_extract.py](scripts/all_extract.py) and [scripts/pattern_probe.py](scripts/pattern_probe.py).
- Results: [pattern-probe-2026-12-04.txt](pattern-probe-2026-12-04.txt) (group tables) and [pattern-sessions-2026-12-04.csv](pattern-sessions-2026-12-04.csv) (every session).
- "Beyond legit" means the session's value is past **every** legit session's value, so a plain threshold would catch it with no legit false flag in this data.

### Three strong new tells

**1. Air swings disappear: the player stops clicking (Triggerbot and Kill Aura, every client)**
- `air_swing`: the share of swings (arm-swing packets) in ticks with no attack, dig, placement or item use, i.e. clicks that hit nothing.
- Legit players miss a lot:
  - 9.5–34% per session, median 24%.
  - Lowest legit 60-swing stretch: 6.7% (4 of 60).
- When the cheat clicks for you, the misses vanish:

| Group | Sessions | Air swings (session) | Lowest 60-swing chunk |
|---|---|---|---|
| Prestige Triggerbot vs bot | 7 | 0–3.4% | **0** in all 7 |
| Vape Triggerbot | 2 | 0–0.3% | 0 |
| newclient Triggerbot (vs human) | 2 | 4.5–5.2% | 3–5% |
| Prestige Kill Aura | 3 | 0.2–2.1% | 0 |
| Grim Kill Aura | 4 | 0–2.8% | 0 |
| Vape Kill Aura ALL:0 | 2 | 0.8–2.9% | 0 |
| LiquidBounce Kill Aura | 1 | 1.3% | 0 |
| Legit | 41 | 9.5–34% | 6.7% or more |

- It catches cases the ML models miss:
  - Vape ALL:0 (27% on the v12 model)
  - humanised Prestige Triggerbot m3a6ac317 (0 air swings)
- **Misses:** the two Prestige Triggerbot sessions against human players (md837c8ae 10%, m2693c4b6 24%). There the operator was clicking too. So any cheater who keeps clicking by hand beats it, and so would a "fake swing" option.
- Aim Assist and Silent Aim keep normal misses, as expected, because the human still clicks.
- **UNVERIFIED on real servers:** a legit player who only ever clicks when the crosshair is on the target could look the same. No such player is in the recordings, and telemetry does not carry swing counts yet.

**2. Aiming at exactly eye height (Grim and LiquidBounce Kill Aura)**
- `eye_aim_frac`: the share of hits where the look ray crosses the opponent at 1.62 ± 0.03 blocks above their feet, which is the eye position the aura rotates to.

| Group | Share at eye height | Median aim height |
|---|---|---|
| Legit | 1.4–9.9%, median 3.9% | 1.29 |
| Grim Kill Aura (4) | **39–45%** | 1.619–1.620 |
| LiquidBounce Kill Aura (1) | **28%** | 1.59 |
| Prestige Kill Aura (3) | 5–6% | 1.56–1.69 (high, but spread out) |
| Vape Kill Aura (2) | 2–5% | 1.2–1.3 |

- Prestige Shield Breaker with 0 ms delay also lands there: mc653123f 20%, meef9a752 14%. The module probably rotates to the eye for its axe hit (UNVERIFIED).
- Caveat: it should use the opponent's eye height for their pose (1.27 when sneaking). The probe assumed 1.62.

**3. Yaw turns while pitch stays exactly still (Aim Assist without vertical aim, Grim Kill Aura)**
- `pitch_frozen`: the share of turning ticks (|Δyaw| > 1°) where pitch is **exactly** unchanged.
- A real hand almost always drifts vertically. An assist that only turns yaw leaves pitch untouched.

| Group | Session | Highest 300-tick chunk |
|---|---|---|
| Legit | 0.5–4.8%, p90 2% | at most 7% |
| Doomsday AA VERTICAL_AIM:FALSE, speed ≥ 2 (5 of 6) | 14–24% | 18–29% |
| Prestige AA SMOOTHING:0 (3) | 8–9% | 12–15% |
| Grim Kill Aura (4) | 7–58% | 13–79% |

- Misses:
  - Doomsday SPEED:1 (again).
  - Doomsday VERTICAL_AIM:TRUE.
  - Prestige SMOOTHING:75 (again).
  - All but one ONLY_ON_ROTATE session (m8955e6ae 7.4%).
- It covers Doomsday, which AimGrid can't see because Doomsday rotation is on the mouse grid.
- **Risk:** mouse software with "angle snapping" would freeze pitch on horizontal moves for a legit player (UNVERIFIED). A per-player baseline outside fights, as AimGrid uses, handles that, because the assist only acts in fights.

### Weaker tells (useful as ML features, not rules)
- **Same-tick lock-on (Prestige Kill Aura):**
  - The attack lands on the very tick the crosshair reaches the hitbox. Median 0 ticks against legit 2–7.
  - Share of hits within ≤ 1 tick: 0.59–0.74 against legit 0.20–0.48.
  - Some Triggerbot and Silent Aim sessions are high too (0.55–0.68).
  - Partly covered by `trig_entry_to_click_ticks_mean`.
- **Triggerbot waits for the cooldown:**
  - Median server ticks between swings at the hit: Prestige Triggerbot 14–18 (7 of 9 at ≥ 16), Vape 13–17, against legit 12–15.5.
  - Already in the model as `trig_cooldown_mean`.
- **Keep-sprint:**
  - Sprinting hits where sprint isn't dropped within 3 ticks: Grim Kill Aura 69–82%, newclient Triggerbot 68–70%, against legit 1.5–65%.
  - Overlaps too much to be a rule.
- **Off-hitbox hits:** Prestige Kill Aura 42–47% of hits with the look ray off the box (+0.1), against legit 15–37%. Server-side positions are laggy, so this is noisy.
- **Reach:** LiquidBounce Kill Aura 95th-percentile reach 4.57 blocks, against legit at most 3.52. Grim's own Reach check covers this.
- **ONLY_ON_ROTATE:**
  - Still no simple tell.
  - The best is a slightly tighter sideways aim spread at the hit (0.34 vs 0.41 blocks, AUC 0.14, overlaps).
  - The `still_frac` and tracking-gain results in section 1 stay the best leads.

### Dead ends (checked, nothing there)
- **No-swing attacks:** every attack in every session has a swing. No client uses NoSwing.
- **Swing before attack:** every client sends attack then swing, as vanilla does.
- **Hit point on the attack packet:** never sent by any client, legit or cheat.
- **Several attacks in one client tick:** legit double-clickers do it too (up to 44% in one session). Shield Breaker's same-tick hits look the same.
- **Attack → swap → attack in one client tick:** only 2 events, both in Triggerbot sessions against humans.
- **Packet-style criticals** (airborne hits within 0.15 blocks of the ground): no cheat session does more than legit.
- **Silent Aim:** nothing simple beyond the mouse grid (already used). Its lower reach is a setting, not a tell.

### Suggested detections (none built)
1. **ClickAbsence rule (Triggerbot and Kill Aura, all clients).**
   - Alert when, across a player's fights, at most 1 of the last 60 or more swings hit nothing.
   - The lowest legit stretch was 4 of 60.
   - **First** add `swings` and `air_swings` per fight to telemetry, and check how many real players ever go that low. Don't turn it on before that.
   - It's also worth adding as an ML feature (`click_air_frac`).
2. **EyeAim rule (Grim and LiquidBounce Kill Aura).**
   - Alert when at least 20% of 40 or more hits cross the target at their pose's eye height ± 3 cm.
   - Legit maximum was 9.9%.
   - Add `aim_eye_frac` as an ML feature too.
3. **PitchFreeze rule (Aim Assist without vertical aim, Grim Kill Aura).**
   - Alert when more than 10% of 300 turning ticks in fights have pitch exactly unchanged, and the player's baseline outside fights is under 3%.
   - Legit chunk maximum was 7%.
   - It could go into AimGrid as a second test, since it uses the same baseline machinery.
4. All three are counts the plugin already has data for (swing events, rotation, opponent position). No new recorder schema is needed.

---

## 2. Dataset confounds (what the models learned that isn't the cheat)

- **Old bot one-way spin.**
  - Against the old bot the player's camera turned about −140°/s on average. Real fights average about −8°/s.
  - bot2 orbit balancing fixed it (2026-11-24).
  - Old-bot legit fights (m67d3e2b3, m45b396e6, ma3260b06) kept setting the Aim Assist line.
- **Bot vs real opponent.**
  - In 2026-11-20 there were 31 of 106 cheat sessions against the bot, and 13 of 53 legit ones.
  - Triggerbot against a real player looks human:

| Feature | Real-player session md837c8ae | Bot sessions | Legit |
|---|---|---|---|
| `trig_cooldown_mean` | 14.9 | 21–22 | 12.3 |
| `click_gap_cv` | 0.59 | 0.43 | 0.61 |

- **Narrow legit data.** All recordings come from one sensitivity (`aim_rot_step` 0.040), with no double-clicking.
  - Real players have `aim_rot_step` 0.063 and `click_double_frac` 0.125.
  - Setup check AUC is 0.97–1.00.
  - Dropping those features made things worse (2026-11-29).
- **Client packet pacing.** `bt_gap_p95_ms` is 56–58 ms in cheat recordings vs 52–53 ms in legit, at the same ping.
  - Balancing on `bt_*` in thirds took the shortcut AUC from 0.86 to 0.55 while the model stayed at 0.94 (Kill Aura v12).
  - Recording legit through the cheat client with modules off would fix this at the source.
- **Earlier (2026-11, schema 3) confounds:**
  - Sticky validity bits.
  - Activity gap: cheat about 6 attacks / 47 events vs legit 4 / 72. Fixed with activity matching.
  - Bulk 5 s windows vs marked 8 s windows.
  - Lunar vs Fabric clients.
  - Ping turned out not to be the cause.
- **AFK alt as target.** Excluding 18 such sessions took the false-flag rate from 54% to 16%.
- **Single operator.** Almost all cheat sessions come from one player and setup.
- **Log typos.** Mark ids were mistyped: m072c9810 → m075c9810, me72e2bd4 → me72e2db4, m3ce1254f → m3ce1354f. Copy ids from the file name.

## 3. Schema 3 limits (why schema 4 exists)
- Rotation stored at 0.01° hid the mouse grid.
- Missed on schema 3:
  - low-speed Aim Assist (≤ 20)
  - any Triggerbot delay above 0
  - Silent Aim with tracking off
- Kill Aura was the only real signal (`yaw_jerk_mean`, `click_gap_cv`; shortcut AUC 0.46–0.61).

## 4. Rule checks: what was learned

**AimGrid**
- Uses the exact mouse step, e.g. 0.0402613° at 40.8% sensitivity.
- A tighter tolerance doesn't help.
- On replays, CUSUM alerts in 1.5–6 s; legit stays at or below 2.3.
- False flags came from Enhance pointer precision, Raw Accel and big flicks. The fix was a per-player baseline (×1.5, minimum 1%, skip players over 8%, 100 samples) and ignoring moves over 20 steps. That took legit fights that alert from 7/30 to 2/30.
- Blind to pixel-level assists (Prestige ONLY_ON_ROTATE, Doomsday).
- On real telemetry, the ML checks agree with AimGrid only at chance level (2026-12-03).

**Flick features** (`flick_one_tick_frac`, `flick_return_frac`, `flick_snap_frac`)
- Built 2026-11-25. They add about 1% to Silent Aim.
- They're a backup for cheats that copy real mouse steps.

**Fight judging**
- Re-testing every 2 s caused live false flags. Judging in blocks cut Kill Aura legit alerts from 13 to 1.
- Early alert at z = 3.
- Windows overlap about 4×. Treating them as independent inflated flags. The overlap-corrected Wilson bound brings flagged real players from 6–22% down to 0.9–3% (2026-12-03, see the telemetry doc).
- One worst legit fight sets the line, which is fragile with about 20 legit fights.

**Punishment weighting by fight strength (2026-12-04)**
- Question: should a fight flagged in 30% of its windows count the same as one flagged in 100%?
- Data:
  - 9 days of one real server: 2,351 players, 30,000 fights.
  - The labelled recordings, scored with models v13.
  - Both replayed through the live fight rule (early alert z = 3, judge z = 1.64, overlap 4).
- **First try, Wilson-bound strength: failed.**
  - Strength = how far the overlap-corrected lower bound sits above the line.
  - Cheaters are caught by early alerts on short stretches (10–20 windows), so their bound is low: median strength 0.28–0.48.
  - That's no better than real-server alerts (0.07–0.34).
  - The bound measures fight length, not how clear the cheating was.
- **Flagged-share strength works:** (share − line) / (1 − line).

| Check | Recorded cheat alerts: share median, strength median | Real-server alerts: share median, strength median |
|---|---|---|
| Aim Assist | 1.00, 1.00 | 0.72, 0.59 |
| Kill Aura | 1.00, 1.00 | 0.68, 0.49 |
| Triggerbot | 0.76, 0.62 | 0.68, 0.50 |
| Silent Aim | 1.00, 1.00 | 0.93, 0.91 |

- Silent Aim's real-server alerts are already short, near-fully-flagged stretches, so weighting can't separate them.
- With weight = 0.35 + 0.65 × strength:
  - Recorded cheat fights add 0.78–1.0 on average.
  - Real players' highest group counts drop: Kill Aura 1.9 → 1.1, aim 4.3 → 3.6, Silent Aim 6.1 → 5.8.
- **Decision:** shipped as `punishments.weakest-fight: 0.35`, with weights capped at 1. A strong fight never counts more than before, so this can only slow punishments down.
  - Scores aren't calibrated, and a legit player the model dislikes can score 100% fight after fight. Weighting strong fights above 1 would speed up exactly those false bans.
- **Rule groups on the same 9 days:**
  - Swap Macro: 56 players. The top 16 all also tripped StunRepeat, many with 14–20 alerts within minutes.
  - AimGrid: 517 players with alerts. The top 3 (63, 24, 22) are also flagged by the ML replay on 1–3 checks.
- **Thresholds set** (kick / ban):

| Group | Kick | Ban |
|---|---|---|
| macro | 5 | 20 |
| aim-grid | 10 | 25 |
| kill-aura | 4 | 15 |
| aim | 5 | 20 |
| silent-aim | 8 | none |

- On that server: the ML groups kick and ban nobody, macro bans 9 and kicks 22, and aim-grid bans 1 and kicks 5.
- **UNVERIFIED:** that Swap Macro's "vanilla can't send this order" holds for every client mod and for ViaVersion clients. That's why its ban moved from 10 to 20.
- Scripts: [scripts/punish_replay.py](scripts/punish_replay.py), [scripts/score_recordings.py](scripts/score_recordings.py) and [scripts/rec_epoch.py](scripts/rec_epoch.py). They need the telemetry pickle built by the 2026-12-03 `load.py`.

**Cross-module**
- Silent Aim and Kill Aura flag each other's recordings (39–58%). Kill Aura is close to silent aim plus auto-attack.
- Decision: don't train other modules' cheats as legit.

## 5. Methods worth reusing
- **Leave-one-client-out (LOCO):** train without a client, score it. Shows whether the next unseen client would be caught.
- **Balance on a suspect feature and retrain.** If the model holds, the leak doesn't reach it (`bt_*`, 2026-11-29).
- **Run with and without a new feature group.** Flick looked like the win until the schema 4 run without it showed `grid_off_frac` did the work.
- **Score every recording with every model** (cross table, 2026-11-24). Cross-module cells are the honest held-out numbers.
- **Per-tick aim probe (2026-12-04):**
  - `aim_extract.py` decodes sessions into per-tick streams, removing duplicate ticks from overlapping windows.
  - `aim_probe.py` computes one number per session and an AUC against legit.
  - The opponent's effect on the bearing is computed with the player's position held still.
  - Scripts kept in [scripts/](scripts/): `aim_extract.py` + `aim_probe.py` (aim) and `all_extract.py` + `pattern_probe.py` (all simple signals). They read recordings from `training/prestige temp test` and labels from `sessions.csv`.
- **Never self-train on model flags.** It learns "real server = cheat" and its own mistakes (2026-11-26, 2026-12-03).

## 6. Open questions
- ONLY_ON_ROTATE: do `still_frac` and the tracking-gain measures hold up against real-player opponents and other clients? **UNVERIFIED.**
- Do flicks that happen within a single tick leave a trace in packets per tick or attack order? **UNVERIFIED.**
- Why does Enhance pointer precision produce off-grid movement at all? **UNVERIFIED.**
- Vape Kill Aura ALL:0 and Doomsday SPEED:1 need more recordings, or they may simply not be detectable.
- Other modules raised but not tested: auto jump-reset, auto W-tap and S-tap, AutoTotem, AutoCrystal, AnchorMacro, PotionRefill, Knockback Displacement.
- Impossible CPS values in telemetry (up to 62,578): source of the bug not found.
