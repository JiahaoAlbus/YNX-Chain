# YNX Browser · Linux 主机版（独立 QA 候选）

本工具运行现有 Debian 13 arm64 Browser 虚拟机，不在宿主机安装浏览器内核、代理或系统扩展。
Linux 版与同版本 Mac 启动器共用相同的 Debian 系统镜像与空资料模板。版本号和各文件摘要见随包 release.json。

**请以同版本的实测记录为准。Debian 虚拟主机下的软件模拟、实体 ARM64/KVM 和 x86_64/TCG 是三种不同环境。**
原 Mac 成功运行记录不能代替 Linux 验收；心跳仅证明本机网络路径状态，不证明 Tor/Nym 连接成功。

## 准备

需要普通 Linux 桌面账户、Python 3.10+ 标准库、已由可信来源安装的官方 QEMU 8.2+：
`qemu-system-aarch64`（GTK 图形显示及用户网络支持）、`qemu-img`、ARM64 UEFI 固件。
Debian 13 对应 `qemu-system-arm qemu-system-gui qemu-utils qemu-efi-aarch64`。
使用旧版 81.16.1.1 时还需要 `ipxe-qemu` 提供的 `efi-virtio.rom`。
新版仅从本地磁盘引导，虚拟网卡无需 PXE 固件。启动失败时保留会话日志并返回非零退出码。
工具不会下载、安装依赖、请求 sudo、修改 /dev/kvm 权限或改系统保护。
ARM64 推荐已向当前用户开放的 /dev/kvm。x86_64 仅可显式 `--allow-tcg` 软件模拟 ARM64，可能非常缓慢。
请在运行前保留至少镜像大小加 3 GiB 空间、至少约 3 GiB 可用内存；共享主机勿挤占其他任务。

小工具归档不含大镜像。发行者须另外提供以下 **原件**，不要使用已启动的系统盘或个人资料盘：

- Browser.qcow2
- EmptyProfiles.qcow2

可使用独立的完整镜像包，或把同版 Mac 包内这两个只读资源复制到 Linux。用户应通过可信发行者核对工具归档摘要；
本工具的 SHA 比对提供完整性，不自行证明发行者身份。

## 安装与冷启动

在当前用户新建的独立目录用 `tar --no-same-owner -xzf <tools.tar.gz>` 解压工具包，
把以下示例路径替换为实际路径。工具包内含完整小工具源码和测试，归档不含大镜像。参数均使用独立 argv，无 shell 拼接：

```sh
python3 ./YNX-Browser-Linux-Host-81.12.1.1/launcher.py install \
  --package ./YNX-Browser-Linux-Host-81.12.1.1 \
  --image /path/to/Browser.qcow2 --template /path/to/EmptyProfiles.qcow2
python3 ./YNX-Browser-Linux-Host-81.12.1.1/launcher.py run \
  --firmware-code /usr/share/AAVMF/AAVMF_CODE.fd \
  --firmware-vars /usr/share/AAVMF/AAVMF_VARS.fd
```

固件位置由发行版决定（某些系统位于 `/usr/share/qemu/`），必须指定已安装的 ARM64 固件，不自动猜用 x86 固件。发行版提供的固件别名会解析到真实普通文件，只读原件并复制变量盘，不修改别名或系统固件。
如 QEMU/固件缺少功能，保留错误后停止，不自动替换软件。x86_64 或明确放弃 KVM 时，在 `run` 后添加 `--allow-tcg`。
工具以终端命令启动，不擅自创建系统服务、自动启动项或替换已有桌面应用。
默认资料目录 `~/.local/share/ynx-browser-vm`；如需自定目录，所有命令在动作之前加 `--root /absolute/private/path`。
该目录必须仅当前用户可访问（0700）；工具拒绝异常现有权限或符号链接，不擅自改权限。

每次运行均重新核验系统镜像及工具，创建临时可写系统 overlay 和固件变量；原系统镜像不直接写入。
独立 `Profiles-v1.qcow2` 才保存来宾普通历史、书签和下载等资料，编号仍为 `YNXPROFILES1`。
普通、Tor、Nym（及镜像明确支持的 chain）由来宾既有 namespace 与账户隔离；启动器不改其代理设置。
默认没有共享文件夹、SSH 转发、宿主目录挂载、剪贴板代理或 USB 直通；下载仍在来宾内。

## 正常关机、重启与恢复

在虚拟机按 **Ctrl+Alt+0** →「关闭虚拟机」。或在启动器终端按 Ctrl+C，工具请求正常关机并等待保存。
也可从另一终端运行：

```sh
python3 ./YNX-Browser-Linux-Host-81.12.1.1/launcher.py stop
python3 ./YNX-Browser-Linux-Host-81.12.1.1/launcher.py status
```

窗口关闭按钮禁用，防止直接杀掉虚拟机。关机无响应时不会自动强杀、重置或回滚资料盘；请保留窗口与错误，检查来宾。
`stop` 只通过当前用户私有 UNIX QMP 通道请求 `system_powerdown`，不按猜测 PID 发信号。
再执行同一 `run` 是冷启动，不从内存快照重放请求。普通标签恢复、未知 POST 不自动重发等语义仍由同版来宾负责。
会话日志/overlay 保留在资料目录 sessions 下，便于核对异常；本工具不会自动清理个人资料或旧失败。

## 升级和回滚

先正常关机。新版本的小工具包应绑定发行者新镜像与原资料格式。运行新包 `install`，原系统版本保持在 releases 下；
只有复制及 SHA 校验成功才原子更新 selection.json。现有资料盘不复制、不清除、不替换。
首次安装若在完整版本落盘后中断、尚无 selection.json，可重跑同一 install：重新核对原输入、所有工具和双盘后仅补完版本选择，不重复制。已有选择记录、异常权限或摘要不符仍保留并停止，不自动修复未知数据。
相同版本拒绝覆盖；中断留下的完整未选版本也保留，交发行者核对，不直接删除。
本合同只接受 profileSchema=1，未来不兼容资料迁移须另行明确设计，不借升级隐式迁移。
建议升级前先备份：

```sh
python3 ./YNX-Browser-Linux-Host-81.12.1.1/launcher.py backup --output /private/backup/Profiles-before-update.qcow2
python3 ./YNX-Browser-Linux-Host-81.12.1.1/launcher.py rollback
```

备份仅在关机且资料锁空闲时进行，目标必须不存在。rollback 只切回上一已核系统版本；**不会回退资料**。
将新版本写过的数据交给旧来宾前应确认该版本兼容 schema=1。本工具不提供自动覆盖恢复备份命令，以免丢失后续用户数据。

## 网络、睡眠和强阻断边界

独立 Linux HostPulse 每 400ms 经仅宿主→来宾 FIFO/virtio-serial 发送原格式
`YNX1 seq generation boot_ms online`，端口仍为 `org.ynx.browser.link`。
只订阅本机 rtnetlink 链路、地址、路由/规则变化并读取本地路由，不主动探测网站、DNS 或代理。
在订阅完成后用有界的 RTM_GETADDR 快照识别一种无需断开会话的事件，即内核再次通告原有 IPv6 自动配置地址的有效期延长。
只有网卡、地址、前缀、作用域、标志、创建时间均一致，两段有效期仍未过期、均延长且更新时间递增时才识别。地址只在进程内存中使用，不写日志或发给来宾。
同批任何其他变化仍触发撤销。快照失败、地址删除后重建、未知属性、过期或有效期缩短均不能按续期处理。
路径变化、观测溢出/失败、时钟间隙或睡眠恢复均撤销 generation；未知状态发 offline，不沿用上次 online。
使用包含睡眠的 CLOCK_BOOTTIME 对比 monotonic，主机挂起时脉冲自然停止。
来宾原 host_link 合同要求两份间隔活样本，超过 2 秒未收到或 generation 变化立即撤销当前连接；旧私密会话不能随新路径自动复活。
它不是保证 Internet 可达的检测器；代理/网站状态仍由来宾真实连接核验。Linux 主机实际睡眠、VPN/路由切换须进一步实测。

## 发行者小归档入口

```sh
python3 package.py --mac-resources '/path/to/App/Contents/Resources' \
  --source-record-sha256 '<Build.json SHA-256>' \
  --image-sha256 '<Browser.qcow2 SHA-256>' \
  --version 81.12.1.1 --output /existing/parent/new-output
```

只读流式核对真实两个 qcow2，不复制/归档大镜像或任何用户资料；产物是工具 tar.gz、release.json 和 PACKAGE.json。
Linux 用户安装时才将已核系统镜像复制到其独立资料目录。无签名或远端上传。

## 验证入口与实际验收前提

```sh
python3 -m unittest discover -s tests -v
```

离线回归覆盖真实文件操作/原子选择、保留资料、互斥、摘要拒绝、原 YNX1 解析及两秒失效合同、网络/睡眠代际及真实 UNIX QMP 合同。
安装状态机以受控小文件替代磁盘、mock 磁盘格式检查；另用两个已拥有的 Python 子进程替代 qemu-img/QEMU，
核启动事务和退出清理。该夹具明确跳过 macOS 外盘长路径的 socket 限制（假子进程不建 socket）；实际路径长度拒绝另有严格用例。
这些结果绝不称真实 qcow2、Linux 网络观测或系统冷启动通过。测试临时文件仅在测试叶的独立 .runtime 目录，
无公网、无可见窗口、无用户 profile。
真实 Linux 验收须用上述两个已核镜像、发行版官方 QEMU/ARM64 固件、可用桌面/KVM：安装→冷启动→普通网页/下载→正常关机→再开资料保留→升级→回滚；
另外切换网络/睡眠/停止脉冲，验证原连接阻断且不自动重发。不得用无关 Mac 成绩替代这些项目。

公开依据：[QEMU ARM virt](https://www.qemu.org/docs/master/system/target-arm.html)、
[QEMU 启动/GTK/QMP](https://www.qemu.org/docs/master/system/invocation.html)、
[rtnetlink](https://man7.org/linux/man-pages/man7/rtnetlink.7.html)、
[CLOCK_BOOTTIME](https://man7.org/linux/man-pages/man2/clock_gettime.2.html)。
