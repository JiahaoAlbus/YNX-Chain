# macOS 独立签发服务的隔离测试部署

适用范围为 Wallet 测试服务发布者的 Ed25519 密钥。这里不会为设备签发身份，不会启用钱包交易，不执行 PQ 签名。只有实际保管方的受保护系统服务能运行密钥托管入口。Wallet、申请者和签发中转进程不得持有该服务的管理权限。

## 1. 普通权限准备

使用干净的 macOS 构建机、Xcode C 工具链、审核过的 Node 26.7.0 和 OpenSSL 3.6.4。OUT 必须是新绝对路径，NODE 指向已核实的可执行文件原路径。先确认其动态依赖不会从普通用户可写目录加载。开发用 Homebrew Node 的摘要不能直接用作特权部署资格。不要在可被应用或用户修改的安装树上启动受保护服务。

    node --no-addons stage.mjs "$OUT" "$NODE"
    node --no-addons inspect.mjs "$STAGE" "$OUT" "$NODE"
    SERVICE6="$STAGE" ISSUER_PRIVATE_QA="$PRIVATE_0700" node --no-addons --test custody.test.mjs ../issuer.test.mjs

stage.mjs 构建 C 启动器，复制入口及八个依赖文件，输出 BUILD-REVIEW.json。
inspect.mjs 将候选逐件与当前源码和固定 service6 核对。两个命令都不签发、不安装、不访问钥匙串。
候选不含 Node、完整 service6 和测试代码。测试单独编译公开向量版本，不得交付或安装。
保管方须独立审核源码、C 可执行文件、最终代码签名、Node 来源、依赖和运行策略。
如签封改变二进制，请在签封后用 inventory.mjs 对最终可执行文件和同版源重新测量，
单独保留新旧摘要。不得把审核前的 BUILD-REVIEW.json 当作已批准的配置。

## 2. 人工复核与受控安装

以下均需由本人指定的系统管理环境完成。安装和建立凭据均须明确确认，脚本不尝试提权。
可由本人核对公开资料，独立性来自可验证的信任来源和申请方不能改变的权限控制。
如果没有独立核准的来源、原审批控制或受保护保管环境，请停在离线核对阶段。
不得让申请程序创建许可文件、自选信任根、调用密钥托管进程或加入签名套接字组。

1. 独立确认本次仅限测试服务，记录根标识 rootId、公钥编号 rootKeyId、责任人、可用时段和两份原始构建清单的来源。应分开管理申请用户、签发中转用户和系统密钥保管服务。原交换用的两个 UID 都是正整数，必须不同。签名套接字使用另一个专用组，只允许签发中转用户连接，不能复用包含申请用户的交换组。
2. 固定安装根目录为 `/Library/Application Support/YNX Wallet QA/PublisherCustody`，下称 BASE。所有祖先目录必须由系统管理且不可被组或其他人写入。BASE 及其下的目录仅系统保管服务可写。将已复核的 mac-keychain 和独立 Node 二进制分别安装为 BASE/mac-keychain 和 BASE/node，两者 UID 0、权限 0500。保留候选中 publisher 与 commissioning 的相对路径，脚本 UID 0、权限 0400。普通账户不得得到启动权限。将同版 service6 安装至 BASE/service6，所有内容由系统所有，不允许符号链接、硬链接或非管理写入。SDK 原图会在入口按内容复验。
3. 在 BASE/state 创建一次 UID 0、0700 的专用持久目录。用系统自带 stat 查看，不替换该目录。

       /usr/bin/stat -f '%d %i' "$BASE/state"

   两个十进制结果按字符串记录为 state.device 和 state.inode。另行按上级 README 的 init 说明准备保管方日志 BASE/state/device.db。中转方有自己不同的原日志。只在首次部署准备空日志，缺失时不要初始化。
4. 管理员在独立审阅后将 launch.sha256 安装为三行纯小写十六进制摘要，依次为最终 mac-keychain、node、publisher/issuer/custody/host.mjs。closure.sha256 单行存放按 inventory.mjs 文件顺序计算的 closure 值。行尾统一 LF，文件 UID 0、0400。可信性由受保护安装与管理员核准提供，程序不生成这些核准文件。mac-keychain 只从该固定目录启动子进程，清空继承环境后传入固定 PATH 和 HOME，关闭其他继承描述符。启动器不接收密钥、调用路径或包裹目标。
5. 由原保管方通过固定系统服务管理器管理该进程。唯一程序路径为 BASE/mac-keychain，运行身份为 UID 0、专属中转套接字组 GID。工作目录 BASE，标准输入指向空设备，标准输出和错误仅给管理员，禁止用户可写日志、环境注入、调试器和自动重启。不要让 Wallet 直接唤起。在 /private/var/run/ynx-wallet-publisher 准备 UID 0、专属套接字组、无组写和其他写的目录。服务沿用既有 ed25519.sock、0660、专用组绑定。进程不会抢占已存在的端点。

## 3. 独立批准的首次操作

管理员独立保管 operation.json 和 approved.sha256。两者位于 BASE 下，UID 0、0400。
前者为 SDK canonicalJSON 正文字节，无换行。后者为人工复核过的前者 SHA-256 小写十六进制及 LF。
程序不从 Wallet、参数、票据或自报公钥生成这些文件。

| 字段 | 必须填写的内容 |
| --- | --- |
| version | 数字 1 |
| purpose | ynx-isolated-publisher-custody/v1 |
| action | 仅可选择 create、recover-public、serve、resume |
| state | 上述由管理员核实的 device 和 inode 字符串对象 |
| rootId、rootKeyId | 原批准的根标识与密钥编号 |
| startsAt、expiresAt | Unix 毫秒，最长 24 小时，结束时间不含在内 |
| firstDigest | create 时为 null，其余为原 create 请求的已批准摘要 |
| rootDigest、adminDigest、deviceDigest、planDigest | create 和 recover-public 时全为 null，其余分别固定四份独立原件的 SHA-256 |

先在相同受控身份下仅运行 BASE/mac-keychain --check。它读取已安装内容和配置，不请求钥匙串，不建立凭据，不签发。检查未通过不得进入下一步。

首次明确批准 create 后才由服务管理器无参数启动一次。首次意图会先排他保存到 BASE/spent.sha256 和 BASE/state/first.json，再调用系统钥匙串。两者属于防重记录，不得重置。成功只输出 candidateDigest 及未准入状态，公开候选保存在 BASE/state/candidate.json。若中断，只有原记录齐全且原审批明确允许时才能用 recover-public 查同一钥匙串项。读不到原密钥将失败，不重建。缺失原见证、标识不符或完整性不明均应保留现场。

## 4. 公开登记与实际启动

公开候选包含 version、purpose、rootId、rootKeyId 和 Ed25519 PEM 公钥。应由保管方通过独立登记渠道核实公钥的 DER SPKI SHA-256 与候选文件摘要，向本人展示根标识、来源和批准范围。只有经独立信任流程确认的根才可成为 root.json。把原件复制一遍或只检查文件摘要不会建立信任。未完成独立确认不得接续。

按 ../../reviewer 和 ../../exchange 的原流程形成原申请与预审。核对 nonce、原操作号、申请公钥、审批时段和目标清单。将经原流程核准的 root.json、plan.json、admin.json、device.json 以 UID 0、0400 装入 BASE。plan.json 是原 review.json 的精确字节。admin.json 绑定中转日志及原决策，device.json 绑定该管理批准及独立保管方日志。设备日志必须是 BASE/state/device.db。

- 服务开始前批准 serve。用 --check 独立核查后无参数启动，实际服务按原 review 预绑定并等待同一操作。真实密钥须与 candidate.json 及 root.json 公钥一致。每次请求还会复核当前授权、过期、撤回和原件。
- 重启前另行批准 resume。保留原 firstDigest、身份、设备日志、原操作及四项绑定。--check 通过才无参数启动。resume 仅重开原行，未领取的原阶段仍可在有效期内签名，已经领取的阶段只允许查原结果。不要尝试第二次 serve。
- 若需紧急停止，在独立受管的 BASE/state 置入 WITHDRAWN 标记并停服务，调用上级原有 withdraw，按原管理渠道撤销登记及当前状态。进程会在操作边界和定期检查时拒绝继续。标记不能代替远端撤销。不得删除任何原记录。密钥丢失后可另用无钥匙的 servePublisherHistory 读取现存原件。
- 受保护操作后应再次核实输出、原审批记录和当前状态。凭据不可读、预审过期、密钥更换、撤回或签发后未保存均不得重签。保管方签出至本地持久保存前的崩溃仍可能是 UNKNOWN。

## 5. 安全边界

该软件使用 macOS System.keychain 的专用通用密码项，显式限制到保管程序并禁用交互回退。
Apple 的 [CryptoKit 钥匙串说明](https://developer.apple.com/documentation/cryptokit/storing-cryptokit-keys-in-the-keychain)
说明 Curve25519 签名密钥缺少直接的 SecKey 对应类型。参见 [macOS 钥匙串实现说明](https://developer.apple.com/documentation/technotes/tn3137-on-mac-keychains)。
这里不宣称 Secure Enclave 或硬件不可导出。钥匙串授权的原生保管程序短暂接触种子并擦除，匿名通道传送一次性 RSA-OAEP 封装。Node 用 [WebCrypto unwrapKey](https://nodejs.org/api/webcrypto.html) 取得仅签名且 extractable=false 的 Ed25519 句柄。系统管理员、受保护的启动器和已审核运行时属于信任边界。临时接收密钥不跨进程复用，服务重启须从同一受保护项重新封装。公开向量只能验证这部分路径，不能证明已部署的钥匙串、实际签发或最终钱包转账。
