"""FSRS learner: the same interface as `learner.Learner`, but memory follows FSRS-6.

Source of every formula and default weight below:
  https://github.com/open-spaced-repetition/py-fsrs/blob/main/fsrs/scheduler.py
  py-fsrs v6.3.2 (FSRS-6, 21 weights), read 2026-11-06.
See FSRS.md for a plain-words explainer.

What is FSRS here and what is ours:
- FSRS (unchanged): difficulty D, stability S (days until recall falls to 90 %),
  retrievability R = (1 + F * t / S) ** -decay; the update rules after a review;
  the default weights; same-day reviews use FSRS's short-term formula.
- Ours (stated choices, not FSRS):
  * Grade from a sight-flash attempt: miss or timeout -> Again; correct and slower
    than SLOW_S -> Hard; between -> Good; faster than FAST_S -> Easy.
  * "Same day" = less than SAME_SITTING_H hours since the note was last shown
    (py-fsrs uses whole calendar days; our sessions are 24 h apart, so a strict
    "< 1 day" test would wrongly call every next-day review "same day").
  * Elapsed time in R is continuous (py-fsrs floors to whole days).
  * `days_per_day` stretches FSRS's clock: 1.0 = FSRS as published; 4.0 = memory
    fades as if four days had passed for every real day (a slower learner).
  * Answer behaviour (guess rate, answer time, timeout) is the hand-made learner's,
    so the two simulators differ only in memory.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

from learner import Learner, LearnerParams

DEFAULT_W: tuple[float, ...] = (
    0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666,
    0.796, 1.4835, 0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658,
    0.1542,
)
AGAIN, HARD, GOOD, EASY = 1, 2, 3, 4
FAST_S = 1.5          # correct and faster than this -> Easy
SLOW_S = 3.0          # correct and slower than this -> Hard
SAME_SITTING_H = 12.0
S_MIN = 0.001
D_MIN, D_MAX = 1.0, 10.0


def grade(correct: bool, secs: float) -> int:
    if not correct:
        return AGAIN
    if secs < FAST_S:
        return EASY
    if secs > SLOW_S:
        return HARD
    return GOOD


@dataclass(frozen=True)
class FSRSParams:
    w: tuple[float, ...] = DEFAULT_W
    days_per_day: float = 1.0
    response: LearnerParams = field(default_factory=LearnerParams)  # memory fields unused


# --- FSRS-6 formulas (py-fsrs scheduler.py, names kept) -------------------------
def _factor(w: tuple[float, ...]) -> float:
    return 0.9 ** (1 / -w[20]) - 1


def retrievability(w: tuple[float, ...], elapsed_days: np.ndarray, s: np.ndarray) -> np.ndarray:
    return (1 + _factor(w) * elapsed_days / s) ** -w[20]


def initial_difficulty(w: tuple[float, ...], g: int) -> float:
    return w[4] - math.exp(w[5] * (g - 1)) + 1


def next_difficulty(w: tuple[float, ...], d: float, g: int) -> float:
    delta = -w[6] * (g - 3)
    d2 = d + (10.0 - d) * delta / 9.0                        # linear damping
    d3 = w[7] * initial_difficulty(w, EASY) + (1 - w[7]) * d2  # mean reversion
    return min(max(d3, D_MIN), D_MAX)


def short_term_stability(w: tuple[float, ...], s: float, g: int) -> float:
    inc = math.exp(w[17] * (g - 3 + w[18])) * s ** -w[19]
    if g != AGAIN:
        inc = max(inc, 1.0)
    return max(s * inc, S_MIN)


def next_stability(w: tuple[float, ...], d: float, s: float, r: float, g: int) -> float:
    if g == AGAIN:
        long_term = w[11] * d ** -w[12] * ((s + 1) ** w[13] - 1) * math.exp((1 - r) * w[14])
        short_term = s / math.exp(w[17] * w[18])
        return max(min(long_term, short_term), S_MIN)
    hard = w[15] if g == HARD else 1.0
    easy = w[16] if g == EASY else 1.0
    return max(
        s * (1 + math.exp(w[8]) * (11 - d) * s ** -w[9] * (math.exp((1 - r) * w[10]) - 1) * hard * easy),
        S_MIN,
    )


class FSRSLearner(Learner):
    """Per-note FSRS memory. Clock in hours (like `Learner`); FSRS works in days."""

    def __init__(self, pool: list[int], params: FSRSParams, rng: np.random.Generator) -> None:
        super().__init__(pool, params.response, rng)
        self.fp = params
        n = len(pool)
        self.stability = np.full(n, np.nan)   # days; NaN = never seen
        self.difficulty = np.full(n, np.nan)

    def recall(self, at: float | None = None) -> np.ndarray:
        t = self.now if at is None else at
        dt_days = np.maximum(t - self.last_seen, 0.0) / 24.0 * self.fp.days_per_day
        seen = ~np.isnan(self.stability)
        s = np.where(seen, self.stability, 1.0)
        return np.where(seen, retrievability(self.fp.w, dt_days, s), 0.0)

    def observe(self, i: int, correct: bool, secs: float) -> None:
        w = self.fp.w
        g = grade(correct, secs)
        if np.isnan(self.stability[i]):
            self.stability[i] = max(w[g - 1], S_MIN)
            self.difficulty[i] = min(max(initial_difficulty(w, g), D_MIN), D_MAX)
        else:
            s, d = float(self.stability[i]), float(self.difficulty[i])
            if self.now - self.last_seen[i] < SAME_SITTING_H:
                self.stability[i] = short_term_stability(w, s, g)
            else:
                r = float(self.recall()[i])
                self.stability[i] = next_stability(w, d, s, r, g)
            self.difficulty[i] = next_difficulty(w, d, g)
        self.last_seen[i] = self.now
        self.now += (secs + self.p.overhead_s) / 3600.0


def make_learner(
    spec: LearnerParams | FSRSParams, pool: list[int], rng: np.random.Generator
) -> Learner:
    if isinstance(spec, FSRSParams):
        return FSRSLearner(pool, spec, rng)
    return Learner(pool, spec, rng)
