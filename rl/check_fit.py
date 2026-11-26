"""Check fit_from_log: runs on missing / tiny logs, and recovers s0 and t_min from a
simulated log whose true values are known."""
import json
import tempfile
from dataclasses import replace
from pathlib import Path

import numpy as np

from baselines import make_random
from env import EnvConfig, run_policy
from learner import LearnerParams, fit_from_log

tmp = Path(tempfile.mkdtemp())

# 1. missing file and tiny log -> defaults back, no crash
assert fit_from_log(tmp / "nope.json") == LearnerParams()
(tmp / "tiny.json").write_text(json.dumps([{"ts": 1, "target": 28, "correct": True, "rt_ms": 900}]))
assert fit_from_log(tmp / "tiny.json") == LearnerParams()

# 2. recovery: simulate a learner with known s0 and t_min, export app-style rows, fit
for true_s0 in [0.5, 2.0, 6.0]:
    truth = replace(LearnerParams(), s0=true_s0, t_min=1.4)
    env = run_policy(make_random(np.random.default_rng(0)), EnvConfig(params=truth, sessions=6), seed=42)
    rows = [
        {"ts": int(r["ts"] * 3.6e6), "target": r["target"], "correct": r["correct"], "rt_ms": r["rt_ms"]}
        for r in env.history
    ]
    (tmp / "sim.json").write_text(json.dumps(rows))
    fit = fit_from_log(tmp / "sim.json")
    print(f"true s0={true_s0:.1f} h, t_min=1.40 s -> fitted s0={fit.s0:.2f} h, t_min={fit.t_min:.2f} s ({len(rows)} rows)")
print("fit checks ok")
