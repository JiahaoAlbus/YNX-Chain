"""Exercise a real WebKit initial private navigation before first paint.

Run only inside the isolated Debian desktop (loopback, Xvfb, fresh use).
These checks do not start or qualify a privacy network. The pending first-page
controls must reserve their own row above the WebView, not cover its pixels.
Append --home-light to check explicit resource choice on the same blank tab,
keeping the draft and engine until Enter. The control tab still requests CSS.
Append --tor with --home-light, --light-blank or --reduced to run the real
GTK/WebKit loopback checks in Tor-only mode (not a real Tor connection).
Append --resource-status (optionally --tor) to keep an image pending after
the main response, verify the current document footer/tooltip, then use Esc
and require that the one pending request closes without retrying.
Append --manual-reveal to exercise Show, keyboard Stop and the local return
on the second page instead of stopping it from the initial overlay.
Append --light-blank to create a blank reduced-assets tab before sending a GET,
check actual heading pixels and confirm the original tab still requests CSS.
Append --recovery-draft for actual GTK input/keyboard/button dispatch through
route loss, unsubmitted drafts, explicit discard and separate retry. It uses
the same loopback-only fixture, not a real Tor/Nym connection.
Append --recovery to exercise two tabs through a simulated route loss,
unsuccessful reconnect, new session and explicit retry of one document.
"""
import os
from pathlib import Path
import socket
import socketserver
import sys
import threading
import time
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parent))
from gtk_link_wait import (Browser, Proxy, Session, Gtk, Gdk, GLib, WebKit2, Search, faults,
                           note, until, observed, LANDING, SOURCE, finish_jump, finish_style,
                           style_snapshot, resource_status_snapshot)


class RecoverySession(Session):
    """Offline UI state only. The same loopback-only WebKit and SOCKS guards apply."""
    def __init__(self):
        self.attempts = []
        self.restore()

    def restore(self):
        self.online, self.busy, self.ticket, self.text = True, False, None, 'Nym · 已连接'

    def fail(self, text, ticket):
        self.online, self.busy, self.ticket, self.text = False, False, ticket, text

    def ready(self):
        return self.online

    def status(self):
        return self.text

    def is_connecting(self):
        return self.busy

    def can_retry(self):
        return self.ticket is not None and not self.busy and not self.online

    def new_reply_offer(self):
        return self.ticket

    def reconnect(self, *, new_reply):
        assert self.can_retry() and self.ticket == new_reply
        self.attempts.append(new_reply)
        self.busy, self.ticket, self.text = True, None, '正在连接 Nym 网关'


def exercise(folder, *, manual=False, reduced=False, recovery=False, surface=False, blank=False, draft=False,
             home_light=False, resources=False, background=False, rewrite=False, image_wait=False,
             early=False, mode='nym'):
    assert not image_wait or rewrite
    assert mode in ('nym', 'tor')
    assert mode == 'nym' or (early or blank or reduced or home_light or resources or background or rewrite) and not (recovery or draft or manual or surface)
    assert not draft or recovery
    session = RecoverySession() if recovery or early else Session()
    if early:
        session.online, session.busy, session.text = False, True, '等待受控测试连接'
    browser = Browser(mode, session, Gtk, Gdk, GLib, WebKit2, Search)
    tab = browser.current()
    window = browser.window
    until(lambda: (early or browser.context is not None) and window.get_mapped())
    screen = window.get_screen()
    width, height = min(1200, screen.get_width()), min(760, screen.get_height())
    window.resize(width, height)
    until(lambda: window.get_size() == (width, height))

    def capture(name):
        frame = Gdk.pixbuf_get_from_window(window.get_window(), 0, 0, width, height)
        assert frame.get_width() == width and frame.get_height() == height
        frame.savev(str(folder / (name + '.png')), 'png', [], [])

    def waiting(path, *, via_retry=False):
        if via_retry:
            assert tab.retry_button.get_mapped() and tab.retry_button.get_sensitive()
            tab.retry_button.clicked()
        else:
            browser._load(tab, 'http://' + LANDING + '/' + path)
        css = '/style.css' if path == 'styled' else '/hidden.css'
        count = 2 if via_retry else 1
        until(lambda: observed('request', css) == count and tab.opening and tab.opening.presentation
              and tab.opening.presentation.committed and tab.transfers and tab.transfers.main_ended)
        overlay = tab.opening.presentation
        pending = 2 if image_wait and path == 'styled' else 1
        until(lambda: overlay.reveal.get_mapped() and overlay.message.get_mapped()
              and f'等待 {pending} 项资源' in overlay.message.get_text())
        assert tab.transfers.total - tab.transfers.ended == pending
        # Measure the actual laid-out frame, not a fixed sampling delay.
        frames = []
        clock = window.get_frame_clock()
        frame = clock.connect_after('after-paint', lambda *_: frames.append(True))
        try:
            window.queue_draw()
            until(lambda: frames)
        finally:
            clock.disconnect(frame)
        assert window.get_size() == (width, height)
        assert tab.opening.presentation is overlay and not overlay.retired
        assert not tab.committed and not tab.view.get_sensitive()
        assert overlay.first_site.get_text() == LANDING and overlay.first_site.get_mapped()
        for item in (overlay.hint, overlay.reveal, overlay.message, overlay.first_site):
            x, y = item.translate_coordinates(window, 0, 0)
            w, h = item.get_allocated_width(), item.get_allocated_height()
            assert 0 <= x < x + w <= width and 0 <= y < y + h < height
        assert overlay.hint.get_parent() is tab.first_host
        assert overlay.hint not in overlay.stage.get_children()
        assert tab.view.get_parent() is overlay.stage and tab.view.get_mapped()
        hx, hy = overlay.hint.translate_coordinates(window, 0, 0)
        vx, vy = tab.view.translate_coordinates(window, 0, 0)
        hint_height = overlay.hint.get_allocated_height()
        assert hy + hint_height <= vy, 'first-page controls overlap the document'
        assert overlay.message.get_single_line_mode()
        assert overlay.message.get_tooltip_text() == overlay.message.get_text()
        note('first_hint_above_document', mode=mode, width=width, rowY=hy, rowHeight=hint_height,
             documentY=vy, candidateInteractive=tab.view.get_sensitive(), paintedConfirmed=False)
        assert observed('request', '/' + path) == observed('request', css) == count
        capture(path + ('-retry-pending' if via_retry else '-pending'))
        return overlay

    def watch_exposure():
        # This samples only this test's controlled, solid navy heading inside
        # the isolated Xvfb. No capture, pixel test or script in the application.
        view = tab.view
        events = []
        clock = window.get_frame_clock()
        assert view.get_realized() and view.get_mapped()
        remaps = []
        loss = view.connect('unrealize', lambda *_: remaps.append('unrealized'))

        def frame(*_):
            if tab.opening or not tab.committed or not view.get_mapped() or len(events) >= 32:
                return
            x, y = view.translate_coordinates(window, 0, 0)
            pixels = Gdk.pixbuf_get_from_window(window.get_window(), x, y, 320, 100)
            assert pixels is not None and pixels.get_n_channels() == 3
            b = bytes(pixels.get_pixels())
            ink = b.count(b'\x00\x00\x80')
            if not events:
                capture('surface-first')
            events.append(ink)

        paint = clock.connect_after('after-paint', frame)
        def check():
            try:
                until(lambda: any(value > 60 for value in events), 5)
            finally:
                clock.disconnect(paint)
                view.disconnect(loss)
                note('webview_exposure', remaps=len(remaps), heading_pixels=events)
            assert not remaps, 'presenting a painted WebView unmapped its native surface'
            assert tab.stack.get_visible_child_name() == 'web' and view.get_sensitive()
        return check

    def key(name, *, control=False):
        event = Gdk.Event.new(Gdk.EventType.KEY_PRESS)
        event.window = window.get_window()
        event.send_event = True
        event.keyval = Gdk.keyval_from_name(name)
        event.state = Gdk.ModifierType.CONTROL_MASK if control else Gdk.ModifierType(0)
        assert window.emit('key-press-event', event), 'owned window did not handle shortcut'

    def resource_status():
        resource_status_snapshot.set()
        finish_jump.set()
        uri = 'http://' + LANDING + '/visible'
        browser._load(tab, uri)
        until(lambda: observed('request', '/pending.png') == 1 and tab.committed and not tab.opening
              and tab.view.get_sensitive() and tab.view.is_loading() and tab.transfers
              and tab.transfers.main_ended and tab.transfers.committed_at is not None)
        browser._poll()
        until(lambda: '项资源' in browser.status.get_text())
        text = browser.status.get_text()
        assert 'HTTP 200' in text and '主文档已接收' in text and 'Esc 停止' in text
        assert browser.status.get_tooltip_text() == text and browser.reload_icon == 'process-stop-symbolic'
        assert observed('request', '/visible') == 1

        def screenshot(name):
            clock = window.get_frame_clock()
            frames = []
            def frame(*_):
                if not frames:
                    capture(name)
                frames.append(True)
            watch = clock.connect_after('after-paint', frame)
            try:
                window.queue_draw()
                until(lambda: frames)
            finally:
                clock.disconnect(watch)
        screenshot('resource-wait')
        key('Escape')
        until(lambda: tab.stopped and observed('peer_closed', '/pending.png') == 1)
        browser._poll()
        assert not tab.home and tab.view.get_uri() == uri
        assert '已停止' in browser.status.get_text() and '项资源' not in browser.status.get_text()
        assert browser.reload_icon == 'view-refresh-symbolic'
        assert observed('request', '/visible') == observed('request', '/pending.png') == 1
        screenshot('resource-stopped')
        note('resource_status_stopped', mode=mode, width=width, mainGets=1, imageGets=1,
             automaticRetries=0, routeReady=browser._ready())

    def two_tabs(first):
        def counts():
            return tuple(observed('request', path) for path in ('/visible', '/styled', '/style.css'))

        def checkpoint(name, control):
            until(lambda: control.get_mapped() and control.get_allocated_width() > 1)
            # Sample the GTK frame after the requested control was laid out.
            clock = window.get_frame_clock()
            frames = []
            watch = clock.connect('after-paint', lambda _: frames.append(True))
            try:
                window.queue_draw()
                until(lambda: frames)
            finally:
                clock.disconnect(watch)
            assert browser.current() is tab and counts() == (1, 1, 1)
            assert all(item.view is None and item.opening is None for item in (first, tab))
            assert control.get_sensitive() and window.get_size() == (width, height)
            controls = [control, browser.address, browser.reload]
            if tab.edit_draft_button is not None and tab.edit_draft_button.get_mapped():
                controls.append(tab.edit_draft_button)
            for item in controls:
                x, y = item.translate_coordinates(window, 0, 0)
                w, h = item.get_allocated_width(), item.get_allocated_height()
                assert 0 <= x < x + w <= width and 0 <= y < y + h <= height
            capture('recovery-' + name)

        assert first.safe_restore and tab.safe_restore and browser.manager.is_ephemeral()
        finish_style.clear()
        if draft:
            key('l', control=True)
            until(lambda: window.get_focus() is browser.address)
            browser.address.set_text('http://' + LANDING + '/hidden')
            assert tab.editing and tab.draft == browser.address.get_text()
        session.fail('宿主报告网络暂不可用。恢复网络后请重新连接', 17)
        browser._poll()
        checkpoint('interrupted', tab.reconnect)
        assert browser.context is None and tab.error_headline.get_text() == '连接已中断'
        assert '上次中断' in tab.recovery.phase.get_text()
        assert all(item.lost_route and not item.retry_button.get_visible() for item in (first, tab))
        assert tab.reconnect.get_label() == '新会话重连'
        original_url = tab.pending_url
        old_discard = None
        if draft:
            key('l', control=True)
            until(lambda: (window.get_focus() is browser.address))
            assert tab.draft == browser.address.get_text() == 'http://' + LANDING + '/hidden'
            # Both URLs are controlled and allowed by the existing proxy.
            # /hidden must remain at zero for this entire exercise.
            browser.address.set_text('http://' + LANDING + '/hidden')
            browser.address.emit('activate')
            until(lambda: tab.discard_button is not None and tab.discard_button.get_mapped())
            assert '尚未发送' in tab.error_label.get_text()
            assert tab.pending_url == original_url and observed('request', '/hidden') == 0
            old_discard = tab.discard_button
            browser.address.set_text('http://' + LANDING + '/visible')
            until(lambda: tab.discard_button is not old_discard and tab.discard_button.get_mapped())
            old_discard.clicked()  # retired-widget event cannot target the new draft
            assert tab.draft == browser.address.get_text() == 'http://' + LANDING + '/visible'
            assert not tab.retry_button.get_mapped()
            checkpoint('offline-unsent', tab.discard_button)
        tab.reconnect.clicked()
        browser._poll()
        checkpoint('connecting', tab.recovery.cancel)
        assert session.attempts == [17] and tab.recovery.phase.get_text() == session.status()
        session.fail('连接网关时，安全握手或 WebSocket 升级超时', 18)
        browser._poll()
        checkpoint('gateway-error', tab.reconnect)
        assert not browser.route_label.get_visible() and not tab.recovery.cancel.get_visible()
        assert '安全连接超时' in tab.recovery.phase.get_text() and '网关' in tab.error_headline.get_text()
        assert tab.recovery.disclosure.get_mapped() and not tab.recovery.disclosure.get_expanded()
        tab.recovery.disclosure.set_expanded(True)
        checkpoint('gateway-details', tab.recovery.reason)
        assert 'WebSocket' in tab.recovery.reason.get_text()
        tab.reconnect.clicked()
        browser._poll()
        assert session.attempts == [17, 18] and tab.recovery.busy and counts() == (1, 1, 1)
        assert not tab.recovery.disclosure.get_visible() and not tab.recovery.reason.get_text()
        session.restore()
        browser._poll()
        if draft:
            checkpoint('connected-draft', tab.discard_button)
            expected = browser.address.get_text()
            edit = tab.edit_draft_button
            assert edit.get_mapped() and edit.get_sensitive()
            edit.grab_focus()
            until(lambda: window.get_focus() is edit)
            edit.clicked()
            until(lambda: window.get_focus() is browser.address)
            bounds = browser.address.get_selection_bounds()
            assert bounds[-2:] == (0, len(expected)) and (len(bounds) == 2 or bool(bounds[0]))
            assert counts() == (1, 1, 1) and browser.address.get_text() == expected
            checkpoint('edit-address-no-request', edit)
            key('l', control=True)
            until(lambda: (window.get_focus() is browser.address))
            key('r', control=True)
            browser.reload.clicked()  # actual toolbar handler, no direct retry substitute
            tab.retry_button.clicked()  # queued event from the now-hidden Retry
            assert tab.draft == expected == browser.address.get_text()
            assert tab.pending_url == original_url and counts() == (1, 1, 1)
            assert observed('request', '/hidden') == 0
            assert (window.get_focus() is browser.address)
            checkpoint('refresh-kept-draft', tab.discard_button)
            button = tab.discard_button
            button.grab_focus()
            until(lambda: (window.get_focus() is button))
            button.clicked()
            until(lambda: tab.discard_button is None and tab.retry_button.get_mapped())
            assert not tab.editing and not tab.unsent_submission
            assert browser.address.get_text() == original_url and counts() == (1, 1, 1)
            assert observed('request', '/hidden') == 0
            until(lambda: window.get_focus() is browser.address)
            assert not tab.edit_draft_button.get_mapped()
            bounds = browser.address.get_selection_bounds()
            assert bounds[-2:] == (0, len(original_url)) and (len(bounds) == 2 or bool(bounds[0]))
            checkpoint('discarded-no-request', tab.retry_button)
        else:
            checkpoint('connected', tab.retry_button)
        assert browser.manager.is_ephemeral()
        assert all(not item.lost_route and item.error_headline.get_text() == '连接已恢复'
                   and item.discard_button is None and item.retry_button.get_visible()
                   and not item.reconnect.get_visible()
                   and not item.recovery.phase.get_visible() for item in (first, tab))
        # A new context still has to wait for styles. A response, a title
        # and a successful reconnect are not evidence of first paint.
        pending = waiting('styled', via_retry=True)
        finish_style.set()
        until(lambda: pending.retired and not tab.opening and tab.committed and tab.view
              and tab.view.get_sensitive() and not tab.view.is_loading())
        assert tab.safe_restore and tab.url == 'http://' + LANDING + '/styled'
        assert not first.view and not first.opening and first.retry_button.get_visible()
        assert counts() == (1, 2, 2)
        note('offline_two_tab_recovery', attempts=len(session.attempts), automaticGets=0,
             firstTabGets=1, secondTabGets=2)
        if draft:
            assert observed('request', '/hidden') == 0
            # Use an unvisited controlled URL so a previously cached document
            # cannot turn a missing request into an apparent successful Enter.
            assert observed('request', '/source') == 0
            key('l', control=True)
            browser.address.set_text(SOURCE)
            browser.address.emit('activate')
            until(lambda: tab.committed and not tab.opening and tab.view
                  and tab.view.get_sensitive() and not tab.view.is_loading()
                  and tab.url == SOURCE and tab.view.get_title() == 'Starting page')
            assert counts() == (1, 2, 2) and observed('request', '/hidden') == 0
            assert observed('request', '/source') == 1
            assert tab.committed_status == 200 and tab.view.get_mapped()
            note('offline_draft_recovery', width=width, originalRetries=1, explicitNewGets=1,
                 discardedDraftGets=0, automaticGets=0, keyboardHandler=True)


    def printed(fresh, *, title='Awaiting styles', navy=False):
        # Wait for the GTK frame, not just the WebKit callback. On this
        # controlled page the only dark pixels at the top are the heading.
        if (fresh.view.get_title() != title or not fresh.view.get_mapped()
                or fresh.view.get_allocated_width() < 400):
            return False
        x, y = fresh.view.translate_coordinates(window, 0, 0)
        if x < 0 or y < 0 or x + 388 > width or y + 85 > height:
            return False
        area = Gdk.pixbuf_get_from_window(window.get_window(), x, y, 388, 85)
        if area is None:
            return False
        raw, stride, channels = area.get_pixels(), area.get_rowstride(), area.get_n_channels()
        def ink(col, row):
            offset = row * stride + col * channels
            if navy:
                r, g, b = raw[offset:offset + 3]
                return max(r, g) < 60 and 85 < b < 165
            return max(raw[offset:offset+3]) < 65
        return sum(ink(x, y) for y in range(7, 75) for x in range(5, 365)) > 450

    def painted_heading(fresh, name, *, pending_image=False):
        # COMMITTED, a title or the absence of an overlay can precede the
        # first composited frame. Match the controlled document in the
        # WebView's own bounds, including the stylesheet when one is required.
        view, clock = fresh.view, window.get_frame_clock()
        title = 'Awaiting styles' if pending_image else 'Starting page'
        start = time.monotonic()
        frames = 0
        painted = False

        def frame(*_):
            nonlocal frames, painted
            if painted:
                return
            frames += 1
            if (browser.current() is fresh and fresh.view is view and fresh.committed
                    and not fresh.failed and not fresh.opening and view.get_sensitive()
                    and fresh.stack.get_visible_child_name() == 'web'
                    and fresh.url == view.get_uri() and view.is_loading() == pending_image
                    and printed(fresh, title=title, navy=pending_image)):
                capture(name)
                painted = True
            else:
                window.queue_draw()

        signal = clock.connect_after('after-paint', frame)
        try:
            window.queue_draw()
            until(lambda: painted, 8)
        except Exception:
            capture(name + '-unpainted')
            raise
        finally:
            clock.disconnect(signal)
            note('controlled_heading', screenshot=name, painted=painted, frames=frames,
                 pendingImage=pending_image, afterReadyMs=round((time.monotonic() - start) * 1000))
        assert painted and browser.current() is fresh and fresh.view is view

    def settled_content(fresh, name):
        # /hidden contains only the controlled heading on a white body. The
        # old centered hint can coexist with heading pixels for a compositor
        # frame after destroy(). Do not pass on DOM/title/state alone.
        view = fresh.view
        clock = window.get_frame_clock()
        observations = []
        last_sample = {}
        seen = 0
        settled = False

        def frame(*_):
            nonlocal seen, settled, last_sample
            if settled:
                return
            seen += 1
            ready = (browser.current() is fresh and fresh.view is view and fresh.committed
                     and fresh.opening is None and not fresh.failed and not view.is_loading()
                     and view.get_mapped() and view.get_sensitive()
                     and fresh.stack.get_visible_child_name() == 'web')
            parent = view.get_parent()
            # Promotion must preserve this native surface and remove the hint,
            # rather than merely hiding it under a new screenshot.
            only_view = parent is not None and parent.get_children() == [view]
            clean, white, count = False, 0, 0
            if ready and only_view:
                x, y = view.translate_coordinates(window, 0, 0)
                w = min(388, view.get_allocated_width() - 8)
                h = view.get_allocated_height() - 120
                if (w > 0 and h > 0 and 0 <= x + 4 < x + 4 + w <= width
                        and 0 <= y + 100 < y + 100 + h <= height):
                    body = Gdk.pixbuf_get_from_window(window.get_window(), x + 4, y + 100, w, h)
                    if body is not None:
                        raw = body.get_pixels()
                        stride, channels = body.get_rowstride(), body.get_n_channels()
                        for row in range(h):
                            for col in range(w):
                                offset = row * stride + col * channels
                                white += min(raw[offset:offset + 3]) >= 250
                        count = w * h
                        clean = white >= count * .995
            heading = ready and only_view and printed(fresh)
            sample = dict(frame=seen, ready=ready, onlyWebView=only_view,
                          headingVisible=bool(heading), bodyWhitePixels=white, bodyPixels=count)
            last_sample = sample
            if len(observations) < 24:
                observations.append(sample)
            if heading and clean:
                # Capture inside this same verified after-paint callback.
                capture(name)
                settled = True
            else:
                # Request another actual GTK paint, never declare success
                # because a fixed interval elapsed.
                window.queue_draw()

        watch = clock.connect_after('after-paint', frame)
        try:
            window.queue_draw()
            until(lambda: settled, 8)
        except Exception:
            capture(name + '-unsettled')
            raise
        finally:
            clock.disconnect(watch)
            note('settled_content_frame', screenshot=name, settled=settled,
                 frames=seen, observations=observations, lastSample=last_sample)
        assert settled and fresh.view is view and not fresh.opening

    def lighter(overlay):
        assert not tab.slow_action and tab.transfers.ended < tab.transfers.total
        original_context, original_view = browser.context, tab.view
        until(lambda: tab.slow_action and tab.slow_action.open_lite.get_mapped()
              and tab.slow_action.open_lite.get_allocated_width() > 1, 32)
        assert tab.opening and not overlay.retired and not observed('peer_closed', '/hidden.css')
        assert observed('request', '/hidden') == 1
        button = tab.slow_action.open_lite
        x, y = button.translate_coordinates(window, 0, 0)
        assert 0 <= x < x + button.get_allocated_width() <= width
        assert 0 <= y < y + button.get_allocated_height() <= height
        assert window.get_size() == (width, height)
        capture('slow-assets')
        button.clicked()
        fresh = browser.current()
        assert fresh is not tab and fresh.reduced
        until(lambda: observed('peer_closed', '/hidden.css') and fresh.committed and not fresh.opening
              and fresh.view.get_sensitive() and not fresh.view.is_loading(), 22)
        assert observed('request', '/hidden.css') == 1 and observed('request', '/hidden') == 2
        assert fresh.url == 'http://' + LANDING + '/hidden' and fresh.committed_status == 200
        assert not fresh.failed and fresh.safe_restore and tab.home and not tab.view
        assert not fresh.view.get_settings().get_property('enable-webrtc')
        assert fresh.view.get_context() == original_context and fresh.view != original_view
        assert browser.private and browser.route == mode and browser.manager.is_ephemeral()
        assert fresh.reduced_bar.get_mapped() and fresh.reduced_route == mode and not tab.slow_action
        until(lambda: fresh.reduced_bar.restore.get_allocated_width() > 1)
        settled_content(fresh, 'reduced-page')
        fresh.reduced_bar.restore.clicked()
        assert not fresh.reduced_bar and not fresh.reduced and not fresh.view.is_loading()
        assert observed('request', '/hidden.css') == 1 and observed('request', '/hidden') == 2
        # Refresh is a separate user operation. Styles must be requested anew.
        browser.reload_stop()
        until(lambda: observed('request', '/hidden.css') == 2)
        assert observed('request', '/hidden') == 3 and not fresh.failed
        browser.reload_stop(stop_only=True)
        until(lambda: observed('peer_closed', '/hidden.css') == 2)
        note('manual_reduced_reopen', mode=mode, width=width, originalRequests=1,
             reducedRequests=1, blockedStyleRequests=0, fullRefreshRequests=1)

    def empty_reduced():
        # Exercise the same menu handler and filter compilation as a normal
        # session, on this test's loopback-only GTK/WebKit display.
        initial = browser.current()
        context = browser.context
        assert initial.home and not initial.view and browser.asset_rules is None
        assert observed('request', '/hidden') == observed('request', '/hidden.css') == 0
        if home_light:
            uri = 'http://' + LANDING + '/hidden'
            original_default = browser.search.default()
            initial.temporary_engine = 'google'
            initial.home_field.set_text('controlled query not submitted')
            browser.address.set_text(uri + '#first-draft')
            browser._sync()
            choice = initial.home_light
            until(lambda: choice.get_mapped() and choice.get_sensitive())
            x, y = choice.translate_coordinates(window, 0, 0)
            assert 0 <= x < x + choice.get_allocated_width() <= width
            assert 0 <= y < y + choice.get_allocated_height() <= height
            choice.grab_focus()
            until(lambda: window.get_focus() is choice)
            choice.set_active(True)
            pending_checked = initial.home_light_pending is not None
            browser.address.set_text(uri + '#latest-draft')
            if pending_checked:
                browser.address.emit('activate')
                assert observed('request', '/hidden') == 0
            until(lambda: initial.reduced is not None and initial.reduced_bar.restore.get_allocated_width() > 1)
            fresh = browser.current()
            assert fresh is initial and len(browser.tabs) == 1 and fresh.view is None
            assert initial.draft == uri + '#latest-draft' and initial.editing
            assert initial.temporary_engine == 'google' and browser.search.default() == original_default
            assert initial.home_field.get_text() == 'controlled query not submitted'
            assert not choice.get_mapped() and observed('request', '/hidden') == 0
            until(lambda: window.get_focus() is initial.home_field)
        else:
            results = []
            saved = browser._popup_menu
            try:
                browser._popup_menu = lambda _button, rows: results.extend(rows)
                browser._menu(None)
            finally:
                browser._popup_menu = saved
            open_blank, = (action for name, action in results if '轻量标签' in name)
            open_blank()
            until(lambda: browser.current() is not initial and browser.current().reduced is not None
                  and browser.current().reduced_bar.restore.get_allocated_width() > 1)
            fresh = browser.current()
            assert fresh.home and fresh.view is None and initial.view is None and initial.reduced is None
        assert browser.private and browser.route == mode and browser.manager.is_ephemeral()
        assert observed('request', '/hidden') == observed('request', '/hidden.css') == 0
        assert fresh.reduced_route == mode
        assert fresh.reduced_bar.get_mapped() and window.get_size() == (width, height)
        capture('empty-light-tab')
        uri = 'http://' + LANDING + '/hidden'
        browser.address.set_text(uri)
        browser.address.emit('activate')
        until(lambda: fresh.committed and not fresh.opening and fresh.view.get_mapped()
              and fresh.view.get_sensitive() and not fresh.view.is_loading(), 22)
        assert fresh.url == uri and fresh.committed_status == 200 and not fresh.failed
        assert fresh.view.get_context() == context and not fresh.view.get_settings().get_property('enable-webrtc')
        assert observed('request', '/hidden') == 1 and not observed('request', '/hidden.css')
        settled_content(fresh, 'empty-light-content')
        fresh.reduced_bar.restore.clicked()
        assert not fresh.reduced and not fresh.reduced_bar and not fresh.view.is_loading()
        assert observed('request', '/hidden') == 1
        comparison = browser.new_tab() if home_light else initial
        browser._select_tab(comparison)
        assert browser.current() is comparison and not comparison.view and not comparison.reduced
        browser._load(comparison, uri)
        until(lambda: observed('request', '/hidden.css') == 1, 12)
        assert observed('request', '/hidden') == 2
        browser.reload_stop(stop_only=True)
        until(lambda: observed('peer_closed', '/hidden.css') == 1)
        note('home_reduced_tab' if home_light else 'blank_reduced_tab',
             mode=mode, width=width, sameTab=home_light, automaticRequests=0,
             reducedRequests=1, blockedStyleRequests=0, originalStyleRequests=1)

    def manual_stop(overlay):
        began = tab.transfers.began
        view = tab.view
        overlay.reveal.clicked()
        until(lambda: tab.link_hint and tab.link_hint.row and tab.link_hint.row.get_mapped()
              and tab.link_hint.seconds >= 1)
        hint = tab.link_hint
        assert tab.opening is None and overlay.retired and view.get_sensitive()
        assert tab.view is view and tab.stack.get_visible_child_name() == 'web'
        assert hint.manual and hint.since == began and hint.ended is None
        assert f'{hint.seconds} 秒' in hint.label.get_text()
        assert '等待 1 项资源' in hint.label.get_text() and hint.stop.get_mapped()
        assert not hint.home.get_mapped() and not observed('peer_closed', '/hidden.css')
        capture('manual-waiting')
        event = SimpleNamespace(keyval=Gdk.keyval_from_name('Escape'), state=0)
        assert browser._key(window, event)
        until(lambda: observed('peer_closed', '/hidden.css') and not view.is_loading()
              and hint.home.get_mapped() and hint.home.get_allocated_width() > 1)
        assert tab.stopped and tab.link_hint is hint and hint.ended is not None
        assert '已停止' in hint.label.get_text() and hint.seconds == int(hint.ended - began)
        assert not hint.stop.get_mapped() and not hint.spinner.get_mapped()
        assert hint.home.get_sensitive() and hint.home.get_label() == '返回新标签页'
        x, y = hint.home.translate_coordinates(window, 0, 0)
        assert 0 <= x < x + hint.home.get_allocated_width() <= width
        assert 0 <= y < y + hint.home.get_allocated_height() <= height
        assert window.get_size() == (width, height)
        capture('manual-stopped')
        hint.home.clicked()
        until(lambda: tab.home and tab.stack.get_visible_child_name() == 'home'
              and tab.stack.get_visible_child().get_mapped())
        assert tab.link_hint is None and tab.opening is None and tab.private_wait is None
        assert browser.current() is tab and not view.is_loading()
        assert tab.label.get_text() == '新标签页'
        assert observed('request', '/hidden') == observed('request', '/hidden.css') == 1
        note('manual_reveal_esc_return', width=width, seconds=hint.seconds)

    def first_enter():
        assert browser.context is None and tab.home and not tab.view
        key('l', control=True)
        browser.address.set_text(SOURCE)
        browser.address.emit('activate')
        assert tab.unsent_submission and tab.editing and tab.draft == SOURCE
        assert not observed('request', '/source')
        # The old six-second transient notice can expire before route readiness.
        browser.notice_until = 0
        browser._poll()
        assert '未发送' in browser.status.get_text() and browser._draft_action is None
        session.restore()
        session.text = '受控测试连接就绪'
        until(lambda: browser.context is not None and browser._draft_action)
        button = browser._draft_action[0]
        until(lambda: button.get_mapped() and button.get_allocated_width() > 1)
        assert button.get_label() == '前往' and '前往' in browser.status.get_text()
        assert browser.address.get_text() == SOURCE and not tab.view
        assert SOURCE not in browser.status.get_text()
        assert window.get_size() == (width, height)
        for widget in (browser.address, button, browser.engine):
            x, y = widget.translate_coordinates(window, 0, 0)
            assert 0 <= x < x + widget.get_allocated_width() <= width
            assert 0 <= y < y + widget.get_allocated_height() <= height
        capture('first-draft-ready')
        key('t', control=True)
        until(lambda: tab is not browser.current() and not browser._draft_action)
        assert browser.address.get_text() == '' and not observed('request', '/source')
        key('1', control=True)
        until(lambda: tab is browser.current() and browser._draft_action)
        active_button = browser._draft_action[0]
        assert button is not active_button and not observed('request', '/source')
        active_button.clicked()
        until(lambda: tab.committed and not tab.opening and tab.view and tab.view.get_sensitive()
              and tab.view.get_title() == 'Starting page' and not tab.view.is_loading())
        assert observed('request', '/source') == 1 and not tab.unsent_submission
        assert not browser._draft_action and not tab.failed and browser.manager.is_ephemeral()
        painted_heading(tab, 'first-draft-open')
        assert observed('request', '/source') == 1
        note('explicit_first_enter_after_ready', mode=mode, width=width,
             autoRequests=0, requestedOnce=True, retainedAcrossTabSwitch=True)

    style_snapshot.set()
    try:
        if early:
            first_enter()
            return
        if resources:
            resource_status()
            return
        if blank or home_light:
            empty_reduced()
            return
        if recovery:
            first = tab
            finish_jump.set()
            browser._load(first, 'http://' + LANDING + '/visible')
            until(lambda: first.committed and not first.opening and first.view and first.safe_restore
                  and first.view.get_sensitive() and not first.view.is_loading())
            tab = browser.new_tab()
            assert browser.current() is tab and tab is not first
        if image_wait:
            resource_status_snapshot.set()
        overlay = waiting('styled')
        if rewrite:
            # Use the controlled stylesheet to keep a real client-side
            # history update ahead of first paint. No new HTTP response.
            candidate = tab.view
            target = 'http://' + LANDING + '/history-state?lang=zh'
            done = []
            def rewritten(view, result, *_):
                done.append(view.evaluate_javascript_finish(result).to_boolean())
            candidate.evaluate_javascript(
                "history.replaceState(null,'','/history-state?lang=zh');true",
                -1, None, None, None, rewritten, None)
            until(lambda: done and candidate.get_uri() == target)
            assert done == [True] and tab.opening and not candidate.get_sensitive()
            assert tab.pending_url == target and tab.pending_method == ''
            if image_wait:
                until(lambda: observed('request', '/pending.png') == 1)
            finish_style.set()
            if not image_wait:
                until(lambda: overlay.finished and not candidate.is_loading())
            until(lambda: not tab.opening and tab.committed and tab.view is candidate
                  and candidate.get_sensitive() and tab.url == target)
            assert overlay.retired and tab.committed_status == 0 and not tab.safe_restore
            assert not tab.committed_response_url and not tab.pending_url
            assert observed('request','/styled') == observed('request','/style.css') == 1
            assert not observed('request','/history-state?lang=zh')
            if image_wait:
                # Main bytes and first contentful paint arrived, FINISHED did not.
                assert candidate.is_loading() and not overlay.finished
                assert tab.transfers.main_ended and not tab.transfers.main_failed
                assert not observed('peer_closed', '/pending.png')
                painted_heading(tab, 'history-state-visible-during-image', pending_image=True)
                assert candidate.is_loading() and not observed('peer_closed', '/pending.png')
                key('Escape')
                until(lambda: tab.stopped and observed('peer_closed', '/pending.png') == 1)
                assert candidate.get_uri() == target and not tab.safe_restore
                assert observed('request', '/styled') == observed('request', '/pending.png') == 1
                assert not observed('request', '/history-state?lang=zh')
                note('rewritten_address_visible_before_image', mode=mode, width=width,
                     documentGets=1, historyGets=0, assetCancelled=True, reusedHttpStatus=False)
                return
            capture('single-response-history-state')
            note('same_document_address_rewrite_visible', mode=mode, width=width,
                 documentGets=1, historyGets=0, reusedHttpStatus=False)
            return
        if background:
            # Keep the first tab behind a real stylesheet request. Let the
            # response finish while a second tab owns the window and draft.
            candidate = tab.view
            key('t', control=True)
            until(lambda: browser.current() is not tab and not candidate.get_mapped())
            other = browser.current()
            key('l', control=True)
            until(lambda: window.get_focus() is browser.address)
            browser.address.set_text('还没提交的搜索')
            until(lambda: other.editing)
            finish_style.set()
            until(lambda: overlay.finished and not candidate.is_loading())
            assert tab.view is candidate and not candidate.get_sensitive() and not overlay.retired
            assert browser.current() is other and other.view is None
            assert browser.address.get_text() == '还没提交的搜索'
            key('1', control=True)
            until(lambda: browser.current() is tab and candidate.get_mapped() and
                  tab.view is candidate and not tab.opening and tab.committed and candidate.get_sensitive())
            assert overlay.retired and not candidate.is_loading()
            capture('resumed-document')
            key('2', control=True)
            until(lambda: browser.current() is other and browser.address.get_text() == '还没提交的搜索')
            assert other.view is None and browser._ready()
            assert observed('request', '/styled') == observed('request', '/style.css') == 1
            note('hidden_response_revealed_once', mode=mode, width=width, mainGets=1, cssGets=1)
            return
        check = watch_exposure() if surface else None
        finish_style.set()
        until(lambda: overlay.retired and not tab.opening and tab.committed
              and tab.view.get_sensitive() and not tab.view.is_loading())
        note('first_paint_after_blocker', width=width, height=height)
        assert observed('request', '/styled') == 1
        if check:
            check()
        capture('ready')
        if recovery:
            two_tabs(first)
            return
        browser.new_tab()
        tab = browser.current()
        overlay = waiting('hidden')
        if reduced:
            lighter(overlay)
            return
        if manual:
            manual_stop(overlay)
            return
        stop = next(v for v in overlay.hint.get_children()[-1].get_children()
                    if v.get_label() == '停止')
        assert stop.get_sensitive() and stop.get_mapped()
        stop.clicked()
        until(lambda: tab.opening is None and observed('peer_closed', '/hidden.css'))
        assert tab.home and not tab.committed and not tab.view and not tab.transfers
        assert observed('request', '/hidden') == observed('request', '/hidden.css') == 1
        note('first_load_stopped', width=width)
    finally:
        finish_style.set()
        browser.window.close()
        until(lambda: browser.destroying)


if __name__ == '__main__':
    assert __debug__ and os.getuid() != 0 and os.getenv('YNX_TEMPORARY_DISPLAY') == '1'
    assert [name for _, name in socket.if_nameindex()] == ['lo']
    assert Path.home().resolve().parent.is_relative_to(Path('/tmp'))
    assert sys.argv[1:] in (['results'], ['results', '--manual-reveal'], ['results', '--reduced'],
                            ['results', '--recovery'], ['results', '--recovery-draft'], ['results', '--surface'], ['results', '--light-blank'],
                            ['results', '--light-blank', '--tor'], ['results', '--reduced', '--tor'],
                            ['results', '--home-light'], ['results', '--home-light', '--tor'],
                            ['results', '--resource-status'], ['results', '--resource-status', '--tor'],
                            ['results', '--background'], ['results', '--background', '--tor'],
                            ['results', '--history-state'], ['results', '--history-state', '--tor'],
                            ['results', '--early-enter'], ['results', '--early-enter', '--tor'],
                            ['results', '--history-state-asset'], ['results', '--history-state-asset', '--tor'])
    out = Path('results')
    out.mkdir(mode=0o700)
    old = sys.excepthook

    def trap(t, v, tb):
        faults.append(v)
        old(t, v, tb)

    sys.excepthook = trap
    socketserver.ThreadingTCPServer.allow_reuse_address = True
    with socketserver.ThreadingTCPServer(('127.0.0.1', 19050), Proxy) as server:
        server.daemon_threads = True
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            exercise(out, manual='--manual-reveal' in sys.argv[2:], reduced='--reduced' in sys.argv[2:],
                     recovery=any(flag in sys.argv[2:] for flag in ('--recovery', '--recovery-draft')),
                     draft='--recovery-draft' in sys.argv[2:], surface='--surface' in sys.argv[2:],
                     blank='--light-blank' in sys.argv[2:], home_light='--home-light' in sys.argv[2:],
                     resources='--resource-status' in sys.argv[2:], background='--background' in sys.argv[2:],
                     rewrite=any(x in sys.argv[2:] for x in ('--history-state', '--history-state-asset')),
                     image_wait='--history-state-asset' in sys.argv[2:],
                     early='--early-enter' in sys.argv[2:], mode='tor' if '--tor' in sys.argv[2:] else 'nym')
        finally:
            server.shutdown()
    if faults:
        raise faults[0]
