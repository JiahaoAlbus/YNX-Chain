// Actual page-inspection JS with inert DOM/style doubles. No browser, network or challenge solving.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const args = process.argv.slice(2);
const before = args.includes('--expect-before');
const liteOnly = args.includes('--lite-only');
const sameDocumentOnly = args.includes('--same-document-only');
const sourceIndex = args.indexOf('--source');
const sourcePath = sourceIndex < 0
  ? fileURLToPath(new URL('../../../native/Sources/YNXBrowserNative/RoutedBrowserPage.swift', import.meta.url))
  : args[sourceIndex + 1];
const raw = readFileSync(sourcePath);
const source = raw.toString('utf8');
const method = source.indexOf('private func inspectSearchDocument(');
assert(method >= 0);
const start = source.indexOf('let script = """', method) + 'let script = """'.length;
const end = source.indexOf('"""', start);
assert(end > start);
const script = source.slice(start, end);

function node(style = {}, parentElement = null) {
  return { hidden: false, parentElement, style: { display: 'block', visibility: 'visible', opacity: '1', ...style } };
}
function result(options = {}) {
  const { className = 'result__a', testID = null, href = 'https://example.invalid/',
    text = 'Public offline result', style = {}, parent = null, visible = true } = options;
  return Object.assign(node(style, parent), { className, testID,
    href: new URL(href || '', 'https://search.invalid/').href,
    protocol: new URL(href || '', 'https://search.invalid/').protocol, innerText: text,
    getAttribute: () => href, getClientRects: () => visible ? [{ width: 80, height: 20 }] : [] });
}
const observations = [];
function evaluate(pathname, links, challenges = [], currentURL = 'https://search.invalid' + pathname) {
  // Match the exact selectors against inert anchor attributes. Returning every link
  // would conceal the production selector omission this regression exercises.
  const matches = (link, selector) => link.getAttribute('href') !== null && (
    selector === 'a.result__a[href]' && link.className.split(/\s+/).includes('result__a') ||
    selector === 'a.result-link[href]' && link.className.split(/\s+/).includes('result-link') ||
    selector === 'a[data-testid="result-title-a"][href]' && link.testID === 'result-title-a');
  const document = {
    location: { pathname, href: currentURL },
    querySelector: () => challenges[0] ?? null,
    querySelectorAll: selector => selector.startsWith('a.')
      ? links.filter(link => selector.split(',').some(part => matches(link, part.trim()))) : challenges,
  };
  return vm.runInNewContext(script, { document, URL, getComputedStyle: element => element.style }, { timeout: 100 });
}
function inspect(name, challenges, expectedChallenge) {
  const actual = evaluate('/html/', [result()], challenges);
  assert.equal(actual.results, 1, name + ': visible result remains observed');
  assert.equal(actual.challenge, expectedChallenge, name + ': challenge state');
  observations.push({ name, challenge: actual.challenge, results: actual.results });
}

const hiddenForm = node({ display: 'none' });
if (sameDocumentOnly) {
  const currentURL = 'https://search.invalid/lite/?q=LOCAL';
  for (const [name, href, count] of [
    ['absolute-self', currentURL, 0],
    ['absolute-self-fragment', currentURL + '#result', 0],
    ['canonical-self', 'https://SEARCH.invalid:443/lite/./?q=LOCAL#x', 0],
    ['external', 'https://example.invalid/', 1],
    ['same-site-other-page', 'https://search.invalid/article', 1],
    ['same-site-other-query', 'https://search.invalid/lite/?q=OTHER', 1],
    ['ddg-redirect', 'https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.invalid', 1],
  ]) {
    const actual = evaluate('/lite/', [result({ href })], [], currentURL);
    assert.equal(actual.results, count, name);
    observations.push({ name, ...actual });
  }
  console.log(JSON.stringify({ status: 'PASS', scope: 'same-document-selector-delta', observations,
    sourceSHA256: createHash('sha256').update(raw).digest('hex'), actualWK: false, network: false }));
} else if (liteOnly) {
  const liteResult = (options = {}) => result({ className: 'result-link', ...options });
  const check = (name, pathname, links, expectedResults, challenges = [], expectedChallenge = false) => {
    const actual = evaluate(pathname, links, challenges);
    assert.equal(actual.results, expectedResults, name + ': result count');
    assert.equal(actual.challenge, expectedChallenge, name + ': challenge state');
    observations.push({ name, ...actual });
  };
  check('lite-result-link-visible', '/lite/', [liteResult()], 1);
  check('lite-without-trailing-slash', '/lite', [liteResult()], 1);
  check('lite-class-not-accepted-on-html', '/html/', [liteResult()], 0);
  check('lite-class-not-accepted-on-home', '/', [liteResult()], 0);
  check('lite-prefix-not-an-endpoint', '/lite/other', [liteResult()], 0);
  check('unknown-anchor-not-a-result', '/lite/', [result({ className: 'other' })], 0);
  check('lite-missing-href', '/lite/', [liteResult({ href: null })], 0);
  check('lite-empty-label', '/lite/', [liteResult({ text: ' ' })], 0);
  check('lite-empty-fragment-script', '/lite/', [liteResult({ href: '' }), liteResult({ href: '#x' }), liteResult({ href: 'javascript:void(0)' })], 0);
  check('lite-invisible-links', '/lite/', [liteResult({ visible: false }), liteResult({ style: { visibility: 'hidden' } }), liteResult({ parent: node({ opacity: '0' }) })], 0);
  check('lite-manual-challenge-still-observed', '/lite/', [liteResult()], 1, [node()], true);
  check('existing-formats-retained', '/lite/', [result(), result({ className: '', testID: 'result-title-a' })], 2);
  check('unchanged-100-result-cap', '/lite/', Array.from({ length: 101 }, () => liteResult()), 100);
  // These remain Swift-side acceptance gates; this DOM fixture is not an HTTP,
  // routing, navigation-generation or real WebKit execution claim.
  assert(source.includes('self.searchResponseIssue == nil'));
  assert(source.includes('self.searchObservationIsCurrent(url, generation: generation, navigation: navigation)'));
  assert(source.includes('self.hasSearchQuery(url) || self.searchRequestContext'));
  console.log(JSON.stringify({ status: 'PASS', scope: 'lite-selector-delta', observations,
    sourceSHA256: createHash('sha256').update(raw).digest('hex'), actualWK: false, network: false }));
} else if (before) {
  inspect('hidden-completed-widget-still-blocks-visible-result', [hiddenForm], true);
  console.log(JSON.stringify({ status: 'OLD_COUNTEREXAMPLE_REPRODUCED', observations,
    sourceSHA256: createHash('sha256').update(raw).digest('hex'), actualWK: false, network: false }));
} else {
  inspect('visible-manual-verification-remains-blocked', [node()], true);
  inspect('completed-hidden-widget-does-not-block-result', [hiddenForm], false);
  inspect('hidden-first-widget-does-not-hide-visible-second', [hiddenForm, node()], true);
  inspect('display-none-ancestor', [node({}, node({ display: 'none' }))], false);
  inspect('inherited-visibility-hidden', [node({ visibility: 'hidden' }, node({ visibility: 'hidden' }))], false);
  inspect('child-overrides-inherited-hidden', [node({ visibility: 'visible' }, node({ visibility: 'hidden' }))], true);
  inspect('opacity-zero-ancestor', [node({}, node({ opacity: '0' }))], false);
  const widget = node();
  inspect('before-manual-update', [widget], true);
  widget.hidden = true;
  widget.style.display = 'none'; // Browser UA style for the hidden attribute.
  inspect('same-document-after-manual-update', [widget], false);
  // Existing trusted-document, HTTP status, generation and authorization checks remain in Swift.
  assert(source.includes('self.searchResponseIssue == nil'));
  assert(source.includes('self.searchObservationIsCurrent(url, generation: generation, navigation: navigation)'));
  assert(source.includes('self.hasSearchQuery(url) || self.searchRequestContext'));
  console.log(JSON.stringify({ status: 'PASS', observations,
    sourceSHA256: createHash('sha256').update(raw).digest('hex'), actualWK: false, network: false }));
}
