"""Repository-only fixed Tor build contract; never read an app/environment override.

The signed intake exports reviewed replacement source files. A running binary
continues to use only its compiled literals, not this Python module or an input
resource manifest. Original V1 bytes/provenance remain a separate immutable input.
"""
import hashlib
import json
from pathlib import Path
import re

BROWSER = Path(__file__).resolve().parents[2]
CONTRACT = Path(__file__).with_name('tests') / 'bundled-tor-build-contract.json'
ORIGINAL = Path(__file__).with_name('tests') / 'bundled-tor-manifest-v1.json'
ORIGINAL_MANIFEST_SHA256 = '5e26027c57d222da151002958656acd27639708aa7a95668842bf244b2ed1e74'
ORIGINAL_ARTI = 'fbb7d956875f58b5bf25f329c3066d437d9a223098d450a1c7209970634d8e6a'
ORIGINAL_PT = '7c0ac55caec0d0977477cbe3fcba4ea35867d84876af7d61c7f7373b1f2f3e1d'
ORIGINAL_ARTI_CDHASH = '73d808f90f87dbbb18de5473104f78bf82231aa8'
ORIGINAL_PT_CDHASH = '92d74b5ad54a358926b32bbe5f272e28ce78e2a1'
DEVELOPER_ID = ('anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] '
                'and certificate leaf[field.1.2.840.113635.100.6.1.13]')
SIGNED_FIELDS = {'preSignArtiSHA256', 'preSignLyrebirdSHA256', 'artiIdentifier', 'lyrebirdIdentifier',
                 'artiCDHash', 'lyrebirdCDHash', 'signingTeamIdentifier',
                 'artiProjectionSHA256', 'lyrebirdProjectionSHA256', 'noticeCoverageSHA256'}


def encoded(value):
    return (json.dumps(value, sort_keys=True, indent=2, ensure_ascii=True) + '\n').encode()


def original_contract():
    raw = ORIGINAL.read_bytes()
    if hashlib.sha256(raw).hexdigest() != ORIGINAL_MANIFEST_SHA256:
        raise ValueError('original-tor-manifest-source-changed')
    return json.loads(raw)


def read_contract(raw):
    if not 0 < len(raw) <= 16384:
        raise ValueError('tor-contract-size')
    def unique(items):
        result = dict(items)
        if len(result) != len(items):
            raise ValueError('duplicate-tor-contract-field')
        return result
    def invalid(_):
        raise ValueError('nonfinite-tor-contract-value')
    value = json.loads(raw, object_pairs_hook=unique, parse_constant=invalid)
    original = original_contract()
    if type(value) is not dict:
        raise ValueError('tor-contract-object-required')
    if value == original:
        return value
    if set(value) != set(original) | SIGNED_FIELDS:
        raise ValueError('unknown-signed-tor-contract-shape')
    changes = {'schema', 'artiSHA256', 'lyrebirdSHA256'}
    if (value.get('schema') != 'ynx-bundled-tor-signed-v2'
            or any(value[k] != v for k, v in original.items() if k not in changes)
            or value['preSignArtiSHA256'] != ORIGINAL_ARTI
            or value['preSignLyrebirdSHA256'] != ORIGINAL_PT
            or value['artiSHA256'] == ORIGINAL_ARTI or value['lyrebirdSHA256'] == ORIGINAL_PT):
        raise ValueError('signed-tor-source-version-or-original-pin-mismatch')
    for key, v in value.items():
        if key.endswith('SHA256') and (type(v) is not str or re.fullmatch('[a-f0-9]{64}', v) is None):
            raise ValueError('invalid-tor-contract-digest')
    if (type(value['signingTeamIdentifier']) is not str
            or re.fullmatch('[A-Z0-9]{10}', value['signingTeamIdentifier']) is None):
        raise ValueError('invalid-tor-signing-team')
    for name in ('arti', 'lyrebird'):
        if (type(value[name+'Identifier']) is not str
                or re.fullmatch('[A-Za-z0-9_.-]{1,200}', value[name+'Identifier']) is None
                or type(value[name+'CDHash']) is not str
                or re.fullmatch('[a-f0-9]{40}', value[name+'CDHash']) is None):
            raise ValueError('invalid-tor-signed-identity')
    if value['noticeCoverageSHA256'] not in {
        '3db980f61049d07d6128418eba7b3c3f61e8ac79fbfc91c49023937bfacb4ded',
        'df281c86175ec45f46ca9d5b81e49e1b83aa15f24055bf6c1f06f3ac0b986f1f',
        '2431ff363af1a2fa1226a074e6cb31dfc1195207ab6e6ff55f8461342eafa8e0',
        '3f8d7745e1c04bf8c4bdd6134bd29fbb46cde56bd8ef6509d9ffbc898764b5bd'}:
        raise ValueError('unreviewed-tor-notice-ledger')
    return value


def resource_pins(contract):
    return {contract['artiExecutable']: contract['artiSHA256'],
            contract['lyrebirdExecutable']: contract['lyrebirdSHA256'],
            contract['publicBridgesFile']: contract['publicBridgesSHA256']}


def requirement(contract, name):
    if contract['schema'] == 'ynx-bundled-tor-v1':
        return 'cdhash H"' + (ORIGINAL_ARTI_CDHASH if name == 'arti' else ORIGINAL_PT_CDHASH) + '"'
    return (DEVELOPER_ID + ' and certificate leaf[subject.OU] = "' + contract['signingTeamIdentifier']
            + '" and identifier "' + contract[name+'Identifier'] + '" and cdhash H"' + contract[name+'CDHash'] + '"')


def check_source_set(raw):
    data = read_contract(raw)
    if data['schema'] == 'ynx-bundled-tor-v1':
        return
    native = BROWSER / 'native/Sources/YNXBrowserNative'
    backend = (native/'BundledTorBackend.swift').read_text()
    provider = (native/'TorProtectedRouteProvider.swift').read_text()
    platform = (native/'PrivacyTorPlatform.swift').read_text()
    # These are source-literal consistency gates, not reflection into a running app.
    for key in ('artiSHA256','lyrebirdSHA256'):
        if f'static let {key} = '+json.dumps(data[key]) not in backend:
            raise ValueError('tor-compiled-source-hash-disagrees')
    if ORIGINAL_PT in platform or data['lyrebirdSHA256'] not in platform:
        raise ValueError('tor-compiled-transport-source-disagrees')
    for field, name in [('artiRequirement','arti'),('transportRequirement','lyrebird')]:
        if f'static let {field} = '+json.dumps(requirement(data,name)) not in provider:
            raise ValueError('tor-compiled-identity-source-disagrees')
    start = backend.index('    static let manifestFields: [String: String] = [')
    end = backend.index('\n    ]', start)
    for key,value in data.items():
        if json.dumps(key)+': '+json.dumps(value) not in backend[start:end]:
            raise ValueError('tor-compiled-manifest-source-disagrees')


def export_sources(directory, raw):
    """Export an isolated, compilable source overlay after the intake's real checks.

    Export is not approval or a write to the live project. A must review/copy the
    complete overlay before compiling; package supply then consumes the same JSON.
    """
    data = read_contract(raw)
    if data['schema'] != 'ynx-bundled-tor-signed-v2':
        raise ValueError('signed-tor-contract-required-for-export')
    native = BROWSER / 'native/Sources/YNXBrowserNative'
    sources = {name: (native/name).read_bytes() for name in
               ('BundledTorBackend.swift', 'PrivacyTorPlatform.swift', 'TorProtectedRouteProvider.swift')}
    values = {}
    for name, before in sources.items():
        text = before.decode()
        if ORIGINAL_ARTI not in text and ORIGINAL_PT not in text and name != 'TorProtectedRouteProvider.swift':
            raise ValueError('tor-source-not-original-cohort')
        text = text.replace(ORIGINAL_ARTI, data['artiSHA256']).replace(ORIGINAL_PT, data['lyrebirdSHA256'])
        if name == 'BundledTorBackend.swift':
            start = text.index('    static let manifestFields: [String: String] = [')
            end = text.index('\n    ]', start) + len('\n    ]')
            literal = '\n'.join('        '+json.dumps(k)+': '+json.dumps(v)+',' for k, v in sorted(data.items()))
            text = text[:start] + '    static let manifestFields: [String: String] = [\n' + literal + '\n    ]' + text[end:]
        if name == 'TorProtectedRouteProvider.swift':
            for field, executable in [('artiRequirement','arti'), ('transportRequirement','lyrebird')]:
                pattern = r'(    static let ' + field + r' = )[^\n]+'
                text, count = re.subn(pattern, lambda m: m[1]+json.dumps(requirement(data, executable)), text)
                if count != 1:
                    raise ValueError('tor-identity-source-declaration-mismatch')
        values['native/Sources/YNXBrowserNative/'+name] = text.encode()
    values['privacy-routing/tor/tests/bundled-tor-build-contract.json'] = raw
    for name, before in sources.items():
        if (native/name).read_bytes() != before:
            raise ValueError('tor-source-changed-during-export')
    directory.mkdir(mode=0o700)
    for relative, content in values.items():
        path = directory/relative; path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content); path.chmod(0o400)
    return {'filesSHA256': {p: hashlib.sha256(b).hexdigest() for p,b in values.items()},
            'baselineNativeSHA256': {n: hashlib.sha256(b).hexdigest() for n,b in sources.items()},
            'compiledPinsUpdated': False, 'copyAfterOriginalOwnerReview': True}
