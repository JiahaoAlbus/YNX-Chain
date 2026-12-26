#!/usr/bin/python3
"""Debian desktop entry. Only root-owned package code executes as the desktop user."""
import contextlib
from dataclasses import dataclass
import json
import os
from pathlib import Path
import platform
import pwd
import re
import stat
import sys
import tempfile
import threading

if __name__ == "__main__":
    # The package always invokes /usr/bin/python3 -I -B with this fixed script.
    if not sys.flags.isolated or not sys.dont_write_bytecode:
        sys.exit("请使用已安装的 YNX 浏览器虚拟机菜单。")
    sys.path.insert(0, str(Path(__file__).resolve().parent))
import release as r

GIB = 1024 ** 3
PROFILE = "Profiles-v1.qcow2"
ROOT_NAME = ".local/share/ynx-browser-vm"
LOCK_WARNING = "上次虚拟机尚在运行或关机状态未确认。请在原窗口正常关机并核实。请勿删除锁或运行记录。"
UNCONFIRMED = "资料状态与确认时不一致。没有更换资料盘，请核实原窗口和版本选择。"


def present(path):
    try:
        path.lstat()
        return True
    except FileNotFoundError:
        return False


def owned_file(path, private=False, owner=None):
    owner = os.getuid() if owner is None else owner
    s = path.lstat()
    r.require(stat.S_ISREG(s.st_mode) and s.st_nlink == 1 and s.st_uid == owner and
              not s.st_mode & (0o077 if private else 0o022), "文件身份或权限异常。请保留原件。")
    return s


def folder(path):
    s = path.lstat()
    r.require(stat.S_ISDIR(s.st_mode) and not s.st_mode & 0o077 and s.st_uid == os.getuid(),
              "安装或资料目录须为当前用户专用，禁止符号链接。")


def small_file(path, private=False, owner=None):
    before = owned_file(path, private, owner)
    r.require(0 < before.st_size <= 131072, "启动文件大小异常。")
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as source:
        r.require(os.path.samestat(before, os.fstat(source.fileno())), "读取时文件已替换。")
        result = source.read(131073)
        r.require(len(result) == before.st_size, "读取时文件已变化。")
        return result


def system_path(path):
    path = path.resolve(strict=True)
    for item in (path, *path.parents):
        s = item.lstat()
        r.require(s.st_uid == 0 and not s.st_mode & 0o022,
                  "系统工具或目录权限不符合要求。请由管理员核对 Debian 软件包。")
    return path


def system_launcher():
    r.require(os.geteuid() == os.getuid() != 0 and os.getegid() == os.getgid(),
              "请用普通 Linux 桌面用户打开，勿使用管理员权限。")
    r.require(system_path(r.BASE) == r.BASE and Path(__file__).resolve() == r.BASE / "menu.py" and
              Path(r.__file__).resolve() == r.BASE / "release.py", "系统安装目录不匹配。")
    for module in ("menu.py", "release.py"):
        owned_file(r.BASE / module, owner=0)
    tools = r.BASE / "tools"
    for directory in (tools, r.BASE / "payload"):
        r.require(system_path(directory) == directory, "系统安装目录发生了重定向。")
    data = {name: small_file(r.BASE / name, owner=0) for name in r.PACKAGED - r.DISKS.keys()}
    r.records(data)
    for name, (size, _) in r.DISKS.items():
        r.require(owned_file(r.BASE / name, owner=0).st_size == size, "系统包介质长度异常。")
    # No offline.py, runpy dispatch or imports from the selected user release.
    sys.path.insert(0, str(tools))
    try:
        import launcher
        import common
        import host_pulse
        for module in (launcher, common, host_pulse):
            r.require(Path(module.__file__).resolve() == tools / (module.__name__ + ".py"), "启动组件来源异常。")
    finally:
        sys.path.pop(0)
    launcher.native_host()
    launcher.validate_release(tools)
    return launcher


def version(text):
    r.require(isinstance(text, str) and re.fullmatch(r"(?:0|[1-9][0-9]{0,5})(?:\.(?:0|[1-9][0-9]{0,5})){3}", text),
              "不支持当前安装的版本记录。")
    return tuple(map(int, text.split(".")))


def unique(fields):
    result = dict(fields)
    r.require(len(result) == len(fields), "版本选择含有重复字段。")
    return result


@dataclass(frozen=True)
class Plan:
    action: str
    current: str | None
    selection: str | None
    profile: tuple | None
    interrupted: tuple | None = None

    @property
    def needs_import(self):
        return self.action != "start"


def release_at(api, path, selected):
    folder(path)
    raw = small_file(path / "release.json")
    r.require(selected in r.APPROVED and r.sha(raw) == r.APPROVED[selected],
              "当前安装来自未核准的发行记录。请保留资料并核对原包。")
    for name in (*r.TOOLS, "Browser.qcow2", "EmptyProfiles.qcow2"):
        owned_file(path / name)
    record = api.validate_release(path)
    r.require(record["version"] == selected and record["templateSHA256"] == r.TEMPLATE_SHA256,
              "资料格式、发行号或原模板不同，已停止。")


def previous_boot(st):
    # Old launchers did not record a boot ID. Neither a missing socket nor
    # an elapsed timeout proves that a live browser has finished.
    with open("/proc/stat", encoding="ascii") as stream:
        start, = (int(line.split()[1]) for line in stream if line.startswith("btime "))
    return 0 < max(st.st_ctime_ns, st.st_mtime_ns) < start * 1_000_000_000


def absent_process(pid):
    try:
        fd = os.pidfd_open(pid)
    except ProcessLookupError:
        return True
    except (AttributeError, OSError):
        return False
    os.close(fd)
    return False


def interrupted_session(root, current):
    """Identify a previous-boot desktop session, never take over a live PID."""
    marker = root / "active.json"
    st = owned_file(marker, True)
    r.require(previous_boot(st), LOCK_WARNING)
    raw = small_file(marker, True)
    value = json.loads(raw, object_pairs_hook=unique)
    r.require(type(value) is dict and set(value) == {"pid", "runtime", "version", "session"}
              and value["version"] == current and type(value["pid"]) is int
              and 1 < value["pid"] < 2**31 and isinstance(value["session"], str)
              and re.fullmatch(r"Session-[a-z0-9_-]{8}", value["session"])
              and isinstance(value["runtime"], str), LOCK_WARNING)
    uid = os.getuid()
    runtime = Path(value["runtime"])
    bases = (Path("/run/user") / str(uid), Path("/tmp"))
    r.require(str(runtime) == value["runtime"] and re.fullmatch(r"run-[a-z0-9_-]{8}", runtime.name)
              and runtime.parent in (base / f"ynx-vm-{uid}" for base in bases)
              and runtime.resolve(strict=False) == runtime and not present(runtime)
              and absent_process(value["pid"]), LOCK_WARNING)
    lock = owned_file(root / "Session.lock", True)
    folder(root / "sessions")
    session = root / "sessions" / value["session"]
    folder(session)
    record = small_file(session / "session.json", True)
    details = json.loads(record, object_pairs_hook=unique)
    release = json.loads(small_file(root / "releases" / current / "release.json"), object_pairs_hook=unique)
    r.require(type(details) is dict and details.get("version") == current
              and type(details.get("profileSchema")) is int and details["profileSchema"] == 1
              and details.get("imageSHA256") == release["imageSHA256"], LOCK_WARNING)
    owned_file(session / "System.qcow2", True)
    return (value["session"], r.sha(raw), r.sha(record), st.st_dev, st.st_ino, st.st_ctime_ns,
            lock.st_dev, lock.st_ino, session.stat().st_dev, session.stat().st_ino)


def plan(api, root, *, offer_recovery=False):
    """Read only. Repeated after entering the launcher's actual Session.lock."""
    r.require(root.is_absolute() and root.resolve(strict=False) == root, "需要本机用户目录，不能经过符号链接。")
    if not present(root):
        return Plan("install", None, None, None)
    folder(root)
    interrupted = present(root / "active.json")
    if interrupted:
        r.require(offer_recovery and present(root / PROFILE) and present(root / "selection.json"),
                  LOCK_WARNING)
    releases = root / "releases"
    target = releases / r.VERSION
    items = []
    if present(releases):
        folder(releases)
        items = list(releases.iterdir())
        for path in items:
            if path.name.startswith(".install-"):
                raise ValueError("存在未完成的安装。请核实该次安装，原目录已保留。")
            folder(path)
            r.require(version(path.name) <= version(r.VERSION), "已安装更新版本。当前系统包不会降级或打开旧系统。")
    profile = root / PROFILE
    stamp = None
    if present(profile):
        s = owned_file(profile, True)
        stamp = (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns)
    if stamp is None:
        r.require(not present(root / "last-session.json") and not present(root / "sessions") and
                  not any(root.glob(".profile-*")) and not any(root.glob("Profiles*")), "检测到原会话或未完成初始化，但缺少资料盘。不会自动新建替代盘。")
    selection = root / "selection.json"
    if not present(selection):
        r.require(stamp is None and all(item == target for item in items),
                  "缺少原有版本选择，已保留安装和资料。")
        if present(target):
            release_at(api, target, r.VERSION)
            return Plan("resume", None, None, None)
        return Plan("install", None, None, None)
    raw = small_file(selection, True)
    value = json.loads(raw, object_pairs_hook=unique)
    r.require(isinstance(value, dict) and set(value) == {"current", "previous", "profileSchema"}
              and type(value["profileSchema"]) is int and value["profileSchema"] == 1, "原资料格式或版本选择异常。")
    current = value["current"]
    for name in (current, value["previous"]):
        if name is not None:
            r.require(version(name) <= version(r.VERSION), "存在更新的安装记录，不会降级。")
    r.require(current in r.APPROVED, "未确认的已有版本，已保留原系统和资料。")
    release_at(api, releases / current, current)
    if current != r.VERSION:
        r.require(not present(target), "新版目录已存在但未被选中。请核实升级或回退记录，不会自动替换。")
    prior = interrupted_session(root, current) if interrupted else None
    return Plan("start" if current == r.VERSION else "upgrade", current, r.sha(raw), stamp, prior)


def preserve_interrupted(api, root, initial, qemu_img):
    """Once confirmed, archive only the old marker with the actual disk gate held."""
    r.require(initial.interrupted is not None and initial.profile is not None, UNCONFIRMED)
    session_name, _, _, _, _, _, lock_dev, lock_ino, _, _ = initial.interrupted
    with api.gate(root) as fd:
        lock = os.fstat(fd)
        r.require((lock.st_dev, lock.st_ino) == (lock_dev, lock_ino)
                  and plan(api, root, offer_recovery=True) == initial, UNCONFIRMED)
        # qemu-img info rejects external/backed storage; check never uses -r
        # or ignores a conflicting image lock. No repair or replacement.
        info = api.check_qcow(root / PROFILE, qemu_img)
        r.require(info.get("dirty-flag") is False and info.get("virtual-size") == 4 * GIB,
                  "资料盘状态未确认，原资料和运行记录均已保留。")
        session = root / "sessions" / session_name
        archive = Path(tempfile.mkdtemp(prefix="interrupted-", dir=session))
        api.fsync_dir(session)
        r.require(plan(api, root, offer_recovery=True) == initial, UNCONFIRMED)
        os.rename(root / "active.json", archive / "active.json")
        api.fsync_dir(archive)
        api.fsync_dir(root)
        updated = plan(api, root)
        r.require(updated == Plan(initial.action, initial.current, initial.selection, initial.profile),
                  UNCONFIRMED)
        return updated


@contextlib.contextmanager
def checked_session(api, root, expected):
    """Tighten the lock boundary in this one private launcher module.

    The frozen installer hashes disks before acquiring the same gate used
    by the tar CLI. A preflight alone would allow a later selection change.
    Always enter the original gate once and preserve the exact inherited fd.
    """
    original = api.gate

    @contextlib.contextmanager
    def checked(path):
        r.require(path == root, UNCONFIRMED)
        with original(path) as fd:
            r.require(plan(api, path) == expected, UNCONFIRMED)
            yield fd

    api.gate = checked
    try:
        yield
    finally:
        api.gate = original


def install(api, root, initial, qemu_img):
    r.require(initial.needs_import, "当前版本无需重复安装。")
    with checked_session(api, root, initial):
        api.install(r.BASE / "tools", r.BASE / "payload/Browser.qcow2",
                    r.BASE / "payload/EmptyProfiles.qcow2", root, qemu_img)
    updated = plan(api, root)
    r.require(updated.action == "start" and updated.profile == initial.profile, UNCONFIRMED)
    return updated


def start(api, root, expected, tools, tcg):
    r.require(expected.action == "start" and expected.current == r.VERSION, UNCONFIRMED)
    with checked_session(api, root, expected):
        return api.launch(root, *tools, tcg)


def needs_tcg(api, machine):
    # Probe only native acceleration before asking the desktop user. Even
    # after this check launch() will re-evaluate KVM under the original rules.
    if machine in ("x86_64", "amd64"):
        return True
    r.require(machine in ("aarch64", "arm64"), "此包只支持 Debian 13 arm64 和 amd64。")
    try:
        acceleration, _ = api.acceleration(machine, False)
    except RuntimeError:
        # In this exact launcher a native probe raises if KVM is unavailable.
        return True
    r.require(acceleration == "kvm", "没有确认本机硬件加速能力。")
    return False


def runtime(api):
    qemu = api.executable(system_path(Path("/usr/bin/qemu-system-aarch64")))
    img = api.executable(system_path(Path("/usr/bin/qemu-img")))
    code, variables = (api.firmware_path(system_path(Path("/usr/share/AAVMF") / name))
                       for name in ("AAVMF_CODE.fd", "AAVMF_VARS.fd"))
    r.require(code != variables and code.stat().st_size == variables.stat().st_size == 64 << 20,
              "需要配套的 Debian ARM64 AAVMF 固件和变量模板。")
    machine = platform.machine().lower()
    return (qemu, img, code, variables), needs_tcg(api, machine)


def confirm(Gtk, state, tcg):
    if not tcg and not state.needs_import and state.profile is not None and state.interrupted is None:
        return True
    action = {"install": "安装并启动", "resume": "继续安装并启动",
              "upgrade": "升级并启动", "start": "启动"}[state.action]
    body = []
    if state.interrupted is not None:
        body.append("上次运行在电脑重启前中断。将先检查原资料盘，保留中断记录，再打开浏览器。"
                    "普通标签页可能重新加载，隐私连接需重新建立。")
        action = "检查资料并" + action
    if state.needs_import:
        if state.current:
            body.append(f"已安装 {state.current}。新版使用新的系统盘，保留旧版本和原资料盘。")
        body.append("当前用户下需约 760 MiB 用于系统盘，另请保留至少 3 GiB 可用空间和内存。")
    if state.profile is None:
        body.append("首次启动会初始化本机资料。")
    body.append("资料位置  ~/" + ROOT_NAME + "/")
    if tcg:
        body.append("本机不能使用 ARM64 KVM。使用 TCG 软件模拟可能需要几分钟甚至更久。本次是否同意使用？")
        action = "同意本次软件模拟并" + action
    body.append("进入桌面后按 Ctrl+Alt+0 选择窗口或正常关机。")
    dialog = Gtk.MessageDialog(text="YNX 浏览器虚拟机  " + r.VERSION, message_type=Gtk.MessageType.QUESTION,
                               buttons=Gtk.ButtonsType.NONE)
    dialog.set_title("YNX Browser VM")
    dialog.format_secondary_text("\n\n".join(body))
    dialog.add_button("取消", Gtk.ResponseType.CANCEL)
    dialog.add_button(action, Gtk.ResponseType.OK)
    dialog.set_default_response(Gtk.ResponseType.CANCEL)
    try:
        return dialog.run() == Gtk.ResponseType.OK
    finally:
        dialog.destroy()


def importing(Gtk, GLib, operation):
    dialog = Gtk.Dialog(title="YNX 浏览器虚拟机")
    dialog.set_deletable(False)
    dialog.set_resizable(False)
    box = dialog.get_content_area()
    box.set_border_width(24)
    box.set_spacing(14)
    spinner = Gtk.Spinner()
    box.add(spinner)
    box.add(Gtk.Label(label="正在核对系统盘并准备当前用户的版本，请稍候…"))
    result = []
    waiting = GLib.MainLoop()

    def worker():
        try:
            result.append(operation())
        except Exception as error:
            result.append(error)
        finally:
            GLib.idle_add(waiting.quit)

    spinner.start()
    dialog.show_all()
    thread = threading.Thread(target=worker)
    thread.start()
    try:
        waiting.run()
        thread.join()
    finally:
        dialog.destroy()
    if isinstance(result[0], Exception):
        raise result[0]
    return result[0]


def run(api, root, tools, tcg, Gtk, GLib):
    state = plan(api, root, offer_recovery=True)
    if not confirm(Gtk, state, tcg):
        return 0
    if api.memory_available() < 3 * GIB:
        raise RuntimeError("需要至少 3 GiB 可用内存。请稍后再试。")
    if state.interrupted is not None:
        state = importing(Gtk, GLib, lambda: preserve_interrupted(api, root, state, tools[1]))
    if state.needs_import:
        state = importing(Gtk, GLib, lambda: install(api, root, state, tools[1]))
    # The original launcher owns signals, local heartbeat and shutdown.
    # Launch on the main thread. Never terminate another running process.
    result = start(api, root, state, tools, tcg)
    if result["exitCode"] != 0:
        raise RuntimeError("虚拟机异常退出。已保留会话记录和资料，请检查本机 QEMU 及固件。")
    return 0


def main():
    os.umask(0o077)
    if sys.argv[1:] not in ([], ["--self-check"]):
        raise ValueError("此启动器只支持从菜单打开或执行 --self-check。")
    api = system_launcher()
    home = Path(pwd.getpwuid(os.getuid()).pw_dir)
    r.require(home == Path.home() and home.is_absolute() and home != Path("/"), "请在自己的桌面会话中打开。")
    tools, tcg = runtime(api)
    import gi
    gi.require_version("Gtk", "3.0")
    if sys.argv[1:]:
        print(json.dumps({"package": r.PACKAGE, "version": r.VERSION, "releaseSHA256": r.RELEASE_SHA256,
                          "acceleration": "tcg-consent-required" if tcg else "kvm",
                          "diskBodiesVerified": False, "vmStarted": False, "profilesRead": False}))
        return 0
    from gi.repository import Gtk, GLib
    if not Gtk.init_check()[0]:
        raise RuntimeError("请在已登录的图形桌面中打开。")
    return run(api, home / ROOT_NAME, tools, tcg, Gtk, GLib)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        detail = str(exc) if type(exc) in (ValueError, RuntimeError) else "请核对系统依赖、原包、存储和资料权限。"
        print("YNX Browser VM: " + detail, file=sys.stderr)
        if not sys.argv[1:] and os.getuid() == os.geteuid() != 0 and os.getgid() == os.getegid():
            try:
                import gi
                gi.require_version("Gtk", "3.0")
                from gi.repository import Gtk
                if Gtk.init_check()[0]:
                    dialog = Gtk.MessageDialog(text="未能启动 YNX 浏览器虚拟机",
                                               message_type=Gtk.MessageType.ERROR,
                                               buttons=Gtk.ButtonsType.CLOSE)
                    dialog.format_secondary_text(detail)
                    dialog.run()
                    dialog.destroy()
            except Exception:
                pass
        sys.exit(1)
