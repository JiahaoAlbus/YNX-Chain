"""Select the Nym build contract from reviewed repository sources before compilation."""
import hashlib
import json
from pathlib import Path
import re

BROWSER = Path(__file__).resolve().parents[1]
CONTRACT = BROWSER / 'privacy-routing/nym/bundled-supply-manifest.json'
SWIFT = BROWSER / 'native/Sources/YNXBrowserCore/BundledNymBuildPins.swift'
SCHEMA = BROWSER / 'privacy-routing/nym/bundled-supply-schema.json'
LEGACY_MANIFEST = '81f19fa99fcb9261adc42dc8e586dde3c0a4911b9fe3a3f35da447f2c48b2529'
PROGRESS_ORIGINAL = 'bfcf8838bf48e452917d543554c5366c750c10ccd4bd2619b5d038a10bf0a928'
BASE = {
    'schema': 'YNX_BUNDLED_NYM_SUPPLY_V2', 'runtimeContract': 'ynx-protected-numeric-v2',
    'artifactClass': 'YNX_NYM_OVERLAY_NOT_OFFICIAL_ORIGINAL', 'clientVersion': '1.1.88',
    'sourceCommit': 'f92749c5f45bf1fdaacb824f9796bca2d641c6f9',
    'sourceArchiveSHA256': 'a8f1d3f61247487feedbb8a4408e123ab2198091ac36829be598a2ab8e342485',
    'cargoLockSHA256': '29275bf9e41f6d6acad87f4737b5640e89ada39e0d7752a9211d04fec7871558',
    'license': 'Apache-2.0', 'licenseSHA256': 'c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4',
    'overlayPatchSHA256': '382895ca68660776a0d92ad99e448c4289c8234e8075d24fb4c199cdbb6e69a3',
    'runtimeFile': 'nym-socks5-client',
}
RESOURCE_FIELDS = {'nym-socks5-client':'runtimeSHA256', 'recovery-overlay-pin.json':'overlayPinSHA256',
                   'resume-unconfigured.patch':'overlayPatchSHA256', 'build-receipt.json':'buildReceiptSHA256',
                   'LICENSE.Apache-2.0.txt':'licenseSHA256'}
EXTRA_FIELDS = {'preSignRuntimeSHA256', 'runtimeIdentifier', 'runtimeCDHash', 'runtimeTeamIdentifier', 'successorPatchSHA256'}


def read_contract(raw):
    def unique(items):
        result = dict(items)
        if len(result) != len(items):
            raise ValueError('Duplicate Nym manifest field')
        return result
    if len(raw) > 32768:
        raise ValueError('Nym manifest exceeds the loader limit')
    data = json.loads(raw, object_pairs_hook=unique)
    if not isinstance(data, dict) or any(data.get(k) != v for k,v in BASE.items()):
        raise ValueError('Incorrect Nym source or dependency contract')
    common = set(BASE) | set(RESOURCE_FIELDS.values()) | {'sourceTreeSHA256','sourceFileCount','runtimeBytes'}
    signed = hashlib.sha256(raw).hexdigest() != LEGACY_MANIFEST
    if set(data) != (common | EXTRA_FIELDS if signed else common):
        raise ValueError('Unknown Nym manifest shape or unreviewed legacy bytes')
    for key, value in data.items():
        if key.endswith('SHA256') and (not isinstance(value,str) or not re.fullmatch('[0-9a-f]{64}',value)):
            raise ValueError('Invalid SHA-256 in '+key)
    if type(data['runtimeBytes']) != int or not 0 < data['runtimeBytes'] <= 64_000_000:
        raise ValueError('Invalid Nym executable size')
    if signed:
        expected = {'sourceTreeSHA256':'a48996f92bf421b14a7f5cbab12fbd37b9bc301f8365e02063b9aaed210f3e66',
                    'preSignRuntimeSHA256':PROGRESS_ORIGINAL,'sourceFileCount':6612,
                    'successorPatchSHA256':'bd7e793d89ad0beb0647be9de00be1e147ae462229a3a7fe9be1258502aae761'}
        if (any(data[k] != v for k,v in expected.items()) or data['runtimeSHA256']==PROGRESS_ORIGINAL
                or not re.fullmatch('[a-zA-Z0-9_.-]{1,200}',data['runtimeIdentifier'])
                or not re.fullmatch('[a-f0-9]{40}',data['runtimeCDHash'])
                or not re.fullmatch('[A-Z0-9]{10}',data['runtimeTeamIdentifier'])):
            raise ValueError('Incomplete signed Nym directory-progress contract')
    return data


def resource_pins(contract):
    fields = dict(RESOURCE_FIELDS)
    if 'successorPatchSHA256' in contract:
        fields['successor.patch'] = 'successorPatchSHA256'
    return {name:contract[key] for name,key in fields.items()}


def swift_pins(raw, data):
    values = {key:data[key] for key in ('runtimeSHA256','runtimeBytes','sourceFileCount','sourceTreeSHA256',
                                       'overlayPinSHA256','overlayPatchSHA256','buildReceiptSHA256','licenseSHA256',
                                       'sourceArchiveSHA256','cargoLockSHA256')}
    values.update(manifestSHA256=hashlib.sha256(raw).hexdigest(),
                  identifier=data.get('runtimeIdentifier','nym_socks5_client-2d93f5f5e2100c75'),
                  cdHash=data.get('runtimeCDHash','4b92708ce3ede1f9f2f12dfc76064d0c614b5c64'))
    lines = ['// Generated from the reviewed bundled-supply-manifest.json by nym_build_pins.py.',
             '// The running application never selects a contract from its environment or an incoming bundle.',
             'enum BundledNymBuildPins {']
    for key,value in values.items():
        lines.append(f'    static let {key} = {json.dumps(value)}')
    for key, field in [('team','runtimeTeamIdentifier'),('successorPatchSHA256','successorPatchSHA256'),('preSignRuntimeSHA256','preSignRuntimeSHA256')]:
        value = json.dumps(data[field]) if field in data else 'nil'
        lines.append(f'    static let {key}: String? = {value}')
    return '\n'.join(lines + ['}', ''])


def schema(data):
    return {'$schema':'https://json-schema.org/draft/2020-12/schema',
            'title':'YNX bundled Nym protected numeric supply V2','type':'object','additionalProperties':False,
            'required':list(data),'properties':{k:{'const':v} for k,v in data.items()}}


def export_sources(directory, raw):
    """The post-sign intake calls this with the bytes it has just verified."""
    data = read_contract(raw)
    directory.mkdir(mode=0o700)
    (directory/SWIFT.name).write_text(swift_pins(raw, data))
    (directory/CONTRACT.name).write_bytes(raw)
    (directory/SCHEMA.name).write_text(json.dumps(schema(data),indent=2)+'\n')


def check_source_set():
    raw = CONTRACT.read_bytes()
    data = read_contract(raw)
    if SWIFT.read_text()!=swift_pins(raw,data) or json.loads(SCHEMA.read_bytes())!=schema(data):
        raise ValueError('Nym source manifest, package schema and compiled pins disagree')


if __name__ == '__main__':
    check_source_set()
