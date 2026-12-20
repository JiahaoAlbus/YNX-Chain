#!/usr/bin/env python3
"""Convenience argv adapter for the unchanged Linux VM launcher."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import stat
import sys

HERE = Path(__file__).resolve().parent
TOOLS = ('launcher.py', 'host_pulse.py', 'common.py', 'README.md', 'package.py',
         'tests/test_linux_host.py', 'tests/fixtures/host_link.py', 'release.json')
ENTRIES = ('offline.py', 'ynx-browser', 'OFFLINE.md')
PAYLOAD = ('payload/Browser.qcow2', 'payload/EmptyProfiles.qcow2')
HASH = re.compile('[0-9a-f]{64}')


def digest(path):
    before_path = path.lstat()
    if not stat.S_ISREG(before_path.st_mode) or before_path.st_nlink != 1:
        raise ValueError('包内需要无链接的普通文件。')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        before = os.fstat(stream.fileno())
        if not os.path.samestat(before_path, before):
            raise ValueError('包内文件打开期间被替换。')
        if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1:
            raise ValueError('包内文件类型不符，请保留原件并重新核对发行摘要。')
        sha = hashlib.sha256()
        for data in iter(lambda: stream.read(1024 * 1024), b''):
            sha.update(data)
        after = os.fstat(stream.fileno())
        if (before.st_size, before.st_mtime_ns, before.st_ctime_ns) != (
                after.st_size, after.st_mtime_ns, after.st_ctime_ns):
            raise ValueError('包内文件读取期间变化。')
        return sha.hexdigest()


def verify_bundle(root, payload=False):
    for directory in (root, root / 'tools', root / 'payload', root / 'tools/tests', root / 'tools/tests/fixtures'):
        state = directory.lstat()
        if (not stat.S_ISDIR(state.st_mode) or state.st_uid != os.getuid() or state.st_mode & 0o022):
            raise ValueError('离线包目录须由当前用户拥有，且不可被其他用户写入。')
    path = root / 'OFFLINE.json'
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > 65536:
            raise ValueError('离线包说明格式无效。')
        manifest = json.loads(stream.read(65537))
    expected = set(ENTRIES + PAYLOAD + tuple('tools/' + name for name in TOOLS))
    if (manifest.get('schema') != 'ynx-linux-offline-v1'
            or manifest.get('profileSchema') != 1 or manifest.get('guestArchitecture') != 'aarch64'
            or set(manifest.get('files', {})) != expected
            or not HASH.fullmatch(str(manifest.get('releaseSHA256', '')))):
        raise ValueError('离线包版本或文件清单不符。')
    for name in sorted(expected):
        pin = manifest['files'][name]
        if not HASH.fullmatch(str(pin)):
            raise ValueError('离线包缺少有效摘要。')
        if name in PAYLOAD and not payload:
            continue
        if digest(root / name) != pin:
            raise ValueError('离线包摘要不符：' + name)
    # Only import the original validator after all executable tool bytes matched.
    spec = importlib.util.spec_from_file_location('_ynx_checked_bundle_common', root / 'tools/common.py')
    common = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(common)
    release = common.validate_release(root / 'tools')
    runtime = ('launcher.py', 'host_pulse.py', 'common.py', 'README.md')
    support = ('package.py', 'tests/test_linux_host.py', 'tests/fixtures/host_link.py')
    if set(release.get('supportFiles', {})) != set(support):
        raise ValueError('原工具依赖清单不符。')
    for name in runtime + support:
        pin = release['files'][name] if name in runtime else release['supportFiles'][name]
        if manifest['files']['tools/' + name] != pin:
            raise ValueError('原工具文件与离线清单摘要不一致。')
    if (manifest['releaseSHA256'] != manifest['files']['tools/release.json']
            or release['version'] != manifest.get('version')
            or release['imageSHA256'] != manifest['files']['payload/Browser.qcow2']
            or release['templateSHA256'] != manifest['files']['payload/EmptyProfiles.qcow2']):
        raise ValueError('系统盘与原工具发行版本不匹配。')
    return manifest


def firmware(code, variables):
    if bool(code) != bool(variables):
        raise ValueError('请同时提供 --firmware-code 与 --firmware-vars。')
    pairs = [(code, variables)] if code else [
        ('/usr/share/AAVMF/AAVMF_CODE.fd', '/usr/share/AAVMF/AAVMF_VARS.fd'),
        ('/usr/share/qemu/edk2-aarch64-code.fd', '/usr/share/qemu/edk2-arm-vars.fd')]
    for first, second in pairs:
        if Path(first).is_file() and Path(second).is_file():
            return str(Path(first).absolute()), str(Path(second).absolute())
    raise ValueError('未找到已安装的 ARM64 UEFI 固件，请指定两项固件路径；不会下载或更改系统。')


def launcher_arguments(args, root):
    values = []
    if args.root is not None:
        values += ['--root', str(args.root.expanduser().absolute())]
    values += ['--qemu-img', args.qemu_img]
    if args.action in ('install', 'upgrade'):
        return values + ['install', '--package', str(root / 'tools'),
                         '--image', str(root / PAYLOAD[0]), '--template', str(root / PAYLOAD[1])]
    if args.action in ('start', 'menu'):
        code, variables = firmware(args.firmware_code, args.firmware_vars)
        values += ['menu' if args.action == 'menu' else 'run',
                   '--qemu', args.qemu, '--firmware-code', code, '--firmware-vars', variables]
        if args.allow_tcg:
            values.append('--allow-tcg')
        return values
    if args.action == 'backup':
        return values + ['backup', '--output', str(args.output.expanduser().absolute())]
    return values + [args.action]


def clean_environment():
    return {key: value for key, value in os.environ.items()
            if not key.startswith(('PYTHON', 'LD_', 'DYLD_'))}


def main():
    parser = argparse.ArgumentParser(description='YNX Browser Linux · 离线安装包')
    parser.add_argument('--root', type=Path, help='可选的独立用户资料位置，所有命令需一致')
    parser.add_argument('--qemu-img', default='qemu-img')
    sub = parser.add_subparsers(dest='action', required=True)
    sub.add_parser('install', help='安装本包；保留旧版本和资料')
    sub.add_parser('upgrade', help='关机后升级本包；同版本拒绝覆盖')
    for action, help_text in [('start', '冷启动，不自动降级为软件模拟'),
                              ('menu', '将已安装版本添加到当前用户的应用菜单')]:
        start = sub.add_parser(action, help=help_text)
        start.add_argument('--qemu', default='qemu-system-aarch64')
        start.add_argument('--firmware-code')
        start.add_argument('--firmware-vars')
        start.add_argument('--allow-tcg', action='store_true', help='明确允许慢速 ARM64 软件模拟')
    sub.add_parser('remove-menu', help='仅移除本安装创建且未经修改的应用菜单项')
    sub.add_parser('status', help='显示原启动器状态')
    sub.add_parser('stop', help='请求当前资料盘正常关机，不强杀')
    sub.add_parser('rollback', help='关机后回上一系统版本，不回退资料')
    backup = sub.add_parser('backup', help='关机后备份资料，目标不得存在')
    backup.add_argument('--output', type=Path, required=True)
    sub.add_parser('verify', help='流式核验完整离线包，不启动虚拟机')
    args = parser.parse_args()
    verify_bundle(HERE, payload=args.action in ('install', 'upgrade', 'verify'))
    if args.action == 'verify':
        print('完整离线包摘要核对通过；这不表示虚拟机已启动或完成实际验收。')
        return
    forwarded = launcher_arguments(args, HERE)
    # Original launcher expects sibling imports. Isolated Python gets only this
    # verified tools directory, rather than the caller's cwd or PYTHONPATH.
    bootstrap = ("import runpy\n"
                 "import sys\n"
                 "sys.path.insert(0, sys.argv[1])\n"
                 "sys.argv = sys.argv[2:]\n"
                 "runpy.run_path(sys.argv[0], run_name='__main__')\n")
    os.execve(sys.executable, [sys.executable, '-I', '-B', '-c', bootstrap,
              str(HERE / 'tools'), str(HERE / 'tools/launcher.py'), *forwarded], clean_environment())


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, RuntimeError, KeyError, TypeError) as error:
        print('YNX Browser：' + str(error), file=sys.stderr)
        sys.exit(1)
