# YNX 浏览器虚拟机 · Debian 桌面 QA

面向 Debian 13 arm64 和 amd64。软件包含 81.30.1.1 的完整 ARM64 来宾，普通浏览、搜索、下载以及 Tor 和 Nym 均在来宾内运行。此包没有公开发布或签名。请只接受原发行人确认过来源与 SHA-256 的本地 QA 包，并遵循系统的正常安装审批。

## 安装和启动

1. 由本机管理员或软件中心确认已具备下表依赖。在文件管理器中打开 `ynx-browser-vm-qa_81.30.1.1-1_all.deb`，使用系统的 Debian 安装程序。安装程序能否双击处理 .deb 取决于桌面环境。包本身不联网、不请求权限、不安装服务。
2. 在应用菜单打开 **YNX 浏览器虚拟机 (QA)**。首次选择“安装并启动”，已有核准的 81.19.1.1、81.19.1.3、81.20.1.1、81.21.1.1、81.23.1.1、81.24.1.1、81.25.1.1、81.26.1.1、81.27.1.1、81.28.1.1 或 81.29.1.1 时选择“升级并启动”。每位普通用户首次导入约需 760 MiB，另外请保留至少 3 GiB 可用磁盘和 3 GiB 可用内存。系统安装目录另外占约 760 MiB。
3. 可用 ARM64 KVM 时优先使用 KVM。amd64 或当前用户不能使用 ARM64 KVM 时，必须每次明确同意本次 TCG 软件模拟。软件模拟可能需要数分钟甚至更久。取消不会为用户导入新版本。启动器不会调整 KVM 权限或绕开系统限制。
4. 在“选择窗口”中点击普通浏览、Tor 或 Nym，或用方向键选中后按 Enter。打开普通窗口时才会恢复之前的普通标签页。Ctrl+Alt+S、T、N 分别打开普通、Tor、Nym 窗口。在标签栏右侧选择浏览模式，点击连接状态可查看详情。隐私窗口会单独连接，确认状态后再访问网站。切换窗口不会停止其他已打开的窗口。Nym＋Tor 为实验功能。
5. 保存工作后在来宾内按 Ctrl+Alt+0 并选择“关闭虚拟机”，等待完全退出。不要强制结束进程、清空目录或手动解除锁。
6. 若上次运行因电脑重启而中断，启动器会核实上一次启动时间、进程、运行通道、会话身份和系统版本。确认提示后才会检查资料盘并将旧运行记录移入对应会话的 interrupted-* 子目录。它不会修复或重建资料盘。普通标签页可能重新加载，隐私路线仍需重新连接。取消会保留原状。若原进程仍在、锁被占用或记录不明，请先确认原会话。

| 组件 | Debian 软件包 |
| --- | --- |
| ARM64 模拟器及磁盘工具 | [qemu-system-arm](https://packages.debian.org/trixie/qemu-system-arm)、[qemu-utils](https://packages.debian.org/trixie/qemu-utils) |
| 桌面及标准 ARM64 固件 | [qemu-system-gui](https://packages.debian.org/trixie/qemu-system-gui)、[qemu-efi-aarch64](https://packages.debian.org/trixie/all/qemu-efi-aarch64/filelist) |
| 普通用户界面 | [python3](https://packages.debian.org/trixie/python3)、[python3-gi](https://packages.debian.org/trixie/python3-gi)、[gir1.2-gtk-3.0](https://packages.debian.org/trixie/gir1.2-gtk-3.0) |

没有软件中心时，管理员可通过已有 Debian 流程在依赖已准备好的环境执行 `dpkg -i ./ynx-browser-vm-qa_81.30.1.1-1_all.deb`。不要以管理员身份运行浏览器。启动器不获取软件包。如果系统或软件中心明确拒绝，请保留原因并停止该动作。

## 数据与故障

- 当前用户的状态位于 `~/.local/share/ynx-browser-vm/`，继续使用原始 tar 启动器的 `Profiles-v1.qcow2`。升级前先正常关机并按原备份流程保留资料。升级保留旧系统盘与同一个资料盘，切回旧系统不能撤回使用中产生的资料变更。不要将此目录或日志作为公开证据上传。
- 活动会话、版本选择变化、资料盘丢失、未完成的升级、陌生版本和更高版本都会阻止不安全的切换。确认原会话状态和原始发行记录后再使用。保留 `sessions/` 下的会话写入层、日志及未知状态，不自动重置资料。卸载系统包不清理个人资料。
- 原 tar 的个人快捷方式仍独立存在。系统菜单使用 `com.ynxweb4.BrowserVM.QA.desktop`，不注册 URL 处理器，不替换默认浏览器。
- 启动器加载系统只读的原版工具。用户目录内的 Python 文件只校验，不作为系统菜单的代码入口。安装和启动持有原本的 Session.lock 时，再确认本次授权的版本、资料与会话。任何不确定的上次退出均须先核实。
- 在已安装的普通用户账户中，`/usr/bin/ynx-browser-vm-qa --self-check` 可核对本机程序、固件、GTK、发行记录和磁盘文件长度。此命令不读个人资料、不验全盘、不打开窗口或联网。真正导入和启动时仍执行原有磁盘摘要和 qcow2 检查。

## 发行人员离线准备

使用原始 `YNX-Browser-Linux-Offline-81.30.1.1.tar`，长度 794460160 字节，SHA-256 为 `4229583e155c0695540debaec8b1c5bfd85cb1000f8cccad1e702514d1e85012`。不要解压到用户目录。以下命令均从源码的 `linux_host/debian` 目录运行。输出父目录必须已存在、归当前构建者所有且不可被其他用户写入，输出目录本身必须是新目录。

```sh
/usr/bin/python3 -I -B tests/test_debian.py -v
/usr/bin/python3 -I -B build.py inspect --archive "$archive"
/usr/bin/python3 -I -B build.py build --archive "$archive" --output "$new_directory"
```

`inspect` 只读已审核的 19 个条目、小文件和 qcow2 头，不作为整包验证。`build` 在 Debian 13 中使用系统 [dpkg-deb](https://manpages.debian.org/trixie/dpkg/dpkg-deb.1.en.html)，顺序校验全部输入并在输出卷的私有临时目录放置一次运行时。构建请预留至少 3 GiB 空间供暂存、dpkg 临时文件和成品使用，另保留原有资源余量。固定 SOURCE_DATE_EPOCH、所有者、权限、控制字段和无压缩格式。使用相同源码、正式输入和同版工具，在两个新目录中独立构建并比较 .deb 的 SHA-256 才可确认二进制复现。输出目录包含 .deb 和 PACKAGE.json。

系统包需在隔离的 Debian 13 桌面中实测安装、首次确认、重开、升级、取消及并发拒绝，核实原资料未变。arm64 KVM、arm64 TCG 与 amd64 TCG 的验收分别记录。源码测试中的小文件只验证状态和打包策略，不替代真实启动。

## 使用 81.30 的窗口快捷键

按 Ctrl+Shift+A 按标题或主机名查找本窗口的标签，用上下键定位，按 Enter 切换。网页标题变化时，已打开的列表也会更新。草稿不参与查找。按 Ctrl+K 临时选择本次搜索的引擎，勾选设为默认才会更改当前模式的偏好。切换搜索引擎不会切换网络。

失去线路时，页面停止联网。网络恢复后选择“重新连接”，等待验证完成，再在对应标签上主动重试可安全重开的网页。表单、下载和旧的写入请求不会因此自动重发。

## 连接状态和取消操作

点右上角的连接状态或按 Ctrl+Shift+I 可打开连接面板。详细原因默认折叠。普通窗口加载网站时可在工具栏停止。隐私窗口断线后保留网址供检查，待所选路线重新通过检查，再主动访问。网络重置不代表搜索站点返回了结果。
