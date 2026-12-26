// Test-only entry evaluated from the exact packaged client's directory.
// Both the HTTP target and the single input artifact are checked before use.
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {YNXCloudClient} from '../sdk/index.js';
import {CloudDeploymentClient} from './deployment-client.mjs';
import {submitDeploymentReceipt,runDeploymentCommand} from './deployment-workflow.mjs';
const [endpoint,file,stage,requestId]=process.argv.slice(1);
assert.match(endpoint,/^http:\/\/127\.0\.0\.1:\d+\/api\/v1$/);
const client=new CloudDeploymentClient(new YNXCloudClient({
  endpoint,product:'cloud',maxRetries:0,
  getDeploymentRequestHeaders:async()=>({'X-P04-CI-Identity':'PUBLIC_OWNER'}),
}));
assert.match(requestId,/^req_inventory_public_[a-f0-9]{16}$/);
if(stage==='apply'){
  const input=[];
  for await(const bytes of process.stdin)input.push(bytes);
  const artifact=Buffer.concat(input);
  const contentDigest=createHash('sha256').update(artifact).digest('hex');
  assert.equal(contentDigest,'a05b61ff555c796adb284b69450e8360920418b511e5bb86fded7c1a4b2b18eb');
  const manifest=Buffer.from(JSON.stringify({
    projectId:'PUBLIC_INVENTORY',version:'inventory-v2',contentDigest,publishPurpose:'deploy',
    targetEnvironment:'PUBLIC_ISOLATED_CI',byteSize:artifact.length,
  }));
  const prepared=client.prepare({requestId,artifact,manifest,expectedSlotRevision:'0',
    approval:Buffer.from('PUBLIC_AUTHORED_APPROVAL:'+requestId)});
  const op=await submitDeploymentReceipt(client,prepared,file);
  assert.equal(op.requestId,requestId);
  process.stdout.write(JSON.stringify(op));
}else if(stage==='resolve'){
  // The container can exist before its project probe becomes ready. Never
  // resubmit an UNKNOWN. Cold-read the exact existing private receipt.
  let op;
  for(let i=0;i<35;i++){
    op=await runDeploymentCommand(client,['status',file]);
    assert.equal(op.requestId,requestId);
    if(op.state!=='unknown')break;
    await delay(150);
  }
  process.stdout.write(JSON.stringify(op));
}else{
  assert.equal(stage,'observe');
  const saved=JSON.parse(await readFile(file,'utf8'));
  assert.equal(saved.selection.requestId,requestId);
  assert.ok(!('approval' in saved)&&!('artifact' in saved));
  const status=await runDeploymentCommand(client,['status',file]);
  const runtime=await runDeploymentCommand(client,['runtime',file]);
  const logs=await runDeploymentCommand(client,['logs',file]);
  const usage=await runDeploymentCommand(client,['usage',file]);
  assert.equal(status.requestId,requestId);
  assert.equal(status.state,'running');
  assert.equal(runtime.deploymentId,status.deploymentId);
  assert.equal(runtime.runtimeUrl,status.runtimeUrl);
  assert.equal(usage.billingState,'UNPRICED');
  assert.match(logs.runtimeLogs,/inventory-v2 ready/);
  assert.match(logs.runtimeLogs,/inventory-v2 inventory read/);
  process.stdout.write(JSON.stringify(status));
}
