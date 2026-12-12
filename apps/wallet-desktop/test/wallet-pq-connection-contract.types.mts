import type {PQOriginalQueryResult} from '../src/wallet-pq-connection-contract.mjs';

const unknown: PQOriginalQueryResult = {version:1, operationId:'op', account:'account', origin:'https://example.test', status:'signing-result-unknown', observation:null, queryOnly:true, canRetry:false, consensusFinality:false};
const terminal: PQOriginalQueryResult = {version:1, operationId:'op', account:'account', origin:'https://example.test', kind:'contract_deploy', transportHash:'hash', memberHash:'hash', status:'finalized-succeeded', observation:null, queryOnly:true, canRetry:false, consensusFinality:true};
// An unknown pre-sign marker has neither a signature hash nor finality.
// @ts-expect-error unknown marker cannot assert consensus finality
const invalidUnknown: PQOriginalQueryResult = {...unknown, consensusFinality:true};
// @ts-expect-error a signed original must retain its member hash
const missingMember: PQOriginalQueryResult = {...terminal, memberHash:undefined};
void [unknown, terminal, invalidUnknown, missingMember];
