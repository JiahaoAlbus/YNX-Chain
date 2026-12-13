# 同版 V4 设备会话与三角色托管

下列命令在本目录运行。BASE 是 client-scope/compose.mjs 生成的 Wallet 同版 SDK。APP 是 Build 10 的原 .app 路径。QA 是本人专属 0700 新目录，祖先不得可由组或其他用户写入，路径不得含别名。每个输出目录只能首次创建。可分别用已有相同摘要的只读输入代替前两次生成。

    node --no-addons ../../client-scope/v4-service/prepare.mjs "$BASE" "$QA/gateway"
    node --no-addons stage.mjs "$BASE" "$QA/sealed"
    node --no-addons compose-service.mjs build "$BASE" "$QA/gateway" "$QA/sealed" "$APP" "$QA/joint"
    node --no-addons compose-service.mjs verify "$BASE" "$QA/gateway" "$QA/sealed" "$APP" "$QA/joint"
    node --no-addons check-service.mjs "$BASE" "$QA/gateway" "$QA/sealed" "$APP" "$QA/joint" "$QA"

组合器检查四个独立 SDK 版本，只合并不相交的六个 V4 文件和五个密文保管文件，保留原签发后恢复、原两个目录插件和当前授权适配器。旧 c5406759 版不再接受，避免重启时把丢失的数据库或 namespace 当作新安装。核对时需通过所有原始摘要，不能通过重写 UNADMITTED.json 确认改变的文件。

| 范围 | 记录数 | SHA256 |
| --- | ---: | --- |
| 父 Wallet SDK | 10427 | 9d50b939c79c448903c2389a700bf16b13020e9ca851d75a2944ca4297dc30a6 |
| V4 服务 | 10428 | 7ebf78c9a567c62448c1aea5916ee53f410c2b1d5fe8acb8bf8b7a0f61c63841 |
| 三角色托管 | 10429 | 97826c5392cb898f353b665bbf7d727dd111efc3e4adca72afd6d83a8f0de7f9 |
| 联合 SDK | 10430 | 12d9920c15df3a4af5c6e8b1c95a5983b63b026844d9e20d1cbfae7781f05807 |
| 联合 release 目录 | 10433 | 4e306d5c916befdfddadb715b82fccd00dcd41e00eca6e52a5772e3ef94a7892 |
| Build 10 应用内桌面及 SDK 输入，含内部链接 | 20694 | 68a4eaa2d325ef7c99db9fe59c62d818ffb868161a40751aecc16c351a3884e6 |

Build 10 为 macOS 0.6.10。这里只核对会话相关输入，未将该目录摘要当作完整安装包摘要。Build 10 与服务端 product-session-registry.json 文件摘要为 5f2ea2546573903d684c2d19f0b568185f043130e44d50e537612deeac579bb6，SDK 规范内容摘要为 3a14a20e835778b1baa690367256d5dff0a6457df20571a1a6042845a7dfed68。当前作用域仅 account:read，链 ynx_6423-1。实际 CFBundleIdentifier 为 com.ynxweb4.wallet.accountqa，登记要求 com.ynxweb4.wallet.macos。程序记录这一差异，绝不替换标识或冒充已登记实例。

## 操作员审查入口

联合版本仅在新输出的 audit 目录派生同一份 pair-release 核验程序。它把原服务图的独立摘要与文件数替换成联合图单一精确值，沿用原签名、角色清单、Root 计划和受保护文件校验。原审核脚本不会接受新图。受控运行不接收外部认证，也不启动真实签发。

    node --no-addons "$QA/joint/audit/pair-release.mjs" "$BASE" "$QA/joint/release"

无独立原件时，上式必须报 WALLET_PAIR_INDEPENDENT_INPUT_REQUIRED。实际审核依照 ../../client-scope/v4-service/README.md 中供应的原字段进行，sdkDigest 为父图，gatewayDigest 为联合 SDK 摘要。若有本版本经独立审核的原件，由其原操作员执行下面两步。

    node --no-addons "$QA/joint/audit/pair-release.mjs" "$BASE" "$QA/joint/release" "$REQUEST" "$REQUEST_SHA256" "$NEW_OUTPUT"
    node --no-addons "$QA/joint/audit/pair-release.mjs" "$BASE" "$QA/joint/release" "$REQUEST" "$REQUEST_SHA256" --verify "$SERVICE_SHA256=$SERVICE_REVIEW" "$READER_SHA256=$READER_REVIEW"

生成的 release 只用于审核，未包含有效选择表。审核通过后仍需独立发行者对最终变更的映像、服务、登记和托管配置重新准入，不能将这里的 releaseDigest 作为新安装的资格。不同部署不得混用审批和登记。托管宿主的分角色条件及输入见 README.md。

## 实测边界

采用 Build 10 内真实 JS 模块与该包自己的依赖，使用临时空文件及回环服务。控制覆盖原记录缺失、非法请求、上下文切换、会话撤销缺少管理证明、无数据库或 namespace 时拒绝重新初始化、网关首次启动和冷启动的禁用响应。无身份时 current 和 revoke 均返回 HTTP 503 PAIR_V4_SOURCE_NOT_CONFIGURED。私有服务失败原因为 ORIGINAL_RUNTIME_NOT_CONFIGURED，关闭为 shutdown_incomplete，进程退出值 1。不能将拒绝断言通过解释为已可用。额外两进程测试用同一联合 SDK 临时密钥验证原加密双钥的冷读和失败拒绝，不签发任何账户或授权。Node 26.7 同步 CryptoKey API 仍报告 DEP0203。工具不启动 Wallet GUI，不授信，不激活系统托管，不签名交易。
