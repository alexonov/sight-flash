# FSRS in five minutes

FSRS (Free Spaced Repetition Scheduler) is the memory model Anki uses to decide when to show a card again. It is fitted to millions of Anki reviews. Here we use FSRS-6 with its published default weights, ported from [py-fsrs v6.3.2](https://github.com/open-spaced-repetition/py-fsrs/blob/main/fsrs/scheduler.py) (`fsrs_learner.py`; `check_fsrs_port.py` checks the port against the package).

## Three numbers per note

| Name | What it means | Range | Changes when |
|---|---|---|---|
| Difficulty **D** | How hard this note is for you. High D = stability grows slowly. | 1 to 10 | Every review: Again/Hard push it up, Easy pulls it down, with a small pull back toward a default |
| Stability **S** | Time (days) until recall drops to 90 %. The note's "memory strength". | > 0 | Every review (see below) |
| Retrievability **R** | Chance you recall the note right now. | 0 to 1 | Continuously: falls as time passes since the last review |

D and S are stored. R is computed from S and the time since the last review.

## The forgetting curve

R(t) = (1 + F · t / S) ^ (−w20), with F = 0.9 ^ (−1 / w20) − 1, so R = 90 % exactly when t = S.

Published decay w20 = 0.1542 gives F ≈ 0.98. This is a power curve: it falls quickly at first and then has a long, flat tail. The hand-made learner (`learner.py`) uses an exponential curve instead, which keeps falling. Same 90 % at t = S, very different later (`fsrs_sanity.py`):

| Time since review (in units of S) | FSRS-6 recall | Exponential recall |
|---|---|---|
| 0.1 | 99 % | 99 % |
| 1 | 90 % | 90 % |
| 2 | 85 % | 81 % |
| 10 | 69 % | 35 % |
| 100 | 49 % | 0 % |

## How one review updates the note

Each review gets a grade G: 1 Again, 2 Hard, 3 Good, 4 Easy. Sight-flash has no grade buttons, so we derive it from the attempt:

| Attempt | Grade |
|---|---|
| Wrong note or timeout | Again |
| Right, slower than 3.0 s | Hard |
| Right, 1.5 to 3.0 s | Good |
| Right, faster than 1.5 s | Easy |

Update rules (w0…w20 are the 21 weights):

| Situation | New stability S′ | Plain words |
|---|---|---|
| First time ever seen | S′ = w[G−1]: 0.21 / 1.29 / 2.31 / 8.30 days | Starting strength depends only on the first grade |
| Recalled (Hard/Good/Easy), a later day | S′ = S · (1 + e^w8 · (11 − D) · S^(−w9) · (e^(w10·(1−R)) − 1) · hardPenalty · easyBonus) | Grows more when the note was nearly forgotten (low R: the spacing effect), when it is easy (low D), and when S is still small |
| Forgotten (Again), a later day | S′ = min(w11 · D^(−w12) · ((S+1)^w13 − 1) · e^(w14·(1−R)), S / e^(w17·w18)) | Drops sharply, but keeps something of the old strength |
| Same sitting (seen < 12 h ago) | S′ = S · e^(w17·(G − 3 + w18)) · S^(−w19), never lower than S unless Again | Re-showing a note minutes later barely helps unless it was Easy; Again cuts S to ≈ ⅓ |
| Difficulty, every review after the first | D′ = w7 · D₀(Easy) + (1 − w7) · (D − w6 · (G − 3) · (10 − D) / 9) | Again/Hard raise D, Easy lowers it; changes shrink near 10 |

The FSRS *scheduler* then shows a card when R falls to the target retention (0.9). Our FSRS teacher (`baselines.make_fsrs_scheduler`) has to show something in every practice slot, so it shows the note with the lowest R now, which is the same as "most overdue for 0.9".

## What is ours, not FSRS

| Choice | Why |
|---|---|
| Grade from correctness + answer time (table above) | The app has no grade buttons |
| "Same sitting" = under 12 h | py-fsrs uses calendar days; our sessions are exactly 24 h apart, so "under 1 day" would wrongly treat every next-day review as same-day |
| Continuous time in R | py-fsrs rounds down to whole days; within a session minutes matter |
| `days_per_day` clock speed | 1 = FSRS as published. Used to build a slower learner (see below) |
| Guess rate, answer time, timeout | Copied from the hand-made learner, so the two simulators differ only in memory |

## The assumption that breaks the comparison if wrong

**How fast a note fades between sessions.** FSRS's published weights come from Anki users reviewing flashcards a day or more apart. Taken as they are, a note seen once and missed still has 77 % recall the next day, so the simulated learner knows all 12 notes after one session and there is nothing left for a schedule to win (`fsrs_sanity.py`). To get a world where scheduling matters, we run FSRS's clock 1000× faster (`days_per_day = 1000`), picked so the random rule learns about as slowly as in the hand-made world. That number is a choice, not a measurement. Only the person's own log can say how fast notes really fade. `fit_fsrs_from_log()` fits exactly this clock speed (and keeps the other weights at the published values).
