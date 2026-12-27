"""Build one matching VM kit and browser, then seal and read back the current-user QA ZIP."""
from __future__ import annotations

import argparse
import concurrent.futures
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import urllib.request
import zipfile
from xml.sax.saxutils import quoteattr

from package import VERSION, WEBVIEW, sha, write, vm

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
SDK = "8.0.428"


def download(entry, feed):
    name, meta = entry
    ver = meta["version"]
    if (not re.fullmatch(r"Microsoft\.[A-Za-z0-9.-]+", name)
            or not re.fullmatch(r"[0-9]+(?:\.[0-9]+){2,3}", ver)):
        raise ValueError("Invalid NuGet package")
    file = f"{name}.{ver}.nupkg"
    url = f"https://api.nuget.org/v3-flatcontainer/{name}/{ver}/{file}".lower()
    digest, length = hashlib.sha512(), 0
    with urllib.request.urlopen(url, timeout=75) as resp, (feed / file).open("xb") as out:
        if not resp.geturl().startswith("https://"):
            raise ValueError("Insecure package source")
        for block in iter(lambda: resp.read(1048576), b""):
            length += len(block)
            if length > 192 * 1024 * 1024:
                raise ValueError("Oversized package")
            digest.update(block)
            out.write(block)
    if digest.hexdigest() != meta["sha512"]:
        raise ValueError(f"Unexpected NuGet download {file}")
    print("Verified", file, length, flush=True)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--rid", required=True, choices=["win-arm64", "win-x64"])
    p.add_argument("--output", required=True, type=Path)
    p.add_argument("--include-ui", action="store_true")
    a = p.parse_args()
    dest = a.output.resolve()
    dest.mkdir(mode=0o700)
    (dest / "global.json").write_text(json.dumps({"sdk": {"version": SDK, "rollForward": "disable"}}))
    env = {**os.environ, "DOTNET_NOLOGO": "1", "DOTNET_CLI_TELEMETRY_OPTOUT": "1",
           "NUGET_PACKAGES": str(dest / "packages"), "DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE": "1"}
    def run(*args):
        subprocess.run(list(map(str, args)), check=True, env=env, cwd=dest)
    got = subprocess.check_output(["dotnet", "--version"], cwd=dest, text=True, env=env).strip()
    if got != SDK:
        raise RuntimeError("Required .NET SDK " + SDK + ", found " + got)
    feed = dest / "feed"
    feed.mkdir()
    pins = vm.kit.manifest(HERE / "nuget-versions.json", vm.kit.NUGET_SHA)
    if pins["Microsoft.Web.WebView2"]["version"] != WEBVIEW:
        raise ValueError("Missing WebView2 inputs")
    jobs = [(k, v) for k, v in pins.items() if ".win-" not in k or k.endswith(a.rid)]
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(lambda item: download(item, feed), jobs))
    run("dotnet", "nuget", "verify", *sorted(feed.glob("*.nupkg")), "--all")
    config = dest / "NuGet.Config"
    config.write_text('<configuration><packageSources><clear/><add key="pinned" value=' +
                      quoteattr(str(feed)) + '/></packageSources></configuration>', encoding="utf-8")
    def build(project, out, publish):
        opts = ["-p:EnableWindowsTargeting=true", "-p:YNXWindowsQA=true", "-p:YNXIsolatedCatalog=true", "-nr:false",
                "-p:UseSharedCompilation=false", "-p:ContinuousIntegrationBuild=true",
                "-p:DebugType=None", "-p:DebugSymbols=false", "-m:1", "--disable-build-servers"]
        if publish:
            # A project-wide RuntimeFrameworkVersion also rewrites the independent
            # Windows SDK reference. The pinned SDK selects .NET 8.0.34 and the
            # sealer checks both frameworks in the published runtimeconfig.
            opts.extend(["-p:RuntimeIdentifier=" + a.rid, "-p:SelfContained=true"])
        run("dotnet", "restore", project, "--configfile", config, *opts)
        run("dotnet", "publish" if publish else "build", project, "-c", "Release", "--no-restore",
            "-o", out, *opts)
    def copy_sources(folder, target):
        target.mkdir()
        for f in sorted(folder.iterdir()):
            if f.suffix in {".manifest", ".cs", ".csproj", ".xaml"} and f.is_file() and not f.is_symlink():
                shutil.copyfile(f, target / f.name)
    src, pub, seal = dest / "browser", dest / "published", dest / "seal"
    copy_sources(ROOT / "YNXBrowser.Windows", src)
    # Keep the standalone VM kit for its own CI checks. No pre-existing kit,
    # downloaded ZIP, user-supplied program or alternate feed can be selected.
    approval = vm.build(dest, a.rid, env)
    receipt, _ = vm.receipt(dest, a.rid, approval)
    write(src / vm.PINS, vm.pins(receipt))
    catalog = ROOT.parent / "linux" / "search" / "python-docs.json"
    if catalog.is_symlink() or not catalog.is_file() or catalog.stat().st_size > 65536:
        raise ValueError("Missing bundled YNX Search index")
    raw = catalog.read_bytes().replace(b"\r\n", b"\n")
    if hashlib.sha256(raw).hexdigest() != "65337250511a9a7024af0543cc7538764ccf837996f7acbd8d1788119b201ea0":
        raise ValueError("Unreviewed YNX Search index")
    (src / "python-docs.json").write_bytes(raw)
    inp = {f.name: sha(f) for f in sorted(src.iterdir())}
    build(src / "YNXBrowser.Windows.csproj", pub, True)
    run(sys.executable, "-IB", HERE / "package.py", "prepare", "--rid", a.rid, "--published", pub,
        "--packages", feed, "--output", seal, "--launcher-sha256", approval)
    build(seal / "src/Install.csproj", seal / "installer", True)
    run(sys.executable, "-IB", HERE / "package.py", "finish", "--rid", a.rid, "--published",
        seal / "installer", "--output", seal, "--launcher-sha256", approval)
    bundle = seal / f"YNX-Browser-{VERSION}-{a.rid}.zip"
    meta = json.loads((seal / "PACKAGE.json").read_bytes())
    if (meta["sha256"] != sha(bundle) or meta["routeVM"]["sha256"] != approval
            or meta["routeVM"]["pinsSHA256"] != inp[vm.PINS]):
        raise ValueError("Archive changed")
    target = dest / "extracted"
    target.mkdir()
    with zipfile.ZipFile(bundle) as z:
        vm.unpack(z, meta["files"], target, flat=False)
    actual = {f.relative_to(target).as_posix(): sha(f) for f in target.rglob("*") if f.is_file()}
    if actual != meta["files"] or vm.inventory(actual) != receipt["files"]:
        raise ValueError("Archive extract mismatch")
    (seal / "SOURCE.json").write_text(json.dumps(dict(inputs=inp, sdk=got, rid=a.rid,
        archive=meta["sha256"], routeVM=meta["routeVM"], nupkg={k:v["sha512"] for k,v in jobs},
        commit=os.environ.get("GITHUB_SHA")), indent=2), encoding="utf-8")
    if a.include_ui:
        test = dest / "test-src"
        copy_sources(ROOT / "tests/native-ui", test)
        build(test / "NativeUi.csproj", dest / "test", False)


if __name__ == "__main__":
    main()
