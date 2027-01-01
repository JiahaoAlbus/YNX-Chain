# YNX Browser VM · Windows QA28 · Debian ARM64

Windows QA26 配套 VM-QA16。Windows QA27 至 QA30 沿用 VM-QA17，仍需原始 tar。Windows QA31 配套 VM-QA18。Windows QA32 配套 VM-QA19。Windows QA33 配套 VM-QA20。Windows QA34 配套 VM-QA21。Windows QA35 与 QA36 配套 VM-QA22。Windows QA37 至 QA39 配套 VM-QA23。Windows QA40 配套 VM-QA24。Windows QA41 配套 VM-QA25。Windows QA42、Windows QA43 和 Windows QA44 配套 VM-QA26。Windows QA45 和 Windows QA46 配套 VM-QA27。Windows QA47 包含同架构的 VM-QA28 启动器。它在独立的 QEMU 窗口中打开 Debian 浏览器。Tor 和 Nym 连接、搜索和下载均由来宾系统处理。打开或关闭这个窗口不会切换 Windows 普通或无痕标签的网络，也不会转交当前网址或搜索词。

**还需另备** 已审核的本机 QEMU、配套固件和原始 Linux 离线包。核对来源与硬件要求请看[供件说明](SUPPLY.md)。请勿把启动器自检、主机有可用路由或进程退出码 0 当作隐私线路连通证明。

## 进入 81.40 桌面

- **使用内置 VM-QA28 的 Windows 主包** 时，请先完整解压、运行 `Install-YNXBrowserQA.exe` 并从开始菜单打开安装好的浏览器。直接运行解压目录下的主程序无法通过安装路径核对。点浏览器右上角的网络按钮，选择 **打开 Tor / Nym 独立窗口…**。浏览器会核对随附的 `RouteVM` 文件并打开启动器。**Ctrl+Shift+P** 只显示说明。「核验已装独立启动器」只检查随包组件，检查已导入的系统请用下方的「核验已导入版本」。无需另下 VM ZIP，也不要把离线包、QEMU 或其他文件放入 `RouteVM`。
- **单独使用 VM-QA28 ZIP** 时，核对架构与独立提供的完整 SHA-256，按系统正常审批流程解压到新目录，双击其中的 `YNXBrowser.VM.exe`。若系统拒绝或校验失败，请保留现场并停止。
- 在“打开 YNX 浏览器”中，首次使用会列出 **81.40.1.1**，没有默认选中项。核对完整版本号后点“继续”。可直接选择 Linux 试用安装包 `ynx-browser-vm-qa_81.40.1.1-1_all.deb`（794,368,192 字节，SHA-256 为 `dd4c72e4e1e2a9a150f1c16556a3dd79d54dac3f9a654efe7f61eea768021294`）。不要解压或改后缀。选择 .deb 只会导入系统盘、空模板和版本记录，Windows 不会运行 Linux 安装脚本。也可选择原始 `YNX-Browser-Linux-Offline-81.40.1.1.tar`。两项只需一份。tar 整包为 794,398,720 字节，SHA-256 为 `2623a48db3fc45a11f4fb363623e4e4bc51f65582952d40f73ebaee75b81ee5d`。核对后点“核验并导入此版本”。已导入的版本无需重复导入。
- 导入确认框会显示本机目标目录、内存和目标盘空间要求。请为 `%LOCALAPPDATA%` 所在盘预留显示的空间。内存或空间暂时不足时，保留原包和资料，待条件满足后重新选择同一份文件即可。若另一窗口已导入同版，请返回版本列表，选择该版本，点“继续”后选“核验已导入版本”。
- **想先核对文件** 时，选中完整版本号，点“仅核验原包…”。选择本机原件，核对文件和预期 SHA-256 后点“开始只读核验”。已有同版系统时也能这样检查下载的原包。核验无需 QEMU，完成后退出，不导入、不检查已安装系统，也不写入浏览资料。以后选择“继续”时仍会重新核验。
- **检查已导入的系统** 时，选择本机版本，点“继续”后选“核验已导入版本”。这一步会读取本机的发行记录、系统盘和空白资料盘模板，不需要原包或 QEMU，也不会读取浏览资料。核验后退出。打开虚拟机时仍须重新核验并确认。
- “所有版本…”按新到旧排列，每页最多六项。用“上一页”和“下一页”查找，翻页后需重新选中完整版本号。“发现目录，待核验”只说明发现了本机版本目录。
- 若看到“目录不可用”，请用“所有版本…”查明对应版本。可以点“仅核验原包…”检查该版原文件，也可明确选择其他可用版本。不可用的目录不会被当作新安装位置。请保留原资料，核对当前账户、目录和读取权限，不要使用管理员权限重试。
- 完成导入后只想保留系统，可点“退出”。再次打开时仍需主动选择版本。启动器每次都会在启动前重新核验文件。
- 已按正常流程安装并审核 QEMU 时，点“选择安装目录…”，选择本机安装或其 `bin`。核对 ARM64 固件。只有明确同意慢速 TCG 模拟后才会启动。
- 请使用普通 Windows 账户打开启动器。若原包版本或大小不符，点“重新选择原包…”换文件，或点“返回版本选择”重新指定版本。若原包文件名对应另一已收录版本，“返回版本选择”会打开该版本所在页，仍须自己选择。文件名只帮助定位，不能证明来源。返回后不会沿用刚才的文件，也不会自动导入或启动。点“取消”可退出。QEMU 或固件不匹配时，可按下方提示更正当前选择，也可取消并保留已导入的系统。
- 选择文件时若提示占用或锁定，等复制或写入结束后，手动重选原包、程序目录或固件。若提示权限不足，保留原件并核对普通账户的读取权限，无需改用管理员。
- 启动确认框中的“查看详情”显示两份 QEMU 程序及 CODE、VARS 的本机 SHA-256，便于和已核实的文件比对。启动前会在后台再次核对这四份文件和来宾数据。任一文件变更都会阻止启动。摘要相同仅说明四份文件未变，仍须独立核实工具来源、签名和依赖。
- 手头只有本机的官方安装包时，点“查看详情”核对本机架构、来源和摘要。选“仅核对安装包…”可只读检查原文件。无论结果如何，均不会自动安装或启动。匹配后仍须独立核实签名，按 Windows 正常流程完成安装。随后重新打开启动器，选回已导入版本。
- 如果所用版本直接显示目录选择框，可取消并使用下方命令行核对。只用该次安装随附的完整启动器，切勿把后继文件覆盖进已有安装目录。

### 找不到系统或固件时

- **已导入的系统**　在准备页展开「查看详情」可见当前版本的本机目录。点「选择安装目录…」时，启动器先检查系统盘和空白模板的大小、发行记录的大小和摘要。缺件时，按提示核对同一 Windows 账户、版本目录和原件。不要清空目录、覆盖文件或删除会话标记。恢复后选择同一版本并点「核验已导入版本」做完整检查。无需重复导入。
- **QEMU**　选择同一安装下同时含有 `qemu-system-aarch64.exe` 和 `qemu-img.exe` 的目录，或它们所在 `bin` 的上一级。缺少程序时请核对已批准的完整安装，勿拼接不同来源的文件。
- **ARM64 固件**　发现多组 EDK2 时，按相对目录和 VARS 文件名区分，点「查看详情」核对两份文件的完整路径。列表没有默认选项。手动选择时，VARS 文件框从刚选的 CODE 目录打开。两份文件必须在同一目录，每份均为 64 MiB。AAVMF 须另行核准并手动选择。
- **选错文件**　程序目录已经核对过时，点「重选固件…」可只改本次的固件选择。更换安装请点「重选程序目录…」。工具或文件变化时仍会重新校验，取消不会启动或保存信任。

### 使用与退出

进入虚拟机后，在“选择窗口”中单击所需模式，也可按 ↑ 或 ↓ 选择后按 Enter。左 Ctrl+Alt+S 打开普通浏览，左 Ctrl+Alt+T 打开 Tor，左 Ctrl+Alt+N 打开 Nym。等待所选路线在窗口内完成验证。连接失败时留在原模式，不要转交网址或搜索词给普通窗口。

退出前先保存资料，等待下载完成。按左 Ctrl+Alt+0 或左 Ctrl+Alt+Q 返回“选择窗口”，点“关闭虚拟机”，核对提示后点“关闭”。默认按钮是“返回”，未完成的下载会取消。等到 Windows 启动器显示“虚拟机已退出，资料盘完整性检查通过。”后再点“退出”。请保留启动器窗口，不要在写盘时关闭 QEMU。

81.40 的断网桌面检查要求先看到选择页，再打开普通窗口、返回选择页并再次打开普通窗口。Windows 实机启动、系统关机、Tor 和 Nym 实网以及整窗隔离均需另行验收。

## 保留原版和用户资料

VM-QA28 保留 VM-QA27 审核过的全部 20 个版本，新增 81.40.1.1。选错已收录的安装包时，请确认要切换到哪个版本，再按提示重新选择原文件。完整清单包括 81.19.1.1、81.19.1.3、81.20.1.1、81.21.1.1、81.23.1.1、81.24.1.1、81.25.1.1、81.27.1.1、81.28.1.1、81.29.1.1、81.30.1.1、81.31.1.1、81.32.1.1、81.33.1.1、81.34.1.1、81.35.1.1、81.36.1.1、81.37.1.1、81.38.1.1、81.39.1.1 和 81.40.1.1。81.33.1.1、81.34.1.1、81.35.1.1、81.36.1.1、81.37.1.1、81.38.1.1、81.39.1.1 和 81.40.1.1 均支持 Debian 安装包导入。二十一个版本共用原空白资料模板与资料格式 v1。81.40 使用独立的系统盘、应用包和封存记录。不得把旧盘改名替代。启动器不会自动切换版本。

- `install --bundle` 按实际长度和整包 SHA-256 确认审核版本。导入到独立版本目录，拒绝覆盖。程序只信任构建时嵌入的清单。外置 JSON、文件名和版本参数都不能增加版本。
- 一个版本已安装时 `open` 可以直接使用它。只有一个 81.19 包时也可指定 `--guest 81.19`。多个版本并存时用 `open --guest 81.40.1.1` 指定目标。图形入口使用 Windows 原生对话框明确选择完整发行号或导入尚未安装的原包。没有预选版本，不会自动升级。选中版本无效、缺失或损坏时停止，不自动回到其他系统盘。
- 各版本共用原来的 `Profiles-v1.qcow2` 和会话互斥句柄，不同版本不可同时使用该资料盘。先正常关机并完成资料校验，再选择另一版本；未完成的 `Active.json` 必须保留，不要删除或改名。不复制账号或为不同版本创建身份分支。只有架构、资料格式、空盘模板和容量均匹配的版本受支持。启动前须正常关机，并保留原有数据与未决操作。切换系统版本不会回滚使用过程中已经保存的资料。
- 首次通过资料盘校验后，启动器在私有目录中保留 `Profile-v1.json`。仅记录资料格式、设备序列和模板摘要，不记录账号、浏览或登录信息。发现已有标记或 QA3 的会话输入记录却找不到原资料盘时，停止并提示保留现场，不会用空盘替代。

## Windows x64 首次使用

1. 使用 Windows 浏览器内置入口，或完整解压已核实的独立 `YNX-Browser-VM-0.4.3-windows-vm-qa28-win-x64.zip`。保留全部启动器文件。将原包（81.40.1.1、81.39.1.1、81.38.1.1、81.37.1.1、81.36.1.1、81.35.1.1、81.34.1.1 与 81.33.1.1 可用 .deb 或 .tar，更早版本只用 .tar）放在独立的本机目录中，稍后在文件选择窗口中选取。
2. 准备来源已确认的本机 QEMU。可在启动器目录用下面的命令查阅本版本记录的安装器和校验已取得的原件。正常完成发行方安装和系统批准后，确认同一安装包含模拟器、磁盘工具、固件、SDL、TCG 及用户模式网络。无需给启动器管理员权限。
3. 打开 Windows 浏览器网络菜单中的独立窗口，或在独立版目录双击 `YNXBrowser.VM.exe`。在原生窗口选中完整发行号，再点“继续”。首次使用时请选择与完整版本号匹配的原件。仅独立解压版可在启动器同目录放置并选取同名原包。核对目标发行号与预期 SHA-256 后点“核验并导入此版本”。启动器核对整包、发布记录、磁盘头和两份磁盘摘要，只将 `release.json`、系统盘和空白模板写入当前用户的私有目录。保留 Linux 脚本在原包内，不执行脚本。核验导入阶段显示不代表百分比的等待动画，须安全完成。开始前可以取消。完成后取消启动会保留已导入系统和原资料。
4. 点“选择安装目录…”，选择已核实的 QEMU 安装目录或其 `bin`。请明确选用经核实的 EDK2 配对，或手动选择配套的 CODE 和 VARS。确认版本、程序目录和两份固件路径后，点击“我同意慢速 TCG，打开此版本”。取消不启动。程序每次重新验证本机材料。后续打开同版无需再次导入离线包。
5. Windows 11 ARM64 需选原生 ARM64 浏览器或独立 `YNX-Browser-VM-0.4.3-windows-vm-qa28-win-arm64.zip`，并配套原生 ARM64 工具。该架构的 QEMU 安装器仍属实验性支持。

```powershell
.\YNXBrowser.VM.exe qemu-source
.\YNXBrowser.VM.exe verify-qemu --installer 'D:\ApprovedArchives\qemu-w64-setup-20260811.exe'
if ($LASTEXITCODE -ne 0) { throw '请检查 QEMU 原件' }
```

这两个命令不发起请求，不执行安装包。摘要依据嵌入程序的[发行清单](SUPPLY.md)，用于核对原文件。已安装的程序和依赖仍需核实。Windows 启动器 ZIP 不包含 QEMU、固件或来宾系统，用户运行无需另装 Python 和 .NET SDK。

### 在 81.40 与已安装的旧版之间切换

先从来宾选择页正常关机，等当前会话退出并核对资料盘。旧版介质无需移除。从版本列表选择 **81.40.1.1** 进入导入流程。已有同版时可直接选择它，再核实 QEMU 与 TCG 启动许可。

仅安装 81.39.1.1 时，首屏仍会列出它。可继续使用原系统，也可明确导入 81.40.1.1。两版都安装后，命令行需指明具体版本，例如 `open --guest 81.39.1.1`，并照常提供 QEMU 目录及 TCG 同意参数。“所有版本…”可查看其余旧版。再次切换前也须正常关机并等待资料检查完成。选择旧系统盘会继续使用同一份资料，无法还原先前的浏览记录或设置。

命令行的 --expect-release 只接受已审核的完整发行号，可用于原包核对、安装和断网检查。若选错包，即使它是另一个已审核版本也会在写入系统盘前拒绝。省略时按原包摘要判断发行号。分离磁盘不接受这个选项。

```powershell
$bundle = 'D:\YNX\YNX-Browser-Linux-Offline-81.40.1.1.tar'
.\YNXBrowser.VM.exe install --bundle $bundle --expect-release 81.40.1.1
if ($LASTEXITCODE -ne 0) { throw '安装未完成，已有内容保留' }
.\YNXBrowser.VM.exe open --guest 81.40.1.1 --qemu-dir 'C:\Program Files\qemu' --allow-tcg
```

- 如只核对原包且不写入文件，可执行 `.\YNXBrowser.VM.exe verify --bundle $bundle --expect-release 81.40.1.1`。正常安装已包含核验。
- 首次导入按本版受审原包和镜像的实际大小预留空间；不能用旧版 760 MiB 估值代替。程序只接受指定原包，在 `%LOCALAPPDATA%\YNXBrowserVM` 下以禁止覆盖的目录重命名发布到 `media-81.40.1.1`。已安装时请使用 `open --guest 81.40.1.1`。中断时保留 `import-*` 供核查。既有损坏或身份不符时停止，不会重置资料或自动替换。
- 自动选择固件只检查用户指定的同一 QEMU 安装下唯一的标准 EDK2 配对。缺少完整配对、存在多组或使用另行核实的标准 AAVMF 时，在图形窗口手动选取两份文件，或在命令行用 `--firmware-code` 和 `--firmware-vars` 同时指定。

## 主机要求与可选分离磁盘入口

- 使用未提权的 Windows 10 2004 或更新版 x64 账户，或 Windows 11 ARM64 账户，保留至少 3 GiB 可用内存和初次复制以外的 3 GiB 磁盘空间。请使用本机固定卷，路径不要经过链接、云端占位符或共享目录。
- 从管理员或发行人员已经核实的本机 QEMU 安装中选择 `qemu-system-aarch64.exe` 和 `qemu-img.exe` 所在目录。要求版本相同且至少为 8.2，包含 SDL、TCG、user 网络、virtio、带 zstd 的 qcow2 和 ARM64 UEFI 支持。程序不从 PATH 猜测安装，不下载或安装依赖，运行前由供件人确认工具及其库的来源和完整性。启动器记录工具指纹，无法自行证明其发布者身份。
- 从同一安装目录内指定配套的 `edk2-aarch64-code.fd` 和 `edk2-arm-vars.fd`，每个 64 MiB。11.2 新版变量名、MSYS2 同前缀布局和标准 AAVMF 配对见 [供件说明](SUPPLY.md)。旧版文件名和大小依据 [QEMU 的 ARM64 描述文件](https://raw.githubusercontent.com/qemu/qemu/v10.2.0/pc-bios/descriptors/60-edk2-aarch64.json) 和 [virt 的双闪存布局](https://raw.githubusercontent.com/qemu/qemu/v10.2.0/hw/arm/virt.c)。
- 使用分离磁盘时，准备对应来宾的原始 `Build.json` 或 `release.json`，及对应的系统盘与空白资料盘。启动器校验发行记录和磁盘身份，路径必须另行明确提供。81.19 保留原始 `image.json` 兼容逻辑；81.21、81.23、81.24、81.25、81.27、81.28、81.29、81.30、81.31、81.32、81.33、81.34、81.35、81.36、81.37、81.38、81.39 和 81.40 的 `image.json` 必须是各自全文 SHA-256 匹配的封存原件。也可使用各版已审核的 `Build.json` 或 `release.json` 原件；不能重建 JSON、改版本号或混用旧盘。不会加载其他平台的启动文件。

下表保留旧版的真实审核值。81.40.1.1 的新系统盘、应用包、记录与原 tar 摘要必须来自本次发行实物和已编入的 `supply.json`；不得复用下表的旧系统摘要。

| 核对内容 | 81.19.1.1 | 81.20.1.1 |
| --- | --- | --- |
| 系统盘 Browser.qcow2 SHA-256 | `36334c2e03f6a62e43ce8fd774b0591e1fd90dfa61b25b50c4d9ec2d3d6e3702` | `40ac3456aeeb57f7df9f5bb59ef185f8646b24df9629f348e93edb2d27b5e255` |
| 来宾应用包 SHA-256 | `e6e8746a1141091129b0c687056519536008ca8d31df818bd732fb0055e5cc4b` | `3bdbadf0bb7e797d2d9ec1d31c6570bb25903a5ed5f4917bfa8a4d46e6d92614` |
| Mac Build.json SHA-256 | `105bf8d11857d6351e1118540a8c6604866a502c06b7cd3ad11820ae8707a756` | `cb582412ccab6b88417f0afdc7844bebf6edd58e4c81ea5c188fa99e40ae181e` |
| 空资料盘 EmptyProfiles.qcow2 SHA-256 | `8fef20aeef87467e67b710fcbc3476300db4dbca6a7f742962e46b78497b1c9b` | `8fef20aeef87467e67b710fcbc3476300db4dbca6a7f742962e46b78497b1c9b` |

81.19.1.3 与表中的 81.19.1.1 共用这四项来宾输入。二十一个独立原包的 SHA-256 见 [供件说明](SUPPLY.md)。

安装输入由发行方提供。启动器对两份磁盘文件重新计算摘要，核对记录内的应用包摘要。系统盘使用 [qcow2](https://www.qemu.org/docs/master/interop/qcow2.html) 格式，每次运行均由新的写入层承接改动。

## 旧版 81.20 分离磁盘的兼容示例

本节仅用于已有 81.20 原记录与两份配套磁盘的情况。手中是 81.40.1.1 原始 tar 时，请使用前面的图形导入步骤。在启动器目录使用 PowerShell，按已核实的本机材料填写路径。

```powershell
$sealed = @(
  '--record', 'D:\YNX\81.20\Build.json',
  '--image', 'D:\YNX\81.20\Browser.qcow2',
  '--template', 'D:\YNX\81.20\EmptyProfiles.qcow2'
)
.\YNXBrowser.VM.exe verify @sealed
if ($LASTEXITCODE -ne 0) { throw '请检查原版输入' }

$hostTools = @(
  '--qemu-dir', 'C:\Program Files\qemu',
  '--firmware-code', 'C:\Program Files\qemu\share\edk2-aarch64-code.fd',
  '--firmware-vars', 'C:\Program Files\qemu\share\edk2-arm-vars.fd',
  '--allow-tcg'
)
.\YNXBrowser.VM.exe run @sealed @hostTools
```

`verify` 只核对输入，不调用 QEMU。`run` 再次核对输入，执行本地能力检查和只读 `qemu-img check` 后启动。两个主机架构都需要显式同意 TCG 软件模拟，速度可能较慢。启动时请保留终端。

旧版在来宾桌面按 **Ctrl+Alt+2** 打开 Tor，按 **Ctrl+Alt+3** 打开 Nym。等待所选路线在窗口内完成验证。**Ctrl+Alt+1** 是普通浏览入口。结束时先保存工作，再按 **Ctrl+Alt+0** 选择“关闭虚拟机”，等待程序退出。QEMU 抓取释放键选用右 Ctrl。终端 Ctrl+C 会停止本次会话的主机心跳，仍需从来宾正常关机。

## 会话保护

- 资料盘 `%LOCALAPPDATA%\YNXBrowserVM\Profiles-v1.qcow2` 首次使用从校验过的空盘生成，采用新文件和禁止覆盖的重命名。存量资料只验证格式、容量和完整性。启动器不会修复、删除或还原资料。
- 私有 `sessions\run-*` 目录保留本次系统写入层、UEFI 变量、工具指纹、退出记录和 QEMU 本地错误日志。它们可能含有私人数据，请勿直接上传。容量会随使用增加。
- 启动器和 QEMU 在本机只共享当前资料盘的独占句柄。使用 [Windows 句柄白名单](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-updateprocthreadattribute)传递输入管道、空输出、私有错误日志和此句柄。若启动中断、退出不明或退出后资料检查失败，保留 `Active.json` 并拒绝再次使用该资料盘。需由原负责人核对进程和资料状态，勿强行解锁。
- 由 [Windows 路由表](https://learn.microsoft.com/en-us/windows/win32/api/netioapi/nf-netioapi-getipforwardtable2)、[网络变化](https://learn.microsoft.com/en-us/windows/win32/api/netioapi/nf-netioapi-notifyroutechange2) 和 [电源变化](https://learn.microsoft.com/en-us/windows/win32/api/powerbase/nf-powerbase-powerregistersuspendresumenotification)判断本地路径状态，无额外联网探测。仅对默认路由引用的接口调用 [GetIfEntry2Ex](https://learn.microsoft.com/en-us/windows/win32/api/netioapi/nf-netioapi-getifentry2ex)，不查询无关适配器的 DHCP 配置。处于休眠、网络变化或观测失败时不授予可用状态。通过 [QEMU Windows 标准输入](https://raw.githubusercontent.com/qemu/qemu/v10.2.0/chardev/char-win-stdio.c)向 `org.ynx.browser.link` 发送原协议，每 400 ms 尝试一次。读取积压时不追加心跳，恢复先发送离线状态。来宾的 `host_link.py` 决定本地状态是否仍有效。
- 使用 [QEMU 用户模式网络](https://www.qemu.org/docs/master/system/invocation.html)和来宾现有保护。不建端口转发、QMP 监听服务、共享目录或剪贴板通道。绝不替换系统信任或为未验证的连接放行。

## 独立编译和检查

从本目录运行，需要 .NET 8 SDK。测试输出目录必须是新的绝对路径。仅在 Windows 使用 `--windows-pipe`，它会单次启动同一检查程序作为匿名管道接收端，不启动 QEMU、浏览器或任何网络服务。

```powershell
$out = Join-Path ([IO.Path]::GetTempPath()) ('ynx-vm-check-' + [Guid]::NewGuid().ToString('N'))
dotnet run --project tests/Checks.csproj -c Release -- $out --windows-pipe
if ($LASTEXITCODE -ne 0) { throw '主机检查失败' }
python -I -B tests/check_guest.py "$out\frames.json" ..\..\linux\guest\host_link.py
if ($LASTEXITCODE -ne 0) { throw '来宾协议检查失败' }
```

其他系统省略 `--windows-pipe`，可在输出路径之后附加原始 `81.20/Build.json` 进行同版记录校验。其后还可以传入原始 tar，读取真实发行记录和两盘头部。该布局检查按原包文件名选择预期发行号并验证清单，跳过磁盘正文，不能代替完整包校验。Python 只加载当前仓库的来宾接收代码。无须复制镜像或启动虚拟机。

在已配置运行时包的独立构建环境中，按目标架构单独发布启动器。下面以 x64 为例，Windows 11 ARM64 使用 `win-arm64`。输出只包含 Windows 启动器及 .NET 运行时，需另行配齐前述 QEMU、固件和密封镜像。

```powershell
dotnet publish YNXBrowser.VM.csproj -c Release -r win-x64 --self-contained true -o .\out\win-x64
```


## QA28 图形入口与复用

从网络菜单或独立版打开启动器后，选择与离线包匹配的版本并点击“继续”。首屏最多列出三个版本，已导入的排在前面。“所有版本…”可查看全部受支持的发行号，“返回常用版本”可以收起。切换列表不会自动导入、选择或启动。点击“查看详情”可了解共用资料和核验规则。

若版本目录在列表打开后出现或消失，启动器会停止这次操作。先核对当前 Windows 账户和已完成的导入，再点“返回版本选择”刷新。确认版本和目录状态后重新选择。“仅核验原包…”始终只检查你选定的文件。

图形入口内置于原控制台启动器，无额外 WPF、WinForms、Python 或 NuGet 依赖。Windows 原生 TaskDialog/IFileOpenDialog 只收集本机选择；原 `Setup.Install`、嵌入发行清单、路径和 ACL、QEMU/固件、资料盘、独占会话与 HostPulse 校验继续执行。文件名和对话框状态不能批准其他介质。即使选中另一份已审核原包，也必须匹配本次完整发行号。未知、缺失或损坏时停止，不静默改版或创建空资料。

如果从独立控制台启动，请保留控制台窗口。QEMU SDL 窗口仍是原虚拟机窗口。在来宾按 Ctrl+Alt+0 返回选择页，确认关机并等待资料检查后，可在图形对话框返回版本选择，或退出。重新打开时复用原已导入系统和资料，但每次须明确选择发行号和 QEMU 并同意 TCG。不自动重新连接、不读取外部版本清单、不下载或安装软件。

若尚未取得匹配版本的介质，请向交付方索取原始离线包。若所选 QEMU 安装缺少程序，请按 [SUPPLY.md](SUPPLY.md) 准备同一目录内、与 Windows 主机架构匹配的 `qemu-system-aarch64.exe` 和 `qemu-img.exe`。手动选择固件时，CODE 与 VARS 须在同一目录且各为 64 MiB。EDK2 须来自所选安装；独立 AAVMF 须已按供件说明审核。

未结束的会话、权限、资源、哈希或磁盘问题仍阻断原操作，不删除标记、强制解锁或修复资料。长时间核验不会伪报进度；导入写入开始后等待它安全完成，不强制终止。

离线 `tests/Checks.csproj` 包含真实 GUI 准备状态机（显式对话框替身）与 Windows SDK 64 位 TaskDialog ABI 检查，不调用原生窗口或启动来宾。实际文件/文件夹选择、键盘取消、长导入等待窗口、真实 QEMU 打开和正常退出复用须在 Windows x64/ARM64 单独验收。旧版验收不代表 81.40 的新系统盘已在 Windows 启动。
