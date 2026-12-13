# Original journal schema observation (source utility)

Given an explicitly selected existing local `transaction-intents-v1.json`, run:

```
node apps/wallet-desktop/scripts/inspect-journal-schema.mjs /absolute/path/to/transaction-intents-v1.json
```

This reads only a regular file through one bounded no-follow handle on macOS or Linux and prints its JSON schema number. The tool never creates, changes, deletes, migrates, replaces or opens another profile. A number at or below `maxKnownSchema` is only an observed number: it does not validate the journal, qualify this source or any installed binary, prove the account, supply authority, or permit rollback or retry. A newer number requires a matching reader, not removal or downgrade of any original. Any error requires preserving the original.

The tool does not authenticate the owner, fence renamed or replaced ancestor directories, guarantee a stable path after close, or prove power-loss durability. Windows fails closed until an appropriate same-handle reparse-safe reader is supplied. The operator must establish the original profile and path through the normal protected process; an arbitrary caller-supplied path is not an identity. Never use a stale backup to overwrite the original journal. This source utility is not a packaged or installed release artifact.

Schema 15 is written only when a transfer retains its exact V2 review, public
signing snapshot and policy bytes. Existing schema 1–14 files remain readable.
A V2 preparation with a read-only recovered member stays blocked for new signing
and submission. Keep its exact operation, transport hash and the original actor
profile. A recovered member is not evidence of submission or inclusion.

Do not use a client that only recognizes 14 after the first V2 entry. Roll
forward with the same protected directory and a version that supports at least
15. An older backup cannot replace live operation history or restore eligibility
to sign. Use the original actor to reconcile a missing outcome. A process exit
between signing and durable capture can leave only UNKNOWN.
