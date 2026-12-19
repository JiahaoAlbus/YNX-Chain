# 普通 macOS Wallet 首次映像的离线发行入口

只接受 com.ynxweb4.wallet.macos、product-session-device-registered-finalization-source-v4、nativeChainId 6423。仅限原独立发行负责人使用。开发者与客户端不能自行决定准入。本工具从不创建身份、设备、密钥、独立审批、角色登记、系统目录或受信记录。默认原工具空选择仍退出 65。不要将审核目录、原件引用或生成物送入仓库或应用。

## 1. 提前完成慢步骤

在当前目录使用受审 Node 26.7.0 arm64 / OpenSSL 3.6.4，程序 SHA256 为 af2ae32b3a2d58e945a6d7620ee1af5f89826211ffa842c10afacd88a5bf6ffd。SDK9 指向已核 build-nine/wallet-v4 的完整副本。OWNER 是新绝对路径，父目录须为独立发行操作者专属 0700。操作者为普通账户，不由钱包进程兼任。授权原件交由另一个独立行政权限域管理。不同进程或 UID 本身不能证明职责独立，实际组织、系统权限和工具版本仍须逐一确认。

    umask 077
    inspect_image() {
      env -i HOME=/var/empty PATH=/usr/bin:/bin "$N" --no-addons --no-global-search-paths --disable-sigusr1 "$@"
    }
    inspect_image prepare.mjs "$SDK9" "$OWNER"
    inspect_image owner.test.mjs "$SDK9" "$OWNER"

原始输入是 84d489866a37f7bb22a2d378ff001e4ac252d33d，tree 37ff6b11bd3902acd72a0f3db225badd4d244d44，10425 个文件。配方提交 260b300bf6837aea8fbf91eb66895b75768b875e，tree aea401347492f3a224a40411e40c469a867d299a。sourceCommit 与 sourceTree 标注该配方，不能单凭该提交下的 packages/wallet-auth 还原完整依赖。需保留原始输入，核对 auth-service/delta、retention/stage.mjs、client-scope/{compose,candidate}.mjs 的生成差量。SDK9 共改六项、增两项，完整目录 10427 文件，逐项 [相对路径,长度,SHA256] 在每层按文件名排序递归求摘要，必须为 9d50b939c79c448903c2389a700bf16b13020e9ca851d75a2944ca4297dc30a6。每个目标的绝对 prefix 不同，所以 PREFIX-REVIEW.json 另有文件摘要。

prepare 先运行空选择的原 commission.mjs 验证默认拒绝，再生成 OWNER-INPUT.json、PREFIX-REVIEW.json、空的 output 和 tools/packages/wallet-auth。只从工具副本中预留 release-selected-inputs.mjs 的位置。工具副本其余 10426 文件逐个核对，原源目录不动。发行方须独立核对配方、依赖、实际角色与用户设备，原件管理员将审核过的 PREFIX-REVIEW.json 原字节作为受保护原件。不得将操作者的副本直接当作受保护的 prefixInventory。

## 2. 受保护原件

独立管理员从受信渠道公开经过审核的原件，文件为 root:wheel 0444、单链接、无额外写入 ACL、祖先由 root 保护。以下两个阶段分别使用其独立提供的 64 位小写 SHA256，以单个 LF 和 EOF 结束的管道发送。程序只在固定的 /Library/Application Support/YNX Wallet QA/ClientRelease/Final/ 下寻找与摘要同名、扩展名为 .json 的规范 JSON 文件。摘要不由本端从同目录自取，环境变量和命令行不能提供选择内容。外部流程负责保护该管道并履行实际审阅。引用遵循原 SDK protected-inputs.mjs 的 path、device、inode、uid、gid、mode、bytes、sha256。路径所在主机、设备号和 inode 都须实际对应。源材料须在操作前准备，不能靠临时伪造、换新授权或迁移回执满足。

### 审阅源文本

如果原发行者已经有独立审阅的完整源码全文，可直接进入下一节。否则由独立发行者先提出候选，使用该阶段自己的申请引用与同高度登记。命令的标准输入必须由独立交付渠道连接。

    inspect_image proposal.mjs "$SDK9" "$FRESH_PROPOSAL_DIR"

收到 OWNER_AWAIT_REVIEW_REQUEST_DIGEST_ONLY 后交付申请摘要。申请字段为 version、purpose、origin、registryDigest、operatorUid、entry、rootOriginal、enrollmentOriginal、registrations、registrationWindow、recordLocation。version 为 YNX-WALLET-CLIENT-SOURCE-REVIEW/v1，purpose 为上述 Final，origin、registryDigest 和 operatorUid 严格对应 OWNER-INPUT 的已复核值。entry 只含 recordPath、node、policy、sourceId、instanceId，包身份、链、正式服务端点、SPKI、Root 和 enrollment 原哈希按 client-record/install.mjs 核验。禁止把 profile、构建后映像或自身清单哈希塞入此处。不得以未备案的节点自报值充作基础信任。

registrations 分别引用 root、profile、current、subject 同一高度、激活且独立的四份登记原文。registrationWindow 只含 notBeforeMs、expiresAtMs，最多 30000 毫秒。recordLocation 包含 path、parentIdentity、expected，首次安装仅接受 expected 为空值且该受保护位置实际不存在。rootOriginal 和 enrollmentOriginal 分别引用受信根及经原双签的登记原文。工具调用原 SDK 核验注册与签名，生成 REVIEW-ONLY.txt 及摘要。独立审核人需要复核全文，将其原字节置入受保护目录，再给出 reviewedSource 引用。这个过程不批准、安装或调用候选源码。

### 最终构建决定

    inspect_image release.mjs "$SDK9" "$OWNER"

程序先预热。收到 OWNER_AWAIT_SEPARATE_DIGEST_ONLY 后由独立渠道交付本次决定摘要。受保护决定只含 version、decision、purpose、origin、registryDigest、operatorUid、notBeforeMs、expiresAtMs、input。version 为 YNX-WALLET-REVIEWED-RUNTIME-IMAGE/v1。只有真实独立批准才允许 decision 为 approved，决定最长一天。input 严格遵守原 emit-reviewed-source.mjs 的 11 个字段。

- sourceRoot、outputParent、outputParentIdentity 必须与预审实际值一致。
- prefixInventory、reviewedSource、rootOriginal、enrollmentOriginal 是已核过的四份受保护文件引用。
- registrations、registrationWindow、recordLocation 与上文约束相同。快照须保持新鲜，首次审阅不延长效期。
- candidateLeaf 必须是 runtime-image-reviewed- 加 8 至 96 位字母、数字或短横线。

只有全部通过后，才会在工具副本一次写入静态单条 literal，调用原零参数 commission.mjs。原 SDK、产物的发行工具表保持空。候选目录为 output 下指定叶，PREBUILD_SOURCE.json 记录真正的输入与单文件替换，COMPLETE.json 记录原工具输出。收到任一文件均不得视为准入。须确认程序成功返回、OWNER-RETURN.json 的原摘要匹配，并由独立审核者再次复核。失败或过期时保留现场，禁止使用残留文件或尝试覆盖已写入目录。

## 3. 在同一次核验中消费

release.mjs 导出的 warm(stage,owner) 必须在实时窗口前调用，返回单次使用的上下文。withVerifiedSource(ctx,owner,digest,callback) 在同一窗口调用原工具并复核。callback 收到 plan、receipt、reviewedSource（Buffer）、rootRaw、enrollmentRaw（字符串）和 current()。在每个异步边界后调用 current()，异常时放弃使用。回调只做短的只读核对，不能安装、重编译、批准、改写候选或触发新请求。回调离开时撤销本次读取，整个目录和原件均须复核，全部关闭成功后返回 {result,value}。value 为回调的返回值，只是被复核的数据。

本阶段不产生客户端签发、Native 身份或付款权。后续仍需原 SDK 构建及清单再生、匹配的 Native 组件、原发行者实际映像签署、受保护四件记录和当前状态核验。空输入反控只覆盖拒绝行为，不能证明真实有效窗口内的完成时间或批准成功。
