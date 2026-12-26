"""Fixed publisher inputs shared by the Debian packager and read-only menu."""
import hashlib
import json
from pathlib import Path

VERSION = "81.26.1.1"
GUEST = "81.26"
PACKAGE = "ynx-browser-vm-qa"
DEB_VERSION = VERSION + "-1"
ARCHIVE_ROOT = "YNX-Browser-Linux-Offline-" + VERSION
ARCHIVE_BYTES = 794460160
ARCHIVE_SHA256 = "8d0d4fb97978906b39362362190f5bfab40b771321a02c32816e645aeb5d4091"
MANIFEST_SHA256 = "989e7fa641e3c59d180d0b8a7710ec5c1123fea50b195cb22b6a45ae2d3435d7"
RELEASE_SHA256 = "098809768fd32f141dc3dba259a9366222cc220ec29ad85228e0120235179287"
BUILD_SHA256 = "c02a401fc8a5e627d78fabed08e36cb4810b32a6b652a4f3d6c2ae0a1677cdf4"
DEB_SHA256 = "3ceef018c43102911f3487e8223ea86b0a349f7b8f7cadd6cd17e1d4a31ebd63"
IMAGE_SHA256 = "23812465a36eeb2e13c388c927e2089fb1009ccf562571bcac41d55a0021133e"
TEMPLATE_SHA256 = "8fef20aeef87467e67b710fcbc3476300db4dbca6a7f742962e46b78497b1c9b"
# Older packages identify legitimate upgrade sources only. Their launchers
# are never imported into the menu process.
APPROVED = {
    "81.19.1.1": "94bd61fdd97a7ff5038d531c947b5fccafd62a7baa6d74d38f3c63d86cf8058a",
    "81.19.1.3": "84bcfe60841d81a146277264f0e5937cd153386934406511b36888c685314904",
    "81.20.1.1": "364f8b6e1e26668f5276bcd42e7e63a5701113354d7503118a844ec0dbe5f048",
    "81.21.1.1": "dc43bdf3f82e12e9148398c4b5e148524a377a707153d27955ed0f4fe9709e5d",
    "81.23.1.1": "7db217c9beeeff95e40ac6389e49125041220049b9e83dcb33ffaac64892b1b7",
    "81.24.1.1": "951bfb80ac16a76be99585050286ecfb57a7cc86b2e49518b3ab37bb25a6d59a",
    "81.25.1.1": "ec9ec592c41b6e89ffada9aba26ed15626c9a150c6bab23e18674f81cf6cd838",
    VERSION: RELEASE_SHA256,
}
DISKS = {"payload/Browser.qcow2": (789643264, IMAGE_SHA256),
         "payload/EmptyProfiles.qcow2": (4653056, TEMPLATE_SHA256)}
TOOLS = ("launcher.py", "host_pulse.py", "common.py", "README.md")
SUPPORT = ("tests/test_linux_host.py", "tests/fixtures/host_link.py", "package.py")
WRAPPER = ("offline.py", "OFFLINE.md", "ynx-browser")
METADATA = {"tools/release.json": RELEASE_SHA256, "OFFLINE.json": MANIFEST_SHA256}
SMALL = {*METADATA, *WRAPPER, *("tools/" + f for f in (*TOOLS, *SUPPORT))}
PACKAGED = {*METADATA, *DISKS, *("tools/" + f for f in TOOLS)}
BASE = Path("/usr/lib") / PACKAGE


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def records(small):
    """Use only issuer-authenticated records. No file names become commands."""
    for name, pin in METADATA.items():
        require(sha(small[name]) == pin, "发行记录与安装包版本不符，已保留原件。")
    release = json.loads(small["tools/release.json"])
    offline = json.loads(small["OFFLINE.json"])
    fields = {"version": VERSION, "profileSchema": 1, "guestArchitecture": "aarch64"}
    require(all(release[k] == offline[k] == v for k, v in fields.items()) and
            release["schema"] == "ynx-linux-host-v1" and offline["schema"] == "ynx-linux-offline-v1" and
            release["guest"] == GUEST and release["sourceBuildRecordSHA256"] == BUILD_SHA256 and
            release["applicationDebSHA256"] == DEB_SHA256 and release["imageSHA256"] == IMAGE_SHA256 and
            release["templateSHA256"] == TEMPLATE_SHA256 and
            offline["personalProfilesIncluded"] is False and offline["releaseSHA256"] == RELEASE_SHA256 and
            set(offline["files"]) == (SMALL | DISKS.keys()) - {"OFFLINE.json"} and
            set(release["files"]) == set(TOOLS) and set(release["supportFiles"]) == set(SUPPORT),
            "发行包格式或来源不匹配。")
    checks = offline["files"]
    for path, (_, pin) in DISKS.items():
        require(checks[path] == release["externalFiles"][Path(path).name] == pin, "系统盘记录不匹配。")
    for name, pin in {**release["files"], **release["supportFiles"]}.items():
        require(checks["tools/" + name] == pin, "启动器记录不匹配。")
    require(set(small) in (SMALL, PACKAGED - DISKS.keys()), "启动器文件集合不完整。")
    for name, raw in small.items():
        if name != "OFFLINE.json":
            require(checks[name] == sha(raw), "启动器文件校验失败。")
    return release
