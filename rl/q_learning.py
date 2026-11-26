"""Tabular Q-learning for the next-note choice.

Observation choice (to stay tabular). A full state (12 notes x memory level) is
far too big for a table. Instead the agent scores each *candidate note* by two
coarse features and picks the best-scoring note:

    cell(note) = (bucket of recall now, bucket of recall predicted at next test)
                  5 buckets each -> 25 cells

Q[cell] = "value of showing a note that is in this cell". This is Q-learning with
one table shared by all notes (a coarse form of function approximation); the
update is the standard one:

    Q[cell(a)] += alpha * (r + gamma * max over allowed a' of Q[cell'(a')] - Q[cell(a)])

By default it reads the simulator's true recall, like the spaced-repetition
baseline; `view` makes it read a belief model instead (see env.py).
"""
from __future__ import annotations

import numpy as np

from env import EnvConfig, PracticeEnv

N_BUCKETS = 5


def cells(env: PracticeEnv, view: str = "truth") -> np.ndarray:
    now, at_test = env.features(view)
    b_now = np.minimum((now * N_BUCKETS).astype(int), N_BUCKETS - 1)
    b_test = np.minimum((at_test * N_BUCKETS).astype(int), N_BUCKETS - 1)
    return b_now * N_BUCKETS + b_test


def greedy(q: np.ndarray, env: PracticeEnv, rng: np.random.Generator, view: str = "truth") -> int:
    c = env.allowed()
    cl = cells(env, view)
    vals = np.array([q[cl[i]] for i in c])
    best = np.flatnonzero(vals == vals.max())
    return c[int(rng.choice(best))]


def train(
    cfg: EnvConfig,
    seed: int,
    episodes: int = 150,
    alpha: float = 0.05,
    gamma: float = 0.9,
    eps_start: float = 0.5,
    eps_end: float = 0.05,
    view: str = "truth",
) -> tuple[np.ndarray, list[float]]:
    """Returns the Q table and, per training episode, the test time averaged over sessions 2..K+1."""
    rng = np.random.default_rng(seed)
    q = np.zeros(N_BUCKETS * N_BUCKETS)
    curve = []
    for ep in range(episodes):
        eps = eps_start + (eps_end - eps_start) * ep / max(episodes - 1, 1)
        env = PracticeEnv(cfg, seed=seed * 10_000 + ep)
        while not env.done:
            c = env.allowed()
            a = int(rng.choice(c)) if rng.random() < eps else greedy(q, env, rng, view)
            s_cell = cells(env, view)[a]
            r = env.step(a)
            if env.done:
                target = r
            else:
                cl = cells(env, view)
                target = r + gamma * max(q[cl[i]] for i in env.allowed())
            q[s_cell] += alpha * (target - q[s_cell])
        curve.append(float(np.mean([t for t, _ in env.test_scores[1:]])))
    return q, curve


def make_policy(q: np.ndarray, rng: np.random.Generator, view: str = "truth"):
    return lambda env: (greedy(q, env, rng, view), 1.0)
