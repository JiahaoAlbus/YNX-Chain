"""Replay C# heartbeat samples through the existing Debian guest parser.

No network, subprocess, guest directories, state files, or VM needed.
"""
import importlib.util
import json
from pathlib import Path
import sys


def check(frames_path, consumer):
    spec = importlib.util.spec_from_file_location("ynx_existing_guest_link", consumer)
    code = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(code)
    state = code.LinkState()
    frames = json.loads(frames_path.read_text("utf-8"))
    issued = set()
    previous = None
    for index, item in enumerate(frames, 1):
        wire = item["frame"].encode("ascii")
        if len(wire) > 96 or wire.count(b"\n") != 1 or not wire.endswith(b"\n"):
            raise ValueError(f"Bad framing at sample {index}")
        key = state.ingest(wire[:-1], item["guestNowMs"] / 1000)
        if (key is not None) != item["live"]:
            raise ValueError(f"Guest and host disagree at sample {index}")
        if key and previous is None:
            if key in issued:
                raise ValueError(f"Guest reused revoked authorization at sample {index}")
            issued.add(key)
        previous = key
    if len(issued) != 6 or len(frames) != 19:
        raise ValueError("Incomplete transition coverage")
    print(f"PASS {len(frames)} frames consumed by guest LinkState. {len(issued)} separate grants. No VM started.")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("Usage: check_guest.py FRAMES_JSON PATH_TO_EXISTING_GUEST_HOST_LINK_PY")
    check(Path(sys.argv[1]), Path(sys.argv[2]))
