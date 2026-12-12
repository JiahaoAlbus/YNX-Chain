"""Select an original-owner signed Tor candidate into a normal source transaction.

Only the pinned frozen intake/generator/verifier is used. This function never
signs, executes a backend, edits the base tree, or grants route qualification.
"""
import hashlib
import importlib.util
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
import sys
import tempfile


SOURCE_PATHS = (
    'apps/browser/native/Sources/YNXBrowserNative/BundledTorBackend.swift',
    'apps/browser/native/Sources/YNXBrowserNative/PrivacyTorPlatform.swift',
    'apps/browser/native/Sources/YNXBrowserNative/TorProtectedRouteProvider.swift',
    'apps/browser/privacy-routing/tor/tests/bundled-tor-build-contract.json',
)
MODULE_PINS = {
    'apps/browser/privacy-routing/tor/signed_supply_stage.py': '13e67062ded0e2705048d051c01506abacb2ed6b3895cd17df6ace330fffa6cc',
    'apps/browser/privacy-routing/tor/signed_supply_intake.py': 'c104ad893876779185272f5230d2bf9ab593d575d655d3b8eceb4a3fb5d592d5',
    'apps/browser/privacy-routing/tor/build_contract.py': '7164beb6a4bd479d15fb8e058194cd0ae006ae456bed7ae549d8ae1bdca4eeb0',
    'apps/browser/privacy-routing/tor/license_supply.py': 'aff07b92e6fb74b662cad97b49a95c52b728c61de3c6b7f3218284d4b2bf6dc1',
    'apps/browser/scripts/privacy_backend_supply.py': 'f9afc8612642f314a88b81e240fc6022d315db0ab642e670b68174da9fc251c6',
    'apps/browser/scripts/nym_build_pins.py': '98a6d185e95219588e315e68209b4e611fa67c3ffbab78dded4e647f960155a0',
}
# Derived using the pinned reader from the complete fixed fbb7/7c0a originals,
# after checking their full original SHA256. No source-machine locator is used.
ORIGINAL_PROJECTIONS = {
    'arti': '4c85f0049a94af7c2982314b09c82f418ae12abb4674a5335e25e847c7360ef6',
    'lyrebird': 'a4c2b8d84e300d4e30b60182adea80ea92d40d6301dd40e251ab28bc965f0238',
}
RECEIPT_FIELDS = {'schema', 'status', 'resourcesSHA256', 'sourceReview', 'codeSignatures',
                  'sourceContractSHA256', 'originalManifestSHA256', 'runtimePinsUpdated',
                  'runtimeExecuted', 'platformAdmission', 'qualification'}
SIGNATURE_FIELDS = {'identifier', 'teamIdentifier', 'codeDirectoryHash',
                    'developerIDApplicationVerified', 'hardenedRuntime', 'secureTimestampPresent'}
TOR = 'apps/browser/privacy-routing/tor/'


def require(value, reason):
    if not value:
        raise ValueError(reason)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def unique_json(raw):
    def unique(items):
        result = dict(items)
        require(len(result) == len(items), 'duplicate-tor-selection-field')
        return result
    def invalid(_):
        raise ValueError('nonfinite-tor-selection-value')
    try:
        return json.loads(raw, object_pairs_hook=unique, parse_constant=invalid)
    except (json.JSONDecodeError, RecursionError, UnicodeDecodeError) as error:
        raise ValueError('invalid-tor-selection-json') from error


def directory(path):
    require(path.resolve(strict=True) == path and path.is_dir()
            and not path.stat().st_mode & 0o022, 'canonical-safe-tor-directory-required')


def bootstrap_source(path):
    """Bounded bootstrap before the hash-pinned original reader can be loaded."""
    require(path.resolve(strict=True) == path, 'frozen-tor-source-path-not-canonical')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    try:
        before = os.fstat(fd)
        require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1
                and not before.st_mode & 0o022 and 0 < before.st_size <= 2_000_000,
                'unsafe-frozen-tor-source')
        raw = bytearray()
        while len(raw) <= before.st_size:
            chunk = os.read(fd, min(65536, before.st_size + 1 - len(raw)))
            if not chunk:
                break
            raw.extend(chunk)
        fields = lambda s: (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns,
                            s.st_mode, s.st_uid, s.st_nlink)
        require(len(raw) == before.st_size and fields(before) == fields(os.fstat(fd))
                == fields(path.lstat()), 'frozen-tor-source-changed')
        return bytes(raw)
    finally:
        os.close(fd)


def write_new(path, raw, mode=0o400):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with path.open('xb') as stream:
        stream.write(raw)
    path.chmod(mode)


def load_exact(path, raw, name):
    # Execute the captured bytes, not a mutable path or an existing .pyc.
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    exec(compile(raw, str(path), 'exec'), module.__dict__)
    return module


def names(root, permitted):
    allowed_directories = {str(p) for name in permitted for p in PurePosixPath(name).parents
                           if str(p) != '.'}
    actual = set()
    for path in root.rglob('*'):
        relative = path.relative_to(root).as_posix()
        attributes = path.lstat()
        if stat.S_ISDIR(attributes.st_mode):
            require(relative in allowed_directories and not attributes.st_mode & 0o022,
                    'extra-or-unsafe-tor-directory')
        else:
            require(stat.S_ISREG(attributes.st_mode) and relative in permitted,
                    'extra-or-unsafe-tor-file')
            actual.add(relative)
    require(actual == set(permitted), 'incomplete-tor-file-set')


def resources(root, declared, read):
    require(type(declared) is dict and 4 <= len(declared) <= 2048, 'invalid-tor-resource-map')
    for name, pin in declared.items():
        require(type(name) is str and type(pin) is str and re.fullmatch('[a-f0-9]{64}', pin)
                and not PurePosixPath(name).is_absolute() and '..' not in PurePosixPath(name).parts
                and str(PurePosixPath(name)) == name and '\\' not in name,
                'invalid-tor-resource-entry')
        notice = (name.startswith('LICENSES/') and name.count('/') == 1
                  and Path(name).suffix.lower() in {'.txt', '.md', '.toml'})
        require(name in {'arti', 'lyrebird', 'manifest.json', 'public-bridges.json'} or notice,
                'unexpected-tor-resource')
    require({'arti', 'lyrebird', 'manifest.json', 'public-bridges.json'} <= set(declared),
            'incomplete-tor-resources')
    names(root, declared)
    result = {}; total = 0
    for name, pin in declared.items():
        raw = read.read_executable(root / name, maximum=64_000_000 if name in ORIGINAL_PROJECTIONS else 2_000_000,
                                   require_executable=name in ORIGINAL_PROJECTIONS)
        total += len(raw)
        require(total <= 160_000_000 and digest(raw) == pin, 'tor-resource-size-or-pin-mismatch')
        result[name] = raw
    return result


def supply_readback(snapshot, root, evidence):
    """Run the unchanged package/notice readers in an isolated Python namespace."""
    code = '''import json,sys
from pathlib import Path
sys.path.insert(0,sys.argv[1])
import privacy_backend_supply as supply
files=supply.read_supply('tor',Path(sys.argv[2]),require_release_licenses=True)
report=supply._tor_license_gate().require_release_license_coverage(files)
print(json.dumps({'resourcesSHA256':{k:v[2] for k,v in files.items()},'licenseCoverage':report},sort_keys=True))
'''
    argv = [sys.executable, '-I', '-B', '-c', code,
            str(snapshot / 'apps/browser/scripts'), str(root)]
    out = evidence / 'supply-readback.stdout'; err = evidence / 'supply-readback.stderr'
    with out.open('xb') as stdout, err.open('xb') as stderr:
        child = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=stdout, stderr=stderr)
        timed_out = False
        try:
            child.wait(timeout=20)
        except subprocess.TimeoutExpired:
            timed_out = True; child.terminate()
            try:
                child.wait(timeout=2)
            except subprocess.TimeoutExpired:
                child.kill(); child.wait(timeout=2)
    (evidence / 'supply-readback.json').write_text(json.dumps(
        {'pid': child.pid, 'originalWait': child.returncode, 'reaped': child.poll() is not None,
         'timedOut': timed_out}, indent=2) + '\n')
    require(not timed_out and child.returncode == 0, 'original-tor-supply-readback-rejected')
    require(0 < out.stat().st_size <= 1_000_000 and err.stat().st_size <= 65536,
            'tor-supply-readback-output-limit')
    return unique_json(out.read_bytes())


def select_candidate(candidate: Path, receipt_sha256: str, base_source: Path,
                     output_resources: Path, evidence: Path) -> tuple[dict[str, bytes], dict]:
    candidate = Path(candidate).absolute()
    require(candidate.is_dir() and (candidate / 'RECEIPT.json').is_file(),
            'original-signed-tor-candidate-not-supplied')
    require(type(receipt_sha256) is str and re.fullmatch('[a-f0-9]{64}', receipt_sha256),
            'reviewed-tor-receipt-pin-required')
    base_source = Path(base_source).absolute()
    output_resources = Path(output_resources).absolute(); evidence = Path(evidence).absolute()
    for root in (candidate, base_source, output_resources.parent, evidence.parent):
        directory(root)
    for output in (output_resources, evidence):
        require(not output.exists() and not output.is_symlink()
                and not output.is_relative_to(candidate) and not output.is_relative_to(base_source),
                'fresh-independent-tor-output-required')
    require(not output_resources.is_relative_to(evidence) and not evidence.is_relative_to(output_resources),
            'independent-tor-evidence-required')
    evidence.mkdir(mode=0o700)
    with tempfile.TemporaryDirectory(prefix='frozen-tor-', dir=evidence) as temporary:
        snapshot = Path(temporary) / 'source'
        fixed = {}
        for relative, pin in MODULE_PINS.items():
            raw = bootstrap_source(base_source / relative)
            require(digest(raw) == pin, 'frozen-tor-module-pin-mismatch')
            fixed[relative] = raw; write_new(snapshot / relative, raw)
        read = load_exact(snapshot / (TOR + 'signed_supply_intake.py'),
                          fixed[TOR + 'signed_supply_intake.py'], 'selected_fixed_tor_reader')
        for relative in [TOR + 'tests/bundled-tor-manifest-v1.json', SOURCE_PATHS[3]] + list(SOURCE_PATHS[:3]):
            raw = read.read_executable(base_source / relative, maximum=2_000_000, require_executable=False)
            fixed[relative] = raw; write_new(snapshot / relative, raw)
        contract = load_exact(snapshot / (TOR + 'build_contract.py'), fixed[TOR + 'build_contract.py'],
                              'selected_fixed_tor_contract')
        stage = load_exact(snapshot / (TOR + 'signed_supply_stage.py'), fixed[TOR + 'signed_supply_stage.py'],
                           'selected_fixed_tor_stage')
        require(contract.CONTRACT.read_bytes() == contract.ORIGINAL.read_bytes()
                and digest(contract.ORIGINAL.read_bytes()) == contract.ORIGINAL_MANIFEST_SHA256,
                'original-frozen-tor-v1-contract-required')
        receipt_raw = read.read_executable(candidate / 'RECEIPT.json', maximum=1_000_000, require_executable=False)
        require(digest(receipt_raw) == receipt_sha256, 'tor-intake-receipt-pin-mismatch')
        receipt = unique_json(receipt_raw)
        require(type(receipt) is dict and set(receipt) == RECEIPT_FIELDS
                and receipt['schema'] == 'YNX_TOR_SIGNED_COMPILE_SUPPLY_V2'
                and receipt['status'] == 'STAGED_FOR_ORIGINAL_OWNER_REVIEW'
                and receipt['originalManifestSHA256'] == contract.ORIGINAL_MANIFEST_SHA256
                and receipt['runtimePinsUpdated'] is False and receipt['runtimeExecuted'] is False
                and receipt['platformAdmission'] == 'NOT_ASSESSED' and receipt['qualification'] == 'NOT_GRANTED',
                'successful-original-tor-intake-required')
        directory(candidate / 'resources'); directory(candidate / 'source-review')
        require({p.name for p in candidate.iterdir()} == {'RECEIPT.json', 'resources', 'source-review'},
                'exact-tor-candidate-set-required')
        values = resources(candidate / 'resources', receipt['resourcesSHA256'], read)
        manifest_raw = values['manifest.json']; manifest = contract.read_contract(manifest_raw)
        require(manifest['schema'] == 'ynx-bundled-tor-signed-v2'
                and digest(manifest_raw) == receipt['sourceContractSHA256'], 'signed-tor-contract-required')
        require(type(receipt['codeSignatures']) is dict
                and set(receipt['codeSignatures']) == set(ORIGINAL_PROJECTIONS), 'exact-tor-signature-pair-required')
        identities = receipt['codeSignatures']
        for name, projection in ORIGINAL_PROJECTIONS.items():
            identity = identities[name]
            require(type(identity) is dict and set(identity) == SIGNATURE_FIELDS
                    and identity['identifier'] == manifest[name + 'Identifier']
                    and identity['teamIdentifier'] == manifest['signingTeamIdentifier']
                    and identity['codeDirectoryHash'] == manifest[name + 'CDHash']
                    and all(identity[k] is True for k in
                            ('developerIDApplicationVerified', 'hardenedRuntime', 'secureTimestampPresent')),
                    'tor-receipt-signature-identity-mismatch')
            require(digest(values[name]) == manifest[name + 'SHA256']
                    and digest(read.payload_projection(values[name])) == projection == manifest[name + 'ProjectionSHA256'],
                    'tor-original-payload-projection-mismatch')
        generated = Path(temporary) / 'generated'
        actual_review = contract.export_sources(generated, manifest_raw)
        require(receipt['sourceReview'] == actual_review, 'tor-source-review-baseline-or-map-mismatch')
        relative_sources = {path.removeprefix('apps/browser/'): path for path in SOURCE_PATHS}
        names(candidate / 'source-review', relative_sources)
        selected = {}
        for relative, full in relative_sources.items():
            raw = read.read_executable(generated / relative, maximum=2_000_000, require_executable=False)
            require(read.read_executable(candidate / 'source-review' / relative, maximum=2_000_000,
                                         require_executable=False) == raw, 'tor-source-review-bytes-mismatch')
            selected[full] = raw
        # Reuse the original real Developer ID/runtime/timestamp verifier on these
        # exact immutable private bytes; the receipt alone never proves a signature.
        for name in ORIGINAL_PROJECTIONS:
            ev = evidence / name; ev.mkdir(mode=0o700)
            target = Path(temporary) / 'signature-bytes' / name
            write_new(target, values[name], 0o500)
            actual = stage.verify_signature(target, manifest['signingTeamIdentifier'],
                                            manifest[name + 'Identifier'], ev, contract)
            require(actual == identities[name] and read.read_executable(target) == values[name],
                    'current-tor-signature-verification-mismatch')
        # Only the private validation copy receives the four generated overrides.
        for full, raw in selected.items():
            target = snapshot / full; target.chmod(0o600); target.write_bytes(raw); target.chmod(0o400)
        private_resources = Path(temporary) / 'resources'; private_resources.mkdir(mode=0o700)
        for name, raw in values.items():
            write_new(private_resources / name, raw, 0o500 if name in ORIGINAL_PROJECTIONS else 0o400)
        readback = supply_readback(snapshot, private_resources, evidence)
        require(readback['resourcesSHA256'] == receipt['resourcesSHA256'], 'tor-normal-supply-readback-mismatch')
        require(read.read_executable(candidate / 'RECEIPT.json', maximum=1_000_000,
                                     require_executable=False) == receipt_raw
                and resources(candidate / 'resources', receipt['resourcesSHA256'], read) == values,
                'tor-intake-changed-before-selection')
        for relative, raw in fixed.items():
            require(read.read_executable(base_source / relative, maximum=2_000_000,
                                         require_executable=False) == raw, 'frozen-tor-source-changed')
        for relative, full in relative_sources.items():
            require(read.read_executable(candidate / 'source-review' / relative, maximum=2_000_000,
                                         require_executable=False) == selected[full], 'tor-source-review-changed')
        # Caller owns the outer transaction. An I/O failure leaves no success
        # return/receipt and can never replace an existing resource destination.
        output_resources.mkdir(mode=0o700)
        for name, raw in values.items():
            write_new(output_resources / name, raw, 0o500 if name in ORIGINAL_PROJECTIONS else 0o400)
        require(resources(output_resources, receipt['resourcesSHA256'], read) == values,
                'selected-tor-resource-readback-mismatch')
        metadata = {'schema': 'YNX_TOR_NORMAL_BUILD_SELECTION_V1',
            'receiptSHA256': receipt_sha256, 'resourcesSHA256': receipt['resourcesSHA256'],
            'teamIdentifier': manifest['signingTeamIdentifier'], 'codeSignatures': identities,
            'sourceContractSHA256': digest(manifest_raw),
            'sourceFilesSHA256': {name: digest(raw) for name, raw in selected.items()},
            'baselineNativeSHA256': actual_review['baselineNativeSHA256'],
            'frozenModuleSHA256': MODULE_PINS.copy(), 'originalPayloadProjectionSHA256': ORIGINAL_PROJECTIONS.copy(),
            'licenseCoverage': readback['licenseCoverage'], 'currentSignatureVerified': True,
            'runtimeExecuted': False, 'productionEligibility': False, 'qualification': 'NOT_GRANTED'}
        return selected, metadata
