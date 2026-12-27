"""Exercise the native mode chooser without sockets or a running browser."""
from pathlib import Path
import sys
from unittest.mock import patch


def check_selector(folder):
    import gi
    gi.require_version("Gtk", "3.0")
    gi.require_version("Gdk", "3.0")
    from gi.repository import Gtk, Gdk, GLib
    from guest.desktop import seat

    ctx = GLib.MainContext.default()
    old = sys.excepthook
    failures = []

    def fail(kind, err, tb):
        failures.append(err)
        old(kind, err, tb)

    def wait(test, seconds=5):
        deadline = GLib.get_monotonic_time() + seconds * 1000000
        while not test():
            if failures:
                raise failures[0]
            assert GLib.get_monotonic_time() <= deadline, "selector callback not delivered"
            handle = GLib.timeout_add(40, lambda: True)
            try:
                ctx.iteration(True)
            finally:
                GLib.source_remove(handle)

    def paint():
        clock = window.get_frame_clock()
        count = []
        watch = clock.connect("after-paint", lambda *_: count.append(1))
        window.queue_draw()
        wait(lambda: count)
        clock.disconnect(watch)

    def capture(name):
        paint()
        surface = window.get_window()
        width, height = surface.get_width(), surface.get_height()
        assert (width, height) == size, (width, height, size)
        for widget in [*buttons, shutdown]:
            x, y = widget.translate_coordinates(window, 0, 0)
            assert 0 <= x and 0 <= y and x + widget.get_allocated_width() <= width
            assert y + widget.get_allocated_height() <= height
        image = Gdk.pixbuf_get_from_window(surface, 0, 0, width, height)
        image.savev(str(folder / name), "png", [], [])

    def move(key):
        event = Gdk.Event.new(Gdk.EventType.KEY_PRESS)
        event.keyval = key
        event.state = Gdk.ModifierType(0)
        event.window = window.get_window()
        event.set_device(Gdk.Display.get_default().get_default_seat().get_keyboard())
        window.get_focus().emit("key-press-event", event)

    def record(mode):
        called.append(mode)
        if len(called) == 2:
            raise OSError("unavailable")

    sys.excepthook = fail
    try:
        for size, extra in [((800, 600), True), ((1180, 810), False)]:
            available = {k: v for k, v in seat.MODES.items() if k != "chain"}
            if extra:
                available["chain"] = ("Nym＋Tor · 实验", 5)
            window = Gtk.Window(title="YNX 浏览器")
            window.set_default_size(*size)
            called = []
            with patch.object(seat, "MODES", available), patch.object(seat, "open_window", record):
                try:
                    rows, shutdown, note = seat._chooser(window, Gtk, Gdk)
                    buttons = rows.get_children()
                    assert len(buttons) == 3 + int(extra)
                    window.show_all()
                    wait(window.get_mapped)
                    capture("choose-mode.png" if extra else "choose-mode-three.png")
                    first_position = buttons[0].translate_coordinates(window, 0, 0)
                    assert window.get_focus() is buttons[0] and not called
                    move(Gdk.KEY_End)
                    assert window.get_focus() is buttons[-1] and not called
                    move(Gdk.KEY_Home)
                    assert window.get_focus() is buttons[0] and not called
                    move(Gdk.KEY_Down)
                    assert window.get_focus() is buttons[1]
                    move(Gdk.KEY_Down)
                    assert window.get_focus() is buttons[2] and not called
                    capture("choose-nym.png" if extra else "choose-nym-three.png")
                    assert window.activate_focus()
                    wait(lambda: called == ["nym"])
                    assert "Nym" in note.get_text() and note.get_visible()
                    buttons[2].clicked()
                    assert called == ["nym"]
                    buttons[1].clicked()
                    assert called == ["nym", "tor"] and "重试" in note.get_text()
                    capture("choose-failed.png" if extra else "choose-failed-three.png")
                    assert buttons[0].translate_coordinates(window, 0, 0) == first_position
                    shutdown.set_sensitive(False)
                    buttons[0].clicked()
                    assert called == ["nym", "tor"]
                    shutdown.set_sensitive(True)
                    buttons[1].clicked()
                    assert called[-1] == "tor" and "重试" not in note.get_text()
                    if extra:
                        buttons[3].clicked()
                        assert called[-1] == "chain"
                    assert "standard" not in called
                    buttons[0].grab_focus()
                    move(Gdk.KEY_Up)
                    assert window.get_focus() is buttons[-1]
                    move(Gdk.KEY_Down)
                    assert window.get_focus() is buttons[0]
                    buttons[0].clicked()
                    assert called.count("standard") == 1
                    if failures:
                        raise failures[0]
                finally:
                    window.destroy()
    finally:
        sys.excepthook = old
    print("GTK selector checked. No browser or backend started.")
