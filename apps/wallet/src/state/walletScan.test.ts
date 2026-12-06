import test from 'node:test';
import assert from 'node:assert/strict';
import {walletIdentity,ynxAddressFromEVM} from '@ynx-chain/wallet-auth';
import {createPaymentURI} from '../chain/paymentRequest';
import {parseWalletScan} from './walletScan';
const address=walletIdentity('01'.padStart(64,'0')).account;
const uri=`wc:${'a'.repeat(64)}@2?relay-protocol=irn&symKey=${'b'.repeat(64)}`;
test('receiving scan uses original native network parser without relay access',()=>{
 for(const value of [address,createPaymentURI(address)]){
  const result=parseWalletScan(value);assert.equal(result.kind,'payment');
  if(result.kind==='payment'){assert.equal(result.payment.recipient,address);assert.equal(result.payment.chainId,'ynx_6423-1');}
 }
});
test('zero native address and its link do not route to payment or invoice',()=>{
 const zero=ynxAddressFromEVM('0x'+'0'.repeat(40));
 for(const value of [zero,`ynx:${zero}?chainId=ynx_6423-1&asset=YNXT`])assert.throws(()=>parseWalletScan(value));
});
test('WC scan only classifies original strict request for explicit review',()=>{
 const result=parseWalletScan(uri);assert.equal(result.kind,'walletconnect');
 if(result.kind==='walletconnect')assert.equal(result.uri,uri);
});
test('invoice scan extracts only an original reference and cannot supply amount, origin or signer trust',()=>{
 for(const value of ['ynxpay://invoice/invoice-001','https://pay.ynxweb4.com/pay/checkout/invoice-001'])assert.deepEqual(parseWalletScan(value),{kind:'invoice',invoiceID:'invoice-001'});
 for(const value of ['ynxpay://invoice/invoice-001?amount=1','https://evil.invalid/invoices/invoice-001','ynxpay://invoice/invoice-001?merchantKey=attacker'])assert.throws(()=>parseWalletScan(value));
});
test('wrong network, asset, unknown callback and arbitrary URL never reach either route',()=>{
 for(const value of [createPaymentURI(address).replace('6423','1'),createPaymentURI(address).replace('YNXT','ETH'),createPaymentURI(address)+'&callback=https://example.com','https://example.com',`wc:${'a'.repeat(64)}@1?relay-protocol=irn&symKey=${'b'.repeat(64)}`,null,'x'.repeat(2049)])assert.throws(()=>parseWalletScan(value));
});
test('an invalid native address is never treated as an invoice reference',()=>{
 const invalidChecksum=address.slice(0,-1)+(address.endsWith('q')?'p':'q');
 for(const value of [invalidChecksum,address.toUpperCase()])assert.throws(()=>parseWalletScan(value));
 assert.deepEqual(parseWalletScan('invoice-001'),{kind:'invoice',invoiceID:'invoice-001'});
 assert.deepEqual(parseWalletScan('ynxpay://invoice/ynx1-shop-order'),{kind:'invoice',invoiceID:'ynx1-shop-order'});
});
test('ambiguous bare wallet data never becomes an invoice reference',()=>{
 for(const value of ['ynx1-shop-order','0x'+'1'.repeat(40),'a'.repeat(64),'b'.repeat(128),'xprv'+'1'.repeat(32),'5'+'1'.repeat(50),'bc1'+'q'.repeat(30),'T'+'1'.repeat(33),'1'+'1'.repeat(25)])assert.throws(()=>parseWalletScan(value),(error:unknown)=>error instanceof Error&&!error.message.includes(value));
 assert.deepEqual(parseWalletScan('ynxpay://invoice/'+'a'.repeat(64)),{kind:'invoice',invoiceID:'a'.repeat(64)});
});
