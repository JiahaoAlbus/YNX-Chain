# Normal folder navigation and original imports

The standalone CLI adds `folder-original NAME PRIVATE_RECEIPT [PARENT_ID]`,
folder-targeted `upload FILE PRIVATE_RECEIPT [PARENT_ID]` and
`list [PARENT_ID] [CURSOR] [LIMIT]`. They use existing normal CreateObjectOnce
and ListPage routes, current Cloud sessions/scopes and parent ACL. They do not
create a new namespace, Source, account or website. An empty parent is root.
Listing is a bounded live page, not an immutable cross-request snapshot; the
nextCursor must stay with the same folder/view/query. The server rejects a
cursor from another parent/product or incompatible view/query.
An empty page returns `items: []`, including a folder hidden by a trashed
ancestor; clients do not need a separate null case for an empty result.

Folder creation records an original request before sending, fsyncs UNKNOWN
before POST and queries that same request after interruption. Current user,
endpoint, folder name and exact parent stay pinned. Original records now retain
kind and parent even after object deletion. A folder has no file content
version or invented byte binding. File-import receipts likewise bind the
original parent; another parent refuses without rewriting or resubmitting the
old receipt. Entered originals never create a second folder/file.

Keep the `.folder-enter` file alongside the folder receipt. The CLI creates it
exclusively and syncs it before submission. A surviving claim makes the next
invocation query the original request, even when the receipt still says
`PREPARED`. The claim binds the request ID to the pinned folder selection.

The original hierarchy calculation now recognizes an ancestor folder owner's
implicit authority. An authorized editor can create a child while keeping the
child's original actor as owner and storage/quota namespace; ownership is not
transferred to the ancestor. Nearer explicit grants and denies retain their
existing priority. In particular an explicit child deny still blocks the
ancestor owner. Parent references must remain folders of the same product;
new direct/multipart/provider upload preparation rejects a mismatched or
trashed ancestor. Traversal is cycle-bounded.

Normal non-trash listing and public capability resolution now respect the
whole parent chain's trash state, not just the child flag. A descendant's old
anonymous link cannot bypass a trashed ancestor, and new children cannot be
written under that hidden tree. Restoring the ancestor preserves original
children/owners/bytes and the same unrevoked capability; independent explicit
revocation/deny still takes precedence. Private owner/history recovery remains
separate from public sharing. No permanent deletion is introduced.

The new real normal-host/HTTP/disk and independent-CLI journey drops the first
root-folder ACK, cold-opens the same state, creates nested directories, grants
an editor through the existing authenticated normal grant API, imports two
files owned by that editor, pages and downloads as the ancestor owner, applies
an explicit child deny, cold-opens again and verifies original recovery,
parent-bound cursors and rejected parent changes. It also actually trashes and
restores the ancestor, verifies anonymous descendant sharing and child writes
are suspended, and recovers the same unrevoked capability after restore.

Only new `TestP04Folder*` cases run; old ACL/version/OCI groups are reused.
Positive identities are explicitly PUBLIC Wallet admission fixtures. Legacy
malformed parent/product/cycle inputs in rejection tests are not authorization
or real user state. Candidate snapshots with added original-record fields must
stay with the matching binary; no existing user/public snapshot is upgraded.
