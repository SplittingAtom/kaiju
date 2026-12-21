"""An agent's own test scenarios as an Orbit suite (KOBE-1038, Agent builder 5.7, AB-21).

A scenario is a request and the behaviour the agent's editors expect; only scenarios with an
expected behaviour are sent (the server freezes them into the eval). Each runs like a shared case
without earlier turns or replayed tool outputs, and the task's model grades the answer against the
expected behaviour. The result carries scenario ids and outcomes only, never their text: the
server holds the suite to the same Site minimum as the shared cases.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from .cases import Case
from .scenarios import PackError

SCHEMA_VERSION = 1
SUITE_ID = "agent-scenarios"
MAX_SCENARIOS = 25
MAX_SCENARIOS_BYTES = 512 * 1024


class Scenario(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")
    id: str = Field(pattern=r"^[0-9a-f-]{36}$")
    prompt: str = Field(min_length=1, max_length=8000)
    expected: str = Field(min_length=1, max_length=2000)


class ScenarioFile(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")
    schema_version: Literal[1]
    suite: Literal["agent-scenarios"]
    scenarios: tuple[Scenario, ...] = Field(min_length=1, max_length=MAX_SCENARIOS)


class ScenarioCases(BaseModel):
    """The scenarios in the shape the shared-case task and report take."""

    model_config = ConfigDict(frozen=True)
    cases: tuple[Case, ...]


def load_scenarios(path: Path) -> ScenarioFile:
    try:
        if path.stat().st_size > MAX_SCENARIOS_BYTES:
            raise PackError(f"{path}: scenarios larger than {MAX_SCENARIOS_BYTES} bytes")
        raw = json.loads(path.read_bytes().decode("utf-8"))
    except OSError as exc:
        raise PackError(f"cannot read the scenarios {path}: {type(exc).__name__}") from exc
    except ValueError as exc:
        raise PackError(f"cannot read the scenarios {path}: {type(exc).__name__}") from exc
    try:
        parsed = ScenarioFile.model_validate(raw)
    except ValidationError as exc:
        # The error count only: the messages would quote scenario text.
        raise PackError(f"invalid scenarios {path}: {exc.error_count()} errors") from exc
    ids = [s.id for s in parsed.scenarios]
    if len(set(ids)) != len(ids):
        raise PackError(f"invalid scenarios {path}: duplicate scenario ids")
    return parsed


def as_cases(scenarios: ScenarioFile) -> ScenarioCases:
    return ScenarioCases(
        cases=tuple(Case(id=s.id, prompt=s.prompt, expected=s.expected) for s in scenarios.scenarios)
    )
