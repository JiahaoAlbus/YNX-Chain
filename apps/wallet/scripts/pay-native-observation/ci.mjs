// No private supplier, production service, platform or package install needed.
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
if(process.argv.length!==2)throw Error('Run the source-pinned differential separately with its explicit Desktop path');
const result=spawnSync(process.execPath,['--test',fileURLToPath(new URL('./observation.test.mjs',import.meta.url))],{stdio:'inherit'});
if(result.error)throw result.error;
process.exitCode=result.status??1;
