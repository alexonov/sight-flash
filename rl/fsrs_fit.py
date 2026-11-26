"""Fit FSRS to a sight-flash log export (the JSON written by src/log.js).

What can be fitted. Everything else stays at the published FSRS-6 defaults — a
log of a few hundred attempts on 12 notes cannot pin down 21 weights.
  - days_per_day (default, always fitted): how fast the clock runs for memory
    (our extension, see fsrs_learner.py). The biggest single knob.
  - optional w8 (stability growth after a successful review) and w20 (decay,
    the shape of the forgetting curve). check_fsrs_fit.py shows these are NOT
    recovered from ≈500-attempt logs, so they are off by default.
Objective: log-likelihood of right/wrong, replaying the log in time order
through the FSRS learner with the *observed* grades. P(correct) = guess +
(1 - guess) * R, guess fixed at the default. Optimizer: Nelder-Mead (no
gradients); each parameter is mapped smoothly into its py-fsrs bounds.
With fewer than 30 usable rows it returns `base` unchanged.
"""
from __future__ import annotations

import json
from dataclasses import replace
from pathlib import Path

import numpy as np
from scipy.optimize import minimize

from fsrs_learner import FSRSLearner, FSRSParams

MIN_ROWS = 30
BOUNDS = {"days_per_day": (0.01, 1e5), "w8": (0.0, 4.5), "w20": (0.1, 0.8)}  # w: py-fsrs bounds
LOG_SCALED = {"days_per_day"}


def load_rows(path: str | Path) -> list[dict]:
    p = Path(path)
    rows = json.loads(p.read_text()) if p.exists() else []
    rows = [r for r in rows if r.get("target") is not None and r.get("ts") is not None]
    return sorted(rows, key=lambda r: r["ts"])


def _to_value(name: str, x: float) -> float:
    lo, hi = BOUNDS[name]
    if name in LOG_SCALED:
        lo, hi = np.log(lo), np.log(hi)
    v = lo + (hi - lo) / (1 + np.exp(-np.clip(x, -50.0, 50.0)))
    return float(np.exp(v) if name in LOG_SCALED else v)


def _to_x(name: str, v: float) -> float:
    lo, hi = BOUNDS[name]
    if name in LOG_SCALED:
        lo, hi, v = np.log(lo), np.log(hi), np.log(v)
    u = np.clip((v - lo) / (hi - lo), 1e-6, 1 - 1e-6)
    return float(np.log(u / (1 - u)))


def _get(base: FSRSParams, name: str) -> float:
    return base.days_per_day if name == "days_per_day" else base.w[int(name[1:])]


def _params(xs: np.ndarray, names: tuple[str, ...], base: FSRSParams) -> FSRSParams:
    w = list(base.w)
    scale = base.days_per_day
    for name, x in zip(names, xs):
        v = _to_value(name, x)
        if name == "days_per_day":
            scale = v
        else:
            w[int(name[1:])] = v
    return replace(base, w=tuple(w), days_per_day=scale)


def log_likelihood(rows: list[dict], params: FSRSParams) -> float:
    pool = sorted({r["target"] for r in rows})
    idx = {m: k for k, m in enumerate(pool)}
    t0 = rows[0]["ts"]
    lr = FSRSLearner(pool, params, np.random.default_rng(0))
    g = params.response.guess
    ll = 0.0
    for r in rows:
        i = idx[r["target"]]
        lr.now = (r["ts"] - t0) / 3.6e6
        correct = bool(r.get("correct")) and not r.get("timed_out", False)
        pc = float(np.clip(g + (1 - g) * lr.recall()[i], 1e-4, 1 - 1e-4))
        ll += np.log(pc if correct else 1 - pc)
        lr.observe(i, correct, float(r.get("rt_ms") or 0.0) / 1000)
    return ll


def fit_fsrs_from_log(
    path: str | Path,
    base: FSRSParams = FSRSParams(),
    fit: tuple[str, ...] = ("days_per_day",),
) -> FSRSParams:
    rows = load_rows(path)
    if len(rows) < MIN_ROWS:
        return base
    best = None
    # Starts spread over the clock speed: the likelihood is flat far from the truth.
    for start_scale in [1.0, 30.0, 1000.0, 30000.0]:
        x0 = np.array([_to_x(n, start_scale if n == "days_per_day" else _get(base, n)) for n in fit])
        res = minimize(
            lambda x: -log_likelihood(rows, _params(x, fit, base)),
            x0,
            method="Nelder-Mead",
            options={"xatol": 1e-3, "fatol": 1e-3, "maxiter": 300},
        )
        if best is None or res.fun < best.fun:
            best = res
    return _params(best.x, fit, base)
