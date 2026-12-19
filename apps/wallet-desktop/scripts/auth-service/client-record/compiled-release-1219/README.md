# 普通 Wallet 客户端的登记编译输入

只处理隔离测试环境中已受保护的普通 Wallet 登记。服务用的开发者登记、实验应用和已过期的结果都不能用于启用钱包。工具不会签名、安装或改动任何账户。输出的头文件和原始登记资料必须留在受控构建位置。

## 先在签发窗口之外完成

使用 ../sdk-provenance-1219/README.md 中的 N、PREFIX、SIX 和 NINE。RESOURCES 指向含 apps/wallet-desktop 与 packages/wallet-auth 的未选中资源根。NODE_OUT 的父目录须由当前非特权操作者独占，权限 0700。所有路径使用绝对真实路径。

    umask 077
    python3 -B runtime.py make "$N" "$NINE/packages/wallet-auth" "$NODE_OUT"
    python3 -B runtime.py verify "$N" "$NINE/packages/wallet-auth" "$NODE_OUT"
    review_wallet_inputs() {
      env -i HOME=/var/empty PATH=/usr/bin:/bin "$N" --no-addons --no-global-search-paths --disable-sigusr1 row.mjs "$PREFIX" "$SIX" "$NINE" "$RESOURCES" "$NODE_OUT/node" "$@"
    }
    review_wallet_inputs </dev/null

make 只用于尚不存在的目录。已有产物仅执行 verify。客户端校验程序的运行文件受 134217728 字节限制。工具复核原始 Node、原生读取逻辑和固定编译工具，核对精简版与已审版本的二进制摘要。服务运行文件保持原样。检查 SDK 原始目录、两次变更、运行清单、客户端验证器、最终确认模块与原始空选择后，正常返回 PREPARED_NO_RELEASE。任何一个输入改变都需按原流程重新核对。

## 只在受保护的发布责任方已完成独立复核后执行

按 ../selection-owner-1219 准备单次工作目录 OWNER。输出 OUT 必须为新的独占目录。发布责任方通过独立管道连接标准输入。调用 review_wallet_inputs "$OWNER" "$OUT"。收到 CLIENT_WAITING_FOR_REVIEWED_DIGEST_ONLY 后，从该管道传入本次获批原决定的 64 位小写十六进制摘要与一个换行并关闭管道。摘要只用于定位，不能替代登记。不得使用命令行传入决定文件、应用提供的决定或任意地址。

只消费 /Library/Application Support/YNX Wallet QA/ClientRelease/Final 内的原输入。必须一直持有原角色、授权、设备和运行来源。核对原操作关闭结果、两次原配置测量及书面回执一致后才可输出。超时、未获授权、原件缺失或确认不明时保留原目录和操作，先查询原结果。不可自动重建或补签。只消耗了一部分的目录不能用于编译。

仅当 REVIEW-INPUTS.json 完成写入且回执核对通过才可由构建方提取各 leaf。scope 为 resources 的字段按其 path 安装。WalletFinalization.inc 仅作私有编译输入，不随应用分发。目标是 /Applications/YNX Wallet.app/Contents/Resources。后续仍须验证实际插件、安装位置、应用完整性、设备和当前授权。历史回执不能直接批准交易。
