"""Sanity check of the simulator: test score per session under each baseline (one seed).
Used to pick learner defaults so learning is visible but not instant over 10 sessions."""
import numpy as np

from baselines import make_random, make_spaced, make_weakest
from env import EnvConfig, run_policy

cfg = EnvConfig()
for name, pol in [
    ("random", make_random(np.random.default_rng(1))),
    ("weakest", make_weakest(np.random.default_rng(1))),
    ("spaced", make_spaced()),
]:
    env = run_policy(pol, cfg, seed=42)
    print(f"{name:8s}", " ".join(f"{t:4.1f}s/{a:.0%}" for t, a in env.test_scores))
