#!/usr/bin/env python3
"""Check the packaged approval daemon and launchd job against the Browser's reviewed stage."""
import argparse
import json
from pathlib import Path
import plistlib
import re
import runpy
import subprocess
import tempfile

BROWSER = Path(__file__).resolve().parents[2]
stage = runpy.run_path(str(BROWSER / "scripts/stage-reviewed-route-inputs.py"))
review = stage["review"]
IDENTIFIER = review["IDENTIFIER"]
EXECUTABLE = Path("/Library/PrivilegedHelperTools") / IDENTIFIER
refused = review["Refused"]


def launchd_job(team):
    # Match exactly the configuration emitted by build-approval.py. This also
    # rejects alternate programs, duplicate keys, arguments and environment overrides.
    label = team + "." + IDENTIFIER
    fields = {"Label": label, "ProgramArguments": [str(EXECUTABLE)], "UserName": "root",
              "MachServices": {label: True}, "ProcessType": "Background", "ThrottleInterval": 10, "Umask": 0o077}
    return Path("/Library/LaunchDaemons") / (label + ".plist"), plistlib.dumps(fields)


def verify(directory, approved_digest, payload):
    if not payload.is_absolute() or payload == Path("/") or payload.resolve(strict=True) != payload:
        raise refused("Specify the canonical absolute package payload root")
    receipt_file = directory / "stage.json"
    binding_file = directory / "binding.json"
    raw, receipt_id = review["snapshot"](receipt_file, approved_digest, limit=16 * 1024 * 1024)
    receipt = json.loads(raw, object_pairs_hook=stage["unique_fields"])
    if receipt["schema"] != stage["STAGE_SCHEMA"]:
        raise refused("Expected the reviewed Browser stage receipt")
    binding_raw, binding_id = review["snapshot"](binding_file, receipt["bindingSHA256"], limit=65536)
    binding = json.loads(binding_raw, object_pairs_hook=stage["unique_fields"])
    team = receipt["teamID"]
    if (not re.fullmatch(r"[A-Z0-9]{10}", team) or binding["schema"] != "YNX_REVIEWED_ROUTE_APPROVER_1"
            or binding["teamID"] != team or binding["identifier"] != IDENTIFIER
            or binding["sourceName"] != stage["SOURCE"].name
            or binding["generatedSourceSHA256"] != receipt["files"][str(stage["SOURCE"])]["sha256"]):
        raise refused("Issuer binding does not match the Browser stage")
    if (type(receipt["buildNumber"]) is not int or receipt["buildNumber"] < 1
            or not re.fullmatch(r"(?:[a-f0-9]{40}|[a-f0-9]{64})", receipt["sourceCommit"])):
        raise refused("Expected the reviewed Browser build number and full source commit")
    if not re.fullmatch(r"[a-f0-9]{64}", binding["approvalPublicKeySHA256"]):
        raise refused("Invalid staged decision public key digest")
    job_path, job_bytes = launchd_job(team)
    job = payload / job_path.relative_to("/")
    job_digest = review["digest"](job_bytes)
    _, job_id = review["snapshot"](job, job_digest, limit=65536)
    if job_id[2] & 0o022:
        raise refused("The packaged launch daemon plist is group- or world-writable")
    issuer = payload / EXECUTABLE.relative_to("/")
    args = argparse.Namespace(issuer_executable=issuer, issuer_sha256=binding["issuerSHA256"], team_id=team,
                              build_number=receipt["buildNumber"],
                              public_key_sha256=binding["approvalPublicKeySHA256"],
                              review_public_key_sha256=receipt["issuerReviewPublicKeySHA256"])
    with tempfile.TemporaryDirectory(prefix="ynx-check-issuer-delivery-") as tmp:
        work = Path(tmp)
        issuer_id = stage["embedded_issuer"](args, work)
        if issuer_id[2] & 0o111 == 0 or issuer_id[2] & 0o6022:
            raise refused("The packaged issuer must be executable without set-id or shared write permissions")
        arch, cdhash = review["inspect_issuer"](work / "issuer.macho", team, binding["issuerArchitecture"])
        if (arch, cdhash) != (binding["issuerArchitecture"], binding["codeDirectoryHash"]):
            raise refused("Packaged issuer does not match the Browser's compiled peer identity")
    for path, identity in ((issuer, issuer_id), (job, job_id), (binding_file, binding_id), (receipt_file, receipt_id)):
        review["unchanged"](path, identity)
    return {"sourceCommit": receipt["sourceCommit"], "buildNumber": receipt["buildNumber"], "teamID": team,
            "stageSHA256": approved_digest, "issuerSHA256": binding["issuerSHA256"], "codeDirectoryHash": cdhash,
            "programPath": str(EXECUTABLE), "launchDaemonPath": str(job_path), "launchDaemonSHA256": job_digest}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False,
                                     epilog="Read-only pre-install check. Provide the stage digest from release review "
                                            "and the local package root containing Library/PrivilegedHelperTools "
                                            "and Library/LaunchDaemons. Never point this at the live system root.")
    parser.add_argument("--stage-directory", type=Path, required=True)
    parser.add_argument("--stage-sha256", required=True)
    parser.add_argument("--payload-root", type=Path, required=True)
    opts = parser.parse_args()
    try:
        print(json.dumps(verify(opts.stage_directory, opts.stage_sha256, opts.payload_root), sort_keys=True))
    except (OSError, ValueError, TypeError, KeyError, plistlib.InvalidFileException, subprocess.SubprocessError) as error:
        parser.exit(1, f"Delivery refused: {error}\n")
