# macOS 三角色保管程序的隔离测试安装准备

这是 1.0.0 无签名的服务审查包。它不是钱包安装程序，不能让钱包直接获得身份。包内只含 root、profile、current 三个 arm64 启动程序、一份 host.mjs 和一份 REVIEW.json。不存在安装脚本、自动启动任务、Node、SDK、账户、密钥、受信选择表、注册原件或审批。包目标是独立候选目录，不允许覆盖任何现有系统服务。

## 在普通开发身份下复核

使用本目录作为当前路径。JOINT 是上一层 JOINT.md 中已复核的联合输出。QA 是 0700 私人工作目录。所有路径使用真实绝对路径，输出使用新目录。不要将测试 SDK 或任何本机运行目录整体交给安装程序。

    node --no-addons preflight.mjs
    node --no-addons runtime.mjs compare "$QA/runtime.json"
    node --no-addons --test controls.test.mjs
    node --no-addons package.mjs build "$JOINT" "$QA/pack"
    node --no-addons package.mjs verify "$JOINT" "$PKG" "$INDEPENDENT_SHA256" "$QA/verify"

首次运行 runtime.mjs 时用 capture 代替 compare 生成新的公开清单。只有与 runtime-review.json 的固定摘要相同才可保存。运行前请核对目录中确有获准的 Node 26.7.0、OpenSSL 3.6.4 和 C 编译器。package.mjs 仅允许普通身份运行。当候选目录、原保管目录或预定用户名、UID、组名、GID 已占用时，不构建首次安装候选。复核命令的独立摘要需来源于掌握构建原件的交付者。不要从待验包自行取摘要当作批准。

本机生成的 Wallet-Role-Custody-12d9920c15df.pkg 大小 21501 字节，SHA256 daecf8e90d23bc978bd243bd708f01e365b7245f52c0dfd22a854dbe479371d6。构建时间和工具链会影响后续构建的包摘要。已用 pkgutil 另起进程解包两次，内容和原始凭单一致。BOM 中三程序为 root:wheel 0500，两个公开文件为 root:wheel 0444。macOS 另附五个 AppleDouble 来源记录，逐项验证文件名、头部及长度。不会为通过检查移除系统来源属性。未运行安装器，未测试实际宿主的系统钥匙串权限。

## 本人和独立保管方的操作顺序

1. 先核验目标机为经批准的隔离服务主机。核对独立获得的包摘要、版本及处理方案。使用受信原件核验工具检查安装基目录 /Library/Application Support 及上级目录归 root 所有，组和其他用户不可写，且 ACL 没有给应用或维护外人员写权。脚本不批准安装。若该机要求分发签名，须由原发布者签发并重新核对包，不要关闭系统保护。经确认后，操作者可以在 macOS 安装器中审阅该包，核对实际目标 /Library/Application Support/YNX Wallet QA/RoleCandidates/12d9920c15df，仅在签名与身份条件允许时确认安装。此步不执行保管程序。
2. 在系统目录管理工具中由管理员分别建立下表的独立本地服务账号和只有该服务自己的主组。核对目录服务的全局映射、重用风险和组织保留号段，任何冲突均需重新分配并重新构建对应程序，不得借用、改名或清除旧账号。禁止交互登录、口令登录、远程登录、共享和管理员组权限。用户属性 UserShell 取 /usr/bin/false、NFSHomeDirectory 取 /var/empty、IsHidden 取 1。记录原用户及主组的 GeneratedUID，重启后逐一比对，数字 ID 不能单独证明原主体。preflight.mjs 是保守只读检查，如果系统附加额外默认组，必须由管理员核该机器实际 ACL 和组成员，不能把实测前的 UNASSIGNED_LOCAL 或事后的 LOCAL_ATTRIBUTES_MATCH 当作授权。

| 职责 | 本地用户及主组 | UID 及 GID | 用途 |
| --- | --- | --- | --- |
| root | _ynxwroot | 481 | 首次登记签发，非 Unix 超级用户 |
| profile | _ynxwprofile | 482 | 设备档案签发 |
| current | _ynxwcurrent | 483 | 当前授权读取与状态响应 |

3. 在三套仅管理员可修改的固定运行目录中分别审核和部署先前包中的 custodian-角色 作为 mac-keychain、同份 host.mjs、实际受保护的 node、同图依赖及新的 launch.sha256。路径、模式和审核原件要求见上级 README.md。托管程序只按固定路径和原三份摘要启动，清空外部环境并降到专用 UID/GID。保持受管服务的标准输出仅由原管理方读取。首次启用前再次核对用户名、主组、GeneratedUID、目录、发布映像和决策原件。审核选择、角色私有目录和服务程序必须相互隔离。目录和 launch 决定不可归应用控制。此步骤需要原部署权限。没有被独立确认的运行时和发布配置时停在此处。
4. 每个角色的首次动作仅为 seal-first-pair，操作员一次选定原 operation、角色、目录和有效窗口。只有当前审核通过后，独立管理员才可在其受控管理服务里一次启动该角色原 mac-keychain，不通过终端参数传入审批。第一次只提取 proposal.json 的批准公开三元组，不转移密文、私钥、账户数据库和实际角色原件。另需真实设备的 subject 提案以及独立链上登记。须完成四方同高度核对、角色签发原文审核和整图准入后才能改用 use-sealed-pair。首次审批不允许跨用途复用。
5. 重启仅检查已核准 use-sealed-pair 及原 proposal、FIRST-USE、intent、原文件引用、原 UID/GID 和原登记。用 inspectOriginal(plan) 做只读核对。若执行期间失去响应，先核原日志，不自动重试。缺少任一关键输入时保留 UNKNOWN，不重建目录或密钥。撤销时管理员停止该独立服务、撤下原审核文件并撤销原登记，在确认会话和链上 current 均拒绝后保留原件供审计。不要删除系统账户、钥匙串条目、FIRST-USE 或交易记录。候选包不写 LaunchDaemons，不会自动重启服务。

## 当前 Node 运行环境的核验边界

Node 官方 [26.7.0 版本记录](https://nodejs.org/en/blog/release/v26.7.0) 给出 macOS arm64 tar.gz 的 SHA256 为 7ee659a7768e641bbfd5360940660b8e8fd0052f77488f365562bac522fc15d4。[官方发布索引](https://nodejs.org/dist/index.json) 和 [该版本 OpenSSL 源版本](https://github.com/nodejs/node/blob/v26.7.0/deps/openssl/openssl/VERSION.dat) 显示 3.5.7。该版本不能替换要求 3.6.4 的原组件。[发布密钥](https://github.com/nodejs/release-keys) 所列 Antoine du Hamel 指纹 5BE8A3F6C8A5C01D106C0AD820B1A390B168D356 与 SHASUMS256.txt.asc 的签名者字段一致。发布者核验还需要独立受信 keyring、gpgv 验证签名原文和下载文件的 SHA256。本机未完成该 PGP 验证，也未将版本不符的发行版装入服务包。

本机实际工作版本是 Homebrew 的 Node 26.7.0 和 OpenSSL 3.6.4。runtime.mjs 以 Mach-O 依赖读取、原路径和实际运行进程加载列表交叉核对，共 26 个非系统文件、28 个所需路径绑定。26 个文件的本地代码完整性检查通过，全部为 ad-hoc 签名，不能确立发行身份。清单 1e6ca1f35bc710fb182be84536624838701d16fa2369f8157cd15ae9a90f7f97 是审阅资料。它不包含任何可执行文件。

如要保持这些原始字节，独立运维方须在获准的隔离机器上核对原始供应来源、制品签名或受信构建及完整配置，保持清单中其余 24 个依赖的真实绝对路径和链接，逐角色将 node 与同版 libnode.147.dylib 放在独立受保护目录。必须独立核对 OpenSSL 配置、provider、信任库和系统访问策略，不能把当前开发机用户可写的 /opt/homebrew 当作受保护宿主，也不能直接接管或修改本机包管理器目录。runtime.mjs placement 角色名 仅作静态文件比较，对缺件、摘要差异、原路径改变、可写祖先和遮蔽路径拒绝。当前工作机因尚无该目录返回 ENOENT。没有独立资格时不执行该服务。若改为重新构建的独立运行时，需要重新严格审核其整图和最终发布绑定，不能沿用该摘要。
