"""Orbit 2.2.0 on released inspect-swarm (KOBE-1065).

Orbit 2.2.0 was tested against an unreleased inspect-swarm commit (452c52a5, 0.4.1.dev34) whose
result record listed values it had to leave out (`MemberResult.left_out`). inspect-swarm 0.4.1,
the first release containing that commit, removed `left_out` again (its #207): an output the record
cannot hold now fails the sample with a ValueError instead. Orbit still reads the field after every
swarm run, so without it every sample errors with an AttributeError. An empty `left_out` keeps
Orbit's check and is exact for 0.4.1, which never leaves an output out (it fails the sample).
"""

from __future__ import annotations


def ensure_member_result_left_out() -> bool:
    """Adds an empty `left_out` to inspect-swarm's MemberResult when it has none; True if added."""
    from inspect_swarm import MemberResult

    if "left_out" in MemberResult.model_fields or hasattr(MemberResult, "left_out"):
        return False
    MemberResult.left_out = property(lambda self: ())  # type: ignore[attr-defined]
    return True
