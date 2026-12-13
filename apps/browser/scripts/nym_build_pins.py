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


# The linker-signed input is only an exact, inspectable payload for pre-sign QA.
# Never use this parser for signed intake or to construct a release identity.
INACTIVE_QA_MANIFEST = 'b1378f980624e779d06ba4fc421603237885fc9a88b1c346f984c2bc49e8497e'


def read_source_contract(raw):
    if hashlib.sha256(raw).hexdigest() != INACTIVE_QA_MANIFEST:
        return read_contract(raw)
    data = json.loads(raw)
    if (data.get('distribution') != 'presign-inactive' or 'runtimeTeamIdentifier' in data
            or data.get('runtimeSHA256') != PROGRESS_ORIGINAL
            or data.get('preSignRuntimeSHA256') != PROGRESS_ORIGINAL
            or any(data.get(k) != v for k, v in BASE.items())):
        raise ValueError('Inconsistent inactive Nym supply')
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
    data = read_source_contract(raw)
    if SWIFT.read_text()!=swift_pins(raw,data) or json.loads(SCHEMA.read_bytes())!=schema(data):
        raise ValueError('Nym source manifest, package schema and compiled pins disagree')


def _patched_source(patch, relative):
    """Read only the reviewed patch's added/context lines, never apply or execute it."""
    marker = '+++ b/' + relative + '\n'
    if patch.count(marker) != 1:
        raise ValueError('Nym runtime compatibility patch source is missing or ambiguous')
    section = patch.split(marker, 1)[1].split('\n--- ', 1)[0]
    return '\n'.join(line[1:] for line in section.splitlines()
                     if line.startswith(('+', ' '))) + '\n'


# STATIC compatibility only: the public patch differs in two run.rs test lines.
# These are not backend resource pins; resource_pins still requires 382895ca... .
PUBLIC_FIXTURE_PATCH_SHA256 = '69a07fa7d1e0b043d21b6d6776608060ac0248b46e07780e8f712fd90722ed85'
STATIC_PROTOCOL_SHA256 = 'e624e390669da5e9a666197ec4b1c295e5d2219c76464b663ab57a3401ba29ea'


def _static_protocol_sources(patch):
    if hashlib.sha256(patch.encode()).hexdigest() not in {BASE['overlayPatchSHA256'], PUBLIC_FIXTURE_PATCH_SHA256}:
        raise ValueError('Nym static protocol overlay differs from exact reviewed sources')
    paths = ('common/http-api-client/src/reviewed_policy.rs',
             'common/http-api-client/src/reviewed_network.rs',
             'clients/socks5/src/commands/reviewed.rs',
             'clients/socks5/src/commands/mod.rs')
    sources = {relative: _patched_source(patch, relative) for relative in paths}
    raw = (json.dumps(sources, sort_keys=True, separators=(',', ':')) + '\n').encode()
    if hashlib.sha256(raw).hexdigest() != STATIC_PROTOCOL_SHA256:
        raise ValueError('Nym static protocol subset differs from reviewed sources')
    return sources


SUCCESSOR_SOURCE = 'privacy-routing/nym/successor.patch'
SUCCESSOR_TARGETS = {
    'clients/socks5/src/commands/directory_diagnostics.rs',
    'clients/socks5/src/commands/reviewed.rs',
    'common/http-api-client/src/reviewed_network.rs',
}


def _apply_exact_hunks(original, section):
    """Apply reviewed DATA in memory, requiring every original line and count."""
    source = original.splitlines(keepends=True)
    output = []
    cursor = 0
    lines = section.splitlines(keepends=True)
    index = 0
    while index < len(lines):
        match = re.fullmatch(r'@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@[^\n]*\n', lines[index])
        if match is None:
            raise ValueError('Nym successor patch hunk is malformed')
        start = int(match[1]) - (1 if int(match[1]) else 0)
        old_count = int(match[2] or 1)
        new_count = int(match[4] or 1)
        if start < cursor or start > len(source):
            raise ValueError('Nym successor patch hunk is out of range')
        output.extend(source[cursor:start])
        old = []
        new = []
        index += 1
        while index < len(lines) and not lines[index].startswith('@@ '):
            line = lines[index]
            if line.startswith((' ', '-')):
                old.append(line[1:])
            if line.startswith((' ', '+')):
                new.append(line[1:])
            if not line.startswith((' ', '-', '+')):
                raise ValueError('Nym successor patch line is unsupported')
            index += 1
        if (len(old) != old_count or len(new) != new_count
                or source[start:start + old_count] != old):
            raise ValueError('Nym successor patch does not match reviewed base source')
        output.extend(new)
        cursor = start + old_count
    output.extend(source[cursor:])
    return ''.join(output)


def effective_runtime_sources(data, patch):
    paths = {'policy': 'common/http-api-client/src/reviewed_policy.rs',
             'network': 'common/http-api-client/src/reviewed_network.rs',
             'directory': 'clients/socks5/src/commands/reviewed.rs',
             'cli': 'clients/socks5/src/commands/mod.rs'}
    base_sources = _static_protocol_sources(patch)
    sources = {key: base_sources[relative] for key, relative in paths.items()}
    if 'successorPatchSHA256' not in data:
        return sources
    try:
        raw = (BROWSER / SUCCESSOR_SOURCE).read_bytes()
    except OSError as error:
        raise ValueError('Nym signed successor patch is required in selected source') from error
    if hashlib.sha256(raw).hexdigest() != data['successorPatchSHA256']:
        raise ValueError('Nym successor patch differs from reviewed supply')
    # The original bfcf changes only these three source files. Require even the
    # diagnostics file, rather than silently omitting a runtime-affecting hunk.
    sections = re.split(r'(?m)^--- ', raw.decode())
    replacements = {}
    for section in sections[1:]:
        header, body = section.split('\n', 1)
        target, body = body.split('\n', 1)
        if not target.startswith('+++ b/'):
            raise ValueError('Nym successor patch target is invalid')
        relative = target[len('+++ b/'):]
        if relative not in SUCCESSOR_TARGETS or relative in replacements:
            raise ValueError('Nym successor patch source set differs from reviewed contract')
        if header == '/dev/null':
            original = ''
        elif header == 'a/' + relative:
            original = base_sources[relative]
        else:
            raise ValueError('Nym successor patch original path is invalid')
        replacements[relative] = _apply_exact_hunks(original, body)
    if set(replacements) != SUCCESSOR_TARGETS:
        raise ValueError('Nym successor patch source set differs from reviewed contract')
    for key, relative in paths.items():
        if relative in replacements:
            sources[key] = replacements[relative]
    return sources


def check_runtime_compatibility():
    """Compile-time wire agreement, not vendor execution, signature or route admission.

    The legacy 9cf032 and the bfcf pre-sign original (or its verified signed return) use
    the same pinned protected-numeric V2 wire protocol. The successor changes
    directory body progress/deadline handling, not these policy/DTO bindings.
    """
    data = read_source_contract(CONTRACT.read_bytes())
    overlay = BROWSER / 'privacy-routing/nym/protected-numeric/protected-numeric.patch'
    try:
        patch = overlay.read_bytes().decode()
    except OSError as error:
        raise ValueError('Nym static compatibility requires the complete reviewed patch') from error
    effective = effective_runtime_sources(data, patch)
    policy, network, directory, cli = (effective[key] for key in ('policy', 'network', 'directory', 'cli'))
    provider = (BROWSER / 'native/Sources/YNXBrowserNative/NymProtectedRouteProvider.swift').read_text()
    schema = re.search(r'input\.schema!="([^"]+)"', policy)
    producer = re.search(r'struct NymReviewedNetworkPolicy: Codable \{.*?let schema = "([^"]+)"', provider, re.S)
    if not schema or not producer or schema[1] != producer[1]:
        raise ValueError('Nym runtime policy schema disagrees with reviewed vendor')
    stage = re.search(r'pub enum Stage \{([^}]+)\}', policy)
    expected_stages = set(re.findall(r'rename="([^"]+)"', stage[1])) if stage else set()
    actual_stages = set(re.findall(r'(?:if|else if) stage == "([^"]+)"', provider))
    if expected_stages != actual_stages or len(expected_stages) != 2:
        raise ValueError('Nym runtime policy stages disagree with reviewed vendor')
    source_pin = re.search(r'NETWORK_DEFAULTS_SHA256: &str = "([a-f0-9]{64})"', network)
    actual_pin = re.search(r'static var bootstrapSourceHash: String \{ "([a-f0-9]{64})" \}', provider)
    if not source_pin or not actual_pin or source_pin[1] != actual_pin[1]:
        raise ValueError('Nym bootstrap source pin disagrees with reviewed vendor')
    expected = {}
    for host, purpose, values in re.findall(r'"([a-z0-9.-]+)" if row\["purpose"\]=="([A-Za-z]+)" => ([^\n]+)', network):
        expected[purpose] = ('https', host, 443, tuple(re.findall(r'"([0-9a-f:.]+)"', values)))
    endpoint_section = provider.split('static var bootstrapEndpoints:', 1)[1].split('static var bootstrapSourceHash:', 1)[0]
    actual = {}
    rows = re.findall(r'\.init\(purpose: "([A-Za-z]+)", scheme: "([a-z]+)", host: "([a-z0-9.-]+)", port: ([0-9]+), addresses: \[([^]]+)\]\)', endpoint_section)
    for purpose, scheme, host, port, values in rows:
        if purpose in actual:
            raise ValueError('Nym bootstrap endpoint is duplicated')
        actual[purpose] = (scheme, host, int(port), tuple(re.findall(r'"([0-9a-f:.]+)"', values)))
    if len(expected) != 2 or actual != expected:
        raise ValueError('Nym bootstrap endpoints disagree with reviewed vendor')
    flags = ('ynx_reviewed_network', 'ynx_reviewed_network_sha256', 'ynx_reviewed_run_id')
    commands = re.findall(r'let (?:protectedArguments|args) = \[([^\n]+)\] \+ (?:runArguments|arguments)', provider)
    if (len(commands) != 2 or any('pub(crate) ' + flag + ':' not in cli
            or any('"--' + flag.replace('_', '-') + '"' not in command for command in commands) for flag in flags)):
        raise ValueError('Nym reviewed policy CLI binding disagrees with vendor')
    if ('YnxReviewedDirectory' not in cli or 'arguments: ["ynx-reviewed-directory"]' not in provider):
        raise ValueError('Nym directory command disagrees with reviewed vendor')
    output = next((line for line in directory.splitlines() if 'serde_json::json!({"schema":' in line), '')
    fields = set(re.findall(r'"([A-Za-z]+)":', output))
    envelope = re.search(r'Set\(envelope\.keys\) == \[([^]]+)\]', provider)
    directory_schema = re.search(r'"schema":"([^"]+)"', output)
    actual_schema = re.search(r'envelope\["schema"\] as\? String == "([^"]+)"', provider)
    if (not envelope or fields != set(re.findall(r'"([A-Za-z]+)"', envelope[1]))
            or not directory_schema or not actual_schema or directory_schema[1] != actual_schema[1]):
        raise ValueError('Nym directory envelope disagrees with reviewed vendor')
    return {'runtimeContract': data['runtimeContract'], 'clientVersion': data['clientVersion'],
            'runtimeSHA256': data['runtimeSHA256'], 'policySchema': schema[1],
            'directorySchema': directory_schema[1], 'sourceCompatibilityOnly': True}


if __name__ == '__main__':
    check_source_set()
    check_runtime_compatibility()
