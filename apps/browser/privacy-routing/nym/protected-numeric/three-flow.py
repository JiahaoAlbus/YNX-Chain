#!/usr/bin/env python3
import argparse,concurrent.futures,importlib.util,json
from pathlib import Path
p=argparse.ArgumentParser();p.add_argument('--port',type=int,required=True);p.add_argument('--out',type=Path,required=True);p.add_argument('--rfc-only',action='store_true');a=p.parse_args();a.out.mkdir(mode=0o700,exist_ok=False)
source=Path(__file__).resolve().parents[1]/'https_backend_flow.py';s=importlib.util.spec_from_file_location('existing_https',source);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
pairs=[('ordinary','https://example.com/'),('rfc1928','https://www.rfc-editor.org/rfc/rfc1928.txt'),('ddg-html','https://html.duckduckgo.com/html/?q=YNX%20browser%20privacy')]
if a.rfc_only:pairs=[pairs[1]]
with concurrent.futures.ThreadPoolExecutor(len(pairs)) as pool:
 futures=[pool.submit(m.request,a.out,a.port,pair) for pair in pairs];rows=[]
 for f in concurrent.futures.as_completed(futures):r=f.result();rows.append(r);print(json.dumps(r),flush=True)
(a.out/'result.json').write_text(json.dumps({'class':'RFC-only successor HTTPS once over strict Nym SOCKS5h; no Native/NE claim' if a.rfc_only else 'three public HTTPS requests once over original strict Nym SOCKS5h; no Native/NE claim','selectionCount':1,'captchaInteraction':False,'requests':rows},indent=2)+'\n')
