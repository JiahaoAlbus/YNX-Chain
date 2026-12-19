# Dedicated Android phone account observer

This is local tooling. Never include a service key or this directory in an app.
The phone's deviceLab variant is separate from custodyLab (emulator), from
release, and from both the identity service and the transaction signer.

1. Use only a trusted, isolated Wi-Fi network. Select its local IPv4 interface,
   a fresh path in an owner-only directory, and the verified lab gateway's
   public configuration with its independent SHA-256. No real accounts. Run
   with a nonprivileged owner using the reviewed Node runtime and OpenSSL.
2. From apps/wallet, generate a temporary HTTPS identity for this host. The
   receipt digest is a separate input to subsequent checks. Keep the original
   directory private. Reuse the existing material for its lifetime.

       umask 077
       node --no-addons scripts/phone-ledger-host-1219/prepare.mjs "$CONFIG" "$CONFIG_SHA256" "$INTERFACE" "$NEW"
       node --no-addons --test scripts/phone-ledger-host-1219/host.test.mjs

3. Build deviceLab with the same public ledger bytes and certificate pins.
   Use the input order and checks in ../direct-device-1219. Keep the key
   exclusively on the host. If the IP or certificate changes rebuild and
   recheck the package. Never override TLS verification or install a CA.
4. With the **existing local** four-validator test gateway running, exercise
   the same Android parser on public test addresses without opening Wi-Fi.

       node --no-addons --import tsx scripts/phone-ledger-host-1219/loopback.mts "$NEW" "$RECEIPT_SHA256" "$TEST_A" "$TEST_B"

5. After the tester has explicitly verified the device, app, network and
   current private Wi-Fi address on the phone, restrict the listener to the
   approved phone IP. Only then run in a foreground terminal.

       node --no-addons scripts/phone-ledger-host-1219/host.mjs "$NEW" "$RECEIPT_SHA256" "$PHONE_IPV4"

   Check READY, open the installed app and request one observation. Verify
   that the actual account shown is the intended test account. Enter stop or
   close standard input when done. The listener also shuts down on link
   change, at expiry, after at most 15 minutes, or on exceeding 80 connections.
   Confirm CLOSED. Never forward the port or use ADB tunnels, a VPN, a public
   network, or the phone IP as a device authentication credential.

The service accepts only the exact bounded HTTP/1.0 observation for the
reviewed chain, uses one fixed loopback upstream, and returns a length-bounded
JSON body with no-store. The client checks all three chain digests and the
account again. Each read has its own deadline. A disconnect is a failed read,
never a zero balance. IP filtering limits exposure but does not establish a
device identity. No login, key enrollment, transaction, permission or approval
is derived from this transport.
