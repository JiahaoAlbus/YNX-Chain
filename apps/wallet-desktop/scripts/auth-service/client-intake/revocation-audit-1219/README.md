# Wallet V4 原撤销记录只读核对

这是签发服务内部的独立候选。只交接本目录的两个 mjs 文件和说明。上级目录的 release 符号链接仅供本机离线测试解析原模块，禁止打包。集成时由原服务负责人审核完整图，在同一进程从与 release 同级的 revocation-audit-1219 目录载入。现有 attached.mjs、SDK、设备和网关文件均未改动。新目录还没有正式准入。

## 调用条件

签发服务私有启动路径在持有原 owner、resources、reference 且 retainWalletIntake 已成功时，才可准备一次。resources 由 product-pair-session-v4-source.js 的 walletResources 私有表持有，普通客户端及外部请求均无权提供。不要新增导出以绕过该要求。调用方还必须有获准的同一笔原始意向交接，持续持有原资料并在 assertFresh 中同步检查来源、账户和本次操作，失败即抛错。没有这些条件时保持未知。

```js
const readOriginal = await prepareOriginalRevocationAudit(owner, resources, reference)
const observation = await readOriginal(selection, noteOriginal, signal, assertFresh)
```

selection 是原冻结记录，严格包含 operationId、requestOriginal、registrationOriginal、sessionOriginal。noteOriginal 是原先经本机受保护存储解封并核对过的 revoke-intent 规范原文。没有从外部请求接收这些资料的入口。服务在受保护的原安装选择中取得两项独立引用和原审核包，从核实过的包中读取原申请号，重核请求、账户双公钥、登记、会话和意向。流程沿用原 observeOnce 的会话读取槽，等待超时不会提前释放未结束的读取。只向原 issuer 查询一次，不打开新会话或使用当前 GET 证明。

只有原 SDK 的 matching-committed-record 能表示找到该操作的历史提交记录。missing、entered、所有异常、过期、换源及关闭失败均保留 UNKNOWN，不授权重试、签名或再次撤销。当前 GET 的 403 同时涵盖会话失效和证明失败，503 或连接失败也不能证明撤销成功。普通客户端仍维持原逻辑。

## 离线验证

固定 host-01 的 release 摘要为 ecbd06a7b890493c2e6a93e6ef74da4da3725ff807f0fb1805bdac0e526aa9bf。只读取 assembled-02 的 INTAKE-HOST.json 摘要 bbf7a3679eb30b9492e6d39f81b2c7a0462a9b4bbc94ad5bca966885979cab28 所在冻结图。测试在独立目录执行，HOST 为已有 host-01，DESKTOP 为 apps/wallet-desktop，READER 为 issuer-1219/.qa/assembled-02。

```sh
"$HOST/node" --no-addons revocation-audit-1219/original.test.mjs "$DESKTOP" "$READER"
```

离线比较只输出 outcomeUnknown 为真的 DATA。控制使用公开样本，不建立签发身份。原图的 admittedServiceEntries 和 reviewedWalletRevokePolicy 目前为空。未装受保护接收端，也没有已获准的私有意向交接或真实 issuer 成功回执。未启动服务、执行审批、真实网络请求或原账户操作。
