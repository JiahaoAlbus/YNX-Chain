#!/bin/sh
set -eu
test "$(id -un)" = ynxdesk
test "$(tty)" = /dev/tty1
test "$(stat -c "%a %U" /run/ynx-seat)" = '700 ynxdesk'
umask 077
export HOME=/var/lib/ynx-seat XDG_RUNTIME_DIR=/run/ynx-seat
export XDG_SESSION_TYPE=wayland XDG_CURRENT_DESKTOP=sway
export LANG=C.UTF-8 WLR_RENDERER=pixman WLR_NO_HARDWARE_CURSORS=1
export LIBGL_ALWAYS_SOFTWARE=1
exec dbus-run-session -- sway --config /usr/lib/ynx-browser/guest/desktop/sway.conf
