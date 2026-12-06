const { ContainerModule, decorate, injectable } = require('@theia/core/shared/inversify');
require('./reconnection-lifecycle').install();
require('./native-startup-frame').install();
require('./native-terminal-frame').install();
require('./native-save-confirmation').install();
require('./remote-file-watch-errors').install(require('@theia/filesystem/lib/common/remote-file-system-provider').RemoteFileSystemProvider.prototype);
require('./terminal-ui-trace').install();
require('./task-terminal-attachment').install();
require('./go-menu-cancellation').install();
require('./go-diagnostic-path').install();
require('./go-foreign-task-result').install();
require('./go-task-terminal-ownership').install();
const taskRestoration = require('./task-restoration');
taskRestoration.install();
require('./tree-cycle-guard').install();
require('./debug-variable-fetch-adapter').install();
const debugStatePersistence = require('./debug-state-persistence');
debugStatePersistence.install();
require('./test-range-adapter').install();
require('./test-tree-state-adapter').install();
require('./test-profile-selection').install();
require('./test-refresh-lifecycle').install();
require('./test-controller-lifecycle').installRegistration();
require('./test-result-selection').install();
require('./test-active-run').install();
require('./test-run-restoration').install();
require('./test-run-empty-state-adapter').install();
require('./search-lifecycle').install();
const { FrontendApplicationContribution, KeybindingContribution } = require('@theia/core/lib/browser');
const { CommonCommands } = require('@theia/core/lib/browser/common-commands');
const { Widget } = require('@theia/core/lib/browser/widgets');
const { ViewContainer, ViewContainerIdentifier } = require('@theia/core/lib/browser/view-container');
const { YnxViewContainer } = require('./view-container');
const { VSXExtension } = require('@theia/vsx-registry/lib/browser/vsx-extension');
const { YnxVSXExtension } = require('./extension-lifecycle');
const { DraftRecoveryContribution } = require('./draft-recovery');
const { EditorManager } = require('@theia/editor/lib/browser');
const { HostedPluginSupport } = require('@theia/plugin-ext/lib/hosted/browser/hosted-plugin');
const { LanguageCommandReadiness } = require('./language-command-readiness');
const { MonacoCommandService } = require('@theia/monaco/lib/browser/monaco-command-service');
const { MessageService } = require('@theia/core/lib/common/message-service');
const { FrontendApplicationStateService } = require('@theia/core/lib/browser/frontend-application-state');
const { WebSocketConnectionProvider } = require('@theia/core/lib/browser/messaging/ws-connection-provider');
const { ProcessTaskResolver } = require('@theia/task/lib/browser/process/process-task-resolver');
const { TaskConfigurations } = require('@theia/task/lib/browser/task-configurations');
const { GeneratedCppTaskGuard } = require('./generated-cpp-task-guard');
const OriginalProcessTaskResolver = Symbol('YNX original process task resolver');
const { ProblemMatcherRegistry } = require('@theia/task/lib/browser/task-problem-matcher-registry');
const { CommandContribution, CommandRegistry } = require('@theia/core/lib/common/command');
const { nls } = require('@theia/core/lib/common/nls');
const { MenuContribution } = require('@theia/core/lib/common/menu');
const { ContextMenuRenderer } = require('@theia/core/lib/browser/context-menu-renderer');
const { DebugConfigurationManager } = require('@theia/debug/lib/browser/debug-configuration-manager');
const { BreakpointManager } = require('@theia/debug/lib/browser/breakpoint/breakpoint-manager');
const { DebugWatchManager } = require('@theia/debug/lib/browser/debug-watch-manager');
const { DebugSelectionContribution } = require('./debug-selection');
const { UserKeybindingsContribution } = require('./user-keybindings');
const { WorkspaceKeybindingsContribution, ShortcutSettings } = require('./workspace-keybindings');
const { WorkspaceService } = require('@theia/workspace/lib/browser/workspace-service');
const { JsonSchemaPolicyStatus } = require('./json-schema-policy-status');
const { PreferenceService } = require('@theia/core/lib/common/preferences');
const { StatusBar } = require('@theia/core/lib/browser/status-bar/status-bar');
const { FileService } = require('@theia/filesystem/lib/browser/file-service');
const { FileDialogService } = require('@theia/filesystem/lib/browser/file-dialog/file-dialog-service');
const { EnvVariablesServer } = require('@theia/core/lib/common/env-variables/env-variables-protocol');
const { KeybindingRegistry } = require('@theia/core/lib/browser/keybinding');
const { YnxKeybindingRegistry } = require('./keybinding-registry');
const { WidgetFactory, WidgetManager } = require('@theia/core/lib/browser/widget-manager');
const { ApplicationShell } = require('@theia/core/lib/browser/shell/application-shell');
const { WindowService } = require('@theia/core/lib/browser/window/window-service');
const { NativeWindowClose } = require('./native-window-close');
const { NativeWorkbenchCommands, selectNativeGoToolchain } = require('./native-workbench-commands');
const { LocalWorkspaceContext } = require('./local-workspace-context');
const { LocalTerminalDefaults } = require('./local-terminal-defaults');
const { PythonTerminalLifecycle } = require('./python-terminal-lifecycle');
const { PythonTerminalWidget } = require('./python-terminal-widget');
const { TerminalWidget } = require('@theia/terminal/lib/browser/base/terminal-widget');
const { TerminalService } = require('@theia/terminal/lib/browser/base/terminal-service');
const { TerminalCreationHandler } = require('@theia/terminal/lib/browser/terminal-creation-handler');
const { TerminalFrontendContribution } = require('@theia/terminal/lib/browser/terminal-frontend-contribution');
const terminalPanel = require('./terminal-panel');
const TerminalPanel = terminalPanel.createTerminalPanelClass({
  ...require('@theia/core/lib/browser/widgets'), Emitter: require('@theia/core/lib/common/event').Emitter,
});
class GroupedTerminalFrontendContribution extends TerminalFrontendContribution {
  async initializeLayout() {
    await this.preferenceService.ready;
    try {
      const terminal = await this.newTerminal({});
      await terminal.start();
      await this.open(terminal, { mode: 'open', widgetOptions: { area: 'bottom' } });
    } catch (error) { this.logger.error('Failed to initialize terminal in default layout', error); }
  }
}
require('@theia/core/shared/inversify').decorate(require('@theia/core/shared/inversify').injectable(), GroupedTerminalFrontendContribution);
const { TerminalWatcher } = require('@theia/terminal/lib/common/terminal-watcher');
const { DebugSessionManager } = require('@theia/debug/lib/browser/debug-session-manager');
const { PreferenceSchemaService } = require('@theia/core/lib/common/preferences/preference-schema');
const { WorkbenchControlsContribution } = require('./workbench-controls');
const { ContextKeyService } = require('@theia/core/lib/browser/context-key-service');
const { TabBarToolbarContribution } = require('@theia/core/lib/browser/shell/tab-bar-toolbar');
const { FileNavigatorContribution } = require('@theia/navigator/lib/browser/navigator-contribution');
const { SearchInWorkspaceFrontendContribution } = require('@theia/search-in-workspace/lib/browser/search-in-workspace-frontend-contribution');
const { ScmContribution } = require('@theia/scm/lib/browser/scm-contribution');
const { DebugFrontendApplicationContribution } = require('@theia/debug/lib/browser/debug-frontend-application-contribution');
const { VSXExtensionsContribution } = require('@theia/vsx-registry/lib/browser/vsx-extensions-contribution');
const { ProblemContribution } = require('@theia/markers/lib/browser/problem/problem-contribution');
const { OutputContribution } = require('@theia/output/lib/browser/output-contribution');
const { DebugConsoleContribution } = require('@theia/debug/lib/browser/console/debug-console-contribution');
const { LocalStorageService } = require('@theia/core/lib/browser/storage-service');
const { ShellLayoutRestorer } = require('@theia/core/lib/browser/shell/shell-layout-restorer');
const { LocalWorkbenchStorage } = require('./local-workbench-storage');
const OriginalBrowserStorage = Symbol('YNX original browser UI storage');
const { NativeWalletService, NativeWalletWidget, NativeWalletContribution, NATIVE_WALLET_ID } = require('./native-wallet-view');
const {ContractDeploymentWidget,ContractDeploymentContribution,CONTRACT_DEPLOYMENT_ID}=require('./contract-deployment-view');
const { EcosystemSidebarWidget, EcosystemSidebarContribution, ECOSYSTEM_ID } = require('./ecosystem-sidebar');
const { KeyboardShortcutsWidget, KeyboardShortcutsContribution, KEYBOARD_SHORTCUTS_ID } = require('./keyboard-shortcuts');
require('./token-cache-adapter').install();
require('./native-paste-adapter').install();
require('./quick-input-keybinding-label-adapter').install();
require('./dialog-accept-adapter').install();
require('./review-preview-adapter').install();
const workspaceTextEdits = require('./workspace-text-edit-adapter');
workspaceTextEdits.install();
const searchReplace = require('./search-replace-transaction');
searchReplace.install();
require('../style/brand.css');
require('../style/keyboard-shortcuts.css');
require('../style/workbench-controls.css');
require('../style/terminal-panel.css');
const logo = require('../assets/ynx-logo.png');
// BEGIN bounded local AI frontend consent owner (also exercised by targeted tests).
function createLocalAICommandCaller(rpc, confirm) {
  const reviews = new Map(), active = new Map();
  return {
    async call(id, action, body) {
      if (active.has(id) || active.size >= 4) throw Error('AI_INVALID');
      const controller = new AbortController(); active.set(id, controller);
      try {
        if (action === 'approve') {
          const reviewed = reviews.get(body.proposalId); reviews.delete(body.proposalId);
          if (!reviewed || reviewed.csrf !== body.csrf || reviewed.expiresAt <= Date.now() || body.approval !== 'send-reviewed-context-once') throw Error('AI_RETIRED');
          // Even another installed extension calling the internal command must
          // pass the host-owned prompt. Plugin-supplied approval text is not consent.
          const consent = await confirm(reviewed, controller.signal);
          if (controller.signal.aborted || !consent) return { projectId: reviewed.projectId, workspace: reviewed.workspace, launch: reviewed.launch, rejected: true };
          if (reviewed.expiresAt <= Date.now()) throw Error('AI_RETIRED');
        }
        const value = await rpc.call(id, action, body);
        if (controller.signal.aborted) throw Error('AI_RETIRED');
        if (action === 'proposals') {
          for (const [key, review] of reviews) if (review.expiresAt <= Date.now()) reviews.delete(key);
          if (reviews.size >= 8) throw Error('AI_INVALID');
          reviews.set(value.proposalId, Object.freeze({ ...value }));
        }
        return value;
      } finally { active.delete(id); }
    },
    cancel(id) { active.get(id)?.abort(); return rpc.cancel(id); },
  };
}
// END bounded local AI frontend consent owner.
const translateWorkbench = (key, text) => nls.localize('ynx/workbench/' + key,
  nls.locale?.toLowerCase().startsWith('zh') ? ({ ecosystemAI: 'AI 开发', ecosystemOpenAI: '打开 AI 构建助手' }[key] || text) : text);
const LocalWorkspaceContextApi = Symbol('YNXLocalWorkspaceContextApi');
const nativeFilePicker = require('./native-file-picker');
const { bindNativeCreateFileService } = require('./native-create-file-service');
const { FileStat } = require('@theia/filesystem/lib/common/files');
const NativeFileURI = require('@theia/core/lib/common/uri').default;
nativeFilePicker.install({
  Contribution: require('@theia/workspace/lib/browser/workspace-frontend-contribution').WorkspaceFrontendContribution,
  WorkspaceContribution: require('@theia/workspace/lib/browser/workspace-commands').WorkspaceCommandContribution,
  SymbolContribution: require('@theia/monaco/lib/browser/workspace-symbol-command').WorkspaceSymbolCommand,
  UriAwareCommandHandler: require('@theia/core/lib/common/uri-command-handler').UriAwareCommandHandler,
  URI: NativeFileURI, open: require('@theia/core/lib/browser').open,
  parse: require('jsonc-parser').parse, target: window, localize: translateWorkbench,
  fileOpenMenu: require('@theia/core/lib/browser').CommonMenus.FILE_OPEN,
  commands: require('@theia/workspace/lib/browser/workspace-commands').WorkspaceCommands,
  fileStatFromNative(uri, stat, kind) {
    const type = kind === 'create-folder' ? 2 : 1;
    if (stat?.type !== type || ['ctime', 'mtime', 'size'].some(field => !Number.isFinite(stat[field]) || stat[field] < 0)) {
      throw Error('The confirmed creation metadata is invalid.');
    }
    return FileStat.fromStat(uri, { type, ctime: stat.ctime, mtime: stat.mtime, size: stat.size });
  },
});
module.exports.default = new ContainerModule((bind, unbind, isBound, rebind) => {
  bind(FrontendApplicationContribution).toDynamicValue(context => {
    let dispose;
    return {
      onStart() {
        dispose = require('./go-test-marker-fence.cjs').install(
          context.container.get(require('@theia/task/lib/common/task-watcher').TaskWatcher),
          context.container.get(WorkspaceService),
          context.container.get(require('@theia/markers/lib/browser/problem/problem-manager').ProblemManager), NativeFileURI,
          context.container.get(require('@theia/monaco/lib/browser/monaco-workspace').MonacoWorkspace), context.container.get(FileService),
          {onAmbiguous:()=>context.container.get(MessageService).warn(String(nls.locale||'').startsWith('zh') ? 'Go 任务身份冲突，相关诊断未显示。请先检查原任务状态。' : 'Go task identities conflict, so related diagnostics were not shown. Check the original tasks first.'),
           onResolved:()=>context.container.get(MessageService).info(String(nls.locale||'').startsWith('zh') ? '冲突的 Go 任务均已确认结束，可以重新运行以获取诊断。' : 'The conflicting Go tasks have ended. Run again to obtain diagnostics.')});
      },
      onStop() { dispose?.(); },
    };
  });
  bindNativeCreateFileService(rebind, FileService, { decorate, injectable });
  bind(FrontendApplicationContribution).toDynamicValue(context => ({
    onStart() {
      nativeFilePicker.installProjectSaveDefault({
        target: window, URI: NativeFileURI,
        dialogs: context.container.get(FileDialogService), editors: context.container.get(EditorManager),
        workspace: context.container.get(WorkspaceService), fileService: context.container.get(FileService),
      });
    },
  }));
  rebind(TerminalFrontendContribution).to(GroupedTerminalFrontendContribution).inSingletonScope();
  bind(WidgetFactory).toDynamicValue(() => ({ id: terminalPanel.TERMINAL_PANEL_ID, createWidget: () => new TerminalPanel(translateWorkbench) }));
  bind(TerminalCreationHandler).toDynamicValue(context => new terminalPanel.TerminalPanelHandler(
    context.container.get(ApplicationShell), context.container.get(WidgetManager),
  )).inSingletonScope();
  require('./shell-command-env').bindEnvironmentOrderedShellCommandBuilder(rebind);
  bind(FrontendApplicationContribution).toDynamicValue(context => new nativeFilePicker.NativeInitialFile(
    context.container.get(EditorManager), context.container.get(WorkspaceService), context.container.get(MessageService), window, NativeFileURI, translateWorkbench,
  )).inSingletonScope();
  const LocalJsDebugTerminal = Symbol('YNXLocalJsDebugTerminal');
  bind(LocalJsDebugTerminal).toDynamicValue(context => new (require('./local-js-debug-terminal').LocalJsDebugTerminalContribution)(
    context.container.get(LocalWorkspaceContextApi), context.container.get(DebugSessionManager), context.container.get(TerminalService), context.container.get(MessageService),
  )).inSingletonScope();
  bind(CommandContribution).toService(LocalJsDebugTerminal);
  bind(FrontendApplicationContribution).toService(LocalJsDebugTerminal);
  const CppDebugTerminal = Symbol('YNXCppDebugTerminal');
  bind(CppDebugTerminal).toDynamicValue(context => new (require('./cpp-debug-terminal').CppDebugTerminalContribution)(
    context.container.get(LocalWorkspaceContextApi), context.container.get(TerminalService), context.container.get(DebugSessionManager), NativeFileURI, require('./local-js-debug-terminal').retainTerminalOutput, context.container.get(MessageService),
  )).inSingletonScope();
  bind(CommandContribution).toService(CppDebugTerminal);
  bind(FrontendApplicationContribution).toService(CppDebugTerminal);
  require('./native-trash-file-service').bindNativeTrash(bind, rebind, LocalWorkspaceContextApi, window);
  rebind(TerminalWidget).to(PythonTerminalWidget).inTransientScope();
  bind(PythonTerminalLifecycle).toDynamicValue(context => new PythonTerminalLifecycle(
    context.container.get(LocalWorkspaceContextApi), context.container.get(TerminalService), context.container.get(TerminalWatcher), context.container.get(DebugSessionManager),
  )).inSingletonScope();
  bind(CommandContribution).toService(PythonTerminalLifecycle);
  bind(FrontendApplicationContribution).toService(PythonTerminalLifecycle);
  bind(LocalWorkspaceContextApi).toDynamicValue(context => WebSocketConnectionProvider.createProxy(
    context.container, '/services/ynx-local-workbench-context',
  )).inSingletonScope();
  bind(FrontendApplicationContribution).toDynamicValue(context => {
    let uninstall, uninstallExtension, conflictNotifier;
    return {
      initialize() {
        const { FileResourceResolver } = require('@theia/filesystem/lib/browser/file-resource');
        const { BinaryBuffer, BinaryBufferReadable } = require('@theia/core/lib/common/buffer');
        const { toStream, Readable } = require('@theia/core/lib/common/stream');
        const { ApplicationError } = require('@theia/core/lib/common/application-error');
        const { ResourceError } = require('@theia/core/lib/common/resource');
        const { FileOperationError } = require('@theia/filesystem/lib/common/files');
        const { IDENTIFIED_NOT_FOUND, IDENTIFIED_CONFLICT, IDENTIFIED_DENIED } = require('./windows-identified-protocol');
        const { FileSystemMainImpl } = require('@theia/plugin-ext/lib/main/browser/file-system-main-impl');
        const { URI: VSCodeURI } = require('@theia/core/shared/vscode-uri');
        const URI = require('@theia/core/lib/common/uri').default;
        const contextApi = context.container.get(LocalWorkspaceContextApi);
        const identifiedRpc = WebSocketConnectionProvider.createProxy(context.container, '/services/ynx-windows-identified-file');
        const isConflict = error => ApplicationError.is(error) && error.code === IDENTIFIED_CONFLICT;
        const isNotFound = error => ApplicationError.is(error) && error.code === IDENTIFIED_NOT_FOUND;
        const isDenied = error => ApplicationError.is(error) && error.code === IDENTIFIED_DENIED;
        const identifiedEditor = require('./windows-identified-editor');
        conflictNotifier = identifiedEditor.createConflictNotifier(context.container.get(MessageService), context.container.get(DraftRecoveryContribution), require('./draft-recovery-rpc'), contextApi);
        uninstall = identifiedEditor.install(context.container.get(FileResourceResolver),
          contextApi, identifiedRpc,
          { BinaryBuffer, BinaryBufferReadable, toStream, readableToString: Readable.toString, onConflict: conflictNotifier.notify, crypto: globalThis.crypto,
            isNotFound,
            isConflict,
            isDenied,
            denied: (_uri, error, operation) => new FileOperationError(`Permission to ${operation === 'write' ? 'write' : 'read'} the original project file was denied.`, 6 /* FILE_PERMISSION_DENIED */, { cause: error }),
            notFound: (uri, error) => ResourceError.NotFound({ message: error.message, data: { uri } }) });
        uninstallExtension = require('./windows-identified-extension').install(FileSystemMainImpl.prototype, contextApi, identifiedRpc,
          { toUri: raw => new URI(VSCodeURI.revive(raw)), wrap: value => BinaryBuffer.wrap(value), isConflict, isNotFound, isDenied,
            fileError: (kind, original) => { const error = Error(original.message, { cause: original }); error.name = kind === 'missing' ? 'EntryNotFound' : 'NoPermissions'; return error; }, crypto: globalThis.crypto });
      },
      onStop() { uninstallExtension?.(); uninstall?.(); conflictNotifier?.dispose(); },
    };
  }).inSingletonScope();
  bind(FrontendApplicationContribution).toDynamicValue(context => {
    let releaseWorkspaceBoundary, releaseDebugPickReporting, releaseDebugFiles;
    return {
    onStart() {
      releaseWorkspaceBoundary ||= workspaceTextEdits.bindWorkspaceBoundary(context.container.get(WorkspaceService), context.container.get(LocalWorkspaceContextApi));
      releaseDebugFiles ||= require('./native-save-confirmation').bindDebugFileChanges(context.container.get(DebugSessionManager), context.container.get(FileService), context.container.get(LocalWorkspaceContextApi));
      workspaceTextEdits.setNotification(message => context.container.get(MessageService).warn(message));
      releaseDebugPickReporting ||= require('./debug-selection').installDebugPickReporting(require('@theia/debug/lib/browser/debug-prefix-configuration').DebugPrefixConfiguration.prototype, message => context.container.get(MessageService).error(String(nls.locale || '').startsWith('zh') ? '无法确认所选调试配置是否已启动。请先检查原调试会话，再启动其他会话。' : message));
      require('./test-profile-selection').setNotification(reason => context.container.get(MessageService).warn(
        reason === 'result-stale' ? (String(nls.locale || '').startsWith('zh') ? '测试已更改，原运行的结果没有附加到新测试。原输出仍可查看。' : 'The test changed. Results from the original run were not attached to the replacement; its output remains available.') :
        reason === 'run-unknown' ? (String(nls.locale || '').startsWith('zh') ? '测试启动结果未确认。请先检查原测试运行状态，再决定是否重试。' : 'The test start was not confirmed. Check the original test run before retrying.') :
        reason === 'no-profile' ? (String(nls.locale || '').startsWith('zh') ? '此测试没有可用的运行配置。请检查测试提供器或刷新测试列表后重试。' : 'No test profile is available for this test. Check the test provider or refresh the test list and try again.') :
        reason === 'picker' ? (String(nls.locale || '').startsWith('zh') ? '无法打开测试配置选择，未启动此项测试。请检查后重试。' : 'The test profile picker could not open. This test was not started; check the error and try again.') :
          (String(nls.locale || '').startsWith('zh') ? '测试、提供器或配置已更改，未启动测试。请刷新测试列表后重试。' : 'The test, provider or profile changed. No tests were started; refresh the test list and try again.')));
      require('./test-refresh-lifecycle').setNotification(errors => {
        console.error('Test discovery failed:', ...errors);
        return context.container.get(MessageService).warn(require('./test-refresh-lifecycle').failureMessage(errors, nls.locale));
      });
      require('./task-terminal-attachment').setMessageLocale(() => nls.locale);
      require('./task-terminal-attachment').setNotification(reason => context.container.get(MessageService).error(
        reason === 'input' ? (String(nls.locale || '').startsWith('zh') ? '终端输入未确认，请检查原终端状态后再重试。' : 'Terminal input was not confirmed. Check the original terminal before retrying.') :
          (String(nls.locale || '').startsWith('zh') ? '终端输出连接失败，请先确认原终端状态后再重试。' : 'Terminal output could not connect. Check the original terminal before retrying.')));
    },
    onStop() {
      const release = releaseWorkspaceBoundary; releaseWorkspaceBoundary = undefined;
      try { release?.(); } finally { try { releaseDebugFiles?.(); } finally { releaseDebugFiles = undefined; releaseDebugPickReporting?.(); releaseDebugPickReporting = undefined; require('./test-profile-selection').setNotification(); require('./test-refresh-lifecycle').setNotification(); } }
    },
  }; }).inSingletonScope();
  bind(OriginalProcessTaskResolver).to(ProcessTaskResolver).inSingletonScope();
  rebind(ProcessTaskResolver).toDynamicValue(context => new GeneratedCppTaskGuard(
    context.container.get(OriginalProcessTaskResolver), context.container.get(TaskConfigurations), context.container.get(MessageService), context.container.get(CommandRegistry), nls.locale,
  )).inSingletonScope();
  bind(OriginalBrowserStorage).to(LocalStorageService).inSingletonScope();
  rebind(LocalStorageService).toDynamicValue(context => new LocalWorkbenchStorage(
    context.container.get(OriginalBrowserStorage), WebSocketConnectionProvider.createProxy(context.container, '/services/ynx-local-workbench-storage'), context.container.get(MessageService), window, context.container.get(LocalWorkspaceContextApi),
  )).inSingletonScope();
  bind(FrontendApplicationContribution).toDynamicValue(context => new NativeWindowClose(
    context.container.get(WindowService), window, context.container.get(ShellLayoutRestorer), context.container.get(LocalStorageService),
    current => debugStatePersistence.persistDebugState([context.container.get(DebugConfigurationManager), context.container.get(BreakpointManager), context.container.get(DebugWatchManager)], current),
    () => context.container.get(DebugSessionManager), 5000, context.container.get(LocalWorkspaceContextApi), async () => { searchReplace.assertNoPendingSearchReplacements(); await context.container.get(DraftRecoveryContribution).flush(); searchReplace.assertNoPendingSearchReplacements(); }, 1000, 1000, 55000, searchReplace.assertNoPendingSearchReplacements,
    () => context.container.get(MessageService).error(String(nls.locale || '').startsWith('zh') ? '无法确认工作台已安全关闭。窗口仍保持打开；请检查未保存的更改和正在运行的任务。' : 'The workbench could not confirm a safe close. The window remains open; check unsaved changes and running tasks.'),
  )).inSingletonScope();
  bind(FrontendApplicationContribution).toDynamicValue(context => new NativeWorkbenchCommands(
    context.container.get(CommandRegistry), window, nls.locale, context.container.get(LocalWorkspaceContextApi),
  )).inSingletonScope();
  bind(CommandContribution).toDynamicValue(context => ({ registerCommands(commands) {
    const rpc = WebSocketConnectionProvider.createProxy(context.container, '/services/ynx-cpp-task-recovery');
    commands.registerCommand({ id: 'ynx.internal.cppTaskRecovery' }, { execute: frame => rpc.call(frame) });
  } }));
  bind(CommandContribution).toDynamicValue(context => ({ registerCommands(commands) {
    const rpc = WebSocketConnectionProvider.createProxy(context.container, '/services/ynx-ts-task-witness');
    commands.registerCommand({ id: 'ynx.internal.tsTaskWitness' }, { execute: request => rpc.query(request) });
  } }));
  bind(CommandContribution).toDynamicValue(context => ({ registerCommands(commands) {
    const rpc = WebSocketConnectionProvider.createProxy(context.container, '/services/ynx-evm-task-witness');
    commands.registerCommand({ id: 'ynx.internal.evmTaskWitness' }, { execute: request => rpc.query(request) });
    commands.registerCommand({ id: 'ynx.internal.evmTaskCancel' }, { execute: request => rpc.cancel(request) });
  } }));
  bind(CommandContribution).toDynamicValue(context => ({ registerCommands(commands) {
    const rpc = WebSocketConnectionProvider.createProxy(context.container, '/services/ynx-public-chain');
    commands.registerCommand({ id: 'ynx.internal.publicChainRead' }, { execute: (id, action, params) => rpc.read(id, action, params) });
    commands.registerCommand({ id: 'ynx.internal.publicChainCancel' }, { execute: id => rpc.cancel(id) });
  } }));
  bind(CommandContribution).toDynamicValue(context => ({ registerCommands(commands) {
    const rpc = WebSocketConnectionProvider.createProxy(context.container, '/services/ynx-project-services');
    const pending = new Set();
    window.addEventListener('pagehide', () => { for (const id of pending) rpc.cancel(id); pending.clear(); });
    commands.registerCommand({ id: 'ynx.project.current', label: 'YNX: Inspect current project services' }, { execute: async () => {
      const id = window.crypto.randomUUID(); pending.add(id);
      try {
        const value = await rpc.read(id, 'project', {});
        if (!pending.has(id)) return;
        const project = value.project.project;
        await context.container.get(MessageService).info(`YNX project: ${value.selection.projectId} · Read: ${project.read ? 'allowed' : 'unavailable'} · Publish: ${project.publish ? 'allowed' : 'unavailable'}`);
        return value;
      } catch (error) { if (pending.has(id)) await context.container.get(MessageService).error(`Project services unavailable: ${error?.message || 'request cancelled'}`); }
      finally { pending.delete(id); }
    } });
    commands.registerCommand({ id: 'ynx.internal.projectServiceRead' }, { execute: (id, action, input) => rpc.read(id, action, input) });
    commands.registerCommand({ id: 'ynx.internal.projectServiceCancel' }, { execute: id => rpc.cancel(id) });
  } }));
  bind(CommandContribution).toDynamicValue(context => ({ registerCommands(commands) {
    const rpc = WebSocketConnectionProvider.createProxy(context.container, '/services/ynx-local-ai');
    const caller = createLocalAICommandCaller(rpc, async (review, signal) => {
      const { ConfirmDialog } = require('@theia/core/lib/browser/dialogs');
      const text = document.createElement('pre'); text.textContent = review.model + '\n\n' + review.wirePrompt;
      text.style.whiteSpace = 'pre-wrap'; text.style.maxHeight = '60vh'; text.style.overflow = 'auto';
      const chinese = nls.locale?.toLowerCase().startsWith('zh');
      const dialog = new ConfirmDialog({ title: chinese ? '批准 AI 请求' : 'Approve AI request', msg: text,
        ok: chinese ? '仅发送一次' : 'Send once', cancel: chinese ? '取消' : 'Cancel' });
      const abort = () => dialog.close(); signal.addEventListener('abort', abort, { once: true });
      try { if (signal.aborted) return false; return await dialog.open() === true; }
      finally { signal.removeEventListener('abort', abort); }
    });
    commands.registerCommand({ id: 'ynx.internal.localAICall' }, { execute: (id, action, body) => caller.call(id, action, body) });
    commands.registerCommand({ id: 'ynx.internal.localAICancel' }, { execute: id => caller.cancel(id) });
  } }));
  bind(NativeWalletService).toDynamicValue(context => new NativeWalletService(window,
    require('./wallet-admission-protocol').createAdmissionProxy(WebSocketConnectionProvider.createProxy(context.container, '/services/ynx-wallet-admission')),
    require('./project-contracts-rpc').createProjectContractsRPC(WebSocketConnectionProvider.createProxy(context.container,'/services/ynx-project-services'),window))).inSingletonScope();
  bind(FrontendApplicationContribution).toService(NativeWalletService);
  bind(WidgetFactory).toDynamicValue(context=>({id:CONTRACT_DEPLOYMENT_ID,createWidget:()=>new ContractDeploymentWidget(context.container.get(NativeWalletService).projectContracts,window,context.container.get(CommandRegistry),translateWorkbench)}));
  bind(ContractDeploymentContribution).toDynamicValue(context=>new ContractDeploymentContribution(context.container.get(WidgetManager),context.container.get(ApplicationShell),translateWorkbench)).inSingletonScope();
  bind(CommandContribution).toService(ContractDeploymentContribution);bind(MenuContribution).toService(ContractDeploymentContribution);
  bind(WidgetFactory).toDynamicValue(context => ({ id: NATIVE_WALLET_ID, createWidget: () => new NativeWalletWidget(context.container.get(NativeWalletService)) }));
  bind(NativeWalletContribution).toDynamicValue(context => new NativeWalletContribution(context.container.get(WidgetManager), context.container.get(ApplicationShell))).inSingletonScope();
  bind(CommandContribution).toService(NativeWalletContribution);
  bind(MenuContribution).toService(NativeWalletContribution);
  bind(WidgetFactory).toDynamicValue(context => ({ id: ECOSYSTEM_ID, createWidget: () => new EcosystemSidebarWidget(context.container.get(CommandRegistry), context.container.get(MessageService), translateWorkbench) }));
  bind(EcosystemSidebarContribution).toDynamicValue(context => new EcosystemSidebarContribution(context.container.get(WidgetManager), context.container.get(ApplicationShell), translateWorkbench)).inSingletonScope();
  bind(CommandContribution).toService(EcosystemSidebarContribution);
  bind(MenuContribution).toService(EcosystemSidebarContribution);
  bind(FrontendApplicationContribution).toService(EcosystemSidebarContribution);
  bind(WorkbenchControlsContribution).toDynamicValue(context => new WorkbenchControlsContribution({
    commands: context.container.get(CommandRegistry), shell: context.container.get(ApplicationShell),
    contextKeys: context.container.get(ContextKeyService),
    editors: context.container.get(EditorManager), messages: context.container.get(MessageService),
    workspace: context.container.get(WorkspaceService), preferences: context.container.get(PreferenceService),
    debugConfigurations: context.container.get(DebugConfigurationManager),
    translate: translateWorkbench, contextMenus: context.container.get(ContextMenuRenderer),
    views: { explorer: context.container.get(FileNavigatorContribution), search: context.container.get(SearchInWorkspaceFrontendContribution),
      scm: context.container.get(ScmContribution), debug: context.container.get(DebugFrontendApplicationContribution),
      extensions: context.container.get(VSXExtensionsContribution), problems: context.container.get(ProblemContribution),
      output: context.container.get(OutputContribution), console: context.container.get(DebugConsoleContribution) },
  })).inSingletonScope();
  bind(FrontendApplicationContribution).toService(WorkbenchControlsContribution);
  bind(TabBarToolbarContribution).toService(WorkbenchControlsContribution);
  bind(MenuContribution).toService(WorkbenchControlsContribution);
  bind(CommandContribution).toService(WorkbenchControlsContribution);
  bind(LocalWorkspaceContext).toDynamicValue(context => new LocalWorkspaceContext(
    context.container.get(WorkspaceService), context.container.get(LocalWorkspaceContextApi),
    context.container.get(CommandRegistry), context.container.get(MessageService), window, translateWorkbench,
  )).inSingletonScope();
  bind(CommandContribution).toService(LocalWorkspaceContext);
  bind(FrontendApplicationContribution).toService(LocalWorkspaceContext);
  bind(FrontendApplicationContribution).toDynamicValue(context => new (require('./local-python-defaults').LocalPythonDefaults)(
    context.container.get(LocalWorkspaceContextApi), context.container.get(PreferenceSchemaService),
  )).inSingletonScope();
  bind(FrontendApplicationContribution).toDynamicValue(context => new LocalTerminalDefaults(
    context.container.get(LocalWorkspaceContextApi),
    context.container.get(PreferenceSchemaService),
    { preferences: context.container.get(PreferenceService), terminalPrototype: require('@theia/terminal/lib/browser/terminal-widget-impl').TerminalWidgetImpl.prototype,
      shouldAdapt: () => require('@theia/core/lib/common').OS.backend.isOSX },
  )).inSingletonScope();
  rebind(KeybindingRegistry).to(YnxKeybindingRegistry).inSingletonScope();
  bind(CommandContribution).toDynamicValue(context => new LanguageCommandReadiness(
    context.container.get(EditorManager), context.container.get(HostedPluginSupport), context.container.get(MonacoCommandService), context.container.get(WorkspaceService),
  )).inSingletonScope();
  bind(FrontendApplicationContribution).toDynamicValue(context => new JsonSchemaPolicyStatus(
    context.container.get(EditorManager), context.container.get(PreferenceService), context.container.get(StatusBar),
  )).inSingletonScope();
  bind(CommandContribution).toDynamicValue(context => ({
    registerCommands(registry) {
      taskRestoration.registerCommands(registry);
      registry.registerCommand({ id: 'ynx.workbench.inspectSearchReleases', category: 'YNX', label: 'Check Search Replacement Release Status' }, {
        execute: () => searchReplace.reportSearchModelReleases(context.container.get(MessageService)),
      });
      require('./go-task-terminal-ownership').registerCommands(registry, () => ({
        manager:context.container.get(require('@theia/task/lib/browser/task-terminal-widget-manager').TaskTerminalWidgetManager),
        picker:context.container.get(require('@theia/core/lib/common/quick-pick-service').QuickPickService),
        messages:context.container.get(MessageService),
        outputs:context.container.get(require('@theia/output/lib/browser/output-channel').OutputChannelManager),
      }), nls.locale);
      registry.registerCommand({ id: 'ynx.workbench.selectGoToolchain' }, {
        execute: (...args) => selectNativeGoToolchain(window, ...args),
      });
      registry.registerCommand({ id: 'ynx.workbench.reloadWindow', category: 'Developer', label: 'Reload Window' }, {
        execute: () => registry.executeCommand('workbench.action.reloadWindow'),
      });
    },
  })).inSingletonScope();
  bind(UserKeybindingsContribution).toDynamicValue(context => new UserKeybindingsContribution(
    context.container.get(FileService), context.container.get(EnvVariablesServer), context.container.get(EditorManager),
    context.container.get(KeybindingRegistry), context.container.get(MessageService),
  )).inSingletonScope();
  bind(CommandContribution).toService(UserKeybindingsContribution);
  bind(FrontendApplicationContribution).toService(UserKeybindingsContribution);
  bind(WorkspaceKeybindingsContribution).toDynamicValue(context => new WorkspaceKeybindingsContribution(
    context.container.get(FileService), context.container.get(EnvVariablesServer), context.container.get(EditorManager),
    context.container.get(KeybindingRegistry), context.container.get(MessageService), context.container.get(WorkspaceService),
  )).inSingletonScope();
  bind(CommandContribution).toService(WorkspaceKeybindingsContribution);
  bind(FrontendApplicationContribution).toService(WorkspaceKeybindingsContribution);
  bind(ShortcutSettings).toDynamicValue(context => new ShortcutSettings(
    context.container.get(UserKeybindingsContribution), context.container.get(WorkspaceKeybindingsContribution),
  )).inSingletonScope();
  bind(WidgetFactory).toDynamicValue(context => ({ id: KEYBOARD_SHORTCUTS_ID, createWidget: () => new KeyboardShortcutsWidget(
    context.container.get(ShortcutSettings), context.container.get(KeybindingRegistry), context.container.get(CommandRegistry),
  ) }));
  bind(KeyboardShortcutsContribution).toDynamicValue(context => new KeyboardShortcutsContribution(
    context.container.get(WidgetManager), context.container.get(ApplicationShell),
  )).inSingletonScope();
  bind(CommandContribution).toService(KeyboardShortcutsContribution);
  bind(KeybindingContribution).toService(KeyboardShortcutsContribution);
  bind(MenuContribution).toService(KeyboardShortcutsContribution);
  bind(CommandContribution).toDynamicValue(context => new DebugSelectionContribution(
    context.container.get(CommandRegistry), context.container.get(EditorManager), context.container.get(DebugConfigurationManager),
    context.container.get(DebugFrontendApplicationContribution),
  )).inSingletonScope();
  bind(FrontendApplicationContribution).toDynamicValue(context => ({
    async onStart() {
      const registry = context.container.get(ProblemMatcherRegistry);
      await registry.onReady();
      // Standard VS Code GCC/Clang tasks refer to $gcc. The composed framework
      // lacks this matcher, so otherwise valid tasks fail schema validation.
      if (!registry.get('gcc')) registry.register({ name: 'gcc', label: 'GCC / Clang', owner: 'cpp', source: 'gcc',
        fileLocation: ['relative', '${workspaceFolder}'],
        pattern: { regexp: '^(.+):(\\d+):(\\d+):\\s+(warning|error|fatal error):\\s+(.*)$', file: 1, line: 2, column: 3, severity: 4, message: 5 },
      });
    },
  })).inSingletonScope();
  bind(DraftRecoveryContribution).toDynamicValue(context => new DraftRecoveryContribution(
    context.container.get(EditorManager), WebSocketConnectionProvider.createProxy(context.container, '/services/ynx-draft-recovery'),
    context.container.get(MessageService), context.container.get(FrontendApplicationStateService),
  )).inSingletonScope();
  bind(FrontendApplicationContribution).toService(DraftRecoveryContribution);
  const WindowsSaveRecovery = Symbol('YNXWindowsSaveRecovery');
  bind(WindowsSaveRecovery).toDynamicValue(context => new (require('./windows-save-recovery').WindowsSaveRecovery)(
    context.container.get(LocalWorkspaceContextApi), WebSocketConnectionProvider.createProxy(context.container, '/services/ynx-windows-save-recovery'), context.container.get(MessageService),
    context.container.get(require('@theia/core/lib/common/quick-pick-service').QuickPickService), context.container.get(DraftRecoveryContribution), require('./draft-recovery-rpc'),
  )).inSingletonScope();
  bind(FrontendApplicationContribution).toService(WindowsSaveRecovery);
  bind(CommandContribution).toService(WindowsSaveRecovery);
  bind(FrontendApplicationContribution).toDynamicValue(context => new (require('./windows-local-readiness').WindowsLocalReadiness)(
    context.container.get(LocalWorkspaceContextApi), WebSocketConnectionProvider.createProxy(context.container, '/services/ynx-draft-recovery'),
    context.container.get(FrontendApplicationStateService), window, context.container.get(DraftRecoveryContribution),
  )).inSingletonScope();
  rebind(VSXExtension).to(YnxVSXExtension);
  rebind(ViewContainer.Factory).toFactory(context => options => {
    const child = context.container.createChild();
    child.bind(ViewContainerIdentifier).toConstantValue(options);
    child.bind(YnxViewContainer).toSelf().inSingletonScope();
    return child.get(YnxViewContainer);
  });
  bind(KeybindingContribution).toConstantValue({
    registerKeybindings(registry) {
      // Close the active main tab after a modal cancellation as well. Requiring
      // text focus made a repeated close silently fail when the dialog retired.
      require('./default-keybindings').registerDefaultKeybindings(registry, CommonCommands.CLOSE_MAIN_TAB.id);
    },
  });
  bind(FrontendApplicationContribution).toConstantValue({
    onStart(application) {
      const panel = application.shell.topPanel;
      if (panel.node.querySelector('.ynx-workbench-brand')) return;
      const brand = document.createElement('div'); brand.className = 'ynx-workbench-brand';
      const image = document.createElement('img'); image.src = typeof logo === 'string' ? logo : logo.default; image.alt = 'YNX';
      const title = document.createElement('strong'); title.textContent = 'YNX Developer';
      brand.append(image, title);
      const chain = document.createElement('button'); chain.type = 'button';
      chain.className = 'ynx-chain-entry'; chain.textContent = 'YNX Chain';
      chain.setAttribute('aria-label', translateWorkbench('ecosystemTitle', 'YNX Ecosystem'));
      chain.addEventListener('click', async () => {
        const commands = context.container.get(CommandRegistry);
        try { await commands.executeCommand('ynx.workbench.ecosystem'); }
        catch (error) { context.container.get(MessageService).error(error.message || String(error)); }
      });
      brand.append(chain);
      const widget = new Widget({ node: brand }); widget.id = 'ynx-workbench-brand';
      panel.insertWidget(0, widget); panel.show();
    },
  });
});
