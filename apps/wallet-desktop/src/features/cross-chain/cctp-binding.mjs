import {exactObject,multiError,validateNetwork} from '../../original-network-fields.mjs';
import {address} from '../../evm-original-read.mjs';
import {ROUTE} from './cctp-wire.mjs';
const fail=(code,message)=>{throw multiError('CCTP_'+code,message)};
const uint=v=>typeof v==='string'&&/^(?:0|[1-9][0-9]*)$/.test(v)&&BigInt(v)<(1n<<256n);
const identifier=v=>typeof v==='string'&&/^[0-9a-f-]{36}$/.test(v);

export function validateCctpBinding(q){
  exactObject(q,['routeId','account','recipient','amountUnits','maxFeeUnits','maxSourceGasFeeWei','maxDestinationGasFeeWei','sourceNetwork','destinationNetwork','context','configRevision','expiresAt','quoteId']);
  if(q.routeId!==ROUTE.id||address(q.account)!==q.account||address(q.recipient)!==q.recipient||!identifier(q.quoteId)||![q.amountUnits,q.maxFeeUnits,q.maxSourceGasFeeWei,q.maxDestinationGasFeeWei].every(uint)||BigInt(q.amountUnits)<=BigInt(q.maxFeeUnits)||BigInt(q.maxSourceGasFeeWei)===0n||BigInt(q.maxDestinationGasFeeWei)===0n||!Number.isSafeInteger(q.expiresAt)||!Number.isSafeInteger(q.configRevision)||!q.context)fail('INVALID_BINDING','Invalid cross-chain review binding.');
  if(BigInt(q.sourceNetwork.chainId)!==BigInt(ROUTE.source.chainId)||BigInt(q.destinationNetwork.chainId)!==BigInt(ROUTE.destination.chainId))fail('UNSUPPORTED_ROUTE','Only the named USDC testnet route is available.');
  if(q.context.account!==q.account)fail('ACCOUNT_CHANGED','Review context belongs to another account.');
  for(const network of [q.sourceNetwork,q.destinationNetwork]){const {id,family,...data}=network;if(family!=='evm'||validateNetwork(data).id!==id)fail('NETWORK_CHANGED','The pinned network identity is invalid.');}
  return q;
}
