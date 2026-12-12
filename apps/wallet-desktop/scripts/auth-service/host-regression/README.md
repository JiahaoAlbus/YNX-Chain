# Offline service host regression

Run on the same private macOS build machine as the private-host
preparation, with Node 26.7.0 and OpenSSL 3.6.4.

    node --no-addons run.mjs "$PREPARED_HOST" "$NEW_DIRECTORY"

PREPARED_HOST is the output of private-host/prepare.mjs. NEW_DIRECTORY
must be fresh and its immediate parent must be private, canonical and
owned by the current user. Keep both the existing host and the first
failure logs intact. The script copies only the pinned SDK into a test
directory. It applies service-tests.patch to the copy, checks the
resulting inventory before running tests, and rechecks both directories
afterwards. The five selected suites must run all 88 cases. The local
outputs are tests.tap, stderr.log and RUN.json.

The original five suites had 71 VM assembly failures. Current compact
imports, the shared fixed loader and its re-export, and asynchronous
Pair v4 startup now use the corresponding source from the same SDK.
The Pair v4 lifecycle runs with its original disabled selection. The
publisher binds to a Host in the same VM. Existing PUBLIC tests use
test doubles for isolated path, journal and business effects. Response
assertions wait for the actual finish event. The unavailable real
preload gate is checked separately before any Native method.

After assembly, two old expectations contradicted the current contracts.

* An IDE child reporting failed join and failed close still retains the
  parent joint, local Source and administration. The test checks the
  original commit and unresolved status, preserves the first falsy cause
  and verifies that a repeated close never retries the child.
* A failed v2 observer acquisition retires the runtime. Private startup
  then fails and the daemon reports unsuccessful startup even if all
  independent cleanup completes. The test checks the two distinct event
  codes, exit status 1 and absence of cleanup or terminal debt.

The production SDK is unchanged. This test-only copy is ineligible for
commissioning. These tests cannot verify a real installation, enrollment,
Native method, deployed service, signature or payment.
