# Wallet macOS 的 V4 撤销原件复查

本目录生成独立供审核的服务端四文件差量。它没有安装权限，不写入运行中的 SDK，不添加网络路由，不变更签发、账号授权、设备全局撤销或交易能力。

## 原有边界

- SDK 的 `product-pair-session-v4-http.js` 仅处理 pair、challenge、complete。Wallet 服务候选另含 `POST /v4/product-sessions/revoke`，要求原设备 HTTP 证明、当前会话和独立管理许可。私有签发者的 `assertRevocationAllowed` 固定拒绝并返回 `PAIR_V4_MANAGEMENT_PROOF_NOT_SUPPLIED`，发生在 REVOKE 领取之前。当前 GET 读取签名不能改作 POST。
- 旧 `owner.recover` 按 actor 和 operation 返回记录，不检验业务种类或审核链。旧 session 被撤销后不能再用它通过设备 ACTIVE 查询。没有已批准的远程回查路由或替代身份。V2 控制消息、本地停用和本地确认均不能代替。
- 必须保留可信的独立服务审批、Root、源设备和当前账户政策。过期请求、全局撤销、持有者变化、并发存储变化、审核失败或关闭不确定继续显示结果未知。禁止使用旧时间恢复资格，禁止用失败返回中的 partial 判定成功。

## 审核方式

在本目录以 Node 26.7.0 和 OpenSSL 3.6.4 运行。WALLET_REVIEW_ROOT 指向已核的 build-nine/wallet-v4，内有 packages/wallet-auth 和同版 dirfd 输入。首行只读打印清单。第二行使用本目录内新建的临时数据库，完成后仅删除本测试生成的目录。

```sh
node --no-addons project.mjs "$WALLET_REVIEW_ROOT"
node --no-addons --test audit.test.mjs
```

如需源码交接，运行 `node --no-addons project.mjs "$WALLET_REVIEW_ROOT" "$FRESH_OUTPUT"`。输出必须是原树外、当前用户自有 0700 目录下未存在的绝对路径。只输出四个带前后像的文件和 UNADMITTED.json。供合成已核服务候选时可追加第三参数服务根目录，测试对应设置 WALLET_SERVICE_ROOT。接受 10428 叶网关候选 7ebf78c9 或 10430 叶联合候选 12d9920c。所有摘要与源文件必须同时相符。服务部署必须另行核准完整新图，现行发行配置不会接纳该差量。

## 私有调用

将 `consumer.mjs` 作为与受审 SDK 同一模块实例的服务端消费者。它依赖同版 Wallet 的 `src/wallet-v4-management.mjs` 以确保原文重建一致。只能由已经明确获准的同一操作方在原资源存续期间调用。调用者先自行核对同一应用的请求、回执、账户和本地持久日志，保留原上下文，负责最终释放。不要将本地资料、令牌或原文交给渲染进程。不得把下列参数作为未认证的网络输入。

```js
const result = await auditOriginalWalletRevocation({
  owner, selection, applicationOperationId, noteOriginal, signal, assertCurrent
})
```

- owner 必须经该 SDK 的 `assertOriginalProductPairIssuerOwnerV4` 验证。缺少新方法时拒绝调用，不回退到旧 recover。
- selection 是冻结的 `{operationId,requestOriginal,registrationOriginal,sessionOriginal}`。applicationOperationId 为原安装申请操作号，noteOriginal 为原本地 revoke-intent 解密后的完整规范文本。二者用来核对同一操作，均不产生批准。assertCurrent 必须同步检查原上下文，成功返回 undefined，失败抛出，signal 属于同次操作。
- `originalWalletLookupDATA` 只重建受检原文。真正的私有 SDK 调用为 `owner.readWalletRevocationDATA(canonicalJSON({inputOriginal,sessionOriginal}))`，其中 inputOriginal 是最初的规范 revokeOriginal。只有原本仍有效的请求、会话时限、Root 和当前账户政策才可进入只读复查。
- missing 和 entered 始终未知。matching-committed-record 表示历史库中有匹配的此会话撤销记录。该结论必须同时满足 REVOKE 种类、同 actor、同原文与摘要、终态时间、原回执、唯一审计、登记和会话状态、原挑战及其签发链，并由 SDK 检验历史账户双批准、登记持有证明与设备完成签名。结果不表明当前远端全局状态，不给任何重试、授权或交易权限。

当前服务尚无已批准的调用者或远程查询身份。不能在应用中打开 remoteLookupAvailable。控制测试只证明原库查询、关联核对与拒绝条件，使用的是公开无效签名占位字节，不能作为授权或真实撤销成功样本。
