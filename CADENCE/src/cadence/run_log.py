"""Progress lines for a portfolio run, so a crash shows which step was running.

Each step prints when it starts and when it finishes, with how long it took and
the most memory the process has used so far. If a run dies partway, even when
the server kills it for running out of memory and Python never gets to report
an error, the last "started" line with no "done" after it is the step that
died. The lines go to standard output, so they show up in the Streamlit Cloud
logs, the uvicorn terminal, and the Cloud Run logs.

    with step("Year 1 damage"):
        ...

    lines = begin("Load fragility curves")
    ...
    lines.done("4 curves")

Steps inside steps are indented under them:

    [run] Portfolio run: started
    [run]   Asset features: started
    [run]   Asset features: done in 0.4 s, peak memory 212 MB
"""

from __future__ import annotations

import sys
import time
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Iterator, Optional

PREFIX = "[run]"
# How deep the current step is, for indenting. A ContextVar keeps runs that the
# backend handles at the same time from indenting each other's lines.
_depth: ContextVar[int] = ContextVar("cadence_run_depth", default=0)


class Step:
    """One step's start line, and its done or failed line when it ends."""

    def __init__(self, name: str) -> None:
        self.name = name
        self.depth = _depth.get()
        self.started = time.perf_counter()
        # Extra words for the done line, like how many rows a step made.
        self.detail = ""
        _print(self.depth, f"{name}: started")
        _depth.set(self.depth + 1)

    def done(self, detail: str = "") -> None:
        _depth.set(self.depth)
        words = ", ".join(part for part in (detail or self.detail, _memory()) if part)
        _print(self.depth, f"{self.name}: done in {self._seconds()}" + (f", {words}" if words else ""))

    def fail(self, error: BaseException) -> None:
        _depth.set(self.depth)
        _print(self.depth, f"{self.name}: failed after {self._seconds()} ({type(error).__name__}: {error})")

    def _seconds(self) -> str:
        return f"{time.perf_counter() - self.started:.1f} s"


def begin(name: str) -> Step:
    """Start a step and return it. Call .done() at its end.

    If the code between raises, .done() never runs, and the step around it
    (started with `with step(...)`) prints the failure.
    """
    return Step(name)


@contextmanager
def step(name: str) -> Iterator[Step]:
    """A step that prints its own done line, or a failed line with the error."""
    current = Step(name)
    try:
        yield current
    except BaseException as error:
        current.fail(error)
        raise
    current.done()


def note(message: str) -> None:
    """A one-off line inside the current step, like a cache hit."""
    _print(_depth.get(), message)


def peak_memory_mb() -> Optional[float]:
    """The most memory this process has used so far, in MB, or None where it can't be read.

    Works on Linux (Streamlit Cloud, Cloud Run) and macOS. Windows has no
    `resource` module, so it's left out of the lines there.
    """
    try:
        import resource
    except ImportError:
        return None
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    # Linux reports kilobytes and macOS bytes.
    return peak / 1e6 if sys.platform == "darwin" else peak / 1024


def _memory() -> str:
    peak = peak_memory_mb()
    return "" if peak is None else f"peak memory {peak:,.0f} MB"


def _print(depth: int, message: str) -> None:
    print(f"{PREFIX} {'  ' * depth}{message}", flush=True)
