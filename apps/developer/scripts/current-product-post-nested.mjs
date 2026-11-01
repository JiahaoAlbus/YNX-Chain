import {resolve} from 'node:path';import {fileURLToPath} from 'node:url';import {execFileSync} from 'node:child_process';
import {currentProductQAInput} from './current-product-supplier-qa.mjs';
export async function finalizeCurrentProduct(handoff,app){
 const h=await currentProductQAInput(handoff);
 execFileSync(h.execution.ordinaryColdBuild[0],[h.postNestedFinalizer.path,resolve(app)],{stdio:'inherit',env:process.env});
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 if(process.argv.length!==4)throw Error('Exact current whole handoff and App required');await finalizeCurrentProduct(process.argv[2],process.argv[3]);
}
