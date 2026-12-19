"""Read-only V2 source and Mach-O intake. Never dlopen the addon or compile anything."""
from collections import Counter
from pathlib import Path
import ast
import json
import os
import re
import stat
import subprocess
import sys

from core import HERE, API, TX_API, CAB, digest, canonical, process, require

DESKTOP = HERE.parents[2]
PLAN = 'eefcfa1fc300864c0803bebe5807beaeb7c7041827bc6ab4e0015d61ac77a312'
NATIVE = 'apps/wallet-desktop/native/'
PQ = NATIVE+'pq-transaction/'
PINS = '189d32dd5a4158eb10da581c0b61ac242f5ad1a0ef52ac2fe8db92963c05e5ad'
LEGACY = {
    'archive':'59aa33100c44cd92187baf568c8184bf3f7b27192ee15ba9a83d3623cf7bc797',
    'custody':'2c09ddb45505862403296d8593f052da597d351f631a1931a5dec5cd9a453caa',
    'image':'d864df0cc0380a559fabf4b5f99bfee318337f924d6b40d4f6731be9d8be0297'
}
PROFILES = {'ynx_auth_pq_profile_'+x+'_v2' for x in ('acquire','current','release','publish')}
CONFIRM = {'YNXInstallWalletConfirmationV1','YNXInstallWalletConfirmationEnrollmentV1'}
SWIFT = {'ynx_auth_pq_native_'+x for x in (
    'open_v1','current_v1','retire_v1','transaction_once_v1','copy_outcome_v1','close_v1',
    'release_closed_v1','capabilities_v1','open_initial_v1','account_initial_once_v1',
    'transaction_once_v2','read_original_v2','copy_outcome_v2','capabilities_v2')}
RUNTIME = {'_rt0_arm64_darwin_lib','runtime.main','crosscall2'}
ENTRY = {'originalPQ'+x for x in ('Open','Current','Retire','TransactionOnce','CopyOutcome','Close',
    'ReleaseClosed','Capabilities','OpenInitial','InitialOnce','PublishV2','TransactionOnceV2',
    'ReadOriginalV2','CopyOutcomeV2','V2Capabilities')}
CONSENT = {'originalPQConfirmation'+x+'V1' for x in ('Probe','Create','Public','Sign',
    'EnrollmentProbe','Prove','ProofRead')}
WIPE = 'ynx_auth_native_wipe_v1'
ADDON = 'original-auth-identity.node'
APP = 'com.ynxweb4.wallet.macos'
OFF = dict(executed=False,admission=False,signingVerified=False,approval=False,installedByTool=False)

def identity(s):
    return (s.st_dev,s.st_ino,s.st_mode,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns)

def read(path, pin=None):
    require(path.is_absolute() and path.resolve(strict=True)==path, 'V2_PATH:'+path.name)
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    with os.fdopen(fd,'rb') as f:
        s=os.fstat(fd)
        require(stat.S_ISREG(s.st_mode) and s.st_nlink==1 and 0<s.st_size<128*1024*1024, 'V2_FILE:'+path.name)
        raw=f.read(s.st_size+1)
        require(len(raw)==s.st_size and identity(s)==identity(os.fstat(fd))==identity(path.lstat()),
                'V2_READ_CHANGED:'+path.name)
        if pin:require(digest(raw)==pin,'V2_INPUT_PIN:'+path.name)
        return raw

def includes(contents,graph):
    # Model quoted-header lookup with the original translation unit's own
    # directory first. Wallet and SDK each own a DIFFERENT file of the same
    # name for query-source, so flattening these inputs is invalid.
    roots=['headers',NATIVE,'packages/wallet-auth/native',
           'packages/wallet-auth/native/vendor/link/include','apps/pay/native/producer']
    edges=[]
    for key,raw in sorted(contents.items()):
        if not key.endswith(('.mm','.c','.cpp','.inc','.h','.hpp')):continue
        for token in re.findall(rb'^\s*#\s*(?:import|include)\s+"([^"]+)"',raw,re.M):
            dep=token.decode('ascii')
            choices=[os.path.normpath(os.path.join(d,dep)) for d in [os.path.dirname(key),*roots]]
            found=[f for f in choices if f in graph]
            require(found and not os.path.isabs(dep),'V2_HEADER_MISSING:'+key+':'+dep)
            if len({graph[f] for f in found})>1:
                require(dep=='original-product-device-v4-query-source.inc.mm' and found[0]==choices[0],
                        'V2_COMPETING_HEADER:'+key+':'+dep)
            edges.append([key,dep,found[0]])
    return edges

def plan(repo, prepared, supplier, header_root):
    source=process('verify',repo,prepared)
    pins=json.loads(read(HERE/'desktop.json',PINS))
    local={name:read(DESKTOP/name,pin) for name,pin in pins.items()}
    original=json.loads(local['native/original-auth-identity-build.json'])
    extra=json.loads(local['native/http-v5-normal-build-inputs.json'])
    old=json.loads(local['scripts/canonical-native-portable-qa-continuation-data.json'])
    development=json.loads(local['scripts/account-qa-native-v3.json'])
    require(development[ADDON]==LEGACY['image'] and original['headerVersion']=='24.5.0','V2_BASE_VERSION')
    require([r['sha256'] for r in old['originalObjects'] if r['path'].endswith('.PQ.o')]==[LEGACY['custody']],
            'V2_OLD_CUSTODY_PIN')
    # The original 57-unit selection uses the V5 manifest for paths and switches only.
    # The real reviewed supplier leaves come from the common portable input set.
    graph={'apps/wallet-desktop/'+k:v for k,v in pins.items()}
    contents={'apps/wallet-desktop/'+k:v for k,v in local.items()}
    node={h['relative']:h['sha256'] for h in original['headers']}
    tree=ast.parse(local['scripts/build-wallet-native-cohort.py'])
    uv,=[n.value for n in ast.walk(tree) if isinstance(n,ast.Assign) and
         isinstance(n.targets[0],ast.Name) and n.targets[0].id=='uv']
    node.update(ast.literal_eval(uv))
    require(len(node)==19,'V2_HEADERS')
    for name,pin in node.items():
        contents['headers/'+name]=read(header_root/name,pin)
        graph['headers/'+name]=pin
    headers={}
    for r in old['sourceInputs']:
        key=r['path']
        if not key.startswith(('packages/wallet-auth/native/','apps/pay/native/producer/')): continue
        if key.endswith('.a'):
            require(r['sha256']==LEGACY['archive'],'V2_OLD_ARCHIVE_PIN')
            continue
        if key.endswith('/libynx_artifact_release.h'): continue  # generated, replaced together with archive
        data=read(supplier/key,r['sha256'])
        require(len(data)==r['bytes'],'V2_SUPPLIER_LENGTH')
        graph[key]=r['sha256']
        contents[key]=data
        if '/vendor/link/include/' in key:
            headers[Path(key).name]=r['sha256']
    # Match every original interface that exists on both sides, even when duplicated.
    checked={}
    for h in sorted((prepared/CAB).glob('*.h')):
        pin=digest(read(h))
        used=[key for key in graph if key.endswith('/'+h.name)]
        require(all(graph[key]==pin for key in used), 'V2_MIXED_HEADERS:'+h.name)
        require(h.name in headers or h.name in ('auth_source_statement_v2.h','tx_original.h'),
                'V2_UNTRACKED_CORE_HEADER:'+h.name)
        checked[h.name]=pin
    units=[]
    for descriptor in (original,extra):
        root=Path(descriptor.get('sourceRoot','${SOURCE_ROOT}'))
        for c in descriptor['commands']:
            args=c['argv']
            if '-c' not in args: continue
            unit=str(Path(args[args.index('-c')+1]).relative_to(root))
            require(unit in graph,'V2_ABSENT_UNIT:'+unit)
            if unit not in units:units.append(unit)
    require(len(units)==57 and units[0]==NATIVE+'original-auth-identity-node.mm','V2_BASE_UNITS')
    units+=[PQ+'profile-v2/Profile.cpp',PQ+'confirmation-v1/WalletConfirmation.mm']
    require(len({Path(x).name for x in units})==59 and all(u in graph for u in units),'V2_UNIT_SET')
    macros=[v for v in extra['commands'][1]['argv'] if v.startswith('-D')]
    require(len(macros)==14 and '-DYNX_ORIGINAL_WALLET_NATIVE_PQ_CUSTODY=1' in macros,'V2_ENTRY')
    swift=['YNX_ACCOUNT_INITIAL_NATIVE_V1','YNX_TRANSACTION_ORIGINAL_NATIVE_V2']
    roles={'cppMacros':macros+['-DYNX_TRANSACTION_ORIGINAL_NATIVE_V2=1'],
           'swiftConditions':swift,'importerDefinitions':[x+'=1' for x in swift],
           'swiftInputs':[PQ+'NativePQCustodyExports.swift',PQ+'PQBackupNativeDecoder.swift'],
           'swiftBridge':PQ+'NativeTransactionCABI.h','target':'arm64-apple-macosx13.0',
           'nodeHeaders':original['headerVersion'],'translationUnits':units,
           'archiveCount':1,'imagePath':NATIVE+ADDON,'client':APP,
           'coreSourceSHA256':source['sourceSHA256'],'coreABI':checked,'desktopSHA256':PINS,
           'quotedIncludes':includes(contents,graph),
           'supplierAndDesktopInputs':graph,'requiredExports':sorted(API)}
    require(digest(canonical(roles))==PLAN,'V2_GRAPH_DRIFT')
    return roles

def tool(program, flag, p):
    return subprocess.check_output(['/usr/bin/'+program,flag,str(p)],text=True,errors='strict',
        env=dict(PATH='/usr/bin:/bin',HOME='/var/empty',LC_ALL='C'),timeout=45)

def inspect(role,path,pin):
    require(role in ('archive','custody','binding','profile','confirmation','unit','image'),'V2_ROLE')
    require(re.fullmatch('[0-9a-f]{64}',pin),'V2_EXPECTED_PIN')
    s=identity(path.lstat())
    raw=read(path,pin)
    if role=='archive':
        require(raw.startswith(b'!<arch>\n'),'V2_ARCHIVE_FORMAT')
    else:
        require(raw[:4]==bytes.fromhex('cffaedfe'),'V2_EXPECT_THIN_MACHO')
    info=tool('otool','-hv',path)
    headers=re.findall(r'^\s*(MH_MAGIC\S*)\s+(\S+)\s+(\S+)\s+\S+\s+(\S+)',info,re.M)
    kind='DYLIB' if role=='image' else 'OBJECT'
    require(headers and all(h==('MH_MAGIC_64','ARM64','ALL',kind) for h in headers) and
            (len(headers)>1 if role=='archive' else len(headers)==1),'V2_DARWIN_ARM64')
    nm=tool('nm','-m',path)
    definitions=Counter()
    imports=set()
    weak=set()
    for row in nm.splitlines():
        name=re.search(r' _(\S+?)(?: \(from [^)]*\))?$',row)
        if not name:continue
        key=name[1]
        if 'weak ' in row:
            weak.add(key)
        elif '(__TEXT,__text)' in row:
            definitions[key]+=1
        elif '(undefined)' in row:
            imports.add(key)
    required={
        'archive':API|RUNTIME,'custody':SWIFT,'profile':PROFILES,'unit':set(),
        'binding':{'napi_register_module_v1'},'confirmation':CONFIRM,
        'image':API|RUNTIME|SWIFT|PROFILES|CONFIRM|{'napi_register_module_v1',WIPE}
    }[role]
    missing=sorted(k for k in required if definitions[k]!=1 or k in weak)
    refs=set()
    issues=[]
    if role in ('custody','binding','profile','confirmation','unit'):
        if 'YNXTransactionBatchSignV1' in imports or definitions['YNXTransactionBatchSignV1']:
            issues.append('V1_SIGN_REFERENCE')
        if any(definitions[x] for x in RUNTIME|API):issues.append('DUPLICATED_GO')
        if role!='custody' and (imports & TX_API or any(definitions[k] for k in SWIFT)):
            issues.append('CUSTODY_EXCLUSIVITY')
        if role!='profile' and any(definitions[k] for k in PROFILES):issues.append('PROFILE_EXCLUSIVITY')
        if role!='confirmation' and any(definitions[k] for k in CONFIRM):issues.append('CONFIRMATION_EXCLUSIVITY')
        if role=='custody':
            refs=(TX_API|{'YNXAccountInitialSignV1',WIPE}|(PROFILES-{'ynx_auth_pq_profile_publish_v2'}))
        if role=='binding':
            refs=SWIFT|{'ynx_auth_pq_profile_publish_v2','YNXInstallWalletConfirmationV1'}
    if role=='image':
        if imports & required or any(k.startswith(('ynx_auth_pq_', 'YNX')) for k in imports):
            issues.append('UNRESOLVED_OWNER')
        links=tool('otool','-L',path).splitlines()[1:]
        libs={line.strip().split(' (compatibility')[0] for line in links}
        allowed={'@loader_path/original-auth-runtime-libs/'+n for n in
                 ('libssl.3.dylib','libcrypto.3.dylib','libuv.1.dylib')}
        if not (allowed <= libs and all(k.startswith(('/usr/lib/','/System/Library/Frameworks/')) or
                k in allowed or k=='@rpath/'+ADDON for k in libs)):
            issues.append('RUNTIME_LIBRARIES')
        if not re.search(r'cmd LC_BUILD_VERSION\s+cmdsize \d+\s+platform (?:1|macos)\s+minos 13\.0(?:\.0)?\s',
                         tool('otool','-l',path), re.I):
            issues.append('IMAGE_MINIMUM')
    api=ENTRY|CONSENT if role=='image' else ENTRY if role=='binding' else CONSENT if role=='confirmation' else set()
    # A necessary literal, never evidence the method has been called or authorized.
    absent=sorted(k for k in api if k.encode()+b'\0' not in raw)
    bad_refs=sorted(refs-imports | (weak&refs))
    require(identity(path.lstat())==s and digest(read(path))==pin,'V2_TOOL_INPUT_CHANGED')
    if pin==LEGACY.get(role):issues.append('LEGACY_V1_'+role.upper())
    return dict(**OFF,role=role,sha256=pin,missingDefinitions=missing,missingImports=bad_refs,
                missingMethods=absent,rejected=issues,structurallyCompatible=not any([issues,missing,bad_refs,absent]))

def artifact_roles(roles):
    mapping={NATIVE+ADDON:'image','core/libynx_artifact_release.a':'archive',
             'objects/WalletPQV2.o':'custody'}
    for unit in roles['translationUnits']:
        base=Path(unit).name
        mapping['objects/'+base+'.o']={'Profile.cpp':'profile','WalletConfirmation.mm':'confirmation',
            'original-auth-identity-node.mm':'binding'}.get(base,'unit')
    return mapping

def receipt_match(roles, raw):
    row=json.loads(raw)
    require(raw==canonical(row) and set(row)=={'version','planSHA256','sha256'} and type(row['version']) is int
            and row['version']==2 and row['planSHA256']==digest(canonical(roles))==PLAN, 'V2_RECEIPT_BINDING')
    mapping=artifact_roles(roles)
    require(isinstance(row['sha256'],dict) and set(row['sha256'])==set(mapping),'V2_RECEIPT_SHAPE')
    for key,pin in row['sha256'].items():
        require(isinstance(pin,str) and re.fullmatch('[0-9a-f]{64}',pin) and pin not in LEGACY.values(),
                'V2_RECEIPT_LEGACY_OR_INVALID:'+key)
    return row['sha256']

def intake(roles, root, independent_pin):
    # Only pre-existing, independently measured inputs. This tool cannot
    # issue a receipt or create an approval by inspecting its own outputs.
    require(re.fullmatch('[0-9a-f]{64}',independent_pin),'V2_INDEPENDENT_PIN')
    raw=read(root/'delivery.json',independent_pin)
    pins=receipt_match(roles,raw)
    mapping=artifact_roles(roles)
    files=set(pins)|{'delivery.json'}
    dirs={p for key in files for p in Path(key).parents if str(p)!='.'}
    def shape():
        require(set(root.rglob('*'))=={root/p for p in files|dirs} and
                all(not (root/p).is_symlink() for p in dirs), 'V2_EXTRA_ARTIFACT')
    shape()
    checks={}
    for key,role in mapping.items():
        item=inspect(role,root/key,pins[key])
        require(item['structurallyCompatible'],'V2_ARTIFACT_CONTRACT:'+key)
        checks[key]=item['sha256']
    for key,pin in pins.items():read(root/key,pin)
    read(root/'delivery.json',independent_pin)
    shape()
    return dict(**OFF,role='review-only',planSHA256=PLAN,receiptSHA256=independent_pin,
                checkedArtifacts=checks,linkProvenanceVerified=False)

def cli(args):
    if len(args)==5 and args[0]=='plan':
        p=plan(*map(Path,args[1:]))
        sys.stdout.buffer.write(canonical(p))
        return 0
    if len(args)==4 and args[0]=='inspect':
        report=inspect(args[1],Path(args[2]),args[3])
        print(json.dumps(report,sort_keys=True))
        return 0 if report['structurallyCompatible'] else 1
    if len(args)==7 and args[0]=='intake':
        roles=plan(*map(Path,args[1:5]))
        print(json.dumps(intake(roles,Path(args[5]),args[6]),sort_keys=True))
        return 0
    raise ValueError('EXPECTED_PLAN_INSPECT_OR_INTAKE')

if __name__=='__main__':
    sys.exit(cli(sys.argv[1:]))
