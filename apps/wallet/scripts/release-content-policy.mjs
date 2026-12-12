// JavaScript \b treats accented and non-Latin letters as boundaries. Match
// standalone markers using Unicode letters, numbers, combining marks and "_".
// This keeps real annotations blocked without rejecting translated words.
export const RELEASE_MARKER_PATTERNS=Object.freeze([
  Object.freeze(["TODO marker",/(?<![\p{L}\p{N}\p{M}_])TODO(?![\p{L}\p{N}\p{M}_])/iu]),
  Object.freeze(["FIXME marker",/(?<![\p{L}\p{N}\p{M}_])FIXME(?![\p{L}\p{N}\p{M}_])/iu]),
]);

// The shared SDK can still parse legacy risk records. Only Wallet-owned
// execution, navigation and packaging inputs belong to this check.
export function excludesNativeOnlyRelease(path, source) {
  const execution = /(?:cross[-_ ]?chain[-_ ]?(?:route|transfer|send|swap|quote|confirm|start|screen|navigator)|(?:ynxwallet|ynx):\/\/(?:bridge|cross[-_]?chain)|bridge[-_]?route|(?:start|request|confirm|prepare)(?:bridge|cross[-_]?chain)|(?:^|[^a-z])cctp(?:[^a-z]|$)|跨[链鏈](?:转账|轉帳|兑换|兌換))/i;
  return /(?:^|[/@.-])(?:cross[-_]?chain|cctp)(?:[/._-]|$)/i.test(path) ||
    execution.test(source) || /(?:from\s*|(?:require|import)\s*\(\s*)["'][^"']*(?:cross[-_]?chain|cctp)/i.test(source);
}
