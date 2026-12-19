# macOS Wallet 专用 V4 服务候选

本目录只负责隔离服务候选。它保留既有 Root、设备及账户登记、同一实际服务、实时撤销检查和原操作台账。它没有配置任何受信主体、不发布软件，也不会对用户账户或系统配置执行操作。独立审核以前，首次启动和冷启动均应拒绝服务。

## 构建和复核

在 service-runtime 目录运行下列命令。所有路径使用无符号链接的绝对路径，使用专属普通用户。输出父目录必须归该用户所有，权限为 0700，C、U 和 ARCHIVE 必须不存在。N 指向原独立 arm64 Node 26.7.0 + OpenSSL 3.6.4，旁边有两份许可文件。A 是 10427 文件的 Wallet review，G 是 10428 文件的 Gateway 树，R 是含 10430 文件 SDK 的未登记联合发行树。R 的 SDK 和整树摘要固定于 ../pins.mjs。C、U、ARCHIVE 都不在输入目录或工作树下。

```sh
umask 077
reviewNode() { env -i HOME=/var/empty PATH=/usr/bin:/bin "$N" --no-addons --no-global-search-paths --disable-sigusr1 "$@"; }
reviewNode link/assemble.mjs "$A" "$G" "$R" "$C"
reviewNode link/revocation.test.mjs "$C" "$R/packages/wallet-auth"
reviewNode link/standalone.mjs "$C" "$U"
reviewNode link/archive.mjs "$U" "$C" "$ARCHIVE"
```

输出 C/UNADMITTED.json 含九个文件的前后摘要。新 SDK 必须是 10433 个文件、SHA-256 768846335651f6f089204e4e51804948b6ead72606c8b3ba4e7af4a0de0c7e13。整体发行树是 10436 个文件、SHA-256 049ddcdae64ae8cca8a4be3ceee55fcfc37e161748e1b22205bb4f25392cb7f4。SDK 仍未授权，旧服务审核结果不会继承。这里只归档新服务和离线审核工具。原 Device 和 Final 两个独立发行实例的旧摘要必须单独核实，不能复用为本图的登记。

对照交付摘要后，在空的 0700 目录解包并从解包目录运行以下命令。仅使用回环地址及新建状态目录，独立主机没有开发服务器、全局模块、附加模块加载或启动其他服务。probe.mjs 两次启动同一个隔离服务，核对未授权拒绝、停止时的原有启动失败和响应一致性。其外层成功仅指拒绝状态符合预期，原 Gateway 仍因 ORIGINAL_RUNTIME_NOT_CONFIGURED 退出 1。

```sh
/usr/bin/tar --no-xattrs -xzf "$ARCHIVE"
env -i HOME=/var/empty PATH=/usr/bin:/bin "$PWD/node" --no-addons --no-global-search-paths --disable-sigusr1 "$PWD/probe.mjs"
```

## 受控审核

原 client-scope/v4-service/pair-release.mjs 保留不变。C/joint-release.mjs 仅用于 R，C/pair-release.mjs 仅用于 C/release。它们保留当前两项受保护审核。C/management-release.mjs 使用第三项独立授权审核，不会更改原有两项的职责。每一路均验证当前客户端、SDK、两个原目录组件、原 current 读取器、签署 profile 和四角色同高度登记、Root、合法节点及有限期限。旧 developer 或 V2 不可替代。原申请来自已授权审核方按本机保护规则交付的 canonical JSON 及单独固定的 SHA-256。工具不会创建该信任。无原件时返回 WALLET_PAIR_INDEPENDENT_INPUT_REQUIRED。

```sh
reviewNode "$C/management-release.mjs" "$A" "$C/release" "$REQUEST" "$REQUEST_SHA256" "$NEW_PROPOSAL"
reviewNode "$C/management-release.mjs" "$A" "$C/release" "$REQUEST" "$REQUEST_SHA256" --verify "$SERVICE_SHA256=$SERVICE" "$READER_SHA256=$READER" "$MANAGEMENT_SHA256=$MANAGEMENT"
```

原请求格式取现有 pair-release 的 checkRequest 和 validate，gatewayDigest 固定为对应候选。服务、读取器、单会话撤销三项原件均需在受保护的不同路径，由实际发布审核方独立核准。工具在同一持有窗口内重验文件、受签 profile、登记和 Root 的有效状态。只生成供逐字节审核的候选或核对已审核原件，不将候选写入运行目录。即使三份完全匹配，完整不可变发行图、发行授权和新运行实例仍需另由原责任链完成。

## 撤销和冷查

- 仅限 com.ynxweb4.wallet.macos、精确原 session、同账户和同一 operation，不能全局注销，也不授权交易。撤销提议域为 WALLET-V4-SESSION-REVOKE，须独立审核后才可启用。
- 由应用保护的原操作和已登记会话形成 selection。wallet-management-target.mjs 的 walletManagementHTTPInputDATA 准备原 POST 的 E5 消息。现有 GET 签署流程仍只读。只有独立准入的设备 POST 签署者才可签出原 HTTP header。
- wallet-revocation.mjs 的 prepareRevocationDATA(selection, proofHeader, atMs) 校验原设备证明并返回账户签署所需的 purpose、owner、networkId、pkA、pkB、message 与 messageSHA256。消息绑定原会话、设备证明、原请求、账户公钥和 operation。由实际账户签署器单独审阅该用途，不能复用 PRODUCT-SESSION-APPROVAL。inspectRevocationDATA(selection, proofHeader, memberBytes, atMs) 按原有 N=1 双签规则校验后输出管理头名称和值。这些接口不会签名或批准。
- 服务原 POST /v4/product-sessions/revoke 同时核验原设备证明、当前会话、耐久防重、受审管理策略及当前账户双签，写入前再次核原会话和实时政策。独立撤销指令、GET、普通会话、本地笔记均不能发起写入。仅单会话可变更，同一事务内检查活动状态、归属及期限。
- 私有 wallet-revocation-lookup.mjs 的 auditOriginalWalletRevocation 需要原已准入的 owner 与仍有效的独立保护上下文。只能在原资格窗口内查询原操作。过期、撤销后失去原身份或缺少审计材料时保持 UNKNOWN。没有增加匿名查询或复用已撤销会话。设备 POST 和账户撤销签署器、独立发行选择与真实注册均尚未验证，禁止据此宣称真实撤销成功。
