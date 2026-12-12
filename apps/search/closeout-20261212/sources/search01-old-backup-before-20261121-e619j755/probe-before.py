#!/usr/bin/env python3
import importlib.util
import json
from pathlib import Path
import os
import subprocess

ROOT=Path('/Users/YNX_ARCHIVE_OWNER/Desktop/YNX Final Worktrees/23-search')
OUT=Path(__file__).resolve().parent
previous=Path('/Volumes/YNX_ARCHIVE_VOLUME/YNX-large-work/coordination-v5-20261031/owners/P05/search01-current06-service-20261121-p8n7bngc/run-local-lifecycle.py')
spec=importlib.util.spec_from_file_location('local_service_support',previous);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
m.ROOT=ROOT;m.OUTPUT=OUT;m.DEPLOYED='local-removal-fix-before-rollback-delta'
service=m.ActualService()
source={'id':'owned-local-a','url':'https://owned-local-sample.example/a','label':'Owned rollback sample','sourceType':'authorized-public','owner':'Local sample author','jurisdiction':'Isolated local task only','authorizationEvidence':'direct-task-owned-local-sample rollback verification','authorizationReviewedAt':m.NOW,'robotsPolicy':'respect','permittedScope':['newly authored local QA text'],'termsUrl':'https://owned-local-sample.example/terms','permittedUse':'index-snippet-link','storageRight':True,'snippetRight':True,'aiRetrievalRight':False,'retentionDays':1,'languages':['en'],'freshnessSloSeconds':60,'maxRequestsPerMinute':30,'backoffSeconds':30,'allowedDataClasses':['public-docs'],'defaultDataClass':'public-docs','removalUrl':'https://owned-local-sample.example/removal','correctionUrl':'https://owned-local-sample.example/correction'}

def cli(name,action,*options):
 result=subprocess.run([m.NODE,str(ROOT/'apps/search/scripts/recovery.mjs'),action,*map(str,options)],cwd=ROOT,env={'PATH':os.environ.get('PATH','/usr/bin:/bin')},capture_output=True,text=True,timeout=15)
 value={'exit':result.returncode,'stdout':result.stdout,'stderr':result.stderr};m.write(name+'.json',value)
 assert result.returncode==0,(name,result.stderr)
 return json.loads(result.stdout)

try:
 service.start('register')
 service.request('register','POST','/api/sources',source,True,201)
 service.stop()
 code="import {SearchStore} from %s;await new SearchStore(process.argv[1]).indexDocument('owned-local-a',{url:'https://owned-local-sample.example/a',title:'Amberrollback own sample',text:'Amberrollback is authored innocuous local text used solely for this recovery verification.'});"
 ingest=subprocess.run([m.NODE,'--input-type=module','-e',code%json.dumps((ROOT/'apps/search/src/store.js').as_uri()),str(service.data)],cwd=ROOT,env={'PATH':os.environ.get('PATH','/usr/bin:/bin')},capture_output=True,text=True,timeout=10)
 assert ingest.returncode==0,ingest.stderr
 backup=cli('old-backup','backup','--source',service.data,'--bundle',OUT/'backup-before-removal')
 original_path=service.data
 service.start('approve-after-backup')
 item=service.request('submit','POST','/api/removal',{'sourceUrl':source['url'],'reason':'The owned local sample must remain withdrawn after recovery'},expected=201)['case']
 service.request('approve','POST','/api/admin/cases/'+item['id']+'/decision',{'status':'removed','note':'Approved local sample removal'},True)
 assert service.request('latest-authority-query','GET','/api/search?q=amberrollback')['total']==0
 service.stop()
 observations=[]
 for action in ['restore','reindex']:
  destination=OUT/(action+'-old-snapshot.json')
  cli(action+'-old-backup',action,'--manifest',backup['manifestPath'],'--destination',destination)
  service.data=destination
  service.start(action+'-runtime')
  query=service.request(action+'-query','GET','/api/search?q=amberrollback')
  observations.append({'action':action,'runtimeHits':query['total'],'latestOriginalStillWithdrawn':True})
  assert query['total']==1,'expected current product defect not reproduced'
  service.stop()
 service.data=original_path
 result={'status':'CONFIRMED_OLD_BACKUP_RESURRECTION','observations':observations,'sourceAuthority':str(original_path),
  'normalEntry':'actual recovery CLI restore/reindex and original HTTP service','originalLatestIndexUntouched':True,
  'sourceScope':'only authored local samples; no external or public rights','publicWrites':0}
 m.write('RESULT.json',result);print(json.dumps(result,indent=2))
finally:
 service.stop();m.write('PROCESSES.json',service.runs)
