"""Fixed publisher inputs shared by the Debian packager and read-only menu."""
import hashlib
import json
from pathlib import Path

VERSION = "81.29.1.1"
GUEST = "81.29"
PACKAGE = "ynx-browser-vm-qa"
DEB_VERSION = VERSION + "-1"
ARCHIVE_ROOT = "YNX-Browser-Linux-Offline-" + VERSION
ARCHIVE_BYTES = 794787840
ARCHIVE_SHA256 = "da9cbeec834685badcdd9d044133d754cb83042c2448489b72e0369703241b4e"
MANIFEST_SHA256 = "00285196c035ee0109568d7c2e6f68552732ea7a98dbc11313d18874140a6dc1"
RELEASE_SHA256 = "95f37108b9f4be8d7cd82192577dc8a1444fc8e6da4026ff2eb17dcaf6ef9e71"
BUILD_SHA256 = "f7845f85df2797dad9e349305cd3a90ab34c377f4825636dd786fd5b1bcf6c24"
DEB_SHA256 = "5e69a1ff98eebcda6007e63e6507b5a5c9b1cabbcbe6e574661fb6fe485f9e49"
IMAGE_SHA256 = "588a519db814dde5abe960b5e01d3d4347c0c7f7460c3c230115bf51ddb67a13"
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
    "81.26.1.1": "098809768fd32f141dc3dba259a9366222cc220ec29ad85228e0120235179287",
    "81.27.1.1": "fbedef7f3b8760bc8df2dbb03354bc00c7766c0429b659d2e5938be42385d5d9",
    "81.28.1.1": "9a22993d844df74daf37fa4ccacdc030c70b26bd27e6e234596c0ec7e0930e48",
    VERSION: RELEASE_SHA256,
}
DISKS = {"payload/Browser.qcow2": (789970944, IMAGE_SHA256),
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
