"""Offline event regression for the tab popover. GTK rendering is checked in gtk_layout."""
import importlib.util
from pathlib import Path
import sys
from types import SimpleNamespace as NS
import unittest


spec = importlib.util.spec_from_file_location('ynx_tab_picker', Path(__file__).resolve().parents[1] / 'browser.py')
ui = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = ui
spec.loader.exec_module(ui)


class Widget:
    """Small signal/selection model. No display, WebKit, controller or network."""
    def __init__(self, label='', **kwargs):
        self.text, self.children, self.handlers = label, [], {}
        self.styles, self.visible, self.focus_count = set(), False, 0
        self.sort = self.selected = None
        self.value = 0

    def connect(self, name, callback):
        self.handlers.setdefault(name, []).append(callback)

    def emit(self, name, *args):
        for callback in self.handlers.get(name, []):
            callback(self, *args)

    def get_children(self):
        return list(self.children)

    def add(self, child, *_):
        self.children.append(child)
        self.invalidate_sort()

    pack_start = pack_end = add

    def remove(self, child):
        self.children.remove(child)
        if child is self.selected:
            self.select_row(None)

    def set_sort_func(self, function):
        self.sort = function

    def invalidate_sort(self):
        if self.sort:
            from functools import cmp_to_key
            self.children.sort(key=cmp_to_key(self.sort))

    def select_row(self, row):
        self.selected = row
        self.emit('row-selected', row)

    def set_text(self, text):
        self.text = text
        self.emit('changed')

    def show_all(self):
        self.visible = True
        for child in self.children:
            child.show_all()

    def get_selected_row(self): return self.selected
    def get_child(self): return self.children[0]
    def get_style_context(self): return self
    def get_accessible(self): return self
    def get_vadjustment(self): return self
    def add_class(self, name): self.styles.add(name)
    def remove_class(self, name): self.styles.discard(name)
    def get_text(self): return self.text
    def set_visible(self, value): self.visible = value
    def get_visible(self): return self.visible
    def get_value(self): return self.value
    def set_value(self, value): self.value = value
    def get_allocation(self): return NS(y=0, height=25)
    def clamp_page(self, *_): pass
    def grab_focus(self): self.focus_count += 1
    def destroy(self): self.emit('destroy')
    def ignore(self, *args): pass
    set_name = set_position = set_size_request = set_border_width = ignore
    set_selection_mode = set_width_chars = set_max_width_chars = set_margin_top = ignore
    set_ellipsize = set_visible_child_name = set_tooltip_text = child_set_property = ignore
    set_input_hints = set_placeholder_text = set_max_length = ignore


class LiveTabPicker(unittest.TestCase):
    def setUp(self):
        self.b = b = ui.Browser.__new__(ui.Browser)
        b.route, b.private = 'nym', True
        b.destroying = b.revoking = b.restoring = False
        b.Gtk = NS(Box=Widget, Label=Widget, ListBox=Widget, ListBoxRow=Widget, SearchEntry=Widget,
                   Orientation=NS(VERTICAL=1), SelectionMode=NS(SINGLE=1), PositionType=NS(BOTTOM=1),
                   Popover=NS(new=lambda anchor: Widget()), InputHints=NS(NO_SPELLCHECK=1, NO_EMOJI=2))
        b.Gdk = NS(keyval_name=lambda key: key, ModifierType=NS(CONTROL_MASK=1, SHIFT_MASK=2,
                   MOD1_MASK=4, SUPER_MASK=8, META_MASK=16))
        self.pending = []
        b.GLib = NS(idle_add=lambda callback, *args: self.pending.append((callback, args)))
        b.status, b.address, b.tab_selector = Widget(), Widget(), Widget()
        b._persist = b._sync = lambda: False
        b._reveal_tab = lambda tab: False
        b._picker_scroller = lambda height: Widget()
        self.first = ui.Tab(object(), Widget(), Widget(), home=False, committed=True,
                            url='https://www.iana.org/a?private=old', title='Protocol')
        self.loading = ui.Tab(object(), Widget(), Widget(), home=False, draft='draft-only',
                              pending_url='https://not-presented.invalid/request')
        self.view = self.loading.view = NS(get_uri=lambda: 'https://example.org/a?private=value',
            get_title=lambda: 'Example Domain', is_loading=lambda: False, stop_loading=lambda: None,
            destroy=lambda: None, grab_focus=lambda: None)
        b.tabs = [self.first, self.loading]
        self.index = 1
        def switch(index):
            b._switch(b.notebook, b.tabs[index].page, index)
            self.index = index  # GTK switch-page runs before the current index changes.
        b.notebook = NS(get_current_page=lambda: self.index, set_current_page=switch,
                        remove_page=lambda _: switch(0))
        self.open_picker()

    def open_picker(self):
        self.b._key(None, NS(keyval='A', state=3))
        self.picker = self.b._picker
        _, self.entry, self.scroller, self.empty = self.picker.get_child().get_children()
        self.rows = self.scroller.get_child()

    def flush(self):
        callbacks, self.pending = self.pending, []
        for callback, args in callbacks:
            self.assertFalse(callback(*args))
        self.assertFalse(self.pending, 'picker work must not reschedule itself')

    def visible(self):
        return [r.tab for r in self.rows.get_children() if r.get_visible()]

    def test_presented_private_page_updates_existing_row_without_reset(self):
        before, row = self.rows.get_children()
        self.assertEqual(row.summary, ('新标签页', ''))
        self.scroller.set_value(58)
        self.b.controller, self.b.context = NS(ready=lambda: True), object()
        uri = self.view.get_uri()
        page = ui.PrivatePresentation(committed=True, uri=uri, response_url=uri, method='GET', status=200)
        opening = self.loading.opening = ui.PrivateNavigation(uri, None, 15, admitted=True,
                                                               handoff_complete=True, presentation=page)
        self.b._title(self.loading)
        self.assertFalse(self.pending)  # not presented yet
        self.b._present_private(self.loading, self.view, opening, page, confirmed=True)
        self.assertTrue(self.loading.committed and page.retired)
        self.b._title(self.loading)
        self.assertEqual(len(self.pending), 1)
        self.flush()
        self.assertEqual(row.summary, ('Example Domain', 'example.org'))
        self.assertEqual((row.caption.text, row.site.text), row.summary)
        self.assertIn('active-match', before.get_child().styles)
        self.assertNotIn('active-match', row.get_child().styles)
        self.assertTrue(row.site.get_visible())
        self.assertIs(self.rows.get_children()[1], row)
        self.assertIs(self.rows.get_selected_row(), before)
        self.assertEqual((self.entry.focus_count, self.scroller.value), (1, 58))
        self.assertIs(self.picker, self.b._picker)

    def test_filter_tracks_background_commit_title_and_uri_but_never_drafts(self):
        self.b.notebook.set_current_page(0)
        self.flush()
        self.entry.set_text('ＥＸＡＭＰＬＥ')
        self.assertEqual(self.visible(), [])
        self.b._commit_document(self.view, self.loading)
        self.flush()
        self.assertEqual(self.visible(), [self.loading])
        self.assertEqual(self.rows.get_selected_row().summary, ('example.org', 'example.org'))
        self.entry.set_text('Domain')
        self.assertTrue(self.empty.get_visible())
        self.b._title(self.loading)
        self.flush()
        self.assertEqual(self.visible(), [self.loading])
        self.view.get_title = lambda: 'Revised'
        self.b._title(self.loading)
        self.flush()
        self.assertEqual(self.visible(), [])
        self.entry.set_text('revised example')
        self.assertEqual(self.visible(), [self.loading])
        self.view.get_uri = lambda: 'https://iana.org/other?private=old'
        self.b._uri(self.loading)
        self.flush()
        self.assertEqual(self.visible(), [])
        for term in ('private', 'draft-only', 'not-presented', 'another-window-only'):
            self.entry.set_text(term)
            self.assertEqual(self.visible(), [])

    def test_provisional_title_and_other_window_do_not_enter_this_picker(self):
        other = ui.Browser.__new__(ui.Browser)
        other.route, other.private = 'standard', False
        other.tabs = [ui.Tab(object(), Widget(), Widget(), home=False, committed=True,
                            url='https://foreign.invalid', view=NS(get_title=lambda: 'another-window-only'))]
        other._title(other.tabs[0])
        self.loading.opening = object()
        self.b._title(self.loading)
        self.assertFalse(self.pending)
        for term in ('another-window-only', 'foreign.invalid', 'example', 'not-presented'):
            self.entry.set_text(term)
            self.assertEqual(self.visible(), [])

    def test_enter_during_title_change_never_substitutes_a_new_match(self):
        self.b._commit_document(self.view, self.loading)
        self.b._title(self.loading)
        self.flush()
        self.entry.set_text('example')
        self.assertIs(self.rows.get_selected_row().tab, self.loading)
        self.view.get_uri = lambda: 'https://replacement.invalid/'
        self.b._commit_document(self.view, self.loading)
        self.first.title = 'Other example'
        self.entry.emit('activate')
        self.assertIs(self.b._picker, self.picker)
        self.assertIs(self.b.current(), self.loading)
        self.assertIs(self.rows.get_selected_row().tab, self.first)
        self.flush()
        self.entry.emit('activate')
        self.assertIs(self.b.current(), self.first)
        self.assertIsNone(self.b._picker)

    def test_selection_order_and_close_keep_live_keyboard_picker(self):
        self.entry.emit('key-press-event', NS(keyval='Down'))
        chosen = self.rows.get_selected_row()
        self.assertIs(chosen.tab, self.loading)
        self.b.tabs.reverse()
        self.b.notebook.set_current_page(1)
        self.flush()
        self.assertEqual(self.visible(), self.b.tabs)
        self.assertEqual([row.ordinal.text for row in self.rows.get_children()], ['1', '2'])
        self.assertEqual([row.here.get_visible() for row in self.rows.get_children()], [False, True])
        self.assertIs(self.rows.get_selected_row(), chosen)
        self.assertTrue(self.b._key(None, NS(keyval='w', state=1)))
        self.flush()
        self.assertIs(self.picker, self.b._picker)
        self.assertEqual(self.visible(), [self.loading])
        self.assertIs(self.rows.get_selected_row(), chosen)
        self.assertEqual(self.entry.focus_count, 1)

    def test_closing_selected_row_and_retired_callbacks_cannot_activate_a_different_page(self):
        previous = self.rows.get_selected_row()
        self.b.close_tab(self.first)
        self.rows.emit('row-activated', previous)
        self.assertIs(self.picker, self.b._picker)
        self.flush()
        self.assertIs(self.rows.get_selected_row().tab, self.loading)
        self.b._commit_document(self.view, self.loading)
        self.b._title(self.loading)
        old = self.entry
        self.b._close_picker()
        self.open_picker()
        old.emit('activate')
        old.emit('stop-search')
        self.flush()
        self.assertIs(self.picker, self.b._picker)
        self.assertEqual(self.rows.get_selected_row().summary, ('Example Domain', 'example.org'))


if __name__ == '__main__':
    unittest.main()
