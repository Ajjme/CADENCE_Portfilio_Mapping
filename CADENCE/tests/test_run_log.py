import re

import pytest

from cadence import run_log


def _lines(capsys) -> list[str]:
    return capsys.readouterr().out.splitlines()


def test_steps_print_start_and_done_lines_indented_under_their_parent(capsys) -> None:
    with run_log.step("Portfolio run"):
        lines = run_log.begin("Year 1 damage")
        run_log.note("Reusing saved damage")
        lines.done("3 locations")

    printed = _lines(capsys)
    assert printed[0] == "[run] Portfolio run: started"
    assert printed[1] == "[run]   Year 1 damage: started"
    assert printed[2] == "[run]     Reusing saved damage"
    assert re.fullmatch(r"\[run\]   Year 1 damage: done in \d+\.\d s, 3 locations.*", printed[3])
    assert re.fullmatch(r"\[run\] Portfolio run: done in \d+\.\d s.*", printed[4])


def test_a_failure_names_the_error_and_leaves_the_unfinished_step_last_started(capsys) -> None:
    with pytest.raises(MemoryError):
        with run_log.step("Portfolio run"):
            run_log.begin("Fragility curves and annual damage")
            raise MemoryError("out of memory")

    printed = _lines(capsys)
    assert printed[1] == "[run]   Fragility curves and annual damage: started"
    assert re.fullmatch(
        r"\[run\] Portfolio run: failed after \d+\.\d s \(MemoryError: out of memory\)", printed[2]
    )

    # The indent starts over for the next run.
    with run_log.step("Next run"):
        pass
    assert _lines(capsys)[0] == "[run] Next run: started"


def test_done_lines_show_peak_memory_where_the_system_reports_it(capsys) -> None:
    run_log.begin("Write results").done()
    printed = _lines(capsys)[1]
    if run_log.peak_memory_mb() is None:
        assert printed.endswith(" s")
    else:
        assert re.search(r"peak memory [\d,]+ MB$", printed)
