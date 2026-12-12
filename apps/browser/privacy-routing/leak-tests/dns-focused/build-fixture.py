#!/usr/bin/env python3
"""Link this tiny fixture against already-built fixed crates. Never cargo-build or run Nym."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess

HERE = Path(__file__).resolve().parent


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--deps", required=True, type=Path)
    parser.add_argument("--rustc", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    assert args.output.is_absolute() and not args.output.exists()
    assert args.deps.name == "deps" and args.deps.is_dir()
    args.output.mkdir(mode=0o700)
    libraries = args.output / "deps"
    libraries.mkdir(mode=0o700)
    fingerprints = args.deps.parent / ".fingerprint"
    selected, pending, commands = {}, [], []

    def resolve(name, fingerprint=None, version=None):
        candidates = []
        for description in fingerprints.glob("*/lib-" + name + ".json"):
            directory = description.parent
            scalar = directory / ("lib-" + name)
            if scalar.is_file() and description.is_file():
                if version is not None:
                    dependency = args.deps / (name + "-" + directory.name.rsplit("-", 1)[1] + ".d")
                    if not dependency.is_file() or ("/" + name + "-" + version + "/src/") not in dependency.read_text():
                        continue
                number = int.from_bytes(bytes.fromhex(scalar.read_text().strip()), "little")
                if fingerprint is None or number == fingerprint:
                    candidates.append((scalar.stat().st_mtime_ns, directory, description))
        if not candidates and fingerprint is not None:
            # Cargo dependency names may be aliases (webpki-roots calls the next version
            # `parent`). Resolve its exact fingerprint, not a guessed crate filename.
            for description in fingerprints.glob("*/lib-*.json"):
                scalar = description.with_suffix("")
                if scalar.is_file() and int.from_bytes(bytes.fromhex(scalar.read_text().strip()), "little") == fingerprint:
                    candidates.append((scalar.stat().st_mtime_ns, description.parent, description))
        if not candidates:
            return None  # Cargo build script fingerprint is not a rustc library dependency.
        _, directory, description = max(candidates)
        name = description.stem[len("lib-"):]
        suffix = directory.name.rsplit("-", 1)[1]
        source = next((args.deps / ("lib" + name + "-" + suffix + extension) for extension in [".rlib", ".dylib", ".so"] if (args.deps / ("lib" + name + "-" + suffix + extension)).is_file()), None)
        if source is None:
            return None
        key = source.name
        if key not in selected:
            destination = libraries / key
            shutil.copyfile(source, destination)
            selected[key] = {"source": str(source), "sha256": sha(source), "fingerprint": json.loads(description.read_text())}
            assert sha(destination) == selected[key]["sha256"]
            pending.extend(selected[key]["fingerprint"]["deps"])
        return libraries / key

    websocket = resolve("tokio_tungstenite")
    assert websocket is not None
    websocket_record = selected[websocket.name]["fingerprint"]
    roots = {"tokio_tungstenite": websocket}
    for name in ["tokio", "rustls", "futures_util"]:
        dep = next(x for x in websocket_record["deps"] if x[1] == name)
        roots[name] = resolve(name, dep[3])
        assert roots[name] is not None
    for name in ["url", "serde_json", "serde"]:
        roots[name] = resolve(name)
        assert roots[name] is not None
    roots["reqwest"] = resolve("reqwest", version="0.13.4")
    assert roots["reqwest"] is not None
    while pending:
        _, name, _, fingerprint = pending.pop()
        resolve(name, fingerprint)
    obj = args.output / "ResolverTripwire.o"
    commands.append(["xcrun", "clang", "-std=c11", "-c", str(HERE / "ResolverTripwire.c"), "-o", str(obj)])
    subprocess.run(commands[-1], check=True)
    binary = args.output / "P05NumericDNSFixture"
    commands.append([str(args.rustc), "--edition=2021", "--crate-name", "p05_numeric_dns_fixture", "-C", "strip=none", "-L", "dependency=" + str(libraries), "-C", "link-arg=" + str(obj), str(HERE / "fixture.rs"), "-o", str(binary)] + [value for name, path in roots.items() for value in ["--extern", name + "=" + str(path)]])
    result = subprocess.run(commands[-1], text=True, capture_output=True)
    (args.output / "compile.stdout").write_text(result.stdout)
    (args.output / "compile.stderr").write_text(result.stderr)
    receipt = {"schema": "P05_NUMERIC_DNS_FIXTURE_BUILD_V1", "scope": "Own standalone fixture, cached official locked crate artifacts; no Nym executable/source/target mutation", "commands": commands, "rustc": str(args.rustc), "rustcSHA256": sha(args.rustc), "rustcVersion": subprocess.check_output([str(args.rustc), "-Vv"], text=True), "inputs": {x.name: sha(x) for x in HERE.iterdir() if x.is_file()}, "dependencies": selected, "exitCode": result.returncode, "vendorBuiltOrLaunched": False, "NEAcceptance": "NOT_RUN"}
    if result.returncode == 0:
        receipt["binary"] = str(binary)
        receipt["binarySHA256"] = sha(binary)
        probe = subprocess.run([str(binary), "--tripwire-self-check"], text=True, capture_output=True)
        receipt["ownTripwireCheck"] = {"exitCode": probe.returncode, "count": probe.stdout.strip(), "stderr": probe.stderr}
        assert probe.returncode == 0 and probe.stdout.strip() == "1"
    (args.output / "build-receipt.json").write_text(json.dumps(receipt, indent=2) + "\n")
    result.check_returncode()
    print(json.dumps({"receipt": str(args.output / "build-receipt.json"), "binary": str(binary), "vendorBuiltOrLaunched": False}))


if __name__ == "__main__":
    main()
