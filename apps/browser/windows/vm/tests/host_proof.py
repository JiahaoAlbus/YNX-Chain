"""Controlled Windows host proof of one disconnected desktop from a reviewed VM kit.

Use python -I -B tests/host_proof.py --help. Pass local absolute paths, the
independently approved launcher ZIP hash and the full offline release.
--bundle accepts the original tar or that version's reviewed desktop .deb.
Select the directory containing both native console programs and an explicit
pristine 64 MiB firmware pair. This never installs QEMU, enables networking,
opens a real profile or exports the local working directory. Keep it private.
Only host-proof.json is the concise result. Its absence means UNKNOWN.
"""
import argparse
import contextlib
import ctypes
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import sys

spec = importlib.util.spec_from_file_location("ynx_installed", Path(__file__).with_name("installed.py"))
installed = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installed)
kit = installed.kit
spec = importlib.util.spec_from_file_location("ynx_offline", Path(__file__).with_name("check_offline.py"))
offline = importlib.util.module_from_spec(spec)
spec.loader.exec_module(offline)

ARCH = {"win-x64": "X64", "win-arm64": "Arm64"}
COMMON_PHASES = ("sealed-prelaunch", "boot", "guest-poweroff", "process-exit")


class Arguments(argparse.ArgumentParser):
    def error(self, message):
        # Unrecognized arguments may be user paths. Never echo them to a log.
        self.exit(2, "Invalid or incomplete host proof options. See --help.\n")


def options(argv):
    parser = Arguments(description=__doc__, allow_abbrev=False)
    parser.add_argument("--rid", choices=ARCH, required=True)
    parser.add_argument("--sha256", type=str.lower, required=True, help="Approved launcher ZIP SHA-256.")
    parser.add_argument("--expect-release", dest="expect_guest", choices=kit.SUPPORTED_GUESTS, required=True)
    for name in ("output", "kit", "bundle", "qemu-dir", "firmware-code", "firmware-vars"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--reviewed-runtime", action="store_true", required=True,
                        help="I already approved this installed QEMU, its dependencies and pristine firmware.")
    parser.add_argument("--allow-tcg", action="store_true", required=True,
                        help="Allow one isolated, disconnected emulated desktop run.")
    parser.add_argument("--runtime-pins", type=Path,
                        help="Optional independently approved tools.json for a strict pre-launch identity match.")
    parser.add_argument("--archive-provider", choices=("winget", "msys2"))
    parser.add_argument("--archives", type=Path, help="Optional original tool archives for prepare.py digest checks.")
    flags = [value.partition("=")[0] for value in argv if value.startswith("--")]
    if len(flags) != len(set(flags)):
        parser.error("Duplicate option.")
    args = parser.parse_args(argv)
    if (args.archive_provider is None) != (args.archives is None):
        parser.error("Both archive options are required.")
    args.record = args.image = args.template = None
    args.desktop = True
    return args


def host(rid):
    kit.require(sys.platform == "win32" and sys.flags.isolated, "Run isolated on Windows.")
    shell = ctypes.WinDLL("shell32", winmode=0x800)
    kernel = ctypes.WinDLL("kernel32", winmode=0x800)
    kernel.GetCurrentProcess.restype = ctypes.c_void_p
    word = ctypes.c_ushort
    machine, native = word(), word()
    query = kernel.IsWow64Process2
    query.argtypes = [ctypes.c_void_p, ctypes.POINTER(word), ctypes.POINTER(word)]
    kit.require(not shell.IsUserAnAdmin() and
                query(kernel.GetCurrentProcess(), ctypes.byref(machine), ctypes.byref(native)) and
                native.value == kit.MACHINE[rid], "Use a matching native kit as a non-elevated Windows user.")


def reserved(part):
    if hasattr(os.path, "isreserved"):
        return os.path.isreserved(part)
    return Path(part).is_reserved()


def local(path, directory=False):
    # Reject device aliases and Win32-trimmed path components before accessing
    # the filesystem. prepare.plain checks fixed drives, ancestors and links.
    if os.name == "nt":
        for part in path.parts[1:]:
            kit.require(not part.endswith((" ", ".")) and not reserved(part) and
                        all(ord(c) >= 32 and c not in '<>:"|?*' for c in part), "Invalid path component.")
    return kit.plain(path, directory)


@contextlib.contextmanager
def held(path):
    # Keep the exact selected files open for shared read only until the owned
    # launcher returns. Never change ACLs, detach a mark, or replace a binary.
    local(path)
    kernel = ctypes.WinDLL("kernel32", use_last_error=True, winmode=0x800)
    open_file = kernel.CreateFileW
    open_file.argtypes = [ctypes.c_wchar_p, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_void_p,
                          ctypes.c_ulong, ctypes.c_ulong, ctypes.c_void_p]
    open_file.restype = ctypes.c_void_p
    handle = open_file(str(path), 0x80000000, 1, None, 3, 0x00200000, None)
    kit.require(handle not in (None, ctypes.c_void_p(-1).value), "Cannot hold input for read.")
    try:
        yield local(path)
    finally:
        kernel.CloseHandle(ctypes.c_void_p(handle))


def unique(items):
    obj = dict(items)
    kit.require(len(obj) == len(items), "Duplicate receipt key.")
    return obj


def read(path):
    with local(path).open("rb") as stream:
        data = stream.read(65537)
    kit.require(len(data) <= 65536, "Unexpected receipt size.")
    return json.loads(data, object_pairs_hook=unique)


def runtime(args, stack):
    folder = local(args.qemu_dir, True)
    files = {"vmSHA256": folder / "qemu-system-aarch64.exe", "imgSHA256": folder / "qemu-img.exe",
             "firmwareCodeSHA256": args.firmware_code, "firmwareVarsSHA256": args.firmware_vars}
    for key, path in files.items():
        stack.enter_context(held(path))
        if key.startswith("firmware"):
            kit.require(path.stat().st_size == kit.FLASH, "Unexpected firmware size.")
        else:
            kit.require(kit.pe_arch(path) == kit.MACHINE[args.rid], "Wrong tool architecture.")
    inputs = {key: kit.sha(path) for key, path in files.items()}
    kit.require(len(set(inputs.values())) == 4, "Tool or firmware pair reused.")
    return inputs


def compare_tools(tools, rid, inputs):
    kit.require(tools["host"] == ARCH[rid] and all(tools[key] == value for key, value in inputs.items()),
                "Observed runtime differs from the selected inputs.")
    version = tools["version"]
    kit.require(re.fullmatch(r"[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}", version) and
                tuple(map(int, version.split("."))) >= (8, 2, 0) and
                tools["firmware"] in ("edk2-arm", "edk2-aarch64", "AAVMF"), "Unexpected tools receipt.")


def confirmed(folder, rid, inputs, prior):
    # installed.desktop has checked the exact release, disk IDs, PCI layout,
    # non-networking, shutdown and the expected PPM hashes for this version.
    try:
        (folder / "desktop-failed.json").lstat()
    except FileNotFoundError:
        pass
    else:
        raise ValueError("Conflicting guest failure evidence.")
    tools = read(folder / "tools.json")
    compare_tools(tools, rid, inputs)
    kit.require(prior is None or all(prior[k] == tools[k] for k in ("firmware", "version")),
                "Runtime does not match the approved tools receipt.")
    receipt = read(folder / "desktop.json")
    frames = receipt["frames"]
    order = installed.desktop_frames(receipt["guest"])
    times = [frames[name][key] for name in order for key in ("firstObservedMs", "confirmedMs")]
    times.append(receipt["durationMs"])
    kit.require(all(type(receipt[key]) is int for key in ("systemBootIndex", "systemPciSlot", "exitCode")) and
                receipt["architecture"] == ARCH[rid] and set(frames) == set(order) and
                all(type(t) is int and 0 <= t <= 2147483647 for t in times) and times == sorted(times),
                "Invalid guest timing or host architecture.")
    return dict(runtimeMatched=True, qemuVersion=tools["version"], firmware=tools["firmware"],
                guestBooted=True, guestNetwork=False, hostDisplay=False, productionProfile=False,
                frameChecks=len(order), firstObservedMs=times[0], durationMs=times[-1], shutdownObserved=True)


def failure_phase(folder, pin):
    # Never echo arbitrary device errors, command lines, paths or JSON values.
    try:
        bad = read(folder / "desktop-failed.json")
        phases = (*installed.desktop_frames(pin["guestVersion"]), *COMMON_PHASES)
        if (bad["accepted"] is False and bad["guestRelease"] == pin["version"] and
                bad["imageSHA256"] == pin["imageSHA256"] and bad["phase"] in phases):
            exit_seen, forced = bad.get("exitObserved"), bad.get("emergencyStop")
            return {"guestStage": bad["phase"],
                    "guestExitObserved": exit_seen if type(exit_seen) is bool else None,
                    "emergencyStopRequested": forced if type(forced) is bool else None}
    except (OSError, ValueError, KeyError, TypeError, RecursionError):
        pass
    return {"guestExitObserved": None}


def execute(args, result):
    work = args.output
    result["stage"] = "reviewed-release"
    supply = kit.manifest(kit.HERE / "supply.json", kit.SUPPLY_SHA)
    pin = kit.reviewed_guests(supply)[args.expect_guest]
    result.update(guestRelease=pin["version"], launcher=kit.VERSION, rid=args.rid)
    result["stage"] = "launcher-archive"
    print("Checking the approved ZIP and installed launcher.", file=sys.stderr, flush=True)
    package, files = installed.metadata(local(args.kit, True), args.rid, args.sha256)
    exe = installed.install(package, files, args.sha256, work / "YNX VM, 本机检查", args.rid)
    result.update(kitSHA256=args.sha256, stage="launcher-self-check")
    with contextlib.redirect_stdout(io.StringIO()):
        installed.self_check(exe, work, args.rid, args.sha256, files)
    result.update(selfCheckPassed=True, sourceArchivesChecked=False, runtimePinsChecked=False)
    print("Checking local tools, firmware and original offline media.", file=sys.stderr, flush=True)
    if args.archives is not None:
        result["stage"] = "source-archives"
        kit.archives(args.archive_provider, args.rid, local(args.archives, True))
        result["sourceArchivesChecked"] = True
    with contextlib.ExitStack() as stack:
        result["stage"] = "installed-tools-and-firmware"
        inputs = runtime(args, stack)
        prior = None
        if args.runtime_pins is not None:
            result["stage"] = "approved-runtime-pins"
            prior = read(args.runtime_pins)
            compare_tools(prior, args.rid, inputs)
            result["runtimePinsChecked"] = True
        result["stage"] = "offline-archive"
        media = stack.enter_context(held(args.bundle))
        # Match the same reviewed wrapper selected by the offline verifier.
        # Do not fall back to a different wrapper or release on a mismatch.
        size, digest, offset, _ = offline.envelope(media, pin)
        kit.require(media.stat().st_size == size and kit.sha(media) == digest,
                    "Unexpected offline media.")
        # Exactly one diagnostic import. The native launcher independently
        # verifies the same held file and guest members before executing QEMU.
        result.update(archiveFormat="deb" if offset else "tar", archiveBytes=size,
                      archiveSHA256=digest, stage="disconnected-desktop")
        folder = work / "offline-guest"
        print("Running one disconnected guest. TCG may take several minutes. Keep the supervisor open.",
              file=sys.stderr, flush=True)
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                installed.desktop(exe, work, args)
            result["stage"] = "bind-observations"
            evidence = confirmed(folder, args.rid, inputs, prior)
        except Exception:
            result.update(failure_phase(folder, pin))
            raise
    result.update(evidence, accepted=True, stage="complete")


def run(args):
    result = dict(schema="ynx-windows-vm-host-proof-v1", accepted=False, stage="windows-host",
                  torTested=False, nymTested=False, privacyRoutesVerified=False)
    output = None
    try:
        host(args.rid)
        kit.require(args.reviewed_runtime and args.allow_tcg and installed.valid_inputs(args), "Consent required.")
        result["stage"] = "new-output"
        local(args.output.parent, True)
        kit.require(not args.output.name.endswith((" ", ".")) and not reserved(args.output.name), "Invalid output.")
        output = kit.fresh(args.output)
        execute(args, result)
    except KeyboardInterrupt:
        result.update(stage="interrupted", accepted=False, guestExitObserved=None)
    except Exception:
        # Failed, interrupted or unobserved runs must never be reclassified as
        # a clean guest exit. No re-launch or removal of possible live media.
        result["accepted"] = False
    if output is not None:
        try:
            kit.write(output / "host-proof.json", result)
        except Exception:
            result.update(stage="save-proof", accepted=False)
    print(json.dumps(result, sort_keys=True), flush=True)
    return 0 if result["accepted"] else 1


if __name__ == "__main__":
    sys.exit(run(options(sys.argv[1:])))
