#!/bin/sh
# Applies only to a fresh, dedicated YNX VM. Never repurpose a workstation.
set -eu
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
test "$(id -u)" -eq 0
test "$(dpkg --print-architecture)" = arm64
test "$(systemd-detect-virt --vm)" = qemu
test "$(stat -c '%u:%g:%a' /etc/ynx-dedicated-guest)" = 0:0:600
test "$(cat /etc/ynx-dedicated-guest)" = "ynx-debian13-browser-v1"
grep -q '^VERSION_CODENAME=trixie$' /etc/os-release
for name in ynx-standard ynx-tor ynx-nym ynx-net-standard ynx-net-tor ynx-net-nym ynxdesk; do
    if getent passwd "$name" >/dev/null && [ ! -f /var/lib/ynx-console-defined ]; then
        echo "Unmanaged account already present" >&2
        exit 26
    fi
done
if ! getent group ynxsessions >/dev/null; then groupadd --system ynxsessions; fi
if ! getent passwd ynxdesk >/dev/null; then
    useradd --system --home-dir /var/lib/ynx-seat --no-create-home -g ynxsessions --shell /bin/bash ynxdesk
fi
test "$(id -gn ynxdesk)" = ynxsessions
for route in standard tor nym; do
    if ! getent passwd ynx-"$route" >/dev/null; then
        useradd --system --user-group --groups ynxsessions --no-create-home --home-dir /var/lib/ynx-browser-"$route" --shell /usr/sbin/nologin ynx-"$route"
    fi
    if ! getent passwd ynx-net-"$route" >/dev/null; then
        useradd --system --user-group --no-create-home --home-dir /run/ynx-"$route" --shell /usr/sbin/nologin ynx-net-"$route"
    fi
    test "$(id -gn ynx-"$route")" = "ynx-$route"
    test "$(id -gn ynx-net-"$route")" = "ynx-net-$route"
    test "$(id -u ynx-net-"$route")" != 0
    test "$(id -u ynx-"$route")" != 0
done
install -m 0600 /dev/null /var/lib/ynx-console-defined
