# 离线核对路由证据

原发行审核者在被测 Mac 上运行此工具。先生成待复核请求，取得独立复核者对实测结果的签名后再验证。准备该发行版本正式使用的 `ReleasePins.swift`、已签名的 Tor 或 Nym 模式应用、同版过滤扩展。将从独立发行渠道收到的 `ReleasePins.swift` 作为编译输入。使用同一次 build-approval.py 产出的文件。它应定义匹配 CFBundleVersion 的 ApprovalPins.releaseBuildNumber 和 `ApprovalPins.releasePins`，携带 Team ID、在线决定公钥和独立离线审核公钥。保管私钥的系统无需参与。

发行构建已提供 evidence-intake。若要单独构建，使用同一版本的以下输入。用本机发行目录替换命令中的路径。

```sh
xcrun swiftc -swift-version 6 -parse-as-library \
  -DYNX_OFFLINE_EVIDENCE_INTAKE -DYNX_APPROVAL_RELEASE \
  Evidence.swift EvidenceIntake.swift /reviewed-release/ReleasePins.swift \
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
