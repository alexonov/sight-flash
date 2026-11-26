"""Baseline next-note rules. Each returns (action index, chance it had of being picked).

- random:   uniform over notes except the one just shown (as in src/schedulers.js).
- weakest:  faithful port of `weakestProbs` in src/schedulers.js (temperature 0.3).
            Uses only what the app sees: past right/wrong and answer times.
- spaced:   show the note with the lowest recall chance *now*. Reads the
            simulator's true memory state, so it is an optimistic baseline: in the
            app it would use the fitted model's estimate instead. `view` picks
            which memory it reads (see env.py).
- fsrs:     FSRS scheduler: show the note with the lowest FSRS-predicted recall
            now. In FSRS, recall depends only on (time since seen) / stability,
            so this is also "most overdue for target retention 0.9". When nothing
            is due it still shows the least-secure note (a session always has
            40 practice slots to fill).
"""
from __future__ import annotations

import numpy as np

from env import PracticeEnv


def random_probs(env: PracticeEnv) -> dict[int, float]:
    c = env.allowed()
    return {i: 1 / len(c) for i in c}


def weakness(env: PracticeEnv, cands: list[int]) -> dict[int, float]:
    prior_n, prior_miss, prior_ms = 2, 0.5, 3000
    out = {}
    for i in cands:
        rows = [r for r in env.history if r["idx"] == i]
        misses = sum(1 for r in rows if not r["correct"])
        ok_times = [r["rt_ms"] for r in rows if r["correct"]]
        miss_rate = (misses + prior_miss * prior_n) / (len(rows) + prior_n)
        mean_ms = (sum(ok_times) + prior_ms * prior_n) / (len(ok_times) + prior_n)
        out[i] = miss_rate + mean_ms / 6000
    return out


def weakest_probs(env: PracticeEnv, temperature: float = 0.3) -> dict[int, float]:
    c = env.allowed()
    w = weakness(env, c)
    mx = max(w.values())
    raw = {i: np.exp((w[i] - mx) / temperature) for i in c}
    tot = sum(raw.values())
    return {i: raw[i] / tot for i in c}


def draw(probs: dict[int, float], rng: np.random.Generator) -> tuple[int, float]:
    keys = list(probs)
    p = np.array([probs[k] for k in keys])
    k = keys[int(rng.choice(len(keys), p=p / p.sum()))]
    return k, probs[k]


def make_random(rng: np.random.Generator):
    return lambda env: draw(random_probs(env), rng)


def make_weakest(rng: np.random.Generator):
    return lambda env: draw(weakest_probs(env), rng)


def make_spaced(view: str = "truth"):
    def policy(env: PracticeEnv) -> tuple[int, float]:
        recall_now, _ = env.features(view)
        c = env.allowed()
        return min(c, key=lambda i: recall_now[i]), 1.0

    return policy


def make_fsrs_scheduler(view: str = "fsrs"):
    """Same choice as `make_spaced`, reading an FSRS memory (a belief named `view`)."""
    return make_spaced(view)
