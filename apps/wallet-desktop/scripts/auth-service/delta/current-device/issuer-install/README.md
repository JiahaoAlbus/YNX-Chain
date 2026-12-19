# Device V4 签发日志准备及冷读

只用于独立隔离服务。不得装入 Wallet 客户端。这里不安装服务，不签发，不改变钥匙串、身份、路由、权限或已有日志。签发用受审核的 Device 服务图 ed7c601f…，只读副本使用已封存的审核图 9d50b939…，二者职责不同。后者附带原两个 dirfd 和 wallet-current 校验文件，按原 read-issuer.mjs 只开 existing 句柄。没有启动命令、审批文件、角色密文或节点凭据入包。工具不会运行 SDK 服务脚本。

## 私有操作目录

在 delta/current-device 下运行。N 是原受审的独立 Node 26.7.0 arm64 / OpenSSL 3.6.4，摘要 af2ae32b3a2d58e945a6d7620ee1af5f89826211ffa842c10afacd88a5bf6ffd。A 为 build-nine/wallet-v4，P 是 bootstrap/.qa/purpose-02，B 为 build-dec19/role-original。Q 必须是当前未提权操作者独占 0700 的绝对路径。初次 stage 写全新子目录，已存在时拒绝。新审阅者只需复审原副本即可。

```sh
umask 077
review_wallet() {
  env -i HOME=/var/empty PATH=/usr/bin:/bin "$N" --no-addons --no-global-search-paths --disable-sigusr1 "$@"
}
review_wallet commission-tests/compatibility.test.mjs "$A" "$B" "$P" "$Q/unselected"
review_wallet issuer-install/prepare.mjs stage "$A" "$Q/candidate"
PIN=911b263d093fea04ae716205917b47ec9440c367e7a0c49fb82be307ec11893b
review_wallet issuer-install/prepare.mjs audit "$Q/candidate" "$PIN"
review_wallet issuer-install/reader.test.mjs "$Q/candidate" "$PIN"
review_wallet issuer-install/layout.mjs plan "$PIN"
```

这一版 10440 个文件，目录也计入摘要。仅在审核方独立复核图和 reader.mjs 后使用其批准的 PIN。变更必须重新审核。audit 比较文件内容和目录，未读取角色日志。reader.test 在新进程限制模块解析为原副本和运行时内建模块，未加载 Native。不要递归提交 .qa 或把其中依赖和产物当成源码。原有受控签名冷读用父目录的 current-device.test.mjs，独立兼容控制不生成签名。

## 受保护安装准备

由管理员与各保管主体按原 isolated-operator 的身份独立性要求先核五个 GeneratedUID 对、身份约束和已核准独立 Node。IDENTITIES 为原安装复核记录中的 principals 对象原件，仅含 final 和 device 两组，不是服务审批。独立放置在受保护 0:0、0444、无写入 ACL 的只读文件中，IDPIN 取独立记录的 SHA-256。不要从被审安装的现状自行批准新身份。

1. 管理员从独立核过的只读介质，将 candidate 下的内容按原相对路径交付到 plan 所列 /Library/Application Support/YNX Wallet QA/IssuerReaders/$PIN 全新目录。文件 0:0、0444，目录 0:0、0755，不跟随链接、无扩展写入 ACL，不覆盖原件。普通 Wallet 不持有服务 UID。正式执行前由受保护程序和独立审核方核完整树与权限，不能从开发者 home 启动。
2. 逐一选 ID 为 481 或 484。仅前者承接原 ServiceCustody/root 的 enrollment，后者承接 DeviceCustody/profile。未安装时 before 拒绝。已装身份和读取图后可执行下面的预检，保存输出给独立审批人。

```sh
review_wallet issuer-install/layout.mjs before "$PIN" "$ID" "$IDENTITIES" "$IDPIN"
```

3. 先核原角色无在途、原操作台账与备份。只允许**独立核实从未初始化、首次单独获准**时准备 issuance 父目录。缺失、权限漂移或已有记录均不得当作首次。不确定时先恢复原安装和原 inode 证据，保持 UNKNOWN。已有父目录直接保留并核原记录，不追加首次标记。全新安装由管理员使用系统正常管理工具，在 before 的原目录 device/inode 未变前提下，先以排他新建方式保留 ISSUANCE-PARENT-V1 目录（0:0、0700），同步并保留原审核记录，再排他新建同一层 issuance 目录（0700），仅对刚新建的空目录设置对应 481:481 或 484:484。中断后保留现场，禁止反复创建或清理。不得创建任何操作子目录或写入 entered 和 terminal。首个子目录由真正获批的签发服务通过原 openV2 接管。原 openV2 无法为服务创建缺失的私有父目录。
4. 确认对应角色已部署本次 ed7c601f… Device 版本宿主、对应 Node，保留原选择项、审核决定和 packet 的硬盘身份，执行下面命令，独立封存 journalParentSHA256 作为 JP。它包含父目录设备号、inode、创建时间、路径和权限，正常写新日志不改变这个锚点。不可在丢失后根据新目录重建 JP。

```sh
review_wallet issuer-install/layout.mjs inspect "$PIN" "$ID" "$IDENTITIES" "$IDPIN"
```

## 退出后只读核对

仅原保护服务账户通过受控调度执行，禁止在普通账户尝试提权或手工启动签发宿主。ROLE 与图中原部署路径一致，D 是原 release 决定文件，D_PIN 是其独立留存的摘要，MARKER 来自原签发选择报告。固定路径的 node 与 reader 自身要先由独立操作者核对。inspect 的 journalParentSHA256 必须与独立记录一致。只读 read 才允许原 Node 加载受保护的原 current-dirfd 模块，以 openV2Existing 读取。不得放宽 Native 或系统策略。

```sh
READER="/Library/Application Support/YNX Wallet QA/IssuerReaders/$PIN/reader.mjs"
env -i HOME=/var/empty PATH=/usr/bin:/bin "$ROLE/node" --no-addons --no-global-search-paths --disable-sigusr1 "$READER" inspect "$PIN"
env -i HOME=/var/empty PATH=/usr/bin:/bin "$ROLE/node" --no-global-search-paths --disable-sigusr1 "$READER" read "$PIN" "$JP" "$D" "$D_PIN" "$MARKER"
```

结果 HISTORICAL_SIGNATURE_VERIFIED 只证明过去同一签发操作的双签原件。不会打印原件，只返回摘要，不能证明当前身份仍有效或批准新交易。未找到、锁冲突、签名不匹配、原登记缺失以及任意不确定结果均不允许补签。共用 Root 在切换 Final 与 Device 前须先核清原件并完成受保护交接，替换原 use-approval.json 后旧引用将失配。必须保留原审批、目录身份和 UNKNOWN。此工具不保证在已丢失历史的机器上重建证明。
