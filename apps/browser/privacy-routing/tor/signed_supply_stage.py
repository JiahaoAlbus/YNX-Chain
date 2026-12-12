#!/usr/bin/env python3
"""Original-owner signed Tor intake -> isolated resource and compile-source overlay.

No signing, execution, installation, platform assessment or authority is performed.
All inputs remain exact Arti2.7.0/Lyrebird0.9.0 original payloads. A signed source
contract is emitted only after actual Developer ID verification of both binaries.
"""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

sys.dont_write_bytecode = True
READER_SHA256 = 'c104ad893876779185272f5230d2bf9ab593d575d655d3b8eceb4a3fb5d592d5'


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    return module


def reader():
    path = Path(__file__).with_name('signed_supply_intake.py')
    require(not path.is_symlink() and hashlib.sha256(path.read_bytes()).hexdigest() == READER_SHA256,
            'fixed-tor-reader-source-mismatch')
    return load('ynx_tor_signed_stage_reader', path)


def build_contract():
    return load('ynx_tor_signed_stage_contract', Path(__file__).with_name('build_contract.py'))


def signature_metadata(text, team, identifier):
    values = {}
    for line in text.splitlines():
        if '=' not in line:
            continue
        key, value = line.split('=', 1)
        if key in {'Identifier', 'TeamIdentifier', 'CDHash', 'Signature', 'Timestamp'}:
            require(key not in values, 'ambiguous-tor-signature-metadata')
            values[key] = value
    require(values.get('Identifier') == identifier and values.get('TeamIdentifier') == team
            and values.get('Signature') != 'adhoc'
            and re.fullmatch('[a-f0-9]{40}', values.get('CDHash', '')) is not None,
            'tor-signature-identity-mismatch')
    require(re.search(r'^CodeDirectory .*flags=0x[0-9a-fA-F]+\([^\n)]*\bruntime\b[^\n)]*\)', text, re.M) is not None,
            'tor-hardened-runtime-required')
    stamp = values.get('Timestamp', '').strip()
    require(bool(stamp) and stamp.lower() not in {'none','not set','unavailable'}, 'tor-secure-timestamp-required')
    return dict(identifier=identifier, teamIdentifier=team, codeDirectoryHash=values['CDHash'],
                developerIDApplicationVerified=True, hardenedRuntime=True, secureTimestampPresent=True)


def verify_signature(path, team, identifier, evidence, contract):
    rule = contract.DEVELOPER_ID + ' and certificate leaf[subject.OU] = "' + team + '" and identifier "' + identifier + '"'
    commands = [['/usr/bin/codesign','--verify','--strict','--all-architectures','-R='+rule,str(path)],
                ['/usr/bin/codesign','--display','--verbose=4',str(path)]]
    details = ''
    for index, argv in enumerate(commands):
        stdout, stderr = evidence/f'{index}.stdout', evidence/f'{index}.stderr'
        with stdout.open('xb') as out, stderr.open('xb') as err:
            child = subprocess.Popen(argv,stdout=out,stderr=err)
            timeout = False
            try:
                child.wait(timeout=15)
            except subprocess.TimeoutExpired:
                timeout = True; child.kill(); child.wait(timeout=3)
        receipt = dict(argv=argv,pid=child.pid,originalWait=child.returncode,reaped=child.poll() is not None,timedOut=timeout)
        (evidence/f'{index}.json').write_bytes(contract.encoded(receipt))
        require(not timeout and child.returncode==0,'tor-developer-id-signature-rejected')
        require(stdout.stat().st_size+stderr.stat().st_size<=65536,'tor-signature-output-limit')
        details = stderr.read_text()
    return signature_metadata(details,team,identifier)


def original_supply(directory, contract):
    # Reuse the real packager's file/manifest/notice validation, never a caller
    # replacement map. This producer runs from the preserved original V1 source.
    require(contract.read_contract(contract.CONTRACT.read_bytes()) == contract.original_contract(),
            'stage-from-original-v1-source-required')
    scripts = Path(__file__).resolve().parents[2]/'scripts'
    sys.path.insert(0,str(scripts))
    try:
        supply = load('ynx_tor_presign_packager_supply',scripts/'privacy_backend_supply.py')
        values = supply.read_supply('tor',Path(directory))
    finally:
        sys.path.pop(0)
    return {k:v[0] for k,v in values.items()}


def stage(original, signed, expectations, output):
    read = reader(); contract = build_contract()
    require(type(expectations) is dict and set(expectations)=={'reviewedTeamIdentifier','executables'},
            'exact-tor-expectations-required')
    team = expectations['reviewedTeamIdentifier']
    require(type(team) is str and re.fullmatch('[A-Z0-9]{10}',team) is not None,'exact-tor-team-required')
    entries = expectations['executables']
    require(type(entries) is dict and set(entries)=={'arti','lyrebird'},'exact-tor-pair-required')
    for value in entries.values():
        require(type(value) is dict and set(value)=={'identifier','signedSHA256'}
                and type(value['identifier']) is str and re.fullmatch('[A-Za-z0-9_.-]{1,200}',value['identifier']) is not None
                and type(value['signedSHA256']) is str and re.fullmatch('[a-f0-9]{64}',value['signedSHA256']) is not None,
                'exact-tor-postsign-pin-and-identifier-required')
    before = original_supply(original,contract)
    afters, identities, projections = {}, {}, {}
    evidence = output/'evidence'; evidence.mkdir(mode=0o700)
    for name in ('arti','lyrebird'):
        after = read.read_executable(Path(signed)/name)
        require(read.digest(after)==entries[name]['signedSHA256'],'tor-postsign-byte-mismatch')
        require(read.digest(before[name])==read.ORIGINALS[name][1],'tor-presign-byte-mismatch')
        projection = read.payload_projection(before[name])
        require(read.payload_projection(after)==projection,'tor-executable-payload-changed')
        ev = evidence/name; ev.mkdir(mode=0o700)
        with tempfile.TemporaryDirectory(prefix='verified-bytes-',dir=ev) as temporary:
            snapshot = Path(temporary)/name; snapshot.write_bytes(after); snapshot.chmod(0o500)
            identity = verify_signature(snapshot,team,entries[name]['identifier'],ev,contract)
            require(read.read_executable(snapshot)==after,'tor-verification-snapshot-changed')
        require(identity['teamIdentifier']==team and identity['identifier']==entries[name]['identifier']
                and identity['developerIDApplicationVerified'] is True and identity['hardenedRuntime'] is True
                and identity['secureTimestampPresent'] is True,'tor-verification-summary-mismatch')
        afters[name]=after; identities[name]=identity; projections[name]=read.digest(projection)
    require(original_supply(original,contract)==before
            and all(read.read_executable(Path(signed)/name)==value for name,value in afters.items()),
            'tor-input-changed-before-staging')
    manifest = contract.original_contract()
    manifest.update(schema='ynx-bundled-tor-signed-v2', artiSHA256=read.digest(afters['arti']),
        lyrebirdSHA256=read.digest(afters['lyrebird']),preSignArtiSHA256=contract.ORIGINAL_ARTI,
        preSignLyrebirdSHA256=contract.ORIGINAL_PT,signingTeamIdentifier=team,
        noticeCoverageSHA256=read.digest(before['LICENSES/NOTICE-COVERAGE-v1.txt']))
    for name in ('arti','lyrebird'):
        manifest[name+'Identifier']=identities[name]['identifier']; manifest[name+'CDHash']=identities[name]['codeDirectoryHash']
        manifest[name+'ProjectionSHA256']=projections[name]
    raw = contract.encoded(manifest); contract.read_contract(raw)
    values = dict(before); values.update(afters); values['manifest.json']=raw
    # All published paths live under one fresh transaction root. The single
    # rename publishes resources and matching compile sources together.
    require(not (output/'candidate').exists() and not (output/'candidate').is_symlink(),'tor-output-already-exists')
    with tempfile.TemporaryDirectory(prefix='.stage-',dir=output) as temporary:
        transaction = Path(temporary)/'candidate'; transaction.mkdir(mode=0o700)
        resources = transaction/'resources'; resources.mkdir(mode=0o700)
        for relative, content in values.items():
            target=resources/relative; target.parent.mkdir(parents=True,exist_ok=True)
            target.write_bytes(content);target.chmod(0o500 if relative in afters else 0o400)
        source_review=contract.export_sources(transaction/'source-review',raw)
        receipt=dict(schema='YNX_TOR_SIGNED_COMPILE_SUPPLY_V2',status='STAGED_FOR_ORIGINAL_OWNER_REVIEW',
            resourcesSHA256={k:read.digest(v) for k,v in values.items()},sourceReview=source_review,
            codeSignatures=identities,sourceContractSHA256=read.digest(raw),originalManifestSHA256=contract.ORIGINAL_MANIFEST_SHA256,
            runtimePinsUpdated=False,runtimeExecuted=False,platformAdmission='NOT_ASSESSED',qualification='NOT_GRANTED')
        for relative,content in values.items():
            require(read.read_executable(resources/relative,maximum=64_000_000 if relative in afters else 2_000_000,
                require_executable=relative in afters)==content,'tor-staged-resource-changed')
        (transaction/'RECEIPT.json').write_bytes(contract.encoded(receipt))
        # Caller output is private/fresh; fail if a candidate appeared meanwhile.
        require(not (output/'candidate').exists() and not (output/'candidate').is_symlink(),'tor-output-already-exists')
        transaction.rename(output/'candidate')
    return receipt


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--original-supply',type=Path,required=True)
    parser.add_argument('--signed-pair',type=Path,required=True)
    parser.add_argument('--expectations',type=Path,required=True)
    parser.add_argument('--output',type=Path,required=True)
    args=parser.parse_args();output=args.output.absolute()
    require(output.parent.resolve(strict=True)==output.parent and not output.exists() and not output.is_symlink(),'fresh-canonical-output-required')
    output.mkdir(mode=0o700)
    try:
        read=reader();raw=read.read_executable(args.expectations,maximum=16384,require_executable=False)
        def unique(items):
            value=dict(items);require(len(value)==len(items),'duplicate-tor-expectation');return value
        expectation=json.loads(raw,object_pairs_hook=unique)
        result=stage(args.original_supply,args.signed_pair,expectation,output);code=0
    except (ValueError,TypeError,KeyError,OSError) as error:
        reason=str(error) if type(error) is ValueError and re.fullmatch('[a-z0-9-]{1,120}',str(error)) else 'tor-input-or-verification-rejected'
        result=dict(schema='YNX_TOR_SIGNED_COMPILE_SUPPLY_V2',status='REJECTED',firstCause=reason,
                    supplyStaged=False,runtimePinsUpdated=False,runtimeExecuted=False,qualification='NOT_GRANTED');code=2
    (output/'RESULT.json').write_bytes(build_contract().encoded(result))
    print(json.dumps(result,sort_keys=True));return code


if __name__=='__main__':
    raise SystemExit(main())
