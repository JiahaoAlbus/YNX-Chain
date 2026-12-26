// macOS local development only. All inputs and outputs are explicit and
// separate from the production web root and the normal CLI candidate.
import {mkdir,readFile,writeFile,lstat,chmod,realpath} from 'node:fs/promises';
import {join,isAbsolute,dirname,basename} from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const [backend,launcher,target,test]=process.argv.slice(2);
if(test!==undefined&&test!=='--window-test')throw Error('Unknown preview build mode');
const testing=test==='--window-test';
if(process.platform!=='darwin'||process.arch!=='arm64'||![backend,launcher,target].every(p=>p&&isAbsolute(p)))
  throw Error('Usage: package-local-preview.mjs ABS_CLOUDD ABS_SWIFT_LAUNCHER ABS_FRESH_DIRECTORY (macOS arm64)');
const root=fileURLToPath(new URL('../',import.meta.url));
const output=join(await realpath(dirname(target)),basename(target));
if(output.startsWith(root))throw Error('Place the development output outside the product source');
await mkdir(output,{mode:0o700});
const bundle=join(output,testing?'Cloud Window Test.app':'YNX Cloud Preview.app'),contents=join(bundle,'Contents');
const resources=join(contents,'Resources'),mac=join(contents,'MacOS');
for(const path of [bundle,contents,mac,resources,join(resources,'web'),join(resources,'no-docs')])await mkdir(path);
const sha=data=>createHash('sha256').update(data).digest('hex');
const manifest={mode:testing?'TEST_WINDOW_ONLY':'LOCAL_PUBLIC_DEVELOPMENT_ONLY',realWallet:false,productionRelease:false,platform:'darwin-arm64',inputs:{},outputs:{}};
async function source(name,path=join(root,name)){
  const stat=await lstat(path);
  if(!stat.isFile()||!stat.size)throw Error('Regular file required for '+name);
  const raw=await readFile(path);
  manifest.inputs[name]=sha(raw);
  return raw;
}
async function put(name,raw,mode=0o644){
  const path=join(contents,name);
  await writeFile(path,raw,{flag:'wx',mode});
  await chmod(path,mode);
  manifest.outputs[name]=sha(await readFile(path));
}
for(const f of ['index.html','app.js','styles.css','mobile.css','i18n.js','file-interface.js','file-transfers.js','access-original-observation.js','share-url.js','verified-download.js']){
  let data=await source('web/'+f);
  if(f==='app.js'||f==='styles.css'){
    const dev=await source('preview/'+(f==='app.js'?'workspace.js':'notice.css'));
    if(data.includes('Local PUBLIC development workspace'))throw Error('Development code in the normal web source');
    data=Buffer.concat([data,Buffer.from('\n'),dev,Buffer.from('\n')]);
  }
  await put('Resources/web/'+f,data);
}
// Use the existing product artwork at all standard macOS bundle sizes.
const iconset=join(output,'Cloud.iconset');
const artwork=join(output,'Cloud.png');
await mkdir(iconset);
await writeFile(artwork,await source('mobile/assets/icon.png'),{flag:'wx'});
for(const points of [16,32,128,256,512]){
  for(const scale of [1,2]){
    const pixels=String(points*scale);
    const filename='icon_'+points+'x'+points+(scale===2?'@2x':'')+'.png';
    execFileSync('/usr/bin/sips',['-z',pixels,pixels,artwork,'--out',join(iconset,filename)]);
  }
}
execFileSync('/usr/bin/iconutil',['-c','icns',iconset,'-o',join(output,'Cloud.icns')]);
await put('Resources/Cloud.icns',await readFile(join(output,'Cloud.icns')));
await put('Resources/ynx-cloudd',await source('ynx-cloudd',backend),0o755);
await put('MacOS/CloudPreview',await source('CloudPreview',launcher),0o755);
await put('Info.plist',`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleDevelopmentRegion</key><string>zh_CN</string>
<key>CFBundleExecutable</key><string>CloudPreview</string>
<key>CFBundleIconFile</key><string>Cloud.icns</string>
<key>CFBundleName</key><string>YNX Cloud Preview</string>
<key>CFBundleDisplayName</key><string>YNX Cloud 本机开发版</string>
<key>CFBundleIdentifier</key><string>com.ynxweb4.cloud.local-preview${testing?'.qa':''}</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>20261226.7</string>
<key>CFBundleShortVersionString</key><string>1.1.0</string>
<key>NSHighResolutionCapable</key><true/>
<key>LSMinimumSystemVersion</key><string>13.0</string>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>\n`);
execFileSync('/usr/bin/plutil',['-lint',join(contents,'Info.plist')]);
execFileSync(process.execPath,['--input-type=module','--check'],{input:await readFile(join(resources,'web/app.js'))});
const sign='/usr/bin/codesign';
execFileSync(sign,['--force','--sign','-','--timestamp=none',bundle]);
execFileSync(sign,['--verify','--strict','--deep',bundle]);
manifest.outputs['MacOS/CloudPreview']=sha(await readFile(join(mac,'CloudPreview')));
manifest.outputs['_CodeSignature/CodeResources']=sha(await readFile(join(contents,'_CodeSignature/CodeResources')));
manifest.signing='ad-hoc only';
if(testing){
  await writeFile(join(output,'BUILD.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});
  console.log('Test-only bundle prepared. No distribution archive.');
  process.exit(0);
}
const zip=join(output,'YNX-Cloud-Preview-macOS-arm64.zip');
execFileSync('/usr/bin/ditto',['-c','-k','--norsrc','--keepParent',bundle,zip]);
manifest.archive={name:basename(zip),sha256:sha(await readFile(zip))};
await writeFile(join(output,'BUILD.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({bundle,mode:manifest.mode,archive:manifest.archive}));
