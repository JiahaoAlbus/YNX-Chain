#!/usr/bin/env python3
"""Bounded HTTPS/download checks on one QA SOCKS route. Never retries, changes exit, or bypasses TLS."""
import argparse
import concurrent.futures
import hashlib
from html.parser import HTMLParser
import ipaddress
import json
from pathlib import Path
import re
import subprocess


class Content(HTMLParser):
    def __init__(self):
        super().__init__(); self.challenge=False; self.results=0; self.title=''; self.in_title=False
    def handle_starttag(self,tag,attrs):
        a=dict(attrs)
        if tag=='title': self.in_title=True
        if tag=='form' and ('anomaly.js' in a.get('action','') or a.get('id')=='challenge-form'):self.challenge=True
        if tag=='a' and ('result__a' in a.get('class','').split() or a.get('data-testid')=='result-title-a'):self.results+=1
    def handle_endtag(self,tag):
        if tag=='title':self.in_title=False
    def handle_data(self,text):
        if self.in_title:self.title+=text


def classification(body, mime=''):
    p=Content();p.feed(body)
    # A script reference, page title, or HTTP202 alone never proves results were rendered.
    return {'title':p.title.strip()[:200],'captcha':p.challenge,'resultLinks':p.results,
            'pageState':'captcha' if p.challenge else 'results_visible' if p.results else 'no_results_observed'}


def request(output, port, pair):
    name,url=pair;part=output/(name+'.part');headers=output/(name+'-headers.txt')
    command=['/usr/bin/curl','--proxy','socks5h://127.0.0.1:'+str(port),'--noproxy','','--proto','=https','--proto-redir','=https',
             '--location','--max-redirs','3','--connect-timeout','90','--max-time','120','--max-filesize','1048576',
             '--dump-header',str(headers),'--output',str(part),'--write-out','%{json}',url]
    result=subprocess.run(command,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
    (output/(name+'-stderr.log')).write_text(result.stderr)
    metrics=json.loads(result.stdout) if result.stdout.startswith('{') else {}
    body=part.read_bytes() if part.exists() else b''
    row={'name':name,'url':url,'curlExit':result.returncode,'http':metrics.get('response_code'),
         'tlsVerify':metrics.get('ssl_verify_result'),'proxyUsed':metrics.get('proxy_used'),'remoteIP':metrics.get('remote_ip'),
         'elapsed':metrics.get('time_total'),'bytes':len(body),'sha256':hashlib.sha256(body).hexdigest(),
         'transportSuccess':result.returncode==0 and metrics.get('ssl_verify_result')==0 and metrics.get('proxy_used')==1 and metrics.get('remote_ip')=='127.0.0.1',
         'success':result.returncode==0 and metrics.get('ssl_verify_result')==0 and metrics.get('proxy_used')==1 and metrics.get('remote_ip')=='127.0.0.1' and metrics.get('response_code')==200}
    if name.startswith('ddg'):row.update(classification(body.decode('utf-8',errors='replace')))
    if name=='exit' and row['success']:
        try:
            data=json.loads(body);row['observedExitIP']=str(ipaddress.ip_address(data['IP']));row['serverReportsTor']=data.get('IsTor')
        except (ValueError,KeyError):row['success']=False;row['error']='No valid exit IP in response'
    if name=='rfc1928' and row['success']:
        if b'RFC 1928' not in body or b'SOCKS' not in body:row['success']=False;row['error']='Not requested RFC body'
        else:
            final=output/'rfc1928.txt'
            # output is exclusive, and completed bytes are only published after TLS/status/body checks.
            part.rename(final);row['downloadReadbackSHA256']=hashlib.sha256(final.read_bytes()).hexdigest();row['completedDownload']=True
    (output/(name+'-result.json')).write_text(json.dumps(row,indent=2)+'\n');return row


def main(args):
    args.output.mkdir(parents=True,exist_ok=False)
    pairs=[('ordinary','https://example.com/'),('exit','https://check.torproject.org/api/ip'),
           ('ddg-html','https://html.duckduckgo.com/html/?q=YNX%20browser%20privacy'),('rfc1928','https://www.rfc-editor.org/rfc/rfc1928.txt')]
    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        futures=[pool.submit(request,args.output,args.port,pair) for pair in pairs]
        rows=[]
        for future in concurrent.futures.as_completed(futures):
            row=future.result();rows.append(row);print(json.dumps(row),flush=True)
    (args.output/'result.json').write_text(json.dumps({'class':'independent Nym HTTPS/download diagnostics only; not Native/private-window acceptance','requests':rows},indent=2)+'\n')


if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--output',type=Path,required=True);p.add_argument('--port',type=int,default=1088)
    a=p.parse_args()
    if not 1<=a.port<=65535:p.error('invalid loopback proxy port')
    main(a)
