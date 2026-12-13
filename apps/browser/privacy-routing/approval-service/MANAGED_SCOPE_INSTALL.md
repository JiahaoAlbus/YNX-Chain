# 受管测量范围交接

适用于 macOS 上已授权的原 A 发行负责人、本机受管管理员和独立复核者。工具仅管理 `ApprovalSource` 读取的 `nym.network-measurement.json` 或 `tor.network-measurement.json`。它不会启动浏览器、申请系统权限、安装服务、读写密钥、产生签名、重启进程或签发生产资格。原有全拒观察、正式证据文件和消费日志保持原样。

## 发行和权限前提

- 原 A 确认同版正常发行应用、已签名的过滤扩展及系统授权、批准服务和已审核的在线决定公钥与独立审核公钥。服务可执行文件在 `/Library/PrivilegedHelperTools/com.ynxweb4.browser.routeapproval`。同版 `build-approval.py` 的 `evidence-intake` 仍须由发行方以同一 Team 的 Developer ID 正式签署。标识须为 `com.ynxweb4.browser.routeapproval.evidence-intake`。按[批准服务部署与侧件收件](MANAGED_ISSUER.md)完成同版签前映像核对、签后验收、公证和受管交付。构建输出中的未签版本无法执行本流程。
- 通过受管部署预置 `/Library/Application Support/YNX/RouteApproval`、下级 `consumed` 和 `managed`。这三个目录均为 root:wheel 0700，处在同一本机卷，禁止链接及额外 ACL。保留既有记录和权限边界。仅将获审的可执行复核程序放到 `managed/evidence-intake`。私有数据文件须为 root:wheel 0600 的单链接普通文件。应用、服务和工具安装路径须由 root 控制，不得允许他人写入。系统自带的 Library、Application Support、Applications 按受信的管理员组处理。
- 管理员在受管会话中使用已核验的解释器和受保护的工具副本，真实与有效用户、组均为 0。勿以管理员权限执行开发工作树、下载目录或其他用户提供的脚本。工具本身不提权。确认系统本地时间准确、无其他安装器正在写同一槽位。并发调用只在本工具操作期间互斥，争用立即退出。服务的正常只读检查和一次性日志写入不需要抢锁。
- 从独立发行记录取得 Team、服务签后二进制 SHA-256、同版复核工具签后二进制 SHA-256、模式应用 `Contents/MacOS/YNXBrowserNative` 和扩展 `Contents/MacOS/YNXPrivacyFilter` 的签后原始文件 SHA-256。所有摘要均为小写 64 位十六进制。不能用现场不明文件自算的值作为信任来源。过滤器的公钥和服务 CDHash 须与原发行输入一致。

## 首次请求与独立复核

下面为 zsh 或 bash 的调用示例。先在受管会话提供发行变量、安装在 `/Applications` 下的主应用和过滤宿主绝对路径以及被授权的受控站点。路径可包含空格。保留每条命令的返回码和受管记录，严禁将目录内容、设备绑定、身份或签名贴到共享日志。

```sh
umask 077
tool=(/usr/bin/python3 -I -B -S "$REVIEWED_TOOL/managed_scope_install.py")
issuer=(--team "$TEAM" --service-sha256 "$DAEMON_SHA")
release=(--app "$BROWSER_APP" --filter-host "$FILTER_HOST_APP"
         --intake-sha256 "$INTAKE_SHA" --role-sha256 "$ROLE_SHA" --provider-sha256 "$PROVIDER_SHA")
mode=nym
"${tool[@]}" status --mode "$mode"
```

仅当 `status` 显示 `ABSENT` 且 `barriers` 为空时，才可生成新链的初始请求。若已有受管签署流程生成的原始初始请求，可直接交付该请求和原始签名，无须重建。原链仍有未决写入或未知结果时不可开启新链重放。

```sh
"${tool[@]}" draft --mode "$mode" "${issuer[@]}" "${release[@]}" \
  --expect absent --host "$REVIEWED_HOST" --response-sha256 "$EXPECTED_BODY_SHA"
```

`status` 不抢写锁，返回的是当时的状态。`barriers` 报告 `issuer-transition.json`、`key-transition.json`、`issuer-paused.json` 和本路线 `<mode>-scope-transition.json`。遇到任一标记均拒绝 `draft`、`export` 和 `install`，写入时会再次检查。`status`、`service-check` 与已授权的保护性 `revoke` 仍可按各自的身份和前像要求执行。暂停标记只限制新材料交接，不能作为在途流量已停止的证据。

`draft` 通过原 `evidence-intake --network-measurement-request` 核对实际安装副本，Nym 首个范围固定为 `nym-directory-only`，Tor 为 `single-https-get`。用返回的 `requestSHA256` 作为 `REQUEST_SHA`。初始 Nym 仅允许目录阶段，目录签名不能用于后续操作。将 `managed/<REQUEST_SHA>.request.json` 原字节通过正常受控渠道送独立复核者。不要移交消费索引和旧身份记录。

独立复核者逐项核对实际版本、设备、组件、有效期、前一阶段真实收尾证据、端点、动作与可能产生的状态变化。后继操作的细节在 Base64 解码后的 `nymStage` 中。只有明确批准后，才由独立的原有离线 Ed25519 系统对 ASCII 字节 `YNX/P05/measurement-network-scope/v1`、单个 NUL 和完整请求原文字节顺序拼接后签名。严禁重新排版、附加换行、改写有效期或只签摘要。复核者提供独立确认的请求和签名摘要。授权管理员通过原有受管导入流程独占存放 `managed/<REQUEST_SHA>.sig`，内容仅为原始 64 字节，并保留此前文件。已有初始请求也按上述命名和权限导入。签名、证据、私钥均不得进入命令行。

## 安装及后继交接

`EXPECTED` 为目标文件完整已签封装的 SHA-256。只有首次新建时可为 `absent`。它与待签请求的 `REQUEST_SHA`、独立签名原字节的 `SIGNATURE_SHA` 用途不同。

```sh
EXPECTED=absent
"${tool[@]}" install --mode "$mode" "${issuer[@]}" "${release[@]}" \
  --expect "$EXPECTED" --request-sha256 "$REQUEST_SHA" --signature-sha256 "$SIGNATURE_SHA"
```

仅 `INSTALLED_ON_DISK` 证明文件换件并回读。将 `envelopeSHA256` 记作下一步 `EXPECTED`。原 Browser 负责人按正式测量入口仅消费请求摘要，在原设备、原实例中执行。首次请求起整条链最长 300 秒。所有后继继承同一起止时间，服务与过滤器独立复核，超时即停止。每次授权只对应一次操作和全新 Root。

Nym 进程发出 `proposeNymStage` 后仍须保持同一实例存活。管理员执行下列命令。

```sh
"${tool[@]}" status --mode nym
```

观察到 `PENDING_UNVERIFIED` 时，用其 `pendingSHA256` 核对原受管申请并设为新 `REQUEST_SHA`。上一步 `envelopeSHA256` 仍须与 `EXPECTED` 一致。工具在 root 私有 `consumed` 中检查旧编号、旧编号的 `.next`、新编号的 `.index` 与 `.request.json`。它按原协议重算上一阶段完整请求和关闭回执摘要。此检查无法独立证明内核已断流、子进程已回收或本地保存成功，原进程、过滤器和复核者仍各自核实这些事实。

```sh
"${tool[@]}" export --mode nym "${issuer[@]}" "${release[@]}" \
  --expect "$EXPECTED" --request-sha256 "$REQUEST_SHA"
```

按上一节复核本次导出的**完整新请求**。取得本次独立签名并按原约定导入后执行下列命令，不能复用上一步签名。

```sh
"${tool[@]}" install --mode nym "${issuer[@]}" "${release[@]}" \
  --expect "$EXPECTED" --request-sha256 "$REQUEST_SHA" --signature-sha256 "$SIGNATURE_SHA"
```

原实例在等待期间通过正常服务回查新摘要。每一步都须先获独立批准。实际网关列表决定是否需添加或切换。不能跳过本地列表，也不能提前申请受限运行时请求。Tor 不接受后继申请。任一方拒绝、原实例丢失、身份变化、服务中断、时间不足或副作用状态未知时，保存首因并停止该链，不延长时限或自动重试。

## 撤销和重启观察

管理员按原签发记录和 `status` 核对当前完整封装摘要，使用实际模式和对应 `EXPECTED` 撤下当前材料。失效签名无需重新签署。仅凭 `REMOVED_ON_DISK` 无法推断运行中会话已撤销。原负责人必须另查服务续期停止、过滤器撤权和实际关闭回执。若服务签名或磁盘安全检查失败，保持受阻并请原发行方走受管事故处理流程。

```sh
"${tool[@]}" revoke --mode "$mode" "${issuer[@]}" --expect "$EXPECTED"
"${tool[@]}" service-check "${issuer[@]}"
```

需要观察已独立获准的维护重启时，先确保没有正在使用的原链，再在维护前运行下列命令。服务原持有人在单独的已授权渠道执行维护。工具仅观察已有实例和新实例的 PID、签名要求、服务摘要及 launchd 配置。服务未运行、无法确认变更或超时均无成功结论。成功也不代表 Keychain 可用、过滤器已激活或浏览器获准联网。重启后核对 `status`、先前保存的摘要与消费记录，不重放旧请求。

```sh
"${tool[@]}" service-check "${issuer[@]}" --wait-restart 60
```

## 失败保全和离线检查

每次写入前核对明确前像。原始签名由同版 `evidence-intake --attach-network-measurement` 验证，安装时还会新建一份本机核对请求以比对同版实际绑定。新建采用排他原子改名。后继使用同卷原子交换，旧封装留在 `managed/tx-*/<模式>.network-measurement.json`。安装交换前预留本路线事务标记，核对落盘结果后方可归档该标记。撤下的文件留在相应事务的 `retired.json`。保护性撤下不会清除既有未决事务。预留记录 `managed/seen-*` 和服务的 `consumed` 始终保留。不得删除、覆盖、回填旧件或清理未决事务。

退出码 0 只表示该步完成。1 表示拒绝或观察未获确认。2 表示已进入事务且结果未知。中断、断电、无回执同样按 UNKNOWN 处理。先用 `status` 只读核对当前封装、事务目录、预留和消费日志，结合原持有人记录确定真实结果。若证据不完整，禁止自动重试。测试仅检查无权限、解析与拒绝分支。可从该目录纳入现有 CI。

```sh
/usr/bin/python3 -I -B -S test_managed_scope_install.py -v
```
