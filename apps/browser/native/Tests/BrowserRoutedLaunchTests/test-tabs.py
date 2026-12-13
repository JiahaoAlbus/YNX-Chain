#!/usr/bin/env python3
"""Compile real protected-tab methods against explicit offline authority/page boundaries."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import subprocess
import tempfile
import time


def declaration(text, marker):
    start = text.index(marker)
    end = text.index("{", start) + 1
    depth = 1
    while depth:
        depth += (text[end] == "{") - (text[end] == "}")
        end += 1
    return text[start:end]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    output = args.output.resolve()
    output.mkdir(mode=0o700, parents=True, exist_ok=False)
    here = Path(__file__).resolve().parent
    sources = here.parents[1] / "Sources/YNXBrowserNative"
    inputs = {path: path.read_bytes() for path in [sources / "PrivacyRouteWindow.swift",
        sources / "RoutedBrowserPage.swift", here / "TabsProbe.swift", Path(__file__).resolve()]}
    window = inputs[sources / "PrivacyRouteWindow.swift"].decode()
    page = inputs[sources / "RoutedBrowserPage.swift"].decode()
    markers = ["private func isCurrentAttempt(", "private var commandPage:", "var canNewTab:",
        "var canCloseTab:", "var canSwitchTab:", "func newTab()", "func closeTab()",
        "private func closeTab(_", "private func retireEmptyTabRoute()", "func nextTab()", "func previousTab()", "private func moveTab(",
        "@objc private func chooseTab(", "@objc private func closeTabButton(", "@objc private func newTabButton()",
        "private func prepareTabContainer()", "private func rebuildTabBar()", "private func selectConnectedTab(",
        "private func appendConnectedTab(", "private func retireCurrentPages(", "private func retainRetiredPage(",
        "private func retiredDownloadActivity(", "private func awaitRetiredDownloads()",
        "@objc private func requestReconnect()", "func shutdown()"]
    fixture = inputs[here / "TabsProbe.swift"].decode()
    generated = fixture.replace("// ACTUAL_WINDOW_TABS", "\n".join(declaration(window, marker) for marker in markers))
    generated = generated.replace("// ACTUAL_PAGE_RETIREMENT", declaration(page, "func retireForTabClose()"))
    generated = generated.replace("// ACTUAL_PAGE_TITLE", declaration(page, "var tabTitle:"))
    actual = output / "ActualProtectedTabs.swift"
    actual.write_text(generated)
    binary = output / "tabs-probe"
    stages = []
    with tempfile.TemporaryDirectory(prefix="ynx-tabs-tmp-", dir="/tmp") as tmp:
        for label, argv, limit in [
            ("compile", ["/usr/bin/xcrun", "swiftc", "-swift-version", "6", "-j", "1",
                "-target", platform.machine() + "-apple-macos14.0", "-parse-as-library",
                "-module-cache-path", str(output / "modules"), str(actual), "-o", str(binary)], 45),
            ("probe", [str(binary)], 12),
        ]:
            started = time.monotonic()
            with (output / (label + ".stdout")).open("xb") as stdout, (output / (label + ".stderr")).open("xb") as stderr:
                child = subprocess.Popen(argv, stdout=stdout, stderr=stderr, env=dict(os.environ, TMPDIR=tmp))
                timed_out = False
                try: child.wait(timeout=limit)
                except subprocess.TimeoutExpired:
                    timed_out = True; child.kill(); child.wait(timeout=3)
            stages.append(dict(stage=label, argv=argv, pid=child.pid, originalWait=child.returncode,
                reaped=child.poll() is not None, timedOut=timed_out, seconds=time.monotonic()-started))
            if child.returncode or timed_out: break
    observed = json.loads((output / "probe.stdout").read_bytes()) if len(stages) == 2 and (output / "probe.stdout").stat().st_size else {}
    checks = observed.get("checks", {})
    drift = [str(path) for path, raw in inputs.items() if path.read_bytes() != raw]
    passed = bool(checks) and all(checks.values()) and not drift and len(stages) == 2 and all(
        row["originalWait"] == 0 and row["reaped"] and not row["timedOut"] for row in stages)
    record = dict(status="PASS" if passed else "FAIL", stages=stages, observation=observed,
        inputSHA256={str(path): hashlib.sha256(raw).hexdigest() for path, raw in inputs.items()},
        sourceDrift=drift, network="NOT_RUN", GUIWindow="NOT_CREATED", productionQualification="NOT_GRANTED")
    (output / "RESULT.json").write_text(json.dumps(record, indent=2) + "\n")
    print(output / "RESULT.json")
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
