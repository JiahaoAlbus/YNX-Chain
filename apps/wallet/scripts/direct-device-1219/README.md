# 设备隔离链只读入口

仅供 Android 的 `deviceLab` 构建使用。应用 ID 为 `com.ynxweb4.wallet`，版本为
`1.0.63-testnet-preview-device-lab`（69），禁用调试，原桥名称为 `YNXIsolatedLedger`。
JS 端需核对上述全部条件及 `transport === "tlsPhoneLab"`，用户选定本地账户并明确发起查询后才调用
`observe(owner)`。此接口只接收公开地址。它不建立设备身份，不批准交易，不提供发送或自动重试入口。

## 输入和装配

由隔离网络负责人从同一次部署取得原配置、指定 IPv4、前缀和公开叶证书 DER。通过独立交接核对两个原文件的
SHA-256 小写十六进制摘要和子网，不能将网络返回值用作信任依据。证书私钥留在服务器端。
以下命令在此目录执行，六项入参均为字符串，两个文件使用绝对路径。输出目录必须全新或内容逐字节相同。

```sh
node prepare.mjs "$CONFIG" "$CONFIG_SHA256" "$LEAF" "$LEAF_SHA256" "$HOST" "$PREFIX" "$OUT"
bash test/check.sh "$CONFIG" "$CONFIG_SHA256" "$LEAF" "$LEAF_SHA256" "$HOST" "$PREFIX"
```

- 沿用 `../prepare-direct-ledger.mjs` 的原始六项无证书参数流程，为该变体单独生成 `isolated-ledger.txt` 及 arm64 运行库。它固定原 Core 和原配置中的 native genesis、Comet genesis、迁移状态三项摘要。
- 同次运行本目录 `prepare.mjs`，将本目录 `java/` 与 `$OUT/java/`、原 LedgerObserver 和 LabRuntime 合编，将 `$OUT/assets/` 与原账本资源合包。不要混入模拟器或正式的其他 LabTransport 实现。原 JNI 入口要求保持类名 `com.ynxweb4.wallet.LabTransport` 和方法 `hasRuntime`。
- 沿用禁止明文、备份及外部深链的隔离变体清单和网络配置，核查合并包中有 INTERNET 及 ACCESS_NETWORK_STATE。保留正式版本原有的 `reviewedDevice` 限制。
- 验包时用相同六项参数数组调用 `verifyDeviceAssets(args, entries, extract)` 和 `verifyDeviceDex(args, entries, extract)`。entries 为原始 APK 条目名列表，extract 按名返回原始 Buffer。对比两份返回值与 `deviceInputs(args).receipt`，另外核实 APK 签名、原生库、版本、合并清单与 UI 入口。DEX 标记用于定位旧构建残留，不能证明代码完整性。
- 配置、地址、前缀或证书变化均须重新核对输入，生成新的构建目录及安装包。设备没有修改服务器、跳过 TLS 或降级的开关。

## 现场边界

支持 RFC1918 单个单播地址，前缀 24 至 30，排除 10.0.2.2。HTTPS 端口为配置端口加一。
证书须为当前有效、最长 24 小时、自签 P-256 SHA256、CA:FALSE 和 digitalSignature 为 critical、
只含 serverAuth 及一个精确 IP SAN。客户端只信任内存中该叶，复核完整 DER、SPKI、主机及有效期。
手机应以同前缀 Wi-Fi 为默认网络，直连目标且无 VPN。若本地网络授权受系统限制或路由不符，查询会失败。

每次只允许一次对原 `committed-observation` 路径的 GET。连接绑定原网络和本地地址，在连接、握手、发起读取和交付结果时复核网络、网卡、路由和时限。切换期间的失败需用户重新查询，不把中断折算为零。认证范围仅为该隔离节点及部署数据，不能推断独立共识最终性、设备强认证或生产资格。

`test/check.sh` 只处理公开输入，使用本机已有的 Kotlin 2.1.20、RN 0.86、SDK 36 和构建工具缓存。
它运行 Node 与 JVM 控制，并使用原 LedgerObserver 和 LabRuntime 独立编译、检查 DEX 标记。若尚无 deviceLab BuildConfig，仅引用 custodyLab 的字段定义做编译检查，入口仍拒绝该变体。控制不能代替实际 APK 校验、用户发起的真机网络访问和切网验收。
