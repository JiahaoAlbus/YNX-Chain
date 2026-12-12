"""Run the native launcher's overlap and failure paths against a suspended workspace."""
import argparse
import hashlib
import json
import os
import tempfile
import time
from pathlib import Path
import platform
import subprocess
import sys

here = Path(__file__).resolve().parent
source = here.parents[1] / "Sources"
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("output", type=Path)
args = parser.parse_args()
output = args.output.resolve()
output.mkdir(parents=True, exist_ok=False)

# Compile the launcher itself; the test bundle and workspace provide the responses.
launcher = (source / "YNXBrowserNative/BrowserRoutedApplication.swift").read_text()
package_end = launcher.index("/// Opens the companion's settings")
# Redirect only the launcher's workspace-bound lookup. Keep the real package
# verifier in the probe too, so its Info.plist checks run on on-disk bundles.
package_lookup = "try BrowserRoutedPackage.verifiedApplication(mode, in: parent)"
if launcher[:package_end].count(package_lookup) != 1:
    raise ValueError("Could not locate the launcher's package lookup")
prefix = launcher[:package_end].replace(package_lookup, "try ControlledPackage.verifiedApplication(mode, in: parent)")
mode = next(line for line in (source / "YNXBrowserCore/PrivacyRouteProvider.swift").read_text().splitlines()
            if line.startswith("public enum PrivacyRouteMode:"))
role = (source / "YNXBrowserCore/BrowserProcessRole.swift").read_text()
actual = output / "Launcher.swift"
setup = launcher[launcher.index("@MainActor enum BrowserRouteFilterSetup {"):launcher.index("/// Contains no ordinary BrowserController")]
actual.write_text(prefix.replace("import YNXBrowserCore", "") + "\n" + mode + "\n" + role + "\n" + setup)
binary = output / "launch-probe"
subprocess.run(["/usr/bin/xcrun", "swiftc", "-swift-version", "6", "-j", "1",
                "-target", platform.machine() + "-apple-macos14.0", "-parse-as-library",
                "-module-cache-path", str(output / "modules"), str(actual), str(here / "Probe.swift"),
                "-o", str(binary)], check=True, timeout=120)
with (output / "result.txt").open("x") as result:
    subprocess.run([str(binary)], stdout=result, check=True, timeout=15)
print((output / "result.txt").read_text().strip())

# Menu construction is compiled separately from Probe.swift's suspended workspace
# and NSRunningApplication doubles. Only the real production enum and AppKit are
# present in this executable; it never dispatches a clipboard/edit action.
menu_marker = "@MainActor enum RoutedBrowserMenu {"
start = launcher.index(menu_marker)
end = launcher.index("\n}\n", start) + len("\n}\n")
menu_source = launcher[start:end]
menu_actual = output / "RoutedBrowserMenu.swift"
menu_actual.write_text("import AppKit\nimport Foundation\n" + menu_source)
menu_binary = output / "menu-probe"
menu_steps = []
with tempfile.TemporaryDirectory(prefix="ynx-routed-menu-", dir="/private/tmp") as tmp:
    env = dict(os.environ, TMPDIR=tmp)
    for name, argv, limit in [
        ("compile-menu", ["/usr/bin/xcrun", "swiftc", "-swift-version", "6", "-j", "1",
            "-target", platform.machine() + "-apple-macos14.0", "-parse-as-library",
            "-D", "YNX_ROUTED_MENU_PROBE", "-module-cache-path", str(output / "modules"),
            str(menu_actual), str(here / "Probe.swift"), "-o", str(menu_binary)], 45),
        ("menu", [str(menu_binary)], 10),
    ]:
        started = time.monotonic()
        with (output / (name + ".stdout")).open("xb") as stdout, (output / (name + ".stderr")).open("xb") as stderr:
            process = subprocess.Popen(argv, stdout=stdout, stderr=stderr, env=env)
            timeout = False
            try:
                process.wait(timeout=limit)
            except subprocess.TimeoutExpired:
                timeout = True
                process.kill(); process.wait(timeout=3)
        menu_steps.append(dict(stage=name, argv=argv, pid=process.pid, originalWait=process.returncode,
                               reaped=process.poll() is not None, timeout=timeout, seconds=time.monotonic()-started))
        if process.returncode or timeout:
            break
menu_result = {}
if len(menu_steps) == 2 and (output / "menu.stdout").stat().st_size:
    menu_result = json.loads((output / "menu.stdout").read_bytes())
checks = menu_result.get("checks", {})
passed = bool(checks) and all(checks.values()) and len(menu_steps) == 2 and all(
    step["originalWait"] == 0 and step["reaped"] and not step["timeout"] for step in menu_steps)
# Compile the actual command/ownership/authorization slices separately from the
# launcher's workspace doubles. AppKit menu validation/selector dispatch is real;
# route authority and WebKit calls are explicit controlled fixture boundaries.
def declaration(text, marker):
    start = text.index(marker)
    end = text.index("{", start) + 1
    depth = 1
    while depth:
        depth += (text[end] == "{") - (text[end] == "}")
        end += 1
    return text[start:end]

window_source = (source / "YNXBrowserNative/PrivacyRouteWindow.swift").read_text()
page_source = (source / "YNXBrowserNative/RoutedBrowserPage.swift").read_text()
window_markers = ["private var commandPage:"] + ["var " + name + ":" for name in
    ["canGoBack", "canGoForward", "canReloadPage", "canStopPage", "canShowDownloads"]] + [
    "func " + name + "()" for name in ["goBack", "goForward", "reloadPage", "stopPage", "showDownloads"]]
page_markers = ["private var isCurrentPageContainer:", "var canFocusAddress:", "private var canPerformPageCommand:"] + [
    "var " + name + ":" for name in ["canGoBack", "canGoForward", "canReloadPage", "canStopPage", "canShowDownloads"]] + [
    "func " + name + "()" for name in ["goBackFromMenu", "goForwardFromMenu", "reloadFromMenu", "stopFromMenu", "showDownloadsFromMenu"]] + [
    "@objc private func " + name + "()" for name in ["back", "forward", "reload", "stopLoading", "reloadOrStop", "reloadOrStopFromToolbar", "go"]] + [
    "private func authorizeProtection()", "private func authorize(_ url:", "func webViewWebContentProcessDidTerminate("]
delegate_markers = ["@objc private func " + name + "()" for name in
    ["focusAddress", "goBack", "goForward", "reloadPage", "stopPage", "showDownloads", "newTab", "closeTab", "nextTab", "previousTab"]] + ["func validateMenuItem("]
fixture = (here / "NavigationProbe.swift").read_text()
fixture = fixture.replace("// ACTUAL_PAGE_METHODS", "\n".join(declaration(page_source, marker) for marker in page_markers))
fixture = fixture.replace("// ACTUAL_WINDOW_METHODS", "\n".join(declaration(window_source, marker) for marker in window_markers))
fixture = fixture.replace("// ACTUAL_DELEGATE_METHODS", "\n".join(declaration(launcher, marker) for marker in delegate_markers))
command_source = output / "ActualRoutedNavigation.swift"
command_source.write_text(fixture)
command_binary = output / "navigation-probe"
command_steps = []
with tempfile.TemporaryDirectory(prefix="ynx-routed-commands-", dir="/private/tmp") as tmp:
    for name, argv, limit in [
        ("compile-commands", ["/usr/bin/xcrun", "swiftc", "-swift-version", "6", "-j", "1",
            "-target", platform.machine() + "-apple-macos14.0", "-parse-as-library",
            "-module-cache-path", str(output / "modules"), str(command_source), "-o", str(command_binary)], 45),
        ("commands", [str(command_binary)], 10),
    ]:
        started = time.monotonic()
        with (output / (name + ".stdout")).open("xb") as stdout, (output / (name + ".stderr")).open("xb") as stderr:
            process = subprocess.Popen(argv, stdout=stdout, stderr=stderr, env=dict(os.environ, TMPDIR=tmp))
            timeout = False
            try: process.wait(timeout=limit)
            except subprocess.TimeoutExpired:
                timeout = True; process.kill(); process.wait(timeout=3)
        command_steps.append(dict(stage=name, argv=argv, pid=process.pid, originalWait=process.returncode,
                                  reaped=process.poll() is not None, timeout=timeout, seconds=time.monotonic()-started))
        if process.returncode or timeout: break
command_result = {}
if len(command_steps) == 2 and (output / "commands.stdout").stat().st_size:
    command_result = json.loads((output / "commands.stdout").read_bytes())
command_checks = command_result.get("checks", {})
passed = passed and bool(command_checks) and all(command_checks.values()) and len(command_steps) == 2 and all(
    step["originalWait"] == 0 and step["reaped"] and not step["timeout"] for step in command_steps)
# Keep protected multi-tab controls in the existing default CI entry.
tabs_argv = [sys.executable, str(here / "test-tabs.py"), str(output / "tabs")]
with (output / "tabs-driver.stdout").open("xb") as stdout, (output / "tabs-driver.stderr").open("xb") as stderr:
    tabs_driver = subprocess.Popen(tabs_argv, stdout=stdout, stderr=stderr)
    tabs_timeout = False
    try: tabs_driver.wait(timeout=70)
    except subprocess.TimeoutExpired:
        tabs_timeout = True; tabs_driver.kill(); tabs_driver.wait(timeout=3)
tabs_receipt = output / "tabs/RESULT.json"
tabs_result = json.loads(tabs_receipt.read_bytes()) if tabs_receipt.exists() else {}
passed = passed and not tabs_timeout and tabs_driver.returncode == 0 and tabs_result.get("status") == "PASS"
record = dict(status="PASS" if passed else "FAIL", menu=menu_result, menuStages=menu_steps,
              commands=command_result, commandStages=command_steps,
              tabs=tabs_result, tabsDriver=dict(argv=tabs_argv, pid=tabs_driver.pid,
                  originalWait=tabs_driver.returncode, reaped=tabs_driver.poll() is not None, timeout=tabs_timeout),
              commandSourcesSHA256={"PrivacyRouteWindow.swift":hashlib.sha256(window_source.encode()).hexdigest(),
                                    "RoutedBrowserPage.swift":hashlib.sha256(page_source.encode()).hexdigest(),
                                    "NavigationProbe.swift":hashlib.sha256((here / "NavigationProbe.swift").read_bytes()).hexdigest()},
              productionLauncherSHA256=hashlib.sha256(launcher.encode()).hexdigest(),
              extractedMenuSHA256=hashlib.sha256(menu_source.encode()).hexdigest(),
              probeSHA256=hashlib.sha256((here / "Probe.swift").read_bytes()).hexdigest(),
              legacyLaunchProbe="PASS", sourceDrift=(source / "YNXBrowserNative/BrowserRoutedApplication.swift").read_text() != launcher,
              network="NOT_RUN", GUIWindow="NOT_CREATED", clipboard="NOT_ACCESSED")
record["sourceDrift"] = record["sourceDrift"] or (source / "YNXBrowserNative/PrivacyRouteWindow.swift").read_text() != window_source or (source / "YNXBrowserNative/RoutedBrowserPage.swift").read_text() != page_source
if record["sourceDrift"]:
    passed = False; record["status"] = "FAIL"
(output / "RESULT.json").write_text(json.dumps(record, indent=2) + "\n")
print("PASS actual AppKit routed/edit/address menus" if passed else "FAIL actual AppKit routed/edit/address menus")
raise SystemExit(0 if passed else 1)
