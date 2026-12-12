#!/usr/bin/env python3
"""Exact legacy-production HTTP index/search/removal/cold-process lifecycle; loopback only."""
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import threading
import urllib.error
import urllib.request

ROOT = Path('/Users/YNX_ARCHIVE_OWNER/Desktop/YNX Final Worktrees/52-browser-p0')
CURRENT = Path('/Users/YNX_ARCHIVE_OWNER/Desktop/YNX Final Worktrees/23-search')
OUTPUT = Path(__file__).resolve().parent
DEPLOYED = 'a90cfef6bff9f32593f4c9644900081fa08ebce7'
NOW = datetime.now(timezone.utc).isoformat()
NODE = shutil.which('node')
QUERY_A, QUERY_B = 'amberorchid', 'cobaltanchor'
BODIES = {
    '/qa-index/a': b'<!doctype html><title>Owned local amberorchid sample</title><p>Amberorchid is a newly authored harmless local Search lifecycle sample. Its owner permits this isolated index, query and removal exercise only.</p>',
    '/qa-index/b': b'<!doctype html><title>Owned local cobaltanchor control</title><p>Cobaltanchor is a newly authored harmless local control sample. It must remain searchable when the independent document is removed.</p>',
}
ROBOTS = b'User-agent: *\nAllow: /qa-index/\nDisallow: /not-authorized/\n'
ACCESS = []


def write(name, value):
    path = OUTPUT / name
    raw = value if isinstance(value, bytes) else (json.dumps(value, indent=2, sort_keys=True) + '\n').encode()
    with path.open('xb') as handle:
        os.chmod(path, 0o600)
        handle.write(raw)
    return path


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


class SourceFixture(BaseHTTPRequestHandler):
    def do_GET(self):
        ACCESS.append({'path': self.path, 'method': 'GET', 'at': datetime.now(timezone.utc).isoformat()})
        body = ROBOTS if self.path == '/robots.txt' else BODIES.get(self.path)
        if body is None:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header('Content-Type', 'text/plain' if self.path == '/robots.txt' else 'text/html')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


class ActualService:
    def __init__(self):
        self.child = None
        self.runs = []
        self.token = secrets.token_urlsafe(32)  # Ephemeral QA credential, never saved or printed.
        self.data = OUTPUT / 'isolated-index.json'

    def start(self, name):
        assert self.child is None
        wrapper = '''
import {pathToFileURL} from 'node:url';
const {server,store}=await import(pathToFileURL(process.env.QA_ORIGINAL_SERVER).href);
server.listen(0,'127.0.0.1',()=>console.log(JSON.stringify({pid:process.pid,port:server.address().port})));
process.once('SIGTERM',()=>{server.closeAllConnections();server.close(async()=>{await store.queue;process.exit(0)});});
'''
        environment = {'PATH': os.environ.get('PATH', '/usr/bin:/bin'), 'LANG': 'en_US.UTF-8',
            'YNX_SEARCH_DATA_PATH': str(self.data), 'YNX_SEARCH_ADMIN_TOKEN': self.token,
            'YNX_BUILD_COMMIT': DEPLOYED, 'YNX_BUILD_VERSION': '0.2.0',
            'YNX_RELEASE_CHANNEL': 'isolated-local-same-deployed-source-qa',
            'YNX_BUILD_TIME': NOW,
            'QA_ORIGINAL_SERVER': str(ROOT / 'apps/search/src/server.js')}
        stderr = (OUTPUT / (name + '.stderr')).open('xb')
        self.child = subprocess.Popen([NODE, '--input-type=module', '-e', wrapper],
            cwd=ROOT, env=environment, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=stderr, text=True)
        self.stderr = stderr
        # Overall runner has an external finite deadline; no event-loop/API code is replaced.
        self.ready = json.loads(self.child.stdout.readline())
        assert self.ready['pid'] == self.child.pid
        self.origin = 'http://127.0.0.1:' + str(self.ready['port'])
        self.runs.append({'stage': name, 'pid': self.child.pid, 'listen': self.origin,
            'dataPath': str(self.data), 'sourceModule': str(ROOT / 'apps/search/src/server.js')})
        self.request(name + '-health', 'GET', '/api/health', expected=200)

    def stop(self):
        if self.child is None:
            return
        self.child.terminate()
        code = self.child.wait(timeout=10)
        self.stderr.close()
        self.runs[-1]['exitCode'] = code
        self.runs[-1]['reaped'] = True
        self.child = None
        assert code == 0

    def request(self, name, method, route, payload=None, authenticated=False, expected=200):
        assert route.startswith('/api/') and self.origin.startswith('http://127.0.0.1:')
        headers = {'Origin': self.origin, 'Content-Type': 'application/json', 'Connection': 'close'}
        if authenticated:
            headers['Authorization'] = 'Bearer ' + self.token
        body = None if payload is None else json.dumps(payload).encode()
        request = urllib.request.Request(self.origin + route, data=body, headers=headers, method=method)
        try:
            with urllib.request.urlopen(request, timeout=12) as response:
                status, raw, response_headers = response.status, response.read(), dict(response.headers)
        except urllib.error.HTTPError as error:
            status, raw, response_headers = error.code, error.read(), dict(error.headers)
        value = json.loads(raw)
        write(name + '.json', {'method': method, 'route': route, 'status': status,
            'authenticated': authenticated, 'headers': response_headers, 'response': value})
        assert status == expected, (name, status, expected)
        return value


def main():
    required = ['apps/search/src/server.js', 'apps/search/src/store.js', 'apps/search/src/crawler.js']
    required += [str(p.relative_to(ROOT)) for p in (ROOT / 'apps/search/src').rglob('*.js') if '/public/' not in str(p)]
    required += [str(p.relative_to(ROOT)) for p in (ROOT / 'packages/web4-permissions/src').rglob('*.js')]
    manifest = []
    for relative in sorted(set(required)):
        disk = (ROOT / relative).read_bytes()
        committed = subprocess.run(['git', 'show', DEPLOYED + ':' + relative], cwd=ROOT,
            capture_output=True, check=True).stdout
        assert disk == committed, 'Deployed-reported source differs: ' + relative
        manifest.append({'path': relative, 'sha256': sha(disk), 'matchesReportedDeployedCommit': True})
    write('SOURCE-MANIFEST.json', {'reportedDeployedCommit': DEPLOYED,
        'localHead': subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip(),
        'currentSearchOwnerHead': subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=CURRENT, text=True).strip(),
        'files': manifest, 'buildCommitMeaning': 'Exact source-file equality, not a claim of rebuilt/signed deployed artifact identity'})
    for name in ['health', 'status']:
        raw = Path('/tmp/ynx-search-readonly-' + name + '-20261121.json').read_bytes()
        write('public-staging-readonly-' + name + '.json', raw)
    write('robots.txt', ROBOTS)
    for path, raw in BODIES.items():
        write('owned-sample-' + path[-1] + '.html', raw)
    fixture = ThreadingHTTPServer(('127.0.0.1', 0), SourceFixture)
    fixture.daemon_threads = True
    thread = threading.Thread(target=fixture.serve_forever, daemon=True)
    thread.start()
    source_origin = 'http://127.0.0.1:' + str(fixture.server_port)
    authorization = {'kind': 'direct-task-authorized-owned-local-samples', 'createdAt': NOW,
        'instructionScope': 'Complete isolated local same-production-code index, query, removal and restart readback using genuinely authorized sources; do not publish or modify public services.',
        'owner': 'P05 local QA sample author under current task',
        'rights': ['create-new-harmless-sample', 'serve-on-numeric-loopback', 'index-local-sample', 'query-local-sample', 'remove-local-sample'],
        'excluded': ['third-party-content', 'private-user-data', 'public-deployment', 'production-admin-authority', 'AI-egress'],
        'origin': source_origin, 'robotsSha256': sha(ROBOTS),
        'documents': [{'url': source_origin + path, 'sha256': sha(raw)} for path, raw in BODIES.items()],
        'qualification': 'New authored test corpus, not an external authorized production corpus; no invented third-party grant or external owner is represented.'}
    auth_raw = (json.dumps(authorization, sort_keys=True) + '\n').encode()
    write('LOCAL-SAMPLE-SCOPE.json', auth_raw)
    service = ActualService()
    first_cause = None
    try:
        assert not service.data.exists()
        service.start('initial')
        assert service.request('initial-index', 'GET', '/api/index/status')['documentCount'] == 0
        source_ids = []
        for suffix in ['a', 'b']:
            payload = {'id': 'owned-local-' + suffix, 'url': source_origin + '/qa-index/' + suffix,
                'label': 'Owned isolated QA sample ' + suffix,
                'authorizationEvidence': 'local-task-only:sha256:' + sha(auth_raw), 'robotsPolicy': 'respect'}
            if suffix == 'a':
                service.request('unauth-register', 'POST', '/api/sources', payload, expected=401)
            registered = service.request('register-' + suffix, 'POST', '/api/sources', payload, True, 201)
            source_ids.append(registered['id'])
            indexed = service.request('index-' + suffix, 'POST', '/api/sources/' + registered['id'] + '/index', {}, True)
            assert indexed['url'] == payload['url'] and indexed['indexReceipt']['digest']
        for suffix, query in [('a', QUERY_A), ('b', QUERY_B)]:
            response = service.request('query-' + suffix, 'GET', '/api/search?q=' + query)
            assert response['total'] == 1 and response['results'][0]['sourceUrl'] == source_origin + '/qa-index/' + suffix
            assert response['inference'] is False and response['results'][0]['freshness']['indexedAt']
        service.stop()
        service.start('pre-removal-cold-restart')
        assert service.request('cold-index', 'GET', '/api/index/status')['documentCount'] == 2
        assert service.request('cold-query-a', 'GET', '/api/search?q=' + QUERY_A)['total'] == 1
        case = service.request('removal-submit', 'POST', '/api/removal', {
            'sourceUrl': source_origin + '/qa-index/a',
            'reason': 'The local sample owner exercises the authorized isolated removal lifecycle.', 'evidenceUrls': []}, expected=201)['case']
        assert case['status'] == 'submitted'
        assert service.request('submitted-still-queryable', 'GET', '/api/search?q=' + QUERY_A)['total'] == 1
        decision_path = '/api/admin/cases/' + case['id'] + '/decision'
        decision = {'status': 'removed', 'note': 'Remove only the current owned local sample; no external content or public state.', 'actor': 'owned-local-qa'}
        service.request('unauth-remove-decision', 'POST', decision_path, decision, expected=401)
        assert service.request('unauth-no-effect', 'GET', '/api/search?q=' + QUERY_A)['total'] == 1
        removed = service.request('remove-decision', 'POST', decision_path, decision, True)['case']
        assert removed['status'] == 'removed' and removed['audit'][-1]['event'] == 'removed'
        assert service.request('removed-query-a', 'GET', '/api/search?q=' + QUERY_A)['total'] == 0
        assert service.request('retained-query-b', 'GET', '/api/search?q=' + QUERY_B)['total'] == 1
        service.stop()
        service.start('post-removal-cold-restart')
        assert service.request('post-cold-query-a', 'GET', '/api/search?q=' + QUERY_A)['total'] == 0
        assert service.request('post-cold-query-b', 'GET', '/api/search?q=' + QUERY_B)['total'] == 1
        case_after = service.request('post-cold-case', 'GET', '/api/cases/' + case['id'])['case']
        assert case_after == removed
        status = service.request('post-cold-index', 'GET', '/api/index/status')
        assert status['documentCount'] == 1
        write('COUNT-OBSERVATION.json', {'actualDocumentCount': status['documentCount'],
            'reportedPerSourceCounts': {source['id']: source['documentCount'] for source in status['sources']},
            'legacyCountStaleAfterRemoval': next(source for source in status['sources'] if source['id'] == source_ids[0])['documentCount'] != 0,
            'current06SourceHasAffectedSourceRecount': 'affectedSources' in (CURRENT / 'apps/search/src/store.js').read_text()})
        service.stop()
        assert len({run['pid'] for run in service.runs}) == 3
        assert ACCESS.count({}) == 0
        assert [item['path'] for item in ACCESS].count('/robots.txt') == 2
        assert all(item['path'] in ['/robots.txt', '/qa-index/a', '/qa-index/b'] for item in ACCESS)
    except Exception as error:
        first_cause = type(error).__name__ + ": " + str(error)
        raise
    finally:
        service.stop()
        fixture.shutdown(); fixture.server_close(); thread.join(timeout=2)
        write('SOURCE-HTTP-ACCESS.json', ACCESS)
        write('PROCESSES.json', service.runs)
        result = {'schema': 'P05_SEARCH01_SAME_SOURCE_LOCAL_LIFECYCLE_V1', 'at': NOW,
            'status': 'FAIL' if first_cause is not None else 'PASS_LOCAL_LIFECYCLE', 'firstCause': first_cause,
            'runningProductionModulesModified': False, 'databaseDirectEdits': False,
            'ingestion': 'Real authenticated HTTP source registration and index endpoint; real crawler fetches loopback robots/content',
            'sampleScope': 'New authored owned QA samples only; direct-task authorization does not grant production/public rights',
            'productionCodeBaseline': DEPLOYED, 'serviceProcesses': len(service.runs),
            'caseActions': 'submitted does not remove; unauthenticated decision denied; authenticated local decision removes exact URL',
            'restart': 'Independent new processes verify query persistence before removal and zero hits after removal; unrelated control retained',
            'localServicesReaped': service.child is None,
            'publicServiceMutations': 0, 'privateCorpusRead': False, 'GUI': 'NOT_RUN',
            'current06Crawler': 'NOT_RUN; strict outbound policy preserved',
            'liveAuthorizedCorpus': 'NOT_SUPPLIED; observed staging remains empty',
            'publicPublicationAndRemovalAuthority': 'NOT_SUPPLIED; no public mutation attempted',
            'qualification': 'Not SEARCH-01 public nonempty index closure; legacy per-source count observation is separate from exact query removal'}
        write('RESULT.json', result)
        print(json.dumps(result, indent=2))


if __name__ == '__main__':
    main()
