# YNX Browser · Linux 完整离线包

完整包内有同版工具、原只读 Debian arm64 系统盘及空资料模板，不含任何人的浏览资料。
原工具 release.json 与接受过的运行结果原样保留。本包“组装成功”只说明摘要及文件齐全，不表示已在你的 Linux/KVM/TCG 上实际启动。
先从可信发行者核对 PACKAGE.json 中 archiveSHA256；包内摘要提供完整性，不替代发行者身份认证。

## 普通用户安装与使用

使用普通 Linux 用户，勿用 root/sudo。需要已安装 Python3.10+、官方 QEMU8.2+（aarch64系统模拟、GTK显示、用户网络、qemu-img）及 ARM64 UEFI 固件。
本包不联网安装依赖、不修改系统权限或安全设置。系统盘保持只读基底，每次用临时 overlay；浏览资料存入独立 Profiles-v1.qcow2。

在全新目录解压，拒绝覆盖已有解压目录。下面文件名以实际发行版本为准：

```sh
mkdir -m 700 ynx-offline &&
cd ynx-offline &&
(umask 077; tar --no-same-owner -xf /path/to/YNX-Browser-Linux-Offline-VERSION.tar) &&
cd YNX-Browser-Linux-Offline-VERSION &&
./ynx-browser verify &&
./ynx-browser install &&
./ynx-browser start
```

命令之间的 `&&` 会在新目录创建或任一步失败时停止，已有目录不会被继续解压覆盖。
解压命令的 `umask 077` 只作用于该子 shell，不改变你终端的默认权限。
某些解压程序（包括 Python `tarfile` 的 `data` 过滤器）会忽略归档目录权限，直接使用当前 umask；应在新建的本人私有目录中、以 `077` 受限环境解压。
不要移除安全过滤器、放宽校验或对已有目录递归 chmod。若校验报告可组写目录，保留原件，在另一全新私有目录按上面命令重解压。

`verify` 会流式读取两盘核对摘要，不启动VM。`install` 调用同包原 launcher.py，再做真实 qcow2 检查后安装。
默认安装和资料位置是 `~/.local/share/ynx-browser-vm`。如需自定义，所有命令一致使用 `./ynx-browser --root /absolute/private/location ...`，
原启动器要求仅本人可访问的资料目录，不修改异常已有权限。`--qemu-img /path/to/qemu-img` 也是动作前的公共参数。
现有同版本不会覆盖；已安装后使用 start。升级前先在来宾内正常关机并备份资料。
首次安装中断且尚无版本选择记录时，可重跑同一 install；只有已落盘副本与本包逐项一致才补完选择，不覆盖资料。已有选择或异常数据不会自动改写。

`start` 只读取已安装的标准 ARM64 固件位置（Debian AAVMF或QEMU edk2）；找不到时明确停止，不猜用x86固件：

```sh
./ynx-browser start --firmware-code /actual/ARM64/code.fd --firmware-vars /actual/ARM64/vars.fd
```

ARM64 主机必须实际可访问 KVM 才用硬件虚拟化；不会自动回退。没有KVM、或x86_64运行ARM64来宾时，只有用户明确选择才软件模拟：

```sh
./ynx-browser start --allow-tcg
```

TCG可能非常慢，其实际验收状态见同包原tools/release.json及另附的真实运行回执，不能把ARM64 KVM或Mac成绩冒作TCG通过。

### 从应用菜单打开

安装后可选执行一次 `./ynx-browser menu`。需要软件模拟的电脑使用 `./ynx-browser menu --allow-tcg`。
此后在桌面应用菜单搜索 **YNX 浏览器** 或 **YNX Browser**。菜单直接启动已安装的版本，不依赖解压目录，
不会更改系统默认浏览器，也不接管从其他应用打开的网址。启动时使用登记过的 QEMU 与固件，读取当前已选版本。
普通浏览使用普通网络。Tor 与 Nym 在各自的窗口里连接，连接完成后再打开网页。

用 `./ynx-browser remove-menu` 移除本安装创建的菜单项。移除不会删除程序、下载或资料。
若需要更换模拟方式或固件位置，请先执行 remove-menu 再重新创建。对已编辑的菜单项和同名文件会停止操作并原样保留。

## 状态、关机、升级与资料

```sh
./ynx-browser status
./ynx-browser stop
./ynx-browser backup --output /private/backup/Profiles-before-update.qcow2
./ynx-browser upgrade
./ynx-browser rollback
```

stop只走原QMP正常关机请求，不强杀；也可在来宾内 Ctrl+Alt+0 →「关闭虚拟机」。下载仍保存在来宾，没有自动宿主共享文件夹。
backup目标必须不存在且VM已关机。rollback只回系统版本，不覆盖或倒退资料。
upgrade是install的明确别名：使用解压后的新版本完整包运行，保留旧系统与资料；相同版本拒绝覆盖。
首次安装需镜像大小加至少3GiB可用空间，启动需原启动器的至少3GiB可用内存/磁盘门槛。
包的payload可留存作恢复输入；start/status/stop不会再次校验payload大文件，但每次会校验所执行工具，原启动器启动时核对已安装系统盘。
保持解压后的目录供此入口使用。不会创建全局自动启动、桌面替身、下载环境、安装证书或修改其它应用。
详细故障保全与隐私边界继续见 tools/README.md，不清理已有Profiles、失败目录或用户文件。

## 发行者：从既有同版工具与原制品生成完整包

此入口位于原 linux/vm/linux_host/full_package.py。不要传开发VM、已启动系统overlay或用户Profiles。
必须先给独立核过的tools/release.json摘要；三份原输入不被修改，包中仅固定白名单文件，目录内额外文件不会被带入。

```sh
python3 full_package.py --tools /path/to/verified-tools-folder \
  --release-sha256 EXACT_RELEASE_JSON_SHA256 \
  --image /path/to/original/Browser.qcow2 \
  --template /path/to/original/EmptyProfiles.qcow2 \
  --output /owned/existing/parent/new-output
```

默认tar不重压qcow2；仅明确加 `--gzip` 才额外压缩。此步骤会流式核验、读取两盘并写完整归档，需要实际磁盘空间与正常资源排程。
先核对两盘再创建输出，归档流再核对输入字节及读取期间变化；失配不会生成可交付最终包。
失败保留FAILED.json与自有partial，不覆盖原件；使用全新输出路径纠正后重做，不把partial发给用户。
最终目录的PACKAGE.json与完整tar必须同时存在且摘要一致。真实大包生成、Linux安装和冷启动由发行owner另行验收。

## 构建者直接从 Linux 来宾生成发行包

普通用户跳过此节。81.21 支持使用 `vm/image.py` 已封存的只读系统盘与 `image.json`，无需先生成 macOS 应用。使用由发布方从同一构建独立核对的记录、系统盘和 arm64 Debian 包摘要，另备固定的空白资料盘。不可使用正在运行的虚拟机或个人资料盘。只读磁盘检查需要本机可信的 `qemu-img`。

```sh
python3 -B package.py --sealed-image "$SEALED" --source-record-sha256 "$RECORD_SHA256" \
  --image-sha256 "$IMAGE_SHA256" --template "$EMPTY_TEMPLATE" \
  --guest-deb "$DEB" --guest-deb-sha256 "$DEB_SHA256" --version 81.21.1.1 --output bundle
python3 -B full_package.py --tools bundle/YNX-Browser-Linux-Host-81.21.1.1 \
  --release-sha256 "$RELEASE_SHA256" --image "$SEALED/image.qcow2" --template "$EMPTY_TEMPLATE" --output offline
```

第二条命令的 RELEASE_SHA256 来自经核对的 `bundle/PACKAGE.json` 的 releaseSHA256。工具内记录的 sourceBuildRecordSHA256 此时对应实际 image.json。旧 Mac 来源仍沿用原 Build.json。Debian 和 Windows 的发行目录还需要固定生成的完整离线包及版本记录的摘要。重建后不能沿用先前目录的摘要。
