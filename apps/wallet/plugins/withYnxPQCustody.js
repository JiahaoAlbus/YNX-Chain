const {withSettingsGradle,withAppBuildGradle,withMainApplication,withPodfile}=require('expo/config-plugins');

const settings=`// YNX_PQ_NATIVE_SETTINGS_BEGIN
include ':ynx-pq-custody'
project(':ynx-pq-custody').projectDir = new File(rootProject.projectDir, '../modules/ynx-pq-custody/android')
// YNX_PQ_NATIVE_SETTINGS_END`;
const dependency=`// YNX_PQ_NATIVE_DEPENDENCY_BEGIN
dependencies { implementation project(':ynx-pq-custody') }
// YNX_PQ_NATIVE_DEPENDENCY_END`;
// Existing projects with the separate offline app use variant-specific
// registration. A clean Expo generation still gets the mandatory full module.
const variantDependency=`// YNX_PQ_NATIVE_DEPENDENCY_BEGIN
dependencies {
    debugImplementation project(':ynx-pq-custody')
    releaseImplementation project(':ynx-pq-custody')
}
// YNX_PQ_NATIVE_DEPENDENCY_END`;
// Preserve the checked-in internal lab dependency without adding it to a fresh
// production project. Both recognized blocks still require exact bytes.
const labVariantDependency=variantDependency.replace("    releaseImplementation project(':ynx-pq-custody')",
  "    releaseImplementation project(':ynx-pq-custody')\n    custodyLabImplementation project(':ynx-pq-custody')");
const variantPackage=`// YNX_PQ_NATIVE_PACKAGE_BEGIN
          registerCustody(this)
          // YNX_PQ_NATIVE_PACKAGE_END`;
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
  if(source.includes('registerCustody(this)')){
    if(source.includes(kotlinImport)||!source.includes(variantPackage))throw Error('Unrecognized PQ package registration');
    return exactBlock(source,variantPackage,'// YNX_PQ_NATIVE_PACKAGE_BEGIN');
  }
  if(!source.includes(kotlinImport)){
    if(!/^package [^\n]+\n/.test(source))throw Error('PQ registration requires Kotlin package');
    source=source.replace(/^(package [^\n]+\n)/,'$1\n'+kotlinImport+'\n');
  }
  return exactBlock(source,kotlinPackage,'// YNX_PQ_NATIVE_PACKAGE_BEGIN','PackageList(this).packages.apply {');
}
const patchSettings=source=>exactBlock(source,settings,'// YNX_PQ_NATIVE_SETTINGS_BEGIN');
function patchDependency(source){
  if(source.includes('src/withCustody/')||source.includes('applicationIdSuffix ".offline"')){
    for(const variant of ['debug','release']){
      if(source.split(variant+".java.srcDir 'src/withCustody/java'").length!==2)throw Error('Unrecognized PQ variant');
    }
    const expected=source.includes(labVariantDependency)?labVariantDependency:variantDependency;
    if(!source.includes(expected))throw Error('Unrecognized PQ dependency registration');
    return exactBlock(source,expected,'// YNX_PQ_NATIVE_DEPENDENCY_BEGIN');
  }
  return exactBlock(source,dependency,'// YNX_PQ_NATIVE_DEPENDENCY_BEGIN');
}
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
