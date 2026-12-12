# YNX Cloud container operations

## Scope and truth boundary

`infra/docker/ynx-cloudd.Dockerfile` packages the bounded Cloud control plane and the Cloud/Docs static clients. It is a local and CI container-delivery candidate. Its existence does not prove production object-store durability, public deployment, hosted downloads, production signing, or central Wallet registration.

The image runs as numeric user `10001:10001`, keeps the root filesystem read-only in the supplied Compose profile, drops all Linux capabilities, enables `no-new-privileges`, and persists mutable state only in `/var/lib/ynx-cloud`. The production runtime never enables the local development Wallet verifier.

## Build and start

```sh
docker compose -f infra/docker/cloud-compose.yml build
docker compose -f infra/docker/cloud-compose.yml up -d
curl --fail http://127.0.0.1:8092/health/live
```

Public liveness proves only that the process is running. Traffic admission must still use the authenticated readiness endpoint and must fail closed while central Wallet or configured providers are unavailable.

## Protected deployment release

The Linux native image uses the original Cloud, Auth and LINK source composition, Go 1.26.11, and the same checksum-pinned OpenSSL 3.6.4 source as LINK CI. Set `YNX_CLOUD_NATIVE_GO_BASE` and `YNX_CLOUD_NATIVE_RUNTIME_BASE` to the reviewed Linux base image references including their OCI digests. Build it through the existing Dockerfile with the native Compose override:

```sh
docker compose -f infra/docker/cloud-compose.yml -f infra/docker/cloud-native-compose.yml build
```

Set `YNX_CLOUD_NATIVE_SOURCE_DIR` to the verified source directory with its module descriptors and suppliers. Set `YNX_CLOUD_RELEASE_COMMIT` to the Cloud source commit, and mount the existing protected inputs and installed Linux client using `YNX_CLOUD_PROTECTED_DIR` and `YNX_CLOUD_CLIENT_DIR`. Set `YNX_CLOUD_IDE_AUTH_CONFIG`, `YNX_CLOUD_IDE_RUNTIME_CONFIG`, `YNX_CLOUD_IDE_V2_NODE` and `YNX_CLOUD_IDE_V2_BRIDGE` to the corresponding absolute paths. Preserve the paths expected by the original owner, including any paths referenced within the protected configuration.

The native image contains the Cloud binary, OpenSSL libraries and web assets; its Node executable, DATA bridge and SDK are supplied by the separate read-only client mount. An image ID alone does not bind those mounted bytes. The original release record must identify the exact Linux Node executable and client/SDK source manifest alongside the image ID, and the deployed mount must be read back against that record before the protected lifecycle is accepted. The Darwin client candidate is not a Linux runtime.

For the Cloud web file-session consumer, set `YNX_CLOUD_FILE_V2_NODE`, `YNX_CLOUD_FILE_V2_BRIDGE`, `YNX_CLOUD_FILE_V2_AUTHORITY` and `YNX_CLOUD_FILE_V2_ENDPOINT` together to the original installed Node, bridge, Auth origin and registered Cloud API endpoint. The existing server validates the full set at startup. The checked-in SDK binding describes web `files.read` and `files.write`; it does not establish a live issuer or session. Native/CLI sharing management requires its own registered authority and permissions.

The normal Auth and runtime configuration readers require mode `0600` files with one link, under a canonical mode `0700` parent owned by the Cloud process. Both files must have the same owner as the process. For the native container this is UID 10001. The separately reviewed TLS Source and credential files retain the ownership and identity selected by their original suppliers.

Set `YNX_CLOUD_OCI_BINARY`, `YNX_CLOUD_OCI_SOCKET` and `YNX_CLOUD_OCI_STORAGE` to the existing reviewed executor paths in the runtime configuration. The same absolute storage path must be visible to Cloud and the executor so the latter can open the selected artifact. Use the original restricted executor and its existing permissions for UID 10001. A read-only socket mount preserves its filesystem entry but still permits API calls.

The native profile uses the reviewed LINK listener address on the Linux host network. Its entrypoint requires the original Auth Source, V2 deployment authority and V4 receiver before serving. The original mTLS caller should verify readiness through the reviewed listener. On a native systemd host, the supplied `ynx-cloudd.service.d/protected-deployment.conf` selects the same startup mode with the installed native binary and its pinned OpenSSL libraries. With the supplied unit's `ProtectSystem=strict`, use an executor storage directory under `/var/lib/ynx-cloud`. If the original reviewed resource instead specifies an external directory, add only that exact existing directory to the host unit's `ReadWritePaths`.

For a privately delivered release, use the image ID and archive SHA-256 from the reviewed runner evidence to load and verify the image. Keep the native Compose variables above set for configuration interpolation.

```sh
sh apps/cloud/scripts/load-protected-cloud-image.sh "$ARCHIVE_DIR" "$YNX_CLOUD_NATIVE_IMAGE_ID" "$ARCHIVE_SHA256"
docker compose -f infra/docker/cloud-compose.yml -f infra/docker/cloud-native-compose.yml \
  -f infra/docker/cloud-native-loaded-compose.yml up -d --no-build --pull never
```

After startup, compare the running container's `.Image` from `docker inspect` with `YNX_CLOUD_NATIVE_IMAGE_ID` before running the original mTLS acceptance flow.

## Protected archive snapshot

`apps/cloud/scripts/load-protected-cloud-image.sh` takes the reviewed archive directory, image ID and archive SHA-256. It copies the archive to a private staging directory, checks that snapshot and loads the same file. By default the staging directory is inside the archive directory; set `YNX_CLOUD_IMAGE_STAGE_DIR` to another existing absolute directory with enough space for one copy. The snapshot is removed on normal exit and handled termination. This protects against replacement of the original path; the operating account and staging environment must still be trusted.

## Stop and remove

```sh
docker compose -f infra/docker/cloud-compose.yml down
```

Do not add `--volumes` during an ordinary rollback or restart. The named volume contains Cloud metadata and bounded local object bytes. Delete it only after a verified export, backup, retention review, and explicit operator approval.

## Backup and restore

Stop writers before the drill. Use a one-off container against the same named volume to create a recovery bundle in an operator-mounted destination, then restore into a new empty volume or directory. Verify manifest hashes before cutover and retain the previous volume read-only until the rollback window closes.

For a backup whose original state uses a nonstandard filename, the restore command accepts `-restore-state-file <original-filename>` together with `-restore` and `-data`. The filename must be the exact single filename recorded in the backup; the restore verifies its snapshot and refuses an existing destination. Without this option, the selected name is `state.json`. Normal startup defaults to `state.json`; explicitly use `-state-file <original-filename>` with `-data` to start from an existing current-schema nonstandard state. An absent file or older schema is refused instead of initialized or migrated. The same selection applies to `-observe-pending` and `-rollback-state-v1`; it never renames the state or authorizes a cutover. Preserve any pending journal and observe its original operation before deciding on recovery; do not retry it based on a restore alone.

New restores record the selected original filename in the restored directory so participating service startup refuses a different filename. A default restore requires the original `state.json` or its pending journal; select a nonstandard filename explicitly. The record is a local mistake-prevention boundary, not isolation from older writers. Existing restores made before this record may not contain it; check their original filename and pending journal explicitly.

For an unmarked existing directory, startup refuses when another top-level `*.object-commit` name or another state-shaped top-level file is found, regardless of its extension. If the selected snapshot is missing, other unclassified top-level files also prevent initialization. The check only refuses; it does not decide which original is authoritative. This can also reject an old migration backup beside a live state; preserve both and reconcile their provenance. If a candidate cannot be inspected within its bounded limits, startup also refuses. The check cannot prove uniqueness for damaged data without recognizable state fields, hidden external writers or files outside the selected directory. Observe the original pending operation and reconcile its identity before choosing a state; do not infer permission to retry.

For a specific old migration backup, `ynx-cloudd -data <directory> -state-file <original-filename> -inspect-state-backup <backup-filename>` observes both explicitly named files under the participating read-only owner. It reports schema, integrity and byte hashes, and the original journal's snapshot observation. Both names are single filenames in the same directory. The output deliberately says `migrationRelation: NOT_PROVEN` and `replayAuthorized: false`; matching hashes or a `NOT_APPLIED` snapshot do not prove provenance or grant a retry. The command does not clear pending or authorize startup, and cannot fence an old writer. Use `-observe-pending` with the original state name for the original operation's read-only observation.

## CI evidence

The Cloud security workflow builds the exact Dockerfile, cold-starts the container with the same least-privilege controls, checks `/health/live`, verifies the configured numeric user, scans the exact image for Critical and High OS/library vulnerabilities including unfixed findings, and preserves the JSON report even when the scan fails. GitHub Actions run `30279314603` completed successfully for source commit `76f5c92cee7f5105f9e84059d0ae8fed75337e2c`; Trivy 0.70.0 reported zero configured-scope Critical/High findings and uploaded Artifact `8658138768`, whose report SHA-256 is `a4dedb64da62978c03264526d74767b83cdbf835a69a38f2274618864c96a97b`. This evidence is bound to that image, scanner database, time and severity scope. It is not immutable image hosting, continuous monitoring, public deployment, reproducible provenance, production attestation, or signing.
