"""Display and focus switcher. Window activation accepts mode names only."""
import os
from pathlib import Path
import socket
import stat
import subprocess
import sys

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


def run():
    import gi
    gi.require_version("Gtk", "3.0")
    from gi.repository import GLib
    GLib.set_prgname("ynx-seat")
    from gi.repository import Gtk, Gdk
    notifier = display()
    window = Gtk.Window(title="YNX 浏览器")
    window.connect("delete-event", lambda *_: True)
    wrap = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=24)
    wrap.set_valign(Gtk.Align.CENTER)
    wrap.set_halign(Gtk.Align.CENTER)
    window.add(wrap)
    style = Gtk.CssProvider()
    style.load_from_data(b"""
        window { background-color:#f5f7fb; }
        box { color:#142345; font-family:"Noto Sans CJK SC"; font-size:15px; }
        label#brand { color:#002fa7; font-weight:800; font-size:34px; }
        button { background-image:none; background-color:white; border:1px solid #d9deea;
                 box-shadow:none; color:#152340; padding:10px 24px; border-radius:9px; }
        button:hover { background-color:#eef3ff; }
        button#primary { color:white; background-color:#002fa7; border:1px solid #002fa7; }
        label#detail { color:#52637e; font-size:13px; }
    """)
    Gtk.StyleContext.add_provider_for_screen(Gdk.Screen.get_default(), style,
                                              Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
    brand = Gtk.Label(label="YNX")
    brand.set_name("brand")
    wrap.add(brand)
    wrap.add(Gtk.Label(label="选择窗口"))
    row = Gtk.Box(spacing=12)
    row.set_halign(Gtk.Align.CENTER)
    wrap.add(row)
    note = Gtk.Label(label="按住 Ctrl + Alt   ·   0 返回此处   ·   S 普通   ·   T Tor   ·   N Nym")
    note.set_tooltip_text("也可用 Ctrl + Alt + 1、2、3 切换窗口" +
                          ("，4 打开组合路线" if "chain" in MODES else ""))
    note.set_name("detail")

    def start(mode):
        try:
            open_window(mode)
        except OSError:
            note.set_text("窗口暂时无法启动，请稍后重试。")
        return False

    for key, (title, _) in MODES.items():
        b = Gtk.Button(label=title)
        if key == "standard":
            b.set_name("primary")
        b.connect("clicked", lambda _b, name=key: start(name))
        row.add(b)
    wrap.add(note)
    shutdown = Gtk.Button(label="关闭虚拟机")
    shutdown.set_halign(Gtk.Align.CENTER)
    wrap.add(shutdown)

    def confirm_poweroff(_button):
        dialog = Gtk.MessageDialog(transient_for=window, modal=True, message_type=Gtk.MessageType.QUESTION,
                                   text="关闭虚拟机？")
        dialog.format_secondary_text("请先完成文件下载，并关闭仍在使用的网页。")
        dialog.add_button("返回", Gtk.ResponseType.CANCEL)
        dialog.add_button("关闭", Gtk.ResponseType.OK)
        response = dialog.run()
        dialog.destroy()
        if response == Gtk.ResponseType.OK:
            p = subprocess.run(["/usr/bin/systemctl", "poweroff", "--no-ask-password"], check=False)
            if p.returncode:
                note.set_text("请使用虚拟机窗口的关机按钮。")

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
    GLib.idle_add(start, "standard")
    Gtk.main()


if __name__ == "__main__":
    if len(sys.argv) == 2:
        open_window(sys.argv[1])
    else:
        run()
