"""Simulated learner: how well one person reads each note, and how that changes.

Model (a simple half-life memory model, in the spirit of Duolingo's half-life
regression and FSRS — not either one exactly):

- Each note has a *stability* S (hours): how long until recall drops to 50 %.
- Recall chance after dt hours since the note was last seen: R = 2 ** (-dt / S).
- P(correct) = guess + (1 - guess) * R.
- Time to answer when correct: t_min + t_extra * (1 - R) seconds (well known = fast).
  A miss costs the app's timeout (8 s) in the target measure.
- After an attempt:
    correct -> S *= 1 + base_gain + growth * (1 - R)   (harder-but-right recalls grow
                                             memory more: the spacing effect)
    miss    -> S = max(s0, S * lapse)       (memory knocked back, but the note was
                                             just shown with its name, so it is not zero)
  Either way the note's clock resets (it was just seen).

All numbers are plausible defaults, not measured. `fit_from_log` adjusts the two
that a sight-flash log can pin down.
"""
from __future__ import annotations

import json
from dataclasses import dataclass, replace
from pathlib import Path

import numpy as np

TIMEOUT_S = 8.0


@dataclass(frozen=True)
class LearnerParams:
    s0: float = 2.0           # starting stability, hours: a fresh note is mostly gone by tomorrow
    base_gain: float = 0.4    # stability gain from any correct recall
    growth: float = 4.0       # extra gain when the recall was hard (low R): spacing effect
    lapse: float = 0.5        # stability multiplier after a miss
    guess: float = 0.03       # chance of hitting the right note without knowing it
    t_min: float = 0.9        # seconds: fastest answer for a note you know cold
    t_extra: float = 3.5      # seconds added when recall is shaky
    overhead_s: float = 0.7   # app pause between notes (flash + next note)


class Learner:
    """Per-note memory state for a pool of notes. Time is in hours."""

    def __init__(self, pool: list[int], params: LearnerParams, rng: np.random.Generator) -> None:
        self.pool = list(pool)
        self.p = params
        self.rng = rng
        n = len(pool)
        self.stability = np.full(n, params.s0)
        self.last_seen = np.full(n, -1e6)  # never seen -> recall ~ 0
        self.now = 0.0

    # --- model quantities -------------------------------------------------
    def recall(self, at: float | None = None) -> np.ndarray:
        t = self.now if at is None else at
        dt = np.maximum(t - self.last_seen, 0.0)
        return np.exp2(-dt / self.stability)

    def p_correct(self, at: float | None = None) -> np.ndarray:
        r = self.recall(at)
        return self.p.guess + (1 - self.p.guess) * r

    def expected_time(self, at: float | None = None) -> np.ndarray:
        """Expected seconds per note in a test at time `at` (miss = timeout)."""
        r = self.recall(at)
        pc = self.p.guess + (1 - self.p.guess) * r
        rt = self.p.t_min + self.p.t_extra * (1 - r)
        return pc * rt + (1 - pc) * TIMEOUT_S

    def test_score(self, at: float | None = None) -> tuple[float, float]:
        """The agreed target: (mean expected seconds per note, mean accuracy) on a
        test of every note once. Mean, not median: smooth and deterministic."""
        return float(self.expected_time(at).mean()), float(self.p_correct(at).mean())

    # --- one attempt --------------------------------------------------------
    def attempt(self, i: int) -> tuple[bool, float]:
        """Show note index i. Returns (correct, seconds taken). Advances the clock."""
        r = float(self.recall()[i])
        pc = self.p.guess + (1 - self.p.guess) * r
        correct = bool(self.rng.random() < pc)
        if correct:
            secs = self.p.t_min + self.p.t_extra * (1 - r)
            secs *= float(self.rng.lognormal(0.0, 0.2))
        else:
            secs = TIMEOUT_S if self.rng.random() < 0.5 else float(self.rng.uniform(1.5, TIMEOUT_S))
        secs = min(secs, TIMEOUT_S)
        self.observe(i, correct, secs)
        return correct, secs

    def observe(self, i: int, correct: bool, secs: float) -> None:
        """Apply a given outcome to note i at the current clock, then advance the clock.
        Used by `attempt` and to track a belief model from observed outcomes."""
        r = float(self.recall()[i])
        if correct:
            self.stability[i] *= 1 + self.p.base_gain + self.p.growth * (1 - r)
        else:
            self.stability[i] = max(self.p.s0, self.stability[i] * self.p.lapse)
        self.last_seen[i] = self.now
        self.now += (secs + self.p.overhead_s) / 3600.0

    def advance(self, hours: float) -> None:
        self.now += hours


# --- fitting to a real log ---------------------------------------------------
def fit_from_log(path: str | Path, base: LearnerParams = LearnerParams()) -> LearnerParams:
    """Fit what a sight-flash export can identify; keep defaults for the rest.

    CAN identify (with enough rows):
      - t_min: the person's fastest answers -> 10th percentile of correct times.
      - s0 (as an overall forgetting speed): replay the log through the model and
        pick the s0 that best predicts right/wrong (grid search, log-likelihood).
    CANNOT identify from a short log:
      - growth vs lapse separately (both only show up as later accuracy, and they
        trade off against s0), guess (too few pure guesses), anything about notes
        or gaps the log never contains.
    With fewer than 30 attempts it returns `base` unchanged.
    """
    p = Path(path)
    rows = json.loads(p.read_text()) if p.exists() else []
    rows = [r for r in rows if r.get("target") is not None and r.get("ts") is not None]
    if len(rows) < 30:
        return base
    rows.sort(key=lambda r: r["ts"])

    correct_rt = np.array([r["rt_ms"] / 1000 for r in rows if r.get("correct")])
    fitted = base
    if len(correct_rt) >= 10:
        # 10th percentile of correct times, undoing the model's answer-time noise
        # (lognormal sd 0.2 -> 10th percentile sits at exp(-1.2816 * 0.2) of the typical time)
        fitted = replace(fitted, t_min=float(np.percentile(correct_rt, 10) / np.exp(-1.2816 * 0.2)))

    pool = sorted({r["target"] for r in rows})
    idx = {m: k for k, m in enumerate(pool)}
    t0 = rows[0]["ts"]

    def loglik(s0: float) -> float:
        params = replace(fitted, s0=s0)
        lr = Learner(pool, params, np.random.default_rng(0))
        ll = 0.0
        for r in rows:
            lr.now = (r["ts"] - t0) / 3.6e6
            i = idx[r["target"]]
            pc = float(np.clip(lr.p_correct()[i], 1e-4, 1 - 1e-4))
            ll += np.log(pc if r["correct"] else 1 - pc)
            # apply the observed outcome (not a sampled one)
            rec = float(lr.recall()[i])
            if r["correct"]:
                lr.stability[i] *= 1 + params.base_gain + params.growth * (1 - rec)
            else:
                lr.stability[i] = max(params.s0, lr.stability[i] * params.lapse)
            lr.last_seen[i] = lr.now
        return ll

    grid = np.geomspace(0.05, 48.0, 31)
    best = max(grid, key=loglik)
    return replace(fitted, s0=float(best))
