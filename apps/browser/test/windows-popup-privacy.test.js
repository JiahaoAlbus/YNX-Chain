import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Source wiring checks only. These do not run WPF or WebView2 and cannot prove
// target-platform profile isolation or persisted-history behavior.
const source = readFileSync(
  process.env.YNX_WINDOWS_POPUP_SOURCE ??
    new URL("../windows/YNXBrowser.Windows/MainWindow.xaml.cs", import.meta.url),
  "utf8"
);
const handler = source.match(
  /view\.CoreWebView2\.NewWindowRequested\s*\+=\s*\(_,\s*e\)\s*=>\s*\{([^}]*)\}/
)?.[1];

test("Windows popup privacy follows its originating WebView, including background tabs", () => {
  assert.ok(handler, "NewWindowRequested handler must be present");
  assert.match(handler, /e\.Handled\s*=\s*true/);
  assert.match(handler, /OpenPopup\(runtime\s*,\s*e\)/);
  const openPopup = source.match(
    /async Task OpenPopup\(RuntimeTab source, CoreWebView2NewWindowRequestedEventArgs request\)([\s\S]*?)\n    \}/
  )?.[1];
  assert.ok(openPopup, "popup async continuation must be present");
  assert.match(openPopup, /bool privacy = source\.State\.Private/);
  assert.match(openPopup, /request\.GetDeferral\(\)/);
  assert.match(openPopup, /opener\.Profile\.IsInPrivateModeEnabled != privacy/);
  assert.match(openPopup, /next\.Profile\.IsInPrivateModeEnabled != privacy/);
  assert.match(openPopup, /Attach\(tab, Live, privacy \? null : opener\.Environment\)/);
  assert.match(openPopup, /if \(!privacy\)\s*\{[^}]*next\.Profile\.ProfileName != opener\.Profile\.ProfileName[^}]*request\.NewWindow = next;/);
  assert.match(openPopup, /if \(privacy && url != AddressPolicy\.Blank\) next\.Navigate\(url\)/);
  assert.doesNotMatch(openPopup, /(?:Current|active)\??\.State\.Private/);
  assert.doesNotMatch(handler, /Open\(e\.Uri\s*,\s*(false|true|Current\b)/);
});

test("Windows private state retains its existing profile and persistence guards", () => {
  assert.match(source, /var folder\s*=\s*privacy\s*\?/);
  assert.match(source, /options\.IsInPrivateModeEnabled\s*=\s*true/);
  assert.match(source, /EnsureCoreWebView2Async\(env,\s*options\)/);
  assert.match(source, /Profile\.IsInPrivateModeEnabled\s*!=\s*privacy\)\s*throw/);
  assert.match(source, /if\s*\(\s*!runtime\.State\.Private\s*\)\s*\{[^}]*SaveNavigation\(runtime\)/);
  assert.match(source, /if \(entry\.Private \|\| entry\.Url == AddressPolicy\.Blank/);
  assert.match(source, /WriteRecord\(path, "history\.jsonl", entry\)/);
  assert.match(source, /all\.Where\(x\s*=>\s*!x\.State\.Private\)/);
  assert.match(source, /values\.Where\(x\s*=>\s*!x\.Private\)/);
});
