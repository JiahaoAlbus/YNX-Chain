# Windows VM QA3 的本机供件与断网检查

## 来源和适用范围

本目录的 `supply.json` 固定以下公开文件名、下载来源及摘要。脚本只读指定本机目录内的供件，不下载、不安装，也不将 QEMU、固件或来宾磁盘打进启动器 ZIP。核对摘要后仍应由原供件人按正常渠道验证签名、依赖和安装目录。不能从压缩包校验推断一份既有安装的真实来源。

| 主机 | 安装器方案 | MSYS2 方案 |
| --- | --- | --- |
| Windows x64 | [发布方 x64 发行记录](https://qemu.weilnetz.de/w64/2026/)中的 11.1.0 | [UCRT64 主包](https://packages.msys2.org/packages/mingw-w64-ucrt-x86_64-qemu?repo=ucrt64)和 [image-util](https://packages.msys2.org/packages/mingw-w64-ucrt-x86_64-qemu-image-util?repo=ucrt64) |
| Windows 11 ARM64 | [发布方 ARM64 发行记录](https://qemu.weilnetz.de/aarch64/2026/)中的 11.1.0，发布方列为实验性 | [CLANGARM64 主包](https://packages.msys2.org/packages/mingw-w64-clang-aarch64-qemu?repo=clangarm64)和 [image-util](https://packages.msys2.org/packages/mingw-w64-clang-aarch64-qemu-image-util?repo=clangarm64) |

[QEMU 下载页](https://www.qemu.org/download/)列出 Windows 供件渠道。WinGet 方案按 [Microsoft 11.1.0 清单](https://raw.githubusercontent.com/microsoft/winget-pkgs/master/manifests/s/SoftwareFreedomConservancy/QEMU/11.1.0/SoftwareFreedomConservancy.QEMU.installer.yaml)的两份 SHA-256，再核对发布方 [x64 SHA-512](https://qemu.weilnetz.de/w64/2026/qemu-w64-setup-20260811.sha512) 或 [ARM64 SHA-512](https://qemu.weilnetz.de/aarch64/2026/qemu-arm-setup-20260811.sha512)。固定的是已核实的 20260811 版，未授权切换新版或自动安装。

MSYS2 核对 11.2.0-1 的两份搬运包摘要。主包提供模拟器与固件，image-util 提供 `qemu-img.exe`。本机完整环境还要通过原包管理器的正常签名和依赖管理，包含 common、SDL、libslirp、zstd 等。仅核两份压缩包无法代替依赖闭包。[MSYS2 ARM64 支持说明](https://www.msys2.org/docs/arm64/)要求 Windows 11 ARM64。本启动器只接受匹配主机架构的原生控制台 PE 工具。

[QEMU 许可说明](https://www.qemu.org/docs/master/about/license.html)列出 GPL 第 2 版及各组件单独条款。[MSYS2 包清单](https://packages.msys2.org/base/mingw-w64-qemu)标注 GPL-2.0-or-later、LGPL-2.1-or-later、BSD-2-Clause、BSD-3-Clause 和 MIT。固件涉及额外组件许可，见 [Debian 对应的 EDK2 版权文件](https://metadata.ftp-master.debian.org/changelogs/main/e/edk2/edk2_2025.02-8+deb13u1_copyright)。有再分发需要时交原发行方处理对应源码、通知和授权。本工具只含 .NET 运行时及其许可、第三方通知，不重新发行上述外部工具或固件。

## 原始 81.19 tar 的成品验收

首选直接使用封存的 `YNX-Browser-Linux-Offline-81.19.1.1.tar`。无需 Linux 或手工解包。离线安装和启动参见 [Windows 首次使用](README.md)。发行记录将这套原件列为本地 QA 材料。

| 核对内容 | 固定输入 |
| --- | --- |
| 原包大小 | 794675200 字节 |
| 整包 SHA-256 | `e5c675caa032d602ab5c30058dccd22a0fbc7f71954fbb1b53d46284cbf07f73` |
| `tools/release.json` SHA-256 | `94bd61fdd97a7ff5038d531c947b5fccafd62a7baa6d74d38f3c63d86cf8058a` |
| `OFFLINE.json` SHA-256 | `67bc1d97e85dd40d55c8757cc51cfad5a6742c8e679f0e5b050b218b7eb449cc` |

使用 [.NET 8 TarReader](https://learn.microsoft.com/en-us/dotnet/api/system.formats.tar.tarreader.getnextentry?view=net-8.0) 只读原件。导入固定的三个文件，保留其他来源文件在原包内。启动器每次重开均校验来宾系统和空白模板。完整验证会读取磁盘内容。Windows 真实运行还须有已批准的 QEMU 和匹配固件。

在原发行方本地工作目录可使用下列可选检查。它对同一份原始 tar 顺序只读一次，同时核对整包、两份磁盘和两个 JSON 文件，输出摘要，不复制镜像。仅用于可信原件。Windows 安装入口会自行复核，无需用户执行这一步。

```powershell
python -I -B tests/check_offline.py 'D:\YNX\YNX-Browser-Linux-Offline-81.19.1.1.tar'
```

在没有 Python 的普通用户电脑上，可直接从已批准并解开的启动器运行一次断网验收。下方目录要求全新，导入只发生在本次检查目录。保留源文件和原资料盘。启动器确认存在唯一配套 EDK2 时可省略固件路径，其他情况使用下文完整参数。

```powershell
$bundle = 'D:\YNX\YNX-Browser-Linux-Offline-81.19.1.1.tar'
.\YNXBrowser.VM.exe desktop --bundle $bundle --qemu-dir 'C:\Program Files\qemu' --allow-tcg --output 'D:\QA\desktop-8119'
if ($LASTEXITCODE -ne 0) { throw '来宾桌面未验收，请保留检查目录' }
```

已有 `tools.json` 与 `desktop.json` 时按文末判据核实。诊断目录可能含磁盘、来宾图像及本机日志，不要作为公开构建产物上传。将 `desktop` 改为 `probe` 并使用不同的新目录，可只测试固件和挂盘。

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

## 非交互 TCG 检查

在正常低权用户终端中，使用已核实的原生 QEMU 和固件。先保证可用内存与磁盘各至少 3 GiB，另预留两份变量盘和测试资料盘副本的空间。第一条命令仅验证固件运行。第二条独立执行同样的检查，并附加实际封存镜像核对。运行含镜像检查即可覆盖第一条。不要自动重试被拒请求。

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
  '--record', 'D:\YNX\81.19\image.json',
  '--image', 'D:\YNX\81.19\Browser.qcow2',
  '--template', 'D:\YNX\81.19\EmptyProfiles.qcow2'
)
.\YNXBrowser.VM.exe probe @tools @sealed --output D:\QA\probe-8119
if ($LASTEXITCODE -ne 0) { throw '主机或封存输入检查失败' }
```

- `tools.json` 记录本次工具、固件与架构信息，无用户路径。运行时指纹是观测值。
- `tcg.json` 要求无网卡、无图形窗口、无操作系统磁盘的固件进程经 [QMP](https://www.qemu.org/docs/master/interop/qmp-spec.html) 确认目标和三颗 vCPU，观察到运行和停止，再正常退出。只使用子进程私有标准输入输出。它不证明固件已经完整引导。
- `sealed.json` 另需核对两盘实际字节和记录、只读磁盘检查、专用写入层、空资料盘副本以及设备绑定。这个子进程始终带 `-S`，不发送继续运行命令，不挂载用户资料。QMP 在退出时允许先收到 EOF，最终仍需要正常进程退出码，见 [QEMU 退出协议](https://raw.githubusercontent.com/qemu/qemu/v11.2.0/qapi/control.json)。
- 每个无网诊断子进程的协议期限为 60 秒。失败时请求正常退出，必要时只结束本次独立诊断进程。保留已有分项记录，错误返回非零。正常浏览会话从不进入此路径。没有完整记录和成功退出码时请保留该阶段为未通过。
- Windows 原生匿名管道、断网 TCG、已封存设备绑定均无法代替真实 SDL、Debian 启动、Tor 或 Nym 业务和整窗隔离验收。

## 生成 Windows 启动器 ZIP

使用 QA6 正常构建校验过的本地 NuGet feed 和 .NET SDK 8.0.428。在同一个已授权的 Windows 构建环境运行以下命令。ARM64 使用对应的 `win-arm64` feed 和参数。工具仅从已有本地包源恢复，并保留 NuGet 正常签名验证。系统信任校验可能需要本机原有服务。

```powershell
python -I -B prepare.py package --rid win-x64 --feed D:\QA\ynx-win\feed --output D:\QA\launcher-x64
```

`kit` 内的 ZIP 和 `PACKAGE.json` 包括宿主架构、文件摘要和编译输入信息。仅创建在所选本机目录，不上传、不签发。现有 QA6 工作流的可选检查只在原受限 Windows runner 执行本地包、管道和协议检查。没有受信镜像或 QEMU 的 runner 明确保留 TCG 和整机验收为未执行。

## 对实际成品运行断网检查

本节仅用于已核实的本机内部 QA 构建。沿用系统正常信任和批准流程。有下载标记的 ZIP、已被系统拒绝的程序不要交给测试脚本。

在源码 `apps/browser/windows/vm` 中使用上一步的 `kit`，并从受信构建记录取得预期 ZIP 摘要。脚本解包到本次新目录下的 `YNX VM, 本机检查`，逐项读回 191 个实际文件，校验两个 PE 架构，运行成品的 `self-check`、本机架构工具目录核对、错误安装包与错误 tar 拒绝、缺少 TCG 同意时的拒绝检查。自检读取本机路由与电源观察接口，不发起联网请求。默认不会启动 QEMU、访问用户资料或打开 GUI。

```powershell
$kit = 'D:\QA\launcher-x64\kit'
$approved = Read-Host '请输入已批准构建记录中的 ZIP SHA-256'
python -I -B tests/installed.py --kit $kit --sha256 $approved --rid win-x64 --output D:\QA\installed-check
if ($LASTEXITCODE -ne 0) { throw '启动器成品验证失败' }
```

在受信工具和原始 81.19 tar 齐全的独立低权 Windows 环境中，复用前文的 `$bundle`、`$tools`。原包命令会覆盖成品自检。若持有独立的发行记录和两份磁盘，可将 `--bundle $bundle` 替换为前文的 `@sealed`，两种输入不得混用。ARM64 必须切换到对应的已核实安装包、工具和 `win-arm64`。

```powershell
python -I -B tests/installed.py --kit $kit --sha256 $approved --rid win-x64 --output D:\QA\installed-8119 --desktop @tools --bundle $bundle
if ($LASTEXITCODE -ne 0) { throw '断网来宾桌面未通过' }
```

- 使用解包后成品的 `desktop` 入口。新建系统写入层、空白资料副本及独立固件变量。只给本次诊断进程一条本地标准输入输出控制管道，移除网卡、网络后端和真实在线通知，使用 `-display none`。不触发 Windows 宿主键鼠，不抓取宿主桌面。
- 读取 [QEMU 来宾显示缓冲区](https://raw.githubusercontent.com/qemu/qemu/v11.2.0/qapi/ui.json)的 PPM 帧。按 81.19 GTK 标准首页的标签带、工具栏、标识和搜索按钮分区特征，连续两次确认后才算观察到首帧。随后只在来宾内发送左 Ctrl+Alt+0 和左 Ctrl+Alt+1，验证选择页并返回普通首页。`firstObservedMs` 包含离散采样误差，不用作精准性能对标。
- 请求正常关机，要求 [SHUTDOWN 来宾事件](https://raw.githubusercontent.com/qemu/qemu/v11.2.0/qapi/run-state.json) 为 `guest-shutdown`、进程退出码 0，随后重新核对资料副本。首次显示观察期至多 600 秒，切换各 45 秒，协议总期限 810 秒。失败时先请求正常关机并等待，紧急退出仅限本次全新无网诊断进程，始终记为失败。
- 验收记录位于输出目录的 `installed.json` 和 `offline-guest/desktop.json`。三份已确认的 `.ppm` 仅保存在本机，可按记录逐张复查。出现 `desktop-failed.json`、无正常退出或缺任一结果时保留未通过。此检查不证明宿主 SDL 的呈现和快捷键、联网或 Tor/Nym 整窗隔离。现有 QA6 受控工作流只执行解包自检。桌面命令需显式提供全部输入并另外运行。

本地磁盘引导保留 UEFI 和正常运行网卡。[virtio-net 默认网络引导 ROM](https://raw.githubusercontent.com/qemu/qemu/v11.1.0/hw/virtio/virtio-net-pci.c) 在部分发行件中缺失，因此按 [PCI 选配 ROM 规则](https://raw.githubusercontent.com/qemu/qemu/v11.2.0/hw/pci/pci.c)设置 `romfile=`，不请求 PXE 启动。正常窗口使用 [SDL 右 Ctrl 抓取键](https://raw.githubusercontent.com/qemu/qemu/v11.2.0/ui/sdl2.c)，左 Ctrl+Alt 交给来宾。请勿改用会抢占快捷键的默认 GTK 宿主组合键。

[Windows 块设备驱动](https://raw.githubusercontent.com/qemu/qemu/v11.2.0/block/file-win32.c) 对不同工具链的文件名编码支持不一致。启动时优先使用主机私有工作目录与 ASCII 相对文件名，保留空格，并按 QEMU 参数规则处理逗号。若只读输入仍包含无法表示的路径分量，将在私有 `CheckedInputs` 下生成校验副本，需要预留相应空间。原件保持不变，既有副本不匹配时拒绝覆盖。
