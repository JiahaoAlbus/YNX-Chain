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
root=/usr/lib/ynx-browser
test -f "$root/MANIFEST.sha256"
(cd "$root" && sha256sum --quiet -c MANIFEST.sha256)
/bin/sh "$root/guest/provision-users.sh"
systemd-tmpfiles --create /usr/lib/tmpfiles.d/ynx-seat.conf
systemd-tmpfiles --create /usr/lib/tmpfiles.d/ynx-tor-public.conf
install -o root -g root -m 0644 "$root/guest/desktop/kiosk.sh" /var/lib/ynx-seat/.bash_profile
install -m 0755 -d /etc/systemd/system/getty@tty1.service.d /etc/ynx-browser
if test -f "$root/tor-https-bridges.json"; then
    dest=/etc/ynx-browser/tor-https-bridges.json
    if test -e /etc/ynx-browser/tor-bridges.json || test -L "$dest"; then
        echo 'Resolve conflicting Tor bridge selection before updating' >&2
        exit 28
    fi
    if test -e "$dest"; then
        cmp "$root/tor-https-bridges.json" "$dest"
    else
        install -o root -g root -m 0644 "$root/tor-https-bridges.json" "$dest"
    fi
fi
install -m 0644 "$root/guest/units/seat-autologin.conf" /etc/systemd/system/getty@tty1.service.d/ynx-seat.conf
systemctl daemon-reload
routes='standard tor nym'
if test -f "$root/experimental-chain"; then
    systemctl enable --now ynx-uplink.socket
    routes="$routes chain"
fi
for route in $routes; do
    systemctl enable --now "ynx-net@$route.socket" "ynx-open@$route.socket"
done
# Only the guest-specific autologin unit is configured. The current display is
# not terminated. On next boot the unprivileged user starts its own compositor.
echo "YNX console configured for next boot."
