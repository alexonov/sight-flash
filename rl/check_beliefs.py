"""Check: a belief model fed only the observed outcomes equals the world's true memory
when it is the same kind of model with the same parameters (so 'reads its own model'
in its home world is the same as 'reads the truth'). Also shows how far the other
beliefs are from the truth in each world."""
import numpy as np

from baselines import make_random
from compare_fsrs import VIEWS, WORLDS
from env import EnvConfig, PracticeEnv

for world, (spec, home) in WORLDS.items():
    env = PracticeEnv(EnvConfig(params=spec, views=VIEWS), seed=42)
    pol = make_random(np.random.default_rng(0))
    gaps = {v: [] for v in VIEWS}
    while not env.done:
        truth = env.features("truth")[1]
        for v in VIEWS:
            gaps[v].append(np.abs(env.features(v)[1] - truth).mean())
        env.step(pol(env)[0])
    assert max(gaps[home]) < 1e-12, (world, max(gaps[home]))
    summary = ", ".join(f"{v} {np.mean(g):.2f}" for v, g in gaps.items())
    print(f"{world}: mean |belief - true| recall at next test: {summary}")
print("home-world beliefs equal the truth")
