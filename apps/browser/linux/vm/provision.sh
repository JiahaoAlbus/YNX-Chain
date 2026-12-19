#!/bin/bash
# Invoked by cloud-init only when preparing a new, offline VM image.
set -Eeuo pipefail
trap 'code=$?; printf "\nYNX-IMAGE-ERROR line=%d status=%d\n" "$LINENO" "$code" >&2; exit "$code"' ERR
export PATH=/usr/sbin:/usr/bin:/sbin:/bin DEBIAN_FRONTEND=noninteractive
printf '\nYNX-IMAGE-CHECK uid=%s host=%s arch=%s virt=%s\n' "$(id -u)" "$(hostname)" "$(dpkg --print-architecture)" "$(systemd-detect-virt --vm)"
test "$(id -u)" = 0
test "$(hostname -s)" = ynx-image
test "$(systemd-detect-virt --vm)" = qemu
test "$(dpkg --print-architecture)" = arm64
test ! -e /etc/ynx-dedicated-guest
grep -q '^VERSION_CODENAME=trixie$' /etc/os-release
test -f /mnt/ynx-seed/IMAGE.sha256
cd /mnt/ynx-seed
(sha256sum --quiet -c IMAGE.sha256)
umask 077
printf '%s\n' ynx-debian13-browser-v1 > /etc/ynx-dedicated-guest
umask 022
root=$(mktemp -d /var/tmp/ynx-image.XXXXXXXX)
chmod 0755 "$root"
echo YNX-PROVISION-START
tar --no-same-owner -xf debian.tar -C "$root"
python3 -I -B debian_snapshot.py --lists "$root/lists" --cache "$root/archives"
mkdir -p "$root"/{lists,archives}/partial
chown _apt:root "$root"/{lists,archives}/partial
chmod 0700 "$root"/{lists,archives}/partial
chmod 0644 "$root/lists/"*InRelease "$root/lists/"*Packages "$root/archives/"*.deb
systemctl mask --now ssh.service ssh.socket tor.service tor@default.service tor@.service
# Resolve from signed, verified Debian packages only. No registry, cloned
# identities, host home directory, mutable developer disk or SSH key involved.
test "$(dpkg-deb -f ./ynx-browser.deb Package)" = ynx-browser-guest
test "$(dpkg-deb -f ./ynx-browser.deb Architecture)" = arm64
# apt --no-download deliberately does not stage a local .deb. Unpack the
# verified application first and let apt configure its offline dependencies.
dpkg --unpack /mnt/ynx-seed/ynx-browser.deb
offline_install() {
  apt-get -o Dir::Etc::sourcelist=/mnt/ynx-seed/debian.sources -o Dir::Etc::sourceparts=- \
  -o Dir::State::lists="$root/lists" -o Dir::Cache::archives="$root/archives" \
  -o Acquire::Languages=none -o APT::Get::List-Cleanup=0 --no-download \
    install -y --no-install-recommends --no-remove "$@"
}
offline_install --fix-broken
offline_install \
  fonts-dejavu-core fonts-liberation adwaita-icon-theme xkb-data dbus-user-session \
  fcitx5 fcitx5-chinese-addons fcitx5-frontend-gtk3
test "$(dpkg-query -W -f='${Status}' ynx-browser-guest)" = 'install ok installed'
dpkg --audit
/bin/sh -ex /usr/lib/ynx-browser/guest/install-console.sh
install -d -m 0755 /etc/ynx-browser
install -m 0644 /dev/null /etc/ynx-browser/host-link-required
systemctl enable ynx-host-link.service
install -m 0755 -d /srv/ynxprofiles /etc/systemd/system/ynx-open@.service.d
install -m 0644 profiles.py /usr/local/lib/ynx-profiles.py
# First boot receives a dedicated, previously formatted, unprivileged data
# disk in place of the read-only build seed. Never format a supplied device.
cat >> /etc/fstab <<'FSTAB'
/dev/disk/by-id/virtio-YNXPROFILES1 /srv/ynxprofiles ext4 nosuid,nodev,noexec,noauto,x-systemd.device-timeout=10s 0 2
FSTAB
cat >/etc/systemd/system/ynx-profiles.service <<'UNIT'
[Unit]
Description=Verify and mount YNX per-mode storage
RequiresMountsFor=/srv/ynxprofiles
After=local-fs.target
[Service]
Type=oneshot
ExecStart=/usr/bin/python3 -I -B /usr/local/lib/ynx-profiles.py
RemainAfterExit=yes
UMask=0077
UNIT
cat >/etc/systemd/system/ynx-open@.service.d/profile.conf <<'UNIT'
[Unit]
Requires=ynx-profiles.service
After=ynx-profiles.service
[Service]
BindPaths=/srv/ynxprofiles/%i:/var/lib/ynx-browser-%i
ReadWritePaths=/var/lib/ynx-browser-%i
UNIT
systemctl daemon-reload
test -e /run/systemd/generator/srv-ynxprofiles.mount
if test -f public-bridges.json; then
    echo '2f7cf039710e96b70ea7d45473b905f9a6ce9a8b65e9f03e2507135ae8c75407  public-bridges.json' | sha256sum -c -
    install -o root -g root -m 0644 public-bridges.json /etc/ynx-browser/tor-bridges.json
fi
echo YNX-APP-INSTALLED
# Fail the image if it accidentally contains an enabled remote login.
for unit in ssh.service ssh.socket tor.service tor@default.service; do
    test "$(systemctl is-enabled "$unit" || :)" = masked
done
if getent passwd builder >/dev/null || test -e /home/builder || test -s /root/.ssh/authorized_keys; then
    echo YNX-UNEXPECTED-BUILD-ACCOUNT
    exit 50
fi
if find /etc/ssh -maxdepth 1 -name 'ssh_host_*_key' -print -quit | grep -q .; then
    echo YNX-UNEXPECTED-SSH-HOSTKEY
    exit 51
fi
# No provisioning content contains credentials. Preserve the guest's network
# renderer configuration, refresh local machine identity on first real boot.
test -s /etc/netplan/50-cloud-init.yaml
# Link identity and DNS must not depend on the MAC used for manufacturing.
grep -q 'enp0s4:' /etc/netplan/50-cloud-init.yaml
: >/etc/cloud/cloud-init.disabled
printf '%s\n' ynx-browser >/etc/hostname
printf '%s\n' '127.0.0.1 localhost' '127.0.1.1 ynx-browser' '::1 localhost ip6-localhost ip6-loopback' > /etc/hosts
if [ -d "$root/archives" ] && [[ "$root" = /var/tmp/ynx-image.???????? ]]; then
    rm -r --one-file-system "$root"
fi
dpkg-query -W tor obfs4proxy libwebkit2gtk-4.1-0 ynx-browser-guest
sha256sum /usr/bin/tor /usr/bin/obfs4proxy /usr/lib/ynx-browser/nym-socks5-client
systemctl stop systemd-random-seed.service
rm -f /var/lib/systemd/random-seed
printf 'uninitialized\n' > /etc/machine-id
if test -e /var/lib/dbus/machine-id && ! test -L /var/lib/dbus/machine-id; then
    rm /var/lib/dbus/machine-id
fi
sync
fstrim / || echo YNX-TRIM-UNAVAILABLE
echo YNX-IMAGE-SEALED
