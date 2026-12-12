import test from 'node:test';
import assert from 'node:assert/strict';
import {Wallet} from 'ethers';
import {validatePrivateKeyImport} from '../src/wallet-import-private-key.mjs';

test('private-key preflight matches the original vault parser and curve bounds',()=>{
 const order='fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141';
 const values=['1'.padStart(64,'0'),' \u00a00x'+'A'.repeat(64)+'\n',order,'fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364140','0'.repeat(64),'f'.repeat(64),'0X'+'1'.repeat(64),'1'.repeat(63),'g'.repeat(64)];
 for(const value of values){let accepted=false;try{if(/^(0x)?[0-9a-fA-F]{64}$/.test(value.trim())){new Wallet(value.trim().replace(/^(?!0x)/,'0x'));accepted=true}}catch{};let actual=true;try{validatePrivateKeyImport({value})}catch(error){assert.equal(error.code,'INVALID_IMPORT');actual=false}assert.equal(actual,accepted,'parser parity for public synthetic value');}
 assert.throws(()=>validatePrivateKeyImport({value:'1'.repeat(64),password:1}),{code:'INVALID_IMPORT'});assert.throws(()=>validatePrivateKeyImport({value:'1'.repeat(64),password:'x'.repeat(1025)}),{code:'INVALID_IMPORT'});
});
