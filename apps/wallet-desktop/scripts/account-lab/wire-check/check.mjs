// Manual offline contract test. Run from apps/wallet-desktop:
// node scripts/account-lab/wire-check/check.mjs /path/to/chain85
// Pass a local source export containing cmd/wallet-wire-check/main.go.
// No user inputs, signing services, real accounts, ledger access or network.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash, randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join, resolve} from 'node:path';
import {
  createPQWalletKeyHandle, destroyPQWalletKeyHandle, readPQWalletKeyPublic, signPQWalletNativeTransfer
} from '@ynx-chain/wallet-auth/pq-wallet-key-backup';
import {parsePQAccountAuthorization} from '@ynx-chain/wallet-auth/pq-wallet-policy';
import {verifyPQRegisteredMemberData} from '@ynx-chain/wallet-auth/pq-registered-member';
import {
  decodePQTransferRequest, encodePQNativeTransfer, pqPublicBindingToRegistrationKeys
} from '@ynx-chain/wallet-auth/pq-wallet-authorization';

assert.equal(process.argv.length, 3, 'supply the local chain85 source directory only');
const cwd = resolve(process.argv[2]);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const chainSource = '85a9e9eaf975358358ff5feb962daee13b4b7b2b';
// Pin the selected original codec and verification sources in the export.
// These hashes are not a build attestation or a trusted chain identity.
for (const [file, digest] of Object.entries({
  'ynxauth/policy.go':'7849b712fe5abcb3dbdec9300477cb4197b9622634d1c47283b3ac7859f70330',
  'ynxauth/message.go':'42cbcb9e83e6712be924174e7ce3e7d4bf0d5f77ac9e7bad28954e2264702f27',
  'consensus/account_policy.go':'b4a20023e2598d563446d0d9160c7f0300f6420fe1f8c5723d1f2316789d5203',
  'consensus/transaction.go':'360906c84fbe75553e27eed6de86738bb1abb53e9c4c180fd44692e3ae26cbce',
  'ynxbatch/provider.go':'18b57e0165ef1f403f2278429c03786bcdec69d8604be1a7b00cd902fc9b2872',
  'ynxbatch/codec.go':'f02c30117754539c3715bb4b15284b5598c0723bdd2970452bd16ca29380fb89',
  'ynxbatch/verify.go':'677ee7da9ec73f3442b545e81b05572667aa2ff81aa7b2b0393e531bc01a4159'
})) assert.equal(sha256(readFileSync(join(cwd, 'internal', file))), digest, file);

const {decodeMember, encodeMember} = createRequire(import.meta.resolve(
  '@ynx-chain/wallet-auth/pq-wallet-authorization'))('@ynx/batch-v01-candidate');

async function makeCase(amount) {
  const owner = '0x'+randomBytes(20).toString('hex'), chainId = randomBytes(32).toString('hex');
  const handle = await createPQWalletKeyHandle({owner, chainId});
  try {
    const {pkA, pkB, algorithmVersion} = pqPublicBindingToRegistrationKeys(readPQWalletKeyPublic(handle));
    const snapshot = parsePQAccountAuthorization({
      owner, algorithmVersion, networkId:chainId, enabled:true, enableAt:'1', activeRevision:'1', ledgerNonce:'1',
      policyVersion:'YNX-ACCOUNT-POLICY/v1', executionHeight:'6',
      records:[{owner, pkA, pkB, algorithmVersion, revision:'1', registeredAt:'2', activeFrom:'3', ledgerNonce:'1'}]
    }, {owner, chainId, nativeChainId:'6423'});
    const transfer = {chainId, nativeChainId:'6423', from:owner, to:'0x'+randomBytes(20).toString('hex'), amount, fee:'1', nonce:'2'};
    const {body, transportHash} = signPQWalletNativeTransfer(handle, transfer, snapshot);
    const decoded = decodePQTransferRequest(body);
    assert.deepEqual(decoded.transfer, transfer);
    const expected = {chainId, owner, keyVersion:'1', executionHeight:'6', purpose:'TX-BATCH',
      message:encodePQNativeTransfer(transfer)};
    const checked = verifyPQRegisteredMemberData(snapshot, body, expected);
    assert.equal(checked.signatureVerified, true);
    assert.equal(checked.nativeAdmission, false);
    for (const part of ['sigmaA','sigmaB']) {
      const altered = decodeMember(body);
      altered.certificate[part][0] ^= 1;
      assert.throws(() => verifyPQRegisteredMemberData(snapshot, encodeMember(altered), expected),
        {code:'PQ_REGISTERED_MEMBER_SIGNATURE_INVALID'});
    }
    const changedAmount = amount === '5' ? '5000000000000000000' : (BigInt(amount)+1n).toString();
    assert.throws(() => verifyPQRegisteredMemberData(snapshot, body, {
      ...expected, message:encodePQNativeTransfer({...transfer, amount:changedAmount})
    }), {code:'PQ_REGISTERED_MEMBER_BINDING_MISMATCH'});

    // Wallet's body is the Member, not the canonical Comet envelope.
    const envelope = Buffer.from(JSON.stringify({version:1, type:'pq_transfer', wireHex:body.toString('hex')}));
    assert.equal(transportHash, '0x'+sha256(body));
    return {
      input:{Network:chainId, Owner:owner, Recipient:transfer.to, Algorithm:algorithmVersion,
        PKA:Buffer.from(pkA, 'hex').toString('base64'), PKB:Buffer.from(pkB, 'hex').toString('base64'),
        Envelope:envelope.toString('base64')},
      expected:{Amount:amount, Fee:transfer.fee, Nonce:transfer.nonce, NativeHash:transportHash,
        ABCIHash:'0x'+sha256(envelope), Rejected:['sigmaA','sigmaB','amount','preactivation','registration']}
    };
  } finally {
    destroyPQWalletKeyHandle(handle);
  }
}

const cases = [await makeCase('5'), await makeCase('9007199254740993')];
const result = JSON.parse(execFileSync('go', ['run','-mod=readonly','-buildvcs=false','-p','1','./cmd/wallet-wire-check'], {
  cwd, env:{...process.env, GOWORK:'off', GOTOOLCHAIN:'go1.26.11', GOPROXY:'off', GOMAXPROCS:'1', GOMEMLIMIT:'256MiB'},
  input:JSON.stringify(cases.map(item => item.input)), encoding:'utf8', timeout:90000
}));
assert.deepEqual(result, cases.map(item => item.expected));
console.log(JSON.stringify({chainSource, node:process.version, offline:true, submitted:false, nativeAdmission:false,
  verified:result.map(({Amount, Fee, Nonce, Rejected}) => ({Amount, Fee, Nonce, Rejected, bothHashesMatch:true}))}));
