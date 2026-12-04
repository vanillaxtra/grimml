# Telemetry findings (2026-11-25 to 2026-12-03)

Data: the receiver export `telementry.tar.gz`. Nearly all of it comes from one server (2,351 players, 30,300 fights,
1.13M scored windows). The other 3 servers have under 300 windows between them. There are no bans and only one
labelled player, so every result below is **label-free**: it measures false-flag pressure and repeatability, not
precision. Every window was rescored with the published v12 models. Python and live Java scores agree at r=1.000 for
Aim Assist and Triggerbot. Kill Aura and Silent Aim changed model mid-capture, so v12 is used for all four checks.

## 1. Current false-flag picture (v12 + current fight rule)

| check | fights alerted | players with >=1 alert | players with 3+ alerted fights | expected by chance | test-retest lift |
|---|---|---|---|---|---|
| Aim Assist | 0.79% | 4.4% | 21 | 6 | 13.7x |
| Triggerbot | 3.12% | **22.1%** | 87 | **83** | 1.8x |
| Silent Aim | 1.85% | 11.5% | 49 | 35 | 3.2x |
| Kill Aura | 1.29% | 6.2% | 42 | 17 | 16.8x |

- "Expected by chance" means every fight alerts at random at the server's average rate. **Triggerbot's repeat-flagged
  players match chance**, so its alerts carry almost no player-level signal. Kill Aura and Aim Assist flag the same
  players in both halves of the week. That means a real trait: cheating, or a legit style the model keeps misreading.
  Labels are needed to tell which.
- Nobody reaches a kick threshold under v12 (highest decayed VL: Silent Aim 7.0, kick at 10), so the current
  punishment groups are safe.
- Ping and CPS do not drive alerts (Spearman ~0). Fight length does: fights of 16-32 windows alert most (11.9%),
  because a 20-window stretch is judged on a noisy share.
- After adjusting for how much each player fights, the ML checks overlap with AimGrid / AxeHold / StunRepeat at
  about chance. Only Aim Assist<->Kill Aura (2.6x) and Aim Assist<->Silent Aim (1.8x) pair up, and those models
  share aim features. **Two checks flagging one player is not independent confirmation.**

## 2. Rule fix: windows overlap 4x

Windows are 8 s long and scored every 2 s, so each tick sits in about 4 windows. The early alert (Wilson z=3) and
the end-of-stretch judgement both treat windows as independent. Judging on effective n = n/4, with z=3 early and
z=1.64 at stretch end:

| check | players alerted now -> strict | recorded cheat sessions caught now -> strict |
|---|---|---|
| Aim Assist | 4.4% -> 0.9% | 11/12 -> 10/12 |
| Triggerbot | 22.1% -> 1.1% | 9/10 -> 6/10 |
| Silent Aim | 11.5% -> 3.0% | 7/7 -> 7/7 (and legit-block false flags 6.9% -> 0%) |
| Kill Aura | 6.2% -> 0.9% | 9/9 -> 9/9 |

Recall here is in-sample (v12 was trained on these sessions). The out-of-fold numbers are in section 3.
A gentler option, z=1.64 at stretch end without the n/4 correction, roughly halves the alerted players with no
recall loss.

## 3. Training with real-server data (out-of-fold recall, server players held out)

The models were trained on half the server's players and judged on the other half. Recall is out-of-fold over
whole cheat sessions.

| check | B0 recorded only | B1 + real-server legit | B2 + legit + pseudo-cheat | B3 + pseudo-cheat only |
|---|---|---|---|---|
| Aim Assist: flagged players / recall | 3.2% / 12 of 12 | **1.3% / 12 of 12** | 5.9% / 12 of 12 | 19.4% / 12 of 12 |
| Triggerbot | 35.9% / 10 of 10 | **0.5% / 8 of 10** | 50.7% / 10 of 10 | 91.7% / 9 of 10 |
| Silent Aim | 7.1% / 7 of 7 | **2.3% / 7 of 7** | 27.6% / 7 of 7 | 85.6% / 7 of 7 |
| Kill Aura | 4.9% / 8 of 9 | **1.5% / 8 of 9** | 10.6% / 9 of 9 | 15.2% / 9 of 9 |

B1 with the strict rule: Aim Assist 0.3%, Triggerbot 0.1%, Silent Aim 1.0%, Kill Aura 0.1% of held-out players.

- **B1 (add players who never alerted as legit) is the best lever found: 3-70x fewer flagged players, with the same
  recall** except Triggerbot. Recorded legit is easy to tell from real-server play: a recorded-vs-server classifier
  scores AUC 0.98-1.00, even when matched on attack count and NaN handling. So today the models partly learn "arena
  vs real server", and B1 removes that shortcut.
- **Self-training on caught "cheaters" (B2/B3) makes things much worse.** The pseudo-cheat windows come from the
  real server and the recorded legit windows from the arena, so the model learns "real server = cheat" and flags up
  to 92% of unseen players. Even with real-server negatives (B2), Kill Aura flags 7x more players. Two more problems:
  for Triggerbot about 95% of the "repeat-flagged" players are chance, and the loop confirms its own mistakes.
- B1's risk: some never-alerted players are subtle cheaters, which teaches the model to ignore that level of
  cheating. Cap windows per player (40 here), and leave out anyone with any alert on any check, rule checks included.

## 3b. What drives the real-server flags (re-run 2026-12-03)

Mean SHAP contribution on flagged windows minus all windows, v12 on the full export:

| check | top drivers of real-server flags |
|---|---|
| Triggerbot | `trig_cooldown_mean` **+3.85** (next: `trig_click_in_hurt_frac` +0.28) |
| Silent Aim | `grid_off_frac` **+3.82**, `aim_rot_step` +0.75 |
| Aim Assist | `aim_rot_step` **+1.89**, `grid_off_toward` +0.57 |
| Kill Aura | `aim_rot_step` +1.07, `click_double_frac` +0.66 |

Triggerbot's false flags come almost entirely from one feature: real players who time their hits to the attack
cooldown look like the bot, because the recorded legit sessions spam-click. This is the arena-vs-server shortcut in
its plainest form, and the reason B1 helps Triggerbot most. `aim_rot_step` and `grid_off_frac` are worth a
recorded-vs-server distribution check (sensitivity, client and mouse settings differ on real servers). If they keep
dominating after B1, consider dropping them or making them relative to the player's own baseline.

Rule replay (same export, live settings: block 120, min 20, early z=3 at 10 windows):

| check | players alerted: live / z=1.64 at end / overlap-strict |
|---|---|
| Aim Assist | 4.7% / 2.5% / 1.0% |
| Triggerbot | 23.5% / 13.3% / 1.2% |
| Silent Aim | 12.3% / 8.6% / 3.2% |
| Kill Aura | 6.6% / 3.9% / 1.0% |

`grimml-train telemetry` gate on v12: Triggerbot FAIL (20%), Silent Aim FAIL (11%), Aim Assist and Kill Aura PASS.

## 4. What to do

1. **Done 2026-12-03:** the fight rule uses the overlap-corrected Wilson (`scan/Fight.java` `Fight.Rule`, settings
   `scan.window-overlap: 4.0` and `scan.judge-z: 1.64`, config-version 5). Keep Triggerbot alerts-only, or turn it off, until it is retrained.
2. Add a `--telemetry-legit` option to training: sample never-alerted real-server players as legit, grouped by player
   in the folds, and keep the existing activity matching. Re-run the `publish` gate on held-out players.
3. Keep caught players out of training as cheat labels. Use them as a **review queue**: staff label them
   (`grimml.label`), and only staff-confirmed or ban-confirmed players become training cheat data.
4. Fix `cps` outliers: 3,286 windows from 389 players report cps > 50 (max 62,578). Cause (verified 2026-12-03):
   `cps = (attacks-1)/span` with no floor on span (`Features.java:106-108`, `extract.py:122-124`). Those windows have a
   median of 28 attacks but a median click gap of 0.06 ms, so the attack packets arrived bunched (lag). Nulling `cps`
   when the click gap is under 50 ms changes **no** alert counts, so this is data hygiene, not a false-flag fix. The
   bunched windows themselves are flagged 4x more often by Silent Aim (15.4% vs 3.6%) and 3.5x by Aim Assist, through the
   aim features rather than `cps`: lag bursts look like snapping. Add a `lag_bunched` guard (skip or down-weight
   windows whose median click gap is under ~1 ms) as a candidate after B1 retraining.
5. The data is all from one server. Repeat this when a second server with real traffic sends telemetry.
