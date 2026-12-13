# 首次托管的身份与安装核对

本目录只支持 macOS 27.2 arm64 的内部审核候选。它不会执行提权、建立账户、向钥匙串发请求、自动批准、启动保管服务或写入系统路径。它也不能给 Wallet 建立生产身份。首次启动仍由真正的保管程序 mac-keychain 完成，原入口和原 SDK 校验保持不变。

## 本轮可操作结果

从此目录执行。QA 为前两份内部审核包所在的受保护 0700 用户目录。本机是 bootstrap/.qa。正式受控环境须从独立受信渠道核验工具和程序来源。不要把工作机整个 QA 目录复制到服务主机。只提供 plan.mjs 列出的公开归档、公开核对文件与对应只读程序、联合 release 和 UNADMITTED.json，不提供测试运行目录、用户资料或任何账户、原操作和密钥文件。NODE 在本机使用相同解包字节的私有 QA 副本。审核主机改用受保护的同摘要程序。

    Q="$QA/standalone-01"
    NODE="$Q/test/node"
    JOINT="$QA/joint"
    CUSTODY="$QA/installer_02"
    inspect_wallet_install () {
      env -i HOME=/var/empty PATH=/usr/bin:/bin "$NODE" --no-addons --no-global-search-paths --disable-sigusr1 "$@"
    }
    inspect_wallet_install audit.mjs
    inspect_wallet_install plan.mjs "$JOINT" "$CUSTODY" "$Q" "$QA/operator-public.json"

plan 使用两份现有归档及原解包字节计算目标、属主、权限和三行启动摘要。不接受已替换的运行程序、SDK 或保管程序。本机公开计划 SHA256 为 b9b6dba421fa8d85240d921dd1e857d9a78ba9c6694e628a33591857a52c8ce3。本机 /Search 只含 /Local/Default，名称和数字暂未占用。若绑定网络目录、别名、已有用户或成员冲突，不作保留号段判定。加入其他目录时须由目录维护方独立核对其完整性和在线状态，再交更新后的审核方案。程序不会切换搜索策略。

## 需要本人和具有现行管理权限的保管方执行

1. 本人确认专用的隔离服务主机、候选版本和允许的测试身份。先核审核包签发状态，未完成必要发布者签署和运行准入时不要启动。当前包未正式签发，不要修改系统保护或忽略系统警告。若形成新签署字节，重新绑定实际包、程序和审批，不能套用本轮未签摘要。
2. 由主机管理员按本机目录管理策略建立三个不可登录的独立本地服务主体及各自同名主组。普通用户可在“目录实用工具”的“目录编辑器”中查看本机目录。管理员仅在已获批准的隔离主机上管理这些条目。不得给保管角色分配用户密码、远程登录、有效登录 shell、共享组或管理权限。首次预定为 _ynxwroot 481、_ynxwprofile 482、_ynxwcurrent 483，用户 UID 和组 GID 各使用同一个预定数字。属性 UserShell 为 /usr/bin/false、NFSHomeDirectory 为 /var/empty、IsHidden 为 1。保留目录实际产生并经过管理员独立确认的六个 GeneratedUID，不允许手填模拟值或以数字 ID 替代。账号冲突不得覆盖旧记录。工具不读口令字段，密码和有效访问策略仍由管理员确认。
3. 重跑 audit.mjs，核对 observed 中的用户、组 GeneratedUID 与管理员原记录。审查主机路径祖先和 ACL，不允许其他人写入。由受控部署流程按 plan.roles 的 base 和 files 分发对应字节。每个角色独占 ServiceCustody 下一个目录，基目录由 root 持有、0755，无额外 ACL。mac-keychain 源于各角色对应的 custodian 程序。node 源于本次 Node 包的 node.arm64。host.mjs 来自保管包。只读导出脚本 export-original.mjs 必须由管理员另行审核。release 整树保持原摘要，文件 root:wheel 单链接且 0444 或 0555，目录 root:wheel 且 0755 或 0555。专属 sealed 空目录由本角色及其主组持有，0700。根据管理员独立核实的最终程序逐个重算 launchLines，按 mac-keychain、node、host.mjs 顺序各一行 64 位小写摘要，最后也有换行，写入 root:wheel 0400 的 launch.sha256。不要直接信任公开计划作为执行许可。
4. 正式首次操作需要原角色和设备参与者及固定原 operation。按上一级 FIRST-REVIEW.md 先生成 layout、draft，再由原审核方在有效期内作出独立决定。不要直接把草案改成已批。各角色 first-approval.json 是已批准的公开原件，必须 root:wheel 0444。管理员从独立渠道提供 SDK 规范 JSON 编码的 RECORD 及其 SHA256 作为 PIN。RECORD 只含 version 数字 1、planSHA256、principals、requestSHA256 和 originalApprovals。principals 为 root、profile、current 三项，每项仅 userGeneratedUID 和 groupGeneratedUID。originalApprovals 依原角色名提供三个不同的实际审批文件 SHA256。REQUEST 是同一份首次申请原件。DEST 为本人受控 0700 目录下一个尚未创建的绝对路径。

    inspect_wallet_install inspect.mjs "$JOINT" "$CUSTODY" "$Q" "$REQUEST" "$RECORD" "$PIN" "$DEST"

5. inspect 两次调用原 first-review 的 compare，核对已安装目录、三角色身份、首审时间、空目录原 ctime、完整 SDK 和所有公开程序。UNINSTALLED.json 内的 reviewBytes 仅用于管理员在受控目录核对各自预备的 selection.json 内容。原管理员独立审核后才能部署所选版本，root:wheel 0444，规范 JSON，无附加换行。用新 DEST 复查 selectionExists 和摘要。原服务的 mac-keychain 和 launch.sha256 因为 0500 和 0400，对普通操作员不可读，检查结果会明确保留 rootOnlyBytesVerified 为 false。管理员必须另用已授权的离线工具核对这两个实际摘要、权限与 ACL。只有实际的系统账户隔离、受信程序、管理员授权、适用的系统钥匙串策略及所有原审批均通过后，才可由既有保管服务管理程序以受保护的身份一次执行原绝对路径下的 mac-keychain，无额外参数，空白外部环境，受保护的输出，仅对应已批准的角色。不要在桌面应用或开发终端运行。每个角色的首次尝试都单独占用一次性标记。首个角色启动后，整组首次检查就会拒绝重做。执行前应一次完成三组配置的完整审核。

## 原执行结果

每个角色的原管理程序独立封存标准输出，不更改字节及末尾换行。由授权方只提供非秘密结果 ANSWER，置于普通复核人独立 0700 目录、文件 0600，及独立取得的原输出 SHA256。OUT 为新的输出文件。只对已经执行的角色进行核对。

    inspect_wallet_install status.mjs "$JOINT" "$CUSTODY" "$Q" "$REQUEST" "$RECORD" "$PIN" "$ROLE" "$ANSWER" "$ANSWER_PIN" "$OUT"

结果仅表示该角色的原报告摘要、FIRST-USE 元数据、服务身份和审批引用匹配。还要由原角色使用上层 export-original.mjs 复核真实公钥提案和密文记录，再由 collect-original.mjs 聚合。缺失、冲突、已过期或不确定时保留原记录和 UNKNOWN，不重做首次操作，不删除任何标记。此工具不接受签发成功或账户批准作为首次托管的替代结果，也不能据此修改链上身份。真实链上登记、设备证明、撤回和后续 use-sealed-pair 仍由原职责核验。
