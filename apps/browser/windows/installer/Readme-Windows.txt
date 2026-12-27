YNX Browser Windows QA 20   0.4.3-windows-qa20
适用于 Windows 10 版本 2004（内部版本 19041）及更高版本。请使用与你的电脑架构相符的包。
这是未经正式签名的测试版本。请遵守 Windows 和组织的应用控制要求。

使用方法
1. 先核对收到的压缩包 SHA-256，再将整个 ZIP 解压到新文件夹。请保留所有子目录。
2. 便携运行时打开 YNXBrowser.exe。若需安装，打开 Install-YNXBrowserQA.exe 并确认。
3. 安装只复制当前用户需要的文件，并在开始菜单创建 YNX Browser Windows QA 20 (win-x64) 或 (win-arm64) 快捷方式。
   已有同名目录或快捷方式会阻止覆盖。本包不修改系统默认浏览器或注册钱包协议。
4. 浏览器已经包含 .NET 和 WPF。Windows 还需安装 Microsoft Edge WebView2 Evergreen Runtime。
   如缺少该组件，请通过微软官方渠道获取并遵守系统权限要求。
   https://developer.microsoft.com/microsoft-edge/webview2/
5. 新标签页不发送搜索请求。用 Ctrl+L 输入网址或搜索词，再按回车。
   普通标签准备期间可以输入。按回车后只保留最后一次提交，编辑、按“停止加载” 或切换标签可取消。
   若启动失败，草稿会保留，确认后再次按回车重试。
   重启后先打开首个可恢复的普通页面，标有“已保存” 的其余标签在选中后加载。
   加载前可编辑地址或按“停止加载” 取消。保存的地址在收到网页实际地址前会标为“已保存的地址”。
   Bing 为新资料默认搜索引擎。可选 Google、Yandex、DuckDuckGo、YNX Search 和 Custom。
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
7. InPrivate 只隔离本地浏览资料，仍通过普通互联网连接。原生 QA20 窗口不提供 Tor 或 Nym。
   私密下载会留下普通文件。关闭标签或清除浏览数据不会删除这些文件。

浏览资料
Ctrl+D 保存已打开的普通网页。Ctrl+Shift+O 打开书签，Ctrl+H 打开历史，Ctrl+J 打开下载记录。
输入标题或网址可在本机筛选。书签和历史通过新的普通标签页打开，不恢复表单或草稿。
移除单条书签需要再次确认。下载记录仅显示文件名和来源，不会执行或重新下载文件。

当前用户路径
程序安装到 %LOCALAPPDATA%\Programs\YNXBrowserQA\0.4.3-windows-qa20-<架构>。
便携和安装方式共享 %LOCALAPPDATA%\YNXBrowser\WindowsQA 下的测试资料。
卸载时先退出程序，只移除对应版本的安装目录和开始菜单快捷方式。保留资料目录即可保留普通会话和偏好。

This unsigned internal QA build includes .NET 8 and WPF. It requires the Microsoft WebView2 Runtime.
Extract the complete ZIP. Open YNXBrowser.exe for portable use or Install-YNXBrowserQA.exe to confirm a per-user install.
The installer checks its embedded inventory, installs to a new local folder and adds a Start menu shortcut.
No elevation, protocol registration, automatic download, wallet authorization, or automatic app launch is requested.
A successful cross-platform build does not establish a Windows launch or a live website result.

Third-party license and notice files are in notices. Windows SDK license terms are available at https://aka.ms/WinSDKLicenseURL.

使用窗口
新建标签页的加号紧跟标签。加载时，刷新会切换为停止。当前连接模式在窗口右上角，点击可查看范围。
独立虚拟机 81.30 首次启动请先选线路。选择普通网络后才会恢复普通标签。

误关普通标签时，按 Ctrl+Shift+T，核对网址后按 Enter 打开。
  仅保留本次运行中最多十个合适的普通地址。退出或清除数据会清空。
  此操作不会重发原表单，也不会恢复无痕标签。

从 QA19 或更早版本升级到 QA20
先退出正在运行的 Windows QA 浏览器，再校验并运行 QA20 安装器。
QA20 使用单独版本目录和开始菜单快捷方式，保留 QA19 和更早版本原件。
新旧版本使用同一 WindowsQA 测试资料目录；不要同时运行两个版本。
普通恢复记录、书签、历史和搜索偏好由原入口继续读取，不做自动清理或迁移。

新界面
Ctrl+Shift+A 可按当前模式下的网页名称或主机查找标签；上下键选择，Enter 切换，Esc 返回。
顶部单排标签条支持选择标签；各标签右侧可直接关闭。关闭后台标签不切走当前页面或草稿。
右上方图标与数字表示当前标签数量，点开可选择全部标签；标签过多时可横向滚动。
主页搜索和地址栏使用同一当前引擎与草稿。输入内容或切换引擎不会自动发送搜索。
Enter 提交，Ctrl+L 定位地址栏，Ctrl+T 新建标签，Ctrl+W 关闭当前标签，Ctrl+Shift+N 新建无痕标签。
主页按钮在当前模式下新建本地主页，保留原网页和表单。
模式说明可核对实际能力：无痕仍使用普通网络，匿名网络需要单独的虚拟机启动器。

Tor 和 Nym 的使用入口
点右上角的网络按钮可查看当前模式，或新建普通、无痕标签页。新标签页为空白，不会转移原网址。
无痕仅影响本机数据，网站仍能看到网络地址。按 Esc 可以退出菜单。

也可在浏览器菜单打开“Tor / Nym 独立虚拟机说明…”，或按 Ctrl+Shift+P。
说明只按 Windows 系统架构列出首选包，不打开虚拟机、不切换网络，也不转交当前页面或搜索内容。
  x64 系统请选 YNX-Browser-VM-0.4.3-windows-vm-qa13-win-x64.zip
  ARM64 系统请选 YNX-Browser-VM-0.4.3-windows-vm-qa13-win-arm64.zip
请勿混用。系统架构不受支持、缺包或系统拒绝时，请停止并联系发行方。
先用发行方独立提供的 SHA-256 核验对应 VM-QA13 完整 ZIP 和来宾原包。PACKAGE.json 不能单独证明发布者身份。
将 ZIP 完整解压到新目录，只双击该目录内的 YNXBrowser.VM.exe，不运行其他目录中的同名程序。
首次安装请在启动器中选择 81.30.1.1，导入 YNX-Browser-Linux-Offline-81.30.1.1.tar。
已有 81.29.1.1、81.28.1.1、81.27.1.1、81.25.1.1、81.24.1.1、81.23.1.1、81.21.1.1 或 81.20.1.1 可按启动器清单明确选择复用，无需重复导入或自动升级。
请另备并核验适用的 QEMU。TCG 软件模拟较慢，明确同意后再启动。
进入来宾后，按 Ctrl+Alt+2 选择 Tor 或 Ctrl+Alt+3 选择 Nym，等待来宾实际验证。
结束时在来宾按 Ctrl+Alt+0 返回选择页，点“关闭虚拟机”，再点“关闭”。请等资料盘检查通过。无痕标签仍走普通网络，不具有上述线路能力。
