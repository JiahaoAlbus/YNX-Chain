import { createHash } from 'node:crypto';

const sha = value => createHash('sha256').update(value).digest('hex');
const textFrame = value => {
  const bytes = Buffer.from(value);
  if (bytes.length > 256) throw new Error('Bounded synthetic frame required');
  return Buffer.concat([bytes.length <= 125 ? Buffer.from([0x81, bytes.length]) : Buffer.from([0x81, 126, bytes.length >> 8, bytes.length & 255]), bytes]);
};

// Adds generated in-flight flows to the existing nonce fixture. No separate service, file
// serving, DNS resolution, proxy, TLS trust override, automatic retry or public deployment.
export function createStreamingAcceptanceFlows({ runID, prefix, nonce, origins, record, tickMilliseconds = 200, chunks = 128 }) {
  if (!/^[a-z0-9-]{1,40}$/.test(runID) || prefix !== `/ynx-route-probe/${runID}` || !/^[a-f0-9]{32}$/.test(nonce) || !Number.isInteger(tickMilliseconds) || tickMilliseconds < 5 || tickMilliseconds > 1000 || !Number.isInteger(chunks) || chunks < 2 || chunks > 128) throw new Error('Bounded existing synthetic fixture context required');
  const live = new Set(), schedules = new Set();
  const chunk = Buffer.alloc(16384, 0x53); Buffer.from(`P05 ${runID} ${nonce}\n`).copy(chunk);
  const full = Buffer.concat(Array(chunks).fill(chunk));
  const paths = { streamDownload: prefix + '/stream-download', longWss: prefix + '/long-wss', sameOriginRedirect: prefix + '/redirect-same', crossOriginRedirect: prefix + '/redirect-cross', downgradeRedirect: prefix + '/redirect-http' };
  const cleanup = (timer, socket) => { clearInterval(timer); schedules.delete(timer); live.delete(socket); };
  function http(request, response, url, probeID) {
    if (url.pathname === paths.streamDownload) {
      let sent = 0, completed = false;
      response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': full.length, 'content-disposition': 'attachment; filename="p05-generated-stream.bin"', 'cache-control': 'no-store' });
      record({ kind: 'stream-started', protocol: 'download', probeID, expectedBytes: full.length, expectedSHA256: sha(full) });
      if (request.method === 'HEAD') { response.end(); return true; }
      live.add(response);
      const timer = setInterval(() => {
        if (response.destroyed) { cleanup(timer, response); return; }
        if (response.writableNeedDrain) return;
        response.write(chunk); sent += chunk.length;
        if (sent === full.length) { completed = true; cleanup(timer, response); response.end(); record({ kind: 'stream-completed', protocol: 'download', probeID, bytes: sent, sha256: sha(full) }); }
      }, tickMilliseconds); schedules.add(timer);
      response.once('close', () => { cleanup(timer, response); record({ kind: 'stream-closed', protocol: 'download', probeID, bytes: sent, completed }); });
      return true;
    }
    const kind = Object.entries(paths).find(([key, path]) => key.endsWith('Redirect') && path === url.pathname)?.[0];
    if (!kind) return false;
    const exact = origins();
    const requestOrigin = `https://${request.headers.host}`;
    if (!exact.includes(requestOrigin)) { response.writeHead(421).end(); return true; }
    const destinationOrigin = kind === 'crossOriginRedirect' ? exact.find(origin => origin !== requestOrigin) : requestOrigin;
    // Absence of the second owned origin is an explicit missing test input, never same-origin
    // substitution advertised as cross-origin success.
    if (!destinationOrigin) { response.writeHead(409).end('Second reviewed fixture origin missing'); return true; }
    const destination = (kind === 'downgradeRedirect' ? destinationOrigin.replace('https:', 'http:') : destinationOrigin) + prefix + '/download?probe=' + probeID;
    record({ kind: 'redirect-issued', protocol: 'download', probeID, redirectKind: kind, destinationOrigin });
    response.writeHead(302, { location: destination, 'cache-control': 'no-store' }).end(); return true;
  }
  function upgrade(request, socket, url, probeID) {
    if (url.pathname !== paths.longWss) return false;
    const key = request.headers['sec-websocket-key'];
    if (typeof key !== 'string' || request.headers.upgrade?.toLowerCase() !== 'websocket') { socket.destroy(); return true; }
    const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    let sequence = 0; live.add(socket); record({ kind: 'stream-started', protocol: 'wss', probeID });
    const timer = setInterval(() => {
      if (socket.destroyed) { cleanup(timer, socket); return; }
      if (socket.writableNeedDrain) return;
      const bytes = Buffer.from(`${runID}:${probeID}:${++sequence}:${nonce}`);
      socket.write(textFrame(bytes)); record({ kind: 'wss-frame-sent', protocol: 'wss', probeID, frameSequence: sequence, sha256: sha(bytes) });
      if (sequence === 128) { cleanup(timer, socket); socket.end(Buffer.from([0x88, 0])); }
    }, tickMilliseconds); schedules.add(timer);
    socket.on('error', () => {});
    socket.once('end', () => { cleanup(timer, socket); socket.end(); });
    socket.once('close', () => { cleanup(timer, socket); record({ kind: 'stream-closed', protocol: 'wss', probeID, frameSequence: sequence }); });
    socket.on('data', bytes => { if ((bytes[0] & 15) === 8) { cleanup(timer, socket); socket.end(Buffer.from([0x88, 0])); } });
    return true;
  }
  return { http, upgrade,
    manifest: () => ({ schema: 'P05_INFLIGHT_ACCEPTANCE_FLOWS_V1', paths, stream: { bytes: full.length, sha256: sha(full), chunkBytes: chunk.length, tickMilliseconds, chunks }, wss: { maximumFrames: 128, tickMilliseconds, payloadFormat: 'runID:probeID:sequence:contentNonce', contentNonce: nonce }, crossOriginAvailable: origins().length === 2, startsNoClientTraffic: true, originTransport: 'http-loopback; normal trusted HTTPS termination is a separate input' }),
    close() { for (const timer of schedules) clearInterval(timer); schedules.clear(); for (const socket of live) socket.destroy(); live.clear(); }
  };
}
