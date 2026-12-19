"""Static package scope checks for Wallet's two read-only Android variants."""
import argparse
import hashlib
import json
import re
import struct
import subprocess
import sys
import zipfile
from pathlib import Path

PACKAGE = 'com.ynxweb4.wallet'
BUILDS = {
    68: ('1.0.62-testnet-preview-custody-lab', 'tlsLab'),
    69: ('1.0.63-testnet-preview-device-lab', 'tlsPhoneLab'),
    70: ('1.0.64-testnet-preview-custody-lab', 'tlsLab'),
    71: ('1.0.65-testnet-preview-device-lab', 'tlsPhoneLab'),
    72: ('1.0.66-testnet-preview-custody-lab', 'tlsLab'),
    73: ('1.0.67-testnet-preview-device-lab', 'tlsPhoneLab'),
    74: ('1.0.68-testnet-preview-custody-lab', 'tlsLab'),
    75: ('1.0.69-testnet-preview-device-lab', 'tlsPhoneLab'),
    76: ('1.0.70-testnet-preview-custody-lab', 'tlsLab'),
    77: ('1.0.71-testnet-preview-device-lab', 'tlsPhoneLab'),
    78: ('1.0.72-testnet-preview-custody-lab', 'tlsLab'),
    79: ('1.0.73-testnet-preview-device-lab', 'tlsPhoneLab'),
    80: ('1.0.74-testnet-preview-custody-lab', 'tlsLab'),
    81: ('1.0.75-testnet-preview-device-lab', 'tlsPhoneLab'),
    82: ('1.0.76-testnet-preview-custody-lab', 'tlsLab'),
    83: ('1.0.77-testnet-preview-device-lab', 'tlsPhoneLab'),
    84: ('1.0.78-testnet-preview-custody-lab', 'tlsLab'),
    85: ('1.0.79-testnet-preview-device-lab', 'tlsPhoneLab'),
    86: ('1.0.80-testnet-preview-custody-lab', 'tlsLab'),
    87: ('1.0.81-testnet-preview-device-lab', 'tlsPhoneLab'),
}
COMPONENTS = {
    'activity': {PACKAGE + '.MainActivity', 'com.google.mlkit.vision.codescanner.internal.GmsBarcodeScanningDelegateActivity',
                 'com.google.android.gms.common.api.GoogleApiActivity'},
    'activity-alias': {PACKAGE + '.CustodyLabLauncher'},
    'provider': {'expo.modules.filesystem.FileSystemFileProvider', 'expo.modules.clipboard.ClipboardFileProvider',
                 'com.google.mlkit.common.internal.MlKitInitProvider', 'androidx.startup.InitializationProvider'},
    'receiver': {'androidx.profileinstaller.ProfileInstallReceiver',
                 'com.google.android.datatransport.runtime.scheduling.jobscheduling.AlarmManagerSchedulerBroadcastReceiver'},
    'service': {'androidx.camera.core.impl.MetadataHolderService', 'com.google.mlkit.common.internal.MlKitComponentDiscoveryService',
                'com.google.android.datatransport.runtime.backends.TransportBackendDiscovery',
                'com.google.android.datatransport.runtime.scheduling.jobscheduling.JobInfoSchedulerService'},
}
ASSETS = {'assets/' + leaf for leaf in """
dexopt/baseline.prof dexopt/baseline.profm index.android.bundle app.config
isolated-leaf.der isolated-leaf.sha256 isolated-ledger.txt
mlkit_barcode_models/barcode_ssd_mobilenet_v1_dmp25_quant.tflite
mlkit_barcode_models/oned_auto_regressor_mobile.tflite
mlkit_barcode_models/oned_feature_extractor_mobile.tflite
""".split()}
LIBS = {'lib/arm64-v8a/lib' + leaf + '.so' for leaf in """
appmodules barhopper_v3 c++_shared expo-modules-core fbjni gifimage hermestooling hermesvm
image_processing_util_jni imagepipeline jnidispatch jsi native-filters native-imagetranscoder
react_codegen_rnsvg react_codegen_safeareacontext reactnative static-webp surface_util_jni
uniffi_yttrium_wcpay ynx_artifact_release ynx_lab_runtime ynx_pq_custody zstd-kmp
""".split()}
# Match dedicated actions. Chain IDs, EVM parsers, generic RN bridges, ledger
# observation, WalletConnect and retained original queries are not actions.
ROUTE = re.compile(
    r'cross[-_ ]?chain[-_ ]?(?:route|transfer|send|swap|quote|confirm|screen|start|navigator|launcher|service|worker|execute|module)'
    r'|(?:start|request|prepare|confirm|execute|submit|dispatch|open)(?:bridge|cross[-_]?chain|cctp)'
    r'|bridge[-_ ]?(?:route|transfer|swap|quote|deposit|withdraw)'
    r'|(?:ynxwallet|ynx)://(?:bridge|cross[-_]?chain|cctp)'
    r'|(?:^|[^a-z0-9])cctp(?:[^a-z0-9]|$)|(?-i:CCTP(?=[A-Z]))|跨[链鏈](?:转账|轉帳|兑换|兌換)', re.I)
RISK = ['bridge-route', 'cross-chain-route']
PRODUCTS = ('native-staking liquid-staking-candidate withdrawal-queue safety-module service-security-pool '
            'dex-lp vault trading-subaccount api-wallet portfolio-margin stablecoin solver-auction '
            'protocol-owned-liquidity treasury-multisig').split()


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def no_route(value, origin):
    match = ROUTE.search(value)
    if match:
        raise ValueError(f'{origin}: unexpected execution marker {match[0]}')


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def manifest_scope(text):
    # 'queries' describes outbound discovery. Only the application subtree
    # can register an incoming intent or component.
    require(text.count('    E: application (') == 1, 'expected one application')
    head, app = text.split('    E: application (')
    require(f'A: package="{PACKAGE}"' in head, 'unexpected package')
    match = re.search(r'android:versionCode\([^)]+\)=\(type 0x10\)0x([a-f0-9]+)\b', head)
    code = int(match[1], 16) if match else None
    require(code in BUILDS and re.search(r'android:versionName\([^)]+\)="'+re.escape(BUILDS[code][0])+'"',head), 'unreviewed lab version')
    no_route(text, 'manifest')
    require(not re.search(r'android:(?:host|scheme|path|pathPrefix|pathPattern)\(|E: data |android.intent.action.VIEW|BROWSABLE', app),
            'unexpected inbound routing')
    parts = re.split(r'^      E: ([\w-]+) \(line=', app, flags=re.M)
    require(f'="{PACKAGE}.MainApplication"' in parts[0], 'application host changed')
    for flag in ('allowBackup', 'usesCleartextTraffic'):
        require(re.search(r'android:' + flag + r'\([^)]+\)=\(type 0x12\)0x0\b', parts[0]), flag)
    require('android:debuggable' not in parts[0] or
            re.search(r'android:debuggable\([^)]+\)=\(type 0x12\)0x0\b', parts[0]), 'debuggable variant')
    seen, updates = set(), []
    for kind, body in zip(parts[1::2], parts[2::2]):
        name = re.search(r'^        A: android:name\([^)]+\)="([^"]+)"', body, re.M)
        name = name[1] if name else ''
        if kind == 'meta-data' and name == 'expo.modules.updates.ENABLED':
            updates.append(bool(re.search(r'android:value\([^)]+\)=\(type 0x12\)0x0\b', body)))
        if kind not in COMPONENTS:
            require(kind in ('meta-data', 'uses-library'), f'unknown manifest component {kind}')
            continue
        require(name in COMPONENTS[kind] and name not in seen, f'unreviewed {kind}: {name}')
        seen.add(name)
        exported = name in {PACKAGE+'.MainActivity', PACKAGE+'.CustodyLabLauncher',
                            'androidx.profileinstaller.ProfileInstallReceiver'}
        flag = 'ffffffff' if exported else '0'
        require(re.search(r'android:exported\([^)]+\)=\(type 0x12\)0x' + flag + r'\b', body),
                f'changed exported component {name}')
        if kind == 'activity-alias':
            require(re.search(r'android:targetActivity\([^)]+\)="com\.ynxweb4\.wallet\.MainActivity"', body)
                    and body.count('E: intent-filter ') == 1 and body.count('E: action ') == 1
                    and body.count('E: category ') == 1 and '"android.intent.action.MAIN"' in body
                    and '"android.intent.category.LAUNCHER"' in body, 'launcher mismatch')
        elif name == 'androidx.profileinstaller.ProfileInstallReceiver':
            actions = re.findall(r'E: action [^\n]*\n[^\n]*?="([^"]+)"', body)
            require('"android.permission.DUMP"' in body and len(actions) == body.count('E: action ')
                    and all(a in {'androidx.profileinstaller.action.'+s for s in
                                  ('INSTALL_PROFILE','SKIP_FILE','SAVE_PROFILE','BENCHMARK_OPERATION')}
                            for a in actions), 'unexpected profile receiver')
        else:
            require('E: intent-filter ' not in body, f'new handler {name}')
    require(updates == [True], 'Expo updates not disabled')
    require({PACKAGE+'.MainActivity', PACKAGE+'.CustodyLabLauncher'} <= seen, 'no launcher')
    return code, sorted(seen)


def check_names(names):
    require(len(names) == len(set(names)), 'duplicate APK entry')
    for name in names:
        require(not set(name.split('/')).intersection(('', '.', '..')) and '\\' not in name, 'ambiguous APK entry')
        no_route(name, 'archive path')
        require(not re.search(r'(?:^|[/.@_-])(?:cross[-_]?chain|cctp)(?:[/.@_-]|$)', name, re.I),
                'dedicated cross-chain package')
        if name.startswith('res/'):
            require(name.endswith(('.xml','.png','.webp')), 'unexpected packaged resource')
        if name.lower().endswith(('.dex','.so','.apk','.jar','.zip','.hbc','.bundle','.class','.js','.mjs','.wasm')):
            require(name in LIBS or name == 'assets/index.android.bundle' or re.fullmatch(r'classes(?:[2-9]|[1-9]\d+)?\.dex', name),
                    'unexpected executable payload')
    require({n for n in names if n.startswith('assets/')} == ASSETS, 'asset inventory changed')
    require({n for n in names if n.startswith('lib/')} == LIBS, 'native inventory changed')
    dex = [n for n in names if n.endswith('.dex')]
    require(dex and set(dex) == {'classes'+(str(i) if i>1 else '')+'.dex' for i in range(1,len(dex)+1)}, 'DEX set')
    return dex


def check_entries(apk):
    names = apk.namelist()
    dex = check_names(names)
    rows = apk.infolist()
    require(len(rows) < 10000 and sum(r.file_size for r in rows) < (256 << 20), 'APK size bound')
    config = json.loads(apk.read('assets/app.config'))
    require(config['android']['package'] == PACKAGE and config['scheme'] == 'ynxwallet'
            and config['extra']['product'] == 'wallet' and config['extra']['nativeChainId'] == 'ynx_6423-1'
            and config['extra']['evmChainId'] == 6423, 'app.config identity')
    no_route(json.dumps(config, ensure_ascii=False), 'app.config')
    for r in rows:
        n = r.filename
        if n == 'assets/index.android.bundle':
            continue
        raw = apk.read(r)
        if raw.startswith((b'dex\n',b'cdex',b'\x7fELF',b'PK\x03\x04',b'\xc6\x1f\xbc\x03')):
            require((n in dex and raw.startswith(b'dex\n')) or (n in LIBS and raw.startswith(b'\x7fELF')), 'nested code')
        # Check ASCII and Android's UTF-16LE resource pools. Do not treat an
        # arbitrary binary substring (e.g. base64 text ...45CCtPIQ...) as CCTP.
        if n.endswith(('.xml','.arsc','.dex','.so','.json','.js','.config','.txt','.html')):
            for buf in ([raw, raw.replace(b'\0', b'')] if n.endswith(('.xml','.arsc')) else [raw]):
                for match in re.finditer(rb'(?i:cross[-_ ]?chain|cctp|bridge)|\xe8\xb7\xa8', buf):
                    value = buf[max(0,match.start()-25):match.end()+48].decode('utf8','replace')
                    no_route(value, n)
    return dex


# Collect actual DEX instructions under their own class descriptors. A loose
# string match in another DEX or in a resource does not satisfy an edge.
APP = b'Lcom/ynxweb4/wallet/'
DEX_EDGES = {
    APP+b'MainApplication;': (b'CustodyPackagesKt;.registerCustody:', b'ExpoReactHostFactory;.getDefaultReactHost',
                              b'ReactNativeApplicationEntryPoint;.loadReactNative:'),
    APP+b'MainActivity;': (b'"main"',),
    APP+b'CustodyPackagesKt;': (b'YNXPQCustodyPackage;.<init>:', b'CustodyPackagesKt$registerCustody$1;.<init>:'),
    APP+b'CustodyPackagesKt$registerCustody$1;': (b'"YNXIsolatedLedger"', b'"YNXApprovalInspection"', b'LedgerObserver;.<init>:'),
    b'Lexpo/modules/ExpoReactHostFactory;': (b'"index.android.bundle"',),
}


def dex_scope(lines, dex):
    missing = {(cls, edge) for cls, edges in DEX_EDGES.items() for edge in edges}
    seen = set()
    opened = []
    cls = b''
    for line in lines:
        if line.startswith(b'Opened '):
            opened.append(line.split(b":")[-1].split(b"'")[0].decode())
        if line.startswith(b'  Class descriptor  :'):
            cls = line.split(b"'")[1]
            if cls.startswith((APP, b'Lcom/ynx/wallet/')):
                require(cls not in seen, 'duplicated Wallet DEX class')
                seen.add(cls)
                require(b'ApprovalEnrollmentActivity' not in cls, 'lab contains registration')
            continue
        if cls not in seen and cls not in DEX_EDGES:
            continue
        if b': invoke-' in line or b': const-string' in line or b': new-instance' in line:
            require(not any(api in line for api in
                            (b'DexClassLoader;', b'InMemoryDexClassLoader;', b'DexFile;.loadDex:',
                             b'loadScriptFromFile:', b'loadScriptFromDeltaBundle:', b'.getJSBundleFile:')),
                    'dynamic code loader in application')
            for edge in DEX_EDGES.get(cls, ()):
                opcode = b': const-string' if edge.startswith(b'"') else b': invoke-'
                if opcode in line and edge in line:
                    missing.discard((cls, edge))
    require(sorted(opened)==sorted(dex), 'DEX enumeration incomplete')
    require(not missing, 'missing DEX calls ' + repr(sorted(missing)))
    return len(seen)


def hbc_tables(bundle):
    # Hermes 98 compact function headers are 12 bytes. String table offsets
    # count bytes, string lengths count UTF-16 code units for wide entries.
    h = struct.unpack_from('<32I', bundle)
    require(bundle[:8] == bytes.fromhex('c61fbc03c103191f') and h[2] == 98 and h[8] == len(bundle),
            'unsupported or incomplete Hermes image')
    require(h[10] and 0 < h[13] < 65536, 'unexpected Hermes table')
    table = 128 + 12*h[10] + 4*(h[11]+h[12])
    overflow = table + 4*h[13]
    base = overflow + 8*h[14]
    literals = base + ((h[15]+3) & ~3)
    require(literals+h[20] <= len(bundle), 'Hermes literal bounds')
    ids = {}
    for idx in range(h[13]):
        entry, = struct.unpack_from('<I', bundle, table+idx*4)
        wide, start, size = entry & 1, (entry >> 1) & 0x7fffff, entry >> 24
        if size == 255:
            require(start < h[14], 'overflow string index')
            start, size = struct.unpack_from('<II', bundle, overflow+start*8)
        end = start + size*(1+wide)
        require(end <= h[15], 'out-of-range Hermes string')
        word = bundle[base+start:base+end].decode('utf-16le' if wide else 'latin1', 'surrogatepass')
        if word not in RISK:
            no_route(word, f'Hermes string {idx}')
        require(word not in ids or word not in RISK, 'ambiguous risk string')
        ids[word] = idx
    return ids, bundle[literals:literals+h[20]]


def arrays(ids, literals):
    result = {}
    for key, words, tag in (('risk', PRODUCTS[:11]+RISK+PRODUCTS[11:], b'\xd0\x10'),
                            ('supported', PRODUCTS, b'\x5e')):
        encoded = tag + b''.join(struct.pack('<H', ids[word]) for word in words)
        require(literals.count(encoded) == 1, f'{key} product table not uniquely located')
        result[key] = literals.index(encoded)
    return result


def literal_strings(literals, offset, count):
    # Decode Hermes 98 typed runs. An operation ID stored as a 32-bit integer
    # can equal a string index. Never treat an untyped substring as a JS use.
    while count:
        byte = literals[offset]
        offset += 1
        tag, n = (byte >> 4) & 7, byte & 15
        if byte & 128:
            n = (n << 8) + literals[offset]
            offset += 1
        require(0 < n <= count, 'invalid array literal count')
        size = [0, 0, 0, 8, 4, 2, 1, 4][tag]
        end = offset + n*size
        require(end <= len(literals), 'array literal bounds')
        if tag in (4,5,6):
            for start in range(offset, end, size):
                yield int.from_bytes(literals[start:start+size], 'little')
        count -= n
        offset = end


def js_scope(lines, ids, literals, offsets):
    risk_ids = {ids[word] for word in RISK}
    arrays_seen = []
    functions = set()
    function = None
    has_control = False
    for line in lines:
        if line.startswith((b'Function<',b'NCFunction<')):
            function = line.split(b'>(',1)[0].split(b'<',1)[1]
            functions.add(function)
            has_control = False
        if function is None:
            continue
        if b'Function<buildWalletControlView>' in line and b'CreateClosure' in line:
            has_control = True
        if b'NewArrayWithBuffer' in line:
            args = line.rstrip().split(b', ')
            offset = int(args[-1])
            width = int(args[-2])
            refs = set(literal_strings(literals, offset, width))
            require(not refs.intersection(risk_ids) or offset == offsets['risk'],
                    'risk labels reused in another array')
            if offset in offsets.values():
                if offset == offsets['risk']:
                    require(function == b'parseCapitalProductReview' and width == 16, 'risk labels used outside SDK parser')
                    arrays_seen.append('risk')
                else:
                    require(width == 14 and has_control, 'wallet control list misplaced')
                    arrays_seen.append('supported')
        if b'cross-chain-route' in line or b'bridge-route' in line:
            raise ValueError('standalone risk label instruction outside product tables')
    require(sorted(arrays_seen)==['risk','supported'], 'risk or control table consumer missing')
    needed = {b'registerRootComponent', b'WalletApp', b'OriginalLookup', b'selectOriginalQuery',
              b'readSavedNativeTransferDetails', b'readOriginalReceipt', b'readWalletPayLocalRecords',
              b'buildWalletControlView', b'parseCapitalProductReview'}
    require(needed <= functions, 'missing packaged functions ' + repr(sorted(needed-functions)))
    return sorted(n.decode() for n in needed)


def scan(command, inspect, payload=None):
    with subprocess.Popen(command, stdin=subprocess.PIPE if payload else subprocess.DEVNULL,
                          stdout=subprocess.PIPE, bufsize=1024*1024) as process:
        try:
            if payload:
                process.stdin.write(payload)
                process.stdin.close()
            result = inspect(process.stdout)
            require(process.wait()==0, 'disassembler failed')
            return result
        finally:
            if process.poll() is None:
                process.kill()


def inspect_apk(path, sha, tools, hermesc):
    require(path.is_file() and not path.is_symlink() and path.stat().st_size <= 192 << 20, 'invalid APK file')
    require(re.fullmatch('[0-9a-f]{64}',sha) and digest(path) == sha, 'APK input digest mismatch')
    text = subprocess.check_output([tools/'aapt','dump','xmltree',path,'AndroidManifest.xml'], text=True)
    code, components = manifest_scope(text)
    with zipfile.ZipFile(path) as apk:
        dex = check_entries(apk)
        bundle = apk.read('assets/index.android.bundle')
    ids, literals = hbc_tables(bundle)
    require(set(BUILDS[code]) <= ids.keys(), 'missing installed JS build or lab transport')
    offsets = arrays(ids, literals)
    functions = scan([hermesc,'-b','-dump-bytecode','-'],lambda lines: js_scope(lines,ids,literals,offsets),bundle)
    classes = scan([tools/'dexdump','-d',path],lambda lines: dex_scope(lines,dex))
    require(digest(path) == sha, 'APK changed during inspection')
    return {'scope':'static-lab-package-only','sha256':sha,'versionCode':code,'versionName':BUILDS[code][0],
            'manifestComponents':components,'dex':dex,'walletClasses':classes,'assets':len(ASSETS),
            'arm64Libraries':len(LIBS),'hermesVersion':98,'stringCount':len(ids),
            'bundleSHA256':hashlib.sha256(bundle).hexdigest(),'functions':functions,
            'literalOffsets':offsets,'riskOnly':RISK,'supportedProducts':PRODUCTS,
            'deviceTested':False,'signatureChecked':False,'transactionAuthorityGranted':False}


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('apk',type=Path)
    parser.add_argument('sha256')
    parser.add_argument('build_tools',type=Path)
    parser.add_argument('--hermesc',type=Path,default=Path(__file__).resolve().parents[2] /
                        'node_modules/hermes-compiler/hermesc/osx-bin/hermesc')
    args=parser.parse_args()
    try:
        print(json.dumps(inspect_apk(args.apk,args.sha256,args.build_tools,args.hermesc),indent=2))
    except (ValueError,KeyError,IndexError,OSError,struct.error,zipfile.BadZipFile,subprocess.SubprocessError) as exc:
        sys.exit(f'INCOMPLETE wallet scope: {exc}')
