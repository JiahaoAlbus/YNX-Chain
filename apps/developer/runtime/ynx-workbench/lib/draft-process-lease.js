'use strict';
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { join } = require('node:path');
const { spawnSync } = require('node:child_process');

// flock belongs to the shared open-file description. The helper acquires it
// on inherited fd 3; this process retains that fd through the whole mutation.
async function withDraftProcessLease(directory, task, helper, lockName = '.commit.lock') {
  if (!helper) throw Error('The original draft lock helper is unavailable.');
  if (!['.commit.lock', '.ynx-ui-commit.lock'].includes(lockName)) throw Error('Invalid original storage lock.');
  const path = join(directory, lockName);
  const file = await fs.open(path, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
  let value, failed = false, originalError;
  try {
    const opened = await file.stat(), current = await fs.lstat(path);
    if (!opened.isFile() || opened.uid !== process.getuid() || opened.nlink !== 1 || (opened.mode & 0o077) ||
        !current.isFile() || current.isSymbolicLink() || current.dev !== opened.dev || current.ino !== opened.ino) throw Error('Original draft lock identity changed.');
    const result = spawnSync(helper, ['--lock-draft-fd'], { stdio: ['ignore', 'ignore', 'ignore', file.fd], timeout: 5000 });
    if (result.status !== 0 || result.error) {
      const error = Error(result.status === 75 ? 'Original draft is in use by another process.' : 'Original draft lock could not be acquired.');
      if (result.status === 75) error.code = 'RECOVERY_BUSY';
      throw error;
    }
    const locked = await fs.lstat(path);
    if (!locked.isFile() || locked.isSymbolicLink() || locked.dev !== opened.dev || locked.ino !== opened.ino || locked.nlink !== 1) throw Error('Original draft lock identity changed.');
    value = await task();
  } catch (error) { failed = true; originalError = error; }
  try { await file.close(); }
  catch (closeError) {
    if (failed) throw new AggregateError([originalError, closeError], 'Draft operation and original lease close failed.', { cause: originalError });
    throw closeError;
  }
  if (failed) throw originalError;
  return value;
}
module.exports = { withDraftProcessLease };
