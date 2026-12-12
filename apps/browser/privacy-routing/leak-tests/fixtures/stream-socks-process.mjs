import { startScopedSocksFixture } from '../scoped-socks-fixture.mjs';
const [hostname, port, targetAddress] = process.argv.slice(2);
const fixture = await startScopedSocksFixture({ hostname, targetPort: Number(port), targetAddress });
process.send({ kind: 'ready', pid: process.pid, endpoint: fixture.endpoint });
process.on('message', message => { if (message?.kind === 'snapshot') process.send({ kind: 'snapshot', nonce: message.nonce, records: fixture.records }); });
let stopping = false;
async function stop() { if (stopping) return; stopping = true; await fixture.close(); process.disconnect(); }
process.once('SIGTERM', stop); process.once('disconnect', stop);
