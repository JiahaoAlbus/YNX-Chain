# Android 只读实验版包体检查

在 apps/wallet 执行。使用已有 Python 3.11+ 标准库、Android SDK 的 aapt 与 dexdump，以及本项目的 hermesc。默认使用 macOS 的 hermesc，其他系统可用 `--hermesc` 指定相同版本的本地路径。

```sh
python3 -B scripts/wallet-scope-1219/test_scope.py -v
python3 -B scripts/wallet-scope-1219/inspect_scope.py "$APK" "$EXPECTED_SHA256" "$ANDROID_HOME/build-tools/36.0.0"
```

从独立交接记录取得 APK 的 SHA-256。检查前后都核摘要。只处理 Build 68/69、70/71、72/73、74/75、76/77、78/79、80/81、82/83、84/85、86/87 与 Hermes 98，版本、表结构或组件变化须重新审核。退出 0 时标准输出为 JSON。其余退出状态不得作为通过。可在原 direct-ledger 验包成功后对同一个 APK 调用此命令，仍须单独验签、核 TLS 输入和 Native 链接记录。

- 合并清单检查实际启动别名、事件入口、组件和 Expo 更新开关。应用可查询外部 VIEW 处理器，未因此取得同类入站路由。
- 检查每个 DEX 的 Wallet 类和宿主、模块注册、默认内嵌 bundle 的指令。检查独立脚本、额外运行库、资源名与已知执行标记。保留通用 WalletConnect、EVM 和 SDK 依赖。
- 从 Hermes 字符串表与类型化数组读取两个产品列表，结合反汇编确认 16 项风险表只由 parseCapitalProductReview 消费，14 项控制表不含 bridge-route 或 cross-chain-route。两者分别对应 packages/wallet-auth/src/mandate.js 和 apps/wallet/src/control/controlSurface.ts。核查原查询、历史及付款记录函数仍在包内。
- 结果仅覆盖静态指令、表和已知入口。无法排除所有运行时拼接、反射或未知编码，也不证明历史数据存在、设备实测、正式签发、交易授权或生产可用。此命令不启动应用，不联网，不读取账户。
