"""Robustness check: every rule on three simulated worlds → fsrs_results.md.

Worlds (what the learner's memory really does):
  hand-made         learner.Learner, the original simulator
  FSRS published    fsrs_learner.FSRSLearner with the published FSRS-6 defaults
  FSRS slow         same, clock x1000 (fsrs_sanity.py: makes the random rule learn
                    about as slowly as in the hand-made world)

Rules. A rule that needs memory reads a *belief model* fed only by what it saw
(right/wrong, answer time), as it would in the app. In its own world the belief
equals the truth.
  random, weakest-first           no memory model
  spaced                          lowest recall now, hand-made model
  FSRS scheduler                  lowest recall now, published-FSRS model
  Q (trained on X)                Q-learning trained in world X, reads X's model
  Q (trained on X), reads truth   diagnostic: same table, fed the real memory

Protocol as compare.py: seeds [42, 7, 123, 2024, 31337]; per seed Q is trained
(150 episodes) in each world; every rule plays the same 20 evaluation learners
(env seeds seed*100 + j). Target: start-test seconds per note, averaged over
sessions 2–11. Differences are paired per seed; spread = min–max over seeds.
"""
from __future__ import annotations

from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

from baselines import make_fsrs_scheduler, make_random, make_spaced, make_weakest
from env import EnvConfig, run_policy
from fsrs_learner import FSRSParams
from learner import LearnerParams
from q_learning import make_policy, train

SEEDS = [42, 7, 123, 2024, 31337]
EVAL_LEARNERS = 20
OUT = Path(__file__).parent
SLOW = 1000.0

# world name -> (memory spec, name of the belief model built on that world)
WORLDS: dict[str, tuple[LearnerParams | FSRSParams, str]] = {
    "hand-made": (LearnerParams(), "hand"),
    "FSRS published": (FSRSParams(), "fsrs"),
    "FSRS slow (x1000)": (FSRSParams(days_per_day=SLOW), "fsrs_slow"),
}
VIEWS = {view: spec for spec, view in WORLDS.values()}
SIMPLE = ["random", "weakest-first", "spaced", "FSRS scheduler"]


def q_name(world: str) -> str:
    return f"Q (trained on {world})"


def avg_test_time(make, cfg: EnvConfig, seed: int) -> float:
    """Start-test s/note averaged over sessions 2..K+1 and over the eval learners."""
    vals = []
    for j in range(EVAL_LEARNERS):
        env = run_policy(make(np.random.default_rng(seed * 7 + j)), cfg, seed=seed * 100 + j)
        vals.append(np.mean([t for t, _ in env.test_scores[1:]]))
    return float(np.mean(vals))


def run_seed(seed: int) -> dict[tuple[str, str], float]:
    """(world, rule) -> avg test time, for one seed."""
    q = {w: train(EnvConfig(params=spec), seed)[0] for w, (spec, _) in WORLDS.items()}
    out = {}
    for world, (spec, _) in WORLDS.items():
        cfg = EnvConfig(params=spec, views=VIEWS)
        makers = {
            "random": make_random,
            "weakest-first": make_weakest,
            "spaced": lambda rng: make_spaced("hand"),
            "FSRS scheduler": lambda rng: make_fsrs_scheduler("fsrs"),
        }
        for qw, (_, qview) in WORLDS.items():
            makers[q_name(qw)] = lambda rng, t=q[qw], v=qview: make_policy(t, rng, v)
            if qw != world:
                makers[q_name(qw) + ", reads truth"] = lambda rng, t=q[qw]: make_policy(t, rng, "truth")
        for rule, make in makers.items():
            out[(world, rule)] = avg_test_time(make, cfg, seed)
    print(f"seed {seed} done", flush=True)
    return out


def fmt(xs: np.ndarray) -> str:
    return f"{xs.mean():.2f} ({xs.min():.2f} to {xs.max():.2f})"


def main() -> None:
    with ProcessPoolExecutor(max_workers=len(SEEDS)) as ex:
        per_seed = list(ex.map(run_seed, SEEDS))

    def col(world: str, rule: str) -> np.ndarray:
        return np.array([r[(world, rule)] for r in per_seed])

    worlds = list(WORLDS)
    q_rules = [q_name(w) for w in worlds]
    lines = [
        "## Table 1. Start-test time, s/note, averaged over sessions 2–11 (lower = learned sooner)",
        "",
        "Columns = the world the rules are tested in. Mean over 5 seeds (min to max).",
        "",
        "| Rule | " + " | ".join(worlds) + " |",
        "|---|" + "---|" * len(worlds),
    ]
    for rule in SIMPLE + q_rules:
        cells = []
        for w in worlds:
            c = fmt(col(w, rule))
            cells.append(f"**{c}**" if rule == q_name(w) else c)
        lines.append(f"| {rule} | " + " | ".join(cells) + " |")
    lines += ["", "Bold = Q-learning tested in the world it was trained in.", ""]

    for ref in ["spaced", "FSRS scheduler"]:
        lines += [
            f"## Table {2 if ref == 'spaced' else 3}. Q-learning minus {ref}, paired per seed (s/note; negative = Q better)",
            "",
            "| Q policy | " + " | ".join(worlds) + " |",
            "|---|" + "---|" * len(worlds),
        ]
        for qw in worlds:
            cells = [fmt(col(w, q_name(qw)) - col(w, ref)) for w in worlds]
            lines.append(f"| {q_name(qw)} | " + " | ".join(cells) + " |")
        lines.append("")

    lines += [
        "## Table 4. Diagnostic: Q trained elsewhere, fed the world's TRUE memory instead of its own model",
        "",
        "Q minus spaced, paired per seed (s/note). '—' = home world (same as Table 2).",
        "",
        "| Q policy | " + " | ".join(worlds) + " |",
        "|---|" + "---|" * len(worlds),
    ]
    for qw in worlds:
        cells = [
            "—" if w == qw else fmt(col(w, q_name(qw) + ", reads truth") - col(w, "spaced")) for w in worlds
        ]
        lines.append(f"| {q_name(qw)} | " + " | ".join(cells) + " |")
    lines += [
        "",
        "## Table 5. Simple rules vs random, paired per seed (s/note)",
        "",
        "| Rule | " + " | ".join(worlds) + " |",
        "|---|" + "---|" * len(worlds),
    ]
    for rule in SIMPLE[1:]:
        cells = [fmt(col(w, rule) - col(w, "random")) for w in worlds]
        lines.append(f"| {rule} | " + " | ".join(cells) + " |")
    lines += ["", "Generated by `compare_fsrs.py`."]
    text = "\n".join(lines) + "\n"
    write_between_markers(OUT / "fsrs_results.md", text)
    print(text)


START, END = "<!-- tables:start (written by compare_fsrs.py) -->", "<!-- tables:end -->"


def write_between_markers(path: Path, text: str) -> None:
    """Replace the generated block in `path`, keeping the hand-written text around it."""
    old = path.read_text() if path.exists() else f"{START}\n{END}\n"
    head, rest = old.split(START, 1)
    _, tail = rest.split(END, 1)
    path.write_text(f"{head}{START}\n\n{text}\n{END}{tail}")


if __name__ == "__main__":
    main()
