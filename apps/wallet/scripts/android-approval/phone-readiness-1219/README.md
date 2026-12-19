# YNX 设备检查

独立 Android 调试工具，包名 `com.ynxweb4.wallet.devicecheck`，版本 1.0.0-debug（1）。仅显示系统在检查时报告的能力。启动、切回前台或点“重新检查”会刷新。无需输入任何资料，不弹出生物认证或受保护确认界面。应用不保存结果、不启动服务、不联网，也不读取钱包安装信息、密钥或账户。

## 判断范围

按 Wallet 的 `ApprovalReadiness.kt`、`EnrollmentRequest.kt` 中首次申请规则判断。Android 11 起直接查询系统 `BiometricManager.canAuthenticate(BIOMETRIC_STRONG)`，对应 Wallet 在此版本上通过 AndroidX 调用的系统接口。Android 9 和 10 能打开检查页，但无法按此接口判断强生物识别，且不满足 Wallet 首次申请的最低版本。

- 二级要求 Android 11 以上（含 11）、安全锁屏、强生物识别可用和系统受保护确认。
- 三级还要求 Android 12 以上（含 12）并声明 StrongBox。未声明 StrongBox 不影响二级初筛。
- 已知缺项会显示条件未满足。未能判断必要项时显示需复查。通过初筛也未核验密钥是否由硬件保护、实际签发方要求、设备登记或交易资格。不能把普通指纹确认当作系统受保护确认。

## 离线构建

在本目录执行 `./build.sh`。依赖本机已有 OpenJDK 17、SDK 平台 36、Build Tools 36.0.0、已核对的默认 Android 调试证书。可用 `DEVICECHECK_JDK`、`ANDROID_HOME` 指定对应工具位置。此脚本不会联网、生成密钥、安装应用或操作手机。SDK、Wallet 规则文件和调试证书的公开摘要均需匹配。

每次输出到新建的 `build/devicecheck.XXXXXXXX/`，包含 `YNX-DeviceCheck-1.0.0-debug.apk`、`apk.sha256` 和输入、签名、组件、权限、调用清单及组合测试证据。构建时会逐项比较 DEX 调用与 `test/invocations.txt`。依赖、接口或权限有变化时需先复核差异。仅构建和静态检查无法判断具体手机是否满足条件。
