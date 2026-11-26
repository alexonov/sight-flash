"""Check our FSRS-6 formulas against the reference package py-fsrs 6.3.2
(pip install fsrs==6.3.2). Compares every update rule on random inputs."""
from __future__ import annotations

import numpy as np
from fsrs import Rating, Scheduler
from fsrs.scheduler import DEFAULT_PARAMETERS

import fsrs_learner as F

assert tuple(DEFAULT_PARAMETERS) == F.DEFAULT_W, "default weights differ"
ref = Scheduler()
w = F.DEFAULT_W
rng = np.random.default_rng(0)
worst = 0.0
for _ in range(2000):
    d = float(rng.uniform(1, 10))
    s = float(np.exp(rng.uniform(np.log(0.01), np.log(300))))
    r = float(rng.uniform(0.05, 1.0))
    g = int(rng.integers(1, 5))
    pairs = [
        (F.initial_difficulty(w, g), ref._initial_difficulty(rating=Rating(g), clamp=False)),
        (F.next_difficulty(w, d, g), ref._next_difficulty(difficulty=d, rating=Rating(g))),
        (F.short_term_stability(w, s, g), ref._short_term_stability(stability=s, rating=Rating(g))),
        (F.next_stability(w, d, s, r, g), ref._next_stability(difficulty=d, stability=s, retrievability=r, rating=Rating(g))),
    ]
    for ours, theirs in pairs:
        worst = max(worst, abs(ours - theirs) / max(abs(theirs), 1e-9))
# retrievability on whole days (py-fsrs floors elapsed time to days)
for t in [0, 1, 2, 5, 30]:
    for s in [0.2, 1.0, 10.0]:
        theirs = (1 + ref._FACTOR * t / s) ** ref._DECAY
        ours = float(F.retrievability(w, np.array(t, dtype=float), np.array(s)))
        worst = max(worst, abs(ours - theirs))
print(f"largest relative difference vs py-fsrs 6.3.2: {worst:.2e}")
assert worst < 1e-9
print("FSRS port matches the reference")
