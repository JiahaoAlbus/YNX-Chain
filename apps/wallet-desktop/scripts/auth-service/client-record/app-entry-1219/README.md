# Device Lab 的物理安装入口

供 macOS arm64 内部测试版 YNX Wallet Device Lab 使用。设备登记前先解决 Electron 入口位置。普通 Wallet 使用 src/main.mjs 中的真实安装位置检查。Resources/app.asar 及嵌套引擎的源码启动路径都不能满足这一合同。保留原正式发行的 ASAR 检查、签名及准入要求。

## 装配

此目录由主构建脚本导入 entry.mjs。新包标识 com.ynxweb4.wallet.devicelab，显示名称为 Yank。保留 YNX Wallet Device Lab 作为内部产品名、资料目录及可执行文件名，升级不会改用空白资料目录。安装包及 Dock 使用来自同一份 src/icon.png 的原标志。CFBundleShortVersionString 为 0.6.11，CFBundleVersion 为字符串 26。Electron 读取的主包版本为 0.6.11-testnet.26。主进程启动守卫给出唯一版本，入口模板、包清单和 Info.plist 均从同一受核源码生成。运行时脚本与该源码不一致时，在创建入口及本地签名前停止。依赖子包保留其独立版本。不得沿用正式 Wallet 的资料目录。

1. 由主构建脚本独占创建新的内部包目录。使用原始 electron-v42.10.0-darwin-arm64.zip，SHA256 为 89713813621bfcc60fdb8eaba13b6ca42ea859721f65273370228174146f546c。保留原始存档和默认程序的证据，不改原始引擎或已签发的包，不更改 fuse。
2. 在新包 Contents/Resources 下准备真实 apps/wallet-desktop、packages/wallet-auth、锁定的依赖及原 Native 图。保留 apps/wallet-desktop/node_modules/@ynx-chain/wallet-auth 到 ../../../../packages/wallet-auth 的相对链接。不得混入旧入口、跨链执行文件或嵌套引擎。保留原记录读取模块。
3. 在主构建完成上述内容且封装前调用 createEntry(resources)。仅独占新建 app/package.json 与 app/main.mjs。意外中断后保留现场，不能覆盖续装。verifyEntry(resources) 复核入口字节和直接依赖，verifyBundle(appRoot) 同时核对 Info.plist 和实际可执行文件。由主构建另行检查完整包清单、动态库、签名与发行身份。此工具不验证身份、不签发、不启用服务。
4. Electron 从主包读取产品名，自行选取该名对应的资料目录。入口在导入应用前核对平台、版本、执行位置与 appData 下的产品子目录。禁止继承测试资料路径、节点覆盖或调试环境项。安装后需要从真实应用启动验证，不能把此处的路径检查用作运行批准。

```sh
# N 使用内审的 Node。下列两条仅检查已有材料。
"$N" entry.mjs verify "$RESOURCES"
"$N" entry.mjs bundle "$APP_ROOT"
```

## 隔离复查

```sh
umask 077
QA="$(mktemp -d /private/tmp/ynx-wallet-entry-check-XXXXXXXX)"
env -i PATH=/usr/bin:/bin HOME=/var/empty "$N" --no-addons --no-global-search-paths --disable-sigusr1 entry.test.mjs "$QA_BUILD15" "$QA"
/usr/bin/python3 -I -B electron-check.py "$ELECTRON_ARCHIVE" "$QA"
```

第一项使用 APFS 克隆已安装测试版的指定源码等公开文件，测试入口装配、重复创建、目录残留、排除项及错位。第二项只运行专属观察应用。该进程使用相同 bootstrap、产品名和版本，以及单独的包标识和无界面配置。进程禁网、禁止读取 /Users、禁止调用所列安全服务，仅允许向独立临时目录及空设备写入。它报告路径比较结果并退出，不包含钱包主程序、凭据或真实身份。另一次进程传入冲突资料目录时，必须在导入观察模块前退出。观察应用不得用于安装、交付或身份登记。
