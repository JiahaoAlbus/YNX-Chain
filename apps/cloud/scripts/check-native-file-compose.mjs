import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

// PUBLIC configuration only: `compose config` parses input without a daemon.
const root = process.argv[2]
  ? resolve(process.argv[2])
  : resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const scratch = mkdtempSync(join(tmpdir(), 'ynx-cloud-compose-'));
const fixture = join(scratch, 'fixture.env');
writeFileSync(fixture, 'P04_PUBLIC_FIXTURE=1\n');
const common = {
  PATH: process.env.PATH,
  YNX_CLOUD_NATIVE_GO_BASE: 'golang:public-fixture',
  YNX_CLOUD_NATIVE_RUNTIME_BASE: 'debian:public-fixture',
  YNX_CLOUD_NATIVE_SOURCE_DIR: '/public-fixture/source',
  YNX_CLOUD_RELEASE_COMMIT: 'public-fixture',
  YNX_CLOUD_IDE_AUTH_CONFIG: '/public-fixture/protected/auth.json',
  YNX_CLOUD_IDE_RUNTIME_CONFIG: '/public-fixture/protected/runtime.json',
  YNX_CLOUD_IDE_V2_NODE: '/public-fixture/client/node',
  YNX_CLOUD_IDE_V2_BRIDGE: '/public-fixture/client/data-bridge.mjs',
  YNX_CLOUD_PROTECTED_DIR: '/public-fixture/protected',
  YNX_CLOUD_CLIENT_DIR: '/public-fixture/client',
  YNX_CLOUD_OCI_BINARY: '/public-fixture/oci',
  YNX_CLOUD_OCI_SOCKET: '/public-fixture/oci.sock',
  YNX_CLOUD_OCI_STORAGE: '/public-fixture/oci-storage',
  YNX_CLOUD_NATIVE_IMAGE_ID: `sha256:${'a'.repeat(64)}`,
};
if (process.env.TMPDIR) common.TMPDIR = process.env.TMPDIR;
const options = {
  YNX_CLOUD_FILE_V2_NODE: ['-file-session-v2-node', '/public-fixture/client/node'],
  YNX_CLOUD_FILE_V2_BRIDGE: ['-file-session-v2-bridge', '/public-fixture/client/file-session-v2-server-entry.mjs'],
  YNX_CLOUD_FILE_V2_AUTHORITY: ['-file-session-v2-authority', 'https://auth.example.test'],
  YNX_CLOUD_FILE_V2_ENDPOINT: ['-file-session-v2-endpoint', 'https://web4.ynxweb4.com/api/v1'],
};

try {
  for (const script of ['load-protected-cloud-image.sh', 'verify-protected-cloud-image.sh']) {
    const syntax = spawnSync('sh', ['-n', join(root, 'apps/cloud/scripts', script)], {encoding: 'utf8', timeout: 30000});
    assert.equal(syntax.status, 0, `${script}: ${syntax.stderr || syntax.error || 'syntax failed'}`);
  }
  const full = Object.fromEntries(Object.entries(options).map(([key, [, value]]) => [key, value]));
  const cases = [['none', {}], ['complete', full], ...Object.entries(full).map(([key, value]) => [key, {[key]: value}])];
  for (const [name, supplied] of cases) {
    for (const loaded of [false, true]) {
      const files = ['-f', join(root, 'infra/docker/cloud-compose.yml'), '-f', join(root, 'infra/docker/cloud-native-compose.yml')];
      if (loaded) files.push('-f', join(root, 'infra/docker/cloud-native-loaded-compose.yml'));
      // Match the documented invocation: forcing --project-directory to the
      // repository root rebases ../../ in the original Compose file to its
      // grandparent, silently selecting the wrong Docker build context.
      const result = spawnSync('docker', [
        'compose', '--env-file', fixture,
        ...files,
        'config', '--format', 'json',
      ], {cwd: root, env: {...common, ...supplied}, encoding: 'utf8', timeout: 30000});
      assert.equal(result.status, 0, `${name} loaded=${loaded}: ${result.stderr || result.error || 'compose failed'}`);
      const service = JSON.parse(result.stdout).services['ynx-cloudd'];
      if (loaded) {
        assert.equal(service.build, undefined, `${name}: loaded image must not be built`);
        assert.equal(service.image, common.YNX_CLOUD_NATIVE_IMAGE_ID, `${name}: loaded image identity`);
        assert.equal(service.pull_policy, 'never', `${name}: loaded image must not be pulled`);
      } else {
        assert.equal(service.build?.context, root, `${name}: original primary context`);
        assert.equal(service.build?.dockerfile, 'infra/docker/ynx-cloudd.Dockerfile', `${name}: original Dockerfile`);
        assert.equal(service.build?.target, 'native', `${name}: protected native target`);
        assert.deepEqual(service.build?.platforms, ['linux/amd64'], `${name}: native platform`);
        assert.deepEqual(service.build?.additional_contexts, {cloud_release_source: common.YNX_CLOUD_NATIVE_SOURCE_DIR}, `${name}: original named source context`);
        assert.equal(service.build?.args?.CLOUD_NATIVE_GO_BASE, common.YNX_CLOUD_NATIVE_GO_BASE, `${name}: Go base selection`);
        assert.equal(service.build?.args?.CLOUD_NATIVE_RUNTIME_BASE, common.YNX_CLOUD_NATIVE_RUNTIME_BASE, `${name}: runtime base selection`);
      }
      for (const [flag, value] of [
        ['-ide-auth-source-config', common.YNX_CLOUD_IDE_AUTH_CONFIG],
        ['-ide-deployment-config', common.YNX_CLOUD_IDE_RUNTIME_CONFIG],
        ['-ide-v2-data-node', common.YNX_CLOUD_IDE_V2_NODE],
        ['-ide-v2-data-bridge', common.YNX_CLOUD_IDE_V2_BRIDGE],
      ]) {
        assert.equal(service.command.filter(item => item === flag).length, 1, `${name}: ${flag}`);
        assert.equal(service.command[service.command.indexOf(flag) + 1], value, `${name}: ${flag} value`);
      }
      for (const [key, [flag]] of Object.entries(options)) {
        assert.equal(service.command.filter(item => item === flag).length, 1, `${name}: ${flag}`);
        const index = service.command.indexOf(flag);
        assert.equal(service.command[index + 1], supplied[key] || '', `${name}: ${flag} value`);
      }
      assert.equal(service.read_only, true);
      assert.equal(service.network_mode, 'host');
      assert.equal((service.ports || []).length, 0);
      assert.ok(service.cap_drop.includes('ALL'));
      assert.ok(service.security_opt.includes('no-new-privileges:true'));
      for (const source of [common.YNX_CLOUD_PROTECTED_DIR, common.YNX_CLOUD_CLIENT_DIR,
        common.YNX_CLOUD_OCI_BINARY, common.YNX_CLOUD_OCI_SOCKET]) {
        const volume = service.volumes.find(item => item.type === 'bind' && item.source === source && item.target === source);
        assert.equal(volume?.read_only, true, `${name}: protected read-only bind ${source}`);
      }
      assert.ok(service.volumes.some(item => item.type === 'bind' && item.source === common.YNX_CLOUD_OCI_STORAGE && item.target === common.YNX_CLOUD_OCI_STORAGE && item.read_only !== true), `${name}: original OCI storage bind`);
    }
  }
  console.log(JSON.stringify({result: 'PASS', cases: cases.map(([name]) => name), modes: ['build', 'loaded'], scope: 'PUBLIC compose config only; no image or daemon'}));
} finally {
  rmSync(scratch, {recursive: true, force: true});
}
