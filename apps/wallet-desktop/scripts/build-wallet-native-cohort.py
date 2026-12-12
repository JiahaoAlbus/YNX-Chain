"""Compile the development Wallet native C/C++/Objective-C++ cohort.
Input is a clean source export. Never replay captured commands or generate
release credentials, alter the frozen build receipts, or install an addon.
"""
from pathlib import Path
import hashlib, json, os, re, shlex, subprocess, sys

def require(ok, cause):
    if not ok:
        raise ValueError(cause)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def fixed(path, pin):
    require(path.resolve(strict=True) == path and path.is_file(), path.name)
    data = path.read_bytes()
    require(hashlib.sha256(data).hexdigest() == pin, path.name)
    return data


def build(source, headers, result):
    source = source.resolve(strict=True)
    headers = headers.resolve(strict=True)
    result = result.parent.resolve(strict=True) / result.name
    wallet = source / 'apps/wallet-desktop/native'
    auth = source / 'packages/wallet-auth/native'
    pay = source / 'apps/pay/native/producer'
    manifests = [('original-auth-identity-build.json','125a0fd40168ca7a9842644bb24e70c669bf4596d9eb36e8c4f1daa62dc43485'),
                 ('http-v5-normal-build-inputs.json','dd46d03a07336ceb709292a80f963841abe105eba949f1dde641b2dbc53e5e23')]
    base, v5 = [json.loads(fixed(wallet / name, pin)) for name, pin in manifests]
    inputs = [wallet, auth, auth / 'vendor/link/include', pay]
    sources = {}
    for descriptor, prefix in [(base, base['sourceRoot']), (v5, '${SOURCE_ROOT}')]:
        for cmd in descriptor['commands']:
            args = cmd['argv']
            if '-c' not in args:
                continue
            path = source / Path(args[args.index('-c')+1]).relative_to(prefix)
            require(path.parent in inputs + [wallet/'pq-transaction'] and
                    path.suffix in ('.mm','.cpp','.c') and path.resolve(strict=True)==path, path.name)
            sources[path] = digest(path)
    macros = [x for x in v5['commands'][1]['argv'] if x.startswith('-D')]
    require(len(macros)==14 and len(sources)==57, 'changed build contract')
    result.mkdir(mode=0o700)
    node = result / 'node'
    node.mkdir()
    # All headers here are from the same 24.5.0 tree, including libuv.
    uv = {'uv.h': 'fddec8c096616675b4578d85222663c8624dce3ee67f5be1c33ba83eb02a827c',
          'uv/aix.h': 'bed77e4cf6c06f1224e681cbe607eff04713ca0c1e1f4a102e6a6565ee3f02aa',
          'uv/bsd.h': '963533ff4b16f72a204a8c760896a857c54d0ac50570f1793e3bef1f2ae8b35f',
          'uv/darwin.h': '222b6dd3ce67cfbb735b14b1662f065fc23570d6969acf463b39d946b7590d8c',
          'uv/errno.h': '4242edf790e4569ef349026ab4c6e31093334ee5fc02b16ed7a0d9fbacdffd16',
          'uv/linux.h': 'adce0ed0821c8466a87a0a4c9e0df9ea7e4a4b24d099c7d7ed196f72a13f669d',
          'uv/os390.h': '98388ae32ce2c4390b82c3529539d2a476c44f590e960ed30a79f72b807ecd02',
          'uv/posix.h': 'e9d7218b34e6e89b7b412891b7e2aa8b3a561c5ce9714c1f4def6c8a8593a6a6',
          'uv/sunos.h': '29d4b4ef48dc3c3ab32d75e0a85bcb80e084d42b32aae40d67fc1d882b93298a',
          'uv/threadpool.h': '09ae41099af710289155be012df45c2fce04da6a02e813278b4558935e645938',
          'uv/tree.h': '34393c74082c71ddd5bd9ec4afe30ef03df7fa7bb64be5a50ae070cdfebb5c43',
          'uv/unix.h': 'a246095a1476d76631f5ec85be171aee8107eb0423007546ec91c58887c28f02',
          'uv/version.h': 'aef7fb55ffcece76db9cb7f87d0632e432369747f329679779616cd0721981da',
          'uv/win.h': '51b6bf729c4c3e66cd89e0b0b0d734998776e675fe0a5eda9db77b634eb83ef0'}
    (node / 'uv').mkdir()
    for relative, pin in uv.items():
        (node / relative).write_bytes(fixed(headers / relative, pin))
    for row in base['headers']:
        data = fixed(headers / row['relative'],row['sha256'])
        (node / row['relative']).write_bytes(data)
    env = dict(PATH='/usr/bin:/bin',LC_ALL='C',CLANG_MODULE_CACHE_PATH=str(result/'module-cache'))
    sdk = Path(subprocess.check_output(['/usr/bin/xcrun','--sdk','macosx','--show-sdk-path'],env=env,text=True).strip()).resolve(strict=True)
    system = sdk/'SDKSettings.json'
    settings = digest(system)
    receipts = []
    hashes = {}
    for i, (path, before) in enumerate(sources.items()):
        obj, dep = result / (path.name+'.o'), result / (path.name+'.d')
        args = (['/usr/bin/clang','-std=c11'] if path.suffix=='.c'
                else ['/usr/bin/clang++','-std=c++17']+macros)
        if path.suffix=='.mm':
            args.append('-fobjc-arc')
        args += ['-isysroot',str(sdk),'-arch','arm64','-mmacosx-version-min=13.0','-fPIC','-Wno-deprecated-declarations']
        args += ['-I'+str(x) for x in [node]+inputs]
        args += ['-MMD','-MF',str(dep),'-c',str(path),'-o',str(obj)]
        print(i+1,len(sources),path.name,flush=True)
        require(not obj.exists(), 'object collision')
        subprocess.run(args,check=True,env=env,timeout=90)
        require(before==digest(path),'source changed')
        for entry in shlex.split(dep.read_text().replace('\\\n',' ').split(': ',1)[1]):
            f = Path(os.path.normpath(entry))
            if f == system:
                require(digest(system)==settings,system.name)
                continue
            require(f.resolve(strict=True)==f and f.is_file() and
                    any(x in f.parents for x in [node]+inputs), 'untracked dependency '+entry)
            sha = digest(f)
            require(hashes.setdefault(f,sha)==sha, 'dependency changed')
        receipts.append(dict(unit=str(path.relative_to(source)),object=digest(obj),source=before))
    require(all(digest(f)==sha for f,sha in hashes.items()),'late source change')
    deps = {('headers/'+str(f.relative_to(node)) if node in f.parents else str(f.relative_to(source))):sha
            for f,sha in hashes.items()}
    proof = dict(sdk=sdk.name,settings=settings,units=receipts,dependencies=deps,macros=macros,
                 nodeHeaders=base['headerVersion'],nativeAdmission=False,installed=False)
    (result/'compile.json').write_text(json.dumps(proof,indent=2)+'\n')


if __name__ == '__main__':
    if len(sys.argv)!=4:
        raise SystemExit('Expected exported repo root, Node 24.5 header path and new output directory')
    build(*map(Path,sys.argv[1:]))
