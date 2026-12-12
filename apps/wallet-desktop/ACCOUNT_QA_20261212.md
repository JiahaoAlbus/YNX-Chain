# YNX Wallet 隔离账户测试版 · 2026-12-12

仅使用新建测试账户。不要导入真实密钥、助记词或接收任何有价值的资产。不要覆盖原钱包。未签发生产版本。

## macOS arm64 · 0.6.10

本机已安装到 ~/Applications/YNX Wallet Account QA.app。另存 YNX-Wallet-0.6.10-Account-QA-macOS-arm64.zip。开发包没有 Developer ID 签名及公证。系统阻止运行时请保留提示，不要关闭系统保护。独立资料目录位于 ~/Library/Application Support/YNX Wallet Account QA。

1. 在个人应用程序目录打开 YNX Wallet Account QA，确认标题标注测试构建。
2. 创建本地密码，解锁后新建测试账户，离线记录测试助记词并按界面确认。完成后再次解锁。
3. 在资产页选择收款。切换账户以后，重新打开收款页核对完整地址。离线余额应显示不可用。
4. 进入交易页可查看原记录恢复区域。查不到交易不表示未发送，切勿重新付款。该包不发起联网查询。
5. 要恢复测试账户，在独立空白测试环境选择导入和恢复短语。不删除或覆盖现有资料。

已实测同包创建、锁定、冷启动、切换 A → B → A、新资料目录导入、二维码解码及历史面板。曾有一次恢复后进入收款页前重新锁定，触发原因未证实。保留自动锁定，后续相同包完整复跑通过。未验证链上余额、实际到账、双签、支付、退款、DApp 授权或原链结果冷恢复。

桌面源码 499bda67edb45fd7c466b51c2fa88486a7119a2d，扩展自动化脚本 c4fa16d14acc80d244a8b011dc432215967b9bdf。Electron 42.10.0、Node 26.7.0、npm 11.19.0、wallet-auth 1.3.0-pq.3.32-auth.49。桌面分支和移动分支各有独立依赖，不可混用。使用干净目录和锁文件，先在 packages/wallet-auth 再在 apps/wallet-desktop 运行 npm ci --ignore-scripts，保留开发依赖；在后者执行 node node_modules/electron/install.js。备齐 npm 缓存后执行 node scripts/build-local-account-qa.mjs <新输出目录>。脚本使用未修改的本机 Electron 运行时，不生成正式发行凭据。使用独立安装的 Playwright 执行 scripts/qa-ynx-account.cjs，两个参数依次为包内 Contents/Resources/apps/wallet-desktop 和 Contents/Resources/engine/Electron.app/Contents/MacOS/Electron。不要开启输入追踪或录屏。

## Android arm64 · 1.0.29-testnet-preview-offline (35)

选文件名含 9a1cdbc0 的 APK。包名 com.ynxweb4.wallet.offline，开发签名，无联网权限。仅安装到隔离测试设备。安装后打开 YNX Wallet Offline QA，进入创建或导入。继续操作需要设备已登记系统强生物识别。不要在真实钱包上清数据或替换签名。

移动源码 9a1cdbc0a3483a7d7fbd4ecba7259a0fb6ed58b7。Expo 57、React Native 0.86、JDK 17、Android SDK 36、NDK 27.1.12297006。使用移动分支锁定依赖并应用原 SecureStore 补丁，在 apps/wallet/android 运行 NODE_ENV=production EXPO_OFFLINE=1 CI=1 ./gradlew :app:assembleOffline -PreactNativeArchitectures=arm64-v8a --max-workers=2 --no-daemon --no-parallel --offline。须有本机开发签名与依赖缓存。

Android 16 API 36 arm64 隔离模拟器安装后读回摘要一致，两次冷启动及创建和导入前的强生物识别保护已验证。未在可用真实传感器的设备上建户或恢复。应用内 Pay 的保留原结果、防重及恢复测试使用隔离存储，不代表真实付款。

## SHA-256

- macOS ZIP 2ececb6119a5554775568b7ebb370a4493976696263fe08c659879b2a49bdd7b
- Android APK 528c277281ce4db0bd3afe47f64cba055ed4e1c9c3b5dd0ab1e8fc201a771a0e
