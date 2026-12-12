// Root0-only original client role check; PUBLIC result DATA, no Host or signer.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
if(process.argv.length!==3)throw Error('NORMAL_CURRENT_SDK_OUTPUT required');
const root=await realpath(process.argv[2]),require=createRequire(join(root,'package.json'));
const composition=JSON.parse(await readFile(join(root,'CLOUD_CURRENT_SDK_COMPOSITION.json'),'utf8'));
assert.ok(['b6b5183fc986afc4b8de59b24c671c40d08a2157376ebcac007d690dd6ddf83d','8be01173ed3e576c594372f92e5e58714bd0082df96820c85702b1b751b07131','b71c91758c1bea691ef13cd7e8d83bf178e429e7b476af721442edf889a9ac53'].includes(composition.actualSDK.sha256));
const {YNXCloudClient}=await import(pathToFileURL(join(root,'apps/cloud/sdk/index.js')));
const {CloudDeploymentV2Client}=await import(pathToFileURL(join(root,'apps/cloud/client/deployment-v2-client.mjs')));
let foreign=0;
const sdk=new YNXCloudClient({endpoint:'https://public.invalid/api/v1',product:'cloud',getDeploymentRequestHeaders:async()=>{foreign++;throw Error('No JS proof expected');},fetch:async()=>{foreign++;throw Error('No JS POST allowed');}});
const module=await import(pathToFileURL(require.resolve('@ynx-chain/wallet-auth/original-http-binary-v5-client')));assert.equal(typeof module.openOriginalHTTPBinaryClientV5,'function');
const fixture=JSON.parse(await readFile(join(root,'node_modules/@ynx-chain/open-protocol/test/fixtures/deployment-v2-manifest.json'),'utf8'));
const client=new CloudDeploymentV2Client(sdk),prepared=client.prepare(fixture.manifest,Buffer.from(fixture.actualHex,'hex'),{requestId:'req_current795_cloud_role_00001',expectedSlotRevision:'0'}),s=prepared.selection;
const data=client.captureOriginalE11Result(prepared,{phase:'RETURNED',payloadOriginal:client.payloadOriginal(prepared).toString('base64url'),payloadBinding:s.manifestBinding,artifactBinding:s.contentBinding,sourceCurrentOriginal:'PUBLIC_NOT_SOURCE',reservationOriginal:'PUBLIC_NOT_RESERVATION',memberOriginal:Buffer.from('PUBLIC_NOT_A_SIGNATURE').toString('base64url'),coreStatus:0,cleanupStatus:2,reportedStatus:0,signed:true,sourceGranted:false,nativeAdmission:false,deployed:false});
assert.equal(data.independentlyVerifiedByCloud,false);
let failure;
try{await client.submitOriginalE11(prepared);throw Error('Root0 unexpectedly submitted');}catch(e){failure={name:e.name,message:e.message,code:e.code??null,causeCode:e.cause?.code??null,status:e.status??null,retryAllowed:e.retryAllowed};assert.equal(e.status,503);assert.equal(e.retryAllowed,false);}
const before=client.originalNativeTransportStatus();assert.equal(before.acquisitionEntered,true);assert.equal(before.acquisitionFailed,true);assert.equal(before.acquisitionFailureCode,'AUTH_RUNTIME_IMAGE_ADMISSION_NOT_SUPPLIED');assert.equal(foreign,0);assert.equal(sdk.deploymentRequests.size,0);
await client.closeOriginalNativeTransport();await client.closeOriginalNativeTransport();const after=client.originalNativeTransportStatus();assert.equal(after.retired,true);
const result={actualNode:process.version,ABI:process.versions.modules,SDKFactoryImport:true,failure,before,after,JSProofOrPOST:foreign,NativeRequestEntered:sdk.deploymentRequests.size,publicDataFixture:true,realSignature:false,RootAdmission:false,SourceAdmission:false,publicDeployment:false};await writeFile(join(root,'evidence/CLOUD_ROLE_RESULT.json'),JSON.stringify(result,null,2)+'\n');process.stdout.write(JSON.stringify(result)+'\n');
