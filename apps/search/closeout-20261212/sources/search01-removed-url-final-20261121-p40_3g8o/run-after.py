#!/usr/bin/env python3
"""Current real Search HTTP/Store removal regression, local owned samples only."""
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import os

ROOT = Path('/Users/YNX_ARCHIVE_OWNER/Desktop/YNX Final Worktrees/23-search')
OUT = Path(__file__).resolve().parent
support = Path('/Volumes/YNX_ARCHIVE_VOLUME/YNX-large-work/coordination-v5-20261031/owners/P05/search01-current06-service-20261121-p8n7bngc/run-local-lifecycle.py')
spec = importlib.util.spec_from_file_location('previous_local_http_lifecycle', support)
module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
module.ROOT = ROOT; module.OUTPUT = OUT
module.DEPLOYED = '42a53b5998ef18e0c7de55ca02116ae6b744ec98-local-removal-delta'


def worker(name, documents, *, expected_rejections=False):
    input_path = module.write(name + '-input.json', documents)
    code = '''
import {SearchStore} from %s;import {readFile} from 'node:fs/promises';
const store=new SearchStore(process.argv[2]);const results=[];
for(const item of JSON.parse(await readFile(process.argv[1],'utf8'))){
try{const doc=await store.indexDocument(item.sourceId,item.document);results.push({indexed:true,url:doc.url,receipt:doc.indexReceipt.digest});}
catch(error){results.push({indexed:false,code:error.code,status:error.status});}
}console.log(JSON.stringify({pid:process.pid,results}));
'''
    result = subprocess.run([module.NODE, '--input-type=module', '-e', code % json.dumps((ROOT/'apps/search/src/store.js').as_uri()),
        str(input_path), str(service.data)], cwd=ROOT, env={'PATH':os.environ.get('PATH','/usr/bin:/bin')},
        capture_output=True, text=True, timeout=10)
    value = json.loads(result.stdout)
    module.write(name + '.json', {'actualExit':result.returncode, 'response':value, 'stderr':result.stderr})
    assert result.returncode == 0
    assert all(item['indexed'] is not expected_rejections for item in value['results'])
    if expected_rejections:
        assert all(item['code']=='SEARCH_DOCUMENT_REMOVED' and item['status']==409 for item in value['results'])
    return value['pid']


def registration(suffix, **extra):
    base='https://owned-local-sample.example'
    return {'id':'owned-local-'+suffix, 'url':base+'/qa-index/'+suffix, 'label':'Owned local sample '+suffix,
        'sourceType':'authorized-public','owner':'Local QA sample author', 'jurisdiction':'Isolated local task only',
        'authorizationEvidence':'direct-task-authorized own local samples; no production or third-party rights',
        'authorizationReviewedAt':module.NOW, 'robotsPolicy':'respect', 'permittedScope':['newly authored harmless local QA samples'],
        'termsUrl':base+'/terms','permittedUse':'index-snippet-link','storageRight':True,'snippetRight':True,'aiRetrievalRight':False,
        'retentionDays':1,'languages':['en'],'freshnessSloSeconds':60,'maxRequestsPerMinute':30,'backoffSeconds':30,
        'allowedDataClasses':['public-docs'],'defaultDataClass':'public-docs','removalUrl':base+'/removal','correctionUrl':base+'/correction',**extra}


service=module.ActualService()
failure=None
workers=[]
try:
    assert not service.data.exists()
    module.write('LOCAL-SCOPE.json', {'instruction':'User requested current local owned corpus index/removal/reindex/restart verification and repair; public service changes prohibited',
        'scope':'newly authored nonsensitive local samples only', 'publicAuthority':False, 'externalCrawling':False})
    service.start('initial-registration')
    for suffix in ['a','b']:
        service.request('register-'+suffix,'POST','/api/sources',registration(suffix),True,201)
    service.stop()
    docs=[{'sourceId':'owned-local-'+suffix,'document':{'url':registration(suffix)['url'],
        'title':token+' local sample','text':token+' is harmless authored local sample text to check selective durable removal.',
        'dataClass':'public-docs','language':'en','contentType':'text/plain'}} for suffix,token in [('a','Amberorchid'),('b','Cobaltanchor')]]
    workers.append(worker('initial-ingestion',docs))
    service.start('normal-query-and-removal')
    assert service.request('before-query-a','GET','/api/search?q=amberorchid')['total']==1
    assert service.request('before-query-b','GET','/api/search?q=cobaltanchor')['total']==1
    item=service.request('removal-submit','POST','/api/removal',{'sourceUrl':'HTTPS://OWNED-LOCAL-SAMPLE.EXAMPLE.:443/qa-index/%61#section',
        'reason':'The owner of this local sample requests its durable removal'},expected=201)['case']
    assert item['sourceUrl']==docs[0]['document']['url']
    assert service.request('submitted-still-present','GET','/api/search?q=amberorchid')['total']==1
    path='/api/admin/cases/'+item['id']+'/decision'
    decision={'status':'removed','note':'Approved only for the exact owned local sample','actor':'owned-local-task-operator'}
    service.request('unauth-decision-denied','POST',path,decision,False,401)
    service.request('approved-removal','POST',path,decision,True,200)
    assert service.request('removed-query','GET','/api/search?q=amberorchid')['total']==0
    service.request('removed-url-index-route','POST','/api/sources/owned-local-a/index',{},True,409)
    service.request('removed-url-repeat-during-backoff','POST','/api/sources/owned-local-a/index',{},True,409)
    same=registration('a',id='same-origin-new-source',url='https://OWNED-LOCAL-SAMPLE.EXAMPLE.:443/qa-index/%61')
    service.request('same-origin-re-register','POST','/api/sources',same,True,201)
    service.request('same-origin-recrawl-route','POST','/api/sources/same-origin-new-source/index',{},True,409)
    status=service.request('counts-after-denied-recrawl','GET','/api/index/status')
    assert status['documentCount']==1
    assert {source['id']:source['documentCount'] for source in status['sources']}=={'owned-local-a':0,'owned-local-b':1,'same-origin-new-source':0}
    service.stop()
    aliases=[docs[0]['document']['url'],'https://owned-local-sample.example/qa-index/%61#fragment',
        'https://OWNED-LOCAL-SAMPLE.EXAMPLE.:443/qa-index/a']
    workers.append(worker('reindex-after-approval',[{**docs[0],'document':{**docs[0]['document'],'url':url}} for url in aliases],expected_rejections=True))
    service.start('cold-readback-after-reindex-attempts')
    assert service.request('cold-removed-query','GET','/api/search?q=amberorchid')['total']==0
    assert service.request('cold-retained-control','GET','/api/search?q=cobaltanchor')['total']==1
    case=service.request('cold-case','GET','/api/cases/'+item['id'])['case']
    assert [event['event'] for event in case['audit']]==['submitted','removed']
    final=service.request('cold-status','GET','/api/index/status')
    assert final['documentCount']==1
    assert {source['id']:source['documentCount'] for source in final['sources']}=={'owned-local-a':0,'owned-local-b':1,'same-origin-new-source':0}
except Exception as error:
    failure=type(error).__name__+': '+str(error)
    raise
finally:
    service.stop()
    module.write('PROCESSES.json',service.runs)
    source_paths=['apps/search/src/store.js','apps/search/src/crawler.js','apps/search/src/recovery.js','apps/search/test/removal-persistence.test.js','apps/search/README.md']
    hashes={path:hashlib.sha256((ROOT/path).read_bytes()).hexdigest() for path in source_paths}
    module.write('SOURCE-SHA256.json',hashes)
    result={'schema':'P05_SEARCH01_APPROVED_REMOVAL_REINDEX_DELTA_V1','status':'PASS_LOCAL_PRODUCT_DELTA' if failure is None else 'FAIL',
        'firstCause':failure,'sameOriginRecrawlHTTP':409,'knownRemovedIndexHTTP':409,'unapprovedDecisionHTTP':401,
        'directProductionIndexAliasAttempts':3,'coldRemovedHits':0,'coldControlHits':1,
        'documentCount':1,'perSourceCounts':{'owned-local-a':0,'owned-local-b':1,'same-origin-new-source':0},
        'processes':service.runs,'ingestionWorkerPIDs':workers,'sourceSHA256':hashes,
        'scope':'newly authored owned local samples; original current Store and HTTP routes; no direct database edits',
        'externalCrawlerQualification':'Known removed URLs rejected before outbound checks; no external source fetch or DNS bypass used',
        'liveAuthorizedCorpus':'NOT_SUPPLIED','publicServiceWrites':0,'GUI':'NOT_RUN'}
    module.write('RESULT.json',result)
    print(json.dumps({'status':result['status'],'firstCause':failure,'serverPIDs':[run['pid'] for run in service.runs],
        'knownRemovedAndSameOriginIndexHTTP':409,'coldRemovedHits':0,'coldControlHits':1,'perSourceCounts':result['perSourceCounts']},indent=2))
