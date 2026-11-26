"""How fast does the FSRS learner learn under the simple rules, at a few clock speeds?
Printed per session: start-test expected s/note and accuracy (one seed). Used to
pick `days_per_day` for the slower FSRS world (see compare_fsrs.py)."""
import numpy as np

from baselines import make_random, make_spaced
from env import EnvConfig, run_policy
from fsrs_learner import FSRSParams

for scale in [1.0, 16.0, 256.0, 1024.0, 4096.0]:
    for name, pol in [("random", make_random(np.random.default_rng(1))), ("spaced", make_spaced())]:
        env = run_policy(pol, EnvConfig(params=FSRSParams(days_per_day=scale)), seed=42)
        avg = np.mean([t for t, _ in env.test_scores[1:]])
        print(f"x{scale:<4g} {name:7s} avg {avg:4.2f}  ", " ".join(f"{t:3.1f}/{a:.0%}" for t, a in env.test_scores))

# Forgetting-curve shape for FSRS.md: FSRS-6 power curve vs an exponential curve
# that also gives 90 % recall at t = S.
from fsrs_learner import DEFAULT_W, retrievability  # noqa: E402

print("\n| time since review (in units of S) | FSRS-6 recall | exponential recall |")
print("|---|---|---|")
for k in [0.1, 1, 2, 10, 100]:
    fsrs_r = float(retrievability(DEFAULT_W, np.array(float(k)), np.array(1.0)))
    print(f"| {k:g} | {fsrs_r:.0%} | {0.9 ** k:.0%} |")

# Two numbers quoted in FSRS.md
r_next_day = float(retrievability(DEFAULT_W, np.array(1.0), np.array(DEFAULT_W[0])))
print(f"\nmissed on first sight (S = w0 = {DEFAULT_W[0]} d): recall one day later {r_next_day:.0%}")
print(f"same-sitting Again multiplies S by e^(w17*(-2+w18)) = {np.exp(DEFAULT_W[17] * (-2 + DEFAULT_W[18])):.2f} (times S^-w19)")
