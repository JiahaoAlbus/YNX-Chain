# 隔离 Wallet 的五个保管角色

## 谁先做什么

本人只需先决定隔离测试主机、测试账户和实际保管人，指定由谁独立审查安装、首次生成以及后续每次用途。不得向本工具提供密码、私钥或解锁材料。用户可以亲审业务范围、公开摘要和候选配置。管理员负责主机和系统钥匙串授权，登记和签发仍由各个原责任方完成。五个 UID 不能证明存在五个独立决策人，程序也不能凭本人亲审将自己登记为签发者。若职责独立性和实际承接人尚未确定，停在公开布局核对，不进行首次写入。

| 部署目录，均在 /Library/Application Support/YNX Wallet QA 下 | UID 与 GID | 候选名称 | 限制 |
| --- | --- | --- | --- |
| ServiceCustody/root | 481 | _ynxwroot | 唯一原 Root，原 Final 用途不变。Device 只能经单独 V2 决策复用原密文 |
| ServiceCustody/profile | 482 | _ynxwprofile | Final 专有 |
| ServiceCustody/current | 483 | _ynxwcurrent | Final，127.0.0.1 端口 6439 |
| DeviceCustody/profile | 484 | _ynxwdprofile | Device 专有 |
| DeviceCustody/current | 485 | _ynxwdcurrent | Device，127.0.0.1 端口 6440 |

后两个名称为本工具的候选，原 split.mjs 只指定数字。须经管理员确认，不能覆盖已有用户或换用开发人员身份。普通 Wallet、接收服务、Pair Gateway、交易 profile 服务均不得复用这五个主体。两个 current 不能共用状态、首份数据库、服务表或路由。两种 Root 选择都使用 ServiceCustody/root 下同一 host.mjs、selection.json、release、use-approval.json 和启动摘要。原审批管理人须在前一操作及其原结果核清、原进程退出后，另行审核整组切换。禁止并行覆盖、复制 Root、清理 FIRST-USE 或重发未知操作。联合网关 link/ 的 10436 文件图也不替代此处的 10435 文件 Device 图。

## 只读操作入口

在本目录运行。QA 指向 bootstrap/.qa 或相同来源独立保全的审核材料。R 是 service-runtime/split.mjs 的完整产物，含 UNREGISTERED.json。NODE 指向原受审阅独立运行程序。开发机的未安装副本仅适用于公开对照。正式使用前需管理员审核实际签署版本与保护策略，字节变更时复核对应版本的输入，不能继承本图资格。

```sh
NODE="$QA/standalone-01/test/node"
R="$QA/purpose-02"
wallet_review() {
  env -i HOME=/var/empty PATH=/usr/bin:/bin "$NODE" --no-addons --no-global-search-paths --disable-sigusr1 "$@"
}
wallet_review directory.mjs
wallet_review device.mjs plan "$R"
wallet_review --test operator.test.mjs
```

目录检查复用 first-operator 的原三角色，另核本机目录及缓存中的两组数字、名称、主组、附属组、登录隔离、别名和十个 GeneratedUID。只允许完整本地搜索策略。缺少 FIRST-USE 仍为 UNKNOWN。plan 核对原 Device 两份保管源码、启动器及完整未登记 SDK 树。它不签署、构建、启动或安装任何程序。

## Device 首次部署核对

481–483 沿原 first-operator/README.md 流程。原三角色申请、审批、目录和信任关系不改。以下命令只处理另两个角色。每份输入为独立来源固定的 SDK 规范 JSON，无换行，路径为绝对路径，不得为符号链接，摘要为从独立渠道取得的小写 SHA-256。下列时间均为正整数毫秒，结束时刻不含在内。

```sh
wallet_review device.mjs layout "$R" "$REQUEST" "$REQUEST_PIN"
wallet_review device.mjs draft "$R" "$REQUEST" "$REQUEST_PIN" "$IDENTITIES" "$IDENTITIES_PIN"
wallet_review device.mjs compare "$R" "$REQUEST" "$REQUEST_PIN" "$REVIEW" "$REVIEW_PIN"
```

- REQUEST 仅含 version 数字 1、purpose 为 product-session-device-source-v4、networkId 为同一隔离网络、sourceSHA256 为 plan.source、finalOriginal 为原三角色 REQUEST 完整对象、roles、notBeforeMs、expiresAtMs。窗口不超过 24 小时。roles 仅有 profile、current，分别提供 owner、operation、keyVersion，沿原 FIRST-REVIEW.md 的编码。所有原操作、角色和账户必须分开。旧申请只作关联，不恢复其授权。申请和审批记录应独立封存。
- IDENTITIES 仅含 version 数字 1、requestSHA256、principals。后者分为 final 和 device 两组，按上表各有 root/profile/current 和 profile/current，每项仅 userGeneratedUID、groupGeneratedUID。须取自管理员独立核实的系统实际记录。新建系统用户和安装均不由本工具执行。
- draft 要求全部身份、受保护父路径以及 484/485 的 sealed 目录已经存在，FIRST-USE 均不存在。sealed 必须分别为同 UID 和 GID、0700、无 ACL，实际角色须独立核实从未使用且目录为空。只输出 approved 为 false 的待审字节。审批人不得直接把草案当批准。管理员须独立确认程序、角色、系统授权和保密边界。
- REVIEW 在 IDENTITIES 基础上增加 firstApprovals、brokerSHA256 和 exporterSHA256。前两项按 profile/current 各给定实际管理员签准的 first-approval.json 和对应最终 mac-keychain 的独立摘要。最后一项为独立复核的 original.mjs 摘要。程序部署权限沿 first-operator，Device 发行图与 host.mjs 按 plan，另放本目录的独立 original.mjs 为 root:wheel 0444。两个保管程序分别来自 Device 的 profile.c 和 current.c，不能复用 Final 角色二进制。管理员另核 launch.sha256 实际三行依次为已签准的保管程序、node、host.mjs 摘要，各行结尾 LF。compare 校验公开文件、整树与两份真实独立审批，只给出 selection.json 待复核字节和启动摘要。根用户独占文件内容仍需管理员独立核对。
- 管理员独立审核并安置两份 selection.json 后，从全新读取窗口再运行 compare。只有由原管理员确认实际均未尝试、授权及首次条件完备，才可在其允许的流程单独执行各自原保管程序。不得由 Wallet 或临时终端代为启动。原程序先完成预检，首用 N 帧的 root 保管端在 System.keychain 查找或创建前先排他落 FIRST-USE。任何部分完成或不确定都禁止重新初始化。两角色之一发生过尝试后，首次命令整体拒绝，转入下方原件检查。

## 已有原结果和冷读取

管理员应封存保管程序原 stdout（保留 LF），各角色独立固定其 first-approval.json 的 SHA-256 和当时回报的 proposalSHA256。若缺回报或承接人，保持 UNKNOWN。不得从自行读取的文件反推授权。

受保护的原角色进程可在自身基目录以相同审定 node、上述三个 flags 和固定环境运行本目录部署的 original.mjs，参数依次为模式、原审批摘要和原 proposal 摘要，标准输出由管理程序安全接收。程序强制真实角色 UID、专用主组、无其他组、程序及目录路径和权限，不接受任意角色路径。该程序仅核对公开 intent、proposal、不可重做标记及两份密文的原始文件身份和摘要，不解密、调用钥匙串或加载签名代码。

- export 限首审有效窗口，输出与原 proposal.json 逐字节相同的公开 participant、planSHA256、refs，无换行。原 export-original.mjs 的摘要报告不具备这两项文件引用。密文和原目录绝不能复制或放宽权限。只有经独立授权才可将这一公开结果作为 root:wheel 0444 的独立文件交给 commission-service 的 inputs.proposal。
- recover 只允许原结果核对，输出历史摘要报告，无换行。即使窗口结束也不能重建、导出新提案或确认可以签名。原件缺失或不匹配时保持 UNKNOWN。原授权的有效性及撤回仍由受保护服务独立核实。

可使用 `wallet_review reconcile.mjs "$CASE" "$CASE_PIN"` 做双方交接的离线重核。CASE 为复核人独占 0700 目录，内文件均为 0600、单链接。pins.json 由独立审核方固定摘要 CASE_PIN，仅含 version 数字 1、request、prior、inputs。request 和 prior 分别为 request.json（Device REQUEST）与 prior.json（原 collect-original.mjs 的四参与方公开结果）的摘要。inputs 按 root、profile、current 三角色分别提供 approval、answer、proposal、status 四项摘要，对应同目录的 ROLE-approval.json、ROLE-answer.raw、ROLE-proposal.json、ROLE-status.json。answer 必须是该角色原 stdout，含 LF。其余文件分别是原首次审批、完整公开提案和 recover 历史报告。角色对应 481、484、485。本工具对照共用 Root、共同 subject、两组独立公钥、首次原操作和文件引用，不能授信或代替链上登记。

真正的冷启动使用原 use-sealed-pair，不调用首次操作。原 host 的 R 帧从本机保管取得仅解密句柄，原 SDK 重新核角色绑定、原公钥、密文和有效批准。Device 复用 481 的独立版本 2 批准还必须绑定 targetPurpose 与 enrollmentBodySHA256。commission-service 的 select 模式、真实四方同高度登记、独立路由和 current 状态仍需实际提供。保管端使用系统钥匙串的 ACL，不能由此推断硬件签发或组织独立性。密文匹配、只读核对和进程存活均不能证明当前可签。
