'use strict';
const pendingByService = new WeakMap();

// Retain a timed-out original acquisition until it settles. A late lease is
// disposed, and a later request cannot dispatch a duplicate while it is unknown.
async function acquireNativeWatch(fileService, uri, timeoutMs = 5000) {
  let pending = pendingByService.get(fileService);
  if (!pending) { pending = new Map(); pendingByService.set(fileService, pending); }
  const identity = uri.toString();
  if (pending.has(identity)) throw Error('The original file watch request is still unconfirmed.');
  let retired = false, lease, disposed = false, timer;
  const dispose = () => { if (!disposed && lease) { disposed = true; lease.dispose(); } };
  const original = (async () => {
    if (typeof fileService.withProvider !== 'function' || typeof fileService.doWatch !== 'function' || typeof fileService.toWatchKey !== 'function' || !(fileService.activeWatchers instanceof Map))
      throw Error('The original file watch identity is unavailable.');
    const excludes = fileService.resolveWatcherExcludes(uri, []);
    if (!Array.isArray(excludes) || excludes.some(value => typeof value !== 'string')) throw Error('File watcher exclusions are unavailable.');
    const options = { recursive: false, excludes }, provider = await fileService.withProvider(uri);
    if (retired) throw Error('The original file watch request was retired.');
    const key = fileService.toWatchKey(provider, uri, options);
    lease = await fileService.doWatch(uri, options);
    if (!lease || typeof lease.dispose !== 'function') throw Error('The original file watch lease is unavailable.');
    if (retired) { dispose(); throw Error('The original file watch request was retired.'); }
    const entry = fileService.activeWatchers.get(key), chain = [], seen = new Set(); let current = entry;
    if (!entry || entry.provider !== provider) throw Error('The original file watch identity is unavailable.');
    while (current) {
      if (seen.has(current)) throw Error('The original file watch identity is unavailable.');
      seen.add(current); chain.push(current); current = current.subsumingParent;
    }
    const handle = chain.at(-1)?.realWatcher;
    if (typeof handle?.ynxNativeWatchReady !== 'function' || typeof handle?.ynxNativeWatchAttempt !== 'function') throw Error('The original native file watch acknowledgement is unavailable.');
    const attempt = handle.ynxNativeWatchAttempt();
    await handle.ynxNativeWatchReady();
    const verify = () => {
      if (retired || fileService.activeWatchers.get(key) !== entry || entry.provider !== provider ||
          fileService.providers instanceof Map && fileService.providers.get(uri.scheme) !== provider || handle.ynxNativeWatchAttempt() !== attempt) throw Error('The original file watch request changed.');
      for (let index = 0; index < chain.length - 1; index++) if (chain[index].subsumingParent !== chain[index + 1]) throw Error('The original file watch request changed.');
      if (chain.at(-1)?.realWatcher !== handle) throw Error('The original file watch request changed.');
    };
    verify(); return { verify, dispose };
  })();
  pending.set(identity, original);
  void original.then(value => {
    pending.delete(identity);
    if (retired) try { value.dispose(); } catch (error) { console.error('Late file watch cleanup failed:', error); }
  }, error => { pending.delete(identity); if (retired) console.error('The retired file watch request failed:', error); });
  try {
    return await Promise.race([original, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('The original file watch acknowledgement timed out.')), timeoutMs); })]);
  } catch (error) {
    retired = true;
    try { dispose(); } catch (cleanup) { throw new AggregateError([error, cleanup], 'File watch acknowledgement and cleanup failed.', { cause: error }); }
    throw error;
  } finally { clearTimeout(timer); }
}
module.exports = { acquireNativeWatch };
