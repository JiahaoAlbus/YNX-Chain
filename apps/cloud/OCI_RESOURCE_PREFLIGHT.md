# Existing OCI resource check

Build the original `apps/cloud/cmd/ynx-cloud-runtime-check` in the matching Cloud normal module. Run:

```sh
ynx-cloud-runtime-check -binary /absolute/existing/docker \
  -socket /absolute/existing/docker.sock \
  -image sha256:EXACT_ALREADY_PRESENT_IMAGE_ID
```

The command requires an executable CLI path, a real existing Unix socket, a nonempty Linux daemon version/API response, and an exact already-present immutable image ID. It reads only `/version` and `/images/ID/json` through the explicitly selected Unix socket. It does not use a proxy, ambient Docker context, credentials, shell commands or a public listener. Requests are bounded to five seconds and 64 KiB per response, and redirects are rejected.

Exit 0 with `available: true` means only that those resources were observed. `executionAuthorized` and `applicationRunning` remain false. It does not prove Node/timeout inside the image, isolated runtime policy, genuine Source approval, deployment, application logs or finality. The original execution path still inspects and enforces the actual image, container policy, immutable artifact, resource CAS and current authorization before any effect.

Exit 2 returns a concrete unavailable code: invalid config, missing binary/socket, unavailable or invalid Linux server, missing/mismatched image, or cancellation. A CLI that returns exit 0 with empty server fields cannot pass this check: the server is queried directly. No runtime storage, image, container, daemon, VM, network, account or payment is created. The check never pulls an image, installs a daemon, starts or stops a job, or changes host configuration.

The normal file-version CLI remains usable independently of OCI admission. Existing deployment consumers query their exact original request through `lookupOriginal` and `logs`; UNKNOWN is query-only and never resubmitted. Cancelling a client wait does not assert that a remote container stopped. An actual container stop requires the original owner's separate authorized lifecycle and observed result; this preflight grants no such authority.
