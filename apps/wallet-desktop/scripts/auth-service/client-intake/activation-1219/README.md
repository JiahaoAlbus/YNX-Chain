# 收件服务安装后复核

本工具核对受控 macOS 收件服务与钱包保存的同一份公开申请。收到申请只说明服务保留了原件。设备身份、当前授权、双签或交易均须走各自的独立审批。此处没有安装、建号、启用服务、签发、补写原记录的命令。

## 非特权离线验证

沿用 [原包核验](../installer-1219/README.md) 中的 B、TEST_APP 和 QA。B 指向经过独立核验的解包目录，QA 是本人持有的 0700 临时目录，均用规范绝对路径。以本目录为起点运行，服务无需启动。

```sh
umask 077
N="$B/node"
review() { env -i HOME=/var/empty PATH=/usr/bin:/bin "$N" --no-addons --no-global-search-paths --disable-sigusr1 "$@"; }
HERE="$PWD"
(cd "$QA" && review --test "$HERE/draft.test.mjs" "$HERE/observation.test.mjs")
/usr/bin/python3 -I -B inherited.py "$N" "$QA"
review original.test.mjs "$B/reader" "$TEST_APP" "$QA"
```

这些检查只用公开测试资料和隔离进程。两个测试进程各自继承同一监听文件描述符，均须拒绝识别成受控进程。应用与服务的两个实际模块必须字节一致。原申请、已发送记录和已有回执分别核对，错误或缺少发送记录时不能发包。

## 独立操作员入口

从 apps/wallet-desktop 相对目录按 operator.sha256 仅取列出的九份源码，放在独立复核、root 持有且无额外写权限的操作工具目录。原包保持不变。清单本身也须独立核对，本版 SHA256 为 b4c805904ecacbd2eaf2c8ac5cab02c62ef8f86e84f8c9c8dd9e1b84dfad91f3。服务账号不得加载用户可改的工具、临时解包树或开发工作目录。各角色通过已批准的非提权运行渠道分别执行下列命令，N 改用经审核安装的候选或正式服务目录里的 node，复用上面的 review 定义和 umask。

```sh
cd "$OPERATOR_ROOT" && shasum -a 256 --check "$INDEPENDENT_MANIFEST"
cd scripts/auth-service/client-intake/activation-1219
review ../installer-1219/inspect.mjs status
```

**只适用于经独立确认的全新安装**。如有旧记录、系统还原、安装中断或缺少原始对照资料，保留现场和 UNKNOWN，禁止重建或重试首装。按原包说明先人工核实并安装只供审查的候选，批准隔离收件用户及主组 _ynxwintake、提交组 _ynxwsubmit。提交组 GID 必须大于 100，登录提交者的当前进程须具备该组权限，收件者仅拥有专用主组。若实际目录或有效组不同，停止并交给原系统管理员核查。

1. 由实际提交用户在独立审核者核实主体后执行 `review ../installer-1219/inspect.mjs first`。用另行保存的 identity 运行 `review draft.mjs "$IDENTITY" "$NEW_REVIEW_DIR"`。新目录位于本人主目录下，直接父目录须为本人 0700。只输出一份私有 intake.review-only.plist，无需重新编译或运行激活器。中断后不要使用残留的草稿。
2. 另由获准安装者核对草稿摘要、原清单、成员和候选，按原包第 5 步独占建立静态树、records 和 records/received-v1 以及受保护的正式 plist。用户目录内的草稿不能直接加载。收件身份在启动前执行 `review ../installer-1219/inspect.mjs cutover "$IDENTITY"`，独立保存 historySHA256 和 releaseSHA256，后续不可从当前现场重新推算。
3. 由获准系统管理员确认并在系统 launchd 域加载已核的 com.ynxweb4.wallet.qa.intake 作业。唯一启动入口为受保护 Client Intake 目录的 activate 与原清单摘要，launchd 传入 Intake 套接字，激活器将其作为描述符 3 传给固定 node 和 host.mjs listen。禁止从命令行手工绑定或直接运行 listen。首启或重启后等待主进程完成校验，收件身份执行 `review resume.mjs watch "$HISTORY_SHA256"`。这是进程与静态图的观测，不能证明已处理任何申请。
4. 在 Wallet 正常界面仅对首次申请由用户主动提交。重启、断线或已发送后都只按原操作查询。收件身份执行 `review resume.mjs original "$HISTORY_SHA256" "$OPERATION_ID"`，独立保留原件 reference、当前 processStamp 和 releaseSHA256。重启后必须重新观测当前进程，对照原有 reference 及原有两项安装摘要。
5. 实际提交用户执行 `review resume.mjs lookup "$RELEASE_SHA256" "$OPERATION_ID" "$PROCESS_STAMP" "$REFERENCE" "$JOURNAL"`。JOURNAL 是原钱包资料目录下 wallet-client-applications-v1 的规范绝对路径。只发一次查询，4.5 秒到期。返回 original-ack-matched 才表示同一收件回执匹配，工具不补写本地回执。若本地尚未保存，由原账户在 Wallet 中使用原申请查询功能续收。

运行中按受保护配置、进程父级和有效身份、监听文件描述符、实际映射的 Node 文件及启动参数交叉核对。进程观测是操作诊断，不提供身份认证。工具访问权限受限、观察对象变化、收件原件缺失、连接中断或超时，都保持 UNKNOWN。不要因此移除原申请、扩大权限或重复提交。
