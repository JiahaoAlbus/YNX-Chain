YNX Linux Gtk3/WebKit2 4.1 UI validation

Product entry (guest controller/search are provided by the Linux launcher):
    from ui.browser import run
    run(route, controller)

Required guest libraries: Python 3, python3-gi, gir1.2-gtk-3.0,
gir1.2-webkit2-4.1 (WebKit >=2.40; Debian13 target).

Offline tests, no GI needed:
    python3 -m unittest discover -s apps/browser/linux/ui/tests -p 'test_*.py' -v
28 tests verify ordinary local storage/restart, original unknown-record preservation,
private record exclusion, route readiness gate, fixed SOCKS/TLS setup through explicit
mocks, controlled download byte publication/cancel/late completion and no overwrite.
These are not GTK, VM, proxy or network-isolation acceptance.

Actual GTK/WebKit component smoke in Debian with Xvfb:
    xvfb-run -a python3 apps/browser/linux/ui/tests/gtk_smoke.py
Uses an isolated temporary XDG_DATA_HOME, real GTK and WebKit, fake controller/search
labelled OFFLINE_FIXTURES and local load_html. No sockets or website request.
Checks three-mode context creation only after readiness, actionable connection controls, WebRTC off, TLS FAIL,
same-context view, local HTML, tab/draft retention, and ready-loss destruction.
It prints a JSON result or fails with an assertion/traceback; an absent result is
not PASS. It does not establish actual backend admission or route isolation.

The host macOS work session cannot execute these GTK bindings. Actual Debian
launch, visible layout, website navigation/history, SOCKS isolation, TLS failure,
related-view popup, native save/cancel and real downloaded bytes remain guest QA.
No test changes trust, signing, Gatekeeper, network namespace or an existing profile.

Interaction completion update:
Ctrl+L/T/W/Q, Ctrl+Shift+T, Ctrl+Tab/Shift+Tab, Alt+Left/Right, Esc and
Ctrl+R are connected through the production key handler. Ctrl+Alt+0/1/2/3
are left to the VM; Chinese/English help is in the Home hint and menu.
Ordinary closed-tab memory is bounded to20. POST/unknown entries reopen only
a static saved address; private windows record no closed-tab stack.
Only a disconnected controller.can_retry() exposes Reconnect; only
controller.is_connecting() exposes Cancel. Merely becoming ready never replays
an interrupted page. A user may explicitly Retry a known GET in the same mode.
Standard disconnect keeps ordinary URLs/tabs/history rather than replacing them.
Downloads publish on real completion only and verify uncompressed file bytes
against WebKit/Content-Length; encoded responses deliberately do not compare
wire length with decoded file bytes. Saved full path/actual bytes are displayed.

Compact browser chrome update (source only; guest visual acceptance pending):
Top custom GTK tab strip shares the real Notebook's selected page and scrolls
only when activation needs reveal; new-tab symbolic button is adjacent.
One toolbar contains symbolic navigation/home/bookmark/download/menu controls,
address/search selection, route controls. Downloads are hidden until requested.
The native Home Entry and Search button call the same real submission action.
New popup/fresh-page navigation shows a native spinner until commit; existing
committed WebView content stays displayed during successor navigation.
Current-page footer is derived from the current Tab and its matched committed
response. Empty/new/popup/background state cannot inherit another page's HTTP200.
The no-op hyperlink-auditing setter was removed. Component close only calls
Gtk.main_quit when Gtk.main_level()>0.
Save chooser defaults to the current user's owned, actually writable ~/Downloads
(created0700). A user-selected different path is retained; existing files are not
overwritten. The GTK smoke checks an explicitly owned temporary Downloads folder.

New-tab and visual regressions
On an isolated Debian guest with GTK 3 and WebKit2GTK 4.1, use a fresh output
directory and a private display. Never run these in a user's desktop session.
YNX_TEMPORARY_DISPLAY=1 xvfb-run -a -s "-screen 0 1320x906x24 -nolisten tcp" dbus-run-session -- /usr/bin/python3 -B ui/tests/gtk_layout.py /tmp/new-layout-output
xvfb-run -a dbus-run-session -- /usr/bin/python3 -B ui/tests/gtk_smoke.py
The first captures the normal controls and real bundled index with a temporary
controller. The second checks window lifecycle and WebKit contexts separately.
The Ubuntu hosted job has no permission for the WebKit sandbox's uid mapping
(run 50561207624). It runs only the unavailable-route controls check and must
never be counted as WebKit, Tor, Nym or installation evidence.
