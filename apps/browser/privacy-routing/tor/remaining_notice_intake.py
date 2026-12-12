"""Offline exact-source notice intake for the final three fixed Arti dependencies.

No fetch, vendor execution, signature change, or legal clearance. The objc2
publisher expressly incorporates named license terms by URL and permits choosing
Apache-2.0; retain its whole multi-license statement and Apple SDK caveat. For
void, use the MIT option common to the published crate and same-version upstream
source with identical Rust bytes, retaining the upstream copyright verbatim.
"""
import argparse
import base64
import copy
import hashlib
import io
import json
from pathlib import Path
import tarfile
import tomllib

from workspace_notice_intake import checked, encode, member, sha

PRIOR = '2431ff363af1a2fa1226a074e6cb31dfc1195207ab6e6ff55f8461342eafa8e0'
ROOT_ARCHIVE = 'a567e05cf614b579609d958e41b54602eea6983bccfec46d1e933a45605dd813'
LOCK = '866b32b0fea381705308414e976d4125644c7b88772dbf508ea950369dd29689'
OBJC_COMMIT = '7b1abfd750a2cacaea71d6a56ecfb83cb7de560b'
GENERATED = '4c2d6fb86d17ed4b4b7e68e80994788b60521987'
VOID_TAG = 'ab2f4dbb7c95c144ccba2fa8afd11e155aa91133'
VOID_SOURCE = 'a6e061227f47ba8798b7e828ed0ac4e25382eb15'
VOID_LICENSE_COMMIT = 'ea5a2526d7a81ff45960525b62a3dbfd34c1703c'
ARCHIVES = {
    ('objc2-core-foundation', '0.3.2'): '2a180dd8642fa45cdb7dd721cd4c11b1cadd4929ce112ebd8b9f5803cc79d536',
    ('objc2-io-kit', '0.3.2'): '33fafba39597d6dc1fb709123dfa8289d39406734be322956a69f0931c73bb15',
    ('void', '1.0.2'): '6a02e4885ed3bc0f2de90ea6dd45ebcbb66dacffe03547fadbb0eeae2770887d',
}
# Original HTTPS responses/tree objects are closed evidence, not replaceable input
# assertions. The corresponding transport receipts remain in the evidence bundle.
PROVENANCE = {
  "initial/objc-framework-tree.body": "b489cabfc792e9050d1e15f92967fa36104d88c092c565aaeb99d661baae7465",
  "initial/objc-gitmodules.body": "df2893883aa0e63c9c86a53d15f218ebac55e9d37471aa14a04423bc4775aba9",
  "initial/objc-submodule-tree.body": "78f37b30951c8efcc911e549565ef276b2c9a2421798357d876522e0f5d18650",
  "initial/void-latest-tree.body": "1ca6e061aabb3ee84fe09f2a86bd8846854373856912fe217c5ae752a331d6c4",
  "details/objc-cf-tree.body": "61985fbcbc1c9da6072da4c07cbd3cb1d58f8584a5f5a05a0dbb2cc320113518",
  "details/objc-io-tree.body": "8a6e1382b1eb175f0478630f4a41a5aa246f04525c3f620450f95afcb2ac0ec3",
  "details/void-head.body": "edc39ed7092201b05ba81be091c0182e42ee8b77a9cd537bb7c1f6be63d9f047",
  "details/void-license-history.body": "524660a0942a16a70d1846ec8ad97a00d9453b7bead1262e08bf7f88100a86c1",
  "original-texts/objc-generated-cf.body": "10b59deb701ac9a59f242a9a102824d9e06d57fc42693f3cae9df54c94a90d62",
  "original-texts/objc-generated-io.body": "5c6ba7f8a93a77802456d2bb2785c0c2e2a293c4fdb515e92fb1f9f24eafff5b",
  "original-texts/void-APACHE.body": "c6596eb7be8581c18be736c846fb9173b69eccf6ef94c5135893ec56bd92ba08",
  "original-texts/void-Cargo.body": "bfa0ba1b797db4681bc1a0dc625ffa4a09bbbe6f2e12292d44b08169eec4cd19",
  "original-texts/void-MIT.body": "cdc52ff9219a75ecc314567c862e31a369afe276ee75884f4211cf8cbacd2667",
  "original-texts/void-license-commit.body": "1641307977d537d14fcc42f0b81670c68ebaea390c3e028fa9f089bd67afdacd",
  "source-links/objc-cf-forward-symlink.body": "90412ee73945a223c6e9d75c3b9881be641768a4b7f9b47aaa4d32e9bd26ce55",
  "source-links/void-head-Cargo-blob.body": "16007a253f289a6e18dd865d1becfd8eb282ae5263dfe94641ad0daa5effb965",
  "source-links/void-licensed-tree.body": "ccd49d838d1b910e80fdda7ee2e3962061db349b97a85d3a33328d84e5a8f169",
  "final-links/objc-forward-original.body": "75759b3eca911e1649ff3e1b13864ef52204e04a183c2adf213b2106badf384a",
  "final-links/void-head-README-blob.body": "d6a99c99ef864b6bd44105d31fdda1c59232689693feeb211aec4cff630ab539",
  "inherited/Apache-2.0.txt": "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30",
  "inherited/Apache-FETCH.json": "b73de37872064f0981100548b9405f08d314a06be7661b3e253ed45876568641",
  "inherited/objc-LICENSE.md": "7f976f7e9cb2d87df7230606feb932c3f21ac0e664045a775b600046ff850c54",
  "inherited/objc-root-tree.json": "53a741da07356cd1324d640187124a1729b3e6e59450dc4225442b773fdfbb98",
  "inherited/void-release-src-tree.json": "a44ca48910d36fe1f064296cbb057d3926b78c3fa98226484a3bee5b0e46df3d",
  "inherited/void-release-tree.json": "afe0461502d0ae0d30edf33f0ba944d23365f6235f0ae0eed8fd6846febc214b",
  "inherited/void-tag.json": "07a095f3947d71922276a59fa700b9e7fe5537f71bd97195d1bb93a48d5b15e1"
}


def blob(data):
    return hashlib.sha1(b'blob ' + str(len(data)).encode() + b'\0' + data).hexdigest()


def fail_unless(value, reason):
    if not value:
        raise ValueError(reason)


def json_blob(raw):
    value = json.loads(raw)
    data = base64.b64decode(value['content'], validate=False)
    fail_unless(value['encoding'] == 'base64' and value['size'] == len(data)
                and blob(data) == value['sha'], 'original Git blob mismatch')
    return data


def tree(raw):
    value = json.loads(raw)
    fail_unless(value['truncated'] is False, 'truncated source tree')
    entries = {item['path']: item for item in value['tree']}
    fail_unless(len(entries) == len(value['tree']), 'duplicate source tree entry')
    return entries


def published_files(source, prefix):
    # These three checksum-pinned crates include generated IOKit files up to
    # 731708 bytes. Bound this new reader independently of the old small-notice
    # reader; do not change any existing intake's resource limit.
    entries = [m for m in source.getmembers() if m.isfile()]
    fail_unless(len(entries) <= 300 and sum(m.size for m in entries) <= 16_000_000,
                'fixed crate member budget exceeded')
    files = {}
    for item in entries:
        fail_unless(item.name.startswith(prefix) and 0 < item.size <= 1_000_000,
                    'unsafe fixed crate member')
        name = item.name[len(prefix):]
        fail_unless(name and name not in files and '..' not in Path(name).parts,
                    'ambiguous fixed crate member')
        data = source.extractfile(item).read(1_000_001)
        fail_unless(len(data) == item.size, 'fixed crate member size mismatch')
        files[name] = data
    return files


def prepare(prior, evidence, cache, root_archive):
    ledger = copy.deepcopy(json.loads(checked(prior.read_bytes(), PRIOR)))
    docs = {name: checked((evidence / name).read_bytes(), pin) for name, pin in PROVENANCE.items()}
    packages = {(p['name'], p['version']): p for p in ledger['arti']['closure']['packages']}
    fail_unless({(p['name'], p['version']) for p in ledger['unknownPackages']} == set(ARCHIVES),
                'unexpected unresolved package set')
    with tarfile.open(fileobj=io.BytesIO(checked(root_archive.read_bytes(), ROOT_ARCHIVE))) as source:
        lock = checked(member(source, 'arti-2.7.0/Cargo.lock'), LOCK)
    locked = {(p['name'], p['version']): p.get('checksum') for p in tomllib.loads(lock.decode())['package']}
    raw_packages = {}
    for identity, digest in ARCHIVES.items():
        name, version = identity
        package = packages[identity]
        fail_unless(package['status'] == 'UNKNOWN' and not package['noticeFiles']
                    and package['archiveSHA256'] == locked[identity] == digest, 'fixed package identity mismatch')
        raw = checked((cache / (name + '-' + version + '.crate')).read_bytes(), digest)
        with tarfile.open(fileobj=io.BytesIO(raw)) as source:
            prefix = name + '-' + version + '/'
            raw_packages[identity] = published_files(source, prefix)
        meta = tomllib.loads(raw_packages[identity]['Cargo.toml'].decode())['package']
        fail_unless((meta['name'], meta['version'], meta['license']) ==
                    (name, version, package['declaredSPDX']), 'published crate metadata mismatch')
    root = tree(docs['inherited/objc-root-tree.json'])
    fail_unless(root['generated']['mode'] == '160000' and root['generated']['sha'] == GENERATED
                and blob(docs['initial/objc-gitmodules.body']) == root['.gitmodules']['sha']
                and b'url = https://github.com/madsmtm/objc2-generated.git' in docs['initial/objc-gitmodules.body'],
                'fixed generated submodule identity mismatch')
    statement = docs['inherited/objc-LICENSE.md']
    fail_unless(blob(statement) == root['LICENSE.md']['sha']
                and b'All other crates are trio-licensed' in statement
                and b'license, at your option.' in statement
                and b'[Apache-2.0]: https://www.apache.org/licenses/LICENSE-2.0' in statement
                and b'unclear whether distributing derived works' in statement, 'publisher license statement mismatch')
    apache = docs['inherited/Apache-2.0.txt']
    apache_receipt = json.loads(docs['inherited/Apache-FETCH.json'])
    fail_unless(any(r.get('requestedURL') == r.get('finalURL') == 'https://www.apache.org/licenses/LICENSE-2.0.txt'
                    and r.get('status') == 200 and r.get('sha256') == sha(apache) for r in apache_receipt),
                'missing publisher-referenced Apache steward original')
    generated_root = tree(docs['initial/objc-submodule-tree.body'])
    framework_root = tree(docs['initial/objc-framework-tree.body'])
    fail_unless(root['framework-crates']['sha'] == json.loads(docs['initial/objc-framework-tree.body'])['sha'],
                'framework tree not bound to fixed publisher commit')
    forwarding = json_blob(docs['final-links/objc-forward-original.body'])
    symlink = json_blob(docs['source-links/objc-cf-forward-symlink.body'])
    fail_unless(symlink == b'../../../../crates/objc2/src/rc/retained_forwarding_impls.rs',
                'unexpected source forwarding link')
    material, proofs = {}, []

    def add(name, data, origin):
        relative = 'LICENSES/' + name
        fail_unless(relative not in material and all(m['path'] != relative for m in ledger['materials']),
                    'duplicate original notice material')
        material[relative] = data
        ledger['materials'].append(dict(path=relative, bytes=len(data), sha256=sha(data), origin=origin))
        return relative

    objc_refs = [add('objc2-7b1abfd-LICENSE.md', statement,
                     dict(type='exact-published-vcs-original', publishedCommit=OBJC_COMMIT,
                          sourceURL='https://github.com/madsmtm/objc2/blob/' + OBJC_COMMIT + '/LICENSE.md',
                          gitBlobSHA1=blob(statement))),
                 add('objc2-publisher-referenced-Apache-2.0.txt', apache,
                     dict(type='explicit-publisher-reference-license-steward-original',
                          declaredAtCommit=OBJC_COMMIT, publisherReference='https://www.apache.org/licenses/LICENSE-2.0',
                          sourceURL='https://www.apache.org/licenses/LICENSE-2.0.txt',
                          choice='Apache-2.0 expressly permitted by original OR declaration; all alternatives retained'))]
    for name, short, framework in [('objc2-core-foundation', 'cf', 'CoreFoundation'),
                                    ('objc2-io-kit', 'io', 'IOKit')]:
        identity = (name, '0.3.2'); files = raw_packages[identity]
        vcs = json.loads(files['.cargo_vcs_info.json'])
        fail_unless(vcs == packages[identity]['publishedVCS'] ==
                    {'git': {'sha1': OBJC_COMMIT}, 'path_in_vcs': 'framework-crates/' + name}, 'objc published VCS mismatch')
        own_raw = docs['details/objc-' + short + '-tree.body']
        gen_raw = docs['original-texts/objc-generated-' + short + '.body']
        own, gen = tree(own_raw), tree(gen_raw)
        fail_unless(framework_root[name]['sha'] == json.loads(own_raw)['sha']
                    and generated_root[framework]['sha'] == json.loads(gen_raw)['sha'], 'source subtree binding mismatch')
        fail_unless(blob(files['Cargo.toml.orig']) == own['Cargo.toml']['sha'], 'published original manifest mismatch')
        matched = []
        for path, data in files.items():
            if path in {'.cargo_vcs_info.json', 'Cargo.lock', 'Cargo.toml', 'Cargo.toml.orig'}:
                continue  # Cargo publication metadata is separately lock/manifest checked.
            if path == 'src/retained/forwarding_impls.rs':
                fail_unless(name == 'objc2-core-foundation' and own[path]['mode'] == '120000'
                            and own[path]['sha'] == blob(symlink) and data == forwarding,
                            'published forwarding source mismatch')
            else:
                entry = gen[path[len('src/generated/'):]] if path.startswith('src/generated/') else own[path]
                fail_unless(entry['mode'] == '100644' and entry['sha'] == blob(data), 'published/source Git blob mismatch')
            matched.append(dict(path=path, gitBlobSHA1=blob(data), sha256=sha(data)))
        fail_unless(not any(b'copyright' in data.lower() for data in files.values()),
                    'new published copyright notice requires explicit review')
        packages[identity].update(status='BYTES_PRESENT', noticeFiles=objc_refs[:],
            evidenceKind='exact-published-commit-statement-plus-explicitly-incorporated-Apache-original',
            noticeAlternative='Apache-2.0', originalMultiLicenseExpression='Zlib OR Apache-2.0 OR MIT',
            copyrightObservation='No copyright line in exact published crate; none invented; original publisher SDK caveat retained')
        proofs.append(dict(name=name, version='0.3.2', archiveSHA256=ARCHIVES[identity],
                           publishedVCS=vcs, generatedSubmoduleCommit=GENERATED, originalManifestGitBlob=blob(files['Cargo.toml.orig']),
                           sourceFilesMatchedToExactTrees=matched, noticeFiles=objc_refs[:],
                           sdkDerivationLegalCaveat='Retained verbatim; not resolved by notice-byte completion'))
    # The release tag's five files already match the crate. The later *same-version*
    # upstream snapshot has the exact same sole Rust source and original MIT file.
    # No later-version license or broader Apache grant is inferred for the crate.
    void = raw_packages[('void', '1.0.2')]
    release = tree(docs['inherited/void-release-tree.json'])
    source_tree = tree(docs['inherited/void-release-src-tree.json'])
    tag = json.loads(docs['inherited/void-tag.json'])
    fail_unless(tag['ref'] == 'refs/tags/1.0.2' and tag['object']['sha'] == VOID_TAG
                and tag['object']['type'] == 'commit', 'wrong void release tag')
    release.pop('src')
    release.update({'src/' + path: entry for path, entry in source_tree.items()})
    fail_unless(set(void) == set(release) and all(blob(data) == release[path]['sha'] for path, data in void.items()),
                'void published crate differs from exact release tag')
    head = json.loads(docs['details/void-head.body'])
    upstream = tree(docs['initial/void-latest-tree.body'])
    cargo = json_blob(docs['source-links/void-head-Cargo-blob.body'])
    meta = tomllib.loads(cargo.decode())['package']
    fail_unless(head['object'] == {'sha': VOID_SOURCE, 'type': 'commit',
                'url': 'https://api.github.com/repos/reem/rust-void/git/commits/' + VOID_SOURCE}
                and json.loads(docs['initial/void-latest-tree.body'])['sha'] == VOID_SOURCE
                and upstream['Cargo.toml']['sha'] == blob(cargo)
                and (meta['name'], meta['version'], meta['license']) == ('void', '1.0.2', 'MIT / Apache-2.0')
                and upstream['src/lib.rs']['sha'] == blob(void['src/lib.rs']),
                'void same-version licensed source identity mismatch')
    mit, void_apache = docs['original-texts/void-MIT.body'], docs['original-texts/void-APACHE.body']
    licensed = tree(docs['source-links/void-licensed-tree.body'])
    license_commit = json.loads(docs['original-texts/void-license-commit.body'])
    fail_unless(license_commit['sha'] == VOID_LICENSE_COMMIT
                and license_commit['commit']['tree']['sha'] == json.loads(docs['source-links/void-licensed-tree.body'])['sha']
                and license_commit['commit']['message'].startswith('Relicense to dual MIT/Apache-2.0')
                and blob(mit) == upstream['LICENSE-MIT']['sha'] == licensed['LICENSE-MIT']['sha']
                and blob(void_apache) == upstream['LICENSE-APACHE']['sha'] == licensed['LICENSE-APACHE']['sha']
                and mit.startswith(b'Copyright (c) 2015 The rust-void Developers\n'),
                'void original license/copyright binding mismatch')
    void_refs = []
    for suffix, data in [('LICENSE-MIT.txt', mit), ('LICENSE-APACHE.txt', void_apache), ('Cargo.toml.txt', cargo),
                         ('published-README.md', void['README.md'])]:
        void_refs.append(add('void-1.0.2-' + suffix, data,
            dict(type='same-version-upstream-original-with-identical-published-Rust-source',
                 sourceCommit=VOID_SOURCE, publishedTagCommit=VOID_TAG, licenseIntroducedCommit=VOID_LICENSE_COMMIT,
                 originalFile=suffix, noticeAlternative='MIT common to published crate and upstream source',
                 sourceURL='https://github.com/reem/rust-void/tree/' + VOID_SOURCE)))
    packages[('void', '1.0.2')].update(status='BYTES_PRESENT', noticeFiles=void_refs,
        evidenceKind='same-version-upstream-original-MIT-with-identical-published-Rust-source', noticeAlternative='MIT',
        copyrightObservation='Copyright (c) 2015 The rust-void Developers; original bytes retained')
    proofs.append(dict(name='void', version='1.0.2', archiveSHA256=ARCHIVES[('void', '1.0.2')],
        publishedTagCommit=VOID_TAG, allPublishedFilesMatchReleaseTag=True, licensedSameVersionSourceCommit=VOID_SOURCE,
        identicalRustGitBlobSHA1=blob(void['src/lib.rs']), upstreamManifestGitBlob=blob(cargo),
        licenseIntroducedCommit=VOID_LICENSE_COMMIT, MITGitBlobSHA1=blob(mit), noticeFiles=void_refs,
        publishedExpression='MIT', upstreamExpression='MIT / Apache-2.0', selectedCommonAlternative='MIT',
        commitSignature='Not asserted; saved official HTTPS/tree/blob identity, not a signed Git attestation'))
    ledger['unknownPackages'] = []
    ledger.update(noticeCoverageComplete=True, legalClearance='UNKNOWN', productionIsolationAdmission=False)
    ledger['materials'].sort(key=lambda item: item['path'])
    ledger['remainingThreeNoticeResolution'] = dict(proofs=proofs,
        scope='Exact-source original notice bytes only. Apple SDK derivation caveat and all earlier workspace exceptions retained; no legal or release approval.')
    return ledger, material, proofs


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ['prior', 'evidence', 'cache', 'root_archive', 'output']:
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    ledger, material, proofs = prepare(args.prior, args.evidence, args.cache, args.root_archive)
    args.output.mkdir(mode=0o700, exist_ok=False); (args.output / 'LICENSES').mkdir(mode=0o700)
    for name, data in material.items():
        path = args.output / name; path.write_bytes(data); path.chmod(0o644)
    raw = encode(ledger); (args.output / 'LICENSES/NOTICE-COVERAGE-v1.txt').write_bytes(raw)
    report = dict(schema='YNX_FIXED_TOR_FINAL_THREE_NOTICE_INTAKE_V1', priorCoverageSHA256=PRIOR,
        candidateCoverageSHA256=sha(raw), dependenciesWithNoticeBytes=431, unknownDependencies=[],
        rootArtiLicense='BYTES_PRESENT', legalClearance='UNKNOWN', productionIsolationAdmission=False,
        releaseApproved=False, binariesChanged=False, proofs=proofs,
        appendRecipe=[dict(sourceRelative=n, destinationRelative=n, sha256=sha(data), bytes=len(data), mode='0o644')
                      for n, data in sorted(material.items())])
    (args.output / 'NOTICE-INTAKE.json').write_bytes(encode(report))
    print(json.dumps({key: report[key] for key in ['candidateCoverageSHA256', 'dependenciesWithNoticeBytes', 'legalClearance', 'releaseApproved']}))


if __name__ == '__main__':
    main()
