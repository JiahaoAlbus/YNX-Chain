# Windows VM QA32 的本机供件与断网检查

## QA32 两种封装共用 81.40.1.1

| 文件 | 字节 | SHA-256 |
| --- | ---: | --- |
| `ynx-browser-vm-qa_81.40.1.1-1_all.deb` | 794368192 | `dd4c72e4e1e2a9a150f1c16556a3dd79d54dac3f9a654efe7f61eea768021294` |
| `YNX-Browser-Linux-Offline-81.40.1.1.tar` | 794398720 | `2623a48db3fc45a11f4fb363623e4e4bc51f65582952d40f73ebaee75b81ee5d` |
| QA32 supply.json | 27404 | `bfba5033defed83e23d984cc7b9deff1469dc270bacde3441a8b84cc3e8a4728` |

任选一份，不要解压。选用 .deb 时，请区分 Linux 宿主安装包和来宾内部的应用包。此处只接受完整宿主安装包。81.39.1.1、81.38.1.1、81.37.1.1、81.36.1.1、81.35.1.1、81.34.1.1、81.33.1.1 也接受配套的两种原包。更早版本只用原 .tar。

启动器在同一个只读句柄上核实整个文件的长度与摘要。通过后仅从指定的未压缩 data.tar 读取四项，沿用原发布记录、清单、磁盘头和两份磁盘的摘要校验。Windows 不安装 Debian 文件、不运行脚本。临时导入全部检查通过后才会成为本版的可选资料，不覆盖已有导入和浏览资料。QEMU 和固件仍需独立准备。

在只读原件上使用 Checks 的 `--verify-media-pair 81.40.1.1 <deb路径> <tar路径>` 可核对两种封装。该项不启动虚拟机，也不代表联网验收通过。

Windows QA26 配套 VM-QA16。Windows QA27 至 QA30 附带 VM-QA17。Windows QA31 配套 VM-QA18。Windows QA32 配套 VM-QA19。Windows QA33 配套 VM-QA20。Windows QA34 配套 VM-QA21。Windows QA35 与 QA36 配套 VM-QA22。Windows QA37 至 QA39 配套 VM-QA23。Windows QA40 配套 VM-QA24。Windows QA41 配套 VM-QA25。Windows QA42、Windows QA43 和 Windows QA44 配套 VM-QA26。Windows QA45 和 Windows QA46 配套 VM-QA27。Windows QA47 配套 VM-QA28。Windows QA48 配套 VM-QA29。Windows QA49 配套 VM-QA30。Windows QA50 配套 VM-QA31。Windows QA51 可通过“打开 Tor / Nym 独立窗口…”启动随附的 VM-QA32。Ctrl+Shift+P 仅打开说明。普通用户可直接参照[首次使用](README.md)，不必构建或再次下载启动器。单独核验发行包时可使用下方命令。

## 来源和适用范围

本目录的 `supply.json` 固定以下公开文件名、下载来源及摘要。脚本只读指定本机目录内的供件，不下载、不安装，也不将 QEMU、固件或来宾磁盘打进启动器 ZIP。核对摘要后仍应由原供件人按正常渠道验证签名、依赖和安装目录。不能从压缩包校验推断一份既有安装的真实来源。

| 主机 | 安装器方案 | MSYS2 方案 |
| --- | --- | --- |
| Windows x64 | [发布方 x64 发行记录](https://qemu.weilnetz.de/w64/2026/)中的 11.1.0 | [UCRT64 主包](https://packages.msys2.org/packages/mingw-w64-ucrt-x86_64-qemu?repo=ucrt64)和 [image-util](https://packages.msys2.org/packages/mingw-w64-ucrt-x86_64-qemu-image-util?repo=ucrt64) |
| Windows 11 ARM64 | [发布方 ARM64 发行记录](https://qemu.weilnetz.de/aarch64/2026/)中的 11.1.0，发布方列为实验性 | [CLANGARM64 主包](https://packages.msys2.org/packages/mingw-w64-clang-aarch64-qemu?repo=clangarm64)和 [image-util](https://packages.msys2.org/packages/mingw-w64-clang-aarch64-qemu-image-util?repo=clangarm64) |

[QEMU 下载页](https://www.qemu.org/download/)列出 Windows 供件渠道。WinGet 方案按 [Microsoft 11.1.0 清单](https://raw.githubusercontent.com/microsoft/winget-pkgs/master/manifests/s/SoftwareFreedomConservancy/QEMU/11.1.0/SoftwareFreedomConservancy.QEMU.installer.yaml)的两份 SHA-256，再核对发布方 [x64 SHA-512](https://qemu.weilnetz.de/w64/2026/qemu-w64-setup-20260811.sha512) 或 [ARM64 SHA-512](https://qemu.weilnetz.de/aarch64/2026/qemu-arm-setup-20260811.sha512)。固定的是已核实的 20260811 版，未授权切换新版或自动安装。

MSYS2 核对 11.2.0-1 的两份搬运包摘要。主包提供模拟器与固件，image-util 提供 `qemu-img.exe`。本机完整环境还要通过原包管理器的正常签名和依赖管理，包含 common、SDL、libslirp、zstd 等。仅核两份压缩包无法代替依赖闭包。[MSYS2 ARM64 支持说明](https://www.msys2.org/docs/arm64/)要求 Windows 11 ARM64。本启动器只接受匹配主机架构的原生控制台 PE 工具。

[QEMU 许可说明](https://www.qemu.org/docs/master/about/license.html)列出 GPL 第 2 版及各组件单独条款。[MSYS2 包清单](https://packages.msys2.org/base/mingw-w64-qemu)标注 GPL-2.0-or-later、LGPL-2.1-or-later、BSD-2-Clause、BSD-3-Clause 和 MIT。固件涉及额外组件许可，见 [Debian 对应的 EDK2 版权文件](https://metadata.ftp-master.debian.org/changelogs/main/e/edk2/edk2_2025.02-8+deb13u1_copyright)。有再分发需要时交原发行方处理对应源码、通知和授权。本工具只含 .NET 运行时及其许可、第三方通知，不重新发行上述外部工具或固件。

## 受审核的来宾版本

`supply.json` 的 `releases` 按完整发行号列出归档名、实际长度、镜像、空模板、应用包和构建记录的摘要。启动器与本机准备脚本使用同一份已核实清单的固定摘要。成品的 `PACKAGE.json` 在 `supportedGuestMedia` 中保留所有受支持的材料，`requiredOfflineMedia` 保留默认版本。切换版本仍要求独立确认目标。81.19.1.1 与 81.19.1.3 含有同一套来宾系统。核对任一发行包时都要检查该包的完整摘要和独立发行记录。仅凭分离磁盘与 Mac Build.json 或 image.json 无法证明 Linux 归档版本，回执的 `guestRelease` 保留为空。

81.20.1.1 已按新的系统盘和发行记录列入清单。后续版本须由原负责人提供对应的 image.json 或 Mac Build.json、Linux PACKAGE.json、未改动的原 tar 和发布审核依据。核实两端系统盘、应用包、平台、资料格式与空盘身份后才可在源码中加入对应记录，并同步更新嵌入摘要和准备脚本摘要。旧版 81.19 的审核项与原始记录保持不变。缺少任一输入时不得猜测摘要、从已安装的用户资料盘提取模板或允许任意本机清单。新版本首页样式变化须单独核实断网诊断中的图像判据。

正常入口与断网诊断均将本机系统盘的当次写入层和 `virtio-blk-pci` 配对，按 [QEMU 启动优先级](https://www.qemu.org/docs/master/system/bootindex.html) 只给这个设备指定 `addr=0x07,bootindex=1`，保留资料盘序列 `YNXPROFILES1`。按 [QEMU PCI 插槽分配规则](https://raw.githubusercontent.com/qemu/qemu/v11.1.0/hw/pci/pci.c)，若系统盘先占用自动分配的插槽，后续显卡可能占用正常运行网卡保留的 0x04。断网诊断不接网卡，单跑断网模式无法发现该冲突。固件变量始终从已批准的原始模板复制到新目录。不要重用此前会话的变量、指定其他机器的 PCI 地址或更改固件信任。记录中的 `systemBootIndex` 和 `systemPciSlot` 表示请求的启动优先级与系统盘地址，固件实际选择及桌面显示仍需相应主机验证。

## 原始 tar 验收与历史版本

使用已审核的原始 tar 即可，无需另装 Linux 或手工解包。离线安装和启动参见 [Windows 首次使用](README.md)。下表保留原三份本地 QA 材料。81.21.1.1、81.23.1.1、81.24.1.1、81.25.1.1、81.27.1.1、81.28.1.1、81.29.1.1、81.30.1.1、81.31.1.1、81.32.1.1、81.33.1.1、81.34.1.1、81.35.1.1、81.36.1.1、81.37.1.1、81.38.1.1、81.39.1.1 和本版 81.40.1.1 的记录见下节。已有旧包的安装不会自动切换。

| 核对内容 | 81.19.1.1 | 81.19.1.3 | 81.20.1.1 |
| --- | --- | --- | --- |
| 原包字节数 | `794675200` | `794685440` | `794767360` |
| 整包 SHA-256 | `e5c675caa032d602ab5c30058dccd22a0fbc7f71954fbb1b53d46284cbf07f73` | `4a532657e676606026a4c1dc63b5cd790b19e10006614cef690f03a78e440638` | `c2827e96ef3b34fe09d9d106418f31fe3c597c58aa3ca7163436ae9a3eb2af0f` |
| tools/release.json SHA-256 | `94bd61fdd97a7ff5038d531c947b5fccafd62a7baa6d74d38f3c63d86cf8058a` | `84bcfe60841d81a146277264f0e5937cd153386934406511b36888c685314904` | `364f8b6e1e26668f5276bcd42e7e63a5701113354d7503118a844ec0dbe5f048` |
| OFFLINE.json SHA-256 | `67bc1d97e85dd40d55c8757cc51cfad5a6742c8e679f0e5b050b218b7eb449cc` | `0de9ac8e9fc2034cbd144b0687118708bdd1987c80c746b585d1beef741a1633` | `e019183207408762b11b0ce51d62719c6966e3c2d3fc792631bb5c3441de4ba7` |

使用 [.NET 8 TarReader](https://learn.microsoft.com/en-us/dotnet/api/system.formats.tar.tarreader.getnextentry?view=net-8.0) 只读原件。导入固定的三个文件，保留其他来源文件在原包内。启动器每次重开均校验来宾系统和空白模板。完整验证会读取磁盘内容。Windows 真实运行还须有已批准的 QEMU 和匹配固件。

在原发行方本地工作目录可使用下列可选检查。它对同一份原始 tar 顺序只读一次，同时核对整包、两份磁盘和两个 JSON 文件，输出摘要，不复制镜像。仅用于可信原件。Windows 安装入口会自行复核，无需用户执行这一步。

```powershell
python -I -B tests/check_offline.py --guest 81.40.1.1 'D:\YNX\YNX-Browser-Linux-Offline-81.40.1.1.tar'
```

已审核的启动器可直接运行断网检查。仅在明确同意本次慢速 TCG 模拟时执行。使用绝对路径的新目录，放在 `RouteVM` 以外。导入只发生在检查目录，保留原包和用户资料。只有唯一配套 EDK2 时可省略固件路径。

```powershell
$bundle = 'D:\YNX\YNX-Browser-Linux-Offline-81.40.1.1.tar'
.\YNXBrowser.VM.exe desktop --bundle $bundle --expect-release 81.40.1.1 --qemu-dir 'C:\Program Files\qemu' --allow-tcg --output 'D:\QA\desktop-8140'
if ($LASTEXITCODE -ne 0) { throw '来宾桌面未验收，请保留检查目录' }
```

已有 `tools.json` 与 `desktop.json` 时按文末判据核实。诊断目录可能含磁盘、来宾图像及本机日志，不要作为公开构建产物上传。将 `desktop` 改为 `probe` 并使用不同的新目录，可只测试固件和挂盘。

## 历史 QA6 与 Linux 81.21.1.1

QA7 原样保留此审核行及其独立安装目录，不会因新增版本自动替换已安装的 81.21。81.21 原 tar 为 795299840 字节。

| 文件 | 81.21.1.1 SHA-256 |
| --- | --- |
| 原始 tar | `1dcba3d1eaf39c0c7b4d1ea7b49dfcb603303b9822e1df8515b6706b180e143f` |
| tools/release.json | `dc43bdf3f82e12e9148398c4b5e148524a377a707153d27955ed0f4fe9709e5d` |
| OFFLINE.json | `f67b32397cb9dba0b1c9d7cc94ea286acfd5e445c87e89e5c71f00f5638a9987` |
| image.json | `605b6a7616dbeac10eb2ad7e3030493c95b1049059e72df6552776c40ffbe9f3` |
| 系统盘 | `182c259a9b9e4fcef267a2635ea267d72c8ce45eb935c80cc31a32c5bbaed512` |
| 来宾 Debian 包 | `1c9e624df1331f07f4782312a3269bde071497b8222134042684b7f3d7977c5e` |
| QA6 supply.json（历史） | `6c84d612f98318e86d57afefa7345f7e1a63e290d9d988a265083fe0c005412b` |

## 历史 QA7 与 Linux 81.23.1.1

本版新增审核实体 `YNX-Browser-Linux-Offline-81.23.1.1.tar`，794644480 字节。它承载新的 Debian 系统盘和应用包，不能作为 81.21 的同盘重封装处理。系统盘为 789839872 字节；81.21 为 790495232 字节。空白资料模板仍为 4653056 字节、资料格式 v1；已有 Profiles-v1 不重置，不恢复为空盘。

| 文件 | 81.23.1.1 SHA-256 |
| --- | --- |
| 原始 tar | `97f8e640a652f3a279af57e13ab6aa9bcc73b35561c962e1f67d004e67ddf945` |
| tools/release.json | `7db217c9beeeff95e40ac6389e49125041220049b9e83dcb33ffaac64892b1b7` |
| OFFLINE.json | `b1a0bf74eaedd42379f96ff976073eb3002a5f0a322df9582ede5c5d28e40833` |
| image.json | `8f1891a7865aec5772dd34c360cd64d19f7eafa19505893a39d497cfc880fcc6` |
| 系统盘 | `3d09dd72151a088bb3f6867637330e27bd24107bde29d4a00a20c7d187087728` |
| 来宾 Debian 包 | `ad14c93a592e5e957e533d3dc861a85452b74a49492ba351c306238691d365cb` |
| 空白资料模板 | `8fef20aeef87467e67b710fcbc3476300db4dbca6a7f742962e46b78497b1c9b` |
| QA7 supply.json | `446a760e9fc438251410373a959a0e2d1fa45cd58965d302a4a911b146631434` |

sourceBuildRecordSHA256 绑定封存的 image.json 全文，Linux release.json 的 sourceRecordType 为 `ynx-sealed-image-v1`。分离盘仍须匹配各版原始记录、系统盘和空模板；复制字段或重新序列化 JSON 不能替代新记录全文。81.19 的旧格式例外不扩展到新版本。两端 CatalogDigest/SUPPLY_SHA 保持一致，LF 行尾摘要不变。

QA7 的审核行与清单摘要原样保留；它不是 QA8 的当前清单摘要。切换仍只使用该版的原始记录和系统盘。

## 历史 QA8 与 Linux 81.24.1.1

本版新增 `YNX-Browser-Linux-Offline-81.24.1.1.tar`（794511360 字节），系统盘为 789708800 字节。空白模板仍为 4653056 字节、格式 v1；已有资料盘不重置、不复制身份、不回滚。原五个完整发行号和审核值保持。

| 文件 | 81.24.1.1 SHA-256 |
| --- | --- |
| 原始 tar | `e199ffbe2db0580072189c5e75eb20bf696808771a8b7ba1d2cc3c4a3bb9589a` |
| tools/release.json | `951bfb80ac16a76be99585050286ecfb57a7cc86b2e49518b3ab37bb25a6d59a` |
| OFFLINE.json | `2a98d70b0b52c20e1ecb1a220c456c1343e2167fc03ad3007b967aa0bc26825c` |
| image.json | `7c073ac82d9badee1ac17040e8a997d86c3b9c2be445b31b9d105eddd21f2483` |
| 系统盘 | `f2da664062e64d9acaee50b4710b7ef053fc35d9db373d62291cd8f8e3396e90` |
| 来宾 Debian 包 | `c2317ad70f950b1b299823e326794f91725e6ed29f778b9e13837501c2ad0a9f` |
| QA8 supply.json | `b6cfc62bfedec64ae9c33531122e9cd3fe2adc109da68c237366ca0744deb2f8` |

81.24 的 sealed `image.json` 仍要求全文摘要匹配，不扩展 81.19 的旧格式例外。`CatalogDigest` 与 `SUPPLY_SHA` 同步；外置 JSON、文件名、参数或复制字段不能批准新版本。独立标识为 `0.4.3-windows-vm-qa8`，普通 Windows QA10 不受修改。SDK 8.0.428、运行时 8.0.34、原 feed、QEMU／固件、191 文件成品边界与显式 TCG 同意要求均不变。

```powershell
python -I -B tests/check_catalog.py
```

默认核对当前二十一行清单、各版记录、选择和篡改拒绝。`--source-only` 不读取磁盘正文或运行 Windows。发行时沿用 `tests/check_prepare.py`、C# Checks、两架构 `prepare.py package` 和 `tests/installed.py --dialogs`。请从本次 `kit/PACKAGE.json` 读取架构、版本、文件名及摘要。

历史 QA8 的六个 radio 选择项来自同一排序，无默认新版本。新系统只安装到 `media-81.24.1.1`，不覆盖旧介质。启动仍先持有同根 `Session.lock` 再打开 `Profiles-v1.qcow2`；任何版本的 `Active.json` 未解决时，切换版本也不能绕过。跨版本关闭／校验失败回归随原 C# Checks 执行。本次只做离线源码检查；没有将启动器编译、旧来宾或其他平台验收当作同版 Tor／Nym 浏览成功。

## QA32 与 Linux 81.40.1.1

首次导入后，系统盘位于独立目录 media-81.40.1.1。切换前请在来宾内正常关机并等待资料盘核验完成。下列记录只用于文件核对，Windows 实机启动、关机和联网仍需单独验收。

| 文件或字段 | 值 |
| --- | --- |
| archive | `YNX-Browser-Linux-Offline-81.40.1.1.tar` |
| bytes | `794398720` |
| imageBytes | `789577728` |
| archiveSHA256 | `2623a48db3fc45a11f4fb363623e4e4bc51f65582952d40f73ebaee75b81ee5d` |
| offlineManifestSHA256 | `af9ed777febe16da32add89a9e1c59de3f2821c8a352e03613130d21d9343e4b` |
| applicationDebSHA256 | `a2489e6a08a8d964603f1f319f149da3e18707fbe029f7a1574c74583d1ed5dc` |
| toolReleaseSHA256 | `df97a108195996bcba4c49765d352375731997221e11299635568d611c62e35a` |
| sourceBuildRecordSHA256 | `8e84405d34954087b5e52d27970444d28c798b84e548408fa190e3e5c28b34c8` |
| imageSHA256 | `3a6ce1eb7bf171c57b7e4fa480cacb75131d4a194cb4e74bbc37761dc39548ae` |
| templateSHA256 | `8fef20aeef87467e67b710fcbc3476300db4dbca6a7f742962e46b78497b1c9b` |

## 历史 QA27 与 Linux 81.39.1.1

原 Debian 安装包 ynx-browser-vm-qa_81.39.1.1-1_all.deb 为 796928192 字节，SHA-256 为 5455249eb5eff5c6d3707357bd8e8d9649aac53152f6dfc1598beb7df1e59932。原 tar 的身份见下表。QA27 清单的 SHA-256 为 ef0858fc053a8ea7274ef1e0583b308caf3924e1c8ed2e08e0ea2ddbf7a3951d。

首次导入后，系统盘位于独立目录 media-81.39.1.1。切换前请在来宾内正常关机并等待资料盘核验完成。下列记录只用于文件核对，Windows 实机启动、关机和联网仍需单独验收。

| 文件或字段 | 值 |
| --- | --- |
| archive | `YNX-Browser-Linux-Offline-81.39.1.1.tar` |
| bytes | `796948480` |
| imageBytes | `792133632` |
| archiveSHA256 | `2fedb397645cf3f33fa7f3de5beefccce063849dc907a77a8cac9110af198b7b` |
| offlineManifestSHA256 | `6639007a816f18eb7b403eb258094cac925100e77d6dc866d7ceb0154508a605` |
| applicationDebSHA256 | `4b1aa599f16450dd32116965855c526f6c18324f06104a71f5259b5a72045ff9` |
| toolReleaseSHA256 | `763e77007dc497667dbf18c58802ff8f477433f4c2c0dd71b9c36397db658a7b` |
| sourceBuildRecordSHA256 | `b7f787eab2ed11defd3d2a478ae4ef03ddc8bd60e4372e85672fc39352c96969` |
| imageSHA256 | `d508d43de6d2d233c94d294630b44f045b0ffe56400c18ef89905285e5a47228` |
| templateSHA256 | `8fef20aeef87467e67b710fcbc3476300db4dbca6a7f742962e46b78497b1c9b` |

## 历史 QA26 与 Linux 81.38.1.1

原 Debian 安装包 ynx-browser-vm-qa_81.38.1.1-1_all.deb 为 794634432 字节，SHA-256 为 1a155726a53c7ee29dcc50226c9a8f010c2033550b1c20d93c82889a7af46ba5。原 tar 的身份见下表。QA26 清单的 SHA-256 为 4a34f2b07c33c19ef03750445e1be15a70c1ab0ac90ba42ac33d086ea25f2c32。

首次导入后，系统盘位于独立目录 media-81.38.1.1。切换前请在来宾内正常关机并等待资料盘核验完成。下列记录只用于文件核对，Windows 实机启动、关机和联网仍需单独验收。

| 文件或字段 | 值 |
| --- | --- |
| archive | `YNX-Browser-Linux-Offline-81.38.1.1.tar` |
| bytes | `794654720` |
| imageBytes | `789839872` |
| archiveSHA256 | `6e48388700198ca3012fe15e5e913da59f6b1ea6b778e5f7c061a38a1840d803` |
| offlineManifestSHA256 | `0da15a7c96bc476fe8243fe1addae48f487da4728772b6b2e3c7ded5245ee66e` |
| applicationDebSHA256 | `c5b2198d74cc7195b9cad21d1c4a42893a00bda76ffea09063be1d74f0b6ebde` |
| toolReleaseSHA256 | `e7925e89c234c8711b224494bdcb692d09e52738d6d3d476ff3ceb543e640fad` |
| sourceBuildRecordSHA256 | `c2cb28539a98d04f8e61d1fcac6850dc901dd6d8cf692f0b56f3ef20efc7b254` |
| imageSHA256 | `bd5e99f3a1e2ad0d8f6d3c35f450b4ef024b3ca7f1d4beb0d759580df3d8e5d5` |
| templateSHA256 | `8fef20aeef87467e67b710fcbc3476300db4dbca6a7f742962e46b78497b1c9b` |

## 历史 QA24 与 Linux 81.37.1.1

原 Debian 安装包 ynx-browser-vm-qa_81.37.1.1-1_all.deb 为 795279552 字节，SHA-256 为 1fa793537b3d58535c02d255afc6ce46f0b10b26ceb81b9ed1c9986dfd46cc84。原 tar 的身份见下表。QA24 清单的 SHA-256 为 09fa57ac0404db41808712db9c0e2593f72006b588ead9dcc9f9daac20641cca。

首次导入后，系统盘位于独立目录 media-81.37.1.1。切换前请在来宾内正常关机并等待资料盘核验完成。下列记录只用于文件核对，Windows 实机启动、关机和联网仍需单独验收。

| 文件或字段 | 值 |
| --- | --- |
| archive | `YNX-Browser-Linux-Offline-81.37.1.1.tar` |
| bytes | `795310080` |
| imageBytes | `790495232` |
| archiveSHA256 | `fa6e64cd8175d40949cebe5edded3aa1069f5bdfc45780bbbd15b207b2550d7c` |
| offlineManifestSHA256 | `e0a45b0069a48950586c266a100c815644324415606e8a3a59b87204659b40a7` |
| applicationDebSHA256 | `f13365564b90812db50eb11e880de8a956f3076832b10465d6f021e150781788` |
| toolReleaseSHA256 | `cff4e22182a6a5bc0ced7260e154c3e5c23360633402a43900c6c17e944d309c` |
| sourceBuildRecordSHA256 | `44786e090c095af46eb678b66ec6000fe6462d360669593b000883b241c93711` |
| imageSHA256 | `b2ece465e8fa9c951d13776d64766b0e4101344fb77f2146376a54592d4ffa83` |
| templateSHA256 | `8fef20aeef87467e67b710fcbc3476300db4dbca6a7f742962e46b78497b1c9b` |

## 历史 QA23 与 Linux 81.36.1.1

原 Debian 安装包 ynx-browser-vm-qa_81.36.1.1-1_all.deb 为 795146432 字节，SHA-256 为 af919563a361386e48810291bbdfa3828f28cdc79849f22d0750f8a1e04955c8。原 tar 的身份见下表。QA23 清单的 SHA-256 为 4b82cff4b04e427f4cbf85a3698dd30df97255b04daa94f1e6dea56ea1beff42。

首次导入后，系统盘位于独立目录 media-81.36.1.1。切换前请在来宾内正常关机并等待资料盘核验完成。下列记录只用于文件核对，Windows 实机启动、关机及联网仍需单独验收。

| 文件或字段 | 值 |
| --- | --- |
| archive | `YNX-Browser-Linux-Offline-81.36.1.1.tar` |
| bytes | `795176960` |
| imageBytes | `790364160` |
| archiveSHA256 | `e9c28c94d7d2609bb1f10168c7d7a0c9082de5ff175600910a8287deb93c406b` |
| offlineManifestSHA256 | `ef35163e2b6822d5cbff53a3d94b7ea695a91b47d1843b1819370df3b63802ac` |
| applicationDebSHA256 | `63b5ca1686276cacdadcd3e3caf06d777bf8596170dfe73b668b3ba34d33c23b` |
| toolReleaseSHA256 | `348a1cb2db87b25cbb8acc3103c3a7c95e0978ddbb88c75d1c48be4bd505639f` |
| sourceBuildRecordSHA256 | `59d0af7d0092d55f84cc57c1bbc7ecbd9d73ec66b9f6e664553b7b69117e48fe` |
| imageSHA256 | `9b3a7937c0696d840044f6d0737494ede72874d575d356332f871a0f87fa651a` |
| templateSHA256 | `8fef20aeef87467e67b710fcbc3476300db4dbca6a7f742962e46b78497b1c9b` |

## 历史 QA21 与 Linux 81.35.1.1

原 Debian 安装包 ynx-browser-vm-qa_81.35.1.1-1_all.deb 为 795545792 字节，SHA-256 为 6776bcd552feb9d6f4eb97e8389345d210cdf8784e8b144a2faf2e5598e9f8ab。原 tar 的身份见下表。QA21 清单的 SHA-256 为 21faeb689f819a1d7c1cd8e112f891c649abf3431683720945703202c7fa37d6。

首次导入后，系统盘位于独立目录 media-81.35.1.1。切换前须正常关闭在用的来宾并等待资料盘核验完成。下列记录仅用于文件核对。Windows 上实际开机、关机和联网仍需单独验收。

| 文件或字段 | 值 |
| --- | --- |
| archive | `YNX-Browser-Linux-Offline-81.35.1.1.tar` |
| bytes | `795576320` |
| imageBytes | `790757376` |
| archiveSHA256 | `8085906c85c9a2696d971c5c9091c301966fcd5833f68c2163456869700fe335` |
| offlineManifestSHA256 | `38c1bb5a2a001e7f8ac9baded719dffb8f2b8d10d4ee9c7fae5dc2c049490de4` |
| applicationDebSHA256 | `6a6d86cec1b52c67e9addadacae6a64117c8905d35f7fe84908dbf68dc1cdb43` |
| toolReleaseSHA256 | `1ed036d428eb4017bedd2dc7eb017d7d3f01b0fd35092a1e6fc1b85ab75ff851` |
| sourceBuildRecordSHA256 | `fcc43067692cc6358446c7ca3f97f62c720481e677ada7c5f1fce9440770ff74` |
| imageSHA256 | `8f40a7192ac3b4b550fc14c371e7154570a9711911a3a3251f53f7a74d7a3c15` |
| templateSHA256 | `8fef20aeef87467e67b710fcbc3476300db4dbca6a7f742962e46b78497b1c9b` |

## 历史 QA20 与 Linux 81.34.1.1

原 Debian 安装包 ynx-browser-vm-qa_81.34.1.1-1_all.deb 为 794890432 字节，SHA-256 为 46b0b2a327611262cf2437b3460abc359e71e7de7ab33604e815b5a083e1df99。原 tar 的身份见下表。QA20 清单的 SHA-256 为 2e40ea93ed7d2561e844cefccb50713250aeee270a843aff95e22df9dc3e01dc。

首次导入后，系统盘位于独立目录 media-81.34.1.1。切换前须正常关闭在用的来宾并等待资料盘核验完成。下列记录仅用于文件核对。Windows 上实际开机、关机和联网仍需单独验收。

| 文件或字段 | 值 |
| --- | --- |
| archive | `YNX-Browser-Linux-Offline-81.34.1.1.tar` |
| bytes | `794920960` |
| imageBytes | `790102016` |
| archiveSHA256 | `f5a9e0f8938a2e68f4f5ddebc3259554b16fc0394e7d2a423fe40193ef7b5f08` |
| offlineManifestSHA256 | `11c5c8f2db48d1089cb52ffb767277d2a8d92a73e7095e63b1a1c59d031c8c26` |
| applicationDebSHA256 | `b2227cfe43f99033c49ef4cd55c5998d79cff4e5edcf89776a516008b3779e8d` |
| toolReleaseSHA256 | `ac17e054cf579ec9940a3bb01a04696ca47ef3a67f629c7d4f69d074632ea11a` |
| sourceBuildRecordSHA256 | `eba58beb87313ea8c825a0659f4b47ba0009a72e8c06481b709082ab73020531` |
| imageSHA256 | `002f36fbbd02aa55efbcecbb5e3ca4a96bb93d2cdbceeaafe52874084e74dc83` |
| templateSHA256 | `8fef20aeef87467e67b710fcbc3476300db4dbca6a7f742962e46b78497b1c9b` |

## 历史 QA18 与 81.33.1.1

原 Debian 安装包 ynx-browser-vm-qa_81.33.1.1-1_all.deb 为 795146432 字节，SHA-256 为 1bb482985d50f156aa028b2a0d67374f1a68542344967dd86d8c2b4e16405755。原 tar 的身份见下表。QA18 清单的 SHA-256 为 642715386f9a1eb8e6a2ab0cc3a8deaed2b86bcef3aeb5a30307f5738db824e1。

## 历史 QA17 与 Linux 81.33.1.1

首次使用请在版本列表中主动选择 81.33.1.1，核对下表中的原始 tar，再确认导入。系统盘放在 `media-81.33.1.1`。已安装的 `media-81.32.1.1` 和旧版仍可选。版本之间共用资料盘，切换前请正常关机并等待资料检查通过。安装器只包含启动器和核对信息，原始 tar 需另备。Windows 实际开机、联网、Tor 和 Nym 需分别验收。

| 文件或字段 | 值 |
| --- | --- |
| archive | `YNX-Browser-Linux-Offline-81.33.1.1.tar` |
| bytes | `795176960` |
| imageBytes | `790364160` |
| archiveSHA256 | `867a402b40d2f838168658bc1eac8b45bf7f350e98125f3751267173c3996a7c` |
| offlineManifestSHA256 | `8b4c8c8d9ca848b514815b33c11d1170cf621b33117ccfb161f0c13fef2b05c5` |
| applicationDebSHA256 | `9d0d93c3a6411efb09debd874460677d3efba610d2b5afb8c3b6c1b035c37aa2` |
| toolReleaseSHA256 | `236690eb309e3b821d120871e8a58d8e3d42d91774b58a84e0a04e4d582a96a9` |
| sourceBuildRecordSHA256 | `5a9b0d4e7ae912e576a8371b99512d084d402e1f9a4c90a5a13b50c1d5a09a18` |
| imageSHA256 | `87542c56b8dfde7ca44a558e81febf312cd198ac7a9bc15e24bdd32e732361ae` |
| templateSHA256 | `8fef20aeef87467e67b710fcbc3476300db4dbca6a7f742962e46b78497b1c9b` |
| QA17 supply.json | `16a415d059a2d95254ec9250476e138545ebb426c309f635f2e82a18cceb259b` |

## 历史 QA15 与 Linux 81.32.1.1

本版使用独立目录 `media-81.32.1.1`。已有 `media-81.31.1.1` 和其他已安装的系统可继续选择。版本之间共用资料盘和会话锁。请先从来宾正常关机，等资料检查通过后再切换。81.32 与 81.27 的原包和系统盘字节数相同，请核对整包 SHA-256 和完整版本号。下表记录本次供件。Windows 实际启动、联网和隐私线路仍需分别验收。

| 文件或字段 | 值 |
| --- | --- |
| archive | `YNX-Browser-Linux-Offline-81.32.1.1.tar` |
| bytes | `794849280` |
| imageBytes | `790036480` |
| archiveSHA256 | `ea91f23845cffc25b622b2896664fc64a5315d6022ca471cf76b1cd9969c71e1` |
| offlineManifestSHA256 | `3b17e0b99ec37ab98fc98f2046fd8d1a7f5dde8d664ff6e35fd92db54c03006e` |
| applicationDebSHA256 | `6f25f7cc55e04cffbe73020ef9b4f033e9f11d2be87bb6367b6c67d1bbe060f2` |
| toolReleaseSHA256 | `a8b74a34601a32e2dd98ab24b970f50414d8838aa1d3adef0205266e94b0e519` |
| sourceBuildRecordSHA256 | `76665e263a43b3defd1971a128baf04a612e15daee3da89465ddbe5c114605d2` |
| imageSHA256 | `07be98439366ccab2a5c922c30d9b0234159a5ba22007eb2df689ef9c75ace3e` |
| templateSHA256 | `8fef20aeef87467e67b710fcbc3476300db4dbca6a7f742962e46b78497b1c9b` |
| QA15 supply.json | `9b477bc0964ae2dc493363626f5f805dd5791108bf3a7c3c4e5daedf8f85a1b5` |

## 历史 QA14 与 Linux 81.31.1.1

新系统导入 `media-81.31.1.1`，先前的 `media-81.30.1.1` 和其他旧版保持原样。共用现有资料盘、会话锁及格式。切换版本前请正常关机并等待资料检查通过。下表核对本次原始供件，Windows 实际启动、来宾网络和隐私线路另行验收。

| 文件或字段 | 值 |
| --- | --- |
| archive | `YNX-Browser-Linux-Offline-81.31.1.1.tar` |
| bytes | `795043840` |
| imageBytes | `790233088` |
| archiveSHA256 | `da989a446521863a6d8c4403bed60a256ee6c8cbcd0fc181d894cc5164ca94fe` |
| offlineManifestSHA256 | `1e8c55742b55b4fd853401e40b5c776bd2cb37d14e09921594b0206f2c2a4ac4` |
| applicationDebSHA256 | `9d4ce7851ac9a0fdbcf97deb5e9fe6e7a44fa5c11dd01f10361f31fbf1ddb636` |
| toolReleaseSHA256 | `466d9ac7314f00076fe03d937019eefc28ffb8a1862201d8d50f44112ef57c7a` |
| sourceBuildRecordSHA256 | `aa651d2832d93f14e62ffa3887ca5b1d6f82724304fd75d48a7c4dd21efa115e` |
| imageSHA256 | `68faa4ca1e068e3c544a6f23e5cff4045e89d1a588b946af8603c07093ffafef` |
| templateSHA256 | `8fef20aeef87467e67b710fcbc3476300db4dbca6a7f742962e46b78497b1c9b` |
| QA14 supply.json | `42a342030be220c88381aa771366951e6e6f9dab6ed6691451f29e4bdd510eb5` |

## 历史 QA13 与 Linux 81.30.1.1

使用原始离线包，保留 81.29.1.1 原介质。新版独立安装到 `media-81.30.1.1`，共用原来的资料盘和会话锁。两版都从模式选择页进入。安装和切换前应先在来宾内正常关机，等待会话结束和资料检查完成。启动器包不含 QEMU、固件或来宾镜像。下列摘要绑定发行材料，Windows 主机上的实际启动与隐私线路须另外验收。

| 文件或字段 | 值 |
| --- | --- |
| archive | `YNX-Browser-Linux-Offline-81.30.1.1.tar` |
| bytes | `794460160` |
| imageBytes | `789643264` |
| archiveSHA256 | `4229583e155c0695540debaec8b1c5bfd85cb1000f8cccad1e702514d1e85012` |
| offlineManifestSHA256 | `30dd4f2b783479d72cf6f7e149123925c0a14e78029abc935612f68e73d0ed31` |
| applicationDebSHA256 | `16e01975f2300f2e2d828095b2c2ecd83f1f13a00d3036f6d5cc87f7f9db4765` |
| toolReleaseSHA256 | `d9bd49de468c09c8d7ee55e5e5a0168b16052695171b69434265054463463538` |
| sourceBuildRecordSHA256 | `044d979dd17e6cc6a5adea4d7441cb1904f9e5def6b82a4c360d72ec92312a6b` |
| imageSHA256 | `fe5225761adf5d570f69968ec8d539f8c288cbecfb8078fadd2dc972c683aa6a` |
| templateSHA256 | `8fef20aeef87467e67b710fcbc3476300db4dbca6a7f742962e46b78497b1c9b` |
| QA13 supply.json | `0e12d95930e99054350578f7ab563e9771f9a2f8e1ea0289403e5521e78906e8` |

## QA12 与 Linux 81.29.1.1

请使用独立交付的原始镜像包。首次进入时请明确选择模式。81.27、81.28 和 81.29 均显示模式选择页。升级沿用原用户资料，导入新系统盘之前须先正常关机。Windows 主机实际引导和网络验收需另行完成。

| 文件或字段 | 值 |
| --- | --- |
| archive | `YNX-Browser-Linux-Offline-81.29.1.1.tar` |
| bytes | `794787840` |
| imageBytes | `789970944` |
| archiveSHA256 | `da9cbeec834685badcdd9d044133d754cb83042c2448489b72e0369703241b4e` |
| offlineManifestSHA256 | `00285196c035ee0109568d7c2e6f68552732ea7a98dbc11313d18874140a6dc1` |
| applicationDebSHA256 | `5e69a1ff98eebcda6007e63e6507b5a5c9b1cabbcbe6e574661fb6fe485f9e49` |
| toolReleaseSHA256 | `95f37108b9f4be8d7cd82192577dc8a1444fc8e6da4026ff2eb17dcaf6ef9e71` |
| sourceBuildRecordSHA256 | `f7845f85df2797dad9e349305cd3a90ab34c377f4825636dd786fd5b1bcf6c24` |
| imageSHA256 | `588a519db814dde5abe960b5e01d3d4347c0c7f7460c3c230115bf51ddb67a13` |
| templateSHA256 | `8fef20aeef87467e67b710fcbc3476300db4dbca6a7f742962e46b78497b1c9b` |
| QA12 supply.json | `f4716be140975a79a8f1103fc0564c775fd6d3cdb7934cba3af8c682d0458ce6` |

## QA11 与 Linux 81.28.1.1

请使用独立交付的原始镜像包。首次进入时请明确选择模式。81.27 和 81.28 均显示模式选择页。升级沿用原用户资料，导入新系统盘之前须先正常关机。Windows 主机实际引导和网络验收需另行完成。

| 文件或字段 | 值 |
| --- | --- |
| archive | `YNX-Browser-Linux-Offline-81.28.1.1.tar` |
| bytes | `795310080` |
| imageBytes | `790495232` |
| archiveSHA256 | `f91f9f374313ef8e71654f0f54409fe3dd2c224960a189ec4eff04fedd828d8b` |
| offlineManifestSHA256 | `83dd62831143b0d95b00d19787570b982ee924543e09dfb38e665ad05d83b88d` |
| applicationDebSHA256 | `d1d50644c6073aeef3d13e9c96ef2971df6578517cb154f49a7c8172aaece572` |
| toolReleaseSHA256 | `9a22993d844df74daf37fa4ccacdc030c70b26bd27e6e234596c0ec7e0930e48` |
| sourceBuildRecordSHA256 | `a9c0db2f347f7bf6ef630314afe954c6072b37cedc9fa5874e05fc807a2bdccb` |
| imageSHA256 | `797bc4c3b2a4d7a7c7f8e2af7b774ec09199b9faa18d7a63cbde6c3f511dc003` |
| templateSHA256 | `8fef20aeef87467e67b710fcbc3476300db4dbca6a7f742962e46b78497b1c9b` |
| QA11 supply.json | `07f4d20f8e76f84f1764df9ac2d52d496317849c2ccd98307970b4ff95384a07` |

## QA10 与 Linux 81.27.1.1

原 tar 为 794849280 字节，系统盘为 790036480 字节。部署时沿用空资料盘模板，已有资料盘不覆盖。清单保留 QA9 及更早的七个受审版本。81.26 的窗口尺寸与下载中断尚处于诊断阶段，未列入清单。需在 Windows 上独立核验启动与实际浏览。

| 输入 | SHA-256 |
|---|---|
| Linux 原 tar | `43f27ae9a16a4178db8501df280870a2793b03742e8958c88c7062830321e532` |
| tools/release.json | `fbedef7f3b8760bc8df2dbb03354bc00c7766c0429b659d2e5938be42385d5d9` |
| OFFLINE.json | `1d51143fddcd0ca74b9053e13068410999b6d022e050d0f93210f81260eb2f2c` |
| 封存 image.json | `f362d812acdef2edf4fb094099199f52d3bd8460711526a991fc41b141db5ee5` |
| 系统盘 | `b863cbe83c39824d3ec21b8f198e11b4fe6a20eac93fdebb0f5d947b328f361c` |
| 应用 deb | `2a32c7e668a0e9bf3e0ca8e0881f7bfdb200aa7e6d06413936ee758a48ee18e1` |
| 空资料模板 | `8fef20aeef87467e67b710fcbc3476300db4dbca6a7f742962e46b78497b1c9b` |
| QA10 supply.json | `970f718da23d95c76a1b59a0317f6695fa253ec5ba6e1c0dcc7e208fde3fc481` |

## QA9 与 Linux 81.25.1.1

审核原 tar 为 794388480 字节，系统盘为 789577728 字节。旧六版保留各自的介质目录，七版共用既有资料格式 v1。新归档的四项输入已按字节核对，Windows 来宾桌面和隐私路线仍须在同版实机验证。

| 输入 | SHA-256 |
|---|---|
| Linux 原 tar | `3acefd6d43bb34193aaf2e3089c7275bd99895a4666cc08cb94565b6092252d1` |
| tools/release.json | `ec9ec592c41b6e89ffada9aba26ed15626c9a150c6bab23e18674f81cf6cd838` |
| OFFLINE.json | `3a2ccee1c0d2f7c32b8ccda69376c4f5659fcfaa9663ec2579a765da58cd5803` |
| 封存 image.json | `ac304caf2718ba143ceffc2adc93d13cefccab4e30f3181552bbbe0495e9c297` |
| 系统盘 | `e8bbb25237a74229b85144075bd930a2276ff8184e5b50bda2032cf82336cc40` |
| 应用 deb | `8b57c41ee6f318e7ebf456b44ea3554c20de618b2ec36293fc32bc8b4c5770b3` |
| 空资料模板 | `8fef20aeef87467e67b710fcbc3476300db4dbca6a7f742962e46b78497b1c9b` |
| QA9 supply.json | `cdf545bd9adb9442ac510d61162ae7065f8f6287edd257afa39e564874199826` |

供件复核可在本源码目录运行 `tests/measure_release.py`，指定原始包同目录的 `PACKAGE.json`、封存的 `image.json`、完整发行号和独立收到的 tar SHA-256。该脚本读取整包及记录，仅输出候选行。

## 在准备页核对已有的安装器

选中已导入版本或完成首次导入后，点击“查看详情”可核对本机架构对应的 WinGet 清单记录。点击“仅核对安装包…”并选择本机固定磁盘上的原始安装器。窗口只读取该文件，按照与 `verify-qemu` 相同的规则核验 SHA-256 和 SHA-512。支持的两项记录如下。

| Windows 主机 | 本机安装器 |
| --- | --- |
| x64 | `qemu-w64-setup-20260811.exe` |
| Windows 11 ARM64 | `qemu-arm-setup-20260811.exe` |

文件名仅作提示。缺少原件时可退出，保留已导入系统。校验不符或系统拒绝时请停止，保留原件和错误信息。摘要匹配后仍需按原渠道确认签名、依赖与安装，重新打开启动器，明确选择已有目录、配套固件和本次 TCG 启动。MSYS2 包请使用下方原有准备命令。直接进入目录选择框的旧构建也可通过 `qemu-source` 和 `verify-qemu` 执行本机核验。

## 准备命令

使用 Python 3.10 或更新版，在此源码目录运行。所有路径为示例。输出目录必须是新目录且父目录已存在。任选已有合格输入的路径。验证成功只生成 `archives.json`，不得跳过系统拒绝。

```powershell
python -I -B prepare.py verify --provider winget --rid win-x64 --input D:\ApprovedArchives --output D:\QA\check-x64
python -I -B prepare.py verify --provider msys2 --rid win-arm64 --input D:\ApprovedArchives --output D:\QA\check-arm
```

首选当前工具随附的匹配 EDK2。旧版配对为 [11.1.0 固件描述](https://raw.githubusercontent.com/qemu/qemu/v11.1.0/pc-bios/descriptors/60-edk2-aarch64.json)的 `edk2-aarch64-code.fd` 和 `edk2-arm-vars.fd`。新版使用 [11.2.0 描述](https://raw.githubusercontent.com/qemu/qemu/v11.2.0/pc-bios/descriptors/60-edk2-aarch64.json)的 `edk2-aarch64-vars.fd`。MSYS2 可选择同一前缀的 `bin` 和 `share\qemu`。

若已获批使用 [Debian 13 qemu-efi-aarch64 标准包](https://packages.debian.org/trixie/all/qemu-efi-aarch64/download)，下面的命令校验 2025.02-8+deb13u1 原包 SHA-256，再仅复制[公开标准文件](https://packages.debian.org/trixie/all/qemu-efi-aarch64/filelist)中的 `AAVMF_CODE.fd` 与 `AAVMF_VARS.fd`。每份必须是 64 MiB。仅支持普通条目及明确的同目录标准 CODE 到 secboot 别名。压缩格式、别名或尺寸不兼容时原样报错。不得改用非标准变量、关闭系统安全要求或替换密钥。

```powershell
python -I -B prepare.py aavmf --input D:\ApprovedArchives --output D:\QA\approved-uefi
```

## 非交互 TCG 检查（固件与旧版分离磁盘示例）

在正常低权用户终端中，使用已核实的原生 QEMU 和固件。先保证可用内存与磁盘各至少 3 GiB，另预留两份变量盘和测试资料盘副本的空间。第一条命令仅验证固件运行。第二条独立执行同样的检查，另用 **81.20** 的分离磁盘核对封存镜像。该示例只用于兼容性检查，不能将这些文件传给下文的 81.33.1.1 验收。运行含镜像检查即可覆盖第一条。不要自动重试被拒请求。

```powershell
$tools = @(
  '--qemu-dir', 'D:\msys64\ucrt64\bin',
  '--firmware-code', 'D:\msys64\ucrt64\share\qemu\edk2-aarch64-code.fd',
  '--firmware-vars', 'D:\msys64\ucrt64\share\qemu\edk2-aarch64-vars.fd',
  '--allow-tcg'
)
.\YNXBrowser.VM.exe probe @tools --output D:\QA\firmware-only
if ($LASTEXITCODE -ne 0) { throw '固件验证失败' }
```

```powershell
$sealed = @(
  '--record', 'D:\YNX\81.20\Build.json',
  '--image', 'D:\YNX\81.20\Browser.qcow2',
  '--template', 'D:\YNX\81.20\EmptyProfiles.qcow2'
)
.\YNXBrowser.VM.exe probe @tools @sealed --output D:\QA\probe-8120
if ($LASTEXITCODE -ne 0) { throw '主机或封存输入检查失败' }
```

- `tools.json` 记录本次工具、固件与架构信息，无用户路径。运行时指纹是观测值。
- `tcg.json` 要求无网卡、无图形窗口、无操作系统磁盘的固件进程经 [QMP](https://www.qemu.org/docs/master/interop/qmp-spec.html) 确认目标和三颗 vCPU，观察到运行和停止，再正常退出。只使用子进程私有标准输入输出。它不证明固件已经完整引导。
- `sealed.json` 另需核对两盘实际字节和记录、只读磁盘检查、专用写入层、空资料盘副本以及设备绑定。这个子进程始终带 `-S`，不发送继续运行命令，不挂载用户资料。QMP 在退出时允许先收到 EOF，最终仍需要正常进程退出码，见 [QEMU 退出协议](https://raw.githubusercontent.com/qemu/qemu/v11.2.0/qapi/control.json)。
- 每个无网诊断子进程的协议期限为 60 秒。失败时请求正常退出，必要时只结束本次独立诊断进程。保留已有分项记录，错误返回非零。正常浏览会话从不进入此路径。没有完整记录和成功退出码时请保留该阶段为未通过。
- Windows 原生匿名管道、断网 TCG、已封存设备绑定均无法代替真实 SDL、Debian 启动、Tor 或 Nym 业务和整窗隔离验收。

## 生成 Windows 启动器 ZIP

Windows QA32 的正常构建会从同一批已验证的本地 NuGet 依赖生成 `launcher/kit`，同时将其完整文件清单嵌入浏览器。请复用同一次构建的启动器，核对 `seal/PACKAGE.json` 的 `routeVM.sha256` 与 `launcher/kit/PACKAGE.json` 的 `sha256`。独立启动器的准备命令仅用于单独构建场景。

使用 QA6 正常构建校验过的本地 NuGet feed 和 .NET SDK 8.0.428。在同一个已授权的 Windows 构建环境运行以下命令。ARM64 使用对应的 `win-arm64` feed 和参数。工具仅从已有本地包源恢复，并保留 NuGet 正常签名验证。系统信任校验可能需要本机原有服务。

```powershell
python -I -B prepare.py package --rid win-x64 --feed D:\QA\ynx-win\feed --output D:\QA\launcher-x64
```

`kit` 内的 ZIP 和 `PACKAGE.json` 包括宿主架构、文件摘要和编译输入信息。仅创建在所选本机目录，不上传、不签发。Windows QA 工作流的可选检查只在原受限 Windows runner 执行本地包、管道和协议检查。没有受信镜像或 QEMU 的 runner 明确保留 TCG 和整机验收为未执行。

## 对实际成品运行断网检查

本节仅用于已核实的本机内部 QA 构建。沿用系统正常信任和批准流程。有下载标记的 ZIP、已被系统拒绝的程序不要交给测试脚本。

在源码 `apps/browser/windows/vm` 中使用上一步的 `kit`，并从受信构建记录取得预期 ZIP 摘要。该目录须包含原始 `PACKAGE.json` 和它记录的单架构 ZIP。请勿把分发目录中的 `win-x64-PACKAGE.json` 或 `win-arm64-PACKAGE.json` 当作脚本已识别的 `PACKAGE.json`，也不要改动原交付目录。普通用户请按 [图形导入流程](README.md) 操作。脚本解包到本次新目录下的 `YNX VM, 本机检查`，逐项读回 191 个实际文件，校验两个 PE 架构，运行成品的 `self-check`、本机架构工具目录核对、错误安装包与错误 tar 拒绝、缺少 TCG 同意时的拒绝检查。自检读取本机路由与电源观察接口，不发起联网请求。`localRouteState` 的 up、no-route、changed、suspended 分别代表本地默认路由可用、无可用路由、发生变化、处于休眠。unavailable 表示观察失败，成品检查会报错。up 不能证明外网或匿名网络可用。默认不会启动 QEMU、访问用户资料或打开 GUI。

```powershell
$kit = 'D:\QA\launcher-x64\kit'
$approved = Read-Host '请输入已批准构建记录中的 ZIP SHA-256'
python -I -B tests/installed.py --kit $kit --sha256 $approved --rid win-x64 --output D:\QA\installed-check
if ($LASTEXITCODE -ne 0) { throw '启动器成品验证失败' }
```

### Windows VM QA32 与 81.40.1.1

下例使用 Windows x64 的已审核 QEMU 安装和唯一配套的 EDK2 固件，从原构建记录独立取得与主机架构对应的 ZIP 摘要。只有已明确同意本次慢速软件模拟时才能执行带 `--allow-tcg` 的命令。此步骤已包含成品自检，无需重复执行前一条命令。

```powershell
$kit = 'D:\QA\launcher-x64\kit'
$approved = Read-Host '请输入已批准构建记录中的 ZIP SHA-256'
$bundle = 'D:\YNX\YNX-Browser-Linux-Offline-81.40.1.1.tar'
python -I -B tests/installed.py --kit $kit --sha256 $approved --rid win-x64 --output D:\QA\installed-8140 --desktop --expect-guest 81.40.1.1 --qemu-dir 'C:\Program Files\qemu' --allow-tcg --bundle $bundle
if ($LASTEXITCODE -ne 0) { throw '断网来宾桌面未通过' }
```

需要手动选择固件时，同时指定 `--firmware-code` 和 `--firmware-vars`，使用上文已核实的一对文件。Windows 11 ARM64 须同步更换 `$kit`、`$approved`、`--rid win-arm64` 和本机原生 QEMU 目录。同一份 81.40.1.1 原包可用于两种主机。

如需将本机工具、固件和原包绑定到一次断网桌面检查，可改用下列入口。只需执行其中一种检查。请先完成上述本机来源审核，给出对应架构的 `$kit`、`$approved` 和已审核的固件路径。下例以 81.40 原始 Linux 安装包为例。也可使用同版原始 tar。81.39、81.38、81.37、81.36、81.35、81.34 和 81.33 支持这两种原包，更早版本只接受其对应原始 tar。

```powershell
$qemu = Read-Host '请输入已核实的两个 QEMU 程序所在目录'
$code = Read-Host '请输入已核实的 ARM64 固件 CODE 完整路径'
$vars = Read-Host '请输入配对的原始 VARS 完整路径'
$bundle = 'D:\YNX\ynx-browser-vm-qa_81.40.1.1-1_all.deb'
python -I -B tests/host_proof.py --kit $kit --sha256 $approved --rid win-x64 --output D:\QA\proof-8140 --expect-release 81.40.1.1 --bundle $bundle --qemu-dir $qemu --firmware-code $code --firmware-vars $vars --reviewed-runtime --allow-tcg
if ($LASTEXITCODE -ne 0) { throw '请保留本次结果，核对失败阶段和关机状态' }
```

`host-proof.json` 中的 `archiveFormat`、`archiveBytes` 和 `archiveSHA256` 标识实际核过的完整文件。选择 .deb 时对应外层 Linux 发行包，不能填写内层应用包的摘要。核对失败时不尝试另一份包，不执行 Debian 安装脚本。结果缺失时保留未决状态，不要重复启动。此检查不授予联网资格。

若单独核对旧版 81.21.1.1，请将原包和 `--expect-guest` 一起改为该发行号，另用全新输出目录。核对分离磁盘时，去掉 `--bundle $bundle`，使用目标版本原始的 `--record`、`--image` 和 `--template`。分离磁盘不能证明具体 tar 的来源。不要将旧版示例的 `@sealed` 与新版发行号混用。

- 使用解包后成品的 `desktop` 入口。新建系统写入层、空白资料副本及独立固件变量。只给本次诊断进程一条本地标准输入输出控制管道，移除网卡、网络后端和真实在线通知，使用 `-display none`。不触发 Windows 宿主键鼠，不抓取宿主桌面。
- 读取 [QEMU 来宾显示缓冲区](https://raw.githubusercontent.com/qemu/qemu/v11.2.0/qapi/ui.json)的 PPM 帧。81.27、81.28、81.29、81.30、81.31、81.32、81.33、81.34、81.35、81.36、81.37、81.38、81.39 和 81.40 先确认选择页 `startup-picker`，在来宾内发送左 Ctrl+Alt+S，确认普通首页 `first-standard`。随后发送左 Ctrl+Alt+0，确认 `window-picker`，再次发送左 Ctrl+Alt+S，确认 `returned-standard`。更早的受支持版本直接检查普通首页，返回普通窗口时用左 Ctrl+Alt+1。每个画面均须连续两次匹配。`firstObservedMs` 含采样误差。
- 81.40 的启动选择页观察上限为 600 秒，首次普通首页为 150 秒，后两次切换各为 45 秒。整个流程共用 810 秒总期限。请求正常关机后，还需观察到 [SHUTDOWN 来宾事件](https://raw.githubusercontent.com/qemu/qemu/v11.2.0/qapi/run-state.json) 的 `guest-shutdown`、进程退出码 0，并重新核对资料副本。失败时先请求正常关机并等待，紧急退出仅限本次全新无网诊断进程，始终记为失败。
- `installed.json` 仅记录启动器自检。请同时核对本次 `offline-guest/desktop.json` 与对应的四份 `.ppm`（早期直接进入普通首页的版本为三份）。图像仅留本机。出现 `desktop-failed.json`、退出不明或缺少结果时不能判通过。此项不证明宿主 SDL 呈现、键盘、联网或 Tor/Nym 整窗隔离。受控 Windows 工作流的启动器、管道、解包和选包取消检查不启动来宾。断网桌面检查需要单独提供运行环境和原始介质。

本地磁盘引导保留 UEFI 和正常运行网卡。[virtio-net 默认网络引导 ROM](https://raw.githubusercontent.com/qemu/qemu/v11.1.0/hw/virtio/virtio-net-pci.c) 在部分发行件中缺失，因此按 [PCI 选配 ROM 规则](https://raw.githubusercontent.com/qemu/qemu/v11.2.0/hw/pci/pci.c)设置 `romfile=`，不请求 PXE 启动。正常窗口使用 [SDL 右 Ctrl 抓取键](https://raw.githubusercontent.com/qemu/qemu/v11.2.0/ui/sdl2.c)，左 Ctrl+Alt 交给来宾。请勿改用会抢占快捷键的默认 GTK 宿主组合键。

[Windows 块设备驱动](https://raw.githubusercontent.com/qemu/qemu/v11.2.0/block/file-win32.c) 对不同工具链的文件名编码支持不一致。启动时优先使用主机私有工作目录与 ASCII 相对文件名，保留空格，并按 QEMU 参数规则处理逗号。若只读输入仍包含无法表示的路径分量，将在私有 `CheckedInputs` 下生成校验副本，需要预留相应空间。原件保持不变，既有副本不匹配时拒绝覆盖。

### 单帧布局回归

在可读取测试组件的本地检查目录，可将已授权的空白来宾 P6 截帧通过标准输入传给 YNXBrowser.VM.Checks.dll，参数为 --inspect-ppm 和完整发行号。该入口只返回 Standard、Seat 或 Other，不保存来宾像素，不产生启动验收记录。仅可将单帧结论用于检查布局兼容性。真实启动、窗口切换和正常关机仍须由上面的成品流程分别确认。
