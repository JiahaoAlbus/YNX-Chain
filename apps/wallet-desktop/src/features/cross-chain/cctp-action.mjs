import {Interface} from 'ethers';
import {EVMAdapter,quantity,address} from '../../multichain-evm.mjs';
import {multiError} from '../../multichain-config.mjs';
import {ROUTE,decodeAndValidateMessage} from './cctp-wire.mjs';
import {describeCctpAction,validateCctpRecord,verifyCctpSignedRecord} from './cctp-record.mjs';
export {describeCctpAction,validateCctpRecord,verifyCctpSignedRecord} from './cctp-record.mjs';

const erc20=new Interface(['function allowance(address,address) view returns(uint256)','function approve(address,uint256) returns(bool)','event Approval(address indexed owner,address indexed spender,uint256 value)','event Transfer(address indexed from,address indexed to,uint256 value)']);
const messages=new Interface(['event MessageSent(bytes message)','event MessageReceived(address indexed caller,uint32 sourceDomain,bytes32 indexed nonce,bytes32 sender,uint32 indexed finalityThresholdExecuted,bytes messageBody)','function receiveMessage(bytes,bytes) returns(bool)']);
const zero='0x'+'0'.repeat(40);
const hex=n=>'0x'+BigInt(n).toString(16);
const hash=v=>typeof v==='string'&&/^0x[0-9a-f]{64}$/i.test(v);
const fail=(code,message)=>{throw multiError('CCTP_'+code,message)};
const lower=v=>typeof v==='string'?v.toLowerCase():v;
const uint=v=>typeof v==='string'&&/^(?:0|[1-9][0-9]*)$/.test(v)&&BigInt(v)<(1n<<256n);

/** Inherits the original Wallet sign/broadcast implementation and transport. */
export class CctpEVMAdapter extends EVMAdapter {
  async prepareCctp(network,account,cctp){
    const action=describeCctpAction(cctp);
    if(JSON.stringify(network)!==JSON.stringify(action.network)||address(account)!==action.account)fail('ACTION_MISMATCH','CCTP action account or network changed.');
    await this.verify(network);
    const request={from:action.account,to:action.to,value:'0x0',data:action.data};
    await this.#simulate(network,cctp,request);
    const nonce=quantity(await this.call(network,'eth_getTransactionCount',[account,'pending'])),gasPrice=quantity(await this.call(network,'eth_gasPrice')),estimate=quantity(await this.call(network,'eth_estimateGas',[request]));
    if(nonce>BigInt(Number.MAX_SAFE_INTEGER)||gasPrice===0n||estimate<21000n||estimate>10_000_000n)fail('GAS_INVALID','CCTP gas or nonce is outside the supported range.');
    const gasLimit=(estimate*120n+99n)/100n,fee=gasLimit*gasPrice;
    if(fee>BigInt(action.maximumFee))fail('GAS_LIMIT','The transaction fee exceeds the explicit ETH fee limit.');
    const result={amount:action.amount,fee:fee.toString(),transaction:{chainId:network.chainId,nonce:nonce.toString(),to:action.to,value:'0',data:action.data,gasLimit:gasLimit.toString(),gasPrice:gasPrice.toString(),type:0}};
    await this.validateSend(network,{network,account:action.account,asset:action.asset,to:action.to,amount:action.amount,nonce:nonce.toString(),transaction:result.transaction,cctp});
    return result;
  }
  verifySigned(raw,record){return record.cctp?verifyCctpSignedRecord(raw,record):super.verifySigned(raw,record)}
  async #simulate(network,cctp,request){
    const code=await this.call(network,'eth_getCode',[request.to,'latest']);
    if(typeof code!=='string'||!/^0x(?:[0-9a-f]{2})+$/i.test(code)||/^0x0+$/i.test(code))fail('CONTRACT_MISSING','The pinned CCTP contract is unavailable.');
    const result=await this.call(network,'eth_call',[request,'pending']);
    if(cctp.step==='approve'&&erc20.decodeFunctionResult('approve',result)[0]!==true||cctp.step==='mint'&&messages.decodeFunctionResult('receiveMessage',result)[0]!==true)fail('SIMULATION_REJECTED','The pinned CCTP action rejected simulation.');
    if(cctp.step==='mint'){const block=quantity(await this.call(network,'eth_blockNumber'));decodeAndValidateMessage(cctp.proof.message,{...cctp.binding,destinationBlockNumber:block.toString()})}
  }
  async validateSend(network,record){
    if(!record.cctp)return super.validateSend(network,record);
    validateCctpRecord(record);await this.verify(network);
    const b=record.cctp.binding;
    if(quantity(await this.call(network,'eth_getTransactionCount',[record.account,'pending']))!==BigInt(record.nonce))fail('NONCE_CHANGED','The original nonce changed; do not replace a recorded operation.');
    if(BigInt(await this.balance(network,record.account,null))<BigInt(record.transaction.gasLimit)*BigInt(record.transaction.gasPrice))fail('INSUFFICIENT_GAS','Insufficient test ETH for this exact action.');
    if(record.cctp.step!=='mint'&&BigInt(await this.balance(network,record.account,{address:ROUTE.source.usdc}))<BigInt(b.amountUnits))fail('INSUFFICIENT_USDC','Insufficient original test USDC.');
    if(record.cctp.step==='burn'){
      const raw=await this.call(network,'eth_call',[{to:ROUTE.source.usdc,data:erc20.encodeFunctionData('allowance',[record.account,ROUTE.source.tokenMessenger])},'pending']);
      if(erc20.decodeFunctionResult('allowance',raw)[0]<BigInt(b.amountUnits))fail('APPROVAL_REQUIRED','Wait for the original exact USDC approval.');
    }
    await this.#simulate(network,record.cctp,{from:record.account,to:record.transaction.to,value:'0x0',data:record.transaction.data});
  }
  async reconcile(network,record){
    if(!record.cctp)return super.reconcile(network,record);
    await this.verify(network);this.verifySigned(record.raw,record);
    const receipt=await this.call(network,'eth_getTransactionReceipt',[record.hash]);
    if(receipt===null)return {state:'unknown',receipt:null};
    const tx=await this.call(network,'eth_getTransactionByHash',[record.hash]),block=await this.call(network,'eth_getBlockByNumber',[receipt.blockNumber,false]),expected=record.transaction;
    if(!hash(receipt.transactionHash)||lower(receipt.transactionHash)!==record.hash||!hash(receipt.blockHash)||lower(block?.hash)!==lower(receipt.blockHash)||quantity(block.number)!==quantity(receipt.blockNumber)||!Array.isArray(block.transactions)||block.transactions.filter(h=>lower(h)===record.hash).length!==1||lower(tx?.hash)!==record.hash||lower(tx.from)!==record.account||lower(tx.to)!==expected.to||lower(tx.input)!==expected.data||quantity(tx.nonce)!==BigInt(expected.nonce)||quantity(tx.value)!==0n||quantity(tx.gas)!==BigInt(expected.gasLimit)||quantity(tx.gasPrice)!==BigInt(expected.gasPrice)||quantity(tx.chainId)!==BigInt(expected.chainId)||lower(tx.blockHash)!==lower(receipt.blockHash)||quantity(tx.blockNumber)!==quantity(receipt.blockNumber)||lower(receipt.from)!==record.account||lower(receipt.to)!==expected.to||quantity(receipt.transactionIndex)>=BigInt(block.transactions.length)||quantity(tx.transactionIndex)!==quantity(receipt.transactionIndex)||lower(block.transactions[Number(quantity(receipt.transactionIndex))])!==record.hash)fail('RECEIPT_MISMATCH','The original CCTP receipt, transaction and block do not match.');
    const status=quantity(receipt.status);if(status>1n)fail('RECEIPT_MISMATCH','Invalid receipt status.');
    if(status===1n)this.#events(record,receipt);
    return {state:status===1n?'included':'reverted',receipt:{hash:record.hash,blockHash:lower(receipt.blockHash),blockNumber:quantity(receipt.blockNumber).toString(),status:Number(status),confirmationScope:'rpc-block-inclusion'}};
  }
  #events(record,receipt){
    const binding=record.cctp.binding;
    if(!Array.isArray(receipt.logs)||receipt.logs.length>2000)fail('EVENT_MISMATCH','A bounded original receipt log list is required.');
    const indices=new Set();
    for(const log of receipt.logs){
      let index;
      try{
        index=quantity(log.logIndex).toString();
        if(log.removed!==false||lower(log.transactionHash)!==record.hash||lower(log.blockHash)!==lower(receipt.blockHash)||quantity(log.blockNumber)!==quantity(receipt.blockNumber)||quantity(log.transactionIndex)!==quantity(receipt.transactionIndex))fail('EVENT_MISMATCH','Receipt logs must belong to the original transaction and block.');
      }catch{fail('EVENT_MISMATCH','Receipt logs must retain their exact original index and identity.');}
      if(indices.has(index))fail('EVENT_MISMATCH','Receipt logs must have unique block-wide indices.');
      indices.add(index);
    }
    const events=(contract,abi,name)=>receipt.logs.filter(l=>lower(l.address)===lower(contract)).flatMap(l=>{try{const e=abi.parseLog(l);return e?.name===name?[e]:[]}catch{return []}});
    const one=(list,test)=>{if(list.filter(test).length!==1)fail('EVENT_MISMATCH','The exact CCTP event was not found once in its original receipt.');};
    if(record.cctp.step==='approve')one(events(ROUTE.source.usdc,erc20,'Approval'),e=>lower(e.args.owner)===record.account&&lower(e.args.spender)===lower(ROUTE.source.tokenMessenger)&&e.args.value===BigInt(binding.amountUnits));
    if(record.cctp.step==='burn'){
      one(events(ROUTE.source.messageTransmitter,messages,'MessageSent'),e=>{decodeAndValidateMessage(e.args.message,{...binding,mode:'source'});return true});
      one(events(ROUTE.source.usdc,erc20,'Transfer'),e=>lower(e.args.from)===record.account&&lower(e.args.to)===zero&&e.args.value===BigInt(binding.amountUnits));
    }
    if(record.cctp.step==='mint'){
      const message=record.cctp.proof.message,parsed=decodeAndValidateMessage(message,{...binding,destinationBlockNumber:quantity(receipt.blockNumber).toString()});
      one(events(ROUTE.destination.messageTransmitter,messages,'MessageReceived'),e=>lower(e.args.caller)===record.account&&Number(e.args.sourceDomain)===ROUTE.source.domain&&lower(e.args.nonce)===lower(parsed.nonce)&&lower(e.args.sender)==='0x'+lower(ROUTE.source.tokenMessenger).slice(2).padStart(64,'0')&&Number(e.args.finalityThresholdExecuted)===2000&&lower(e.args.messageBody)==='0x'+message.slice(2+148*2));
      one(events(ROUTE.destination.usdc,erc20,'Transfer'),e=>lower(e.args.from)===zero&&lower(e.args.to)===binding.recipient&&e.args.value===BigInt(parsed.amountReceived));
    }
  }
}
