# Matching Wallet V4 requests to the issuer's original completion

This code runs on the issuer side. Only the macOS Wallet V4 session uses the new check. The HTTP current and revoke request formats, required proof, nonces and responses have not changed.

The original writer opens its own read-only current reader. It checks the selected actor, registration, both operation records, the consumed challenge, clock, active state and the original session in one SQLite read. It compares each original ID with its operation and audit row. An ID supplied by the client cannot replace the one read by the issuer. The protected route compares this selection before consuming its proof nonce and again before responding or entering revocation. No local observation grants authority.

For a private issuer lookup, prepareIntakeRequestReview takes the verified inbox reader and this release. Its readCurrentDATA entry takes the original owner and its resources, the retained startup reference, an independent selection and the frozen abort context. The selection is exactly applicationReference, reviewReference, packet, requestDigest and sessionBinding. Use the receiving service's own reference and the independent issuer review reference. Never use a first-use reference to synthesize the second. The read-only path obtains completionOperationId directly from the issuer's retained store, performs recover and compares both account keys against the original review. The previous 10428-file gateway is supported for offline inspection only.

## Build and review without credentials

Use the original linked service directory as PREVIOUS. Its release must match the predecessor pins in service-runtime/link/standalone.mjs. INBOX is the frozen reader output assembled by issuer-1219/pack.mjs. The reviewed Node 26.7.0 arm64 executable N must have the two original license files alongside it. WORK is a new private local directory, mode 0700, outside all source inputs. Use canonical absolute paths.

```sh
umask 077
verifyWalletOrigin() {
  env -i HOME=/var/empty PATH=/usr/bin:/bin "$N" --no-addons --no-global-search-paths --disable-sigusr1 "$@"
}
verifyWalletOrigin build.mjs "$PREVIOUS/release" "$WORK/runtime"
verifyWalletOrigin completion.test.mjs "$WORK/runtime/release" "$WORK" after
verifyWalletOrigin original.test.mjs "$INBOX" "$WORK/runtime/release"
verifyWalletOrigin review.mjs "$PREVIOUS" "$WORK/runtime" "$WORK/review"
verifyWalletOrigin archive.mjs "$WORK/runtime" "$WORK/non-admitted.tar.gz"
```

The optional before control uses the parent instead of this release. It must report two missing rejections on that parent. The test databases are unsigned and disposable. They do not authenticate an issuer or customer.

Keep the review directory separate. The two worksheets bind the new graph. The service identity, Root read plan, profile, protected database, installation and applicable management decision still require independent review. Running either worksheet with only INBOX and the new release must refuse authorization after checking the graph. A previous approval is never carried over. The archive contains no ledgers, probe state or decisions.

To check local startup, run this from a private, empty directory after verifying the archive digest independently. It uses loopback and new test state only. The process must keep authorization closed when the real protected selection is absent.

```sh
/usr/bin/tar --no-xattrs -xzf "$ARCHIVE"
env -i HOME=/var/empty PATH=/usr/bin:/bin "$PWD/node" --no-addons --no-global-search-paths --disable-sigusr1 "$PWD/probe.mjs"
```

A completed probe records the expected startup failure and unconfigured routes. It is not an activated issuer. Never copy test state to a deployment. Retain interrupted operations and use their original query paths.
