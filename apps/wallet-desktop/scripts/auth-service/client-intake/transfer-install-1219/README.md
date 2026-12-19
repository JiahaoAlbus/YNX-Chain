# Yank 普通钱包原申请的安装与复核

本工具只给现有 Gateway 留存一份可只读查询的公开申请。适用的客户端是 YNX 测试网的 `com.ynxweb4.wallet.macos`。必须保留原申请、对应的审核包和独立核准的登记依据。设备实验版、换用其他申请、身份签发、交易和重试均不在范围内。

**没有自动提权、启动服务、发起审批或自动安装。** 下列系统命令仅供原安装负责人审阅，在其独立确认的系统维护窗口由其本人执行。不能从个人工作树、临时目录或用户上传路径以 root 执行任何脚本。只读比对成功不证明登记有效，也不保证应用有访问权限。

## 版本和输入

在桌面源码根目录先核对独立留存的 `operator.sha256` 本身，再以普通用户执行以下静态核对。清单覆盖启动程序和准备器的静态依赖。

```sh
/usr/bin/shasum -a 256 -c scripts/auth-service/client-intake/transfer-install-1219/operator.sha256
```

接收图固定使用原 Client Intake 及 reader，安装方的 Node 为 arm64 26.7.0，摘要 `af2ae32b3a2d58e945a6d7620ee1af5f89826211ffa842c10afacd88a5bf6ffd`。客户端接收清单为 `bbf7a3679eb30b9492e6d39f81b2c7a0462a9b4bbc94ad5bca966885979cab28`。准备器按下列已有相对位置查找同版工具，路径是相对 `source` 的父目录。保留布局时可在受控发行区使用。生产复核须由原持有人独立取得这些原件。

| 路径 | 固定审核输入 |
| --- | --- |
| `build-dec19/current-attachment-01/host-01/release` | 10447 个文件，`ecbd06a7b890493c2e6a93e6ef74da4da3725ff807f0fb1805bdac0e526aa9bf` |
| 同目录 `packages/wallet-auth` | 10433 个文件，`347662ab729509dcebf74b3c0a0cd05fa46c92169050c85d7aa13c4661e33ba4` |
| `build-dec19/current-attachment-01/review-01/pair-release.mjs` | `b9fe3a77bf3501dfb7489ac0c9bbdcd10fe29691738c93d67b1066508be9e428` |
| 同目录 `stage.mjs` | `21ee275dbcc2a66d8514510476c732be54d50e4838899b6f95d07cd015f448c0` |

准备器只调用新版 `reviewPair` 已有的 `--verify` 分支。必须匹配两份已经独立审核的受保护源码及同一条签名登记，`PENDING` 不可用。旧 10428 版的工具保留原约束。准备器不会创建新候选或把受审源码装入 SDK。接收图原 SDK 和 Gateway 内的 `protected-inputs.mjs` 必须与固定的 `2e7e8c1f2312a9443de94444c536451a6d5ef42da8c30606eb03c8a2631e64af` 一致。

六个参数均为从原持有人独立取得的 64 位小写 SHA-256，按下表次序传入。不能让操作员直接采信待安装文件中自行声称的摘要。不要将原件、登录凭据、签名材料或账户详情贴到终端、日志或仓库。

| 参数 | 固定文件名 | 必须保留的依据 |
| --- | --- | --- |
| PLAN | `plan.json` | 原接收侧 enrollment-1219 申请计划，含原三字段 reference，分清 query 和 provision |
| PAIR | `pair.json` | 本版 pair 审核请求原文，原受保护引用仍须能独立打开 |
| REG | `registration.json` | 原 V4 登记的完整规范字节，和已签署 finalization scope 的 registrationOriginal 一致 |
| DATA | `transfer.data` | transfer-current-1219 已冻结的 capture 原件及其独立保管的 transferSHA256 |
| SERVICE | `serviceReviewedSource.data` | 已独立审核的 serviceReviewedSource 原字节，仅作为数据 |
| READER | `readerReviewedSource.data` | 已独立审核的 readerReviewedSource 原字节，仅作为数据 |

另需下列原件。所有引用都使用原申请时的真实输入，操作方不能自行拼接回执。

| 文件名 | 来源 |
| --- | --- |
| `history.json` | installer-1219 的 inspect reopen 原始成功 stdout |
| `activation.json` | activation-1219 的 resume original 原始成功 stdout，和上项为同一 release，原申请 reference 取自这里 |
| `issuer-check.json` | issuer-1219 的 host check 原始成功 stdout，提供另一条包含原审核包摘要的 reference |
| `capture.json` | transfer-current-1219 的 capture 首次成功 stdout，保留原件摘要 |
| `manifest.json` | PAIR 引用的 pair 服务 manifest 原件 |
| `profile.json` | 同 PAIR 唯一对应的签名 finalization profile 原件 |
| `intake-subject.json`、`issuer-subject.json` | PLAN 与已选 profile 的 registrations.subject 各自所指向的原账户策略快照 |

四项 stdout 可保留原单个换行。其余内容原样保存，规范 JSON 没有额外空白。审核核对两侧原账户、原设备和应用、原始审核包、独立账户双钥和设备双钥、原授权代际及高度。批准的登记审核窗口最多 30 秒，不能延长、改写时间或重用过期审核。若真实原件或原引用缺失、时限已过、登记不一致或无法证明两侧属于同一申请，保持 UNKNOWN，只复核已有原件。

## 路径和普通用户审核

系统基础目录为 `/Library/Application Support/YNX Wallet QA`。原安装负责人须预置 `Client Current`、`Client Current Review` 和下述精确的交接子目录。三处均归 root 所有，使用现有相应的受限非 wheel 组、0710 或 0750，避免无关用户列出摘要。目录和文件都不能有额外 ACL 或符号链接，所有祖先必须归 root 且组和其他用户不可写。交接子目录内的原件、审核结果及下文两项操作代码是 root:wheel、单链接、0444。Node 为 root:wheel、单链接、0555。账户和服务访问组必须由部署方按原授权分别核对，工具不创建或修改用户、组或权限。

在桌面源码根目录，由具备读取权限的普通审核用户给出六个独立输入，核过清单后使用以下命令。locate 只计算位置，不检查安装或批准状态。按该位置由原持有人独立置入上述原件。交接目录依据全部六项摘要和固定版本确定。

```sh
umask 077
base='/Library/Application Support/YNX Wallet QA'
prep="$PWD/scripts/auth-service/client-intake/transfer-install-1219/prepare.mjs"
compareCurrentOriginal() {
  /usr/bin/env -i HOME=/var/empty PATH=/usr/bin:/bin LC_ALL=C TZ=UTC \
    "$base/Client Intake/node" --no-addons --no-global-search-paths --disable-sigusr1 "$prep" "$@"
}
compareCurrentOriginal locate "$PLAN" "$PAIR" "$REG" "$DATA" "$SERVICE" "$READER"
```

准备阶段只写用户明确指定的全新私人报告文件。先在 0700 私人目录选新路径 REPORT，不能覆盖历史记录。

```sh
( set -C
  compareCurrentOriginal review "$PLAN" "$PAIR" "$REG" "$DATA" "$SERVICE" "$READER" > "$REPORT"
)
```

只在退出码为零且原持有人已独立复核全部原件和摘要时，保留报告的完整字节及其独立摘要 REPORT_SHA。由原安装负责人将同样字节置为上述交接目录中的 `review.json`。错误或输出不明时保留已有文件和第一条错误，禁止把空文件、部分输出或 UNKNOWN 当作复核通过。复核报告无授权效力。

## 显式安装和冷读

下列命令供系统负责人在既有受控环境中单独审阅。操作代码只能位于 `Client Current Review/launch.sh` 及同目录 `install.cjs`。**在启动前**，人工从独立保留的正式清单核实两者、原 Node 的每一级路径和文件归属、模式、ACL、单链接、规范位置及摘要。启动脚本不能替自己建立信任。PROGRAM_SHA 取自该清单的 install.cjs 项。不得把用户命令、路径、环境、模块或所收文件当作可执行输入。不要由应用、收件服务或准备器调用。安装职责与普通用户审核职责分离。

只有首次确认目标没有任何旧尝试、上一步成功且审核仍在有效期内，才允许系统负责人单独选择以下 install 命令。本文件没有执行该命令。

```sh
/usr/bin/env -i HOME=/var/empty PATH=/usr/bin:/bin LC_ALL=C TZ=UTC \
  /bin/sh -f '/Library/Application Support/YNX Wallet QA/Client Current Review/launch.sh' \
  install "$PROGRAM_SHA" "$REPORT_SHA" "$PLAN" "$PAIR" "$REG" "$DATA" "$SERVICE" "$READER"
```

安装器先排他写入 `Client Current Review/<REG>.attempt`，保留 0600 的首次尝试标记，再依次写 `Client Current/<REG>.data` 和 `Client Current/<REG>.json`。各文件均排他创建，先同步、读回，再设最终权限并同步目录。索引包含真实文件的设备号、inode、权限、长度、摘要和两条独立引用。跨文件不保证单事务。任一步失败或中断都保留原件，不覆盖、不删除、不自动续写。

先前状态不明、目录错配、已有尝试或任一文件存在时，**只读复查**。即使没有观察到任何文件，也不能据此判定从未执行过。原系统负责人只可通过以下 inspect 核对历史工具摘要、受保护报告、尝试标记、原数据和索引。既有目录或版本不符应先找原部署方保留和核实现场。

```sh
/usr/bin/env -i HOME=/var/empty PATH=/usr/bin:/bin LC_ALL=C TZ=UTC \
  /bin/sh -f '/Library/Application Support/YNX Wallet QA/Client Current Review/launch.sh' \
  inspect "$PROGRAM_SHA" "$REPORT_SHA" "$PLAN" "$PAIR" "$REG" "$DATA" "$SERVICE" "$READER"
```

有读取权限的普通审核用户还可以通过已有 Gateway 的 decode、holdSelected 和原接收器读取器再次核对公开数据。

```sh
compareCurrentOriginal inspect "$REPORT_SHA" "$PLAN" "$PAIR" "$REG" "$DATA" "$SERVICE" "$READER"
```

历史复查无需恢复过期的权限。成功只表明历史文件一致。真实 current 仍必须由原运行时在原 owner、同一存储、原会话、原权限租约与真实撤销检查下独立判定。

## 无特权回归

在桌面源码根目录，使用同版离线 Node、原接收器图、上述独立的 Gateway 图和复核脚本。WORK 必须是新建空 0700 目录，保留失败输出及中断样本。

```sh
umask 077
/usr/bin/env -i HOME=/var/empty PATH=/usr/bin:/bin "$NODE" \
  --no-addons --no-global-search-paths --disable-sigusr1 \
  scripts/auth-service/client-intake/transfer-install-1219/transfer-install.test.mjs \
  "$RECEIVER" "$WORK"
```

测试只用 PUBLIC 申请、普通用户真实隔离文件和已固定的代码，没有签发、真实身份、系统目录写入、服务启动或 root 执行。进程退出回读没有覆盖断电情形。
