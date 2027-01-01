#!/usr/bin/env python3
"""Offline source/contrast contract. No C# compilation, network, GUI or launcher."""
from pathlib import Path
import argparse
import hashlib
import json
import re
import xml.etree.ElementTree as ET

HERE = Path(__file__).resolve().parent


def contrast(foreground, background):
    def luminance(value):
        rgb = [int(value[i:i + 2], 16) / 255 for i in (1, 3, 5)]
        rgb = [v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in rgb]
        return sum(a * b for a, b in zip(rgb, (0.2126, 0.7152, 0.0722)))
    a, b = sorted((luminance(foreground), luminance(background)))
    return (b + 0.05) / (a + 0.05)


def guide_constants(source):
    """Accept only string literals, prior constants, and the explicit OS architecture mapping."""
    start = source.find('    const string VmGuideTitle = ')
    end = source.find('    void ShowVmGuide(', start)
    if start < 0 or end < 0:
        return {}, False
    region = source[start:end]
    token = re.compile(r'\s*("(?:\\.|[^"\\])*"|Vm[A-Za-z0-9]+)\s*([+;])')
    values = {}
    while head := re.match(r'\s*const string (Vm\w+) = ', region):
        name = head[1]
        if name in values:
            return {}, False
        region = region[head.end():]
        parts = []
        while True:
            match = token.match(region)
            if not match:
                return {}, False
            text = match[1]
            if text.startswith('"'):
                parts.append(json.loads(text))
            elif text in values:
                parts.append(values[text])
            else:
                return {}, False
            region = region[match.end():]
            if match[2] == ';':
                break
        values[name] = ''.join(parts)
    switch = ('staticstringVmGuideFor(Architecturearchitecture)=>architectureswitch{'
              'Architecture.X64=>VmX64First+VmReadOnly+VmGuide,'
              'Architecture.Arm64=>VmArm64First+VmReadOnly+VmGuide,'
              '_=>VmUnsupported+VmReadOnly};')
    expected = {'VmGuideTitle', 'VmX64Archive', 'VmArm64Archive', 'VmIntro', 'VmX64First', 'VmArm64First',
                'VmUnsupported', 'VmReadOnly', 'VmGuide'}
    return values, set(values) == expected and re.sub(r'\s+', '', region) == switch


def evaluate(root):
    product = root / 'YNXBrowser.Windows'
    paths = [product / 'MainWindow.xaml.cs', product / 'MainWindow.xaml']
    source, xaml = [p.read_text(encoding='utf-8') for p in paths]
    chrome_path = product / 'BrowserChrome.cs'
    chrome = ''
    if chrome_path.is_file():
        paths.append(chrome_path)
        chrome = chrome_path.read_text(encoding='utf-8')
    route_path = product / 'RouteVM.cs'
    route = ''
    if route_path.is_file():
        paths.append(route_path)
        route = route_path.read_text(encoding='utf-8')
    menu_path = product / 'ModeMenu.cs'
    menu_source = ''
    if menu_path.is_file():
        paths.append(menu_path)
        menu_source = menu_path.read_text(encoding='utf-8')
    tree = ET.fromstring(xaml)
    xname = '{http://schemas.microsoft.com/winfx/2006/xaml}Name'
    by_id = {n.get('AutomationProperties.AutomationId'): n for n in tree.iter()
             if n.get('AutomationProperties.AutomationId')}
    by_name = {n.get(xname): n for n in tree.iter() if n.get(xname)}
    body = re.search(r'void ShowVmGuide\(object sender, RoutedEventArgs e\)\s*\{(.*?)\n    \}', source, re.S)
    values, fixed = guide_constants(source)
    guide = values.get('VmReadOnly', '') + values.get('VmGuide', '')
    unsupported = values.get('VmUnsupported', '') + values.get('VmReadOnly', '')
    x64 = 'YNX-Browser-VM-0.4.3-windows-vm-qa32-win-x64.zip'
    arm64 = 'YNX-Browser-VM-0.4.3-windows-vm-qa32-win-arm64.zip'
    choice = '81.40.1.1 可用原 .deb 或 .tar，二选一。'
    intro = ('本版包含启动器。请在网络菜单选择“打开 Tor / Nym 独立窗口…”。\n' +
             choice + '已有 Linux 安装包可直接选用，无需再找另一份。\n\n' +
             '无需另下启动器。以下为可选独立 ZIP 的核对信息。\n\n')
    tests = {}
    def check(name, ok, **details):
        tests[name] = {'status': 'PASS' if ok else 'FAIL', **details}
    check('guide_only_displays_fixed_text', fixed and values.get('VmGuideTitle') == 'Tor / Nym 独立虚拟机说明'
          and body is not None and re.sub(r'\s+', '', body[1]) ==
          'if(closedWindow||clearing)return;if(VmHelpPanel.Visibility!=Visibility.Visible){'
          'VmHelpTitle.Text=VmGuideTitle;varplatform=CompanionPlatform;'
          'VmHelpText.Text=VmHostIssue(platform)is{}reason?reason+VmReadOnly:VmGuideFor(platform.Host);'
          'VmHelpPanel.Visibility=Visibility.Visible;VmHelpScroll.ScrollToTop();}'
          'if(OwnsInput()&&!VmGuideHasFocus){vmGuideOrigin=active?.State.Id;'
          'vmGuideReturnTarget=ReferenceEquals(sender,ModeGuideEntry)||NetworkModeButton.IsKeyboardFocused?'
          'NetworkModeButton:'
          'ReferenceEquals(Keyboard.FocusedElement,Address)?Address:'
          'ReferenceEquals(Keyboard.FocusedElement,HomeInput)?HomeInput:null;VmHelpScroll.Focus();}')
    # The desktop test substitutes the native OS facts. Check the real
    # source of those facts and both guards independently of the doubles.
    host = route[route.find('CompanionPlatform =>'):route.find('static Task<(Architecture Host, int Files)>')]
    checker = source[source.find('async Task CheckInstalledVmAsync('):source.find('internal static string? VmHostIssue(')]
    setup = route[route.find('async void OpenVmSetup('):route.find('internal sealed class InstalledRouteVM')]
    verify = route[route.find('static InstalledRouteVM VerifyCore('):]
    check('companion_host_gate_before_io_or_launch', re.sub(r'\s+', '', host) ==
          'CompanionPlatform=>(RuntimeInformation.OSArchitecture,RuntimeInformation.ProcessArchitecture,'
          'OperatingSystem.IsWindowsVersionAtLeast(10,0,19041),OperatingSystem.IsWindowsVersionAtLeast(10,0,22000));' and
          0 <= checker.find('if (VmHostIssue(CompanionPlatform) != null)') < checker.find('await InspectInstalledLauncherAsync') and
          0 <= setup.find('if (VmHostIssue(CompanionPlatform) != null)') < setup.find('new PendingCompanion()') <
          setup.find('Task.Run(InstalledRouteVM.Verify)') < setup.find('kit.Start(') and
          0 <= verify.find('MainWindow.VmHostIssue(MainWindow.CompanionPlatform)') <
          verify.find('GetManifestResourceStream(Resource)'))
    check('guide_returns_to_own_network_button', by_name.get('NetworkModeButton') is by_id['Mode'] and
          by_name.get('ModeGuideEntry') is by_id['ModeVmGuide'] and
          'vmGuideOrigin == active?.State.Id ? vmGuideReturnTarget : null' in source and
          'bool restore = VmGuideHasFocus && active != null && OwnsInput();' in source and
          'if (!restore || !OwnsInput()) return;' in source and
          'vmGuideReturnTarget = homeEditor ? HomeInput : Address;' in source)
    check('network_menu_requires_current_owner',
          'keyboardMenuTab = OwnsInput() && button.IsKeyboardFocused' in menu_source and
          0 <= menu_source.find('if (!restore || !OwnsInput()') < menu_source.find('NetworkModeButton.Focus();') and
          0 <= setup.find('if (application == null || !OwnsInput()) return;') <
          setup.find('new PendingCompanion()') < setup.find('Task.Run(InstalledRouteVM.Verify)') <
          setup.find('intent.Withdrawn || !Foreground()') < setup.find('intent.Take(Current() && Foreground())'))
    panel = by_id.get('VmHelpPanel', ET.Element('none'))
    scroll = by_id.get('VmHelpScroll', ET.Element('none'))
    close = by_id.get('VmHelpClose', ET.Element('none'))
    dock = next((child for child in tree if child.tag.endswith('}DockPanel')), ET.Element('none'))
    check('vm_guide_reserves_page_space', panel in list(dock)[:-1] and panel.tag.endswith('}GroupBox') and
          panel.get('DockPanel.Dock') == 'Right' and panel.get('Visibility') == 'Collapsed' and
          by_id.get('ViewHost') in list(dock[-1].iter()) and by_id.get('Welcome') in list(dock[-1].iter()) and
          'DockPanel.SetDock(VmHelpPanel, below ? Dock.Bottom : Dock.Right);' in chrome)
    check('vm_guide_scroll_and_keyboard', scroll in list(panel.iter()) and scroll.tag.endswith('}ScrollViewer') and
          scroll.get('Focusable') == 'True' and scroll.get('VerticalScrollBarVisibility') == 'Auto' and
          scroll.get('HorizontalScrollBarVisibility') == 'Disabled' and
          by_id.get('VmHelpText') in list(scroll) and by_id['VmHelpText'].get('TextWrapping') == 'Wrap' and
          'VmHelpPanel.Visibility == Visibility.Visible && VmGuideHasFocus' in source and
          0 <= source.find('CloseVmGuide(s, new());') < source.find('CancelOnceSearch(s, new());'))
    check('vm_guide_dismiss_only', close in list(panel.iter()) and close not in list(scroll.iter()) and
          close.get('Click') == 'CloseVmGuide' and close.get('AutomationProperties.AcceleratorKey') == 'Esc' and
          [item.get('Click') for item in panel.iter() if item.get('Click')] == ['CloseVmGuide'] and
          not any(node.tag.split('}')[-1] in ('WebView2', 'Hyperlink', 'Popup', 'Frame', 'WebBrowser') or
                  'Command' in node.attrib or 'NavigateUri' in node.attrib for node in panel.iter()))
    check('exact_vm_version_and_both_architectures',
          values.get('VmX64Archive') == x64 and values.get('VmArm64Archive') == arm64 and
          all(s in guide for s in ('YNXBrowser.VM.exe · 0.4.3-windows-vm-qa32',
                                   'YNX-Browser-Linux-Offline-81.40.1.1.tar', '81.21.1.1', '81.20.1.1')))
    check('system_archive_first_and_no_mixing', fixed and
          values.get('VmIntro') == intro and
          values.get('VmX64First') == f'{intro}本机 Windows x64，请选择\n{x64}\n以下仅供 ARM64 系统使用，不能混用\n{arm64}' and
          values.get('VmArm64First') == f'{intro}本机 Windows ARM64，请选择\n{arm64}\n以下仅供 x64 系统使用，不能混用\n{x64}')
    check('current_linux_package_is_an_alternative_not_an_install_action',
          all(s in guide for s in ('首次导入任选一份，不要解压', '只读取原包并核验来宾数据，不执行 Debian 安装脚本',
              '81.39.1.1、81.38.1.1、81.37.1.1、81.36.1.1、81.35.1.1、81.34.1.1、81.33.1.1 仍可二选一，更早版本首次导入只接受对应的原 .tar', '核对版本后再确认导入')) and
          re.findall(r'(?m)^[A-Za-z0-9._-]+\.(?:tar|deb)$', guide) ==
              ['ynx-browser-vm-qa_81.40.1.1-1_all.deb', 'YNX-Browser-Linux-Offline-81.40.1.1.tar'] and
          choice in source[source.find('void ModeInformation'):source.find('void HomeEdited')] and
          all(choice in by_id[item].get('AutomationProperties.HelpText', '')
              for item in ('VmGuide', 'ModeVmGuide', 'ModeVmSetup')))
    check('unsupported_architecture_stops', fixed and
          all(s in unsupported for s in ('不受 VM-QA32 支持', '请停止操作', '不会启动虚拟机', '不会传送网址、搜索词或个人资料')) and
          not any(s in unsupported.lower() for s in ('.exe', '.zip', '.tar', '.deb', '双击')))
    check('separate_verified_emulator_and_consent',
          '另备并核验 QEMU 和固件' in guide and 'TCG 软件模拟较慢，明确同意后再启动' in guide)
    check('identity_privacy_and_refusal_boundaries', all(s in guide for s in (
        '不会启动虚拟机', '不会传送网址、搜索词或个人资料', '不能单独证明发布者身份',
        '不要运行其他目录的同名程序', '等待来宾实际验证', '遇到系统拒绝时停止', 'Ctrl+Alt+0 返回选择页，点“关闭虚拟机”，再点“关闭”',
        'SHA-256', 'PACKAGE.json', 'Ctrl+Alt+2 选择 Tor', 'Ctrl+Alt+3 选择 Nym', '原生无痕仍使用普通网络')))
    menu = by_id.get('VmGuide')
    check('accessible_native_menu', menu is not None and menu.get('Click') == 'ShowVmGuide' and
          menu.get('InputGestureText') == 'Ctrl+Shift+P' and
          all(s in menu.get('AutomationProperties.HelpText', '') for s in ('只读说明', 'VM-QA32', 'QEMU')))
    command = by_id.get('CheckInstalledVm', ET.Element('none'))
    result = by_id.get('VmCheckResult', ET.Element('none'))
    check('inspection_is_separate_and_cannot_start_from_guide',
          command in list(by_id['MoreMenu']) and command not in list(panel.iter()) and
          command.get('Click') == 'CheckInstalledVm' and command.get('Header') == '核验已装独立启动器' and
          '不会运行程序或联网' in command.get('AutomationProperties.HelpText', '') and
          result in list(panel.iter()) and result.tag.endswith('}TextBlock') and
          result.get('AutomationProperties.LiveSetting') == 'Polite' and result.get('TextWrapping') == 'Wrap' and
          result.get('Visibility') == 'Collapsed' and 'Click' not in result.attrib)
    check('dedicated_keyboard_entry', re.search(
        r'ModifierKeys\.Control\s*\|\s*ModifierKeys\.Shift\)\s*&& e\.Key == Key\.P\) ShowVmGuide\(s, new\(\)\);', source) is not None)
    check('private_keyboard_contract_preserved',
          'e.Key == Key.N) NewPrivate(s, new());' in source and
          '本机无痕' in by_id.get('NewPrivate', ET.Element('none')).get('AutomationProperties.Name', '') and
          '普通网络' in by_id.get('NewPrivate', ET.Element('none')).get('AutomationProperties.Name', ''))
    check('mode_explains_true_network', '无痕不隐藏 IP，也不等于代理线路' in source and
          'Ctrl+Shift+P' in source[source.find('void ModeInformation'):source.find('void HomeEdited')] and
          'Tor 和 Nym 使用独立虚拟机' in by_id['Mode'].get('AutomationProperties.HelpText', ''))
    # Returning from a dismissed context menu should leave the keyboard
    # focus ring and automation help, without creating a second popup.
    check('mode_escape_keeps_keyboard_hint_inline',
          by_id['Mode'].get('ToolTipService.ShowsToolTipOnKeyboardFocus') == 'False'
          and by_id['Mode'].get('ToolTipService.IsEnabled', 'True') == 'True'
          and 'Ctrl+Shift+M' in by_id['Mode'].get('ToolTip', '')
          and by_id['Mode'].get('AutomationProperties.AcceleratorKey') == 'Ctrl+Shift+M'
          and 'Enter' in by_id['Mode'].get('AutomationProperties.HelpText', ''))
    # The address field receives native focus after the launcher closes and
    # the user chooses to edit. Keep keyboard help on the existing peer;
    # pointer users should still get the normal hover hint.
    address = by_id['Address']
    check('address_resume_keeps_keyboard_hint_inline',
          address.get('ToolTipService.ShowsToolTipOnKeyboardFocus') == 'False'
          and address.get('ToolTipService.IsEnabled', 'True') == 'True'
          and address.get('AutomationProperties.AcceleratorKey') == 'Ctrl+L'
          and all(key in address.get('ToolTip', '') for key in ('Ctrl+L', 'F6'))
          and all(key in address.get('AutomationProperties.HelpText', '') for key in ('Ctrl+L', 'F6', 'Enter')))
    mode_menu = by_id.get('ModeMenu')
    commands = [] if mode_menu is None else [
        (item.get('AutomationProperties.AutomationId'), item.get('Click'))
        for item in mode_menu if item.tag.endswith('}MenuItem')]
    check('mode_menu_uses_blank_tabs_and_read_only_guide',
          by_id['Mode'].get('Click') == 'OpenModeMenu' and mode_menu in list(by_id['Mode'].iter())
          and commands == [('ModeDetails', 'ModeInformation'), ('ModeNewStandard', 'NewTab'),
                           ('ModeNewPrivate', 'NewPrivate'), ('ModeVmGuide', 'ShowVmGuide'),
                           ('ModeVmSetup', 'OpenVmSetup')])
    check('vm_setup_distinct_from_read_only_guide', all(s in
          by_id['ModeVmSetup'].get('AutomationProperties.HelpText', '') for s in
          ('选择虚拟机版本', '离线包', 'QEMU', '当前标签的网络与内容保持不变')))
    check('mode_menu_discloses_local_privacy',
          mode_menu is not None and 'PlacementTarget.Tag' in mode_menu.get('DataContext', '')
          and '无痕不隐藏 IP' in ET.tostring(mode_menu, encoding='unicode')
          and '普通网络' in by_id.get('ModeNewPrivate', ET.Element('none')).get('AutomationProperties.HelpText', ''))
    check('actual_document_identity_chinese',
          'item.LivePage?.IdnHost' in source and
          '(item.State.Private ? "本机无痕（普通网络） · " : "普通网络 · ") + site' in source)
    check('common_status_localized', all(s in source for s in (
        '"就绪"', '"正在启动网页组件，可先输入网址或搜索。"', '"正在加载…"',
        '"HTTPS · 证书由网页组件校验"', '"HTTP · 未加密连接"', '"导航未完成，请核对网址后再重试。"')))
    check('original_automation_ids_retained', all(s in by_id for s in (
        'Mode', 'Address', 'Identity', 'Security', 'Tabs', 'TabStrip', 'HomeSearch', 'HomeSearchGo', 'MoreMenu')))
    # Verify the declared peers independently of the real UIA readback.
    # Runtime visibility, focus, ValuePattern and editability still require Windows.
    peers = (('Address', 'Address', 'TextBox', '网址或搜索内容'),
             ('HomeSearch', 'HomeInput', 'TextBox', '主页网址或搜索内容'),
             ('Engine', 'Engine', 'ComboBox', '搜索引擎'),
             ('Mode', 'NetworkModeButton', 'Button', '{Binding Text, ElementName=ModeLabel}'))
    check('unique_native_draft_and_mode_controls', all(
        sum(n.get('AutomationProperties.AutomationId') == ident for n in tree.iter()) == 1 and
        by_id[ident] is by_name.get(name) and by_id[ident].tag.endswith('}' + kind) and
        by_id[ident].get('AutomationProperties.Name') == label and
        by_id[ident].get('Focusable') != 'False' and by_id[ident].get('IsEnabled') != 'False'
        for ident, name, kind, label in peers))
    check('both_draft_entry_handlers', all(
        by_id[ident].get('TextChanged') == handler and by_id[ident].get('IsReadOnly') != 'True'
        for ident, handler in (('Address', 'AddressEdited'), ('HomeSearch', 'HomeEdited'))))
    placeholder = next(n for n in tree.iter() if n.get('Text') == '输入网址，或搜索你想了解的内容')
    hint = next(n for n in tree.iter() if n.get('Text', '').startswith('Enter 打开'))
    for name, node, background in (
        ('placeholder_contrast', placeholder, '#FFFFFF'),
        ('keyboard_hint_contrast', hint, '#F9FBFF'),
        ('status_contrast', by_name['Security'], '#F8FAFD'),
        ('welcome_hint_contrast', by_name['WelcomeText'], '#F9FBFF'),
    ):
        ratio = contrast(node.get('Foreground'), background)
        check(name, ratio >= 4.5, ratio=round(ratio, 3), required=4.5)
    check('existing_guest_not_implicitly_upgraded', '新系统明确选择 81.40.1.1' in guide and
          '已有 81.39.1.1、81.38.1.1、81.37.1.1、81.36.1.1、81.35.1.1、81.34.1.1、81.33.1.1、81.32.1.1、81.31.1.1、81.30.1.1、81.29.1.1、81.28.1.1、81.27.1.1、81.25.1.1、81.24.1.1、81.23.1.1、81.21.1.1 或 81.20.1.1' in guide and '明确选择复用，不必重导入或自动升级' in guide)
    return {'status': 'PASS' if all(c['status'] == 'PASS' for c in tests.values()) else 'FAIL',
            'boundary': 'STATIC_SOURCE_AND_CONTRAST_ONLY_NOT_CSHARP_OR_WINDOWS_RUNTIME',
            'checks': tests, 'sources': {str(p): hashlib.sha256(p.read_bytes()).hexdigest() for p in paths},
            'root': str(root), 'vmExecutionIdentityValidated': False, 'compiled': False, 'network': False, 'gui': False, 'executedVM': False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=HERE.parent)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    args.output.mkdir(mode=0o700, parents=True, exist_ok=False)
    result = evaluate(args.root.resolve())
    (args.output / 'RESULT.json').write_text(json.dumps(result, indent=2, ensure_ascii=False) + '\n')
    print(json.dumps(result, indent=2, ensure_ascii=False))
    raise SystemExit(0 if result['status'] == 'PASS' else 1)


if __name__ == '__main__':
    main()
