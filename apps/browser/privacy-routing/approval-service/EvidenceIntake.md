# 离线核对路由证据

原发行审核者在被测 Mac 上运行此工具。先生成待复核请求，取得独立复核者对实测结果的签名后再验证。准备该发行版本正式使用的 `ReleasePins.swift`、已签名的 Tor 或 Nym 模式应用、同版过滤扩展。将从独立发行渠道收到的 `ReleasePins.swift` 作为编译输入。使用同一次 build-approval.py 产出的文件。它应定义匹配 CFBundleVersion 的 ApprovalPins.releaseBuildNumber 和 `ApprovalPins.releasePins`，携带 Team ID、在线决定公钥和独立离线审核公钥。保管私钥的系统无需参与。

发行构建已提供 evidence-intake。若要单独构建，使用同一版本的以下输入。用本机发行目录替换命令中的路径。

```sh
xcrun swiftc -swift-version 6 -parse-as-library \
  -DYNX_OFFLINE_EVIDENCE_INTAKE -DYNX_APPROVAL_RELEASE \
  Evidence.swift MeasurementScope.swift EvidenceIntake.swift /reviewed-release/ReleasePins.swift \
  -o ./evidence-intake

mkdir -m 700 /reviewed-evidence/private
./evidence-intake --request "/reviewed-release/Nym Route.app" \
  "/reviewed-release/Filter Host.app/Contents/Library/SystemExtensions/com.ynxweb4.browser.routefilter.provider.systemextension" \
  "/reviewed-evidence/private/nym.request.json"
```

请求文件只能写入当前用户独占的 0700 目录，权限为 0600，不覆盖已有请求。文件包含设备绑定摘要、两把公钥的指纹、版本与待测项目，按设备敏感材料处理。Tor 与 Nym 各生成一份。生成请求的退出码 0 仅说明已生成待测清单。请求不授予联网权限，不能当作已签署证据安装。缺少正式配置的构建将拒绝生成请求。

完成同版受控实测、独立复核并收到签署文件后执行下列命令。

```sh
./evidence-intake "/reviewed-release/Nym Route.app" \
  "/reviewed-release/Filter Host.app/Contents/Library/SystemExtensions/com.ynxweb4.browser.routefilter.provider.systemextension" \
  "/reviewed-evidence/nym.evidence.json"
```

传入文件的实际路径。工具从模式应用、内含的 `YNXBackendStartGate` 及过滤扩展重建浏览器使用的八个绑定字段。它核查 Developer ID 与 Team、应用签名中的组件摘要、当前 OS 版本、设备与在线公钥绑定，再由 `ReviewedEvidence` 验证离线签名、有效期及全部实测项目。

在验证模式下，退出码 0 表示输入的签名证据与本机及这组发行制品匹配。1 表示校验拒绝。64 表示参数用法错误。输出只含状态和模式。正式安装、系统过滤授权、在线决定签发及真实窗口验收仍走原流程。

## 首次实测的全拒确认

这一步使用同一正式安装版，确认过滤器能否先建立全拒状态。它不要求已有 15 项证据，也不授予联网或正式使用权。必须用已审的同版工具及同设备操作。不要用测试数据替代未签发的文件。

1. 由受管安装器准备系统服务的私有目录 /Library/Application Support/YNX/RouteApproval/consumed。目录由 root 所有，权限 0700，保留历次一次性编号。清理或回滚该目录会破坏防重放保证。运行前由授权管理员完成系统过滤器的激活和设置回读。
2. 下列 MODE 是 tor 或 nym，ROLE 是对应已安装的模式 App 绝对路径，PROVIDER 是同一安装目录内已签名的系统扩展，PRIVATE 是审核员的独占 0700 工作目录，HOST 是复核者实际控制的 HTTPS 主机。每次使用全新输出目录。核对设备、团队、模式、目标所有权、版本和父应用代码摘要后开始。当前版本仅支持 observe-deny-only。

~~~sh
umask 077
./evidence-intake --measurement-request "$HOST" dns "$ROLE" "$PROVIDER" "$PRIVATE/$MODE.request.json"
~~~

3. 在五分钟内，独立复核者以受管的离线 Ed25519 密钥对 ASCII 域 YNX/P05/measurement-scope/v1 后接一个 NUL 字节和未改写的请求原文签名。签名只返回原始的 64 字节。复核者留存原文并独立确认摘要，过期即废弃。公开信息、命令行参数及安装包不包含私钥。

~~~sh
./evidence-intake --attach-measurement "$PRIVATE/$MODE.request.json" "$PRIVATE/review.sig" "$PRIVATE/$MODE.measurement.json"
~~~

4. 经系统管理员审核后将签署范围以 root 所有的 0600 文件安装在 /Library/Application Support/YNX/RouteApproval 目录内，文件名限定为 tor.measurement.json 或 nym.measurement.json。请勿覆盖有效范围或写到正式证据文件。服务每次确认都重新验证范围。撤销时通过管理员流程退役该范围并保留使用记录。
5. 只将步骤 2 原文的 SHA-256 传给相应模式应用。保存独占文件中的原始成功或失败记录。应用在同一实例中校验安装、捕获身份、预登记全拒、请求一次观察、验证签名、关闭和回读。无有效响应、进程退出未知、记录缺失或关闭不明都要保留，不能视为测试成功。

~~~sh
digest=$(/usr/bin/shasum -a 256 "$PRIVATE/$MODE.request.json" | /usr/bin/awk '{print $1}')
/usr/bin/open -n -W --stdout "$PRIVATE/observation.json" --stderr "$PRIVATE/failure.log" "$ROLE" --args --ynx-routed-measurement "$digest"
~~~

这两个输出仅反映预登记。App 不创建 WebView、不启动代理，也不把测量回复转换成正式资格。后续受控流量测量还需独立出口隔离、网络和站点观察、受限的后端与目标授权及实机核验。以上步骤不能替代这部分。
