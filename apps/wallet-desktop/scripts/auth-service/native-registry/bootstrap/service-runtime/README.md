# 钱包 macOS 身份服务独立装配

此内部审核包适用于隔离环境的 macOS arm64。默认安装和授权都关闭。压缩包只带程序、许可证、未登记的原联合服务和两个用途的源码差量。脚本不会创建目录用户、进入系统钥匙串、生成身份或批准交易。首次回环检查只在新的 0700 工作目录内创建该次 Gateway 自己的状态文件。不要从原用户目录迁入状态或向测试环境导入真实凭据。

## 复核及使用

从本目录执行。QA 指向原有独立构建目录。OUT 必须为全新的本人独占 0700 目录，所有路径均使用绝对真实路径。NODE 必须为已独立复核的 Node 26.7.0 arm64 / OpenSSL 3.6.4 版本。构建入口固定 Node、许可证、服务图和最终差量的原始摘要，不能直接更换一份近似构建。

```sh
umask 077
NODE="$QA/standalone-01/test/node"
run() {
  env -i HOME=/var/empty PATH=/usr/bin:/bin "$NODE" --no-addons --no-global-search-paths --disable-sigusr1 "$@"
}
run prepare.mjs "$QA/joint/release" "$QA/standalone-01/package/expanded/Payload" "$OUT/check"
NODE="$OUT/check/node"
(cd "$OUT/check" && run probe.mjs)
run split.mjs "$OUT/check/release" "$OUT/backends"
env -i HOME=/var/empty PATH=/usr/bin:/bin YNX_SERVICE_RUNTIME_TEST="$OUT/backends" "$NODE" --no-addons --no-global-search-paths --disable-sigusr1 --test runtime.test.mjs
/usr/bin/clang -Wall -Werror -fsyntax-only "$OUT/backends/device/profile.c" "$OUT/backends/device/current.c"
run pack.mjs "$OUT/check" "$OUT/backends" "$OUT/services-unregistered.tar.gz"
```

对已收到的归档，先核对独立传递的整包 SHA256。首版实测包为 b0940206ff6d97cf4b72e7290818242acd52f860ce4af28a51010451bfadbf26。再次打包的时间戳可能改变压缩包摘要。请使用该次实际审核值。在本人独占 0700 空目录解压并切到该目录。

```sh
env -i HOME=/var/empty PATH=/usr/bin:/bin ./node --no-addons --no-global-search-paths --disable-sigusr1 probe.mjs
env -i HOME=/var/empty PATH=/usr/bin:/bin ./node --no-addons --no-global-search-paths --disable-sigusr1 expand.mjs "$PWD/backends"
```

probe 使用服务图 12d9920c，启动两个独立的回环进程先后访问同一组新建的状态文件。原 SDK 的私有启动失败仍记录为 ORIGINAL_RUNTIME_NOT_CONFIGURED 和 shutdown_incomplete，实际子进程退出码 1。未提交、未使用的账户或会话不能从该结果推断。expand 在新目录复原两份受用途限制的服务，逐个校验完整文件图。未完成扩展的目录不能接着写入。不得把这些文件充当已部署或已登记的服务。

## 读取路径

普通 Wallet 的 Pair Gateway 单独保留。产品 wallet、ynx-wallet-macos-v1、com.ynxweb4.wallet.macos，权限 account:read。不得复用 ynx-developer-v1。Pair 的 current、revoke、配对、挑战和登录仍需真实注册的 admittedServiceEntries、原持久数据库与独立 Root V3 current reader。独立服务的 current 请求没有权限代替这些接口。原 Gateway 和下面的两台专用服务应由不同运行账户和独立状态目录持有。Pair Gateway 不得占用两个专用端口。

专用源服务只放行 GET /v1/auth-identity/source-current 查询。两个部署使用相同的产品登记和独立的服务表，每表只允许一个经审核的 current 记录。Final 只负责 device.registered-finalize，Device 只负责 device.current 和 device.http-proof。每个新图进入实际 V2 ProductSessionGatewayNodeHost，在建立原请求之前以及 HTTP 首写前检查当前角色、授权时间、签名档案摘要和独立路由。保留原 SDK 的请求持有、状态校验、断开、清理和撤销。原配对路由及开发者请求在专用服务均拒绝。专用入口限定如下。

| 主体 | 本机服务地址 | 基目录 | 角色 |
| --- | --- | --- | --- |
| Final | 127.0.0.1 端口 6439 | ServiceCustody | 原 profile/current |
| Device | 127.0.0.1 端口 6440 | DeviceCustody | 独立 profile/current |
| 两者共用的登记 Root | 无 HTTP | ServiceCustody/root | 每次仅一个获准的登记操作 |

所有基目录都位于 /Library/Application Support/YNX Wallet QA。原保管命令以受保护的服务身份启动原 host.mjs。Device 两个 C 文件的 UID/GID 候选分别为 484、485，独立服务名为 com.ynxweb4.wallet.qa.pq-device-role.v1。仅供审查，未检查这两个身份是否可分配。必须在安装机上排除所有用户、组、角色、目录服务冲突并单独核验最小权限、程序签名、路径、ACL、钥匙串访问控制。禁止以旧机器的 UID 或无主权限外盘作资格。原包内的三个角色安装方案不覆盖新增两个角色。空表候选不应运行保管命令或注册程序。

## 必须独立审核的原件

1. 按 delta/current-device/stage.mjs 和 scope.mjs 审核设备申请。普通 Wallet 必须具有实际登记的应用身份。两个用途的 Root 与 subject 必须为同高度相同账户原件。Device 的 sourceId 和 currentStatePath 与 Final 独立。新的 Root 登记调用复用原受保护 Root 密文与目录绑定，禁止另建或重封装。Device 使用全新版本 2 的独立保管批准，在原 use-sealed-pair 字段外必须绑定 targetPurpose 为 product-session-device-source-v4，enrollmentBodySHA256 为原请求正文摘要。旧版批准不能跨用途使用。原 enrollment 的签发批准、原唯一条目、四方链上身份、签名输入和目标用途仍由 SDK 逐项核验。仅在原 Root 的保管政策明确允许同一 Root 新用途时才可审查该版本。
2. 两个服务的 profile/current 必须各自独立审核。真实登记需绑定真实独立节点、原签名 profile、原审批与 current 状态。每个实例只有对应原用途的 profile，不能将两项塞进同一 SDK 表。安装选择由发行负责人另审，需固定重建后的整体摘要。不要更改未登记候选的清单冒充登记。
3. 实际独立 TLS 入口按 live.mjs 的 bindCurrentRoutesDATA 校验前置路由。由受控部署端将同一审核过的原始路线数据置于两个 current 基目录的 routes.json，并分别提供 route-review.json。后者为 SDK canonicalJSON，包含 version 取 YNX-WALLET-ROUTE-DECISION/v1，routesSHA256、endpointSPKI、serviceRole 为 final 或 device、decision。两文件均须 root 所有、0444、单硬链接、父目录不可被其他身份修改。审批及 SPKI 必须由独立来源确认。服务侧再验证原登记的单一签名档案、目标、SPKI、有效期与路由原件。审核失效后拒绝新请求并排空原请求，不能静默切换服务。
4. 每个 current host 必须拥有独立受保护的首份经批准 Gateway 状态及 product-session-v2 状态文件。严禁采用 probe 或测试产生的文件。原状态缺失时保持拒绝，不能推断为首次使用。实际 TLS、所有登记、受保护宿主路径、设备授权审批和双签转账均未由无权限检查验证。
