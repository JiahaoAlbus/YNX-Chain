#!/usr/bin/env python3
"""Snapshot only fixed public source/API inputs before the original owner edits its fork."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import tarfile

def sha(bytes_):
    return hashlib.sha256(bytes_).hexdigest()

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source',required=True,type=Path)
    parser.add_argument('--cargo-home',required=True,type=Path)
    parser.add_argument('--overlay-pin',required=True,type=Path)
    parser.add_argument('--output',required=True,type=Path)
    args=parser.parse_args()
    assert args.output.is_absolute() and not args.output.exists()
    args.output.mkdir(mode=0o700)
    lock=(args.source/'Cargo.lock').read_bytes()
    assert sha(lock)=='467c16dec695795084b23a28d76411b3955f993fb9cf17965ee5825faacfa695'
    pin=json.loads(args.overlay_pin.read_text())
    overlay={name:{'expected':value['after'],'actual':sha((args.source/name).read_bytes())} for name,value in pin['files'].items()}
    assert len(overlay)==11 and all(x['expected']==x['actual'] for x in overlay.values())
    selected=['common/client-libs/gateway-client/src/client/config.rs','common/client-libs/gateway-client/src/client/mod.rs','common/client-libs/gateway-client/src/client/websockets.rs','common/client-core/src/init/websockets.rs','common/client-core/src/init/helpers.rs','common/client-core/src/client/base_client/mod.rs','common/client-core/src/client/base_client/non_wasm_helpers.rs','common/http-api-client/src/lib.rs','common/http-api-client/src/tls.rs','common/http-api-client/src/fronted.rs','common/network-defaults/src/mainnet.rs','common/topology/src/node.rs','common/socks5-client-core/src/socks/client.rs','common/socks5-client-core/src/socks/request.rs','common/client-libs/validator-client/src/client.rs']
    files={}
    for name in selected:
        data=(args.source/name).read_bytes(); path=args.output/'nym-source'/name;path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(data);files[name]=sha(data)
    crate_files={'tokio':('1.53.1',['src/net/addr.rs','src/net/tcp/stream.rs']), 'tokio-tungstenite':('0.30.0',['src/connect.rs','src/tls.rs']), 'reqwest':('0.13.4',['src/async_impl/client.rs','src/dns/resolve.rs'])}
    crates={}
    for name,(version,paths) in crate_files.items():
        block=next(x for x in lock.decode().split('[[package]]') if f'name = "{name}"\nversion = "{version}"' in x)
        checksum=re.search(r'checksum = "([a-f0-9]{64})"',block).group(1)
        archive=next((args.cargo_home/'registry/cache').glob('*/'+name+'-'+version+'.crate'))
        assert sha(archive.read_bytes())==checksum
        source=next((args.cargo_home/'registry/src').glob('*/'+name+'-'+version))
        checks={}
        with tarfile.open(archive) as tar:
            for relative in paths:
                data=(source/relative).read_bytes();assert tar.extractfile(name+'-'+version+'/'+relative).read()==data
                path=args.output/'crates'/name/relative;path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(data);checks[relative]=sha(data)
        crates[name]={'version':version,'crateSHA256':checksum,'selectedSourceMatchesLockedCrate':checks}
    # Expired historical public directory documents may be inspected as schema only. This
    # evidence deliberately supplies no current runtime network authorization.
    receipt={'schema':'P05_NYM_DNS_CALLEE_SOURCE_EVIDENCE_V1','nymBase':pin['baseCommit'],'nymClass':pin['class'],'lockSHA256':sha(lock),'overlayPinSHA256':sha(args.overlay_pin.read_bytes()),'overlay11':overlay,'selectedSourceSnapshotSHA256':files,'officialCrates':crates,'currentTopologyAuthorizationSupplied':False,'vendorBuiltOrRun':False}
    (args.output/'receipt.json').write_text(json.dumps(receipt,indent=2)+'\n')
    print(json.dumps({'receipt':str(args.output/'receipt.json'),'fixed11OverlayMatches':True,'cratesMatchOriginalLockedArchives':True}))

if __name__=='__main__':main()
