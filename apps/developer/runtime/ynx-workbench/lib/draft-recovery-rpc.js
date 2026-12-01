const { ApplicationError } = require('@theia/core/lib/common/application-error');
// Theia's ordinary Error transport discards custom fields. This typed error
// identifies only a limit the store detected before beginning a write.
const CAPACITY_ERROR = 19430101;
const BUSY_ERROR = 19430102;
const CONFLICT_ERROR = 19430103;
const isRetryableError = error => ['RECOVERY_LIMIT', 'RECOVERY_BUSY'].includes(error?.code) || ApplicationError.is(error) && [CAPACITY_ERROR, BUSY_ERROR].includes(error.code);
const isConflictError = error => error?.code === 'RECOVERY_STALE' || ApplicationError.is(error) && error.code === CONFLICT_ERROR;
function createDraftApi(store) {
  const invoke = async (task, classifyConflict = false) => {
    try { return await task(); }
    catch (error) {
      if (error?.code === 'RECOVERY_LIMIT') throw ApplicationError.fromJson(CAPACITY_ERROR, { message: error.message });
      if (error?.code === 'RECOVERY_BUSY') throw ApplicationError.fromJson(BUSY_ERROR, { message: error.message });
      if (classifyConflict && error?.code === 'RECOVERY_STALE') throw ApplicationError.fromJson(CONFLICT_ERROR, { message: error.message });
      throw error;
    }
  };
  return Object.freeze({ list: () => invoke(() => store.list()), getBaseline: (uri, text) => invoke(() => store.getBaseline(uri, text)),
    upsert: () => Promise.reject(Error('This workbench cannot safely update the original drafts. Existing backups were kept.')),
    upsertSnapshot: (entry, expected) => invoke(() => store.upsertSnapshot(entry, expected), true),
    upsertProjectRecoveryCopy: (entry, projectId) => invoke(() => {
      if (typeof projectId !== 'string' || !projectId || typeof store.upsertSnapshot !== 'function') throw Error('Original project identity is unavailable. Existing backups were kept.');
      return store.upsertSnapshot(entry, null, projectId);
    }, true), remove: (uri, expected) => invoke(() => store.remove(uri, expected)),
    removeSnapshot: (uri, expected) => invoke(() => store.remove(uri, expected), true),
    relocate: (source, expected, copy, generation) => invoke(() => store.relocate(source, expected, copy, generation), true) });
}
module.exports = { CAPACITY_ERROR, BUSY_ERROR, CONFLICT_ERROR, createDraftApi, isRetryableError, isConflictError };
