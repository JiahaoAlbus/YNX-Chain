"""An optional, local resource policy for a slow private page.

No networking, proxy changes, HTML rewriting, URL rewriting or content reads.
Compile only the fixed resource types below. A finished compilation never
authorizes a URL. The explicit light-tab command can create a blank tab. Only the
separate reopen action can issue a GET, subject to the browser's existing policy.
"""
from __future__ import annotations

import os
from pathlib import Path
import stat
import tempfile
import time

# Do not touch navigation, data/API loads, scripts, cookies, inline style or
# authentication. Some sites need images and styles, so this is per-tab,
# reversible, and never an automatic response to a server error.
RULES = (b'[{"trigger":{"url-filter":"^https?://",'
         b'"resource-type":["style-sheet","image","font","media"]},'
         b'"action":{"type":"block"}}]')
NAME = 'ynx-reduced-assets-v1'


class AssetRules:
    """Own one anonymous compiled rule set, only in a verified runtime dir."""
    def __init__(self):
        self.rule = None
        self.working = False
        self._directory = None
        self._store = None
        self.closed = False
        self.retry_after = 0.0
        self._on_ready = None

    def request(self, W, glib, complete):
        """Coalesce clicks during compilation. The caller may open a blank tab only."""
        if self.closed:
            return
        self.prepare(W, glib)
        if self.working:
            self._on_ready = complete
        else:
            complete(self.rule)

    def prepare(self, W, glib):
        if self.closed or self.rule is not None or self.working or time.monotonic() < self.retry_after:
            return
        self.working = True
        try:
            runtime = Path(os.environ['XDG_RUNTIME_DIR'])
            info = runtime.lstat()
            if (not stat.S_ISDIR(info.st_mode) or runtime.resolve() != runtime
                    or info.st_uid != os.getuid() or info.st_mode & 0o077):
                raise OSError('private runtime is unavailable')
            self._directory = tempfile.TemporaryDirectory(prefix='assets-', dir=runtime)
            self._store = W.UserContentFilterStore.new(self._directory.name)
            self._store.save(NAME, glib.Bytes.new(RULES), None, self._saved, None)
        except Exception:
            self._failed()

    def _saved(self, source, result, *_):
        try:
            rule = source.save_finish(result)
            if self.closed or source != self._store:
                return
            if rule is None or rule.get_identifier() != NAME:
                raise ValueError('unexpected rule')
            self.rule = rule
            self.working = False
        except Exception:
            if source != self._store:
                return
            self._failed()
        complete, self._on_ready = self._on_ready, None
        if complete is not None and not self.closed:
            complete(self.rule)

    def _failed(self):
        self.working = False
        self.retry_after = time.monotonic() + 60
        self._cleanup()

    def _cleanup(self):
        self._store = self.rule = None
        folder, self._directory = self._directory, None
        if folder:
            try:
                folder.cleanup()
            except OSError:
                # systemd retires the private runtime directory on service stop.
                pass

    def close(self):
        self.closed = True
        self._on_ready = None
        self._cleanup()


def new_reduced_view(W, context, rule):
    """A private manager prevents the policy from bleeding into other tabs."""
    if rule is None or rule.get_identifier() != NAME:
        raise ValueError('missing rules')
    manager = W.UserContentManager.new()
    manager.add_filter(rule)
    v = W.WebView(web_context=context, user_content_manager=manager)
    if v.get_context() != context or v.get_user_content_manager() != manager:
        v.destroy()
        raise RuntimeError('unexpected web context')
    return v
