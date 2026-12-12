#!/usr/bin/env python3
"""Package the standalone Search runtime from an identified Git tree."""
import argparse
import hashlib
import json
import subprocess
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

VERSION = "0.6.0-r2"
FOLDER = f"YNX Search Local {VERSION}"
APP = "apps/search"
SOURCES = (
    "ai", "contracts", "crawler", "data-policy", "entities", "external-search",
    "network", "observability", "server", "store",
)
PUBLIC = ("app.js", "i18n.js", "index.html", "styles.css", "sw.js")
SCOPED = (
    *(f"{APP}/src/{name}.js" for name in SOURCES),
    *(f"{APP}/src/public/{name}" for name in PUBLIC),
    *(f"packages/web4-permissions/src/{name}.js" for name in ("contracts", "i18n", "index")),
    f"{APP}/scripts/start-local.mjs",
    f"{APP}/scripts/seed-local-doc.mjs",
    f"{APP}/local/python-docs.json",
)


def git(*args):
    return subprocess.check_output(["git", "-C", str(Path(__file__).resolve().parents[3]), *args])


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    commit = git("rev-parse", "--verify", "--end-of-options", args.revision + "^{commit}").decode().strip()
    files = {path: git("show", f"{commit}:{path}") for path in SCOPED}
    for name in ("Start YNX Search.command", "使用说明.md"):
        files[name] = git("show", f"{commit}:{APP}/local/{name}")
    files["package.json"] = json_bytes({
        "name": "@ynx/search-local", "version": "0.6.0", "private": True,
        "type": "module", "engines": {"node": ">=20.11.0"},
        "scripts": {"start": "node apps/search/scripts/start-local.mjs --bundled-docs"},
    })
    files["BUILD.json"] = json_bytes({"version": VERSION, "sourceCommit": commit})
    files["SHA256SUMS"] = "".join(
        f"{hashlib.sha256(data).hexdigest()}  {name}\n" for name, data in sorted(files.items())
    ).encode()
    with ZipFile(args.output, mode="x", compression=ZIP_DEFLATED) as zipped:
        for name, data in sorted(files.items()):
            entry = ZipInfo(f"{FOLDER}/{name}", date_time=(1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = (0o100755 if name.endswith(".command") else 0o100644) << 16
            zipped.writestr(entry, data, compress_type=ZIP_DEFLATED)


if __name__ == "__main__":
    main()
