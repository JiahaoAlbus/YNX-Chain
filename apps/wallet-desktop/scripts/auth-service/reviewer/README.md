# 首次登记人工预审

本工具只读取公开资料，输出中文核对表。可以先看 WORKSHEET.zh-CN.txt。
原始资料应存放在受保护的本机目录中。不要提供口令、助记词、密钥或账户数据库。
测试结果、申请方自报的指纹和这张表都不能作为信任来源。

## 如何使用

在主机上使用固定的 service6、Node 26.7.0 和 OpenSSL 3.6.4。空白表可随时生成。

    node --no-addons review.mjs "$STAGE"

从正常钱包导出服务公钥登记的公开资料，核对账户和保险库编号。
请在预审时段开始前，用 exchange/prepare.mjs 产生的同一份原资料填写下列参数。

    node --no-addons review.mjs "$STAGE" "$PLAN_DIR" "$INDEX_SHA" \
      "$INPUT" "$INPUT_SHA" "$EXPORT" "$SELECTION_SHA" \
      "$ROOT_SPKI_SHA" "$CONSUMER_SHA" "$GATEWAY_SHA"

- PLAN_DIR 是预审包目录，末段为原操作号的 SHA-256。
- INDEX_SHA 对应 REVIEW-INDEX.json。INPUT 与 INPUT_SHA 是该次申请的原始公开输入及摘要。
- EXPORT 指向钱包导出的 selection.json 和 readback.json 所在目录。SELECTION_SHA 是独立保留的 selection.json 原摘要。
- ROOT_SPKI_SHA 来自实际保管方已核实公钥的 DER SPKI 字节。不得拿 root.json 的文件摘要代替公钥指纹。
- CONSUMER_SHA 和 GATEWAY_SHA 来自各自已审查的应用和网关构建清单，不能从申请包抄取当作独立验证。
- 所有摘要均为 SHA-256 小写十六进制。路径使用规范绝对路径。

逐项核对服务、账户、根标识、公钥、两份清单、时间和申请编号。
留空即暂缓。手填意见仅供人工沟通，不会被签发服务读取。发生不一致时保留原资料。
若曾因大小写不敏感的文件系统把 review.json 与 REVIEW.json 当作同一文件而中断，
可用 recover-index.mjs 替代 review.mjs，并把 INDEX_SHA 换成已核实的原 review.json 摘要。
它只输出原件比对结果及推算的索引摘要，不生成新索引，不改变原操作，不恢复签发。

## 谁可以做什么

本人可以在普通用户权限下核对资料。原服务的签发要求独立的信任来源和审批控制。
现有发布者验证器未指定自然人人数，也未要求为该登记另购硬件。
只有申请端不能自行指定受信根、改变签发策略或操作签发密钥时，受控服务才能承担独立的执行职责。
仅在同一账号下运行两份程序，或让同一个人自行声明根、申请和批准，不足以证明独立性。

当前实现的具体检查见下列文件。

- src/publisher-exchange.mjs 要求两个不同的非零系统 UID、专用共享组、系统保护的父目录和各自拥有的交换目录。
- scripts/auth-service/publisher/issuer/original.mjs 和 device.mjs 核对独立配置、两个持久日志、不可导出的 Ed25519 签名句柄及对应公钥。安装受保护原件和运行签名服务需要原系统管理权限。普通审核不需要它。
- SDK original-wallet-service-admission.js 和 original-wallet-service-role-enrollment-state.js 校验签名、时限及角色。已签角色仍需要实际的当前状态和撤回检查。
- 这些条件只适用于 developer/macOS 服务发布者。钱包客户端注册、运行实例身份、设备准入、交易批准及双后量子签名各自独立。不可导出也不能证明硬件保护。

## 定向验证

    SERVICE6="$STAGE" REVIEW_PRIVATE_QA="$PRIVATE_0700" node --no-addons --test review.test.mjs

使用公开测试向量和实际预审入口，不签发任何权限。临时目录保留测试原件供复查。
