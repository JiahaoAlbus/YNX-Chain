# YNX Browser VM · Windows QA2 · Debian ARM64 81.17

这是独立的 Windows 主机启动器。它在 QEMU 窗口内启动原版 Debian 浏览器，Tor 和 Nym 的连接、验证、搜索和下载仍由来宾系统负责。Windows 普通浏览器 QA6 的安装、WebView2 InPrivate 和用户资料保持独立。启动器没有将主机浏览器接入隐私网络的能力。

见 [供件来源、包准备与断网 TCG 检查](SUPPLY.md)。当前提供启动器源码和离线检查。Windows 实机启动、QEMU 发行件、固件来源、Tor 和 Nym 实网、整窗防泄漏均需独立验收。请勿把主机有可用路由、进程已启动或退出码 0 当作隐私连接成功。

## 准备材料

- 使用未提权的 Windows 10 2004 或更新版 x64 账户，或 Windows 11 ARM64 账户，保留至少 3 GiB 可用内存和初次复制以外的 3 GiB 磁盘空间。请使用本机固定卷，路径不要经过链接、云端占位符或共享目录。
- 从管理员或发行人员已经核实的本机 QEMU 安装中选择 `qemu-system-aarch64.exe` 和 `qemu-img.exe` 所在目录。要求版本相同且至少为 8.2，包含 SDL、TCG、user 网络、virtio、带 zstd 的 qcow2 和 ARM64 UEFI 支持。程序不从 PATH 猜测安装，不下载或安装依赖，运行前由供件人确认工具及其库的来源和完整性。启动器记录工具指纹，无法自行证明其发布者身份。
- 从同一安装目录内指定配套的 `edk2-aarch64-code.fd` 和 `edk2-arm-vars.fd`，每个 64 MiB。11.2 新版变量名、MSYS2 同前缀布局和标准 AAVMF 配对见 [供件说明](SUPPLY.md)。旧版文件名和大小依据 [QEMU 的 ARM64 描述文件](https://raw.githubusercontent.com/qemu/qemu/v10.2.0/pc-bios/descriptors/60-edk2-aarch64.json) 和 [virt 的双闪存布局](https://raw.githubusercontent.com/qemu/qemu/v10.2.0/hw/arm/virt.c)。
- 准备 81.17 的原始 `image.json`、`Build.json` 或 `release.json` 中的一份，及对应的系统盘与空白资料盘。程序只读取记录中的身份字段，磁盘路径必须另行明确提供。不会加载其他平台的启动文件。

| 81.17 发行输入 | SHA-256 |
| --- | --- |
| 系统盘 Browser.qcow2 | `0676c79844a84384c7aacd76a9beb77ce950b6133235a468f57e5709e6ea3362` |
| 来宾应用包的记录值 | `e576d93f301c372126c8c47b3e8c8320ab9d5013b47f23fccfc8abd31281f279` |
| 空资料盘 EmptyProfiles.qcow2 | `8fef20aeef87467e67b710fcbc3476300db4dbca6a7f742962e46b78497b1c9b` |

安装输入由发行方提供。启动器对两份磁盘文件重新计算摘要，核对记录内的应用包摘要。系统盘使用 [qcow2](https://www.qemu.org/docs/master/interop/qcow2.html) 格式，每次运行均由新的写入层承接改动。

## 使用

在已发布启动器所在目录使用 PowerShell。下列路径仅说明如何指定已核实的本机材料，需按实际文件位置填写。

```powershell
$sealed = @(
  '--record', 'D:\YNX\81.17\image.json',
  '--image', 'D:\YNX\81.17\Browser.qcow2',
  '--template', 'D:\YNX\81.17\EmptyProfiles.qcow2'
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

进入来宾桌面后按 **Ctrl+Alt+2** 打开 Tor，按 **Ctrl+Alt+3** 打开 Nym。等待所选路线在窗口内完成验证。**Ctrl+Alt+1** 是普通浏览入口。结束时先保存工作，再按 **Ctrl+Alt+0** 选择“关闭虚拟机”，等待程序退出。QEMU 抓取释放键选用右 Ctrl。终端 Ctrl+C 会停止本次会话的主机心跳，仍需从来宾正常关机。

## 会话保护

- 资料盘 `%LOCALAPPDATA%\YNXBrowserVM\Profiles-v1.qcow2` 首次使用从校验过的空盘生成，采用新文件和禁止覆盖的重命名。存量资料只验证格式、容量和完整性。启动器不会修复、删除或还原资料。
- 私有 `sessions\run-*` 目录保留本次系统写入层、UEFI 变量、工具指纹、退出记录和 QEMU 本地错误日志。它们可能含有私人数据，请勿直接上传。容量会随使用增加。
- 启动器和 QEMU 在本机只共享当前资料盘的独占句柄。使用 [Windows 句柄白名单](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-updateprocthreadattribute)传递输入管道、空输出、私有错误日志和此句柄。若启动中断、退出不明或退出后资料检查失败，保留 `Active.json` 并拒绝再次使用该资料盘。需由原负责人核对进程和资料状态，勿强行解锁。
- 由 [Windows 路由表](https://learn.microsoft.com/en-us/windows/win32/api/netioapi/nf-netioapi-getipforwardtable2)、[网络变化](https://learn.microsoft.com/en-us/windows/win32/api/netioapi/nf-netioapi-notifyroutechange2) 和 [电源变化](https://learn.microsoft.com/en-us/windows/win32/api/powerbase/nf-powerbase-powerregistersuspendresumenotification)判断本地路径状态，无额外联网探测。通过 [QEMU Windows 标准输入](https://raw.githubusercontent.com/qemu/qemu/v10.2.0/chardev/char-win-stdio.c)向 `org.ynx.browser.link` 发送原协议，每 400 ms 尝试一次。读取积压时不追加心跳，恢复先发送离线状态。来宾的 `host_link.py` 决定本地状态是否仍有效。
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

其他系统省略 `--windows-pipe`，可在输出路径之后附加原始 `offline-13/image.json` 进行同版记录校验。Python 只加载当前仓库的来宾接收代码。无须复制镜像或启动虚拟机。

在已配置运行时包的独立构建环境中，按目标架构单独发布启动器。下面以 ARM64 为例，x64 使用 `win-x64`。输出只包含 Windows 启动器及 .NET 运行时，需另行配齐前述 QEMU、固件和密封镜像。

```powershell
dotnet publish YNXBrowser.VM.csproj -c Release -r win-arm64 --self-contained true -o .\out\win-arm64
```
