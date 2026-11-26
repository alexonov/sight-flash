"""The practice schedule as an MDP, on top of the simulated learner.

- State: every note's memory (stability + time since last seen) and the clock.
- Action: which note to show next (index into the pool; the app never repeats
  the note just shown, so that index is not allowed).
- Step: one attempt.
- Reward: how much this attempt lowered the *expected start-of-next-session test
  time* (mean seconds per note, every note once). Summed over a session, the
  rewards add up to how much that session improved the next test.
- Episode: K sessions. Each session = start-of-session test (every note once,
  random order; it is practice too) + N practice attempts chosen by the policy,
  then a gap of `gap_hours` before the next session.

The world can be the hand-made learner (`LearnerParams`) or FSRS (`FSRSParams`).
`views` adds belief models: a learner of the given kind that sees only the observed
outcomes (right/wrong, time) — what a rule running in the app could know. A rule
reads `features(view)`; "truth" reads the world's own memory.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

from fsrs_learner import FSRSParams, make_learner
from learner import LearnerParams

# Bass clef naturals E1..B2: 12 notes, MIDI numbers as in the app.
POOL_12 = [28, 29, 31, 33, 35, 36, 38, 40, 41, 43, 45, 47]


@dataclass
class EnvConfig:
    pool: list[int] = field(default_factory=lambda: list(POOL_12))
    sessions: int = 10
    attempts_per_session: int = 40
    gap_hours: float = 24.0
    params: LearnerParams | FSRSParams = field(default_factory=LearnerParams)
    views: dict[str, LearnerParams | FSRSParams] = field(default_factory=dict)


class PracticeEnv:
    def __init__(self, cfg: EnvConfig, seed: int) -> None:
        self.cfg = cfg
        self.rng = np.random.default_rng(seed)
        self.reset()

    # --- lifecycle ------------------------------------------------------------
    def reset(self) -> None:
        self.learner = make_learner(self.cfg.params, self.cfg.pool, self.rng)
        self.beliefs = {
            name: make_learner(spec, self.cfg.pool, np.random.default_rng(0))
            for name, spec in self.cfg.views.items()
        }
        self.session = 0
        self.step_in_session = 0
        self.prev_action: int | None = None
        self.history: list[dict] = []      # app-style log rows (target, correct, rt_ms, ...)
        self.test_scores: list[tuple[float, float]] = []  # score measured at each session start
        self.done = False
        self._start_session()

    def _start_session(self) -> None:
        self.session_start = self.learner.now
        self.test_scores.append(self.learner.test_score())
        for i in self.rng.permutation(len(self.cfg.pool)):
            self._attempt(int(i), phase="test", prob=None)
        self.prev_action = None

    def next_test_time(self) -> float:
        return self.session_start + self.cfg.gap_hours

    def value(self) -> float:
        """Expected test seconds per note at the next session start (lower is better)."""
        return float(self.learner.expected_time(at=self.next_test_time()).mean())

    # --- acting -----------------------------------------------------------------
    def allowed(self) -> list[int]:
        return [i for i in range(len(self.cfg.pool)) if i != self.prev_action]

    def _attempt(self, i: int, phase: str, prob: float | None) -> None:
        t_before = self.learner.now
        correct, secs = self.learner.attempt(i)
        for b in self.beliefs.values():
            b.now = t_before
            b.observe(i, correct, secs)
        self.history.append(
            {
                "ts": self.learner.now,
                "session": self.session,
                "phase": phase,
                "target": self.cfg.pool[i],
                "idx": i,
                "prob": prob,
                "correct": correct,
                "rt_ms": secs * 1000,
            }
        )

    def step(self, action: int, prob: float | None = None) -> float:
        assert not self.done and action != self.prev_action
        before = self.value()
        self._attempt(action, phase="practice", prob=prob)
        reward = before - self.value()
        self.prev_action = action
        self.step_in_session += 1
        if self.step_in_session == self.cfg.attempts_per_session:
            self.session += 1
            self.step_in_session = 0
            self.learner.now = self.next_test_time()
            if self.session == self.cfg.sessions:
                self.test_scores.append(self.learner.test_score())  # final measure
                self.done = True
            else:
                self._start_session()
        return reward

    # --- what a policy may look at ------------------------------------------------
    def features(self, view: str = "truth") -> tuple[np.ndarray, np.ndarray]:
        """Per note: recall now, and recall predicted at the next test, as seen by
        `view` ("truth" = the world's memory, else a belief model from `cfg.views`)."""
        m = self.learner if view == "truth" else self.beliefs[view]
        now = self.learner.now
        return m.recall(at=now), m.recall(at=self.next_test_time())

    def practice_history(self) -> list[dict]:
        return self.history


def run_policy(policy, cfg: EnvConfig, seed: int) -> PracticeEnv:
    """Play one episode. `policy(env) -> (action, prob)`."""
    env = PracticeEnv(cfg, seed)
    while not env.done:
        a, p = policy(env)
        env.step(a, prob=p)
    return env
