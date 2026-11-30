#!/usr/bin/env python3
"""Check the build inputs for the existing migrated Comet contract fixture."""

import json
from pathlib import Path
import re
import sys


SOURCE = "contracts/devtools/SampleEVMWriteCounter.sol"
ARTIFACT = f"artifacts/{SOURCE}/SampleEVMWriteCounter.json"
SELECTOR_METADATA = "artifacts/ynx-selector-metadata.json"


def read_json(path, limit):
    with path.open("rb") as stream:
        raw = stream.read(limit + 1)
    if len(raw) > limit:
        raise ValueError(f"{path} exceeds the migration input limit")
    try:
        return json.loads(raw)
    except ValueError as error:
        raise ValueError(f"{path} is invalid JSON: {error}") from error


def check_fixture(root):
    artifact = read_json(root / ARTIFACT, 1 << 20)
    if artifact["contractName"] != "SampleEVMWriteCounter" or artifact["sourceName"] != SOURCE:
        raise ValueError(f"{ARTIFACT} does not identify the migration fixture")
    abi = artifact.get("abi")
    if not isinstance(abi, list) or not abi or not all(isinstance(entry, dict) for entry in abi):
        raise ValueError(f"{ARTIFACT} must contain the fixture abi entries")
    for field in ("bytecode", "deployedBytecode"):
        value = artifact.get(field)
        if not isinstance(value, str) or not re.fullmatch(r"0x(?:[0-9a-f]{2})+", value):
            raise ValueError(f"{ARTIFACT} has missing or invalid {field}")
    build_id = artifact["buildInfoId"]
    if not isinstance(build_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,160}", build_id):
        raise ValueError(f"{ARTIFACT} has an invalid buildInfoId")
    build_path = f"artifacts/build-info/{build_id}.json"
    info = read_json(root / build_path, 16 << 20)
    if info["id"] != build_id:
        raise ValueError(f"{build_path} does not match the artifact buildInfoId")
    settings = info["input"]["settings"]
    optimizer = settings["optimizer"]
    if info["solcVersion"] != "0.8.24" or optimizer["enabled"] is not True or optimizer["runs"] != 200:
        raise ValueError(f"{build_path} differs from the pinned compiler settings")
    if settings.get("evmVersion") != "shanghai":
        raise ValueError(f"{build_path} must target the Shanghai EVM")
    sources = info["input"]["sources"]
    plain = sources.get(SOURCE, {}).get("content", "")
    prefixed = sources.get(f"project/{SOURCE}", {}).get("content", "")
    if plain and prefixed and plain != prefixed:
        raise ValueError(f"{build_path} contains conflicting copies of {SOURCE}")
    compiled = plain or prefixed
    source = (root / SOURCE).read_bytes().decode("utf-8").strip()
    if not source or not isinstance(compiled, str) or compiled.strip() != source:
        raise ValueError(f"{build_path} does not match the checkout source {SOURCE}")

    output_path = f"artifacts/build-info/{build_id}.output.json"
    output = read_json(root / output_path, 16 << 20)
    if output["id"] != build_id:
        raise ValueError(f"{output_path} does not match the artifact buildInfoId")
    input_source = artifact["inputSourceName"]
    if input_source not in (SOURCE, f"project/{SOURCE}") or sources[input_source]["content"] != compiled:
        raise ValueError(f"{ARTIFACT} does not match the compiler input source name")
    contract = output["output"]["contracts"][input_source][artifact["contractName"]]
    if contract["abi"] != abi:
        raise ValueError(f"{output_path} has a different fixture ABI")
    evm = contract["evm"]
    for field in ("bytecode", "deployedBytecode"):
        if f"0x{evm[field]['object']}" != artifact[field]:
            raise ValueError(f"{output_path} has different fixture {field}")

    metadata = read_json(root / SELECTOR_METADATA, 16 << 20)["artifacts"].get(ARTIFACT)
    if not isinstance(metadata, dict) or metadata.get("sourceName") != SOURCE or metadata.get("contractName") != artifact["contractName"]:
        raise ValueError(f"{SELECTOR_METADATA} does not contain the migration fixture")
    signatures = {
        f"{entry['name']}({','.join(arg['type'] for arg in entry.get('inputs', []))})"
        for entry in abi if entry.get("type") == "function"
    }
    selected = {}
    deployed = artifact["deployedBytecode"][2:]
    for function in metadata["functions"]:
        signature, selector = function["signature"], function["selector"]
        if (signature in selected or not isinstance(selector, str) or not re.fullmatch(r"0x[0-9a-f]{8}", selector)
                or function.get("bytecodeSelectorMatched") is not True or selector[2:] not in deployed):
            raise ValueError(f"{SELECTOR_METADATA} has stale or invalid function selectors for {ARTIFACT}")
        selected[signature] = selector[2:]
    if not signatures or selected.keys() != signatures:
        raise ValueError(f"{SELECTOR_METADATA} does not cover the migration fixture ABI functions")
    if selected != evm["methodIdentifiers"]:
        raise ValueError(f"{SELECTOR_METADATA} does not match the compiler method identifiers")
    return build_path


if __name__ == "__main__":
    try:
        build_path = check_fixture(Path.cwd())
    except (OSError, AttributeError, KeyError, TypeError, ValueError) as error:
        sys.exit(f"Migrated Comet fixture input error: {error}. Run npm run hardhat:build and npm run contracts:selectors from the checkout root.")
    print(f"Migrated Comet fixture inputs verified: {ARTIFACT}, {build_path}, its compiler output and {SELECTOR_METADATA}")
