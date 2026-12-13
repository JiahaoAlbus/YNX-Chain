# 首次托管前的公开审核

三个命令只接受已有同一份原操作和独立提供的公开摘要，不产生原操作 ID、审批、签发、签名或账户。JOINT 对应联合服务目录。请求必须是 SDK 规范 JSON，无换行，最多 16 KiB。运行结果保存在本人 0700 私有路径下的新目录，仅供审核。不要把账户资料、原操作和输出提交仓库。

    node --no-addons first-review.mjs layout "$JOINT" "$REQUEST" "$SHA256" "$QA/layout"
    node --no-addons first-review.mjs draft "$JOINT" "$REQUEST" "$SHA256" "$QA/draft"
    node --no-addons first-review.mjs compare "$JOINT" "$REQUEST" "$SHA256" "$QA/compare"

- version 为 1。networkId 固定 16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f，purpose 固定 product-session-device-registered-finalization-source-v4。
- jointReviewSHA256 固定 160fccf5eb14cd1a16060375c620ceda0371ec9e8e9f4128ee81013df7fb674b。必须实际检测到对应联合 release 目录。
- roles 有 root、profile、current 三项，各自只含 owner、operation 和 keyVersion。owner 使用原 0x 小写 20 字节地址，operation 使用已有独立原操作的 32 字节小写十六进制，keyVersion 为规范的正十进制字符串，不可复用其他角色原操作。
- subject 只含原设备的 owner、pkA 和 pkB 公共数据。四个 owner 必须互异。该检查仅核尺寸及形状，不能凭公钥推断设备批准或拥有资产。
- notBeforeMs 和 expiresAtMs 表示已选定的原窗口，当前时间应在其中，最长 24 小时。到期不能重用或自动换 ID。

layout 在系统服务用户建立之前就能核对原请求及角色分离，输出只有未批准的 REVIEW.json。draft 还要求独立账号和授权目录已由管理员按本目录 README.md 预备。每个角色的 sealed 目录位于自己的 ServiceCustody/角色 下面，属专用用户和主组、0700、独立 inode。draft 只写 approved 为 false 的待审核材料，不能被托管服务直接使用。不能通过手工把输出改为 true 代替原独立决定。

compare 只读管理员独立审查形成的 ServiceCustody/角色/first-approval.json 原件，核文件完整性、原绑定、目录 ctime 和审批窗口。此时尚未进入运行，操作前由保管进程再次核对空目录及 FIRST-USE。对已经留下首次尝试的角色不能重走此流程，按上级 README.md 检查原操作。行政审查、真实角色签名及链上授权是三个独立条件。工具不会认定已签发，也不会主动启动任何保管进程。

在无原服务账号的测试机上可使用 JOINT 环境变量运行 first-review.test.mjs。形状控制只使用公开合成输入，未创建任何角色或信任关系。

## 三个角色的公钥交接

首次审批文件必须是专用目录中由管理员持有的普通单链接 0444 文件。普通审核方和降权后的保管服务都需要读取其公开内容。服务的私有目录仍为 0700。目录 inode 超出原 SDK 的精确整数范围、存在 FIRST-USE、角色不符或原操作已经尝试时均应停止首次申请。首审窗口内，保留 compare 产出的原 REVIEW.json 和独立保管工具首次执行成功时输出的原 proposalSHA256。

仅在三个角色均由可信运维按各自权限部署、程序身份已核验、管理员作出实际批准后，才能进行以下交接。

1. 向管理员受管的三组 ServiceCustody/角色 目录提供 export-original.mjs 代码作单独审查。由管理员将审阅过的相同文件以 root 持有的 0444 版本部署。原审核包不会自动更新。为三个只读导出工作分别核对发布者、运行时、目录、程序摘要和真实服务身份。不允许将本文件置换成原 host.mjs。
2. 管理服务以原角色身份、原目录和受保护 Node 执行下方只读命令。BASE 取相应 ServiceCustody 目录，ROLE 仅取 root、profile、current。ADMIN 是管理方持有的原审批摘要。PROPOSAL 是同一原操作已经保存的 proposalSHA256。父进程须固定命令，清空调用者环境，限制沙箱，禁止任意附加组或终端输出。管理方通过受控通道将每个角色的标准输出字节原样保存，不能附加换行。导出读取管理员审批、原计划、intent、密文的摘要及 proposal，不解密、不签名、不重试托管。未收到原摘要或审批已经撤回时停止，按原日志回查。

    "$BASE/node" --no-addons --no-global-search-paths --disable-sigusr1 "$BASE/export-original.mjs" "$ROLE" "$ADMIN" "$PROPOSAL"

3. 在普通运维用户独立 0700 目录下放入原始 REQUEST.json、compare 的 REVIEW.json 原样命名为 COMPARE.json、各角色的 root.json、profile.json、current.json 以及独立保管方给出的 PINS.json。全部为本人持有的 0600 文件。PINS 使用 SDK 规范 JSON，含 version 数字 1、原申请摘要 requestSHA256、原 compare 结果摘要 compareSHA256、三个角色首份原 proposalSHA256 组成的 proposals 以及三个导出字节摘要组成的 exports。两组键均为 root、profile、current。必须通过独立可信渠道核实这些摘要及 PINS 原件摘要 EXPECTED，不能仅信任同一文件夹的自报值。

    node --no-addons collect-original.mjs "$DIR" "$EXPECTED" "$QA/roles.json"

4. 输出仅为原 native-registry/prepare.mjs 的 roles 字段，四个条目依次对应三位保管方与原 subject 的公开 owner、pkA、pkB。核验结果不证明私钥持有、当前授权或签发成功。不得据此修改登记表。原 --wallet-review 路径仍固定客户图 9d50b939，必须在原登记与独立 HTTPS 节点上核实四方的真实有效授权。联合服务 SDK 的 12d9920c 及其运行时须另行审核，不得代入原客户端摘要。公开三元组缺少完整原件或时限已过时，保留原操作且不得重新封装密钥。
