(function () {
  'use strict';

  // Read-only display projection of the helper's existing DTOs. A returned
  // value is a single RPC report or helper self-diagnostic, never a verifier,
  // node-start result, browser OS identity, Wallet permission or funds proof.
  const MAX_VALIDATORS = 4096;
  const UINT64_MAX = '18446744073709551615';
  const owns = (value, key) => object(value) && Object.prototype.hasOwnProperty.call(value, key);
  const field = (value, key) => owns(value, key) ? value[key] : undefined;
  function object(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
  function text(value, limit = 256) {
    return typeof value === 'string' && value.length > 0 && value.length <= limit &&
      !/[<>\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value) ? value : null;
  }
  function uint(value, max = UINT64_MAX) {
    // JSON.parse has already rounded an unsafe Number. Never convert it back
    // into a string which would misleadingly look like the original integer.
    if (typeof value === 'number') {
      if (!Number.isSafeInteger(value) || value < 0 || Object.is(value, -0)) return null;
      value = String(value);
    }
    if (typeof value !== 'string' || value.length > max.length || !/^(0|[1-9][0-9]*)$/.test(value) ||
      value.length === max.length && value > max) return null;
    return value;
  }
  function power(value) { return uint(value, '9'.repeat(128)); }
  function boolean(value) { return typeof value === 'boolean' ? value : null; }
  function token(value) { return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value) ? value : null; }
  function hash(value) { return typeof value === 'string' && /^(?:0x)?[0-9a-fA-F]{64}$/.test(value) ? value : null; }
  function timestamp(value) {
    if (typeof value !== 'string' || value.length > 40) return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/.exec(value);
    if (!m) return null;
    const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (!year || month < 1 || month > 12 || day < 1 || day > days[month - 1] || hour > 23 || minute > 59 || second > 59 ||
      m[7] !== 'Z' && (Number(m[7].slice(1, 3)) > 23 || Number(m[7].slice(4)) > 59) || !Number.isFinite(Date.parse(value))) return null;
    return value; // Preserve original fractional precision; do not estimate age.
  }
  function timestampNanos(value) {
    if(typeof BigInt!=='function'||!timestamp(value))return null;
    const match=/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
    const whole=Date.parse(match[1]+match[3]);if(!Number.isSafeInteger(whole))return null;
    return BigInt(whole)*1000000n+BigInt((match[2]||'').padEnd(9,'0'));
  }
  function source(value) {
    if (!text(value, 2048)||value.includes('?')||value.includes('#')) return null;
    try {
      const u = new URL(value);
      const authority=/^http:\/\/([^/?#]+)/i.exec(value)?.[1]||'',rawIPv4=/^(127(?:\.(?:0|[1-9]\d{0,2})){3})(?::\d+)?$/.exec(authority),mapped=/^\[::ffff:([0-9a-f]{1,4}):[0-9a-f]{1,4}\]$/i.exec(u.hostname);
      const ipv6Loopback=u.hostname==='[::1]'||Boolean(mapped&&(parseInt(mapped[1],16)>>>8)===127);
      const loopback=Boolean(rawIPv4&&rawIPv4[1]===u.hostname)||ipv6Loopback&&/^\[[0-9a-f:.]+\](?::\d+)?$/i.test(authority);
      return (u.protocol==='https:'||u.protocol==='http:'&&loopback) && u.hostname && !u.username && !u.password && !u.hash && !u.search ? value : null;
    } catch { return null; }
  }
  function code(value) { return typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/.test(value) ? value : null; }
  function report(reports, name, accepted) {
    if (!accepted) return { meta: { status: 'unavailable', code: 'RPC_REPORT_NOT_SUPPLIED' }, data: null };
    const item = field(reports, name);
    if (field(item, 'status') !== 'reported') {
      const reportCode=code(field(item,'code'))||'REPORT_NOT_SUPPLIED',meta={status:'unavailable',code:reportCode},http=field(item,'upstreamHttpStatus');
      if(reportCode==='RPC_HTTP_ERROR'&&Number.isInteger(http)&&http>=100&&http<=599)meta.upstreamHttpStatus=http;
      return {meta,data:null};
    }
    const data = field(item, 'data');
    const meta = {status:'reported',code:null};
    if (field(item,'observedAt') !== undefined) meta.observedAt=timestamp(field(item,'observedAt'));
    if (field(item,'latencyMicros') !== undefined) meta.latencyMicros=typeof field(item,'latencyMicros')==='string'?uint(field(item,'latencyMicros')):null;
    return object(data) ? {meta,data} : {meta:{status:'unavailable',code:'INVALID_REPORT_DATA'},data:null};
  }
  function sourceBoundReport(reports,name,accepted,expected) {
    const result=report(reports,name,accepted);
    if(result.meta.status==='reported'&&(!expected||field(field(reports,name),'source')!==expected))return {meta:{status:'unavailable',code:'RPC_SOURCE_MISMATCH'},data:null};
    return result;
  }
  function statusView(data) {
    if (!data) return null;
    const validatorCount=uint(field(data,'validatorCount'));
    let readyValidatorCount=uint(field(data,'readyValidatorCount'));
    // Ready validators are a subset of the configured set. Keep the raw RPC
    // report in diagnostics, but do not render a contradictory ratio.
    if(validatorCount!==null&&readyValidatorCount!==null&&
      (readyValidatorCount.length>validatorCount.length||readyValidatorCount.length===validatorCount.length&&readyValidatorCount>validatorCount))readyValidatorCount=null;
    return {
      network: text(field(data, 'network')), chainId: uint(field(data, 'chainId')), height: uint(field(data, 'height')),
      latestBlockHash: hash(field(data, 'latestBlockHash')), latestBlockTime: timestamp(field(data, 'latestBlockTime')),
      validatorCount, readyValidatorCount,
      pendingTxCount: uint(field(data, 'pendingTxCount')), catchingUp: boolean(field(data, 'catchingUp'))
    };
  }
  function blockView(data) {
    if (!data) return null;
    const transactions = field(data, 'transactions');
    const legacyCount=Array.isArray(transactions)?String(transactions.length):null;
    // Canonical outer transactionOrder is projected only by the typed helper
    // sample below. A legacy array must not turn an unparsed PQ block into 0.
    const countKnown=!owns(data,'transactionOrder')&&(!owns(data,'cometTransactionCount')||uint(field(data,'cometTransactionCount'))===legacyCount);
    return {
      height: uint(field(data, 'height')), hash: hash(field(data, 'hash')), parentHash: hash(field(data, 'parentHash')),
      time: timestamp(field(data, 'time')), validator: token(field(data, 'validator')),
      transactionCount: countKnown?legacyCount:null
    };
  }
  const sameHash=(a,b)=>!!a&&!!b&&a.toLowerCase().replace(/^0x/,'')===b.toLowerCase().replace(/^0x/,'');
  function blockWindow(data,statusModel,base) {
    if (!data || field(data,'version')!=='YNX-NETWORK-RPC-BLOCK-WINDOW/v1' ||
        uint(field(data,'headHeight'))!==statusModel?.height || !statusModel?.height || typeof BigInt!=='function') return null;
    const entries=field(data,'blocks');
    if (!Array.isArray(entries)||!entries.length||entries.length>4) return null;
    // A window is anchored to the queried head even when /status does not
    // supply a head hash. Older rows alone cannot stand in for the latest tip.
    const first=entries[0],headBlock=field(first,'status')==='reported'?blockView(field(first,'data')):null;
    if(!headBlock||field(first,'source')!==base+'/blocks/'+statusModel.height||headBlock.height!==statusModel.height||!headBlock.hash||!headBlock.time||statusModel.latestBlockHash&&!sameHash(statusModel.latestBlockHash,headBlock.hash))return null;
    const head=BigInt(statusModel.height),rows=[],rawRows=[];
    for(let i=0;i<entries.length;i++) {
      const item=entries[i];if(field(item,'status')!=='reported'||field(item,'source')!==base+'/blocks/'+(head-BigInt(i)).toString())continue;
      const raw=field(item,'data'),b=blockView(raw);
      if(!b||b.height!==(head-BigInt(i)).toString()||!b.hash||!b.time)continue;
      if(i===0&&statusModel.latestBlockHash&&!sameHash(statusModel.latestBlockHash,b.hash))continue;
      b.source=field(item,'source');b.observedAt=timestamp(field(item,'observedAt'));rows.push(b);rawRows.push(raw);
    }
    let averageSeconds=null,tps=null,intervals=0,elapsedSeconds=null,linked=true;
    for(let i=1;i<rows.length;i++)if(BigInt(rows[i-1].height)!==BigInt(rows[i].height)+BigInt(1)||!sameHash(rows[i-1].parentHash,rows[i].hash)||timestampNanos(rows[i-1].time)<=timestampNanos(rows[i].time))linked=false;
    const continuity=rawRows.length!==entries.length?'PARTIAL':linked?'CONTIGUOUS':'INCONSISTENT';
    if(rows.length>=2) {
      const elapsedNanos=timestampNanos(rows[0].time)-timestampNanos(rows.at(-1).time);
      if(continuity==='CONTIGUOUS'&&elapsedNanos>0n&&elapsedNanos<=BigInt(Number.MAX_SAFE_INTEGER)) {
        elapsedSeconds=Number(elapsedNanos)/1e9;intervals=rows.length-1;averageSeconds=elapsedSeconds/intervals;
        // Count only explicit arrays in the returned RPC projection and only
        // the newer blocks in (oldestTime,newestTime]. null is not zero TPS.
        if(rows.slice(0,-1).every(b=>b.transactionCount!==null))tps=rows.slice(0,-1).reduce((n,b)=>n+Number(b.transactionCount),0)/elapsedSeconds;
      }
    }
    const transactions=[];let transactionListsComplete=rawRows.length===entries.length&&rawRows.length>0;
    for(let i=0;i<rawRows.length;i++) {
      const list=field(rawRows[i],'transactions');if(!Array.isArray(list)){transactionListsComplete=false;continue;}
      if(rows[i].transactionCount===null)transactionListsComplete=false;
      let validList=list.length<=20;if(!validList)transactionListsComplete=false;
      for(const tx of list.slice(-20).reverse()) {
        const id=hash(typeof tx==='string'?tx:field(tx,'hash'));
        if(!id||transactions.some(t=>sameHash(t.hash,id))){validList=false;transactionListsComplete=false;continue;}
        transactions.push({hash:id,height:rows[i].height,blockHash:rows[i].hash,time:rows[i].time,source:rows[i].source,observedAt:rows[i].observedAt});
      }
      if(!validList)rows[i].transactionCount=null;
    }
    if(transactions.length>20)transactionListsComplete=false;
    if(!transactionListsComplete)tps=null;
    return {rows,averageSeconds,tps,intervals,elapsedSeconds,continuity,transactions:transactions.slice(0,20),transactionListsComplete};
  }
  function transactionSampleView(data,statusModel,windowRows,windowReports,base) {
    if(typeof BigInt!=='function'||!object(data)||field(data,'version')!=='YNX-NETWORK-RPC-TRANSACTION-SAMPLE/v1'||field(data,'classification')!=='RPC_ONLY'||field(data,'authority')!==false)return null;
    const state=field(data,'code');if(!['REPORTED','EMPTY','PARTIAL','UNAVAILABLE','NOT_SUPPLIED','INVALID_REPORT'].includes(state))return null;
    const counts={};for(const name of ['headHeight','fromHeight','toHeight','requestedBlocks','acceptedBlocks','scannedTransactions','validTransactions','invalidTransactions','duplicateTransactions','maxTransactions','returned']){const value=field(data,name);counts[name]=typeof value==='string'?uint(value):null;if(counts[name]===null)return null;}
    const requested=Number(counts.requestedBlocks),returned=Number(counts.returned),listsComplete=field(data,'listsComplete'),truncated=field(data,'truncated');
    if(requested>4||Number(counts.acceptedBlocks)>requested||counts.maxTransactions!=='20'||returned>20||typeof listsComplete!=='boolean'||typeof truncated!=='boolean')return null;
    const rawBlocks=field(data,'blocks'),rawTransactions=field(data,'transactions');if(!Array.isArray(rawBlocks)||rawBlocks.length!==requested||!Array.isArray(rawTransactions)||rawTransactions.length!==returned)return null;
    if(requested===0){if(returned||counts.headHeight!=='0'||counts.fromHeight!=='0'||counts.toHeight!=='0'||!['NOT_SUPPLIED','UNAVAILABLE','INVALID_REPORT'].includes(state))return null;}
    else if(counts.headHeight!==statusModel?.height||counts.toHeight!==counts.headHeight||BigInt(counts.headHeight)<BigInt(requested)||BigInt(counts.fromHeight)!==BigInt(counts.headHeight)-BigInt(requested)+1n)return null;
    const blocks=[],seenHeights=new Set();let reportedSum=0n,acceptedCount=0;
    for(const value of rawBlocks){
      const height=typeof field(value,'height')==='string'?uint(field(value,'height')):null,blockCode=code(field(value,'code')),url=source(field(value,'source')),observedAt=timestamp(field(value,'observedAt')),blockHash=field(value,'blockHash')===null?null:hash(field(value,'blockHash')),time=field(value,'time')===null?null:timestamp(field(value,'time')),format=field(value,'format'),complete=field(value,'listsComplete'),body=field(value,'bodySHA256'),count=field(value,'reportedTransactions');
      const completeCount=complete===true&&['REPORTED','EMPTY'].includes(blockCode);
      // The helper records the array length before checking its contents. The
      // original length can remain in diagnostics when a list fails validation.
      const diagnosticCount=complete===false&&format!==null&&blockHash&&time&&body!==null&&
        ['INVALID_TRANSACTION_LIST','DUPLICATE_TRANSACTION_HASH','TRANSACTION_COUNT_MISMATCH'].includes(blockCode);
      if(!height||seenHeights.has(height)||BigInt(height)<BigInt(counts.fromHeight)||BigInt(height)>BigInt(counts.toHeight)||!blockCode||!url||!observedAt||field(value,'blockHash')!==null&&!blockHash||field(value,'time')!==null&&!time||![null,'transactionOrder','transactions'].includes(format)||typeof complete!=='boolean'||body!==null&&(typeof body!=='string'||!/^[a-f0-9]{64}$/.test(body))||count!==null&&(typeof count!=='string'||uint(count)===null||!completeCount&&!diagnosticCount))return null;
      if(completeCount&&(count===null||!blockHash||!time||!body||format===null||blockCode==='EMPTY'&&count!=='0'||blockCode==='REPORTED'&&count==='0'))return null;
      if(count!==null)reportedSum+=BigInt(count);if(blockHash)acceptedCount++;
      const expected=base?base.replace(/\/+$/,'')+'/blocks/'+height:null;
      if(!expected||url!==expected)return null;
      if(blockHash){const original=Array.isArray(windowReports)?windowReports.find(r=>field(field(r,'data'),'height')!==undefined&&uint(field(field(r,'data'),'height'))===height):null;
        if(!windowRows.some(b=>b.height===height&&sameHash(b.hash,blockHash)&&(!time||b.time===time))||field(original,'status')!=='reported'||field(original,'source')!==expected||field(original,'observedAt')!==observedAt)return null;}
      seenHeights.add(height);blocks.push({height,code:blockCode,source:url,observedAt,bodySHA256:body,blockHash,time,format,listsComplete:complete,reportedTransactions:completeCount?count:null});
    }
    const transactions=[],seen=new Set();
    for(const value of rawTransactions){const id=hash(field(value,'hash')),height=typeof field(value,'height')==='string'?uint(field(value,'height')):null,blockHash=hash(field(value,'blockHash')),time=timestamp(field(value,'time')),url=source(field(value,'source')),observedAt=timestamp(field(value,'observedAt')),binding=blocks.find(b=>b.height===height&&sameHash(b.blockHash,blockHash));if(!id||seen.has(id.toLowerCase().replace(/^0x/,''))||!binding||!time||!url||!observedAt||binding.time!==time||binding.source!==url||binding.observedAt!==observedAt)return null;seen.add(id.toLowerCase().replace(/^0x/,''));transactions.push({hash:id,height,blockHash,time,source:url,observedAt});}
    const valid=BigInt(counts.validTransactions),scanned=BigInt(counts.scannedTransactions);
    if(scanned!==valid+BigInt(counts.invalidTransactions)+BigInt(counts.duplicateTransactions)||scanned!==reportedSum||String(acceptedCount)!==counts.acceptedBlocks||truncated!==(valid>20n)||BigInt(returned)!==(valid>20n?20n:valid)||requested>0&&listsComplete!==blocks.every(b=>b.listsComplete)||listsComplete&&(counts.acceptedBlocks!==counts.requestedBlocks||counts.invalidTransactions!=='0'||counts.duplicateTransactions!=='0'))return null;
    for(const block of blocks)if(block.listsComplete){const displayed=BigInt(transactions.filter(tx=>tx.height===block.height).length),reported=BigInt(block.reportedTransactions);if(displayed>reported||!truncated&&displayed!==reported)return null;}
    if(state==='REPORTED'&&(!listsComplete||valid===0n)||state==='PARTIAL'&&(listsComplete||valid===0n)||['NOT_SUPPLIED','UNAVAILABLE','INVALID_REPORT'].includes(state)&&(listsComplete||valid!==0n))return null;
    if(state==='EMPTY'&&(!requested||!listsComplete||truncated||returned||counts.scannedTransactions!=='0'||counts.validTransactions!=='0'||blocks.some(b=>b.reportedTransactions!=='0')))return null;
    if(['NOT_SUPPLIED','UNAVAILABLE','INVALID_REPORT'].includes(state)&&returned)return null;
    return {classification:'RPC_ONLY',authority:false,code:state,...counts,listsComplete,truncated,transactions,blocks};
  }
  // A separately labeled, bounded index response. These are RPC-reported
  // transaction identities, not block inclusion, current index coverage, TPS,
  // Wallet approval, or an independent source of finality.
  function transactionIndexView(data,statusModel,base){
    const expected=['version','classification','authority','endpoint','observedAt','bodySHA256','headHeight','returned','limit','transactions'];
    if(!object(data)||Object.keys(data).length!==expected.length||Object.keys(data).some(key=>!expected.includes(key))||
       data.version!=='YNX-NETWORK-RPC-INDEX-SAMPLE/v1'||data.classification!=='RPC_ONLY'||data.authority!==false||
       !base||data.endpoint!==base.replace(/\/+$/,'')+'/txs?page=1&limit=5'||!timestamp(data.observedAt)||
       typeof data.bodySHA256!=='string'||!/^[a-f0-9]{64}$/.test(data.bodySHA256)||
       typeof data.headHeight!=='string'||uint(data.headHeight)!==statusModel?.height||!statusModel?.height||
       data.limit!=='5'||!Array.isArray(data.transactions)||data.transactions.length>5||
       data.returned!==String(data.transactions.length)||typeof BigInt!=='function')return null;
    const rows=[],seen=new Set();let previous=BigInt(data.headHeight);
    for(const row of data.transactions){
      const keys=['hash','height','blockHash','time','source','observedAt'];
      if(!object(row)||Object.keys(row).length!==keys.length||Object.keys(row).some(key=>!keys.includes(key))||
         !hash(row.hash)||typeof row.height!=='string'||uint(row.height)===null||row.height==='0'||
         !hash(row.blockHash)||!timestamp(row.time)||row.source!==data.endpoint||row.observedAt!==data.observedAt)return null;
      const height=BigInt(row.height),identity=row.hash.toLowerCase().replace(/^0x/,'');
      if(height>previous||seen.has(identity))return null;
      previous=height;seen.add(identity);rows.push({hash:row.hash,height:row.height,blockHash:row.blockHash,time:row.time,source:row.source,observedAt:row.observedAt});
    }
    return {endpoint:data.endpoint,observedAt:data.observedAt,bodySHA256:data.bodySHA256,headHeight:data.headHeight,transactions:rows};
  }
  function validatorsView(data) {
    const rows = field(data, 'validators');
    if (!Array.isArray(rows)) return null;
    const result = { count: String(rows.length), items: [], votingPowerTotal: null, distribution: null,
      distributionReason: null, truncated: rows.length > MAX_VALIDATORS };
    const seen = new Set();
    let complete = true;
    for (const row of rows.slice(0, MAX_VALIDATORS)) {
      const item = { address: token(field(row, 'address')), moniker: text(field(row, 'moniker')),
        votingPower: power(field(row, 'votingPower')), active: boolean(field(row, 'active')) };
      if (!item.address || seen.has(item.address) || item.votingPower === null) complete = false;
      seen.add(item.address); result.items.push(item);
    }
    if (result.truncated) result.distributionReason = 'VALIDATOR_LIMIT';
    else if (!complete) result.distributionReason = 'INCOMPLETE_VOTING_POWER';
    else if (typeof BigInt !== 'function') result.distributionReason = 'BIGINT_UNAVAILABLE';
    else {
      const total = result.items.reduce((sum, row) => sum + BigInt(row.votingPower), BigInt(0));
      result.votingPowerTotal = total.toString();
      if (total === BigInt(0)) result.distributionReason = 'ZERO_VOTING_POWER';
      else result.distribution = result.items.map(row => ({ address: row.address, moniker: row.moniker,
        votingPower: row.votingPower, shareBps: Number(BigInt(row.votingPower) * BigInt(10000) / total) }));
    }
    return result;
  }
  function allowedFields(value, keys) {
    return object(value) && Object.keys(value).every(key => keys.includes(key));
  }
  function activityCount(value) {
    // This native DTO explicitly transports counts as decimal strings. Even a
    // safe Number is a different wire shape; an absent count is never zero.
    return typeof value === 'string' ? uint(value) : null;
  }
  function synchronization(value, context, now = Date.now()) {
    const base = ['code','localHeight','targetHeight','catchingUp'];
    const nullable = ['source','updatedAt','expiresAt','runId','generation','networkIdentity'];
    const keys = [...base,...nullable,'networkId32Observed','authority','isolatedFixture'];
    const empty = state => ({code:state,localHeight:null,targetHeight:null,peerCount:null,catchingUp:null,source:null,
      updatedAt:null,expiresAt:null,runId:null,generation:null,networkIdentity:null,
      networkId32Observed:false,authority:false,isolatedFixture:false});
    if (!object(value)) return null;
    // The original four-field NOT_SUPPLIED shape remains readable. It cannot
    // carry any sample, identity, permission or successful synchronization.
    if (Object.keys(value).length === 4 && base.every(key=>owns(value,key)) &&
        value.code==='NOT_SUPPLIED' && value.localHeight===null && value.targetHeight===null && value.catchingUp===null) return empty('NOT_SUPPLIED');
    if (!allowedFields(value,[...keys,'peerCount']) || keys.some(key=>!owns(value,key)) || value.authority!==false ||
        value.networkId32Observed!==false || typeof value.isolatedFixture!=='boolean') return null;
    const rawPeerCount=owns(value,'peerCount') ? value.peerCount : null;
    const peerCount=typeof rawPeerCount==='string' ? uint(rawPeerCount,'4294967295') : null;
    if (rawPeerCount!==null && peerCount===null) return null;
    if (['NOT_SUPPLIED','NOT_RUNNING','UNAVAILABLE','EXPIRED'].includes(value.code)) {
      return value.localHeight===null && value.targetHeight===null && value.catchingUp===null &&
        peerCount===null && nullable.every(key=>value[key]===null) && value.isolatedFixture===false ? empty(value.code) : null;
    }
    if (value.code!=='ISOLATED_PROCESS_REPORTED' || value.isolatedFixture!==true ||
        value.source!=='owned-process-unix-comet' || typeof value.localHeight!=='string' ||
        uint(value.localHeight,'9223372036854775807')===null || value.targetHeight!==null ||
        typeof value.catchingUp!=='boolean' || !token(value.runId) ||
        typeof value.generation!=='string' || uint(value.generation)===null ||
        field(context,'mode')!=='isolated-lifecycle-fixture' || field(context,'stage')!=='running' ||
        field(context,'processOwned')!==true || field(context,'runId')!==value.runId ||
        owns(context,'generation') && context.generation!==value.generation) return null;
    const updated=timestamp(value.updatedAt),expires=timestamp(value.expiresAt),identity=value.networkIdentity;
    const identityKeys=['nativeChainId','nativeGenesisSHA256','cometChainId','cometGenesisSHA256'];
    if (!updated?.endsWith('Z') || !expires?.endsWith('Z') || !Number.isFinite(now) ||
        !allowedFields(identity,identityKeys) || identityKeys.some(key=>!owns(identity,key)) ||
        typeof identity.nativeChainId!=='string' || uint(identity.nativeChainId,'9223372036854775807')===null || identity.nativeChainId==='0' ||
        !/^[a-f0-9]{64}$/.test(identity.nativeGenesisSHA256) || !/^[a-f0-9]{64}$/.test(identity.cometGenesisSHA256) ||
        !text(identity.cometChainId,128)) return null;
    const start=Date.parse(updated),end=Date.parse(expires);
    if (end<=start || end-start>3000 || start>now+1000) return null;
    if (end<=now) return empty('EXPIRED');
    return {code:value.code,localHeight:value.localHeight,targetHeight:null,peerCount,catchingUp:value.catchingUp,
      source:value.source,updatedAt:updated,expiresAt:expires,runId:value.runId,generation:value.generation,
      networkIdentity:Object.fromEntries(identityKeys.map(key=>[key,identity[key]])),
      networkId32Observed:false,authority:false,isolatedFixture:true};
  }
  function nodeDiagnostics(value, context) {
    if (!allowedFields(value,['code','authority','logs','synchronization','recovery']) || value.authority!==false || !['LOCAL_OBSERVATION_ONLY','UNAVAILABLE'].includes(value.code)) return null;
    const logs=value.logs, sync=value.synchronization, recovery=value.recovery;
    if(!allowedFields(logs,['code','runId','authority','stdout','stderr']) || logs.authority!==false || !['NOT_SUPPLIED','UNAVAILABLE','CAPTURING','CAPTURED','INCOMPLETE'].includes(logs.code) || typeof logs.runId!=='string' || logs.runId.length>128) return null;
    const syncModel=synchronization(sync,{...context,runId:logs.runId});if(!syncModel)return null;
    if(!allowedFields(recovery,['code','autoRestart','storedPIDIsControlHandle','processOwned','priorEffectUnknown']) || !['IDLE','OWNED_RUNNING','RECONCILING'].includes(recovery.code) || recovery.autoRestart!==false || recovery.storedPIDIsControlHandle!==false || typeof recovery.processOwned!=='boolean' || typeof recovery.priorEffectUnknown!=='boolean') return null;
    function stream(v){
      if(v===null)return null;
      if(!allowedFields(v,['text','encoding','capturedBytes','observedBytes','droppedBytes','truncated','wireTruncated','complete','sha256']) || typeof v.text!=='string' || v.text.length>1536 || v.encoding!=='utf-8-with-replacement' || activityCount(v.capturedBytes)===null || v.observedBytes!==null&&activityCount(v.observedBytes)===null || v.droppedBytes!==null&&activityCount(v.droppedBytes)===null || v.truncated!==null&&typeof v.truncated!=='boolean' || typeof v.wireTruncated!=='boolean' || typeof v.complete!=='boolean' || v.sha256!==undefined&&hash(v.sha256)===null)return undefined;
      // Child output stays literal text, including markup and newlines. It is
      // never interpreted as HTML, a sync protocol or an authorization claim.
      return {text:v.text,encoding:v.encoding,capturedBytes:v.capturedBytes,observedBytes:v.observedBytes,droppedBytes:v.droppedBytes,truncated:v.truncated,wireTruncated:v.wireTruncated,complete:v.complete,sha256:v.sha256||null};
    }
    const stdout=stream(logs.stdout),stderr=stream(logs.stderr);if(stdout===undefined||stderr===undefined)return null;
    return {code:value.code,authority:false,logs:{code:logs.code,runId:token(logs.runId),authority:false,stdout,stderr},synchronization:syncModel,recovery:{code:recovery.code,autoRestart:false,storedPIDIsControlHandle:false,processOwned:recovery.processOwned,priorEffectUnknown:recovery.priorEffectUnknown}};
  }
  function activityNode(value) {
    const keys = ['code', 'stage', 'mode', 'processOwned', 'capacityComplete', 'usedBytes', 'limitBytes', 'freeBytes', 'diagnostics'];
    if (!allowedFields(value, keys)) return null;
    const model = {
      code: code(field(value, 'code')), stage: text(field(value, 'stage')), mode: text(field(value, 'mode')),
      processOwned: boolean(field(value, 'processOwned')), capacityComplete: boolean(field(value, 'capacityComplete')),
      usedBytes: activityCount(field(value, 'usedBytes')), limitBytes: activityCount(field(value, 'limitBytes')),
      freeBytes: activityCount(field(value, 'freeBytes'))
    };
    if (!['UNSUPPORTED', 'NOT_SUPPLIED', 'UNAVAILABLE'].includes(model.code) || model.processOwned === null || model.capacityComplete === null) return null;
    if (model.capacityComplete && [model.usedBytes, model.limitBytes, model.freeBytes].includes(null)) model.capacityComplete = null;
    if (owns(value,'diagnostics')) model.diagnostics=nodeDiagnostics(value.diagnostics,model);
    return model;
  }
  function activityParticipation(value) {
    const keys = ['code', 'configured', 'walletPublisherConfigured', 'stopped', 'entries', 'unknownEntries'];
    if (!allowedFields(value, keys)) return null;
    const model = {
      code: code(field(value, 'code')), configured: boolean(field(value, 'configured')),
      walletPublisherConfigured: boolean(field(value, 'walletPublisherConfigured')), stopped: boolean(field(value, 'stopped')),
      entries: activityCount(field(value, 'entries')), unknownEntries: activityCount(field(value, 'unknownEntries'))
    };
    return ['NOT_SUPPLIED', 'UNAVAILABLE', 'REVOKED', 'UNSUPPORTED', 'CONFIGURED'].includes(model.code) &&
      model.configured !== null && model.walletPublisherConfigured !== null && model.stopped !== null ? model : null;
  }
  function activityResourceSource(value) {
    const keys = ['code', 'nativeLinked', 'current', 'partialAcquired', 'cleanupPending', 'physicalComplete', 'firstCauseCode', 'productionEnabled'];
    if (!allowedFields(value, keys) || field(value, 'productionEnabled') !== false) return null;
    const model = {code: code(field(value, 'code')), nativeLinked: boolean(field(value, 'nativeLinked')), current: boolean(field(value, 'current')), partialAcquired: boolean(field(value, 'partialAcquired')), cleanupPending: boolean(field(value, 'cleanupPending')), physicalComplete: boolean(field(value, 'physicalComplete')), productionEnabled: false};
    if (!['NOT_SUPPLIED', 'NOT_ADMITTED', 'CURRENT', 'RETIRED'].includes(model.code) || Object.values(model).includes(null) ||
        model.current !== (model.code === 'CURRENT') || model.current && (!model.nativeLinked || model.cleanupPending || model.physicalComplete) ||
        model.cleanupPending && model.physicalComplete || !model.nativeLinked && (model.partialAcquired || model.code !== 'NOT_SUPPLIED')) return null;
    if (field(value, 'firstCauseCode') !== undefined) {
      const cause = field(value, 'firstCauseCode');
      if (typeof cause !== 'string' || !/^(NOT_SUPPLIED|RETIRED|CANCELED|DEADLINE|SOURCE_ERROR|NETWORK_RESOURCE_NATIVE(_CLAIM)?_[0-9]{1,10})$/.test(cause)) return null;
      model.firstCauseCode = cause;
    }
    return model;
  }
  function activityResource(value) {
    const counts = ['osMeasuredChildren', 'osUserMicros', 'osSystemMicros', 'osPeakRSSBytes'];
    const keys = ['code', 'state', 'activeWorkers', 'verifiedJobs', 'verifiedBytes', 'rewards', 'productionEnabled', 'source', 'containmentMode', ...counts];
    if (!allowedFields(value, keys) || field(value, 'rewards') !== 'NOT_AUTHORIZED' || field(value, 'productionEnabled') !== false) return null;
    const model = {
      code: code(field(value, 'code')), state: field(value, 'state') === undefined ? null : field(value, 'state'), activeWorkers: activityCount(field(value, 'activeWorkers')),
      verifiedJobs: activityCount(field(value, 'verifiedJobs')), verifiedBytes: activityCount(field(value, 'verifiedBytes')),
      rewards: 'NOT_AUTHORIZED', productionEnabled: false
    };
    const unavailableState = model.state === null && model.code === 'UNAVAILABLE';
    const disabledContradiction = model.code === 'DISABLED' &&
      (model.state === 'running' || model.activeWorkers !== null && model.activeWorkers !== '0');
    if (!['UNAVAILABLE', 'DISABLED', 'CONTROLLED_SANDBOX', 'UNKNOWN'].includes(model.code) ||
      !['disabled', 'stopped', 'running'].includes(model.state) && !unavailableState || disabledContradiction) return null;
    for (const key of counts) {
      if (field(value, key) !== undefined) {
        model[key] = activityCount(field(value, key));
        if (model[key] === null) return null;
      }
    }
    if (field(value, 'containmentMode') !== undefined) {
      model.containmentMode = text(field(value, 'containmentMode'));
      if (!model.containmentMode) return null;
    }
    if (field(value, 'source') !== undefined) {
      model.source = activityResourceSource(field(value, 'source'));
      if (!model.source) return null;
    }
    return model;
  }
  function activityView(value) {
    // Only this versioned status DTO is recognized. No omitted/true authority
    // flags or extra grant claims can be normalized into a benign display.
    if (!object(value) || Object.keys(value).some(key => !['version', 'authority', 'productionGrant', 'node', 'participation', 'resource'].includes(key)) ||
      field(value, 'version') !== 'YNX-NETWORK-LOCAL-ACTIVITY/v1' || field(value, 'authority') !== false ||
      field(value, 'productionGrant') !== false) return null;
    return {
      version: 'YNX-NETWORK-LOCAL-ACTIVITY/v1', authority: false, productionGrant: false,
      node: activityNode(field(value, 'node')), participation: activityParticipation(field(value, 'participation')),
      resource: activityResource(field(value, 'resource'))
    };
  }
  function nativeView(input) {
    const native = field(input, 'native'), peer = field(native, 'peer'), result = field(native, 'result'), status = field(result, 'status');
    // This is the existing helper's status self-call only. Do not consume
    // unrelated native payloads, RPC nodeIdentity, permission claims or meters.
    if (field(input, 'browserIdentityVerified') !== false || field(native, 'version') !== 'YNX-NETWORK-LOCAL-IPC/v1' ||
      field(native, 'code') !== 'OK' || field(peer, 'nativeIPCVerified') !== true || field(peer, 'browserIdentityVerified') !== false ||
      !object(status)) return null;
    const control = field(status, 'nodeControl'), resource = field(status, 'resourceContribution');
    return {
      scope: 'helper-self-diagnostic', service: text(field(status, 'service')),
      nodeControl: control === 'unavailable' ? control : null,
      resourceContribution: ['disabled', 'unavailable'].includes(resource) ? resource : null,
      participation: null,
      activity: activityView(field(status, 'activity')),
      peer: { uid: uint(field(peer, 'uid'), '4294967295'), pid: uint(field(peer, 'pid'), '2147483647'),
        credentialSource: token(field(peer, 'credentialSource')), nativeIPCVerified: true },
      browserIdentityVerified: false, authority: false
    };
  }
  function project(nodeReport, nativeStatus) {
    const base=source(field(nodeReport,'source'));
    const accepted = field(nodeReport, 'classification') === 'RPC_ONLY' && base!==null;
    const reports = field(nodeReport, 'reports');
    const prefix=accepted?base.replace(/\/+$/,''):null;
    const status=sourceBoundReport(reports,'status',accepted,prefix&&prefix+'/status');
    const statusModel = statusView(status.data);
    const block=statusModel?.height!==null&&statusModel?.height!==undefined?sourceBoundReport(reports,'latestBlock',accepted,prefix+'/blocks/'+statusModel.height):report(reports,'latestBlock',accepted);
    const validators=sourceBoundReport(reports,'validators',accepted,prefix&&prefix+'/validators'),recent=sourceBoundReport(reports,'recentBlocks',accepted,base),recentTransactions=report(reports,'recentTransactions',accepted),index=report(reports,'transactionIndex',accepted);
    let blockModel = blockView(block.data);
    if(blockModel){blockModel.source=field(field(reports,'latestBlock'),'source')??null;blockModel.observedAt=block.meta.observedAt??null;}
    // A latest-block row belongs to the one reported status height which the
    // helper queried. Inconsistent/unsafe numbers never become a recent series.
    if (blockModel && (statusModel?.height === null || !statusModel || blockModel.height === null || blockModel.height !== statusModel.height || statusModel.latestBlockHash && !sameHash(statusModel.latestBlockHash,blockModel.hash))) {
      blockModel = null; block.meta = { status: 'unavailable', code: 'BLOCK_HEIGHT_NOT_BOUND' };
    }
    const sample=blockWindow(recent.data,statusModel,prefix);
    const hasTypedSample=field(reports,'recentTransactions')!==undefined,sampleCandidate=transactionSampleView(recentTransactions.data,statusModel,sample?.rows||[],field(recent.data,'blocks'),base);
    const transactionSample=sampleCandidate&&field(field(reports,'recentTransactions'),'source')===base&&recentTransactions.meta.observedAt?sampleCandidate:null;
    if(hasTypedSample){
      if(recentTransactions.meta.status==='reported'&&!transactionSample)recentTransactions.meta={...recentTransactions.meta,status:'unavailable',code:typeof BigInt==='function'?'INVALID_TRANSACTION_SAMPLE':'BIGINT_UNAVAILABLE'};
      for(const b of sample?.rows||[]){const detail=transactionSample?.blocks.find(row=>row.height===b.height&&sameHash(row.blockHash,b.hash));b.transactionCount=detail?.listsComplete&&['REPORTED','EMPTY'].includes(detail.code)?detail.reportedTransactions:null;}
      if(blockModel){const detail=transactionSample?.blocks.find(row=>row.height===blockModel.height&&sameHash(row.blockHash,blockModel.hash));blockModel.transactionCount=detail?.listsComplete&&['REPORTED','EMPTY'].includes(detail.code)?detail.reportedTransactions:null;}
      if(sample){sample.tps=null;if(sample.intervals>0&&sample.rows.slice(0,-1).every(b=>b.transactionCount!==null)){const total=sample.rows.slice(0,-1).reduce((n,b)=>n+BigInt(b.transactionCount),0n);if(total<=BigInt(Number.MAX_SAFE_INTEGER)&&sample.elapsedSeconds>0)sample.tps=Number(total)/sample.elapsedSeconds;}}
    }else if(blockModel&&sample){const matching=sample.rows.find(row=>row.height===blockModel.height&&sameHash(row.hash,blockModel.hash));if(matching)blockModel.transactionCount=matching.transactionCount;}
    const indexCandidate=transactionIndexView(index.data,statusModel,base);
    const indexSample=indexCandidate&&field(field(reports,'transactionIndex'),'source')===base&&
      field(field(reports,'transactionIndex'),'observedAt')===indexCandidate.observedAt&&
      transactionSample?.code==='NOT_SUPPLIED'&&!transactionSample.listsComplete&&!transactionSample.truncated&&
      transactionSample.requestedBlocks!=='0'&&transactionSample.acceptedBlocks===transactionSample.requestedBlocks&&
      transactionSample.scannedTransactions==='0'&&transactionSample.invalidTransactions==='0'&&transactionSample.duplicateTransactions==='0'&&
      transactionSample.blocks.every(row=>row.code==='TRANSACTIONS_NOT_SUPPLIED'&&!row.listsComplete&&row.blockHash&&row.time&&row.bodySHA256)?indexCandidate:null;
    if(index.meta.status==='reported'&&!indexSample)index.meta={...index.meta,status:'unavailable',code:typeof BigInt==='function'?'INVALID_INDEX_REPORT':'BIGINT_UNAVAILABLE'};
    return {
      classification: 'RPC_ONLY', authority: false, source: accepted?base:null,
      reports: { status: status.meta, latestBlock: block.meta, validators: validators.meta, recentBlocks:recent.meta, recentTransactions:recentTransactions.meta, transactionIndex:index.meta },
      status: statusModel, latestBlock: blockModel, recentBlocks:sample?.rows||[], blockWindowContinuity:sample?.continuity??null, metrics:sample?{averageBlockSeconds:sample.averageSeconds,rpcSampleTPS:sample.tps,intervals:sample.intervals}:null,
      recentTransactions:hasTypedSample?transactionSample?.transactions||[]:sample?.transactions||[],transactionListsComplete:hasTypedSample?transactionSample?.listsComplete===true&&!transactionSample.truncated:sample?.transactionListsComplete===true,transactionSample,transactionIndex:indexSample,
      receivedAt:accepted?timestamp(field(nodeReport,'receivedAt')):null,
      statusLatencyMicros:status.meta.latencyMicros??null,
      validators: validatorsView(validators.data), native: nativeView(nativeStatus)
    };
  }
  if (typeof window !== 'undefined') window.NetworkOverview = Object.freeze({ project, synchronization });
}());
