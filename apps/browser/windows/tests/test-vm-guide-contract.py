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


def evaluate(root):
    product = root / 'YNXBrowser.Windows'
    paths = [product / 'MainWindow.xaml.cs', product / 'MainWindow.xaml']
    source, xaml = [p.read_text(encoding='utf-8') for p in paths]
    tree = ET.fromstring(xaml)
    xname = '{http://schemas.microsoft.com/winfx/2006/xaml}Name'
    by_id = {n.get('AutomationProperties.AutomationId'): n for n in tree.iter()
             if n.get('AutomationProperties.AutomationId')}
    by_name = {n.get(xname): n for n in tree.iter() if n.get(xname)}
    body = re.search(r'void ShowVmGuide\(object sender, RoutedEventArgs e\)\s*\{(.*?)\n    \}', source, re.S)
    literal = re.search(r'const string VmGuide = (.*?)\n\n    void ShowVmGuide', source, re.S)
    guide = ''.join(json.loads(s) for s in re.findall(r'"(?:\\.|[^"\\])*"', literal[1])) if literal else ''
    tests = {}
    def check(name, ok, **details):
        tests[name] = {'status': 'PASS' if ok else 'FAIL', **details}
    check('guide_only_displays_fixed_text', body is not None and re.sub(r'\s+', '', body[1]) ==
          'if(closedWindow)return;MessageBox.Show(VmGuide,VmGuideTitle);')
    check('exact_vm_version_and_both_architectures', all(s in guide for s in (
        'YNX-Browser-VM-0.4.3-windows-vm-qa6-win-x64.zip',
        'YNX-Browser-VM-0.4.3-windows-vm-qa6-win-arm64.zip',
        'YNXBrowser.VM.exe · 0.4.3-windows-vm-qa6', '81.21.1.1', '81.20.1.1')))
    check('identity_privacy_and_refusal_boundaries', all(s in guide for s in (
        '不会启动虚拟机', '不会传送网址、搜索词或个人资料', '不能单独证明发布者身份',
        '不要运行其他目录的同名程序', '等待来宾实际验证', '遇到系统拒绝', 'Ctrl+Alt+0')))
    menu = by_id.get('VmGuide')
    check('accessible_native_menu', menu is not None and menu.get('Click') == 'ShowVmGuide' and
          menu.get('InputGestureText') == 'Ctrl+Shift+P' and
          '只读说明' in menu.get('AutomationProperties.HelpText', ''))
    check('dedicated_keyboard_entry', re.search(
        r'ModifierKeys\.Control\s*\|\s*ModifierKeys\.Shift\)\s*&& e\.Key == Key\.P\) ShowVmGuide\(s, new\(\)\);', source) is not None)
    check('private_keyboard_contract_preserved',
          'e.Key == Key.N) NewPrivate(s, new());' in source and
          '本机无痕' in by_id.get('NewPrivate', ET.Element('none')).get('AutomationProperties.Name', '') and
          '普通网络' in by_id.get('NewPrivate', ET.Element('none')).get('AutomationProperties.Name', ''))
    check('mode_explains_true_network', '无痕不隐藏 IP，也不等于代理线路' in source and
          'Ctrl+Shift+P' in source[source.find('void ModeInformation'):source.find('void HomeEdited')] and
          'Tor 和 Nym 使用独立虚拟机' in by_id['Mode'].get('AutomationProperties.HelpText', ''))
    check('actual_document_identity_chinese',
          'item.LivePage?.IdnHost' in source and
          '(item.State.Private ? "本机无痕（普通网络） · " : "普通网络 · ") + site' in source)
    check('common_status_localized', all(s in source for s in (
        '"就绪"', '"正在启动网页组件，可先输入网址或搜索。"', '"正在加载…"',
        '"HTTPS · 证书由网页组件校验"', '"HTTP · 未加密连接"', '"导航未完成，请核对网址后再重试。"')))
    check('original_automation_ids_retained', all(s in by_id for s in (
        'Mode', 'Address', 'Identity', 'Security', 'Tabs', 'TabStrip', 'HomeSearch', 'HomeSearchGo', 'MoreMenu')))
    placeholder = next(n for n in tree.iter() if n.get('Text') == '输入网址，或搜索你想了解的内容')
    hint = next(n for n in tree.iter() if n.get('Text', '').startswith('Enter 打开或搜索'))
    for name, node, background in (
        ('placeholder_contrast', placeholder, '#FFFFFF'),
        ('keyboard_hint_contrast', hint, '#F9FBFF'),
        ('status_contrast', by_name['Security'], '#F8FAFD'),
        ('welcome_hint_contrast', by_name['WelcomeText'], '#F9FBFF'),
    ):
        ratio = contrast(node.get('Foreground'), background)
        check(name, ratio >= 4.5, ratio=round(ratio, 3), required=4.5)
    check('existing_guest_not_implicitly_upgraded', '81.20.1.1' in guide and '明确选择复用' in guide and '不必重导入或自动升级' in guide)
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
