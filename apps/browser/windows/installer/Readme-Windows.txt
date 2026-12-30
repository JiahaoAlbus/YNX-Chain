YNX Browser Windows QA 37   0.4.3-windows-qa37
适用于 Windows 10 版本 2004（内部版本 19041）及更高版本。请使用与你的电脑架构相符的包。
这是未经正式签名的测试版本。请遵守 Windows 和组织的应用控制要求。

使用方法
1. 先核对收到的压缩包 SHA-256，再将整个 ZIP 解压到新文件夹。请保留所有子目录。
2. 使用普通浏览功能可直接打开 YNXBrowser.exe。要从网络菜单打开独立虚拟机，请运行 Install-YNXBrowserQA.exe 并确认，再从开始菜单进入。
3. 安装只复制当前用户需要的文件，并在开始菜单创建 YNX Browser Windows QA 37 (win-x64) 或 (win-arm64) 快捷方式。
   已有同名目录或快捷方式会阻止覆盖。本包不修改系统默认浏览器或注册钱包协议。
   使用普通浏览器无需 Linux 来宾。使用 Tor 或 Nym 时，81.36.1.1 可用原 .deb 或 .tar，二选一。
   已有 Linux 安装包可直接选用。请保留原包，不要解压。QEMU 和固件需另备并核验。
4. 浏览器已经包含 .NET 和 WPF。Windows 还需安装 Microsoft Edge WebView2 Evergreen Runtime。
   如缺少该组件，请通过微软官方渠道获取并遵守系统权限要求。
   https://developer.microsoft.com/microsoft-edge/webview2/
5. 在空白首页首次切回后台启动的浏览器时，可直接在地址栏输入。已有输入或已经选择的其他控件会保留。
   新标签页不发送搜索请求。用 Ctrl+L 输入网址或搜索词，再按回车。
   普通标签准备期间可以输入。按回车后只保留最后一次提交，编辑、按“停止加载” 或切换标签可取消。
   若启动失败，草稿会保留，确认后再次按回车重试。
   重启后先打开首个可恢复的普通页面，标有“已保存” 的其余标签在选中后加载。
   加载前可编辑地址或按“停止加载” 取消。保存的地址在收到网页实际地址前会标为“已保存的地址”。
   Bing 为新资料默认搜索引擎。可选 Google、Yandex、DuckDuckGo、YNX Search 和 Custom。
   在地址栏或主页按 Ctrl+Shift+E 打开搜索引擎列表，用方向键选择，按 Enter 确认。
   普通标签保存选择。无痕标签仅在该标签内切换，关闭后不会修改普通设置。
   按 Ctrl+K 可仅为下一次搜索挑选引擎，Esc 取消并保留当前输入。网址仍按网址打开。
   选 YNX Search 可查包内的 11 条 Python 文档索引（2026 年 12 月 12 日收录）。
   可试“时区”、zoneinfo 或 sqlite3。只在本机检索，结果中显示标题和网址。
   点击结果才会按当前标签的网络设置访问 docs.python.org。取消或无结果时不会转到公网搜索。
   此索引覆盖有限，超期需更新浏览器。文档归 Python Software Foundation 所有。
   https://docs.python.org/3/license.html
   自定义入口须采用 HTTPS，路径或查询部分使用一个 {query} 作为占位符。
6. 下载前核对来源、文件名和位置。点“另存为…”可选择本机新文件，保留扩展名，回到确认窗口后再点“保存”。
   目标已存在时请改名。点“取消”或关闭确认窗会中止此次下载。取消系统选址面板仅返回确认窗。
   点击“下载” 可查看本标签的原生传输面板。菜单中的“下载记录” 只列普通模式已完成的下载。
7. InPrivate 只隔离本地浏览资料，仍通过普通互联网连接。QA37 的普通和无痕标签都不提供 Tor 或 Nym。
   私密下载会留下普通文件。关闭标签或清除浏览数据不会删除这些文件。

浏览资料
Ctrl+D 保存已打开的普通网页。Ctrl+Shift+O 打开书签，Ctrl+H 打开历史，Ctrl+J 打开下载记录。
输入标题或网址可在本机筛选。书签和历史通过新的普通标签页打开，不恢复表单或草稿。
移除单条书签需要再次确认。下载记录仅显示文件名和来源，不会执行或重新下载文件。

当前用户路径
程序安装到 %LOCALAPPDATA%\Programs\YNXBrowserQA\0.4.3-windows-qa37-<架构>。
便携和安装方式共享 %LOCALAPPDATA%\YNXBrowser\WindowsQA 下的测试资料。
卸载时先安全关闭虚拟机并退出浏览器，只移除对应版本的安装目录和开始菜单快捷方式。保留资料目录即可保留普通会话和偏好。

This unsigned internal QA build includes .NET 8 and WPF. It requires the Microsoft WebView2 Runtime.
Extract the complete ZIP. Open YNXBrowser.exe for portable use or Install-YNXBrowserQA.exe to confirm a per-user install.
The installer checks its embedded inventory, installs to a new local folder and adds a Start menu shortcut.
No elevation, protocol registration, automatic download, wallet authorization, or automatic app launch is requested.
A successful cross-platform build does not establish a Windows launch or a live website result.

Third-party license and notice files are in notices. Windows SDK license terms are available at https://aka.ms/WinSDKLicenseURL.

使用窗口
新建标签页的加号紧跟标签。加载时，刷新会切换为停止。当前连接模式在窗口右上角，点击可查看范围。
独立虚拟机 81.36 首次启动请先选线路。选择普通网络后才会恢复普通标签。

误关普通标签时，按 Ctrl+Shift+T，核对网址后按 Enter 打开。
  仅保留本次运行中最多十个合适的普通地址。退出或清除数据会清空。
  此操作不会重发原表单，也不会恢复无痕标签。

从 QA36 或更早版本升级到 QA37
先退出正在运行的 Windows QA 浏览器，再校验并运行 QA37 安装器。
QA37 使用单独版本目录和开始菜单快捷方式，保留 QA36 和更早版本原件。
若安装路径或快捷方式已有同名文件或目录，安装器会提示冲突并保留原件。请先核对现有版本，不要覆盖或删除用户资料。
新旧版本使用同一 WindowsQA 测试资料目录；不要同时运行两个版本。
普通恢复记录、书签、历史和搜索偏好由原入口继续读取，不做自动清理或迁移。

新界面
Ctrl+Shift+A 可按当前模式下的网页名称或主机查找标签；上下键选择，Enter 切换，Esc 返回。
顶部单排标签条支持选择标签；各标签右侧可直接关闭。关闭后台标签不切走当前页面或草稿。
右上方图标与数字表示当前标签数量，点开可选择全部标签；标签过多时可横向滚动。
主页搜索和地址栏使用同一当前引擎与草稿。输入内容或切换引擎不会自动发送搜索。
在普通标签中打开无痕标签时，两个输入框暂时只读。请等“无痕 · 普通网络”出现后再输入。
验证期间若切走，新无痕标签会在后台就绪。返回原标签可继续原草稿。跨无痕边界会清空输入框的撤销记录。
Enter 提交，Ctrl+L 定位地址栏，Ctrl+T 新建标签，Ctrl+W 关闭当前标签，Ctrl+Shift+N 新建无痕标签。
主页按钮在当前模式下新建本地主页，保留原网页和表单。
模式说明可核对实际能力：无痕仍使用普通网络，Tor 和 Nym 通过随附的独立虚拟机启动器使用。

Tor 和 Nym 的使用入口
点右上角的网络按钮可查看当前模式，或新建普通、无痕标签页。新标签页为空白，不会转移原网址。
无痕仅影响本机数据，网站仍能看到网络地址。按 Esc 可以退出菜单。

想先检查安装，可在浏览器菜单选择“核验已装独立启动器”。说明中会显示本机架构和已核对的文件数。
关闭说明可取消。核验不启动程序，Linux 包、QEMU 和固件需要另行核对。实际打开时会重新核验。

1. 点击右上角网络按钮，选择“打开 Tor / Nym 独立窗口…”。QA37 已包含同架构的 VM-QA23 启动器。
   请使用本版随附的完整组件，不要混用其他安装目录的文件。
   键盘操作可在地址栏按 Ctrl+Shift+M 定位网络按钮，再按空格展开菜单。
   按 Esc 收起菜单，保留当前标签和未提交的输入。
   核对组件期间切到其他应用会取消这次启动。返回后请重新选择，不影响已经启动的独立窗口。
   请从开始菜单启动已安装的 QA37，使用完整的同架构组件。
   该操作只打开启动器，不发送当前网址或搜索词。打开、关闭虚拟机均不会改变原窗口的网络。
   Ctrl+Shift+P 可查看只读说明。说明中的独立 VM ZIP 文件名供核对，使用本包无需另下启动器。
2. QEMU、固件和 Linux 离线包需另备。请用发行方独立提供的 SHA-256 核对所选文件。
   按 RouteVM 目录内的 SUPPLY.md 核验本机适用的 QEMU 和固件。ARM64 主机支持仍属实验性。
   请将这些外部文件放在 RouteVM 目录以外。不要增删或替换 RouteVM 内的文件。
   如果只想检查下载的 Linux 原包，选中完整版本号后点“仅核验原包…”，选择文件并确认只读核验。
   此步骤无需 QEMU。核验只针对本次选择的原包，不导入、不启动，也不代表已安装的系统通过检查。
3. 要导入或打开系统，在启动器选中 81.36.1.1，点“继续”。已有 Linux 安装包时选第一项即可，不需要再找第二份。
   Linux 安装包  ynx-browser-vm-qa_81.36.1.1-1_all.deb  （795,146,432 字节）
   SHA-256  af919563a361386e48810291bbdfa3828f28cdc79849f22d0750f8a1e04955c8
   或原离线包  YNX-Browser-Linux-Offline-81.36.1.1.tar  （795,176,960 字节）
   SHA-256  e9c28c94d7d2609bb1f10168c7d7a0c9082de5ff175600910a8287deb93c406b
   两种文件包含相同来宾数据。启动器只读核验原包，仅导入来宾数据，不执行 Debian 安装脚本。
   81.35.1.1、81.34.1.1、81.33.1.1 仍可二选一，更早版本首次导入只接受对应的原 .tar。不要改名、手动解包或重新打包。
   核对所选版本后点“核验并导入此版本”。请等到导入完成，不要强行关机。
   已导入 81.35.1.1、81.34.1.1、81.33.1.1、81.32.1.1、81.31.1.1、81.30.1.1 或其他受支持版本时可按启动器清单明确选择原版本。启动器不会自动升级。
   回到已安装的旧版前，请先按第 5 步正常关机并等待资料检查通过。再在“所有版本…”中选择完整版本号。
4. 选择已核验的 QEMU 目录。若找到多套固件，请确认要使用的那一套。核验失败时可以重选固件。
   如果提示导入的文件缺失，请先检查对应版本的导入目录，保留现有资料。确认使用较慢的 TCG 软件模拟后再启动。
   在来宾选择页点 Tor 或 Nym，等待来宾实际验证。也可按左 Ctrl+Alt+T 或左 Ctrl+Alt+N。
   若系统拒绝、架构不匹配、校验失败或缺少供件，请停止并联系发行方。不要改动系统保护。
5. 先保存资料并等下载结束。在来宾按左 Ctrl+Alt+Q 返回选择页，点“关闭虚拟机”，再点“关闭”。
   等 Windows 启动器确认资料盘完整性检查通过，再点“退出”。不要在写盘时关闭 QEMU。
   虚拟机资料位于 %LOCALAPPDATA%\YNXBrowserVM，与普通浏览器的测试资料分开保存。
