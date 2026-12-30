#!/usr/bin/env python3
"""Run the actual Windows MainWindow C# handlers with explicit UI/engine doubles.

No Windows binary is installed or launched. Only the isolated profile uses real
BCL file I/O. Async event signatures become Tasks so the test can await them.
"""
import argparse
import hashlib
import importlib.util
import json
import os
import re
from pathlib import Path
import shutil
import subprocess
import time
import xml.etree.ElementTree as ET

HERE = Path(__file__).resolve().parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output', type=Path, required=True)
parser.add_argument('--dotnet', default='dotnet')
parser.add_argument('--source', type=Path, default=HERE.parent / 'YNXBrowser.Windows/MainWindow.xaml.cs')
parser.add_argument('--ui-flow-source', type=Path, default=HERE / 'native-ui/Flows.cs')
args = parser.parse_args()
out = args.output.resolve()
out.mkdir(mode=0o700, parents=True, exist_ok=False)
project = out / 'project'
project.mkdir()
contract_spec = importlib.util.spec_from_file_location('ynx_vm_guide_contract', HERE / 'test-vm-guide-contract.py')
contract_module = importlib.util.module_from_spec(contract_spec)
contract_spec.loader.exec_module(contract_module)
if args.source.with_name('MainWindow.xaml').is_file():
    vm_guide_contract = contract_module.evaluate(args.source.parent.parent)
else:
    default_source = HERE.parent / 'YNXBrowser.Windows/MainWindow.xaml.cs'
    vm_guide_contract = {
        'status': 'FAIL' if args.source.resolve() == default_source.resolve() else 'NOT_TESTED',
        'boundary': 'STATIC_SOURCE_AND_CONTRAST_ONLY_NOT_CSHARP_OR_WINDOWS_RUNTIME',
        'reason': 'The retained controller snapshot has no XAML companion.'}

raw = args.source.read_bytes()
source = raw.decode().replace('\r\n', '\n')
ui_flow_raw = args.ui_flow_source.read_bytes()
ui_flow = ui_flow_raw.decode().replace('\r\n', '\n')
# Compile the actual UIA option formatter alongside the production tab title.
# The retained QA7 preimage has the same expression inline in SelectSecondary.
formatter = re.search(r'static string DeferredTabTitle\(string title\)\s*=>\s*("(?:\\.|[^"\\])*")\s*\+\s*title;', ui_flow)
if formatter:
    deferred_literal = formatter[1]
else:
    matches = re.findall(r'Name\(x\)\s*==\s*("(?:\\.|[^"\\])*")\s*\+\s*origin\.Title', ui_flow)
    if len(matches) != 1:
        raise ValueError('Expected the exact deferred-tab UIA formatter')
    deferred_literal = matches[0]
(out / 'Flows.original.cs').write_bytes(ui_flow_raw)
assert source.count('async void ClearData(') == 1
adapted = source.replace('async void ClearData(', 'async Task ClearData(', 1)
address_is_async = 'async void AddressKey(' in source
if address_is_async:
    adapted = adapted.replace('async void AddressKey(', 'async Task AddressKey(', 1)
(out / 'MainWindow.original.cs').write_bytes(raw)
(out / 'driver.py').write_bytes(Path(__file__).read_bytes())
has_home = 'async Task SubmitHome()' in source
if has_home:
    adapted = adapted.replace('async void HomeKey(', 'async Task HomeKey(', 1)
    adapted = adapted.replace('async void Home(', 'async Task Home(', 1)
has_reopen = 'async void OpenReviewedAddress(' in source
if has_reopen:
    adapted = adapted.replace('async void OpenReviewedAddress(', 'async Task OpenReviewedAddress(', 1)
(project / 'MainWindow.cs').write_text(adapted, encoding="utf-8")
# Compile the real selector event and its last pre-launch check. Substitute
# only the installed kit and the Win32/WPF boundary. No process can be started.
route = args.source.with_name('RouteVM.cs')
if route.is_file():
    route_raw = route.read_bytes()
    original = route_raw.decode('utf-8').replace('\r\n', '\n')
    ui = original[original.index('    void SetCompanionStatus('):].split('\n}\n', 1)[0]
    assert 'Process.Start' not in ui
    assert ui.count('async void OpenVmSetup(') == ui.count('Task.Run(InstalledRouteVM.Verify)') == 1
    ui = ui.replace('async void OpenVmSetup(', 'async Task OpenVmSetup(').replace(
        'Task.Run(InstalledRouteVM.Verify)', 'TestVerifyCompanion()')
    (out / 'RouteVM.original.cs').write_bytes(route_raw)
else:
    route_raw = None
    ui = 'Task OpenVmSetup(object sender, RoutedEventArgs e) => throw new NotSupportedException();'
resume = 'ResumeOnionEdit(OnionResume, new());' if 'void ResumeOnionEdit(' in source else 'throw new NotSupportedException();'
dismiss = 'CloseOnionNotice(this, new());' if 'void CloseOnionNotice(' in source else 'throw new NotSupportedException();'
(project / 'CompanionAccessors.cs').write_text("""using System;
using System.Threading.Tasks;
using System.ComponentModel;
using System.Windows;
using System.Windows.Interop;
namespace YNXBrowser.Windows;
public partial class MainWindow {
 public Task TestOnionClick() => TestHost.Track(OpenVmSetup(OnionLauncher, new()));
 public Task TestMenuClick() => TestHost.Track(OpenVmSetup(new System.Windows.Controls.MenuItem(), new()));
 public void TestOnionResume() => """ + resume + """
 public void TestOnionDismiss() => """ + dismiss + '\n' + ui + '\n}\n')
chrome = args.source.with_name('BrowserChrome.cs')
if chrome.is_file():
    shutil.copy2(chrome, project / chrome.name)
    resize = 'ArrangeNavigation(this, new System.Windows.SizeChangedEventArgs(width))'
else:
    # Retained controllers without this feature should still compile for comparison.
    resize = 'throw new System.NotSupportedException("No responsive toolbar in this source")'
(project / 'ChromeAccessors.cs').write_text(
    'namespace YNXBrowser.Windows; public partial class MainWindow { public void TestChromeWidth(double width) => '
    + resize + '; }\n')
shutil.copy2(args.source.with_name('AddressPolicy.cs'), project / 'AddressPolicy.cs')
if 'new LocalDocsWindow(' in source:
    shutil.copy2(args.source.with_name('LocalDocSearch.cs'), project / 'LocalDocSearch.cs')
    shutil.copy2(args.source.parent.parent.parent / 'linux/search/python-docs.json', project / 'python-docs.json')
if 'DownloadTarget.Fresh(' in source:
    shutil.copy2(args.source.with_name('DownloadTarget.cs'), project / 'DownloadTarget.cs')
if 'new LibraryWindow(' in source:
    shutil.copy2(args.source.with_name('LibraryRecords.cs'), project / 'LibraryRecords.cs')
for name in ['SessionLifecycleDoubles.cs', 'SessionLifecycleChecks.cs']:
    shutil.copy2(HERE / name, project / name)
address_call = 'return TestHost.Track(AddressKey(this,args));' if address_is_async else 'AddressKey(this,args);return Task.CompletedTask;'
(project / 'TestAccessors.cs').write_text('''using System;
using System.Threading.Tasks;
using System.ComponentModel;
using System.Windows;
using System.Windows.Input;
using Microsoft.Web.WebView2.Core;
namespace YNXBrowser.Windows;
public partial class MainWindow {
 public MainWindow(string isolatedStateFile){state=isolatedStateFile;InitializeComponent();LoadSearch();}
 public void TestDelayRecovery(Task signal){
  async Task<T> Read<T>(Func<string,Task<T>> worker){
   await signal;return await worker(state);
  }
  initialRecovery=Read(BeginRecoveryRead);
 }
 public Task TestOpenPicker(){PickerOpened(this,EventArgs.Empty);return TestHost.Track(picker?.Tab.Startup??Task.CompletedTask);}
 public void TestDismissPicker()=>PickerClosed(this,EventArgs.Empty);
 public CoreWebView2? TestUnassigned()=>picker?.Tab.CreatedView?.CoreWebView2;
 public string TestAddressText=>Address.Text;
 public string TestIdentity=>Identity.Text;
 public int TestSelected=>Tabs.SelectedIndex;
 public string? TestEngine=>Selection?.Engine;
 public void TestChoose(string name,string template="")=>Choose(new(name,template));
 public void TestShow(int index)=>Show(all[index].State.Id);
 public Task TestSelect(int index){TestShow(index);return TestHost.Track(all[index].Startup);}
 public int TestViewCount=>all.FindAll(x=>x.CreatedView!=null).Count;
 public string TestTitle(int index)=>tabTitles[index];
 public static string TestDeferredTitle(string title)=>DEFERRED_LITERAL + title;
 public Task TestCloseTab()=>TestHost.Track(CloseActive());
 public void TestStop()=>Stop(this,new RoutedEventArgs());
 public Task TestSubmit()=>TestHost.Track(SubmitAddress());
 public void TestDraft(string text){Address.Text=text;AddressEdited(this,new System.Windows.Controls.TextChangedEventArgs());}
 public Task TestRestore()=>TestHost.Track(Restore());
 public Task TestOpen(string url,bool privacy=false)=>TestHost.Track(Open(url,privacy));
 public Task TestClear()=>TestHost.Track(ClearData(this,new RoutedEventArgs()));
 public void TestClose(bool cancel=false)=>OnClosing(this,new CancelEventArgs(cancel));
 public void TestSave()=>Save();
 public Task TestWrites()=>navigationWrites;
 public void TestHoldWriter(Task task) { if (!navigationWrites.IsCompleted) throw new InvalidOperationException(); navigationWrites=task; }
 public int TestCount=>all.Count;
 public bool TestTabKey(System.Windows.Input.Key key, System.Windows.Input.ModifierKeys modifiers, bool repeat=false) {
  var previous=System.Windows.Input.Keyboard.Modifiers;
  try {
   System.Windows.Input.Keyboard.Modifiers=modifiers;
   var args=new System.Windows.Input.KeyEventArgs{Key=key,IsRepeat=repeat};
   OnKeyDown(this,args);return args.Handled;
  } finally {System.Windows.Input.Keyboard.Modifiers=previous;}
 }

 public int TestPrivateCount=>all.FindAll(x=>x.State.Private).Count;
 public string TestStatus=>Security.Text;
 public CoreWebView2 TestCore(int index)=>all[index].View.CoreWebView2;
 public Task TestAddress(int index,string url){
  Show(all[index].State.Id);Address.Text=url;
  var args=new KeyEventArgs{Key=Key.Enter};
  ADDRESS_CALL
 }
}
'''.replace('ADDRESS_CALL', address_call).replace('DEFERRED_LITERAL', deferred_literal))
ui_accessors = """namespace YNXBrowser.Windows;
public partial class MainWindow {
 public bool TestHasHome => true;
 public string TestHomeText => HomeInput.Text;
 public string TestMode => ModeLabel.Text;
 public int TestRevealCount => TabStrip.ScrollRequests;
 public int TestStripSelected => TabStrip.SelectedIndex;
 public void TestHomeDraft(string text){HomeInput.Text=text;HomeEdited(this,new System.Windows.Controls.TextChangedEventArgs());}
 public System.Threading.Tasks.Task TestHomeOpen()=>TestHost.Track(Home(this,new System.Windows.RoutedEventArgs()));
 public System.Threading.Tasks.Task TestHomeSubmit()=>TestHost.Track(SubmitHome());
 public System.Threading.Tasks.Task TestHomeEnter()=>TestHost.Track(HomeKey(this,new System.Windows.Input.KeyEventArgs{Key=System.Windows.Input.Key.Enter}));
 public void TestStripSelect(int index){TabStrip.SelectedIndex=index;StripChanged(this,new System.Windows.Controls.SelectionChangedEventArgs());}
 public void TestModeInformation()=>ModeInformation(this,new System.Windows.RoutedEventArgs());

}
""" if has_home else """namespace YNXBrowser.Windows;
public partial class MainWindow {
 public bool TestHasHome => false;
 public string TestHomeText => HomeInput.Text;
 public string TestMode => ModeLabel.Text;
 public int TestRevealCount => 0;
 public int TestStripSelected => -1;
 public void TestHomeDraft(string text)=>throw new System.NotSupportedException("QA7 native home unavailable");
 public System.Threading.Tasks.Task TestHomeOpen()=>throw new System.NotSupportedException("QA7 native home unavailable");
 public System.Threading.Tasks.Task TestHomeSubmit()=>throw new System.NotSupportedException("QA7 native home unavailable");
 public System.Threading.Tasks.Task TestHomeEnter()=>throw new System.NotSupportedException("QA7 native home unavailable");
 public void TestStripSelect(int index)=>throw new System.NotSupportedException("QA7 tab strip unavailable");
 public void TestModeInformation()=>throw new System.NotSupportedException("QA7 mode information unavailable");
}
"""
ui_accessors += """
public partial class MainWindow {
 public string? TestOnceEngine => active?.OnceSearch?.Engine;
 public void TestOnceOpen() => OpenOnceSearch(this,new());
 public void TestOnceCancel() => CancelOnceSearch(this,new());
 public void TestOnceHomeFocus(){HomeInput.Focus();RememberSearchField(HomeInput,new());}
 public void TestOnceTemplate(string value){OnceTemplate.Text=value;ApplyOnceTemplate(this,new());}
}
""" if 'void OpenOnceSearch(' in source else """
public partial class MainWindow {
 public string? TestOnceEngine => null;
 public void TestOnceOpen()=>throw new System.NotSupportedException();
 public void TestOnceCancel()=>throw new System.NotSupportedException();
 public void TestOnceHomeFocus()=>throw new System.NotSupportedException();
 public void TestOnceTemplate(string value)=>throw new System.NotSupportedException();
}
"""
ui_accessors += """public partial class MainWindow {
 public void TestReopenMenu()=>ReopenClosedTab(ReopenItem,new());
 public void TestReviewBack()=>Back(this,new());
 public int TestClosedPages=>closedPages.Count;
 public System.Threading.Tasks.Task TestReviewButton()=>TestHost.Track(OpenReviewedAddress(ReviewOpenButton,new()));
}
""" if has_reopen else """public partial class MainWindow {
 public void TestReopenMenu()=>throw new System.NotSupportedException();
 public void TestReviewBack()=>throw new System.NotSupportedException();
 public int TestClosedPages=>0;
 public System.Threading.Tasks.Task TestReviewButton()=>throw new System.NotSupportedException();
}
"""
(project / 'UiAccessors.cs').write_text(ui_accessors)
has_vm_guide = 'void ShowVmGuide(object sender, RoutedEventArgs e)' in source
vm_accessors = """namespace YNXBrowser.Windows;
public partial class MainWindow {
 public bool TestHasVmGuide => true;
 public void TestVmGuide()=>ShowVmGuide(this,new System.Windows.RoutedEventArgs());
 public bool TestVmGuideKey(){
  var previous=System.Windows.Input.Keyboard.Modifiers;
  try {
   System.Windows.Input.Keyboard.Modifiers=System.Windows.Input.ModifierKeys.Control|System.Windows.Input.ModifierKeys.Shift;
   var key=new System.Windows.Input.KeyEventArgs{Key=System.Windows.Input.Key.P};
   OnKeyDown(this,key);return key.Handled;
  } finally {System.Windows.Input.Keyboard.Modifiers=previous;}
 }
}
""" if has_vm_guide else """namespace YNXBrowser.Windows;
public partial class MainWindow {
 public bool TestHasVmGuide => false;
 public void TestVmGuide()=>throw new System.NotSupportedException("VM guide unavailable");
 public bool TestVmGuideKey()=>false;
}
"""
# Keep archived sources compilable without inventing an architecture recommendation.
if 'ReferenceEquals(sender, ModeGuideEntry)' in source:
    vm_accessors += """
public partial class MainWindow {
 public void TestNetworkGuide()=>ShowVmGuide(ModeGuideEntry,new());
 public void TestGuideAddressFocus(){Address.Focus();RememberSearchField(Address,new());}
 public void TestCloseGuideButton(){VmHelpClose.Focus();CloseVmGuide(VmHelpClose,new());}
 public void TestCloseInactiveGuide()=>CloseVmGuide(VmHelpClose,new());
}
"""
else:
    vm_accessors += """
public partial class MainWindow {
 public void TestNetworkGuide()=>throw new System.NotSupportedException();
 public void TestGuideAddressFocus()=>throw new System.NotSupportedException();
 public void TestCloseGuideButton()=>throw new System.NotSupportedException();
 public void TestCloseInactiveGuide()=>throw new System.NotSupportedException();
}
"""
vm_arch_call = ('VmGuideFor(architecture)' if 'static string VmGuideFor(Architecture architecture)' in source
                else 'throw new System.NotSupportedException("VM system architecture guide unavailable")')
vm_accessors += """public partial class MainWindow {
 public static string TestVmGuideFor(System.Runtime.InteropServices.Architecture architecture) => """ + vm_arch_call + """;
}
"""
vm_accessors += """public partial class MainWindow {
 public System.Threading.Tasks.Task TestVmCheck()=>CheckInstalledVmAsync(this,new());
 public void TestSetPickerBusy(bool busy)=>vmPickerInUse=busy;
}
""" if 'Task CheckInstalledVmAsync(' in source else """
public partial class MainWindow {
 public System.Threading.Tasks.Task TestVmCheck()=>throw new System.NotSupportedException("No inspection command");
 public void TestSetPickerBusy(bool busy)=>throw new System.NotSupportedException();
}
"""
(project / 'VmGuideAccessors.cs').write_text(vm_accessors)

inline_tabs = 'async Task CloseTabById(Guid? id)' in source
inline_accessors = """using System;
using System.Linq;
using System.Threading.Tasks;
namespace YNXBrowser.Windows;
public partial class MainWindow {
 public bool TestHasInlineClose => true;
 public int TestPickerCount => (int)(Tabs.Tag ?? -1);
 public int TestActiveCloseCount => tabLabels.Count(label => label.CloseAutomationId == "CloseTab");
 public string TestCloseId(int index) => tabLabels[index].CloseAutomationId;
 public Task TestCloseIndex(int index)=>TestHost.Track(CloseTabById(all[index].State.Id));
 public Task TestCloseStale(Guid id)=>TestHost.Track(CloseTabById(id));
 public Guid TestTabId(int index)=>all[index].State.Id;
}
""" if inline_tabs else """using System;
using System.Threading.Tasks;
namespace YNXBrowser.Windows;
public partial class MainWindow {
 public bool TestHasInlineClose => false;
 public int TestPickerCount => -1;
 public int TestActiveCloseCount => 1;
 public string TestCloseId(int index) => "CloseTab";
 public Task TestCloseIndex(int index)=>throw new NotSupportedException("QA7 has no tab-specific close entry");
 public Task TestCloseStale(Guid id)=>throw new NotSupportedException("QA7 has no tab-specific close entry");
 public Guid TestTabId(int index)=>all[index].State.Id;
}
"""
(project / 'InlineTabAccessors.cs').write_text(inline_accessors)
finder_accessors = """
using System.Linq;
using System.Windows.Input;
namespace YNXBrowser.Windows;
public partial class MainWindow {
 public void TestFindText(string text){TabFindInput.Text=text;TabFindEdited(this,new());}
 public string[] TestHits()=>TabFindResults.Items.Cast<TabFindHit>().Select(hit=>hit.Label).ToArray();
 public bool TestFinderKey(Key key){var args=new KeyEventArgs{Key=key};TabFinderKey(this,args);return args.Handled;}
}
""" if 'void FindTabs(object sender,' in source else """
using System;
using System.Windows.Input;
namespace YNXBrowser.Windows;
public partial class MainWindow {
 public void TestFindText(string text)=>throw new NotSupportedException();
 public string[] TestHits()=>throw new NotSupportedException();
 public bool TestFinderKey(Key key)=>throw new NotSupportedException();
}
"""
finder_open = 'FinderIsOpen' if 'bool FinderIsOpen =>' in source else 'TabFinder.IsOpen'
finder_accessors += 'public partial class MainWindow { public bool TestFinderOpen => ' + finder_open + '; }'
(project / 'FinderAccessors.cs').write_text(finder_accessors)


(project / 'Lifecycle.csproj').write_text('''<Project Sdk="Microsoft.NET.Sdk">
 <PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net8.0</TargetFramework><Nullable>enable</Nullable><UseSharedCompilation>false</UseSharedCompilation><NuGetAudit>false</NuGetAudit></PropertyGroup>
 <ItemGroup><EmbeddedResource Condition="Exists('python-docs.json')" Include="python-docs.json" LogicalName="YNXBrowser.Windows.Search.python-docs.json" /></ItemGroup>
</Project>
''')
(project / 'NuGet.Config').write_text('<configuration><packageSources><clear /></packageSources></configuration>')
env = dict(os.environ)
env.update(DOTNET_CLI_HOME=str(out / 'dotnet-home'), DOTNET_CLI_TELEMETRY_OPTOUT='1',
           DOTNET_SKIP_FIRST_TIME_EXPERIENCE='1', DOTNET_MULTILEVEL_LOOKUP='0',
           DOTNET_GENERATE_ASPNET_CERTIFICATE='false', DOTNET_ADD_GLOBAL_TOOLS_TO_PATH='false',
           DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE='true',
           NUGET_PACKAGES=str(out / 'packages'))
processes = []


def run(name, argv):
    process = subprocess.Popen(argv, env=env, cwd=project, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    started = time.monotonic()
    try:
        stdout, stderr = process.communicate(timeout=90)
    except subprocess.TimeoutExpired:
        process.kill()
        stdout, stderr = process.communicate()
    (out / (name + '.stdout')).write_bytes(stdout)
    (out / (name + '.stderr')).write_bytes(stderr)
    processes.append({'name': name, 'pid': process.pid, 'exit': process.returncode,
                      'reaped': process.poll() is not None, 'seconds': time.monotonic() - started})
    return process.returncode, stdout


code, _ = run('build', [args.dotnet, 'build', str(project / 'Lifecycle.csproj'), '--configuration', 'Release',
                       '--nologo', '--disable-build-servers', '-m:1', '-p:UseSharedCompilation=false'])
observed = None
if code == 0:
    code, stdout = run('checks', [args.dotnet, str(project / 'bin/Release/net8.0/Lifecycle.dll'), str(out / 'profiles')])
    for line in stdout.decode().splitlines():
        if line.startswith('{'):
            observed = json.loads(line)
# XAML structure only: this cannot establish rendered bounds or mouse routing.
xaml_path = args.source.with_name('MainWindow.xaml')
xaml_contract = {'status': 'NOT_TESTED', 'boundary': 'XML_STRUCTURE_ONLY'}
if xaml_path.is_file():
    xaml_raw = xaml_path.read_bytes()
    root = ET.fromstring(xaml_raw)
    ns = {'p': 'http://schemas.microsoft.com/winfx/2006/xaml/presentation'}
    xname = '{http://schemas.microsoft.com/winfx/2006/xaml}Name'
    tabs = next(node for node in root.iter() if node.get(xname) == 'Tabs')
    strip = next(node for node in root.iter() if node.get(xname) == 'TabStrip')
    template = tabs.find('p:ComboBox.Template', ns)
    inline_close = strip.find(".//p:Button[@Click='CloseTabAt']", ns)
    ids = {node.get('AutomationProperties.AutomationId'): node for node in root.iter()
           if node.get('AutomationProperties.AutomationId')}
    chrome_bar = root.find(".//p:Grid[@SizeChanged='ArrangeNavigation']", ns)
    surface = next((n for n in root.iter() if n.get(xname) == 'AddressSurface'), None)
    checks = {
        'responsive_toolbar_reuses_native_controls': chrome_bar is not None and surface is not None and
            len(chrome_bar.findall("p:Grid.RowDefinitions/p:RowDefinition", ns)) == 2 and
            len(chrome_bar.findall("p:Grid.ColumnDefinitions/p:ColumnDefinition", ns)) == 3 and
            float(root.get('MinWidth', '9999')) <= 560 and
            all(ids.get(k) in list(surface.iter()) for k in ('Engine', 'Address', 'SearchOnce', 'Go')) and
            all(ids.get(k) in list(chrome_bar.iter()) for k in ('Back', 'Forward', 'Reload', 'Stop', 'Downloads')),
        'explicit_wrapping_onion_offer': all(k in ids for k in
            ('OnionNotice', 'OnionNoticeText', 'OnionLauncher', 'OnionDismiss')) and
            ids['OnionNotice'].get('DockPanel.Dock') == 'Top' and
            ids['OnionNotice'].get('Visibility') == 'Collapsed' and
            ids['OnionNoticeText'].get('TextWrapping') == 'Wrap' and
            ids['OnionNoticeText'].get('AutomationProperties.LiveSetting') == 'Polite' and
            all(ids[k] in list(ids['OnionNotice'].iter()) and ids[k].tag.endswith('}Button') and
                ids[k].get('AutomationProperties.Name') and ids[k].get('Focusable') != 'False' and
                ids[k].get('IsDefault') != 'True' for k in ('OnionLauncher', 'OnionDismiss')) and
            ids['OnionLauncher'].get('Click') == ids['ModeVmSetup'].get('Click') == 'OpenVmSetup' and
            ids['OnionDismiss'].get('Click') == 'CloseOnionNotice' and
            ids['OnionDismiss'].get('AutomationProperties.AcceleratorKey') == 'Esc',
        'onion_return_never_reuses_the_launcher': all(k in ids for k in
            ('OnionReturnText', 'OnionResume', 'OnionReturnDismiss')) and
            ids['OnionReturnText'].get('TextWrapping') == 'Wrap' and
            ids['OnionReturnText'].get('AutomationProperties.LiveSetting') == 'Polite' and
            ids['OnionReturnText'].get('Text') == '独立启动器已关闭。地址未传送，当前网络未改变。' and
            ids['OnionResume'].get('Click') == 'ResumeOnionEdit' and
            ids['OnionResume'].get('AutomationProperties.Name') == '继续编辑原输入' and
            ids['OnionReturnDismiss'].get('Click') == 'CloseOnionNotice' and
            ids['OnionReturnDismiss'].get('AutomationProperties.AcceleratorKey') == 'Esc' and
            all(ids[k].tag.endswith('}Button') and ids[k].get('Focusable') != 'False' and
                ids[k].get('IsDefault') != 'True' for k in ('OnionResume', 'OnionReturnDismiss')),
        'keyboard_and_tab_lookup': ids['Address'].get('AutomationProperties.AcceleratorKey') == 'Ctrl+L' and
            ids['TabSearch'].get('Click') == 'FindTabs' and
            ids['TabSearch'].get('AutomationProperties.AcceleratorKey') == 'Ctrl+Shift+A' and
            ids['HomeDownloads'].get('AutomationProperties.AcceleratorKey') == 'Ctrl+J',
        'separate_transfer_and_record_actions': ids['Downloads'].get('Click') == 'Downloads' and
            ids['HomeDownloads'].get('Click') == 'ShowDownloads' and
            ids.get('PendingDownloads') in list(ids['Downloads'].iter()) and
            ids['PendingDownloads'].get('Visibility') == 'Collapsed',
        'reopen_owned_menu_and_keyboard': 'ReopenClosedTab' in ids and
            ids['ReopenClosedTab'].get('Click') == 'ReopenClosedTab' and
            ids['ReopenClosedTab'].get('InputGestureText') == 'Ctrl+Shift+T' and
            ids['ReopenClosedTab'].get('AutomationProperties.AcceleratorKey') == 'Ctrl+Shift+T' and
            ids['ReopenClosedTab'].get('IsEnabled') == 'False' and
            ids['ReopenClosedTab'].get('ToolTipService.ShowOnDisabled') == 'True',
        'review_uses_explicit_editor_and_button': 'OpenReviewedAddress' in ids and
            ids['OpenReviewedAddress'].get('Click') == 'OpenReviewedAddress' and
            ids['OpenReviewedAddress'].get('Visibility') == 'Collapsed' and
            ids['OpenReviewedAddress'].get('AutomationProperties.Name') == '打开待确认网址' and
            ids['HomeSearchGo'].get('Click') == 'HomeGo' and ids['Address'].get('KeyDown') == 'AddressKey',
        'single_once_search_button': len([n for n in root.iter() if n.get('Click') == 'OpenOnceSearch']) == 1 and
            'SearchOnce' in ids and ids['SearchOnce'].get('AutomationProperties.AcceleratorKey') == 'Ctrl+K' and
            ids['SearchOnce'].get('AutomationProperties.Name') == '仅这一次搜索' and
            ids['SearchOnce'].get('Focusable') != 'False',
        'once_search_explicit_cancel_and_template': all(k in ids for k in
            ('CancelSearchOnce', 'ApplySearchOnceCustom', 'SearchOnceTemplate', 'SearchOnceStatus')) and
            ids['CancelSearchOnce'].get('Click') == 'CancelOnceSearch' and
            ids['ApplySearchOnceCustom'].get('Click') == 'ApplyOnceTemplate' and
            ids['SearchOnceTemplate'].get('KeyDown') == 'OnceTemplateKey',
        'default_and_both_editors_remain': all(k in ids for k in ('Engine', 'Address', 'HomeSearch')) and
            ids['Engine'].get('SelectionChanged') == 'EngineChanged' and
            all(ids[k].get('GotFocus') == 'RememberSearchField' for k in ('Address','HomeSearch')),
        'count_only_collapsed_picker': template is not None and
            template.find('.//p:ContentPresenter', ns) is None and
            template.find(".//p:TextBlock[@AutomationProperties.AutomationId='TabCount']", ns) is not None,
        'picker_count_exposed_on_owner': tabs.get('AutomationProperties.Name') ==
            "{Binding Tag, RelativeSource={RelativeSource Self}, StringFormat='全部标签页 · {0}'}" and
            tabs.get('AutomationProperties.HelpText') ==
            "{Binding Tag, RelativeSource={RelativeSource Self}, StringFormat='当前窗口共 {0} 个标签页。展开后可用方向键选择。'}",
        'picker_preserves_full_items_and_handlers': tabs.get('DropDownOpened') == 'PickerOpened' and
            tabs.get('DropDownClosed') == 'PickerClosed' and tabs.get('SelectionChanged') == 'TabChanged' and
            template is not None and template.find('.//p:ItemsPresenter', ns) is not None,
        'close_bound_to_real_item_identity': inline_close is not None and
            inline_close.get('Tag') == '{Binding Id}' and
            inline_close.get('AutomationProperties.AutomationId') == '{Binding CloseAutomationId}',
        'overflow_keeps_new_tab_outside_scroll_content': strip.get('ScrollViewer.HorizontalScrollBarVisibility') == 'Auto' and
            strip.find(".//p:Button[@AutomationProperties.AutomationId='NewTab']", ns) is None,
    }
    xaml_contract = {'status': 'PASS' if all(checks.values()) else 'FAIL',
                     'boundary': 'XML_STRUCTURE_ONLY', 'checks': checks,
                     'source': str(xaml_path), 'sha256': hashlib.sha256(xaml_raw).hexdigest(),
                     'sourceUnchanged': xaml_path.read_bytes() == xaml_raw}
result = {'status': 'PASS' if code == 0 and observed and observed['status'] == 'PASS' and
          xaml_contract['status'] != 'FAIL' and vm_guide_contract['status'] != 'FAIL' else 'FAIL',
          'xamlContract': xaml_contract, 'vmGuideContract': vm_guide_contract,
          'sourceSHA256': hashlib.sha256(raw).hexdigest(), 'source': str(args.source),
          'uiFlowSource': str(args.ui_flow_source), 'uiFlowSHA256': hashlib.sha256(ui_flow_raw).hexdigest(),
          'uiFlowUnchanged': args.ui_flow_source.read_bytes() == ui_flow_raw,
          'sourceUnchanged': args.source.read_bytes() == raw, 'observations': observed, 'processes': processes,
          'routeSourceSHA256': hashlib.sha256(route_raw).hexdigest() if route_raw is not None else None,
          'engine': 'EXPLICIT_WEBVIEW2_AND_WPF_DOUBLES', 'fileIO': 'REAL_ISOLATED_BCL_FILES',
          'windowsRuntime': 'NOT_TESTED', 'eventSignatureAdaptations': ['ClearData async void to Task'] +
          (['OpenVmSetup async void to Task, no Win32 or executable, isolated kit double'] if route_raw is not None else []) +
          (['AddressKey async void to Task'] if address_is_async else []) +
          (['HomeKey and Home async void to Task'] if has_home else []) +
          (['OpenReviewedAddress async void to Task'] if has_reopen else []), 'userProfileAccessed': False,
          'sdkEnvironment': {key: env[key] for key in ['DOTNET_CLI_HOME', 'DOTNET_GENERATE_ASPNET_CERTIFICATE',
                             'DOTNET_ADD_GLOBAL_TOOLS_TO_PATH', 'DOTNET_CLI_TELEMETRY_OPTOUT',
                             'DOTNET_MULTILEVEL_LOOKUP', 'NUGET_PACKAGES']},
          'harnessSHA256': {name: hashlib.sha256((project / name).read_bytes()).hexdigest()
                           for name in ['SessionLifecycleDoubles.cs', 'SessionLifecycleChecks.cs', 'CompanionAccessors.cs', 'TestAccessors.cs', 'UiAccessors.cs', 'AddressPolicy.cs', 'InlineTabAccessors.cs', 'VmGuideAccessors.cs', 'FinderAccessors.cs', 'ChromeAccessors.cs'] + (['BrowserChrome.cs'] if (project / 'BrowserChrome.cs').is_file() else []) + (['LocalDocSearch.cs', 'python-docs.json'] if (project / 'LocalDocSearch.cs').is_file() else [])}}
(out / 'RESULT.json').write_text(json.dumps(result, indent=2) + '\n')
print(json.dumps(result, indent=2))
raise SystemExit(0 if result['status'] == 'PASS' else 1)
