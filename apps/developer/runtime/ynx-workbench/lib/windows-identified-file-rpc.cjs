'use strict';
// The original inherited channel, rather than an endpoint named by the page,
// owns each one-use file identity. No write is retried by this adapter.
const { IDENTIFIED_NOT_FOUND } = require('./windows-identified-protocol');
function identifiedFileRpc(channel, notFound, conflict, denied) {
  return Object.freeze({
    async read(path) {
      let row;
      try { row = await channel.readIdentified(path); }
      catch (error) { if (error?.code === 'PROJECT_NOT_FOUND' && notFound) throw notFound(error); if (error?.code === 'PROJECT_NO_PERMISSIONS' && denied) throw denied(error); throw error; }
      return { content: row.content.toString('base64'), sha256: row.sha256, lease: row.lease };
    },
    async save(path, expected, lease, encoded) {
      if (typeof encoded !== 'string' || encoded.length % 4 !== 0 || encoded.length > Math.ceil(16 * 1024 * 1024 / 3) * 4) throw Error('Invalid original project save.');
      const content = Buffer.from(encoded, 'base64');
      if (content.length > 16 * 1024 * 1024 || content.toString('base64') !== encoded) throw Error('Invalid original project save.');
      try { return await channel.saveIdentified(path, expected, lease, content); }
      catch (error) { if (error?.code === 'PROJECT_CONFLICT' && conflict) throw conflict(error); if (error?.code === 'PROJECT_NO_PERMISSIONS' && denied) throw denied(error); throw error; }
    },
    async release(lease) { await channel.releaseIdentified(lease); return { released: true }; },
  });
}
module.exports = { identifiedFileRpc, IDENTIFIED_NOT_FOUND };
