# Wallet macOS 申请收件服务的隔离审核包

本包是本机受控测试的独立服务组件。用户钱包不需要安装此包。当前准备阶段没有登记任何身份或批准，没有启动系统服务。包体没有安装脚本、启动项、收件记录、账户数据或任何实际签发材料。原服务 SDK 的 10,427 项完整内容含固定公开测试向量，不能拿来建立真实身份。受信任的安装者应独立确认包来源。单靠摘要一致不能取得安装权或签发权。

## 离线复核

在本目录以普通账户运行。N 使用已审本机 arm64 Node 26.7.0 和 OpenSSL 3.6.4，文件摘要 af2ae32b3a2d58e945a6d7620ee1af5f89826211ffa842c10afacd88a5bf6ffd。READER 是原 issuer-1219/pack.mjs 生成且清单摘要为 bbf7a3679eb30b9492e6d39f81b2c7a0462a9b4bbc94ad5bca966885979cab28 的组装目录。PROGRAMS 使用首次审查的激活器 dc75fa2a6f881d68140169a97e9d86ce4cb31b419332bcfd4559d25ce7b0c0e4 和相同 Node。重新编译改变哈希必须重新审核。LICENSES 提供同一 Node 与 OpenSSL 的原许可证。QA 是自有的空闲 0700 工作目录，使用规范绝对路径。命令不写目标系统目录。

```sh
umask 077
review() { env -i PATH=/usr/bin:/bin HOME=/var/empty "$N" --no-addons --no-global-search-paths --disable-sigusr1 "$@"; }
review inspect.mjs status
review --test controls.test.mjs
review build.mjs "$READER" "$PROGRAMS" "$LICENSES" "$QA/build"
review verify.mjs "$ARCHIVE" "$INDEPENDENT_SHA256" "$QA/check"
B="$QA/check/expanded/Payload"
/usr/bin/python3 -I -B fd3.py "$B/node" "$QA"
review ../issuer-1219/socket.test.mjs "$B/reader" "$MANIFEST_PIN" "$TEST_APP" "$QA"
```

ARCHIVE 是 build 生成的 Wallet-Intake-Review-bbf7a3679eb30b94.pkg。INDEPENDENT_SHA256 使用审核方另行取得的包摘要。MANIFEST_PIN 取上述完整清单摘要。TEST_APP 必须是本次可独立核对的测试应用安装路径。最后两项只在普通账户用隔离 socket 和公开测试输入验证代码，不检查真实系统授权。verify 检查包内原始归档的每项及 BOM 权限、程序依赖、公开 SDK、目录插件摘要，并在解包目录运行签发方输入读取器的离线自检。它没有加载目录插件，更不能证明用户身份或交易授权。

## 系统验收顺序

1. 先用 `review inspect.mjs status` 获取当前状态。发现旧服务目录、受保护历史、现有 plist 或身份冲突时，停止首次部署，转入原安装维护路径。即便整机还原后未见任何目录，仍需独立确认是新设备或全新授权安装，不得推断旧记录不存在。
2. 如确认安装候选，由系统管理员审查并按 macOS 正常流程安装无签名离线包。包的唯一目标是 `/Library/Application Support/YNX Wallet QA/IntakeCandidates/bbf7a3679eb30b94`。任何现有同名目标均不能覆盖。安装后运行 `review inspect.mjs candidate`。候选目录中没有收件人身份和自动启动程序。
3. 独立审查人员需授权独立非登录用户和主组 `_ynxwintake`，隐藏用户，家目录 `/var/empty`，shell 为 `/usr/bin/false`。不要兼任签发、密钥托管、管理员或客户端职责。授权一个专用提交组 `_ynxwsubmit`，仅纳入明确允许的隔离测试登录用户，不包含收件者或其他服务。审核数值 ID、GeneratedUID 和组成员关系。当前工具不会创建任何主体。完成后再次从独立私有工作目录运行原 `../issuer-1219/launcher.mjs` 准备 plist。此步必须先于创建实际服务目录，缺主体时只有 unconfigured.xml，绝不能把它改名作为启动配置。核对真实配置中的数值及独立复核的清单摘要。
4. 由普通审核者运行 `review inspect.mjs first` 取得 identity 摘要。命令要求候选及真实主体都已存在，并要求实际服务目录和 plist 都不存在。这是独立检查，不能消除后续并发。实际安装人员须以系统受保护的独占首次创建方式操作，禁止覆盖、合并、递归修权或复建历史。遇到已存在对象、中断或身份变化，保留现场，状态按 UNKNOWN 处理。不要重跑首次部署。
5. 独立确认后将已核候选中的 node、activate、reader 及两个许可证按原层次安装到首次创建的 `/Library/Application Support/YNX Wallet QA/Client Intake`。根及所有静态目录 root:wheel 0755，node 和 activate 为 0555，其余普通文件 0444。只保留原清单内的唯一 SDK 相对链接。静态树不可有附加 ACL。由安装者仅在确认没有既有历史的全新安装中独占预建 records 及 records/received-v1 为收件用户及其主组 0700。实际配置使用 `/Library/LaunchDaemons/com.ynxweb4.wallet.qa.intake.plist`，root:wheel 0644。禁止由钱包自行配置，禁止覆写任一旧目录或启动项。
6. 启用前，受控收件身份运行 `review inspect.mjs cutover "$IDENTITY"`。检查所有目录权限、组表、静态图和真实配置，独立留存输出的 historySHA256 及 releaseSHA256。检查只读目录元数据，不读取任何申请正文。缺少任一目录或对照记录时先找原件。由于角色使用非登录账户，此操作应通过已批准的服务管理通道，在经过审核且无用户可写依赖的诊断代码副本上执行，不能将私有开发工作树授予该角色。实际服务启用仍由本人及获准的系统管理员独立完成。
7. launchd 的 Intake 槽绑定专用 receive.sock，属主是收件 UID，属组是提交 GID，权限 0660。原激活器仅把这一已绑定 socket 交到 fd 3。收件身份运行 `review inspect.mjs reopen "$HISTORY_SHA256"` 核对冷启动使用原历史目录。切换到实际测试登录用户，运行 `review inspect.mjs client "$RELEASE_SHA256"` 检查原钱包连接条件。此检查不发送申请，不判断服务响应成功。之后再从钱包界面提交唯一新申请，重启时只查询原操作。原包离线运行耗时和普通账户下的 fd 3 收发都不能替代真实服务首次启动与 4.5 秒超时验收。

受保护部署前检查要求本机目录服务能覆盖完整搜索域。如果已有共享目录、远程目录、组继承或受保护管理机制，应由原负责人核实。该收件服务仅保留和匹配公开原申请，不持有用户凭据，不签发身份。后续独立的设备注册、映像和当前性审查沿原合同执行。
