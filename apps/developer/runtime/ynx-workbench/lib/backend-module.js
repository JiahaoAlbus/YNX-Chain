const { ContainerModule, injectable, decorate } = require('@theia/core/shared/inversify');
require('./disk-file-watch-errors').install(require('@theia/filesystem/lib/node/disk-file-system-provider').DiskFileSystemProvider.prototype);
if (process.platform === 'darwin' && process.env.YNX_WORKSPACE_MODE === 'local')
  require('./disk-file-watch-errors').installServer(require('@theia/filesystem/lib/common/remote-file-system-provider').FileSystemProviderServer.prototype);
const { ProcessUtils } = require('@theia/core/lib/node/process-utils');
const { spawnSync, spawn } = require('node:child_process');
const { BackendApplicationContribution } = require('@theia/core/lib/node');
const { join } = require('node:path');
const { PluginHostEnvironmentVariable } = require('@theia/plugin-ext/lib/common/plugin-protocol');
const { ConnectionHandler, RpcConnectionHandler } = require('@theia/core/lib/common');
const { DraftRecoveryStore } = require('./draft-store');
const { LocalWorkbenchStorageStore } = require('./local-workbench-storage-store');
const { createWorkspaceFileJournalApi } = require('./workspace-file-journal-protocol');
const { LocalizationProvider } = require('@theia/core/lib/node/i18n/localization-provider');
const { registerYnxLocalizations } = require('./ynx-localization');
const { registerKeyboardShortcutsLocalizations } = require('./keyboard-shortcuts-localization');
const { registerNativeWalletLocalizations } = require('./native-wallet-localization');
const { TaskRunnerContribution } = require('@theia/task/lib/node/task-runner');
const { ProcessTaskRunner } = require('@theia/task/lib/node/process/process-task-runner');
const cppProductBuild = require('./cpp-product-build-runner');
const goTestTerminal = require('./go-test-terminal.cjs');
goTestTerminal.installServer(require('@theia/task/lib/node/task-server').TaskServerImpl.prototype, require('@theia/core/lib/common/uri').default);
goTestTerminal.installTerminal(require('@theia/process/lib/node/terminal-process').TerminalProcess.prototype);
require('./reconnection-server').install();
require('./search-match-evidence').install();
require('./gcc-resource-adapter').install();
require('./macos-bash-input').install(require('@theia/process/lib/node/terminal-process').TerminalProcess.prototype);
require('./terminal-output-unicode').install();
require('./plugin-vscode-lifecycle-adapter').install();
require('./cpp-task-end-reconciliation').install(require('@theia/task/lib/node/task-server').TaskServerImpl.prototype);
require('./cpp-legacy-build-guard').install(require('@theia/task/lib/node/task-server').TaskServerImpl.prototype);
cppProductBuild.installMissingRunnerGuard(require('@theia/task/lib/node/task-server').TaskServerImpl.prototype);
const tsTaskWitness = require('./ts-task-witness').createTsTaskWitness();
require('./ts-task-witness').install(require('@theia/task/lib/node/task-server').TaskServerImpl.prototype, tsTaskWitness);
require('./ts-task-witness').installManager(require('@theia/task/lib/node/task-manager').TaskManager.prototype, tsTaskWitness, 'ynx-typescript');
const evmTaskWitness = require('./ts-task-witness').createEvmTaskWitness();
require('./ts-task-witness').install(require('@theia/task/lib/node/task-server').TaskServerImpl.prototype, evmTaskWitness, 'ynx-evm');
require('./ts-task-witness').installManager(require('@theia/task/lib/node/task-manager').TaskManager.prototype, evmTaskWitness, 'ynx-evm');
require('./cpp-task-supervision').install(require('@theia/task/lib/node/process/process-task-runner').ProcessTaskRunner.prototype);
if (process.platform === 'win32' && process.env.YNX_WORKSPACE_MODE === 'local')
  require('./windows-http-stream-bridge.cjs').installInheritedBackend();

// macOS sandbox-exec refuses the setgid system ps binary. Use a nonprivileged
// native helper which accepts only descendants of this backend, verifies PID
// start times, and never obtains process arguments or changes sandbox policy.
class YnxProcessUtils extends ProcessUtils {
  unixTerminateProcessTree(pid) {
    if (process.platform !== 'darwin') return super.unixTerminateProcessTree(pid);
    if (!Number.isSafeInteger(pid) || pid <= 1) throw Error('Invalid child process.');
    const app = process.env.THEIA_APP_PROJECT_PATH;
    if (!app) throw Error('Owned runtime application path is missing.');
    const result = spawnSync(join(app, 'lib/backend/ynx-process-tree'), [String(pid), ...pid === process.pid ? ['--children'] : []], { encoding: 'utf8', timeout: 5000 });
    if (result.error || result.status !== 0) throw result.error || Error(`Owned process cleanup refused (code=${result.status}, signal=${result.signal}): ${result.stderr}`);
  }
}
decorate(injectable(), YnxProcessUtils);
module.exports.default = new ContainerModule((bind, unbind, isBound, rebind) => {
  bind(TaskRunnerContribution).toDynamicValue(context => ({ registerRunner(registry) {
    registry.registerRunner(cppProductBuild.TYPE, cppProductBuild.createProductBuildRunner(context.container.get(ProcessTaskRunner), process.env));
    registry.registerRunner('ynx-go', goTestTerminal.createRunner(context.container.get(ProcessTaskRunner), process.env));
  } })).inSingletonScope();
  let windowsProjectChannel;
  if (process.platform === 'win32' && process.env.YNX_WORKSPACE_MODE === 'local') {
    const channel = windowsProjectChannel = require('./windows-project-file-channel.cjs').inheritedProjectFileClient();
    bind(ConnectionHandler).toConstantValue(new RpcConnectionHandler('/services/ynx-windows-save-recovery', () => Object.freeze({
      list: () => channel.pending(), backup: async (id, expected) => (await channel.saveBackup(id, expected)).toString('base64'),
    })));
    const identifiedRpc = require('./windows-identified-file-rpc.cjs');
    const { ApplicationError } = require('@theia/core/lib/common/application-error');
    bind(ConnectionHandler).toConstantValue(new RpcConnectionHandler('/services/ynx-windows-identified-file', () => identifiedRpc.identifiedFileRpc(channel,
      () => ApplicationError.fromJson(identifiedRpc.IDENTIFIED_NOT_FOUND, { message: 'The original project file was not found.' }),
      () => ApplicationError.fromJson(require('./windows-identified-protocol').IDENTIFIED_CONFLICT, { message: 'The original project file changed before writing.' }),
      () => ApplicationError.fromJson(require('./windows-identified-protocol').IDENTIFIED_DENIED, { message: 'Permission to access the original project file was denied.' }))));
    const fileErrors = require('@theia/filesystem/lib/common/files');
    const { FileSystemProvider } = fileErrors;
    const { DiskFileSystemProvider } = require('@theia/filesystem/lib/node/disk-file-system-provider');
    const minimatch = require('minimatch'); const match = typeof minimatch === 'function' ? minimatch : minimatch.minimatch;
    require('./windows-project-file-provider.cjs').bindWindowsProjectProvider(rebind, FileSystemProvider, DiskFileSystemProvider, channel, process.env.YNX_LOCAL_WORKSPACE, fileErrors, { matches: (value, pattern) => match(value, pattern, { dot: true, nocase: true }) });
    bind(BackendApplicationContribution).toConstantValue({ onStop: () => channel.close() });
  }
  if (process.env.YNX_WORKSPACE_MODE === 'local') {
    // This dedicated inherited endpoint belongs to this launch only. Ordinary
    // child stdio does not inherit it; no credential is placed in environment.
    const { OVSXClientProvider } = require('@theia/vsx-registry/lib/common/ovsx-client-provider');
    const catalog = require('./catalog-scheduler').scheduleCatalog(require('./marketplace-channel').inheritedCatalog());
    rebind(OVSXClientProvider).toConstantValue(async () => ({
      search: options => catalog.request('search', options),
      query: options => catalog.request('query', options),
    }));
    bind(BackendApplicationContribution).toConstantValue({ onStop: () => catalog.close() });
    const artifacts = require('./marketplace-artifact-channel').inheritedArtifacts();
    const { VSXExtensionResolver } = require('@theia/vsx-registry/lib/node/vsx-extension-resolver');
    rebind(VSXExtensionResolver).to(require('./marketplace-extension-resolver').artifactResolverClass(VSXExtensionResolver, artifacts)).inSingletonScope();
    bind(BackendApplicationContribution).toConstantValue({ onStop: () => artifacts.close() });
    require('./marketplace-diagnostics').installOn(require('@theia/vsx-registry/lib/node/vsx-registry-service-impl').VSXRegistryServiceImpl.prototype);
    require('./local-terminal-channel-diagnostics').install();
    require('./local-js-terminal-environment').install(require('@theia/terminal/lib/node/shell-terminal-server').ShellTerminalServer.prototype);
    require('./local-task-cancellation').install(require('@theia/task/lib/node/process/process-task').ProcessTask.prototype);
    const { HostedPluginProcess } = require('@theia/plugin-ext/lib/hosted/node/hosted-plugin-process');
    bind(BackendApplicationContribution).toConstantValue(require('./local-plugin-shutdown').install(HostedPluginProcess.prototype));
  }
  require('./cpp-task-supervision').installCancellation(require('@theia/task/lib/node/process/process-task').ProcessTask.prototype);
  if (process.platform === 'win32' && process.env.YNX_WORKSPACE_MODE === 'local' && process.env.YNX_WINDOWS_TASK_PIPE === '10') {
    const relay = require('./cpp-windows-task-relay-channel.cjs').inheritedTaskRelay();
    const api = require('./cpp-windows-recovery-rpc.cjs').createRecoveryRpc(relay);
    bind(ConnectionHandler).toConstantValue(new RpcConnectionHandler('/services/ynx-cpp-task-recovery', () => api));
  }
  require('./local-filesystem-watcher').bindLocalFilesystemWatcher(rebind);
  let localization, keyboardLocalization, walletLocalization;
  bind(BackendApplicationContribution).toDynamicValue(context => ({
    initialize() {
      const provider = context.container.get(LocalizationProvider);
      localization = registerYnxLocalizations(provider);
      keyboardLocalization = registerKeyboardShortcutsLocalizations(provider);
      walletLocalization = registerNativeWalletLocalizations(provider);
    },
    onStop() { localization?.dispose(); keyboardLocalization?.dispose(); walletLocalization?.dispose(); },
  })).inSingletonScope();
  const walletAdmission = process.env.YNX_WORKSPACE_MODE === 'local'
    ? require('./wallet-admission-channel').inheritedAdmission()
    : { assertCurrent: async () => { throw require('./wallet-admission-channel').missing(); }, close() {} };
  const walletAdmissionRpc = require('./wallet-admission-protocol').createAdmissionRpc(walletAdmission);
  const publicChainRpc = require('./chain-public-channel').createPublicChainRpc(require('./chain-public-channel').inheritedPublicChain());
  bind(ConnectionHandler).toConstantValue(new RpcConnectionHandler('/services/ynx-public-chain', () => publicChainRpc));
  bind(BackendApplicationContribution).toConstantValue({ onStop: () => publicChainRpc.close() });
  const projectServices = require('./project-services-channel').rpc(require('./project-services-channel').inherited());
  bind(ConnectionHandler).toConstantValue(new RpcConnectionHandler('/services/ynx-project-services', () => projectServices));
  bind(BackendApplicationContribution).toConstantValue({ onStop: () => projectServices.close() });
  bind(ConnectionHandler).toConstantValue(new RpcConnectionHandler('/services/ynx-wallet-admission', () => walletAdmissionRpc));
  bind(ConnectionHandler).toConstantValue(new RpcConnectionHandler('/services/ynx-ts-task-witness', () => Object.freeze({ query: request => tsTaskWitness.query(request) })));
  bind(ConnectionHandler).toConstantValue(new RpcConnectionHandler('/services/ynx-evm-task-witness', () => Object.freeze({ query: request => evmTaskWitness.query(request), cancel: request => evmTaskWitness.cancel(request) })));
  bind(BackendApplicationContribution).toConstantValue({ onStop: () => walletAdmission.close() });
  const aiRpc = require('./local-ai-tools-channel').rpc(require('./local-ai-tools-channel').inherited());
  bind(ConnectionHandler).toConstantValue(new RpcConnectionHandler('/services/ynx-local-ai', () => aiRpc));
  bind(BackendApplicationContribution).toConstantValue({ onStop: () => aiRpc.close() });
  const drafts = windowsProjectChannel ? new (require('./windows-brokered-draft-store.cjs').WindowsBrokeredDraftStore)(windowsProjectChannel) : new DraftRecoveryStore({
    processLease: process.platform === 'darwin' ? (directory, task) => require('./draft-process-lease').withDraftProcessLease(directory, task,
      process.env.THEIA_APP_PROJECT_PATH && join(process.env.THEIA_APP_PROJECT_PATH, 'lib/backend/ynx-process-tree')) : undefined,
  });
  const draftApi = require('./draft-recovery-rpc').createDraftApi(drafts);
  bind(ConnectionHandler).toConstantValue(new RpcConnectionHandler('/services/ynx-draft-recovery', () => draftApi));
  const contextApi = processManager => require('./local-project-context').createLocalProjectApi(processManager, require('@theia/process/lib/node').TerminalProcess);
  bind(ConnectionHandler).toDynamicValue(context => {
    const api = contextApi(context.container.get(require('@theia/process/lib/node').ProcessManager));
    return new RpcConnectionHandler('/services/ynx-local-workbench-context', () => api);
  });
  if (process.env.YNX_WORKSPACE_MODE === 'local') {
    const storage = windowsProjectChannel ? {
      getData: key => windowsProjectChannel.uiGet(key),
      setData: (key, value, remove) => windowsProjectChannel.uiSet(key, value, remove),
      flush: () => windowsProjectChannel.uiFlush(),
    } : new LocalWorkbenchStorageStore(process.env,{processLease: process.platform === 'darwin' ? (directory, task) => require('./draft-process-lease').withDraftProcessLease(directory, task,
      process.env.THEIA_APP_PROJECT_PATH && join(process.env.THEIA_APP_PROJECT_PATH, 'lib/backend/ynx-process-tree'), '.ynx-ui-commit.lock') : undefined});
    const api = Object.freeze({ getData: key => storage.getData(key), setData: (key, value, remove) => storage.setData(key, value, remove), flush: () => storage.flush() });
    bind(ConnectionHandler).toConstantValue(new RpcConnectionHandler('/services/ynx-local-workbench-storage', () => api));
    const fileJournal = createWorkspaceFileJournalApi();
    bind(ConnectionHandler).toConstantValue(new RpcConnectionHandler('/services/ynx-workspace-file-journal', () => fileJournal));
  }
  if (process.platform === 'darwin') rebind(ProcessUtils).to(YnxProcessUtils).inSingletonScope();
  bind(PluginHostEnvironmentVariable).toConstantValue({
    process(env) {
      // The framework's legacy navigator getter returns undefined but leaves
      // `'navigator' in globalThis` true. Older real VS Code language extensions
      // then select browser-only capabilities inside this Node host. Skip that
      // getter while disabling Node's experimental browser global at startup.
      env.THEIA_SUPPORT_NODE_GLOBAL_NAVIGATOR = 'true';
      delete env.YNX_MARKETPLACE_PIPE;
      delete env.YNX_EXTENSION_ARTIFACT_PIPE;
      delete env.YNX_PUBLIC_CHAIN_PIPE;
      delete env.YNX_LOCAL_AI_PIPE;
      delete env.YNX_PROJECT_SERVICES_PIPE;
      delete env.YNX_WINDOWS_PROJECT_PIPE;
      delete env.YNX_WINDOWS_TASK_PIPE;
      delete env.YNX_WINDOWS_HTTP_PIPE;
      if (process.platform === 'win32' && process.env.YNX_WORKSPACE_MODE === 'local' && process.env.YNX_WINDOWS_TASK_PIPE === '10') env.YNX_WINDOWS_TASK_RECOVERY = '1';
      else delete env.YNX_WINDOWS_TASK_RECOVERY;
      if (Number(process.versions.node.split('.')[0]) >= 21)
        env.NODE_OPTIONS = `${env.NODE_OPTIONS || ''} --no-experimental-global-navigator`.trim();
    },
  });
  let adapter;
  bind(BackendApplicationContribution).toConstantValue({
    configure(app) {
      app.use((request, response, next) => {
        if (['/', '/index.html', '/secondary-window.html'].includes(request.path)) {
          response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; frame-src 'self'; object-src 'none'; base-uri 'self'");
        }
        next();
      });
    },
    onStart() {
      const entry = process.env.YNX_IDE_DAP_ENTRY, port = process.env.YNX_IDE_DAP_PORT;
      if (!entry && !port) return;
      if (!entry?.startsWith('/') || !/^\d{4,5}$/.test(port || '') || Number(port) > 65535) throw Error('Invalid operator-provided debug runtime.');
      const env = Object.fromEntries(['PATH', 'SHELL', 'TMPDIR', 'NODE_OPTIONS'].filter(key => process.env[key]).map(key => [key, process.env[key]]));
      adapter = spawn(process.execPath, [entry, port, '127.0.0.1'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      adapter.stdout.pipe(process.stdout); adapter.stderr.pipe(process.stderr);
      adapter.on('error', error => console.error('YNX debug adapter startup failed', error));
    },
    onStop() { if (adapter?.exitCode === null && adapter?.signalCode === null) adapter.kill('SIGTERM'); },
  });
});
