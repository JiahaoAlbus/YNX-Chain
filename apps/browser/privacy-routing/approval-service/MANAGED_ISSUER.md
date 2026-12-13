# macOS 在线决定密钥与受管批准服务

## 适用范围

本流程仅供原 A 发行负责人、已授权的本机管理员和独立复核者使用。操作对象是设备上的在线决定密钥与原版 `build-route-suite.py` 生成的完整安装包。独立复核私钥始终留在独立持有人处。本工具不能签署复核结果、授予测量范围、激活系统过滤、申请正式隐私资格或改变 XPC 信任锚。

本版完成管理工具离线编译、映像解析与无特权定向测试，未实际签发、安装或操作钥匙串。下述步骤需要受管 Mac 的正式签署与管理员验收。原受限副本及系统明确拒绝的动作均不得重试。只处理重新签署、经独立发行审查且具备授权的新制品。

## 预置与首次生成

### 原 A 在无特权的构建环境准备两个侧件

使用经审的相邻源码和绝对规范路径。`PRIVATE` 是当前构建用户独占的 0700 目录，每次 `--output` 指向全新子目录。第一步只准备管理工具，`MANAGER_SOURCE_SHA` 为原 A 独立核对的 `ManagedDecisionKey.swift` 文件摘要。

```sh
umask 077
side=(/usr/bin/python3 -I -B -S "$REVIEWED_TOOL/managed_sidecars.py")
"${side[@]}" prepare-manager --team "$TEAM" --source-sha256 "$MANAGER_SOURCE_SHA" \
  --output "$PRIVATE/manager-input"
```

保留签前目录原件及 `sidecar.json`。原 A 在独立副本上用同 Team 的 Developer ID Application 正式签署。管理工具的标识为 `com.ynxweb4.browser.routeapproval.managed-key`，稍后准备的复核程序使用 `com.ynxweb4.browser.routeapproval.evidence-intake`。两者均要求强化运行时和可信时间戳，不附加权限。不得复用 daemon 标识或运行签前程序。

每个角色单独收件。首轮 `ROLE=manager`，后续复核程序用 `ROLE=intake`。`INPUT_RECEIPT_SHA` 为相应签前 `sidecar.json` 的独立核准摘要，`SIGNED_BINARY` 和 `SIGNED_SHA` 由原 A 从正式渠道提供。

```sh
"${side[@]}" receive --team "$TEAM" --prepared "$PRIVATE/$ROLE-input" \
  --receipt-sha256 "$INPUT_RECEIPT_SHA" --signed "$SIGNED_BINARY" \
  --signed-sha256 "$SIGNED_SHA" --output "$PRIVATE/$ROLE-received"
```

收件工具核对签名、角色、完整文件摘要及同一 arm64 Mach-O 代码映像，保留签后文件和新 `sidecar.json`。`installed=false` 和 `notarizationChecked=false` 明示还需原 A 独立完成公证、系统准入与受管交付。失败保留现状，不改签前回执或借用其他角色。管理员只使用受保护目录内已逐份核验的 `managed_issuer.py`、`managed_scope_install.py` 和受信解释器，勿以管理员权限运行开发工作树中的副本。

### 受管设备首次生成

以下示例使用 zsh 或 bash。真实与有效用户、组均须为 0，使用已授权人员登录的本机交互式维护终端。工具不提权、不弹出钥匙串解锁框。每次写操作必须经操作者核对变更单、签后摘要和目标设备，再在终端输入工具要求的动作确认。命令中的值只使用独立发行渠道的公开输入。禁止在命令行、环境变量或日志传入私钥及口令。

```sh
umask 077
base='/Library/Application Support/YNX/RouteApproval'
managed="$base/managed"
key="$managed/ynx-managed-decision-key"
deploy=(/usr/bin/python3 -I -B -S "$REVIEWED_TOOL/managed_issuer.py")
"${deploy[@]}" prepare --idle-confirmed --authorize prepare
```

`prepare` 仅补齐缺失的固定目录。遇到既有不安全权限、链接、异常 ACL 或未知状态时保留现场。将核准的管理工具通过受管部署独占交付到 `$key`，root:wheel 0700。受管根目录及下级目录均为 root:wheel 0700，私有文件为单链接 0600。不要覆盖旧件。`TEAM` 为独立确认的苹果 Team 标识，`TOOL_SHA` 为该工具签后摘要。下面的短横线是位置参数，代表该步尚无制品输入。

```sh
"$key" inspect "$TEAM" "$TOOL_SHA" - - - -
"$key" create "$TEAM" "$TOOL_SHA" - - - -
```

首次生成必须确认目标 launchd 作业未装入，且没有现用或待绑定的同名项目。`create` 在本机以 CryptoKit 生成新的 Ed25519 在线密钥，将私钥原始 32 字节只写入 `/Library/Keychains/System.keychain`，服务为 `com.ynxweb4.browser.routeapproval`，临时账号为 `pending-decision-v1.<Team>`。临时 ACL 的自动解密应用列表必须显式为空。工具只查元数据和引用，不读取项目的秘密值。它仅导出原始 32 字节公钥到 `$managed/decision-<公钥SHA256>.pub`。项目中的公开元数据支持恢复本步骤的公钥文件。这个存储格式与现有 `ApprovalSource.sign` 一致，属于文件钥匙串通用密码项目，不提供硬件不可导出的保证。

Apple SDK 的 `Security.framework/Headers/SecAccess.h` 第 125–128 行规定，`SecAccessCreate` 传入 `NULL` 默认信任创建应用，显式空 `CFArray` 表示没有应用可免确认访问。工具禁用交互并回读名单，遇空指针或放宽授权即拒绝。此处不保证有权限的钥匙串管理员永远不能经确认访问。

将该公钥与其独立核准的 SHA-256 交原 A。独立复核公钥必须不同。`DECISION_SHA` 和 `REVIEW_SHA` 分别是两把原始公钥的摘要。发行方继续原流程，以 `build-approval.py --team-id`、`--decision-public-key`、`--decision-sha256`、`--review-public-key`、`--review-sha256`、`--build-number`、`--output` 构建。原 A 回到无特权构建环境准备第二个侧件。`APPROVAL_BUILD` 是这次构建的输出目录，`APPROVAL_BUILD_SHA` 是其 `build.json` 独立审核摘要。

```sh
"${side[@]}" prepare-intake --team "$TEAM" --approval-build "$APPROVAL_BUILD" \
  --build-sha256 "$APPROVAL_BUILD_SHA" --output "$PRIVATE/intake-input"
```

分别正式签署原 daemon 和同版 `evidence-intake`，按上文 `ROLE=intake` 收件。在原发行通道把 daemon 的签后 CDHash 与公钥绑定到 Browser 源码阶段和过滤扩展。核对两种角色及供应文件后由原 `build-route-suite.py` 完成正式安装包，不得生成临时替代 daemon 或转用开发证书。将审核通过的签后复核工具按 [阶段材料交接](MANAGED_SCOPE_INSTALL.md) 交付。不得将受管密钥项目、授权书或个人资料打入安装包。

## 部署与启动

原 A 给出同一次发行的 `installer.json`、`stage.json`、`binding.json` 和 `YNX-Browser-Routed.pkg`。四份原文件放在 `$managed/batches/<RECEIPT>`。目录权限 0700，文件权限 0600，均由 root:wheel 持有。`RECEIPT` 为独立审核的原始 `installer.json` 摘要。构建时的 `notarized=false` 只记录打包时间的状态。实际安装还要求相同字节的 PKG、Developer ID Installer Team、系统安装评估和公证均通过。后续处理如改变包的字节，必须由原发行者重新交付匹配材料，不得改写旧回执。

本命令安装整个正式套件，包括 Browser、过滤宿主、签名 daemon 和 launchd 配置。首次必须四个位置都不存在。升级必须提供上一正式版回执摘要，旧版签名、版本、服务文件与配置须一致，版本必须递增。未知或既有用户安装副本不覆盖。安装、启动、重启及计划轮换前，原负责人须确认相关窗口、子进程与会话已正常退出，没有未决写入，完成在途结果回查，并按各自原渠道退役有效范围和正式证据。工具检查固定槽位是否空出，不会为通过检查清除数据。

```sh
release=(--team "$TEAM" --receipt "$RECEIPT")
EXPECTED=absent
"${deploy[@]}" install "${release[@]}" --expect "$EXPECTED" --decision-sha256 "$DECISION_SHA" \
  --tool-sha256 "$TOOL_SHA" --idle-confirmed --authorize install
"${deploy[@]}" verify "${release[@]}"
```

`INSTALL_VERIFIED_JOB_DISABLED` 表明文件和任务禁用状态已回读。仅当同版 daemon、Team、签后公钥摘要和版本全部一致时，管理员再执行以下操作。`DAEMON_SHA` 为 daemon 签后完整 SHA-256，`BUILD` 为同一版本号。

```sh
binding=("$TEAM" "$TOOL_SHA" "$DECISION_SHA" "$DAEMON_SHA" "$REVIEW_SHA" "$BUILD")
"$key" bind "${binding[@]}"
"$key" verify "${binding[@]}"
"${deploy[@]}" start "${release[@]}" --tool-sha256 "$TOOL_SHA" --idle-confirmed --authorize start
```

`bind` 先以已验证的正式 daemon 替换临时项目的空自动解密列表并回读，仅在名单恰为该受信应用时才把原项目改名为 `decision-v1.<Team>`。它不复制私钥。系统钥匙串受信应用 ACL 按平台的代码签名规则匹配，独立于 Browser 和过滤器对指定发行版 CDHash 的校验。钥匙串 ACL 不能替代后两者。原 daemon 使用密钥时仍须将实际派生公钥与编译时绑定值比对。安装后的文件核对、ACL 回读和真实在线签名是不同结论。

`start` 仅从已禁用且未装入的状态启用受审 job，检查新进程签名及身份。服务启动成功只能证明进程存在。由授权持有人继续真实独立复核、原有 XPC、授权范围和过滤器实机验证。不得据此开放路由。

## 维护、轮换、撤销和恢复

以下命令各自需要独立的维护授权。重启用于保持已有签发绑定。计划轮换先收尾会话。发生未决事故时，可单独授权保护性停用该批准服务。它核对原回执、签名、作业配置与进程身份，不要求密钥、浏览器或过滤宿主仍完好，也不要求预先清空范围。不得据此干预其他服务。

```sh
"${deploy[@]}" restart "${release[@]}" --tool-sha256 "$TOOL_SHA" --idle-confirmed --authorize restart
"${deploy[@]}" stop "${release[@]}" --authorize stop
```

`restart` 要求同一授权发行配置的新签名进程且 PID 确认变更。`stop` 仅禁用和卸载精确服务，保留现用密钥。暂停后若已授权恢复，使用同一套件的 `verify` 和 `start`。撤销密钥必须先核实原服务已卸载，再执行下列命令。

```sh
"$key" retire "${binding[@]}"
"$key" inspect "$TEAM" "$TOOL_SHA" - - - -
```

`retire` 拒绝不匹配的公钥、签名或 ACL。它先撤下自动解密名单并回读，再把该项目移至带旧公钥摘要的 `retired-decision-v1.<Team>.<摘要>`，不删除旧项目。已退役密钥没有复活入口。轮换从全新 `create` 开始，使用新在线公钥重新发行，升级的 `EXPECTED` 必须为旧版回执摘要。所有旧密钥绑定的批准范围、测量资格和设备绑定都必须重新取得，不能改签或重放旧的 UNKNOWN。

写入结果不确定时保留首因及所有材料，不要重复执行。退出码 1 表示拒绝，2 表示结果未知。即使没有退出码，中断也按 UNKNOWN 处理。以下标记位于 `managed`，由工具按实际写入时段互斥处理。

- `issuer-transition.json`、`key-transition.json` 和任一路的 `<mode>-scope-transition.json` 未决时，暂停安装、启动、重启、`create`、`bind` 和 `publish`。服务与密钥未决阻止两路线新授权，单路范围未决阻止本路线新授权。成功事务另存历史，未决记录不自动清除。
- `issuer-paused.json` 是持久暂停。初次生成、安装、密钥变更和保护性停用均保持暂停。只有在其他未决已核清、密钥和发行件均匹配时，才可依次完成安装、绑定和 `start`。启动核实新进程后归档暂停标记。`restart` 不解除暂停。暂停文件本身不会停止已运行的服务，实际停用须核 `DISABLED_UNLOADED_KEY_UNCHANGED` 及原会话撤权结果。
- 未决记录不禁止 `status`、`verify` 或 `inspect` 读取，也不禁止核准的 `revoke`、`stop`、`retire`、`disarmPending`、`finishRetirement`。原身份、前像、权限和钥匙串写入前服务已卸载的要求保持不变。保护性操作各自留痕。若原槽位空闲，先预留本次未决记录，回读确认后归档。若已有未决记录，保留原件，不据此判旧事务成功。旧证据、审批范围、进程与过滤器须另行核对。

遇到残留，原管理员通过正常事件处理流程逐项查清安装器、实际文件、服务状态、钥匙串元数据和原始回执，未确认不得清理或重试。仅在原持有人独立确认确切部分状态并另行批准后，使用对应单项恢复入口。

- 公钥导出中断时，先 `inspect` 并单独核准待绑定摘要。仅在未决事务已由原管理员核清归档、公开文件确实缺失且临时项目仍无自动读取者时，使用 `"$key" publish "$TEAM" "$TOOL_SHA" "$DECISION_SHA" - - -`。原文件存在时拒绝覆盖。
- 绑定中断且已确认正式 daemon 已进入待绑定项目 ACL、现用账号仍空时，`"$key" disarmPending "${binding[@]}"` 只撤下该临时授权。它不会继续绑定或启动。
- 退役中断且现用项目的自动解密名单已经为空、退役槽不存在时，`"$key" finishRetirement "${binding[@]}"` 仅完成原项目的退役改名。

原服务依赖的 macOS 文件钥匙串接口已被标为弃用。若系统不支持此 ACL、无法完成查询或管理员权限被拒，则保留原状态和证据，不使用开放名单、导出、导入替换或其他入口。下列定向检查只做无特权解析、拒绝和编译器类型检查，不触发密钥生成或真实系统操作。

```sh
/usr/bin/python3 -I -B -S test_managed_issuer.py -v
/usr/bin/python3 -I -B -S test_managed_sidecars.py -v
/usr/bin/xcrun swiftc -typecheck -parse-as-library -j1 -swift-version 6 \
  -target arm64-apple-macosx15.0 -module-cache-path "$ISOLATED_WORK/cache" ManagedDecisionKey.swift
```
