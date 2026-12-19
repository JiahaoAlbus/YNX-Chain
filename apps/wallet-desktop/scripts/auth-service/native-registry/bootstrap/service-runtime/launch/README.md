# Wallet macOS 设备与登记完成服务的首次状态和冷启动

`prepare.mjs` 是隔离环境的离线编译入口，接收已经独立审核的原件，生成提交给原安装者的全新候选。不执行签发、批准、安装、系统身份创建或凭据操作。仅在原职责持有者确认合法、独立审批和实际配置后使用。没有输入时只核对应版本并拒绝。不要修改原 10435 个文件的树、复制开发者身份或从账户记录生成服务授权。

在 service-runtime 目录使用上一层原静态核验通过的独立 N，在权限为 0700 的专属目录中准备新 OUT。A 是 10427 叶 SDK 的 Wallet 审核树，P 是第一次 split 的两用途输出（UNREGISTERED.json 固定 a5336c17），ROLE 取 final 或 device。调用者为非 root 的审核进程。

```sh
umask 077
runReview() { env -i HOME=/var/empty PATH=/usr/bin:/bin "$N" --no-addons --no-global-search-paths --disable-sigusr1 "$@"; }
runReview launch/launch.test.mjs "$P"
runReview launch/prepare.mjs "$A" "$P" "$ROLE" "$OUT"
runReview launch/prepare.mjs "$A" "$P" "$ROLE" "$OUT" "$OPERATOR_ORIGINAL" "$OPERATOR_SHA256"
```

第二条故意不提供登记材料，只应得到 CURRENT_INDEPENDENT_DECISION_REQUIRED。原 10435 叶两个独立服务的宿主和所有文件都要与 templates.mjs 固定版本相符。工具不以文件夹名称推断身份。Device 使用原 delta/current-device/issuer-input.mjs 的 deriveDeviceSelection，Final 使用原 commissioning/source.mjs 的 prepareSource。都在构建前后校验同一批原件和真实角色登记，且不得将 30 秒实时窗口延期。输出全新 host.mjs、release、selection.json 和 UNINSTALLED.json，缺最后一个文件的中断目录不得接着写或部署。

## 必须由原责任链独立交付的非秘密输入

外层原件和间接引用的公开资料均为 canonical JSON。禁止重复键和尾换行。引用沿用 SDK 受保护 ref 的 path、device、inode、uid、gid、mode、bytes、sha256，取 root:wheel 0444 单链接原件，目录链由 root 持有且组和他人不可写。操作程序不能提供或代替这些权限。外层原件的原始字节摘要须独立交接。完整固定字段如下。

| 字段 | 要求 |
| --- | --- |
| version, decision | YNX-WALLET-CURRENT-RELEASE/v1，独立审核方已作出的 approved 决定 |
| purpose | Final 使用 product-session-device-registered-finalization-source-v4，Device 使用 product-session-device-source-v4 |
| mode | 仅限 transition、lookup、serve 中一项，三者各用新受审宿主，系统启动后不能接收模式参数 |
| sdkDigest, serviceDigest | A 的实际 SDK 9d50b939…，对应原 Final 发行 5d65f82e… 或 Device 发行 ed7c601f…，均为完整 SHA-256 |
| selection | Final 引用 commissioning/assemble 的 --wallet-review 原始 current 申请。Device 引用原 YNX-WALLET-DEVICE-RELEASE/v1 current 决定，要求原登记、已签 profile、同一笔配对历史、托管方案与当前原件全部一致 |
| custody | 角色目录下 use-approval.json 的 ref。必须为 use-sealed-pair，固定账号、用途、密钥代次、同版被保护材料和服务 UID。服务启动前、运行期间重核原决定，撤回拒绝。不给工具输入密钥 |
| firstFinal | 仅在首次单一 Final 的独立审核时可为 true，Device 一律 false |
| route, routeDecision | 分别为角色目录 routes.json 与 route-review.json 的 ref。正常双路使用原 YNX-WALLET-DEVICE-ROUTES/v1，仅一份已签档案/进程，两个独立实例按原签署 profile 摘要分流。路由批准仍为 YNX-WALLET-ROUTE-DECISION/v1，原端点与独立 SPKI 必须匹配 |
| transition | 原 commissioning/transition.mjs 的固定状态操作 ref。journalPath 固定为对应角色目录下 transitions/ 后接 canonical({profileDigest,sequence}) 的 SHA-256，禁止换标识重试 |
| terminal | transition 和 lookup 只能为 null，serve 为受保护的原终态 ref，含 version 1、marker、sequence、recordDigest。marker 等于原 transition 文件 SHA-256。冷启动重验原签名与实时四角色状态，未找到同一终态不得启动 |
| notBeforeMs, expiresAtMs | 已审核有效窗口，最长 24 小时，原角色、源服务、路由及登记的各自更短窗口继续有效 |

## 操作顺序

1. 在已独立完成 Root、两类服务身份和登记审核后，Final current 由原 ServiceCustody/current 受限主体 483 承接。Device current 由独立 DeviceCustody/current 485 承接。宿主、发行树、独立 Node 及 selection 都由原受保护安装流程固定并审核 launch.sha256。原 broker 降权后仅经专用通道提交受保护句柄。不得手动执行 host 替代此通道。
2. 如 Device 必须在原配对完成后才可取得 profile，可以先由独立审核方单独审查 Final 端点。只有 firstFinal 为真时，Final 限制为 YNX-WALLET-FINAL-FIRST/v1。相对双实例原格式，只改 version 并移除 deviceDigest。仍要求唯一已签 Final 摘要、同一 HTTPS 端点、原 SPKI、登记摘要和期限。仅接受该一个 GET 的严格 profile、nonce 形式，拒绝所有 Device 请求和其他用途。前置 TLS 服务也必须实际执行同一精确分流。工具不切换 DNS、证书或网络。
3. 独立 transition 宿主按原 reviewTransition 规则核准活动、撤销或退役。它只执行一项受审变更，用原托管、四角色原件、SDK 原双签、当前状态签名台账和管理台账，不启动 HTTP。写入 .entered 后绝不能由关闭或报错推断未签发。成功后仅返回原管理终态的 canonical 字节。
4. 原结果丢失时单独选择 lookup。此图的签署入口和变更入口均关闭，两个台账一律经原生 openV2Existing 只读打开。它核验原签名、前项摘要、序列、状态及两处 .entered/.terminal。变更审批可以是历史记录，但查询本身及设备角色、路由、身份仍需新鲜独立准入。原件缺失、写入中断、已有后继状态、授权失效或关闭异常保持 UNKNOWN，不重放。
5. serve 必须是独立冷启动发行，具有原已签 active 和管理终态。状态台账只读，缺失时不得自动创建。使用原独立状态文件、实际 HTTPS 前置服务与受审端点，私有回环 Final 为 6439，Device 为 6440。配对的 Gateway 是另一独立实例，见 ../link/README.md，不能占用这两个端口。Gateway 负责原配对和单会话撤销，current 服务不能替代。撤回路由或角色批准后停止使用旧资格并排空原连接。

本轮验证了两套实物源图、拒绝分支、离线模板和纯路由选择，未验证正式系统角色、部署、受保护钥匙串、真实签署或已授权会话。原业务 UNKNOWN 和原用户数据未读取或写入。
