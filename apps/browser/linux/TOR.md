# Private Tor backend for Debian 13 arm64

The guest needs Debian's `tor` executable at `/usr/bin/tor` and Python 3 with its standard library. The controller never starts, stops or configures a system Tor unit. It uses a new private directory for each explicit session. It accepts no proxy, destination, user profile or bridge arguments.

Run the foreground controller as a dedicated, non-root user with its own real 0700 directory under `/run`. Use a short ASCII absolute path. The browser's supervisor must start a new process session, capture stdout through a pipe and track this exact process through exit.

```sh
/usr/bin/python3 -I /usr/lib/ynx-browser/tor_session.py --runtime-dir /run/ynx-tor --bootstrap-timeout 240
```

The timeout is in seconds and may range from 1 to 600. The launcher passes fresh defaults and a generated private torrc to Debian Tor. It enables Tor networking only after Unix peer PID and UID, cookie authentication, process PID and controller ownership have been checked. No system proxy, shell, second Tor process or fallback route is used.

## Reconnecting and reopening during a guest boot

The guest broker requests `--reuse-public-directory` on initial connection and explicit reconnect, with a 420-second bootstrap deadline. The standalone command above leaves reuse off. Reuse requires the dedicated service's locked, private 0700 directory under `/run` on a confirmed tmpfs mount. Each candidate must independently pass validation.

The guest's tmpfiles rule and Tor service drop-in permit a separate, locked `/run/ynx-tor-public` for the standalone Tor mode. Its mode 0600 `.ynx-tor-public-v1` can survive closing a window within the same guest boot. The binding covers the boot ID, service identity and root-owned package and configuration metadata. The controller falls back to a service-local seed in `/run/ynx-tor` if the separate directory is unavailable. The service-local seed expires with the broker's systemd `RuntimeDirectory`. The combined mode cannot read the standalone seed. Guest shutdown discards both locations. The first connection after a guest reboot still needs a cold bootstrap.

When the boot binding is available, the service-local fallback uses it too. If the separate directory later becomes available but is empty, an explicit reconnect can revalidate that same bound fallback for the new process. An existing boot seed takes precedence. No unbound or mismatched fallback is promoted, and the separate directory remains empty until the new session earns its own checkpoint.

If the standalone service had to use its local fallback, a clean window close checks once for a newly available, empty same-boot slot. Only after confirming the final local checkpoint can it reselect the same generation of public documents directly from the stopped Tor cache. Both locations must still be dedicated tmpfs directories with the original binding. This uses the remaining cleanup budget and atomic creation only. A busy, occupied or read-only slot is left alone. No service file is promoted and no extra slot is created.

The Linux host launcher requires the guest to stop for a full package upgrade or rollback. The next guest boot starts cold regardless of this window-close optimization. The profiles disk never carries the Tor directory cache.

1. Only an authenticated, healthy controller can checkpoint after a verified `ready` observation. A final refresh during shutdown also requires graceful cancellation, a clean child exit and confirmed plugin cleanup. A later route failure may leave the earlier healthy checkpoint. It cannot publish one from the failing session during cleanup. Unresolved ownership retains the original failure and session for the service owner.
2. From the [Tor directory cache](https://manpages.debian.org/trixie/tor/tor.1.en.html#FILES), take only the current `cached-microdesc-consensus`, signer public certificates from `cached-certs` and microdescriptors in `cached-microdescs` or its `.new` journal whose SHA-256 matches an `m` entry in this consensus. Drop original annotations, duplicates and ordering. Never copy an entire cache, plain router descriptors, unverified consensuses, guards, state, cookies, keys, plugin files or browser data. The consensus can list the public Guard flag of a relay. It carries no user's selected entry guard.
3. Each attempt still gets new data and cache directories. Enforce size, ownership, mode, single-link status, integrity and the consensus's UTC validity window on import. Discard recognized corrupt or stale seeds. Preserve unrecognized objects. Install independent copies. For the new Tor process only, re-create each descriptor's `@last-listed` from the public consensus `valid-after`, so reload can retain it without storing private arrival times.
4. Debian Tor verifies the directory authority signatures and checks descriptor references on every load. The file checksum detects local corruption only. Never skip control authentication, transport selection, circuit establishment, endpoint identity, browser isolation or HTTPS checks. A fresh Tor may fetch missing or newer material. No retry, URL replay or switch to a different route is implicit.

The controller rechecks all four source file generations, including an absent journal, before publishing. A merge between reading the main file and reading `.new` can otherwise leave only part of the public set. For exactly the same consensus the controller keeps the previous selection if the new read omits any previously matched microdescriptor. When the certificates and selected digests also match, it checks the publication and live inputs and skips rewriting the file. A changed consensus is selected independently. A missed live checkpoint uses the existing ten-second local retry cadence while the controller stays healthy. The usual interval after success is five minutes. These intervals never authorize another connection.

If the saved consensus would expire by the next regular checkpoint, a healthy session checks for changed local files at most once every ten seconds. This lets a later same-boot reconnect use a replacement observed before an unexpected link loss. Unchanged files need only metadata checks. The original UTC expiry, boot and configuration binding, and fresh Tor verification still apply.

The [Debian 0.4.9.15 source](https://deb.debian.org/debian/pool/main/t/tor/tor_0.4.9.15.orig.tar.gz) under `src/feature/nodelist` documents the distinction between verified and pending consensuses in `networkstatus.c`, certificate reload in `authcert.c`, and descriptor cleanup and listing dates in `microdesc.c`. Recheck these formats on upgrades. A cache miss is safe.

## Optional administrator selection

The default is Tor with its own guards when both administrator files are absent. Install only one selection in a stopped guest image. Keep the selection, controller and plugin together on upgrades and rollbacks. An older controller cannot recognize the HTTPS selection. The current controller rejects simultaneous selections, unsafe permissions, unexpected content and changes during the read. It only reads the selection at startup. It never edits the file, imports a browser profile, requests bridges from a service or switches routes on failure.

| Selection in /etc/ynx-browser | Owner and mode | Method |
| --- | --- | --- |
| tor-bridges.json | root:root 0644 or 0444 | Public obfs4 |
| tor-bridges.json | root:ynx-net-tor 0640 or 0440 | Private obfs4 |
| tor-https-bridges.json | root:root 0644 or 0444 | Public meek_lite over HTTPS |
| tor-https-bridges.json | root:ynx-net-tor 0640 or 0440 | Private WebTunnel over HTTPS |

### obfs4

Use the signed Debian 13 `main` package [obfs4proxy for arm64](https://packages.debian.org/trixie/arm64/obfs4proxy/download). The reviewed package version is `0.0.14-2+b5`, archive SHA-256 `65d37ce72d2c73a193caf57d1276bdbb632231c6a68a2093d151da3646b83f1a`. Verify the installed package against the guest's signed Debian index. The [Debian file list](https://packages.debian.org/trixie/arm64/obfs4proxy/filelist) includes `/usr/bin/obfs4proxy` and `/usr/share/doc/obfs4proxy/copyright`. Preserve the [package notices](https://metadata.ftp-master.debian.org/changelogs/main/o/obfs4proxy/obfs4proxy_0.0.14-2_copyright), including BSD-2-Clause, BSD-3-Clause and Debian packaging terms.

The configuration must be a single regular root-owned file with one link. Both parent directories must be root-owned and unwritable by group and others. Symlinks and files larger than 65,536 bytes are rejected. Two input forms are supported.

- **Public** — `root:root` with mode `0644` or `0444`. Use the byte-exact reviewed Tor Expert Bundle 16.0 `pt_config.json` (also named `public-bridges.json` in the existing supply). Its SHA-256 is `2f7cf039710e96b70ea7d45473b905f9a6ce9a8b65e9f03e2507135ae8c75407`. Only `bridges.obfs4` is read. Commands, binaries and recommendations in the metadata have no effect. A new publisher version needs a new review.
- **Private** — `root:ynx-net-tor` with mode `0640` or `0440`. The group must be the controller's effective group. An authorized administrator supplies exactly the JSON keys `schema` (value `ynx-private-tor-bridges-v1`) and `obfs4` (an array of 1 to 32 bridge lines). Each line follows the [Tor bridge format](https://support.torproject.org/little-t-tor/circumvention/using-bridges/) with optional `Bridge`, `obfs4`, a public numeric address and port, a 40-hex fingerprint, `cert` and `iat-mode`. Use brackets for IPv6. Only printable ASCII up to 4096 bytes per line is accepted. Keep all private lines out of source control, logs and command arguments.

### HTTPS transports

Install the separately reviewed Debian arm64 QA executable as `/usr/lib/ynx-browser/lyrebird` with root:root ownership and mode 0755. The controller checks the real directory chain, ownership and SHA-256 `7c6025f929cb747f73e561df20565b4699ac437ff5e7af0818836df3ae725936` before launching Tor. This executable is a local, static Go 1.26.10 build from [upstream commit 362a60bb4e3f](https://gitlab.torproject.org/tpo/anti-censorship/pluggable-transports/lyrebird/-/tree/362a60bb4e3fa434130ef81a9990d83d6d8eaea5), identified as `0.9.0-ynx-362a60bb4e3f`. No Tor Project release signature is claimed for this build. A different executable, including a future [official Linux ARM64 Expert Bundle](https://www.torproject.org/download/tor/), requires its own verification and pin review. Keep the corresponding sources, exact build instructions, dependency notices, BSD terms and GPLv3 text with the QA binary. The meek transport contains GPL-3.0-or-later source.

Both HTTPS methods require Debian's ca-certificates bundle. Upstream meek_lite includes an Android compatibility root. The controller requires the identical ISRG Root X1 to be trusted already in Debian's bundle. It never installs a certificate or relaxes verification.

- **Public HTTPS** uses the identical reviewed Expert Bundle 16.0 file and SHA-256 above, at the HTTPS selection path only. It selects only the single original `bridges.meek` entry. Its HTTPS URL, front and TLS profile stay unchanged. The controller ignores executable and recommendation fields, all other transports and the Snowflake configuration. It never selects STUN or WebRTC. Public metadata does not establish current reachability.
- **Private HTTPS** requires an operator-authorized WebTunnel endpoint. The reviewed public metadata contains no WebTunnel entry. Supply only the JSON keys `schema` with value `ynx-private-tor-webtunnel-v1` and `webtunnel` with an array of 1 to 32 authorized lines. The accepted subset is an optional `Bridge`, then `webtunnel`, a numeric placeholder address and port, a 40-hex fingerprint, a `url=https://<DNS-name>[:port]/<path>` field and optionally `ver=x.y.z` or `version=x.y.z`. Each path segment must use unescaped ASCII letters, digits, dot, underscore, tilde or hyphen. The client uses the URL's host for TLS and HTTP. No credentials, query, fragment, alternate dial address, certificate override, SNI override or extra argument is accepted. Keep these lines out of source control, logs and arguments.

In standalone Tor mode only the dedicated Tor backend may resolve a selected entry's transport hostname and reach its TLS endpoint. In the optional chain mode below this connection must instead use Nym's remote domain request. Browser destination names must still travel through SOCKS. Keep the browser's DNS and direct egress isolation intact. An upstream Lyrebird executable includes other methods, but only the method explicitly requested by Tor is selected here. No plugin command or transport data is accepted from the browser.

### Activation

The authenticated Unix control connection sends the entire selection and enables networking in one [atomic SETCONF](https://spec.torproject.org/control-spec/commands.html#setconf). No bridge line is written to the generated torrc, process arguments or JSON status stream. Tor manages the fixed plugin itself under the [Debian Tor client configuration](https://manpages.debian.org/trixie/tor/tor.1.en.html). Invalid input, missing plugin or rejected settings stop the attempt. The controller never retries without the selected bridges. The startup deadline and cancellation contract apply equally to each method. No second launch command is required.

## Optional Tor entry over Nym

This controller adapter defaults off. Keep the combined window unavailable until the broker, service isolation and live guest checks below are in place. The design uses the independent Linux Nym SOCKS5 client and a [network requester](https://nym.com/blog/tech-deepdive-network-requesters). There is no dependency on NymVPN. The existing standalone Tor, Nym and Standard windows remain separate.

- The trusted chain broker launches the existing controller with `--via-nym --runtime-dir /run/ynx-chain`, an explicit bootstrap timeout and a new process session. The flag and that exact runtime must appear together. The optional public seed stays inside that service's own runtime. The controller does not create services, grant access, publish a browser relay or start a second Nym client.
- Use a dedicated static `ynx-net-chain` user and group, a private 0700 tmpfs runtime, no capabilities, `NoNewPrivileges=yes`, `PrivateNetwork=yes` with only loopback and OS-level denial of external IP access. Deny namespace changes, host resolver and system bus sockets, writable system paths and access to other profiles. The broker must supply only the necessary controlled gateway and browser descriptors. No broad network socket, local DNS service or external namespace descriptor may be inherited by Tor or a plugin.
- Only the pinned public HTTPS configuration is eligible. Have the broker call `chain_target()` to get the exact front as an ASCII hostname and port 443. Permit only unauthenticated SOCKS5 CONNECT with the exact domain bytes and that port. Reject IP addresses, alternate hosts, extra suffixes, local name resolution, UDP and BIND. Do not log the target or the request. Lyrebird uses the original URL hostname only inside the TLS request. Keep TLS verification and the existing CA checks active.
- Before starting Tor the same Python parent must hold the only listening socket in this namespace, TCP 127.0.0.1:19052. This upstream must be attached only to the authenticated, dedicated Nym service generation, with the approved Linux binary and lease. The broker must verify that attachment and revoke all traffic immediately on replacement, heartbeat loss or failed isolation. A SOCKS success reply can precede remote connectivity. Never authorize browsing from that reply.
- Tor starts with `DisableNetwork 1` and `Socks5Proxy 127.0.0.1:19052`. [Managed transports](https://spec.torproject.org/pt-spec/ipc.html) must accept the upstream proxy. Debian Tor requires the proxy acknowledgment before registering the transport. After control authentication the controller checks `Socks5Proxy`, `UseBridges` and `DisableNetwork` before enabling the one reviewed meek_lite profile, again after that atomic change and before each status observation. Only a completed circuit with the expected listeners can report ready. No alternate entry, transport or network is attempted after a failure.
- Every chain session message carries `viaNym=true`. Require this in addition to the normal PID and lease checks. Parent ownership, the fixed listener inode, namespace endpoints and the managed transport's listener are checked again while running. Controller polling supplements OS enforcement. It cannot independently prove the parent forwards to the correct remote service.

Failures `chain_runtime`, `chain_account` and `chain_isolation` require the service owner to inspect isolation. `chain_upstream` or `chain_transport` means the dedicated listener could not be confirmed. `chain_bridge_required` or `chain_config` means the approved public route was missing or Tor did not confirm its required configuration. Stop and close the combined window's relay. A new connection requires explicit user action and fresh approvals for the transport lease. Never replay a prior request.

## Lease

One JSON object per line includes `state`, `progress` and `pid`. The PID is the Tor child PID, or null before launch. State transitions are as follows.

- `starting` and `bootstrapping` grant no browser access, even at 100 percent. Their `phase` is one of `initializing`, `bridge`, `relay`, `handshake`, `directory`, `consensus`, `certificates`, `descriptors` or `circuit`. [Tor bootstrap tags](https://spec.torproject.org/control-spec/implementation-notes.html) map to these fixed values. Unknown tags use `initializing`. Progress 50 with `loading_descriptors` indicates descriptor loading. Raw warnings, addresses, tags and descriptions never enter this stream.
- With the option enabled, `starting.directorySeeded` is a boolean indicating whether public files were installed for this attempt. Tor still has to verify and use them. Readiness and heartbeat messages remain unchanged.
- `ready` is emitted once. It requires the exact listener, a complete bootstrap and an established circuit. Its other fields are `host="127.0.0.1"`, `port=19051`, `remoteDNS=true`, `onion=true`. These describe a SOCKS5 hostname route and its policy. They cannot attest to a particular site's availability, browser DNS behavior or leak safety.
- `heartbeat` follows `ready` about every two seconds, including while the broker checks HTTPS. Each pulse carries `state`, the same `pid` and `progress=100`, with the extra `viaNym=true` marker only for chain sessions. It requires a fresh successful control query, an unchanged listener and a live circuit. Missed intervals are never replayed. The broker must revoke the relay on an invalid pulse or eight seconds without renewal.
- `blocked`, malformed output, EOF, owner loss or controller exit immediately invalidate the lease. The owner must then close its relay and every stream, including downloads. A reason code identifies the first detected failure. `cleanup_unconfirmed` requires owner review of that exact process and session before another attempt.
- On cancellation first close the relay, then send SIGTERM or SIGINT to the controller, including during bootstrap. Successful cleanup emits `stopped` and exits 0. Failure exits 1, unconfirmed cleanup exits 2. Allow nine seconds for a pending control request and cleanup. In bridge mode this dedicated controller also [adopts](https://man7.org/linux/man-pages/man2/pr_set_child_subreaper.2const.html) and waits for any orphaned plugin before removing the new session directory.

The monitor checks the control connection and process ID against the reported SOCKS listener and the kernel's listening UID and socket inode. It polls every 0.5 seconds with a two-second control deadline during browsing. Before admission, a standalone client with a verified listener can spend up to eight seconds reading one reply during bridge setup, handshake, directory acquisition or verification. Waits recheck cancellation, owner, process and listener. A delayed completion requires a second, fresh poll under the normal two-second limit. The overall bootstrap cutoff still applies. No traffic is admitted during that wait. The combined route retains its own stricter checks. The controller keeps Tor's anti-debugging policy and never reattaches a lost authenticated connection.

If Tor and the kernel both report no listener before the first circuit, the controller can keep waiting for the first bind. For standalone Tor, the socket can appear between GETINFO and the kernel read after several starting observations. One status reread is allowed on that same control connection under the original deadline, only if all observations so far reported the exact initial state. A changed or lost listener, or an established circuit with no listener, stops the attempt.

[Tor bootstrap problem reports](https://spec.torproject.org/control-spec/replies.html) can repeat a progress value and tag. A warning or error cannot grant or renew the route. Before admission the controller waits for a fresh normal completion within the same attempt. After admission a problem report revokes the route.

## Recovery

After confirmed cleanup, an explicit reconnect starts a fresh controller and reads the selection again. Never replay a previous request automatically.

| Failure | Next action |
| --- | --- |
| `bridge_config`, `bridge_input`, `bridge_owner`, `bridge_public_digest`, `bridge_rejected` | Have the administrator check the selected file, origin and permissions. |
| `bridge_selection_conflict` | Resolve the two administrator selections before a fresh activation. |
| `bridge_plugin_missing`, `bridge_plugin`, `bridge_plugin_digest`, `bridge_supervision` | Check the reviewed executable, its digest, ownership and Linux child supervision support. |
| `bridge_tls_trust` | Verify the guest's normal CA package and trust policy. Stop this method if its required trust is absent. |
| `control_startup_timeout` | Check local startup. This includes time spent checking the transport and public directory before the Tor process exists. |
| `bootstrap_timeout`, `bridge_bootstrap_timeout` | Check connectivity and the selected entry before requesting a new session. A timeout alone does not identify its cause. |
| `listener_conflict`, `listener_changed`, `control_closed`, `circuit_lost` | Revoke access. Never attach to an existing port or process. Start a fresh session only after the old one is confirmed stopped. |
| `cleanup_unconfirmed` | Preserve the session and let the service owner resolve process ownership before any retry. |

## Browser boundary

The guest supervisor owns the network namespace and firewall. Keep the Standard browser separate. Only the isolated browser's 127.0.0.1:19050 relay may reach this dedicated 127.0.0.1:19051 endpoint. Enforce this continuously at the OS boundary, including during teardown and port reuse. A polling monitor alone cannot enforce it. Keep the relay closed until the matching live lease. Forward SOCKS5 requests with the original DNS name (including v3 onion hostnames). Deny direct IPv4, IPv6, UDP, DNS and fallback paths even while bootstrapping. Do not share browser storage, history or service workers with Standard.

## Validation scope

`python3 -I -B tests/test_tor_route_recovery.py -v` checks the chain adapter offline. Before enabling a combined window in the guest, verify the Nym generation and the broker's destination gate, Tor and the single managed plugin, new circuit and independent HTTPS checks. Demonstrate that remote hostname requests reach the intended service and that Tor and all plugin processes cannot reach external IPv4, IPv6 or DNS directly. Verify controlled interruption of each component revokes all streams and that a fresh connection never replays a request. Record only aggregate outcomes and fixed failure codes.

For guest verification, compare an initial cold connection, an explicit reconnect in the same window, reopening Tor during the same guest boot and restarting the guest. Confirm a new child, fresh control checks, a fresh circuit and separate HTTPS and onion checks each time. Record the observed `directorySeeded` boolean and elapsed time by phase. Expect false after restarting the guest. A true value during the same boot requires a valid selected seed and does not guarantee a faster connection. Verify early cancellation and interrupted bootstrap keep the relay shut. A stage can be skipped when the new Tor has enough valid material.

`python3 -I -B tests/test_tor_session.py -v` checks configuration, local permissions, bridge selection, control protocol, launch arguments, heartbeats, cancellation and recovery offline. It does not start Tor or open network sockets. Debian package configuration acceptance, actual process attribution, live bootstrap, HTTPS, onion, cancellation, restart, namespace enforcement and browser leak checks require the intended guest with authorized network access.
