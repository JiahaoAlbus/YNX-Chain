#!/usr/bin/env python3
"""User-owned Linux launcher for the existing sealed Debian arm64 appliance."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import signal
import socket
import stat
import struct
import subprocess
import sys
import tempfile
import time
import uuid

if __name__ == '__main__' and sys.flags.isolated:
    # A menu invocation has no unpacked bundle or working directory in sys.path.
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from common import (FILES, VERSION, atomic_json, check_qcow, copy_verified, digest,
                    fsync_dir, gate, private_dir, read_json, regular, validate_release)
from host_pulse import HostPulse

DEFAULT_ROOT = Path.home() / '.local/share/ynx-browser-vm'
MENU_NAME = 'com.ynxweb4.BrowserVM.desktop'


def native_host():
    if platform.system() != 'Linux' or os.getuid() == 0:
        raise RuntimeError('请以普通 Linux 用户运行；不会请求 sudo 或更改系统权限。')
    if not hasattr(time, 'CLOCK_BOOTTIME') or not hasattr(socket, 'AF_NETLINK'):
        raise RuntimeError('此系统缺少必要的 Linux 网络与睡眠时钟接口。')


def executable(value):
    path = Path(value).expanduser()
    located = str(path) if path.is_absolute() else shutil.which(str(path))
    if not located:
        raise RuntimeError('缺少已安装的工具：' + str(value))
    result = Path(located).resolve(strict=True)
    state = result.stat()
    if not stat.S_ISREG(state.st_mode) or not os.access(result, os.X_OK) or state.st_mode & 0o022:
        raise RuntimeError('工具必须为不可被其他用户写入的可执行文件。')
    return result


def firmware_path(value):
    # Distro-managed firmware aliases are normal; only their resolved regular contents are read.
    path = Path(value).expanduser().resolve(strict=True)
    regular(path)
    return path


def acceleration(machine, allow_tcg, kvm='/dev/kvm'):
    if machine in ('aarch64', 'arm64'):
        try:
            fd = os.open(kvm, os.O_RDWR | os.O_CLOEXEC | os.O_NOFOLLOW)
            try:
                if not stat.S_ISCHR(os.fstat(fd).st_mode) or fcntl.ioctl(fd, 0xAE00, 0) != 12:
                    raise OSError('KVM API unavailable')
            finally:
                os.close(fd)
            return 'kvm', 'host'
        except OSError:
            if not allow_tcg:
                raise RuntimeError('当前用户无法使用 ARM64 KVM。不会自动降级；可明确选择 --allow-tcg（很慢）。') from None
    elif machine not in ('x86_64', 'amd64'):
        raise RuntimeError('本候选只支持 Linux ARM64，或明确选择的 x86_64 TCG。')
    if not allow_tcg:
        raise RuntimeError('x86_64 无法用 KVM 运行此 ARM64 镜像；--allow-tcg 很慢且尚未实机验收。')
    return 'tcg,thread=multi', 'max'


def release_at(root, key='current'):
    if not os.path.lexists(root / 'selection.json'):
        raise ValueError('尚未安装 YNX Browser。请先在解压目录执行 ./ynx-browser install。')
    selection = read_json(root / 'selection.json')
    version = selection.get(key)
    if not VERSION.fullmatch(str(version)):
        raise ValueError('没有可用的已安装版本。')
    release = root / 'releases' / version
    private_dir(release)
    record = validate_release(release)
    if record['version'] != version:
        raise ValueError('版本与选择记录不一致。')
    return release, record


def menu_path():
    location = Path(os.environ.get('XDG_DATA_HOME') or Path.home() / '.local/share')
    if not location.is_absolute() or '..' in location.parts:
        raise ValueError('应用菜单需要绝对的 XDG_DATA_HOME 路径。')
    folder = location / 'applications'
    if folder.resolve() != folder:
        raise ValueError('应用菜单不支持符号链接目录。')
    folder.mkdir(mode=0o700, exist_ok=True, parents=True)
    for directory in (location, folder):
        state = directory.lstat()
        if (not stat.S_ISDIR(state.st_mode) or state.st_uid != os.getuid()
                or state.st_mode & 0o022):
            raise ValueError('应用菜单目录必须属于当前用户且禁止他人写入。')
    return folder / MENU_NAME


def desktop_entry(argv):
    # freedesktop Exec takes arguments, not shell syntax. Never register a
    # handler or accept %u/%f input. Reject ambiguous escapes and field codes.
    def quote(value):
        text = str(value)
        if not text or not text.isprintable() or any(c in text for c in '%"\\$`'):
            raise ValueError('菜单路径含特殊字符。请使用不含转义符的目录或从终端启动。')
        return '"' + text + '"'
    command = ' '.join(quote(item) for item in argv)
    return ('[Desktop Entry]\nType=Application\nName=YNX Browser\n'
            'Name[zh_CN]=YNX 浏览器\nIcon=web-browser\n'
            'Terminal=false\nStartupNotify=false\nCategories=Network;WebBrowser;\n'
            'Exec=' + command + '\n').encode('utf-8')


def menu(root, argv=None):
    """Opt-in, current user only. Install a shortcut without handling URLs."""
    with gate(root):
        target = menu_path()
        receipt = root / 'desktop-menu.json'
        current = None
        if os.path.lexists(receipt):
            regular(receipt, private=True)
            current = read_json(receipt)
            if current.get('file') != str(target):
                raise ValueError('应用菜单路径已经变化，保留原设置。')
        if os.path.lexists(target):
            regular(target, private=True)
            if not current or current.get('sha256') != digest(target):
                raise ValueError('已有其他菜单项或用户修改，已保留。')
        if argv is None:
            if current:
                target.unlink(missing_ok=True)
                fsync_dir(target.parent)
                receipt.unlink()
                fsync_dir(root)
            return {'removed': bool(current), 'profilesRemoved': False}
        release, record = release_at(root)
        if digest(release / 'launcher.py') != digest(Path(__file__).resolve()):
            raise ValueError('请先安装当前解压包，再使用同版本创建菜单。')
        content = desktop_entry([executable(sys.executable), '-I', '-B', release / 'launcher.py',
                                 '--root', root, *argv])
        pin = hashlib.sha256(content).hexdigest()
        if target.exists() and (not current or current['sha256'] != pin):
            raise ValueError('如需更换菜单的启动参数，请先执行 remove-menu。')
        if not target.exists():
            # Publish exclusively. An interrupted creation is safe to retry.
            atomic_json(receipt, {'file': str(target), 'sha256': pin})
            with tempfile.NamedTemporaryFile(dir=target.parent) as temporary:
                temporary.write(content)
                temporary.flush()
                os.fsync(temporary.fileno())
                os.link(temporary.name, target)
            fsync_dir(target.parent)
        return {'version': record['version'], 'menu': str(target), 'allowTCG': '--allow-tcg' in argv}


def install(package, image, template, root, qemu_img):
    metadata = validate_release(package)
    # Validate both inputs before entering the profile's short installation lock.
    if digest(image) != metadata['imageSHA256'] or digest(template) != metadata['templateSHA256']:
        raise ValueError('镜像或空资料模板摘要不符；没有改动安装。')
    check_qcow(image, qemu_img)
    check_qcow(template, qemu_img)
    with gate(root):
        releases = private_dir(root / 'releases')
        target = releases / metadata['version']
        if target.exists() or target.is_symlink():
            selection = root / 'selection.json'
            if selection.exists() or selection.is_symlink():
                raise ValueError('此版本已存在；保留原件，不覆盖。')
            # A first install can lose power after publishing the complete
            # release but before selecting it. Never recopy or infer validity
            # from its presence: recheck it against this explicit input package.
            private_dir(target)
            if (validate_release(target) != metadata
                    or digest(target / 'release.json') != digest(package / 'release.json')):
                raise ValueError('未选中的版本与本次输入不一致；保留原件。')
            for name, key in (('Browser.qcow2', 'imageSHA256'),
                              ('EmptyProfiles.qcow2', 'templateSHA256')):
                if digest(target / name) != metadata[key]:
                    raise ValueError('未选中的镜像摘要不符；保留原件。')
                check_qcow(target / name, qemu_img)
            if selection.exists() or selection.is_symlink():
                raise ValueError('版本选择记录已变化；保留原件。')
            atomic_json(selection, {'current': metadata['version'], 'previous': None,
                                    'profileSchema': 1})
            return {'version': metadata['version'], 'installed': str(target), 'root': str(root),
                    'guestBoot': 'NOT TESTED', 'profileChanged': False, 'resumed': True}
        available = shutil.disk_usage(root).free
        required = regular(image).st_size + regular(template).st_size + 3 * 1024**3
        if available < required:
            raise RuntimeError('可用空间不足；需要镜像大小加至少 3 GiB。')
        stage = Path(tempfile.mkdtemp(prefix='.install-', dir=releases))
        try:
            for name in FILES:
                copy_verified(package / name, stage / name, metadata['files'][name],
                              0o555 if name == 'launcher.py' else 0o444)
            copy_verified(package / 'release.json', stage / 'release.json', digest(package / 'release.json'))
            copy_verified(image, stage / 'Browser.qcow2', metadata['imageSHA256'], clone_image=True)
            copy_verified(template, stage / 'EmptyProfiles.qcow2', metadata['templateSHA256'])
            validate_release(stage)
            fsync_dir(stage)
            os.rename(stage, target)
            fsync_dir(releases)
            selection = read_json(root / 'selection.json') if (root / 'selection.json').exists() else {}
            # An interrupted install may leave an unselected, complete release. Never delete it.
            atomic_json(root / 'selection.json', {
                'current': metadata['version'], 'previous': selection.get('current'),
                'profileSchema': 1})
        finally:
            if stage.exists():
                shutil.rmtree(stage)
    return {'version': metadata['version'], 'installed': str(target), 'root': str(root),
            'guestBoot': 'NOT TESTED', 'profileChanged': False}


def rollback(root):
    with gate(root):
        release, record = release_at(root, 'previous')
        if digest(release / 'Browser.qcow2') != record['imageSHA256']:
            raise ValueError('旧镜像已变化；保留当前版本。')
        current = read_json(root / 'selection.json')
        atomic_json(root / 'selection.json', {'current': record['version'],
                    'previous': current['current'], 'profileSchema': 1})
    return {'selected': record['version'], 'profileRolledBack': False}


def backup(root, destination):
    with gate(root):
        profile = root / 'Profiles-v1.qcow2'
        regular(profile, private=True)
        pin = digest(profile)
        copy_verified(profile, destination, pin, 0o600)
    return {'backup': str(destination), 'sha256': pin, 'restored': False}


def qmp_powerdown(path, expected_pid=None):
    state = Path(path).lstat()
    if not stat.S_ISSOCK(state.st_mode) or state.st_uid != os.getuid():
        raise ValueError('不是本用户的虚拟机控制通道。')
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as channel:
        channel.settimeout(2)
        channel.connect(str(path))
        if hasattr(socket, 'SO_PEERCRED'):
            pid, uid, gid = struct.unpack('3i', channel.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
            if uid != os.getuid() or (expected_pid is not None and pid != expected_pid):
                raise ValueError('虚拟机控制通道归属不符。')
        elif platform.system() == 'Linux':
            raise ValueError('无法确认本机控制通道归属。')
        with channel.makefile('rwb', buffering=0) as stream:
            def receive(wanted):
                deadline = time.monotonic() + 2
                for _ in range(64):
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        raise TimeoutError('QMP reply deadline exceeded')
                    channel.settimeout(remaining)
                    data = stream.readline(65537)
                    if not data or len(data) > 65536:
                        raise ValueError('无效的 QMP 回复。')
                    item = json.loads(data)
                    if wanted == 'greeting' and 'QMP' in item:
                        return item
                    if item.get('id') == wanted:
                        if 'error' in item or 'return' not in item:
                            raise ValueError('虚拟机拒绝了正常关机请求。')
                        return item
                raise ValueError('QMP 回复过多。')
            receive('greeting')
            for command in ('qmp_capabilities', 'system_powerdown'):
                stream.write((json.dumps({'execute': command, 'id': command}) + '\n').encode())
                receive(command)
    return {'shutdownRequested': True, 'forced': False}


def stop(root):
    private_dir(root)
    # A stale record never authorizes signalling a PID; only a live, owner-checked QMP socket.
    session = read_json(root / 'active.json')
    name = session.get('session', '')
    if (not name.startswith('Session-') or '/' in name
            or type(session.get('pid')) is not int or session['pid'] <= 0):
        raise ValueError('没有可确认的运行记录。')
    private_dir(root / 'sessions' / name)
    runtime = Path(session.get('runtime', ''))
    if (not runtime.is_absolute() or not runtime.name.startswith('run-')
            or runtime.parent.name != 'ynx-vm-' + str(os.getuid())):
        raise ValueError('没有可确认的私有运行通道。')
    private_dir(runtime)
    return qmp_powerdown(runtime / 'control.sock', session['pid'])


def drive(path):
    return str(path).replace(',', ',,')


def command(qemu, accel, cpu, code, nvram, overlay, profile, pulse, qmp):
    return [str(qemu), '-name', 'YNX Browser', '-no-user-config', '-nodefaults',
            '-machine', 'virt,highmem=on', '-accel', accel, '-cpu', cpu,
            '-m', '2460', '-smp', '3', '-no-reboot',
            '-drive', 'if=pflash,format=raw,readonly=on,file=' + drive(code),
            '-drive', 'if=pflash,format=raw,file=' + drive(nvram),
            # Keep qcow2 activity off the main loop that services the host
            # link, QMP and GTK. One sleeping loop owns both block devices.
            # The serial port and the watchdog keep their original deadlines.
            '-object', 'iothread,id=ynxstorage,poll-max-ns=0',
            '-drive', 'if=none,id=system,format=qcow2,file=' + drive(overlay),
            # Preserve the old automatic disk's slot. Leaving it unassigned
            # shifts the GPU onto the NIC's fixed slot 04 before boot.
            '-device', 'virtio-blk-pci,drive=system,addr=0x07,bootindex=1,iothread=ynxstorage',
            '-drive', 'if=none,id=profiles,format=qcow2,file=' + drive(profile),
            '-device', 'virtio-blk-pci,drive=profiles,serial=YNXPROFILES1,iothread=ynxstorage',
            '-device', 'virtio-rng-pci', '-device', 'virtio-gpu-pci,xres=1440,yres=900',
            '-device', 'qemu-xhci,addr=0x06', '-device', 'usb-kbd', '-device', 'usb-tablet',
            '-netdev', 'user,id=usernet,ipv4=on,ipv6=on',
            # Local disk boot only. The optional iPXE ROM is not part of the
            # ARM UEFI firmware and is a separate package on Debian.
            '-device', 'virtio-net-pci,netdev=usernet,addr=0x04,romfile=',
            '-device', 'virtio-serial-pci,id=ynxbus',
            '-chardev', 'pipe,id=hoststate,path=' + drive(pulse),
            '-device', 'virtserialport,bus=ynxbus.0,chardev=hoststate,name=org.ynx.browser.link',
            # Free scaling sends the initial 640x480 firmware viewport back as
            # the display size on GTK. Let the 1440x900 device mode size it.
            '-display', 'gtk,gl=off,window-close=off,show-menubar=off,show-tabs=off,zoom-to-fit=off',
            '-serial', 'none', '-monitor', 'none',
            '-qmp', 'unix:' + drive(qmp) + ',server=on,wait=off']


def safe_environment(root):
    result = {'PATH': '/usr/bin:/bin', 'HOME': str(root), 'LANG': 'C.UTF-8'}
    for name in ('DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS'):
        if name in os.environ:
            result[name] = os.environ[name]
    return result


def control_path(runtime):
    path = runtime / 'control.sock'
    if len(os.fsencode(path)) > 103:
        raise ValueError('运行通道路径过长；请使用较短的 XDG_RUNTIME_DIR。')
    return path


def memory_available(path=Path('/proc/meminfo')):
    for row in path.read_text().splitlines():
        fields = row.split()
        if fields and fields[0] == 'MemAvailable:':
            if len(fields) != 3 or fields[2] != 'kB' or not fields[1].isdigit():
                break
            return int(fields[1]) * 1024
    raise ValueError('无法确认当前可用内存；未启动虚拟机。')


def launch(root, qemu, qemu_img, code, variables, allow_tcg):
    if memory_available() < 3 * 1024**3:
        raise RuntimeError('当前可用内存不足 3 GiB；未启动虚拟机，不影响其他应用。')
    accel, cpu = acceleration(platform.machine().lower(), allow_tcg)
    if accel.startswith('tcg'):
        print('警告：此 ARM64 来宾将使用软件模拟，可能非常缓慢；本候选尚未完成 TCG 实机验收。', flush=True)
    with gate(root) as gate_fd:
        release, record = release_at(root)
        for name, key in (('Browser.qcow2', 'imageSHA256'), ('EmptyProfiles.qcow2', 'templateSHA256')):
            if digest(release / name) != record[key]:
                raise ValueError('安装镜像已变化；未启动，原资料未替换。')
            check_qcow(release / name, qemu_img)
        if shutil.disk_usage(root).free < 3 * 1024**3:
            raise RuntimeError('请保留至少 3 GiB 空间。')
        profile = root / 'Profiles-v1.qcow2'
        if not profile.exists() and not profile.is_symlink():
            temporary = root / ('.profile-' + uuid.uuid4().hex)
            copy_verified(release / 'EmptyProfiles.qcow2', temporary, record['templateSHA256'], 0o600)
            # Linux link creates destination exclusively; never overwrite an existing profile.
            try:
                os.link(temporary, profile, follow_symlinks=False)
            finally:
                temporary.unlink(missing_ok=True)
            fsync_dir(root)
        regular(profile, private=True)
        check_qcow(profile, qemu_img)
        sessions = private_dir(root / 'sessions')
        scratch = Path(tempfile.mkdtemp(prefix='Session-', dir=sessions))
        # QMP's sockaddr_un is short. Keep runtime FIFOs/sockets in the user's private runtime dir.
        runtime_parent = private_dir(Path(os.environ.get('XDG_RUNTIME_DIR', '/tmp')) / ('ynx-vm-' + str(os.getuid())))
        runtime = Path(tempfile.mkdtemp(prefix='run-', dir=runtime_parent))
        pulse = None
        child = None
        old_signals = {}
        request = [False]
        try:
            copy_verified(variables, scratch / 'nvram.fd', digest(variables), 0o600)
            subprocess.run([str(qemu_img), 'create', '-q', '-f', 'qcow2', '-F', 'qcow2',
                            '-b', str(release / 'Browser.qcow2'), str(scratch / 'System.qcow2')],
                           check=True, timeout=30, stdin=subprocess.DEVNULL, env=safe_environment(root))
            regular(scratch / 'System.qcow2', private=True)
            control = control_path(runtime)
            pulse = HostPulse(runtime / 'network-state')
            argv = command(qemu, accel, cpu, code, scratch / 'nvram.fd', scratch / 'System.qcow2',
                           profile, pulse.base, control)
            atomic_json(scratch / 'session.json', {'version': record['version'],
                        'imageSHA256': record['imageSHA256'], 'firmwareCodeSHA256': digest(code),
                        'firmwareVarsSHA256': digest(variables), 'acceleration': accel,
                        'profileSchema': 1, 'networkProof': 'local path only; not route success'})
            for number in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
                old_signals[number] = signal.signal(number, lambda signum, frame: request.__setitem__(0, True))
            with (scratch / 'qemu-stderr.log').open('xb') as errors:
                child = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                         stderr=errors, env=safe_environment(root), start_new_session=True,
                                         pass_fds=(gate_fd,))
                atomic_json(root / 'active.json', {'pid': child.pid, 'runtime': str(runtime),
                            'session': scratch.name, 'version': record['version']})
                print('浏览器正在启动。正常关机：虚拟机内 Ctrl+Alt+0 → 关闭虚拟机；或本终端 Ctrl+C。', flush=True)
                sent = False
                warning_at = None
                while child.poll() is None:
                    pulse.tick()
                    if request[0]:
                        request[0] = False
                        try:
                            qmp_powerdown(control, child.pid)
                            sent = True
                            warning_at = time.monotonic() + 25
                            print('已请求正常关机，正在等待来宾保存。不会强制终止。', flush=True)
                        except (OSError, ValueError, TimeoutError) as error:
                            print('无法发送正常关机请求；请在来宾内关机：' + str(error), file=sys.stderr, flush=True)
                    if warning_at is not None and time.monotonic() >= warning_at:
                        warning_at = None
                        print('来宾尚未退出；保留运行和资料盘，请在虚拟机内正常关机。', flush=True)
                    time.sleep(0.05)
                result = {'version': record['version'], 'exitCode': child.returncode,
                          'shutdownRequested': sent, 'forced': False,
                          'session': str(scratch), 'profilePreserved': True}
                # The optional field belongs to this completed launch only.
                # Existing status files and older launchers need no migration.
                summary = getattr(pulse, 'summary', None)
                if callable(summary):
                    result['hostPulse'] = summary()
                atomic_json(root / 'last-session.json', result)
                return result
        finally:
            if pulse:
                pulse.close()
            # Unexpected host failure must not release the profile gate while its child is alive.
            if child is not None and child.poll() is None:
                print('启动器异常，网络脉冲已撤销；请在虚拟机内正常关机，资料锁仍保留。', file=sys.stderr, flush=True)
                child.wait()
            for number, previous in old_signals.items():
                signal.signal(number, previous)
            (root / 'active.json').unlink(missing_ok=True)
            shutil.rmtree(runtime)
            # Preserve session overlay/logs, even after a nonzero exit. Never auto-repair user data.


def report(action, result):
    print(json.dumps(result, ensure_ascii=False, indent=2))
    if action != 'run' or result['exitCode'] == 0:
        return
    # Don't echo untrusted child output (or terminal controls) to the user.
    # Use a bounded local sample for hints and keep the full diagnostics private.
    code = result['exitCode']
    cause = f'虚拟机由信号 {-code} 终止' if code < 0 else f'虚拟机异常退出，退出码 {code}'
    path = Path(result['session']) / 'qemu-stderr.log'
    try:
        with path.open('rb') as stream:
            sample = stream.read(8192)
    except OSError:
        sample = b''
    if b'failed to find romfile "efi-virtio.rom"' in sample:
        cause = '系统缺少网卡启动固件。Debian 的该文件由 ipxe-qemu 提供，请使用配套版本'
    elif b'gtk initialization failed' in sample.lower() or b'cannot open display' in sample.lower():
        cause = '当前会话无法打开图形界面，请在已登录的 Linux 桌面启动'
    print(f'YNX Browser：{cause}。资料盘已保留。详细日志 {ascii(str(path))}', file=sys.stderr)
    show_menu_failure(cause)
    raise SystemExit(code if 1 <= code <= 125 else 1)


def show_menu_failure(message):
    # Optional local error feedback for desktops which hide standard error.
    # Never start a helper, open a URL, send a diagnostic or retry on failure.
    if Path(os.environ.get('GIO_LAUNCHED_DESKTOP_FILE', '')).name != MENU_NAME:
        return
    try:
        import gi
        gi.require_version('Gtk', '3.0')
        from gi.repository import Gtk
        if not Gtk.init_check()[0]:
            return
        dialog = Gtk.MessageDialog(message_type=Gtk.MessageType.ERROR, buttons=Gtk.ButtonsType.CLOSE,
                                   text='无法启动 YNX 浏览器')
        dialog.format_secondary_text(str(message)[:480])
        dialog.run()
        dialog.destroy()
    except (ImportError, RuntimeError, ValueError, TypeError, OSError):
        return


def main():
    parser = argparse.ArgumentParser(description='YNX Browser · Linux 主机独立虚拟机')
    parser.add_argument('--root', type=Path, default=DEFAULT_ROOT)
    parser.add_argument('--qemu-img', default='qemu-img')
    sub = parser.add_subparsers(dest='action', required=True)
    add = sub.add_parser('install', help='从已解压的小工具包及原镜像安装/升级')
    add.add_argument('--package', type=Path, required=True)
    add.add_argument('--image', type=Path, required=True)
    add.add_argument('--template', type=Path, required=True)
    for action in ('run', 'menu'):
        run = sub.add_parser(action, help='冷启动当前版本' if action == 'run' else '添加应用菜单')
        run.add_argument('--qemu', default='qemu-system-aarch64')
        run.add_argument('--firmware-code', type=Path, required=True)
        run.add_argument('--firmware-vars', type=Path, required=True)
        run.add_argument('--allow-tcg', action='store_true')
    sub.add_parser('remove-menu', help='移除应用菜单')
    sub.add_parser('stop', help='仅请求本资料盘的正常关机')
    sub.add_parser('rollback', help='关机后切回上一系统版本，不回退资料')
    sub.add_parser('status', help='显示版本和最后退出记录，不联网')
    copy = sub.add_parser('backup', help='关机后独立备份资料，不覆盖')
    copy.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    native_host()
    os.umask(0o077)
    root = private_dir(args.root.expanduser())
    if args.action == 'install':
        result = install(args.package.absolute(), args.image.absolute(), args.template.absolute(),
                         root, executable(args.qemu_img))
    elif args.action == 'menu':
        acceleration(platform.machine().lower(), args.allow_tcg)
        command_line = ['--qemu-img', executable(args.qemu_img), 'run',
                        '--qemu', executable(args.qemu), '--firmware-code', firmware_path(args.firmware_code),
                        '--firmware-vars', firmware_path(args.firmware_vars)]
        if args.allow_tcg:
            command_line.append('--allow-tcg')
        result = menu(root, command_line)
    elif args.action == 'remove-menu':
        result = menu(root)
    elif args.action == 'run':
        code, variables = firmware_path(args.firmware_code), firmware_path(args.firmware_vars)
        selected, _ = release_at(root)
        selected_launcher = selected / 'launcher.py'
        if Path(__file__).resolve() != selected_launcher.resolve():
            # Even a retained old tool package dispatches to the newly selected, hash-verified launcher.
            bootstrap = ("import runpy,sys\n"
                         "sys.path.insert(0,sys.argv[1])\n"
                         "sys.argv=sys.argv[2:]\n"
                         "runpy.run_path(sys.argv[0],run_name='__main__')")
            clean = {key: value for key, value in os.environ.items()
                     if not key.startswith(('PYTHON', 'LD_', 'DYLD_'))}
            os.execve(sys.executable, [sys.executable, '-I', '-B', '-c', bootstrap,
                      str(selected), str(selected_launcher), *sys.argv[1:]], clean)
        result = launch(root, executable(args.qemu), executable(args.qemu_img), code, variables, args.allow_tcg)
    elif args.action == 'stop':
        result = stop(root)
    elif args.action == 'rollback':
        result = rollback(root)
    elif args.action == 'backup':
        result = backup(root, args.output.expanduser().absolute())
    else:
        release, record = release_at(root)
        result = {'version': record['version'], 'imageSHA256': record['imageSHA256'],
                  'lastSession': read_json(root / 'last-session.json') if (root / 'last-session.json').exists() else None,
                  'active': read_json(root / 'active.json') if (root / 'active.json').exists() else None,
                  'readiness': 'NOT CHECKED; status never launches or probes a route'}
    report(args.action, result)


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        print('YNX Browser：' + str(error), file=sys.stderr)
        show_menu_failure(error)
        sys.exit(1)
