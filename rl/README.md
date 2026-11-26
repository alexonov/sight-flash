# sight-flash RL: which note to show next

A simulated learner, the practice schedule written as an RL problem, baseline
rules, a Q-learning agent, and an off-policy evaluation check. Python + numpy
(+ matplotlib for one plot). Nothing here runs in the app yet.

## Files

| File | What it is |
|---|---|
| `learner.py` | Simulated learner (memory per note, fades with time, grows on practice) + `fit_from_log()` for an exported app log |
| `env.py` | The MDP: sessions, the start test, one step = one attempt |
| `baselines.py` | Random, weakest-first (port of `src/schedulers.js`), spaced (lowest recall first) |
| `q_learning.py` | Tabular Q-learning agent |
| `compare.py` | All rules on 5 seeds → `results.md`, `learning_curves.png` |
| `ope.py` | Off-policy evaluation check → `ope_results.md` |
| `sanity.py`, `check_fit.py` | Small checks: simulator shows learning; fit runs on empty logs and recovers known values |
| `fsrs_learner.py` | FSRS-6 learner, same interface as `learner.py` (py-fsrs 6.3.2 formulas and default weights) |
| `fsrs_fit.py` | `fit_fsrs_from_log()`: fits FSRS's clock speed to an exported app log |
| `compare_fsrs.py` | Every rule on three worlds (hand-made, FSRS published, FSRS slow) → `fsrs_results.md` |
| `FSRS.md` | Plain-words explainer: difficulty, stability, retrievability, update rules |
| `fsrs_sanity.py`, `check_fsrs_port.py`, `check_fsrs_fit.py`, `check_beliefs.py` | FSRS checks: learning speed per clock speed; port matches py-fsrs; fit recovery; belief models track the truth |

Run (from this folder): `~/Documents/pen/.venvs/analysis/bin/python compare.py` (≈30 s), then `ope.py` (≈25 s), `compare_fsrs.py` (≈100 s). `check_fsrs_port.py` needs `pip install fsrs==6.3.2`.

## The problem as an MDP

| RL piece | Here |
|---|---|
| State | Each note's memory: stability (hours until 50 % recall) and time since last seen |
| Action | Which note to show next (never the one just shown, as in the app) |
| Reward | How much this attempt lowered the expected start-of-next-session test time (seconds per note; a miss counts as the 8 s timeout) |
| Episode | 10 sessions, 24 h apart. Session = start test (every note once) + 40 practice attempts |
| Target | The start test: lower and sooner is better. Reported as the average over sessions 2–11 |

## Results (simulator only)

From `results.md`, 12 notes, five seeds, mean (min–max). Test time averaged over sessions 2–11:

| Rule | s per note | vs random, paired |
|---|---|---|
| random | 3.03 (2.99–3.07) | — |
| weakest-first | 2.86 (2.78–2.91) | −0.17 |
| spaced (lowest recall now) | 2.62 (2.56–2.68) | −0.41 |
| Q-learning | 2.50 (2.47–2.53) | −0.53; vs spaced −0.12 (−0.20 to −0.09) |

- Q-learning wins on every seed. The gain is in the early sessions (2–5); by session ≈8 every rule hits the floor.
- What it learned (`results.md`, last table): prefer notes whose memory **won't last until tomorrow but isn't hopeless** (20–80 % predicted recall at the next test); avoid notes that are already secure. "Recall now" carries no information here: the start test shows every note, so all notes are always fresh within a session.
- "Spaced (lowest recall now)" therefore behaves like a round-robin of least-recently-seen notes.

Off-policy evaluation (`ope_results.md`): from logs of the random rule, importance sampling recovers weakest-first's true value (e.g. 20 attempts: true 0.079 s, ordinary IS 0.084, weighted IS 0.076; the random rule itself scores 0.119). But the usable sample shrinks fast with horizon: effective sample size ≈ 990 of 1000 at 1 attempt, ≈ 66 at 20. Whole-session or multi-session estimates from real logs will need a lot of data, or a per-decision estimator.

## What the numbers do and don't show

- **The breaking assumption:** the learner is a made-up model with plausible numbers. The agent learns whatever the model rewards — if the model is wrong, the agent exploits the error. All results above are about the *model*, not about you.
- Both Q-learning and "spaced" read the simulator's true memory. In the app they would read the memory *estimated* from your log, which is noisier.
- `fit_from_log()` can pin down two things from a log: your fastest answer time and how fast fresh notes fade (`s0`). It cannot separate the growth and lapse rates. Tested on simulated logs (≈300 attempts): recovers `s0` 0.5 / 2 / 6 h as 0.62 / 1.55 / 6.12 h, and `t_min` 1.40 s as 1.39–1.44 s.
- The next real test is the app itself: fit the model on your log, run the agent, and compare it with weakest-first on your own start-test numbers.

## FSRS: a second memory model

`env.py` now runs on either learner (`EnvConfig.params` = `LearnerParams` or `FSRSParams`). Rules that need memory can read a *belief model*: a learner of a given kind fed only the observed right/wrong and answer times (`EnvConfig.views`, `features(view)`). Added rule: the FSRS scheduler (lowest FSRS recall now).

Result (`fsrs_results.md`):

- With FSRS's published weights the simulated learner knows every note after one session, so no rule matters (all within 0.06 s/note).
- In a slowed FSRS world (clock ×1000, as hard as the hand-made one), Q trained on the hand-made learner still beats spaced but only ties the FSRS scheduler. Q's edge over the best simple rule mostly does not survive the change of world.
- The open question is how fast notes really fade between sessions. That one number decides whether scheduling matters at all, and `fit_fsrs_from_log()` is built to estimate it from a real log.
