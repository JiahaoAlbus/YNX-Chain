# 首次登记的原申请交接

本工具供普通 macOS Wallet 受保护收件服务使用。原 issuer-1219/host.mjs 的 profile 准备步骤要求已有签署的服务 enrollment。这里补齐之前的未签申请和原签署结果的历史读取。SDK 对两种服务分别有独立用途。query 仅可查询原设备，provision 仅含创建准备与原设备查询。禁止拿其中任一用途代替设备 HTTP 证明、当前授权、撤销决定或交易批准。

## 操作

1. 先完成 [受保护收件服务首次安装与原件核对](../activation-1219/README.md)。记录独立保管的 historySHA256。真实登录用户只从 Wallet 提交一次，交接 Wallet 原样导出的公开 .ynxreview 文件。在 _ynxwintake 的独立受保护目录留一份单链接、0600 的原样副本。收件进程和公开原申请均须已存在。缺失时保持 UNKNOWN。
2. 校验 operator.sha256，清单自身 SHA256 为 4e33ec095329cb6d912373a357916a8626388018cd6686e93533efda8e1a7bbe。使用其十份文件组成的独立只读工具副本，保持 apps/wallet-desktop 下相对结构，代码和父目录由独立管理员持有并禁止用户写入。不要改服务目录、SDK 或安装包。由受保护的收件账号使用原服务的 Node 运行，不能以 root 或提交用户代替。
3. 仅用经独立审核者核定的原始 PLAN。所有审核文件本身及其引用的输入均须为 root:wheel 独占的 0444 单链接原件，祖先为受保护的系统目录，采用 SDK canonicalJSON 字节。独立取得每份文件的 SHA256。NEW_DIR 位于收件账号独立持有的 0700 工作目录，不能在原服务树内。系统管理方应单独安排该私有工作区，不能让服务借用登录用户的资料目录。

```sh
umask 077
N='/Library/Application Support/YNX Wallet QA/Client Intake/node'
review() { env -i PATH=/usr/bin:/bin HOME=/var/empty "$N" --no-addons --no-global-search-paths --disable-sigusr1 "$@"; }
review run.mjs request "$HISTORY_SHA256" "$PACKET" "$PLAN" "$PLAN_SHA256" "$NEW_DIR"
```

PLAN 中各字段必须完整，且不得附加自行批准或签名密钥。

- version 固定 YNX-WALLET-INTAKE-ENROLLMENT/v1，sdkDigest 使用原 10427 文件 SDK 的 9d50b939c79c448903c2389a700bf16b13020e9ca851d75a2944ca4297dc30a6，intakeUid 为获批收件者数字 UID，kind 为 query 或 provision。
- reference 包含独立审核的 operationId、digest 和 packetSHA256，逐字匹配收件服务的安装版原件及 Wallet 原包。node 含独立 HTTPS origin、spki、nativeChainId 字符串 6423。应用包名仍按 SDK 原钱包登记规则校验。公开申请自述无法证明正在使用正式签名包。
- root 与 registrations 中的 root、profile、current、subject 各是既有 [原件引用](../../commissioning/README.md)。前者为对应服务用途的 V2 Root 原件，后四者为同一执行高度的原始内层账户策略。四个账户及各自两套公钥须分别独立，subject 必须等于原申请的账户和两套公钥。离线策略不能取代签发时独立读取的链上登记。
- registrationWindow 为 notBeforeMs、expiresAtMs，最多 30000 毫秒。terms 为 sourceId、currentStatePath、issuedAtMs、expiresAtMs。两种服务须有各自获批的原始资料和状态目录。不能复用其他用途。
- policy 为 productId、applicationId、rootDigest、endpoint、spki、signatureContract。最后一项包含匹配用途的 purpose、enrollmentFrame、profileFrame 和 currentFrame，须由独立服务发布方选定。首次请求时不能含 enrollmentDigest。内部对未签正文做的 SDK 输入检查不会生成受信摘要。

仅在程序成功退出且复核 HANDOFF.json 中四份文件摘要后，独立签发方可接收 request.bytes、unsigned-body.json、unsigned-review.json 和 application-link.json。SDK 的服务登记正文不包含设备账号，交接必须同时保留后者，独立复核 subjectOwner、原操作、公开绑定及相同登记高度，不能单凭审核摘要替换收件申请。工具从不提供决策、角色密钥或选择项。原 SDK 的 loadOriginalAuthSourceIssuanceService 必须选到一个已准入的 enrollment 签发方。其正常命令 scripts/ynx-auth-source-issue.mjs 无参数，并再次读取实际登记。当前空表不能签发，也不能运行本工具替代。中断时保留原件和原有尝试记录，不重新申请或重签。

## 历史查询

```sh
review run.mjs recover "$HISTORY_SHA256" "$PACKET" "$PLAN" "$PLAN_SHA256" "$LOOKUP" "$LOOKUP_SHA256"
```

LOOKUP 为独立审核的原件，包含 version 固定 YNX-WALLET-INTAKE-ENROLLMENT-READ/v1、原 planSHA256、原 linkSHA256 以及 enrollment 原件引用。只能读取确实保留的完整签署结果。缺失、摘要不匹配、只有正文或签名无效一律 UNKNOWN。历史读取不续期，不输出新申请，不赋予当前权限。原已签登记仍需后续对应的 profile、current 与撤销校验。

## 离线控制

在源码目录以普通用户使用已审核解包目录 B 的原 Node 运行。QA 为新的本人 0700 目录，TEST_APP 为指定安装测试包。仅生成公开测试输入的未签材料，不触碰钱包账户或收件记录。

```sh
umask 077
env -i HOME=/var/empty PATH=/usr/bin:/bin "$B/node" --no-addons --no-global-search-paths --disable-sigusr1 public-controls.mjs "$B/reader" "$TEST_APP" "$QA"
```
