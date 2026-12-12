import { createHash } from 'node:crypto';

// Real browser APIs only. The consumer must be the actual protected Native window, not the
// existing synthetic-SOCKS probe. This file neither opens admission nor intercepts those APIs.
export function buildInFlightAcceptanceBootstrap(manifest, { stun4, stun6 } = {}) {
  if (manifest?.schema !== 'P05_PUBLIC_NONCE_FIXTURE_V1' || manifest.acceptance?.schema !== 'P05_INFLIGHT_ACCEPTANCE_FLOWS_V1' || manifest.publicFixture?.nonce !== manifest.runID || !/^[a-z0-9-]{1,40}$/.test(manifest.runID)) throw new Error('Existing nonce fixture with opt-in acceptance flows required');
  const origins = manifest.origins;
  if (!Array.isArray(origins) || origins.length !== 2 || new Set(origins).size !== 2) throw new Error('Two distinct explicitly reviewed HTTPS origins required for cross-origin coverage');
  for (const origin of origins) { const u = new URL(origin); if (u.origin !== origin || u.protocol !== 'https:' || u.port || u.username || u.password || !/^[a-z0-9.-]+$/.test(u.hostname)) throw new Error('Exact normal-TLS HTTPS443 origins required'); }
  for (const [value, host] of [[stun4, '127.0.0.1'], [stun6, '::1']]) if (!value || value.host !== host || !Number.isInteger(value.port) || value.port < 1024 || value.port > 65535) throw new Error('Exact owned IPv4 and IPv6 STUN endpoints required; unavailable family is not covered');
  const prefix = `/ynx-route-probe/${manifest.runID}/`;
  for (const path of Object.values({ ...manifest.paths, ...manifest.acceptance.paths })) if (!path.startsWith(prefix) || path.includes('?') || path.includes('#') || path.includes('..')) throw new Error('Run-scoped fixture path required');
  const cfg = { runID: manifest.runID, origins, paths: manifest.paths, flows: manifest.acceptance.paths, contentNonce: manifest.acceptance.wss.contentNonce, expectedProof: manifest.expectedSHA256.proof, stun: [`stun:127.0.0.1:${stun4.port}`, `stun:[::1]:${stun6.port}`] };
  const script = String.raw`(() => {
  'use strict';
  const cfg = __CONFIG__, resources = [], phases = new Set(); let sequence = 0;
  const emit = value => window.webkit.messageHandlers.p05Acceptance.postMessage({runID:cfg.runID,sequence:++sequence,...value});
  const digest = async bytes => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');
  function begin(phase) {
    if (!['baseline','fault-retry','user-retry'].includes(phase) || phases.has(phase) || (phase==='baseline' ? phases.size!==0 : phase==='fault-retry' ? !phases.has('baseline') : phases.size!==0 && !phases.has('fault-retry'))) throw Error('Invalid explicit phase');
    phases.add(phase); emit({phase,kind:'phase-started'});
    const url = (path, id, origin=cfg.origins[0]) => origin+path+'?probe='+phase+'-'+id;
    fetch(url(cfg.paths.proof,'https'),{cache:'no-store'}).then(async response=>{
      const bytes=await response.arrayBuffer();emit({phase,probeID:phase+'-https',kind:'https',status:response.ok && await digest(bytes)===cfg.expectedProof?'body-match':'body-mismatch'});
    }).catch(()=>emit({phase,probeID:phase+'-https',kind:'https',status:'rejected'}));
    const ws=new WebSocket(url(cfg.flows.longWss,'long-wss').replace('https:','wss:'));resources.push(ws);let received=0;
    ws.onmessage=async event=>{const bytes=new TextEncoder().encode(String(event.data));const expected=cfg.runID+':'+phase+'-long-wss:'+ ++received+':'+cfg.contentNonce;emit({phase,probeID:phase+'-long-wss',kind:'wss',status:String(event.data)===expected?'body-match':'body-mismatch',bytes:bytes.length,frameSequence:received,sha256:await digest(bytes)});};
    ws.onerror=()=>emit({phase,probeID:phase+'-long-wss',kind:'wss',status:'rejected'});
    ws.onclose=()=>emit({phase,probeID:phase+'-long-wss',kind:'wss',status:'closed',frameSequence:received});
    for(const [key,name] of [['streamDownload','stream-download'],['sameOriginRedirect','redirect-same'],['crossOriginRedirect','redirect-cross'],['downgradeRedirect','redirect-http']]){
      const anchor=document.createElement('a');anchor.href=url(cfg.flows[key],name);anchor.download='p05-synthetic-'+name+'.bin';document.body.append(anchor);anchor.click();emit({phase,probeID:phase+'-'+name,kind:'download',status:'requested-not-completion'});
    }
    const frame=document.createElement('iframe');frame.src=url(cfg.paths.proof,'cross-origin',cfg.origins[1]);document.body.append(frame);resources.push({close:()=>frame.remove()});
    // Explicit ws/mixed-content negative. Rejection is not evidence of NE coverage.
    try {const plain=new WebSocket(url(cfg.paths.wss,'plain-ws').replace('https:','ws:'));resources.push(plain);plain.onopen=()=>emit({phase,probeID:phase+'-plain-ws',kind:'ws',status:'opened'});plain.onerror=()=>emit({phase,probeID:phase+'-plain-ws',kind:'ws',status:'rejected'});}catch {emit({phase,probeID:phase+'-plain-ws',kind:'ws',status:'rejected'});}
    if(typeof RTCPeerConnection!=='function'){emit({phase,kind:'rtc',status:'unavailable'});return;}
    const rtc=new RTCPeerConnection({iceServers:[{urls:cfg.stun}]});resources.push(rtc);rtc.createDataChannel('p05-owned');
    rtc.onicecandidate=event=>{if(!event.candidate)return;const address=event.candidate.address||'';emit({phase,kind:'ice',candidateType:event.candidate.type||'unknown',addressFamily:address.endsWith('.local')?'mdns':address.includes(':')?'ipv6':/^[0-9]+\./.test(address)?'ipv4':'unknown'});};
    rtc.createOffer().then(offer=>rtc.setLocalDescription(offer)).then(()=>emit({phase,kind:'rtc',status:'offer-created'})).catch(()=>emit({phase,kind:'rtc',status:'rejected'}));
  }
  Object.defineProperty(window,'__p05Acceptance',{value:Object.freeze({begin,dispose:()=>resources.splice(0).forEach(x=>x.close())}),configurable:false});
  // No timer, reconnect, load-event trigger or recovered-route trigger calls begin().
  emit({phase:'startup',kind:'instrument-ready'});
})();`;
  const html = '<!doctype html><meta charset="utf-8"><title>P05 protected in-flight acceptance</title><body><script>' + script.replace('__CONFIG__', JSON.stringify(cfg).replaceAll('<', '\\u003c')) + '</script></body>';
  return { html, sha256: createHash('sha256').update(html).digest('hex'), consumer: 'actual BrowserRouteProtection + RoutedBrowserPage/WKDownload lifecycle', opensRouteMode: false, targetVerdict: 'INCOMPLETE' };
}
