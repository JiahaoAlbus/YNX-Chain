const { ApplicationError } = require('@theia/core/lib/common/application-error');
// Theia's ordinary Error transport discards custom fields. This typed error
// identifies only a limit the store detected before beginning a write.
const CAPACITY_ERROR = 19430101;
const isCapacityError = error => error?.code === 'RECOVERY_LIMIT' || ApplicationError.is(error) && error.code === CAPACITY_ERROR;
function createDraftApi(store) {
  const invoke = async task => {
    try { return await task(); }
    catch (error) {
      if (error?.code === 'RECOVERY_LIMIT') throw ApplicationError.fromJson(CAPACITY_ERROR, { message: error.message });
      throw error;
    }
  };
  return Object.freeze({ list: () => store.list(), getBaseline: (uri, text) => invoke(() => store.getBaseline(uri, text)),
    upsert: entry => invoke(() => store.upsert(entry)), remove: uri => invoke(() => store.remove(uri)) });
}
module.exports = { CAPACITY_ERROR, createDraftApi, isCapacityError };
