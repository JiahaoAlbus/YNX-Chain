# Wallet 普通设备登记的 Final 签发目录

这个工具只生成独立复核人可审阅的候选目录。它不安装、不启动、不批准、不签发、不读取私钥。用途严格限定为 product-session-device-registered-finalization-source-v4，Wallet 的 macOS 应用标识为 com.ynxweb4.wallet.macos。它不为预览应用、Device、Provisioning、Query、交易或 Pay 授权。

## 本地空目录验收

从本目录以普通复核人身份运行。QA 指向 bootstrap/.qa 或审核方受保护的等字节目录，A 指向 build-nine/wallet-v4 的 10427 文件审核副本，也可用已核对的 intake 包内 reader。OUT 必须是新的绝对路径，父目录由当前用户独占，权限 0700。

    umask 077
    Q="$QA/standalone-01"
    N="$Q/test/node"
    JOINT="$QA/joint"
    CUSTODY="$QA/installer_02"
    review_final() {
      env -i HOME=/var/empty PATH=/usr/bin:/bin "$N" --no-addons --no-global-search-paths --disable-sigusr1 "$@"
    }
    review_final final.mjs prestage "$A" "$JOINT" "$CUSTODY" "$Q" "$OUT"
    review_final final.test.mjs

只允许 first-operator/plan.mjs 已列的两个包和 Node 26.7.0 arm64 / OpenSSL 3.6.4。生产复核时把 N 指向同一摘要的受保护程序。审核 SDK 9d50b939 只用于读原件。实际启动器取自保管包，摘要 99607afd，联合 SDK 摘要 12d9920c，连同其他文件共 10433 个，目录摘要 4e306d5c。prestage 输出没有 selection.json，不可用来签发。勿将 .qa 或生成目录纳入 Git、客户端或公开分发。

## 独立决定的输入

所有原件采用 SDK 受保护引用，含 path、device、inode、uid、gid、mode、bytes、sha256。完整文件必须为 root:wheel 0444，祖先由 root 保护，无替代写入 ACL、链接或别名。除 answer 外使用 SDK 规范 JSON 原字节，无尾换行。摘要经独立渠道提供。复核程序不接受环境指定的角色、用户提交的身份、自报签发批准或通用启动参数。

- firstRequest 引用 first-review.mjs 的三职责原申请。receipts 按 root、profile、current 分组，依次对应独立服务账号 481、482、483。每组含四个原文件引用。approval 指向该角色固定的 first-approval.json。answer 是首次保管程序原标准输出，必须保留一个末尾 LF。proposal 是同一角色在最初许可有效期内从 isolated-operator/original.mjs export 得到的完整公开提案，含密文引用。status 是同程序 recover 输出。不能用删减版 export-original.mjs 或缺少首次报告的目录替代。历史资料只证明原操作对应关系。
- selection 引用 commissioning/assemble.mjs --wallet-review 所用原 issuer 选择文件，含 version 为 1、sdkDigest 为完整 9d50b939 审阅图、mode 为 issuer 和原 request。按 commissioning/README.md 先由 issuer-request 生成审核原文，再由独立审批方对同一原文提供批准。Root 仅承担 enrollment，后续 profile 必须引用该次真实已签的 enrollment。request.action.roleKeys 必须逐字匹配该角色完整 proposal.refs。journalPath 固定为角色目录下 issuance/ 加原 body 的 SHA256。角色目录由 roleFor(uid) 给出。四个活跃且独立的链上 PQ 登记须同高度，所有公钥逐一匹配原首次提案和 subject，注册快照窗口最多 30 秒。
- custody 引用该角色固定的 use-approval.json，只接受 v1 的 use-sealed-pair，要求首次 plan 与实际原提案摘要匹配。它与首次保管决定、独立原文签发批准、服务版本决定相互独立，不传入密钥文件内容。
- DECISION 是受保护的独立服务版本决定原件。字段严格为 version、purpose、role、decision、sdkDigest、serviceDigest、firstRequest、receipts、selection、custody、notBeforeMs、expiresAtMs。version 为 YNX-WALLET-FINAL-ISSUER-RELEASE/v1，purpose 为上文的 Final，role 为 root 或 profile。只有负责该项决定的独立审批方可给出 approved。两项摘要分别为审核 SDK 和联合 release 的全长 SHA256。有效期最多一天，签发及保管仍各自受原有效期限制。工具不生成任何上述决定。

## 已有独立决定时的装配入口

    review_final final.mjs select "$A" "$JOINT" "$CUSTODY" "$Q" "$NEW_OUT" "$DECISION" "$INDEPENDENT_SHA256"

实时短窗口推荐使用 arm。由正常受保护的审核程序用管道作为标准输入启动以下命令，等标准错误输出 FINAL_AWAIT_INDEPENDENT_DIGEST_ONLY 后再发送原决定的 64 位小写 SHA256 和一个 LF 并关闭管道。标准输入只传摘要。不要用终端交互、文件即时自算摘要或客户端代替独立确认。

    review_final final.mjs arm "$A" "$JOINT" "$CUSTODY" "$Q" "$NEW_OUT" "$DECISION"

arm 在等待前完成原两包核对、完整目录复制和预校验，只留两个待选文件。收到摘要后必须通过原角色有效性、四主体登记和实际审批原文检查。只改新目录内的签发选择表及 sealed-release 的独立决定撤销检查，完整复核新目录。只有进程成功退出、UNINSTALLED.json 匹配且目录和批准另经受保护复核后才能交安装方。禁止用中断目录继续或覆盖既有安装。保留旧目录、第一份选择、FIRST-USE、所有已封存文件与原日志。

受保护安装由原责任方依首装投产规则单独审核交付。角色目录下 host.mjs、selection.json、release 由 root 保护，首启程序与 Node 保持原三项启动摘要。保管程序只以该角色固定目录下的 mac-keychain 无参入口运行，实际启动器会先核选择与保管原件，再走 R 冷取、bindSealedRole 和 scripts/ynx-auth-source-issue.mjs，仍会实时核对链上角色和高度。不得从终端直接调用发行脚本。需要原角色独占的 issuance 目录，禁止把不可确认的旧目录当作空目录初始化。高度推进、撤销或过期导致拒绝时，先查原记录，不重复签发。

返回丢失或签名后中断，保留 UNINSTALLED 的 marker、原 journalPath 和原凭据。由原角色用已审核的 retention/read.mjs 对同一既有目录只读核对 entered 和 v2 terminal。RETAINED_DATA 只代表原件可回读，后续须以实际签名和原登记复核。没有原件或冲突仍为 UNKNOWN，禁止再次创建或重签。当前未执行真实保管、部署、签发、冷取或联网验证。

## 受控拒绝复核

可用 prestage 的 UNINSTALLED.json 作为明确不合格的普通用户文件。仅用于离线反控，预期 FINAL_ADMIN_REQUIRED 和退出码 1。以下命令不启动服务。

    BAD="$OUT/UNINSTALLED.json"
    shasum -a 256 "$BAD" | cut -c1-64 | review_final final.mjs arm "$A" "$JOINT" "$CUSTODY" "$Q" "$STOPPED" "$BAD"
    review_final final.test.mjs "$OUT" "$STOPPED"
