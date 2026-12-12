# 离线核对路由证据

原发行审核者在被测 Mac 上运行此工具。准备该发行版本正式使用的 `ReleasePins.swift`、已签名的 Tor 或 Nym 模式应用、同版过滤扩展和离线审核者签署的证据封套。将从独立发行渠道收到的 `ReleasePins.swift` 作为编译输入。它应定义 `ApprovalPins.releasePins`，携带 Team ID、在线决定公钥和独立离线审核公钥。保管私钥的系统无需参与。

从本目录构建独立核对工具。用本机发行目录替换命令中的路径。

```sh
xcrun swiftc -swift-version 6 -parse-as-library \
  -DYNX_OFFLINE_EVIDENCE_INTAKE -DYNX_APPROVAL_RELEASE \
  Evidence.swift EvidenceIntake.swift /reviewed-release/ReleasePins.swift \
  -o ./evidence-intake

./evidence-intake "/reviewed-release/Nym Route.app" \
  "/reviewed-release/Filter Host.app/Contents/Library/SystemExtensions/com.ynxweb4.browser.routefilter.provider.systemextension" \
  "/reviewed-evidence/nym.evidence.json"
```

传入文件的实际路径。工具从模式应用、内含的 `YNXBackendStartGate` 及过滤扩展重建浏览器使用的八个绑定字段。它核查 Developer ID 与 Team、应用签名中的组件摘要、当前 OS 版本、设备与在线公钥绑定，再由 `ReviewedEvidence` 验证离线签名、有效期及全部实测项目。

退出码 0 表示输入的签名证据与本机及这组发行制品匹配；1 表示校验拒绝；64 表示参数用法错误。输出只含状态和模式。正式安装、系统过滤授权、在线决定签发及真实窗口验收仍走原流程。
