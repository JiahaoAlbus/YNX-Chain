"""Fixed publisher inputs shared by the Debian packager and read-only menu."""
import hashlib
import json
from pathlib import Path

VERSION = "81.36.1.1"
GUEST = "81.36"
PACKAGE = "ynx-browser-vm-qa"
DEB_VERSION = VERSION + "-1"
ARCHIVE_ROOT = "YNX-Browser-Linux-Offline-" + VERSION
ARCHIVE_BYTES = 795176960
ARCHIVE_SHA256 = "e9c28c94d7d2609bb1f10168c7d7a0c9082de5ff175600910a8287deb93c406b"
MANIFEST_SHA256 = "ef35163e2b6822d5cbff53a3d94b7ea695a91b47d1843b1819370df3b63802ac"
RELEASE_SHA256 = "348a1cb2db87b25cbb8acc3103c3a7c95e0978ddbb88c75d1c48be4bd505639f"
BUILD_SHA256 = "59d0af7d0092d55f84cc57c1bbc7ecbd9d73ec66b9f6e664553b7b69117e48fe"
DEB_SHA256 = "63b5ca1686276cacdadcd3e3caf06d777bf8596170dfe73b668b3ba34d33c23b"
IMAGE_SHA256 = "9b3a7937c0696d840044f6d0737494ede72874d575d356332f871a0f87fa651a"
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
    "81.29.1.1": "95f37108b9f4be8d7cd82192577dc8a1444fc8e6da4026ff2eb17dcaf6ef9e71",
    "81.30.1.1": "d9bd49de468c09c8d7ee55e5e5a0168b16052695171b69434265054463463538",
    "81.31.1.1": "466d9ac7314f00076fe03d937019eefc28ffb8a1862201d8d50f44112ef57c7a",
    "81.32.1.1": "a8b74a34601a32e2dd98ab24b970f50414d8838aa1d3adef0205266e94b0e519",
    "81.33.1.1": "236690eb309e3b821d120871e8a58d8e3d42d91774b58a84e0a04e4d582a96a9",
    "81.34.1.1": "ac17e054cf579ec9940a3bb01a04696ca47ef3a67f629c7d4f69d074632ea11a",
    "81.35.1.1": "1ed036d428eb4017bedd2dc7eb017d7d3f01b0fd35092a1e6fc1b85ab75ff851",
    VERSION: RELEASE_SHA256,
}
DISKS = {"payload/Browser.qcow2": (790364160, IMAGE_SHA256),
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
