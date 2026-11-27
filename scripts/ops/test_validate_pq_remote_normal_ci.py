"""Pure synthetic GitHub metadata/transport controls; no live API or runtime.

These fixtures exercise the production validator and mocked opener only. They
neither execute a node nor prove that any real GitHub run has completed.
"""
import contextlib
import copy
import importlib.util
import io
import json
from pathlib import Path
import re
import unittest
from unittest.mock import Mock, patch


SPEC = importlib.util.spec_from_file_location(
    "normal_ci_gate", Path(__file__).with_name("validate-pq-remote-normal-ci.py"))
gate = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(gate)

SHA = "a" * 40
PRIOR, CURRENT, ATTEMPT = "39160050001", "39160050002", 2
RUN_PATH = "/repos/" + gate.REPOSITORY + "/actions/runs/" + PRIOR
CURRENT_PATH = "/repos/" + gate.REPOSITORY + "/actions/runs/" + CURRENT
WORKFLOW = "/repos/" + gate.REPOSITORY + "/actions/workflows/" + gate.WORKFLOW_FILE
JOBS = RUN_PATH + "/attempts/2/jobs?per_page=100&page=1"
ARTIFACTS = RUN_PATH + "/artifacts?per_page=100&page=1"


def run_metadata():
    repository = dict(id=42, full_name=gate.REPOSITORY, fork=False)
    return dict(id=int(PRIOR), head_sha=SHA, event="push",
                head_branch="codex/ynx-pq-perf-integration", status="completed",
                conclusion="success", path=gate.WORKFLOW_PATH, workflow_id=73,
                run_attempt=ATTEMPT, repository=repository,
                head_repository=copy.deepcopy(repository))


def job_metadata(name, identifier):
    return dict(id=identifier, name=name, run_id=int(PRIOR), run_attempt=ATTEMPT,
                head_sha=SHA, run_url=gate.API + RUN_PATH,
                status="completed", conclusion="success")


def api_fixture():
    current = run_metadata()
    current.update(id=int(CURRENT), event="workflow_dispatch", status="in_progress", conclusion=None,
                   run_started_at="2026-10-19T02:03:04Z")
    return {RUN_PATH: run_metadata(), WORKFLOW: dict(id=73, path=gate.WORKFLOW_PATH),
            CURRENT_PATH: current,
            JOBS: dict(total_count=4, jobs=[job_metadata("focused-go", 100),
                                         job_metadata("proof-verifier-macos", 101), job_metadata("protocol-delivery", 103),
                                         dict(id=102, name="verify", status="completed", conclusion="skipped")])}


def fresh_api_fixture():
    fixture = api_fixture()
    fixture[ARTIFACTS] = dict(total_count=1, artifacts=[dict(id=700,
        name="ynx-pq-fresh-paired-business-build-" + SHA + "-" + PRIOR + "-2",
        expired=False, size_in_bytes=81040562, digest="sha256:" + "d" * 64,
        workflow_run=dict(id=int(PRIOR), head_sha=SHA, head_branch=fixture[RUN_PATH]["head_branch"],
                          repository_id=42, head_repository_id=42))])
    return fixture


class NormalCIMetadataControls(unittest.TestCase):
    def validate(self, fixture=None, **inputs):
        fixture = api_fixture() if fixture is None else fixture
        calls = []

        def fetch(path):
            calls.append(path)
            if path not in fixture:
                self.fail("validator requested an unexpected endpoint")
            return copy.deepcopy(fixture[path])

        options = {} if "context" not in inputs else dict(context=inputs["context"])
        result = gate.validate_normal_ci(inputs.get("repo", gate.REPOSITORY),
                                         inputs.get("candidate", SHA),
                                         inputs.get("normal", PRIOR), inputs.get("current", CURRENT), fetch, **options)
        return result, calls

    def test_fresh_explicit_closed_context_reuses_exact_success_and_original_artifact_only(self):
        fixture = fresh_api_fixture()
        result, calls = self.validate(fixture, context=dict(profile=gate.FRESH_PROFILE))
        self.assertEqual(calls, [RUN_PATH, WORKFLOW, CURRENT_PATH, JOBS, ARTIFACTS, RUN_PATH, CURRENT_PATH])
        self.assertEqual(result["version"], "YNX-PQ-FRESH-NORMAL-CI/v1")
        self.assertEqual(result["context"], dict(profile="consensus-fresh-paired-business-v1",
            performanceClientCommit="70e7e450997a0ae77dbad5a8be3682f482c6ddd8", performanceClientTree="4866cc3924c060eb6a29939915d39b1c5c625607"))
        self.assertEqual(result["artifact"], dict(artifactId="700", name=fixture[ARTIFACTS]["artifacts"][0]["name"], archiveBytes=81040562, archiveSHA256="d" * 64))
        self.assertEqual(result["currentRunStartedAt"], "2026-10-19T02:03:04Z")
        self.assertEqual(set(result["jobs"]), set(gate.REQUIRED_JOBS))
        self.assertFalse(result["nodeStartAuthorized"])
        self.assertFalse(result["publicDeployment"])
        fixture[RUN_PATH]["head_branch"] = "main"
        fixture[ARTIFACTS]["artifacts"][0]["workflow_run"]["head_branch"] = "main"
        fixture[CURRENT_PATH]["head_branch"] = "codex/ynx-pq-remote-" + SHA[:9]
        self.validate(fixture, context=dict(profile=gate.FRESH_PROFILE))
        with self.assertRaises(gate.NormalCIError):
            self.validate(fixture)  # The old remote branch contract is unchanged.

    def test_fresh_bad_context_or_branch_is_never_a_command_or_resource_grant(self):
        for context in ({}, True, [], "consensus-fresh-paired-business-v1",
                        dict(profile="consensus-signed-business-v1"),
                        dict(profile=gate.FRESH_PROFILE, activeMs=120000),
                        dict(profile=gate.FRESH_PROFILE, command=["node"]),
                        dict(profile=gate.FRESH_PROFILE, nodeStartAuthorized=True)):
            with self.subTest(context=context), self.assertRaises(gate.NormalCIError):
                gate.validate_normal_ci(gate.REPOSITORY, SHA, PRIOR, CURRENT,
                    lambda _path: self.fail("bad context reached API"), context=context)
        for branch in (None, [], "other", "codex/ynx-pq-remote-" + "b" * 9, "refs/heads/main"):
            fixture = fresh_api_fixture(); fixture[CURRENT_PATH]["head_branch"] = branch
            with self.subTest(branch=branch), self.assertRaises(gate.NormalCIError):
                self.validate(fixture, context=dict(profile=gate.FRESH_PROFILE))

    def test_fresh_artifact_rejects_other_attempt_source_expiry_duplicate_or_unbounded_zip(self):
        changes = [("expired", True), ("size_in_bytes", 0), ("size_in_bytes", True),
                   ("size_in_bytes", (256 << 20) + 1), ("digest", "sha256:" + "0" * 64),
                   ("digest", "sha256:" + "D" * 64), ("digest", "not-a-digest"),
                   ("name", "ynx-pq-fresh-paired-business-build-" + SHA + "-" + PRIOR + "-1")]
        for key, value in changes:
            fixture = fresh_api_fixture(); fixture[ARTIFACTS]["artifacts"][0][key] = value
            with self.subTest(key=key, value=value), self.assertRaises(gate.NormalCIError):
                self.validate(fixture, context=dict(profile=gate.FRESH_PROFILE))
        for key, value in (("id", int(CURRENT)), ("id", PRIOR), ("id", True),
                           ("head_sha", "b" * 40), ("head_branch", "other"),
                           ("repository_id", 999), ("head_repository_id", 999)):
            fixture = fresh_api_fixture(); fixture[ARTIFACTS]["artifacts"][0]["workflow_run"][key] = value
            with self.subTest(owner_field=key), self.assertRaises(gate.NormalCIError):
                self.validate(fixture, context=dict(profile=gate.FRESH_PROFILE))
        for key in fresh_api_fixture()[ARTIFACTS]["artifacts"][0]:
            fixture = fresh_api_fixture(); del fixture[ARTIFACTS]["artifacts"][0][key]
            with self.subTest(missing=key), self.assertRaises(gate.NormalCIError):
                self.validate(fixture, context=dict(profile=gate.FRESH_PROFILE))
        fixture = fresh_api_fixture()
        second = copy.deepcopy(fixture[ARTIFACTS]["artifacts"][0]); second["id"] = 701
        fixture[ARTIFACTS] = dict(total_count=2, artifacts=[fixture[ARTIFACTS]["artifacts"][0], second])
        with self.assertRaises(gate.NormalCIError):
            self.validate(fixture, context=dict(profile=gate.FRESH_PROFILE))
        fixture[ARTIFACTS] = dict(total_count=1, artifacts=[])
        with self.assertRaises(gate.NormalCIError):
            self.validate(fixture, context=dict(profile=gate.FRESH_PROFILE))

    def test_exact_completed_normal_push_and_latest_attempt_are_data_only(self):
        result, calls = self.validate()
        self.assertEqual(calls, [RUN_PATH, WORKFLOW, CURRENT_PATH, JOBS, RUN_PATH, CURRENT_PATH])
        self.assertEqual(set(result), {"version", "classification", "source", "repo", "candidateSha",
                         "normalRunId", "currentRunId", "currentRunStartedAt", "normalRunAttempt", "workflowPath", "normalBranch",
                         "jobs", "normalCIReusable", "nodeStartAuthorized", "publicDeployment"})
        self.assertEqual(gate.REQUIRED_JOBS, ("focused-go", "protocol-delivery", "proof-verifier-macos"))
        self.assertEqual(result["version"], "YNX-PQ-REMOTE-NORMAL-CI/v1")
        self.assertEqual(result["jobs"], {"focused-go": "100", "protocol-delivery": "103", "proof-verifier-macos": "101"})
        self.assertEqual(result["normalRunAttempt"], "2")
        self.assertEqual(result["currentRunStartedAt"], "2026-10-19T02:03:04Z")
        self.assertTrue(result["normalCIReusable"])
        self.assertFalse(result["nodeStartAuthorized"])
        self.assertFalse(result["publicDeployment"])

    def test_input_identity_rejects_before_any_fetch(self):
        for inputs in [dict(repo="other/YNX-Chain"), dict(repo="jiahaoalbus/YNX-Chain"),
                       dict(candidate="0" * 40), dict(candidate="A" * 40), dict(candidate="a" * 39),
                       dict(candidate="a" * 40 + "\n"), dict(candidate=None),
                       dict(normal=CURRENT), dict(normal=""), dict(normal="01"), dict(normal="1e3"),
                       dict(normal="+1"), dict(normal="1/attempts/2"), dict(normal=1),
                       dict(current="0"), dict(current=" 7"), dict(current="7\n"),
                       dict(current="1" * 21)]:
            with self.subTest(inputs=inputs), self.assertRaises(gate.NormalCIError):
                gate.validate_normal_ci(inputs.get("repo", gate.REPOSITORY), inputs.get("candidate", SHA),
                                        inputs.get("normal", PRIOR), inputs.get("current", CURRENT),
                                        lambda _path: self.fail("invalid input reached fetch"))

    def test_run_source_workflow_branch_fork_status_and_field_types_fail_closed(self):
        mutations = [("id", int(CURRENT)), ("id", PRIOR), ("id", True),
                     ("head_sha", "b" * 40), ("event", "workflow_dispatch"), ("event", "pull_request"),
                     ("head_branch", "codex/ynx-pq-remote-" + SHA[:9]), ("head_branch", "main"),
                     ("head_branch", "refs/heads/codex/ynx-pq-perf-integration"), ("head_branch", []),
                     ("path", ".github/workflows/other.yml"), ("workflow_id", True),
                     ("run_attempt", 0), ("run_attempt", "2"), ("run_attempt", True),
                     ("status", "in_progress"), ("status", "queued"),
                     ("conclusion", "failure"), ("conclusion", "cancelled"),
                     ("conclusion", "skipped"), ("conclusion", None)]
        for key, value in mutations:
            with self.subTest(key=key, value=value):
                fixture = api_fixture()
                fixture[RUN_PATH][key] = value
                with self.assertRaises(gate.NormalCIError):
                    self.validate(fixture)
        for key in run_metadata():
            with self.subTest(missing=key):
                fixture = api_fixture()
                del fixture[RUN_PATH][key]
                with self.assertRaises(gate.NormalCIError):
                    self.validate(fixture)
        for field in ("repository", "head_repository"):
            for key, value in (("full_name", "attacker/YNX-Chain"), ("fork", True), ("fork", "false"), ("id", 999)):
                with self.subTest(field=field, key=key):
                    fixture = api_fixture()
                    fixture[RUN_PATH][field][key] = value
                    with self.assertRaises(gate.NormalCIError):
                        self.validate(fixture)

    def test_workflow_metadata_is_independently_matched(self):
        for metadata in ({}, {"id": 74, "path": gate.WORKFLOW_PATH},
                         {"id": 73, "path": ".github/workflows/other.yml"},
                         {"id": "73", "path": gate.WORKFLOW_PATH}, []):
            fixture = api_fixture()
            fixture[WORKFLOW] = metadata
            with self.subTest(metadata=metadata), self.assertRaises(gate.NormalCIError):
                self.validate(fixture)

    def test_current_run_requires_actual_active_same_source_dispatch_and_canonical_server_start(self):
        for key, value in (("id", int(PRIOR)), ("id", CURRENT), ("id", True),
                           ("head_sha", "b" * 40), ("event", "push"), ("status", "queued"),
                           ("status", "completed"), ("conclusion", "success"),
                           ("workflow_id", 74), ("workflow_id", "73"), ("run_attempt", 0),
                           ("path", ".github/workflows/other.yml"),
                           ("run_started_at", ""), ("run_started_at", None),
                           ("run_started_at", "2026-10-19T02:03:04+00:00"),
                           ("run_started_at", "2026-10-19T02:03:04.000Z"),
                           ("run_started_at", "2026-02-30T02:03:04Z"),
                           ("run_started_at", "2026-10-19T24:03:04Z"),
                           ("run_started_at", "2026-10-19T02:03:04Z\n")):
            fixture = api_fixture()
            fixture[CURRENT_PATH][key] = value
            with self.subTest(key=key, value=value), self.assertRaises(gate.NormalCIError):
                self.validate(fixture)
        for key in ("id", "head_sha", "event", "status", "conclusion", "workflow_id", "path",
                    "run_attempt", "repository", "head_repository", "run_started_at"):
            fixture = api_fixture()
            del fixture[CURRENT_PATH][key]
            with self.subTest(missing=key), self.assertRaises(gate.NormalCIError):
                self.validate(fixture)
        fixture = api_fixture()
        fixture[CURRENT_PATH]["head_repository"]["fork"] = True
        with self.assertRaises(gate.NormalCIError):
            self.validate(fixture)

    def test_required_jobs_reject_missing_duplicate_failed_skipped_pending_and_mixed_identity(self):
        for index in (0, 1, 2):
            for key, value in (("run_id", int(CURRENT)), ("run_id", PRIOR), ("run_id", True),
                               ("head_sha", "b" * 40), ("run_attempt", 1), ("run_attempt", "2"),
                               ("run_url", "https://evil.invalid/token"),
                               ("status", "in_progress"), ("status", "queued"),
                               ("conclusion", "failure"), ("conclusion", "cancelled"),
                               ("conclusion", "skipped"), ("conclusion", None),
                               ("name", "focused-go / synthetic")):
                fixture = api_fixture()
                fixture[JOBS]["jobs"][index][key] = value
                with self.subTest(index=index, key=key, value=value), self.assertRaises(gate.NormalCIError):
                    self.validate(fixture)
            for key in job_metadata("focused-go", 100):
                fixture = api_fixture()
                del fixture[JOBS]["jobs"][index][key]
                with self.subTest(index=index, missing=key), self.assertRaises(gate.NormalCIError):
                    self.validate(fixture)
            fixture = api_fixture()
            del fixture[JOBS]["jobs"][index]
            fixture[JOBS]["total_count"] -= 1
            with self.subTest(missing_job=index), self.assertRaises(gate.NormalCIError):
                self.validate(fixture)
            fixture = api_fixture()
            extra = copy.deepcopy(fixture[JOBS]["jobs"][index])
            extra["id"] = 200
            fixture[JOBS]["jobs"].append(extra)
            fixture[JOBS]["total_count"] += 1
            with self.subTest(duplicate_job=index), self.assertRaises(gate.NormalCIError):
                self.validate(fixture)
        fixture = api_fixture()
        fixture[JOBS]["jobs"][1]["id"] = 100
        with self.assertRaises(gate.NormalCIError):
            self.validate(fixture)

    def test_pagination_is_complete_bounded_and_fixed_to_original_attempt(self):
        fixture = api_fixture()
        rows = fixture[JOBS]["jobs"]
        rows.extend(dict(id=1000+i, name="unrelated-"+str(i)) for i in range(101 - len(rows)))
        fixture[JOBS] = dict(total_count=101, jobs=rows[:100])
        next_page = JOBS[:-1] + "2"
        fixture[next_page] = dict(total_count=101, jobs=rows[100:])
        _, calls = self.validate(fixture)
        self.assertEqual(calls, [RUN_PATH, WORKFLOW, CURRENT_PATH, JOBS, next_page, RUN_PATH, CURRENT_PATH])
        for response in ({"total_count": 301, "jobs": []}, {"total_count": True, "jobs": []},
                         {"total_count": 0, "jobs": []}, {"total_count": 3, "jobs": []},
                         {"jobs": []}, {"total_count": 3, "jobs": None}):
            broken = api_fixture()
            broken[JOBS] = response
            with self.subTest(response=response), self.assertRaises(gate.NormalCIError):
                self.validate(broken)
        fixture[next_page]["total_count"] = 102
        with self.assertRaises(gate.NormalCIError):
            self.validate(fixture)

    def test_rerun_or_status_change_during_read_is_refused(self):
        for key, value in (("run_attempt", 3), ("status", "in_progress"),
                           ("conclusion", "cancelled"), ("head_sha", "b" * 40)):
            fixture = api_fixture()
            reads = 0

            def fetch(path):
                nonlocal reads
                result = copy.deepcopy(fixture[path])
                if path == RUN_PATH:
                    reads += 1
                    if reads == 2:
                        result[key] = value
                return result

            with self.subTest(key=key), self.assertRaises(gate.NormalCIError):
                gate.validate_normal_ci(gate.REPOSITORY, SHA, PRIOR, CURRENT, fetch)

    def test_current_attempt_start_or_status_race_does_not_replace_the_server_deadline(self):
        for key, value in (("run_attempt", 3), ("run_started_at", "2026-10-19T02:03:05Z"),
                           ("status", "completed")):
            fixture = api_fixture()
            reads = 0

            def fetch(path):
                nonlocal reads
                result = copy.deepcopy(fixture[path])
                if path == CURRENT_PATH:
                    reads += 1
                    if reads == 2:
                        result[key] = value
                return result

            with self.subTest(key=key), self.assertRaises(gate.NormalCIError):
                gate.validate_normal_ci(gate.REPOSITORY, SHA, PRIOR, CURRENT, fetch)


class Response:
    def __init__(self, raw=b"{}", status=200, url=None, headers=None):
        self.raw, self.status = raw, status
        self.url = url or gate.API + RUN_PATH
        self.headers = {} if headers is None else headers
        self.amount = None

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def geturl(self):
        return self.url

    def read(self, amount):
        self.amount = amount
        return self.raw[:amount]


class NormalCITransportControls(unittest.TestCase):
    def fetch_with(self, response):
        opener = Mock()
        opener.open.return_value = response
        with patch.object(gate.urllib.request, "build_opener", return_value=opener):
            fetch = gate.github_fetcher("synthetic-token-not-a-credential")
        return fetch, opener

    def test_fixed_https_get_and_bounded_read_only_token_header(self):
        response = Response()
        fetch, opener = self.fetch_with(response)
        self.assertEqual(fetch(RUN_PATH), {})
        request = opener.open.call_args.args[0]
        self.assertEqual(request.full_url, gate.API + RUN_PATH)
        self.assertEqual(request.get_method(), "GET")
        self.assertEqual(request.get_header("Authorization"), "Bearer synthetic-token-not-a-credential")
        self.assertIsNone(request.data)
        self.assertEqual(opener.open.call_args.kwargs["timeout"], gate.REQUEST_TIMEOUT_SECONDS)
        self.assertEqual(response.amount, gate.MAX_RESPONSE_BYTES + 1)

    def test_untrusted_paths_urls_redirects_oversize_and_invalid_json_fail_closed(self):
        fetch, opener = self.fetch_with(Response())
        for path in ("https://evil.invalid/", "//evil.invalid/", RUN_PATH+"/logs", RUN_PATH+"?token=x",
                     RUN_PATH+"/attempts/2/jobs?per_page=100&page=4", RUN_PATH+"#fragment",
                     "/repos/attacker/YNX-Chain/actions/runs/1"):
            with self.subTest(path=path), self.assertRaises(gate.NormalCIError):
                fetch(path)
        opener.open.assert_not_called()
        for response in (Response(status=302), Response(url="https://evil.invalid/"),
                         Response(headers={"Content-Length": str(gate.MAX_RESPONSE_BYTES+1)}),
                         Response(headers={"Content-Length": "invalid"}),
                         Response(raw=b"x"*(gate.MAX_RESPONSE_BYTES+1)), Response(raw=b"not json"),
                         Response(raw=b'{"id":1,"id":1}'), Response(raw=b'{"id":NaN}'),
                         Response(raw=b"\xff")):
            fetch, _ = self.fetch_with(response)
            with self.subTest(response=response), self.assertRaises(gate.NormalCIError):
                fetch(RUN_PATH)
        with self.assertRaises(gate.NormalCIError):
            gate.NoRedirect().redirect_request(None, None, 302, "", {}, "https://evil.invalid/")

    def test_missing_token_deadline_and_transport_error_are_inert_and_do_not_leak(self):
        for token in (None, "", "contains\nnewline", "contains space"):
            with self.subTest(token=token), self.assertRaises(gate.NormalCIError):
                gate.github_fetcher(token)
        fetch, opener = self.fetch_with(Response())
        with patch.object(gate.time, "monotonic", return_value=float("inf")), self.assertRaises(gate.NormalCIError):
            fetch(RUN_PATH)
        opener.open.assert_not_called()
        fetch, opener = self.fetch_with(Response())
        opener.open.side_effect = OSError("synthetic-token-not-a-credential PRIVATE diagnostic")
        with self.assertRaisesRegex(gate.NormalCIError, "^api_read_failed$"):
            fetch(RUN_PATH)

    def test_cli_success_and_failure_use_production_validator_without_token_output(self):
        fixture = api_fixture()
        args = ["--repo", gate.REPOSITORY, "--candidate", SHA,
                "--normal-run-id", PRIOR, "--current-run-id", CURRENT]
        with patch.object(gate, "github_fetcher", return_value=lambda path: copy.deepcopy(fixture[path])), \
                contextlib.redirect_stdout(io.StringIO()) as output:
            self.assertEqual(gate.main(args), 0)
        self.assertTrue(json.loads(output.getvalue())["normalCIReusable"])
        with patch.object(gate, "github_fetcher", side_effect=gate.NormalCIError("github_token_unavailable")), \
                contextlib.redirect_stdout(io.StringIO()) as output, contextlib.redirect_stderr(io.StringIO()) as errors:
            self.assertEqual(gate.main(args), 1)
        self.assertEqual(output.getvalue(), "")
        self.assertEqual(errors.getvalue(), "YNX_REMOTE_NORMAL_CI_REJECTED: github_token_unavailable\n")

    def test_fresh_cli_selects_only_the_explicit_context_and_fixed_artifact_endpoint(self):
        fixture = fresh_api_fixture()
        args = ["--repo", gate.REPOSITORY, "--candidate", SHA, "--normal-run-id", PRIOR,
                "--current-run-id", CURRENT, "--profile", "consensus-fresh-paired-business-v1"]
        with patch.object(gate, "github_fetcher", return_value=lambda path: copy.deepcopy(fixture[path])), \
                contextlib.redirect_stdout(io.StringIO()) as output:
            self.assertEqual(gate.main(args), 0)
        self.assertEqual(json.loads(output.getvalue())["artifact"]["artifactId"], "700")
        response = Response(raw=b"{}", url=gate.API + ARTIFACTS)
        fetch, opener = self.fetch_with(response)
        self.assertEqual(fetch(ARTIFACTS), {})
        self.assertEqual(opener.open.call_args.args[0].full_url, gate.API + ARTIFACTS)
        with patch.object(gate, "github_fetcher") as fetcher, contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            gate.main(args[:-1] + ["consensus-signed-business-v1"])
        fetcher.assert_not_called()

    def test_cli_requires_exact_flags_and_does_not_accept_shell_style_or_abbreviations(self):
        args = ["--repo", gate.REPOSITORY, "--candidate", SHA,
                "--normal-run-id", PRIOR, "--current-run-id", CURRENT]
        for invalid in ([], args[:-2], args + ["--execute"], args + ["extra"],
                        ["--rep", gate.REPOSITORY] + args[2:]):
            with self.subTest(args=invalid), patch.object(gate, "github_fetcher") as fetcher, \
                    contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as failure:
                gate.main(invalid)
            self.assertEqual(failure.exception.code, 2)
            fetcher.assert_not_called()


# Fixed pre-split normal commands: source assertions, not execution evidence.
NORMAL_STEP_NAMES = (
    "Verify pure dual-PQ protocol and account authorization",
    "Upload public canonical action vectors from the actual Go codec",
    "Verify forked engine keys and actual consensus objects",
    "Compile forked state and consensus engine without starting nodes",
    "Verify exact-height maintenance stop with real engine commit and cold stores",
    "Reproduce and repair same-directory database ownership without starting nodes",
    "Verify real profile state transition and historical store without starting nodes",
    "Reproduce and repair real Commit and engine checkpoint read ordering",
    "Verify bounded remote signer transport and unchanged legacy protobuf vectors",
    "Verify actual engine signing caller uses committed height key and round context",
    "Measure fresh single and bounded concurrent dual signature paths",
    "Measure actual policy certificate cache consumer cold and warm paths",
    "Install pinned contract build runtime",
    "Verify failed candidate deployment preserves services and signing history",
    "Verify original-state operator transition preserves custody and uncertain attempts",
    "Compile frozen measured production overlay without executing cases",
    "Generate canonical IDE contract fixture",
    "Verify native ledger and HTTP PQ integration",
    "Compile production entry points",
    "Reproduce opaque classic staking refusal with original successful transactions",
    "Reproduce the original missing PQ validator staking entry",
    "Verify complete state bridge and sponsor continuity",
    "Verify original Host source, live lifecycle and delivery persistence",
    "Verify complete large original migration through normal package and cold recovery",
    "Verify normal Host source producer with original signed transaction fixture",
    "Reproduce signed-history overwrite and unsafe rollback callers",
    "Reproduce source-authority initialization coupling and verify independent execution",
    "Reproduce JSON-only signing source and verify real journal recovery",
    "Reproduce atomic-only Comet operator startup and verify normal journal selection",
    "Reproduce Ethereum mutable-lot provenance counterexamples and verify cold recovery",
    "Reproduce historical AA policy counterexamples against the original state validator",
    "Reproduce source evidence rehash counterexamples and verify original-label coverage",
    "Verify Whole BFT gateway and native container readback",
    "Upload only public classic staking originals and actual HTTP interoperability fixture",
    "Verify existing Chain readback and recovery after protocol integration",
    "Verify existing Chain SDK after protocol integration",
    "Emit application-backed public Wallet HTTP fixture",
    "Upload only public Wallet HTTP fixture",
    "Verify shared Wallet policy and Chain payment authorization regressions",
    "Reproduce private verifier process-exit telemetry counterexample",
    "Verify operator checkpoint format and original read-lock admission",
    "Build and pin normal signer process binaries without running them",
    "Run the separately authorized normal remote signer process",
    "Preserve only public remote process receipt",
    "Checkout fixed repaired performance client",
    "Verify fixed segmented client integration with original assertions",
    "Emit public inverse interop fixture",
    "Upload public signature fixture",
    "Build fixed-source offline migration validation tools",
    "Upload public offline migration validation tools",
    "Build public Linux runtime candidate without starting services",
    "Verify original candidate delivery with pinned archive permissions",
    "Verify normal single-App operator package and original deployment caller",
    "Upload only public operator inputs and normal CLI receipt",
    "Verify original public cutover caller preserves independent operator and runtime pins",
    "Verify original cutover transaction and registration continuation",
    "Verify normal proof CLI with exact public interoperability fixture",
    "Verify normal transaction proof CLI with exact public two-header fixture",
    "Verify stopped-source publication and original Host ABI through normal binaries",
    "Upload only public Host delivery and normal CLI receipt",
    "Upload only public transaction proof fixture and normal CLI receipt",
    "Upload only public consensus proof fixture and normal CLI receipt",
    "Upload only public Linux runtime candidate",
)


def workflow_steps(raw, name="focused-go"):
    """Exact indentation/source contract only; not a YAML/GitHub scheduler."""
    matches = re.findall(r"(?ms)^  " + re.escape(name) + r":\n(.*?)(?=^  [a-z][a-z0-9-]*:\n|\Z)", raw)
    if len(matches) != 1:
        raise AssertionError("one actual named job required")
    job = matches[0]
    chunks = re.split(r"(?m)(?=^      - (?:name:|uses:))", job)
    return job, chunks[1:]


PRODUCT_DEVICE_CORE_TESTS = (
    "TestProductDeviceRegistrationActualANDAndPurposeIsolation",
    "TestProductDeviceRegistrationPreflightAndBorrowedPair",
    "TestProductDeviceRegistrationRetainsOriginalAndFirstFailure",
    "TestProductDeviceRegistrationNullBridgeAndMemoryBounds",
    "TestProductDeviceChallengeActualANDWithSeparateAccountPair",
    "TestProductDeviceChallengeRejectsChangedTupleAndTime",
    "TestProductDeviceChallengeRetainsOriginalAndFirstFailure",
    "TestProductDeviceChallengeNullBridge",
)

ACCOUNT_MIGRATION_CORE_TESTS = (
    "TestAccountMigrationCABIPUBLICOriginalWholeAndBothSignatures",
    "TestAccountMigrationCABIPUBLICPreflightNoPrivateInput",
    "TestAccountMigrationCABIPUBLICCurrentPQNoLegacyFallback",
    "TestAccountMigrationCABIPUBLICOwnedPlanAndWrongPrivatePair",
    "TestAccountMigrationCABIPUBLICBridgeLayoutAndCall",
    "TestAccountMigrationCABIPUBLICSecretPublicAliasBoundary",
)

PENDING_QUERY_CORE_TESTS = ('TestPendingOriginalQueryPUBLICExactFrameAndBodyDigest', 'TestPendingOriginalQueryPUBLICRejectsSubstitutionAndSessionFields', 'TestPendingOriginalQueryCABIPUBLICPreflightBeforePrivateRead', 'TestPendingOriginalQueryCABIPUBLICActualANDAndTypedBridge', 'TestPendingOriginalQueryCABIPUBLICSecretPublicAliasBoundary')

CURRENT_MIGRATION_AUTHORIZATION_CORE_TESTS = (
    'TestCurrentMigrationCABIPUBLICDualAuthorizationAndIndependentPossession',
    'TestCurrentMigrationCABIPUBLICPreflightBeforePrivateRead',
    'TestCurrentMigrationCABIPUBLICOwnedPlanCleanupAndKeySeparation',
    'TestCurrentMigrationCABIPUBLICActualCGOBridge',
    'TestCurrentMigrationCABIPUBLICSecretPublicAliasBoundary',
)

PRODUCT_DEVICE_CODEC_TESTS = (
    "TestProductSessionDeviceV4FixedE5AndDistinctAccountPair",
    "TestProductSessionDeviceV4CanonicalOriginalsRejectAliases",
    "TestProductSessionDeviceV4Registration20Values",
    "TestProductSessionDeviceV4Challenge26AndAccountTuple",
    "TestProductSessionDeviceV4URLAndPlatformContracts",
    "TestProductSessionDeviceV4BindingBoundsAndDetachment",
    "TestProductSessionDeviceV4MemberN1AndActualAND",
)

STATE_MATH_REQUIRED_TESTS = (
    "TestPQInitialHistoryCacheReusesMathAndKeepsColdRestoreAndStateHash",
    "TestPQInitialHistoryCacheRejectsMutationsInOriginalOrderAndOnCold",
    "TestPQInitialHistoryCacheSeparatesBootstrapAtSameNativeGenesis",
    "TestPQNetworkFreshProposalActualDelegateFinalBlockAndOwnedTiming",
    "TestPQNetworkFreshProposalLogBindsVerifiedCallbackAndMissingReplicas",
    "TestPQNetworkFreshPipelineStartsOriginalReadbackBeforeLastOffer",
    "TestPQNetworkFreshPipelineReadinessNeverReoffersAndCancelsBothWaitSets",
    "TestPQNetworkFreshPipelineKeepsBothOriginalFourSlotBounds",
    "TestPQNetworkBusinessHostInputReusesExactBytesWithoutRewriting",
    "TestPQNetworkBusinessHostInputKeepsDifferentCheckpointsAndFullValidation",
    "TestPQNetworkBusinessHostInputRejectsChangedAliasedAndUnknownFiles",
    "TestPQNetworkFreshInclusionScanSkipsOnlyPreviouslySearchedHistory",
    "TestPQNetworkFreshInclusionScanRetainsMissingHeightAndIndependentPayloads",
    "TestPQNetworkFreshInclusionScanRejectsInvalidInputsAndWaitsForNewTip",
    "TestPQHistoryMathCacheOwnedReplayCommitAndColdRestart",
    "TestPQHistoryMathCacheWarmDynamicRejectionsMatchCold",
    "TestValidatorRegistryMathCacheOwnedHitsPreserveOriginalStateAndHash",
    "TestValidatorRegistryMathCacheWarmHitsNeverAuthorizeChangedRegistry",
    "TestValidatorRegistryMathCacheColdRestartReverifiesWithIndependentOwner",
    "TestValidatorRegistryMathCacheOwnedSnapshotsRetainWitnessAndDynamicChecks",
    "TestValidatorRegistryMathCacheApplicationAndOwnedFileSnapshotsReuseOnlyMath",
    "TestPQNetworkBusinessHostPreparationReturnsErrorsWithoutGoexit",
    "TestPQNetworkBusinessHostPreparationUsesOwnedMathAndKeepsColdValidation",
    "TestPQNetworkBusinessHostPreparationCancellationStopsBeforeCapture",
    "TestPQNetworkFreshHostPreparationDoesNotBlockOriginalPacedOffers",
    "TestPQNetworkFreshHostPreparationRetainsFourSlotsAndDetachedInputs",
    "TestPQNetworkFreshHostPreparationPreservesErrorsAndPipelineCancellation",
    "TestPQNetworkFreshHostPreparationRejectsInvalidTargetsAndJoinsGoexit",
    "TestPQNetworkFreshHostPreparationProgressKeepsAllMeasuredStagesAndOriginalBudget",
    "TestPQNetworkFreshHostPreparationYieldsBetweenReadinessProbes",
    "TestPQEngineCheckpointValidationOwnedReadAndColdAuthority",
    "TestPQEngineCheckpointValidationResealedLedgerAndCoordinates",
    "TestPQEngineCheckpointValidationOriginalReadbackAndClose",
    "TestPQEngineCheckpointValidationKeepsIndependentSchedulePin",
    "TestPQNetworkFreshSuccessorTipsWaitWithoutPayloadProbe",
    "TestPQNetworkFreshSuccessorTipsStillRequireOriginalPayloadAndValidation",
    "TestPQNetworkFreshSuccessorTipsKeepErrorsSourcesAndSnapshots",
    "TestPQNetworkFreshSuccessorTipsBoundariesAndIndependentCalls",
    "TestABCIPQEnvelopeEncodingDifferential",
    "TestABCIPQEnvelopeEncodingRandomDifferential",
)


def assert_native_cabi_workflow_contract(raw):
    """Closed source contract; actual C/Go execution remains the native job."""
    job, steps = workflow_steps(raw, "artifact-release-cabi")

    def need(condition):
        if not condition:
            raise AssertionError("native C-ABI normal-push source contract changed; no execution claim")

    push = ("github.event_name == 'push' && (github.ref == 'refs/heads/main' || github.ref == 'refs/heads/codex/ynx-pq-public-upgrade' || "
            "github.ref == 'refs/heads/codex/ynx-pq-perf-integration')")
    header = ("    if: " + push + "\n    strategy:\n      fail-fast: false\n      matrix:\n"
              "        runner: [ubuntu-24.04, macos-15]\n    runs-on: ${{ matrix.runner }}\n"
              "    timeout-minutes: 18\n    env:\n      GOMAXPROCS: '2'\n      GOGC: '50'\n"
              "      GOMEMLIMIT: '1536MiB'\n      CGO_ENABLED: '1'\n      GOFLAGS: '-p=1 -trimpath'\n"
              "      GOPROXY: https://proxy.golang.org\n      GOSUMDB: sum.golang.org\n"
              "      GOTOOLCHAIN: local\n      YNX_NATIVE_MATRIX_RUNNER: ${{ matrix.runner }}\n"
              "      MACOSX_DEPLOYMENT_TARGET: '13.0'\n")
    need(job.split("    steps:\n", 1)[0] == header and "continue-on-error:" not in job)
    push_source = raw.split("  pull_request:\n", 1)[0]
    for leaf in ("cmd/**", "scripts/fixtures/verify-artifact-release-cabi/**",
                 "scripts/verify/artifact-release-cabi-check.sh",
                 "scripts/fixtures/verify-transaction-batch-cabi/**",
                 "scripts/verify/transaction-batch-cabi-check.sh",
                 "scripts/fixtures/verify-account-initial-cabi/**",
                 "scripts/verify/account-initial-cabi-check.sh",
                 "scripts/fixtures/verify-publisher-registration-cabi/**",
                 "scripts/verify/publisher-registration-cabi-check.sh",
                 "scripts/fixtures/verify-product-session-http-cabi/**",
                 "scripts/verify/product-session-http-cabi-check.sh",
                 "scripts/fixtures/verify-pending-original-query-cabi/**",
                 "scripts/verify/pending-original-query-cabi-check.sh",
                 "scripts/fixtures/verify-registered-n1-cabi/**",
                 "scripts/verify/registered-n1-verify-cabi-check.sh",
                 "scripts/ops/test_registered_n1_verify_cabi_supply.py",
                 "scripts/fixtures/verify-product-device-v4-cabi/**",
                 "scripts/verify/product-device-v4-cabi-check.sh",
                 "scripts/fixtures/verify-project-control-cabi/**",
                 "scripts/verify/project-control-cabi-check.sh",
                 "scripts/verify/seal-project-control-cabi.py"):
        need(push_source.count("      - '" + leaf + "'\n") == 1)
    names = ("Checkout exact Native callee and independent caller source",
             "Install the original pinned Go toolchain",
             "Verify fixed Native key and output cleanup behavior",
             "Execute actual C ABI and independently verify both signatures",
             "Verify the executed original Main arm64 target",
             "Install pinned contract runtime for Darwin migration callers",
             "Prepare same-source compiled contracts for Darwin migration callers",
             "Verify complete Darwin migration package CLI against original contract inputs",
             "Seal only native library public outputs and exact compile inputs",
             "Upload only public native host archive header and evidence",
             "Upload only public Main arm64 archive header and executed target evidence",
             "Verify fixed CONTROL key lifecycle and actual C ABI dual signatures",
             "Seal only executed CONTROL archive and fixed public inputs",
             "Upload only public fixed CONTROL native archive header and evidence")
    lines = lambda step: [line for line in step.splitlines() if line.strip()]
    data_names = ("Install the original pinned operator DATA test runtime",
                  "Verify original operator runtime preparation on the actual platform")
    wallet_names = ("Execute Wallet transaction ABI from the same native archive",
                    "Execute initial-account ABI from the same native archive")
    publisher_names = ("Execute fixed publisher generation and both registration proofs from the same archive",
                       "Seal the same executed archive with dedicated publisher public evidence",
                       "Upload only public publisher archive headers and real native evidence")
    device_http_name = "Execute fixed device HTTP proof ABI from the same native archive"
    pending_query_name = "Execute pending original query ABI from the same native archive"
    registered_names = ("Verify registered N1 public supply controls",
                        "Execute registered N1 verifier from the same sealed native archive",
                        "Upload only public registered N1 verifier and actual native evidence")
    product_device_names = ("Execute both fixed product device C ABIs from the same sealed native archive",
                            "Upload only public fixed product device headers archive and executed evidence")
    creator_names = ("Execute the fixed device creator from the same sealed native archive",
                     "Upload only the public device creator archive header and actual evidence")
    new_core_name = "Qualify device creator and invoice execution from the original full core suite"
    invoice_name = "Execute invoice actions through the existing Wallet transaction C ABI"
    invoice_upload = "Upload only the actual invoice C ABI public result"
    e11_names = ("Execute fixed E11 V2 from the same native archive and seal its own supply",
                 "Upload only fixed E11 V2 archive headers and actual public evidence")
    v5_names = ("Execute fixed binary HTTP V5 from the same native archive",
                "Upload only fixed binary HTTP V5 archive and actual public evidence")
    account_auth_names = ('Execute original Auth account client against the Go producer on Mac', 'Retain only public original Auth account joint evidence')
    ordered_names = (names[:1] + data_names + names[1:3] + (new_core_name,) + names[3:4] + wallet_names + (invoice_name, invoice_upload) + publisher_names[:1]
                     + (device_http_name, pending_query_name)
                     + names[4:5] + account_auth_names + names[5:9] + registered_names + product_device_names + creator_names + e11_names + v5_names + publisher_names[1:] + names[9:])
    need(len(steps) == len(ordered_names) == 39)
    need(all(step.startswith("      - name: " + name + "\n") for step, name in zip(steps, ordered_names)))
    named = {name: step for name, step in zip(ordered_names, steps)}
    # The original Auth client consumes the already executed Source18 archive.
    # Keep both Darwin-only steps closed: no extra build, skipped call, changed
    # deadline, substituted archive or expanded PUBLIC output can qualify them.
    need(lines(named[account_auth_names[0]]) == lines(r"""      - name: Execute original Auth account client against the Go producer on Mac
        id: accountauthinterop
        if: matrix.runner == 'macos-15'
        timeout-minutes: 4
        run: |
          set -euo pipefail
          umask 077
          python3 -B - <<'PY_ACCOUNT_AUTH'
          import hashlib, json, os, signal, subprocess, sys, time
          from pathlib import Path
          started = time.monotonic()
          deadline = started + 205
          root = Path(os.environ['RUNNER_TEMP'])
          case = root / 'ynx-account-auth-interop'
          case.mkdir(mode=0o700)
          archive = root / 'ynx-artifact-release-cabi/libynx_artifact_release.a'
          record = {'archiveBuilt': False, 'normalProtectedHost': False, 'RootAdmission': False,
                    'SourceAdmission': False, 'NativeReceipt': False, 'linuxQualified': False,
                    'jointQualification': 'see original strict RESULT.json only',
                    'sourceCommit': os.environ['GITHUB_SHA'], 'timedOut': False}
          process = None
          code = 1
          try:
              if sys.platform != 'darwin':
                  raise RuntimeError('original Auth PUBLIC platform body requires Darwin')
              if not archive.is_file() or not 0 < archive.stat().st_size <= 134217728:
                  raise RuntimeError('same-job existing Source18 archive missing or outside bound')
              digest = hashlib.sha256(archive.read_bytes()).hexdigest()
              record['archive'] = {'path': str(archive), 'bytes': archive.stat().st_size, 'sha256': digest}
              record['headers'] = {}
              for name in ('auth_source_statement_v2.h', 'registered_n1_verify.h'):
                  header = Path('cmd/ynx-artifact-release-cabi') / name
                  data = header.read_bytes()
                  record['headers'][str(header)] = {'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}
              trace = Path('scripts/loadtest/fixtures/finalize-1b-public')
              for name in ('result.json', 'migration.json', 'genesis.json', 'schedule.json', 'init-chain.pb',
                           'initial-state.json', 'final-state.json', 'records.jsonl', 'intent.json'):
                  if not (trace / name).is_file() or (trace / name).stat().st_size == 0:
                      raise RuntimeError('mandatory original PUBLIC trace missing: ' + name)
              symbols = subprocess.check_output(['nm', '-gU', str(archive)], text=True,
                                                timeout=min(15, max(0.001, deadline - time.monotonic())))
              count = sum(bool(line.split()) and line.split()[-1] == '_YNXAuthSourceStatementVerifyV2'
                          for line in symbols.splitlines())
              if count != 1:
                  raise RuntimeError('same archive must define exactly one original Source18 math callee')
              record['source18DefinedSymbols'] = count
              env = dict(os.environ, GOMAXPROCS='2', GOMEMLIMIT='1536MiB')
              with (case / 'WRAPPER.stdout').open('xb') as stdout, (case / 'WRAPPER.stderr').open('xb') as stderr:
                  process = subprocess.Popen(['bash', 'scripts/verify/account-auth-interop-check.sh',
                                              str(case / 'joint'), str(archive), digest],
                                             stdout=stdout, stderr=stderr, env=env, start_new_session=True)
                  try:
                      code = process.wait(timeout=max(0.001, deadline - time.monotonic()))
                  except subprocess.TimeoutExpired:
                      record['timedOut'] = True
                      os.killpg(process.pid, signal.SIGTERM)
                      try:
                          process.wait(timeout=max(0.001, deadline + 5 - time.monotonic()))
                      except subprocess.TimeoutExpired:
                          os.killpg(process.pid, signal.SIGKILL)
                          process.wait()
                      code = 124
              record['recipeExitCode'] = code
              if code:
                  record['firstCause'] = ('joint outer deadline exceeded' if record['timedOut']
                                          else 'original joint recipe failed; see WRAPPER logs')
              record['archiveUnchanged'] = hashlib.sha256(archive.read_bytes()).hexdigest() == digest
              if not record['archiveUnchanged']:
                  raise RuntimeError('same-job archive changed during joint invocation')
          except Exception as error:
              record.setdefault('firstCause', str(error))
              record['supervisorError'] = str(error)
              code = 1
          finally:
              if process is not None and process.poll() is None:
                  os.killpg(process.pid, signal.SIGKILL)
                  process.wait()
              record['exitCode'] = code
              record['elapsedSeconds'] = time.monotonic() - started
              with (case / 'RUN.json').open('x') as output:
                  json.dump(record, output, indent=2)
                  output.write('\n')
              print(json.dumps(record, sort_keys=True))
          raise SystemExit(code)
          PY_ACCOUNT_AUTH
"""))
    need(lines(named[account_auth_names[1]]) == lines(r"""      - name: Retain only public original Auth account joint evidence
        if: ${{ !cancelled() && matrix.runner == 'macos-15' && (steps.accountauthinterop.outcome == 'success' || steps.accountauthinterop.outcome == 'failure') }}
        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02
        with:
          name: ynx-account-auth-joint-public-${{ matrix.runner }}-${{ github.sha }}
          if-no-files-found: error
          retention-days: 7
          path: |
            ${{ runner.temp }}/ynx-account-auth-interop/RUN.json
            ${{ runner.temp }}/ynx-account-auth-interop/WRAPPER.stdout
            ${{ runner.temp }}/ynx-account-auth-interop/WRAPPER.stderr
            ${{ runner.temp }}/ynx-account-auth-interop/joint/GO.jsonl
            ${{ runner.temp }}/ynx-account-auth-interop/joint/STDERR
            ${{ runner.temp }}/ynx-account-auth-interop/joint/RESULT.json
            ${{ runner.temp }}/ynx-account-auth-interop/joint/cpp/BUILD.json
"""))
    v5 = named[v5_names[0]]
    for token in ("-run '^TestProductSessionHTTPV5' ./internal/ynxbatch",
        'bash scripts/fixtures/verify-product-session-http-v5-cabi/check.sh \\',
        '"$RUNNER_TEMP/ynx-artifact-release-cabi/libynx_artifact_release.a"',
        "if terminal != ['pass']:", "pin(original) != source['archive'] or pin(base / original.name) != source['archive']",
        "result['archiveSHA256'] != source['archive']['sha256']", "result['syntheticPrivateFilesRemoved'] is not True",
        "interop['actualCCalls'] != 50", "interop['dualANDVerified'] is not True",
        "interop['path'] != '/api/v1/ide/deployments'", "interop['sourceGoldenSHA256'] != 'caaf17f69d655d4cc2167767fc3130cac68fec579f00f87d79e4cce79be8aa2d'",
        "if interop[key] is not False:", "rb'\\bT\\s+_?YNXProductSessionHTTPProofSignV5\\b'",
        "'product_session_http_v5.h':Path('cmd/ynx-artifact-release-cabi/product_session_http_v5.h')",
        "'ORIGINAL-ARCHIVE-SOURCE.json':base / 'SOURCE.json'", "'PUBLIC-RESULT.json':case / 'PUBLIC-RESULT.json'",
        "abi='YNXProductSessionHTTPProofSignV5', domain='YNX-PRODUCT-SESSION-HTTP-PROOF/v5'",
        "SourceAdmission=False, RootAdmission=False, actualCurrentApproval=False, privateMaterialIncluded=False",
        "if set(p.name for p in out.iterdir()) != set(copies) | {'SOURCE.json'}:",
        "if subprocess.check_output(['git', 'status', '--porcelain'], text=True):"):
        need(token in v5)
    need(re.findall(r"(?m)^          required = (.+)$", v5) == [repr(['TestProductSessionHTTPV5FinalSDKOriginalAND', 'TestProductSessionHTTPV5ActualBinaryAndStrict23', 'TestProductSessionHTTPV5BinaryBodyCapAndSharedE3', 'TestDeviceHTTPV5ActualANDAndIndependentOriginal', 'TestDeviceHTTPV5PublicAndPrivateRefusals', 'TestDeviceHTTPV5UnknownRetainsOriginalAndCleanup'])])
    need(lines(named[v5_names[1]]) == ['      - name: ' + v5_names[1],
        '        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02',
        '        with:', '          name: ynx-product-session-http-v5-native-${{ matrix.runner }}-${{ github.sha }}',
        '          path: ${{ runner.temp }}/ynx-http-v5-cabi/delivery/*',
        '          if-no-files-found: error', '          retention-days: 7'])
    e11 = named[e11_names[0]]
    need(e11.startswith("      - name: " + e11_names[0] + "\n        run: |\n          set -euo pipefail\n"))
    for token in (
        "-run '^TestDeploymentManifestV2' ./internal/ynxbatch",
        'bash scripts/fixtures/verify-deployment-manifest-v2-cabi/check.sh \\',
        '--archive "$RUNNER_TEMP/ynx-artifact-release-cabi/libynx_artifact_release.a"',
        '--case "$RUNNER_TEMP/ynx-deployment-manifest-v2-cabi"',
        "if terminal != ['pass']:",
        "if source['commit'] != os.environ['GITHUB_SHA']:",
        "pin(original) != source['archive'] or pin(base / original.name) != source['archive']",
        "rb'\\bT\\s+_?YNXDeploymentManifestSignV2\\b'",
        "'deployment_manifest_v2.h':Path('cmd/ynx-artifact-release-cabi/deployment_manifest_v2.h')",
        "'ORIGINAL-ARCHIVE-SOURCE.json':base / 'SOURCE.json'",
        "'PUBLIC-RESULT.json':case / 'output' / 'PUBLIC-RESULT.json'",
        "sources=source['sources']",
        "abi='YNXDeploymentManifestSignV2', abiVersion=2, domain='YNX-CLOUD-DEPLOYMENT-MANIFEST/v2'",
        "purpose='CLOUD-DEPLOYMENT-MANIFEST-V2'",
        "actualCABIExecuted=True, independentGoDualANDVerified=True, actualCControls=54, actualGoNegativeControls=26",
        "RootAdmission=False, SourceAdmission=False, actualCurrentApproval=False",
        "if set(p.name for p in out.iterdir()) != set(copies) | {'SOURCE.json'}:",
        "if subprocess.check_output(['git', 'status', '--porcelain'], text=True):",
    ):
        need(token in e11)
    e11_required = re.findall(r"(?m)^          required = (.+)$", e11)
    need(e11_required == [repr(['TestDeploymentManifestV2SDKFrozenGolden', 'TestDeploymentManifestV2ExactFieldsWidthsAndOriginalBytes', 'TestDeploymentManifestV2SDKScopeEpochAndTextRules', 'TestDeploymentManifestV2IndependentBindingsRejectSameShapeSwaps', 'TestDeploymentManifestV2OriginalDualANDAndN1', 'TestDeploymentManifestV2CorePublicPreflight', 'TestDeploymentManifestV2CoreActualDualANDAndPrivateBorrow', 'TestDeploymentManifestV2CoreCleanupFailureAndUnknownRemainClosed'])])
    need(lines(named[e11_names[1]]) == ['      - name: ' + e11_names[1],
        '        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02',
        '        with:', '          name: ynx-deployment-manifest-v2-cabi-native-${{ matrix.runner }}-${{ github.sha }}',
        '          path: ${{ runner.temp }}/ynx-deployment-manifest-v2-cabi/delivery/*',
        '          if-no-files-found: error', '          retention-days: 7'])
    need(lines(named[data_names[0]]) == ["      - name: " + data_names[0],
        "        uses: actions/setup-node@820762786026740c76f36085b0efc47a31fe5020", "        with:",
        "          node-version: '24.19.0'"])
    need(lines(named[data_names[1]]) == ["      - name: " + data_names[1],
        "        run: node --test --test-name-pattern='^actual runtime preparation' scripts/deploy/consensus-candidate-failure-retention.test.mjs"])
    # The new fixed Wallet caller must execute after the original archive was
    # built, before arm64 inspection or sealing. Keep every original closed
    # step assertion below rather than accepting arbitrary additional steps.
    need(lines(named[wallet_names[0]]) == ["      - name: Execute Wallet transaction ABI from the same native archive",
        "        run: |", "          set -euo pipefail",
        '          bash scripts/verify/transaction-batch-cabi-check.sh \\',
        '            "$RUNNER_TEMP/ynx-artifact-release-cabi/libynx_artifact_release.a" \\',
        '            "$RUNNER_TEMP/ynx-transaction-batch-cabi"'])
    need(lines(named[wallet_names[1]]) == ["      - name: Execute initial-account ABI from the same native archive",
        "        run: |", "          set -euo pipefail",
        '          bash scripts/verify/account-initial-cabi-check.sh \\',
        '            "$RUNNER_TEMP/ynx-artifact-release-cabi/libynx_artifact_release.a" \\',
        '            "$RUNNER_TEMP/ynx-account-initial-cabi"'])
    need(lines(named[invoice_name]) == ["      - name: " + invoice_name,
        "        run: |", "          set -euo pipefail",
        '          bash scripts/fixtures/verify-invoice-tx-cabi/check.sh \\',
        '            "$RUNNER_TEMP/ynx-artifact-release-cabi/libynx_artifact_release.a" \\',
        '            "$RUNNER_TEMP/ynx-invoice-tx-cabi"'])
    need(lines(named[invoice_upload]) == ["      - name: " + invoice_upload,
        "        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02", "        with:",
        "          name: ynx-invoice-tx-cabi-public-${{ matrix.runner }}-${{ github.sha }}",
        "          path: ${{ runner.temp }}/ynx-invoice-tx-cabi/PUBLIC-RESULT.json",
        "          if-no-files-found: error", "          retention-days: 7"])
    need(lines(named[creator_names[0]]) == ["      - name: " + creator_names[0],
        "        run: |", "          set -euo pipefail",
        '          python3 -B scripts/ops/test_product_device_keypair_v4_supply.py',
        '          bash scripts/verify/product-device-keypair-v4-cabi-check.sh \\',
        '            "$RUNNER_TEMP/ynx-artifact-release-cabi/delivery/native-host" \\',
        '            "$RUNNER_TEMP/ynx-product-device-keypair-v4-cabi"'])
    need(lines(named[creator_names[1]]) == ["      - name: " + creator_names[1],
        "        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02", "        with:",
        "          name: ynx-product-device-keypair-cabi-native-${{ matrix.runner }}-${{ github.sha }}",
        "          path: ${{ runner.temp }}/ynx-product-device-keypair-v4-cabi/delivery/*",
        "          if-no-files-found: error", "          retention-days: 7"])
    need(lines(named[new_core_name]) == lines(r"""      - name: Qualify device creator and invoice execution from the original full core suite
        run: |
          set -euo pipefail
          python3 -B - <<'PY'
          import json, os
          from pathlib import Path
          rows = [json.loads(line) for line in (Path(os.environ['RUNNER_TEMP']) / 'ynx-native-cabi-core-tests.jsonl').read_text().splitlines()]
          required = ['TestProductDeviceKeypairV4FreshActualImportAndAND', 'TestProductDeviceKeypairV4FullPairAndDERCorruptionRejected', 'TestProductDeviceKeypairV4PreTransferFailureClearsAndPreservesFirstCause', 'TestProductDeviceKeypairV4LatePrivateOutcomeStaysUnknown', 'TestInvoiceTransactionCanonicalVectorsAndOwnedSigning', 'TestInvoiceTransactionCurrentPolicyEpochAndFullPair', 'TestInvoiceTransactionANDTamperAndUnknownPreservation', 'TestInvoiceTransactionPublicExportPreservesExisting']
          for name in required:
              terminal = [row['Action'] for row in rows if row.get('Test') == name and row['Action'] in ('pass', 'fail', 'skip')]
              if terminal != ['pass']:
                  raise RuntimeError('new native core did not execute and pass: ' + name)
          print('YNX_DEVICE_CREATOR_INVOICE_CORE_TESTS ' + json.dumps(dict(sourceCommit=os.environ['GITHUB_SHA'], matrixRunner=os.environ['YNX_NATIVE_MATRIX_RUNNER'], requiredPassed=required, suitePassed=True, accountAuthorized=False, nativeCustodyVerified=False), sort_keys=True))
          PY"""))
    # The fixed publisher caller executes the archive already built by the
    # original C-ABI step. Its dedicated seven-leaf seal follows the original
    # same-source seal, and upload follows both successful real call and seals.
    need(lines(named[publisher_names[0]]) == ["      - name: " + publisher_names[0],
        "        run: |", "          set -euo pipefail",
        '          bash scripts/verify/publisher-registration-cabi-check.sh \\',
        '            "$RUNNER_TEMP/ynx-artifact-release-cabi/libynx_artifact_release.a" \\',
        '            "$RUNNER_TEMP/ynx-publisher-registration-cabi"'])
    need(lines(named[device_http_name]) == ["      - name: " + device_http_name,
        "        run: |", "          set -euo pipefail",
        '          bash scripts/verify/product-session-http-cabi-check.sh \\',
        '            "$RUNNER_TEMP/ynx-artifact-release-cabi/libynx_artifact_release.a" \\',
        '            "$RUNNER_TEMP/ynx-product-session-http-cabi"'])
    need(lines(named[pending_query_name]) == ["      - name: " + pending_query_name,
        "        run: |", "          set -euo pipefail",
        '          bash scripts/verify/pending-original-query-cabi-check.sh \\',
        '            "$RUNNER_TEMP/ynx-artifact-release-cabi/libynx_artifact_release.a" \\',
        '            "$RUNNER_TEMP/ynx-pending-original-query-cabi"'])
    # This DATA-only verifier consumes the already sealed, executed archive.
    # Its original supply controls enforce the closed public delivery catalog;
    # no new archive build, skipped call or unconditional upload can qualify it.
    need(lines(named[registered_names[0]]) == ["      - name: " + registered_names[0],
        "        run: python3 -B scripts/ops/test_registered_n1_verify_cabi_supply.py"])
    need(lines(named[registered_names[1]]) == ["      - name: " + registered_names[1],
        "        run: |", "          set -euo pipefail",
        '          bash scripts/verify/registered-n1-verify-cabi-check.sh \\',
        '            "$RUNNER_TEMP/ynx-artifact-release-cabi/delivery/native-host" \\',
        '            "$RUNNER_TEMP/ynx-registered-n1-verify-cabi"'])
    need(lines(named[registered_names[2]]) == ["      - name: " + registered_names[2],
        "        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02", "        with:",
        "          name: ynx-registered-n1-verify-cabi-native-${{ matrix.runner }}-${{ github.sha }}",
        "          path: ${{ runner.temp }}/ynx-registered-n1-verify-cabi/delivery/*",
        "          if-no-files-found: error", "          retention-days: 7"])
    need(lines(named[product_device_names[0]]) == ["      - name: " + product_device_names[0],
        "        run: |", "          set -euo pipefail",
        '          bash scripts/verify/product-device-v4-cabi-check.sh \\',
        '            "$RUNNER_TEMP/ynx-artifact-release-cabi/delivery/native-host" \\',
        '            "$RUNNER_TEMP/ynx-product-device-v4-cabi"'])
    need(lines(named[product_device_names[1]]) == ["      - name: " + product_device_names[1],
        "        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02", "        with:",
        "          name: ynx-product-device-sign-cabi-native-${{ matrix.runner }}-${{ github.sha }}",
        "          path: ${{ runner.temp }}/ynx-product-device-v4-cabi/delivery/*",
        "          if-no-files-found: error", "          retention-days: 7"])
    steps = [named[name] for name in names]
    need(all(step.startswith("      - name: " + name + "\n") for step, name in zip(steps, names)))
    need([line for line in lines(steps[0]) if not line.lstrip().startswith("#")] == ["      - name: " + names[0],
        "        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1", "        with:",
        "          ref: ${{ github.sha }}", "          fetch-depth: 0", "          filter: blob:none",
        "          persist-credentials: false"])
    need(lines(steps[1]) == ["      - name: " + names[1],
        "        uses: actions/setup-go@b7ad1dad31e06c5925ef5d2fc7ad053ef454303e", "        with:",
        "          go-version-file: go.mod", "          check-latest: false", "          cache: true"])
    need(lines(steps[2]) == lines(r"""      - name: Verify fixed Native key and output cleanup behavior
        run: |
          set -euo pipefail
          test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
          git diff --exit-code
          if ! go test -json -p 1 ./internal/ynxbatch ./internal/ynxresourceconsent ./cmd/ynx-artifact-release-cabi -count=1 > "$RUNNER_TEMP/ynx-native-cabi-core-tests.jsonl"; then
            cat "$RUNNER_TEMP/ynx-native-cabi-core-tests.jsonl"
            exit 1
          fi
          python3 -B - <<'PY'
          import json, os
          from pathlib import Path
          rows = [json.loads(line) for line in (Path(os.environ['RUNNER_TEMP']) / 'ynx-native-cabi-core-tests.jsonl').read_text().splitlines()]
          required = ['TestRegisteredN1VerifyActualANDAndExpectedBinding', 'TestRegisteredN1VerifyN1AndStrictWire', 'TestRegisteredN1VerifyCurrentPolicyAndBounds', 'TestRegisteredN1VerifyEmptyMessageAndNullBridge']
          for name in required:
              terminal = [row['Action'] for row in rows if row.get('Test') == name and row['Action'] in ('pass', 'fail', 'skip')]
              if terminal != ['pass']:
                  raise RuntimeError('registered N1 core did not execute and pass: ' + name)
          print('YNX_REGISTERED_N1_CORE_TESTS ' + json.dumps(dict(sourceCommit=os.environ['GITHUB_SHA'], matrixRunner=os.environ['YNX_NATIVE_MATRIX_RUNNER'], requiredPassed=required, suitePassed=True, accountAuthorized=False), sort_keys=True))
          device = ['TestProductDeviceRegistrationActualANDAndPurposeIsolation', 'TestProductDeviceRegistrationPreflightAndBorrowedPair', 'TestProductDeviceRegistrationRetainsOriginalAndFirstFailure', 'TestProductDeviceRegistrationNullBridgeAndMemoryBounds', 'TestProductDeviceChallengeActualANDWithSeparateAccountPair', 'TestProductDeviceChallengeRejectsChangedTupleAndTime', 'TestProductDeviceChallengeRetainsOriginalAndFirstFailure', 'TestProductDeviceChallengeNullBridge']
          for name in device:
              terminal = [row['Action'] for row in rows if row.get('Test') == name and row['Action'] in ('pass', 'fail', 'skip')]
              if terminal != ['pass']:
                  raise RuntimeError('fixed product device core did not execute and pass: ' + name)
          print('YNX_PRODUCT_DEVICE_CORE_TESTS ' + json.dumps(dict(sourceCommit=os.environ['GITHUB_SHA'], matrixRunner=os.environ['YNX_NATIVE_MATRIX_RUNNER'], requiredPassed=device, suitePassed=True, accountAuthorized=False, nativeCustodyVerified=False), sort_keys=True))
          migration = ['TestAccountMigrationCABIPUBLICOriginalWholeAndBothSignatures', 'TestAccountMigrationCABIPUBLICPreflightNoPrivateInput', 'TestAccountMigrationCABIPUBLICCurrentPQNoLegacyFallback', 'TestAccountMigrationCABIPUBLICOwnedPlanAndWrongPrivatePair', 'TestAccountMigrationCABIPUBLICBridgeLayoutAndCall', 'TestAccountMigrationCABIPUBLICSecretPublicAliasBoundary']
          for name in migration:
              terminal = [row['Action'] for row in rows if row.get('Test') == name and row['Action'] in ('pass', 'fail', 'skip')]
              if terminal != ['pass']:
                  raise RuntimeError('account migration core did not execute and pass: ' + name)
          print('YNX_ACCOUNT_MIGRATION_CORE_TESTS ' + json.dumps(dict(sourceCommit=os.environ['GITHUB_SHA'], matrixRunner=os.environ['YNX_NATIVE_MATRIX_RUNNER'], requiredPassed=migration, suitePassed=True, exportedBridgeGoVerified=True, externalCInterop=False, accountAuthorized=False), sort_keys=True))
          current_migration = ['TestCurrentMigrationCABIPUBLICDualAuthorizationAndIndependentPossession', 'TestCurrentMigrationCABIPUBLICPreflightBeforePrivateRead', 'TestCurrentMigrationCABIPUBLICOwnedPlanCleanupAndKeySeparation', 'TestCurrentMigrationCABIPUBLICActualCGOBridge', 'TestCurrentMigrationCABIPUBLICSecretPublicAliasBoundary']
          for name in current_migration:
              terminal = [row['Action'] for row in rows if row.get('Test') == name and row['Action'] in ('pass', 'fail', 'skip')]
              if terminal != ['pass']:
                  raise RuntimeError('current migration authorization core did not execute and pass: ' + name)
          print('YNX_CURRENT_MIGRATION_AUTHORIZATION_CORE_TESTS ' + json.dumps(dict(sourceCommit=os.environ['GITHUB_SHA'], matrixRunner=os.environ['YNX_NATIVE_MATRIX_RUNNER'], requiredPassed=current_migration, suitePassed=True, exportedBridgeGoVerified=True, externalCInterop=False, accountAuthorized=False), sort_keys=True))
          wallet_alias = ['TestTransactionBatchCABIPUBLICSecretPublicAliasBoundary', 'TestAccountInitialCABIPUBLICSecretPublicAliasBoundary']
          for name in wallet_alias:
              matches = [row for row in rows if row.get('Test') == name]
              if [row.get('Package') for row in matches if row.get('Action') == 'run'] != ['github.com/JiahaoAlbus/YNX-Chain/cmd/ynx-artifact-release-cabi'] or [(row.get('Package'), row.get('Action')) for row in matches if row.get('Action') in ('pass', 'fail', 'skip')] != [('github.com/JiahaoAlbus/YNX-Chain/cmd/ynx-artifact-release-cabi', 'pass')]:
                  raise RuntimeError('Wallet signing alias boundary did not execute uniquely: ' + name)
              if any(row.get('Test', '').startswith(name + '/') and (row.get('Package') != 'github.com/JiahaoAlbus/YNX-Chain/cmd/ynx-artifact-release-cabi' or row.get('Action') in ('fail', 'skip')) for row in rows):
                  raise RuntimeError('Wallet signing alias child refused: ' + name)
          print('YNX_WALLET_SIGN_ALIAS_CORE_TESTS ' + json.dumps(dict(sourceCommit=os.environ['GITHUB_SHA'], matrixRunner=os.environ['YNX_NATIVE_MATRIX_RUNNER'], requiredPassed=wallet_alias, suitePassed=True, actualExportedGoABI=True, externalArchiveInterop=False, keysGenerated=False, signaturesProduced=False, accountAuthorized=False), sort_keys=True))
          product_approval_v4 = ['TestProductSessionApprovalV4ExactTypedE5', 'TestProductSessionApprovalV4Refusals', 'TestProductSessionApprovalV4ActualCGOAndAND', 'TestProductSessionApprovalV4MemoryAndPublicPreflight']
          for index, name in enumerate(product_approval_v4):
              package = 'github.com/JiahaoAlbus/YNX-Chain/' + ('internal/ynxbatch' if index < 2 else 'cmd/ynx-artifact-release-cabi')
              matches = [row for row in rows if row.get('Test') == name]
              if [row.get('Package') for row in matches if row.get('Action') == 'run'] != [package] or [(row.get('Package'), row.get('Action')) for row in matches if row.get('Action') in ('pass', 'fail', 'skip')] != [(package, 'pass')]:
                  raise RuntimeError('fixed product session approval did not execute uniquely: ' + name)
              if any(row.get('Test', '').startswith(name + '/') and (row.get('Package') != package or row.get('Action') in ('fail', 'skip')) for row in rows):
                  raise RuntimeError('fixed product session approval child refused: ' + name)
          print('YNX_PRODUCT_SESSION_APPROVAL_V4_CORE_TESTS ' + json.dumps(dict(sourceCommit=os.environ['GITHUB_SHA'], matrixRunner=os.environ['YNX_NATIVE_MATRIX_RUNNER'], requiredPassed=product_approval_v4, suitePassed=True, actualExportedGoABI=True, syntheticTestKeysOnly=True, accountAuthorized=False, androidImageLinked=False), sort_keys=True))
          pending_query = ['TestPendingOriginalQueryPUBLICExactFrameAndBodyDigest', 'TestPendingOriginalQueryPUBLICRejectsSubstitutionAndSessionFields', 'TestPendingOriginalQueryCABIPUBLICPreflightBeforePrivateRead', 'TestPendingOriginalQueryCABIPUBLICActualANDAndTypedBridge', 'TestPendingOriginalQueryCABIPUBLICSecretPublicAliasBoundary']
          for name in pending_query:
              package = 'github.com/JiahaoAlbus/YNX-Chain/' + ('internal/ynxbatch' if name in pending_query[:2] else 'cmd/ynx-artifact-release-cabi')
              terminal = [row['Action'] for row in rows if row.get('Package') == package and row.get('Test') == name and row['Action'] in ('pass', 'fail', 'skip')]
              if terminal != ['pass']:
                  raise RuntimeError('pending original query core did not execute and pass: ' + name)
          print('YNX_PENDING_ORIGINAL_QUERY_CORE_TESTS ' + json.dumps(dict(sourceCommit=os.environ['GITHUB_SHA'], matrixRunner=os.environ['YNX_NATIVE_MATRIX_RUNNER'], requiredPassed=pending_query, suitePassed=True, exportedBridgeGoVerified=True, externalCInterop=False, accountAuthorized=False, sourceQualified=False, sessionAuthorized=False), sort_keys=True))
          source_v2 = ['TestAuthSourceStatementV2PUBLICOriginalE8', 'TestAuthSourceStatementV2PUBLICCanonicalAndBounds', 'TestAuthSourceStatementV2CABIPUBLICANDAndBinding', 'TestAuthSourceStatementV2CABIPUBLICOriginalBoundsRemain']
          for name in source_v2:
              package = 'github.com/JiahaoAlbus/YNX-Chain/' + ('internal/ynxbatch' if name in source_v2[:2] else 'cmd/ynx-artifact-release-cabi')
              terminal = [(row.get('Package'), row['Action']) for row in rows if row.get('Test') == name and row['Action'] in ('pass', 'fail', 'skip')]
              if terminal != [(package, 'pass')]:
                  raise RuntimeError('Source-v2 fixed DATA core did not execute and pass in its original package: ' + name)
          source_v2_sdk = 'TestAuthSourceStatementV2SDKSoleGoldenActualCAND'
          source_v2_sdk_terminal = [(row.get('Package'), row['Action']) for row in rows if row.get('Test') == source_v2_sdk and row['Action'] in ('pass', 'fail', 'skip')]
          if source_v2_sdk_terminal != [('github.com/JiahaoAlbus/YNX-Chain/cmd/ynx-artifact-release-cabi', 'pass')]:
              raise RuntimeError('sole SDK Source-v2 public golden did not execute through actual C AND verifier')
          resource_consent = ['TestNetworkResourceMaterialPUBLICCurrentAndBorrowLifecycle', 'TestNetworkResourceConsentCABIPUBLICActualFixedLifecycle', 'TestNetworkResourceConsentCABIPUBLICRegistryCapacityAndDebt']
          for name in resource_consent:
              package = 'github.com/JiahaoAlbus/YNX-Chain/' + ('internal/ynxresourceconsent' if name == resource_consent[0] else 'cmd/ynx-artifact-release-cabi')
              terminal = [(row.get('Package'), row['Action']) for row in rows if row.get('Test') == name and row['Action'] in ('pass', 'fail', 'skip')]
              if terminal != [(package, 'pass')]:
                  raise RuntimeError('fixed resource consent did not execute uniquely in its original package: ' + name)
          for package in ('github.com/JiahaoAlbus/YNX-Chain/internal/ynxbatch', 'github.com/JiahaoAlbus/YNX-Chain/internal/ynxresourceconsent', 'github.com/JiahaoAlbus/YNX-Chain/cmd/ynx-artifact-release-cabi'):
              terminal = [row['Action'] for row in rows if row.get('Package') == package and 'Test' not in row and row['Action'] in ('pass', 'fail', 'skip')]
              if terminal != ['pass']:
                  raise RuntimeError('complete original Native package did not pass: ' + package)
          source_v2_capacity = ['TestAuthSourceStatementV2CapacitySoleUnsignedE8', 'TestAuthSourceStatementV2CapacitySignedSoleActualCAND', 'TestAuthSourceStatementV2CapacitySignedRejectsSubstitution']
          for name in source_v2_capacity:
              terminal = [(row.get('Package'), row['Action']) for row in rows if row.get('Test') == name and row['Action'] in ('pass', 'fail', 'skip')]
              if terminal != [('github.com/JiahaoAlbus/YNX-Chain/cmd/ynx-artifact-release-cabi', 'pass')]:
                  raise RuntimeError('Source-v2 capacity original test did not execute uniquely: ' + name)
          if any(row.get('Action') in ('fail', 'build-fail') for row in rows):
              raise RuntimeError('original full Native core suite failed')
          print('YNX_NETWORK_RESOURCE_CONSENT_CORE_TESTS ' + json.dumps(dict(sourceCommit=os.environ['GITHUB_SHA'], matrixRunner=os.environ['YNX_NATIVE_MATRIX_RUNNER'], requiredPassed=resource_consent, suitePassed=True, sameRuntimeCHeaderToActualExport=True, externalArchiveInterop=False, sourceGrant=False, nativeAuthorized=False, resourceExecutionAuthorized=False, protectedPrincipalConnected=False, durableOnceVerified=False), sort_keys=True))
          print('YNX_AUTH_SOURCE_V2_CORE_TESTS ' + json.dumps(dict(sourceCommit=os.environ['GITHUB_SHA'], matrixRunner=os.environ['YNX_NATIVE_MATRIX_RUNNER'], requiredPassed=source_v2 + [source_v2_sdk] + source_v2_capacity, suitePassed=True, sameRuntimeCHeaderToActualExport=True, externalArchiveInterop=False, sdkGoldenVerified=True, sourceQualified=False, accountAuthorized=False, mobileQualified=False), sort_keys=True))
          PY"""))
    need(lines(steps[3]) == ["      - name: " + names[3], "        run: |", "          set -euo pipefail",
        '          bash scripts/verify/artifact-release-cabi-check.sh "$RUNNER_TEMP/ynx-artifact-release-cabi"'])
    arm_lines = [line for line in lines(steps[4]) if not line.lstrip().startswith("#")]
    need(arm_lines == ["      - name: " + names[4], "        if: runner.os == 'macOS'", "        run: |",
        "          set -euo pipefail", "          umask 077",
        '          test "$(go env GOHOSTOS)" = darwin', '          test "$(go env GOHOSTARCH)" = arm64',
        '          test "$(go env GOOS)" = darwin', '          test "$(go env GOARCH)" = arm64',
        '          lipo "$RUNNER_TEMP/ynx-artifact-release-cabi/libynx_artifact_release.a" -verify_arch arm64',
        '          lipo "$RUNNER_TEMP/ynx-artifact-release-cabi/c-driver" -verify_arch arm64',
        '          lipo "$RUNNER_TEMP/ynx-transaction-batch-cabi/tx-c-driver" -verify_arch arm64',
        '          lipo "$RUNNER_TEMP/ynx-account-initial-cabi/initial-c-driver" -verify_arch arm64',
        '          lipo "$RUNNER_TEMP/ynx-publisher-registration-cabi/publisher-c-driver" -verify_arch arm64',
        '          lipo "$RUNNER_TEMP/ynx-product-session-http-cabi/device-http-c-driver" -verify_arch arm64',
        '          lipo "$RUNNER_TEMP/ynx-pending-original-query-cabi/pending-query-c-driver" -verify_arch arm64'])
    need(lines(steps[5]) == ["      - name: " + names[5], "        if: runner.os == 'macOS'",
        "        uses: actions/setup-node@820762786026740c76f36085b0efc47a31fe5020", "        with:",
        "          node-version: '24.19.0'", "          cache: npm"])
    need(lines(steps[6]) == ["      - name: " + names[6], "        if: runner.os == 'macOS'",
        "        timeout-minutes: 3", "        env:", "          NODE_OPTIONS: --max-old-space-size=1536",
        "        run: |", "          set -euo pipefail", '          test "$(git rev-parse HEAD)" = "$GITHUB_SHA"',
        "          npm ci --ignore-scripts --no-audit --no-fund",
        "          npm run hardhat:build -- contracts/devtools/SampleEVMWriteCounter.sol contracts/tokens/SampleYNXTCompatibleERC20.sol",
        "          npm run contracts:selectors", "          git diff --exit-code -- artifacts",
        "          test -s artifacts/contracts/devtools/SampleEVMWriteCounter.sol/SampleEVMWriteCounter.json",
        "          test -s artifacts/contracts/tokens/SampleYNXTCompatibleERC20.sol/SampleYNXTCompatibleERC20.json",
        "          shasum -a 256 contracts/devtools/SampleEVMWriteCounter.sol artifacts/contracts/devtools/SampleEVMWriteCounter.sol/SampleEVMWriteCounter.json artifacts/ynx-selector-metadata.json",
        "          shasum -a 256 contracts/tokens/SampleYNXTCompatibleERC20.sol artifacts/contracts/tokens/SampleYNXTCompatibleERC20.sol/SampleYNXTCompatibleERC20.json"])
    need(lines(steps[7]) == ["      - name: " + names[7], "        if: runner.os == 'macOS'", "        run: |",
        "          set -euo pipefail", '          test "$(git rev-parse HEAD)" = "$GITHUB_SHA"',
        "          go test -p 1 -count=1 -timeout=90s ./cmd/ynx-consensus-package"])
    seal = steps[8]
    need(not re.search(r"(?m)^        if:", seal))
    need(lines(seal)[1:5] == ["        run: |", "          set -euo pipefail", "          umask 077",
                            "          python3 -B - <<'PY'"])
    # These facts refer to the preceding executed native archive. The arm64
    # label must not substitute a different, unexecuted cross-compiled binary.
    seal_lines = [line.strip() for line in seal.splitlines()]
    for required in (
        "if command('git', 'rev-parse', 'HEAD') != os.environ['GITHUB_SHA']:",
        "if module.get('Version') != 'v1.6.5' or module.get('Replace'):",
        "transaction_case = Path(os.environ['RUNNER_TEMP']) / 'ynx-transaction-batch-cabi'",
        "initial_case = Path(os.environ['RUNNER_TEMP']) / 'ynx-account-initial-cabi'",
        "device_http_case = Path(os.environ['RUNNER_TEMP']) / 'ynx-product-session-http-cabi'",
        "pending_query_case = Path(os.environ['RUNNER_TEMP']) / 'ynx-pending-original-query-cabi'",
        "source_names = command('git', 'ls-files', 'go.mod', 'go.sum', 'internal/ynxbatch', 'internal/ynxauth', 'internal/ynxresourceconsent', 'internal/accountaddress',",
        "'cmd/ynx-artifact-release-cabi', 'scripts/fixtures/verify-artifact-release-cabi',",
        "'scripts/fixtures/verify-transaction-batch-cabi', 'scripts/verify/artifact-release-cabi-check.sh',",
        "'scripts/verify/transaction-batch-cabi-check.sh', 'scripts/fixtures/verify-account-initial-cabi',",
        "'scripts/verify/account-initial-cabi-check.sh', 'scripts/fixtures/verify-publisher-registration-cabi',",
        "'scripts/verify/publisher-registration-cabi-check.sh', 'scripts/fixtures/verify-product-session-http-cabi',",
        "'scripts/verify/product-session-http-cabi-check.sh', 'scripts/fixtures/verify-pending-original-query-cabi',",
        "'scripts/verify/pending-original-query-cabi-check.sh', 'scripts/verify/auth-source-statement-v2-cabi-check.sh', 'scripts/verify/network-resource-consent-cabi-check.sh', 'scripts/fixtures/verify-product-device-keypair-v4',",
        "'scripts/verify/product-device-keypair-v4-cabi-check.sh', 'scripts/fixtures/verify-invoice-tx-cabi',",
        "'.github/workflows/resource-market-ci.yml').splitlines()",
        "sources = {name:dict(**pin(Path(name)), gitBlob=command('git','rev-parse','HEAD:'+name)) for name in source_names}",
        "native_os, native_arch = command('go','env','GOOS'), command('go','env','GOARCH')",
        "targets = [('native-host', case / 'libynx_artifact_release.a', native_os, native_arch, True)]",
        "if native_os == 'darwin':", "if native_arch != 'arm64':",
        "targets.append(('darwin-arm64', case / 'libynx_artifact_release.a', 'darwin', 'arm64', True))",
        "public_names = ('PUBLIC-RECEIPT.json', 'PUBLIC-INTEROP.json')",
        "native_public_catalog = ('libynx_artifact_release.a', 'ynx_artifact_release.h', 'tx_batch.h', 'account_initial.h', 'account_migration.h', 'account_migration_authorization.h', 'product_pair_pending_original_query.h', 'auth_source_statement_v2.h', 'registered_n1_verify.h', 'network_resource_consent.h', 'product_session_http.h', 'PUBLIC-RECEIPT.json', 'PUBLIC-INTEROP.json', 'TX-PUBLIC-RECEIPT.json', 'TX-PUBLIC-INTEROP.json', 'INITIAL-PUBLIC-RECEIPT.json', 'INITIAL-PUBLIC-INTEROP.json', 'DEVICE-HTTP-PUBLIC-RECEIPT.json', 'DEVICE-HTTP-PUBLIC-INTEROP.json', 'PENDING-QUERY-PUBLIC-RECEIPT.json', 'PENDING-QUERY-PUBLIC-INTEROP.json', 'SOURCE.json')",
        "public_pins = {name:pin(case / 'output' / name) for name in public_names}",
        "transaction_public_pins = {'TX-'+name:pin(transaction_case / 'input' / name) for name in public_names}",
        "initial_public_pins = {'INITIAL-'+name:pin(initial_case / 'input' / name) for name in public_names}",
        "device_http_public_pins = {'DEVICE-HTTP-'+name:pin(device_http_case / 'input' / name) for name in public_names}",
        "pending_query_public_pins = {'PENDING-QUERY-'+name:pin(pending_query_case / 'input' / name) for name in public_names}",
        "for label, archive, target_os, target_arch, executed in targets:",
        "shutil.copyfile(archive, out / 'libynx_artifact_release.a')",
        "shutil.copyfile('cmd/ynx-artifact-release-cabi/ynx_artifact_release.h', out / 'ynx_artifact_release.h')",
        "shutil.copyfile('cmd/ynx-artifact-release-cabi/tx_batch.h', out / 'tx_batch.h')",
        "shutil.copyfile('cmd/ynx-artifact-release-cabi/account_initial.h', out / 'account_initial.h')",
        "shutil.copyfile('cmd/ynx-artifact-release-cabi/account_migration.h', out / 'account_migration.h')",
        "shutil.copyfile('cmd/ynx-artifact-release-cabi/account_migration_authorization.h', out / 'account_migration_authorization.h')",
        "shutil.copyfile('cmd/ynx-artifact-release-cabi/product_pair_pending_original_query.h', out / 'product_pair_pending_original_query.h')",
        "shutil.copyfile('cmd/ynx-artifact-release-cabi/auth_source_statement_v2.h', out / 'auth_source_statement_v2.h')",
        "shutil.copyfile('cmd/ynx-artifact-release-cabi/registered_n1_verify.h', out / 'registered_n1_verify.h')",
        "shutil.copyfile('cmd/ynx-artifact-release-cabi/network_resource_consent.h', out / 'network_resource_consent.h')",
        "shutil.copyfile('cmd/ynx-artifact-release-cabi/product_session_http.h', out / 'product_session_http.h')",
        "shutil.copyfile(transaction_case / 'input' / name, out / ('TX-'+name))",
        "shutil.copyfile(initial_case / 'input' / name, out / ('INITIAL-'+name))",
        "shutil.copyfile(device_http_case / 'input' / name, out / ('DEVICE-HTTP-'+name))",
        "shutil.copyfile(pending_query_case / 'input' / name, out / ('PENDING-QUERY-'+name))",
        "sourceTree=command('git','rev-parse','HEAD^{tree}'), runId=os.environ['GITHUB_RUN_ID'],",
        "matrixRunner=os.environ['YNX_NATIVE_MATRIX_RUNNER'], runnerOS=os.environ['RUNNER_OS'],",
        "host=dict(os=native_os, arch=native_arch), target=dict(os=target_os, arch=target_arch),",
        "minimumSystemVersion='13.0' if target_os == 'darwin' else None,",
        "deploymentTargetEnvironment=os.environ.get('MACOSX_DEPLOYMENT_TARGET') if target_os == 'darwin' else None,",
        "sources=sources, abi='YNXArtifactPublicationSignV1', abiVersion=1,",
        "suite='ML-DSA-87+SHA3-512/AND/SLH-DSA-SHA2-256f+SHA-512',",
        "publicEvidence=public_pins, publicEvidenceTarget=dict(os=native_os, arch=native_arch),",
        "transactionABI='YNXTransactionBatchSignV1', transactionABIVersion=1,",
        "transactionHeader=pin(out / 'tx_batch.h'), transactionPublicEvidence=transaction_public_pins,",
        "actualTransactionCABIExecuted=executed, transactionIndependentGoDualANDVerified=executed,",
        "transactionCallerRecipe='scripts/verify/transaction-batch-cabi-check.sh', transactionAccountAuthorized=False,",
        "initialAccountABI='YNXAccountInitialSignV1', initialAccountABIVersion=1,",
        "initialAccountHeader=pin(out / 'account_initial.h'), initialAccountPublicEvidence=initial_public_pins,",
        "actualInitialAccountCABIExecuted=executed, initialAccountIndependentGoDualANDVerified=executed,",
        "initialAccountCallerRecipe='scripts/verify/account-initial-cabi-check.sh', initialAccountAuthorized=False,",
        "accountMigrationPossessionABI='YNXAccountMigrationPossessionSignV1', accountMigrationPossessionABIVersion=1,",
        "accountMigrationHeader=pin(out / 'account_migration.h'),",
        "accountMigrationCoreTests=" + repr(list(ACCOUNT_MIGRATION_CORE_TESTS)) + ",",
        "accountMigrationExportedBridgeGoVerified=True, accountMigrationExternalCInterop=False,",
        "accountMigrationAccountAuthorized=False,",
        "accountMigrationAuthorizationABI='YNXAccountMigrationAuthorizationSignV1', accountMigrationAuthorizationABIVersion=1,",
        "accountMigrationAuthorizationHeader=pin(out / 'account_migration_authorization.h'),",
        "accountMigrationAuthorizationCoreTests=" + repr(list(CURRENT_MIGRATION_AUTHORIZATION_CORE_TESTS)) + ",",
        "accountMigrationAuthorizationExportedBridgeGoVerified=True, accountMigrationAuthorizationExternalCInterop=False,",
        "accountMigrationAuthorizationAccountAuthorized=False,",
        "authSourceStatementV2ABI='YNXAuthSourceStatementVerifyV2', authSourceStatementV2ABIVersion=1, authSourceStatementV2ProtocolVersion=2,",
        "authSourceStatementV2Header=pin(out / 'auth_source_statement_v2.h'),",
        "authSourceStatementV2RegisteredN1Header=pin(out / 'registered_n1_verify.h'),",
        "authSourceStatementV2CoreTests=['TestAuthSourceStatementV2PUBLICOriginalE8', 'TestAuthSourceStatementV2PUBLICCanonicalAndBounds', 'TestAuthSourceStatementV2CABIPUBLICANDAndBinding', 'TestAuthSourceStatementV2CABIPUBLICOriginalBoundsRemain'],",
        'authSourceStatementV2RequestBytes=176, authSourceStatementV2ResultBytes=32,',
        'authSourceStatementV2BodyMaximum=65536, authSourceStatementV2MemberMaximum=262144,',
        "authSourceStatementV2Domain='YNX/AUTH/SOURCE-ORIGINAL/V2',",
        "authSourceStatementV2SDKGoldenTest='TestAuthSourceStatementV2SDKSoleGoldenActualCAND',",
        "authSourceStatementV2SDKGolden=pin(Path('cmd/ynx-artifact-release-cabi/testdata/source_v2_sdk_public_golden.json')),",
        'authSourceStatementV2SameRuntimeCHeaderToActualExport=True, authSourceStatementV2DataOnly=True,',
        'authSourceStatementV2ExternalArchiveInterop=False, authSourceStatementV2SDKGoldenVerified=True,',
        'authSourceStatementV2SourceQualified=False, authSourceStatementV2AccountAuthorized=False, authSourceStatementV2MobileQualified=False,',
        "networkResourceConsentABI='YNXNetworkResourceConsentAttemptV1', networkResourceConsentABIVersion=1,",
        "networkResourceConsentHeader=pin(out / 'network_resource_consent.h'),",
        "networkResourceConsentCoreTests=['TestNetworkResourceMaterialPUBLICCurrentAndBorrowLifecycle', 'TestNetworkResourceConsentCABIPUBLICActualFixedLifecycle', 'TestNetworkResourceConsentCABIPUBLICRegistryCapacityAndDebt'],",
        'networkResourceConsentRequestBytes=264, networkResourceConsentResultBytes=40, networkResourceConsentMemberCapacity=262144,',
        "networkResourceConsentActions=['PREPARE', 'CURRENT', 'SIGN_ONCE', 'CONFIRM_CURRENT', 'ORIGINAL', 'RETIRE', 'DRAIN', 'CLOSE', 'RELEASE'],",
        "networkResourceConsentDomain='YNX-NETWORK-RESOURCE-CONSENT/v1', networkResourceConsentPurpose='NETWORK-RESOURCE-CONSENT',",
        'networkResourceConsentSameRuntimeCHeaderToActualExport=True, networkResourceConsentExternalArchiveInterop=False,',
        'networkResourceConsentSourceGrant=False, networkResourceConsentNativeAuthorized=False, networkResourceConsentResourceExecutionAuthorized=False,',
        'networkResourceConsentProtectedPrincipalConnected=False, networkResourceConsentDurableOnceVerified=False,',
        "authSourceStatementV2CapacityCoreTests=['TestAuthSourceStatementV2CapacitySoleUnsignedE8', 'TestAuthSourceStatementV2CapacitySignedSoleActualCAND', 'TestAuthSourceStatementV2CapacitySignedRejectsSubstitution'],",
        "authSourceStatementV2CapacityContract=pin(Path('cmd/ynx-artifact-release-cabi/testdata/source_v2_capacity/CONTRACT.json')),",
        'authSourceStatementV2RoleMessageMaximum=dict(enrollment=66267, profile=66264, current=66264),',
        'authSourceStatementV2OuterEnvelopeMaximum=393216, authSourceStatementV2GenericMemberMaximum=98304, authSourceStatementV2GenericMessageMaximum=65536,',
        'authSourceStatementV2CapacityPublicFixtureVerified=True,',
        'nativePublicCatalog=list(native_public_catalog),',
        "pendingOriginalQueryABI='YNXProductPairPendingOriginalQuerySignV1', pendingOriginalQueryABIVersion=1,",
        "pendingOriginalQueryHeader=pin(out / 'product_pair_pending_original_query.h'),",
        "pendingOriginalQueryCoreTests=['TestPendingOriginalQueryPUBLICExactFrameAndBodyDigest', 'TestPendingOriginalQueryPUBLICRejectsSubstitutionAndSessionFields', 'TestPendingOriginalQueryCABIPUBLICPreflightBeforePrivateRead', 'TestPendingOriginalQueryCABIPUBLICActualANDAndTypedBridge', 'TestPendingOriginalQueryCABIPUBLICSecretPublicAliasBoundary'],",
        'pendingOriginalQueryExportedBridgeGoVerified=True, pendingOriginalQueryExternalCInterop=executed,',
        "actualPendingOriginalQueryCABIExecuted=executed, pendingOriginalQueryIndependentGoANDVerified=executed,",
        "pendingOriginalQueryPublicEvidence=pending_query_public_pins,",
        'pendingOriginalQueryAccountAuthorized=False, pendingOriginalQuerySourceQualified=False, pendingOriginalQuerySessionAuthorized=False,',
        "pendingOriginalQueryPurpose='product-device-pending-original-query-v1',",
        "pendingOriginalQueryMethod='POST', pendingOriginalQueryPath='/v4/product-pairs/original-query',",
        "deviceHTTPABI='YNXProductSessionHTTPProofSignV4', deviceHTTPABIVersion=4,",
        "deviceHTTPHeader=pin(out / 'product_session_http.h'), deviceHTTPPublicEvidence=device_http_public_pins,",
        "actualDeviceHTTPCABIExecuted=executed, deviceHTTPIndependentGoDualANDVerified=executed,",
        "deviceHTTPCallerRecipe='scripts/verify/product-session-http-cabi-check.sh',",
        "deviceHTTPSourceQualified=False, deviceHTTPSessionAuthorized=False,",
        "nativeHostCoreTestsPassed=True, actualCABIExecuted=executed,",
        "independentGoDualANDVerified=executed, typedN1Inspected=executed,",
        "crossCompiled=(not executed and (target_os,target_arch)!=(native_os,native_arch)),",
        "syntheticTestKeysOnly=True, privateMaterialIncluded=False, cleanup='logical Clear/Destroy; no provider physical-erasure guarantee',",
        "publisherAuthorized=False, nativeRootAuthorized=False, mainCustodyVerified=False,",
        "productInstalled=False, publicDeployment=False, pqActivation=False)",
        'if {p.name for p in out.iterdir()} != set(native_public_catalog):',
        "if command('git','status','--porcelain','--untracked-files=normal'):"):
        need(seal_lines.count(required) == 1)
    # Only these public leaves may leave the runner, never input DER, the case
    # directory, caller binary or a recursive wildcard. Missing output fails.
    for step, name, label, artifact, leaves, mac_only in (
        (steps[9], names[9], "native-host", "native-${{ matrix.runner }}",
         ("libynx_artifact_release.a", "ynx_artifact_release.h", "tx_batch.h", "account_initial.h", "account_migration.h", "account_migration_authorization.h", "product_pair_pending_original_query.h", "auth_source_statement_v2.h", "registered_n1_verify.h", "network_resource_consent.h", "product_session_http.h", "SOURCE.json", "PUBLIC-RECEIPT.json", "PUBLIC-INTEROP.json", "TX-PUBLIC-RECEIPT.json", "TX-PUBLIC-INTEROP.json", "INITIAL-PUBLIC-RECEIPT.json", "INITIAL-PUBLIC-INTEROP.json", "DEVICE-HTTP-PUBLIC-RECEIPT.json", "DEVICE-HTTP-PUBLIC-INTEROP.json", "PENDING-QUERY-PUBLIC-RECEIPT.json", "PENDING-QUERY-PUBLIC-INTEROP.json"), False),
        (steps[10], names[10], "darwin-arm64", "darwin-arm64",
         ("libynx_artifact_release.a", "ynx_artifact_release.h", "tx_batch.h", "account_initial.h", "account_migration.h", "account_migration_authorization.h", "product_pair_pending_original_query.h", "auth_source_statement_v2.h", "registered_n1_verify.h", "network_resource_consent.h", "product_session_http.h", "SOURCE.json", "PUBLIC-RECEIPT.json", "PUBLIC-INTEROP.json", "TX-PUBLIC-RECEIPT.json", "TX-PUBLIC-INTEROP.json", "INITIAL-PUBLIC-RECEIPT.json", "INITIAL-PUBLIC-INTEROP.json", "DEVICE-HTTP-PUBLIC-RECEIPT.json", "DEVICE-HTTP-PUBLIC-INTEROP.json", "PENDING-QUERY-PUBLIC-RECEIPT.json", "PENDING-QUERY-PUBLIC-INTEROP.json"), True)):
        expected = ["      - name: " + name]
        if mac_only:
            expected.append("        if: runner.os == 'macOS'")
        expected.extend(["        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02", "        with:",
                         "          name: ynx-artifact-release-cabi-" + artifact + "-${{ github.sha }}", "          path: |"])
        expected.extend("            ${{ runner.temp }}/ynx-artifact-release-cabi/delivery/" + label + "/" + leaf for leaf in leaves)
        expected.extend(["          if-no-files-found: error", "          retention-days: 7"])
        need(lines(step) == expected)

    need(lines(steps[11]) == ["      - name: " + names[11], "        run: |", "          set -euo pipefail",
        '          test "$(git rev-parse HEAD)" = "$GITHUB_SHA"',
        "          go test -p 1 -count=1 -timeout=90s ./internal/ynxbatch -run '^TestProjectControl'",
        '          bash scripts/verify/project-control-cabi-check.sh "$RUNNER_TEMP/ynx-project-control-cabi"'])
    need(lines(steps[12]) == ["      - name: " + names[12], "        run: |", "          set -euo pipefail", "          umask 077",
        '          python3 -B scripts/verify/seal-project-control-cabi.py "$RUNNER_TEMP/ynx-project-control-cabi"'])
    expected = ["      - name: " + names[13],
        "        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02", "        with:",
        "          name: ynx-project-control-cabi-native-${{ matrix.runner }}-${{ github.sha }}", "          path: |"]
    expected.extend("            ${{ runner.temp }}/ynx-project-control-cabi/delivery/" + leaf for leaf in
        ("libynx_project_control.a", "ynx_project_control.h", "SOURCE.json", "PUBLIC-RECEIPT.json", "PUBLIC-INTEROP.json"))
    expected.extend(["          if-no-files-found: error", "          retention-days: 7"])
    need(lines(steps[13]) == expected)

    # Exact dedicated DATA sealer: the wildcard upload below is safe only
    # behind this closed seven-file catalog, same executed archive/source pins,
    # fixed public headers/evidence and explicit absence of real authority or
    # private material. Reject extra commands as well as weakened predicates.
    need(lines(named[publisher_names[1]]) == lines(r"""      - name: Seal the same executed archive with dedicated publisher public evidence
        run: |
          set -euo pipefail
          umask 077
          python3 -B - <<'PY'
          import hashlib, json, os, shutil, stat, subprocess
          from pathlib import Path
          root = Path(os.environ['RUNNER_TEMP'])
          original = root / 'ynx-artifact-release-cabi/delivery/native-host'
          case = root / 'ynx-publisher-registration-cabi'
          out = case / 'delivery'
          out.mkdir(mode=0o700)
          def pin(path):
              s = path.lstat()
              if not stat.S_ISREG(s.st_mode) or s.st_nlink != 1 or not 0 < s.st_size <= 128 << 20:
                  raise RuntimeError('bounded original public leaf required')
              with path.open('rb') as source:
                  return dict(bytes=s.st_size, sha256=hashlib.file_digest(source, 'sha256').hexdigest())
          parent = json.loads((original / 'SOURCE.json').read_bytes())
          if (parent['commit'] != os.environ['GITHUB_SHA'] or parent['runId'] != os.environ['GITHUB_RUN_ID']
                  or not parent['actualCABIExecuted'] or not parent['nativeHostCoreTestsPassed']
                  or parent['crossCompiled'] or parent['privateMaterialIncluded']):
              raise RuntimeError('same executed native archive producer required')
          names = ('ynx_artifact_release.h', 'ynx_project_control.h', 'publisher_registration.h')
          for name in names:
              shutil.copyfile(Path('cmd/ynx-artifact-release-cabi') / name, out / name)
          shutil.copyfile(original / 'libynx_artifact_release.a', out / 'libynx_artifact_release.a')
          if pin(out / 'libynx_artifact_release.a') != parent['archive']:
              raise RuntimeError('shared archive changed after actual publisher calls')
          public_names = ('PUBLIC-INTEROP.json', 'PUBLIC-RECEIPT.json')
          for name in public_names:
              shutil.copyfile(case / 'input' / name, out / name)
          record = dict(version='YNX-PUBLISHER-REGISTRATION-CABI-CANDIDATE/v1', commit=parent['commit'],
              sourceTree=parent['sourceTree'], runId=parent['runId'], runAttempt=parent['runAttempt'],
              host=parent['host'], target=parent['target'], minimumSystemVersion=parent['minimumSystemVersion'],
              deploymentTargetEnvironment=parent['deploymentTargetEnvironment'], goVersion=parent['goVersion'],
              compilerVersion=parent['compilerVersion'], circl=parent['circl'], goMod=parent['goMod'], goSum=parent['goSum'],
              originalArchiveSource=pin(original / 'SOURCE.json'), archive=parent['archive'],
              sources=parent['sources'], headers={name:pin(out / name) for name in names},
              publicEvidence={name:pin(out / name) for name in public_names},
              abiVersion=1, functions=['YNXPublisherGenerateV1','YNXPublisherPoPSignV1','YNXPublisherCustodianSignV1'],
              capacities=dict(private=16384, public=8192, member=131072),
              suite=parent['suite'], callerRecipe='scripts/verify/publisher-registration-cabi-check.sh',
              actualCABIExecuted=True, independentGoDualANDVerified=True, typedN1Inspected=True,
              sharedOriginalArchive=True, syntheticTestKeysOnly=True, privateMaterialIncluded=False,
              crossCompiled=False, protectedMainCustodyVerified=False, sourceOwnerQualified=False,
              publisherAuthorized=False, nativeRootAuthorized=False, productInstalled=False,
              publicDeployment=False, pqActivation=False,
              cleanup='logical Clear/Destroy plus caller-owned transfer-buffer wipe; no physical provider erasure guarantee')
          with (out / 'SOURCE.json').open('x') as sink:
              sink.write(json.dumps(record, sort_keys=True, separators=(',', ':'))+'\n')
          if {p.name for p in out.iterdir()} != set(names) | set(public_names) | {'SOURCE.json','libynx_artifact_release.a'}:
              raise RuntimeError('closed publisher public artifact catalog differs')
          if subprocess.check_output(['git','status','--porcelain','--untracked-files=normal'], text=True):
              raise RuntimeError('publisher Native CI modified source checkout')
          print('YNX_PUBLISHER_REGISTRATION_CABI_CANDIDATE '+json.dumps(record,sort_keys=True,separators=(',',':')))
          PY"""))
    need(lines(named[publisher_names[2]]) == ["      - name: " + publisher_names[2],
        "        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02", "        with:",
        "          name: ynx-publisher-registration-cabi-native-${{ matrix.runner }}-${{ github.sha }}",
        "          path: ${{ runner.temp }}/ynx-publisher-registration-cabi/delivery/*",
        "          if-no-files-found: error", "          retention-days: 7"])


def assert_product_device_codec_workflow_contract(raw):
    """Require actual seven-case qualification from the ONE original suite."""
    _, steps = workflow_steps(raw)
    found = [step for step in steps if step.startswith(
        "      - name: Verify pure dual-PQ protocol and account authorization\n")]
    if len(found) != 1:
        raise AssertionError("one original full protocol suite required")
    pure = found[0]
    marker = "          # Retain the complete original suite, and qualify the new cache cases\n"
    expected = r"""      - name: Verify pure dual-PQ protocol and account authorization
        id: pqprotocol
        if: ${{ !(inputs.consensus_remote_e2e_retained_history || inputs.consensus_fresh_paired_business) && (!cancelled() && steps.identity.outcome == 'success') }}
        env:
          YNX_ACTION_INTEROP_OUT: ${{ runner.temp }}/ynx-native-action-public-interop.json
          YNX_IDE_ARTIFACT_PUBLIC_FIXTURE_OUT: ${{ runner.temp }}/ynx-ide-artifact-public.json
        run: |
          if ! go test -json -p 1 -count=1 -timeout=180s ./internal/ynxbatch > "$RUNNER_TEMP/ynx-product-device-codec-tests.jsonl"; then
            cat "$RUNNER_TEMP/ynx-product-device-codec-tests.jsonl"
            exit 1
          fi
          python3 -B - <<'PY'
          import json, os
          from pathlib import Path
          events = [json.loads(line) for line in (Path(os.environ['RUNNER_TEMP']) / 'ynx-product-device-codec-tests.jsonl').read_text().splitlines()]
          required = ['TestProductSessionDeviceV4FixedE5AndDistinctAccountPair', 'TestProductSessionDeviceV4CanonicalOriginalsRejectAliases', 'TestProductSessionDeviceV4Registration20Values', 'TestProductSessionDeviceV4Challenge26AndAccountTuple', 'TestProductSessionDeviceV4URLAndPlatformContracts', 'TestProductSessionDeviceV4BindingBoundsAndDetachment', 'TestProductSessionDeviceV4MemberN1AndActualAND']
          for name in required:
              terminal = [event['Action'] for event in events if event.get('Test') == name and event['Action'] in ('pass', 'fail', 'skip')]
              if terminal != ['pass']:
                  raise RuntimeError('fixed product device codec did not execute and pass: ' + name)
          print('YNX_PRODUCT_DEVICE_CODEC_TESTS ' + json.dumps(dict(sourceCommit=os.environ['GITHUB_SHA'], requiredPassed=required, suitePassed=True, sourceQualified=False), sort_keys=True))
          resource_package = 'github.com/JiahaoAlbus/YNX-Chain/internal/ynxbatch'
          resource_required = ['TestNetworkResourceConsentSoleSDKOriginalSevenFieldsAndAND', 'TestNetworkResourceConsentClosedOriginalGrammarAndBounds', 'TestNetworkResourceConsentFixedSignAndDestroyedKey', 'TestNetworkResourceConsentGoPublicInteropOriginal']
          for name in resource_required:
              terminal = [event['Action'] for event in events if event.get('Package') == resource_package and event.get('Test') == name and event['Action'] in ('pass', 'fail', 'skip')]
              if terminal != ['pass']:
                  raise RuntimeError('fixed resource consent codec did not execute and pass: ' + name)
          if any(event.get('Package') == resource_package and event.get('Test', '').startswith('TestNetworkResourceConsent') and event['Action'] in ('fail', 'skip') for event in events):
              raise RuntimeError('resource consent codec failure or skip retained')
          print('YNX_NETWORK_RESOURCE_CONSENT_CODEC_TESTS ' + json.dumps(dict(sourceCommit=os.environ['GITHUB_SHA'], requiredPassed=resource_required, suitePassed=True, sourceQualified=False, protectedPrincipalConnected=False, resourceExecutionAuthorized=False), sort_keys=True))
          PY
"""
    if pure.count(marker) != 1 or pure.split(marker, 1)[0] != expected:
        raise AssertionError("exact typed seven-case JSON qualification required")
    if pure.count("go test ") != 2 or pure.count("./internal/ynxbatch") != 1 or " -run " in pure or " -skip " in pure:
        raise AssertionError("new codec must reuse the original full suite once without filtering")


STATE_PARTITION_QUALIFIER = """state_partitions = [('state', '', '^(TestProofHost|TestCometMigrationReferenceLargeCanonicalPackageBootstrapRecovery$|TestProduction|TestPQLab|TestPQCurrent4WirePUBLICStrictFramesAndOSPeer$|TestPQLightProof|TestPQTransactionProof|TestPQConsensus(Light|Transaction|MigrationTransaction)ProofPublicFixture$|TestPQWalletPolicy)'), ('proof-wallet', '^(TestPQLightProof|TestPQTransactionProof|TestPQConsensus(Light|Transaction|MigrationTransaction)ProofPublicFixture$|TestPQWalletPolicy)', ''), ('production', '^TestProduction', ''), ('lab', '^TestPQLab', '^TestPQLab(Distributed|FinalizeTrace|LiveMaterials|Sender|PublicOwner|MultiOwner|OnlineSender|Checkpoint|ProofInputs|Workload)'), ('lab-network', '^TestPQLab(Distributed|FinalizeTrace)', ''), ('lab-live', '^TestPQLabLiveMaterials', '^TestPQLabLiveMaterialsCacheBoundOriginalSetupRequestResult$'), ('lab-caller', '^TestPQLab(Sender|PublicOwner|MultiOwner|OnlineSender|Checkpoint|ProofInputs|Workload)', ''), ('large-lab', '^TestPQLabLiveMaterialsCacheBoundOriginalSetupRequestResult$', '')]
state_opt_in_skips = ['TestFeeHistoryCost', 'TestABCITransferPerformance', 'TestCommitStorageMatchedPerformance', 'TestPQCheckpointAccessTwoUIDOriginalStateLayouts', 'TestPQCheckpointAccessUIDHelper', 'TestPQNetworkFourValidatorSignedBusinessConsumerAndIndependentFinality', 'TestPQNetworkFourValidatorOriginalStateTransitionAndRestart', 'TestPQNetworkFourValidatorFreshPairedBusinessAndPhaseTiming', 'TestPQNetworkFourValidatorRemoteSignerOriginalStateTransitionAndRestart', 'TestPQRemoteSignerNormalProcessColdRecoveryAndUnknown']
def qualify_state_partitions(events):
    # These are independent executions of one source/package, not partial
    # streams that may be combined to repair a failed or missing execution.
    import re
    package = 'github.com/JiahaoAlbus/YNX-Chain/internal/consensus'
    group_index, active, completed = -1, False, []
    seen, terminal, top_names, skipped = set(), {}, set(), []
    group_seen = set()
    for event in events:
        if not isinstance(event, dict) or event.get('Package') != package:
            raise RuntimeError('state partition contains a foreign package or non-object')
        action, name = event.get('Action'), event.get('Test')
        if action not in ('start', 'run', 'pause', 'cont', 'output', 'pass', 'skip'):
            raise RuntimeError('state partition failure or unsupported event')
        if action == 'start':
            if active or name is not None or group_index + 1 >= len(state_partitions):
                raise RuntimeError('state partition start is missing, overlapping or repeated')
            group_index += 1
            active, group_seen = True, set()
            continue
        if not active:
            raise RuntimeError('state event outside an original package execution')
        if name is None:
            if action == 'output':
                continue
            if action != 'pass' or not group_seen or any(n not in terminal for n in group_seen):
                raise RuntimeError('state package did not finish every original case')
            completed.append(state_partitions[group_index][0])
            active = False
            continue
        if not isinstance(name, str) or not name.startswith('Test') or not name:
            raise RuntimeError('state test name is absent or malformed')
        top = name.split('/', 1)[0]
        matches = [i for i, (_, run, skip) in enumerate(state_partitions)
                   if (not run or re.search(run, top)) and (not skip or not re.search(skip, top))]
        if matches != [group_index]:
            raise RuntimeError('state test omitted, overlapped or executed in another partition: ' + name)
        if action == 'run':
            if name in seen or (name != top and (top not in group_seen or top in terminal)):
                raise RuntimeError('state top or child ran more than once or without its parent: ' + name)
            seen.add(name)
            group_seen.add(name)
            if name == top:
                top_names.add(name)
        elif action in ('pass', 'skip'):
            if name not in group_seen or name in terminal:
                raise RuntimeError('state test terminal lacks its unique original run: ' + name)
            if action == 'skip':
                if name not in state_opt_in_skips:
                    raise RuntimeError('required state top or child skipped: ' + name)
                skipped.append(name)
            terminal[name] = action
        elif name not in group_seen or name in terminal:
            raise RuntimeError('state output or continuation lacks an active original case: ' + name)
    if active or completed != [g[0] for g in state_partitions] or set(terminal) != seen:
        raise RuntimeError('state partition stream is incomplete')
    return dict(groups=completed, topCount=len(top_names), testCount=len(seen),
                optInSkipped=sorted(skipped), suitePassed=True)
"""


COMBINED_VALIDATOR_KEYS_BLOCK = """combined_validator_keys_required = ['TestCombinedDetachedValidatorKeysSameOriginalBytesAndNormalization', 'TestCombinedDetachedValidatorKeysFirstFailureAndNoCandidate', 'TestCombinedDetachedValidatorKeysKeepsNestedOwnership']
def qualify_combined_validator_keys(events):
    package = 'github.com/JiahaoAlbus/YNX-Chain/internal/chain'
    if not events or any(not isinstance(e, dict) or e.get('Package') != package or
                        e.get('Action') not in ('start', 'run', 'pause', 'cont', 'output', 'pass') for e in events):
        raise RuntimeError('combined validator key stream failed, skipped or changed package')
    for name in combined_validator_keys_required:
        runs = [e for e in events if e.get('Test') == name and e.get('Action') == 'run']
        outcomes = [e['Action'] for e in events if e.get('Test') == name and e.get('Action') in ('pass', 'fail', 'skip')]
        if len(runs) != 1 or outcomes != ['pass']:
            raise RuntimeError('combined validator key test did not execute uniquely: ' + name)
    outcomes = [e['Action'] for e in events if 'Test' not in e and e.get('Action') in ('pass', 'fail', 'skip')]
    if outcomes != ['pass']:
        raise RuntimeError('combined validator key original package did not pass uniquely')
    return combined_validator_keys_required
combined_validator_keys_passed = qualify_combined_validator_keys(events)
print('YNX_COMBINED_VALIDATOR_KEYS_TESTS ' + json.dumps(dict(sourceCommit=os.environ['GITHUB_SHA'], requiredPassed=combined_validator_keys_passed, suitePassed=True, performanceMeasured=False, nativeGrant=False), sort_keys=True))
"""
COMBINED_MIGRATION_OWNER_BLOCK = """combined_owner_required = ['TestCombinedValidatedMigrationPrivateOwnerMatchesTwoPassBoundary']
for name in combined_owner_required:
    runs = [e for e in events if e.get('Test') == name and e.get('Action') == 'run']
    outcomes = [(e.get('Package'), e['Action']) for e in events if e.get('Test') == name and e.get('Action') in ('pass', 'fail', 'skip')]
    if len(runs) != 1 or runs[0].get('Package') != 'github.com/JiahaoAlbus/YNX-Chain/internal/consensus' or outcomes != [('github.com/JiahaoAlbus/YNX-Chain/internal/consensus', 'pass')]:
        raise RuntimeError('combined private migration owner did not execute uniquely: ' + name)
required += ['TestCombinedValidatedMigrationPrivateOwnerMatchesTwoPassBoundary']
"""


LIVE_COLD_OWNER_BLOCK = """live_cold_owner_required = ['TestPQLabLiveColdOwnerSameOriginalFullBoundary', 'TestPQLabLiveColdOwnerPreservesOriginalFirstCause', 'TestPQLabLiveColdOwnerNormalizationAndEncodingFirstCause']
def qualify_live_cold_owner(events):
    # Reuse the complete original partition stream guard: no detached PASS,
    # missing package, wrong group or failed/skipped child can qualify an owner.
    qualify_state_partitions(events)
    package = 'github.com/JiahaoAlbus/YNX-Chain/internal/consensus'
    for name in live_cold_owner_required:
        runs = [e for e in events if e.get('Test') == name and e.get('Action') == 'run']
        outcomes = [(e.get('Package'), e['Action']) for e in events if e.get('Test') == name and e.get('Action') in ('pass', 'fail', 'skip')]
        if len(runs) != 1 or runs[0].get('Package') != package or outcomes != [(package, 'pass')]:
            raise RuntimeError('live cold owner did not execute uniquely: ' + name)
    return live_cold_owner_required
"""
LIVE_COLD_OWNER_CALL = """live_cold_owner_passed = qualify_live_cold_owner(events)
print('YNX_LIVE_COLD_OWNER_TESTS ' + json.dumps(dict(sourceCommit=os.environ['GITHUB_SHA'], requiredPassed=live_cold_owner_passed, suitePassed=True, performanceMeasured=False, nativeGrant=False), sort_keys=True))
"""
LIVE_COLD_OWNER_REQUIRED = "required += ['TestPQLabLiveColdOwnerSameOriginalFullBoundary', 'TestPQLabLiveColdOwnerPreservesOriginalFirstCause', 'TestPQLabLiveColdOwnerNormalizationAndEncodingFirstCause']\n"


PUBLIC_OWNER_CORE_BLOCK = """public_owner_core_required = ['TestPQLabSenderHeldInputStatsOriginalCountsAndNoCacheGrowth', 'TestPQLabSenderHeldInputStatsNeverLoadsOrValidatesSources', 'TestPQLabPublicOwnerSessionOriginalIsolationAndWitness', 'TestPQLabPublicOwnerSessionProofAndOwnerRetirement']
def qualify_public_owner_core(events):
    qualify_state_partitions(events)
    package = 'github.com/JiahaoAlbus/YNX-Chain/internal/consensus'
    for name in public_owner_core_required:
        runs = [e for e in events if e.get('Test') == name and e.get('Action') == 'run']
        outcomes = [(e.get('Package'), e['Action']) for e in events if e.get('Test') == name and e.get('Action') in ('pass', 'fail', 'skip')]
        if len(runs) != 1 or runs[0].get('Package') != package or outcomes != [(package, 'pass')]:
            raise RuntimeError('public owner core did not execute uniquely: ' + name)
    return public_owner_core_required
"""
PUBLIC_OWNER_CORE_CALL = """public_owner_core_passed = qualify_public_owner_core(events)
print('YNX_PUBLIC_OWNER_CORE_TESTS ' + json.dumps(dict(sourceCommit=os.environ['GITHUB_SHA'], requiredPassed=public_owner_core_passed, suitePassed=True, performanceMeasured=False, nativeGrant=False), sort_keys=True))
"""
PUBLIC_OWNER_CORE_REQUIRED = """required += ['TestPQLabSenderHeldInputStatsOriginalCountsAndNoCacheGrowth', 'TestPQLabSenderHeldInputStatsNeverLoadsOrValidatesSources', 'TestPQLabPublicOwnerSessionOriginalIsolationAndWitness', 'TestPQLabPublicOwnerSessionProofAndOwnerRetirement']
"""
PUBLIC_OWNER_CLI_BLOCK = """public_owner_cli_required = ['TestPQLabSenderPUBLICOwnersOriginalStream', 'TestPQLabSenderPUBLICOwnersBoundedFramingAndLostAck', 'TestPQLabSenderPUBLICOwnersPreparedReady', 'TestPQLabSenderPUBLICOwnersPreparedReadyRefusals', 'TestPQLabSenderPUBLICOwnersPreparedReadyThenPrepareAndCurrentSign', 'TestPQLabPublicOwnerFailureDiagnosticActualRejection', 'TestPQLabPublicOwnerFailureDiagnosticClosedVocabulary']
required += ['TestPQLabSenderPUBLICOwnersOriginalStream', 'TestPQLabSenderPUBLICOwnersBoundedFramingAndLostAck', 'TestPQLabSenderPUBLICOwnersPreparedReady', 'TestPQLabSenderPUBLICOwnersPreparedReadyRefusals', 'TestPQLabSenderPUBLICOwnersPreparedReadyThenPrepareAndCurrentSign', 'TestPQLabPublicOwnerFailureDiagnosticActualRejection', 'TestPQLabPublicOwnerFailureDiagnosticClosedVocabulary']
def qualify_public_owner_cli(events):
    package = 'github.com/JiahaoAlbus/YNX-Chain/cmd/ynx-consensus-pq-lab'
    if any(not isinstance(e, dict) for e in events):
        raise RuntimeError('original lab CLI stream is malformed')
    build_notices = [e for e in events if e.get('Action') == 'build-output']
    if build_notices != events[:len(build_notices)] or any(set(e) != {'Action', 'ImportPath', 'Output'} or e['ImportPath'] != package + '.test' or not isinstance(e['Output'], str) or not e['Output'] for e in build_notices):
        raise RuntimeError('original lab CLI build diagnostic differs from its package')
    events = events[len(build_notices):]
    if not events or any(e.get('Package') != package or e.get('Action') not in ('start', 'run', 'pause', 'cont', 'output', 'pass') for e in events):
        raise RuntimeError('original lab CLI stream failed, skipped or changed package')
    if [i for i, e in enumerate(events) if 'Test' not in e and e['Action'] == 'start'] != [0] or [i for i, e in enumerate(events) if 'Test' not in e and e['Action'] == 'pass'] != [len(events) - 1]:
        raise RuntimeError('original lab CLI package did not start and pass uniquely')
    seen, passed = set(), set()
    for event in events:
        name, action = event.get('Test'), event['Action']
        if name is None:
            continue
        if not isinstance(name, str) or not name or name.split('/')[0] not in required or any(not part for part in name.split('/')):
            raise RuntimeError('original lab CLI test differs from the required scope')
        parent = name.rsplit('/', 1)[0] if '/' in name else None
        if action == 'run':
            if name in seen or (parent is not None and (parent not in seen or parent in passed)):
                raise RuntimeError('original lab CLI run repeated or lacks active parent')
            seen.add(name)
        elif action == 'pass':
            if name not in seen or name in passed:
                raise RuntimeError('original lab CLI pass lacks its unique run')
            passed.add(name)
        elif action not in ('pause', 'cont', 'output') or name not in seen or name in passed:
            raise RuntimeError('original lab CLI event lacks its active run')
    if seen != passed or not set(required).issubset(passed):
        raise RuntimeError('original lab CLI top or child is incomplete')
    return public_owner_cli_required
public_owner_cli_passed = qualify_public_owner_cli(events)
print('YNX_PUBLIC_OWNER_CLI_TESTS ' + json.dumps(dict(sourceCommit=os.environ['GITHUB_SHA'], requiredPassed=public_owner_cli_passed, suitePassed=True, networkLoadMeasured=False, publicFinality=False, nativeGrant=False), sort_keys=True))
"""
PUBLIC_OWNER_CLI_ORIGINAL_REQUIRED = """required = ['TestPQLabSenderPUBLICReadyBeforeCommandsAndSeparateColdCost', 'TestPQLabSenderPUBLICTimingsWithoutReadyRetainsColdCost', 'TestPQLabCalleeElapsedPUBLICColdSingleBefore', 'TestPQLabCalleeElapsedPUBLICSameInputCurrentReadBeforeAfter', 'TestPQLabCheckpointCacheFallbackLargeOriginal', 'TestPQLabCheckpointCacheFallbackOnlyExactBound', 'TestPQLabCheckpointCacheFallbackRereadsOriginalAndCurrent']
"""


SENDER_PARENT_PERSISTENCE_BLOCK = "sender_parent_persistence_required = ['TestPQLabSenderPUBLICOperationParentPersistenceBarrier', 'TestPQLabSenderPUBLICOperationParentFailurePreservesUnknown', 'TestPQLabSenderPUBLICPersistenceRolesKeepOriginalWrites', 'TestPQLabSenderPUBLICWorkloadPublicationAncestorBarriers', 'TestPQLabNetworkPUBLICFreshRootParentPersistence']\ndef qualify_sender_parent_persistence(events):\n    # A durability case never qualifies from a detached PASS or a partial group.\n    qualify_state_partitions(events)\n    package = 'github.com/JiahaoAlbus/YNX-Chain/internal/consensus'\n    for name in sender_parent_persistence_required:\n        runs = [e for e in events if e.get('Test') == name and e.get('Action') == 'run']\n        outcomes = [(e.get('Package'), e['Action']) for e in events if e.get('Test') == name and e.get('Action') in ('pass', 'fail', 'skip')]\n        if len(runs) != 1 or runs[0].get('Package') != package or outcomes != [(package, 'pass')]:\n            raise RuntimeError('sender parent persistence did not execute uniquely: ' + name)\n    return sender_parent_persistence_required\n"
SENDER_PARENT_PERSISTENCE_CALL = "sender_parent_persistence_passed = qualify_sender_parent_persistence(events)\nprint('YNX_SENDER_PARENT_PERSISTENCE_TESTS ' + json.dumps(dict(sourceCommit=os.environ['GITHUB_SHA'], requiredPassed=sender_parent_persistence_passed, suitePassed=True, powerCutTest=False, nativeGrant=False), sort_keys=True))\n"
SENDER_PARENT_PERSISTENCE_REQUIRED = "required += ['TestPQLabSenderPUBLICOperationParentPersistenceBarrier', 'TestPQLabSenderPUBLICOperationParentFailurePreservesUnknown', 'TestPQLabSenderPUBLICPersistenceRolesKeepOriginalWrites', 'TestPQLabSenderPUBLICWorkloadPublicationAncestorBarriers', 'TestPQLabNetworkPUBLICFreshRootParentPersistence']\n"


def assert_state_math_required_workflow_contract(step):
    """Keep all original cases exactly once across bounded source partitions."""
    required = re.findall(r"(?m)^          required = (.+)$", step)
    if required != [repr(["TestPQHistoryMathCacheN1ScopeAndBinding"]), repr(list(STATE_MATH_REQUIRED_TESTS))]:
        raise AssertionError("exact chain1/state40 actual terminal qualification required")
    command = ("          if ! YNX_PQ_NETWORK_E2E='' go test -json -p 1 -count=1 -timeout=180s "
               "-skip '^(TestProofHost|TestCometMigrationReferenceLargeCanonicalPackageBootstrapRecovery$|TestProduction|TestPQLab|TestPQCurrent4WirePUBLICStrictFramesAndOSPeer$|TestPQLightProof|TestPQTransactionProof|TestPQConsensus(Light|Transaction|MigrationTransaction)ProofPublicFixture$|TestPQWalletPolicy)' "
               "./internal/consensus > \"$RUNNER_TEMP/ynx-initial-cache-state-tests.jsonl\"; then\n")
    proof_command = '          if ! YNX_PQ_NETWORK_E2E=\'\' go test -json -p 1 -count=1 -timeout=180s -run \'^(TestPQLightProof|TestPQTransactionProof|TestPQConsensus(Light|Transaction|MigrationTransaction)ProofPublicFixture$|TestPQWalletPolicy)\' ./internal/consensus > "$RUNNER_TEMP/ynx-proof-wallet-state-tests.jsonl"; then\n            cat "$RUNNER_TEMP/ynx-proof-wallet-state-tests.jsonl"\n            exit 1\n          fi\n          cat "$RUNNER_TEMP/ynx-proof-wallet-state-tests.jsonl" >> "$RUNNER_TEMP/ynx-initial-cache-state-tests.jsonl"\n'
    production = ("          if ! YNX_PQ_NETWORK_E2E='' go test -json -p 1 -count=1 -timeout=180s "
                  "-run '^TestProduction' ./internal/consensus > \"$RUNNER_TEMP/ynx-production-operator-state-tests.jsonl\"; then\n")
    merge = ('          cat "$RUNNER_TEMP/ynx-production-operator-state-tests.jsonl" >> '
             '"$RUNNER_TEMP/ynx-initial-cache-state-tests.jsonl"\n')
    live = ("          if ! YNX_PQ_NETWORK_E2E='' go test -json -p 1 -count=1 -timeout=180s "
            "-run '^TestPQLab' -skip '^TestPQLab(Distributed|FinalizeTrace|LiveMaterials|Sender|PublicOwner|MultiOwner|OnlineSender|Checkpoint|ProofInputs|Workload)' ./internal/consensus > \"$RUNNER_TEMP/ynx-lab-state-tests.jsonl\"; then\n")
    live_merge = ('          cat "$RUNNER_TEMP/ynx-lab-state-tests.jsonl" >> '
                  '"$RUNNER_TEMP/ynx-initial-cache-state-tests.jsonl"\n')
    lab_network = "          if ! YNX_PQ_NETWORK_E2E='' go test -json -p 1 -count=1 -timeout=180s -run '^TestPQLab(Distributed|FinalizeTrace)' ./internal/consensus > \"$RUNNER_TEMP/ynx-lab-network-state-tests.jsonl\"; then\n"
    lab_network_merge = '          cat "$RUNNER_TEMP/ynx-lab-network-state-tests.jsonl" >> "$RUNNER_TEMP/ynx-initial-cache-state-tests.jsonl"\n'
    lab_live = "          if ! YNX_PQ_NETWORK_E2E='' go test -json -p 1 -count=1 -timeout=180s -run '^TestPQLabLiveMaterials' -skip '^TestPQLabLiveMaterialsCacheBoundOriginalSetupRequestResult$' ./internal/consensus > \"$RUNNER_TEMP/ynx-lab-live-state-tests.jsonl\"; then\n"
    lab_live_merge = '          cat "$RUNNER_TEMP/ynx-lab-live-state-tests.jsonl" >> "$RUNNER_TEMP/ynx-initial-cache-state-tests.jsonl"\n'
    caller = '          if ! YNX_PQ_NETWORK_E2E=\'\' go test -json -p 1 -count=1 -timeout=180s -run \'^TestPQLab(Sender|PublicOwner|MultiOwner|OnlineSender|Checkpoint|ProofInputs|Workload)\' ./internal/consensus > "$RUNNER_TEMP/ynx-lab-caller-state-tests.jsonl"; then\n'
    caller_merge = '          cat "$RUNNER_TEMP/ynx-lab-caller-state-tests.jsonl" >> "$RUNNER_TEMP/ynx-initial-cache-state-tests.jsonl"\n'
    live_required = "          required += ['TestPQLabLiveMaterialsOriginalAnchorContinuousProofAndSenderConfirm', 'TestPQLabLiveMaterialsBoundedPolicyNoSyntheticAuthority', 'TestPQLabLiveMaterialsIndependentAnchorAndEitherBranchRefusal']\n"
    live_fallback_required = "          required += ['TestPQLabLiveMaterialsCacheBoundOriginalSetupRequestResult', 'TestPQLabLiveMaterialsCacheFallbackOnlyExactBound', 'TestPQLabLiveMaterialsUncachedOriginalCurrentAndClose']\n"
    large_live = '          if ! YNX_PQ_NETWORK_E2E=\'\' go test -json -p 1 -count=1 -timeout=180s -run \'^TestPQLabLiveMaterialsCacheBoundOriginalSetupRequestResult$\' ./internal/consensus > "$RUNNER_TEMP/ynx-lab-large-source-tests.jsonl"; then\n'
    large_live_merge = '          cat "$RUNNER_TEMP/ynx-lab-large-source-tests.jsonl" >> "$RUNNER_TEMP/ynx-initial-cache-state-tests.jsonl"\n'
    terminal = ("              matches = [event for event in events if event.get('Test') == name and "
                "event['Action'] in ('pass', 'fail', 'skip')]\n"
                "              assert len(matches) == 1 and matches[0]['Action'] == 'pass', (name, matches)\n")
    if (step.count(command) != 1 or step.count(production) != 1 or step.count(merge) != 1 or
            step.count(live) != 1 or step.count(live_merge) != 1 or step.count(lab_network) != 1 or step.count(lab_network_merge) != 1 or step.count(lab_live) != 1 or step.count(lab_live_merge) != 1 or step.count(live_required) != 1 or
            step.count(live_fallback_required) != 1 or
            step.count(large_live) != 1 or step.count(large_live_merge) != 1 or
            step.count(caller) != 1 or step.count(caller_merge) != 1 or
            step.count("./internal/consensus") != 8 or
            step.count(proof_command) != 1 or
            step.count("".join("          " + line + "\n" for line in STATE_PARTITION_QUALIFIER.splitlines())) != 1 or
            step.count("          state_partition_summary = qualify_state_partitions(events)\n") != 1 or
            step.count(terminal) != 2 or step.count("            exit 1\n") != 9 or
            "          required = []" in step or "          for name in required:\n" not in step):
        raise AssertionError("state40 must run once with exact unique PASS events and retained failures")
    for value in ("YNX_PQ_ENROLLMENT_PRIVATE_FIXTURE_MODE: ''", "YNX_PQ_ENROLLMENT_PRIVATE_FIXTURE_ROOT: ''",
                  "runpy.run_path('scripts/verify/qualify_pq_private_synthetic_ci.py')['qualify'](events)"):
        if step.count(value) != 1:
            raise AssertionError('private synthetic safety tests must run without retaining private fixture')
    chain_command = "          if ! go test -json -p 1 -count=1 -timeout=180s -run '^(TestConsensusMigration|TestConsensusSponsor|TestPQHistoryMathCache|TestCombinedDetachedValidatorKeys)' ./internal/chain > \"$RUNNER_TEMP/ynx-native-history-chain-tests.jsonl\"; then\n"
    if step.count(chain_command) != 1:
        raise AssertionError("complete original chain selector must include the three combined validator cases")
    for block in (COMBINED_VALIDATOR_KEYS_BLOCK, COMBINED_MIGRATION_OWNER_BLOCK):
        if step.count("".join("          " + line + "\n" for line in block.splitlines())) != 1:
            raise AssertionError("combined full-validation regressions require exact unique original execution")
    for block in (LIVE_COLD_OWNER_BLOCK, LIVE_COLD_OWNER_CALL, LIVE_COLD_OWNER_REQUIRED):
        if step.count("".join("          " + line + "\n" for line in block.splitlines())) != 1:
            raise AssertionError("live cold owner requires both actual cases and the complete original stream")
    for block in (PUBLIC_OWNER_CORE_BLOCK, PUBLIC_OWNER_CORE_CALL, PUBLIC_OWNER_CORE_REQUIRED):
        if step.count("".join("          " + line + "\n" for line in block.splitlines())) != 1:
            raise AssertionError("public owner core requires exact original cases and whole-stream closure")
    if step.count("          required += ['TestPQHistoryPolicyCallKeepsOriginalEarlyFailure']\n") != 1:
        raise AssertionError("history policy original early-failure case must execute and pass")
    if step.count("          required += ['TestABCIPublicTraceFullStateAndAppHashEveryHeight']\n") != 1:
        raise AssertionError("fixed public trace regression must execute once and pass")
    if step.count("          required += ['TestPQLabEnrollmentOriginalProofsSameChain', 'TestPQLabEnrollmentOriginalLegacyFundingProof', 'TestPQLabEnrollmentCLIPublicFixture', 'TestPQLabEnrollmentLegacyCLIPublicFixture', 'TestPQLabEnrollmentOriginalDurableSameChainAndCold', 'TestPQLabEnrollmentOriginalUnknownPreservesCrashWindows', 'TestPQLabEnrollmentOriginalRequestAndResultTampering', 'TestPQLabEnrollmentOriginalPostSignCheckpointChangeUnknown', 'TestPQLabEnrollmentOriginalConfirmationSameChainAndCold', 'TestPQLabEnrollmentOriginalRejectedABCIStateSemantics']\n") != 1:
        raise AssertionError("both original enrollment proof cases must execute and pass")
    for block in (SENDER_PARENT_PERSISTENCE_BLOCK, SENDER_PARENT_PERSISTENCE_CALL, SENDER_PARENT_PERSISTENCE_REQUIRED):
        if step.count("".join("          " + line + "\n" for line in block.splitlines())) != 1:
            raise AssertionError("five original sender persistence cases require unique complete-stream qualification")
    commands = (command, proof_command, production, live, caller, large_live)
    if [step.index(c) for c in commands] != sorted(step.index(c) for c in commands):
        raise AssertionError("state partition execution order changed")


def assert_runtime_gateway_identity_workflow_contract(raw):
    """The normal build must observe its actual ELF, never synthesize identity."""
    _, steps = workflow_steps(raw, "protocol-delivery")
    found = [step for step in steps if step.startswith(
        "      - name: Build public Linux runtime candidate without starting services\n")]
    if len(found) != 1:
        raise AssertionError("one original runtime build required")
    step = found[0]
    required = (
        'YNX_RUNTIME_GATEWAY_COMMIT=$GITHUB_SHA',
        'YNX_RUNTIME_BUILD_OBSERVATION="$RUNNER_TEMP/ynx-pq-runtime-gateway-build-info.json"',
        'export YNX_RUNTIME_BUILD_TIME YNX_RUNTIME_BUILD_OBSERVATION',
        'go build -p 1 -trimpath -buildvcs=true -ldflags "-X main.buildCommit=$YNX_RUNTIME_GATEWAY_COMMIT -X main.buildRelease=ynx-bft-gateway-${YNX_RUNTIME_GATEWAY_COMMIT:0:12} -X main.buildTime=$YNX_RUNTIME_BUILD_TIME" -o "$YNX_RUNTIME_CANDIDATE/ynx-bft-gatewayd" ./cmd/ynx-bft-gatewayd',
        '(set -C; timeout 5s "$YNX_RUNTIME_CANDIDATE/ynx-bft-gatewayd" --build-info --comet-rpc not-a-url --http invalid-address --migration-height 1 >"$YNX_RUNTIME_BUILD_OBSERVATION")',
        "observation = Path(os.environ['YNX_RUNTIME_BUILD_OBSERVATION'])",
        'if not 0 < observation.stat().st_size <= 1024:',
        "gateway_build = json.loads(observation.read_text(encoding='utf8'))",
        "expected_build = dict(commit=os.environ['GITHUB_SHA'],",
        "release='ynx-bft-gateway-' + os.environ['GITHUB_SHA'][:12],",
        "buildTime=os.environ['YNX_RUNTIME_BUILD_TIME'])",
        'if gateway_build != expected_build:',
        "print('YNX_GATEWAY_BUILD_IDENTITY ' + json.dumps(dict(sourceCommit=os.environ['GITHUB_SHA'],",
        "binary=binaries['ynx-bft-gatewayd'], build=gateway_build,",
        "runtimeStarted=False, publicDeployment=False, pqActivation=False), sort_keys=True, separators=(',', ':')))",
    )
    lines = [line.strip() for line in step.splitlines()]
    if any(lines.count(line) != 1 for line in required):
        raise AssertionError("runtime gateway build/observation identity changed")
    if lines.index(required[3]) >= lines.index(required[4]) or lines.index(required[4]) >= lines.index(required[5]):
        raise AssertionError("actual runtime identity observation must follow its build")
    clean_required = (
        'YNX_RUNTIME_SOURCE="$RUNNER_TEMP/ynx-pq-runtime-source-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"',
        'YNX_RUNTIME_EXPECTED_TREE=$(git rev-parse "$GITHUB_SHA^{tree}")',
        'test ! -e "$YNX_RUNTIME_SOURCE" && test ! -L "$YNX_RUNTIME_SOURCE"',
        'git init "$YNX_RUNTIME_SOURCE"',
        'git -C "$YNX_RUNTIME_SOURCE" fetch --no-tags --depth=1 "$GITHUB_WORKSPACE" "$GITHUB_SHA"',
        'git -C "$YNX_RUNTIME_SOURCE" checkout --detach "$GITHUB_SHA"',
        'test -d "$YNX_RUNTIME_SOURCE/.git" && test ! -L "$YNX_RUNTIME_SOURCE/.git"',
        'test ! -e "$YNX_RUNTIME_SOURCE/.git/objects/info/alternates"',
        'cd "$YNX_RUNTIME_SOURCE"',
        'YNX_RUNTIME_BEFORE_HEAD=$(git rev-parse HEAD)',
        'YNX_RUNTIME_BEFORE_TREE=$(git rev-parse HEAD^{tree})',
        'YNX_RUNTIME_BEFORE_STATUS=$(git status --porcelain --untracked-files=all)',
        'test "$YNX_RUNTIME_BEFORE_HEAD" = "$GITHUB_SHA"',
        'test "$YNX_RUNTIME_BEFORE_TREE" = "$YNX_RUNTIME_EXPECTED_TREE"',
        'test -z "$YNX_RUNTIME_BEFORE_STATUS"',
        'for YNX_RUNTIME_COMMAND in ynx-abci ynx-comet ynx-consensus-keycheck ynx-consensus-package ynx-consensus-pq-key-init ynx-consensus-proof-verify ynx-consensus-pq-remote-signer; do',
        'go build -p 1 -trimpath -buildvcs=true -o "$YNX_RUNTIME_CANDIDATE/$YNX_RUNTIME_COMMAND" "./cmd/$YNX_RUNTIME_COMMAND"',
        "result = subprocess.run(['go', 'version', '-m', str(path)], cwd=source_root,",
        'go_infos[name] = go_info(path)',
        'source_after = source_observation()',
        'if source_after != source_before:',
    )
    if any(lines.count(line) != 1 for line in clean_required):
        raise AssertionError("eight runtime ELFs must come from their exact independent clean source")
    if not (lines.index(clean_required[3]) < lines.index(clean_required[4]) < lines.index(clean_required[5])
            < lines.index(clean_required[6]) < lines.index(clean_required[7]) < lines.index(clean_required[8])
            < lines.index(clean_required[11]) < lines.index(clean_required[15]) < lines.index(required[3])
            < lines.index(clean_required[18]) < lines.index(clean_required[19])):
        raise AssertionError("runtime clean source and actual Go metadata checks must bracket all builds")
    for token in ("source_before != dict(head=os.environ['GITHUB_SHA'], tree=os.environ['YNX_RUNTIME_EXPECTED_TREE'], porcelain='')",
                  "settings.get('vcs.revision') != os.environ['GITHUB_SHA']", "settings.get('vcs.modified') != 'false'",
                  "key in settings", "timeout=5, check=False", "len(result.stdout) <= 65536",
                  "print('YNX_LINUX_RUNTIME_CLEAN_BUILD '", "sourceClean=(source_after['porcelain'] == '')", "goInfo=go_infos"):
        if token not in step:
            raise AssertionError("actual eight-ELF clean VCS metadata/readback required")
    if any(token in step for token in ('-buildvcs=false', '-buildvcs=auto', 'git clean ', 'git reset ', 'worktree remove ',
                                       'git worktree add ', 'cp "$YNX_REMOTE_BUILD/ynx-consensus-pq-remote-signer"')):
        raise AssertionError("runtime source and VCS metadata cannot be cleaned, bypassed or substituted")


def assert_macos_source_register_workflow_contract(raw):
    """Check supply boundaries; the CI build/seal checks the actual artifacts."""
    job, steps = workflow_steps(raw, "proof-verifier-macos")
    def need(value):
        if not value:
            raise AssertionError("normal macOS SourceOwner registration supply changed")
    named = lambda name: [step for step in steps if step.startswith("      - name: " + name + "\n")]
    builds = named("Build the normal macOS SourceOwner registration CLI without executing it")
    uploads = named("Upload only public macOS SourceOwner registration executables and exact source pins")
    need(len(builds) == len(uploads) == 1 and "continue-on-error:" not in job and "permissions:" not in job)
    need("    timeout-minutes: 12\n" in job)
    build, upload = builds[0], uploads[0]
    need(steps.index(build) < steps.index(upload) and not re.search(r"(?m)^        if:", build + upload))
    need("        timeout-minutes: 5\n" in build and "        timeout-minutes: 1\n" in upload)
    need("set -euo pipefail" in build and "||" not in build.split("        run: |\n", 1)[1] and not re.search(r"\bsudo\b", build + upload))
    parts = build.split("          python3 -B - <<'PY'\n")
    need(len(parts) == 2 and "for YNX_MAC_REGISTER_ARCH in arm64 amd64; do" in parts[0])
    command = 'CGO_ENABLED=0 GOOS=darwin GOARCH="$YNX_MAC_REGISTER_ARCH" go build -p 1 -trimpath -o "$YNX_MAC_REGISTER/ynx-comet-darwin-$YNX_MAC_REGISTER_ARCH" ./cmd/ynx-comet'
    need(parts[0].count(command) == 1 and not any("ynx-comet-darwin-" in line and " go build " not in line for line in parts[0].splitlines()))
    need('test "$(git rev-parse HEAD)" = "$GITHUB_SHA"' in build and build.count('test -z "$(git status --porcelain --untracked-files=normal)"') == 2)
    body = parts[1].split("          PY\n")
    need(len(body) == 2 and body[1].strip() == 'test -z "$(git status --porcelain --untracked-files=normal)"')
    need(body[0].count("subprocess.check_output(") == 4 and not re.search(r"\b(?:subprocess\.(?:Popen|run|call|check_call)|os\.(?:system|popen|exec\w*)|exec|eval)\s*\(", body[0]))
    evidence = ("hashlib.file_digest(source, 'sha256')", "binaries[name] = pin(path)",
        "head[:4] != b'\\xcf\\xfa\\xed\\xfe'", "0x0100000c", "0x01000007", "head[12:16])[0] != 2",
        "gitBlob=subprocess.check_output(['git','rev-parse','HEAD:'+name]", "sourceTree=subprocess.check_output(['git','rev-parse','HEAD^{tree}']",
        "pin(Path(name))", "'internal/consensus/proof_host_selection.go'", "'cmd/ynx-comet/register_proof_host_source.go'", "'cmd/ynx-comet/main.go'",
        "RegisterProofHostSourceCatalogForWallet", "requestMaxBytes=4096", "resultFields=['catalogPath','catalogSha256']",
        "executed=False", "nativeRootAuthorized=False", "productInstalled=False")
    need(all(token in body[0] for token in evidence))
    files = ["ynx-comet-darwin-arm64", "ynx-comet-darwin-amd64", "SOURCE.json"]
    need(re.findall(r"(?m)^            (.+)$", upload) == ["${{ runner.temp }}/ynx-pq-macos-proof-source-register/" + name for name in files])
    need("          path: |\n" in upload and "          if-no-files-found: error\n" in upload)
    need("uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02" in upload)
    need(re.findall(r"(?m)^          name: (.+)$", upload) == ["ynx-pq-macos-proof-source-register-${{ github.sha }}"])
    old_build = named("Build only the existing offline verifier for macOS callers")
    old_upload = named("Upload only public macOS verifier executables and exact source pins")
    need(len(old_build) == len(old_upload) == 1 and steps.index(old_build[0]) < steps.index(old_upload[0]) < steps.index(build))
    need("          name: ynx-pq-macos-proof-verifier-${{ github.sha }}\n" in old_upload[0])
    need("          path: ${{ runner.temp }}/ynx-pq-macos-proof-verifier\n" in old_upload[0])


def assert_signed_business_supply_workflow_contract(raw):
    """Normal build supply only; never qualifies or executes a network window."""
    job, steps = workflow_steps(raw, "protocol-delivery")

    def need(value):
        if not value:
            raise AssertionError("signed-business normal build/source supply changed")

    def one(name):
        found = [step for step in steps if step.startswith("      - name: " + name + "\n")]
        need(len(found) == 1)
        return found[0]

    checkout = one("Checkout the exact signed-business performance client source")
    build = one("Build and seal the exact signed-business inputs without starting nodes")
    upload = one("Upload only the exact public signed-business build inputs")
    normal_runtime = one("Build public Linux runtime candidate without starting services")
    normal_test = one("Build and pin normal signer process binaries without running them")
    candidate_delivery = one("Verify original candidate delivery with pinned archive permissions")
    runtime_upload = one("Upload only public Linux runtime candidate")
    condition = "${{ !(inputs.consensus_remote_e2e_retained_history || inputs.consensus_fresh_paired_business) && (success() && github.event_name == 'push') }}"
    for step in (checkout, build):
        need(re.findall(r"(?m)^        if: (.+)$", step) == [condition])
    need(steps.index(normal_test) < steps.index(normal_runtime) < steps.index(candidate_delivery)
         < steps.index(runtime_upload) < steps.index(checkout) < steps.index(build) < steps.index(upload))
    need("    timeout-minutes: 12\n" in job and "continue-on-error:" not in job)
    need("uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1" in checkout)
    need("          repository: JiahaoAlbus/YNX-Chain\n" in checkout
         and "          ref: 3f5b1ce792616b01b38fe4320c6d4d83fbcc22a0\n" in checkout
         and "          path: qa-signed-business-performance-client\n" in checkout
         and "          persist-credentials: false\n" in checkout)
    need("        id: pqsignedbusinessbuild\n" in build and "        timeout-minutes: 3\n" in build
         and "          GOTOOLCHAIN: local\n" in build)
    parts = build.split("          python3 -B - <<'PY'\n")
    need(len(parts) == 2)
    shell, body = parts
    command = 'go -C qa-signed-business-performance-client build -p 1 -trimpath -mod=readonly -o "$YNX_SIGNED_BUSINESS/build/ynx-consensus-perf-client" ./cmd/ynx-consensus-perf-client'
    need(shell.count(command) == 1 and "go test " not in shell and "go run " not in shell)
    for token in ('set -euo pipefail', 'umask 077', 'test "$(git rev-parse HEAD)" = "$GITHUB_SHA"',
                  "rev-parse HEAD)\" = '3f5b1ce792616b01b38fe4320c6d4d83fbcc22a0'",
                  "rev-parse HEAD^{tree})\" = '2fb228ab5646fad232e0e06f2dd26a5ba30bb372'",
                  "rev-parse HEAD:cmd/ynx-consensus-perf-client)\" = '4762ac0be18454c3504939cb2d9e232cdbfc1114'",
                  "rev-parse HEAD:go.mod)\" = '622faa4b1c6f388d855a8a7f031bb78a5f20dfb4'",
                  "rev-parse HEAD:go.sum)\" = '994c2b5795bc8d495199930d841c0e66f13e7a40'",
                  'mkdir -m 0700 "$YNX_SIGNED_BUSINESS" "$YNX_SIGNED_BUSINESS/build" "$YNX_SIGNED_BUSINESS/source"',
                  'git -C qa-signed-business-performance-client diff --exit-code'):
        need(token in shell)
    need(not re.search(r"\b(?:subprocess\.(?:Popen|run|call|check_call)|os\.(?:system|popen|exec\w*)|exec|eval)\s*\(", body))
    for forbidden in ("-test.run", "YNX_PQ_NETWORK_BUSINESS_E2E=", "YNX_PQ_NETWORK_BUSINESS_E2E:", "--consensus-signed-business", "|| true"):
        need(forbidden not in build)
    for token in ("leaves = ('internal/consensus/pq_network_e2e_test.go', 'internal/consensus/pq_network_business_test.go')",
                  "names = ('consensus.test', 'ynx-bft-gatewayd', 'ynx-consensus-perf-client', 'ynx-consensus-proof-verify')",
                  "header[:6] != b'\\x7fELF\\x02\\x01'", "header[18:20] != b'\\x3e\\x00'",
                  "s.st_mtime_ns, s.st_ctime_ns", "identity(before) != identity(os.fstat(source.fileno()))",
                  "identity(before) != identity(path.lstat())", "destination.open('xb')", "os.fsync(target.fileno())",
                  "read_record(remote / 'SOURCE.json', os.environ['YNX_REMOTE_MANIFEST_SHA'])",
                  "read_record(runtime / 'SOURCE.json', os.environ['YNX_RUNTIME_MANIFEST_SHA'])",
                  "remote_source['commit'] != commit or runtime_source['commit'] != commit",
                  "remote_source['binaries']['consensus.test']['sha256'] != os.environ['YNX_REMOTE_TEST_SHA']",
                  "copy(remote / 'consensus.test', root / 'build/consensus.test', remote_source['binaries']['consensus.test'], 128 << 20, True)",
                  "copy(runtime / name, root / 'build' / name, runtime_source['binaries'][name], 128 << 20, True)",
                  "len({item['sha256'] for item in binaries.values()}) != 4", "sum(item['bytes'] for item in binaries.values()) > 512 << 20",
                  "['git', 'hash-object', leaf]", "copy(source_root / leaf, root / 'source' / leaf, expected, 256 << 10)",
                  "manifest = dict(version='YNX-PQ-NETWORK-BUSINESS-BUILD/v1', protocolCommit=commit,",
                  "performanceClientCommit=client_commit, sourceRoot=str(source_root), sourceLeaves=source_leaves, binaries=binaries)",
                  "write(root / 'build/business-manifest.json', manifest)", "version='YNX-PQ-NETWORK-BUSINESS-SUPPLY/v1', classification='data'",
                  "relocationRequiresVerifiedOriginalSourceAndFreshNormalCallerManifest=True",
                  "relocatedAbsoluteManifestRunnable=False, preparedRecipeSupplied=False",
                  "binariesExecuted=False, nodesStarted=False, workloadExecuted=False, authorityGranted=False, publicDeployment=False, pqActivation=False",
                  "actual != set(files) | {'SOURCE.json'}", "set(names) | {'business-manifest.json'}",
                  "print('YNX_PQ_SIGNED_BUSINESS_BUILD_SOURCE_PIN '", "print('YNX_PQ_SIGNED_BUSINESS_BUILD_MANIFEST_PIN '"):
        need(token in body)
    need("target.write('YNX_RUNTIME_MANIFEST_SHA=' + pin(root / 'SOURCE.json')['sha256'] + '\\n')" in normal_runtime)
    need(re.findall(r"(?m)^        if: (.+)$", upload) == ["${{ !(inputs.consensus_remote_e2e_retained_history || inputs.consensus_fresh_paired_business) && (success() && github.event_name == 'push' && steps.pqsignedbusinessbuild.outcome == 'success') }}"])
    need("        id: pqsignedbusinessupload\n" in upload and "uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02" in upload)
    need("          name: ynx-pq-signed-business-build-${{ github.sha }}-${{ github.run_id }}-${{ github.run_attempt }}\n" in upload)
    files = ("SOURCE.json", "build/business-manifest.json", "build/consensus.test", "build/ynx-bft-gatewayd",
             "build/ynx-consensus-perf-client", "build/ynx-consensus-proof-verify",
             "source/internal/consensus/pq_network_e2e_test.go", "source/internal/consensus/pq_network_business_test.go")
    need(re.findall(r"(?m)^            (.+)$", upload) == ["${{ runner.temp }}/ynx-pq-signed-business-build/" + name for name in files])
    need("          path: |\n" in upload and "          if-no-files-found: error\n" in upload)


def assert_fresh_business_supply_workflow_contract(raw):
    """Fresh supply preserves the old profile and never executes a window."""
    job, steps = workflow_steps(raw, "protocol-delivery")

    def need(value):
        if not value:
            raise AssertionError("fresh paired-business normal supply contract changed")

    def one(name):
        found = [s for s in steps if s.startswith("      - name: " + name + "\n")]
        need(len(found) == 1)
        return found[0]

    previous = one("Upload only the exact public signed-business build inputs")
    receive = one("Receive the exact normal fresh performance client without executing it")
    seal = one("Seal the independent fresh paired-business public inputs without executing them")
    upload = one("Upload only the exact public fresh paired-business build inputs")
    need(steps.index(previous) < steps.index(receive) < steps.index(seal) < steps.index(upload))
    need("    timeout-minutes: 12\n" in job and "continue-on-error:" not in job)
    for step, dependency in ((receive, "pqsignedbusinessupload"), (seal, "pqfreshclient"), (upload, "pqfreshbusinessbuild")):
        branch = "github.ref != 'refs/heads/codex/ynx-pq-perf-integration' && " if step is seal else ''
        need(re.findall(r"(?m)^        if: (.+)$", step) == ["${{ !(inputs.consensus_remote_e2e_retained_history || inputs.consensus_fresh_paired_business) && (success() && github.event_name == 'push' && " + branch + "steps." + dependency + ".outcome == 'success') }}"])
        need("|| true" not in step and "continue-on-error:" not in step)
    need("        timeout-minutes: 2\n" in receive and "        timeout-minutes: 2\n" in seal)
    need("          GH_TOKEN: ${{ github.token }}\n" in receive and "timeout 90s /bin/bash -euo pipefail" in receive)
    for endpoint, limit in (("runs/42358365813", 131073), ("artifacts/13569070487", 65537), ("artifacts/13569070487/zip", 33554433)):
        need(receive.count("gh api --method GET repos/JiahaoAlbus/YNX-Chain/actions/" + endpoint + " | head -c " + str(limit) + " >") == 1)
    for pin in ("9d91a7ff9fcffb57c08553f6f321a7b0702a38a6d00cf411718377823240a43a",
                "40aff3ccf799ae084897b37a9661c3e49914f9de13cc0cca8c94c158b6469ce9",
                "a34a55a856e021c71565b1155b2767951e73147771841fc80f73f6e582a6edec",
                "25ef00fcb1241abeb208239a07e2273fd90af5cc9c7a848254631b7bd91fd603"):
        need(pin in receive and pin in seal)
    for token in ("producer = '5eca0a866b85b82fb756ab290f346b05b9cc8f12'",
                  "build_producer = 'da3060e150e2bd0f5695d67a76f3b30fafd1c696'",
                  "run.get('id') != 42358365813", "run.get('head_sha') != producer",
                  "run.get('event') != 'push'", "run.get('path') != '.github/workflows/pq-client-retained-reissue.yml'",
                  "run.get('workflow_id') != 410193143", "type(run.get('run_attempt')) is not int", "run.get('run_attempt') != 1",
                  "run.get('head_branch') != 'ynx-pq-client-retained-reissue-20261107'",
                  "run.get('repository', {}).get('id') != 1285041796", "run.get('head_repository', {}).get('id') != 1285041796",
                  "run.get('repository', {}).get('full_name') != 'JiahaoAlbus/YNX-Chain'", "run.get('head_repository', {}).get('full_name') != 'JiahaoAlbus/YNX-Chain'",
                  "run.get('repository', {}).get('fork') is not False", "run.get('head_repository', {}).get('fork') is not False",
                  "run.get('status') != 'completed'", "run.get('conclusion') != 'success'",
                  "artifact.get('id') != 13569070487", "artifact.get('name') != 'pq-client-retained-reissue-42358365813-1'",
                  "artifact.get('expired') is not False", "artifact.get('size_in_bytes') != 19074595",
                  "artifact.get('workflow_run', {}).get('id') != 42358365813", "artifact.get('workflow_run', {}).get('head_sha') != producer",
                  "artifact.get('workflow_run', {}).get('head_branch') != 'ynx-pq-client-retained-reissue-20261107'",
                  "artifact.get('workflow_run', {}).get('repository_id') != 1285041796", "artifact.get('workflow_run', {}).get('head_repository_id') != 1285041796",
                  "artifact.get('digest') != 'sha256:' + digest", "metadata.get('producerCommit') != build_producer",
                  "archive = bounded(root / 'client.zip', 32 << 20)", "len(archive) != 19074595",
                  "hashlib.sha256(archive).hexdigest() != digest", "len(entries) != 3",
                  "{entry.filename for entry in entries} != set(expected)", "stat.S_ISLNK(mode)",
                  "(len(raw), hashlib.sha256(raw).hexdigest()) != expected[entry.filename]"):
        need(token in receive)
    for token in ("70e7e450997a0ae77dbad5a8be3682f482c6ddd8", "4866cc3924c060eb6a29939915d39b1c5c625607",
                  "19b9fafcfbb3f434b9ff745fb785afb1d0741247",
                  "performanceClientProducerCommit='5eca0a866b85b82fb756ab290f346b05b9cc8f12'",
                  "performanceClientBuildProducerCommit='da3060e150e2bd0f5695d67a76f3b30fafd1c696'",
                  "performanceClientNormalRunId='42358365813', performanceClientArtifactId='13569070487'",
                  "919a942ecfe7e85582613b8a09a10c23443a671c104ef46e6c919fb7338994c1",
                  "YNX-PQ-NETWORK-FRESH-BUSINESS-BUILD/v1", "performanceClientTree=client_tree",
                  "'internal/consensus/pq_network_fresh_business_test.go'", "sourceRoot=str(source_root)",
                  "os.environ['YNX_SIGNED_BUSINESS_SOURCE_SHA']", "previous_source['protocolCommit'] != commit",
                  "copy(previous / 'build' / name", "copy(client / 'ynx-consensus-perf-client'",
                  "['git', 'hash-object', leaf]", "header[:6] != b'\\x7fELF\\x02\\x01'",
                  "identity(before) != identity(path.lstat())", "destination.open('xb')", "os.fsync(target.fileno())",
                  "actual != set(files) | {'SOURCE.json'}", "relocatedAbsoluteManifestRunnable=False",
                  "binariesExecuted=False, nodesStarted=False, workloadExecuted=False, authorityGranted=False",
                  "print('YNX_PQ_FRESH_BUSINESS_BUILD_SOURCE_PIN '"):
        need(token in seal)
    for forbidden in ("go build ", "go test ", "go run ", "-test.run", "YNX_PQ_NETWORK_FRESH_BUSINESS_E2E=", "YNX_PQ_NETWORK_FRESH_BUSINESS_E2E:", "--consensus-fresh-paired-business"):
        need(forbidden not in receive + seal)
    need(not re.search(r"\b(?:subprocess\.(?:Popen|run|call|check_call)|os\.(?:system|popen|exec\w*))\s*\(", seal))
    files = ("SOURCE.json", "build/business-manifest.json", "build/consensus.test", "build/ynx-bft-gatewayd",
             "build/ynx-consensus-perf-client", "build/ynx-consensus-proof-verify",
             "source/internal/consensus/pq_network_e2e_test.go", "source/internal/consensus/pq_network_business_test.go",
             "source/internal/consensus/pq_network_fresh_business_test.go", "client/SOURCE.json", "client/go-build-info.txt")
    need("uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02" in upload)
    need("          name: ynx-pq-fresh-paired-business-build-${{ github.sha }}-${{ github.run_id }}-${{ github.run_attempt }}\n" in upload)
    need("          path: |\n" in upload and "          if-no-files-found: error\n" in upload)
    need(re.findall(r"(?m)^            (.+)$", upload) == ["${{ runner.temp }}/ynx-pq-fresh-paired-business-build/" + name for name in files])


def assert_fresh_business_execution_workflow_contract(raw, relocation_source=None):
    """Source admission controls; these assertions never dispatch or run a node."""
    _, steps = workflow_steps(raw)

    def need(value):
        if not value:
            raise AssertionError("fresh paired-business original caller contract changed")

    def one(identifier):
        found = [step for step in steps if "        id: " + identifier + "\n" in step]
        need(len(found) == 1)
        return found[0]

    option = raw.split("      consensus_fresh_paired_business:\n", 1)
    need(len(option) == 2 and option[1].split("      remote_signer_process:\n", 1)[0].endswith(
        "        required: false\n        default: false\n        type: boolean\n"))
    identity, normal, prepare, network = (one(name) for name in ("identity", "normalci", "pqfreshprepare", "pqnetwork"))
    need('YNX_ENTRY_FRESH_BUSINESS: ${{ inputs.consensus_fresh_paired_business }}' in identity
         and '"$YNX_ENTRY_REMOTE_PROCESS" "${YNX_ENTRY_FRESH_BUSINESS:-false}"; do' in identity
         and 'test "$YNX_WINDOW_SELECTIONS" -le 1' in identity)
    need('if [ "${YNX_ENTRY_FRESH_BUSINESS:-false}" = \'true\' ]; then' in identity
         and '[[ "$YNX_ENTRY_CANDIDATE_SHA" == "${BASH_REMATCH[1]}"* ]]' in identity)
    need('YNX_NORMAL_FRESH_BUSINESS: ${{ inputs.consensus_fresh_paired_business }}' in normal
         and 'if [ "$YNX_NORMAL_FRESH_BUSINESS" = \'true\' ]; then' in normal
         and 'normal_args+=(--profile consensus-fresh-paired-business-v1)' in normal)
    expected = "${{ success() && github.event_name == 'workflow_dispatch' && inputs.consensus_fresh_paired_business && inputs.candidate_sha == github.sha && steps.identity.outcome == 'success' && steps.normalci.outcome == 'success' && !inputs.paired_n1 && !inputs.consensus_e2e && !inputs.consensus_e2e_retained_history && !inputs.consensus_remote_e2e_retained_history && !inputs.remote_signer_process }}"
    need(re.findall(r"(?m)^        if: (.+)$", prepare) == [expected]
         and "        timeout-minutes: 3\n" in prepare and 'GH_TOKEN: ${{ github.token }}' in prepare)
    body = prepare.split("        run: |\n", 1)[1]
    invocation = '          python3 -B scripts/verify/pq_fresh_client_relocation.py\n'
    need(body.count(invocation) == 1)
    if relocation_source is None:
        relocation_source = (Path(__file__).resolve().parents[2] / 'scripts/verify/pq_fresh_client_relocation.py').read_text()
    body += '\n' + relocation_source
    need("${{" not in body and "set -euo pipefail" in body and "set -o noclobber" in body)
    need('timeout 120s gh api --method GET "repos/JiahaoAlbus/YNX-Chain/actions/artifacts/$YNX_FRESH_ARTIFACT_ID/zip"' in body
         and 'head -c "$YNX_FRESH_ARCHIVE_BOUND"' in body)
    for token in ("gate['version'] != 'YNX-PQ-FRESH-NORMAL-CI/v1'", "gate['candidateSha'] != os.environ['GITHUB_SHA']",
                  "gate['currentRunId'] != os.environ['GITHUB_RUN_ID']", "gate['nodeStartAuthorized'] is not False",
                  "archive_pin == dict(bytes=gate['artifact']['archiveBytes'], sha256=gate['artifact']['archiveSHA256'])",
                  "len(entries) == len(catalog)", "{entry.filename for entry in entries} == catalog",
                  "stat.S_IFMT(entry.external_attr >> 16) in (0, stat.S_IFREG)",
                  "set(original) == set(keys)", "original['runId'] == gate['normalRunId']", "original['runAttempt'] == gate['normalRunAttempt']",
                  "original['protocolCommit'] == os.environ['GITHUB_SHA']", "original['protocolTree'] == subprocess.check_output",
                  "performanceClientProducerCommit performanceClientBuildProducerCommit performanceClientNormalRunId",
                  "original['performanceClientProducerCommit'] == '5eca0a866b85b82fb756ab290f346b05b9cc8f12'",
                  "original['performanceClientBuildProducerCommit'] == 'da3060e150e2bd0f5695d67a76f3b30fafd1c696'",
                  "original['performanceClientNormalRunId'] == '42358365813'", "original['performanceClientArtifactId'] == '13569070487'",
                  "original['performanceClientArchiveSHA256'] == '9d91a7ff9fcffb57c08553f6f321a7b0702a38a6d00cf411718377823240a43a'",
                  "pins = guard.consensus_business_source_pins(True)", "set(original['files']) == catalog - {'SOURCE.json'}",
                  "original['sourceLeaves'] == {key: pin['sha256'] for key, pin in pins.items()}",
                  "write(intake / 'SOURCE.json', source_raw)", "original['locationBoundManifest'] == dict(file='build/business-manifest.json'",
                  "dict(bytes=length, sha256=h.hexdigest()) == expected", "file_pin(destination, maximum) == expected",
                  "file_pin(source / leaf, 256 << 10) == original['files']['source/' + leaf]",
                  "original['sourceGitBlobs'][leaf]", "file_pin(intake / 'original.zip', 256 << 20) == archive_pin",
                  "dict(bytes=38595797, sha256='a34a55a856e021c71565b1155b2767951e73147771841fc80f73f6e582a6edec')",
                  "manifest_pin = write(build / 'business-manifest.json', encode(relocated))",
                  "businessManifestPin=dict(path=str(build / 'business-manifest.json'), sha256=manifest_pin['sha256'])",
                  "caps=guard.fixed_caps(guard.FRESH_BUSINESS_E2E_PROFILE)", "executionAuthorized=False",
                  "'-test.run=^TestPQNetworkFourValidatorFreshPairedBusinessAndPhaseTiming$'", "'-test.timeout=120s'",
                  "plan['environment'] = guard.consensus_business_environment(plan, build, True)",
                  "guard.validate_consensus_fresh_business_recipe(plan, case / 'prepared.json', inherited={})",
                  "originalSourcePin=file_pin(intake / 'SOURCE.json', 65536)", "originalArtifactUnchanged=True",
                  "nodesStarted=False, executionAuthorized=False, authorityGranted=False"):
        need(token in body)
    need("go build " not in body and "go test " not in body and "vcs.modified" not in body
         and not re.search(r"(?m)^\s+python3[^\n]*pq-paired-linux-window\.py[^\n]*--execute", body))
    need("build / 'SOURCE.json'" not in body and "case / 'SOURCE.json'" not in body)
    fresh_guard = 'scripts/loadtest/pq-paired-linux-window.py --consensus-fresh-paired-business'
    need(network.count(fresh_guard) == 1 and fresh_guard not in prepare
         and 'if [ "${YNX_PQ_FRESH_BUSINESS:-false}" = \'true\' ]; then' in network
         and 'if started > now or remaining < 150:' in network
         and network.index('if started > now or remaining < 150:') < network.index(fresh_guard))
    need(steps.index(identity) < steps.index(normal) < steps.index(prepare) < steps.index(network))
    public = next(step for step in steps if step.startswith("      - name: Preserve only public network-test logs and guard receipt\n"))
    need("inputs.consensus_fresh_paired_business && 'ynx-pq-fresh-paired-business'" in public)
    paths = re.findall(r"(?m)^            (.+)$", public)
    need(paths == ['${{ runner.temp }}/ynx-pq-network-${{ github.run_id }}-${{ github.run_attempt }}' + suffix for suffix in
        ('.receipt.json', '/prepared.json', '/go.stdout.log', '/go.stderr.log', '.file-sizes.json', '.build/business-manifest.json')]
        + ['${{ runner.temp }}/ynx-pq-fresh-intake-${{ github.run_id }}-${{ github.run_attempt }}/relocation.json'])


def assert_browser_verification_workflow_contract(raw):
    """Public source/CI wiring only; real browser evidence is emitted by its job."""
    job, steps = workflow_steps(raw, "browser-verification")

    def need(condition):
        if not condition:
            raise AssertionError("browser verification source contract changed; no browser execution claim")

    condition = ("github.event_name == 'push' && (github.ref == 'refs/heads/main' || "
                 "github.ref == 'refs/heads/codex/ynx-pq-public-upgrade' || "
                 "github.ref == 'refs/heads/codex/ynx-pq-perf-integration')")
    need("    if: " + condition + "\n" in job)
    need("    runs-on: ubuntu-24.04\n    timeout-minutes: 8\n" in job)
    need("      - 'packages/ynx-batch-v01/**'\n" in raw.split("  pull_request:", 1)[0])
    need("        working-directory: packages/ynx-batch-v01\n        shell: bash\n" in job)
    need("      NODE_OPTIONS: --max-old-space-size=256\n" in job)
    need("${{ runner." not in job.split("    steps:\n", 1)[0])
    need(len(steps) == 9)
    need("actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1" in steps[0]
         and "          ref: ${{ github.sha }}\n          persist-credentials: false\n" in steps[0])
    need("actions/setup-node@820762786026740c76f36085b0efc47a31fe5020" in steps[1]
         and "          node-version: '26.7.0'\n          check-latest: false\n" in steps[1])
    names = ["Bind the exact standalone public verification source snapshot",
             "Install only the original locked dual-PQ dependencies",
             "Record actual explicit portable library versions without native fallback",
             "Run the original codec and explicit portable Node public verification",
             "Verify the same public vectors through real headless browser modules",
             "Pack only the tested candidate and bind the actual browser readback",
             "Upload only the tested browser verification candidate and exact DATA"]
    need(all(step.startswith("      - name: " + name + "\n") for step, name in zip(steps[2:], names)))
    source, dependencies, runtime, node, browser, seal, upload = steps[2:]
    for text in ('export YNX_BROWSER_DELIVERY="$RUNNER_TEMP/ynx-batch-browser-delivery"',
                 'printf \'YNX_BROWSER_DELIVERY=%s\\n\' "$YNX_BROWSER_DELIVERY" >> "$GITHUB_ENV"',
                 "test \"$(git rev-parse HEAD)\" = \"$GITHUB_SHA\"", "git diff --exit-code -- .",
                 "'2586af9ac40c824bbf4fc0ac7f8b98a07a5e86f2'", "'8f404e68dcd470f206b92bb75bdfad4d70998f78'",
                 "'2875034ca5afe3ef30b5e331ac37304991bbab87c4e4091dee97f73456a3325d'",
                 "assert.equal(process.versions.node, '26.7.0')", "assert.deepEqual(actual, [...source.files.map(record => record.path), 'SOURCE.json'].sort())",
                 "!entry.isSymbolicLink()", "stat.nlink === 1", "assert.equal(sha(raw), record.sha256)",
                 "record.gitBlob", "pkg.exports['./browser'], './src/browser.mjs'", "pkg.exports['.'], './src/index.mjs'"):
        need(text in source)
    need("run: timeout 90s npm ci --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org\n" in dependencies)
    need("const portable = providerInfo({provider: 'portable'})" in runtime and "providerInfo()" not in runtime
         and "node_modules/@noble/" in runtime and "assert.equal(portable.version, '0.6.1')" in runtime
         and "assert.equal(portable.hashesVersion, '2.2.0')" in runtime
         and "browserDependencyVersionVerified: false" in runtime)
    need("        id: nodetests\n        timeout-minutes: 3\n        run: timeout 120s npm run test:public\n" in node)
    need("        id: browser\n        timeout-minutes: 3\n" in browser
         and "          BROWSER_BINARY: /usr/bin/google-chrome\n" in browser
         and "          YNX_BROWSER_VERIFICATION_RECEIPT_OUT: ${{ runner.temp }}/ynx-batch-browser-delivery/BROWSER-VERIFICATION.json\n" in browser
         and 'test -x "$BROWSER_BINARY"' in browser
         and "          timeout 150s npm run test:browser\n" in browser)
    for text in ('npm pack --ignore-scripts --json --pack-destination "$YNX_BROWSER_DELIVERY"',
                 "assert.equal(receipt.browser.result.ok, true)", "assert.equal(receipt.browser.result.noRuntimeShims, true)",
                 "assert.equal(receipt.browser.result.randomnessCalls, 0)", "assert.equal(receipt.browser.result.provider.dependencyVersionVerified, false)",
                 "assert.deepEqual(receipt.browser.result.vectors, receipt.uint8)",
                 "assert.deepEqual(receipt.browser.result.officialSigVer, receipt.officialSigVer)",
                 "assert.equal(receipt.officialSigVer.total, 29)", "assert.equal(receipt.officialSigVer.positive, 5)",
                 "assert.equal(receipt.officialSigVer.negative, 24)", "assert.equal(receipt.nativeTestsExecuted, false)",
                 "'ynx-batch-v01-candidate-0.1.0-candidate.3.tgz'", "assert.deepEqual(entries.sort(), expected.map(record => 'package/' + record.path).sort())",
                 "tar(['-xOzf', archive, 'package/' + record.path]", "assert.equal(sha(raw), record.sha256)",
                 "fs.constants.COPYFILE_EXCL", "standaloneSourceSHA256: sha(snapshotRaw)",
                 "portableNodeVerificationExecuted: true", "nativeNodeQualified: false", "nativeTestsExecuted: false",
                 "qualifiedExport: './browser'", "packageRootNativeQualification: 'not-qualified-by-this-artifact'",
                 "nativeRuntimeRequirementUnavailable: receipt.nativeRuntimeRequirementUnavailable",
                 "browserVerificationExecuted: true", "privateKeyMaterialPublished: false",
                 "installed: false, authorityGranted: false", "assert.deepEqual(fs.readdirSync(out).sort(), [...names, 'SOURCE.json'].sort())"):
        need(text in seal)
    need("        if: ${{ success() && steps.nodetests.outcome == 'success' && steps.browser.outcome == 'success' && steps.seal.outcome == 'success' }}\n" in upload)
    need("actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02" in upload
         and "          name: ynx-batch-browser-candidate-${{ github.sha }}\n" in upload
         and "          if-no-files-found: error\n" in upload)
    paths = re.findall(r"(?m)^            (.+)$", upload)
    need(paths == ['${{ runner.temp }}/ynx-batch-browser-delivery/' + name for name in
        ('ynx-batch-v01-candidate-0.1.0-candidate.3.tgz', 'SOURCE.json', 'STANDALONE-SOURCE.json',
         'PACKAGE-FILES.json', 'BROWSER-VERIFICATION.json')])
    need("continue-on-error:" not in job and "if: false" not in job
         and "workflow_dispatch" not in job and "npm publish" not in job and "    needs:" not in job)


def assert_native_compatibility_classification_contract(raw):
    """Unsupported native runtime is BLOCKED; it is never a portable test PASS."""
    job, steps = workflow_steps(raw, "native-compatibility")

    def need(condition):
        if not condition:
            raise AssertionError("native runtime classification changed; no native qualification claim")

    need("github.event_name == 'push'" in job and "workflow_dispatch" not in job)
    need("    runs-on: ubuntu-24.04\n    timeout-minutes: 5\n" in job)
    need("        working-directory: packages/ynx-batch-v01\n" in job)
    need(len(steps) == 6)
    need("          ref: ${{ github.sha }}\n          persist-credentials: false\n" in steps[0])
    need("          node-version: '26.7.0'\n          check-latest: false\n" in steps[1])
    preflight, dependencies, native, result = steps[2:]
    for text in ("import {RUNTIME} from './src/native.mjs'", "actual.node === RUNTIME.node && actual.openssl === RUNTIME.openssl",
                 "fs.appendFileSync(process.env.GITHUB_OUTPUT, 'matched=' + matched + '\\n')",
                 "status: matched ? 'SUPPORTED_UNVERIFIED' : 'BLOCKED'", "nativeTestsExecuted: false, nativeQualified: false"):
        need(text in preflight)
    need("        if: steps.runtime.outputs.matched == 'true'\n" in dependencies
         and "run: timeout 90s npm ci --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org\n" in dependencies)
    need("        id: native\n        if: steps.runtime.outputs.matched == 'true'\n        timeout-minutes: 3\n        run: timeout 120s npm test\n" in native)
    for text in ("        if: ${{ !cancelled() }}\n", "YNX_NATIVE_TEST_OUTCOME: ${{ steps.native.outcome }}",
                 "const executed = outcome === 'success' || outcome === 'failure'",
                 "const qualified = matched && outcome === 'success'", "status: qualified ? 'QUALIFIED' : matched ? 'FAILED' : 'BLOCKED'",
                 "nativeTestsExecuted: executed, nativeQualified: qualified", "publicBrowserQualified: false, authorityGranted: false"):
        need(text in result)
    need("continue-on-error:" not in job and "provider: 'portable'" not in job and "if: false" not in job)



CUTOVER_CALLER_STEPS = ('Verify original public cutover caller preserves independent operator and runtime pins', 'Verify original cutover transaction and registration continuation')
CUTOVER_CALLER_PROGRAMS = (
    ['YNX_OLD_SNAPSHOT_HELPER="$RUNNER_TEMP/ynx-old-final-snapshot-59185090a.sh"', 'YNX_OLD_SNAPSHOT_LOG="$RUNNER_TEMP/ynx-old-final-snapshot-59185090a.log"', 'git show 59185090aab3e4eaa6f8c9a0b29e975a2917e8b1:scripts/ops/remote/public-bft-final-snapshot.sh > "$YNX_OLD_SNAPSHOT_HELPER"', 'if PUBLIC_BFT_SNAPSHOT_HELPER="$YNX_OLD_SNAPSHOT_HELPER" bash scripts/verify/public-bft-production-driver-check.sh --snapshot-only > "$YNX_OLD_SNAPSHOT_LOG" 2>&1; then', '  cat "$YNX_OLD_SNAPSHOT_LOG"', "  echo 'old snapshot helper unexpectedly preserved the retained partial' >&2", '  exit 1', 'fi', 'cat "$YNX_OLD_SNAPSHOT_LOG"', 'test "$(grep -c \'PUBLIC_BFT_FINAL_SNAPSHOT_PARTIAL_ERASED\' "$YNX_OLD_SNAPSHOT_LOG")" -eq 1', 'bash scripts/verify/public-bft-production-driver-check.sh --snapshot-only', 'bash scripts/verify/public-bft-production-driver-check.sh --preflight-ports-only', 'bash scripts/verify/public-bft-native-identity-check.sh', 'timeout 90s python3 -B scripts/verify/test_public_bft_capture_snapshot_source.py -v', 'bash scripts/verify/owner-handover-check.sh', 'timeout 90s node scripts/verify/public-bft-same-owner-check.mjs', 'bash scripts/verify/production-service-signer-ceremony-check.sh', 'bash scripts/verify/production-custody-review-check.sh', 'bash scripts/verify/public-bft-production-candidate-check.sh'],
    ['bash scripts/verify/public-bft-production-driver-check.sh', 'bash scripts/verify/public-bft-cutover-transaction-check.sh', 'bash scripts/verify/public-bft-gateway-dependencies-check.sh', 'bash scripts/verify/public-bft-validator-registration-check.sh "$RUNNER_TEMP/ynx-pq-linux-runtime-candidate/ynx-comet" "$RUNNER_TEMP/ynx-pq-consensus-light-proof-public.json"'],
)

def assert_cutover_caller_partition_contract(raw):
    """Preserve the original ordered shell programs under two fixed budgets."""
    _, steps = workflow_steps(raw, "protocol-delivery")
    selected = []
    for name, program in zip(CUTOVER_CALLER_STEPS, CUTOVER_CALLER_PROGRAMS):
        marker = "      - name: " + name + "\n"
        matches = [step for step in steps if step.startswith(marker)]
        if len(matches) != 1 or raw.count(marker) != 1:
            raise AssertionError("each original caller partition must execute exactly once")
        step = matches[0]
        actual_header, body = step.split("        run: |\n", 1)
        expected_header = marker + "        if: ${{ !(inputs.consensus_remote_e2e_retained_history || inputs.consensus_fresh_paired_business) && (success() && github.event_name == 'push') }}\n        timeout-minutes: 3\n"
        if actual_header != expected_header:
            raise AssertionError("original success scope and three-minute partition budget required")
        actual = [line[10:] for line in body.splitlines()
                  if line.strip() and not line.lstrip().startswith("#")]
        if actual != program:
            raise AssertionError("complete original caller program and exact order required")
        selected.append(step)
    indexes = [steps.index(step) for step in selected]
    if indexes[1] != indexes[0] + 1:
        raise AssertionError("original caller partitions must remain adjacent and ordered")
    proof = next(step for step in steps if step.startswith(
        "      - name: Verify normal proof CLI with exact public interoperability fixture\n"))
    if steps.index(proof) != indexes[1] + 1:
        raise AssertionError("original proof consumer must still follow both caller partitions")
    return "".join(selected)


def assert_workflow_contract(raw, relocation_source=None):
    assert_native_compatibility_classification_contract(raw)
    assert_browser_verification_workflow_contract(raw)
    assert_native_cabi_workflow_contract(raw)
    assert_product_device_codec_workflow_contract(raw)
    assert_runtime_gateway_identity_workflow_contract(raw)
    assert_macos_source_register_workflow_contract(raw)
    assert_signed_business_supply_workflow_contract(raw)
    assert_fresh_business_supply_workflow_contract(raw)
    assert_fresh_business_execution_workflow_contract(raw, relocation_source)
    job, steps = workflow_steps(raw)

    def need(condition):
        if not condition:
            raise AssertionError("normal-CI workflow source contract changed; no scheduler claim")

    def by_id(identifier):
        matches = [step for step in steps if "        id: " + identifier + "\n" in step]
        need(len(matches) == 1)
        return matches[0]

    def condition(step):
        matches = re.findall(r"(?m)^        if: (.+)$", step)
        need(len(matches) == 1)
        return matches[0]

    expected_job_if = ("(github.event_name == 'push' && github.ref == 'refs/heads/main') || ((github.ref == 'refs/heads/codex/ynx-pq-public-upgrade' || "
        "github.ref == 'refs/heads/codex/ynx-pq-perf-integration') && (github.event_name == 'push' || "
        "(github.event_name == 'workflow_dispatch' && inputs.candidate_sha == github.sha))) || "
        "(github.event_name == 'workflow_dispatch' && (startsWith(github.ref, "
        "'refs/heads/codex/ynx-pq-remote-') || inputs.consensus_remote_e2e_retained_history || inputs.consensus_fresh_paired_business))")
    need("    if: " + expected_job_if + "\n" in job)
    heavy_group = "ynx-pq-fixed-source-refs/heads/codex/ynx-pq-public-upgrade"
    heavy_modes = ("paired_n1", "consensus_e2e", "consensus_e2e_retained_history",
                   "consensus_remote_e2e_retained_history", "remote_signer_process", "consensus_fresh_paired_business")
    focused_group = ("${{ github.event_name == 'workflow_dispatch' && ("
                     + " || ".join("inputs." + name for name in heavy_modes)
                     + ") && '" + heavy_group
                     + "' || format('ynx-pq-source-{0}-{1}-{2}', github.workflow, github.ref, github.sha) }}")
    need("      group: " + focused_group + "\n      cancel-in-progress: false\n" in job)
    paired_job, _ = workflow_steps(raw, "pq-paired-n1")
    need("    concurrency:\n      group: " + heavy_group + "\n      cancel-in-progress: false\n" in paired_job)
    need("    needs: focused-go\n" in paired_job)
    need("    if: github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/codex/ynx-pq-public-upgrade' && inputs.candidate_sha == github.sha && inputs.paired_n1\n" in paired_job)
    need("    timeout-minutes: 5\n" in paired_job)
    need("    timeout-minutes: ${{ inputs.consensus_fresh_paired_business && 12 || (inputs.paired_n1 || inputs.consensus_e2e || inputs.consensus_e2e_retained_history || inputs.consensus_remote_e2e_retained_history || inputs.remote_signer_process) && 15 || 25 }}\n" in job)
    need("permissions:\n  contents: read\n  actions: read\n" in raw)
    need("      normal_ci_run_id:\n" in raw)
    for leaf in ("scripts/ops/validate-pq-remote-normal-ci.py", "scripts/ops/test_validate_pq_remote_normal_ci.py"):
        need("      - '" + leaf + "'\n" in raw)
    normal = by_id("normalci")
    need(condition(normal) == "${{ !cancelled() && steps.identity.outcome == 'success' && github.event_name == 'workflow_dispatch' && (inputs.consensus_remote_e2e_retained_history || inputs.consensus_fresh_paired_business) }}")
    need("          GH_TOKEN: ${{ github.token }}\n" in normal)
    need("          YNX_NORMAL_CI_RUN_ID: ${{ inputs.normal_ci_run_id }}\n" in normal)
    need(normal.count("${{ inputs.normal_ci_run_id }}") == 1)
    need("        run: |\n" in normal)
    body = normal.split("        run: |\n", 1)[1]
    need("${{" not in body and "python3 -B scripts/ops/validate-pq-remote-normal-ci.py" in body)
    for argument in ('--repo "$GITHUB_REPOSITORY"', '--candidate "$GITHUB_SHA"',
                     '--normal-run-id "$YNX_NORMAL_CI_RUN_ID"', '--current-run-id "$GITHUB_RUN_ID"'):
        need(argument in body)
    need("receipt['currentRunStartedAt']" in body and "datetime.timezone.utc" in body)
    need("output.write('YNX_REMOTE_WORKFLOW_STARTED_AT=' + str(int(started.timestamp()))" in body)
    need("datetime.datetime.now" not in body and "time.time()" not in body)
    build = by_id("pqnetworkbuild")
    network = by_id("pqnetwork")
    contract_runtime = by_id("pqnetworknode")
    contract_inputs = by_id("pqnetworkcontracts")
    remote_inputs_condition = "${{ success() && github.event_name == 'workflow_dispatch' && inputs.consensus_remote_e2e_retained_history && inputs.candidate_sha == github.sha && steps.identity.outcome == 'success' && steps.normalci.outcome == 'success' }}"
    need(condition(contract_runtime) == remote_inputs_condition)
    need(condition(contract_inputs) == remote_inputs_condition.replace("success() && ", "success() && steps.pqnetworknode.outcome == 'success' && ", 1))
    need("uses: actions/setup-node@820762786026740c76f36085b0efc47a31fe5020" in contract_runtime)
    need("          node-version: '24.19.0'\n" in contract_runtime)
    need("        timeout-minutes: 3\n" in contract_inputs)
    need("          NODE_OPTIONS: --max-old-space-size=1536\n" in contract_inputs)
    contract_body = contract_inputs.split("        run: |\n", 1)[1]
    contract_lines = [line.strip() for line in contract_body.splitlines()]
    source_check = 'git diff --exit-code HEAD -- package.json package-lock.json hardhat.config.ts scripts/contracts contracts'
    need('test "$(git rev-parse HEAD)" = "$GITHUB_SHA"' in contract_lines)
    need(contract_lines.count(source_check) == 2)
    contract_commands = (
        "npm ci --ignore-scripts --no-audit --no-fund",
        "npm run hardhat:build -- contracts/devtools/SampleEVMWriteCounter.sol contracts/tokens/SampleYNXTCompatibleERC20.sol",
        "npm run contracts:selectors", "git diff --exit-code -- artifacts",
        "test -s artifacts/contracts/devtools/SampleEVMWriteCounter.sol/SampleEVMWriteCounter.json",
        "test -s artifacts/contracts/tokens/SampleYNXTCompatibleERC20.sol/SampleYNXTCompatibleERC20.json",
        "sha256sum contracts/devtools/SampleEVMWriteCounter.sol artifacts/contracts/devtools/SampleEVMWriteCounter.sol/SampleEVMWriteCounter.json artifacts/ynx-selector-metadata.json",
        "sha256sum contracts/tokens/SampleYNXTCompatibleERC20.sol artifacts/contracts/tokens/SampleYNXTCompatibleERC20.sol/SampleYNXTCompatibleERC20.json")
    need(all(command in contract_lines for command in contract_commands))
    positions = [contract_lines.index(command) for command in contract_commands]
    need(positions == sorted(positions)
         and contract_lines.index(source_check) < positions[0]
         and max(i for i, line in enumerate(contract_lines) if line == source_check) > positions[-1])
    base_condition = "${{ success() && github.event_name == 'workflow_dispatch' && (inputs.consensus_e2e || inputs.consensus_e2e_retained_history || inputs.consensus_remote_e2e_retained_history) && inputs.candidate_sha == github.sha && !inputs.paired_n1 && !inputs.remote_signer_process && (!inputs.consensus_remote_e2e_retained_history || (steps.normalci.outcome == 'success' && steps.pqnetworkcontracts.outcome == 'success')) }}"
    need(condition(build) == base_condition)
    need(condition(network) == "${{ success() && github.event_name == 'workflow_dispatch' && inputs.candidate_sha == github.sha && !inputs.paired_n1 && !inputs.remote_signer_process && ((steps.pqnetworkbuild.outcome == 'success' && (inputs.consensus_e2e || inputs.consensus_e2e_retained_history || inputs.consensus_remote_e2e_retained_history) && !inputs.consensus_fresh_paired_business && (!inputs.consensus_remote_e2e_retained_history || (steps.normalci.outcome == 'success' && steps.pqnetworkcontracts.outcome == 'success'))) || (inputs.consensus_fresh_paired_business && steps.identity.outcome == 'success' && steps.normalci.outcome == 'success' && steps.pqfreshprepare.outcome == 'success' && !inputs.consensus_e2e && !inputs.consensus_e2e_retained_history && !inputs.consensus_remote_e2e_retained_history)) }}")
    need("go test -p 1 -c -o \"$YNX_E2E_BUILD/consensus.test\" ./internal/consensus" in build)
    need("go build -p 1 -trimpath -o \"$YNX_E2E_BUILD/ynx-consensus-pq-remote-signer\" ./cmd/ynx-consensus-pq-remote-signer" in build)
    need("go test " not in network and "go build " not in network)
    for variable in ("YNX_E2E_CASE", "YNX_E2E_BUILD", "YNX_PQ_RETAINED_HISTORY", "YNX_PQ_REMOTE_RETAINED_HISTORY"):
        need('"' + variable + '=$' + variable + '"' in build)
    need('>> "$GITHUB_ENV"' in build)
    guard = "scripts/loadtest/pq-paired-linux-window.py --consensus-remote-e2e-retained-history"
    need(guard in network and guard not in build)
    budget = "if started > now or remaining < 150:"
    need("started = int(os.environ['YNX_REMOTE_WORKFLOW_STARTED_AT'])" in network)
    need("remaining = started + 12*60 - now" in network and budget in network)
    need("YNX_REMOTE_OUTER_BUDGET_REFUSED" in network and network.index(budget) < network.index(guard))
    need(steps.index(normal) < steps.index(contract_runtime) < steps.index(contract_inputs)
         < steps.index(build) < steps.index(network))
    need("activeMs=105000, cleanupMs=15000, totalMs=120000" in build)
    for cap in ("ownedRSSBytes=1073741824", "threads=320", "ownedProcesses=16", "privateBytes=536870912",
                "buildBytes=1073741824", "logBytes=1048576", "diskFloorBytes=1073741824",
                "availableMemoryFloorBytes=1207959552"):
        need(cap in build)
    controls = [step for step in steps if step.startswith("      - name: Verify Linux window controls without starting a node\n")]
    need(len(controls) == 1)
    need(condition(controls[0]) == "${{ !cancelled() && steps.identity.outcome == 'success' }}")
    need("test_validate_pq_remote_normal_ci.py" in controls[0]
         and "scripts/loadtest/test_pq_paired_linux_window.py" in controls[0])
    fresh_controls = ("          python3 -B - <<'PY'\n"
        "          import sys, unittest\n"
        "          sys.path.insert(0, 'scripts/verify')\n"
        "          for name, expected in (('test_pq_fresh_client_same_run.py', 20), ('test_pq_fresh_client_data_v2.py', 8), ('test_pq_fresh_business_data_v2.py', 14)):\n"
        "              suite = unittest.defaultTestLoader.discover('scripts/verify', pattern=name)\n"
        "              if suite.countTestCases() != expected:\n"
        "                  raise RuntimeError('exact fresh client test inventory required')\n"
        "              result = unittest.TextTestRunner(verbosity=2).run(suite)\n"
        "              if not result.wasSuccessful() or result.testsRun != expected or result.skipped or result.expectedFailures or result.unexpectedSuccesses:\n"
        "                  raise RuntimeError('every fresh client control must actually pass without skip')\n"
        "          for name, expected in (('test_pq_business_data_guard.py', 43), ('test_pq_business_monitor.py', 33), ('test_pq_business_cgroup_v2.py', 20), ('test_pq_atomic_birth_host.py', 4), ('test_pq_business_guard_helper_join.py', 1)):\n"
        "              suite = unittest.TestLoader().discover('scripts/loadtest', pattern=name)\n"
        "              if suite.countTestCases() != expected:\n"
        "                  raise RuntimeError('exact business guard test inventory required')\n"
        "              result = unittest.TextTestRunner(verbosity=2).run(suite)\n"
        "              if not result.wasSuccessful() or result.testsRun != expected or result.skipped or result.expectedFailures or result.unexpectedSuccesses:\n"
        "                  raise RuntimeError('every business guard control must actually pass without skip')\n"
        "          PY\n")
    need(controls[0].count(fresh_controls) == 1 and controls[0].endswith(fresh_controls))
    # Pure source/CLI admission controls need no compiled inputs and must fail
    # before the expensive protocol group, while still executing only once.
    protocol = [step for step in steps if step.startswith(
        "      - name: Verify pure dual-PQ protocol and account authorization\n")]
    need(len(protocol) == 1 and steps.index(controls[0]) < steps.index(protocol[0]))
    receipts = [step for step in steps if step.startswith((
        "      - name: Record public retained network-file size metadata after owned cleanup\n",
        "      - name: Preserve only public network-test logs and guard receipt\n"))]
    need(len(receipts) == 2)
    need(all(condition(step) == "${{ always() && (steps.pqnetwork.outcome == 'success' || steps.pqnetwork.outcome == 'failure') }}" for step in receipts))
    need(".cleanupComplete == true" in receipts[0])
    delivery_job, delivery_steps = workflow_steps(raw, "protocol-delivery")
    mac_job, _ = workflow_steps(raw, "proof-verifier-macos")
    push_condition = ("github.event_name == 'push' && (github.ref == 'refs/heads/main' || github.ref == 'refs/heads/codex/ynx-pq-public-upgrade' || "
                      "github.ref == 'refs/heads/codex/ynx-pq-perf-integration')")
    need(re.findall(r"(?m)^    needs: (.+)$", delivery_job) == ["[focused-go, caddy-source, detached-source-checks, held-optional-live-source, fresh-client-source]"]
         and "    timeout-minutes: 12\n" in delivery_job)
    # One build-cache shape covers the original tests and later pinned ELFs.
    # Neither a step nor a command may silently restore the duplicate shape.
    need(re.findall(r"(?m)^      GOFLAGS: (.+)$", delivery_job) == ["'-p=1 -trimpath'"])
    need("GOFLAGS=" not in delivery_job and "          GOFLAGS:" not in delivery_job)
    need("continue-on-error:" not in delivery_job)
    need(re.findall(r"(?m)^    if: (.+)$", delivery_job) == ['${{ !cancelled() && ' + push_condition
         + " && needs.focused-go.result == 'success' && needs.caddy-source.result == 'success' && needs.detached-source-checks.result == 'success' && needs.held-optional-live-source.result == 'success' && ((github.ref == 'refs/heads/codex/ynx-pq-perf-integration' && needs.fresh-client-source.result == 'success') || (github.ref != 'refs/heads/codex/ynx-pq-perf-integration' && needs.fresh-client-source.result == 'skipped')) }}"])
    # Caddy's source-only controls run independently once. Delivery consumes
    # their actual successful job result rather than replaying the old guard.
    caddy_job, caddy_steps = workflow_steps(raw, "caddy-source")
    need(caddy_job.split("    steps:\n", 1)[0] == "    if: " + push_condition
         + "\n    runs-on: ubuntu-24.04\n    timeout-minutes: 6\n")
    need("continue-on-error:" not in caddy_job)
    branches = re.findall(r"(?m)^  push:\n    branches:\n((?:      - [^\n]+\n)+)", raw)
    need(branches == ["      - 'main'\n      - 'codex/ynx-pq-public-upgrade'\n      - 'codex/ynx-pq-perf-integration'\n"])
    lines = lambda step: [line for line in step.splitlines() if line.strip()]
    need(lines(caddy_steps[0]) == [
        "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
        "        with:", "          ref: ${{ github.sha }}", "          persist-credentials: false"])
    need(lines(caddy_steps[1]) == [
        "      - uses: actions/setup-node@820762786026740c76f36085b0efc47a31fe5020",
        "        with:", "          node-version: '24.19.0'"])
    sources = [step for step in caddy_steps if step.startswith("      - name: Record exact original Caddy source identity\n")]
    need(len(sources) == 1)
    source = sources[0]
    need(lines(source) == ["      - name: Record exact original Caddy source identity", "        id: source",
        "        run: |", "          test \"$(git rev-parse HEAD)\" = '${{ github.sha }}'", "          git diff --exit-code"])
    caddy_commands = (
        ("Verify original Caddy JSON consumer without changing services",
         "timeout 90s python3 -B scripts/verify/test_public_bft_caddy_json.py -v"),
        ("Verify independently prepared original Caddy baseline DATA",
         "timeout 90s python3 -B scripts/verify/test_prepare_public_bft_caddy_json_source.py -v"),
        ("Verify original Caddy source approval and normal cutover caller",
         "node scripts/verify/public-bft-caddy-json-source-check.mjs"),
        ("Verify existing Caddyfile and JSON ingress source controls",
         "timeout 120s bash scripts/verify/public-bft-gateway-ingress-check.sh"),
        ("Verify exact persistent baseline installer without operating services",
         "timeout 90s python3 -B scripts/verify/test_install_public_bft_caddy_json_baseline.py -v"),
        ("Verify real FD transitions in the original bounded process guard",
         "timeout 90s python3 -B scripts/verify/test_original_native_copy_guard.py -v"))
    qualified_caddy_steps = []
    for name, command in caddy_commands:
        found = [step for step in caddy_steps if step.startswith("      - name: " + name + "\n")]
        need(len(found) == 1)
        need(lines(found[0]) == ["      - name: " + name,
            "        if: ${{ !cancelled() && steps.source.outcome == 'success' }}",
            "        timeout-minutes: 3", "        run: " + command])
        need(caddy_steps.index(source) < caddy_steps.index(found[0]))
        qualified_caddy_steps.append(found[0])
    control_seals = [step for step in caddy_steps if step.startswith(
        "      - name: Seal only the normal bounded Caddy DATA control sources\n")]
    control_uploads = [step for step in caddy_steps if step.startswith(
        "      - name: Upload only the tested normal Caddy DATA control source bundle\n")]
    need(len(control_seals) == len(control_uploads) == 1)
    need(not re.search(r"(?m)^        if:", control_seals[0] + control_uploads[0]))
    need(all(caddy_steps.index(step) < caddy_steps.index(control_seals[0]) for step in qualified_caddy_steps))
    need(caddy_steps.index(control_seals[0]) < caddy_steps.index(control_uploads[0]))
    need(raw.count("bash scripts/verify/public-bft-gateway-ingress-check.sh") == 1)
    need(re.findall(r"(?m)^    needs: (.+)$", mac_job) == ["focused-go"] and "    timeout-minutes: 12\n" in mac_job)
    need("needs.protocol-delivery" not in mac_job and "download-artifact" not in mac_job and "artifact-ids:" not in mac_job)
    need("    if: github.event_name == 'push' && (github.ref == 'refs/heads/main' || github.ref == 'refs/heads/codex/ynx-pq-perf-integration')\n" in mac_job)
    need("          ref: ${{ github.sha }}\n" in delivery_job and "          ref: ${{ github.sha }}\n" in mac_job)
    detached_job, detached_steps = workflow_steps(raw, 'detached-source-checks')
    need('    timeout-minutes: 8\n' in detached_job and 'continue-on-error:' not in detached_job)
    need('          ref: ${{ github.sha }}\n' in detached_job)
    need("test \"$(git rev-parse HEAD)\" = '${{ github.sha }}'" in detached_job)
    history_job, history_steps = workflow_steps(raw, 'source-history-counterexamples')
    need('    timeout-minutes: 12\n' in history_job and 'continue-on-error:' not in history_job)
    need('    needs: [detached-source-checks, source-history-counterexamples]\n' in job)
    history_expected = "${{ !(inputs.consensus_remote_e2e_retained_history || inputs.consensus_fresh_paired_business) && (success() && !cancelled() && steps.identity.outcome == 'success') }}"
    history_required = ('Verify same-run history and Finalize event controls', 'Compile same-source history test dependencies without running tests', 'Verify original key ceremony retains partial custody and never creates during resume', 'Reproduce signed-history overwrite and unsafe rollback callers', 'Reproduce source-authority initialization coupling and verify independent execution', 'Reproduce JSON-only signing source and verify real journal recovery', 'Reproduce atomic-only Comet operator startup and verify normal journal selection', 'Qualify the twelve original history test event streams', 'Retain only same-run original history test events')
    for name in history_required:
        found = [step for step in history_steps if step.startswith('      - name: ' + name + '\n')]
        need(len(found) == 1 and condition(found[0]) == history_expected and 'continue-on-error:' not in found[0])
    combined = steps + delivery_steps + detached_steps + history_steps
    by_name = lambda name: [step for step in combined if step.startswith("      - name: " + name + "\n")]
    copy_controls = by_name("Verify original-copy observation controls without touching the original case")
    need(len(copy_controls) == 1 and copy_controls[0] in steps)
    copy_controls = copy_controls[0]
    need(condition(copy_controls) == "${{ !(inputs.consensus_remote_e2e_retained_history || inputs.consensus_fresh_paired_business) && (!cancelled() && steps.identity.outcome == 'success') }}")
    need("          set -euo pipefail\n" in copy_controls and "||" not in copy_controls.split("        run: |\n", 1)[1])
    need("timeout 45s python3 -B scripts/ops/test_verify_original_native_copy_once.py -v 2>&1 | tee" in copy_controls)
    need("grep -F -c 'YNX_NATIVE_ROFD_STABLE_FINAL_PATH_DATA_PASS'" in copy_controls and '\" -eq 1' in copy_controls)
    need("timeout 45s python3 -B scripts/ops/test_verify_retained_migration_preservation_once.py -v 2>&1 | tee" in copy_controls)
    need("grep -F -c 'YNX_RETAINED_PRESERVATION_ROFD_DATA_PASS'" in copy_controls)
    for leaf in ("scripts/ops/remote/verify-original-native-copy-once.sh", "scripts/ops/test_verify_original_native_copy_once.py",
                 "scripts/ops/remote/verify-retained-migration-preservation-once.sh", "scripts/ops/test_verify_retained_migration_preservation_once.py"):
        need("      - '" + leaf + "'\n" in raw)
    signer_name = "Build and pin normal signer process binaries without running them"
    for name in NORMAL_STEP_NAMES:
        found = by_name(name)
        need(len(found) == (2 if name == signer_name else 1))
        for step in found:
            need(condition(step).startswith("${{ !(inputs.consensus_remote_e2e_retained_history || inputs.consensus_fresh_paired_business) && (")
                 and condition(step).endswith(") }}"))
    non_host = by_name("Verify complete state bridge and sponsor continuity")[0]
    assert_state_math_required_workflow_contract(non_host)
    host = by_name("Verify original Host source, live lifecycle and delivery persistence")[0]
    need("-skip '^(TestProofHost|TestCometMigrationReferenceLargeCanonicalPackageBootstrapRecovery$|TestProduction|TestPQLab|TestPQCurrent4WirePUBLICStrictFramesAndOSPeer$|TestPQLightProof|TestPQTransactionProof|TestPQConsensus(Light|Transaction|MigrationTransaction)ProofPublicFixture$|TestPQWalletPolicy)' ./internal/consensus" in non_host)
    need("-run '^TestProduction' ./internal/consensus" in non_host)
    need("-run '^TestProofHost' ./internal/consensus" in host)
    need("YNX_PROOF_HOST_SOURCE_FIXTURE_OUT: ${{ runner.temp }}/ynx-proof-host-source-public" in host)
    need("YNX_PQ_INITIAL_FUNDED_FIXTURE_OUT: ${{ runner.temp }}/ynx-pq-initial-prepared-funding-public.json" in host)
    need('test -s "$YNX_PQ_INITIAL_FUNDED_FIXTURE_OUT"' in host
         and 'sha256sum "$YNX_PQ_INITIAL_FUNDED_FIXTURE_OUT"' in host)
    large = by_name("Verify complete large original migration through normal package and cold recovery")[0]
    need(large in delivery_steps and "        timeout-minutes: 3\n" in large)
    need(large.count("go test ") == 1 and "-timeout=180s -v -run '^TestCometMigrationReferenceLargeCanonicalPackageBootstrapRecovery$' ./internal/consensus" in large)
    need("--- PASS: TestCometMigrationReferenceLargeCanonicalPackageBootstrapRecovery (" in large)
    need("grep -F -c 'COMET_MIGRATION_REFERENCE_LARGE_CANONICAL_RECOVERY_PASS'" in large and '" -eq 1' in large)
    cutover = assert_cutover_caller_partition_contract(raw)
    for script in ("public-bft-production-driver-check.sh --snapshot-only", "owner-handover-check.sh",
                   "production-service-signer-ceremony-check.sh", "production-custody-review-check.sh",
                   "public-bft-production-candidate-check.sh", "public-bft-cutover-transaction-check.sh",
                   "public-bft-gateway-dependencies-check.sh",
                   "public-bft-validator-registration-check.sh"):
        need("bash scripts/verify/" + script in cutover)
    need("bash scripts/verify/public-bft-gateway-ingress-check.sh" not in cutover)
    need("PUBLIC_BFT_FINAL_SNAPSHOT_PARTIAL_ERASED" in cutover)
    # All current consensus cases still execute once. Only the new large
    # fixture runs separately under its original bounded timeout; no old case
    # is removed. Private Host stores stay on their original runner.
    for name in ("Verify complete state bridge and sponsor continuity", "Verify Whole BFT gateway and native container readback"):
        need(by_name(name)[0] in steps)
    gateway = by_name("Verify Whole BFT gateway and native container readback")[0]
    for name, mode in (("Verify native ledger and HTTP PQ integration", "chain"), ("Compile production entry points", "chaind")):
        step = by_name(name)[0]
        need(step.count("bash scripts/verify/offline-pq-copy-ci.sh " + mode + "\n") == 1)
    need("YNX_PQ_CONTRACT_DEPLOY_FIXTURE_OUT: ${{ runner.temp }}/ynx-pq-contract-deploy-public-interop.json" in gateway)
    need("          bash scripts/verify/original-ethereum-gateway-ci.sh\n" in gateway
         and gateway.count("bash scripts/verify/original-ethereum-gateway-ci.sh") == 1)
    need('test -s "$YNX_PQ_CONTRACT_DEPLOY_FIXTURE_OUT"' in gateway
         and 'sha256sum "$YNX_PQ_CONTRACT_DEPLOY_FIXTURE_OUT"' in gateway)
    deploy_upload = by_name("Upload only public compiled contract deploy and finality interoperability fixture")
    need(len(deploy_upload) == 1 and deploy_upload[0] in steps)
    deploy_upload = deploy_upload[0]
    need(condition(deploy_upload) == "${{ !(inputs.consensus_remote_e2e_retained_history || inputs.consensus_fresh_paired_business) && (!cancelled() && steps.pqgateway.outcome == 'success') }}")
    need("uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02" in deploy_upload)
    need("          name: ynx-pq-contract-deploy-public-interop-${{ github.sha }}\n" in deploy_upload)
    need("          path: ${{ runner.temp }}/ynx-pq-contract-deploy-public-interop.json\n" in deploy_upload
         and "          path: |" not in deploy_upload and "          if-no-files-found: error\n" in deploy_upload)
    need(steps.index(gateway) < steps.index(deploy_upload))
    for name in ("Verify original Host source, live lifecycle and delivery persistence",
                 "Verify normal Host source producer with original signed transaction fixture",
                 "Verify original public cutover caller preserves independent operator and runtime pins",
                 "Verify normal proof CLI with exact public interoperability fixture",
                 "Verify normal transaction proof CLI with exact public two-header fixture",
                 "Verify stopped-source publication and original Host ABI through normal binaries"):
        need(by_name(name)[0] in delivery_steps)
    initial_cli = by_name("Verify initial registration and funded transfer through the original proof CLI")
    need(len(initial_cli) == 1 and initial_cli[0] in delivery_steps)
    need(condition(initial_cli[0]) == "${{ !(inputs.consensus_remote_e2e_retained_history || inputs.consensus_fresh_paired_business) && (success() && steps.identity.outcome == 'success') }}")
    for token in ("timeout-minutes: 2", "YNX_PQ_INITIAL_FUNDED_FIXTURE_OUT: ${{ runner.temp }}/ynx-pq-initial-prepared-funding-public.json",
                  "-run '^TestTransactionProofInitialPreparedFundingOriginalCLI$'", "--- PASS: TestTransactionProofInitialPreparedFundingOriginalCLI (",
                  "PQ_INITIAL_FUNDED_TRANSACTION_CLI_VERIFIED_DATA_ONLY"):
        need(token in initial_cli[0])
    need(delivery_steps.index(by_name("Verify original Host source, live lifecycle and delivery persistence")[0]) < delivery_steps.index(initial_cli[0]))
    vulnerability = by_name("Check reachable vulnerabilities in the eight production runtime commands")
    need(len(vulnerability) == 1 and vulnerability[0] in steps
         and raw.count("      - name: Check reachable vulnerabilities in the eight production runtime commands\n") == 1)
    need(condition(vulnerability[0]) == "${{ !(inputs.consensus_remote_e2e_retained_history || inputs.consensus_fresh_paired_business) && (!cancelled() && steps.identity.outcome == 'success' && github.event_name == 'push') }}")
    need("        timeout-minutes: 3\n" in vulnerability[0] and "        run: >-\n" in vulnerability[0])
    need("go run golang.org/x/vuln/cmd/govulncheck@v1.1.4" in vulnerability[0]
         and "||" not in vulnerability[0].split("        run: >-\n", 1)[1] and "continue-on-error:" not in vulnerability[0])
    need(re.findall(r"\./cmd/([a-z-]+)", vulnerability[0]) == ["ynx-abci", "ynx-comet", "ynx-bft-gatewayd",
         "ynx-consensus-pq-remote-signer", "ynx-consensus-pq-key-init", "ynx-consensus-proof-verify", "ynx-consensus-package", "ynx-consensus-keycheck"])
    need(job.index("      - uses: actions/setup-go@") < job.index("      - name: Record exact candidate identity\n")
         and steps.index(vulnerability[0]) == steps.index(by_id("identity")) + 1
         and steps.index(vulnerability[0]) < steps.index(protocol[0]))
    # A reachable vulnerability blocks this job and the delivery dependency,
    # while independent source/implementation checks still get their results.
    need(condition(protocol[0]) == "${{ !(inputs.consensus_remote_e2e_retained_history || inputs.consensus_fresh_paired_business) && (!cancelled() && steps.identity.outcome == 'success') }}")
    need(condition(non_host) == "${{ !(inputs.consensus_remote_e2e_retained_history || inputs.consensus_fresh_paired_business) && (!cancelled() && steps.identity.outcome == 'success') }}")
    focused_signer, delivery_signer = by_name(signer_name)
    need("success() && github.event_name == 'workflow_dispatch' && inputs.remote_signer_process" in condition(focused_signer))
    need("github.event_name == 'push' ||" in condition(delivery_signer))
    need("      inputs-artifact-id: ${{ steps.stageupload.outputs.artifact-id }}\n" in job)
    need("      inputs-manifest-sha256: ${{ steps.stagepack.outputs.manifest-sha256 }}\n" in job)
    pack, upload = by_id("stagepack"), by_id("stageupload")
    need(condition(pack) == "${{ success() && github.event_name == 'push' }}")
    need(condition(upload) == "${{ success() && github.event_name == 'push' && steps.stagepack.outcome == 'success' }}")
    need("scripts/ops/pq-ci-stage-inputs.py export" in pack and 'test -z "$(git status --porcelain --untracked-files=normal)"' in pack)
    need("name: ynx-pq-stage-inputs-${{ github.sha }}-${{ github.run_id }}-${{ github.run_attempt }}" in upload)
    admit = by_name("Admit only the successful producer artifact identity")
    download = by_name("Download only this producer artifact by immutable ID")
    need(len(admit) == len(download) == 1)
    need("uses: actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093" in download[0])
    need("          merge-multiple: true\n" in download[0])
    need(delivery_steps.index(admit[0]) < delivery_steps.index(download[0]))
    need("artifact-ids: ${{ needs.focused-go.outputs.inputs-artifact-id }}" in delivery_job)
    need("          name: ynx-pq-stage-inputs-" not in delivery_job)
    restore = [step for step in delivery_steps if "        id: identity\n" in step]
    need(len(restore) == 1 and "scripts/ops/pq-ci-stage-inputs.py restore" in restore[0])
    need('YNX_STAGE_MANIFEST_SHA256: ${{ needs.focused-go.outputs.inputs-manifest-sha256 }}' in restore[0])
    for parameter in ('--commit "$GITHUB_SHA"', '--source-tree "$(git rev-parse HEAD^{tree})"',
                      '--run-id "$GITHUB_RUN_ID"', '--run-attempt "$GITHUB_RUN_ATTEMPT"'):
        need(parameter in pack and parameter in restore[0])
    need('--manifest-sha256 "$YNX_STAGE_MANIFEST_SHA256"' in restore[0])
    need(delivery_steps.index(restore[0]) < delivery_steps.index(by_name("Verify original Host source, live lifecycle and delivery persistence")[0]))
    need(delivery_steps.index(download[0]) < delivery_steps.index(restore[0]))
    compiled = by_name("Prepare same-source compiled contract inputs for delivery callers")
    need(len(compiled) == 1 and compiled[0] in delivery_steps)
    need(delivery_steps.index(restore[0]) < delivery_steps.index(compiled[0])
         < delivery_steps.index(by_name("Verify original candidate delivery with pinned archive permissions")[0]))
    for command in ("npm ci --ignore-scripts --no-audit --no-fund",
                    "npm run hardhat:build -- contracts/devtools/SampleEVMWriteCounter.sol contracts/tokens/SampleYNXTCompatibleERC20.sol",
                    "npm run contracts:selectors", "git diff --exit-code -- artifacts"):
        need(command in compiled[0])
    target_test = [step for step in delivery_steps if "        id: pqprooftargetcmd\n" in step]
    need(len(target_test) == 1)
    target_test = target_test[0]
    need(condition(target_test) == "${{ !(inputs.consensus_remote_e2e_retained_history || inputs.consensus_fresh_paired_business) && (success() && steps.identity.outcome == 'success') }}")
    need("YNX_PROOF_HOST_SOURCE_FIXTURE_OUT: ${{ runner.temp }}/ynx-proof-host-source-public" in target_test)
    need("go test -p 1 -count=1 -timeout=90s -v -run '^TestInspectProofHostTarget' ./cmd/ynx-comet" in target_test)
    need("grep -F -- '--- PASS: TestInspectProofHostTargetNormalCommandRetainedFixture ('" in target_test)
    publisher = by_name("Verify stopped-source publication and original Host ABI through normal binaries")[0]
    need(delivery_steps.index(host) < delivery_steps.index(target_test) < delivery_steps.index(publisher))
    inspect_call = "inspected = invoke('inspect-stopped-original-target', inspect, b'', 48 << 20)"
    export_call = "delivery = invoke('export-stopped-original-source', publish, b'', 16384)"
    need("inspect = [str(candidate / 'ynx-comet'), 'inspect-proof-host-target'," in publisher)
    need(inspect_call in publisher and export_call in publisher and publisher.index(inspect_call) < publisher.index(export_call))
    for original in ("'--engine-height', plan['engineHeight']", "'--engine-app-hash', plan['engineAppHash']",
                     "'--trusted-height', plan['trustedHeight']", "'--trusted-block-hash', plan['trustedBlockHash']",
                     "'--trusting-period-nanoseconds', plan['trustingPeriodNanoseconds']",
                     "'--trust-level-numerator', plan['trustLevelNumerator']", "'--trust-level-denominator', plan['trustLevelDenominator']",
                     "'--transaction-hash', expected_target['transactionHash']", "'--native-wire-hash', expected_target['nativeWireHash']"):
        need(original in publisher)
    need("expected_target = plan['expectedTransaction']" in publisher)
    need("base64.b64decode(expected_target[field], validate=True)" in publisher)
    need("('envelope', 'target-original-envelope', 'transactionHash')" in publisher
         and "('nativeWire', 'target-original-native-wire', 'nativeWireHash')" in publisher)
    need("os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600" in publisher)
    need("inspected['expectedTransaction'] != expected_target" in publisher)
    need("inspected['classification'] != 'data'" in publisher
         and "('sourceReadOnly', 'writerExcluded', 'signingWriterExcluded', 'ledgerProofVerified')" in publisher)
    need("inspected['nativeRootAuthorized'] is not False or inspected['deploymentVerified'] is not False" in publisher)
    need("target_verification['nativeGrant'] is not False" in publisher)
    need("('included', 'finalized', 'executionSuccessful')" in publisher
         and "target_verification['executionCode'] != '0'" in publisher)
    host_upload = by_name("Upload only public Host delivery and normal CLI receipt")[0]
    need("        timeout-minutes: 2\n" in publisher and "cwd=case, timeout=25, check=False" in publisher)
    need("def run_case(prefix, expected_type, receipt_name):" in publisher)
    need("metadata_raw = read(case / (prefix + 'metadata.json'), 16384)" in publisher)
    for name in ('source-plan.json', 'delivery', 'request.json'):
        need("case / (prefix + '" + name + "')" in publisher)
    need("plan['expectedTransaction']['transactionType'] != expected_type" in publisher)
    need("single_plan = run_case('', 'pq_transfer', 'ynx-proof-host-source-cli-public-receipt.json')" in publisher)
    need("typed_plan = run_case('typed-', 'pq_action', 'ynx-proof-host-typed-source-cli-public-receipt.json')" in publisher)
    need("path = case / (prefix + name)" in publisher)
    need("('cometDataDirectory', 'engineHeight', 'engineAppHash')" in publisher)
    need("transactionType=result['transactionType'], transactionHash=result['transactionHash'], nativeWireHash=result['nativeWireHash']" in publisher
         and "height=result['height'], index=result['index']" in publisher)
    need("public_catalog = dict(migration='migration.json', genesis='genesis.json', state='committed-state.json'" in publisher)
    need("public_catalog.get(item['role']) != item['name']" in publisher
         and "len({item['role'] for item in entries}) != len(entries)" in publisher)
    need("set(p.name for p in destination.iterdir()) != set(originals)" in publisher
         and "str(len(raw)) != item['bytes'] or sha(raw) != item['sha256']" in publisher)
    upload_paths = host_upload.split("          path: |\n", 1)[1].split("          if-no-files-found:", 1)[0]
    paths = [line.strip() for line in upload_paths.splitlines() if line.strip()]
    need(paths == ['${{ runner.temp }}/ynx-proof-host-source-public/delivery',
                   '${{ runner.temp }}/ynx-proof-host-source-public/request.json',
                   '${{ runner.temp }}/ynx-proof-host-source-cli-public-receipt.json',
                   '${{ runner.temp }}/ynx-proof-host-source-public/typed-delivery',
                   '${{ runner.temp }}/ynx-proof-host-source-public/typed-request.json',
                   '${{ runner.temp }}/ynx-proof-host-typed-source-cli-public-receipt.json',
                   '${{ runner.temp }}/ynx-pq-initial-prepared-funding-public.json'])
    need("test_pq_ci_stage_inputs.py" in controls[0])
    need("          python3 -B -m unittest discover -s scripts/ops -p 'test_prepare_testnet_assets.py' -v\n" in controls[0])



def assert_legacy_snapshot_stream_contract(raw):
    def need(condition):
        if not condition:
            raise AssertionError("original full legacy snapshot stream contract differs")
    name = "      - name: Verify native ledger and HTTP PQ integration\n"
    found = [name + x.split("      - name:", 1)[0] for x in raw.split(name)[1:]]
    need(len(found) == 1)
    expected = name + "        if: ${{ !(inputs.consensus_remote_e2e_retained_history || inputs.consensus_fresh_paired_business) && (!cancelled() && steps.identity.outcome == 'success') }}\n" + '        run: |\n          set -euo pipefail\n          if ! go test -json -p 1 -count=1 -timeout=180s ./internal/chain ./internal/api > "$RUNNER_TEMP/ynx-legacy-native-integration.jsonl" 2> "$RUNNER_TEMP/ynx-legacy-native-integration.stderr"; then\n            cat "$RUNNER_TEMP/ynx-legacy-native-integration.jsonl"\n            cat "$RUNNER_TEMP/ynx-legacy-native-integration.stderr" >&2\n            exit 1\n          fi\n          cat "$RUNNER_TEMP/ynx-legacy-native-integration.jsonl"\n          cat "$RUNNER_TEMP/ynx-legacy-native-integration.stderr" >&2\n          python3 -B - <<\'PY\'\n          import json, os\n          from pathlib import Path\n          rows = [json.loads(line) for line in (Path(os.environ[\'RUNNER_TEMP\']) / \'ynx-legacy-native-integration.jsonl\').read_text().splitlines()]\n          legacy_snapshot = [\'TestLegacySnapshotMemoryCanonicalBatchAndBlock\', \'TestLegacySnapshotMemoryDenseBlockBoundedWrites\', \'TestLegacySnapshotMemoryFullHistoryColdAndReplication\', \'TestLegacySnapshotMemoryLateFailureAndUnknown\', \'TestLegacySnapshotMemorySameInputAllocation\', \'TestLegacySnapshotMemoryValidHistoryAllocation\']\n          for name in legacy_snapshot:\n              terminal = [(row.get(\'Package\'), row[\'Action\']) for row in rows if row.get(\'Test\') == name and row[\'Action\'] in (\'pass\', \'fail\', \'skip\')]\n              if terminal != [(\'github.com/JiahaoAlbus/YNX-Chain/internal/chain\', \'pass\')]:\n                  raise RuntimeError(\'legacy snapshot memory did not execute uniquely in original package: \' + name)\n          for package in (\'github.com/JiahaoAlbus/YNX-Chain/internal/chain\', \'github.com/JiahaoAlbus/YNX-Chain/internal/api\'):\n              terminal = [row[\'Action\'] for row in rows if row.get(\'Package\') == package and \'Test\' not in row and row[\'Action\'] in (\'pass\', \'fail\', \'skip\')]\n              if terminal != [\'pass\']:\n                  raise RuntimeError(\'complete original ledger/API package did not pass: \' + package)\n          if any(row.get(\'Action\') in (\'fail\', \'skip\', \'build-fail\') for row in rows):\n              raise RuntimeError(\'original ledger/API stream failed or skipped\')\n          print(\'YNX_LEGACY_SNAPSHOT_MEMORY_CORE_TESTS \' + json.dumps(dict(sourceCommit=os.environ[\'GITHUB_SHA\'], requiredPassed=legacy_snapshot, suitePassed=True, productionOOMResolved=False, rootAuthorized=False), sort_keys=True))\n          PY\n'
    # The existing locked Ethers client must execute within the same full
    # stream. Keep this independent exact source contract in step with its
    # newly required environment, version gate and uniquely qualified result.
    ethers_prelude = """        env:
          YNX_ETHERS_MODULE: ${{ github.workspace }}/node_modules/ethers
        run: |
          set -euo pipefail
          # Reuse the lockfile-installed dependency from the earlier contract
          # fixture step; a missing client must fail here, never become a skip.
          node <<'JS'
          const assert = require('node:assert/strict');
          const fs = require('node:fs');
          const path = require('node:path');
          const modulePath = path.join(process.cwd(), 'node_modules', 'ethers');
          const locked = JSON.parse(fs.readFileSync('package-lock.json', 'utf8')).packages['node_modules/ethers'];
          assert.equal(process.env.YNX_ETHERS_MODULE, modulePath);
          assert.match(locked.version, /^6\\./);
          assert.equal(JSON.parse(fs.readFileSync(path.join(modulePath, 'package.json'), 'utf8')).version, locked.version);
          assert.equal(require(modulePath).version, locked.version);
          console.log('YNX_ETHERS_LOCKED_CLIENT ' + locked.version);
          JS
"""
    expected = expected.replace('        run: |\n          set -euo pipefail\n', ethers_prelude, 1)
    ethers_result = """          ethers_required = ['TestEthereumIndependentEthersLifecycle', 'TestEthereumIndependentEthersDurabilityWait', 'TestEthereumIndependentEthersDurabilityRefusals']
          for name in ethers_required:
              runs = [(row.get('Package'), row['Action']) for row in rows if row.get('Test') == name and row['Action'] == 'run']
              ethers = [(row.get('Package'), row['Action']) for row in rows if row.get('Test') == name and row['Action'] in ('pass', 'fail', 'skip')]
              if runs != [('github.com/JiahaoAlbus/YNX-Chain/internal/api', 'run')] or ethers != [('github.com/JiahaoAlbus/YNX-Chain/internal/api', 'pass')]:
                  raise RuntimeError('independent ethers lifecycle/durability did not execute uniquely in original API package: ' + name)
"""
    expected = expected.replace("          for package in ('github.com/JiahaoAlbus/YNX-Chain/internal/chain', 'github.com/JiahaoAlbus/YNX-Chain/internal/api'):\n", ethers_result + "          for package in ('github.com/JiahaoAlbus/YNX-Chain/internal/chain', 'github.com/JiahaoAlbus/YNX-Chain/internal/api'):\n", 1)
    policy_result = """          history_policy_scope_required = ['TestHistoryPolicyCallScopeMutationAndLifetime', 'TestHistoryPolicyCallOversizeFallsBackWithoutClone', 'TestHistoryPolicyEqualMatchesDeepEqual']
          for name in history_policy_scope_required:
              actions = [(row.get('Package'), row['Action']) for row in rows if row.get('Test') == name and row['Action'] in ('run', 'pass', 'fail', 'skip')]
              if actions != [('github.com/JiahaoAlbus/YNX-Chain/internal/chain', 'run'), ('github.com/JiahaoAlbus/YNX-Chain/internal/chain', 'pass')]:
                  raise RuntimeError('history policy scope original test missing or not passed: ' + name)
"""
    marker = "          ethers_required = ['TestEthereumIndependentEthersLifecycle', 'TestEthereumIndependentEthersDurabilityWait', 'TestEthereumIndependentEthersDurabilityRefusals']\n"
    need(expected.count(marker) == 1)
    expected = expected.replace(marker, policy_result + marker, 1)
    marker = '          cat "$RUNNER_TEMP/ynx-legacy-native-integration.stderr" >&2\n          python3 -B - <<\'PY\'\n'
    need(expected.count(marker) == 1)
    expected = expected.replace(marker, '          cat "$RUNNER_TEMP/ynx-legacy-native-integration.stderr" >&2\n          bash scripts/verify/offline-pq-copy-ci.sh chain\n          python3 -B - <<\'PY\'\n', 1)
    need(found[0] == expected)
    push = raw.split("  push:\n", 1)[1].split("  pull_request:\n", 1)[0]
    pull_request = raw.split("  pull_request:\n", 1)[1].split("  workflow_dispatch:\n", 1)[0]
    for event in (push, pull_request):
        need(event.count("      - 'testdata/ethereum-native/**'\n") == 1)
    need("      - 'internal/api/**'\n" in push)
    need(pull_request.count("      - 'internal/api/ethereum_ethers_test.go'\n") == 1)

def assert_gateway_history_counterexample_contract(raw):
    _, steps = workflow_steps(raw)
    def one(name):
        found = [s for s in steps if s.startswith("      - name: " + name + "\n")]
        if len(found) != 1:
            raise AssertionError("missing or duplicated gateway counterexample")
        return found[0]
    history = one("Reproduce history pagination movement across real application commits")
    wallet = one("Reproduce the existing Wallet health refusal with the complete original Gateway")
    def ordered(step, values):
        at = -1
        for value in values:
            at = step.find(value, at + 1)
            if at < 0:
                raise AssertionError("gateway counterexample source pin or order changed")
    ordered(history, (
        'cp internal/bftgateway/transaction_history_page_test.go "$YNX_HISTORY_CONTINUATION_CASE/fixed-test.go"',
        'trap \'cp "$YNX_HISTORY_CONTINUATION_CASE/fixed-gateway.go"',
        'cp "$YNX_HISTORY_CONTINUATION_CASE/fixed-test.go" internal/bftgateway/transaction_history_page_test.go\' EXIT',
        'git show 1d2463ce6e4001f80ef7e8d05c50fdd51439a2e3:internal/bftgateway/gateway.go',
        'git show 1d2463ce6e4001f80ef7e8d05c50fdd51439a2e3:internal/bftgateway/transaction_history_page.go',
        'git show 72b124aff6130689d17f9093170b1a035680ad45:internal/bftgateway/transaction_history_page_test.go',
        '6aa00481e92a736148e9f5786cea8d13c08f4c53e45310798d74895bf4846d23',
        "-run '^TestGatewayTransactionHistoryContinuationAfterCommitAndColdRead$'",
        'grep -Fq HISTORY_PAGE_MOVED_AFTER_COMMIT',
        'cp "$YNX_HISTORY_CONTINUATION_CASE/fixed-test.go" internal/bftgateway/transaction_history_page_test.go\n',
        "-run '^TestGatewayTransactionHistoryContinuationAfterCommitAndColdRead$'",
    ))
    ordered(wallet, (
        'cp internal/bftgateway/transaction_history_page.go "$YNX_WALLET_STATUS_CASE/fixed-history.go"',
        'git show 72b124aff6130689d17f9093170b1a035680ad45:internal/bftgateway/transaction_history_page.go',
        'a52d6fdaaca2bb7a2478eddd86dcffbd60d8d83e497cb83d3172c537af6127b7',
        'git show 6b50fe364925bfb130ba27103a0965fcc9b553da:internal/bftgateway/gateway.go',
        'cp "$YNX_WALLET_STATUS_CASE/original-history.go" internal/bftgateway/transaction_history_page.go',
        "-run '^TestGatewayStatusMatchesWalletHealthAndColdCommittedStorage$'",
        'cp "$YNX_WALLET_STATUS_CASE/fixed-history.go" internal/bftgateway/transaction_history_page.go\n',
        'actual Gateway response fails the existing Wallet contract',
        'git show f3091d2d5cf02ba5fa3cd68e3f991818fc8c2240:internal/bftgateway/gateway.go',
        'cp "$YNX_WALLET_STATUS_CASE/original-history.go" internal/bftgateway/transaction_history_page.go',
        "-run '^TestGatewayStatusResamplesOneObservedForwardCommit$'",
        'cp "$YNX_WALLET_STATUS_CASE/fixed-history.go" internal/bftgateway/transaction_history_page.go\n',
        'one forward commit made the Wallet status unavailable: 502',
    ))
    if wallet.count('cp "$YNX_WALLET_STATUS_CASE/fixed-history.go" internal/bftgateway/transaction_history_page.go\' EXIT') != 2:
        raise AssertionError("gateway counterexample cleanup changed")


class NormalCIWorkflowSourceControls(unittest.TestCase):
    def test_gateway_counterexample_pins_order_and_restoration(self):
        raw = (Path(__file__).resolve().parents[2] / '.github/workflows/resource-market-ci.yml').read_text()
        assert_gateway_history_counterexample_contract(raw)
        for needle in (
            '72b124aff6130689d17f9093170b1a035680ad45:internal/bftgateway/transaction_history_page_test.go',
            '6aa00481e92a736148e9f5786cea8d13c08f4c53e45310798d74895bf4846d23',
            '72b124aff6130689d17f9093170b1a035680ad45:internal/bftgateway/transaction_history_page.go',
            'a52d6fdaaca2bb7a2478eddd86dcffbd60d8d83e497cb83d3172c537af6127b7',
            'HISTORY_PAGE_MOVED_AFTER_COMMIT',
            'actual Gateway response fails the existing Wallet contract',
            'one forward commit made the Wallet status unavailable: 502',
            'cp "$YNX_HISTORY_CONTINUATION_CASE/fixed-test.go" internal/bftgateway/transaction_history_page_test.go\' EXIT',
            'cp "$YNX_WALLET_STATUS_CASE/fixed-history.go" internal/bftgateway/transaction_history_page.go\' EXIT',
        ):
            with self.subTest(needle=needle), self.assertRaises(AssertionError):
                assert_gateway_history_counterexample_contract(raw.replace(needle, 'altered', 1))
    def test_resource_workflow_fits_github_size_limit(self):
        path = Path(__file__).resolve().parents[2] / '.github/workflows/resource-market-ci.yml'
        self.assertLessEqual(path.stat().st_size, 500 * 1024)

    def test_original_ethereum_gateway_script_preserves_full_suite_and_strict_result(self):
        root = Path(__file__).resolve().parents[2]
        script = (root / 'scripts/verify/original-ethereum-gateway-ci.sh').read_text()
        self.assertIn('set -euo pipefail', script)
        self.assertEqual(script.count('go test -json -p 1 -count=1 -timeout=180s ./internal/bftgateway ./cmd/ynx-bft-gatewayd'), 1)
        self.assertIn('qualify_original_ethereum_ci.py bftgateway "$events"', script)
        self.assertIn('test_qualify_original_ethereum_ci.py', script)
        self.assertNotIn('|| true', script)

    def test_offline_copy_gate_is_required_and_triggers_source_changes(self):
        root = Path(__file__).resolve().parents[2]
        raw = (root / '.github/workflows/resource-market-ci.yml').read_text()
        assert_workflow_contract(raw)
        for mode in ('chain', 'chaind'):
            with self.subTest(mode=mode), self.assertRaises(AssertionError):
                assert_workflow_contract(raw.replace('bash scripts/verify/offline-pq-copy-ci.sh ' + mode, 'true', 1))
        script = (root / 'scripts/verify/offline-pq-copy-ci.sh').read_text()
        for required in ('set -euo pipefail', 'go test -json -p 1 -count=1 -timeout=90s', 'qualify_offline_pq_copy_ci.py chain', 'qualify_offline_pq_copy_ci.py chaind', 'test_qualify_offline_pq_copy_ci.py', 'GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -p 1 ./internal/chain'):
            self.assertIn(required, script)

    def test_extracted_controls_trigger_push_and_pull_request(self):
        path = Path(__file__).resolve().parents[2] / '.github/workflows/resource-market-ci.yml'
        raw = path.read_text()
        push = raw.split('  push:\n', 1)[1].split('  pull_request:\n', 1)[0]
        pr = raw.split('  pull_request:\n', 1)[1].split('  workflow_dispatch:', 1)[0]
        for section in (push, pr):
            for name in ('pq-clock-ab-ci.sh', 'pq-enrollment-command-ci.sh', 'qualify_pq_portable_ci.py', 'qualify_pq_private_synthetic_ci.py'):
                self.assertEqual(section.count("      - 'scripts/verify/" + name + "'\n"), 1)
            for name in ('*qualify_original_ethereum_ci.py', 'original-ethereum-gateway-ci.sh', '*offline-pq-copy-ci*', '*qualify_offline_pq_copy_ci.py'):
                self.assertEqual(section.count("      - 'scripts/verify/" + name + "'\n"), 1)


    def test_cutover_caller_partitions_keep_exact_program_order_scope_and_deadlines(self):
        raw = (Path(__file__).resolve().parents[2] / ".github/workflows/resource-market-ci.yml").read_text()
        joined = assert_cutover_caller_partition_contract(raw)
        _, steps = workflow_steps(raw, "protocol-delivery")
        first, second = [next(step for step in steps if step.startswith("      - name: " + name + "\n"))
                         for name in CUTOVER_CALLER_STEPS]
        self.assertIn("PUBLIC_BFT_FINAL_SNAPSHOT_PARTIAL_ERASED", first)
        self.assertNotIn("PUBLIC_BFT_FINAL_SNAPSHOT_PARTIAL_ERASED", second)
        self.assertEqual(joined.count("          bash scripts/verify/public-bft-production-driver-check.sh\n"), 1)
        mutations = [raw.replace(first + second, second + first, 1),
                     raw.replace(second, "", 1),
                     raw.replace(second, second + second, 1),
                     raw.replace(first + second, first + "      - name: Interposed action\n        run: true\n" + second, 1)]
        for step in (first, second):
            mutations.extend([
                raw.replace(step, step.replace("timeout-minutes: 3", "timeout-minutes: 4", 1), 1),
                raw.replace(step, step.replace("(success() && github.event_name == 'push')", "(always())", 1), 1),
                raw.replace(step, step.replace("        run: |\n", "        continue-on-error: true\n        run: |\n", 1), 1),
            ])
            for line in step.splitlines(keepends=True):
                if line.startswith("          bash ") or line.startswith("          timeout "):
                    mutations.extend([raw.replace(step, step.replace(line, "", 1), 1),
                                      raw.replace(step, step.replace(line, line + line, 1), 1),
                                      raw.replace(step, step.replace(line, line.rstrip() + " || true\n", 1), 1)])
        marker = """test "$(grep -c 'PUBLIC_BFT_FINAL_SNAPSHOT_PARTIAL_ERASED' "$YNX_OLD_SNAPSHOT_LOG")" -eq 1"""
        mutations.append(raw.replace(marker, "true", 1))
        # The original one-step program is complete but no longer a valid
        # bounded partition after its actual three-minute timeout.
        mutations.append(raw.replace(second.split("        run: |\n", 1)[0] + "        run: |\n", "", 1))
        for index, changed in enumerate(mutations):
            with self.subTest(index=index), self.assertRaises(AssertionError):
                assert_cutover_caller_partition_contract(changed)

    def test_native_codec_and_bridge_events_keep_original_file_and_package(self):
        # Execute the actual two collector preludes, with the same duplicated
        # codec events caused by the new complete two-package native suite.
        # This checks evidence selection only, never cryptographic authority.
        import ast
        import os
        import textwrap
        import tempfile
        from unittest.mock import patch
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        _, steps = workflow_steps(raw, "artifact-release-cabi")
        for label, codec, count, stop in (
            ("Execute fixed E11 V2 from the same native archive and seal its own supply", "ynx-e11-v2-codec-tests.jsonl", 5, "          base = root /"),
            ("Execute fixed binary HTTP V5 from the same native archive", "ynx-http-v5-codec-tests.jsonl", 3, "          original = root /"),
        ):
            step = next(x for x in steps if x.startswith("      - name: " + label + "\n"))
            prelude = textwrap.dedent(step.split("          python3 -B - <<'PY'\n", 1)[1].split(stop, 1)[0])
            required = ast.literal_eval(re.search(r"(?m)^required = (.+)$", prelude).group(1))
            prefix = "github.com/JiahaoAlbus/YNX-Chain/"
            codec_rows = [dict(Action="pass", Package=prefix+"internal/ynxbatch", Test=n) for n in required[:count]]
            bridge_rows = [dict(Action="pass", Package=prefix+"cmd/ynx-artifact-release-cabi", Test=n) for n in required[count:]]
            original = {codec: codec_rows, "ynx-native-cabi-core-tests.jsonl": codec_rows + bridge_rows}
            def exercise(data):
                with tempfile.TemporaryDirectory(prefix="native-evidence-domains-") as directory:
                    for name, rows in data.items():
                        Path(directory, name).write_text("".join(json.dumps(r)+"\n" for r in rows))
                    with patch.dict(os.environ, {"RUNNER_TEMP":directory}):
                        exec(compile(prelude, "actual-native-collector", "exec"), {})
            with self.subTest(domain=codec, case="original-two-package-duplicate-codec-pass"):
                exercise(original)
            for case in ("missing-codec", "wrong-codec-package", "missing-bridge", "wrong-bridge-package", "duplicate-selected", "skip-selected", "failed-event"):
                data = json.loads(json.dumps(original))
                if case == "missing-codec": data[codec] = []
                if case == "wrong-codec-package": data[codec][0]["Package"] = prefix+"cmd/ynx-artifact-release-cabi"
                if case == "missing-bridge": data["ynx-native-cabi-core-tests.jsonl"] = codec_rows
                if case == "wrong-bridge-package": data["ynx-native-cabi-core-tests.jsonl"][-1]["Package"] = prefix+"internal/ynxbatch"
                if case == "duplicate-selected": data[codec].append(dict(codec_rows[0]))
                if case == "skip-selected": data[codec][0]["Action"] = "skip"
                if case == "failed-event": data["ynx-native-cabi-core-tests.jsonl"][0]["Action"] = "fail"
                with self.subTest(domain=codec, case=case), self.assertRaises(RuntimeError):
                    exercise(data)

    def test_original_auth_account_joint_keeps_closed_mac_call_and_public_evidence(self):
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        assert_native_cabi_workflow_contract(raw)
        _, steps = workflow_steps(raw, "artifact-release-cabi")
        names = ("Execute original Auth account client against the Go producer on Mac",
                 "Retain only public original Auth account joint evidence")
        selected = []
        for name in names:
            matches = [step for step in steps if step.startswith("      - name: " + name + "\n")]
            self.assertEqual(len(matches), 1)
            selected.append(matches[0])
        run, upload = selected
        changes = [
            ("missing-call", raw.replace(run, "", 1)),
            ("missing-evidence", raw.replace(upload, "", 1)),
            ("duplicate-call", raw.replace(run, run + run, 1)),
            ("duplicate-evidence", raw.replace(upload, upload + upload, 1)),
            ("reordered", raw.replace(run, "__AUTH_CALL__", 1).replace(upload, run, 1).replace("__AUTH_CALL__", upload, 1)),
        ]
        for label, before, after in (
            ("platform", "matrix.runner == 'macos-15'", "matrix.runner == 'ubuntu-24.04'"),
            ("skip", "matrix.runner == 'macos-15'", "false"),
            ("step-budget", "timeout-minutes: 4", "timeout-minutes: 5"),
            ("deadline", "deadline = started + 205", "deadline = started + 240"),
            ("kill-grace", "deadline + 5 - time.monotonic()", "deadline + 30 - time.monotonic()"),
            ("wrong-platform-body", "if sys.platform != 'darwin':", "if False:"),
            ("substitute-archive", "root / 'ynx-artifact-release-cabi/libynx_artifact_release.a'", "root / 'other/libynx_artifact_release.a'"),
            ("duplicate-archive-build", "          umask 077\n", "          umask 077\n          go build -buildmode=c-archive -o replacement.a ./cmd/ynx-artifact-release-cabi\n"),
            ("wrong-symbol", "'_YNXAuthSourceStatementVerifyV2'", "'_OtherSourceSymbol'"),
            ("duplicate-symbol", "if count != 1:", "if count < 1:"),
            ("lost-archive-readback", "if not record['archiveUnchanged']:", "if False:"),
            ("skipped-client", "process = subprocess.Popen(['bash', 'scripts/verify/account-auth-interop-check.sh',", "process = subprocess.Popen(['true', 'scripts/verify/account-auth-interop-check.sh',"),
            ("fake-success", "raise SystemExit(code)", "raise SystemExit(0)"),
            ("fake-root", "'RootAdmission': False", "'RootAdmission': True"),
            ("missing-trace", "'initial-state.json', 'final-state.json', 'records.jsonl', 'intent.json'", "'initial-state.json', 'final-state.json', 'records.jsonl'"),
        ):
            self.assertIn(before, run)
            changes.append((label, raw.replace(run, run.replace(before, after, 1), 1)))
        for label, before, after in (
            ("upload-platform", "matrix.runner == 'macos-15'", "matrix.runner == 'ubuntu-24.04'"),
            ("hide-failure-evidence", " || steps.accountauthinterop.outcome == 'failure'", ""),
            ("unconditional-upload", "!cancelled() && matrix.runner == 'macos-15' && (steps.accountauthinterop.outcome == 'success' || steps.accountauthinterop.outcome == 'failure')", "always()"),
            ("expanded-artifacts", "${{ runner.temp }}/ynx-account-auth-interop/RUN.json", "${{ runner.temp }}/ynx-account-auth-interop/**"),
            ("missing-files-ignored", "if-no-files-found: error", "if-no-files-found: ignore"),
            ("mutable-upload-action", "actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02", "actions/upload-artifact@v4"),
        ):
            self.assertIn(before, upload)
            changes.append((label, raw.replace(upload, upload.replace(before, after, 1), 1)))
        for label, changed in changes:
            self.assertNotEqual(changed, raw, label)
            with self.subTest(change=label), self.assertRaises(AssertionError):
                assert_native_cabi_workflow_contract(changed)

    def test_e11_v2_native_supply_keeps_actual_typed_calls_and_no_authority(self):
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        assert_native_cabi_workflow_contract(raw)
        for before, after in (
            ('bash scripts/fixtures/verify-deployment-manifest-v2-cabi/check.sh', 'true # omitted E11 C caller'),
            ('bash scripts/fixtures/verify-product-session-http-v5-cabi/check.sh', 'true # omitted V5 actual C caller'),
            ("interop['dualANDVerified'] is not True", "False"),
            ("interop['actualCCalls'] != 50", "False"),
            ("if interop[key] is not False:", "if False:"),
            ('${{ runner.temp }}/ynx-http-v5-cabi/delivery/*', '${{ runner.temp }}/ynx-http-v5-cabi/**'),
            ("purpose='CLOUD-DEPLOYMENT-MANIFEST-V2'", "purpose='ARTIFACT-RELEASE'"),
            ('RootAdmission=False, SourceAdmission=False, actualCurrentApproval=False', 'RootAdmission=True, SourceAdmission=True, actualCurrentApproval=True'),
            ('actualCABIExecuted=True, independentGoDualANDVerified=True, actualCControls=54, actualGoNegativeControls=26', 'actualCABIExecuted=True, independentGoDualANDVerified=False, actualCControls=0, actualGoNegativeControls=0'),
            ('${{ runner.temp }}/ynx-deployment-manifest-v2-cabi/delivery/*', '${{ runner.temp }}/ynx-deployment-manifest-v2-cabi/**'),
            ('if terminal != [\'pass\']:', 'if False: # accepts skipped E11 tests'),
        ):
            self.assertIn(before, raw)
            with self.subTest(before=before), self.assertRaises(AssertionError):
                assert_native_cabi_workflow_contract(raw.replace(before, after))

    def test_device_creator_and_invoice_native_calls_cannot_be_skipped_or_widen_outputs(self):
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        assert_native_cabi_workflow_contract(raw)
        _, steps = workflow_steps(raw, "artifact-release-cabi")
        labels = (
            "Qualify device creator and invoice execution from the original full core suite",
            "Execute invoice actions through the existing Wallet transaction C ABI",
            "Upload only the actual invoice C ABI public result",
            "Execute the fixed device creator from the same sealed native archive",
            "Upload only the public device creator archive header and actual evidence",
        )
        for label in labels:
            matches = [step for step in steps if step.startswith("      - name: " + label + "\n")]
            self.assertEqual(len(matches), 1)
            original = matches[0]
            changes = ["", original.replace("        run: |", "        if: false\n        run: |", 1)]
            if "        uses:" in original:
                changes.append(original.replace("/delivery/*", "/**", 1))
            if "terminal != ['pass']" in original:
                changes.append(original.replace("terminal != ['pass']", "False", 1))
                changes.append(original.replace("'TestProductDeviceKeypairV4LatePrivateOutcomeStaysUnknown', ", "", 1))
            for changed in changes:
                if changed == original:
                    continue
                with self.subTest(label=label, changed=changed[:150]), self.assertRaises(AssertionError):
                    assert_native_cabi_workflow_contract(raw.replace(original, changed, 1))

    def test_browser_public_snapshot_and_actual_headless_job_are_closed_and_required_for_its_artifact(self):
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        assert_browser_verification_workflow_contract(raw)
        job, steps = workflow_steps(raw, "browser-verification")
        source, dependencies, runtime, node, browser, seal, upload = steps[2:]

        def change(before, after, step=None):
            target = raw if step is None else step
            self.assertIn(before, target)
            altered = target.replace(before, after, 1)
            return altered if step is None else raw.replace(step, altered, 1)

        changes = [
            change("      - 'packages/ynx-batch-v01/**'\n", ""),
            raw.replace("  browser-verification:\n" + job, "", 1),
            raw.replace(job, job.replace("github.event_name == 'push'", "github.event_name == 'workflow_dispatch'", 1), 1),
            change("timeout-minutes: 8", "timeout-minutes: 18", job),
            change("      NODE_OPTIONS: --max-old-space-size=256\n",
                   "      NODE_OPTIONS: --max-old-space-size=256\n      YNX_BROWSER_DELIVERY: ${{ runner.temp }}/ynx-batch-browser-delivery\n", job),
            change('export YNX_BROWSER_DELIVERY="$RUNNER_TEMP/ynx-batch-browser-delivery"',
                   ': # output directory not initialized', source),
            change('printf \'YNX_BROWSER_DELIVERY=%s\\n\' "$YNX_BROWSER_DELIVERY" >> "$GITHUB_ENV"',
                   ': # output directory not propagated', source),
            change("node-version: '26.7.0'", "node-version: '24.19.0'", steps[1]),
            change("persist-credentials: false", "persist-credentials: true", steps[0]),
            change("2586af9ac40c824bbf4fc0ac7f8b98a07a5e86f2", "0" * 40, source),
            change("2875034ca5afe3ef30b5e331ac37304991bbab87c4e4091dee97f73456a3325d", "0" * 64, source),
            change("assert.equal(sha(raw), record.sha256)", "void record.sha256", source),
            change("!entry.isSymbolicLink()", "true", source),
            change("--ignore-scripts", "--include=dev", dependencies),
            change("const portable = providerInfo({provider: 'portable'})", "const portable = providerInfo()", runtime),
            change("timeout 120s npm run test:public", "true # original codec/public tests skipped", node),
            change("/usr/bin/google-chrome", "/bin/echo", browser),
            change("timeout 150s npm run test:browser", "node --input-type=module -e 'console.log(true)'", browser),
            change("assert.equal(receipt.browser.result.ok, true)", "void receipt.browser.result", seal),
            change("assert.equal(receipt.browser.result.provider.dependencyVersionVerified, false)", "void receipt.browser.result.provider", seal),
            change("assert.deepEqual(entries.sort(), expected.map(record => 'package/' + record.path).sort())", "void entries", seal),
            change("privateKeyMaterialPublished: false", "privateKeyMaterialPublished: true", seal),
            change("nativeNodeQualified: false", "nativeNodeQualified: true", seal),
            change("qualifiedExport: './browser'", "qualifiedExport: '.'", seal),
            change("assert.equal(receipt.officialSigVer.total, 29)", "void receipt.officialSigVer", seal),
            change("installed: false, authorityGranted: false", "installed: true, authorityGranted: true", seal),
            change("steps.browser.outcome == 'success'", "true", upload),
            change("if-no-files-found: error", "if-no-files-found: warn", upload),
            change("            ${{ runner.temp }}/ynx-batch-browser-delivery/BROWSER-VERIFICATION.json\n",
                   "            ${{ runner.temp }}/ynx-batch-browser-delivery\n", upload),
            change("          if-no-files-found: error\n", "            ${{ runner.temp }}/synthetic/private-key.der\n          if-no-files-found: error\n", upload),
            raw.replace(source, "", 1).replace(browser, browser + source, 1),
        ]
        for index, changed in enumerate(changes):
            self.assertNotEqual(changed, raw)
            with self.subTest(index=index), self.assertRaises(AssertionError):
                assert_browser_verification_workflow_contract(changed)

    def test_unavailable_native_runtime_is_explicitly_blocked_without_a_fake_pass_or_fallback(self):
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        assert_native_compatibility_classification_contract(raw)
        job, steps = workflow_steps(raw, "native-compatibility")
        preflight, dependencies, native, result = steps[2:]
        mutations = [
            raw.replace("  native-compatibility:\n" + job, "", 1),
            raw.replace(preflight, preflight.replace("actual.node === RUNTIME.node && actual.openssl === RUNTIME.openssl", "actual.node === RUNTIME.node", 1), 1),
            raw.replace(preflight, preflight.replace("'BLOCKED'", "'QUALIFIED'", 1), 1),
            raw.replace(dependencies, dependencies.replace("steps.runtime.outputs.matched == 'true'", "true", 1), 1),
            raw.replace(native, native.replace("steps.runtime.outputs.matched == 'true'", "true", 1), 1),
            raw.replace(native, native.replace("timeout 120s npm test", "npm run test:public", 1), 1),
            raw.replace(native, native.replace("        run:", "        continue-on-error: true\n        run:", 1), 1),
            raw.replace(result, result.replace("const qualified = matched && outcome === 'success'", "const qualified = true", 1), 1),
            raw.replace(result, result.replace("nativeTestsExecuted: executed", "nativeTestsExecuted: true", 1), 1),
        ]
        for index, changed in enumerate(mutations):
            self.assertNotEqual(changed, raw)
            with self.subTest(index=index), self.assertRaises(AssertionError):
                assert_native_compatibility_classification_contract(changed)

    def test_actual_workflow_source_keeps_gate_guard_caps_receipts_and_normal_push(self):
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        assert_workflow_contract(raw)

    def test_delivery_tests_and_pinned_binaries_keep_one_compilation_shape(self):
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        assert_workflow_contract(raw)
        job, _ = workflow_steps(raw, "protocol-delivery")
        flag = "      GOFLAGS: '-p=1 -trimpath'\n"
        self.assertEqual(job.count(flag), 1)
        mutations = [job.replace(flag, replacement, 1) for replacement in (
            "", "      GOFLAGS: '-p=1'\n", "      GOFLAGS: '-p=2 -trimpath'\n")]
        host = "YNX_PQ_NETWORK_E2E='' go test -p 1 -count=1 -timeout=180s -run '^TestProofHost'"
        self.assertIn(host, job)
        mutations.append(job.replace(host, host.replace(" go test", " GOFLAGS= go test", 1), 1))
        mutations.append(job.replace("          YNX_PROOF_HOST_SOURCE_FIXTURE_OUT:",
            "          GOFLAGS: ''\n          YNX_PROOF_HOST_SOURCE_FIXTURE_OUT:", 1))
        for index, changed in enumerate(mutations):
            self.assertNotEqual(changed, job)
            whole = raw.replace("  protocol-delivery:\n" + job,
                "  protocol-delivery:\n" + changed, 1)
            self.assertNotEqual(whole, raw)
            with self.subTest(index=index), self.assertRaises(AssertionError):
                assert_workflow_contract(whole)

    def test_fresh_execution_rejects_missing_default_gate_pins_relocation_or_original_controller(self):
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        _, steps = workflow_steps(raw)
        prepare = next(step for step in steps if "        id: pqfreshprepare\n" in step)
        network = next(step for step in steps if "        id: pqnetwork\n" in step)
        normal = next(step for step in steps if "        id: normalci\n" in step)
        identity = next(step for step in steps if "        id: identity\n" in step)
        option = raw.split("      consensus_fresh_paired_business:\n", 1)[1].split("      remote_signer_process:\n", 1)[0]
        mutations = [raw.replace(option, option.replace("default: false", "default: true", 1), 1),
            raw.replace(identity, identity.replace('"$YNX_ENTRY_REMOTE_PROCESS" "${YNX_ENTRY_FRESH_BUSINESS:-false}"; do', '"$YNX_ENTRY_REMOTE_PROCESS"; do', 1), 1),
            raw.replace(identity, identity.replace('if [ "${YNX_ENTRY_FRESH_BUSINESS:-false}"', 'if [ "$YNX_ENTRY_FRESH_BUSINESS"', 1), 1),
            raw.replace(identity, identity.replace('"${YNX_ENTRY_FRESH_BUSINESS:-false}"; do', '"$YNX_ENTRY_FRESH_BUSINESS"; do', 1), 1),
            raw.replace(normal, normal.replace("normal_args+=(--profile consensus-fresh-paired-business-v1)", "normal_args+=()", 1), 1),
            raw.replace(prepare, "", 1),
            raw.replace(prepare, prepare.replace("steps.normalci.outcome == 'success'", "true", 1), 1),
            raw.replace(prepare, prepare.replace("inputs.consensus_fresh_paired_business", "true", 1), 1),
            raw.replace(prepare, prepare.replace('timeout 120s gh api', 'timeout 180s gh api', 1), 1),
            raw.replace(network, network.replace("--consensus-fresh-paired-business", "--consensus-signed-business", 1), 1),
            raw.replace(network, network.replace("if started > now or remaining < 150:", "if remaining < 120:", 1), 1),
            raw.replace(prepare, "", 1).replace(network, network + prepare, 1),
            raw.replace("    timeout-minutes: ${{ inputs.consensus_fresh_paired_business && 12 || (inputs.paired_n1 || inputs.consensus_e2e || inputs.consensus_e2e_retained_history || inputs.consensus_remote_e2e_retained_history || inputs.remote_signer_process) && 15 || 25 }}\n",
                "    timeout-minutes: ${{ inputs.consensus_fresh_paired_business && 15 || (inputs.paired_n1 || inputs.consensus_e2e || inputs.consensus_e2e_retained_history || inputs.consensus_remote_e2e_retained_history || inputs.remote_signer_process) && 15 || 25 }}\n", 1)]
        for index, changed in enumerate(mutations):
            self.assertNotEqual(changed, raw)
            with self.subTest(index=index), self.assertRaises(AssertionError):
                assert_workflow_contract(changed)
        relocation = (Path(__file__).resolve().parents[2]/'scripts/verify/pq_fresh_client_relocation.py').read_text()
        for before, after in (
            ("archive_pin == dict(bytes=gate['artifact']['archiveBytes'], sha256=gate['artifact']['archiveSHA256'])", 'True'),
            ('{entry.filename for entry in entries} == catalog', 'True'),
            ('set(original) == set(keys)', 'True'),
            ("original['runAttempt'] == gate['normalRunAttempt']", 'True'),
            ("original['sourceLeaves'] == {key: pin['sha256'] for key, pin in pins.items()}", 'True'),
            ('file_pin(destination, maximum) == expected', 'True'),
            ("file_pin(intake / 'original.zip', 256 << 20) == archive_pin", 'True'),
            ("write(intake / 'SOURCE.json', source_raw)", "write(build / 'SOURCE.json', source_raw)"),
            ('a34a55a856e021c71565b1155b2767951e73147771841fc80f73f6e582a6edec', '0'*64),
            ('caps=guard.fixed_caps(guard.FRESH_BUSINESS_E2E_PROFILE)', 'caps=dict(activeMs=120000)'),
            ("guard.validate_consensus_fresh_business_recipe(plan, case / 'prepared.json', inherited={})", 'pass'),
        ):
            self.assertEqual(relocation.count(before), 1, before)
            with self.subTest(relocation=before), self.assertRaises(AssertionError):
                assert_workflow_contract(raw, relocation.replace(before, after, 1))

    def test_fresh_business_supply_requires_original_client_and_closed_data_only_inputs(self):
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        assert_fresh_business_supply_workflow_contract(raw)
        _, steps = workflow_steps(raw, "protocol-delivery")
        receive = next(s for s in steps if s.startswith("      - name: Receive the exact normal fresh performance client without executing it\n"))
        seal = next(s for s in steps if s.startswith("      - name: Seal the independent fresh paired-business public inputs without executing them\n"))
        upload = next(s for s in steps if s.startswith("      - name: Upload only the exact public fresh paired-business build inputs\n"))
        previous = next(s for s in steps if s.startswith("      - name: Upload only the exact public signed-business build inputs\n"))
        mutations = [
            raw.replace(receive, receive.replace("timeout 90s", "timeout 180s", 1), 1),
            raw.replace(receive, receive.replace("32 << 20", "64 << 20", 1), 1),
            raw.replace(receive, receive.replace("artifacts/13569070487/zip", "artifacts/13569070488/zip", 1), 1),
            raw.replace(receive, receive.replace("metadata.get('producerCommit') != build_producer", "metadata.get('producerCommit') != producer", 1), 1),
            raw.replace(receive, receive.replace("9d91a7ff9fcffb57c08553f6f321a7b0702a38a6d00cf411718377823240a43a", "0" * 64), 1),
            raw.replace(receive, receive.replace("len(entries) != 3", "len(entries) != 4", 1), 1),
            raw.replace(receive, receive.replace("hashlib.sha256(archive).hexdigest() != digest", "False", 1), 1),
            raw.replace(seal, seal.replace("previous_source['protocolCommit'] != commit", "False", 1), 1),
            raw.replace(seal, seal.replace("4866cc3924c060eb6a29939915d39b1c5c625607", "19b9fafcfbb3f434b9ff745fb785afb1d0741247"), 1),
            raw.replace(seal, seal.replace("919a942ecfe7e85582613b8a09a10c23443a671c104ef46e6c919fb7338994c1", "0" * 64), 1),
            raw.replace(seal, seal.replace("binariesExecuted=False", "binariesExecuted=True", 1), 1),
            raw.replace(seal, seal.replace("          python3 -B - <<'PY'\n", "          go build ./cmd/ynx-consensus-perf-client\n          python3 -B - <<'PY'\n", 1), 1),
            raw.replace(seal, seal.replace("          python3 -B - <<'PY'\n", "          YNX_PQ_NETWORK_FRESH_BUSINESS_E2E=authorized-fresh-four-node-business-window\n          python3 -B - <<'PY'\n", 1), 1),
            raw.replace(upload, upload.replace("steps.pqfreshbusinessbuild.outcome == 'success'", "true", 1), 1),
            raw.replace(upload, upload.replace("/client/go-build-info.txt", "/private/validator-key.json", 1), 1),
            raw.replace(receive, receive.replace("gh api --method GET repos/JiahaoAlbus/YNX-Chain/actions/artifacts/13569070487/zip", "gh api --method GET repos/JiahaoAlbus/YNX-Chain/actions/artifacts/13569070487/zip || true", 1), 1),
            raw.replace(receive + seal + upload, "", 1).replace(previous, receive + seal + upload + previous, 1),
        ]
        for index, changed in enumerate(mutations):
            self.assertNotEqual(changed, raw)
            with self.subTest(index=index), self.assertRaises(AssertionError):
                assert_fresh_business_supply_workflow_contract(changed)

    def test_signed_business_supply_reuses_exact_binaries_and_never_executes_the_window(self):
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        assert_signed_business_supply_workflow_contract(raw)
        _, steps = workflow_steps(raw, "protocol-delivery")
        checkout = next(step for step in steps if step.startswith(
            "      - name: Checkout the exact signed-business performance client source\n"))
        build = next(step for step in steps if step.startswith(
            "      - name: Build and seal the exact signed-business inputs without starting nodes\n"))
        upload = next(step for step in steps if step.startswith(
            "      - name: Upload only the exact public signed-business build inputs\n"))
        candidate_delivery = next(step for step in steps if step.startswith(
            "      - name: Verify original candidate delivery with pinned archive permissions\n"))
        business_supply = checkout + build + upload
        self.assertIn(business_supply, raw)
        mutations = [
            raw.replace(checkout, checkout.replace("ref: 3f5b1ce792616b01b38fe4320c6d4d83fbcc22a0", "ref: main", 1), 1),
            raw.replace(checkout, checkout.replace("persist-credentials: false", "persist-credentials: true", 1), 1),
            raw.replace(build, build.replace("github.event_name == 'push'", "github.event_name == 'workflow_dispatch'", 1), 1),
            raw.replace(build, build.replace("timeout-minutes: 3", "timeout-minutes: 6", 1), 1),
            raw.replace(build, build.replace("build -p 1 -trimpath -mod=readonly", "test -p 1 -trimpath", 1), 1),
            raw.replace(build, build.replace("'4762ac0be18454c3504939cb2d9e232cdbfc1114'", "'0000000000000000000000000000000000000000'", 1), 1),
            raw.replace(build, build.replace("read_record(runtime / 'SOURCE.json', os.environ['YNX_RUNTIME_MANIFEST_SHA'])", "json.loads((runtime / 'SOURCE.json').read_text())", 1), 1),
            raw.replace(build, build.replace("copy(remote / 'consensus.test'", "copy(runtime / 'ynx-comet'", 1), 1),
            raw.replace(build, build.replace("'ynx-bft-gatewayd', 'ynx-consensus-perf-client'", "'ynx-comet', 'ynx-consensus-perf-client'", 1), 1),
            raw.replace(build, build.replace("sourceRoot=str(source_root)", "sourceRoot='/old-runner/source'", 1), 1),
            raw.replace(build, build.replace("relocatedAbsoluteManifestRunnable=False", "relocatedAbsoluteManifestRunnable=True", 1), 1),
            raw.replace(build, build.replace("nodesStarted=False", "nodesStarted=True", 1), 1),
            raw.replace(build, build.replace("          python3 -B - <<'PY'\n", "          YNX_PQ_NETWORK_BUSINESS_E2E=authorized-four-node-business-window\n          python3 -B - <<'PY'\n", 1), 1),
            raw.replace(upload, upload.replace("steps.pqsignedbusinessbuild.outcome == 'success'", "true", 1), 1),
            raw.replace(upload, upload.replace("          if-no-files-found: error", "          if-no-files-found: warn", 1), 1),
            raw.replace(upload, upload.replace("/source/internal/consensus/pq_network_business_test.go", "/private/validator-key.json", 1), 1),
            raw.replace(upload, upload.replace("          path: |\n", "          path: ${{ runner.temp }}/ynx-pq-signed-business-build\n          unused-path: |\n", 1), 1),
            raw.replace(build, "", 1).replace(checkout, build + checkout, 1),
            raw.replace(business_supply, "", 1).replace(candidate_delivery, business_supply + candidate_delivery, 1),
        ]
        for index, changed in enumerate(mutations):
            self.assertNotEqual(changed, raw)
            with self.subTest(index=index), self.assertRaises(AssertionError):
                assert_signed_business_supply_workflow_contract(changed)

    def test_macos_source_registration_supply_requires_real_build_closed_artifact_and_data_only(self):
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        assert_macos_source_register_workflow_contract(raw)
        _, steps = workflow_steps(raw, "proof-verifier-macos")
        build = next(step for step in steps if step.startswith(
            "      - name: Build the normal macOS SourceOwner registration CLI without executing it\n"))
        upload = next(step for step in steps if step.startswith(
            "      - name: Upload only public macOS SourceOwner registration executables and exact source pins\n"))
        changes = [
            raw.replace(build, "", 1),
            raw.replace(build, build.replace("        timeout-minutes: 5\n", "        timeout-minutes: 10\n", 1), 1),
            raw.replace(build, build.replace("        run: |\n", "        if: false\n        run: |\n", 1), 1),
            raw.replace(build, build.replace("in arm64 amd64; do", "in arm64; do", 1), 1),
            raw.replace(build, build.replace("go build -p 1 -trimpath", "echo pretend-build -p 1 -trimpath", 1), 1),
            raw.replace(build, build.replace("          python3 -B - <<'PY'\n", '          "$YNX_MAC_REGISTER/ynx-comet-darwin-arm64" register-proof-host-source\n' + "          python3 -B - <<'PY'\n", 1), 1),
            raw.replace(build, build.replace("binaries[name] = pin(path)", "binaries[name] = dict(bytes=1, sha256='0'*64)", 1), 1),
            raw.replace(build, build.replace("gitBlob=subprocess.check_output(['git','rev-parse','HEAD:'+name], text=True).strip()", "gitBlob='unobserved'", 1), 1),
            raw.replace(build, build.replace("requestMaxBytes=4096", "requestMaxBytes=65536", 1), 1),
            raw.replace(build, build.replace("publicDataOnly=True, nativeRootAuthorized=False", "publicDataOnly=True, nativeRootAuthorized=True", 1), 1),
            raw.replace(upload, upload.replace("          path: |\n", "          path: ${{ runner.temp }}/ynx-pq-macos-proof-source-register\n", 1), 1),
            raw.replace(upload, upload.replace("          if-no-files-found: error\n", "            ${{ runner.temp }}/original/priv_validator_key.json\n          if-no-files-found: error\n", 1), 1),
        ]
        for index, changed in enumerate(changes):
            self.assertNotEqual(changed, raw)
            with self.subTest(index=index), self.assertRaises(AssertionError):
                assert_macos_source_register_workflow_contract(changed)

    def test_runtime_gateway_identity_rejects_old_labels_and_unobserved_binary(self):
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        assert_runtime_gateway_identity_workflow_contract(raw)
        _, steps = workflow_steps(raw, "protocol-delivery")
        build = next(step for step in steps if step.startswith(
            "      - name: Build public Linux runtime candidate without starting services\n"))
        mutations = (
            ('YNX_RUNTIME_GATEWAY_COMMIT=$GITHUB_SHA', 'YNX_RUNTIME_GATEWAY_COMMIT=${GITHUB_SHA:0:12}'),
            ('main.buildRelease=ynx-bft-gateway-${YNX_RUNTIME_GATEWAY_COMMIT:0:12}', 'main.buildRelease=pq-source-candidate-$GITHUB_SHA'),
            ('main.buildRelease=ynx-bft-gateway-${YNX_RUNTIME_GATEWAY_COMMIT:0:12}', 'main.buildRelease=ynx-bft-gateway-$YNX_RUNTIME_GATEWAY_COMMIT'),
            ('main.buildCommit=$YNX_RUNTIME_GATEWAY_COMMIT', 'main.buildCommit=${GITHUB_SHA:0:12}'),
            ("expected_build = dict(commit=os.environ['GITHUB_SHA'],", "expected_build = dict(commit=os.environ['GITHUB_SHA'][:12],"),
            ("release='ynx-bft-gateway-' + os.environ['GITHUB_SHA'][:12],", "release='ynx-bft-gateway-' + os.environ['GITHUB_SHA'],"),
            ('timeout 5s "$YNX_RUNTIME_CANDIDATE/ynx-bft-gatewayd" --build-info', 'echo synthetic-build-info'),
            ('--comet-rpc not-a-url --http invalid-address --migration-height 1', '--comet-rpc http://127.0.0.1:27757'),
            ("gateway_build = json.loads(observation.read_text(encoding='utf8'))", 'gateway_build = expected_build'),
            ('if gateway_build != expected_build:', 'if False:'),
            ("binary=binaries['ynx-bft-gatewayd'], build=gateway_build,", "binary=binaries['ynx-comet'], build=gateway_build,"),
            ('git init "$YNX_RUNTIME_SOURCE"', 'git worktree add --detach "$YNX_RUNTIME_SOURCE" "$GITHUB_SHA"'),
            ('fetch --no-tags --depth=1 "$GITHUB_WORKSPACE" "$GITHUB_SHA"', 'fetch --no-tags --depth=1 "$GITHUB_WORKSPACE" main'),
            ('git -C "$YNX_RUNTIME_SOURCE" checkout --detach "$GITHUB_SHA"', 'git -C "$YNX_RUNTIME_SOURCE" checkout --detach main'),
            ('test -d "$YNX_RUNTIME_SOURCE/.git" && test ! -L "$YNX_RUNTIME_SOURCE/.git"', 'true # omitted actual Git directory check'),
            ('test ! -e "$YNX_RUNTIME_SOURCE/.git/objects/info/alternates"', 'true # omitted independent object store check'),
            ('cd "$YNX_RUNTIME_SOURCE"', 'cd "$GITHUB_WORKSPACE"'),
            ('YNX_RUNTIME_BEFORE_STATUS=$(git status --porcelain --untracked-files=all)', "YNX_RUNTIME_BEFORE_STATUS=''"),
            ('test "$YNX_RUNTIME_BEFORE_TREE" = "$YNX_RUNTIME_EXPECTED_TREE"', 'true # omitted original tree check'),
            ('ynx-consensus-proof-verify ynx-consensus-pq-remote-signer; do', 'ynx-consensus-proof-verify; do'),
            ('-buildvcs=true', '-buildvcs=false'),
            ("settings.get('vcs.revision') != os.environ['GITHUB_SHA']", 'False'),
            ("settings.get('vcs.modified') != 'false'", "settings.get('vcs.modified') != 'true'"),
            ('go_infos[name] = go_info(path)', 'go_infos[name] = {}'),
            ('source_after = source_observation()', 'source_after = source_before'),
            ('if source_after != source_before:', 'if False:'),
            ("print('YNX_LINUX_RUNTIME_CLEAN_BUILD '", "print('OLD_UNPINNED_RUNTIME '"),
        )
        for before, after in mutations:
            self.assertIn(before, build)
            changed = raw.replace(build, build.replace(before, after, 1), 1)
            with self.subTest(before=before), self.assertRaises(AssertionError):
                assert_runtime_gateway_identity_workflow_contract(changed)

    def test_native_cabi_push_matrix_rejects_skipped_actual_calls_and_private_artifacts(self):
        # These mutations establish the source contract only. Actual native
        # C signing and independent Go verification execute in the matrix job.
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        assert_native_cabi_workflow_contract(raw)
        native, steps = workflow_steps(raw, "artifact-release-cabi")
        def named(name):
            found = [step for step in steps if step.startswith("      - name: " + name + "\n")]
            self.assertEqual(len(found), 1)
            return found[0]

        data_runtime = named("Install the original pinned operator DATA test runtime")
        data_control = named("Verify original operator runtime preparation on the actual platform")
        actual = named("Execute actual C ABI and independently verify both signatures")
        transaction = named("Execute Wallet transaction ABI from the same native archive")
        initial = named("Execute initial-account ABI from the same native archive")
        arm = named("Verify the executed original Main arm64 target")
        runtime = named("Install pinned contract runtime for Darwin migration callers")
        contracts = named("Prepare same-source compiled contracts for Darwin migration callers")
        darwin = named("Verify complete Darwin migration package CLI against original contract inputs")
        seal = named("Seal only native library public outputs and exact compile inputs")
        upload = named("Upload only public native host archive header and evidence")
        arm_upload = named("Upload only public Main arm64 archive header and executed target evidence")
        control = named("Verify fixed CONTROL key lifecycle and actual C ABI dual signatures")
        control_seal = named("Seal only executed CONTROL archive and fixed public inputs")
        control_upload = named("Upload only public fixed CONTROL native archive header and evidence")

        def change(before, after):
            self.assertIn(before, native)
            return raw.replace(native, native.replace(before, after, 1), 1)

        command = 'bash scripts/verify/artifact-release-cabi-check.sh "$RUNNER_TEMP/ynx-artifact-release-cabi"'
        mutations = [raw.replace(native, "", 1),
            change("github.event_name == 'push'", "github.event_name == 'workflow_dispatch'"),
            change("refs/heads/codex/ynx-pq-perf-integration", "refs/heads/main"),
            change("    strategy:\n", "    needs: focused-go\n    strategy:\n"),
            change("fail-fast: false", "fail-fast: true"),
            change("runner: [ubuntu-24.04, macos-15]", "runner: [ubuntu-24.04]"),
            change("runner: [ubuntu-24.04, macos-15]", "runner: [ubuntu-24.04, macos-14]"),
            change("          ref: ${{ github.sha }}", "          ref: refs/heads/main"),
            change("actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1", "actions/checkout@v4"),
            change("          fetch-depth: 0", "          fetch-depth: 1"),
            change("          filter: blob:none", "          filter: tree:0"),
            change(data_runtime, ""), change(data_control, ""),
            change(data_control, data_control + data_control),
            change(data_runtime, data_runtime.replace("node-version: '24.19.0'", "node-version: latest", 1)),
            change(data_control, data_control.replace("        run:", "        if: false\n        run:", 1)),
            change(data_control, data_control.replace("node --test", "true # node --test", 1)),
            raw.replace(native, native.replace(data_control, "", 1).replace(actual, actual + data_control, 1), 1),
            change("          go-version-file: go.mod", "          go-version: latest"),
            change("      CGO_ENABLED: '1'", "      CGO_ENABLED: '0'"),
            change("      MACOSX_DEPLOYMENT_TARGET: '13.0'", "      MACOSX_DEPLOYMENT_TARGET: '15.0'"),
            change("          git diff --exit-code", "          git diff --exit-code || true"),
            change("go test -json -p 1 ./internal/ynxbatch ./internal/ynxresourceconsent ./cmd/ynx-artifact-release-cabi -count=1", "true # skipped native core tests"),
            change(darwin, darwin.replace("if: runner.os == 'macOS'", "if: false", 1)),
            change("go test -p 1 -count=1 -timeout=90s ./cmd/ynx-consensus-package", "true # skipped actual Darwin migration caller"),
            change(runtime, ""), change(contracts, ""), change(darwin, ""),
            change(runtime, runtime.replace("if: runner.os == 'macOS'", "if: always()", 1)),
            change(contracts, contracts.replace("if: runner.os == 'macOS'", "if: false", 1)),
            change(runtime, runtime.replace("actions/setup-node@820762786026740c76f36085b0efc47a31fe5020", "actions/setup-node@v4", 1)),
            change(runtime, runtime.replace("node-version: '24.19.0'", "node-version: latest", 1)),
            change(contracts, contracts.replace("npm ci --ignore-scripts --no-audit --no-fund", "true # skipped fixed dependencies", 1)),
            change(contracts, contracts.replace("npm run hardhat:build -- contracts/devtools/SampleEVMWriteCounter.sol contracts/tokens/SampleYNXTCompatibleERC20.sol", "test -s artifacts/old-fixture.json", 1)),
            change(contracts, contracts.replace("npm run contracts:selectors", "true # skipped actual selector generation", 1)),
            change(contracts, contracts.replace("git diff --exit-code -- artifacts", "git diff --exit-code -- artifacts || true", 1)),
            change(contracts, contracts.replace('test "$(git rev-parse HEAD)" = "$GITHUB_SHA"', "true # unbound contract source", 1)),
            change(darwin, darwin.replace("-timeout=90s ./cmd/ynx-consensus-package", "-timeout=90s -run '^TestMigrationPublicSummary' ./cmd/ynx-consensus-package", 1)),
            change(darwin, darwin.replace("        run: |\n", "        continue-on-error: true\n        run: |\n", 1)),
            raw.replace(native, native.replace(contracts, "", 1).replace(darwin, darwin + contracts, 1), 1),
            change(actual, ""), change(command, "# " + command), change(command, command + " || true"),
            change(actual, actual.replace("        run: |\n", "        if: false\n        run: |\n", 1)),
            change(actual, actual.replace("        run: |\n", "        continue-on-error: true\n        run: |\n", 1)),
            change(transaction, ""),
            change(transaction, transaction.replace("        run: |\n", "        if: false\n        run: |\n", 1)),
            change(transaction, transaction.replace("        run: |\n", "        continue-on-error: true\n        run: |\n", 1)),
            change(transaction, transaction.replace("transaction-batch-cabi-check.sh", "artifact-release-cabi-check.sh", 1)),
            change(transaction, transaction.replace("ynx-artifact-release-cabi/libynx_artifact_release.a", "other/libynx_artifact_release.a", 1)),
            raw.replace(native, native.replace(transaction, "", 1).replace(seal, seal + transaction, 1), 1),
            change(initial, ""),
            change(initial, initial.replace("        run: |\n", "        if: false\n        run: |\n", 1)),
            change(initial, initial.replace("        run: |\n", "        continue-on-error: true\n        run: |\n", 1)),
            change(initial, initial.replace("account-initial-cabi-check.sh", "transaction-batch-cabi-check.sh", 1)),
            change(initial, initial.replace("ynx-artifact-release-cabi/libynx_artifact_release.a", "other/libynx_artifact_release.a", 1)),
            raw.replace(native, native.replace(initial, "", 1).replace(seal, seal + initial, 1), 1),
            raw.replace(native, native.replace(actual, "", 1).replace(seal, seal + actual, 1), 1),
            change('test "$(go env GOHOSTARCH)" = arm64', 'test "$(go env GOHOSTARCH)" = amd64'),
            change('lipo "$RUNNER_TEMP/ynx-artifact-release-cabi/c-driver" -verify_arch arm64', "true # skipped caller architecture"),
            change('lipo "$RUNNER_TEMP/ynx-artifact-release-cabi/libynx_artifact_release.a" -verify_arch arm64',
                   'lipo -verify_arch arm64 "$RUNNER_TEMP/ynx-artifact-release-cabi/libynx_artifact_release.a"'),
            change(arm, arm.replace("if: runner.os == 'macOS'", "if: false", 1)),
            change(seal, seal.replace("        run: |\n", "        if: always()\n        run: |\n", 1)),
            change(seal, seal.replace("python3 -B - <<'PY'", "python3 -B - <<'PY' || true", 1)),
            change("if module.get('Version') != 'v1.6.5' or module.get('Replace'):", "if False:"),
            change("targets.append(('darwin-arm64', case / 'libynx_artifact_release.a', 'darwin', 'arm64', True))",
                   "targets.append(('darwin-arm64', case / 'darwin-arm64/libynx_artifact_release.a', 'darwin', 'arm64', True))"),
            change("actualCABIExecuted=executed", "actualCABIExecuted=True"),
            change("independentGoDualANDVerified=executed", "independentGoDualANDVerified=True"),
            change("actualTransactionCABIExecuted=executed", "actualTransactionCABIExecuted=True"),
            change("transactionIndependentGoDualANDVerified=executed", "transactionIndependentGoDualANDVerified=True"),
            change("transactionAccountAuthorized=False", "transactionAccountAuthorized=True"),
            change("actualInitialAccountCABIExecuted=executed", "actualInitialAccountCABIExecuted=True"),
            change("initialAccountIndependentGoDualANDVerified=executed", "initialAccountIndependentGoDualANDVerified=True"),
            change("initialAccountAuthorized=False", "initialAccountAuthorized=True"),
            change("publicEvidenceTarget=dict(os=native_os, arch=native_arch)", "publicEvidenceTarget=dict(os=target_os, arch=target_arch)"),
            change("minimumSystemVersion='13.0' if target_os == 'darwin' else None,", "minimumSystemVersion='15.0' if target_os == 'darwin' else None,"),
            change("ML-DSA-87+SHA3-512/AND/SLH-DSA-SHA2-256f+SHA-512", "ML-DSA-87/OR/SLH-DSA-SHA2-256f"),
            change("privateMaterialIncluded=False", "privateMaterialIncluded=True"),
            change("nativeRootAuthorized=False", "nativeRootAuthorized=True"),
            change("productInstalled=False", "productInstalled=True"),
            change(upload, upload.replace("if-no-files-found: error", "if-no-files-found: ignore", 1)),
            change(upload, upload.replace("            ${{ runner.temp }}/ynx-artifact-release-cabi/delivery/native-host/SOURCE.json\n",
                                          "            ${{ runner.temp }}/ynx-artifact-release-cabi\n", 1)),
            change(upload, upload.replace("          if-no-files-found:", "            ${{ runner.temp }}/ynx-artifact-release-cabi/input/SYNTHETIC-ONLY-a.der\n          if-no-files-found:", 1)),
            change(arm_upload, arm_upload.replace("/delivery/darwin-arm64/SOURCE.json", "/input/SYNTHETIC-ONLY-b.der", 1)),
            change(arm_upload, arm_upload.replace("        if: runner.os == 'macOS'\n", "", 1)),
            raw.replace(native, native.replace(upload, "", 1).replace(seal, upload + seal, 1), 1),
            raw.replace("      - 'scripts/fixtures/verify-artifact-release-cabi/**'\n", "", 1),
            change(control, ""), change(control_seal, ""), change(control_upload, ""),
            change(control, control.replace("        run: |\n", "        if: false\n        run: |\n", 1)),
            change("go test -p 1 -count=1 -timeout=90s ./internal/ynxbatch -run '^TestProjectControl'", "true # skipped CONTROL original lifecycle"),
            change('bash scripts/verify/project-control-cabi-check.sh "$RUNNER_TEMP/ynx-project-control-cabi"', "true # skipped actual CONTROL C caller"),
            change(control_seal, control_seal.replace("        run: |\n", "        if: always()\n        run: |\n", 1)),
            change(control_upload, control_upload.replace("if-no-files-found: error", "if-no-files-found: ignore", 1)),
            change(control_upload, control_upload.replace("/delivery/SOURCE.json", "/input/SYNTHETIC-ONLY-a.der", 1)),
            raw.replace(native, native.replace(control, "", 1).replace(control_upload, control_upload + control, 1), 1),
            raw.replace("      - 'scripts/fixtures/verify-project-control-cabi/**'\n", "", 1)]
        for index, changed in enumerate(mutations):
            self.assertNotEqual(changed, raw)
            with self.subTest(index=index), self.assertRaises(AssertionError):
                assert_native_cabi_workflow_contract(changed)

    def test_account_migration_native_supply_requires_exact_header_bridge_truth_and_fullsuite(self):
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        assert_native_cabi_workflow_contract(raw)
        _, steps = workflow_steps(raw, "artifact-release-cabi")

        def named(name):
            found = [step for step in steps if step.startswith("      - name: " + name + "\n")]
            self.assertEqual(len(found), 1)
            return found[0]

        core = named("Verify fixed Native key and output cleanup behavior")
        seal = named("Seal only native library public outputs and exact compile inputs")
        upload = named("Upload only public native host archive header and evidence")
        arm_upload = named("Upload only public Main arm64 archive header and executed target evidence")

        def change(step, before, after):
            self.assertIn(before, step)
            return raw.replace(step, step.replace(before, after, 1), 1)

        copy_line = "shutil.copyfile('cmd/ynx-artifact-release-cabi/account_migration.h', out / 'account_migration.h')"
        header_pin = "accountMigrationHeader=pin(out / 'account_migration.h'),"
        tests_line = "accountMigrationCoreTests=" + repr(list(ACCOUNT_MIGRATION_CORE_TESTS)) + ","
        mutations = [
            change(core, "          for name in migration:", "          migration = []\n          for name in migration:"),
            change(core, "account migration core did not execute and pass: ", "unqualified migration case: "),
            change(core, "YNX_ACCOUNT_MIGRATION_CORE_TESTS", "UNQUALIFIED_ACCOUNT_MIGRATION_CORE_TESTS"),
            change(core, "exportedBridgeGoVerified=True, externalCInterop=False, accountAuthorized=False",
                   "exportedBridgeGoVerified=False, externalCInterop=True, accountAuthorized=True"),
            change(core, "go test -json -p 1 ./internal/ynxbatch ./internal/ynxresourceconsent ./cmd/ynx-artifact-release-cabi -count=1",
                   "go test -json -p 1 ./internal/ynxbatch ./cmd/ynx-artifact-release-cabi -run '^TestAccountMigration' -count=1"),
            change(seal, copy_line, ""),
            change(seal, copy_line, copy_line + "\n              " + copy_line),
            change(seal, copy_line, copy_line.replace("out / 'account_migration.h'", "out / 'tx_batch.h'")),
            change(seal, "accountMigrationPossessionABI='YNXAccountMigrationPossessionSignV1'", "accountMigrationPossessionABI='YNXAccountInitialSignV1'"),
            change(seal, "accountMigrationPossessionABIVersion=1", "accountMigrationPossessionABIVersion=True"),
            change(seal, header_pin, "accountMigrationHeader=pin(out / 'account_initial.h'),"),
            change(seal, tests_line, "accountMigrationCoreTests=[],"),
            change(seal, "accountMigrationExportedBridgeGoVerified=True", "accountMigrationExportedBridgeGoVerified=False"),
            change(seal, "accountMigrationExportedBridgeGoVerified=True", "accountMigrationExportedBridgeGoVerified=1"),
            change(seal, "accountMigrationExternalCInterop=False", "accountMigrationExternalCInterop=True"),
            change(seal, "accountMigrationAccountAuthorized=False", "accountMigrationAccountAuthorized=True"),
        ]
        for required in (
            "accountMigrationPossessionABI='YNXAccountMigrationPossessionSignV1', accountMigrationPossessionABIVersion=1,",
            header_pin, tests_line,
            "accountMigrationExportedBridgeGoVerified=True, accountMigrationExternalCInterop=False,",
            "accountMigrationAccountAuthorized=False,",
        ):
            mutations.append(change(seal, required, ""))
        for name in ACCOUNT_MIGRATION_CORE_TESTS:
            mutations.append(change(core, "'" + name + "'", "'UnrelatedNativeTest'"))
            mutations.append(change(seal, "'" + name + "'", "'UnrelatedNativeTest'"))
        for step, target in ((upload, "native-host"), (arm_upload, "darwin-arm64")):
            leaf = "            ${{ runner.temp }}/ynx-artifact-release-cabi/delivery/" + target + "/account_migration.h\n"
            mutations.append(change(step, leaf, ""))
            mutations.append(change(step, leaf, leaf.replace("/account_migration.h", "/account_initial.h")))
            mutations.append(change(step, leaf, leaf.replace("/account_migration.h", "/*")))
        for index, changed in enumerate(mutations):
            self.assertNotEqual(changed, raw)
            with self.subTest(account_migration=index), self.assertRaises(AssertionError):
                assert_native_cabi_workflow_contract(changed)

    def test_current_migration_native_supply_requires_exact_header_bridge_truth_and_fullsuite(self):
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        assert_native_cabi_workflow_contract(raw)
        _, steps = workflow_steps(raw, "artifact-release-cabi")

        def named(name):
            found = [step for step in steps if step.startswith("      - name: " + name + "\n")]
            self.assertEqual(len(found), 1)
            return found[0]

        core = named("Verify fixed Native key and output cleanup behavior")
        seal = named("Seal only native library public outputs and exact compile inputs")
        upload = named("Upload only public native host archive header and evidence")
        arm_upload = named("Upload only public Main arm64 archive header and executed target evidence")

        def change(step, before, after):
            self.assertIn(before, step)
            return raw.replace(step, step.replace(before, after, 1), 1)

        copy_line = "shutil.copyfile('cmd/ynx-artifact-release-cabi/account_migration_authorization.h', out / 'account_migration_authorization.h')"
        header_pin = "accountMigrationAuthorizationHeader=pin(out / 'account_migration_authorization.h'),"
        tests_line = "accountMigrationAuthorizationCoreTests=" + repr(list(CURRENT_MIGRATION_AUTHORIZATION_CORE_TESTS)) + ","
        mutations = [
            change(core, "          for name in current_migration:", "          current_migration = []\n          for name in current_migration:"),
            change(core, "current migration authorization core did not execute and pass: ", "unqualified migration case: "),
            change(core, "YNX_CURRENT_MIGRATION_AUTHORIZATION_CORE_TESTS", "UNQUALIFIED_CURRENT_MIGRATION_AUTHORIZATION_CORE_TESTS"),
            change(core, "exportedBridgeGoVerified=True, externalCInterop=False, accountAuthorized=False",
                   "exportedBridgeGoVerified=False, externalCInterop=True, accountAuthorized=True"),
            change(core, "go test -json -p 1 ./internal/ynxbatch ./internal/ynxresourceconsent ./cmd/ynx-artifact-release-cabi -count=1",
                   "go test -json -p 1 ./internal/ynxbatch ./cmd/ynx-artifact-release-cabi -run '^TestCurrentMigration' -count=1"),
            change(seal, copy_line, ""),
            change(seal, copy_line, copy_line + "\n              " + copy_line),
            change(seal, copy_line, copy_line.replace("out / 'account_migration_authorization.h'", "out / 'tx_batch.h'")),
            change(seal, "accountMigrationAuthorizationABI='YNXAccountMigrationAuthorizationSignV1'", "accountMigrationAuthorizationABI='YNXAccountInitialSignV1'"),
            change(seal, "accountMigrationAuthorizationABIVersion=1", "accountMigrationAuthorizationABIVersion=True"),
            change(seal, header_pin, "accountMigrationAuthorizationHeader=pin(out / 'account_initial.h'),"),
            change(seal, tests_line, "accountMigrationAuthorizationCoreTests=[],"),
            change(seal, "accountMigrationAuthorizationExportedBridgeGoVerified=True", "accountMigrationAuthorizationExportedBridgeGoVerified=False"),
            change(seal, "accountMigrationAuthorizationExportedBridgeGoVerified=True", "accountMigrationAuthorizationExportedBridgeGoVerified=1"),
            change(seal, "accountMigrationAuthorizationExternalCInterop=False", "accountMigrationAuthorizationExternalCInterop=True"),
            change(seal, "accountMigrationAuthorizationAccountAuthorized=False", "accountMigrationAuthorizationAccountAuthorized=True"),
        ]
        for required in (
            "accountMigrationAuthorizationABI='YNXAccountMigrationAuthorizationSignV1', accountMigrationAuthorizationABIVersion=1,",
            header_pin, tests_line,
            "accountMigrationAuthorizationExportedBridgeGoVerified=True, accountMigrationAuthorizationExternalCInterop=False,",
            "accountMigrationAuthorizationAccountAuthorized=False,",
        ):
            mutations.append(change(seal, required, ""))
        for name in CURRENT_MIGRATION_AUTHORIZATION_CORE_TESTS:
            mutations.append(change(core, "'" + name + "'", "'UnrelatedNativeTest'"))
            mutations.append(change(seal, "'" + name + "'", "'UnrelatedNativeTest'"))
        for step, target in ((upload, "native-host"), (arm_upload, "darwin-arm64")):
            leaf = "            ${{ runner.temp }}/ynx-artifact-release-cabi/delivery/" + target + "/account_migration_authorization.h\n"
            mutations.append(change(step, leaf, ""))
            mutations.append(change(step, leaf, leaf.replace("/account_migration_authorization.h", "/account_initial.h")))
            mutations.append(change(step, leaf, leaf.replace("/account_migration_authorization.h", "/*")))
        for index, changed in enumerate(mutations):
            self.assertNotEqual(changed, raw)
            with self.subTest(account_migration=index), self.assertRaises(AssertionError):
                assert_native_cabi_workflow_contract(changed)

    def test_pending_original_query_native_supply_requires_exact_header_bridge_truth_and_fullsuite(self):
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        assert_native_cabi_workflow_contract(raw)
        _, steps = workflow_steps(raw, "artifact-release-cabi")

        def named(name):
            found = [step for step in steps if step.startswith("      - name: " + name + "\n")]
            self.assertEqual(len(found), 1)
            return found[0]

        core = named("Verify fixed Native key and output cleanup behavior")
        seal = named("Seal only native library public outputs and exact compile inputs")
        upload = named("Upload only public native host archive header and evidence")
        arm_upload = named("Upload only public Main arm64 archive header and executed target evidence")

        def change(step, before, after):
            self.assertIn(before, step)
            return raw.replace(step, step.replace(before, after, 1), 1)

        copy_line = "shutil.copyfile('cmd/ynx-artifact-release-cabi/product_pair_pending_original_query.h', out / 'product_pair_pending_original_query.h')"
        header_pin = "pendingOriginalQueryHeader=pin(out / 'product_pair_pending_original_query.h'),"
        tests_line = "pendingOriginalQueryCoreTests=" + repr(list(PENDING_QUERY_CORE_TESTS)) + ","
        mutations = [
            change(core, "          for name in pending_query:", "          pending_query = []\n          for name in pending_query:"),
            change(core, "pending original query core did not execute and pass: ", "unqualified migration case: "),
            change(core, "YNX_PENDING_ORIGINAL_QUERY_CORE_TESTS", "UNQUALIFIED_PENDING_ORIGINAL_QUERY_CORE_TESTS"),
            change(core, "exportedBridgeGoVerified=True, externalCInterop=False, accountAuthorized=False",
                   "exportedBridgeGoVerified=False, externalCInterop=True, accountAuthorized=True"),
            change(core, "go test -json -p 1 ./internal/ynxbatch ./internal/ynxresourceconsent ./cmd/ynx-artifact-release-cabi -count=1",
                   "go test -json -p 1 ./internal/ynxbatch ./cmd/ynx-artifact-release-cabi -run '^TestPendingOriginalQuery' -count=1"),
            change(seal, copy_line, ""),
            change(seal, copy_line, copy_line + "\n              " + copy_line),
            change(seal, copy_line, copy_line.replace("out / 'product_pair_pending_original_query.h'", "out / 'tx_batch.h'")),
            change(seal, "pendingOriginalQueryABI='YNXProductPairPendingOriginalQuerySignV1'", "pendingOriginalQueryABI='YNXAccountInitialSignV1'"),
            change(seal, "pendingOriginalQueryABIVersion=1", "pendingOriginalQueryABIVersion=True"),
            change(seal, header_pin, "pendingOriginalQueryHeader=pin(out / 'account_initial.h'),"),
            change(seal, tests_line, "pendingOriginalQueryCoreTests=[],"),
            change(seal, "pendingOriginalQueryExportedBridgeGoVerified=True", "pendingOriginalQueryExportedBridgeGoVerified=False"),
            change(seal, "pendingOriginalQueryExportedBridgeGoVerified=True", "pendingOriginalQueryExportedBridgeGoVerified=1"),
            change(seal, "pendingOriginalQueryExternalCInterop=executed", "pendingOriginalQueryExternalCInterop=True"),
            change(seal, "pendingOriginalQueryAccountAuthorized=False", "pendingOriginalQueryAccountAuthorized=True"),
            change(seal, "pendingOriginalQuerySourceQualified=False", "pendingOriginalQuerySourceQualified=True"),
            change(seal, "pendingOriginalQuerySessionAuthorized=False", "pendingOriginalQuerySessionAuthorized=True"),
            change(seal, "pendingOriginalQueryMethod='POST'", "pendingOriginalQueryMethod='GET'"),
            change(seal, "pendingOriginalQueryPurpose='product-device-pending-original-query-v1'", "pendingOriginalQueryPurpose='product-session-device-v4'"),
        ]
        for required in (
            "pendingOriginalQueryABI='YNXProductPairPendingOriginalQuerySignV1', pendingOriginalQueryABIVersion=1,",
            header_pin, tests_line,
            "pendingOriginalQueryExportedBridgeGoVerified=True, pendingOriginalQueryExternalCInterop=executed,",
            "pendingOriginalQueryAccountAuthorized=False, pendingOriginalQuerySourceQualified=False, pendingOriginalQuerySessionAuthorized=False,",
            "pendingOriginalQueryPurpose='product-device-pending-original-query-v1',",
            "pendingOriginalQueryMethod='POST', pendingOriginalQueryPath='/v4/product-pairs/original-query',",
        ):
            mutations.append(change(seal, required, ""))
        for name in PENDING_QUERY_CORE_TESTS:
            mutations.append(change(core, "'" + name + "'", "'UnrelatedNativeTest'"))
            mutations.append(change(seal, "'" + name + "'", "'UnrelatedNativeTest'"))
        for step, target in ((upload, "native-host"), (arm_upload, "darwin-arm64")):
            leaf = "            ${{ runner.temp }}/ynx-artifact-release-cabi/delivery/" + target + "/product_pair_pending_original_query.h\n"
            mutations.append(change(step, leaf, ""))
            mutations.append(change(step, leaf, leaf.replace("/product_pair_pending_original_query.h", "/account_initial.h")))
            mutations.append(change(step, leaf, leaf.replace("/product_pair_pending_original_query.h", "/*")))
        for index, changed in enumerate(mutations):
            self.assertNotEqual(changed, raw)
            with self.subTest(account_migration=index), self.assertRaises(AssertionError):
                assert_native_cabi_workflow_contract(changed)


    def test_resource_consent_native_supply_keeps_fixed_no_grant_header_and_source(self):
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        assert_native_cabi_workflow_contract(raw)
        _, steps = workflow_steps(raw, "artifact-release-cabi")
        seal = next(x for x in steps if x.startswith("      - name: Seal only native library public outputs and exact compile inputs\n"))
        selected = [line for line in seal.splitlines() if 'networkResourceConsent' in line or 'network_resource_consent.h' in line or 'network-resource-consent-cabi-check.sh' in line]
        self.assertGreaterEqual(len(selected), 12)
        mutations=[]
        for line in selected:
            mutations.append(raw.replace(line+'\n','',1))
            if '=True' in line: mutations.append(raw.replace(line,line.replace('=True','=1'),1))
            if '=False' in line: mutations.append(raw.replace(line,line.replace('=False','=True'),1))
        for target in ('native-host','darwin-arm64'):
            leaf='            ${{ runner.temp }}/ynx-artifact-release-cabi/delivery/'+target+'/network_resource_consent.h\n'
            self.assertEqual(raw.count(leaf),1)
            mutations += [raw.replace(leaf,'',1),raw.replace(leaf,leaf+leaf,1),raw.replace(leaf,leaf.replace('network_resource_consent.h','*'),1),raw.replace(leaf,leaf.replace('network_resource_consent.h','private.der'),1)]
        for changed in mutations:
            with self.subTest(change=mutations.index(changed)), self.assertRaises(AssertionError): assert_native_cabi_workflow_contract(changed)

    def test_actual_native_and_legacy_collectors_reject_missing_duplicate_wrong_package_and_failure(self):
        import ast, builtins, types
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        assert_native_cabi_workflow_contract(raw)
        assert_legacy_snapshot_stream_contract(raw)
        names = ('Verify fixed Native key and output cleanup behavior', 'Verify native ledger and HTTP PQ integration')
        for name in names:
            step = raw.split('      - name: '+name+'\n',1)[1].split('      - name:',1)[0]
            body = step.split("<<'PY'\n",1)[1].split('          PY',1)[0]
            body='\n'.join(line[10:] for line in body.splitlines())+'\n'
            lists={node.targets[0].id:ast.literal_eval(node.value) for node in ast.parse(body).body if isinstance(node,ast.Assign) and len(node.targets)==1 and isinstance(node.targets[0],ast.Name) and isinstance(node.value,ast.List)}
            rows=[]
            for label, tests in lists.items():
                for index,test in enumerate(tests):
                    pkg='cmd/ynx-artifact-release-cabi'
                    if label in ('pending_query','source_v2','product_approval_v4') and index<2: pkg='internal/ynxbatch'
                    if label=='resource_consent' and index==0: pkg='internal/ynxresourceconsent'
                    if label in ('legacy_snapshot','history_policy_scope_required'):pkg='internal/chain'
                    if label=='ethers_required':
                        pkg='internal/api'
                    if label in ('ethers_required','wallet_alias','product_approval_v4','history_policy_scope_required'):
                        rows.append(dict(Package='github.com/JiahaoAlbus/YNX-Chain/'+pkg,Test=test,Action='run'))
                    rows.append(dict(Package='github.com/JiahaoAlbus/YNX-Chain/'+pkg,Test=test,Action='pass'))
            if 'legacy_snapshot' not in lists:
                rows.append(dict(Package='github.com/JiahaoAlbus/YNX-Chain/cmd/ynx-artifact-release-cabi',Test='TestAuthSourceStatementV2SDKSoleGoldenActualCAND',Action='pass'))
            packages={'github.com/JiahaoAlbus/YNX-Chain/'+x for x in (('internal/chain','internal/api') if 'legacy_snapshot' in lists else ('internal/ynxbatch','internal/ynxresourceconsent','cmd/ynx-artifact-release-cabi'))}
            rows += [dict(Package=p,Action='pass') for p in sorted(packages)]
            def run(data):
                class PublicPath:
                    def __init__(self,*args):pass
                    def __truediv__(self,other):return self
                    def read_text(self):return '\n'.join(json.dumps(row) for row in data)
                def control_import(module,*args,**kwargs):
                    if module=='os':return types.SimpleNamespace(environ={'RUNNER_TEMP':'PUBLIC-ONLY','GITHUB_SHA':'a'*40,'YNX_NATIVE_MATRIX_RUNNER':'macos-15'})
                    if module=='pathlib':return types.SimpleNamespace(Path=PublicPath)
                    return builtins.__import__(module,*args,**kwargs)
                with contextlib.redirect_stdout(io.StringIO()):
                    exec(compile(body,'actual-workflow-collector','exec'),{'__builtins__':dict(vars(builtins),__import__=control_import)})
            run(rows)
            selected={test for label in ('resource_consent','source_v2_capacity','legacy_snapshot','ethers_required','wallet_alias','product_approval_v4','history_policy_scope_required') for test in lists.get(label,[])}
            for index,row in enumerate(rows):
                if row.get('Test') not in selected and 'Test' in row:continue
                for action in ('missing','fail','skip','duplicate','foreign-package','foreign-duplicate'):
                    bad=copy.deepcopy(rows)
                    if action=='missing':bad.pop(index)
                    elif action=='duplicate':bad.append(copy.deepcopy(bad[index]))
                    elif action=='foreign-duplicate':bad.append(dict(bad[index],Package='foreign'))
                    elif action=='foreign-package':bad[index]['Package']='foreign'
                    else:bad[index]['Action']=action
                    # Foreign duplicate of an unrelated package terminal is not
                    # evidence for a required test and is deliberately ignored.
                    if 'Test' not in row and action=='foreign-duplicate':continue
                    with self.subTest(collector=name,test=row.get('Test'),action=action),self.assertRaises(RuntimeError):run(bad)
            for action in ('fail','build-fail'):
                with self.subTest(globalFailure=action),self.assertRaises(RuntimeError):run(rows+[dict(Package='foreign',Action=action)])

    def test_legacy_snapshot_full_original_stream_command_and_unique_qualification(self):
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        assert_legacy_snapshot_stream_contract(raw)
        head='      - name: Verify native ledger and HTTP PQ integration\n'
        step=head+raw.split(head,1)[1].split('      - name:',1)[0]
        for before,after in [('go test -json -p 1 -count=1 -timeout=180s ./internal/chain ./internal/api','go test -run Snapshot ./internal/chain'),('timeout=180s','timeout=360s'),("terminal != [('github.com/JiahaoAlbus/YNX-Chain/internal/chain', 'pass')]",'False'),("('fail', 'skip', 'build-fail')","('fail',)"),('rootAuthorized=False','rootAuthorized=True')]:
            self.assertIn(before,step)
            with self.subTest(before=before),self.assertRaises(AssertionError):assert_legacy_snapshot_stream_contract(raw.replace(step,step.replace(before,after,1),1))
        for before, after in (
            ('          YNX_ETHERS_MODULE: ${{ github.workspace }}/node_modules/ethers\n', ''),
            ('${{ github.workspace }}/node_modules/ethers', '${{ github.workspace }}/node_modules/unqualified-client'),
            ('assert.equal(require(modulePath).version, locked.version);', 'void 0;'),
            ("if runs != [('github.com/JiahaoAlbus/YNX-Chain/internal/api', 'run')] or ethers != [('github.com/JiahaoAlbus/YNX-Chain/internal/api', 'pass')]:", 'if False:'),
            ('TestEthereumIndependentEthersLifecycle', 'WrongEthersCase'),
            ('TestEthereumIndependentEthersDurabilityWait', 'WrongWaitCase'),
            ('TestEthereumIndependentEthersDurabilityRefusals', 'WrongRefusalCase'),
            ("row['Action'] == 'run'", "row['Action'] == 'output'"),
        ):
            self.assertIn(before, step)
            with self.subTest(ethersContract=before), self.assertRaises(AssertionError):
                assert_legacy_snapshot_stream_contract(raw.replace(step, step.replace(before, after, 1), 1))
        for test in ['TestLegacySnapshotMemoryCanonicalBatchAndBlock', 'TestLegacySnapshotMemoryDenseBlockBoundedWrites', 'TestLegacySnapshotMemoryFullHistoryColdAndReplication', 'TestLegacySnapshotMemoryLateFailureAndUnknown', 'TestLegacySnapshotMemorySameInputAllocation', 'TestLegacySnapshotMemoryValidHistoryAllocation']:
            with self.subTest(name=test),self.assertRaises(AssertionError):assert_legacy_snapshot_stream_contract(raw.replace(step,step.replace(test,'WrongTest',1),1))

    def test_ethers_lifecycle_and_durability_inputs_trigger_original_full_stream(self):
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        assert_legacy_snapshot_stream_contract(raw)
        for label, prefix, suffix, target in (
            ('push-fixture', '  push:\n', '  pull_request:\n', "      - 'testdata/ethereum-native/**'\n"),
            ('pull-request-fixture', '  pull_request:\n', '  workflow_dispatch:\n', "      - 'testdata/ethereum-native/**'\n"),
            ('pull-request-test', '  pull_request:\n', '  workflow_dispatch:\n', "      - 'internal/api/ethereum_ethers_test.go'\n"),
        ):
            head, rest = raw.split(prefix, 1)
            event, tail = rest.split(suffix, 1)
            self.assertEqual(event.count(target), 1)
            for replacement in ('', target + target, target.replace('ethereum', 'unqualified')):
                with self.subTest(trigger=label, replacement=replacement), self.assertRaises(AssertionError):
                    assert_legacy_snapshot_stream_contract(head + prefix + event.replace(target, replacement, 1) + suffix + tail)

    def test_source_v2_native_supply_closed_headers_metadata_and_uploads(self):
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        assert_native_cabi_workflow_contract(raw)
        _, steps = workflow_steps(raw, "artifact-release-cabi")
        seal = next(x for x in steps if x.startswith("      - name: Seal only native library public outputs and exact compile inputs\n"))
        selected = [line for line in seal.splitlines() if 'authSourceStatementV2' in line or 'native_public_catalog' in line or "out / 'registered_n1_verify.h'" in line or "out / 'auth_source_statement_v2.h'" in line]
        self.assertGreaterEqual(len(selected),14)
        mutations=[]
        for line in selected:
            mutations.append(raw.replace(line+'\n','',1))
            if '=True' in line: mutations.append(raw.replace(line,line.replace('=True','=1'),1))
            if '=False' in line: mutations.append(raw.replace(line,line.replace('=False','=True'),1))
        for target in ('native-host','darwin-arm64'):
            for name in ('auth_source_statement_v2.h','registered_n1_verify.h','PUBLIC-RECEIPT.json','PUBLIC-INTEROP.json'):
                leaf='            ${{ runner.temp }}/ynx-artifact-release-cabi/delivery/'+target+'/'+name+'\n'
                self.assertEqual(raw.count(leaf),1)
                mutations.extend((raw.replace(leaf,'',1),raw.replace(leaf,leaf+leaf,1),raw.replace(leaf,leaf.replace(name,'*'),1)))
        for changed in mutations:
            with self.subTest(change=mutations.index(changed)), self.assertRaises(AssertionError): assert_native_cabi_workflow_contract(changed)

    def test_product_device_native_cabi_cannot_skip_signing_or_export_private_inputs(self):
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        assert_native_cabi_workflow_contract(raw)
        _, steps = workflow_steps(raw, "artifact-release-cabi")

        def named(name):
            found = [step for step in steps if step.startswith("      - name: " + name + "\n")]
            self.assertEqual(len(found), 1)
            return found[0]

        core = named("Verify fixed Native key and output cleanup behavior")
        seal = named("Seal only native library public outputs and exact compile inputs")
        execute = named("Execute both fixed product device C ABIs from the same sealed native archive")
        upload = named("Upload only public fixed product device headers archive and executed evidence")

        def change(step, before, after):
            self.assertIn(before, step)
            return raw.replace(step, step.replace(before, after, 1), 1)

        mutations = [
            raw.replace(execute, "", 1), raw.replace(upload, "", 1),
            raw.replace(execute, execute + execute, 1),
            change(execute, "        run: |", "        if: false\n        run: |"),
            change(execute, "        run: |", "        continue-on-error: true\n        run: |"),
            change(execute, "bash scripts/verify/product-device-v4-cabi-check.sh", "true # skipped real typed signing"),
            change(execute, "ynx-artifact-release-cabi/delivery/native-host", "unrelated-archive/delivery/native-host"),
            change(execute, '"$RUNNER_TEMP/ynx-product-device-v4-cabi"', '"$RUNNER_TEMP/ynx-product-device-v4-cabi" || true'),
            raw.replace(execute, "", 1).replace(seal, execute + seal, 1),
            raw.replace(upload, "", 1).replace(execute, upload + execute, 1),
            change(upload, "delivery/*", "input/*"),
            change(upload, "delivery/*", "**"),
            change(upload, "if-no-files-found: error", "if-no-files-found: ignore"),
            change(upload, "-${{ github.sha }}", "-unbound-source"),
            change(core, "          for name in device:", "          device = []\n          for name in device:"),
            change(core, "fixed product device core did not execute and pass: ", "unqualified device case: "),
        ]
        for name in PRODUCT_DEVICE_CORE_TESTS:
            mutations.append(change(core, "'" + name + "'", "'UnrelatedNativeTest'"))
        for leaf in ("scripts/fixtures/verify-product-device-v4-cabi/**", "scripts/verify/product-device-v4-cabi-check.sh"):
            mutations.append(raw.replace("      - '" + leaf + "'\n", "", 1))
        for index, changed in enumerate(mutations):
            self.assertNotEqual(changed, raw)
            with self.subTest(product_device=index), self.assertRaises(AssertionError):
                assert_native_cabi_workflow_contract(changed)

    def test_product_device_codec_requires_every_case_from_the_original_full_suite(self):
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        assert_product_device_codec_workflow_contract(raw)
        _, steps = workflow_steps(raw)
        pure = next(step for step in steps if step.startswith(
            "      - name: Verify pure dual-PQ protocol and account authorization\n"))

        def change(before, after):
            self.assertIn(before, pure)
            return raw.replace(pure, pure.replace(before, after, 1), 1)

        mutations = [
            change("go test -json -p 1 -count=1 -timeout=180s ./internal/ynxbatch", "go test -json -p 1 -count=1 -timeout=180s ./internal/ynxbatch -run '^TestProductSessionDevice'"),
            change("if terminal != ['pass']:", "if not terminal:"),
            change("fixed product device codec did not execute and pass: ", "unqualified codec case: "),
        ]
        for name in PRODUCT_DEVICE_CODEC_TESTS:
            mutations.append(change("'" + name + "'", "'UnrelatedCodecTest'"))
        for index, changed in enumerate(mutations):
            self.assertNotEqual(changed, raw)
            with self.subTest(product_device_codec=index), self.assertRaises(AssertionError):
                assert_product_device_codec_workflow_contract(changed)

    def test_registered_n1_native_cabi_requires_executed_core_and_same_sealed_archive(self):
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        assert_native_cabi_workflow_contract(raw)
        _, steps = workflow_steps(raw, "artifact-release-cabi")

        def named(name):
            found = [step for step in steps if step.startswith("      - name: " + name + "\n")]
            self.assertEqual(len(found), 1)
            return found[0]

        core = named("Verify fixed Native key and output cleanup behavior")
        seal = named("Seal only native library public outputs and exact compile inputs")
        controls = named("Verify registered N1 public supply controls")
        execute = named("Execute registered N1 verifier from the same sealed native archive")
        upload = named("Upload only public registered N1 verifier and actual native evidence")

        def change(step, before, after):
            self.assertIn(before, step)
            self.assertEqual(raw.count(step), 1)
            return raw.replace(step, step.replace(before, after, 1), 1)

        mutations = []
        for step in (controls, execute, upload):
            mutations.extend([
                raw.replace(step, "", 1), raw.replace(step, step + step, 1),
                change(step, "      - name:", "      - if: false\n        name:"),
                change(step, "      - name:", "      - continue-on-error: true\n        name:"),
            ])
        mutations.extend([
            change(controls, "run: python3 -B", "run: true # python3 -B"),
            change(controls, "test_registered_n1_verify_cabi_supply.py", "test_old_native_supply.py"),
            change(controls, "test_registered_n1_verify_cabi_supply.py", "test_registered_n1_verify_cabi_supply.py || true"),
            change(execute, "bash scripts/verify/registered-n1-verify-cabi-check.sh", "true # skipped registered N1 C ABI"),
            change(execute, "ynx-artifact-release-cabi/delivery/native-host", "old-archive/delivery/native-host"),
            change(execute, '"$RUNNER_TEMP/ynx-registered-n1-verify-cabi"', '"$RUNNER_TEMP/ynx-registered-n1-verify-cabi" || true'),
            raw.replace(execute, "", 1).replace(seal, execute + seal, 1),
            raw.replace(execute, "", 1).replace(controls, execute + controls, 1),
            raw.replace(upload, "", 1).replace(execute, upload + execute, 1),
            change(upload, "delivery/*", "**"),
            change(upload, "delivery/*", "input/*"),
            change(upload, "if-no-files-found: error", "if-no-files-found: ignore"),
            change(upload, "-${{ github.sha }}", "-unbound-source"),
            change(core, "go test -json -p 1", "go test -p 1"),
            change(core, "go test -json -p 1", "go test -json -p 1 -run '^TestRegisteredN1Verify'"),
            change(core, "            exit 1", "            true # swallowed native suite failure"),
            change(core, "          for name in required:", "          required = []\n          for name in required:"),
            change(core, "row['Action'] in ('pass', 'fail', 'skip')", "row['Action'] in ('pass',)"),
            change(core, "if terminal != ['pass']:", "if not terminal:"),
            change(core, "                  raise RuntimeError('registered N1 core did not execute and pass: ' + name)", "                  pass"),
            change(core, "sourceCommit=os.environ['GITHUB_SHA']", "sourceCommit='old-source'"),
            change(core, "matrixRunner=os.environ['YNX_NATIVE_MATRIX_RUNNER']", "matrixRunner='unobserved'"),
            change(core, "accountAuthorized=False", "accountAuthorized=True"),
        ])
        for name in ("TestRegisteredN1VerifyActualANDAndExpectedBinding", "TestRegisteredN1VerifyN1AndStrictWire",
                     "TestRegisteredN1VerifyCurrentPolicyAndBounds", "TestRegisteredN1VerifyEmptyMessageAndNullBridge"):
            mutations.append(change(core, "'" + name + "'", "'UnrelatedNativeTest'"))
        for leaf in ("scripts/fixtures/verify-registered-n1-cabi/**",
                     "scripts/verify/registered-n1-verify-cabi-check.sh",
                     "scripts/ops/test_registered_n1_verify_cabi_supply.py"):
            mutations.append(raw.replace("      - '" + leaf + "'\n", "", 1))
        for index, changed in enumerate(mutations):
            self.assertNotEqual(changed, raw)
            with self.subTest(registered_n1=index), self.assertRaises(AssertionError):
                assert_native_cabi_workflow_contract(changed)

    def test_device_http_native_cabi_requires_same_executed_archive_and_public_data_only(self):
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        assert_native_cabi_workflow_contract(raw)
        _, steps = workflow_steps(raw, "artifact-release-cabi")

        def named(name):
            found = [step for step in steps if step.startswith("      - name: " + name + "\n")]
            self.assertEqual(len(found), 1)
            return found[0]

        actual = named("Execute actual C ABI and independently verify both signatures")
        execute = named("Execute fixed device HTTP proof ABI from the same native archive")
        arm = named("Verify the executed original Main arm64 target")
        seal = named("Seal only native library public outputs and exact compile inputs")
        upload = named("Upload only public native host archive header and evidence")
        arm_upload = named("Upload only public Main arm64 archive header and executed target evidence")

        def change(step, before, after):
            self.assertIn(before, step)
            self.assertEqual(raw.count(step), 1)
            return raw.replace(step, step.replace(before, after, 1), 1)

        command = "bash scripts/verify/product-session-http-cabi-check.sh"
        mutations = [
            raw.replace(execute, "", 1), raw.replace(execute, execute + execute, 1),
            change(execute, command, "true # " + command),
            change(execute, "        run: |\n", "        if: false\n        run: |\n"),
            change(execute, "        run: |\n", "        continue-on-error: true\n        run: |\n"),
            change(execute, '"$RUNNER_TEMP/ynx-product-session-http-cabi"',
                   '"$RUNNER_TEMP/ynx-product-session-http-cabi" || true'),
            change(execute, '"$RUNNER_TEMP/ynx-artifact-release-cabi/libynx_artifact_release.a"',
                   '"$RUNNER_TEMP/old/libynx_artifact_release.a"'),
            raw.replace(execute, "", 1).replace(actual, execute + actual, 1),
            raw.replace(execute, "", 1).replace(seal, seal + execute, 1),
            change(arm, '          lipo "$RUNNER_TEMP/ynx-product-session-http-cabi/device-http-c-driver" -verify_arch arm64\n', ""),
            raw.replace("      - 'scripts/fixtures/verify-product-session-http-cabi/**'\n", "", 1),
            raw.replace("      - 'scripts/verify/product-session-http-cabi-check.sh'\n", "", 1),
            change(seal, "deviceHTTPABIVersion=4", "deviceHTTPABIVersion=1"),
            change(seal, "actualDeviceHTTPCABIExecuted=executed", "actualDeviceHTTPCABIExecuted=True"),
            change(seal, "deviceHTTPIndependentGoDualANDVerified=executed", "deviceHTTPIndependentGoDualANDVerified=True"),
            change(seal, "deviceHTTPSourceQualified=False", "deviceHTTPSourceQualified=True"),
            change(seal, "deviceHTTPSessionAuthorized=False", "deviceHTTPSessionAuthorized=True"),
            change(seal, "device_http_case / 'input' / name", "device_http_case / 'input' / 'SYNTHETIC-ONLY-a.der'"),
            change(upload, "/native-host/product_session_http.h", "/native-host/tx_batch.h"),
            change(upload, "/native-host/DEVICE-HTTP-PUBLIC-RECEIPT.json", "/input/SYNTHETIC-ONLY-a.der"),
            change(arm_upload, "/darwin-arm64/DEVICE-HTTP-PUBLIC-INTEROP.json", "/input/SYNTHETIC-ONLY-b.der"),
        ]
        for index, changed in enumerate(mutations):
            self.assertNotEqual(changed, raw)
            with self.subTest(index=index), self.assertRaises(AssertionError):
                assert_native_cabi_workflow_contract(changed)

    def test_pending_query_external_cabi_requires_same_executed_archive_and_public_data_only(self):
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        assert_native_cabi_workflow_contract(raw)
        _, steps = workflow_steps(raw, "artifact-release-cabi")

        def named(name):
            found = [step for step in steps if step.startswith("      - name: " + name + "\n")]
            self.assertEqual(len(found), 1)
            return found[0]

        actual = named("Execute actual C ABI and independently verify both signatures")
        execute = named("Execute pending original query ABI from the same native archive")
        arm = named("Verify the executed original Main arm64 target")
        seal = named("Seal only native library public outputs and exact compile inputs")
        upload = named("Upload only public native host archive header and evidence")
        arm_upload = named("Upload only public Main arm64 archive header and executed target evidence")

        def change(step, before, after):
            self.assertIn(before, step)
            self.assertEqual(raw.count(step), 1)
            return raw.replace(step, step.replace(before, after, 1), 1)

        command = "bash scripts/verify/pending-original-query-cabi-check.sh"
        mutations = [
            raw.replace(execute, "", 1), raw.replace(execute, execute + execute, 1),
            change(execute, command, "true # " + command),
            change(execute, "        run: |\n", "        if: false\n        run: |\n"),
            change(execute, "        run: |\n", "        continue-on-error: true\n        run: |\n"),
            change(execute, '"$RUNNER_TEMP/ynx-pending-original-query-cabi"',
                   '"$RUNNER_TEMP/ynx-pending-original-query-cabi" || true'),
            change(execute, '"$RUNNER_TEMP/ynx-artifact-release-cabi/libynx_artifact_release.a"',
                   '"$RUNNER_TEMP/old/libynx_artifact_release.a"'),
            raw.replace(execute, "", 1).replace(actual, execute + actual, 1),
            raw.replace(execute, "", 1).replace(seal, seal + execute, 1),
            change(arm, '          lipo "$RUNNER_TEMP/ynx-pending-original-query-cabi/pending-query-c-driver" -verify_arch arm64\n', ""),
            raw.replace("      - 'scripts/fixtures/verify-pending-original-query-cabi/**'\n", "", 1),
            raw.replace("      - 'scripts/verify/pending-original-query-cabi-check.sh'\n", "", 1),
            change(seal, "pendingOriginalQueryABIVersion=1", "pendingOriginalQueryABIVersion=2"),
            change(seal, "actualPendingOriginalQueryCABIExecuted=executed", "actualPendingOriginalQueryCABIExecuted=True"),
            change(seal, "pendingOriginalQueryIndependentGoANDVerified=executed", "pendingOriginalQueryIndependentGoANDVerified=True"),
            change(seal, "pendingOriginalQuerySourceQualified=False", "pendingOriginalQuerySourceQualified=True"),
            change(seal, "pendingOriginalQuerySessionAuthorized=False", "pendingOriginalQuerySessionAuthorized=True"),
            change(seal, "pending_query_case / 'input' / name", "pending_query_case / 'input' / 'SYNTHETIC-ONLY-a.der'"),
            change(upload, "/native-host/product_pair_pending_original_query.h", "/native-host/tx_batch.h"),
            change(upload, "/native-host/PENDING-QUERY-PUBLIC-RECEIPT.json", "/input/SYNTHETIC-ONLY-a.der"),
            change(arm_upload, "/darwin-arm64/PENDING-QUERY-PUBLIC-INTEROP.json", "/input/SYNTHETIC-ONLY-b.der"),
        ]
        for index, changed in enumerate(mutations):
            self.assertNotEqual(changed, raw)
            with self.subTest(index=index), self.assertRaises(AssertionError):
                assert_native_cabi_workflow_contract(changed)

    def test_publisher_native_cabi_requires_actual_shared_archive_before_closed_public_seal(self):
        # Source-contract mutations only. The unchanged real C caller retains
        # its four positives/sixty negatives; this test executes no C/Go/SDK.
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        assert_native_cabi_workflow_contract(raw)
        _, steps = workflow_steps(raw, "artifact-release-cabi")

        def named(name):
            found = [step for step in steps if step.startswith("      - name: " + name + "\n")]
            self.assertEqual(len(found), 1)
            return found[0]

        actual = named("Execute actual C ABI and independently verify both signatures")
        execute = named("Execute fixed publisher generation and both registration proofs from the same archive")
        original_seal = named("Seal only native library public outputs and exact compile inputs")
        seal = named("Seal the same executed archive with dedicated publisher public evidence")
        upload = named("Upload only public publisher archive headers and real native evidence")
        arm = named("Verify the executed original Main arm64 target")

        def change(step, before, after):
            self.assertIn(before, step)
            self.assertEqual(raw.count(step), 1)
            return raw.replace(step, step.replace(before, after, 1), 1)

        command = "bash scripts/verify/publisher-registration-cabi-check.sh"
        mutations = [
            raw.replace(execute, "", 1), raw.replace(execute, execute + execute, 1),
            raw.replace(seal, "", 1), raw.replace(seal, seal + seal, 1),
            raw.replace(upload, "", 1), raw.replace(upload, upload + upload, 1),
            change(execute, command, "true # " + command),
            change(execute, '"$RUNNER_TEMP/ynx-publisher-registration-cabi"',
                   '"$RUNNER_TEMP/ynx-publisher-registration-cabi" || true'),
            change(execute, '"$RUNNER_TEMP/ynx-artifact-release-cabi/libynx_artifact_release.a"',
                   '"$RUNNER_TEMP/other/libynx_artifact_release.a"'),
            change(execute, "        run: |\n", "        if: false\n        run: |\n"),
            change(execute, "        run: |\n", "        continue-on-error: true\n        run: |\n"),
            raw.replace(execute, "", 1).replace(actual, execute + actual, 1),
            raw.replace(execute, "", 1).replace(seal, seal + execute, 1),
            raw.replace(seal, "", 1).replace(original_seal, seal + original_seal, 1),
            raw.replace(upload, "", 1).replace(seal, upload + seal, 1),
            change(arm, '          lipo "$RUNNER_TEMP/ynx-publisher-registration-cabi/publisher-c-driver" -verify_arch arm64\n', ""),
            raw.replace("      - 'scripts/fixtures/verify-publisher-registration-cabi/**'\n", "", 1),
            raw.replace("      - 'scripts/verify/publisher-registration-cabi-check.sh'\n", "", 1),
            change(original_seal, "'scripts/fixtures/verify-publisher-registration-cabi'", "'scripts/fixtures/old-public-fixture'"),
            change(original_seal, "'scripts/verify/publisher-registration-cabi-check.sh'", "'scripts/verify/old-caller.sh'"),
            change(seal, "        run: |\n", "        if: always()\n        run: |\n"),
            change(seal, "python3 -B - <<'PY'", "python3 -B - <<'PY' || true"),
            change(seal, "parent['commit'] != os.environ['GITHUB_SHA']", "False"),
            change(seal, "parent['runId'] != os.environ['GITHUB_RUN_ID']", "False"),
            change(seal, "not parent['actualCABIExecuted']", "False"),
            change(seal, "not parent['nativeHostCoreTestsPassed']", "False"),
            change(seal, "parent['crossCompiled'] or parent['privateMaterialIncluded']", "False"),
            change(seal, "pin(out / 'libynx_artifact_release.a') != parent['archive']", "False"),
            change(seal, "'publisher_registration.h'", "'account_initial.h'"),
            change(seal, "public_names = ('PUBLIC-INTEROP.json', 'PUBLIC-RECEIPT.json')",
                   "public_names = ('PUBLIC-INTEROP.json', 'SYNTHETIC-ONLY-custodian-a.der')"),
            change(seal, "sources=parent['sources']", "sources={}"),
            change(seal, "originalArchiveSource=pin(original / 'SOURCE.json')", "originalArchiveSource={}"),
            change(seal, "'YNXPublisherCustodianSignV1'", "'YNXArtifactPublicationSignV1'"),
            change(seal, "capacities=dict(private=16384, public=8192, member=131072)",
                   "capacities=dict(private=32768, public=8192, member=131072)"),
            change(seal, "syntheticTestKeysOnly=True", "syntheticTestKeysOnly=False"),
            change(seal, "if {p.name for p in out.iterdir()} != set(names) | set(public_names) | {'SOURCE.json','libynx_artifact_release.a'}:", "if False:"),
            change(seal, "          PY\n", "          shutil.copyfile(case / 'input/SYNTHETIC-ONLY-custodian-a.der', out / 'PRIVATE.der')\n          PY\n"),
            change(upload, "/ynx-publisher-registration-cabi/delivery/*", "/ynx-publisher-registration-cabi/**"),
            change(upload, "/ynx-publisher-registration-cabi/delivery/*", "/ynx-publisher-registration-cabi/input/*"),
            change(upload, "if-no-files-found: error", "if-no-files-found: ignore"),
            change(upload, "        with:\n", "        if: always()\n        with:\n"),
        ]
        for field in ("privateMaterialIncluded", "crossCompiled", "protectedMainCustodyVerified", "sourceOwnerQualified",
                      "publisherAuthorized", "nativeRootAuthorized", "productInstalled", "publicDeployment", "pqActivation"):
            mutations.append(change(seal, field + "=False", field + "=True"))
        for index, changed in enumerate(mutations):
            self.assertNotEqual(changed, raw)
            with self.subTest(publisher_native=index), self.assertRaises(AssertionError):
                assert_native_cabi_workflow_contract(changed)

    def test_independent_caddy_source_failure_or_wrong_source_cannot_qualify_delivery(self):
        # Mutate the real source job and its consumers. These are contract
        # counterexamples, not evidence that GitHub ran any Caddy operation.
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        caddy, steps = workflow_steps(raw, "caddy-source")
        delivery, _ = workflow_steps(raw, "protocol-delivery")
        source = next(step for step in steps if "        id: source\n" in step)
        guard = next(step for step in steps if step.startswith(
            "      - name: Verify existing Caddyfile and JSON ingress source controls\n"))
        fd_guard = next(step for step in steps if step.startswith(
            "      - name: Verify real FD transitions in the original bounded process guard\n"))
        control_seal = next(step for step in steps if step.startswith(
            "      - name: Seal only the normal bounded Caddy DATA control sources\n"))
        guard_command = "timeout 120s bash scripts/verify/public-bft-gateway-ingress-check.sh"
        mutations = [
            raw.replace(caddy, "", 1),
            raw.replace(caddy, caddy.replace("github.event_name == 'push'", "false", 1), 1),
            raw.replace(caddy, caddy.replace("github.event_name == 'push'", "github.event_name == 'workflow_dispatch'", 1), 1),
            raw.replace(caddy, caddy.replace("refs/heads/codex/ynx-pq-perf-integration", "refs/heads/main", 1), 1),
            raw.replace(caddy, caddy.replace("    runs-on: ubuntu-24.04\n", "    needs: focused-go\n    runs-on: ubuntu-24.04\n", 1), 1),
            raw.replace(caddy, caddy.replace("          ref: ${{ github.sha }}", "          ref: refs/heads/main", 1), 1),
            raw.replace(caddy, caddy.replace("actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1", "actions/checkout@v4", 1), 1),
            raw.replace(source, source.replace("test \"$(git rev-parse HEAD)\" = '${{ github.sha }}'", "true # source check omitted", 1), 1),
            raw.replace(source, source.replace("git diff --exit-code", "git diff --exit-code || true", 1), 1),
            raw.replace(source, source.replace("        id: source\n", "        id: oldsource\n", 1), 1),
            raw.replace(guard, "", 1),
            raw.replace(guard, guard.replace(guard_command, "# " + guard_command, 1), 1),
            raw.replace(guard, guard.replace(guard_command, guard_command + " || true", 1), 1),
            raw.replace(guard, guard.replace(guard_command, guard_command + "; true", 1), 1),
            raw.replace(guard, guard.replace("        timeout-minutes: 3\n", "        continue-on-error: true\n        timeout-minutes: 3\n", 1), 1),
            raw.replace(guard, guard.replace("!cancelled() && steps.source.outcome == 'success'", "false", 1), 1),
            raw.replace(guard, guard.replace("steps.source.outcome == 'success'", "true", 1), 1),
            raw.replace(guard, guard + guard, 1),
            raw.replace(delivery, delivery.replace("    needs: [focused-go, caddy-source, detached-source-checks, held-optional-live-source, fresh-client-source]\n", "    needs: focused-go\n", 1), 1),
            raw.replace(delivery, delivery.replace("    needs: [focused-go, caddy-source, detached-source-checks, held-optional-live-source, fresh-client-source]\n", "    needs: caddy-source\n", 1), 1),
            raw.replace(delivery, delivery.replace(" && needs.detached-source-checks.result == 'success'", "", 1), 1),
            raw.replace(delivery, delivery.replace(" && needs.held-optional-live-source.result == 'success'", "", 1), 1),
            raw.replace(delivery, delivery.replace(" && needs.focused-go.result == 'success'", "", 1), 1),
            raw.replace(delivery, delivery.replace(" && needs.caddy-source.result == 'success'", "", 1), 1),
            raw.replace(delivery, delivery.replace("needs.caddy-source.result == 'success'", "needs.caddy-source.result != 'failure'", 1), 1),
            raw.replace(delivery, delivery.replace("needs.caddy-source.result == 'success'", "true", 1), 1),
            raw.replace(delivery, delivery.replace("    timeout-minutes: 12\n", "    continue-on-error: true\n    timeout-minutes: 12\n", 1), 1),
            raw.replace("      - 'codex/ynx-pq-perf-integration'\n", "      - 'main'\n", 1),
            raw.replace(fd_guard, "", 1),
            raw.replace(fd_guard, fd_guard.replace("!cancelled() && steps.source.outcome == 'success'", "false", 1), 1),
            raw.replace(fd_guard, fd_guard.replace("test_original_native_copy_guard.py -v", "test_original_native_copy_guard.py -v || true", 1), 1),
            raw.replace(fd_guard, fd_guard.replace("        timeout-minutes: 3\n", "        continue-on-error: true\n        timeout-minutes: 3\n", 1), 1),
            raw.replace(caddy, caddy.replace(fd_guard, "", 1).replace(control_seal, control_seal + fd_guard, 1), 1),
            raw.replace(control_seal, control_seal.replace("        env:\n", "        if: ${{ always() }}\n        env:\n", 1), 1),
            raw.replace(control_seal, "", 1)]
        for index, changed in enumerate(mutations):
            self.assertNotEqual(changed, raw)
            with self.subTest(index=index), self.assertRaises(AssertionError):
                assert_workflow_contract(changed)

    def test_source_and_cross_ref_heavy_groups_keep_all_actual_windows_serial(self):
        # Match the actual closed Actions expression. This is a source check,
        # not evidence that GitHub scheduled or admitted an execution window.
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        job, _ = workflow_steps(raw)
        paired, _ = workflow_steps(raw, "pq-paired-n1")
        group_line = next(line for line in job.splitlines() if line.startswith("      group: "))
        modes = ("paired_n1", "consensus_e2e", "consensus_e2e_retained_history",
                 "consensus_remote_e2e_retained_history", "remote_signer_process", "consensus_fresh_paired_business")
        mutations = []
        for mode in modes:
            token = "inputs." + mode
            # Require each complete identifier, including consensus_e2e which
            # is also a prefix of two distinct retained-history identifiers.
            changed = re.sub(re.escape(token) + r"(?![a-z0-9_])", "false", group_line)
            self.assertNotEqual(changed, group_line)
            mutations.append(raw.replace(group_line, changed, 1))
        mutations.extend([
            raw.replace(group_line, group_line.replace("format('ynx-pq-source-{0}-{1}-{2}', github.workflow, github.ref, github.sha)", "format('ynx-pq-source-{0}-{1}', github.workflow, github.ref)", 1), 1),
            raw.replace(group_line, group_line.replace("github.event_name == 'workflow_dispatch'", "true", 1), 1),
            raw.replace(group_line, group_line.replace("'ynx-pq-fixed-source-refs/heads/codex/ynx-pq-public-upgrade'", "format('ynx-pq-heavy-{0}', github.ref)", 1), 1),
            raw.replace(group_line, "      group: ynx-pq-fixed-source-refs/heads/codex/ynx-pq-public-upgrade", 1),
            raw.replace(job, job.replace("      cancel-in-progress: false", "      cancel-in-progress: true", 1), 1),
            raw.replace(paired, paired.replace("    concurrency:\n      group: ynx-pq-fixed-source-refs/heads/codex/ynx-pq-public-upgrade\n      cancel-in-progress: false\n", "", 1), 1),
            raw.replace(paired, paired.replace("      group: ynx-pq-fixed-source-refs/heads/codex/ynx-pq-public-upgrade", "      group: ${{ github.ref }}", 1), 1),
            raw.replace(paired, paired.replace("      cancel-in-progress: false", "      cancel-in-progress: true", 1), 1),
            raw.replace(paired, paired.replace(" && inputs.paired_n1\n", "\n", 1), 1)])
        for index, changed in enumerate(mutations):
            self.assertNotEqual(changed, raw)
            with self.subTest(index=index), self.assertRaises(AssertionError):
                assert_workflow_contract(changed)

    def test_source_only_budget_never_extends_any_actual_window(self):
        # Check the closed Actions source expression and each mode separately;
        # this does not assert that a runner admitted or executed any window.
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        job, _ = workflow_steps(raw)
        line = next(line for line in job.splitlines() if line.startswith("    timeout-minutes:"))
        modes = ("paired_n1", "consensus_e2e", "consensus_e2e_retained_history",
                 "consensus_remote_e2e_retained_history", "remote_signer_process",
                 "consensus_fresh_paired_business")
        mutations = []
        for mode in modes:
            changed = re.sub(re.escape("inputs." + mode) + r"(?![a-z0-9_])", "false", line)
            self.assertNotEqual(changed, line)
            mutations.append(changed)
        mutations.extend((line.replace("&& 12 ||", "&& 15 ||", 1),
                          line.replace(") && 15 ||", ") && 25 ||", 1),
                          line.replace("|| 25 }}", "|| 26 }}", 1),
                          "    timeout-minutes: 25"))
        assert_workflow_contract(raw)
        for index, changed in enumerate(mutations):
            with self.subTest(index=index), self.assertRaises(AssertionError):
                assert_workflow_contract(raw.replace(line, changed, 1))

    def test_contract_deploy_fixture_reuses_gateway_execution_and_uploads_only_real_public_output(self):
        # Source controls do not manufacture the fixture or claim Go passed.
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        _, steps = workflow_steps(raw)
        gateway = next(step for step in steps if "        id: pqgateway\n" in step)
        upload = next(step for step in steps if step.startswith("      - name: Upload only public compiled contract deploy and finality interoperability fixture\n"))
        mutations = [raw.replace(gateway, gateway.replace("YNX_PQ_CONTRACT_DEPLOY_FIXTURE_OUT:", "UNUSED_FIXTURE_OUT:", 1), 1),
            raw.replace(upload, "", 1),
            raw.replace(upload, upload.replace("steps.pqgateway.outcome == 'success'", "true", 1), 1),
            raw.replace(upload, upload.replace("/ynx-pq-contract-deploy-public-interop.json", "/ynx-proof-host-source-public/original", 1), 1),
            raw.replace(upload, upload.replace("if-no-files-found: error", "if-no-files-found: ignore", 1), 1),
            raw.replace(gateway, gateway.replace("bash scripts/verify/original-ethereum-gateway-ci.sh", "true", 1), 1),
            raw.replace(gateway + upload, upload + gateway, 1)]
        for index, changed in enumerate(mutations):
            self.assertNotEqual(changed, raw)
            with self.subTest(index=index), self.assertRaises(AssertionError):
                assert_workflow_contract(changed)

    def test_source_contract_rejects_missing_gate_injection_skipped_controls_and_cap_increase(self):
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        changes = [
            ("          merge-multiple: true\n", "          merge-multiple: false\n"),
            ("      - name: Prepare same-source compiled contract inputs for delivery callers\n", "      - name: Silently omitted delivery compiler inputs\n"),
            ("bash scripts/verify/public-bft-gateway-ingress-check.sh", "# skipped public-bft-gateway-ingress-check.sh"),
            ("    needs: focused-go\n", "    needs: protocol-delivery\n"),
            ("    needs: focused-go\n", "    needs: detached-source-checks\n"),
            ("artifact-ids: ${{ needs.focused-go.outputs.inputs-artifact-id }}", "name: old-same-name-artifact"),
            ('--manifest-sha256 "$YNX_STAGE_MANIFEST_SHA256"', '--manifest-sha256 "0000000000000000000000000000000000000000000000000000000000000000"'),
            ("      - name: Verify original public cutover caller preserves independent operator and runtime pins\n", "      - name: Silently skipped original caller\n"),
            ("-skip '^(TestProofHost|TestCometMigrationReferenceLargeCanonicalPackageBootstrapRecovery$|TestProduction|TestPQLab|TestPQCurrent4WirePUBLICStrictFramesAndOSPeer$|TestPQLightProof|TestPQTransactionProof|TestPQConsensus(Light|Transaction|MigrationTransaction)ProofPublicFixture$|TestPQWalletPolicy)'", "-skip '^(TestProofHost|TestCometMigrationReferenceLargeCanonicalPackageBootstrapRecovery$|TestProduction|TestABCI|TestPQCurrent4WirePUBLICStrictFramesAndOSPeer$)'"),
            ("-run '^TestProofHost'", "-run '^TestProofHostMissing'"),
            ("-run '^TestPQLab'", "-run '^TestPQLabMissing'"),
            ('          cat "$RUNNER_TEMP/ynx-lab-state-tests.jsonl" >>', '          echo "$RUNNER_TEMP/ynx-lab-state-tests.jsonl" >>'),
            ("'TestPQLabLiveMaterialsIndependentAnchorAndEitherBranchRefusal']", "'TestPQLabLiveMaterialsIndependentAnchorAndEitherBranchRefusalMissing']"),
            ("'TestPQLabLiveMaterialsCacheBoundOriginalSetupRequestResult'", "'TestPQLabLiveMaterialsCacheBoundOriginalSetupRequestResultMissing'"),
            ("'TestPQLabLiveMaterialsCacheFallbackOnlyExactBound'", "'TestPQLabLiveMaterialsCacheFallbackOnlyExactBoundMissing'"),
            ("-skip '^TestPQLab(Distributed|FinalizeTrace|LiveMaterials|Sender|PublicOwner|MultiOwner|OnlineSender|Checkpoint|ProofInputs|Workload)'", "-skip '^TestPQLab'"),
            ("-run '^TestPQLabLiveMaterialsCacheBoundOriginalSetupRequestResult$'", "-run '^TestPQLabLiveMaterialsCacheBoundOriginalSetupRequestResultMissing$'"),
            ('          cat "$RUNNER_TEMP/ynx-lab-large-source-tests.jsonl" >>', '          echo "$RUNNER_TEMP/ynx-lab-large-source-tests.jsonl" >>'),
            ("'TestPQLabLiveMaterialsUncachedOriginalCurrentAndClose'", "'TestPQLabLiveMaterialsUncachedOriginalCurrentAndCloseMissing'"),
            ("-run '^TestTransactionProofInitialPreparedFundingOriginalCLI$'", "-run '^TestTransactionProofInitialPreparedFundingOriginalCLIMissing$'"),
            ("YNX_PQ_INITIAL_FUNDED_FIXTURE_OUT: ${{ runner.temp }}/ynx-pq-initial-prepared-funding-public.json", "UNUSED_INITIAL_FUNDED_FIXTURE: ${{ runner.temp }}/ynx-pq-initial-prepared-funding-public.json"),
            ("      - name: Verify complete large original migration through normal package and cold recovery\n", "      - name: Silently omitted large migration recovery\n"),
            ("-run '^TestCometMigrationReferenceLargeCanonicalPackageBootstrapRecovery$'", "-run '^TestCometMigrationReferenceLargeCanonicalPackageBootstrapRecoveryMissing$'"),
            ("steps.normalci.outcome == 'success' && steps.pqnetworkcontracts.outcome == 'success'", "true"),
            ('--normal-run-id "$YNX_NORMAL_CI_RUN_ID"', "--normal-run-id '${{ inputs.normal_ci_run_id }}'"),
            ("    timeout-minutes: ${{ inputs.consensus_fresh_paired_business && 12 || (inputs.paired_n1 || inputs.consensus_e2e || inputs.consensus_e2e_retained_history || inputs.consensus_remote_e2e_retained_history || inputs.remote_signer_process) && 15 || 25 }}\n", "    timeout-minutes: ${{ inputs.consensus_fresh_paired_business && 12 || (inputs.paired_n1 || inputs.consensus_e2e || inputs.consensus_e2e_retained_history || inputs.consensus_remote_e2e_retained_history || inputs.remote_signer_process) && 18 || 25 }}\n"),
            ("activeMs=105000, cleanupMs=15000, totalMs=120000", "activeMs=120000, cleanupMs=15000, totalMs=135000"),
            ("if started > now or remaining < 150:", "if remaining < 120:"),
            ("remaining = started + 12*60 - now", "remaining = started + 15*60 - now"),
            ("receipt['currentRunStartedAt']", "datetime.datetime.now()"),
            ("steps.pqnetworkbuild.outcome == 'success'", "true"),
            ("scripts/loadtest/pq-paired-linux-window.py --consensus-remote-e2e-retained-history", "scripts/loadtest/pq-paired-linux-window.py --consensus-e2e"),
            ("      - name: Verify Linux window controls without starting a node\n", "      - name: Silently omitted controls\n"),
            ("          python3 -B -m unittest discover -s scripts/ops -p 'test_prepare_testnet_assets.py' -v\n", "          # test_prepare_testnet_assets.py deliberately omitted\n"),
            ("('test_pq_fresh_client_same_run.py', 20)", "('test_pq_fresh_client_same_run.py', 0)"),
            ("('test_pq_fresh_client_data_v2.py', 8)", "('test_pq_fresh_client_data_v2.py', 0)"),
            ("('test_pq_fresh_business_data_v2.py', 14)", "('test_pq_fresh_business_data_v2.py', 0)"),
            (", ('test_pq_fresh_business_data_v2.py', 14)", ""),
            ("('test_pq_business_data_guard.py', 43)", "('test_pq_business_data_guard.py', 0)"),
            (", ('test_pq_business_monitor.py', 33)", ""),
            ("('test_pq_business_monitor.py', 33)", "('test_pq_business_monitor.py', 0)"),
            (", ('test_pq_business_cgroup_v2.py', 20)", ""),
            ("('test_pq_business_cgroup_v2.py', 20)", "('test_pq_business_cgroup_v2.py', 0)"),
            (", ('test_pq_atomic_birth_host.py', 4)", ""),
            ("('test_pq_atomic_birth_host.py', 4)", "('test_pq_atomic_birth_host.py', 0)"),
            (", ('test_pq_business_guard_helper_join.py', 1)", ""),
            ("('test_pq_business_guard_helper_join.py', 1)", "('test_pq_business_guard_helper_join.py', 0)"),
            ("unittest.TestLoader().discover('scripts/loadtest'", "unittest.defaultTestLoader.discover('scripts/loadtest'"),
            ("raise RuntimeError('every business guard control must actually pass without skip')", "pass  # ignore guard failures"),
            ("or result.skipped or result.expectedFailures or result.unexpectedSuccesses", "or result.expectedFailures or result.unexpectedSuccesses"),
            ("raise RuntimeError('every fresh client control must actually pass without skip')", "pass  # ignore fresh client failures"),
            ("timeout 45s python3 -B scripts/ops/test_verify_original_native_copy_once.py", "timeout 90s python3 -B scripts/ops/test_verify_original_native_copy_once.py"),
            ("test_verify_original_native_copy_once.py -v 2>&1 | tee", "test_verify_original_native_copy_once.py -v 2>&1 || true | tee"),
            ("timeout 45s python3 -B scripts/ops/test_verify_retained_migration_preservation_once.py", "timeout 90s python3 -B scripts/ops/test_verify_retained_migration_preservation_once.py"),
            ("test_verify_retained_migration_preservation_once.py -v 2>&1 | tee", "test_verify_retained_migration_preservation_once.py -v 2>&1 || true | tee"),
            ("grep -F -c 'YNX_RETAINED_PRESERVATION_ROFD_DATA_PASS'", "echo 'YNX_RETAINED_PRESERVATION_ROFD_DATA_PASS'"),
            (".cleanupComplete == true", ".cleanupComplete != false"),
            ("    if: github.event_name == 'push' && (github.ref == 'refs/heads/main' || github.ref == 'refs/heads/codex/ynx-pq-perf-integration')\n", "    if: false\n"),
        ]
        for before, after in changes:
            self.assertIn(before, raw)
            with self.subTest(before=before), self.assertRaises(AssertionError):
                assert_workflow_contract(raw.replace(before, after, 1))
        # The generic verify job has the same govuln command before focused-go.
        # Mutate the actual named runtime gate, not the first global occurrence.
        _, focused_steps = workflow_steps(raw, "focused-go")
        _, delivery_steps = workflow_steps(raw, "protocol-delivery")
        vulnerability = [step for step in focused_steps if step.startswith(
            "      - name: Check reachable vulnerabilities in the eight production runtime commands\n")]
        self.assertEqual(len(vulnerability), 1)
        command = "go run golang.org/x/vuln/cmd/govulncheck@v1.1.4"
        self.assertEqual(vulnerability[0].count(command), 1)
        self.assertEqual(raw.count(vulnerability[0]), 1)
        omitted_vulnerability = raw.replace(vulnerability[0], vulnerability[0].replace(
            command, "true # omitted production runtime vulnerability check", 1), 1)
        self.assertNotEqual(omitted_vulnerability, raw)
        self.assertEqual(workflow_steps(omitted_vulnerability, "verify"), workflow_steps(raw, "verify"))
        with self.subTest(before=command, job="focused-go"), self.assertRaises(AssertionError):
            assert_workflow_contract(omitted_vulnerability)
        vulnerability = vulnerability[0]
        pure = next(step for step in focused_steps if step.startswith(
            "      - name: Verify pure dual-PQ protocol and account authorization\n"))
        runtime = next(step for step in delivery_steps if step.startswith(
            "      - name: Build public Linux runtime candidate without starting services\n"))
        gate_changes = [raw.replace(vulnerability, "", 1),
            raw.replace(vulnerability, vulnerability + vulnerability, 1),
            raw.replace(vulnerability, vulnerability.replace("timeout-minutes: 3", "timeout-minutes: 4", 1), 1),
            raw.replace(vulnerability, vulnerability.replace("github.event_name == 'push'", "github.event_name == 'workflow_dispatch'", 1), 1),
            raw.replace(vulnerability, vulnerability.replace("steps.identity.outcome == 'success'", "true", 1), 1),
            raw.replace(vulnerability, vulnerability.replace("        run: >-\n", "        continue-on-error: true\n        run: >-\n", 1), 1),
            raw.replace(vulnerability, vulnerability.replace("./cmd/ynx-consensus-keycheck", "./cmd/ynx-consensus-keycheck || true", 1), 1),
            raw.replace(vulnerability, "", 1).replace(pure, pure + vulnerability, 1),
            raw.replace(vulnerability, "", 1).replace(runtime, vulnerability + runtime, 1),
            raw.replace(pure, pure.replace("!cancelled()", "success()", 1), 1)]
        for index, changed in enumerate(gate_changes):
            self.assertNotEqual(changed, raw)
            self.assertEqual(workflow_steps(changed, "verify"), workflow_steps(raw, "verify"))
            with self.subTest(runtime_vulnerability=index), self.assertRaises(AssertionError):
                assert_workflow_contract(changed)
        # Keep the complete original controls block, its condition and every
        # command; changing only its position after pure PQ must be refused.
        assert_workflow_contract(raw)
        _, steps = workflow_steps(raw)
        controls = next(step for step in steps if step.startswith(
            "      - name: Verify Linux window controls without starting a node\n"))
        protocol = next(step for step in steps if step.startswith(
            "      - name: Verify pure dual-PQ protocol and account authorization\n"))
        late_controls = raw.replace(controls, "", 1).replace(protocol, protocol + controls, 1)
        self.assertNotEqual(late_controls, raw)
        self.assertEqual(late_controls.count(controls), 1)
        self.assertGreater(late_controls.index(controls), late_controls.index(protocol))
        with self.subTest(late_controls=True), self.assertRaises(AssertionError):
            assert_workflow_contract(late_controls)

    def test_remote_contract_prerequisite_is_generated_from_same_source_before_any_network_start(self):
        # This tests the real workflow source contract, not a GitHub scheduler,
        # compiler execution, artifact validity or successful Node.Start.
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        _, steps = workflow_steps(raw)
        runtime = next(step for step in steps if "        id: pqnetworknode\n" in step)
        prepared = next(step for step in steps if "        id: pqnetworkcontracts\n" in step)
        build = next(step for step in steps if "        id: pqnetworkbuild\n" in step)
        compile_command = "npm run hardhat:build -- contracts/devtools/SampleEVMWriteCounter.sol contracts/tokens/SampleYNXTCompatibleERC20.sol"
        mutations = [
            raw.replace(runtime, "", 1),
            raw.replace(prepared, "", 1),
            raw.replace(prepared, prepared.replace("steps.normalci.outcome == 'success'", "true", 1), 1),
            raw.replace(prepared, prepared.replace('test "$(git rev-parse HEAD)" = "$GITHUB_SHA"', 'test "$(git rev-parse HEAD)" = "old-source"', 1), 1),
            raw.replace(prepared, prepared.replace(compile_command, "# " + compile_command, 1), 1),
            raw.replace(prepared, prepared.replace(compile_command, "test -s artifacts/contracts/devtools/SampleEVMWriteCounter.sol/SampleEVMWriteCounter.json", 1), 1),
            raw.replace(prepared, prepared.replace("npm ci --ignore-scripts --no-audit --no-fund", "cp /tmp/old-artifact.json artifacts/old.json", 1), 1),
            raw.replace(prepared, "", 1).replace(build, build + prepared, 1),
            raw.replace(" && steps.pqnetworkcontracts.outcome == 'success'", "", 1),
        ]
        for index, changed in enumerate(mutations):
            self.assertNotEqual(changed, raw)
            with self.subTest(index=index), self.assertRaises(AssertionError):
                assert_workflow_contract(changed)

    def test_single_and_typed_host_rounds_use_original_full_plans_and_only_public_catalogs(self):
        # Source counterexamples, not execution or a trust grant. The normal
        # ELF validates both real retained originals in the delivery job.
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        _, steps = workflow_steps(raw, "protocol-delivery")
        publisher = next(step for step in steps if "        id: pqhostsourcecli\n" in step)
        upload = next(step for step in steps if step.startswith("      - name: Upload only public Host delivery and normal CLI receipt\n"))
        typed_call = "typed_plan = run_case('typed-', 'pq_action', 'ynx-proof-host-typed-source-cli-public-receipt.json')"
        mutations = [
            raw.replace(publisher, publisher.replace(typed_call, "# omitted typed proof round", 1), 1),
            raw.replace(publisher, publisher.replace("run_case('typed-', 'pq_action'", "run_case('typed-', 'pq_transfer'", 1), 1),
            raw.replace(publisher, publisher.replace("plan['expectedTransaction']['transactionType'] != expected_type", "False", 1), 1),
            raw.replace(publisher, publisher.replace("path = case / (prefix + name)", "path = case / name", 1), 1),
            raw.replace(publisher, publisher.replace("public_catalog.get(item['role']) != item['name']", "False", 1), 1),
            raw.replace(publisher, publisher.replace("str(len(raw)) != item['bytes'] or sha(raw) != item['sha256']", "False", 1), 1),
            raw.replace(publisher, publisher.replace("timeout-minutes: 2", "timeout-minutes: 4", 1), 1),
            raw.replace(upload, upload.replace("            ${{ runner.temp }}/ynx-proof-host-source-public/typed-delivery\n", "", 1), 1)]
        for private_path in ('source-plan.json', 'typed-source-plan.json', 'metadata.json', 'typed-metadata.json',
                             'original', 'original/application-state', 'original/data/state.db',
                             'original/data/blockstore.db', 'original/pq-signing-state.lock',
                             'original/validator-key.json', 'target-original-envelope', 'typed-target-original-native-wire', ''):
            forbidden = '            ${{ runner.temp }}/ynx-proof-host-source-public/' + private_path + '\n'
            mutations.append(raw.replace(upload, upload.replace("          if-no-files-found:", forbidden + "          if-no-files-found:", 1), 1))
        for index, changed in enumerate(mutations):
            self.assertNotEqual(changed, raw)
            with self.subTest(index=index), self.assertRaises(AssertionError):
                assert_workflow_contract(changed)

    def test_retained_target_cmd_and_actual_pinned_elf_cannot_be_skipped_or_adopt_trust(self):
        # Source mutation controls only. Actual CLI execution is the separate
        # normal delivery job, using its original retained stores and clock.
        raw = (Path(__file__).resolve().parents[2]/".github/workflows/resource-market-ci.yml").read_text()
        _, steps = workflow_steps(raw, "protocol-delivery")
        command = next(step for step in steps if "        id: pqprooftargetcmd\n" in step)
        publisher = next(step for step in steps if "        id: pqhostsourcecli\n" in step)
        inspect_call = "              inspected = invoke('inspect-stopped-original-target', inspect, b'', 48 << 20)\n"
        export_call = "              delivery = invoke('export-stopped-original-source', publish, b'', 16384)\n"
        mutations = [raw.replace(command, "", 1),
            raw.replace(command, command.replace("YNX_PROOF_HOST_SOURCE_FIXTURE_OUT:", "UNUSED_FIXTURE_PATH:", 1), 1),
            raw.replace(command, command.replace("grep -F -- '--- PASS:", "echo '--- PASS:", 1), 1),
            raw.replace(publisher, publisher.replace("'inspect-proof-host-target'", "'export-proof-host-source'", 1), 1),
            raw.replace(publisher, publisher.replace("'--engine-app-hash', plan['engineAppHash']", "'--engine-app-hash', 'adopted-observation'", 1), 1),
            raw.replace(publisher, publisher.replace("'--trusting-period-nanoseconds', plan['trustingPeriodNanoseconds']", "'--trusting-period-nanoseconds', '7200000000000'", 1), 1),
            raw.replace(publisher, publisher.replace("inspected['expectedTransaction'] != expected_target", "False", 1), 1),
            raw.replace(publisher, publisher.replace("target_verification['nativeGrant'] is not False", "False", 1), 1),
            raw.replace(publisher, publisher.replace(inspect_call, "", 1).replace(export_call, export_call + inspect_call, 1), 1)]
        for index, changed in enumerate(mutations):
            self.assertNotEqual(changed, raw)
            with self.subTest(index=index), self.assertRaises(AssertionError):
                assert_workflow_contract(changed)


class RetainedClientPublisherWorkflowControls(unittest.TestCase):
    """Execute the real YAML Python guards; no HTTP, ELF, node, or archive build."""
    @staticmethod
    def workflow():
        return (Path(__file__).resolve().parents[2] / ".github/workflows/resource-market-ci.yml").read_text()

    @staticmethod
    def body(raw, identifier, job="protocol-delivery"):
        import textwrap
        _, steps = workflow_steps(raw, job)
        selected = [step for step in steps if "        id: " + identifier + "\n" in step]
        if len(selected) != 1:
            raise AssertionError("unique original workflow block required")
        if identifier == 'pqfreshprepare':
            call = '          python3 -B scripts/verify/pq_fresh_client_relocation.py\n'
            if selected[0].count(call) != 1:
                raise AssertionError('actual original relocation entry required')
            return (Path(__file__).resolve().parents[2] / 'scripts/verify/pq_fresh_client_relocation.py').read_text()
        parts = selected[0].split("          python3 -B - <<'PY'\n")
        # The relocation step first validates gate metadata, then opens the
        # original artifact. Select its actual artifact block by the marker.
        blocks = [textwrap.dedent(p.split("          PY\n", 1)[0]) for p in parts[1:]]
        if len(blocks) != 1:
            raise AssertionError("unique original Python block required")
        return blocks[0]

    @staticmethod
    def reject_node(tree, message):
        import ast
        found = [node for node in tree.body if isinstance(node, ast.If) and
                 any(isinstance(n, ast.Constant) and n.value == message for n in ast.walk(node))]
        if len(found) != 1:
            raise AssertionError("unique original rejecting condition required")
        return found[0]

    @staticmethod
    def execute(nodes, values):
        import ast
        exec(compile(ast.fix_missing_locations(ast.Module(body=nodes, type_ignores=[])),
                     "actual-retained-client-workflow-guard", "exec"), values)
        return values

    def receive_parts(self):
        import ast
        tree = ast.parse(self.body(self.workflow(), "pqfreshclient"))
        assignments = [node for node in tree.body if isinstance(node, ast.Assign) and
                       len(node.targets) == 1 and isinstance(node.targets[0], ast.Name) and
                       node.targets[0].id in ("producer", "build_producer", "digest", "expected")]
        self.assertEqual(len(assignments), 4)
        return tree, assignments

    @staticmethod
    def metadata_fixture():
        repository = dict(id=1285041796, full_name="JiahaoAlbus/YNX-Chain", fork=False)
        run = dict(id=42358365813, head_sha="5eca0a866b85b82fb756ab290f346b05b9cc8f12", event="push",
                   path=".github/workflows/pq-client-retained-reissue.yml", workflow_id=410193143,
                   run_attempt=1, head_branch="ynx-pq-client-retained-reissue-20261107",
                   status="completed", conclusion="success", repository=repository,
                   head_repository=copy.deepcopy(repository))
        artifact = dict(id=13569070487, name="pq-client-retained-reissue-42358365813-1", expired=False,
                        size_in_bytes=19074595, digest="sha256:9d91a7ff9fcffb57c08553f6f321a7b0702a38a6d00cf411718377823240a43a",
                        workflow_run=dict(id=run["id"], head_sha=run["head_sha"], head_branch=run["head_branch"],
                                          repository_id=1285041796, head_repository_id=1285041796))
        return run, artifact

    def test_retained_publisher_metadata_executes_actual_fixed_guard(self):
        tree, assignments = self.receive_parts()
        reject = self.reject_node(tree, "fixed normal client producer/artifact identity differs")
        run, artifact = self.metadata_fixture()
        self.execute(assignments + [reject], dict(run=run, artifact=artifact))
        changes = [
            ("run", ("id",), 40220335526), ("run", ("head_sha",), "da3060e150e2bd0f5695d67a76f3b30fafd1c696"),
            ("run", ("event",), "workflow_dispatch"), ("run", ("path",), ".github/workflows/resource-market-ci.yml"),
            ("run", ("workflow_id",), 410193144), ("run", ("run_attempt",), 2), ("run", ("run_attempt",), True),
            ("run", ("head_branch",), "main"), ("run", ("status",), "in_progress"), ("run", ("conclusion",), "failure"),
            ("run", ("repository", "id"), 1), ("run", ("head_repository", "id"), 1),
            ("run", ("repository", "full_name"), "other/YNX-Chain"), ("run", ("head_repository", "full_name"), "other/YNX-Chain"),
            ("run", ("repository", "fork"), True), ("run", ("head_repository", "fork"), True),
            ("artifact", ("id",), 12609705118), ("artifact", ("name",), "pq-client-retained-reissue-42358365813-2"),
            ("artifact", ("expired",), True), ("artifact", ("size_in_bytes",), 19074594),
            ("artifact", ("digest",), "sha256:9746d58ff81522bf58fe92825f9202883e5db44e27c0ed8b523ec76054788eaf"),
            ("artifact", ("workflow_run", "id"), 40220335526),
            ("artifact", ("workflow_run", "head_sha"), "da3060e150e2bd0f5695d67a76f3b30fafd1c696"),
            ("artifact", ("workflow_run", "head_branch"), "main"),
            ("artifact", ("workflow_run", "repository_id"), 1), ("artifact", ("workflow_run", "head_repository_id"), 1),
        ]
        for subject, keys, value in changes:
            values = dict(run=copy.deepcopy(run), artifact=copy.deepcopy(artifact))
            target = values[subject]
            for key in keys[:-1]:
                target = target[key]
            target[keys[-1]] = value
            with self.subTest(subject=subject, keys=keys, value=value), self.assertRaises(RuntimeError):
                self.execute(assignments + [reject], values)

    def test_retained_original_source_keeps_its_build_producer(self):
        tree, assignments = self.receive_parts()
        reject = self.reject_node(tree, "compiled client source differs from the independent producer")
        context = self.execute(assignments, {})
        metadata = dict(commit="70e7e450997a0ae77dbad5a8be3682f482c6ddd8", producerCommit=context["build_producer"],
                        sourceTree="4866cc3924c060eb6a29939915d39b1c5c625607", clientCodeTree="19b9fafcfbb3f434b9ff745fb785afb1d0741247",
                        target="linux-amd64", executionAuthorized=False, publicDeployment=False,
                        files={name: dict(bytes=size, sha256=sha) for name, (size, sha) in context["expected"].items() if name != "SOURCE.json"})
        self.execute(assignments + [reject], dict(metadata=metadata))
        for key, value in (("producerCommit", context["producer"]), ("commit", context["producer"]),
                           ("sourceTree", "0" * 40), ("clientCodeTree", "0" * 40), ("target", "darwin-arm64"),
                           ("executionAuthorized", True), ("publicDeployment", True), ("files", {})):
            changed = dict(metadata, **{key: value})
            with self.subTest(key=key), self.assertRaises(RuntimeError):
                self.execute(assignments + [reject], dict(metadata=changed))

    def test_retained_seal_and_relocation_share_closed_publisher_build_tuple(self):
        import ast
        from types import SimpleNamespace
        raw = self.workflow()
        seal = ast.parse(self.body(raw, "pqfreshbusinessbuild"))
        record = next(node.value for node in seal.body if isinstance(node, ast.Assign) and
                      isinstance(node.targets[0], ast.Name) and node.targets[0].id == "record")
        names = {"performanceClientProducerCommit", "performanceClientBuildProducerCommit", "performanceClientNormalRunId",
                 "performanceClientArtifactId", "performanceClientArchiveSHA256"}
        values = {item.arg: ast.literal_eval(item.value) for item in record.keywords if item.arg in names}
        self.assertEqual(set(values), names)
        self.assertEqual(values, dict(performanceClientProducerCommit="5eca0a866b85b82fb756ab290f346b05b9cc8f12",
            performanceClientBuildProducerCommit="da3060e150e2bd0f5695d67a76f3b30fafd1c696", performanceClientNormalRunId="42358365813",
            performanceClientArtifactId="13569070487", performanceClientArchiveSHA256="9d91a7ff9fcffb57c08553f6f321a7b0702a38a6d00cf411718377823240a43a"))
        relocation = ast.parse(self.body(raw, "pqfreshprepare", "focused-go"))
        nodes = list(ast.walk(relocation))
        keys = next(node for node in nodes if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name) and node.targets[0].id == "keys")
        check = next(node for node in nodes if isinstance(node, ast.Expr) and isinstance(node.value, ast.Call) and
                     len(node.value.args) == 2 and isinstance(node.value.args[1], ast.Constant) and
                     node.value.args[1].value == "original supply source or DATA boundary differs")
        scope = self.execute([keys], {})
        original = dict.fromkeys(scope["keys"])
        original.update(values)
        original.update(version="YNX-PQ-NETWORK-FRESH-BUSINESS-SUPPLY/v1", classification="data", profile="consensus-fresh-paired-business-v1",
            protocolCommit=SHA, runId="123", runAttempt="1", platform="linux/amd64",
            performanceClientCommit="70e7e450997a0ae77dbad5a8be3682f482c6ddd8", performanceClientTree="4866cc3924c060eb6a29939915d39b1c5c625607",
            performanceClientCommandTree="19b9fafcfbb3f434b9ff745fb785afb1d0741247", relocationRequiresVerifiedOriginalSourceAndFreshNormalCallerManifest=True)
        for key in ("relocatedAbsoluteManifestRunnable", "preparedRecipeSupplied", "binariesExecuted", "nodesStarted", "workloadExecuted", "authorityGranted", "publicDeployment", "pqActivation"):
            original[key] = False

        def require(ok, message):
            if not ok:
                raise RuntimeError(message)

        def validate(value):
            self.execute([keys, check], dict(original=value, require=require,
                guard=SimpleNamespace(FRESH_BUSINESS_E2E_PROFILE="consensus-fresh-paired-business-v1",
                    FRESH_BUSINESS_CLIENT_COMMIT=original["performanceClientCommit"], FRESH_BUSINESS_CLIENT_TREE=original["performanceClientTree"]),
                os=SimpleNamespace(environ={"GITHUB_SHA": SHA}), gate=dict(normalRunId="123", normalRunAttempt="1")))

        validate(original)
        for key, value in (("performanceClientProducerCommit", values["performanceClientBuildProducerCommit"]),
                           ("performanceClientBuildProducerCommit", values["performanceClientProducerCommit"]),
                           ("performanceClientNormalRunId", "40220335526"), ("performanceClientArtifactId", "12609705118"),
                           ("performanceClientArchiveSHA256", "9746d58ff81522bf58fe92825f9202883e5db44e27c0ed8b523ec76054788eaf")):
            with self.subTest(key=key), self.assertRaises(RuntimeError):
                validate(dict(original, **{key: value}))
        missing = dict(original); del missing["performanceClientBuildProducerCommit"]
        for changed in (missing, dict(original, arbitraryPublisherAccepted=True)):
            with self.subTest(closed_keys=set(changed)), self.assertRaises(RuntimeError):
                validate(changed)

    def test_retained_zip_inner_guard_rejects_extra_wrong_and_normalized_originals(self):
        import ast
        import hashlib
        import os
        import stat
        import tempfile
        import zipfile
        tree, assignments = self.receive_parts()
        checks = [node for node in tree.body if isinstance(node, ast.With)]
        self.assertEqual(len(checks), 1)
        # Exact public SOURCE bytes from the independently retained original.
        # No binary fixture, keys, execution, or substitute outer ZIP digest.
        original = b'{"clientCodeTree":"19b9fafcfbb3f434b9ff745fb785afb1d0741247","commit":"70e7e450997a0ae77dbad5a8be3682f482c6ddd8","executionAuthorized":false,"files":{"go-build-info.txt":{"bytes":5526,"sha256":"25ef00fcb1241abeb208239a07e2273fd90af5cc9c7a848254631b7bd91fd603"},"ynx-consensus-perf-client":{"bytes":38595797,"sha256":"a34a55a856e021c71565b1155b2767951e73147771841fc80f73f6e582a6edec"}},"goVersion":"go version go1.26.10 linux/amd64","kind":"ynx-pq-performance-client-build","normalSourceTestsToolchain":"original chain-core Go 1.25 source job","producerCommit":"da3060e150e2bd0f5695d67a76f3b30fafd1c696","publicDeployment":false,"sourceTree":"4866cc3924c060eb6a29939915d39b1c5c625607","target":"linux-amd64"}\n'
        self.assertEqual((len(original), hashlib.sha256(original).hexdigest()),
                         (708, "40aff3ccf799ae084897b37a9661c3e49914f9de13cc0cca8c94c158b6469ce9"))
        normalized = (json.dumps(json.loads(original), indent=2) + "\n").encode()
        self.assertEqual(json.loads(normalized), json.loads(original))
        self.assertNotEqual(normalized, original)
        cases = [
            ("wrong-member", [("SOURCE.json", original), ("go-build-info.txt", b""), ("wrong-binary", b"")],
             "original client ZIP must have exactly three public files"),
            ("extra-member", [("SOURCE.json", original), ("go-build-info.txt", b""), ("ynx-consensus-perf-client", b""), ("extra", b"")],
             "original client ZIP must have exactly three public files"),
            ("normalized-source", [("SOURCE.json", normalized), ("go-build-info.txt", b""), ("ynx-consensus-perf-client", b"")],
             "original client ZIP entry shape differs"),
            ("same-length-tamper", [("SOURCE.json", original.replace(b"linux-amd64", b"Linux-amd64")), ("go-build-info.txt", b""), ("ynx-consensus-perf-client", b"")],
             "original client public file pin differs"),
        ]
        for label, entries, message in cases:
            with self.subTest(label=label), tempfile.TemporaryDirectory(prefix="retained-client-inner-") as directory:
                root = Path(directory)
                with zipfile.ZipFile(root / "client.zip", "w") as fixture:
                    for name, content in entries:
                        fixture.writestr(name, content)
                with self.assertRaisesRegex(RuntimeError, re.escape(message)):
                    self.execute(assignments + checks, dict(root=root, zipfile=zipfile, stat=stat, os=os, hashlib=hashlib))
                # SOURCE is first: normalization/tamper must fail before any
                # extraction, not because the later placeholder member is empty.
                self.assertEqual({p.name for p in root.iterdir()}, {"client.zip"})



class CompleteStatePartitionControls(unittest.TestCase):
    """Only source/JSONL controls; never synthesize a successful Go receipt."""

    def test_private_synthetic_tests_are_required_and_closed_without_private_output(self):
        import runpy
        root, _, step, scope = self.workflow_parts()
        guard = runpy.run_path(str(root / 'scripts/verify/qualify_pq_private_synthetic_ci.py'))
        package = guard['PACKAGE']
        names = guard['REQUIRED']
        self.assertEqual(len(names), 4)
        rows = [dict(Package=package, Action='start')]
        for name in names:
            self.assertEqual([g[0] for g in scope['state_partitions'] if (not g[1] or re.search(g[1], name)) and (not g[2] or not re.search(g[2], name))], ['state'])
            rows += [dict(Package=package, Test=test, Action=action) for test, action in ((name, 'run'), (name+'/child', 'run'), (name+'/child', 'pass'), (name, 'pass'))]
        rows.append(dict(Package=package, Action='pass'))
        self.assertEqual(guard['qualify'](rows, one_package=True), list(names))
        bad = [rows[1:], rows[:-1], rows + [rows[1]],
               [dict(row, Package='foreign') if i == 1 else row for i, row in enumerate(rows)],
               [dict(row, Action='skip') if i == 2 else row for i, row in enumerate(rows)],
               rows[:4] + rows[5:] + [rows[4]],
               rows[:4] + [dict(Package=package, Test=names[0]+'/absent/grandchild', Action=a) for a in ('run', 'pass')] + rows[4:]]
        for changed in bad:
            with self.assertRaises(RuntimeError):
                guard['qualify'](changed, one_package=True)
        assert_state_math_required_workflow_contract(step)
        for value in ("YNX_PQ_ENROLLMENT_PRIVATE_FIXTURE_MODE: ''", "YNX_PQ_ENROLLMENT_PRIVATE_FIXTURE_ROOT: ''", "runpy.run_path('scripts/verify/qualify_pq_private_synthetic_ci.py')['qualify'](events)"):
            with self.assertRaises(AssertionError):
                assert_state_math_required_workflow_contract(step.replace(value, 'missing-private-control', 1))

    def test_live_materials_are_a_separate_required_original_partition(self):
        _, _, step, scope = self.workflow_parts()
        live = next(g for g in scope['state_partitions'] if g[0] == 'lab-live')
        self.assertEqual(live[1:], ('^TestPQLabLiveMaterials', '^TestPQLabLiveMaterialsCacheBoundOriginalSetupRequestResult$'))
        self.assertIn('"$RUNNER_TEMP/ynx-lab-live-state-tests.jsonl"', step)
        for name in ('TestPQLabLiveMaterialsOriginalAnchorContinuousProofAndSenderConfirm', 'TestPQLabLiveMaterialsCacheBoundOriginalSetupRequestResultFuture'):
            selected = [g[0] for g in scope['state_partitions'] if (not g[1] or re.search(g[1], name)) and (not g[2] or not re.search(g[2], name))]
            self.assertEqual(selected, ['lab-live'])

    def test_distributed_and_finalize_are_a_separate_required_original_partition(self):
        _, _, step, scope = self.workflow_parts()
        group = next(g for g in scope['state_partitions'] if g[0] == 'lab-network')
        self.assertEqual(group[1:], ('^TestPQLab(Distributed|FinalizeTrace)', ''))
        self.assertIn('"$RUNNER_TEMP/ynx-lab-network-state-tests.jsonl"', step)
        for name in ('TestPQLabDistributedReadbackRealPQProofAndPublicTamper', 'TestPQLabFinalizeTraceOriginalCompleteRequestsColdReplayAndRefusals'):
            selected = [g[0] for g in scope['state_partitions'] if (not g[1] or re.search(g[1], name)) and (not g[2] or not re.search(g[2], name))]
            self.assertEqual(selected, ['lab-network'])

    def workflow_parts(self):
        import textwrap
        root = Path(__file__).resolve().parents[2]
        raw = (root / ".github/workflows/resource-market-ci.yml").read_text()
        _, steps = workflow_steps(raw)
        step = next(s for s in steps if s.startswith(
            "      - name: Verify complete state bridge and sponsor continuity\n"))
        start = step.index("          state_partitions = ")
        end = step.index("          state_partition_summary = ", start)
        # Execute the actual checked-in qualification code, with no file/network
        # input or fabricated source/authorization. JSON events below are controls.
        scope = {}
        exec(compile(textwrap.dedent(step[start:end]), "<original-state-qualifier>", "exec"), scope)
        return root, raw, step, scope

    def fixture(self, scope):
        package = "github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
        groups = [
            ["TestSnapshotJournalStuckReadbackHasBoundedWriterFailure", "TestFutureStateSafety"] + scope["state_opt_in_skips"],
            ["TestPQLightProofActualCommitAndLightTransitions", "TestPQTransactionProofFutureSafety", "TestPQWalletPolicyLiveFutureSafety"],
            ["TestProductionFutureSafety"], ["TestPQLabFutureSafety"],
            ["TestPQLabDistributedFutureSafety"], ["TestPQLabLiveMaterialsFutureSafety"], ["TestPQLabSenderFutureSafety"],
            ["TestPQLabLiveMaterialsCacheBoundOriginalSetupRequestResult"],
        ]
        events = []
        for names in groups:
            events.append(dict(Package=package, Action="start"))
            for name in names:
                events.append(dict(Package=package, Test=name, Action="run"))
                skipped = name in scope["state_opt_in_skips"]
                if not skipped:
                    child = name + "/independent_original_guard"
                    events += [dict(Package=package, Test=child, Action="run"),
                               dict(Package=package, Test=child, Action="pass")]
                events.append(dict(Package=package, Test=name, Action="skip" if skipped else "pass"))
            events.append(dict(Package=package, Action="pass"))
        return events

    def test_complete_state_source_partition_is_exact_and_future_cases_cannot_escape(self):
        root, _, step, scope = self.workflow_parts()
        assert_state_math_required_workflow_contract(step)
        groups = scope["state_partitions"]
        original_exclusions = re.compile(r"^(TestProofHost|TestCometMigrationReferenceLargeCanonicalPackageBootstrapRecovery$|TestPQCurrent4WirePUBLICStrictFramesAndOSPeer$)")
        original = set()
        for file in (root / "internal/consensus").glob("*_test.go"):
            original.update(re.findall(r"(?m)^func (Test\w+)\([^)]*\*testing\.T\)", file.read_text()))
        self.assertGreater(len(original), 100, "actual original Go source inventory required")
        future = {"TestFutureSafety", "TestPQWalletPolicyFutureSafety", "TestPQTransactionProofFutureSafety",
                  "TestPQLightProofFutureSafety", "TestProductionFutureSafety", "TestPQLabFutureSafety",
                  "TestPQLabDistributedFutureSafety", "TestPQLabFinalizeTraceFutureSafety",
                  "TestPQConsensusFutureProofPublicFixture", "TestPQConsensusLightProofPublicFixtureFuture",
                  "TestPQLabLiveMaterialsCacheBoundOriginalSetupRequestResultFuture",
                  "TestPQLabSenderFutureSafety", "TestPQLabWorkloadFutureSafety", "TestPQLabCheckpointFutureSafety"}
        for name in original | future:
            selected = [g[0] for g in groups if (not g[1] or re.search(g[1], name)) and
                        (not g[2] or not re.search(g[2], name))]
            with self.subTest(name=name):
                self.assertEqual(len(selected), 0 if original_exclusions.search(name) else 1)
        self.assertEqual([g[0] for g in groups], ['state', 'proof-wallet', 'production', 'lab', 'lab-network', 'lab-live', 'lab-caller', 'large-lab'])
        for name, wanted in [('TestPQLabMultiOwnerOriginalExecutionAndBounds', 'lab-caller'),
                             ('TestPQLabSenderFutureSafety', 'lab-caller'),
                             ('TestPQLabWorkloadFutureSafety', 'lab-caller'),
                             ('TestPQLabLiveMaterialsOriginalAnchorContinuousProofAndSenderConfirm', 'lab-live'),
                             ('TestPQLabLiveMaterialsCacheBoundOriginalSetupRequestResultFuture', 'lab-live'),
                             ('TestPQLabLiveMaterialsCacheBoundOriginalSetupRequestResult', 'large-lab')]:
            self.assertIn(name, original | future)
            self.assertEqual([g[0] for g in groups if (not g[1] or re.search(g[1], name)) and
                              (not g[2] or not re.search(g[2], name))], [wanted])
        self.assertEqual(len(scope["state_opt_in_skips"]), 10)
        self.assertEqual(len(set(scope["state_opt_in_skips"])), 10)
        self.assertTrue(set(scope["state_opt_in_skips"]).issubset(original))

    def test_complete_state_actual_qualifier_rejects_partial_duplicate_child_and_foreign_streams(self):
        _, _, _, scope = self.workflow_parts()
        qualify = scope["qualify_state_partitions"]
        original = self.fixture(scope)
        result = qualify(original)
        self.assertEqual(result["groups"], [g[0] for g in scope["state_partitions"]])
        self.assertEqual(result["optInSkipped"], sorted(scope["state_opt_in_skips"]))
        self.assertEqual(result["topCount"], 21)
        self.assertEqual(result["testCount"], 32)
        bad = [[], original[:-1], original + original, original[1:], [None],
               [dict(e, Package="foreign") if i == 3 else e for i, e in enumerate(original)]]
        top = "TestFutureStateSafety"
        child = top + "/independent_original_guard"
        for name in (top, child):
            for action in ("run", "pass"):
                at = next(i for i, e in enumerate(original) if e.get("Test") == name and e["Action"] == action)
                bad += [original[:at] + original[at + 1:], original[:at] + [original[at]] + original[at:]]
            at = next(i for i, e in enumerate(original) if e.get("Test") == name and e["Action"] == "pass")
            for action in ("skip", "fail", "build-fail"):
                changed = copy.deepcopy(original);changed[at]["Action"] = action;bad.append(changed)
        # An allowed opt-in name cannot authorize skipping one of its children.
        allowed = scope["state_opt_in_skips"][0]
        at = next(i for i, e in enumerate(original) if e.get("Test") == allowed and e["Action"] == "skip")
        child_events = [dict(Package=original[0]["Package"], Test=allowed + "/child", Action=a) for a in ("run", "skip")]
        bad.append(original[:at] + child_events + original[at:])
        # Changing a name to another partition cannot be repaired by moving only
        # its PASS, or by treating one successful suffix as the complete stream.
        bad.append([dict(e, Test="TestPQLightProofMisplaced") if e.get("Test") == top else e for e in original])
        bad.append([dict(e, Test=e['Test'].replace('TestPQLabDistributedFutureSafety', 'TestPQLabFutureSafetyMisplaced')) if e.get('Test', '').startswith('TestPQLabDistributedFutureSafety') else e for e in original])
        starts = [i for i, e in enumerate(original) if e["Action"] == "start"] + [len(original)]
        parts = [original[a:b] for a, b in zip(starts, starts[1:])]
        bad.extend(parts)
        bad.append(parts[1] + parts[0] + sum(parts[2:], []))
        parent_done = next(i for i, e in enumerate(original) if e.get("Test") == top and e["Action"] == "pass")
        late_child = [dict(Package=original[0]["Package"], Test=top + "/late-child", Action=a) for a in ("run", "pass")]
        bad.append(original[:parent_done + 1] + late_child + original[parent_done + 1:])
        for index, changed in enumerate(bad):
            with self.subTest(index=index), self.assertRaises(RuntimeError):
                qualify(changed)

    def test_complete_state_contract_rejects_selection_omission_overlap_and_guard_removal(self):
        _, _, step, scope = self.workflow_parts()
        assert_state_math_required_workflow_contract(step)
        base, proof = scope["state_partitions"][:2]
        caller = next(group for group in scope["state_partitions"] if group[0] == "lab-caller")
        mutations = [
            step.replace("-run '^TestPQLab(Distributed|FinalizeTrace)'", "-run '^TestPQLabDistributed'", 1),
            step.replace('          cat "$RUNNER_TEMP/ynx-lab-network-state-tests.jsonl" >>', '          echo "$RUNNER_TEMP/ynx-lab-network-state-tests.jsonl" >>', 1),
            step.replace("-skip '^TestPQLab(Distributed|FinalizeTrace|LiveMaterials|Sender|PublicOwner|MultiOwner|OnlineSender|Checkpoint|ProofInputs|Workload)'", "-skip '^TestPQLab(LiveMaterials|Sender|PublicOwner|MultiOwner|OnlineSender|Checkpoint|ProofInputs|Workload)'", 1),
            step.replace("          required += ['TestABCIPublicTraceFullStateAndAppHashEveryHeight']\n", "", 1),
            step.replace("          required += ['TestPQHistoryPolicyCallKeepsOriginalEarlyFailure']\n", "", 1),
            step.replace("          required += ['TestPQLabEnrollmentOriginalProofsSameChain', 'TestPQLabEnrollmentOriginalLegacyFundingProof', 'TestPQLabEnrollmentCLIPublicFixture', 'TestPQLabEnrollmentLegacyCLIPublicFixture', 'TestPQLabEnrollmentOriginalDurableSameChainAndCold', 'TestPQLabEnrollmentOriginalUnknownPreservesCrashWindows', 'TestPQLabEnrollmentOriginalRequestAndResultTampering', 'TestPQLabEnrollmentOriginalPostSignCheckpointChangeUnknown', 'TestPQLabEnrollmentOriginalConfirmationSameChainAndCold', 'TestPQLabEnrollmentOriginalRejectedABCIStateSemantics']\n", "", 1),
            step.replace("-run '" + caller[1] + "'", "-run '^TestPQLabSenderMissing$'", 1),
            step.replace("-run '" + caller[1] + "'", "-run '^TestPQLab'", 1),
            step.replace("-timeout=180s -run '" + caller[1], "-timeout=181s -run '" + caller[1], 1),
            step.replace('          cat "$RUNNER_TEMP/ynx-lab-caller-state-tests.jsonl" >>', '          echo "$RUNNER_TEMP/ynx-lab-caller-state-tests.jsonl" >>', 1),
            step.replace("-skip '" + base[2] + "'", "-skip '" + base[2][:-1] + "|TestFuture)'", 1),
            step.replace("-run '" + proof[1] + "'", "-run '^TestMissing$'", 1),
            step.replace("-run '" + proof[1] + "'", "-run '^Test'", 1),
            step.replace("-timeout=180s -run '" + proof[1], "-timeout=181s -run '" + proof[1], 1),
            step.replace('          cat "$RUNNER_TEMP/ynx-proof-wallet-state-tests.jsonl" >>', '          echo "$RUNNER_TEMP/ynx-proof-wallet-state-tests.jsonl" >>', 1),
            step.replace("          state_partition_summary = qualify_state_partitions(events)\n", "          state_partition_summary = dict(suitePassed=True)\n", 1),
            step.replace("if name not in state_opt_in_skips:", "if False:", 1),
            step.replace("if name in seen or (name != top and (top not in group_seen or top in terminal)):", "if False:", 1),
            step.replace("if matches != [group_index]:", "if False:", 1),
            step.replace("if active or completed != [g[0] for g in state_partitions] or set(terminal) != seen:", "if False:", 1),
        ]
        for index, changed in enumerate(mutations):
            self.assertNotEqual(changed, step)
            with self.subTest(index=index), self.assertRaises(AssertionError):
                assert_state_math_required_workflow_contract(changed)



class CombinedValidatorKeysCIControls(unittest.TestCase):
    def parts(self):
        import textwrap
        root = Path(__file__).resolve().parents[2]
        raw = (root / ".github/workflows/resource-market-ci.yml").read_text()
        _, steps = workflow_steps(raw)
        step = next(s for s in steps if s.startswith("      - name: Verify complete state bridge and sponsor continuity\n"))
        start = step.index("          combined_validator_keys_required = ")
        end = step.index("          combined_validator_keys_passed = ", start)
        scope = {}
        exec(compile(textwrap.dedent(step[start:end]), "actual-combined-validator-collector", "exec"), scope)
        return root, step, scope

    def test_exact_combined_validator_source_calls_keep_original_groups_and_cold_owner(self):
        root, step, scope = self.parts()
        assert_state_math_required_workflow_contract(step)
        for name in scope['combined_validator_keys_required']:
            source = (root / 'internal/chain/consensus_migration_detach_validator_keys_test.go').read_text()
            self.assertEqual(len(re.findall(r'^func ' + name + r'\(t \*testing.T\)', source, re.M)), 1)
        owner = 'TestCombinedValidatedMigrationPrivateOwnerMatchesTwoPassBoundary'
        source = (root / 'internal/consensus/validated_migration_validator_keys_test.go').read_text()
        self.assertEqual(len(re.findall(r'^func ' + owner + r'\(t \*testing.T\)', source, re.M)), 1)
        mutations = [step.replace('|TestCombinedDetachedValidatorKeys)', ')', 1),
                     step.replace('TestCombinedDetachedValidatorKeys)', 'TestCombinedDetachedValidatorKeysMissing)', 1),
                     step.replace("required += ['" + owner + "']", "required += []", 1),
                     step.replace("combined_validator_keys_passed = qualify_combined_validator_keys(events)", "combined_validator_keys_passed = combined_validator_keys_required", 1),
                     step.replace("if len(runs) != 1 or outcomes != ['pass']:", "if False:", 1)]
        for changed in mutations:
            self.assertNotEqual(changed, step)
            with self.assertRaises(AssertionError):assert_state_math_required_workflow_contract(changed)

    def test_actual_combined_validator_collector_refuses_partial_duplicate_foreign_child_fail_skip(self):
        _, _, scope = self.parts()
        package = 'github.com/JiahaoAlbus/YNX-Chain/internal/chain'
        names = scope['combined_validator_keys_required']
        rows = [dict(Action=a, Package=package, Test=n) for n in names for a in ('run','pass')]
        rows += [dict(Action='pass', Package=package)]
        self.assertEqual(scope['qualify_combined_validator_keys'](rows), names)
        bad = [[], rows[:-1], rows + [rows[-1]], rows + [dict(Action='pass', Package='foreign')]]
        for name in names:
            bad += [[e for e in rows if e.get('Test') != name],
                    rows + [dict(Action='run', Package=package, Test=name)],
                    rows + [dict(Action='pass', Package=package, Test=name)]]
            for action in ('fail','skip','build-fail'):
                bad.append(rows + [dict(Action=action, Package=package, Test=name+'/child')])
        for i, events in enumerate(bad):
            with self.subTest(index=i), self.assertRaises(RuntimeError):scope['qualify_combined_validator_keys'](events)



class LiveColdOwnerCIControls(unittest.TestCase):
    def parts(self):
        controls = CompleteStatePartitionControls()
        root, raw, step, scope = controls.workflow_parts()
        events = controls.fixture(scope)
        package = 'github.com/JiahaoAlbus/YNX-Chain/internal/consensus'
        lab_start = [i for i, event in enumerate(events) if event['Action'] == 'start'][3] + 1
        owner_events = []
        for name in scope['live_cold_owner_required']:
            owner_events += [dict(Package=package, Test=name, Action='run'),
                             dict(Package=package, Test=name+'/original_guard', Action='run'),
                             dict(Package=package, Test=name+'/original_guard', Action='pass'),
                             dict(Package=package, Test=name, Action='pass')]
        return root, step, scope, events[:lab_start] + owner_events + events[lab_start:]

    def test_live_cold_owner_uses_existing_lab_union_and_exact_source_tops(self):
        root, step, scope, events = self.parts()
        assert_state_math_required_workflow_contract(step)
        source = (root/'internal/consensus/pq_lab_live_cold_bootstrap_test.go').read_text()
        for name in scope['live_cold_owner_required']:
            self.assertEqual(len(re.findall(r'^func '+name+r'\(t \*testing.T\)', source, re.M)), 1)
            groups = [g[0] for g in scope['state_partitions'] if (not g[1] or re.search(g[1], name)) and (not g[2] or not re.search(g[2], name))]
            self.assertEqual(groups, ['lab'])
        self.assertEqual(scope['qualify_live_cold_owner'](events), scope['live_cold_owner_required'])
        mutations = [step.replace('live_cold_owner_passed = qualify_live_cold_owner(events)', 'live_cold_owner_passed = live_cold_owner_required', 1),
                     step.replace('    qualify_state_partitions(events)\n', '    pass\n', 1),
                     step.replace('YNX_LIVE_COLD_OWNER_TESTS ', 'YNX_LIVE_COLD_OWNER_TESTS_MISSING ', 1),
                     step.replace('required += '+repr(scope['live_cold_owner_required']), 'required += []', 1),
                     step.replace(scope['live_cold_owner_required'][0], scope['live_cold_owner_required'][0]+'Renamed', 1)]
        for changed in mutations:
            self.assertNotEqual(changed, step)
            with self.assertRaises(AssertionError):assert_state_math_required_workflow_contract(changed)

    def test_live_cold_owner_collector_refuses_missing_duplicate_child_skip_and_partial_packages(self):
        _, _, scope, events = self.parts()
        qualify = scope['qualify_live_cold_owner']
        package = events[0]['Package']
        bad = [[], events[1:], events[:-1], events+events,
               [e for e in events if not (e['Action']=='pass' and 'Test' not in e)],
               events+[dict(Package=package, Action='pass')]]
        for name in scope['live_cold_owner_required']:
            bad += [[e for e in events if not e.get('Test','').startswith(name)],
                    [dict(e, Test=e['Test'].replace(name,name+'Renamed',1)) if e.get('Test','').startswith(name) else e for e in events]]
            for test in (name, name+'/original_guard'):
                for action in ('run','pass'):
                    at=next(i for i,e in enumerate(events) if e.get('Test')==test and e['Action']==action)
                    bad += [events[:at]+events[at+1:],events[:at]+[events[at]]+events[at:]]
                at=next(i for i,e in enumerate(events) if e.get('Test')==test and e['Action']=='pass')
                for action in ('fail','skip','build-fail'):
                    changed=copy.deepcopy(events);changed[at]['Action']=action;bad.append(changed)
                changed=copy.deepcopy(events);changed[at]['Package']='foreign';bad.append(changed)
        for index, changed in enumerate(bad):
            with self.subTest(index=index), self.assertRaises(RuntimeError):qualify(changed)



PUBLIC_TEST_STREAM_RETENTION_STEPS = "      - name: Retain exact public test streams and same-job source identity\n        if: ${{ !cancelled() && !(inputs.consensus_remote_e2e_retained_history || inputs.consensus_fresh_paired_business) }}\n        run: |\n          python3 -B - <<'PYCI'\n          import hashlib, json, os, re, stat, subprocess\n          from pathlib import Path\n\n          PUBLIC_STREAM_NAMES = ('ynx-native-history-chain-tests.jsonl', 'ynx-initial-cache-state-tests.jsonl', 'ynx-current4-wire-tests.jsonl', 'ynx-lab-callee-tests.jsonl', 'ynx-production-entrypoint-tests.jsonl')\n          PUBLIC_STREAM_SOURCE_NAMES = ('.github/workflows/resource-market-ci.yml', 'scripts/ops/test_validate_pq_remote_normal_ci.py')\n\n          def file_identity(info):\n              return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)\n\n          def retain_public_streams(originals, output, identity, source_files, source_errors):\n              output.mkdir(mode=0o700)\n              files, errors = [], list(source_errors)\n              for name in PUBLIC_STREAM_NAMES:\n                  source, target = originals / name, output / name\n                  record = dict(path=name, status='missing')\n                  fd = None\n                  try:\n                      fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)\n                      before = os.fstat(fd)\n                      if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1:\n                          raise RuntimeError('nonregular or aliased original stream')\n                      digest, length = hashlib.sha256(), 0\n                      with target.open('xb') as destination:\n                          os.chmod(target, 0o600)\n                          while True:\n                              chunk = os.read(fd, 1 << 20)\n                              if not chunk:\n                                  break\n                              destination.write(chunk)\n                              digest.update(chunk)\n                              length += len(chunk)\n                          destination.flush()\n                          os.fsync(destination.fileno())\n                      after, current = os.fstat(fd), os.lstat(source)\n                      if file_identity(before) != file_identity(after) or file_identity(after) != file_identity(current) or length != before.st_size:\n                          raise RuntimeError('original stream changed during capture')\n                      with target.open('rb') as captured:\n                          copied_sha = hashlib.file_digest(captured, 'sha256').hexdigest()\n                      if target.stat().st_size != length or copied_sha != digest.hexdigest():\n                          raise RuntimeError('captured public stream differs from original bytes')\n                      record = dict(path=name, status='captured', bytes=length, sha256=copied_sha)\n                  except FileNotFoundError:\n                      errors.append(name + ':missing')\n                  except (OSError, RuntimeError) as error:\n                      record['status'] = 'refused'\n                      record['reason'] = type(error).__name__\n                      errors.append(name + ':refused')\n                  finally:\n                      if fd is not None:\n                          try:\n                              os.close(fd)\n                          except OSError:\n                              record['status'] = 'refused'\n                              record['reason'] = 'close-error'\n                              errors.append(name + ':close-error')\n                  files.append(record)\n              metadata = dict(version='YNX-FOCUSED-PUBLIC-TEST-STREAMS/v2', **identity, sourceFiles=source_files,\n                              files=files, captureComplete=not errors, errors=errors,\n                              testQualification='not-evaluated', nativeGrant=False, nodeStartAuthorized=False, publicDeployment=False)\n              with (output / 'SOURCE.json').open('x') as destination:\n                  json.dump(metadata, destination, sort_keys=True, separators=(',', ':'))\n                  destination.write('\\n')\n                  destination.flush()\n                  os.fsync(destination.fileno())\n              if errors:\n                  raise RuntimeError('original public streams or source identity missing/refused; retained SOURCE.json records first cause')\n              return metadata\n\n          def original_source_identity(workspace):\n              errors, source_files = [], {}\n              def git(*args):\n                  try:\n                      return subprocess.check_output(['git', *args], cwd=workspace, text=True, stderr=subprocess.PIPE).strip()\n                  except subprocess.CalledProcessError:\n                      errors.append('git:' + args[0])\n                      return None\n              identity = dict(commit=git('rev-parse', 'HEAD'), sourceTree=git('rev-parse', 'HEAD^{tree}'),\n                              cometForkTree=git('rev-parse', 'HEAD:third_party/cometbft'),\n                              repository=os.environ.get('GITHUB_REPOSITORY'), runId=os.environ.get('GITHUB_RUN_ID'),\n                              runAttempt=os.environ.get('GITHUB_RUN_ATTEMPT'), job=os.environ.get('GITHUB_JOB'))\n              if identity['commit'] != os.environ.get('GITHUB_SHA') or any(not isinstance(identity[key], str) or not re.fullmatch(r'[0-9a-f]{40}', identity[key]) for key in ('commit', 'sourceTree', 'cometForkTree')):\n                  errors.append('source-identity')\n              if identity['repository'] != 'JiahaoAlbus/YNX-Chain' or identity['job'] != 'focused-go' or any(not isinstance(identity[key], str) or not re.fullmatch(r'[1-9][0-9]*', identity[key]) for key in ('runId', 'runAttempt')):\n                  errors.append('job-identity')\n              for name in PUBLIC_STREAM_SOURCE_NAMES:\n                  try:\n                      actual = (workspace / name).read_bytes()\n                      original = subprocess.check_output(['git', 'show', 'HEAD:' + name], cwd=workspace, stderr=subprocess.PIPE)\n                      if actual != original:\n                          raise RuntimeError('original CI source bytes changed')\n                      source_files[name] = dict(bytes=len(actual), sha256=hashlib.sha256(actual).hexdigest(), gitBlob=git('rev-parse', 'HEAD:' + name))\n                  except (OSError, RuntimeError, subprocess.CalledProcessError):\n                      source_files[name] = dict(status='missing-or-changed')\n                      errors.append('source-file:' + name)\n              return identity, source_files, errors\n\n          workspace = Path(os.environ['GITHUB_WORKSPACE'])\n          originals = Path(os.environ['RUNNER_TEMP'])\n          identity, source_files, source_errors = original_source_identity(workspace)\n          retain_public_streams(originals, originals / 'ynx-focused-public-test-streams', identity, source_files, source_errors)\n          PYCI\n      - name: Upload only original focused public test streams\n        if: ${{ !cancelled() && !(inputs.consensus_remote_e2e_retained_history || inputs.consensus_fresh_paired_business) }}\n        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02\n        with:\n          name: ynx-focused-public-test-streams-${{ github.sha }}-${{ github.run_id }}-${{ github.run_attempt }}\n          path: |\n            ${{ runner.temp }}/ynx-focused-public-test-streams/SOURCE.json\n            ${{ runner.temp }}/ynx-focused-public-test-streams/ynx-native-history-chain-tests.jsonl\n            ${{ runner.temp }}/ynx-focused-public-test-streams/ynx-initial-cache-state-tests.jsonl\n            ${{ runner.temp }}/ynx-focused-public-test-streams/ynx-current4-wire-tests.jsonl\n            ${{ runner.temp }}/ynx-focused-public-test-streams/ynx-lab-callee-tests.jsonl\n            ${{ runner.temp }}/ynx-focused-public-test-streams/ynx-production-entrypoint-tests.jsonl\n          if-no-files-found: error\n          compression-level: 6\n          retention-days: 7\n"


def assert_public_owner_cli_workflow_contract(step):
    command = "          if ! go test -json -p 1 -count=1 -timeout=90s -run '^TestPQLab(SenderPUBLIC|CalleeElapsedPUBLIC|CheckpointCacheFallback|PublicOwnerFailureDiagnostic)' ./cmd/ynx-consensus-pq-lab > \"$RUNNER_TEMP/ynx-lab-callee-tests.jsonl\"; then\n"
    if step.count(command) != 1 or step.count('go test ') != 1 or '        timeout-minutes: 3\n' not in step:
        raise AssertionError('original single bounded lab CLI call must remain')
    for block in (PUBLIC_OWNER_CLI_ORIGINAL_REQUIRED, PUBLIC_OWNER_CLI_BLOCK):
        if step.count(''.join('          '+line+'\n' for line in block.splitlines())) != 1:
            raise AssertionError('all old lab cases and exact seven owner CLI cases must remain qualified')
    if step.count("          print('YNX_LAB_CALLEE_TESTS '") != 1:
        raise AssertionError('original lab evidence marker must remain')


class PublicOwnerSessionCIControls(unittest.TestCase):
    def core(self):
        controls=CompleteStatePartitionControls()
        root,raw,step,scope=controls.workflow_parts();events=controls.fixture(scope)
        package='github.com/JiahaoAlbus/YNX-Chain/internal/consensus'
        at=[i for i,e in enumerate(events) if e['Action']=='start'][6]+1
        rows=[]
        for name in scope['public_owner_core_required']:
            rows += [dict(Package=package,Test=n,Action=a) for n,a in ((name,'run'),(name+'/original','run'),(name+'/original','pass'),(name,'pass'))]
        return root,step,scope,events[:at]+rows+events[at:]

    def cli(self):
        import textwrap
        root=Path(__file__).resolve().parents[2]
        _,steps=workflow_steps((root/'.github/workflows/resource-market-ci.yml').read_text())
        step=next(s for s in steps if s.startswith('      - name: Exercise original lab callee readiness and actual cold costs\n'))
        start=step.index('          required = ');end=step.index('          public_owner_cli_passed = ',start)
        scope={};exec(compile(textwrap.dedent(step[start:end]),'actual-public-owner-cli-collector','exec'),scope)
        package='github.com/JiahaoAlbus/YNX-Chain/cmd/ynx-consensus-pq-lab'
        events=[dict(Package=package,Action='start')]
        for name in scope['required']:
            events += [dict(Package=package,Test=n,Action=a) for n,a in ((name,'run'),(name+'/original','run'),(name+'/original','pass'),(name,'pass'))]
        events.append(dict(Package=package,Action='pass'))
        return root,step,scope,events

    def reject_variants(self,scope,events,qualifier,names):
        bad=[[],events[1:],events[:-1],events+events,[dict(e,Package='foreign') if i==1 else e for i,e in enumerate(events)]]
        for name in names:
            bad += [[e for e in events if not e.get('Test','').startswith(name)],
                    [dict(e,Test=e['Test'].replace(name,name+'Renamed',1)) if e.get('Test','').startswith(name) else e for e in events]]
            for test in (name,name+'/original'):
                for action in ('run','pass'):
                    at=next(i for i,e in enumerate(events) if e.get('Test')==test and e['Action']==action)
                    bad += [events[:at]+events[at+1:],events[:at]+[events[at]]+events[at:]]
                at=next(i for i,e in enumerate(events) if e.get('Test')==test and e['Action']=='pass')
                for action in ('skip','fail','build-fail'):
                    v=copy.deepcopy(events);v[at]['Action']=action;bad.append(v)
        for i,v in enumerate(bad):
            with self.subTest(index=i),self.assertRaises(RuntimeError):scope[qualifier](v)

    def test_public_owner_core_exact_source_and_original_lab_call(self):
        root,step,scope,events=self.core();assert_state_math_required_workflow_contract(step)
        sources=[root/'internal/consensus/pq_lab_sender_source_stats_test.go',root/'internal/consensus/pq_lab_public_owner_session_test.go']
        source='\n'.join(p.read_text() for p in sources)
        for name in scope['public_owner_core_required']:
            self.assertEqual(len(re.findall(r'^func '+name+r'\(t \*testing.T\)',source,re.M)),1)
        self.assertEqual(scope['qualify_public_owner_core'](events),scope['public_owner_core_required'])
        for changed in (step.replace('public_owner_core_passed = qualify_public_owner_core(events)','public_owner_core_passed = public_owner_core_required',1),step.replace("required += "+repr(scope['public_owner_core_required']), 'required += []',1)):
            with self.assertRaises(AssertionError):assert_state_math_required_workflow_contract(changed)

    def test_public_owner_core_rejects_partial_duplicate_or_failed_child(self):
        _,_,scope,events=self.core()
        self.reject_variants(scope,events,'qualify_public_owner_core',scope['public_owner_core_required'])

    def test_public_owner_cli_exact_source_keeps_old_seven_and_single_90_second_call(self):
        root,step,scope,events=self.cli();assert_public_owner_cli_workflow_contract(step)
        self.assertEqual(len(scope['required']),14)
        source='\n'.join((root/'cmd/ynx-consensus-pq-lab'/name).read_text() for name in ('public_owner_session_test.go', 'public_owner_prepare_test.go', 'public_owner_ready_prepare_test.go', 'public_owner_diagnostics_test.go'))
        for name in scope['public_owner_cli_required']:
            self.assertEqual(len(re.findall(r'^func '+name+r'\(t \*testing.T\)',source,re.M)),1)
        self.assertEqual(scope['qualify_public_owner_cli'](events),scope['public_owner_cli_required'])
        mutations=[step.replace('-timeout=90s','-timeout=91s',1),step.replace('TestPQLab(SenderPUBLIC|','TestPQLab(MissingPUBLIC|',1),step.replace('public_owner_cli_passed = qualify_public_owner_cli(events)','public_owner_cli_passed = public_owner_cli_required',1),step.replace(scope['required'][0],'OldCaseOmitted',1)]
        for changed in mutations:
            with self.assertRaises(AssertionError):assert_public_owner_cli_workflow_contract(changed)

    def test_public_owner_cli_rejects_missing_duplicate_foreign_child_skip_and_build_failure(self):
        _,_,scope,events=self.cli()
        self.reject_variants(scope,events,'qualify_public_owner_cli',scope['required'])
        package=events[0]['Package'];notice=dict(Action='build-output',ImportPath=package+'.test',Output='original compiler diagnostic\n')
        self.assertEqual(scope['qualify_public_owner_cli']([notice]+events),scope['public_owner_cli_required'])
        for changed in (events+[notice],[dict(notice,ImportPath='foreign')]+events,[dict(notice,Action='build-fail')]+events, events[1:2]+events[:1]+events[2:], events[:1]+events[-1:]+events[1:-1]):
            with self.assertRaises(RuntimeError):scope['qualify_public_owner_cli'](changed)



def assert_public_stream_retention_workflow_contract(raw):
    _, steps = workflow_steps(raw)
    names = ('Retain exact public test streams and same-job source identity', 'Upload only original focused public test streams')
    found = [step for step in steps if any(step.startswith('      - name: '+name+'\n') for name in names)]
    if len(found) != 2 or ''.join(found) != PUBLIC_TEST_STREAM_RETENTION_STEPS:
        raise AssertionError('exact five public byte streams and same-job source capture/upload required')
    prior = next(i for i, step in enumerate(steps) if step.startswith('      - name: Verify operator checkpoint format and original read-lock admission\n'))
    indices = [steps.index(step) for step in found]
    if indices != [prior+1, prior+2]:
        raise AssertionError('public capture must follow ordinary execution and precede optional node windows')


class PublicTestStreamRetentionControls(unittest.TestCase):
    def parts(self):
        import textwrap
        root=Path(__file__).resolve().parents[2]
        raw=(root/'.github/workflows/resource-market-ci.yml').read_text()
        _,steps=workflow_steps(raw)
        step=next(s for s in steps if s.startswith('      - name: Retain exact public test streams and same-job source identity\n'))
        start=step.index('          import hashlib, json, os, re, stat, subprocess\n')
        end=step.index("          workspace = Path(os.environ['GITHUB_WORKSPACE'])\n",start)
        scope={};exec(compile(textwrap.dedent(step[start:end]),'actual-public-test-stream-retention','exec'),scope)
        return raw,scope

    def test_public_streams_have_exact_original_paths_source_and_failure_retention(self):
        raw,_=self.parts();assert_public_stream_retention_workflow_contract(raw)
        block=PUBLIC_TEST_STREAM_RETENTION_STEPS
        changes=[block.replace('!cancelled()', 'success()',1),block.replace('retention-days: 7','retention-days: 8',1),block.replace('compression-level: 6','compression-level: 0',1),block.replace('if-no-files-found: error','if-no-files-found: warn',1),block.replace('/ynx-current4-wire-tests.jsonl','/*',1),block.replace("git('rev-parse', 'HEAD^{tree}')","os.environ.get('SOURCE_TREE')",1),block.replace('testQualification=\'not-evaluated\'','testQualification=\'pass\'',1),block.replace('source_errors)','[])',1),block.replace('os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK','os.O_RDONLY',1)]
        for changed in changes:
            self.assertNotEqual(block,changed)
            with self.assertRaises(AssertionError):assert_public_stream_retention_workflow_contract(raw.replace(block,changed,1))
        with self.assertRaises(AssertionError):assert_public_stream_retention_workflow_contract(raw.replace(block,block+block,1))

    def fixture(self,scope,root):
        originals=root/'originals';originals.mkdir()
        raw={name:('original stdout, not a manufactured JSON success: '+name+'\n').encode()+b'\x00\xff' for name in scope['PUBLIC_STREAM_NAMES']}
        for name,data in raw.items():(originals/name).write_bytes(data)
        (originals/'private-key').write_bytes(b'NEVER-UPLOAD')
        return originals,raw

    def test_actual_capture_keeps_each_original_byte_and_source_pin_without_claiming_tests_passed(self):
        import tempfile,hashlib
        _,scope=self.parts()
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);originals,raw=self.fixture(scope,root);output=root/'public'
            identity=dict(commit='a'*40,sourceTree='b'*40,cometForkTree='c'*40,repository='synthetic-control',runId='1',runAttempt='1',job='focused-go')
            source_files={'example-source':dict(bytes=3,sha256=hashlib.sha256(b'abc').hexdigest())}
            result=scope['retain_public_streams'](originals,output,identity,source_files,[])
            self.assertEqual({f.name for f in output.iterdir()},set(raw)|{'SOURCE.json'})
            self.assertTrue(result['captureComplete']);self.assertEqual(result['testQualification'],'not-evaluated')
            self.assertFalse(result['nativeGrant']);self.assertEqual(result['sourceFiles'],source_files)
            for item in result['files']:
                self.assertEqual(item,dict(path=item['path'],status='captured',bytes=len(raw[item['path']]),sha256=hashlib.sha256(raw[item['path']]).hexdigest()))
                self.assertEqual((output/item['path']).read_bytes(),raw[item['path']]);self.assertEqual((originals/item['path']).read_bytes(),raw[item['path']])
            self.assertNotIn(b'NEVER-UPLOAD',(output/'SOURCE.json').read_bytes())
            before=(output/'SOURCE.json').read_bytes()
            with self.assertRaises(FileExistsError):scope['retain_public_streams'](originals,output,identity,source_files,[])
            self.assertEqual(before,(output/'SOURCE.json').read_bytes())

    def test_missing_unsafe_or_changing_originals_preserve_real_failure_not_empty_success(self):
        import tempfile,os
        _,scope=self.parts()
        for mode in ('missing','symlink','source-mismatch','changing','close-error'):
            with self.subTest(mode=mode),tempfile.TemporaryDirectory() as directory:
                root=Path(directory);originals,raw=self.fixture(scope,root);output=root/'public';name=scope['PUBLIC_STREAM_NAMES'][0];target=originals/name
                errors=[]
                if mode=='missing':target.unlink()
                if mode=='symlink':target.unlink();target.symlink_to(originals/'private-key')
                if mode=='source-mismatch':errors=['source-identity']
                original_read=os.read;changed=False
                def read(fd,n):
                    nonlocal changed
                    result=original_read(fd,n)
                    if mode=='changing' and result and not changed:
                        with target.open('ab') as f:f.write(b'changed-after-read')
                        changed=True
                    return result
                original_close=os.close;close_failed=False
                def close(fd):
                    nonlocal close_failed
                    original_close(fd)
                    if mode=='close-error' and not close_failed:
                        close_failed=True
                        raise OSError('controlled close first cause')
                with patch.object(scope['os'],'read',read),patch.object(scope['os'],'close',close),self.assertRaises(RuntimeError):scope['retain_public_streams'](originals,output,dict(commit='a'*40),{},errors)
                metadata=json.loads((output/'SOURCE.json').read_text());self.assertFalse(metadata['captureComplete']);self.assertTrue(metadata['errors']);self.assertEqual(metadata['testQualification'],'not-evaluated')
                if mode in ('missing','symlink'):
                    self.assertFalse((output/name).exists());self.assertNotIn('sha256',metadata['files'][0]);self.assertNotIn('bytes',metadata['files'][0])
                for other in scope['PUBLIC_STREAM_NAMES'][1:]:self.assertEqual((output/other).read_bytes(),raw[other])
                self.assertNotIn(b'NEVER-UPLOAD',(output/'SOURCE.json').read_bytes())



    def test_source_identity_uses_original_git_bytes_and_actual_job_not_caller_claims(self):
        import tempfile,subprocess,hashlib
        _,scope=self.parts()
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            originals={name:('fixed public source '+name+'\n').encode() for name in scope['PUBLIC_STREAM_SOURCE_NAMES']}
            for name,data in originals.items():
                path=root/name;path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(data)
            env=dict(GITHUB_SHA='a'*40,GITHUB_REPOSITORY='JiahaoAlbus/YNX-Chain',GITHUB_RUN_ID='12',GITHUB_RUN_ATTEMPT='1',GITHUB_JOB='focused-go')
            def git(argv,**kw):
                self.assertEqual(kw['cwd'],root)
                if argv==['git','rev-parse','HEAD']:return 'a'*40+'\n'
                if argv==['git','rev-parse','HEAD^{tree}']:return 'b'*40+'\n'
                if argv==['git','rev-parse','HEAD:third_party/cometbft']:return 'c'*40+'\n'
                for name,data in originals.items():
                    if argv==['git','show','HEAD:'+name]:return data
                    if argv==['git','rev-parse','HEAD:'+name]:return 'd'*40+'\n'
                self.fail('unexpected identity subprocess: '+repr(argv))
            with patch.dict(scope['os'].environ,env,clear=True),patch.object(scope['subprocess'],'check_output',git):
                identity,pins,errors=scope['original_source_identity'](root)
                self.assertEqual(errors,[]);self.assertEqual(identity,dict(commit='a'*40,sourceTree='b'*40,cometForkTree='c'*40,repository=env['GITHUB_REPOSITORY'],runId='12',runAttempt='1',job='focused-go'))
                for name,data in originals.items():self.assertEqual(pins[name],dict(bytes=len(data),sha256=hashlib.sha256(data).hexdigest(),gitBlob='d'*40))
                for key,value in [('GITHUB_SHA','f'*40),('GITHUB_JOB','other'),('GITHUB_RUN_ATTEMPT','0')]:
                    with patch.dict(scope['os'].environ,{key:value}):self.assertTrue(scope['original_source_identity'](root)[2])
                name=next(iter(originals));path=root/name;path.write_bytes(b'changed source')
                _,pins,errors=scope['original_source_identity'](root)
                self.assertIn('source-file:'+name,errors);self.assertEqual(pins[name],dict(status='missing-or-changed'))
                path.unlink();self.assertTrue(scope['original_source_identity'](root)[2])




class SenderParentPersistenceCIControls(unittest.TestCase):
    def actual(self):
        root, raw, step, scope = CompleteStatePartitionControls().workflow_parts()
        events = CompleteStatePartitionControls().fixture(scope)
        package = 'github.com/JiahaoAlbus/YNX-Chain/internal/consensus'
        starts = [i for i, event in enumerate(events) if event['Action'] == 'start']
        rows = {3: [], 6: []}
        for name in scope['sender_parent_persistence_required']:
            group = 3 if name == 'TestPQLabNetworkPUBLICFreshRootParentPersistence' else 6
            rows[group] += [dict(Package=package, Test=test, Action=action) for test, action in
                           ((name, 'run'), (name+'/original', 'run'), (name+'/original', 'pass'), (name, 'pass'))]
        for group in (6, 3):
            at = starts[group] + 1
            events = events[:at] + rows[group] + events[at:]
        return root, raw, step, scope, events

    def test_sender_parent_persistence_exact_sources_and_unchanged_original_lab_selector(self):
        root, raw, step, scope, events = self.actual()
        assert_state_math_required_workflow_contract(step)
        assert_public_stream_retention_workflow_contract(raw)
        expected = ['TestPQLabSenderPUBLICOperationParentPersistenceBarrier', 'TestPQLabSenderPUBLICOperationParentFailurePreservesUnknown', 'TestPQLabSenderPUBLICPersistenceRolesKeepOriginalWrites', 'TestPQLabSenderPUBLICWorkloadPublicationAncestorBarriers', 'TestPQLabNetworkPUBLICFreshRootParentPersistence']
        self.assertEqual(scope['sender_parent_persistence_required'], expected)
        self.assertEqual(scope['qualify_sender_parent_persistence'](events), expected)
        source = '\n'.join((root/'internal/consensus'/name).read_text() for name in
                          ('pq_lab_sender_parent_sync_test.go', 'pq_lab_sender_persistence_metrics_test.go'))
        for name in expected:
            self.assertEqual(len(re.findall(r'^func '+name+r'\(t \*testing.T\)', source, re.M)), 1)
            expected_group = 'lab' if name == 'TestPQLabNetworkPUBLICFreshRootParentPersistence' else 'lab-caller'
            self.assertEqual([partition for partition, run, skip in scope['state_partitions']
                              if (not run or re.search(run, name)) and (not skip or not re.search(skip, name))], [expected_group])
        self.assertEqual(step.count('go test -json -p 1 -count=1 -timeout=180s '), 9)

    def test_sender_parent_persistence_refuses_partial_duplicate_rename_and_child_failure(self):
        _, _, _, scope, events = self.actual()
        PublicOwnerSessionCIControls().reject_variants(scope, events,
            'qualify_sender_parent_persistence', scope['sender_parent_persistence_required'])
        # A successful earlier group cannot replace the original lab package.
        missing_lab = [e for e in events if not e.get('Test', '').startswith('TestPQLabSenderPUBLICOperationParentPersistenceBarrier')]
        with self.assertRaises(RuntimeError): scope['qualify_sender_parent_persistence'](missing_lab)
        starts = [i for i, e in enumerate(events) if e['Action'] == 'start']
        for broken in (events[:starts[3]], events[starts[3]:starts[4]],
                       events[:starts[4]], events+events, events[:starts[3]]+events[starts[4]:]):
            with self.assertRaises(RuntimeError): scope['qualify_sender_parent_persistence'](broken)

    def test_sender_parent_persistence_mandatory_collector_cannot_be_detached_or_skipped(self):
        _, _, step, scope, _ = self.actual()
        mutations = [step.replace('sender_parent_persistence_passed = qualify_sender_parent_persistence(events)',
                                  'sender_parent_persistence_passed = sender_parent_persistence_required', 1),
                     step.replace('required += '+repr(scope['sender_parent_persistence_required']), 'required += []', 1),
                     step.replace('YNX_SENDER_PARENT_PERSISTENCE_TESTS', 'UNQUALIFIED', 1)]
        for name in scope['sender_parent_persistence_required']:
            mutations.append(step.replace(name, name+'Renamed', 1))
        for changed in mutations:
            with self.assertRaises(AssertionError): assert_state_math_required_workflow_contract(changed)




NORMAL_SOURCE_PARENT_REQUIRED = ['TestPQNormalStartupSeparateProcessAndScopePUBLIC', 'TestPQNormalStartupOriginalRootEmptyAndCustodyPUBLIC', 'TestPQNormalStartupProfileCurrentAndWorkerDrainPUBLIC', 'TestPQNormalStartupFreshBrokerPUBLIC']
NORMAL_SOURCE_CMD_REQUIRED = ['TestObserverCLINormalOriginalSourcePartialWithoutStart']


def normal_source_ci_parts():
    import ast, textwrap
    root = Path(__file__).resolve().parents[2]
    raw = (root / '.github/workflows/resource-market-ci.yml').read_text()
    spec = importlib.util.spec_from_file_location('normal_source_current4_controls', root / 'scripts/ops/test_validate_pq_current4_ci.py')
    current4 = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(current4)
    body = current4.step(raw, 'Compile production entry points')
    programs = re.findall(r"(?ms)^          python3 -B - <<'PY'\n(.*?)^          PY\n", body)
    selected = [textwrap.dedent(p) for p in programs if 'YNX_PQ_NORMAL_SOURCE_CLI_TESTS' in p]
    if len(selected) != 1:
        raise AssertionError('one normal Source command collector in original invocation required')
    tree = ast.parse(selected[0])
    nodes = [node for node in tree.body if (isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == 'normal_source_cmd_required' for t in node.targets)) or (isinstance(node, ast.FunctionDef) and node.name == 'qualify_normal_source_cmd')]
    if len(nodes) != 2:
        raise AssertionError('exact required list and actual command qualifier required')
    scope = {}
    exec(compile(ast.Module(body=nodes, type_ignores=[]), 'actual-normal-source-command-collector', 'exec'), scope)
    return root, raw, current4, body, selected[0], scope


def assert_normal_source_ci_contract(raw):
    import ast
    root, _, current4, _, _, _ = normal_source_ci_parts()
    current4.assert_contract(raw)
    if current4.NORMAL_SOURCE_PARENT_REQUIRED != NORMAL_SOURCE_PARENT_REQUIRED or len(current4.STREAM_REQUIRED) != 20:
        raise AssertionError('original sixteen and four normal Source tops required')
    tagged = current4.collector(raw)
    lists = [ast.literal_eval(n.value) for n in ast.parse(tagged).body if isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id == 'normal_source_parent_required' for t in n.targets)]
    if lists != [NORMAL_SOURCE_PARENT_REQUIRED] or tagged.count("print('YNX_PQ_NORMAL_SOURCE_PARENT_TESTS '") != 1:
        raise AssertionError('independent exact normal Source DATA list required')
    if "event['Test'].split('/')[0] in source_parent_required + normal_source_parent_required}" not in tagged:
        raise AssertionError('normal Source observed children must retain strict closure')
    body = current4.step(raw, 'Compile production entry points')
    command = '          if ! CGO_ENABLED=1 go test -json -p 1 -count=1 -timeout=90s ./cmd/ynx-abci ./cmd/ynx-comet ./cmd/ynx-consensus-keycheck ./cmd/ynx-consensus-pq-key-init ./cmd/ynx-consensus-pq-remote-signer ./cmd/ynx-consensus-proof-verify > "$RUNNER_TEMP/ynx-production-entrypoint-tests.jsonl"; then\n'
    if body.count(command) != 1 or raw.count(command) != 1:
        raise AssertionError('same complete production command call must use cgo once at original 90s')
    required = "normal_source_cmd_required = " + repr(NORMAL_SOURCE_CMD_REQUIRED)
    for text in (required, 'normal_source_cmd_passed = qualify_normal_source_cmd(events)', "print('YNX_PQ_NORMAL_SOURCE_CLI_TESTS '"):
        if body.count(text) != 1:
            raise AssertionError('normal Source CLI actual qualification cannot be detached')
    for event in ('push', 'pull_request'):
        block = re.findall(r'(?ms)^  ' + event + r':\n(.*?)(?=^  [a-z_]+:\n|\Z)', raw)
        if len(block) != 1 or any(block[0].count("      - '" + p + "'\n") != 1 for p in ('packages/wallet-auth/go/sourceparentprofile/**', 'packages/wallet-auth/native/source-parent/**')):
            raise AssertionError('both original Go/native source prefixes must trigger same CI')
    assert_public_stream_retention_workflow_contract(raw)
    if "version='YNX-FOCUSED-PUBLIC-TEST-STREAMS/v2'" not in raw:
        raise AssertionError('five-stream source uses its explicit closed version')


class NormalSourceParentCIControls(unittest.TestCase):
    def test_normal_source_uses_original_calls_exact20_and_actual_source_names(self):
        root, raw, current4, _, _, scope = normal_source_ci_parts()
        assert_normal_source_ci_contract(raw)
        self.assertEqual(scope['normal_source_cmd_required'], NORMAL_SOURCE_CMD_REQUIRED)
        for directory, names in [('internal/consensus', NORMAL_SOURCE_PARENT_REQUIRED), ('cmd/ynx-comet', NORMAL_SOURCE_CMD_REQUIRED)]:
            for name in names:
                count = sum(len(re.findall(r'^func ' + name + r'\(t \*testing.T\)', p.read_text(), re.M)) for p in (root / directory).glob('*_test.go'))
                self.assertEqual(count, 1, name)
        self.assertIn("CGO_ENABLED=1 YNX_PQ_NETWORK_E2E=''", current4.COMMAND)
        self.assertEqual(len(current4.REQUIRED), 3)
        self.assertEqual(len(current4.OBSERVER_ACCOUNT_REQUIRED), 5)
        self.assertEqual(len(current4.SOURCE_PARENT_REQUIRED), 8)

    def test_normal_source_tagged_collector_refuses_old_partial_and_each_new_child_failure(self):
        _, raw, current4, _, _, _ = normal_source_ci_parts()
        current4.execute(raw, current4.rows())
        old = [e for e in current4.rows() if e.get('Test') not in NORMAL_SOURCE_PARENT_REQUIRED]
        for events in (old, current4.rows()[:-1], current4.rows() + current4.rows(), old + current4.rows()):
            with self.assertRaises(RuntimeError): current4.execute(raw, events)
        for name in NORMAL_SOURCE_PARENT_REQUIRED:
            good = current4.rows()
            child = [dict(Action=a, Package=current4.PACKAGE, Test=name+'/actual') for a in ('run', 'pass')]
            current4.execute(raw, good[:-1] + child + good[-1:])
            variants = [[e for e in good if e.get('Test') != name], good + [dict(Action='pass', Package=current4.PACKAGE, Test=name)], good[:-1] + child[:1] + good[-1:], good[:-1] + child[::-1] + good[-1:]]
            variants += [good + [dict(Action=a, Package=current4.PACKAGE, Test=name+'/actual')] for a in ('skip', 'fail', 'build-fail')]
            for events in variants:
                with self.subTest(name=name), self.assertRaises(RuntimeError): current4.execute(raw, events)

    def test_normal_source_cmd_requires_same_package_original_top_and_complete_children(self):
        _, _, _, _, _, scope = normal_source_ci_parts()
        package = 'github.com/JiahaoAlbus/YNX-Chain/cmd/ynx-comet'
        name = NORMAL_SOURCE_CMD_REQUIRED[0]
        good = [dict(Package=package, Action='start')] + [dict(Package=package, Action=a, Test=n) for n,a in [(name,'run'),(name+'/original','run'),(name+'/original','pass'),(name,'pass')]] + [dict(Package=package, Action='pass')]
        qualify = scope['qualify_normal_source_cmd']
        self.assertEqual(qualify(good), NORMAL_SOURCE_CMD_REQUIRED)
        bad = [[], good[:-1], good[1:], good+good, [dict(e,Package='foreign') if 'Test' in e else e for e in good]]
        for i in range(len(good)):
            bad += [good[:i]+good[i+1:], good[:i]+[good[i]]+good[i:]]
        for action in ('skip', 'fail', 'build-fail', 'unknown'):
            bad.append(good[:-2]+[dict(good[-2],Action=action)]+good[-1:])
            bad.append(good[:3]+[dict(good[3],Action=action)]+good[4:])
        bad += [[dict(e,Test=name+'Renamed') if e.get('Test')==name else e for e in good], [good[-1]]+good[:-1], good[:2]+good[3:4]+good[2:3]+good[4:]]
        for events in bad:
            with self.assertRaises(RuntimeError): qualify(events)

    def test_normal_source_contract_refuses_missing_cgo_prefixes_guards_or_new_selection(self):
        _, raw, current4, _, _, _ = normal_source_ci_parts()
        command = current4.COMMAND
        changes = [raw.replace(command, command.replace('CGO_ENABLED=1 ',''),1), raw.replace(command,command.replace('-timeout=120s','-timeout=121s'),1), raw.replace(command,command.replace('-p 1','-p 2'),1)]
        changes += [raw.replace(command,command.replace('|'+name,''),1) for name in NORMAL_SOURCE_PARENT_REQUIRED]
        changes += [raw.replace("      - '"+prefix+"'\n",'',1) for prefix in ('packages/wallet-auth/go/sourceparentprofile/**','packages/wallet-auth/native/source-parent/**')]
        changes += [raw.replace('if ! CGO_ENABLED=1 go test -json -p 1 -count=1 -timeout=90s ./cmd/ynx-abci', 'if ! go test -json -p 1 -count=1 -timeout=90s ./cmd/ynx-abci',1), raw.replace('normal_source_cmd_passed = qualify_normal_source_cmd(events)','normal_source_cmd_passed = normal_source_cmd_required',1), raw.replace("version='YNX-FOCUSED-PUBLIC-TEST-STREAMS/v2'", "version='YNX-FOCUSED-PUBLIC-TEST-STREAMS/v1'",1)]
        for changed in changes:
            self.assertNotEqual(raw, changed)
            with self.assertRaises(AssertionError): assert_normal_source_ci_contract(changed)

    def test_fifth_original_command_stream_is_not_merged_or_replaced(self):
        raw, scope = PublicTestStreamRetentionControls().parts()
        self.assertEqual(scope['PUBLIC_STREAM_NAMES'], ('ynx-native-history-chain-tests.jsonl', 'ynx-initial-cache-state-tests.jsonl', 'ynx-current4-wire-tests.jsonl', 'ynx-lab-callee-tests.jsonl', 'ynx-production-entrypoint-tests.jsonl'))
        self.assertEqual(raw.count(' > "$RUNNER_TEMP/ynx-production-entrypoint-tests.jsonl"'),1)
        self.assertNotIn(' >> "$RUNNER_TEMP/ynx-current4-wire-tests.jsonl"', raw)
        self.assertIn("version='YNX-FOCUSED-PUBLIC-TEST-STREAMS/v2'", PUBLIC_TEST_STREAM_RETENTION_STEPS)


HELD_SESSION_STEPS = '      - name: Verify prepared signing and held proof sessions on original inputs\n        id: pqheldsessions\n        if: ${{ !cancelled() && steps.identity.outcome == \'success\' && (github.ref == \'refs/heads/codex/ynx-pq-perf-source-20261108\' || github.ref == \'refs/heads/codex/ynx-pq-perf-integration\') && github.event_name == \'push\' }}\n        timeout-minutes: 7\n        run: bash scripts/verify/pq-held-sessions-ci.sh "$GITHUB_WORKSPACE" "$RUNNER_TEMP/ynx-pq-held-sessions"\n      - name: Retain original held session public test evidence\n        if: ${{ !cancelled() && steps.pqheldsessions.outcome == \'success\' }}\n        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02\n        with:\n          name: ynx-pq-held-sessions-${{ github.sha }}-${{ github.run_id }}\n          path: |\n            ${{ runner.temp }}/ynx-pq-held-sessions/core.jsonl\n            ${{ runner.temp }}/ynx-pq-held-sessions/cli.jsonl\n          if-no-files-found: error\n          retention-days: 7\n'
HELD_SESSION_COMMANDS = ['timeout --signal=TERM --kill-after=5s 240s go test -mod=readonly -json -p 1 -count=1 -timeout=160s -run \'^TestPQLab(LiveSession(OriginalProofAndHeldScope|LifecycleAndOriginalRefusal)|LiveMaterials(CaptureObservationRetainsOriginalFailure|CancelledAppReadDrainsOriginal|CaptureKnownCoordinatesNeverRebase|FinalReadOnlyOriginalCommitCrossings|FinalReadKeepsOriginalProofCheckpoint)|SenderPrepareOriginalWitnessAndCurrent|PublicOwnerPrepareBeforeCommands)$\' ./internal/consensus > "$evidence/core.jsonl" 2> "$evidence/core.stderr.private"', 'timeout --signal=TERM --kill-after=5s 240s go test -mod=readonly -json -p 1 -count=1 -timeout=90s -run \'^TestPQLab(LiveSession(CommandStrictInputs|FailureProjection|CommandOriginalSourceAndLostAck)|SenderPUBLICOwnersPreparedReady(Refusals)?|LiveObservation(CommandOptInAndLegacy|CommandScopeAndSink|SignalForwarding))$\' ./cmd/ynx-consensus-pq-lab > "$evidence/cli.jsonl" 2> "$evidence/cli.stderr.private"']
HELD_SESSION_GROUPS = [('core.jsonl', 'internal/consensus', ['TestPQLabLiveSessionOriginalProofAndHeldScope', 'TestPQLabLiveSessionLifecycleAndOriginalRefusal', 'TestPQLabLiveMaterialsCaptureObservationRetainsOriginalFailure', 'TestPQLabLiveMaterialsCancelledAppReadDrainsOriginal', 'TestPQLabLiveMaterialsCaptureKnownCoordinatesNeverRebase', 'TestPQLabLiveMaterialsFinalReadOnlyOriginalCommitCrossings', 'TestPQLabLiveMaterialsFinalReadKeepsOriginalProofCheckpoint', 'TestPQLabSenderPrepareOriginalWitnessAndCurrent', 'TestPQLabPublicOwnerPrepareBeforeCommands']), ('cli.jsonl', 'cmd/ynx-consensus-pq-lab', ['TestPQLabLiveSessionCommandStrictInputs', 'TestPQLabLiveSessionFailureProjection', 'TestPQLabLiveSessionCommandOriginalSourceAndLostAck', 'TestPQLabSenderPUBLICOwnersPreparedReady', 'TestPQLabSenderPUBLICOwnersPreparedReadyRefusals', 'TestPQLabLiveObservationCommandOptInAndLegacy', 'TestPQLabLiveObservationCommandScopeAndSink', 'TestPQLabLiveObservationSignalForwarding'])]
PREPARED_TRUST_BLOCK = "def qualify_prepared_trust(rows):\n    package = 'github.com/JiahaoAlbus/YNX-Chain/cmd/ynx-consensus-proof-verify'\n    name = 'TestProofVerifierPreparedTrustPUBLICSameInvocationAndFirstCause'\n    selected = [e for e in rows if e.get('Package') == package]\n    if [e['Action'] for e in selected if not e.get('Test') and e['Action'] in ('start', 'pass', 'fail', 'skip')] != ['start', 'pass']:\n        raise RuntimeError('original proof verifier package did not start/pass once')\n    tests = {e['Test'] for e in selected if e.get('Test') == name or e.get('Test', '').startswith(name + '/')}\n    if name not in tests or any(e.get('Action') in ('fail', 'build-fail') for e in selected):\n        raise RuntimeError('prepared trust original proof test missing or failed')\n    for test in tests:\n        if [(e.get('Package'), e['Action']) for e in rows if e.get('Test') == test and e['Action'] in ('run', 'pass', 'fail', 'skip')] != [(package, 'run'), (package, 'pass')]:\n            raise RuntimeError('prepared trust original child incomplete, foreign, duplicate or skipped')\n    return [name]\nprepared_trust_passed = qualify_prepared_trust(events)\nprint('PREPARED_TRUST_OWNER_DATA_ONLY ' + json.dumps(dict(requiredPassed=prepared_trust_passed, sourceQualified=False), sort_keys=True))\n"
PREPARED_TRUST_CORE = ['TestPQEngineBootstrapPreparationPUBLICOriginalAndDetached', 'TestPQEngineBootstrapPreparationPUBLICFirstCause', 'TestPQEngineBootstrapPreparationPUBLICDynamicStateAndRuntime']


def assert_held_session_contract(raw, recipe):
    import ast
    if raw.count(HELD_SESSION_STEPS) != 1 or raw.count("      - 'scripts/verify/pq-held-sessions-ci.sh'\n") != 1:
        raise AssertionError('exact ordinary held producer and two original public streams required')
    commands = [line for line in recipe.splitlines() if line.startswith('timeout ')]
    if commands != HELD_SESSION_COMMANDS or recipe.count('go test ') != 2:
        raise AssertionError('original two bounded Go invocations changed')
    if recipe.count('export GOMAXPROCS=2 GOMEMLIMIT=1024MiB') != 1:
        raise AssertionError('original held resource boundary changed')
    if recipe.count('export YNX_PQLAB_LIVE_SESSION_FIXTURE_ROOT="$evidence/private-fixture"') != 1 or recipe.count('export YNX_PQ_LAB_LIVE_FIXTURE_ROOT="$evidence/private-fixture"') != 1:
        raise AssertionError('original Core-to-CLI fixture closure changed')
    code = recipe.split("<<'PYCOLLECT'\n", 1)[1].split('\nPYCOLLECT', 1)[0]
    tree = ast.parse(code)
    groups = ast.literal_eval(next(n for n in tree.body if isinstance(n, ast.For)).iter)
    if groups != HELD_SESSION_GROUPS:
        raise AssertionError('held exact denominator changed')
    trust = ''.join('          ' + line + '\n' for line in PREPARED_TRUST_BLOCK.splitlines())
    if raw.count(trust) != 1 or raw.count('          required += ' + repr(PREPARED_TRUST_CORE) + '\n') != 1:
        raise AssertionError('four original trust owners must be required in their existing calls')
    if recipe.count('sourceQualified=false nodeStarted=false fourLaneRSSQualified=false') != 1:
        raise AssertionError('held DATA marker changed qualification')
    return code


class HeldSessionCIControls(unittest.TestCase):
    def parts(self):
        root = Path(__file__).resolve().parents[2]
        raw = (root / '.github/workflows/resource-market-ci.yml').read_text()
        recipe = (root / 'scripts/verify/pq-held-sessions-ci.sh').read_text()
        return root, raw, recipe, assert_held_session_contract(raw, recipe)

    def streams(self):
        result = {}
        for filename, package, names in HELD_SESSION_GROUPS:
            package = 'github.com/JiahaoAlbus/YNX-Chain/' + package
            events = [dict(Package=package, Action='start')]
            for name in names:
                events += [dict(Package=package, Test=n, Action=a) for n, a in ((name, 'run'), (name+'/original', 'run'), (name+'/original', 'pass'), (name, 'pass'))]
            events.append(dict(Package=package, Action='pass'))
            result[filename] = events
        return result

    def collect(self, code, streams):
        import contextlib, io, tempfile
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as directory:
            for filename, rows in streams.items():
                (Path(directory) / filename).write_text(''.join(json.dumps(e)+'\n' for e in rows))
            output = io.StringIO()
            with patch('sys.argv', ['collector', directory]), contextlib.redirect_stdout(output):
                exec(compile(code, 'original-held-collector', 'exec'), {})
            self.assertEqual(output.getvalue(), 'LIVE_MATERIALS_SESSION_DATA_ONLY sourceQualified=false nodeStarted=false fourLaneRSSQualified=false\n')

    def test_exact_original_source_selector_and_required_closure(self):
        root, raw, recipe, code = self.parts()
        self.collect(code, self.streams())
        for (_, package, names), command in zip(HELD_SESSION_GROUPS, HELD_SESSION_COMMANDS):
            selector = re.search(r"-run '([^']+)'", command).group(1)
            all_names = []
            for path in (root / package).glob('*_test.go'):
                all_names += re.findall(r'^func (Test\w+)\(t \*testing.T\)', path.read_text(), re.M)
            self.assertEqual(sorted(n for n in all_names if re.search(selector,n)), sorted(names))
        self.assertEqual([len(group[2]) for group in HELD_SESSION_GROUPS], [9,8])
        self.assertIn('TestPQLabLiveMaterialsFinalReadOnlyOriginalCommitCrossings', HELD_SESSION_GROUPS[0][2])
        self.assertIn('TestPQLabLiveMaterialsFinalReadKeepsOriginalProofCheckpoint', HELD_SESSION_GROUPS[0][2])
        self.assertIn('return runPQLabLiveMaterialsSession(args[1:], out)', (root/'cmd/ynx-consensus-pq-lab/main.go').read_text())

    def test_recipe_cannot_drop_final_fence_expand_selector_or_budget(self):
        _,raw,recipe,_ = self.parts()
        changes = [recipe.replace('FinalReadOnlyOriginalCommitCrossings|','',1), recipe.replace('-timeout=160s','-timeout=161s',1),recipe.replace('240s go test','241s go test',1),recipe.replace('GOMAXPROCS=2','GOMAXPROCS=3',1),recipe.replace('sourceQualified=false','sourceQualified=true',1)]
        for changed in changes:
            with self.assertRaises(AssertionError): assert_held_session_contract(raw,changed)
        for changed in [raw.replace(HELD_SESSION_STEPS,''),raw.replace('steps.pqheldsessions.outcome == \'success\'','true',1),raw.replace('ynx-pq-held-sessions/core.jsonl','ynx-pq-held-sessions/**',1),raw.replace('timeout-minutes: 7\n        run: bash scripts/verify/pq-held','timeout-minutes: 8\n        run: bash scripts/verify/pq-held',1),raw.replace('prepared_trust_passed = qualify_prepared_trust(events)','prepared_trust_passed = []',1)]:
            with self.assertRaises(AssertionError):assert_held_session_contract(changed,recipe)

    def test_original_collector_refuses_partial_duplicate_foreign_skipped_top_and_child(self):
        _,_,_,code = self.parts();good=self.streams()
        for filename,package,names in HELD_SESSION_GROUPS:
            rows=good[filename]
            bad=[[],rows[1:],rows[:-1],rows+rows,rows+[dict(Package='foreign',Action='pass')]]
            for name in names:
                bad.append([e for e in rows if not e.get('Test','').startswith(name)])
                for test in (name,name+'/original'):
                    for action in ('run','pass'):
                        i=next(i for i,e in enumerate(rows) if e.get('Test')==test and e['Action']==action)
                        bad += [rows[:i]+rows[i+1:],rows[:i]+[rows[i]]+rows[i:]]
                    i=next(i for i,e in enumerate(rows) if e.get('Test')==test and e['Action']=='pass')
                    for action in ('fail','skip','build-fail'):
                        bad.append(rows[:i]+[dict(rows[i],Action=action)]+rows[i+1:])
            for i,changed in enumerate(bad):
                with self.subTest(stream=filename,variant=i),self.assertRaises(ValueError):self.collect(code,dict(good,**{filename:changed}))

    def test_prepared_trust_original_package_child_and_failure_are_closed(self):
        self.parts();scope={};exec(PREPARED_TRUST_BLOCK.split('prepared_trust_passed =',1)[0],scope)
        package='github.com/JiahaoAlbus/YNX-Chain/cmd/ynx-consensus-proof-verify';name='TestProofVerifierPreparedTrustPUBLICSameInvocationAndFirstCause'
        rows=[dict(Package=package,Action='start')]+[dict(Package=package,Test=n,Action=a) for n,a in [(name,'run'),(name+'/original','run'),(name+'/original','pass'),(name,'pass')]]+[dict(Package=package,Action='pass')]
        self.assertEqual(scope['qualify_prepared_trust'](rows),[name])
        for i in range(len(rows)):
            for bad in (rows[:i]+rows[i+1:],rows[:i]+[rows[i]]+rows[i:],rows[:i]+[dict(rows[i],Package='foreign')]+rows[i+1:]):
                with self.assertRaises(RuntimeError):scope['qualify_prepared_trust'](bad)
        for action in ('fail','skip','build-fail'):
            with self.assertRaises(RuntimeError):scope['qualify_prepared_trust'](rows[:3]+[dict(rows[3],Action=action)]+rows[4:])


class IndependentSourceChecksControls(unittest.TestCase):
    def assert_clock_gate(self, raw):
        _, steps = workflow_steps(raw, 'focused-go')
        selected = [step for step in steps if step.startswith('      - name: Verify synthetic local Commit monotonic boundary\n')]
        if len(selected) != 1:
            raise AssertionError('one exact same-source clock and Finalize step required')
        step = selected[0]
        required = ("if: ${{ !(inputs.consensus_remote_e2e_retained_history || inputs.consensus_fresh_paired_business) && (!cancelled() && steps.identity.outcome == 'success') }}", '        timeout-minutes: 3\n',
                    '          test "$(git rev-parse HEAD)" = "$GITHUB_SHA"\n',
                    "go test -mod=readonly -json -p 1 -count=1 -timeout=90s -run '^(TestCommitMonotonic.*|TestCommitValidation.*|TestOperatorFinalizeObservation.*|TestFinalizeTiming.*|TestABCIPublicTraceFullStateAndAppHashEveryHeight)$' ./cmd/ynx-comet ./internal/consensus",
                    '          print(\'YNX_SYNTHETIC_CLOCK_FINALIZE_DATA_ONLY \'',
                    '-ldflags "-X main.operatorCommitBuildSource=$GITHUB_SHA"', 'synthetic-commit-clock-build-identity --synthetic',
                    "data.get('sourceRevision') != os.environ['GITHUB_SHA']", "data.get('runtimeAuthorized') is not False", "data.get('nodeStarted') is not False")
        for part in required:
            if step.count(part) != 1:
                raise AssertionError('clock exact source, execution, receipt or disabled boundary missing')
        original_stream = """          set +e
          go test -mod=readonly -json -p 1 -count=1 -timeout=90s -run '^(TestCommitMonotonic.*|TestCommitValidation.*|TestOperatorFinalizeObservation.*|TestFinalizeTiming.*|TestABCIPublicTraceFullStateAndAppHashEveryHeight)$' ./cmd/ynx-comet ./internal/consensus > "$RUNNER_TEMP/ynx-commit-finalize-clock-tests.jsonl"
          YNX_CLOCK_GO_STATUS=$?
          set -e
          printf '%s%s\\n' 'YNX-COMMIT-CLOCK-TEST-JSON-' 'BEGIN/v1'
          cat "$RUNNER_TEMP/ynx-commit-finalize-clock-tests.jsonl"
          printf '%s%s\\n' 'YNX-COMMIT-CLOCK-TEST-JSON-' 'END/v1'
          if [ "$YNX_CLOCK_GO_STATUS" -ne 0 ]; then
            exit "$YNX_CLOCK_GO_STATUS"
          fi
"""
        if step.count(original_stream) != 1 or '        id: syntheticclock\n' not in step:
            raise AssertionError('original JSON stream markers and exact Go failure propagation required')
        upload = [x for x in steps if x.startswith('      - name: Retain original synthetic Commit clock test events\n')]
        if (len(upload) != 1 or "!cancelled() && steps.syntheticclock.outcome != 'skipped'" not in upload[0] or
            'path: ${{ runner.temp }}/ynx-commit-finalize-clock-tests.jsonl' not in upload[0] or
            'if-no-files-found: error' not in upload[0] or '${{ github.sha }}-${{ github.run_id }}-${{ github.run_attempt }}' not in upload[0]):
            raise AssertionError('same-source original JSON event artifact required')
        compare = [x for x in steps if x.startswith('      - name: Measure original synthetic Commit and Finalize observation cost\n')]
        if len(compare) != 1:
            raise AssertionError('same-source synthetic on/off measurement required')
        compare = compare[0]
        for part in ("        id: syntheticclockab\n", "!cancelled() && steps.identity.outcome == 'success'", '        timeout-minutes: 3\n', '        run: bash scripts/verify/pq-clock-ab-ci.sh\n'):
            if compare.count(part) != 1:
                raise AssertionError('same-source real synthetic A/B execution or rejection missing')
        compare_script = (Path(__file__).resolve().parents[2] / 'scripts/verify/pq-clock-ab-ci.sh').read_text()
        for part in (
                     "go test -mod=readonly -tags=ynx_clock_diagnostic -json -p 1 -count=1 -timeout=90s -run '^(TestSyntheticClockFinalizeOverheadIndependent|TestSyntheticClockMedianPreservesPairedOrder)$' ./cmd/ynx-comet",
                     "order_name = 'TestSyntheticClockMedianPreservesPairedOrder'", "synthetic paired sample preservation test missing, foreign or repeated",
                     "if any(e.get('Action') in ('skip', 'fail', 'build-fail') for e in events):", "independentFinality=false"):
            if compare_script.count(part) != 1:
                raise AssertionError('same-source real synthetic A/B execution or rejection missing')
        compare_upload = [x for x in steps if x.startswith('      - name: Retain original synthetic clock A B test events\n')]
        if (len(compare_upload) != 1 or "!cancelled() && steps.syntheticclockab.outcome != 'skipped'" not in compare_upload[0] or
            'path: ${{ runner.temp }}/ynx-clock-ab-tests.jsonl' not in compare_upload[0] or 'if-no-files-found: error' not in compare_upload[0]):
            raise AssertionError('same-source synthetic A/B original event artifact required')
        if 'continue-on-error:' in step or ' if: false' in step or 'continue-on-error:' in compare:
            raise AssertionError('clock case must not bypass failures')
        return step

    def assert_detached_gate(self, raw):
        self.assert_clock_gate(raw)
        focused, _ = workflow_steps(raw, 'focused-go')
        detached, steps = workflow_steps(raw, 'detached-source-checks')
        delivery, _ = workflow_steps(raw, 'protocol-delivery')
        route = r'(?m)^    if: (.+)$'
        self.assertEqual(re.findall(route, detached), re.findall(route, focused))
        self.assertIn('    needs: [detached-source-checks, source-history-counterexamples]\n', focused)
        focus_identity = [s for s in workflow_steps(raw, 'focused-go')[1] if s.startswith('      - name: Record exact candidate identity\n')]
        detached_identity = [s for s in steps if s.startswith('      - name: Record exact candidate identity\n')]
        self.assertEqual(len(focus_identity), 1)
        self.assertEqual(len(detached_identity), 1)
        marker = '          if [ "$YNX_ENTRY_EVENT" = ' + "'workflow_dispatch'" + ' ]; then\n'
        self.assertEqual(focus_identity[0].count(marker), 1)
        self.assertEqual(detached_identity[0], focus_identity[0].split(marker)[0]
                         + '          python3 -B scripts/verify/pq-ci-replay-entry-identity.py\n')
        original = ('Reproduce and repair real Commit and engine checkpoint read ordering',
                    'Verify explicit ordinary observer fork role without starting a node',
                    'Verify original Auth r2 cross-process Current4 DATA interoperability',
                    'Retain only public Current4 Auth r2 joint evidence')
        for name in original:
            self.assertNotIn('name: ' + name, focused)
            self.assertEqual(sum('name: ' + name in step for step in steps), 1, name)
        self.assertIn("ref: ${{ github.sha }}", detached)
        self.assertIn("test \"$(git rev-parse HEAD)\" = '${{ github.sha }}'", detached)
        self.assertIn('    timeout-minutes: 8\n', detached)
        self.assertNotIn('continue-on-error:', detached)
        self.assertIn('    needs: [focused-go, caddy-source, detached-source-checks, held-optional-live-source, fresh-client-source]\n', delivery)
        self.assertIn("needs.detached-source-checks.result == 'success'", delivery)
        for name in original[:3]:
            body = next(step for step in steps if step.startswith('      - name: ' + name + '\n'))
            self.assertIn("!cancelled() && steps.identity.outcome == 'success'", body)
            self.assertNotIn('continue-on-error:', body)
        upload = next(step for step in steps if step.startswith('      - name: Retain only public Current4 Auth r2 joint evidence\n'))
        self.assertIn("steps.current4authinterop.outcome == 'failure'", upload)
        self.assertIn('if-no-files-found: error', upload)

    def test_detached_original_checks_gate_delivery(self):
        raw = (Path(__file__).resolve().parents[2] / '.github/workflows/resource-market-ci.yml').read_text()
        self.assert_detached_gate(raw)
        detached, _ = workflow_steps(raw, 'detached-source-checks')
        original_step = next(step for step in workflow_steps(raw, 'detached-source-checks')[1] if step.startswith('      - name: Reproduce and repair real Commit and engine checkpoint read ordering\n'))
        mutations = [
            raw.replace(detached, detached.replace('    if: ', '    if: false # ', 1), 1),
            raw.replace('      - name: Verify synthetic local Commit monotonic boundary\n', '      - name: Missing clock diagnostics\n', 1),
            raw.replace('synthetic-commit-clock-build-identity --synthetic', 'synthetic-commit-clock-build-identity', 1),
            raw.replace("'YNX-COMMIT-CLOCK-TEST-JSON-' 'END/v1'", "'YNX-COMMIT-CLOCK-TEST-JSON-' 'MISSING/v1'", 1),
            raw.replace('exit "$YNX_CLOCK_GO_STATUS"', 'exit 0', 1),
            raw.replace('      - name: Retain original synthetic Commit clock test events\n', '      - name: Missing clock event artifact\n', 1),
            raw.replace('      - name: Measure original synthetic Commit and Finalize observation cost\n', '      - name: Missing on off measurement\n', 1),
            raw.replace('      - name: Retain original synthetic clock A B test events\n', '      - name: Missing A B event artifact\n', 1),
            raw.replace(detached, detached.replace('          ref: ${{ github.sha }}', '          ref: main', 1), 1),
            raw.replace(detached, detached.replace('    timeout-minutes: 8\n', '    timeout-minutes: 8\n    continue-on-error: true\n', 1), 1),
            raw.replace(original_step, original_step.replace("!cancelled() && steps.identity.outcome == 'success'", 'true', 1), 1),
            raw.replace(detached, detached.replace("steps.current4authinterop.outcome == 'failure'", 'false', 1), 1),
            raw.replace(" && needs.detached-source-checks.result == 'success'", '', 1),
            raw.replace('    needs: [focused-go, caddy-source, detached-source-checks, held-optional-live-source, fresh-client-source]', '    needs: [focused-go, caddy-source]', 1),
            raw.replace('  focused-go:\n    needs: [detached-source-checks, source-history-counterexamples]\n', '  focused-go:\n', 1),
        ]
        for index, changed in enumerate(mutations):
            self.assertNotEqual(changed, raw)
            with self.subTest(index=index), self.assertRaises(AssertionError):
                self.assert_detached_gate(changed)

    def test_detached_identity_executes_only_the_original_caller(self):
        import os
        root = Path(__file__).resolve().parents[2]
        spec = importlib.util.spec_from_file_location('entry_replay', root / 'scripts/verify/pq-ci-replay-entry-identity.py')
        entry = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(entry)
        raw = (root / '.github/workflows/resource-market-ci.yml').read_text()
        body = entry.extract_caller(raw)
        self.assertIn('bash scripts/ops/validate-pq-remote-window-entry.sh', body)
        self.assertIn('YNX_WINDOW_SELECTIONS', body)
        marker = '          if [ "$YNX_ENTRY_EVENT" = ' + "'workflow_dispatch'" + ' ]; then\n'
        for bad in (raw.replace(marker, '', 1), raw + marker,
                    raw.replace('bash scripts/ops/validate-pq-remote-window-entry.sh', 'true', 1)):
            with self.assertRaises(ValueError):
                entry.extract_caller(bad)
        with patch.dict(os.environ, YNX_ENTRY_EVENT='push', YNX_ENTRY_GITHUB_SHA='a' * 40), patch.object(entry.subprocess, 'run') as run:
            entry.main()
        args, kwargs = run.call_args
        self.assertEqual(args[0], ['bash', '-e', '-c', body])
        self.assertEqual(kwargs['env']['YNX_ENTRY_EVENT'], 'push')
        self.assertEqual(kwargs['env']['YNX_ENTRY_GITHUB_SHA'], 'a' * 40)
        self.assertTrue(kwargs['check'])
        self.assertEqual(kwargs['timeout'], 30)

class ChainLabSplitCIControls(unittest.TestCase):
    @staticmethod
    def qualify(raw):
        marker = '      - name: Verify normal PQ lab producers and the original proof caller\n'
        if raw.count(marker) != 1:
            raise AssertionError('unique original chain caller required')
        step = raw.split(marker, 1)[1].split('      - name:', 1)[0]
        core = "-run '^TestPQLab' -skip '^(TestPQLabLiveMaterials|TestPQLabDistributed|TestPQLabFinalizeTrace|TestPQLabExport|TestPQLab(Sender|PublicOwner|MultiOwner|OnlineSender|Checkpoint|ProofInputs|Workload))' ./internal/consensus > \"$RUNNER_TEMP/pq-lab-core-tests.jsonl\""
        export = "-run '^TestPQLabExport' ./internal/consensus > \"$RUNNER_TEMP/pq-lab-export-tests.jsonl\""
        checkpoint = "-run '^TestPQLab(Checkpoint|ProofInputs)' ./internal/consensus > \"$RUNNER_TEMP/pq-lab-checkpoint-tests.jsonl\""
        caller = "-run '^TestPQLab(Sender|PublicOwner|MultiOwner|OnlineSender|Workload)' ./internal/consensus > \"$RUNNER_TEMP/pq-lab-caller-tests.jsonl\""
        live = "-run '^TestPQLabLiveMaterials' -skip '^TestPQLabLiveMaterialsCacheBoundOriginalSetupRequestResult$' ./internal/consensus > \"$RUNNER_TEMP/pq-lab-live-tests.jsonl\""
        live_large = "-run '^TestPQLabLiveMaterialsCacheBoundOriginalSetupRequestResult$' ./internal/consensus > \"$RUNNER_TEMP/pq-lab-live-large-tests.jsonl\""
        command = "./cmd/ynx-consensus-pq-lab > \"$RUNNER_TEMP/pq-lab-command-tests.jsonl\""
        streams = "('pq-lab-core-tests.jsonl', 'pq-lab-export-tests.jsonl', 'pq-lab-checkpoint-tests.jsonl', 'pq-lab-caller-tests.jsonl', 'pq-lab-live-tests.jsonl', 'pq-lab-live-large-tests.jsonl', 'pq-lab-command-tests.jsonl', 'pq-proof-history-tests.jsonl')"
        enrollment = "enrollment_required = ['TestPQLabEnrollmentOriginalProofsSameChain', 'TestPQLabEnrollmentOriginalLegacyFundingProof', 'TestPQLabEnrollmentCLIPublicFixture', 'TestPQLabEnrollmentLegacyCLIPublicFixture', 'TestPQLabEnrollmentOriginalDurableSameChainAndCold', 'TestPQLabEnrollmentOriginalUnknownPreservesCrashWindows', 'TestPQLabEnrollmentOriginalRequestAndResultTampering', 'TestPQLabEnrollmentOriginalPostSignCheckpointChangeUnknown', 'TestPQLabEnrollmentOriginalConfirmationSameChainAndCold', 'TestPQLabEnrollmentOriginalRejectedABCIStateSemantics']\n          required += enrollment_required\n          for name in enrollment_required:\n              matching = [row['Action'] for row in rows if row.get('Package') == 'github.com/JiahaoAlbus/YNX-Chain/internal/consensus' and row.get('Test') == name and row['Action'] in ('run', 'pass', 'fail', 'skip')]\n              if matching != ['run', 'pass'] or any(row.get('Test', '').startswith(name + '/') and row.get('Action') in ('skip', 'fail') for row in rows):\n                  raise RuntimeError('same-chain enrollment proof or child did not execute and pass: ' + name)"
        for part in (core, export, checkpoint, caller, live, live_large, command, streams, enrollment, "if terminal != ['pass']:", 'test "$(git rev-parse HEAD)" = "$GITHUB_SHA"'):
            if step.count(part) != 1:
                raise AssertionError('original lab command, stream or required receipt changed')
        for part, output in ((core, 'core'), (export, 'export'), (checkpoint, 'checkpoint'), (caller, 'caller'), (live, 'live'), (live_large, 'live-large')):
            expected = '          if ! go test -json -p 1 -count=1 -timeout=120s ' + part + '; then\n            cat \"$RUNNER_TEMP/pq-lab-' + output + '-tests.jsonl\"\n            exit 1\n          fi\n'
            if step.count(expected) != 1:
                raise AssertionError('original bounded Go execution or failure propagation changed')
        if not (step.index(core) < step.index(export) < step.index(checkpoint) < step.index(caller) < step.index(live) < step.index(live_large) < step.index(command) < step.index(streams)):
            raise AssertionError('original fixture producers must precede consumers and receipt')
        for name in ('YNX_PQ_LAB_PROOF_FIXTURE_OUT', 'YNX_PQ_LAB_STOPPED_FIXTURE_ROOT', 'YNX_PQ_LAB_LIVE_FIXTURE_ROOT'):
            if step.count('test ! -e "$' + name + '"') != 1:
                raise AssertionError('fresh original fixture root required')
        return step

    def test_original_lab_split_retains_exact_union_and_fixture_receipt(self):
        root = Path(__file__).resolve().parents[2]
        raw = (root / '.github/workflows/chain-core.yml').read_text()
        step = self.qualify(raw)
        tests = set()
        for file in (root / 'internal/consensus').glob('*_test.go'):
            tests.update(re.findall(r'(?m)^func (Test\w+)\([^)]*\*testing\.T\)', file.read_text()))
        original = lambda name: bool(re.search(r'^TestPQLab', name)) and not re.search(r'^(TestPQLabLiveMaterials|TestPQLabDistributed|TestPQLabFinalizeTrace)', name)
        core = lambda name: original(name) and not re.search(r'^TestPQLab(Export|Sender|PublicOwner|MultiOwner|OnlineSender|Checkpoint|ProofInputs|Workload)', name)
        export = lambda name: bool(re.search(r'^TestPQLabExport', name))
        checkpoint = lambda name: bool(re.search(r'^TestPQLab(Checkpoint|ProofInputs)', name))
        caller = lambda name: bool(re.search(r'^TestPQLab(Sender|PublicOwner|MultiOwner|OnlineSender|Workload)', name))
        self.assertGreater(len([name for name in tests if original(name)]), 10)
        for name in tests:
            self.assertEqual(int(bool(core(name))) + int(bool(export(name))) + int(bool(checkpoint(name))) + int(bool(caller(name))), int(bool(original(name))), name)
        live_large_name = 'TestPQLabLiveMaterialsCacheBoundOriginalSetupRequestResult'
        self.assertIn(live_large_name, tests)
        for name in tests:
            is_live = bool(re.search(r'^TestPQLabLiveMaterials', name))
            selected_live = is_live and name != live_large_name
            selected_large = name == live_large_name
            self.assertEqual(int(selected_live) + int(selected_large), int(is_live), name)
        for name in ('TestPQLabWorkloadProofOriginalCLIInputsAndNegatives', 'TestPQLabExportOriginalFourStoresNormalProofAndRefusals'):
            self.assertIn(name, tests)
            self.assertIn(name, step)
        for old, new in (
            ('pq-lab-caller-tests.jsonl', 'missing.jsonl'),
            ("if matching != ['run', 'pass']", 'if False'),
            ("if terminal != ['pass']:", 'if False:'),
            ("-run '^TestPQLab(Sender|PublicOwner|MultiOwner|OnlineSender|Workload)'", "-run '^TestNothing'"),
        ):
            changed_step = step.replace(old, new, 1)
            self.assertNotEqual(changed_step, step)
            changed = raw.replace(step, changed_step, 1)
            with self.assertRaises(AssertionError):
                self.qualify(changed)

    def test_actual_enrollment_receipt_rejects_missing_duplicate_skip_and_foreign(self):
        import textwrap
        root = Path(__file__).resolve().parents[2]
        step = self.qualify((root / '.github/workflows/chain-core.yml').read_text())
        start = step.index('          enrollment_required = ')
        end = step.index('          for name in required:', start)
        code = compile(textwrap.dedent(step[start:end]), '<actual-enrollment-receipt>', 'exec')
        package = 'github.com/JiahaoAlbus/YNX-Chain/internal/consensus'
        names = ['TestPQLabEnrollmentOriginalProofsSameChain', 'TestPQLabEnrollmentOriginalLegacyFundingProof', 'TestPQLabEnrollmentCLIPublicFixture', 'TestPQLabEnrollmentLegacyCLIPublicFixture', 'TestPQLabEnrollmentOriginalDurableSameChainAndCold', 'TestPQLabEnrollmentOriginalUnknownPreservesCrashWindows', 'TestPQLabEnrollmentOriginalRequestAndResultTampering', 'TestPQLabEnrollmentOriginalPostSignCheckpointChangeUnknown', 'TestPQLabEnrollmentOriginalConfirmationSameChainAndCold', 'TestPQLabEnrollmentOriginalRejectedABCIStateSemantics']
        rows = [dict(Package=package, Test=name, Action=action) for name in names for action in ('run', 'pass')]
        exec(code, {'rows': rows, 'required': []})
        bad = [rows[:-1], rows + [rows[0]], [dict(row, Package='foreign') if i == 0 else row for i,row in enumerate(rows)]]
        for action in ('skip', 'fail'):
            bad.append([dict(row, Action=action) if i == 1 else row for i,row in enumerate(rows)])
            bad.append(rows + [dict(Package=package, Test=names[0] + '/negative', Action=action)])
        for changed in bad:
            with self.assertRaises(RuntimeError):
                exec(code, {'rows': changed, 'required': []})


class EnrollmentVerifierProductionCIControls(unittest.TestCase):
    def test_original_synthetic_enrollment_receipt_keeps_original_events_for_success_and_failure(self):
        import hashlib, os, subprocess, sys, tempfile
        root = Path(__file__).resolve().parents[2]
        raw = (root / '.github/workflows/chain-core.yml').read_text()
        self.assertIn("python3 -B scripts/verify/pq-enrollment-original-ci-receipt.py \"$YNX_LAB_RC\"", raw)
        self.assertIn('ynx-enrollment-original-events-${{ github.sha }}-${{ github.run_id }}-${{ github.run_attempt }}', raw)
        test = 'TestPQLabEnrollmentOriginalCLIConfirmAndRestart'
        package = 'github.com/JiahaoAlbus/YNX-Chain/internal/consensus'
        for outcome, rc in (('pass', 0), ('fail', 1)):
            with tempfile.TemporaryDirectory(prefix='ynx-enrollment-receipt-') as directory:
                source = Path(directory) / 'pq-lab-core-tests.jsonl'
                events = [dict(Package=package, Test=test, Action='run'),
                          dict(Package=package, Test=test, Action='output', Output='synthetic trusted=1 latest=2 wall=3 catchup=4\n'),
                          dict(Package=package, Test=test, Action='output', Output='private-output-must-not-be-retained'),
                          dict(Package=package, Test=test, Action=outcome)]
                original = ''.join(json.dumps(e) + '\n' for e in events).encode()
                source.write_bytes(original)
                env = dict(os.environ, RUNNER_TEMP=directory, GITHUB_SHA='a'*40, GITHUB_RUN_ID='123', GITHUB_RUN_ATTEMPT='1')
                subprocess.run([sys.executable, '-B', str(root / 'scripts/verify/pq-enrollment-original-ci-receipt.py'), str(rc)], env=env, check=True)
                target = Path(directory) / 'ynx-enrollment-original-ci'
                kept = (target / 'events.jsonl').read_bytes()
                meta = json.loads((target / 'identity.json').read_text())
                self.assertEqual([json.loads(line) for line in kept.splitlines()], [events[0], events[1], events[3]])
                self.assertEqual(meta['inputSHA256'], hashlib.sha256(original).hexdigest())
                self.assertEqual(meta['eventsSHA256'], hashlib.sha256(kept).hexdigest())
                self.assertEqual((meta['sourceCommit'], meta['runId'], meta['runAttempt'], meta['originalStepExit']), ('a'*40, '123', '1', rc))
                self.assertFalse(meta['publicActivation'])

    def test_synthetic_receipt_trap_preserves_original_failed_step(self):
        import os, subprocess, sys, tempfile
        root = Path(__file__).resolve().parents[2]
        raw = (root / '.github/workflows/chain-core.yml').read_text()
        line = next(line for line in raw.splitlines() if line.strip().startswith("trap 'YNX_LAB_RC=$?; python3 -B scripts/verify/pq-enrollment-original-ci-receipt.py"))
        for status in (0, 7):
            with tempfile.TemporaryDirectory(prefix='ynx-enrollment-trap-') as directory:
                (Path(directory) / 'pq-lab-core-tests.jsonl').write_text('')
                env = dict(os.environ, PATH=str(Path(sys.executable).parent) + os.pathsep + os.environ['PATH'], RUNNER_TEMP=directory, GITHUB_SHA='a'*40, GITHUB_RUN_ID='123', GITHUB_RUN_ATTEMPT='1')
                result = subprocess.run(['/bin/bash', '-e', '-c', line.strip() + '\nexit ' + str(status)], cwd=root, env=env, capture_output=True, text=True)
                self.assertEqual(result.returncode, status, result.stderr)
                meta = json.loads((Path(directory) / 'ynx-enrollment-original-ci/identity.json').read_text())
                self.assertEqual(meta['originalStepExit'], status)

    def test_portable_originals_are_required_without_relabeling_fixture_skips(self):
        import runpy
        root = Path(__file__).resolve().parents[2]
        raw = (root / '.github/workflows/resource-market-ci.yml').read_text()
        qualifier = runpy.run_path(str(root / 'scripts/verify/qualify_pq_portable_ci.py'))
        self.assertIn("runpy.run_path('scripts/verify/qualify_pq_portable_ci.py')['qualify'](events)", raw)
        names = qualifier['REQUIRED']
        self.assertEqual(len(names), 7)
        package = qualifier['PACKAGE']
        rows = [dict(Package=package, Test=name, Action=action) for name in names for action in ('run', 'pass')]
        rows.append(dict(Package=package, Test='TestProofHostFromOriginalSignedPublicFixture', Action='skip'))
        self.assertEqual(qualifier['qualify'](rows), list(names))
        for i in range(0, 14, 2):
            for bad in (rows[:i] + rows[i+1:], rows + [rows[i]], [dict(row, Package='foreign') if j == i else row for j, row in enumerate(rows)], rows + [dict(Package=package, Test=names[i//2] + '/child', Action='skip')]):
                with self.assertRaises(RuntimeError):
                    qualifier['qualify'](bad)
        for name in ('TestTransactionProofInitialPreparedFundingOriginalCLI', 'TestProofHostSelectionNormalCommandRetainedFixture', 'TestProofHostFromOriginalSignedPublicFixture'):
            self.assertIn("-run '^" + name + "$'", raw)
            self.assertIn("test \"$(grep -F -c -- '--- PASS: " + name + " ('", raw)

    def test_late_fixture_receipts_reject_skip_missing_and_duplicate(self):
        import os, subprocess, tempfile, textwrap
        root = Path(__file__).resolve().parents[2]
        raw = (root / '.github/workflows/resource-market-ci.yml').read_text()
        _, steps = workflow_steps(raw, 'protocol-delivery')
        for name in ('TestTransactionProofInitialPreparedFundingOriginalCLI', 'TestProofHostSelectionNormalCommandRetainedFixture', 'TestProofHostFromOriginalSignedPublicFixture'):
            step = next(s for s in steps if "-run '^" + name + "$'" in s)
            program = textwrap.dedent(step.split('        run: |\n', 1)[1])
            good = ('--- PASS: ' + name + ' (0.01s)\n'
                    'PQ_INITIAL_FUNDED_TRANSACTION_CLI_VERIFIED_DATA_ONLY\n'
                    'PROOF_HOST_SOURCE_SELECTED_DATA_ONLY exact4=true normalAcquireCurrent=true revocationUnchanged=true RootGrant=false\n')
            with tempfile.TemporaryDirectory(prefix='ynx-portable-fixture-control-') as directory:
                fake = Path(directory) / 'go'
                fake.write_text('#!/bin/sh\ncat "$YNX_FAKE_GO_OUTPUT"\n')
                fake.chmod(0o700)
                output = Path(directory) / 'output'
                env = dict(os.environ, PATH=directory + os.pathsep + os.environ['PATH'], RUNNER_TEMP=directory, YNX_FAKE_GO_OUTPUT=str(output))
                for payload, success in ((good, True), ('--- SKIP: ' + name + ' (0.00s)\n', False), (good + '--- PASS: ' + name + ' (0.01s)\n', False), (good + '    --- SKIP: ' + name + '/child (0.00s)\n', False)):
                    output.write_text(payload)
                    result = subprocess.run(['/bin/bash', '-e', '-c', program], env=env, capture_output=True, text=True, timeout=10)
                    self.assertEqual(result.returncode == 0, success, (name, result.stderr))

    def test_original_workflow_section_selectors_keep_boundaries(self):
        import re, textwrap
        root = Path(__file__).resolve().parents[2]
        raw = (root / '.github/workflows/resource-market-ci.yml').read_text()
        original = raw.encode()
        for job, start, finish, marker in [
            ('offline-migration-streaming', 'def section(raw):', "path = '.github/workflows/resource-market-ci.yml'", b'  # Export one public contract'),
            ('pq-identity-public-contract', 'def section(raw):', "path = '.github/workflows/resource-market-ci.yml'", b'  # Supply the missing clean exporter'),
            ('offline-migration-tools-clean-7f', 'def block(raw, start, end):', "if subprocess.run(['git', 'rev-parse', 'HEAD^']", b'  # Current tests and delivery checks'),
        ]:
            body, _ = workflow_steps(raw, job)
            a = body.index('          ' + start)
            b = body.index('          ' + finish, a)
            scope = {'re': re}
            exec(compile(textwrap.dedent(body[a:b]), '<actual-section-selector>', 'exec'), scope)
            if job == 'offline-migration-tools-clean-7f':
                call = lambda data: scope['block'](data, b'  offline-migration-tools-clean-7f:\n', marker)
            else:
                call = scope['section']
            self.assertTrue(call(original))
            with self.assertRaises(RuntimeError):
                call(original.replace(b'\n' + marker, b'\n  # MISSING ORIGINAL BOUNDARY', 1))
            self.assertIn("== b'743072edb13f9f30de48d7831dddcdc248f34eb6':\n              changed = True", body)

    def test_original_recovery_cli_and_core_are_required_in_both_workflows(self):
        root = Path(__file__).resolve().parents[2]
        chain = (root / '.github/workflows/chain-core.yml').read_text()
        resource = (root / '.github/workflows/resource-market-ci.yml').read_text()
        core = 'TestPQLabEnrollmentOriginalCLIConfirmAndRestart'
        command = 'TestPQLabEnrollmentOriginalCommandColdRecoveryAndRefusals'
        self.assertIn("('github.com/JiahaoAlbus/YNX-Chain/internal/consensus', '" + core + "')", chain)
        self.assertIn("('github.com/JiahaoAlbus/YNX-Chain/cmd/ynx-consensus-pq-lab', '" + command + "')", chain)
        self.assertIn("recovery_name = '" + core + "'", resource)
        self.assertIn('run: bash scripts/verify/pq-enrollment-command-ci.sh', resource)
        command_script = (root / 'scripts/verify/pq-enrollment-command-ci.sh').read_text()
        self.assertIn("-run '^" + command + "$' ./cmd/ynx-consensus-pq-lab", command_script)
        self.assertIn("command_name = '" + command + "'", command_script)

    def test_recovery_receipts_reject_missing_foreign_duplicates_and_skips(self):
        import textwrap
        root = Path(__file__).resolve().parents[2]
        chain = (root / '.github/workflows/chain-core.yml').read_text()
        resource = (root / '.github/workflows/resource-market-ci.yml').read_text()
        package = 'github.com/JiahaoAlbus/YNX-Chain/'
        core = 'TestPQLabEnrollmentOriginalCLIConfirmAndRestart'
        command = 'TestPQLabEnrollmentOriginalCommandColdRecoveryAndRefusals'
        begin = chain.index('          for package, name in [(\'github.com/JiahaoAlbus/YNX-Chain/internal/consensus\', \'' + core)
        end = chain.index('          print(\'YNX_PQ_LAB_CALLEES_EXECUTED', begin)
        chain_code = compile(textwrap.dedent(chain[begin:end]), '<chain-recovery-receipt>', 'exec')
        rows = [dict(Package=package + suffix, Test=name, Action=action) for suffix, name in [('internal/consensus', core), ('cmd/ynx-consensus-pq-lab', command)] for action in ('run', 'pass')]
        exec(chain_code, {'rows': rows})
        begin = resource.index("          recovery_name = '" + core + "'")
        end = resource.index('          required += ', begin)
        core_code = compile(textwrap.dedent(resource[begin:end]), '<resource-recovery-receipt>', 'exec')
        exec(core_code, {'events': rows})
        for bad in (rows[1:], rows + [rows[0]], [dict(row, Package='foreign') if i == 0 else row for i, row in enumerate(rows)], rows + [dict(Package=package + 'internal/consensus', Test=core + '/child', Action='skip')]):
            with self.assertRaises(RuntimeError):
                exec(chain_code, {'rows': bad})
            with self.assertRaises(RuntimeError):
                exec(core_code, {'events': bad})
        command_script = (root / 'scripts/verify/pq-enrollment-command-ci.sh').read_text()
        begin = command_script.index("package = 'github.com/JiahaoAlbus/YNX-Chain/cmd/ynx-consensus-pq-lab'")
        end = command_script.index('PY\n', begin)
        command_code = compile(command_script[begin:end], '<resource-command-receipt>', 'exec')
        cmd_package = package + 'cmd/ynx-consensus-pq-lab'
        events = [dict(Package=cmd_package, Action='start')] + rows[2:] + [dict(Package=cmd_package, Action='pass')]
        exec(command_code, {'events': events})
        for bad in (events[1:], events + [events[1]], [dict(row, Package='foreign') if i == 1 else row for i, row in enumerate(events)], events + [dict(Package=cmd_package, Test=command + '/child', Action='skip')]):
            with self.assertRaises(RuntimeError):
                exec(command_code, {'events': bad})

    def test_actual_verifier_qualifier_rejects_missing_both_modes_and_unqualified_children(self):
        import textwrap
        root = Path(__file__).resolve().parents[2]
        raw = (root / '.github/workflows/resource-market-ci.yml').read_text()
        marker = '          def qualify_enrollment_cli(rows):\n'
        call = '          enrollment_cli_passed = qualify_enrollment_cli(events)\n'
        receipt = "          print('YNX_ENROLLMENT_VERIFIER_DATA_ONLY ' + json.dumps(dict(requiredPassed=enrollment_cli_passed, sourceQualified=False, currentEligibility='UNKNOWN', operationIdentity='UNKNOWN', nativeGrant=False), sort_keys=True))\n"
        self.assertEqual(raw.count(marker), 1)
        self.assertEqual(raw.count(call), 1)
        self.assertEqual(raw.count(receipt), 1)
        start = raw.index(marker);end = raw.index(call, start)
        scope = {}
        exec(compile(textwrap.dedent(raw[start:end]), '<actual-enrollment-cli-guard>', 'exec'), scope)
        qualify = scope['qualify_enrollment_cli']
        package = 'github.com/JiahaoAlbus/YNX-Chain/cmd/ynx-consensus-proof-verify'
        name = 'TestPQLabEnrollmentVerifierNormalEntryAndOriginalRefusals'
        names = [name, name + '/legacy-funding', name + '/pq-funding', name + '/pq-funding/refusal']
        rows = [dict(Package=package, Action='start')] + [dict(Package=package, Test=n, Action=a) for n in names for a in ('run', 'pass')] + [dict(Package=package, Action='pass')]
        self.assertEqual(qualify(rows), [name])
        bad = [[], rows[:-1], rows + [rows[1]], [dict(e, Package='foreign') if i==1 else e for i,e in enumerate(rows)]]
        for target in names:
            if target in names[:3]:
                bad.append([e for e in rows if e.get('Test') != target])
            for outcome in ('fail', 'skip'):
                bad.append([dict(e, Action=outcome) if e.get('Test') == target and e['Action'] == 'pass' else e for e in rows])
        for changed in bad:
            with self.assertRaises(RuntimeError):
                qualify(changed)


class HistoryPolicyScopeCIControls(unittest.TestCase):
    def test_actual_scope_qualifier_rejects_missing_duplicate_foreign_and_skip(self):
        import textwrap
        root=Path(__file__).resolve().parents[2]
        raw=(root/'.github/workflows/resource-market-ci.yml').read_text()
        self.assertEqual(raw.count('          history_policy_scope_required = '),1)
        start=raw.index('          history_policy_scope_required = ')
        end=raw.index('          ethers_required = ',start)
        source=textwrap.dedent(raw[start:end]);code=compile(source,'<original-history-policy-guard>','exec')
        names=['TestHistoryPolicyCallScopeMutationAndLifetime','TestHistoryPolicyCallOversizeFallsBackWithoutClone','TestHistoryPolicyEqualMatchesDeepEqual']
        package='github.com/JiahaoAlbus/YNX-Chain/internal/chain'
        rows=[dict(Package=package,Test=name,Action=action) for name in names for action in ('run','pass')]
        exec(code,{'rows':rows})
        for i,event in enumerate(rows):
            for bad in (rows[:i]+rows[i+1:],rows[:i]+[event]+rows[i:],rows[:i]+[dict(event,Package='foreign')]+rows[i+1:]):
                with self.assertRaises(RuntimeError):exec(code,{'rows':bad})
            if event['Action']=='pass':
                for action in ('skip','fail'):
                    with self.assertRaises(RuntimeError):exec(code,{'rows':rows[:i]+[dict(event,Action=action)]+rows[i+1:]})
class SyntheticClockReceiptControls(unittest.TestCase):
    def test_original_clock_ab_receipt_accepts_split_output_and_rejects_bad_events(self):
        import os, tempfile
        root = Path(__file__).resolve().parents[2]
        script = (root / 'scripts/verify/pq-clock-ab-ci.sh').read_text()
        program = script.split("python3 -B - <<'PY'\n", 1)[1].rsplit('\nPY\n', 1)[0]
        package = 'github.com/JiahaoAlbus/YNX-Chain/cmd/ynx-comet'
        name = 'TestSyntheticClockFinalizeOverheadIndependent'
        order = 'TestSyntheticClockMedianPreservesPairedOrder'
        source = 'a' * 40
        chunks = ['SYNTHETIC_CLOCK_FINALIZE_AB/v1 source=' + source + ' height=2 ', 'independentFinality=false\n']
        rows = [dict(Package=package, Action='start')]
        for test in (name, order):
            rows.append(dict(Package=package, Test=test, Action='run'))
            if test == name:
                rows += [dict(Package=package, Test=test, Action='output', Output=chunk) for chunk in chunks]
            rows.append(dict(Package=package, Test=test, Action='pass'))
        rows.append(dict(Package=package, Action='pass'))
        with tempfile.TemporaryDirectory(prefix='ynx-clock-split-') as directory, patch.dict(os.environ, RUNNER_TEMP=directory, GITHUB_SHA=source):
            target = Path(directory) / 'ynx-clock-ab-tests.jsonl'
            def execute(events):
                target.write_text(''.join(json.dumps(e) + '\n' for e in events))
                exec(compile(program, '<actual-clock-ab-receipt>', 'exec'), {})
            execute(rows)
            bad = [rows[:2] + rows[3:], rows + [rows[2]],
                   [rows[0], rows[2], rows[1]] + rows[3:],
                   rows[:3] + [rows[4], rows[3]] + rows[5:],
                   rows[:3] + rows[4:] + [rows[3]],
                   rows[:4] + [rows[-1]] + rows[4:-1],
                   rows[:5] + [rows[-1]] + rows[5:-1],
                   [rows[5]] + rows[:5] + rows[6:],
                   rows[:-1],
                   [dict(row, Package='foreign') if i == 3 else row for i, row in enumerate(rows)],
                   [dict(row, Test=order) if i == 3 else row for i, row in enumerate(rows)],
                   [dict(row, Output=row['Output'].replace(source, 'b'*40)) if i == 2 else row for i, row in enumerate(rows)],
                   [dict(row, Output='independentFinality=true\n') if i == 3 else row for i, row in enumerate(rows)],
                   [dict(row, Output='independentFinality=false independentFinality=false\n') if i == 3 else row for i, row in enumerate(rows)],
                   [dict(row, Output='x'*65537) if i == 3 else row for i, row in enumerate(rows)],
                   rows + [dict(Package=package, Test=name + '/child', Action='skip')],
                   rows + [dict(Package=package, Test=name, Action='fail')]]
            for changed in bad:
                with self.assertRaises(RuntimeError):
                    execute(changed)
            target.write_bytes(b' ' * (8 * 1024 * 1024 + 1))
            with self.assertRaisesRegex(RuntimeError, 'event stream oversized'):
                exec(compile(program, '<actual-clock-ab-receipt>', 'exec'), {})
            target.write_text(''.join(json.dumps(e) + '\n' for e in rows))
            with patch.dict(os.environ, GITHUB_SHA='not-a-source'):
                with self.assertRaisesRegex(RuntimeError, 'source identity malformed'):
                    exec(compile(program, '<actual-clock-ab-receipt>', 'exec'), {})
            head = 'SYNTHETIC_CLOCK_FINALIZE_AB/v1 source=' + source + ' padding='
            tail = ' allocBytesOn=[334'
            first = head + 'x' * (1024 - len(head) - len(tail)) + tail
            second_head = '896 333608] independentFinality=false padding='
            second = second_head + 'y' * (240 - len(second_head)) + '\n'
            self.assertEqual((len(first.encode()), len(second.encode())), (1024, 241))
            exact = [dict(row, Output=(first if i == 2 else second)) if i in (2, 3) else row for i, row in enumerate(rows)]
            with patch.dict(os.environ, GITHUB_SHA=source):
                target.write_text(''.join(json.dumps(e) + '\n' for e in exact))
                scope = {}
                exec(compile(program, '<actual-clock-ab-receipt>', 'exec'), scope)
                joined = scope['qualify_result'](exact, source)
            self.assertEqual(joined, first + second.rstrip('\n'))
            self.assertEqual([int(n) for n in re.search(r'allocBytesOn=\[([^]]+)\]', joined).group(1).split()], [334896, 333608])

    def test_actual_clock_qualifier_rejects_missing_duplicated_foreign_and_skip(self):
        import ast, textwrap
        root = Path(__file__).resolve().parents[2]
        raw = (root / '.github/workflows/resource-market-ci.yml').read_text()
        _, steps = workflow_steps(raw, 'focused-go')
        step = next(x for x in steps if x.startswith('      - name: Verify synthetic local Commit monotonic boundary\n'))
        start=step.index('          def qualify_clock(events):\n');end=step.index('          print(\'YNX_SYNTHETIC_CLOCK_FINALIZE_DATA_ONLY',start)
        tree=ast.parse(textwrap.dedent(step[start:end]));fn=tree.body[0]
        required=ast.literal_eval(next(n.value for n in fn.body if isinstance(n,ast.Assign) and isinstance(n.targets[0],ast.Name) and n.targets[0].id=='required'))
        scope={};exec(compile(tree,'<actual-clock-qualifier>','exec'),scope);qualify=scope['qualify_clock']
        prefix='github.com/JiahaoAlbus/YNX-Chain/'
        rows=[]
        for pkg,names in required.items():
            rows.append(dict(Package=prefix+pkg,Action='start'))
            for name in names:
                rows += [dict(Package=prefix+pkg,Test=name,Action=action) for action in ('run','pass')]
            rows.append(dict(Package=prefix+pkg,Action='pass'))
        self.assertEqual(len(qualify(rows)),sum(len(v) for v in required.values()))
        for i,event in enumerate(rows):
            for bad in (rows[:i]+rows[i+1:],rows[:i]+[event]+rows[i:],rows[:i]+[dict(event,Package='foreign')]+rows[i+1:]):
                with self.assertRaises(RuntimeError):qualify(bad)
            if event['Action']=='pass' and event.get('Test'):
                for action in ('skip','fail','build-fail'):
                    with self.assertRaises(RuntimeError):qualify(rows[:i]+[dict(event,Action=action)]+rows[i+1:])

    def test_original_marker_shell_preserves_failed_go_events_and_exit(self):
        import os, subprocess, tempfile, textwrap
        root = Path(__file__).resolve().parents[2]
        raw = (root / '.github/workflows/resource-market-ci.yml').read_text()
        _, steps = workflow_steps(raw, 'focused-go')
        step = next(x for x in steps if x.startswith('      - name: Verify synthetic local Commit monotonic boundary\n'))
        start=step.index('          set +e\n');end=step.index("          python3 -B - <<'PY'",start)
        program=textwrap.dedent(step[start:end])
        with tempfile.TemporaryDirectory(prefix='ynx-clock-shell-control-') as directory:
            fake=Path(directory)/'go'
            fake.write_text('#!/bin/sh\nprintf \'%s\\n\' \'{"Action":"fail"}\'\nexit 17\n')
            fake.chmod(0o700)
            env=dict(os.environ,PATH=directory+os.pathsep+os.environ['PATH'],RUNNER_TEMP=directory)
            result=subprocess.run(['/bin/bash','-e','-c',program],env=env,text=True,capture_output=True,timeout=10)
        self.assertEqual(result.returncode,17)
        self.assertEqual(result.stdout.splitlines(),['YNX-COMMIT-CLOCK-TEST-JSON-BEGIN/v1','{"Action":"fail"}','YNX-COMMIT-CLOCK-TEST-JSON-END/v1'])
        self.assertEqual(result.stderr,'')

class FreshClientWorkflowTransportControls(unittest.TestCase):
    """Synthetic API-only tests; no client build, execution or network."""
    @classmethod
    def setUpClass(cls):
        import sys
        directory = str(Path(__file__).resolve().parents[1] / 'verify')
        if directory not in sys.path:
            sys.path.insert(0, directory)
        import pq_fresh_client_workflow as flow
        import test_pq_fresh_client_same_run as fixture
        cls.flow, cls.fixture = flow, fixture

    @staticmethod
    def assert_v2_contract(raw):
        _,steps=workflow_steps(raw,'protocol-delivery')
        def one(name):
            found=[s for s in steps if s.startswith('      - name: '+name+'\n')]
            if len(found)!=1: raise AssertionError('unique v2 DATA step required')
            return found[0]
        receive=one('Receive the exact normal fresh performance client without executing it')
        evidence=one('Preserve original same-run client API DATA')
        seal=one('Seal same-run original client DATA capsule')
        inspect=one('Verify same-run client capsule DATA without running it')
        upload=one('Retain verified same-run client capsule DATA')
        partial=one('Preserve failed partial same-run client capsule DATA')
        boundary=one('Preserve missing original fresh business supply boundary')
        old=one('Seal the independent fresh paired-business public inputs without executing them')
        if not (steps.index(receive)<steps.index(evidence)<steps.index(seal)<steps.index(inspect)<steps.index(upload)<steps.index(partial)<steps.index(boundary)<steps.index(old)):
            raise AssertionError('v2 DATA step order differs')
        for step in (receive,seal,inspect):
            for key in ('producer-job-id','producer-files','artifact-id','artifact-digest','go-version'):
                if '${{ needs.fresh-client-source.outputs.'+key+' }}' not in step: raise AssertionError('direct producer output missing')
        for value in ('pq_fresh_client_workflow.py receive --checkout "$GITHUB_WORKSPACE"',
                      '--verified-output "$RUNNER_TEMP/ynx-fresh-client-inbound/client"',
                      "if [[ \"$GITHUB_REF\" == 'refs/heads/codex/ynx-pq-perf-integration' ]]; then",'\n          else\n'):
            if value not in receive: raise AssertionError('same-run/legacy receiver route differs')
        if "github.ref == 'refs/heads/codex/ynx-pq-perf-integration' && steps.pqfreshclient.outcome == 'success'" not in seal:
            raise AssertionError('v2 seal original receiver required')
        for value in ('pq_fresh_client_workflow.py binding','pq_fresh_client_data_v2.py seal',
                      '--evidence-root "$RUNNER_TEMP/ynx-fresh-client-api-evidence"',
                      '--client-dir "$RUNNER_TEMP/ynx-fresh-client-inbound/client"',
                      "'sourceOnly'",'YNX-FRESH-CLIENT-CAPSULE-DATA/v3'):
            # The JSON field sourceOnly uses double quotes in the actual Python command.
            if value == "'sourceOnly'": value='"sourceOnly"'
            if value not in seal: raise AssertionError('v2 seal binding missing')
        for value in ('pq_fresh_client_workflow.py binding','pq_fresh_client_data_v2.py inspect',
                      '${{ steps.pqfreshv2seal.outputs.manifest-sha256 }}','--manifest-sha256 "$YNX_FRESH_CAPSULE_SHA256"',
                      "steps.pqfreshv2seal.outcome == 'success'"):
            if value not in inspect: raise AssertionError('v2 inspect independent binding missing')
        if "steps.pqfreshv2inspect.outcome == 'success'" not in upload or '        id: pqfreshv2upload\n' not in upload or 'ynx-fresh-client-capsule-data-v3-${{ github.sha }}-${{ github.run_id }}-${{ github.run_attempt }}' not in upload:
            raise AssertionError('v2 DATA artifact gate differs')
        expected_partial=("      - name: Preserve failed partial same-run client capsule DATA\n"
            "        if: ${{ !cancelled() && github.ref == 'refs/heads/codex/ynx-pq-perf-integration' && (steps.pqfreshv2seal.outcome == 'failure' || steps.pqfreshv2inspect.outcome == 'failure') }}\n"
            "        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02\n"
            "        with:\n"
            "          name: ynx-fresh-client-capsule-FAILED-PARTIAL-${{ github.sha }}-${{ github.run_id }}-${{ github.run_attempt }}\n"
            "          path: ${{ runner.temp }}/ynx-fresh-client-inbound/capsule/\n"
            "          if-no-files-found: warn\n"
            "          retention-days: 7\n")
        if partial != expected_partial: raise AssertionError('failed partial cannot be presented as verified')
        if boundary != ("      - name: Preserve missing original fresh business supply boundary\n"
                        "        if: ${{ success() && steps.pqfreshv2upload.outcome == 'success' }}\n"
                        "        run: |\n"
                        "          echo 'ORIGINAL_FRESH_BUSINESS_SUPPLY_NOT_SUPPLIED: same-run client DATA is not the complete original paired-business supply' >&2\n"
                        "          exit 1\n"):
            raise AssertionError('missing original business supply must fail closed')
        if "github.ref != 'refs/heads/codex/ynx-pq-perf-integration'" not in old:
            raise AssertionError('v1 route must retain old identity')
        _,focused=workflow_steps(raw,'focused-go')
        prepare=next(s for s in focused if '        id: pqfreshprepare\n' in s)
        if 'pq_fresh_client_data_v2' in prepare or 'pqfreshv2' in prepare:
            raise AssertionError('v2 DATA cannot enter original runtime path')
        for step in (receive,seal,inspect,upload):
            if 'continue-on-error:' in step or '|| true' in step: raise AssertionError('v2 failures cannot be softened')

    def test_v2_data_capsule_keeps_same_run_and_original_runtime_separate(self):
        raw=(Path(__file__).resolve().parents[2]/'.github/workflows/resource-market-ci.yml').read_text()
        self.assert_v2_contract(raw)
        for before,after in (('needs.fresh-client-source.outputs.producer-files','needs.focused-go.outputs.inputs-artifact-id'),
                             ('--manifest-sha256 "$YNX_FRESH_CAPSULE_SHA256"','--manifest-sha256 "$GITHUB_SHA"'),
                             ("steps.pqfreshv2inspect.outcome == 'success'",'true'),
                             ("steps.pqfreshv2upload.outcome == 'success'",'true'),
                             ("ORIGINAL_FRESH_BUSINESS_SUPPLY_NOT_SUPPLIED: same-run client DATA is not the complete original paired-business supply",'OK'),
                             ("github.ref != 'refs/heads/codex/ynx-pq-perf-integration' && steps.pqfreshclient.outcome",'steps.pqfreshclient.outcome')):
            changed=raw.replace(before,after,1);self.assertNotEqual(changed,raw)
            with self.subTest(before=before),self.assertRaises(AssertionError): self.assert_v2_contract(changed)
        boundary=next(s for s in workflow_steps(raw,'protocol-delivery')[1] if s.startswith('      - name: Preserve missing original fresh business supply boundary\n'))
        for changed in (raw.replace(boundary,'',1),raw.replace(boundary,boundary.replace('          exit 1\n','          exit 0\n',1),1)):
            self.assertNotEqual(changed,raw)
            with self.assertRaises(AssertionError): self.assert_v2_contract(changed)
        partial=next(s for s in workflow_steps(raw,'protocol-delivery')[1] if s.startswith('      - name: Preserve failed partial same-run client capsule DATA\n'))
        for changed in (raw.replace(partial,'',1),raw.replace(partial,partial.replace('FAILED-PARTIAL','data-v2',1),1),raw.replace(partial,partial.replace('if-no-files-found: warn','if-no-files-found: error',1),1)):
            self.assertNotEqual(changed,raw)
            with self.assertRaises(AssertionError): self.assert_v2_contract(changed)

    def test_v2_missing_business_boundary_runs_the_actual_shell(self):
        import subprocess, textwrap
        raw=(Path(__file__).resolve().parents[2]/'.github/workflows/resource-market-ci.yml').read_text()
        boundary=next(s for s in workflow_steps(raw,'protocol-delivery')[1] if s.startswith('      - name: Preserve missing original fresh business supply boundary\n'))
        program=textwrap.dedent(boundary.split('        run: |\n',1)[1])
        result=subprocess.run(['bash','-e','-c',program],capture_output=True,text=True,timeout=5)
        self.assertEqual(result.returncode,1);self.assertEqual(result.stdout,'')
        self.assertEqual(result.stderr,'ORIGINAL_FRESH_BUSINESS_SUPPLY_NOT_SUPPLIED: same-run client DATA is not the complete original paired-business supply\n')

    def test_same_run_source_job_and_original_branch_gating_are_exact(self):
        raw=(Path(__file__).resolve().parents[2]/'.github/workflows/resource-market-ci.yml').read_text()
        job,steps=workflow_steps(raw,'fresh-client-source')
        self.assertIn("    if: github.event_name == 'push' && github.ref == 'refs/heads/codex/ynx-pq-perf-integration' && github.run_attempt == 1\n",job)
        self.assertIn("          go-version: '1.26.11'\n",job)
        for field in ("GOENV: 'off'","GOWORK: 'off'","GOTOOLCHAIN: local","GOFLAGS: ''","GOEXPERIMENT: ''",
                      "GO111MODULE: 'on'","GOOS: linux","GOARCH: amd64","GOAMD64: v1","CGO_ENABLED: '1'","CC: gcc"):
            self.assertIn(field,job)
        for output in ('producer-job-id','producer-files','go-version','artifact-id','artifact-digest'):
            self.assertIn('      '+output+': ${{ steps.',job)
        for item in ('ref: ${{ github.sha }}','persist-credentials: false',
                     'https://github.com/JiahaoAlbus/YNX-Chain.git 491188519d038b361ce04faa80137e79a409bd0e',
                     'pq_fresh_client_workflow.py identify --checkout "$GITHUB_WORKSPACE"',
                     'pq_fresh_client_workflow.py verify --checkout "$GITHUB_WORKSPACE"',
                     'pq_fresh_client_same_run.py produce --checkout "$RUNNER_TEMP/ynx-fresh-client-source"',
                     'unset GH_TOKEN',"'import sys;sys.path.insert(0,\"scripts/verify\");import pq_fresh_client_same_run as m; print(\"\\n\".join(m.EMPTY_BUILD_ENV))'",
                     'name: ynx-fresh-client-data-${{ github.sha }}-${{ github.run_id }}-${{ github.run_attempt }}'):
            self.assertIn(item,job)
        self.assertNotIn('continue-on-error:',job)
        for name in (self.flow.core.CHECKOUT,self.flow.core.BUILD,self.flow.core.UPLOAD):
            self.assertEqual(sum(step.startswith('      - name: '+name+'\n') for step in steps),1)
        delivery,_=workflow_steps(raw,'protocol-delivery')
        self.assertIn('!cancelled()',delivery)
        self.assertIn("github.ref == 'refs/heads/codex/ynx-pq-perf-integration' && needs.fresh-client-source.result == 'success'",delivery)
        self.assertIn("github.ref != 'refs/heads/codex/ynx-pq-perf-integration' && needs.fresh-client-source.result == 'skipped'",delivery)
        # Explicit status function prevents GitHub's implicit success() from
        # skipping old routes when the integration-only producer is skipped.
        for integration,result,cancelled,want in ((True,'success',False,True),(True,'failure',False,False),
                                                   (True,'skipped',False,False),(False,'skipped',False,True),
                                                   (False,'failure',False,False),(False,'skipped',True,False)):
            self.assertEqual(not cancelled and ((integration and result=='success') or (not integration and result=='skipped')),want)

    def test_same_run_job_rejects_missing_dependency_or_source_protection(self):
        raw=(Path(__file__).resolve().parents[2]/'.github/workflows/resource-market-ci.yml').read_text()
        assert_workflow_contract(raw)
        delivery,_=workflow_steps(raw,'protocol-delivery')
        for old,new in (("needs.fresh-client-source.result == 'success'",'true'),
                        ("needs.fresh-client-source.result == 'skipped'",'true'),
                        ('!cancelled()', 'true')):
            changed=raw.replace(delivery,delivery.replace(old,new,1),1)
            self.assertNotEqual(changed,raw)
            with self.subTest(old=old),self.assertRaises(AssertionError): assert_workflow_contract(changed)

    def test_original_job_identity_rejects_foreign_or_ambiguous_context(self):
        flow, f = self.flow, self.fixture
        _, jobs, _, binding, _ = f.fixture()
        job = jobs['jobs'][0]
        job['status'], job['conclusion'], job['runner_name'] = 'in_progress', None, 'runner-1'
        job['steps'][1].update(status='in_progress', conclusion=None)
        kw = dict(run_id=f.RUN, source=f.S, attempt=1, runner_name='runner-1')
        self.assertEqual(flow.producer_identity(jobs, **kw), f.JOB)
        for key, bad in (('run_id', f.RUN+1), ('head_sha', 'f'*40), ('runner_name', 'wrong'),
                         ('run_attempt', 2), ('status', 'completed')):
            changed = copy.deepcopy(jobs); changed['jobs'][0][key] = bad
            with self.subTest(key=key), self.assertRaises(ValueError):
                flow.producer_identity(changed, **kw)
        changed = copy.deepcopy(jobs); changed['jobs'].append(copy.deepcopy(job)); changed['total_count'] = 2
        with self.assertRaises(ValueError): flow.producer_identity(changed, **kw)
        changed = copy.deepcopy(jobs); changed['total_count'] = 2
        with self.assertRaises(ValueError): flow.producer_identity(changed, **kw)
        changed = copy.deepcopy(jobs); changed['jobs'][0]['steps'][1]['number'] = 1
        with self.assertRaises(ValueError): flow.producer_identity(changed, **kw)
        changed = copy.deepcopy(jobs); other = copy.deepcopy(job)
        other.update(id=f.JOB+1, name='other', head_sha='f'*40)
        changed['jobs'].append(other); changed['total_count'] = 2
        with self.assertRaises(ValueError): flow.producer_identity(changed, **kw)

    def test_official_metadata_precedes_one_exact_archive_read(self):
        flow, f = self.flow, self.fixture
        run, jobs, artifact, binding, blob = f.fixture()
        values = [json.dumps(x).encode() for x in (run, jobs, artifact)] + [blob]
        calls = []
        def fetch(path, limit):
            calls.append((path, limit)); return values[len(calls)-1]
        self.assertEqual(flow.read_official(binding, fetch), (run, jobs, artifact, blob))
        self.assertEqual([x[0] for x in calls], [flow.API+'runs/12', flow.API+'runs/12/jobs?per_page=100',
                         flow.API+'artifacts/31', flow.API+'artifacts/31/zip'])
        artifact['id'] += 1; values[2] = json.dumps(artifact).encode(); calls.clear()
        with self.assertRaises(ValueError): flow.read_official(binding, fetch)
        self.assertEqual(len(calls), 3)

    def test_checkout_clean_bytes_and_outside_paths(self):
        import subprocess, tempfile
        flow = self.flow
        with tempfile.TemporaryDirectory() as tmp:
            parent = Path(tmp).resolve(); checkout = parent/'source'; checkout.mkdir()
            def git(*args):
                return subprocess.check_output(['git', *args], cwd=checkout, text=True).strip()
            git('init', '-q'); git('config', 'user.name', 'Source control')
            git('config', 'user.email', 'source-control@invalid.example')
            for leaf in flow.SOURCE_LEAVES:
                target = checkout/leaf; target.parent.mkdir(parents=True, exist_ok=True); target.write_text('original\n')
            (checkout/'.gitignore').write_text('ignored/\n')
            git('add', '.'); git('commit', '-qm', 'pinned')
            source, tree = git('rev-parse', 'HEAD'), git('rev-parse', 'HEAD^{tree}')
            self.assertEqual(flow.verify_checkout(checkout, source), tree)
            target = checkout/flow.SOURCE_LEAVES[1]; target.write_text('changed\n')
            with self.assertRaises(ValueError): flow.verify_checkout(checkout, source)
            git('checkout', '--', flow.SOURCE_LEAVES[1]); (checkout/'untracked').write_text('extra')
            with self.assertRaises(ValueError): flow.verify_checkout(checkout, source)
            (checkout/'untracked').unlink(); (checkout/'ignored').mkdir()
            with self.assertRaises(ValueError): flow.outside_checkout(checkout, checkout/'ignored')
            alias = parent/'alias'; alias.symlink_to(parent, target_is_directory=True)
            with self.assertRaises(ValueError): flow.outside_checkout(checkout, alias)
            flow.outside_checkout(checkout, parent)

    def test_receive_cli_uses_exact_needs_and_rejects_missing_or_changed_files(self):
        import os, subprocess, sys, tempfile
        from unittest.mock import patch
        flow, f = self.flow, self.fixture
        with tempfile.TemporaryDirectory() as tmp:
            parent=Path(tmp).resolve(); checkout=parent/'source'; checkout.mkdir()
            def git(*args): return subprocess.check_output(['git',*args],cwd=checkout,text=True).strip()
            git('init','-q'); git('config','user.name','Source control'); git('config','user.email','source-control@invalid.example')
            for leaf in flow.SOURCE_LEAVES:
                target=checkout/leaf; target.parent.mkdir(parents=True,exist_ok=True); target.write_text('original\n')
            git('add','.'); git('commit','-qm','pinned')
            source,tree=git('rev-parse','HEAD'),git('rev-parse','HEAD^{tree}')
            with patch.object(f,'S',source), patch.object(f,'T',tree):
                run,jobs,artifact,binding,blob=f.fixture()
            responses=[json.dumps(x).encode() for x in (run,jobs,artifact)]+[blob]
            scratch=parent/'scratch'; scratch.mkdir(mode=0o700)
            evidence=parent/'evidence'; evidence.mkdir(mode=0o700)
            env={'GITHUB_SHA':source,'GITHUB_RUN_ID':str(f.RUN),'GITHUB_RUN_ATTEMPT':'1',
                 'GITHUB_EVENT_NAME':'push','GITHUB_REPOSITORY':flow.core.REPO_NAME,
                 'GITHUB_SERVER_URL':'https://github.com','GITHUB_API_URL':'https://api.github.com',
                 'GITHUB_REF':'refs/heads/'+flow.core.HEAD_BRANCH,'YNX_FRESH_CLIENT_PRIVATE_EVIDENCE':str(evidence)}
            args=['workflow','receive','--checkout',str(checkout),'--producer-job-id',str(f.JOB),
                  '--artifact-id',str(f.AID),'--artifact-digest',binding['artifactDigest'],
                  '--go-version',binding['goVersion'],'--producer-files',json.dumps(binding['producerFiles']),
                  '--scratch-parent',str(scratch),'--verified-output',str(parent/'verified')]
            real_read=flow.read_official
            def invoke(argv,extra=None):
                calls=[]
                def fetch(path,limit): calls.append(path); return responses[len(calls)-1]
                with patch.dict(os.environ,{**env, **(extra or {})},clear=False), patch.object(sys,'argv',argv), \
                     patch.object(flow,'read_official',side_effect=lambda b:real_read(b,fetch)), \
                     patch.object(flow.core,'inspect_embedded'):
                    flow.main()
                return calls
            with contextlib.redirect_stdout(io.StringIO()): self.assertEqual(len(invoke(args)),4)
            self.assertEqual({p.name for p in (parent/'verified').iterdir()}, flow.core.MEMBERS)
            bindargs=args[:args.index('--scratch-parent')]; bindargs[1]='binding'
            bindargs[bindargs.index('--artifact-digest')+1]=binding['artifactDigest'].split(':',1)[1]
            output=io.StringIO()
            with contextlib.redirect_stdout(output): invoke(bindargs)
            self.assertEqual(json.loads(output.getvalue()),binding)
            missing=args.copy(); i=missing.index('--producer-files'); del missing[i:i+2]
            with self.assertRaises(SystemExit), contextlib.redirect_stderr(io.StringIO()): invoke(missing)
            changed=args.copy(); i=changed.index('--producer-files')+1; pins=copy.deepcopy(binding['producerFiles']); pins['SOURCE.json']['sha256']='0'*64
            changed[i]=json.dumps(pins); changed[changed.index('--verified-output')+1]=str(parent/'invalid')
            with self.assertRaises(ValueError): invoke(changed)
            self.assertFalse((parent/'invalid').exists())
            for key, value in (('GITHUB_API_URL','https://untrusted.example'),('GITHUB_SERVER_URL','https://untrusted.example')):
                with self.subTest(key=key), self.assertRaises(ValueError): invoke(args,{key:value})

    def test_actual_cli_transport_and_v2_capsule_use_one_synthetic_source(self):
        import os, subprocess, sys, tempfile
        from unittest.mock import patch
        flow,f=self.flow,self.fixture; source_root=Path(__file__).resolve().parents[2]
        with tempfile.TemporaryDirectory() as tmp:
            parent=Path(tmp).resolve(); checkout=parent/'source'; checkout.mkdir()
            def git(*args): return subprocess.check_output(['git',*args],cwd=checkout,text=True).strip()
            git('init','-q'); git('config','user.name','Source control'); git('config','user.email','source-control@invalid.example')
            for leaf in flow.SOURCE_LEAVES:
                target=checkout/leaf; target.parent.mkdir(parents=True,exist_ok=True); target.write_bytes((source_root/leaf).read_bytes())
            git('add','.'); git('commit','-qm','same-source')
            source,tree=git('rev-parse','HEAD'),git('rev-parse','HEAD^{tree}')
            with patch.object(f,'S',source),patch.object(f,'T',tree): run,jobs,artifact,binding,blob=f.fixture()
            fixture_dir=parent/'api';fixture_dir.mkdir(mode=0o700)
            for name,value in (('run',json.dumps(run).encode()),('jobs',json.dumps(jobs).encode()),('artifact',json.dumps(artifact).encode()),('zip',blob)):
                (fixture_dir/name).write_bytes(value)
            import zipfile
            with zipfile.ZipFile(io.BytesIO(blob)) as z: (fixture_dir/'info').write_bytes(z.read('go-build-info.txt'))
            bin_dir=parent/'bin';bin_dir.mkdir();gh=bin_dir/'gh';go=bin_dir/'go'
            gh.write_text('#!'+sys.executable+'\nimport os,sys\nfrom pathlib import Path\na=sys.argv[1:]; assert a[:5]==["api","--hostname","github.com","--method","GET"]; p=a[5]; m={"runs/12":"run","runs/12/jobs?per_page=100":"jobs","artifacts/31":"artifact","artifacts/31/zip":"zip"}; sys.stdout.buffer.write((Path(os.environ["SYNTHETIC_API"])/m[p.removeprefix("repos/JiahaoAlbus/YNX-Chain/actions/")]).read_bytes())\n');gh.chmod(0o700)
            go.write_text('#!/bin/sh\n[ "$1" = version ] && [ "$2" = -m ] || exit 3\ncat "$SYNTHETIC_API/info"\n');go.chmod(0o700)
            evidence=parent/'evidence';evidence.mkdir(mode=0o700); scratch=parent/'scratch';scratch.mkdir(mode=0o700)
            inbound=parent/'inbound';inbound.mkdir(mode=0o700)
            env={**os.environ,'PATH':str(bin_dir)+os.pathsep+os.environ['PATH'],'SYNTHETIC_API':str(fixture_dir),
                 'GH_TOKEN':'SYNTHETIC-TOKEN','GITHUB_SHA':source,'GITHUB_RUN_ID':str(f.RUN),'GITHUB_RUN_ATTEMPT':'1',
                 'GITHUB_EVENT_NAME':'push','GITHUB_REPOSITORY':flow.core.REPO_NAME,'GITHUB_SERVER_URL':'https://github.com',
                 'GITHUB_API_URL':'https://api.github.com','GITHUB_REF':'refs/heads/'+flow.core.HEAD_BRANCH,
                 'YNX_FRESH_CLIENT_PRIVATE_EVIDENCE':str(evidence)}
            py=[sys.executable,'-B']; workflow=str(checkout/'scripts/verify/pq_fresh_client_workflow.py'); capsule=str(checkout/'scripts/verify/pq_fresh_client_data_v2.py')
            direct=['--checkout',str(checkout),'--producer-job-id',str(f.JOB),'--artifact-id',str(f.AID),
                    '--artifact-digest',binding['artifactDigest'],'--go-version',binding['goVersion'],'--producer-files',json.dumps(binding['producerFiles'])]
            def call(argv): return subprocess.check_output(py+argv,cwd=checkout,env=env,text=True,stderr=subprocess.PIPE,timeout=20)
            producer_evidence=parent/'producer-evidence';producer_evidence.mkdir(mode=0o700)
            running=copy.deepcopy(jobs);running['jobs'][0].update(status='in_progress',conclusion=None,runner_name='runner-1')
            running['jobs'][0]['steps'][1].update(status='in_progress',conclusion=None)
            (fixture_dir/'jobs').write_text(json.dumps(running));env['YNX_FRESH_CLIENT_PRIVATE_EVIDENCE']=str(producer_evidence);env['RUNNER_NAME']='runner-1'
            self.assertEqual(json.loads(call([workflow,'identify','--checkout',str(checkout)]))['producerJobId'],f.JOB)
            (fixture_dir/'jobs').write_text(json.dumps(jobs));env['YNX_FRESH_CLIENT_PRIVATE_EVIDENCE']=str(evidence)
            got=json.loads(call([workflow,'receive',*direct,'--scratch-parent',str(scratch),'--verified-output',str(inbound/'client')]))
            self.assertEqual(got['binding'],binding); self.assertFalse(got['authorityGranted'])
            b1=call([workflow,'binding',*direct]).encode(); bp=inbound/'binding.json';bp.write_bytes(b1);bp.chmod(0o600)
            result=json.loads(call([capsule,'seal','--binding',str(bp),'--evidence-root',str(evidence),'--client-dir',str(inbound/'client'),'--output',str(inbound/'capsule'),'--scratch-parent',str(scratch)]))
            self.assertFalse(result['executionAuthorized']); self.assertEqual(result['normalRunCompletion'],'NOT_SUPPLIED')
            b2=call([workflow,'binding',*direct]).encode(); self.assertEqual(b1,b2);bp2=inbound/'binding2.json';bp2.write_bytes(b2);bp2.chmod(0o600)
            result2=json.loads(call([capsule,'inspect','--capsule',str(inbound/'capsule'),'--binding',str(bp2),'--manifest-sha256',result['manifestSHA256'],'--scratch-parent',str(scratch),'--verified-output',str(inbound/'rechecked')]))
            self.assertFalse(result2['runtimeExecuted']); self.assertEqual({x.name for x in (inbound/'rechecked').iterdir()},flow.core.MEMBERS)

    def test_original_evidence_fd_rejects_directory_rebind_and_keeps_first_cause(self):
        import os, tempfile
        from unittest.mock import patch
        flow=self.flow
        with tempfile.TemporaryDirectory() as tmp:
            parent=Path(tmp).resolve(); directory=parent/'owned'; directory.mkdir(mode=0o700)
            p0,d0=parent.lstat(),directory.lstat(); directory.rename(parent/'original')
            other=parent/'foreign'; other.mkdir(mode=0o700); directory.symlink_to(other,target_is_directory=True)
            with self.assertRaises(OSError): flow.retain_evidence(parent,directory,p0,d0,{'stdout.bin':b'original'})
            self.assertEqual(list(other.iterdir()),[])
        with tempfile.TemporaryDirectory() as tmp:
            parent=Path(tmp).resolve(); directory=parent/'owned'; directory.mkdir(mode=0o700)
            real_close=os.close
            def close_error(fd): real_close(fd); raise OSError('controlled close')
            with patch.object(flow.os,'write',return_value=0), patch.object(flow.os,'close',side_effect=close_error):
                with self.assertRaises(ValueError) as original:
                    flow.retain_evidence(parent,directory,parent.lstat(),directory.lstat(),{'stdout.bin':b'original'})
            self.assertTrue(any('additional close failure' in x for x in original.exception.__notes__))

        # All transport faults below use an in-memory Popen replacement.  No
        # actual API request or child process is started by these controls.
        from unittest.mock import Mock
        class NoteFailure(OSError):
            def add_note(self, _note):
                raise RuntimeError('controlled annotation failure')
        class Unprintable(OSError):
            def __str__(self):
                raise RuntimeError('controlled formatting failure')
        with tempfile.TemporaryDirectory() as tmp:
            env={'YNX_FRESH_CLIENT_PRIVATE_EVIDENCE':str(Path(tmp).resolve())}
            endpoint=flow.API+'runs/12'
            with self.subTest(fault='annotation'):
                first=NoteFailure('original spawn failure')
                with patch.dict(os.environ,env), patch.object(flow.subprocess,'Popen',side_effect=first), \
                     patch.object(flow,'retain_evidence'):
                    with self.assertRaises(NoteFailure) as raised:
                        flow.fetch_once(endpoint,5)
                self.assertIs(raised.exception,first)
                self.assertEqual(getattr(first,'ynxCleanupNoteStatus',None),'UNKNOWN')

            with self.subTest(fault='format-cleanup'):
                first=OSError('original selector failure')
                child=Mock()
                child.stdout=Mock(); child.stderr=Mock(); child.returncode=None
                child.poll.side_effect=Unprintable('controlled poll failure')
                with patch.dict(os.environ,env), patch.object(flow.subprocess,'Popen',return_value=child), \
                     patch.object(flow.selectors,'DefaultSelector',side_effect=first), \
                     patch.object(flow,'retain_evidence') as retained:
                    with self.assertRaises(OSError) as raised:
                        flow.fetch_once(endpoint,5)
                self.assertIs(raised.exception,first)
                child.kill.assert_called_once_with()
                child.wait.assert_called_once_with(timeout=5)
                child.stdout.close.assert_called_once_with()
                child.stderr.close.assert_called_once_with()
                result=json.loads(retained.call_args.args[4]['result.json'])
                poll_debt=[item for item in result['cleanupDebt'] if item['action']=='poll']
                self.assertEqual(len(poll_debt),1)
                self.assertIn('UNKNOWN',poll_debt[0]['message'])

            with self.subTest(fault='evidence'):
                first=OSError('original spawn failure')
                with patch.dict(os.environ,env), patch.object(flow.subprocess,'Popen',side_effect=first), \
                     patch.object(flow,'retain_evidence',side_effect=OSError('controlled evidence failure')):
                    with self.assertRaises(OSError) as raised:
                        flow.fetch_once(endpoint,5)
                self.assertIs(raised.exception,first)
                notes=getattr(first,'__notes__',[])
                self.assertTrue(any('evidence' in note and 'fail' in note for note in notes))
                self.assertFalse(any('evidence retained at' in note for note in notes))

            with self.subTest(fault='directory-capture'):
                first=OSError('original evidence directory lstat failure')
                real_lstat=Path.lstat
                def lstat_failure(path, *args, **kwargs):
                    if path.name.startswith('github-read-'):
                        raise first
                    return real_lstat(path, *args, **kwargs)
                with patch.dict(os.environ,env), patch.object(Path,'lstat',lstat_failure), \
                     patch.object(flow.subprocess,'Popen') as popen:
                    with self.assertRaises(OSError) as raised:
                        flow.fetch_once(endpoint,5)
                self.assertIs(raised.exception,first)
                popen.assert_not_called()
                self.assertTrue(any('UNKNOWN' in note for note in getattr(first,'__notes__',[])) or
                                getattr(first,'ynxCleanupNoteStatus',None)=='UNKNOWN')

            with self.subTest(fault='token-encoding'):
                first=OSError('original spawn failure')
                token='controlled-token'
                real_fsencode=os.fsencode
                def encode_failure(value):
                    if value == token:
                        raise OSError('controlled token encoding failure')
                    return real_fsencode(value)
                with patch.dict(os.environ,{**env,'GH_TOKEN':token}), \
                     patch.object(flow.subprocess,'Popen',side_effect=first), \
                     patch.object(flow.os,'fsencode',side_effect=encode_failure), \
                     patch.object(flow,'retain_evidence') as retained:
                    with self.assertRaises(OSError) as raised:
                        flow.fetch_once(endpoint,5)
                self.assertIs(raised.exception,first)
                retained.assert_not_called()
                self.assertTrue(any('UNKNOWN' in note for note in getattr(first,'__notes__',[])) or
                                getattr(first,'ynxCleanupNoteStatus',None)=='UNKNOWN')

            with self.subTest(fault='surrogate-token'):
                first=OSError('original spawn failure')
                token=os.fsdecode(b'controlled-\xff-token')
                real_fsencode=os.fsencode
                with patch.dict(os.environ,{**env,'GH_TOKEN':token}), \
                     patch.object(flow.subprocess,'Popen',side_effect=first), \
                     patch.object(flow.os,'fsencode',wraps=real_fsencode) as encoded, \
                     patch.object(flow,'retain_evidence') as retained:
                    with self.assertRaises(OSError) as raised:
                        flow.fetch_once(endpoint,5)
                self.assertIs(raised.exception,first)
                self.assertIn(((token,),{}),encoded.call_args_list)
                retained.assert_called_once()

    def test_bounded_transport_rejects_foreign_empty_and_oversize(self):
        import os, tempfile
        from unittest.mock import patch
        flow = self.flow
        with tempfile.TemporaryDirectory() as root:
            root = str(Path(root).resolve())
            command = Path(root) / 'gh'
            with patch.dict(os.environ, {'PATH': root + os.pathsep + os.environ['PATH'],
                                         'YNX_FRESH_CLIENT_PRIVATE_EVIDENCE': root, 'GH_TOKEN': 'SECRET-TOKEN'}):
                command.write_text('#!/bin/sh\nprintf 12345\n'); command.chmod(0o700)
                self.assertEqual(flow.fetch_once(flow.API+'runs/12', 5), b'12345')
                receipts=list(Path(root).glob('github-read-*/result.json'))
                self.assertEqual(len(receipts),1)
                original=json.loads(receipts[0].read_text())
                self.assertIsNone(original['cause']); self.assertEqual(original['exitCode'],0)
                self.assertEqual((receipts[0].parent/'stdout.bin').read_bytes(),b'12345')
                self.assertEqual(original['files']['stdout'],{'bytes':5,'sha256':flow.core.sha(b'12345'),'redacted':False,'observedBytes':5,'truncated':False})
                command.write_text('#!/bin/sh\nprintf "%s|%s|%s" "$*" "${GH_HOST-unset}" "${GH_DEBUG-unset}"\n')
                with patch.dict(os.environ,{'GH_HOST':'untrusted.example','GH_DEBUG':'api'}):
                    self.assertEqual(flow.fetch_once(flow.API+'runs/12', 200), b'api --hostname github.com --method GET repos/JiahaoAlbus/YNX-Chain/actions/runs/12|unset|unset')
                with self.assertRaises(ValueError): flow.fetch_once(flow.API+'runs/12', 4)
                with self.assertRaises(ValueError): flow.fetch_once(flow.API+'../unsafe', 5)
                command.write_text('#!/bin/sh\nexit 0\n')
                with self.assertRaises(ValueError): flow.fetch_once(flow.API+'runs/12', 5)
                command.write_text('#!/bin/sh\nprintf SECRET-TOKEN >&2\nexit 17\n')
                with self.assertRaises(ValueError) as failed: flow.fetch_once(flow.API+'runs/12', 5)
                self.assertTrue(any('retained at ' in x for x in failed.exception.__notes__))
                evidence = sorted(Path(root).glob('github-read-*/result.json'))
                self.assertTrue(any(json.loads(p.read_text())['exitCode'] == 17 for p in evidence))
                self.assertFalse(any(b'SECRET-TOKEN' in p.read_bytes() for p in Path(root).glob('github-read-*/*.bin')))
                self.assertTrue(any(b'[REDACTED]' in p.read_bytes() for p in Path(root).glob('github-read-*/stderr.bin')))
                command.write_text('#!/bin/sh\nexec /bin/sleep 1\n')
                with self.assertRaises(TimeoutError): flow.fetch_once(flow.API+'runs/12', 5, timeout=0.03)
                evidence = list(Path(root).glob('github-read-*/result.json'))
                self.assertTrue(any(json.loads(p.read_text())['deadlineExceeded'] for p in evidence))
                command.write_text('#!/bin/sh\nprintf bad >&2\nexit 17\n')
                original_selector = flow.selectors.DefaultSelector
                class CloseFailure(original_selector):
                    def close(self):
                        super().close()
                        raise OSError('controlled close failure')
                with patch.object(flow.selectors, 'DefaultSelector', CloseFailure):
                    with self.assertRaises(ValueError): flow.fetch_once(flow.API+'runs/12', 5)
                evidence = list(Path(root).glob('github-read-*/result.json'))
                self.assertTrue(any(any(d['type']=='OSError' and d['action']=='selector-close' for d in json.loads(p.read_text())['cleanupDebt']) for p in evidence))
                command.write_text('#!/bin/sh\nprintf ok\n')
                with patch.object(flow.selectors, 'DefaultSelector', CloseFailure):
                    with self.assertRaises(OSError): flow.fetch_once(flow.API+'runs/12', 5)
                evidence = list(Path(root).glob('github-read-*/result.json'))
                self.assertTrue(any(json.loads(p.read_text())['cause']['type']=='OSError' and any(d['action']=='selector-close' for d in json.loads(p.read_text())['cleanupDebt']) for p in evidence if json.loads(p.read_text())['cause'] is not None))
                command.write_text('#!/bin/sh\nexec /usr/bin/head -c 65536 /dev/zero >&2\n')
                with self.assertRaises(ValueError): flow.fetch_once(flow.API+'runs/12', 5)
                receipts=[json.loads(p.read_text()) for p in Path(root).glob('github-read-*/result.json')]
                self.assertTrue(any(r['files']['stderr']['truncated'] and r['files']['stderr']['bytes']==flow.MAX_STDERR and r['files']['stderr']['observedBytes']>flow.MAX_STDERR for r in receipts))
                command.write_text('#!/bin/sh\nexit 17\n')
                real_popen = flow.subprocess.Popen
                class PollFailure:
                    def __init__(self,*a,**kw): self.child=real_popen(*a,**kw)
                    def __getattr__(self,name): return getattr(self.child,name)
                    def poll(self): raise OSError('controlled poll failure')
                with patch.object(flow.subprocess,'Popen',PollFailure):
                    with self.assertRaises(ValueError): flow.fetch_once(flow.API+'runs/12',5)
                receipts=[json.loads(p.read_text()) for p in Path(root).glob('github-read-*/result.json')]
                self.assertTrue(any(r['cause'] is not None and r['cause']['type']=='ValueError' and any(d['action']=='poll' for d in r['cleanupDebt']) for r in receipts))


if __name__ == "__main__":
    unittest.main()
