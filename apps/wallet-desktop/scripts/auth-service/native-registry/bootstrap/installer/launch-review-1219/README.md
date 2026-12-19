# Wallet Final 启动前只读复核

本程序只补齐 first-operator 普通身份不能读取的两项和相邻的部署检查。对应原有隔离测试版 Final 三个职责。实际启动仍由独立保管方决定。程序不提权、不写文件、不执行已安装的程序、不访问钥匙串或密文正文，也不申请服务权限。代码审核人需先通过独立渠道审核检查器本身、报告摘要及发行输入。

## 普通用户可执行的离线验证

在本目录用现有 Node 运行。最后一个参数可省略，省略时仅运行与公开包无关的控制。提供参数时，测试读取该目录中的两个公开展开包及 joint/release，不加载包中的程序。

    node --no-addons --no-global-search-paths --disable-sigusr1 check.test.mjs ../../.qa

## 管理方接入

仅供已受独立审核的管理程序调用。固定根为
`/Library/Application Support/YNX Wallet QA/ServiceCustody`。
不接受替代根、服务程序位置、角色、日期或放行开关。不得在普通客户端或开发终端发起实际启动。

检查程序独立于部署树，只依赖 Node 内建模块和系统 /bin/ls。审核方使用独立受保护的 Node 26.7.0 arm64 / OpenSSL 3.6.4，原摘要 af2ae32b…，程序权限 0500 或 0555。程序、check.mjs 和受控交接文件均要求 root:wheel 单链接、无附加 ACL，祖先由 root 保护，拒绝别名及非所有者可写。check.mjs 及 UNINSTALLED.json 使用 0400 或 0444。报告从原审核工作区按原字节交付到独立受保护的目录，禁止改动原文件或补写批准。交接路径必须为绝对路径且末级名称为 UNINSTALLED.json。使用原已授权管理员上下文，环境仅 HOME=/var/empty 和 PATH=/usr/bin:/bin。

参数序列如下，前四项为 Node 自身参数及本入口，后四项由交接流程提供。

    --no-addons --no-global-search-paths --disable-sigusr1 /受保护绝对路径/check.mjs N|R /受保护绝对路径/UNINSTALLED.json REPORT_SHA256 INDEPENDENT_SHA256

两个摘要均以独立核定的小写 64 位值传入。报告校验和不能作为审批。程序不接受待检者现场计算的摘要作为授权依据。

* N 仅接 first-operator/inspect.mjs 的第二份复核报告，全部 selectionExists 为 true。第二个摘要为首次审核计划 b9b6dba421fa8d85240d921dd1e857d9a78ba9c6694e628a33591857a52c8ce3。三角色 UID/GID 为 481、482、483，目录、操作和 owner 必须独立。要求所有 FIRST-USE 尚未出现、三个 sealed 原目录为空且 ctime 与首份审批相符。任何一次尝试后整组不得重做。
* R 仅接 final-issuer-1219/final.mjs 的已选定报告。第二个摘要为原独立发行决定摘要。仅限 root 的 enrollment 或 profile 的 profile。拒绝空图、current、Device、开发身份及替换后的操作。检查 FIRST-USE 单字节 N、首用公开证据与当前 use 决定、角色专属封存目录及文件元数据，检查 issuance 下原 body 摘要路径是否已占用。若已占用或无法辨明，由原角色走 final-issuer-1219/recover/read.mjs 只查原结果，不重新签发。
* 两种模式均检查每项启动文件、独立 selector 及审批原件、安装图和启动摘要顺序。R 额外将原编译器产生的两处变更在内存中精确反推，确认还原后全部 10433 个文件仍与基线一致，重核独立决定、原请求、审批和登记快照原文的受保护引用和窗口。所有操作只读。已封存的密文一致性仍由原 SDK 在实际 bind 时核对。

退出码 0 且 LAUNCH_FILES_MATCH 只表示读取时的材料匹配。程序不检查目录服务 GeneratedUID、口令与组成员变动，不判断审阅人与申请人是否独立，不验证签名资格、链上当前性、设备身份或实际执行结果。原 first-operator/audit、受信安装审核和业务审批均须保留。报告不跨时间或进程授予权限。退出码 1 保留第一拒绝原因。无论成功或失败，authorized、started、issued 和 retryAllowed 均为 false，operationResult 为 UNKNOWN。
