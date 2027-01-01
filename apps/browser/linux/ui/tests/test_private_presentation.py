"""Presentation policy tests; widgets, JSC and events are offline substitutes.

The actual GTK mapped-overlay/FCP capability is independently recorded by the
VM owner. These tests do not load websites, run GTK or inspect any page data.
"""
import importlib.util
import json
from pathlib import Path
import sys
import types
import unittest

spec=importlib.util.spec_from_file_location('ynx_wait_fixture',Path(__file__).with_name('test_private_navigation_wait.py'))
fixture=importlib.util.module_from_spec(spec);sys.modules[spec.name]=fixture;spec.loader.exec_module(fixture)
ui=fixture.ui


class Widget(fixture.Widget):
    def __init__(self, **kwargs):
        super().__init__(); self.parent=None; self.children=[]; self.destroyed=0; self.sensitive=True
        self.styles=[]; self.callback=None; self.visible=True
    def get_parent(self): return self.parent
    def get_sensitive(self): return self.sensitive
    def get_style_context(self): return types.SimpleNamespace(add_class=lambda name:self.styles.append(name))
    def set_halign(self, value): self.halign = value
    def set_valign(self, value): self.valign = value
    def set_line_wrap(self, value): self.wrap = value
    def set_width_chars(self, value): self.width_chars = value
    def set_ellipsize(self, value): self.ellipsize = value
    def set_max_width_chars(self, value): pass
    def set_no_show_all(self, value): self.no_show_all=value
    def add(self, child): self.children.append(child);child.parent=self
    def add_overlay(self, child): self.add(child)
    def add_named(self, child, name): self.add(child);child.name=name
    def child_set_property(self, child, prop, value):
        assert child.parent is self and prop == 'name'
        child.name=value
    def pack_start(self, child, *args): self.add(child)
    def set_overlay_pass_through(self, child, value): child.pass_through=value
    def remove(self, child): self.children.remove(child);child.parent=None
    def show_all(self):
        self.visible=True
        for child in self.children:
            if not getattr(child,'no_show_all',False):child.show_all()
    def start(self): pass
    def destroy(self):
        self.destroyed+=1
        for child in list(self.children):child.destroy()
        if self.parent is not None:self.parent.remove(self)


class View(fixture.View):
    def __init__(self, uri):
        super().__init__(uri);self.parent=None;self.sensitive=True;self.calls=[];self.title='Owned document'
    def get_parent(self): return self.parent
    def get_sensitive(self): return self.sensitive
    def get_mapped(self): return True
    def set_sensitive(self, value): self.sensitive=value
    def set_halign(self, value): pass
    def set_valign(self, value): pass
    def show_all(self): pass
    def get_title(self): return self.title
    def destroy(self):
        super().destroy()
        if self.parent is not None:self.parent.remove(self)
    def evaluate_javascript(self, script, length, world, source, cancel, callback, data):
        self.calls.append((script,world,callback))
    def evaluate_javascript_finish(self, result):
        if isinstance(result,Exception):raise result
        return types.SimpleNamespace(is_string=lambda:True,to_string=lambda:json.dumps(result))
    def respond(self, painted, available=True, index=0):
        callback=self.calls[index][2]
        callback(self,{'available':available,'painted':painted})


class PresentationTests(unittest.TestCase):
    def browser(self, previous=True):
        browser,tab,_,_=fixture.TimeoutUITests().browser()
        old=View('https://old.example/form') if previous else None
        view=View('https://next.example/page')
        tab.stack=Widget();tab.first_host=Widget();tab.view=view;tab.loading_label=Widget()
        tab.url=old.uri if old else '';tab.committed=bool(old)
        tab.pending_url=view.uri;tab.response_method='GET';tab.response_url=view.uri;tab.response_status=200
        tab.opening=ui.PrivateNavigation(view.uri,old,15,admitted=True)
        tab.private_wait=types.SimpleNamespace(opening=tab.opening,view=view,started=0,response_at=None,warned=False)
        if old:tab.stack.add_named(old,'web')
        tab.stack.add_named(view,'opening')
        browser.Gtk=types.SimpleNamespace(Overlay=Widget,Box=Widget,Label=Widget,Spinner=Widget,
            Align=types.SimpleNamespace(FILL=1,CENTER=2,START=3,END=4),Orientation=types.SimpleNamespace(VERTICAL=1))
        def button(text,callback,*args):
            value=Widget();value.text=text;value.callback=callback;return value
        browser._button=button
        if hasattr(browser,'_mount_private_presentation'):
            browser._mount_private_presentation(tab,view,tab.opening)
        return browser,tab,view,old

    def commit(self,browser,tab,view): browser._load_changed(view,2,tab)

    def test_commit_without_paint_keeps_previous_identity(self):
        browser,tab,view,old=self.browser()
        self.commit(browser,tab,view)
        hint=tab.opening.presentation.hint
        self.assertEqual((hint.halign,hint.valign),(browser.Gtk.Align.START,browser.Gtk.Align.END))
        self.assertEqual(old.destroyed,0,'COMMITTED must not discard the last presented page')
        self.assertEqual(tab.url,'https://old.example/form')
        self.assertIsNotNone(tab.opening)
        self.assertIsNone(tab.private_wait)

    def test_real_widgets_are_mapped_but_neither_old_nor_candidate_accepts_input(self):
        browser,tab,view,old=self.browser()
        stage=tab.opening.presentation.stage
        self.assertIs(view.parent,stage);self.assertIs(old.parent,stage)
        self.assertFalse(old.sensitive);self.assertFalse(view.sensitive)
        self.assertEqual(tab.stack.visible,'presentation')
        self.assertFalse(tab.opening.presentation.reveal.visible)

    def test_only_positive_fcp_presents_new_origin_and_releases_previous(self):
        browser,tab,view,old=self.browser();self.commit(browser,tab,view)
        script,world,_=view.calls[0]
        self.assertEqual(world,ui.PAINT_WORLD)
        self.assertNotIn('document.',script);self.assertNotIn('cookie',script)
        view.respond(True)
        self.assertIsNone(tab.opening);self.assertEqual(old.destroyed,1)
        self.assertEqual(tab.url,view.uri);self.assertEqual(tab.title,'Owned document')
        self.assertTrue(view.sensitive)
        self.assertIs(view.parent.parent,tab.stack)
        self.assertEqual((view.parent.name,view.parent.children),('web',[view]))
        self.assertEqual(tab.committed_status,200)

    def test_promoted_surface_survives_cancel_and_only_one_layer_survives_replacement(self):
        browser,tab,first,old=self.browser()
        pending=tab.opening.presentation
        self.commit(browser,tab,first)
        first.respond(True)
        frame=first.parent
        self.assertIs(frame,pending.stage)
        self.assertEqual((pending.hint.destroyed,old.destroyed),(1,1))
        for cancel in (True,False):
            view=tab.view=View('https://second.example/')
            tab.stack.add_named(view,'opening')
            tab.pending_url=tab.response_url=view.uri
            tab.opening=ui.PrivateNavigation(view.uri,first,16,admitted=True)
            browser._mount_private_presentation(tab,view,tab.opening)
            self.assertIs(first.parent,frame)
            self.assertIs(frame.parent,tab.opening.presentation.stage)
            self.commit(browser,tab,view)
            if cancel:
                browser._discard_opening(tab)
                view.respond(True)
                self.assertIs(tab.view,first)
                self.assertIs(first.parent,frame)
                self.assertIs(frame.parent,tab.stack)
                self.assertTrue(first.sensitive)
                self.assertEqual((view.destroyed,frame.destroyed,first.destroyed),(1,0,0))
            else:
                view.respond(True)
                self.assertEqual((frame.destroyed,first.destroyed),(1,1))
                self.assertEqual(tab.stack.children,[view.parent])
                self.assertEqual(view.parent.children,[view])

    def test_no_presentation_reads_in_background_select_checks_immediately(self):
        for route in ('nym','tor'):
            with self.subTest(route=route):
                browser,tab,view,old=self.browser()
                browser.route=route
                selected=[None]
                browser.current=lambda:selected[0]
                pending=[]
                browser.GLib=types.SimpleNamespace(idle_add=lambda fn,*args:pending.append((fn,args)))
                browser._tabs_changed=browser._persist=browser._sync=lambda:False
                browser._reveal_tab=lambda t:False
                self.commit(browser,tab,view)
                for i in range(20):
                    browser._request_private_paint(tab,view,tab.opening,ui.time.monotonic()+i)
                    if view.calls and tab.opening.presentation.checking:
                        view.respond(False,index=-1)
                view.loading=False
                browser._load_changed(view,3,tab)
                self.assertEqual(len(view.calls),0,'hidden tab continued polling its isolated script world')
                self.assertIsNotNone(tab.opening)
                self.assertFalse(view.sensitive)
                self.assertEqual(old.destroyed,0)
                # GTK delivers switch-page before notebook.current_page catches up.
                browser._switch(None,tab.page,0)
                selected[0]=tab
                for fn,args in pending:fn(*args)
                self.assertEqual(len(view.calls),1)
                self.assertEqual(old.destroyed,0)
                view.respond(True)
                self.assertIsNone(tab.opening)
                self.assertEqual(old.destroyed,1)
                self.assertTrue(view.sensitive)

    def test_finished_after_slow_resource_does_not_wait_for_next_coarse_poll(self):
        browser,tab,view,old=self.browser()
        self.commit(browser,tab,view)
        view.respond(False)
        tab.opening.presentation.next_check=ui.time.monotonic()+0.4
        view.loading=False
        browser._load_changed(view,3,tab)
        self.assertEqual(len(view.calls),2)
        self.assertEqual(old.destroyed,0)
        view.respond(True,index=-1)
        self.assertIsNone(tab.opening)
        self.assertEqual(old.destroyed,1)

    def test_hidden_late_paint_and_stale_selection_do_not_discard_old_page(self):
        browser,tab,view,old=self.browser()
        self.commit(browser,tab,view)
        selected=[None]
        browser.current=lambda:selected[0]
        view.respond(True)
        self.assertEqual(old.destroyed,0)
        p=tab.opening.presentation
        self.assertFalse(p.checking)
        pending=[]
        browser.GLib=types.SimpleNamespace(idle_add=lambda fn,*args:pending.append((fn,args)))
        browser._tabs_changed=browser._persist=browser._sync=lambda:False
        browser._reveal_tab=lambda t:False
        browser._switch(None,tab.page,0)
        for fn,args in pending:fn(*args)
        self.assertEqual(len(view.calls),1)
        self.assertIs(tab.opening.presentation,p)
        selected[0]=tab
        browser._switch(None,tab.page,0)
        browser.revoking=True
        for fn,args in pending:fn(*args)
        self.assertEqual(len(view.calls),1)
        self.assertFalse(view.sensitive)
        self.assertEqual(old.destroyed,0)

    def test_false_paint_and_finished_do_not_promote_or_destroy_old(self):
        browser,tab,view,old=self.browser();self.commit(browser,tab,view)
        view.respond(False);view.loading=False
        browser._load_changed(view,3,tab)
        self.assertEqual(old.destroyed,0);self.assertIsNotNone(tab.opening)
        self.assertIn('尚未报告',tab.opening.presentation.message.text)
        self.assertTrue(tab.opening.presentation.reveal.sensitive)

    def test_no_api_or_restricted_script_has_explicit_exit_without_fake_success(self):
        for error in [False,True]:
            browser,tab,view,old=self.browser();self.commit(browser,tab,view)
            callback=view.calls[0][2]
            callback(view,RuntimeError('owned script restriction') if error else {'available':False,'painted':False})
            presentation=tab.opening.presentation
            self.assertFalse(presentation.available)
            self.assertTrue(presentation.reveal.visible)
            self.assertEqual(old.destroyed,0)
            presentation.reveal.callback(None)
            self.assertIsNone(tab.opening);self.assertEqual(tab.url,view.uri)
            self.assertIn('按你的选择',browser.status.text)

    def test_explicitly_disabled_javascript_uses_the_manual_exit_without_eval(self):
        browser,tab,view,old=self.browser()
        view.get_settings=lambda:types.SimpleNamespace(find_property=lambda name:True,get_property=lambda name:False)
        self.commit(browser,tab,view)
        self.assertFalse(tab.opening.presentation.available)
        self.assertFalse(view.calls)
        self.assertTrue(tab.opening.presentation.reveal.visible)
        tab.opening.presentation.reveal.callback(None)
        self.assertIsNone(tab.opening)

    def test_an_eval_that_never_returns_still_has_a_manual_exit(self):
        browser,tab,view,old=self.browser();self.commit(browser,tab,view)
        self.assertTrue(tab.opening.presentation.checking)
        tab.opening.presentation.reveal.callback(None)
        self.assertIsNone(tab.opening);self.assertEqual(tab.url,view.uri)

    def test_pending_window_action_or_post_replay_never_opens_an_untrusted_prompt(self):
        browser,tab,view,old=self.browser();self.commit(browser,tab,view)
        ignored=[]
        unknown=types.SimpleNamespace(ignore=lambda:ignored.append('window'))
        browser._policy(view,unknown,99,tab)
        self.assertEqual(ignored,['window'])
        request=types.SimpleNamespace(get_uri=lambda:view.uri,get_http_method=lambda:'POST')
        action=types.SimpleNamespace(get_request=lambda:request,get_navigation_type=lambda:browser.W.NavigationType.RELOAD)
        replay=types.SimpleNamespace(get_navigation_action=lambda:action,ignore=lambda:ignored.append('replay'))
        browser._policy(view,replay,2,tab)
        self.assertEqual(ignored,['window','replay'])
        self.assertTrue(tab.failed);self.assertIs(tab.view,old)
        self.assertIn('未自动发送',tab.error_label.text)

    def test_first_tab_has_lightweight_hint_stop_and_explicit_show(self):
        browser,tab,view,old=self.browser(previous=False)
        self.assertIsNone(old);self.assertIsNotNone(tab.opening.presentation.message)
        hint=tab.opening.presentation.hint
        align=browser.Gtk.Align
        self.assertEqual((hint.halign,hint.valign),(align.FILL,align.START))
        self.commit(browser,tab,view)
        self.assertEqual((hint.halign,hint.valign),(align.FILL,align.START))
        self.assertTrue(tab.opening.presentation.reveal.visible)
        self.assertNotIn('上一页不可操作',browser._page_status(tab))
        browser.reload_stop()
        self.assertIsNone(tab.view);self.assertTrue(tab.home);self.assertEqual(view.destroyed,1)

    def test_first_hint_is_outside_the_document_until_paint_and_cleans_up_on_explicit_show(self):
        browser,tab,view,_=self.browser(previous=False)
        presentation=tab.opening.presentation
        hint=presentation.hint
        self.assertIs(hint.parent,tab.first_host)
        self.assertNotIn(hint,presentation.stage.children)
        self.commit(browser,tab,view)
        view.respond(False)
        view.loading=False
        browser._load_changed(view,3,tab)
        self.assertIs(hint.parent,tab.first_host)
        self.assertFalse(presentation.retired)
        self.assertFalse(view.sensitive)
        self.assertTrue(presentation.reveal.visible)
        # FINISHED does not confirm paint or silently promote this candidate.
        self.assertIs(tab.opening.presentation,presentation)
        presentation.reveal.callback(None)
        self.assertIsNone(tab.opening)
        self.assertEqual(hint.destroyed,1)
        self.assertNotIn(hint,tab.first_host.children)
        self.assertIs(view.parent,presentation.stage)
        self.assertTrue(view.sensitive)

    def test_first_real_paint_retires_the_row_without_reparenting_the_surface(self):
        browser,tab,view,_=self.browser(previous=False)
        presentation=tab.opening.presentation
        stage=presentation.stage
        self.commit(browser,tab,view)
        view.respond(True)
        self.assertIsNone(tab.opening)
        self.assertTrue(view.sensitive)
        self.assertIs(view.parent,stage)
        self.assertIs(stage.parent,tab.stack)
        self.assertEqual(presentation.hint.destroyed,1)
        self.assertEqual(tab.first_host.children,[])
        self.assertEqual(view.destroyed,0)

    def test_first_hint_is_removed_with_a_cancelled_candidate_and_late_paint_stays_retired(self):
        browser,tab,view,_=self.browser(previous=False)
        self.commit(browser,tab,view)
        presentation=tab.opening.presentation
        hint=presentation.hint
        browser.reload_stop(stop_only=True)
        view.respond(True)
        self.assertIsNone(tab.opening)
        self.assertEqual(hint.destroyed,1)
        self.assertEqual(tab.first_host.children,[])
        self.assertEqual(view.destroyed,1)
        self.assertTrue(tab.home)

    def test_stop_and_back_restore_interaction_form_and_address_without_reloading(self):
        for action in ['reload_stop','go_back']:
            browser,tab,view,old=self.browser();self.commit(browser,tab,view)
            callback=view.calls[0][2]
            getattr(browser,action)()
            self.assertIs(tab.view,old);self.assertTrue(old.sensitive)
            self.assertIs(old.parent,tab.stack);self.assertEqual(old.destroyed,0)
            self.assertEqual(tab.draft,'中文未提交')
            callback(view,{'available':True,'painted':True})
            self.assertIs(tab.view,old);self.assertEqual(old.destroyed,0)

    def test_new_same_url_generation_rejects_old_paint_callback(self):
        browser,tab,view,old=self.browser();self.commit(browser,tab,view)
        callback=view.calls[0][2]
        browser._load_changed(view,1,tab)
        callback(view,{'available':True,'painted':True})
        self.assertIsNotNone(tab.opening);self.assertEqual(old.destroyed,0)
        self.assertFalse(tab.opening.presentation.committed)

    def history_before_paint(self, browser, tab, view):
        # A rewrite of a live main document changes the address without
        # issuing a new GET. Neither the old URL nor a same-host string
        # alone can prove which page is active.
        original = view.uri
        response = types.SimpleNamespace(get_uri=lambda: original)
        main = types.SimpleNamespace(get_response=lambda: response)
        item = types.SimpleNamespace(get_uri=lambda: view.uri)
        view.get_main_resource = lambda: main
        view.get_back_forward_list = lambda: types.SimpleNamespace(get_current_item=lambda: item)
        self.commit(browser, tab, view)
        view.uri = 'https://next.example/edited?lang=zh'
        browser._uri(tab)
        return item, main

    def test_history_update_before_first_paint_promotes_only_new_visible_state(self):
        for previous in (False, True):
            with self.subTest(previous=previous):
                b,t,v,old = self.browser(previous)
                self.history_before_paint(b,t,v)
                first_callback = v.calls[0][2]
                v.loading = False
                b._load_changed(v,3,t)
                first_callback(v,{'available':True,'painted':True})
                self.assertIsNotNone(t.opening)
                self.assertFalse(v.sensitive)
                if old:
                    self.assertEqual(old.destroyed,0)
                self.assertEqual(len(v.calls),2)
                v.respond(True,index=1)
                self.assertIsNone(t.opening)
                self.assertTrue(v.sensitive)
                self.assertEqual((t.url,t.pending_url),('https://next.example/edited?lang=zh',''))
                self.assertFalse(t.safe_restore)
                self.assertEqual((t.committed_status,t.committed_response_url),(0,''))
                self.assertNotEqual(t.response_method,'GET')

    def paint_during_history_load(self, previous):
        b,t,v,old = self.browser(previous)
        item,main = self.history_before_paint(b,t,v)
        v.loading = True
        t.transfers = ui.PageTransfers(began=20, total=3, ended=2, committed_at=21,
                                       main_headers=True, main_known=True, main_ended=True)
        # The in-flight check ran before notify::uri and must never be
        # attributed to the edited address, even if it returns FCP now.
        v.respond(True)
        self.assertIsNotNone(t.opening)
        self.assertFalse(v.sensitive)
        b._request_private_paint(t,v,t.opening, t.opening.presentation.next_check+1)
        self.assertEqual(len(v.calls),2)
        return b,t,v,old,item

    def test_painted_history_document_does_not_wait_for_hanging_image(self):
        for previous in (True, False):
            with self.subTest(previous=previous):
                b,t,v,old,item = self.paint_during_history_load(previous)
                v.respond(True,index=1)
                self.assertIsNone(t.opening)
                self.assertTrue(v.sensitive and v.loading)
                self.assertEqual(t.url, v.uri)
                self.assertEqual(t.pending_url, '')
                self.assertEqual(t.committed_status, 0)
                self.assertFalse(t.committed_response_url or t.safe_restore)
                self.assertNotEqual(t.response_method, 'GET')
                self.assertEqual(v.stops,0)
                self.assertEqual((t.transfers.ended,t.transfers.total), (2,3))
                if old:
                    self.assertEqual(old.destroyed, 1)

    def test_busy_rewrite_must_still_have_its_painted_main_document(self):
        for change in ('resource','stopped','no-fcp','main-failed','main-pending',
                       'new-load','history','page','route','no-headers','partial','no-pending',
                       'finished-before-restart','no-commit','terminal','origin','unknown-main'):
            with self.subTest(change=change):
                b,t,v,old,item = self.paint_during_history_load(True)
                if change=='resource': v.get_main_resource=lambda:None
                if change=='stopped': t.stopped=True
                if change=='main-failed': t.transfers.main_failed=True
                if change=='main-pending': t.transfers.main_ended=False
                if change=='new-load':
                    t.transfers=ui.PageTransfers(0, total=2, ended=1, committed_at=1,
                                                 main_headers=True, main_known=True, main_ended=True)
                if change=='history': item.get_uri=lambda:'https://next.example/old-history'
                if change=='page': v.uri=t.pending_url='https://next.example/changed-again'
                if change=='origin': v.uri=t.pending_url='https://another.example/edited'
                if change=='route': b.revoking=True
                if change=='no-headers': t.transfers.main_headers=False
                if change=='partial': t.transfers.partial=True
                if change=='no-pending': t.transfers.ended=t.transfers.total
                if change=='finished-before-restart': t.opening.presentation.finished=True
                if change=='no-commit': t.transfers.committed_at=None
                if change=='terminal': t.transfers.terminal=True
                if change=='unknown-main': t.transfers.main_known=False
                v.respond(change!='no-fcp',index=1)
                self.assertIsNotNone(t.opening)
                self.assertFalse(v.sensitive)
                self.assertEqual(old.destroyed,0)
                self.assertEqual(t.url,old.uri)

    def test_history_update_requires_idle_native_document_and_matching_history(self):
        for failure in ('origin','scheme','port','response','resource','history','missing','loading','forbidden'):
            with self.subTest(failure=failure):
                b,t,v,old = self.browser(True)
                item,main = self.history_before_paint(b,t,v)
                if failure=='origin': v.uri='https://other.example/edited'
                if failure=='scheme': v.uri='http://next.example/edited'
                if failure=='port': v.uri='https://next.example:8443/edited'
                if failure=='response': main.get_response=lambda: types.SimpleNamespace(get_uri=lambda:v.uri)
                if failure=='resource': v.get_main_resource=lambda: types.SimpleNamespace(get_response=main.get_response)
                if failure=='history': item.get_uri=lambda:'https://next.example/uncommitted'
                if failure=='missing': v.get_back_forward_list=lambda:None
                if failure=='forbidden': b.search.allows=lambda uri:False
                b._uri(t)
                v.loading = failure=='loading'
                b._load_changed(v,3,t)
                v.respond(True)
                self.assertIsNotNone(t.opening)
                self.assertFalse(v.sensitive)
                self.assertEqual(old.destroyed,0)
                self.assertEqual(t.url,old.uri)

    def test_finished_document_rewrite_with_no_paint_signal_restores_manual_reveal(self):
        b,t,v,_ = self.browser(False)
        item,main = self.history_before_paint(b,t,v)
        v.respond(False,available=False)
        v.loading = False
        b._load_changed(v,3,t)
        stage = t.opening.presentation
        self.assertTrue(stage.reveal.visible and stage.reveal.sensitive)
        self.assertFalse(v.sensitive)
        v.uri = 'https://next.example/changed-again'
        b._uri(t)
        stage.reveal.callback(None)
        self.assertIsNone(t.opening)
        self.assertEqual(t.url, v.uri)
        self.assertFalse(t.safe_restore)
        self.assertEqual(t.committed_status,0)

    def test_location_before_start_cannot_carry_the_last_document_get(self):
        browser,tab,view,old=self.browser();self.commit(browser,tab,view)
        view.uri='https://new.example/form'
        browser._uri(tab)
        self.assertEqual(tab.pending_url,view.uri)
        self.assertEqual(tab.pending_method,'')
        self.assertFalse(old.sensitive)
        view.respond(True)
        self.assertIs(tab.opening.previous,old)
        self.assertEqual(tab.url,old.uri)

    def test_first_page_new_load_retires_manual_reveal_until_new_commit(self):
        browser,tab,view,_=self.browser(previous=False);self.commit(browser,tab,view)
        stage=tab.opening.presentation
        previous_uri=view.uri
        browser._load_changed(view,1,tab)
        watch=tab.private_wait
        self.assertIsNotNone(watch)
        self.assertFalse(stage.reveal.sensitive or stage.reveal.visible)
        self.assertNotIn('next.example',stage.message.text)
        view.loading=False
        browser._load_changed(view,3,tab)  # late FINISHED for the replaced document
        stage.reveal.callback(None)
        view.respond(True)
        self.assertIs(tab.private_wait,watch)
        self.assertIsNotNone(tab.opening)
        self.assertFalse(stage.committed)
        self.assertNotEqual(tab.pending_url,previous_uri)
        browser.reload_stop(stop_only=True)
        self.assertTrue(tab.home)
        self.assertIsNone(tab.view)

    def test_committed_main_reset_before_first_paint_discards_only_candidate(self):
        for previous in (False, True):
            with self.subTest(previous=previous):
                browser,tab,view,old=self.browser(previous=previous)
                view.get_context=lambda:browser.context
                tab.pending_method='GET'
                self.commit(browser,tab,view)
                callback=view.calls[0][2]
                tab.transfers=ui.PageTransfers(began=50, main_interrupted=True, main_known=True,
                    main_ended=True, main_failed=True, main_error='GIO 44', committed_at=51)
                self.assertTrue(browser._end_interrupted_preview(tab))
                self.assertTrue(tab.failed)
                self.assertIs(tab.view,old)
                self.assertEqual(tab.pending_url,view.uri)
                self.assertIsNone(tab.opening)
                callback(view,{'available':True,'painted':True})
                self.assertIs(tab.view,old)
                self.assertTrue(tab.failed)
                if previous:
                    self.assertEqual(old.destroyed,0)

    def test_tls_or_navigation_error_wins_before_a_late_paint_result(self):
        browser,tab,view,old=self.browser();self.commit(browser,tab,view)
        callback=view.calls[0][2]
        browser._tls_failed(view,view.uri,None,0,tab)
        callback(view,{'available':True,'painted':True})
        self.assertTrue(tab.failed);self.assertIs(tab.view,old)
        self.assertEqual(tab.url,'https://old.example/form');self.assertEqual(old.destroyed,0)
        self.assertIn('证书',tab.error_label.text)

    def test_script_dialog_and_popup_cannot_use_the_old_origin(self):
        browser,tab,view,old=self.browser()
        closed=[];dialog=types.SimpleNamespace(close=lambda:closed.append(True))
        self.assertTrue(browser._script_dialog(view,dialog,tab))
        self.assertTrue(browser._script_dialog(old,dialog,tab))
        self.assertEqual(len(closed),2)
        self.assertIsNone(browser._create_popup(view,object(),tab))
        self.commit(browser,tab,view);view.respond(True)
        self.assertFalse(browser._script_dialog(view,dialog,tab))

    def test_private_tor_reconnect_preserves_ready_context_then_cleans_only_on_explicit_retry(self):
        browser,tab,view,old=fixture.TimeoutUITests().browser('tor')
        state={'ready':True};calls=[]
        browser.controller.ready=lambda:state['ready']
        browser.controller.can_retry=lambda:True
        browser.controller.reconnect=lambda:calls.append('reconnect')
        browser._revoke=lambda:calls.append('revoke')
        browser._reconnect()
        self.assertTrue(browser.private);self.assertEqual(browser.route,'tor')
        self.assertFalse(calls)
        state['ready']=False
        browser._reconnect()
        self.assertEqual(calls,['revoke','reconnect'])

    def test_pending_main_frame_redirect_changes_only_the_provisional_address(self):
        browser,tab,view,old=self.browser()
        view.uri='https://redirect.example/final'
        browser._uri(tab)
        self.assertEqual(tab.pending_url,view.uri)
        self.assertEqual(tab.url,old.uri)
        self.assertFalse(old.sensitive)
        self.assertIn('redirect.example',tab.opening.presentation.message.text)
        view.uri='about:blank';browser._uri(tab)
        self.assertEqual(tab.pending_url,'https://redirect.example/final')

    def test_waiting_snapshot_is_not_an_old_https_success_state(self):
        browser,tab,view,old=self.browser();self.commit(browser,tab,view)
        text=browser._page_status(tab)
        self.assertIn('等待',text);self.assertNotIn('HTTPS',text);self.assertNotIn('HTTP 200',text)
        self.assertEqual(tab.pending_url,view.uri)

    def test_boolean_protocol_rejects_non_boolean_or_extra_page_data(self):
        for payload in ['{"available":true,"painted":"yes"}','{"available":true,"painted":true,"body":"forbidden"}']:
            with self.assertRaises(ValueError):ui.paint_boolean_result(payload)


class ShortcutTests(unittest.TestCase):
    def browser(self):
        browser,tab,view,old=PresentationTests().browser()
        browser.Gdk=types.SimpleNamespace(keyval_name=lambda key:key,ModifierType=types.SimpleNamespace(
            CONTROL_MASK=1,SHIFT_MASK=2,MOD1_MASK=4,SUPER_MASK=8,META_MASK=16))
        return browser,tab
    def test_bookmark_shortcut_writes_only_the_current_ordinary_page(self):
        browser,tab=self.browser();browser.private=False
        saves=[];browser.store=types.SimpleNamespace(data={'bookmarks':[]},save=lambda:saves.append(True))
        self.assertTrue(browser._key(None,types.SimpleNamespace(keyval='d',state=1)))
        self.assertEqual(browser.store.data['bookmarks'][0]['url'],tab.url)
        self.assertEqual(len(saves),1)
        browser.private=True
        browser._key(None,types.SimpleNamespace(keyval='d',state=1))
        self.assertEqual(len(saves),1)
    def test_numeric_shortcuts_select_existing_items_and_last_without_loading(self):
        browser,tab=self.browser();selected=[]
        browser.tabs=[object() for _ in range(10)]
        browser.notebook=types.SimpleNamespace(set_current_page=lambda index:selected.append(index))
        for key in '123456789':browser._key(None,types.SimpleNamespace(keyval=key,state=1))
        self.assertEqual(selected,list(range(8))+[9])
        browser.tabs=browser.tabs[:2];browser._key(None,types.SimpleNamespace(keyval='8',state=1))
        self.assertEqual(selected,list(range(8))+[9])
    def test_existing_and_system_combinations_keep_their_contract(self):
        self.assertEqual(ui.shortcut_action('T',control=True,shift=True),'reopen')
        self.assertEqual(ui.shortcut_action('ISO_Left_Tab',control=True,shift=True),'previous-tab')
        for key in '0123':self.assertIsNone(ui.shortcut_action(key,control=True,alt=True))
        self.assertIsNone(ui.shortcut_action('d',control=True,shift=True))
        self.assertIsNone(ui.shortcut_action('1',control=True,super_key=True))


if __name__=='__main__':unittest.main()
