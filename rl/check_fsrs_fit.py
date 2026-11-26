"""Check fit_fsrs_from_log: runs on missing / empty / tiny logs, and recovers known
parameters from logs simulated by the FSRS learner (random rule, 10 sessions)."""
from __future__ import annotations

import json
import tempfile
from dataclasses import replace
from pathlib import Path

import numpy as np

from baselines import make_random
from env import EnvConfig, run_policy
from fsrs_fit import fit_fsrs_from_log
from fsrs_learner import FSRSParams

tmp = Path(tempfile.mkdtemp())

# 1. missing, empty and tiny logs -> defaults back, no crash
assert fit_fsrs_from_log(tmp / "nope.json") == FSRSParams()
(tmp / "empty.json").write_text("[]")
assert fit_fsrs_from_log(tmp / "empty.json") == FSRSParams()
(tmp / "tiny.json").write_text(json.dumps([{"ts": 1, "target": 28, "correct": True, "rt_ms": 900}]))
assert fit_fsrs_from_log(tmp / "tiny.json") == FSRSParams()
print("empty / missing / tiny logs: defaults returned")


def truth(scale: float, w8: float, w20: float) -> FSRSParams:
    w = list(FSRSParams().w)
    w[8], w[20] = w8, w20
    return replace(FSRSParams(), w=tuple(w), days_per_day=scale)


# 2. recovery: simulate known parameters, export app-style rows, fit
#    (a) clock speed only — the default fit; (b) clock + w8 + w20.
CASES = [(1000.0, 1.8722, 0.1542), (300.0, 1.2, 0.3), (3000.0, 2.5, 0.5), (1.0, 1.8722, 0.1542)]
for fit_names in [("days_per_day",), ("days_per_day", "w8", "w20")]:
    print(f"\nFitting {', '.join(fit_names)} (other weights at FSRS defaults in the fit)")
    print("\n| true days_per_day, w8, w20 | log seed | rows | fitted days_per_day, w8, w20 |")
    print("|---|---|---|---|")
    for scale, w8, w20 in CASES:
        if fit_names == ("days_per_day",) and (w8, w20) != (FSRSParams().w[8], FSRSParams().w[20]):
            continue  # one-parameter fit can only be right when the other weights are the defaults
        for seed in [42, 7, 123]:
            env = run_policy(make_random(np.random.default_rng(seed)), EnvConfig(params=truth(scale, w8, w20)), seed=seed)
            rows = [
                {"ts": int(r["ts"] * 3.6e6), "target": r["target"], "correct": r["correct"], "rt_ms": r["rt_ms"]}
                for r in env.history
            ]
            (tmp / "sim.json").write_text(json.dumps(rows))
            fit = fit_fsrs_from_log(tmp / "sim.json", fit=fit_names)
            print(
                f"| {scale:g}, {w8:.2f}, {w20:.3f} | {seed} | {len(rows)} | "
                f"{fit.days_per_day:.3g}, {fit.w[8]:.2f}, {fit.w[20]:.3f} |"
            )
print("\nfit checks ran")
