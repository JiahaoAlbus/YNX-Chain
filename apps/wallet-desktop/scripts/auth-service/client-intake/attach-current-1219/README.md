# 普通 Wallet 的同申请授权查询

此目录在上一版保留完成操作的网关上增加接收材料的核对。只处理 YNX 测试网普通 macOS 客户端。设备授权有效时返回的仍是 account:read 观察结果。注册、撤销、签名与交易批准各有独立条件。

## 正常流程

1. 网关启动时由原设备服务和原会话服务分别取得自己的真实实例。两者都已配置才加载固定目录的接收端。服务程序、原 SDK 与接收端的公开解析器按两份独立清单核对。未能取得接收端时，普通 Wallet 的当前查询不会沿用旧验证。
2. 现有 GET 先校验请求证明、原会话和登记，再由签发者消耗一次性随机数，确定原完成操作。服务按原登记摘要从受保护的 Client Current 目录只读持有 .json 和 .data。不接受 URL、请求正文、运行选项传来的替代文件或操作号。
3. 比对独立保留的收件与审核引用、设备、原申请、两把账户公钥以及完成操作。查询后再次核对记录、时限、当前服务、原会话和登记。失效、超时或关闭出错不返回有效结果。拒绝或暂时不可用都不能推断已撤销、付款失败或可重试。
4. 撤销的 POST 仍单独验证设备、原会话、本人管理批准和策略。即使 GET 的接收端不可用，也不会新增这道 GET 依赖。旧记录只在原服务内部核对，不给普通客户端一个可枚举的查询接口。

## 构建和独立检查

在本目录以普通用户执行。N 是已审核 Node 26.7.0 的绝对路径，WORK 是独立、归本人所有的 0700 目录。LINK 是 service-runtime/link 的原始组合，PARENT 是 request-current-1219 的原网关宿主，INBOX 为已核对的受理程序 reader。不要把线上角色、用户目录、数据库或私钥放在这些目录内。

    umask 077
    check_yank() {
      env -i HOME=/var/empty PATH=/usr/bin:/bin "$N" \
        --no-addons --no-global-search-paths --disable-sigusr1 "$@"
    }
    check_yank build.mjs "$PARENT/release" "$WORK/host"
    check_yank review.mjs "$LINK" "$WORK/host" "$WORK/review"
    check_yank attached.test.mjs "$WORK/host/release"
    check_yank ../request-current-1219/original.test.mjs "$INBOX" "$WORK/host/release" --assembled
    (cd "$WORK/host" && env -i HOME=/var/empty PATH=/usr/bin:/bin ./node --no-addons --no-global-search-paths --disable-sigusr1 probe.mjs)

复核生成的 pair-release.mjs 与 management-release.mjs 只接受同一批受保护原始输入。完整包复核沿用 client-scope/v4-service 的申请、文件摘要和两份独立源码原件，管理版本另需第三份独立管理授权源。申请的 gatewayDigest 必须是 347662ab729509dcebf74b3c0a0cd05fa46c92169050c85d7aa13c4661e33ba4。当前完整 release 摘要为 ecbd06a7b890493c2e6a93e6ef74da4da3725ff807f0fb1805bdac0e526aa9bf。前版的登记和证据不能直接迁移。

## 打包

    mkdir -m 700 "$WORK/host/revocation-audit-1219"
    cp ../revocation-audit-1219/README.md ../revocation-audit-1219/original.mjs ../revocation-audit-1219/original.test.mjs "$WORK/host/revocation-audit-1219/"
    check_yank archive.mjs "$WORK/host" "$WORK/unadmitted.tar.gz"

归档使用白名单和固定摘要，不含探测状态或服务原件。独立目录解包后复核运行时、两个清单和只读撤销核验程序。此处的探测只对未获准版本进行，要求缺少角色选择时明确拒绝。它不构成签发、审批、运行准入或安装证明。
