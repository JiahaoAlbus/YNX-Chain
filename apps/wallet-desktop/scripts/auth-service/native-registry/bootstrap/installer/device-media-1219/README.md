# Wallet Device 专属追加介质

只用于 macOS arm64 隔离测试版普通 Wallet 的首次托管审查。沿用 Final 受审母版的 Node 与原始 10433 个发布文件。增量替换 4 个文件、增加 2 个文件，并带上 Device 的 host.mjs、profile.c、current.c、独立公开原件导出程序 original.mjs 和原 UNREGISTERED.json。11 项共 158522 字节，不含描述文件。恢复后 10435 项 release 对应 isolated-operator/device.mjs 的原 plan，不能用联合网关的 10436 项图代替。

|核对对象|SHA-256|
|---|---|
|母版 MEDIA.json|060c94dbf24f6b5f0ddbeae812aced3f5fc42de9b917a332eb5938b225f8fd8b|
|增量 DEVICE-MEDIA.json|85f56d91929a505df610c55dea344ac89bcea945083c92b85db33b3af7d84a11|
|原 UNREGISTERED.json|a5336c17f51039311c4601c28afd95c1f6e1b371bdb000acdefa525d252ea2e0|
|Device release|ed7c601f3b5674219f1ef1b466e5d01523764baa2ab3a75a31a7b1768b4b0844|
|Device host.mjs|b871d5fdaee141410b203f79f48a0eb7139cebd4940d318fbe5356c979f175e2|

## 普通用户离线验证

从本目录运行。QA 是 bootstrap/.qa 的原绝对路径。BASE 指向 first-media-1219 生成的母版根，内含 MEDIA.json 与 base。DELTA、OUT 由复核人指定为两个尚不存在的绝对路径，父目录均须为本人 0700 私有目录。完整输入、输出须位于尊重属主权限的本地 APFS。不得在系统目录或真实服务目录运行。仅从受信来源读取审核代码及同摘要 26.7.0 Node，不运行介质文件。

    umask 077
    device_review() {
      env -i HOME=/var/empty PATH=/usr/bin:/bin "$QA/standalone-01/test/node" \
        --no-addons --no-global-search-paths --disable-sigusr1 "$@"
    }
    device_review media.mjs build "$BASE" "$QA/purpose-02" "$DELTA"
    device_review media.mjs verify "$BASE" "$DELTA"
    device_review media.mjs restore "$BASE" "$DELTA" "$OUT"
    device_review media.mjs readback "$BASE" "$OUT"
    device_review ../isolated-operator/device.mjs plan "$OUT"
    device_review media.test.mjs "$BASE" "$DELTA" "$OUT"

第一步只在原审查源码树运行，复用相邻原 plan。接收方已有增量则从 verify 开始。verify 在内存中重算完整目标图。restore 要求母版与输出同卷，仅借助已有 /usr/bin/python3 调用 Darwin 文件系统的 clonefile 和 statfs，逐个克隆 10429 个不变普通文件，禁止硬链接及不支持克隆时退回全量复制。原图和增量均保持只读。readback 另核还原目录内的全部文件和 Device 子树摘要。空目录、额外文件、可执行的介质文件、重复输出或摘要不符一律拒绝。失败时保留现场，不续写旧目录。

## 仍需独立交付

- profile 484 与 current 485 的候选 C 源码均来自原 split，分别绑定 DeviceCustody 的独立目录和钥匙串名称。二者均缺独立审查、签署和绑定的最终 mac-keychain 程序，不能把源码摘要当作 brokerSHA256，不能借用 Final 程序。
- Root 481 保留原 Final 目录和原封存状态。新增用途须履行单独 V2 原审批和同一原登记主体的授权，不能在此复制 Root 或复用首用决定。482、483 不属于本增量。
- 不随包提供角色账户、密钥、审批、启动摘要、选择表、网关状态或任何可用授权。后续需原责任方按 isolated-operator/README.md 审核五角色分离、受保护原件和未决结果。任何匹配结果均不证明托管、签发、安装、应用身份或交易权限。
