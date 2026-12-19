# 发布者保管服务的只读重启

此增量补上 issuer/device.mjs 中 servePublisherHistory 的受保护调用。仅原签发站可以通过原 ed25519.sock 查询同一操作。没有新端口，不启动 mac-keychain 或 Wallet，不调用系统钥匙串，不派发签名请求。所有返回的角色与回执都属于原始证据，不能据此认定授权仍有效。

## 如何选择恢复入口

| 情况 | 现有或新增操作 | 原记录处理 |
| --- | --- | --- |
| 已明确批准首次创建且从未执行 | 原 mac-keychain 仅在 create 原审批下运行一次 | 操作前先排他保存 spent.sha256、state/first.json |
| 创建后未能保存公钥 | 原 recover-public 只读取同一 System.keychain 项，原保管方先核准 | 不重建，保留两个见证和原公钥候选 |
| 原密钥可用，原计划已预绑定，仍需签发能力 | 原受控管理者审核 resume，先执行原 mac-keychain --check，再按原批准启动 | 钥匙串同一项重新封装至临时通道，恢复不可导出的句柄后核公钥、原计划与账本。已领取阶段只查原件 |
| 原签发站日志已记录结果 | 原 issuer.mjs lookup 或 exchange/relay.mjs lookup | 优先用原账本，不启动第二个保管实例 |
| 保管账本有领取，签发站丢回执且原设备密钥不可用 | 本目录 history.mjs --check，随后按独立审批 --lookup-only | 原签发站只能 recover-receipt 或 recover-role，未保存仍 UNKNOWN |
| 保管账本丢失、身份变化、见证缺失、已撤回或审批过期 | 保留证据，停用该入口 | 不进行 init、serve、重签或换号 |

发布者使用 Ed25519，SDK 原合同 original-wallet-service-role-enrollment-state.js 只接受 wallet-product-session-v2 的 developer、macos 和原网关。当前普通 Wallet 的 V4 Device、Final、PQ root/profile/current 和账户交易签名各有其原准入。即便发布者恢复成功也不能替这些角色签发或把测试应用升权。进程数量、密钥数量和目录数量都无法单独证明独立性。

## 无权限准备

使用独立服务 Node 26.7.0 和 OpenSSL 3.6.4。下列命令从本目录运行。外部路径均用规范绝对路径，输出使用本人独占 0700 目录的未占用子路径。RESTORED 只能是经原 verifiedStage 验证的 service6 源，不是运行准入。原源码仍完整时无需第一步。仅当需要核查原 18d064ef 保留分支的前像时，restore-sdk.mjs 在新目录反向还原唯一改行，再正向验证 withOriginal 和整个 b1697c15 SDK，两个原生组件只比较公开字节。

```sh
"$NODE" --no-addons restore-sdk.mjs "$RETAINED" "$RESTORED"
"$NODE" --no-addons prepare.mjs "$RESTORED" "$CUSTODY_BUILD" "$OUT"
"$NODE" --no-addons recovery.test.mjs "$RESTORED" "$QA_PRIVATE"
```

CUSTODY_BUILD 取原 stage.mjs 的未安装构建输出。prepare 复验原启动程序、代码依赖与审查记录，只新增两个服务文件和离线清单。若更换 Node 或签封，仍须由原负责人重新核对发行来源、动态加载路径、签署、原程序及整个启动清单。不能把自动生成的离线清单当成准入。测试仅写隔离的公开拒绝计划和未完成领取，不创建身份、批准或签名。

## 经独立审查后的最小部署条件

1. 按上级保管文档核实固定 BASE 为 /Library/Application Support/YNX Wallet QA/PublisherCustody。保全原保管根和权限。先由受控管理者确认原服务已完全退出，固定 socket 无其他所有者。若端点仍存在，不删除或抢占。原签发站用户和申请者不能修改服务程序、原审核或受控日志。所在专组只能给签发中转站连接，不能复用应用和共享交换组。
2. 在同一 BASE 下保留原 service6、原启动清单和原账本。由管理员独立复核新增程序，按原相对位置安装 history.mjs 和 original-history.mjs。程序、独立同意原件和摘要文件均为 UID 0、0400 的单链接常规文件，祖先由系统保管，禁止组和其他用户写。原 mac-keychain 与 node 保持 0500。管理员在导入前核实入口和依赖，再以 history-program.sha256 固定程序。该摘要是按 history.mjs、original-history.mjs 顺序的文件名及 SHA256 两列数组的 UTF-8 JSON.stringify 结果的 SHA256。摘要文件为小写十六进制加 LF。
3. 不修改已批准的 operation.json、approved.sha256、admin.json、device.json、root.json、plan.json、state、spent.sha256。仅限原来已核准且仍在有效期内的 serve 或 resume 操作。独立保管者确认只读后另行提供 BASE/history-only.json 及 history-only.sha256。前者使用 SDK canonicalJSON，无尾换行。后者是原件摘要加 LF。其范围不能延长原审批时间。

| 字段 | 只读决定所需原件 |
| --- | --- |
| version | 数值 1 |
| purpose | ynx-wallet-publisher-original-lookup-only/v1 |
| operationDigest | 原 operation.json 的独立批准摘要 |
| operationId、reviewDigest | 与原 admin.selection 的同一值 |
| socketGroup | 独立签发站专属数值 GID，须与当前主组及端点父目录一致且非 0 |
| startsAt、expiresAt | Unix 毫秒，开始含，结束不含，最长 24 小时 |

4. 由原受保护服务管理者使用固定启动项。UID 0，专用主组，umask 0117，禁止 core dump 和调试注入，工作目录 BASE，受控空环境，标准输入来自空设备。勿配置自动重启。原 /private/var/run/ynx-wallet-publisher 目录由系统保管，UID 0、专属 GID、0750。先只读检查。检查成功、原保管日志确有领取且未撤回，才按同一受限程序启动。两者程序均为 BASE/node，参数如下。

```text
--no-addons --no-global-search-paths --disable-sigusr1 BASE/publisher/issuer/custody/recovery-1219/history.mjs --check
--no-addons --no-global-search-paths --disable-sigusr1 BASE/publisher/issuer/custody/recovery-1219/history.mjs --lookup-only
```

5. 签发中转站沿原受控 exchange/relay.mjs 以原 STAGE、ADMIN、ADMIN_SHA、ROOT 和 EXCHANGE_SHA 先 lookup，确认原阶段为 UNKNOWN 后才选 recover-receipt 或 recover-role。无签名负载，使用原读回及原摘要。签发站只落库已校验的原件，没有结果时保留 UNKNOWN。不得改用 run、receipt 或 role。结束时由原服务管理者发送 SIGTERM 并确认旧端点已正常排空。撤回仍用原 WITHDRAWN 和独立日志撤回程序，外部授权另行撤销。

当前测试只证明无权限拒绝、隔离账本和跨进程原操作核对。未证明系统钥匙串可访问、真实签发、已部署服务、证书、交易签名或资金到账。签发器内部产生结果到保管账本落盘之间若已丢失，仍需由真实保管设备提供同一操作的原结果。
