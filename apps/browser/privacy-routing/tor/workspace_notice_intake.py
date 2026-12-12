"""Offline exact-commit Arti workspace notice increment, not release approval.

Consumes the immutable five-package supplement, lock-checked crate cache and
saved official HTTPS responses. No network, build, vendor execution or mutation
of an existing supply. Optional workspace LGPL exceptions are retained verbatim.
"""
import argparse
import copy
import hashlib
import io
import json
from pathlib import Path
import tarfile
import tomllib

COMMIT = 'ce8bc6e0998bd5a4efdf06dd62dce53c98ea1087'
PRIOR = 'df281c86175ec45f46ca9d5b81e49e1b83aa15f24055bf6c1f06f3ac0b986f1f'
BASE = '3db980f61049d07d6128418eba7b3c3f61e8ac79fbfc91c49023937bfacb4ded'
ROOT_ARCHIVE = 'a567e05cf614b579609d958e41b54602eea6983bccfec46d1e933a45605dd813'
LOCK = '866b32b0fea381705308414e976d4125644c7b88772dbf508ea950369dd29689'
TREE = 'd0e55363d063d8fd0a5e38ef6adf64c8c4ab6aa9339df87aeeb1e73dd02e713e'
PRIMARY = 'https://gitlab.torproject.org/tpo/core/arti/-/raw/' + COMMIT + '/'
API = 'https://gitlab.torproject.org/api/v4/projects/tpo%2Fcore%2Farti/repository/'
# Original publisher bytes, not generic SPDX-selected templates.
ORIGINALS = {
    'LICENSE-MIT': ('primary/LICENSE-MIT', 'PRIMARY-FETCH.json', 'e40081d18f17b6783fcb554ae42f6fa3548988e4d705a3e4541e2ef240293040'),
    'LICENSE-APACHE': ('primary/LICENSE-APACHE', 'PRIMARY-FETCH.json', 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30'),
    'README.md': ('workspace-primary/README.md', 'WORKSPACE-PRIMARY-FETCH.json', '09ef6703ecd65b7ea262bd1cf5f13e99050ecde705828a75db70be6eb95de929'),
    'Cargo.toml': ('exception-primary/Cargo-workspace', 'EXCEPTION-PRIMARY-FETCH.json', '89b15d5368a92b8a85b8884ca4f807586c59360daa3fabee70b80b44bfd70824'),
    'GPL-3': ('exception-primary/GPL-3', 'EXCEPTION-PRIMARY-FETCH.json', '8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903'),
    'LGPL-3': ('exception-primary/LGPL-3', 'EXCEPTION-PRIMARY-FETCH.json', 'da7eabb7bafdf7d3ae5e9f223aa5bdc1eece45ac569dc21b3b037520b4464768'),
    'doc/LGPL-and-rust.md': ('exception-primary/LGPL-and-rust.md', 'EXCEPTION-PRIMARY-FETCH.json', 'e3fbb5d57a91394751004aea0b6cff148e0f308e0902182c12f58d6b50a9341c'),
}
REMAINING = {('objc2-core-foundation', '0.3.2'), ('objc2-io-kit', '0.3.2'), ('void', '1.0.2')}


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def checked(raw, expected):
    if not isinstance(raw, bytes) or not 0 < len(raw) <= 2_000_000 or sha(raw) != expected:
        raise ValueError('fixed source/notice byte mismatch')
    return raw


def encode(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2) + '\n').encode()


def member(archive, name):
    matches = [x for x in archive.getmembers() if x.name == name]
    if len(matches) != 1 or not matches[0].isfile() or not 0 < matches[0].size <= 300_000:
        raise ValueError('unsafe or ambiguous source member')
    return archive.extractfile(matches[0]).read()


def receipt(evidence, name, url, digest):
    rows = json.loads((evidence / name).read_bytes())['requests']
    rows = [r for r in rows if r['url'] == url and r.get('originalWait') == 0
            and r.get('reaped') is True and r.get('TLSVerificationBypass') is False
            and r.get('stdout', '').splitlines() == ['200', url]
            and r.get('bodySHA256') == digest]
    if len(rows) != 1:
        raise ValueError('missing exact original successful HTTPS receipt')


def prepare(prior, baseline, evidence, cache, root_archive):
    base = json.loads(checked(baseline.read_bytes(), BASE))
    ledger = copy.deepcopy(json.loads(checked((prior / 'LICENSES/NOTICE-COVERAGE-v1.txt').read_bytes(), PRIOR)))
    tree_raw = checked((evidence / 'workspace-primary/root-tree.body').read_bytes(), TREE)
    receipt(evidence, 'WORKSPACE-PRIMARY-FETCH.json', API + 'tree?ref=' + COMMIT + '&per_page=100', TREE)
    tree = {item['path']: item['id'] for item in json.loads(tree_raw)}
    materials, proofs, originals = {}, [], {}
    for original, (local, receipt_name, digest) in ORIGINALS.items():
        data = checked((evidence / (local + '.body')).read_bytes(), digest)
        url = (API + 'blobs/' + tree[original] + '/raw') if original == 'Cargo.toml' else PRIMARY + original
        receipt(evidence, receipt_name, url, digest)
        blob = hashlib.sha1(b'blob ' + str(len(data)).encode() + b'\0' + data).hexdigest()
        if original in tree and blob != tree[original]:
            raise ValueError('original text differs from exact-commit directory Git blob')
        destination = 'LICENSES/arti-workspace-ce8bc6e-' + original.replace('/', '-') + '.txt'
        origin = dict(type='fixed-commit-primary-workspace-original', sourceURL=url,
                      publishedCommit=COMMIT, originalPath=original, gitBlobSHA1=blob,
                      rootTreeSHA256=TREE, gitBlobMatchedRootTree=original in tree)
        item = dict(path=destination, bytes=len(data), sha256=digest, origin=origin)
        materials[destination] = data; ledger['materials'].append(item); originals[original] = destination
        proofs.append(item)
    root_raw = checked(root_archive.read_bytes(), ROOT_ARCHIVE)
    with tarfile.open(fileobj=io.BytesIO(root_raw)) as archive:
        lock_raw = checked(member(archive, 'arti-2.7.0/Cargo.lock'), LOCK)
        root_vcs = json.loads(member(archive, 'arti-2.7.0/.cargo_vcs_info.json'))
        root_meta = tomllib.loads(member(archive, 'arti-2.7.0/Cargo.toml').decode())['package']
    if (root_vcs != {'git': {'sha1': COMMIT}, 'path_in_vcs': 'crates/arti'}
            or (root_meta['name'], root_meta['version'], root_meta['license']) != ('arti', '2.7.0', 'MIT OR Apache-2.0')):
        raise ValueError('root archive is not the selected workspace publication')
    locked = {(p['name'], p['version']): p.get('checksum') for p in tomllib.loads(lock_raw.decode())['package']}
    members = tomllib.loads((evidence / 'exception-primary/Cargo-workspace.body').read_text())['workspace']['members']
    refs = [originals['LICENSE-MIT'], originals['LICENSE-APACHE']]
    selected = []
    for package in ledger['arti']['closure']['packages']:
        if package['status'] != 'UNKNOWN' or package.get('publishedVCS', {}).get('git', {}).get('sha1') != COMMIT:
            continue
        name, version = package['name'], package['version']
        raw = checked((cache / (name + '-' + version + '.crate')).read_bytes(), package['archiveSHA256'])
        if locked[(name, version)] != sha(raw):
            raise ValueError('target crate differs from fixed Cargo.lock')
        with tarfile.open(fileobj=io.BytesIO(raw)) as archive:
            prefix = name + '-' + version + '/'
            vcs = json.loads(member(archive, prefix + '.cargo_vcs_info.json'))
            metadata = tomllib.loads(member(archive, prefix + 'Cargo.toml').decode())['package']
        if (vcs != package['publishedVCS'] or vcs['path_in_vcs'] not in members
                or (metadata['name'], metadata['version'], metadata['license']) != (name, version, 'MIT OR Apache-2.0')
                or metadata.get('repository', '').rstrip('/') != 'https://gitlab.torproject.org/tpo/core/arti.git'):
            raise ValueError('crate/commit/workspace/license identity mismatch')
        package.update(status='BYTES_PRESENT', noticeFiles=refs[:],
                       evidenceKind='same-published-commit-workspace-original-notice-bytes')
        selected.append(dict(name=name, version=version, archiveSHA256=sha(raw), publishedVCS=vcs,
                             declaredSPDX=metadata['license'], noticeFiles=refs[:]))
    if len(selected) != 49:
        raise ValueError('unexpected same-commit target dependency set')
    ledger['unknownPackages'] = [p for p in ledger['arti']['closure']['packages'] if p['status'] == 'UNKNOWN']
    if {(p['name'], p['version']) for p in ledger['unknownPackages']} != REMAINING:
        raise ValueError('unexpected unresolved target dependencies')
    ledger['arti'].update(rootLicenseFiles=refs[:], rootLicenseStatus='BYTES_PRESENT',
                         rootResolutionEvidence='same fixed crate VCS commit; original workspace license bytes and exception notes retained')
    ledger['workspaceLicenseExceptions'] = dict(publishedCommit=COMMIT,
        originalDocuments=[originals[k] for k in ['README.md', 'Cargo.toml', 'GPL-3', 'LGPL-3', 'doc/LGPL-and-rust.md']],
        optionalLGPLCrates=['equix', 'hashx'], presentInFullCargoLock=True, presentInSelectedTargetClosure=False,
        scope='Selected 431-dependency target only; not a license assertion about the entire workspace or other features')
    if not {'equix', 'hashx'} <= {name for name, _version in locked}:
        raise ValueError('optional LGPL packages not present in full fixed lock')
    if any(p['name'] in {'equix', 'hashx'} for p in ledger['arti']['closure']['packages']):
        raise ValueError('optional LGPL target closure assertion no longer applies')
    ledger.update(noticeCoverageComplete=False, legalClearance='UNKNOWN', productionIsolationAdmission=False)
    base_paths = {p['path'] for p in base['materials']}
    for item in ledger['materials']:
        if item['path'] not in base_paths and item['path'] not in materials:
            materials[item['path']] = checked((prior / item['path']).read_bytes(), item['sha256'])
    ledger['materials'].sort(key=lambda item: item['path'])
    return ledger, materials, selected, proofs


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ['prior_candidate', 'baseline', 'evidence', 'cache', 'root_archive', 'output']:
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    ledger, materials, selected, proofs = prepare(args.prior_candidate, args.baseline, args.evidence, args.cache, args.root_archive)
    args.output.mkdir(mode=0o700, exist_ok=False)
    (args.output / 'LICENSES').mkdir(mode=0o700)
    for relative, data in materials.items():
        p = args.output / relative; p.write_bytes(data); p.chmod(0o644)
    raw = encode(ledger); (args.output / 'LICENSES/NOTICE-COVERAGE-v1.txt').write_bytes(raw)
    report = dict(schema='YNX_FIXED_ARTI_WORKSPACE_NOTICE_DELTA_V1', baselineCoverageSHA256=BASE,
        priorSupplementCoverageSHA256=PRIOR, candidateCoverageSHA256=sha(raw),
        coveredDependencies=428, unknownDependencies=ledger['unknownPackages'], rootLicenseStatus='BYTES_PRESENT',
        sourceArchiveSHA256=ROOT_ARCHIVE, lockSHA256=LOCK, publishedCommit=COMMIT,
        workspacePackages=selected, originalWorkspaceTextProofs=proofs,
        appendRecipe=[dict(sourceRelative=k, destinationRelative=k, sha256=sha(v), bytes=len(v), mode='0o644')
                      for k,v in sorted(materials.items())],
        noticeCoverageComplete=False, legalClearance='UNKNOWN', releaseApproved=False,
        binariesChanged=False, admittedSupplyChanged=False, frozenBuildChanged=False)
    (args.output / 'NOTICE-INTAKE.json').write_bytes(encode(report))
    print(json.dumps({k:report[k] for k in ['candidateCoverageSHA256', 'coveredDependencies', 'rootLicenseStatus', 'releaseApproved']}))


if __name__ == '__main__':
    main()
