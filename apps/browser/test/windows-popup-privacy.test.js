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
  assert.match(handler, /Open\(e\.Uri\s*,\s*runtime\.State\.Private\)/);
  assert.doesNotMatch(handler, /Open\(e\.Uri\s*,\s*(false|true|Current\b)/);
});

test("Windows private state retains its existing profile and persistence guards", () => {
  assert.match(source, /var folder\s*=\s*privacy\s*\?/);
  assert.match(source, /CoreWebView2EnvironmentOptions\("--inprivate"\)/);
  assert.match(source, /if\s*\(\s*!runtime\.State\.Private\s*\)\s*AppendRecord\("history\.jsonl"/);
  assert.match(source, /all\.Where\(x\s*=>\s*!x\.State\.Private\)/);
  assert.match(source, /values\.Where\(x\s*=>\s*!x\.Private\)/);
});
