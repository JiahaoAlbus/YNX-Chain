"""Local development link of the Wallet C++ cohort with a supplied, unmodified
custody object. No key generation, Swift compilation or image admission.
A missing, altered or unrelated object is never substituted or rebuilt here.
"""
import hashlib, json, os, subprocess, sys
from pathlib import Path

def check(ok, why):
    if not ok:
        raise ValueError(why)


def read(path, sha=None):
    check(path.resolve(strict=True)==path and path.is_file(), path.name)
    data=path.read_bytes()
    check(sha is None or hashlib.sha256(data).hexdigest()==sha, 'mismatched '+path.name)
    return data


def main(repo, build, destination):
    repo=repo.resolve(strict=True)
    build=build.resolve(strict=True)
    dest=destination.parent.resolve(strict=True)/destination.name
    check(sys.platform=='darwin' and os.uname().machine=='arm64', 'macOS arm64 only')
    scripts=Path(__file__).resolve().parent
    approved=json.loads(read(scripts/'canonical-native-portable-qa-continuation-data.json',
        'b4aee054ce4af57f5eb860d0b7da9a53b5a97305a0a3a4b891de1efc5b3eb7d9'))
    receipt=json.loads(read(build/'compile.json'))
    check(len(receipt['units'])==57 and receipt['nodeHeaders']=='24.5.0', 'incomplete cohort')
    for key, sha in receipt['dependencies'].items():
        read((build/'node'/key[8:] if key.startswith('headers/') else repo/key),sha)
    objects=[]
    for row in receipt['units']:
        check(row['unit'] in receipt['dependencies'], 'unexpected unit')
        read(repo/row['unit'],row['source'])
        obj=build/(Path(row['unit']).name+'.o')
        read(obj,row['object'])
        objects.append(str(obj))
    check(len(set(objects))==57, 'duplicate translation unit')
    pins={item['path']: item['sha256'] for item in approved['sourceInputs']}
    pq='apps/wallet-desktop/native/pq-transaction/'
    archive='packages/wallet-auth/native/vendor/link/libynx_artifact_release.a'
    libraries=['packages/wallet-auth/native/vendor/runtime-inputs/'+name for name in
               ('libssl.3.dylib','libcrypto.3.dylib','libuv.1.dylib')]
    for key in [pq+name for name in ('NativePQCustody.h','NativePQCustodyExports.swift',
        'NativeTransactionCABI.h','PQBackupNativeDecoder.swift','account_initial.h',
        'native-wipe.c','tx_batch.h')]+[archive]+libraries:
        read(repo/key,pins[key])
    custody,=[item for item in approved['originalObjects']
              if item['path'].endswith('/original-auth-common.arm64.PQ.o')]
    data=read(Path(custody['path']), custody['sha256'])
    check(len(data)==custody['bytes'], 'custody object size')
    dest.mkdir(mode=0o700)
    product=dest/'apps/wallet-desktop/native'
    product.mkdir(parents=True)
    copy=dest/'custody.o'
    copy.write_bytes(data)
    runtime='apps/wallet-desktop/native/original-wallet-portable-runtime-inputs.json'
    check(hashlib.sha256(read(repo/runtime)).hexdigest()=='b2f0fffd2105e83d2a49c2a104fad301baea95d10b81c93ff505dec320319c9a','runtime manifest')
    (dest/runtime).write_bytes(read(repo/runtime))
    for item in json.loads(read(repo/runtime))['libraries']:
        for pin in [item['input']]+[v['input'] for v in item['licenses']]:
            key=pin['path']
            check(key in pins and pins[key]==pin['sha256'] and key.startswith('packages/wallet-auth/native/vendor/runtime-inputs/'),key)
            path=dest/key
            path.parent.mkdir(parents=True,exist_ok=True)
            path.write_bytes(read(repo/key,pins[key]))
    env=dict(PATH='/usr/bin:/bin',LC_ALL='C')
    sdk=subprocess.check_output(['/usr/bin/xcrun','--sdk','macosx','--show-sdk-path'],env=env,text=True).strip()
    read(Path(sdk).resolve()/'SDKSettings.json',receipt['settings'])
    output=product/'original-auth-identity.linked.node'
    cmd=['/usr/bin/clang++','-arch','arm64','-mmacosx-version-min=13.0','-isysroot',sdk,
         '-dynamiclib','-Wl,-headerpad_max_install_names','-Wl,-undefined,dynamic_lookup',
         '-L'+sdk+'/usr/lib/swift',*objects,str(copy),str(repo/archive),
         *[str(dest/i) for i in libraries],'-lbsm','-lresolv']
    for framework in ('Foundation','IOKit','AppKit','ServiceManagement','LocalAuthentication','Security'):
        cmd.extend(['-framework',framework])
    subprocess.run(cmd+['-o',str(output)],check=True,env=env)
    symbols=subprocess.check_output(['/usr/bin/nm','-u',str(output)],env=env,text=True)
    unresolved=[s.strip() for s in symbols.splitlines() if 'ynx' in s.lower()]
    check(not unresolved, 'unresolved '+str(unresolved))
    portable=product.parent/'scripts'
    portable.mkdir()
    for name in ('original-auth-portable-stage.mjs','original-auth-runtime-relocate.mjs'):
        (portable/name).write_bytes(read(scripts/name))
    subprocess.run([os.environ['NODE_EXE'],str(portable/'original-auth-portable-stage.mjs')],check=True,env=env)
    linked=product/'original-auth-identity.node'
    image=read(linked)
    check(0<len(image)<=16777216, 'image byte bound')
    result=dict(imageSHA256=hashlib.sha256(image).hexdigest(),size=len(image),cohort=len(objects),
        custody=custody['sha256'],combinedArchive=pins[archive],nativeAdmission=False,loaded=False)
    (dest/'cohort-link.json').write_text(json.dumps(result,indent=2)+'\n')
    print(json.dumps(result))


if __name__=='__main__':
    if len(sys.argv)!=4:
        raise SystemExit('Expected same source export, cohort and fresh output directory')
    main(*map(Path,sys.argv[1:]))
