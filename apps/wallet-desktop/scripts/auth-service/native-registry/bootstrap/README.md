# Wallet 设备登记服务的密文保管候选

这是专用于 macOS 测试环境的未准入后继。它只处理登记根角色、档案签发角色和当前授权角色。用户设备持有第四个角色 subject 的密钥。服务只收该设备核准的公钥提案，不能代用户生成、批准或提交交易。这里没有测试根、示例审批、默认授权或已登记账户。

## 构建与无权限检查

使用 Node 26.7.0 和 OpenSSL 3.6.4。输入为 client-scope/compose.mjs 生成的同版 Wallet graph，摘要以 9d50b939 开头。输出必须在自己拥有的 0700 空目录下，路径不能有别名。没有安装和启动命令。示例 891 只用于编译控制，不是分配的服务账号。

    node --no-addons stage.mjs "$WALLET_GRAPH" "$OUT/review"
    node --no-addons test.mjs "$OUT/review"
    node --no-addons broker.mjs profile 891 891 "$OUT/probe.c"
    clang -Werror -Wall -Wextra -fsyntax-only "$OUT/probe.c"
    clang -DPUBLIC_ROLE_TRANSPORT_CONTROL -Werror -Wall -Wextra "$OUT/probe.c" -framework Security -framework CoreFoundation -o "$OUT/public"
    node --no-addons transport.test.mjs "$OUT/public"

测试首进程用 SDK 两个 Native 算法生成一次性无权威密钥，第二进程用原文件校验器和同一临时包裹密钥取回原件。测试父进程通过匿名管道提供该随机测试包裹密钥，结束后丢弃。仅传输控制程序以每次启动的随机数检查跨进程密封交接。它没有系统钥匙串代码。两个控制都不证明钥匙串已部署或设备已登记。

stage.mjs 核过原适配器、登记表、Native 日志插件及 SDK 全量文件摘要。其输出只含 SDK 评审差量的完整源码树和 UNADMITTED.json。不会继承父图的准入、加载原插件、替代行政选择表或启动服务。保留原 issuance/current 开启之前的角色校验、原请求与独立审批、当前性、原日志与关闭语义。密文导入不接受明文回退。实际运行不接受临时测试包裹密钥、任意解密目标或请求所带的签发权限。

## 独立保管方的部署条件

每角色分别分配专用非登录 UID 和 GID。该身份不得与应用、审核者、其他角色或终端用户共享。独立运维方必须核对角色归属、进程、目录 ACL、机器、受保护的 Node 动态依赖、系统钥匙串策略及隔离要求。程序不申请提权，不调整系统 ACL。若要求硬件密钥不可导出，这份系统钥匙串软件保管方案不满足该硬件条件，不能启用。不要在开发者机器或用户登录钥匙串运行。

1. 用 `node --no-addons broker.mjs ROLE UID GID OUT.c` 为具体服务生成固定代码。ROLE 只允许 root、profile、current。由保管方在受控构建机编译并按实际要求签署，不加 PUBLIC_ROLE_TRANSPORT_CONTROL。批准后的服务路径固定为 `/Library/Application Support/YNX Wallet QA/ServiceCustody/ROLE`。所有上级目录须由系统管理员所有且组和其他用户不可写。应用不得具有安装写权、此启动器的执行权或服务进程调试权。
2. 根管理员安装 `mac-keychain` 0500、`node` 0555、`host.mjs` 0444 和 `launch.sha256` 0400。最后一个文件依次写入前三个最终文件的 SHA256 小写十六进制，每行末尾 LF。根管理员另行审核安装 `selection.json` 0444 和 `release/`。release 中只部署核验后的 packages/wallet-auth 及经审准的 apps/wallet-desktop/native/ 所需日志插件。文件由 root 所有且单链接，0444 或 0555。目录不得让普通用户写入。releaseDigest 使用 commissioning/stage.mjs 的 inventory(release).digest 覆盖最终整棵树。不要将空选择表、未准入图或既往发布部件用于实际运行。
3. `selection.json` 为无多余空白、无末尾换行的 JSON。精确字段 version=1、role、serviceUid、serviceGid、releaseDigest、action、approval。approval 为受独立管理员审核后用原 `protected-inputs.mjs` 的 ref() 读取的精确引用，文件在管理员目录中，属 root、0444、单链接。审核原件必须用原 canonical() 编码，不可由钱包自填。精确字段 version=1、action、plan、approved、notBeforeMs、expiresAtMs、emptyDirectoryCTimeNs、proposalSHA256。审批窗口最多 24 小时，撤销须撤下该原件并停用受管服务。原 SDK 另需独立审批签发的具体原文，操作密钥的许可不能代替签发审批。
4. plan 精确字段 schema=ynx-wallet-role/v1、networkId、purpose、role、owner、keyVersion、operation、directory。固定网络和用途以 sealed-material.mjs 为准。原 0x 账号和登记版本十进制字符串都需来自真实选定角色。operation 是稳定的非零 32 字节小写十六进制标识。directory 是专属 0700 数据目录的 path、device、inode、uid、gid、mode，由 identity(lstatSync(path)) 加 path 得到。每个角色只允许独立目录与系统钥匙串项目。
5. 第一次行政动作 seal-first-pair 需要空目录的原 ctimeNs 十进制字符串和 null 的 proposalSHA256。受控启动器使用固定子进程，清空外部环境，降至专用服务身份。子进程先核对原审批和完整安装树，之后才请求首次创建。父进程以不可覆盖的 FIRST-USE 文件记录首次尝试，只在系统钥匙串无对应项目时生成 AES256 包裹密钥。它只向固定子进程的临时 RSA-OAEP 公钥提供密文。Node 以仅加密的 CryptoKey 接收，生成 ML-DSA-87 与 SLH-DSA-SHA2-256f 双钥，仅写 intent.json、A.sealed、B.sealed、proposal.json。原始 DER 在保管进程短时出现，使用后清零，不能宣称硬件不可导出或能清除所有运行时副本。
6. 任何部分失败、凭据丢失或状态异常都保留现场。只通过 inspectOriginal(plan) 核对原候选，不重新申请或清除 FIRST-USE。三个公开 proposal.participant 和设备自身公开三元组交给 native-registry/prepare.mjs，仍需四个不同的已登记授权、同高度校验及独立受信节点。原件的 refs 保持原 SDK 的 A、B 文件格式，交给发行选择中对应的 roleKeys 或 currentKeys。
7. 新行政动作 use-sealed-pair 绑定完全相同的 plan、null 的 emptyDirectoryCTimeNs 和所选原 proposal.json 的 SHA256。受保护服务只允许原系统钥匙串项目冷读，以仅解密句柄接收。root 与 profile 使用 SDK 的 ynx-auth-source-issue.mjs，必须另有原计划和获独立批准的 SDK 行政选择。current 使用 ynx-wallet-gatewayd.mjs，要求已有原 state/gateway.json 及其 .product-session-v2 文件，均为服务身份的 0600，目录 0700。运行时必须采用适配的同版现行配置，不要初始化空历史。操作员不得在已有端口或已有服务工作时重复启动。

这份方案不保护恶意系统管理员、被攻破的特权主机或整机回滚。原始发布者 Ed25519 密钥、用户设备身份、四角色登记、Node 运行映像准入和独立授权均保持各自边界。
