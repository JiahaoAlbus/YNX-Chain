"""Isolated PostgreSQL 16 with Docker by default or an explicit private macOS build."""
from pathlib import Path
from hashlib import sha256
import json
import os
import subprocess
import sys
import time

local_bin = None
if sys.argv[1:2] == ['--local-pg-bin']:
    local_bin = Path(sys.argv[2])
    del sys.argv[1:3]
fresh = sys.argv[-1]=='--fresh-processes'
offline = sys.argv[-1]=='--offline'
receiver = sys.argv[-1]=='--receiver'
src, auth, schema, out, sdk = map(Path, sys.argv[1:-1] if receiver or offline or fresh else sys.argv[1:])
here = Path(__file__).resolve().parent
def pin(path, expected):
    if sha256(path.read_bytes()).hexdigest() != expected:
        raise ValueError(path)
pin(schema, '71dfb0dfee289f78aed6b3f6ff76ce3ab54d8a459dcbdea5234e62e1a3df436d')
package = 'internal/developerauthority'
files = {}
for name, digest in [
    ('deployment_v2_publisher_install.go', '27f5661c0a91f50857c1fbc36a81430e5dc0637c3c71dcbf5623455be8fae677'),
    ('deployment_v2_publisher_install_test.go', '1293c4865245333083ee3948a8146253cf7b5e010b0f6a11ccbf34b3f8f7bfc8')]:
    path = auth/package/name
    pin(path,digest)
    files[str(src/package/name)] = str(path)
for name in ['review_intake.go','review_files.go','review_files_test.go','review_common.go','publisher_host.go','publisher_host_test.go','publisher_review.go','publisher_review_test.go','installer_review.go','installer_review_test.go']:
    files[str(src/package/name)] = str(here/name)
if receiver:
    fence_sql = sdk.parent/'r5-store/installer_fence.sql'
    pin(fence_sql,'c5bc38a767240abbf1c37245619a5a012ad504ef587f5b407a31ab7e17f10ecd')
    files[str(src/package/'fence_recovery_test.go')]=str(here/'receiver/fence_recovery_test.go')
    files[str(src/package/'receiver_test.go')]=str(here/'receiver/receiver_test.go')
overlay = out/'overlay.json'
overlay.write_text(json.dumps({'Replace':files},indent=2))
tags = 'cloud_auth_v2,cloud_http_v5,cloud_auth_finite_get,cloud_link_finite_get,securelink_openssl,securelink_reviewed_server_tls,ide_ledger_custodian,ide_publisher_review,ide_installer_review,ide_review_intake'
if receiver:
    tags+=',ide_installer_receiver,ide_reservation_reader'
def run(*args, **kw):
    return subprocess.run(args,check=kw.pop("check",True),cwd=src,**kw)
def output(*args):
    return run(*args,stdout=subprocess.PIPE,text=True).stdout.strip()
exe = out/'review.test'
for item, digest in [
    ('registration.cpp','79f2444498d245b41beb18f66db86f0dc522c6f6995bdf7aa874f6800e54e017'),
    ('decision.hpp','02c479bddebfae580560d93963d074ac087ed1df095cf4e1b22e390fbf15b227'),
    ('protected-host.hpp','5b8dfa3bf8cde220fc98f3d19b03926d40a7cf4db00996d78cac2b094d584fb6'),
    ('registration.hpp','1a79be1b4d34aac0752cca3ecdc0152b14d1e988e4861947f0c42b284fe7299b'),
    ('reservation.hpp','9889f1dcfddb6d21010fa255f57da8edab414ad439501d5762ae87b907031501')]:
    pin(sdk/item,digest)
run('/usr/bin/clang++','-std=c++17','-Wall','-Wextra','-Werror','-I',sdk,
    here/'qa/frame.cpp',sdk/'registration.cpp','-o',out/'frame')
os.environ['YNX_REVIEW_SDK_FRAME']=output(out/'frame')
run('go','test','-c','-mod=readonly','-p','2','-race','-overlay',overlay,'-tags',tags,'-o',exe,'./'+package)
os.environ['YNX_REVIEW_QA_DIR']=str(out)
if not receiver: run(exe,'-test.v','-test.run','^(TestFirstDecisionSignatures|TestSDKFrame|TestPublisherHost|TestHeldDecisions)$')

if offline: sys.exit(0)
local = None
if local_bin is not None:
    from qa_local_pg import LocalReviewPG
    local = LocalReviewPG(local_bin, out)
    cid = local.id
    sql = local.sql
    ready = local.initialize
else:
    if not output('docker','context','inspect','--format','{{.Endpoints.docker.Host}}').startswith('unix://') or any(os.getenv(k) for k in ['DOCKER_HOST','DOCKER_CONTEXT']):
        raise RuntimeError('local Docker context required')
    cid = output('docker','run','--pull=never','--network','none','--label','ynx.cloud.review=isolated-public-r3',
                 '-d','-e','POSTGRES_HOST_AUTH_METHOD=trust','postgres:16-alpine')
    def sql(db,stmt):
        return output('docker','exec',cid,'psql','-XAtq','-v','ON_ERROR_STOP=1','-U','postgres','-d',db,'-c',stmt)
    def ready():
        for _ in range(60):
            if not run('docker','exec',cid,'pg_isready','-h','127.0.0.1','-U','postgres',stdout=subprocess.DEVNULL,check=False).returncode:
                return
            time.sleep(0.5)
        raise RuntimeError('isolated postgres not ready')
def qa_env():
    env = {**os.environ, 'YNX_REVIEW_QA_CONTAINER': cid}
    if local:
        env['YNX_REVIEW_QA_NATIVE_PID'] = str(local.server.pid)
    return env

def exercise(phase):
    print(phase,flush=True)
    if phase != 'insert':
        run(exe,'-test.v','-test.run','^TestColdInstallPairPG$','-test.timeout','45s',
            env={**qa_env(), 'YNX_REVIEW_QA_PHASE':phase})
    run(exe,'-test.v','-test.run','^TestFirstDecisionPG$','-test.timeout','60s',env={
        **qa_env(),'YNX_REVIEW_QA_PHASE':phase})
try:
    ready()
    print(sql('postgres','SHOW server_version'))
    for name in ('public_review','public_ledger'):
        sql('postgres','CREATE DATABASE '+name)
    sql('public_ledger',schema.read_text().replace('auth_public_writer','public_writer'))
    sql('public_review',"""CREATE ROLE public_reader LOGIN;
        ALTER ROLE public_reader SET default_transaction_read_only=on;
        """ + (here/'review.sql').read_text() + """
        """ + (here/'review_intake.sql').read_text() + """
        CREATE ROLE public_intake LOGIN;
        CREATE ROLE public_observer LOGIN;
        ALTER ROLE public_observer SET default_transaction_read_only=on;
        GRANT USAGE ON SCHEMA ynx_review TO public_reader,public_intake,public_observer;
        GRANT SELECT ON ynx_review.first_publisher_current,ynx_review.received,ynx_review.authority,
          ynx_review.withdrawn_decision,ynx_review.withdrawn_authority TO public_intake,public_observer;
        GRANT INSERT ON ynx_review.decision,ynx_review.received TO public_intake;
        GRANT SELECT ON ynx_review.first_publisher_current,ynx_review.first_publisher_lease,ynx_review.received TO public_reader;""")
    if receiver:
        sql('postgres','CREATE DATABASE public_fence')
        sql('public_fence','CREATE ROLE ynx_e11_spend LOGIN; CREATE ROLE ynx_e11_read LOGIN; ALTER ROLE ynx_e11_read SET default_transaction_read_only=on')
        sql('public_fence',fence_sql.read_text())
        run(exe,'-test.v','-test.run','^TestHeldInstallerPG$','-test.timeout','60s',
            env={**qa_env(), 'YNX_REVIEW_QA_PHASE':'retain-pair'})
        def fence_phase(phase, expected):
            proc = run(exe,'-test.v','-test.run','^TestSpendCrashPG$','-test.timeout','45s',
                       env={**qa_env(),'YNX_REVIEW_QA_PHASE':phase},check=False)
            if proc.returncode != expected:
                raise RuntimeError((phase,proc.returncode))
        fence_phase('spend-exit',71)
        query = 'SELECT count(*), count(*) FILTER (WHERE spent) FROM ONLY ynx_e11.original_slot'
        if sql('public_fence',query) != '1|1':
            raise RuntimeError('missing committed spend')
        sql('public_fence','REVOKE UPDATE(spent) ON ynx_e11.original_slot FROM ynx_e11_spend; ALTER ROLE ynx_e11_spend NOLOGIN')
        sql('public_review','REVOKE INSERT ON ynx_review.decision,ynx_review.received FROM public_intake')
        if local:
            local.restart()
        else:
            run('docker','restart',cid)
            ready()
        run(exe,'-test.v','-test.run','^TestColdInstallPairPG$','-test.timeout','45s',
            env={**qa_env(),'YNX_REVIEW_QA_PHASE':'observe'})
        fence_phase('recover',0)
        if sql('public_fence',query) != '1|1':
            raise RuntimeError('unexpected spend after recovery')
        print('R5 single committed spend after exit 71 and restart, recovery UNKNOWN, writer disabled')
        if sql('public_ledger','SELECT count(*) FROM public.auth_ide_publisher_attempts')!='0':
            raise RuntimeError('unexpected ledger attempt')
        sys.exit(0)
    run(exe,'-test.v','-test.run','^TestInstallDecisionsPG$',env={**qa_env(), 'YNX_REVIEW_QA_PHASE':'retain-pair'})
    exercise('insert')
    receipts = 'SELECT operation_sha256,purpose,decision_sha256 FROM ynx_review.received ORDER BY purpose'
    original_receipts = sql('public_review',receipts)
    if len(original_receipts.splitlines()) != 3:
        raise RuntimeError('review receipts')
    sql('public_review','REVOKE INSERT ON ynx_review.decision,ynx_review.received FROM public_intake')
    sql('public_ledger',"""REVOKE INSERT ON public.auth_ide_deployment_v2_registered_currents FROM public_writer;
      REVOKE INSERT,UPDATE(phase) ON public.auth_ide_publisher_attempts FROM public_writer;
      ALTER ROLE public_writer SET default_transaction_read_only=on;""")
    if not fresh:
        if local:
            local.restart()
        else:
            run('docker','restart',cid)
            ready()
    else:
        print('Fresh clients only, database process retained',flush=True)
    exercise('observe')
    sql('public_review',"UPDATE ynx_review.authority SET current_height=current_height+1")
    exercise('observe')
    sql('public_review',"CREATE TABLE public.qa_restore AS SELECT authority_ref,policy_revision,pk_b FROM ynx_review.authority")
    sql('public_review',"UPDATE ynx_review.authority SET pk_b=decode(repeat('00',64),'hex')")
    exercise('changed')
    sql('public_review','UPDATE ynx_review.authority a SET pk_b=r.pk_b FROM public.qa_restore r WHERE (a.authority_ref,a.policy_revision)=(r.authority_ref,r.policy_revision)')
    exercise('observe')
    sql('public_review','INSERT INTO ynx_review.withdrawn_decision SELECT revocation_ref FROM ynx_review.decision ON CONFLICT DO NOTHING')
    exercise('revoked')
    observed = sql('public_ledger',"""SELECT phase,(SELECT count(*) FROM public.auth_ide_deployment_v2_registered_currents)
        FROM public.auth_ide_publisher_attempts""")
    if observed!='committed|1':
        raise RuntimeError(observed)
    if sql('public_review',receipts) != original_receipts:
        raise RuntimeError('original receipt set changed')
    print('All three original operation and decision bindings unchanged',flush=True)
    print('isolated PUBLIC only',observed)
finally:
    if local:
        local.close()
    else:
        run('docker','stop',cid)
        run('docker','rm','-v',cid)
