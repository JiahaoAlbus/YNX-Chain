"""Display and focus switcher. Window activation accepts mode names only."""
import json
import os
from pathlib import Path
import socket
import stat
import struct
import subprocess
import sys
import time

SEAT = Path("/run/ynx-seat")
FOCUS = SEAT / "focus.sock"
MODES = {"standard": ("Standard", 1), "tor": ("Tor", 2), "nym": ("Nym", 3)}
if Path("/usr/lib/ynx-browser/experimental-chain").is_file():
    MODES["chain"] = ("Nym＋Tor · 实验", 5)


def focus(mode):
    if mode not in MODES:
        return
    subprocess.run(["/usr/bin/swaymsg", "-q", "workspace", "number", str(MODES[mode][1])],
                   timeout=2, check=False)


def open_window(mode):
    if mode not in MODES:
        raise ValueError("unsupported mode")
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as channel:
        channel.settimeout(0.75)
        channel.connect("/run/ynx-open-" + mode + ".sock")


def display():
    sock = SEAT / os.environ["WAYLAND_DISPLAY"]
    item = sock.lstat()
    if sock.parent != SEAT or item.st_uid != os.getuid() or not stat.S_ISSOCK(item.st_mode):
        raise RuntimeError("unexpected compositor")
    sock.chmod(0o660)
    for name in (SEAT / "display", FOCUS):
        try:
            st = name.lstat()
        except FileNotFoundError:
            continue
        if st.st_uid != os.getuid() or not stat.S_ISSOCK(st.st_mode):
            raise RuntimeError("unexpected seat path")
        name.unlink()
    os.link(sock, SEAT / "display", follow_symlinks=False)
    notifier = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)
    notifier.setblocking(False)
    notifier.bind(str(FOCUS))
    FOCUS.chmod(0o660)
    return notifier



# Only ynxdesk can reach its compositor IPC socket. Browser namespaces receive
# the existing display/focus sockets, never this socket or a new permission.
IPC_LIMIT = 1 << 20
IPC_HEADER = struct.Struct("=6sII")


def layout(tree, own_pid):
    """Retain IDs/occupancy only, never window titles or browser content."""
    focused, selectors, occupied = [], [], {}
    count = 0

    def walk(node, workspace=None, depth=0, internal=False):
        nonlocal count
        count += 1
        if not isinstance(node, dict) or count > 512 or depth > 16:
            raise ValueError("invalid compositor tree")
        identity = node.get("id")
        if type(identity) is not int or identity <= 0:
            raise ValueError("invalid compositor node")
        children, floating = node.get("nodes", []), node.get("floating_nodes", [])
        if not isinstance(children, list) or not isinstance(floating, list):
            raise ValueError("invalid compositor children")
        children = children + floating
        internal = internal or node.get("type") == "output" and node.get("name") == "__i3"
        if internal:
            # Sway's internal output contains __i3_scratch with no num. It
            # is not a displayed workspace; hidden views cannot establish
            # visible occupancy, selector identity or current focus.
            if node.get("focused") is True:
                raise ValueError("unexpected internal focus")
            for child in children:
                walk(child, None, depth + 1, internal=True)
            return
        if node.get("type") == "workspace":
            number = node.get("num")
            if type(number) is not int:
                raise ValueError("invalid workspace")
            workspace = (identity, number)
            occupied[identity] = set()
        if node.get("focused") is True and workspace is not None:
            app = node.get("app_id")
            focused.append((identity, workspace, app if app in {"ynx-" + mode for mode in MODES} else None))
        if node.get("app_id") == "ynx-seat" and node.get("pid") == own_pid:
            selectors.append((identity, workspace))
        if node.get("type") in ("con", "floating_con") and not children and workspace is not None:
            occupied[workspace[0]].add(identity)
        for child in children:
            walk(child, workspace, depth + 1)

    walk(tree)
    if len(focused) != 1 or len(selectors) != 1 or selectors[0][1] is None:
        raise ValueError("ambiguous compositor focus")
    identity, workspace, app = focused[0]
    return {"focused": identity, "focus_app": app, "workspace": workspace, "occupied": occupied,
            "selector": selectors[0]}


class ReturnToSelector:
    def __init__(self, query, command, own_pid):
        self.query, self.command, self.pid = query, command, own_pid
        self.routes = {"ynx-" + mode: number for mode, (_, number) in MODES.items()}
        self.last_focus = None
        self.last_workspace = None

    def seed(self, tree):
        # Covers an already-open browser when the selector starts. Before its
        # own window maps, a missing/ambiguous snapshot simply leaves focus
        # unknown; subsequent compositor focus events remain authoritative.
        try:
            current = layout(tree, self.pid)
            app = current["focus_app"]
            if app in self.routes and current["workspace"][1] == self.routes[app]:
                self.last_focus = current["focused"]
                self.last_workspace = self.routes[app]
        except (ValueError, TypeError, KeyError):
            return

    def event(self, kind, event):
        if not isinstance(event, dict):
            return
        change = event.get("change")
        if kind == 0 and change == "focus":
            current = event.get("current") or {}
            if not isinstance(current, dict):
                self.last_focus = None
                return
            if current.get("num") != self.last_workspace:
                self.last_focus = None
            return
        if kind != 3:
            return
        container = event.get("container") or {}
        if not isinstance(container, dict):
            return
        identity, app = container.get("id"), container.get("app_id")
        if type(identity) is not int or identity <= 0:
            return
        if change == "focus":
            self.last_focus = identity if app in self.routes else None
            self.last_workspace = self.routes.get(app)
            return
        if change != "close" or app not in self.routes or identity != self.last_focus:
            return
        self.last_focus = None  # One close event cannot schedule a later focus steal.
        try:
            current = layout(self.query(), self.pid)
            workspace = current["workspace"]
            if (workspace[1] != self.routes[app] or current["selector"][1][1] != 4
                    or current["occupied"].get(workspace[0], set()) - {identity}):
                return
            # Sway evaluates this criterion when executing, not at query time.
            # If another view gained focus in between, its app_id differs from
            # our selector, so no target matches. Do not replace with an
            # unconditional workspace/focus command or use con_id criteria.
            self.command('[pid=' + str(self.pid) + ' app_id="__focused__"] focus')
        except (OSError, ValueError, TypeError, KeyError):
            return  # Unknown state leaves manual Ctrl+Alt+0 available.


class SelectorEvents:
    def __init__(self, loop):
        self.loop, self.source, self.channel = loop, None, None
        self.buffer = bytearray()
        self.path = Path(os.environ.get("SWAYSOCK", ""))
        directory, endpoint = SEAT.lstat(), self.path.lstat()
        if (not self.path.is_absolute() or self.path.parent != SEAT
                or not stat.S_ISDIR(directory.st_mode) or directory.st_uid != os.getuid()
                or stat.S_IMODE(directory.st_mode) != 0o700
                or not stat.S_ISSOCK(endpoint.st_mode) or endpoint.st_uid != os.getuid()):
            raise ValueError("unexpected compositor endpoint")
        version = self.request(7)
        if (not isinstance(version, dict) or type(version.get("major")) is not int or type(version.get("minor")) is not int
                or type(version.get("patch")) is not int
                or (version["major"], version["minor"], version.get("patch")) not in
                ((1, 10, 1), (1, 11, 0))):
            raise ValueError("unreviewed compositor criteria")
        try:
            self.channel = self.connect()
            self.channel.sendall(self.packet(2, b'["window","workspace","shutdown"]'))
            reply = self.reply(self.channel, 2)
            if not isinstance(reply, dict) or reply.get("success") is not True:
                raise ValueError("compositor subscription refused")
            self.channel.setblocking(False)
            self.handler = ReturnToSelector(lambda: self.request(4), self.command, os.getpid())
            self.handler.seed(self.request(4))
            self.source = loop.io_add_watch(self.channel.fileno(), loop.PRIORITY_DEFAULT,
                loop.IO_IN | loop.IO_HUP | loop.IO_ERR | loop.IO_NVAL, self.drain)
        except Exception:
            self.close()
            raise

    @staticmethod
    def packet(kind, payload=b""):
        return IPC_HEADER.pack(b"i3-ipc", len(payload), kind) + payload

    def connect(self):
        channel = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        try:
            channel.settimeout(.5)
            channel.connect(str(self.path))
            option = getattr(socket, "SO_PEERCRED", None)
            if option is None:
                raise ValueError("compositor peer credentials unavailable")
            credentials = channel.getsockopt(socket.SOL_SOCKET, option, 12)
            if struct.unpack("3i", credentials)[1] != os.getuid():
                raise ValueError("unexpected compositor peer")
            return channel
        except Exception:
            channel.close()
            raise

    @staticmethod
    def reply(channel, expected):
        deadline = time.monotonic() + .5
        def read(size):
            data = bytearray()
            while len(data) < size:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError("compositor response timed out")
                channel.settimeout(remaining)
                chunk = channel.recv(size - len(data))
                if not chunk:
                    raise ValueError("compositor closed")
                data.extend(chunk)
            return data
        magic, size, kind = IPC_HEADER.unpack(read(IPC_HEADER.size))
        if magic != b"i3-ipc" or size > IPC_LIMIT or kind != expected:
            raise ValueError("invalid compositor message")
        return json.loads(read(size))

    def request(self, kind, payload=b""):
        with self.connect() as channel:
            channel.sendall(self.packet(kind, payload))
            return self.reply(channel, kind)

    def command(self, value):
        results = self.request(0, value.encode("ascii"))
        if not isinstance(results, list) or not all(isinstance(item, dict) and item.get("success") is True for item in results):
            raise ValueError("compositor command refused")

    def fit_console(self):
        """Replace a small firmware scanout once, inside the dedicated VM."""
        outputs = self.request(3)
        if not isinstance(outputs, list) or len(outputs) != 1 or not isinstance(outputs[0], dict):
            return
        display = outputs[0]
        if display.get('active') is not True or display.get('scale') != 1:
            return
        current = display.get('current_mode')
        modes = display.get('modes')
        if not isinstance(current, dict) or not isinstance(modes, list):
            return
        width, height = current.get('width'), current.get('height')
        if (type(width) is not int or type(height) is not int or width <= 0 or height <= 0
                or (width >= 960 and height >= 680)):
            return
        # Only choose a listed pair and never construct a command from IPC
        # strings. No custom modelines, retries or changes to host monitors.
        for w, h in ((1440, 900), (1366, 768), (1280, 800), (1280, 720), (1024, 768)):
            if w >= width and h >= height and any(
                    isinstance(mode, dict) and mode.get('width') == w and mode.get('height') == h
                    for mode in modes):
                self.command(f'output * mode {w}x{h}')
                return

    def drain(self, _source, condition):
        if condition & (self.loop.IO_HUP | self.loop.IO_ERR | self.loop.IO_NVAL):
            self.close()
            return False
        try:
            chunk = self.channel.recv(65536)
            if not chunk:
                self.close()
                return False
            self.buffer.extend(chunk)
            if len(self.buffer) > IPC_LIMIT + IPC_HEADER.size:
                raise ValueError("oversize compositor event")
            for _ in range(64):
                if len(self.buffer) < IPC_HEADER.size:
                    return True
                magic, size, kind = IPC_HEADER.unpack_from(self.buffer)
                if magic != b"i3-ipc" or size > IPC_LIMIT:
                    raise ValueError("invalid compositor event")
                end = IPC_HEADER.size + size
                if len(self.buffer) < end:
                    return True
                raw = bytes(self.buffer[IPC_HEADER.size:end])
                del self.buffer[:end]
                if kind == 0x80000006:  # Compositor shutdown: never refocus.
                    self.close()
                    return False
                if kind in (0x80000000, 0x80000003):
                    self.handler.event(kind & 0x7fffffff, json.loads(raw))
            if self.buffer:
                raise ValueError("compositor event burst exceeded bound")
            return True
        except BlockingIOError:
            return True
        except (OSError, ValueError, TypeError, KeyError, RecursionError):
            self.close()
            return False

    def close(self):
        if self.source is not None:
            self.loop.source_remove(self.source)
            self.source = None
        if self.channel is not None:
            self.channel.close()
            self.channel = None
        self.buffer.clear()


# Power off only after the existing application processes have closed normally.
# The compositor belongs to a login session and stops independently of ynx-open@.
# Do not connect to an activation socket here: that would start an absent window.
_WINDOW_PROPERTIES = (
    "Id", "User", "LoadState", "ActiveState", "SubState", "Result", "MainPID",
    "ControlPID", "ExecMainPID", "ExecMainStartTimestampMonotonic", "ExecMainCode", "ExecMainStatus",
)
_CLOSE_LIMIT = 14.0


class ShutdownBlocked(Exception):
    pass


def _service_snapshot(raw):
    """Return only lifecycle and process identity, without command lines or paths."""
    if not raw or len(raw) > 16384:
        raise ShutdownBlocked("service")
    units = {"ynx-open@" + mode + ".service": mode for mode in MODES}
    result = {}
    for block in raw.decode("ascii").strip().split("\n\n"):
        row = {}
        for line in block.splitlines():
            key, sep, value = line.partition("=")
            if not sep or key not in _WINDOW_PROPERTIES or key in row:
                raise ShutdownBlocked("service")
            row[key] = value
        mode = units.get(row.get("Id"))
        if (not mode or mode in result or len(row) != len(_WINDOW_PROPERTIES)
                or row["User"] != "ynx-" + mode or row["LoadState"] != "loaded"):
            raise ShutdownBlocked("service")
        def number(key):
            value = row[key]
            if not value.isdigit() or len(value) > 20:
                raise ShutdownBlocked("service")
            return int(value)
        pid, started = number("ExecMainPID"), number("ExecMainStartTimestampMonotonic")
        main, code = number("MainPID"), number("ExecMainCode")
        state = row["ActiveState"]
        status = number("ExecMainStatus")
        if pid == 1 or pid > 0x7fffffff or row["ControlPID"] != "0":
            raise ShutdownBlocked("service")
        clean = row["Result"] == "success" and status == 0
        if (state, row["SubState"]) in (("inactive", "dead"), ("failed", "failed")) and not main:
            # Result may describe a failure long before this request. Retain
            # that fact, but do not mistake it for a still-running process.
            # CLD_EXITED (1) and status 0 are required for a close we requested.
            if not clean or code != (1 if pid else 0):
                state = "failed"
        elif not clean or not pid or not started:
            raise ShutdownBlocked("failed")
        elif state == "active" and row["SubState"] == "running" and main == pid and code == 0:
            pass
        elif state == "deactivating" and main in (0, pid) and code in (0, 1):
            pass  # Observe only. This is never sufficient to power off.
        else:
            raise ShutdownBlocked("changed")
        result[mode] = (state, pid, started)
    if result.keys() != MODES.keys():
        raise ShutdownBlocked("service")
    return result


def _window_services(deadline):
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise ShutdownBlocked("waiting")
    command = ["/usr/bin/systemctl", "--system", "--no-pager", "--no-ask-password", "show",
               "--all", "--property=" + ",".join(_WINDOW_PROPERTIES)]
    command.extend("ynx-open@" + mode + ".service" for mode in MODES)
    result = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, timeout=min(3, remaining), check=False,
                            env={"PATH": "/usr/bin:/bin", "LANG": "C", "SYSTEMD_COLORS": "0"})
    if result.returncode:
        raise ShutdownBlocked("service")
    return _service_snapshot(result.stdout)


def _window_ids(tree, services):
    # A view is eligible only if the system manager, workspace and xdg-shell
    # agree. Extra views (including save/download dialogs) require user action.
    apps = {"ynx-" + mode: mode for mode in MODES}
    views, nodes = {}, set()
    selector = False

    def walk(node, workspace=None, floating=False, depth=0, internal=False):
        nonlocal selector
        if not isinstance(node, dict) or depth > 16 or len(nodes) >= 512:
            raise ShutdownBlocked("display")
        ident = node.get("id")
        if type(ident) is not int or not 0 < ident < 2**31 or ident in nodes:
            raise ShutdownBlocked("display")
        nodes.add(ident)
        tiled, floats = node.get("nodes", []), node.get("floating_nodes", [])
        if not isinstance(tiled, list) or not isinstance(floats, list):
            raise ShutdownBlocked("display")
        internal = internal or node.get("type") == "output" and node.get("name") == "__i3"
        if internal:
            # __i3_scratch has no num. Never authorize closing a hidden view
            # or mistake a hidden browser for an empty, ready-to-stop seat.
            if node.get("focused") is True or node.get("pid") is not None or node.get("app_id") is not None:
                raise ShutdownBlocked("window")
            for child in tiled + floats:
                walk(child, None, True, depth + 1, internal=True)
            return
        if node.get("type") == "workspace":
            workspace = node.get("num")
            if type(workspace) is not int:
                raise ShutdownBlocked("display")
        app, pid = node.get("app_id"), node.get("pid")
        if app is not None or pid is not None:
            if (floating or tiled or floats or node.get("type") != "con" or node.get("shell") != "xdg_shell"
                    or type(pid) is not int or pid < 2 or not isinstance(app, str)):
                raise ShutdownBlocked("window")
            if app == "ynx-seat":
                if selector or pid != os.getpid() or workspace != 4:
                    raise ShutdownBlocked("display")
                selector = True
            else:
                mode = apps.get(app)
                if (not mode or mode in views or workspace != MODES[mode][1]
                        or services[mode][0] != "active" or pid != services[mode][1]):
                    raise ShutdownBlocked("window")
                views[mode] = ident
        for child in tiled:
            walk(child, workspace, floating, depth + 1)
        for child in floats:
            walk(child, workspace, True, depth + 1)

    walk(tree)
    if not selector or views.keys() != {mode for mode, status in services.items() if status[0] == "active"}:
        raise ShutdownBlocked("window")
    return views


def _sway_owner(channel):
    option = getattr(socket, "SO_PEERCRED", None)
    if channel is None or option is None:
        raise ShutdownBlocked("display")
    pid, uid, _ = struct.unpack("3i", channel.getsockopt(socket.SOL_SOCKET, option, 12))
    if pid <= 1 or uid != os.getuid():
        raise ShutdownBlocked("display")
    return pid


def _close_windows(selector):
    # One IPC connection pinned to the seat's already checked compositor.
    # The worker never reads or changes focus, and never touches GTK.
    deadline = time.monotonic() + _CLOSE_LIMIT
    initial = _window_services(deadline)
    if any(s[0] == "deactivating" for s in initial.values()):
        raise ShutdownBlocked("waiting")
    try:
        return _check_and_close(selector, initial, deadline)
    except (TimeoutError, subprocess.TimeoutExpired):
        # A slow VM may miss a read-only IPC reply after the last window
        # has quit. Recheck on a fresh channel only if *no* window could
        # have received a close. Never extend the original deadline, repeat
        # a close command, start a service, or assume a timeout meant success.
        if any(s[0] == "active" for s in initial.values()):
            raise
        if _window_services(deadline) != initial:
            raise ShutdownBlocked("changed")
        return _check_and_close(selector, initial, deadline)


def _check_and_close(selector, initial, deadline):
    if selector is None or selector.channel is None:
        # A host without supported compositor IPC must still be able to
        # power off after all windows have been closed manually. A second
        # systemd read must agree, including each terminal process identity.
        if any(s[0] == "active" for s in initial.values()) or _window_services(deadline) != initial:
            raise ShutdownBlocked("window")
        return
    owner = _sway_owner(selector.channel)
    with selector.connect() as channel:
        if _sway_owner(channel) != owner:
            raise ShutdownBlocked("display")

        def request(kind, payload=b""):
            if time.monotonic() >= deadline:
                raise ShutdownBlocked("waiting")
            channel.settimeout(.5)
            channel.sendall(selector.packet(kind, payload))
            return selector.reply(channel, kind)

        views = _window_ids(request(4), initial)
        for mode, view in views.items():
            pid = initial[mode][1]
            # Sway 1.10.1/1.11: the existing Alt+F4 action on an xdg-shell
            # leaf sends xdg_toplevel.close. Never issue an unqualified kill,
            # a process signal, a focus command, or a second close on refusal.
            command = (f'[con_id={view} pid={pid} app_id="^ynx-{mode}$" '
                       'shell="^xdg_shell$" tiling] kill')
            reply = request(0, command.encode("ascii"))
            if (not isinstance(reply, list) or len(reply) != 1 or not isinstance(reply[0], dict)
                    or reply[0].get("success") is not True):
                raise ShutdownBlocked("changed")

        while True:
            current = _window_services(deadline)
            for mode, status in current.items():
                if mode not in views and status != initial[mode] or status[1:] != initial[mode][1:]:
                    raise ShutdownBlocked("changed")
                if mode in views and status[0] == "failed":
                    raise ShutdownBlocked("failed")
            if all(current[mode][0] == "inactive" for mode in views):
                _window_ids(request(4), current)
                if _sway_owner(selector.channel) != owner or time.monotonic() >= deadline:
                    raise ShutdownBlocked("display")
                return
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise ShutdownBlocked("waiting")
            time.sleep(min(.25, remaining))


def _request_poweroff(selector):
    try:
        _close_windows(selector)
    except ShutdownBlocked as error:
        return error.args[0]
    except (TimeoutError, subprocess.TimeoutExpired):
        return "busy"
    except (OSError, ValueError, KeyError, TypeError, RecursionError, subprocess.SubprocessError):
        return "unknown"
    try:
        p = subprocess.run(["/usr/bin/systemctl", "poweroff", "--no-ask-password"], check=False,
                           timeout=5, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return "requested" if p.returncode == 0 else "refused"
    except (TimeoutError, subprocess.TimeoutExpired):
        return "power_unconfirmed"
    except (OSError, subprocess.SubprocessError):
        return "unknown"


def _confirm_poweroff(_button, window, note, Gtk, GLib, selector):
    import threading
    if not _button.get_sensitive():
        return
    dialog = Gtk.MessageDialog(transient_for=window, modal=True, message_type=Gtk.MessageType.QUESTION,
                               text="关闭虚拟机？")
    dialog.format_secondary_text("先正常关闭现有浏览器窗口，确认保存并退出后再关机。未完成的下载会取消。")
    dialog.add_button("返回", Gtk.ResponseType.CANCEL)
    dialog.add_button("关闭", Gtk.ResponseType.OK)
    dialog.set_default_response(Gtk.ResponseType.CANCEL)
    response = dialog.run()
    dialog.destroy()
    if response != Gtk.ResponseType.OK:
        return
    _button.set_sensitive(False)
    note.set_text("正在等待浏览器保存并退出…")

    def finished(result):
        if result == "requested":
            note.set_text("已请求关闭虚拟机。")
        else:
            _button.set_sensitive(True)
            if result in ("waiting", "window", "changed"):
                note.set_text("已暂停关机。请检查各窗口的保存提示或下载，处理后重试。")
            elif result == "failed":
                note.set_text("浏览器未正常退出。已暂停关机，请核对保存的资料后再确认。")
            elif result == "refused":
                note.set_text("系统未接受关机请求。请保留当前会话并检查系统权限。")
            elif result == "busy":
                note.set_text("窗口状态检查超时。请确认已保存，稍后再关机。")
            elif result == "power_unconfirmed":
                note.set_text("关机请求尚未确认。请等待系统响应，勿重复操作。")
            else:
                note.set_text("无法确认窗口或关机状态。请核对当前会话后重试。")
        return False

    def worker():
        result = "unknown"
        try:
            result = _request_poweroff(selector)
        finally:
            GLib.idle_add(finished, result)
    try:
        threading.Thread(target=worker, daemon=True).start()
    except RuntimeError:
        finished("unknown")


def _bind_launch(window, shutdown, note, back, descriptions, GLib):
    # Connecting the local control socket acknowledges a request, not a
    # started window or an established route. Let a stalled user try again
    # without spawning duplicate listeners or automatically retrying.
    pending = timer = None

    def clear(*_):
        nonlocal pending, timer
        if timer is not None:
            GLib.source_remove(timer)
        pending = timer = None

    def expired():
        nonlocal pending, timer
        pending = timer = None
        if shutdown.get_sensitive() and note.get_name() == "hint":
            # Sway may have switched workspace before the queued GTK event.
            # A hidden selector has no basis for reporting that a launch failed.
            if window.is_active():
                note.set_text("未看到窗口？请再次选择该模式重试。")
            else:
                reset()
        return False

    def start(_button, mode):
        nonlocal pending, timer
        if not shutdown.get_sensitive() or pending == mode:
            return
        clear()
        try:
            open_window(mode)
        except OSError:
            note.set_name("message")
            note.set_text("未能打开窗口。请稍后重试。")
        else:
            note.set_name("hint")
            note.set_text("正在打开 " + descriptions[mode][0] + " 窗口…")
            pending = mode
            timer = GLib.timeout_add_seconds(8, expired)

    def reset(*_):
        clear()
        if shutdown.get_sensitive() and note.get_name() == "hint":
            note.set_text(back)
            note.set_name("message")
        return False

    window.connect("destroy", clear)
    window.connect("focus-out-event", reset)
    window.connect("focus-in-event", reset)
    return start



def _chooser(window, Gtk, Gdk):
    """Keep the compositor idle until the user chooses a window.

    The absence of a standard window is meaningful. Restoring its session
    during a private launch may make unrelated DNS and network requests.
    """
    import base64
    from gi.repository import GdkPixbuf, GLib

    descriptions = {
        "standard": ("普通浏览", "使用普通网络，恢复上次的普通标签页", "S", "globe"),
        "tor": ("Tor", "通过 Tor 打开网站和 .onion 地址", "T", "compass"),
        "nym": ("Nym", "通过 Nym 混合网络打开网站", "N", "network"),
        "chain": ("Nym＋Tor", "先连接 Nym，再经 Tor 打开网站", "4", "route"),
    }
    atlas = json.loads((Path(__file__).resolve().parents[2] / "ui/chrome-icons.json").read_bytes())

    def icon(name):
        # Same immutable local PNGs as the toolbar. Do not fetch remote icons.
        loader = GdkPixbuf.PixbufLoader.new_with_type("png")
        loader.write(base64.b64decode(atlas[name + "/23/blue"], validate=True))
        loader.close()
        bitmap = loader.get_pixbuf()
        if not bitmap or bitmap.get_width() != 23 or bitmap.get_height() != 23:
            raise ValueError("unexpected selector icon")
        image = Gtk.Image.new_from_pixbuf(bitmap)
        image.set_name("mode-icon")
        image.set_valign(Gtk.Align.CENTER)
        return image

    def label(text, name):
        item = Gtk.Label(label=text, xalign=0)
        item.set_name(name)
        return item

    style = Gtk.CssProvider()
    style.load_from_data(b"""
        window#ynx-chooser { background:#f5f7fb; }
        #ynx-chooser label { font-family:"Noto Sans CJK SC",sans-serif; color:#16253d; font-size:14px; }
        #ynx-chooser label#brand { font-family:"DejaVu Sans",sans-serif; font-weight:800;
                                    font-size:21px; letter-spacing:-1px; color:#002fa7; }
        #ynx-chooser label#heading { font-size:18px; font-weight:600; }
        #ynx-chooser #choices { padding:6px; border-radius:14px; border:1px solid #dce3ed; background:#fff; }
        #ynx-chooser button { background:none; border:1px solid transparent; box-shadow:none;
                              text-shadow:none; border-radius:9px; padding:10px 15px; outline-style:none; transition:none; }
        #ynx-chooser button:hover { background:#f0f4fb; }
        #ynx-chooser button:focus { border-color:#002fa7; background:#002fa7; }
        #ynx-chooser button:active { background:#e2ebff; }
        #ynx-chooser #mode-icon { background:#edf3ff; border-radius:10px; padding:8px; }
        #ynx-chooser button:focus #mode-icon { background:#fff; }
        #ynx-chooser label#mode { font-weight:600; font-size:16px; }

        #ynx-chooser label#description, #ynx-chooser label#hint, #ynx-chooser label#message,
        #ynx-chooser label#exit, #ynx-chooser label#shortcut { font-size:13px; color:#4e607b; }
        #ynx-chooser label#shortcut { font-family:"DejaVu Sans",sans-serif; font-size:12px;
                                      border:1px solid #dce3ed; border-radius:6px; padding:4px 7px; }
        #ynx-chooser button:focus label#mode, #ynx-chooser button:focus label#exit { color:#fff; }
        #ynx-chooser button:focus label#description { color:#e0eaff; }
        #ynx-chooser button:focus label#shortcut { color:#fff; border-color:#779bed; }
        #ynx-chooser button:active label#description, #ynx-chooser button:active label#mode,
        #ynx-chooser button:active label#exit, #ynx-chooser button:active label#shortcut { color:#102854; }
        #ynx-chooser label#marker { color:#794314; background:#fff2db; font-size:12px;
                                    border-radius:4px; padding:0 5px; }
        #ynx-chooser label#hint { color:#002fa7; font-weight:500; }
        #ynx-chooser button#power { padding:4px 9px; min-height:22px; }
        #ynx-chooser button#power:hover label#exit { color:#002fa7; }
        #ynx-chooser button#power:hover { background:#e8edf6; }
    """)
    Gtk.StyleContext.add_provider_for_screen(Gdk.Screen.get_default(), style,
                                              Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
    window.set_name("ynx-chooser")
    wrap = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=13)
    wrap.set_valign(Gtk.Align.CENTER)
    wrap.set_halign(Gtk.Align.CENTER)
    wrap.set_size_request(548, -1)
    window.add(wrap)
    title = Gtk.Box(spacing=10)
    title.set_margin_start(5)
    title.set_margin_end(7)
    title.add(label("YNX", "brand"))
    title.add(label("选择浏览模式", "heading"))
    title.pack_end(label("↑ ↓  选择     Enter  打开", "description"), False, False, 0)
    wrap.add(title)
    rows = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=2)
    rows.set_name("choices")
    wrap.add(rows)
    footer = Gtk.Box(spacing=8)
    footer.set_margin_start(5)
    back = "Ctrl + Alt + 0  返回这里"
    note = label(back, "message")
    note.set_line_wrap(True)
    note.set_max_width_chars(29)
    footer.pack_start(note, True, True, 0)
    shutdown = Gtk.Button()
    shutdown.set_name("power")
    shutdown.add(label("关闭虚拟机", "exit"))
    shutdown.set_tooltip_text("保存并关闭已打开的窗口，然后关闭虚拟机")
    shutdown.get_accessible().set_name("关闭虚拟机")
    footer.pack_end(shutdown, False, False, 0)
    wrap.add(footer)

    start = _bind_launch(window, shutdown, note, back, descriptions, GLib)

    def move(button, event):
        if event.state & Gtk.accelerator_get_default_mod_mask():
            return False
        items = rows.get_children()
        positions = {Gdk.KEY_Home: 0, Gdk.KEY_End: -1, Gdk.KEY_Up: items.index(button) - 1,
                     Gdk.KEY_Down: (items.index(button) + 1) % len(items)}
        if event.keyval not in positions:
            return False
        items[positions[event.keyval]].grab_focus()
        return True

    for mode in MODES:
        name, detail, key, symbol = descriptions[mode]
        button = Gtk.Button()
        shortcut = "Ctrl + Alt + " + key
        row = Gtk.Box(spacing=14)
        row.add(icon(symbol))
        body = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=1)
        caption = Gtk.Box(spacing=8)
        caption.add(label(name, "mode"))
        if mode == "chain":
            marker = label("实验", "marker")
            marker.set_valign(Gtk.Align.CENTER)
            caption.add(marker)
        body.add(caption)
        body.add(label(detail, "description"))
        row.add(body)
        keys = label(shortcut, "shortcut")
        keys.set_valign(Gtk.Align.CENTER)
        row.pack_end(keys, False, False, 0)
        button.add(row)
        button.get_accessible().set_name(name + ("，实验功能" if mode == "chain" else ""))
        button.get_accessible().set_description(detail + "，" + shortcut)
        button.connect("clicked", start, mode)
        button.connect("key-press-event", move)
        rows.add(button)
    # Set keyboard focus, never a pending activation. A click, Space, Return
    # or a compositor shortcut is required even when a saved session exists.
    window.set_focus(rows.get_children()[0])

    return rows, shutdown, note


def run():
    import gi
    gi.require_version("Gtk", "3.0")
    from gi.repository import GLib
    GLib.set_prgname("ynx-seat")
    from gi.repository import Gtk, Gdk
    notifier = display()
    window = Gtk.Window(title="YNX 浏览器")
    window.connect("delete-event", lambda *_: True)
    _rows, shutdown, note = _chooser(window, Gtk, Gdk)

    def confirm_poweroff(_button):
        note.set_name("message")
        _confirm_poweroff(_button, window, note, Gtk, GLib, returns)

    shutdown.connect("clicked", confirm_poweroff)

    def drain(*_):
        for _ in range(8):
            try:
                packet = notifier.recv(64).decode("ascii", errors="strict")
            except BlockingIOError:
                break
            except UnicodeError:
                continue
            if packet in MODES:
                focus(packet)
        return True
    GLib.io_add_watch(notifier.fileno(), GLib.PRIORITY_DEFAULT, GLib.IO_IN, drain)
    window.show_all()
    try:
        returns = SelectorEvents(GLib)
    except (OSError, ValueError, TypeError, KeyError):
        returns = None  # Manual switching and normal startup remain usable.
    if returns is not None:
        try:
            returns.fit_console()
        except (OSError, ValueError, TypeError, KeyError):
            pass  # Unsupported mode. Keep the seat and narrow layout.
    try:
        Gtk.main()
    finally:
        if returns is not None:
            returns.close()


if __name__ == "__main__":
    if len(sys.argv) == 2:
        open_window(sys.argv[1])
    else:
        run()
