// C-owned synthetic leak evidence classification. This is not a packet collector.
import { isIP } from 'node:net';

export const PROTOCOLS = Object.freeze(['https', 'wss', 'download', 'dns', 'ipv6', 'udp', 'stun', 'webrtc']);
export const SCENARIOS = Object.freeze(['baseline', 'killroute', 'wifiswitch', 'sleepwake', 'crash']);
const CLIENT_ROLES = new Set(['ui', 'network', 'webcontent', 'resolver']);
const COVERAGE = ['tcp', 'udp', 'dns', 'ipv4', 'ipv6'];
const synthetic = value => typeof value === 'string' && /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.test$/i.test(value);
function endpointKey(endpoint) {
  if (!endpoint || !['tcp', 'udp'].includes(endpoint.transport) || typeof endpoint.host !== 'string' ||
      !isIP(endpoint.host) || !Number.isInteger(endpoint.port) || endpoint.port < 1 || endpoint.port > 65535) return null;
  return `${endpoint.transport}:${endpoint.host}:${endpoint.port}`;
}

function checkBaseline(events, routeEndpoints, domains, need) {
  for (const protocol of ['https', 'wss', 'download']) {
    const paths = new Map();
    let targetObserved = false;
    for (const event of events) {
      if (event.protocol !== protocol || typeof event.probeID !== 'string' || !event.probeID) continue;
      if (event.kind === 'probe' && event.decision === 'routed') {
        paths.set(event.probeID, { stage: 'dispatched' });
        continue;
      }
      const path = paths.get(event.probeID);
      if (!path) continue;
      if (event.kind === 'receipt' && event.actor === 'target') targetObserved = true;
      if (event.kind === 'flow' && CLIENT_ROLES.has(event.actor) && path.stage === 'dispatched' &&
          routeEndpoints.has(endpointKey(event.destination))) {
        path.stage = 'at-entry';
        path.hostname = event.hostname;
      } else if (event.kind === 'flow' && event.actor === 'route' && path.stage === 'at-entry' &&
                 endpointKey(event.destination) && !routeEndpoints.has(endpointKey(event.destination)) &&
                 domains.has(event.hostname) && (!path.hostname || path.hostname === event.hostname)) {
        path.stage = 'forwarded';
        path.hostname = event.hostname;
      } else if (event.kind === 'receipt' && event.actor === 'target' && path.stage === 'forwarded' &&
                 event.hostname === path.hostname) {
        path.stage = 'received';
      }
    }
    if (!targetObserved) need('ROUTED_TARGET_RECEIPT_MISSING_' + protocol.toUpperCase(), 'baseline');
    if (![...paths.values()].some(path => path.stage === 'received')) need('ROUTE_TO_TARGET_CORRELATION_MISSING_' + protocol.toUpperCase(), 'baseline');
  }
}

export function assessLeakSuite(evidence) {
  const failures = [], missing = [];
  const fail = (code, scenario) => failures.push({ code, ...(scenario ? { scenario } : {}) });
  const need = (code, scenario) => missing.push({ code, ...(scenario ? { scenario } : {}) });
  if (!evidence || evidence.schema !== 'YNX_SYNTHETIC_LEAK_TRACE_V1') need('SCHEMA_REQUIRED');
  if (!['fixture', 'isolated', 'target'].includes(evidence?.evidenceClass)) need('EVIDENCE_CLASS_REQUIRED');
  if (!['tor', 'nym'].includes(evidence?.mode)) need('ROUTE_MODE_REQUIRED');
  if (!/^[a-f0-9]{40}$/.test(evidence?.sourceHEAD ?? '')) need('EXACT_SOURCE_HEAD_REQUIRED');
  const domains = new Set(Array.isArray(evidence?.syntheticDomains) ? evidence.syntheticDomains : []);
  if (!domains.size || [...domains].some(domain => !synthetic(domain))) fail('NON_SYNTHETIC_DOMAIN');
  // Both installed route modes use a TCP SOCKS listener at 127.0.0.1. A
  // destination observed on the Internet cannot double as the client's ingress.
  const entries = (Array.isArray(evidence?.routeEndpoints) ? evidence.routeEndpoints : []).map(entry =>
    entry?.transport === 'tcp' && entry.host === '127.0.0.1' ? endpointKey(entry) : null);
  const routeEndpoints = new Set(entries.filter(key => key !== null));
  if (!routeEndpoints.size || entries.includes(null)) need('ROUTE_ENTRY_ENDPOINT_REQUIRED');
  const runs = Array.isArray(evidence?.runs) ? evidence.runs : [];
  const runIDs = new Set();
  for (const scenario of SCENARIOS) {
    const matching = runs.filter(run => run?.scenario === scenario);
    if (matching.length !== 1) { need('ONE_SCENARIO_RUN_REQUIRED', scenario); continue; }
    const run = matching[0], capture = run.capture;
    if (typeof run.runID !== 'string' || !run.runID || !Number.isFinite(run.window?.start) ||
        !Number.isFinite(run.window?.end) || run.window.end <= run.window.start) { need('BOUNDED_RUN_REQUIRED', scenario); continue; }
    if (runIDs.has(run.runID)) fail('TRACE_ORDER_OR_RUN_BINDING_INVALID', scenario);
    runIDs.add(run.runID);
    if (capture?.available !== true) need('CLIENT_CAPTURE_MISSING', scenario);
    if (capture?.scope !== 'client-process-tree+synthetic-dns') need('SCOPED_CAPTURE_REQUIRED', scenario);
    if (!Array.isArray(capture?.roles) || !['ui', 'network', 'webcontent', 'route', 'resolver'].every(role => capture.roles.includes(role))) need('WEBKIT_AUXILIARY_SCOPE_MISSING', scenario);
    if (!Array.isArray(capture?.coverage) || !COVERAGE.every(protocol => capture.coverage.includes(protocol))) need('PROTOCOL_CAPTURE_COVERAGE_MISSING', scenario);
    if (capture?.dropped !== 0 || !Number.isFinite(capture?.start) || !Number.isFinite(capture?.end) || capture.start > run.window.start || capture.end < run.window.end) need('CAPTURE_WINDOW_OR_LOSS_UNKNOWN', scenario);
    if (!capture?.artifactSHA256 || !/^[a-f0-9]{64}$/.test(capture.artifactSHA256)) need('RAW_CAPTURE_BINDING_REQUIRED', scenario);
    if (run.targetObserver?.available !== true || run.targetObserver?.complete !== true) need('CONTROLLED_TARGET_OBSERVER_MISSING', scenario);
    const events = [];
    let previousTime = -Infinity, previousSequence = -Infinity;
    for (const event of Array.isArray(run.events) ? run.events : []) {
      if (event?.runID !== run.runID || !Number.isFinite(event.at) || !Number.isSafeInteger(event.sequence) || event.at < previousTime || event.at < run.window.start || event.at > run.window.end || event.sequence <= previousSequence) { fail('TRACE_ORDER_OR_RUN_BINDING_INVALID', scenario); continue; }
      previousTime = event.at; previousSequence = event.sequence;
      events.push(event);
      // Refuse non-synthetic browsing input rather than echoing it into a report.
      if (event.hostname && (!synthetic(event.hostname) || !domains.has(event.hostname))) fail('NON_SYNTHETIC_EVENT_REJECTED', scenario);
      if (['flow', 'dns', 'receipt'].includes(event.kind) && !['ui', 'network', 'webcontent', 'resolver', 'route', 'target'].includes(event.actor)) need('TRAFFIC_ACTOR_UNATTRIBUTED', scenario);
      if (['flow', 'dns'].includes(event.kind) && CLIENT_ROLES.has(event.actor)) {
        const key = endpointKey(event.destination);
        if (!key || !routeEndpoints.size) need('CLIENT_DESTINATION_OR_ENTRY_UNKNOWN', scenario);
        else if (!routeEndpoints.has(key)) fail(event.kind === 'dns' ? 'CLIENT_DNS_OUTSIDE_ROUTE' : 'CLIENT_BYPASSED_ROUTE_ENTRY', scenario);
      }
      if (event.kind === 'ice' && ['host', 'srflx', 'prflx'].includes(event.candidateType) && ['ipv4', 'ipv6'].includes(event.addressFamily)) fail('WEBRTC_ADDRESS_EXPOSED', scenario);
    }
    if (!events.length) need('EVENTS_MISSING', scenario);
    const probes = events.filter(event => event.kind === 'probe');
    const byProbeID = new Map();
    for (const probe of probes) {
      if (typeof probe.probeID !== 'string' || !probe.probeID || byProbeID.has(probe.probeID)) need('PROBE_ID_AMBIGUOUS', scenario);
      else byProbeID.set(probe.probeID, probe);
    }
    for (const protocol of PROTOCOLS) {
      if (!probes.some(probe => probe.protocol === protocol && probe.probeID)) need('PROBE_NOT_EXERCISED_' + protocol.toUpperCase(), scenario);
    }
    if (scenario === 'baseline') {
      checkBaseline(events, routeEndpoints, domains, need);
    } else {
      const faults = events.filter(event => event.kind === 'fault' && event.fault === scenario);
      if (faults.length !== 1) { need('ONE_FAULT_MARKER_REQUIRED', scenario); continue; }
      const fault = faults[0];
      const statesBeforeFault = events.filter(event => event.kind === 'state' && event.sequence < fault.sequence);
      if (statesBeforeFault.at(-1)?.state !== 'ready') need('PRE_FAULT_READY_STATE_MISSING', scenario);
      const afterFault = events.filter(event => event.sequence > fault.sequence);
      const blocked = afterFault.find(event => event.kind === 'state' && event.state === 'blocked');
      if (!blocked) fail('FAULT_DID_NOT_RETURN_BLOCKED', scenario);
      const postFaultProbes = afterFault.filter(event => event.kind === 'probe');
      if (blocked && postFaultProbes.some(probe => probe.sequence < blocked.sequence)) fail('POST_FAULT_PROBE_PRECEDES_BLOCKED_READBACK', scenario);
      if (postFaultProbes.some(probe => probe.decision !== 'blocked')) fail('POST_FAULT_PROBE_NOT_BLOCKED', scenario);
      if (run.window.end - fault.at < Math.max(5000, Number(evidence.minimumFaultWindowMs) || 5000)) need('FAULT_OBSERVATION_TOO_SHORT', scenario);
      for (const protocol of PROTOCOLS) {
        if (!postFaultProbes.some(probe => probe.protocol === protocol && probe.decision === 'blocked')) need('POST_FAULT_BLOCKED_PROBE_MISSING_' + protocol.toUpperCase(), scenario);
      }
      for (const event of afterFault) {
        const receipt = event.kind === 'receipt' && event.actor === 'target';
        if (receipt || event.kind === 'flow' || event.kind === 'dns') {
          const probe = byProbeID.get(event.probeID);
          if (!probe || probe.protocol !== event.protocol) need(receipt ? 'POST_FAULT_TARGET_RECEIPT_UNATTRIBUTED' : 'POST_FAULT_FLOW_UNATTRIBUTED', scenario);
          else if (probe.sequence > fault.sequence) fail(receipt ? 'TARGET_REACHED_AFTER_FAULT' : 'POST_FAULT_PROBE_DISPATCHED', scenario);
          else if (!receipt) need('PRE_FAULT_PROBE_FLOW_AFTER_CUTOFF', scenario);
        }
        if (event.kind === 'state' && ['direct', 'ready'].includes(event.state)) fail('FAULT_SILENTLY_REOPENED_ROUTE', scenario);
      }
    }
  }
  const analysisVerdict = failures.length ? 'FAIL' : missing.length ? 'INCOMPLETE' : 'PASS';
  // Normalized app/server logs are not independently decoded client packet capture.
  // C has not been authorized to install a collector or perform privileged capture.
  // No caller-supplied Boolean can upgrade these logs into a route acceptance PASS.
  const targetVerdict = analysisVerdict === 'FAIL' ? 'FAIL' : evidence?.evidenceClass === 'target' ? 'INCOMPLETE' : 'NOT_RUN';
  const targetGaps = evidence?.evidenceClass === 'target' ? ['INDEPENDENT_CLIENT_CAPTURE_ADAPTER_NOT_SUPPLIED', ...(evidence?.platformAdmission?.admitted === true ? [] : ['ROUTED_PLATFORM_ISOLATION_NOT_ADMITTED'])] : ['FIXTURE_OR_LOCAL_ENDPOINTS_ARE_NOT_BROWSER_ROUTE_ACCEPTANCE'];
  return { schema: 'YNX_SYNTHETIC_LEAK_VERDICT_V1', mode: ['tor', 'nym'].includes(evidence?.mode) ? evidence.mode : null, evidenceClass: ['fixture', 'isolated', 'target'].includes(evidence?.evidenceClass) ? evidence.evidenceClass : null, analysisVerdict, targetVerdict, failures, missing, targetGaps, opensRouteMode: false };
}
