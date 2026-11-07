const {withSettingsGradle,withAppBuildGradle,withMainApplication,withPodfile}=require('expo/config-plugins');

const settings=`// YNX_PQ_NATIVE_SETTINGS_BEGIN
include ':ynx-pq-custody'
project(':ynx-pq-custody').projectDir = new File(rootProject.projectDir, '../modules/ynx-pq-custody/android')
// YNX_PQ_NATIVE_SETTINGS_END`;
const dependency=`// YNX_PQ_NATIVE_DEPENDENCY_BEGIN
dependencies { implementation project(':ynx-pq-custody') }
// YNX_PQ_NATIVE_DEPENDENCY_END`;
const kotlinImport='import com.ynx.wallet.pq.YNXPQCustodyPackage';
const kotlinPackage=`// YNX_PQ_NATIVE_PACKAGE_BEGIN
          add(YNXPQCustodyPackage())
          // YNX_PQ_NATIVE_PACKAGE_END`;
const pod=`# YNX_PQ_NATIVE_POD_BEGIN
  pod 'YNXPQCustody', :path => '../modules/ynx-pq-custody'
  # YNX_PQ_NATIVE_POD_END`;

function exactBlock(source,block,marker,anchor){
  const first=source.indexOf(marker);
  if(first>=0){
    if(source.indexOf(marker,first+marker.length)>=0||!source.includes(block))throw Error('Unrecognized '+marker);
    return source;
  }
  if(anchor){
    if(source.split(anchor).length!==2)throw Error('Missing or ambiguous PQ registration anchor');
    return source.replace(anchor,anchor+'\n  '+block);
  }
  return source+'\n'+block+'\n';
}
function patchMainApplication(source){
  if(!source.includes(kotlinImport)){
    if(!/^package [^\n]+\n/.test(source))throw Error('PQ registration requires Kotlin package');
    source=source.replace(/^(package [^\n]+\n)/,'$1\n'+kotlinImport+'\n');
  }
  return exactBlock(source,kotlinPackage,'// YNX_PQ_NATIVE_PACKAGE_BEGIN','PackageList(this).packages.apply {');
}
const patchSettings=source=>exactBlock(source,settings,'// YNX_PQ_NATIVE_SETTINGS_BEGIN');
const patchDependency=source=>exactBlock(source,dependency,'// YNX_PQ_NATIVE_DEPENDENCY_BEGIN');
const patchPodfile=source=>exactBlock(source,pod,'# YNX_PQ_NATIVE_POD_BEGIN','use_expo_modules!');

module.exports=function withYnxPQCustody(config){
  config=withSettingsGradle(config,mod=>{mod.modResults.contents=patchSettings(mod.modResults.contents);return mod;});
  config=withAppBuildGradle(config,mod=>{mod.modResults.contents=patchDependency(mod.modResults.contents);return mod;});
  config=withMainApplication(config,mod=>{if(mod.modResults.language!=='kt')throw Error('PQ registration requires Kotlin MainApplication');mod.modResults.contents=patchMainApplication(mod.modResults.contents);return mod;});
  return withPodfile(config,mod=>{mod.modResults.contents=patchPodfile(mod.modResults.contents);return mod;});
};
// Pure transforms are shared with the actual checked-in native host files.
// Missing original Auth/Core archive still fails the Native module's strong
// link/CMake gate. Registration never supplies a substitute signer or producer.
module.exports.patches={patchSettings,patchDependency,patchMainApplication,patchPodfile};
