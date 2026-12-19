// Fixed, public projection. Nothing here is accepted by any issuer.
// Do not include live aliases, directories, host labels, operator identifiers,
// timestamps from credentials, applicant credentials or approval originals.
import {createHash} from 'node:crypto';
import {principals} from '../preflight.mjs';
import {extra} from '../isolated-operator/directory.mjs';

export const hash=b=>createHash('sha256').update(b).digest('hex');
const must=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
const names=['登记根','首次设备档案','首次授权现状','日常设备档案','日常授权现状'];
const roles=[...principals,...extra].map(({name,uid,gid},i)=>({name,uid,gid,label:names[i]}));
const denial=Object.freeze({mayAuthorize:false,maySign:false,mayCreate:false,mayRetry:false,
  mayInstall:false,keychainAccessed:false,permissionToLaunch:false});
const pins=Object.freeze({
  finalPlan:'b9b6dba421fa8d85240d921dd1e857d9a78ba9c6694e628a33591857a52c8ce3',
  devicePlan:'ceddc2700b41c9a858254a200e1a02cc59bb0226ece56bfbb146f5264d8188f1',
  reader:'af2ae32b3a2d58e945a6d7620ee1af5f89826211ffa842c10afacd88a5bf6ffd',
  firstSDK:'12d9920c15df3a4af5c6e8b1c95a5983b63b026844d9e20d1cbfae7781f05807',
  firstRelease:'4e306d5c916befdfddadb715b82fccd00dcd41e00eca6e52a5772e3ef94a7892',
  deviceRelease:'ed7c601f3b5674219f1ef1b466e5d01523764baa2ab3a75a31a7b1768b4b0844',
  custodyPackage:'daecf8e90d23bc978bd243bd708f01e365b7245f52c0dfd22a854dbe479371d6',
  runtimePackage:'9ceeefb8532fc5c4a1efd9c0564aadc4c6e9abb2763329d80486854e50ffeeed'
});
export function checkCandidates(first,device){
  must(hash(JSON.stringify(first))===pins.finalPlan&&hash(JSON.stringify(device))===pins.devicePlan,
    'REVIEW_PUBLIC_PLAN_CHANGED');
  must(first.archivePins.runtime===pins.runtimePackage&&first.archivePins.custody===pins.custodyPackage&&
    first.sdk.digest===pins.firstSDK&&first.roles.length===3&&
    first.roles.every(r=>r.release.tree.digest===pins.firstRelease&&r.firstApprovalRequired)&&
    device.node===pins.reader&&device.release===pins.deviceRelease&&device.issued===false&&
    first.activated===false&&first.approved===false&&first.issued===false,'REVIEW_GRAPH');
}
const labels=Object.freeze({UNASSIGNED:'本机未分配',PRESENT:'目录中可见，身份仍须核准',CONFLICT:'目录冲突，请管理员核实'});
export function project(meta,at){
  must(Number.isSafeInteger(at)&&at>0&&meta?.localOnly===true&&typeof meta.metadataComplete==='boolean'&&
    meta.selectedRuntime?.sha256===pins.reader&&meta.selectedRuntime.runtimeMatches===true&&
    meta.selectedRuntime.nonSystemDependencies===0,'REVIEW_LOCAL_RUNTIME');
  must(Array.isArray(meta.final)&&meta.final.length===3&&Array.isArray(meta.device)&&meta.device.length===2,'REVIEW_ACCOUNTS');
  const entries=[...meta.final,...meta.device];
  const rows=roles.map((known,i)=>{
    const row=entries[i];
    must(row.name===known.name&&row.uid===known.uid&&row.gid===known.gid&&Object.hasOwn(labels,row.state)&&
      ['FIRST_USE_PRESENT_RESULT_UNKNOWN','NO_LOCAL_MARKER_RESULT_UNKNOWN'].includes(row.attempt),'REVIEW_ROLE');
    return {...known,state:row.state,firstUseSeen:row.attempt==='FIRST_USE_PRESENT_RESULT_UNKNOWN'};
  });
  must(meta.metadataComplete===rows.every(r=>r.state==='PRESENT'),'REVIEW_COUNT');
  const next=rows.some(r=>r.firstUseSeen)?'ORIGINAL_ONLY':rows.some(r=>r.state==='CONFLICT')?'DIRECTORY_CONFLICT':
    rows.every(r=>r.state==='UNASSIGNED')?'SCOPE_REVIEW':'EXISTING_HOST_REVIEW';
  return Object.freeze({version:1,scope:'Wallet · YNX 本地隔离测试',measuredAtUTC:new Date(at).toISOString(),
    next,rows,pins,runtimeProtected:meta.selectedRuntime.protectedPath===true,originalResult:'UNKNOWN',
    approval:'NOT_CHECKED',protectedKeys:'NOT_CHECKED',...denial});
}

export function render(r){
  // Only generated data passed through project() may be rendered here.
  const recheck=project({final:r.rows.slice(0,3).map(mapStatus),device:r.rows.slice(3).map(mapStatus),
    localOnly:true,metadataComplete:r.rows.every(row=>row.state==='PRESENT'),
    selectedRuntime:{sha256:pins.reader,runtimeMatches:true,nonSystemDependencies:0,protectedPath:r.runtimeProtected}
  },Date.parse(r.measuredAtUTC));
  function mapStatus(row){return {...row,attempt:row.firstUseSeen?'FIRST_USE_PRESENT_RESULT_UNKNOWN':'NO_LOCAL_MARKER_RESULT_UNKNOWN'};}
  must(JSON.stringify(recheck)===JSON.stringify(r),'REVIEW_PROJECTION');
  const action={
    ORIGINAL_ONLY:'发现首次尝试标记。先核对原结果，停止新建、替换和重试。',
    DIRECTORY_CONFLICT:'发现系统账户冲突。请由管理员核对原身份和权限，不能覆盖已有账户。',
    SCOPE_REVIEW:'五个服务账户尚未分配。现在可以先确认隔离测试主机、审核人与保管职责。',
    EXISTING_HOST_REVIEW:'已存在部分或全部系统账户。先与原管理人核对身份和历史，不能按新机处理。'
  }[r.next];
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>YNX Wallet · 首次托管核对</title>
<style>
*{box-sizing:border-box}body{margin:auto;max-width:820px;padding:clamp(16px,4vw,42px);font:16px/1.7 system-ui,sans-serif;color:#162f3b;background:white}
h1{font-size:clamp(24px,4vw,36px);line-height:1.35}h2{font-size:21px;margin:1.6em 0 .4em}
main{background:#e7f5ef;border-left:4px solid #09765b;padding:.2em 1em}p,ol{margin:.65em 0}
header,small{color:#42606e}ol{padding-left:1.5em}li{margin:.55em 0}
table{border-collapse:collapse;width:100%;font-size:.92em}th,td{text-align:left;padding:.58em .25em;border-bottom:1px solid #b6c6cd;vertical-align:top}
code{font-size:.91em;overflow-wrap:anywhere}small{display:block}
@media(max-width:480px){th,td{font-size:.86em;overflow-wrap:anywhere;min-width:4em}body{line-height:1.5}}
@media print{body{padding:0;font-size:11pt}h2,tr{break-inside:avoid}h2{break-after:avoid}}
</style></head><body>
<header>YNX Wallet　/　macOS 隔离测试　/　只读核对<br>${r.measuredAtUTC}</header>
<h1>首次托管前，需要确认什么？</h1>
<main><p><strong>${action}</strong></p>
<p>这份材料没有批准任何操作，也不收集个人资料。不要在这里输入密码、助记词或密钥。</p></main>
<h2>我能自己审核吗？</h2>
<p>可以。请先确认仅限无价值测试资产，明确哪台隔离主机用于测试、谁有权核准原始登记和程序、谁管理受保护服务。若你能单方面改写信任根、批准规则或取用签发密钥，仅靠同一人操作多个账户无法证明独立性。需要已有、独立可核的管理规则与执行环境。角色数不等于要求的人数。</p>
<p>当前方案通过系统钥匙串保护加密用的密钥，服务进程短时处理双签私钥。没有核实任何原密钥是否已登记或是否硬件不可导出。若授权策略要求硬件内私钥始终不可导出，这个版本不满足，不能启用。</p>
<h2>本机核对结果</h2>
<p>检查所用运行程序${r.runtimeProtected?'的路径通过基础权限检查，仍需核准部署':'来自未受系统保护的审核目录，仅可用于离线核对'}。未查询钥匙串。</p>
<table><thead><tr><th>用途</th><th>专用账户与组</th><th>本地目录</th><th>首次标记</th></tr></thead><tbody>
${r.rows.map(row=>`<tr><td>${row.label}</td><td><code>${row.name}</code><small>${row.uid} / ${row.gid}</small></td><td>${labels[row.state]}</td><td>${row.firstUseSeen?'有，结果待核':'未见'}</td></tr>`).join('')}
</tbody></table><small>未见标记不证明从未执行。这些是服务身份，与个人登录账户无关。</small>
<h2>只开始第一步</h2>
<ol><li>把随附的复核单交给实际主机管理员和登记审核人。只确认范围、原件来源及是否存在旧记录，先不要创建身份或签发。</li>
<li>若已独立确认是首次操作，原负责人核对首组三个服务角色及一个测试设备的不同公开地址、原操作号、密钥版本与两把设备公钥。资料不全不得随机补号。首轮只执行布局核对，不产生密钥或登记。</li>
<li>只有原服务完成独立审核、受保护部署和首次托管后，才进入后两项日常设备角色。沿用同一个原登记根，不能复制根或套用开发者身份。</li></ol>
<h2>中途退出怎么办？</h2>
<p>保留原申请、首次标记、原审批和原输出。由原保管方按复核单只查相同操作。缺原回执或资料冲突时，结果保持待核实（UNKNOWN）。不要创建替代申请或清除标记。</p>
<footer><small>公开核对包只证明候选文件和本机目录检查的范围。未核准客户端、身份、交易或付款。详细步骤见 OPERATIONS.txt。摘要见 SHA256SUMS。</small></footer>
</body></html>\n`;
}
