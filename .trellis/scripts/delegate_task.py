#!/usr/bin/env python3
"""Dispatch a T3 Code delegate_task JSON payload cleanly on Windows/Unix.

Usage:
  python .trellis/scripts/delegate_task.py path/to/payload.json
  cat payload.json | python .trellis/scripts/delegate_task.py -

Reads UTF-8 JSON and forwards ASCII-escaped JSON to `$T3_ACP_MCP_CALL delegate_task -`,
avoiding PowerShell non-ASCII stdin encoding corruption.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path


def main() -> int:
    if len(sys.argv) != 2:
        print("Usage: python .trellis/scripts/delegate_task.py <payload.json | ->", file=sys.stderr)
        return 2
    cmd = os.environ.get("T3_ACP_MCP_CALL")
    if not cmd:
        print("T3_ACP_MCP_CALL is not set in this environment.", file=sys.stderr)
        return 2
    raw = sys.stdin.read() if sys.argv[1] == "-" else Path(sys.argv[1]).read_text(encoding="utf-8")
    payload = json.loads(raw)
    res = subprocess.run(
        [cmd, "delegate_task", "-"],
        input=json.dumps(payload, ensure_ascii=True),
        text=True,
        capture_output=True,
        check=False,
    )
    if res.stdout:
        print(res.stdout, end="")
    if res.stderr:
        print(res.stderr, end="", file=sys.stderr)
    return res.returncode


if __name__ == "__main__":
    raise SystemExit(main())
