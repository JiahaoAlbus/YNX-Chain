import test from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import {createHash} from 'node:crypto';
import {createPayInvoiceSignerPolicy} from '@ynx-chain/wallet-auth';
import {WalletPayInvoiceClient} from '../src/wallet-pay-invoice-reference.mjs';import {verifyWalletPayQuote} from '../src/wallet-pay-quote.mjs';
// PUBLIC synthetic merchant response produced by the original Pay service;
// its key is fixture data and never a production trust source.
const fixtureBytes=await readFile(new URL('./fixtures/public-pay-v3-offset-zero.json',import.meta.url));
assert.equal(createHash('sha256').update(fixtureBytes).digest('hex'),'19da7678570ee6682ff3d9395402c1624eda691ebdd41018ab7ce7cffa905dc3');
const original=JSON.parse(fixtureBytes.toString('utf8'));
const policy=createPayInvoiceSignerPolicy({schemaVersion:'ynx-pay-invoice-signers/v1',signers:[{keyId:original.signatureKeyId,publicKey:original.signingPublicKey,algorithm:'ed25519',merchantIds:[original.merchantId]}]});
const now=Date.parse(original.createdAt)+60_000;
function intent(invoice=original){return {version:'1',intentType:'pay.ynxt.transfer',requestId:'r'.repeat(32),chainId:invoice.network,productClientId:'ynx-pay-v1',bundleId:'com.ynxweb4.pay',sessionBinding:'b'.repeat(64),invoiceId:invoice.id,centralInvoiceId:invoice.centralInvoiceId,merchantId:invoice.merchantId,merchantName:invoice.merchantName,payoutAddress:invoice.payoutAddress,amount:invoice.amount,asset:invoice.asset,fee:invoice.fee,total:invoice.amount+invoice.fee,quoteIssuedAt:new Date(now).toISOString(),quoteExpiresAt:new Date(now+60_000).toISOString(),invoiceSignature:invoice.signature,callback:'ynxpay://payment-result'};}
function clientFor(body,calls){return new WalletPayInvoiceClient('https://api.ynxweb4.com',async(url,init)=>{calls.push({url,method:init.method,credentials:init.credentials});return new Response(JSON.stringify(body),{status:200,headers:{'content-type':'application/json'}})});}
test('PUBLIC original Go invoice traverses wallet load, strict signature and same-invoice quote binding',async()=>{
 const omitted={...original};delete omitted.tipAmount;
 for(const wire of [original,omitted]){const calls=[],client=clientFor(wire,calls);let guards=0;
  const loaded=await client.signedInvoice(wire.id,policy,()=>guards++,undefined,()=>now);assert.equal(calls.length,1);assert.equal(calls[0].method,'GET');assert.equal(calls[0].credentials,'omit');assert.equal(calls[0].url,`https://api.ynxweb4.com/app/pay-product/v1/invoices/${wire.id}`);
  assert.equal(loaded.signatureVerified,true);assert.equal(loaded.invoice.tipAmount,0);assert.ok(loaded.invoice.createdAt.endsWith('Z'));assert.equal(loaded.paymentAuthorized,false);assert.equal(loaded.settlementVerified,false);assert.ok(guards>=2);
  const quote=verifyWalletPayQuote(wire,intent(wire),policy,()=>{},now);assert.equal(quote.signatureVerified,true);assert.equal(quote.quoteBound,true);assert.equal(quote.paymentAuthorized,false);assert.equal(quote.accountSessionVerified,false);assert.equal(quote.settlementVerified,false);
 }
});
test('PUBLIC actual-wire alterations and a mismatched quote never acquire verification or authorization',async()=>{
 const wire={...original};delete wire.tipAmount;
 await assert.rejects(()=>clientFor({...wire,signature:'0'.repeat(128)},[]).signedInvoice(wire.id,policy,()=>{},undefined,()=>now),/SIGNATURE_INVALID/);
 await assert.rejects(()=>clientFor({...wire,tipAmount:null},[]).signedInvoice(wire.id,policy,()=>{},undefined,()=>now),/INVOICE_INVALID/);
 const wrong={...intent(wire),amount:wire.amount+1,total:wire.amount+wire.fee+1};assert.throws(()=>verifyWalletPayQuote(wire,wrong,policy,()=>{},now),/QUOTE_BINDING_MISMATCH/);
 const wrongPolicy=createPayInvoiceSignerPolicy({schemaVersion:'ynx-pay-invoice-signers/v1',signers:[{keyId:wire.signatureKeyId,publicKey:wire.signingPublicKey,algorithm:'ed25519',merchantIds:['PUBLIC-other-merchant']}]});
 await assert.rejects(()=>clientFor(wire,[]).signedInvoice(wire.id,wrongPolicy,()=>{},undefined,()=>now),/independently registered/);
 let guardCalls=0;await assert.rejects(()=>clientFor(wire,[]).signedInvoice(wire.id,policy,()=>{if(++guardCalls===2)throw Error('PUBLIC-RETIRED')},undefined,()=>now),/PUBLIC-RETIRED/);
});
