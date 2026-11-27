import hashlib, importlib.util, json, os, re, stat, subprocess, zipfile
from pathlib import Path
source = Path(os.environ['GITHUB_WORKSPACE']).resolve(strict=True)
intake = Path(os.environ['YNX_FRESH_INTAKE']).resolve(strict=True)
case = Path(os.environ['YNX_E2E_CASE']).resolve(strict=True)
build = Path(os.environ['YNX_E2E_BUILD']).resolve(strict=True)
gate = json.loads((Path(os.environ['RUNNER_TEMP']) / 'ynx-remote-normal-ci.json').read_bytes())
spec = importlib.util.spec_from_file_location('fresh_window_recipe', source / 'scripts/loadtest/pq-paired-linux-window.py')
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)
def require(ok, message):
    if not ok:
        raise RuntimeError(message)
def identity(s):
    return (s.st_dev, s.st_ino, s.st_mode, s.st_nlink, s.st_uid, s.st_gid, s.st_size, s.st_mtime_ns, s.st_ctime_ns)
def file_pin(path, maximum):
    before = path.lstat()
    require(path.resolve(strict=True) == path and stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and before.st_uid == os.getuid() and not before.st_mode & 0o022 and 0 < before.st_size <= maximum, 'protected bounded original input required')
    h, length = hashlib.sha256(), 0
    with path.open('rb') as reader:
        require(identity(os.fstat(reader.fileno())) == identity(before), 'input changed during open')
        for chunk in iter(lambda: reader.read(65536), b''):
            h.update(chunk); length += len(chunk)
            require(length <= maximum, 'input exceeds original bound')
        require(identity(os.fstat(reader.fileno())) == identity(before), 'input changed during read')
    require(identity(path.lstat()) == identity(before) and length == before.st_size, 'input changed after read')
    return dict(bytes=length, sha256=h.hexdigest())
def write(path, raw, mode=0o600):
    with path.open('xb') as target:
        os.fchmod(target.fileno(), mode)
        target.write(raw); target.flush(); os.fsync(target.fileno())
    return file_pin(path, len(raw))
def encode(value):
    return (json.dumps(value, sort_keys=True, separators=(',', ':')) + '\n').encode()
archive_pin = file_pin(intake / 'original.zip', 256 << 20)
require(archive_pin == dict(bytes=gate['artifact']['archiveBytes'], sha256=gate['artifact']['archiveSHA256']), 'official complete artifact ZIP pin differs')
pins = guard.consensus_business_source_pins(True)
names = guard.BUSINESS_BINARIES
catalog = {'SOURCE.json', 'build/business-manifest.json', 'client/SOURCE.json', 'client/go-build-info.txt'} | {'build/' + n for n in names} | {'source/' + leaf for leaf in pins}
with zipfile.ZipFile(intake / 'original.zip') as archive:
    entries = archive.infolist()
    require(len(entries) == len(catalog) and {entry.filename for entry in entries} == catalog
        and all(not entry.is_dir() and not entry.flag_bits & 1 and stat.S_IFMT(entry.external_attr >> 16) in (0, stat.S_IFREG) for entry in entries), 'closed eleven-file public artifact required')
    def small(name):
        require(0 < archive.getinfo(name).file_size <= 65536, 'small original metadata required')
        raw = archive.read(name)
        require(len(raw) == archive.getinfo(name).file_size, 'original metadata length changed')
        return raw
    source_raw = small('SOURCE.json')
    original = guard.unique_json(source_raw)
    keys = 'version classification profile protocolCommit protocolTree performanceClientCommit performanceClientTree performanceClientCommandTree performanceClientProducerCommit performanceClientBuildProducerCommit performanceClientNormalRunId performanceClientArtifactId performanceClientArchiveSHA256 performanceClientSource performanceClientBuildInformation originalSignedBusinessSourceSHA256 runId runAttempt platform sourceLeaves sourceGitBlobs files locationBoundManifest relocationRequiresVerifiedOriginalSourceAndFreshNormalCallerManifest relocatedAbsoluteManifestRunnable preparedRecipeSupplied binariesExecuted nodesStarted workloadExecuted authorityGranted publicDeployment pqActivation'.split()
    require(type(original) is dict and set(original) == set(keys)
        and original['version'] == 'YNX-PQ-NETWORK-FRESH-BUSINESS-SUPPLY/v1' and original['classification'] == 'data'
        and original['profile'] == guard.FRESH_BUSINESS_E2E_PROFILE and original['protocolCommit'] == os.environ['GITHUB_SHA']
        and original['runId'] == gate['normalRunId'] and original['runAttempt'] == gate['normalRunAttempt']
        and original['platform'] == 'linux/amd64' and original['performanceClientCommit'] == guard.FRESH_BUSINESS_CLIENT_COMMIT
        and original['performanceClientTree'] == guard.FRESH_BUSINESS_CLIENT_TREE
        and original['performanceClientCommandTree'] == '19b9fafcfbb3f434b9ff745fb785afb1d0741247'
        and original['performanceClientProducerCommit'] == '5eca0a866b85b82fb756ab290f346b05b9cc8f12'
        and original['performanceClientBuildProducerCommit'] == 'da3060e150e2bd0f5695d67a76f3b30fafd1c696'
        and original['performanceClientNormalRunId'] == '42358365813' and original['performanceClientArtifactId'] == '13569070487'
        and original['performanceClientArchiveSHA256'] == '9d91a7ff9fcffb57c08553f6f321a7b0702a38a6d00cf411718377823240a43a'
        and original['relocationRequiresVerifiedOriginalSourceAndFreshNormalCallerManifest'] is True
        and all(original[key] is False for key in ('relocatedAbsoluteManifestRunnable', 'preparedRecipeSupplied', 'binariesExecuted', 'nodesStarted', 'workloadExecuted', 'authorityGranted', 'publicDeployment', 'pqActivation')), 'original supply source or DATA boundary differs')
    require(original['protocolTree'] == subprocess.check_output(['git', 'rev-parse', 'HEAD^{tree}'], text=True).strip()
        and original['sourceLeaves'] == {key: pin['sha256'] for key, pin in pins.items()}
        and set(original['sourceGitBlobs']) == set(pins) and set(original['files']) == catalog - {'SOURCE.json'}, 'same actual protocol tree and three source leaves required')
    write(intake / 'SOURCE.json', source_raw)
    manifest_raw = small('build/business-manifest.json')
    require(original['locationBoundManifest'] == dict(file='build/business-manifest.json', **original['files']['build/business-manifest.json']), 'original location-bound manifest pin differs')
    manifest = guard.unique_json(manifest_raw)
    require(set(manifest) == {'version', 'protocolCommit', 'performanceClientCommit', 'performanceClientTree', 'sourceRoot', 'sourceLeaves', 'binaries'}
        and manifest['version'] == 'YNX-PQ-NETWORK-FRESH-BUSINESS-BUILD/v1' and manifest['protocolCommit'] == original['protocolCommit']
        and manifest['performanceClientCommit'] == guard.FRESH_BUSINESS_CLIENT_COMMIT and manifest['performanceClientTree'] == guard.FRESH_BUSINESS_CLIENT_TREE
        and manifest['sourceLeaves'] == original['sourceLeaves'] and set(manifest['binaries']) == set(names), 'original closed seven-field business manifest differs')
    require(type(manifest['sourceRoot']) is str and manifest['sourceRoot'].startswith('/') and os.path.normpath(manifest['sourceRoot']) == manifest['sourceRoot'], 'original source path must remain explicit DATA')
    for name in sorted(catalog - {'SOURCE.json'}):
        expected = original['files'][name]
        maximum = 128 << 20 if name in {'build/' + n for n in names} else 256 << 10
        require(type(expected) is dict and set(expected) == {'bytes', 'sha256'} and type(expected['bytes']) is int
            and 0 < expected['bytes'] <= maximum and type(expected['sha256']) is str and re.fullmatch('[0-9a-f]{64}', expected['sha256']) is not None
            and archive.getinfo(name).file_size == expected['bytes'], 'bounded public original pin differs')
        if name.startswith('build/') and name[6:] in names:
            binary = name[6:]
            record = manifest['binaries'][binary]
            require(set(record) == {'path', 'sha256', 'commit', 'bytes'} and type(record['path']) is str and record['path'].startswith('/')
                and Path(record['path']).name == binary and {key:record[key] for key in ('bytes', 'sha256')} == expected
                and record['commit'] == (guard.FRESH_BUSINESS_CLIENT_COMMIT if binary == 'ynx-consensus-perf-client' else original['protocolCommit']), 'original binary record differs')
            destination = build / binary
        else:
            destination = intake / 'originals' / name
            destination.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        h, length = hashlib.sha256(), 0
        with archive.open(name) as reader, destination.open('xb') as target:
            os.fchmod(target.fileno(), 0o700 if destination.parent == build else 0o600)
            for chunk in iter(lambda: reader.read(65536), b''):
                length += len(chunk); require(length <= maximum, 'uncompressed input exceeds its bound')
                h.update(chunk); target.write(chunk)
            target.flush(); os.fsync(target.fileno())
        require(dict(bytes=length, sha256=h.hexdigest()) == expected and file_pin(destination, maximum) == expected, 'copied original bytes differ')
    require(original['performanceClientSource'] == dict(bytes=708, sha256='40aff3ccf799ae084897b37a9661c3e49914f9de13cc0cca8c94c158b6469ce9')
        and original['performanceClientBuildInformation'] == dict(bytes=5526, sha256='25ef00fcb1241abeb208239a07e2273fd90af5cc9c7a848254631b7bd91fd603')
        and original['files']['client/SOURCE.json'] == original['performanceClientSource'] and original['files']['client/go-build-info.txt'] == original['performanceClientBuildInformation']
        and original['files']['build/ynx-consensus-perf-client'] == dict(bytes=38595797, sha256='a34a55a856e021c71565b1155b2767951e73147771841fc80f73f6e582a6edec'), 'fixed original 70e7 client differs')
    for leaf, pin in pins.items():
        require(file_pin(source / leaf, 256 << 10) == original['files']['source/' + leaf]
            and subprocess.check_output(['git', 'rev-parse', 'HEAD:' + leaf], text=True).strip() == original['sourceGitBlobs'][leaf], 'actual current source leaf/blob differs')
require(file_pin(intake / 'original.zip', 256 << 20) == archive_pin, 'original artifact changed during relocation')
binaries = {name: dict(path=str(build / name), **original['files']['build/' + name], commit=guard.FRESH_BUSINESS_CLIENT_COMMIT if name == 'ynx-consensus-perf-client' else original['protocolCommit']) for name in names}
relocated = dict(version='YNX-PQ-NETWORK-FRESH-BUSINESS-BUILD/v1', protocolCommit=original['protocolCommit'], performanceClientCommit=guard.FRESH_BUSINESS_CLIENT_COMMIT, performanceClientTree=guard.FRESH_BUSINESS_CLIENT_TREE, sourceRoot=str(source), sourceLeaves=original['sourceLeaves'], binaries=binaries)
manifest_pin = write(build / 'business-manifest.json', encode(relocated))
plan = dict(profile=guard.FRESH_BUSINESS_E2E_PROFILE, caps=guard.fixed_caps(guard.FRESH_BUSINESS_E2E_PROFILE), sourceRoot=str(source), commit=original['protocolCommit'], executionAuthorized=False,
    workingDirectory=str(source / 'internal/consensus'), sourcePins=pins, binaryPin={key:binaries['consensus.test'][key] for key in ('path', 'sha256')}, businessManifestPin=dict(path=str(build / 'business-manifest.json'), sha256=manifest_pin['sha256']),
    command=[str(build / 'consensus.test'), '-test.run=^TestPQNetworkFourValidatorFreshPairedBusinessAndPhaseTiming$', '-test.count=1', '-test.timeout=120s', '-test.v'])
plan['environment'] = guard.consensus_business_environment(plan, build, True)
prepared_pin = write(case / 'prepared.json', encode(plan))
guard.validate_consensus_fresh_business_recipe(plan, case / 'prepared.json', inherited={})
receipt = dict(version='YNX-PQ-FRESH-RELOCATED-INPUTS/v1', classification='data', protocolCommit=original['protocolCommit'], normalRunId=gate['normalRunId'], normalRunAttempt=gate['normalRunAttempt'], artifact=gate['artifact'], originalSourcePin=file_pin(intake / 'SOURCE.json', 65536), originalManifestPin=original['files']['build/business-manifest.json'], relocatedManifestPin=manifest_pin, preparedPin=prepared_pin, sourcePins=pins, binaries=binaries, originalSourceUnchanged=True, originalArtifactUnchanged=True, nodesStarted=False, executionAuthorized=False, authorityGranted=False)
write(intake / 'relocation.json', encode(receipt))
with open(os.environ['GITHUB_ENV'], 'a') as target:
    target.write('YNX_E2E_CASE=' + str(case) + '\nYNX_E2E_BUILD=' + str(build) + '\nYNX_PQ_FRESH_BUSINESS=true\nYNX_PQ_RETAINED_HISTORY=false\nYNX_PQ_REMOTE_RETAINED_HISTORY=false\n')
print('YNX_PQ_FRESH_RELOCATED_INPUTS ' + json.dumps(receipt, sort_keys=True, separators=(',', ':')))
