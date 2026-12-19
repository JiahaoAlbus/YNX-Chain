// The public command can report digests only. Neither command installs or
// creates rows, a header, trust material, an archive or an approval.
import {compareManifest,check,read} from './inputs.mjs';
import {compareArchive} from './archive.mjs';

try{
  const [mode,file,pin,receipt]=process.argv.slice(2);
  let summary;
  if(mode==='manifest'){
    check(process.argv.length===5,'ARGUMENTS');
    summary=compareManifest(read(file,512*1024),pin);
  }else{
    check(mode==='archive'&&process.argv.length===6,'ARGUMENTS');
    const {meta,receiptSHA256}=compareArchive(file,pin,receipt);
    summary={archiveSHA256:meta.sha256,receiptSHA256,declaredRows:meta.reviewedRows};
  }
  console.log(JSON.stringify({comparisonOnly:true,releaseQualified:false,...summary}));
}catch(error){
  console.error('BLOCKED='+(/^[A-Z_]+$/.test(error.message)?error.message:'INVALID_COMPARISON'));
  process.exitCode=1;
}
