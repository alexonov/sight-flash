# Does Q-learning's edge survive a different memory model?

Three simulated worlds, the same rules, the same target (start-test seconds per note, averaged over sessions 2–11, lower is better). Five seeds, paired. Numbers: `compare_fsrs.py`. What FSRS is: `FSRS.md`.

## Headline

- **Partly.** Q-learning trained on the hand-made learner, run in the slow FSRS world, still beats "spaced" (−0.11 s/note, seeds −0.22 to −0.03). But it only ties the FSRS scheduler, the best simple rule in that world (−0.04, seeds −0.12 to 0.00). At home it beat every simple rule by 0.12 s or more.
- **The reverse transfer works, and better than expected.** Q trained in the slow FSRS world beats spaced in the hand-made world by 0.30 s/note. That is more than the hand-made Q's own 0.12, but the seeds range from −0.44 to −0.00, so one seed shows no gain. Q trained on published FSRS is no better than random in the hand-made world: that world taught it nothing.
- **With FSRS's published weights the schedule does not matter.** The simulated learner knows all 12 notes after one session, and every rule lands within 0.06 s/note of the others. A schedule only matters if notes fade between sessions much faster than Anki's defaults say. Only a real log can tell which is closer.

## The robustness table

Q-learning minus the best simple rule in each world, paired per seed (s/note; negative = Q better). Best simple rule = spaced in the hand-made world, FSRS scheduler in both FSRS worlds (Table 1 below).

| Q trained on ↓ / tested in → | hand-made | FSRS published | FSRS slow (×1000) |
|---|---|---|---|
| hand-made | **−0.12 (−0.20 to −0.09)** | +0.03 (0.03 to 0.03) | −0.04 (−0.12 to 0.00) |
| FSRS published | +0.40 (0.37 to 0.43) | **+0.01 (0.01 to 0.01)** | +0.06 (0.01 to 0.15) |
| FSRS slow (×1000) | −0.30 (−0.44 to −0.00) | +0.06 (0.04 to 0.12) | **−0.48 (−0.67 to −0.30)** |

Bold = tested at home. Copied from Tables 2 and 3 below.

## Caveats

- **The slow FSRS world is our construction.** Its clock runs 1000× faster than published FSRS, picked so the random rule learns as slowly as in the hand-made world (`fsrs_sanity.py`: random averages 2.94 s at ×1024 vs 3.03 hand-made). The published world is FSRS as fitted to Anki users. The truth for bass notes is unknown.
- **Rules read a model, not the truth.** Spaced reads the hand-made model, the FSRS scheduler reads published FSRS, each Q reads the model of the world it trained in. Each model is fed only right/wrong and answer time. In its home world a model matches the truth exactly (`check_beliefs.py`). The models use their true parameters, though. A model fitted from a log would be noisier.
- **A Q table only works with the model it was trained with.** Table 4 feeds each transferred Q policy the world's true memory instead of its own model. In the hand-made world, both FSRS-trained Q policies then get far worse than random (+3.4 and +3.6 s/note vs spaced). Only the hand-made Q in slow FSRS gets better (−0.53). A recall bucket means different things in different models. My guess is that the table then keeps picking the same few notes. I have not checked this.
- **Q-learning is small and coarse.** It uses 25 cells and 150 training episodes. The slow-FSRS Q beating the hand-made Q in the hand-made world shows that the hand-made Q is not the best policy even at home. So the size of "the edge" depends partly on training luck. Five seeds, min–max spread only.
- **Grades come from speed.** Miss → Again, right in over 3.0 s → Hard, 1.5–3.0 s → Good, under 1.5 s → Easy. Other thresholds would change how fast FSRS stability grows. That was not tested.
- **The log fit can find one number.** `fit_fsrs_from_log()` fits the clock speed and keeps the other FSRS weights at the defaults. On simulated logs of 520 attempts (`check_fsrs_fit.py`, 3 seeds), it recovered true ×1000 as ×547 to ×895. It could not recover the published ×1 (got ×0.01 to ×1.09), because that learner makes almost no mistakes after day 1. Fitting growth (w8) and curve shape (w20) as well gives answers all over the range, so those two stay at the defaults. It runs on empty, missing and tiny logs and returns the defaults. No exported app log exists in the repo, so it has never run on real data.
- **Our FSRS differs from py-fsrs in three small places.** "Same day" means under 12 h. Elapsed time is continuous, not whole days. There is the clock-speed knob. The formulas themselves match py-fsrs 6.3.2 to 1e-15 (`check_fsrs_port.py`).

## All tables

<!-- tables:start (written by compare_fsrs.py) -->

## Table 1. Start-test time, s/note, averaged over sessions 2–11 (lower = learned sooner)

Columns = the world the rules are tested in. Mean over 5 seeds (min to max).

| Rule | hand-made | FSRS published | FSRS slow (x1000) |
|---|---|---|---|
| random | 3.03 (2.99 to 3.07) | 0.99 (0.99 to 0.99) | 3.06 (2.99 to 3.09) |
| weakest-first | 2.86 (2.78 to 2.91) | 0.98 (0.98 to 0.98) | 2.91 (2.86 to 2.96) |
| spaced | 2.62 (2.56 to 2.68) | 0.97 (0.97 to 0.97) | 2.96 (2.88 to 3.02) |
| FSRS scheduler | 2.65 (2.59 to 2.71) | 0.97 (0.97 to 0.97) | 2.89 (2.79 to 2.98) |
| Q (trained on hand-made) | **2.50 (2.47 to 2.53)** | 1.00 (1.00 to 1.01) | 2.85 (2.79 to 2.92) |
| Q (trained on FSRS published) | 3.01 (2.94 to 3.06) | **0.98 (0.98 to 0.99)** | 2.94 (2.90 to 3.00) |
| Q (trained on FSRS slow (x1000)) | 2.31 (2.19 to 2.63) | 1.03 (1.01 to 1.09) | **2.40 (2.31 to 2.50)** |

Bold = Q-learning tested in the world it was trained in.

## Table 2. Q-learning minus spaced, paired per seed (s/note; negative = Q better)

| Q policy | hand-made | FSRS published | FSRS slow (x1000) |
|---|---|---|---|
| Q (trained on hand-made) | -0.12 (-0.20 to -0.09) | 0.03 (0.03 to 0.03) | -0.11 (-0.22 to -0.03) |
| Q (trained on FSRS published) | 0.40 (0.37 to 0.43) | 0.01 (0.01 to 0.01) | -0.02 (-0.07 to 0.02) |
| Q (trained on FSRS slow (x1000)) | -0.30 (-0.44 to -0.00) | 0.06 (0.04 to 0.12) | -0.56 (-0.67 to -0.47) |

## Table 3. Q-learning minus FSRS scheduler, paired per seed (s/note; negative = Q better)

| Q policy | hand-made | FSRS published | FSRS slow (x1000) |
|---|---|---|---|
| Q (trained on hand-made) | -0.15 (-0.23 to -0.11) | 0.03 (0.03 to 0.03) | -0.04 (-0.12 to 0.00) |
| Q (trained on FSRS published) | 0.37 (0.34 to 0.39) | 0.01 (0.01 to 0.01) | 0.06 (0.01 to 0.15) |
| Q (trained on FSRS slow (x1000)) | -0.33 (-0.47 to -0.03) | 0.06 (0.04 to 0.12) | -0.48 (-0.67 to -0.30) |

## Table 4. Diagnostic: Q trained elsewhere, fed the world's TRUE memory instead of its own model

Q minus spaced, paired per seed (s/note). '—' = home world (same as Table 2).

| Q policy | hand-made | FSRS published | FSRS slow (x1000) |
|---|---|---|---|
| Q (trained on hand-made) | — | 0.01 (0.01 to 0.01) | -0.53 (-0.58 to -0.42) |
| Q (trained on FSRS published) | 3.59 (3.46 to 3.70) | — | 1.38 (1.27 to 1.45) |
| Q (trained on FSRS slow (x1000)) | 3.38 (3.25 to 3.54) | 0.01 (0.01 to 0.01) | — |

## Table 5. Simple rules vs random, paired per seed (s/note)

| Rule | hand-made | FSRS published | FSRS slow (x1000) |
|---|---|---|---|
| weakest-first | -0.17 (-0.27 to -0.12) | -0.01 (-0.01 to -0.01) | -0.15 (-0.22 to -0.10) |
| spaced | -0.41 (-0.50 to -0.33) | -0.02 (-0.02 to -0.02) | -0.10 (-0.19 to 0.03) |
| FSRS scheduler | -0.38 (-0.45 to -0.31) | -0.02 (-0.02 to -0.02) | -0.17 (-0.28 to -0.07) |

Generated by `compare_fsrs.py`.

<!-- tables:end -->
