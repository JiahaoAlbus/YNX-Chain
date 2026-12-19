# Yank 普通钱包原申请与审核包交接

这组工具只比对普通 macOS 钱包的公开申请和原审核包。它不创建登记、不接收私钥、不签发，也不会把收件回执或历史文件当作当前权限。设备实验版和隔离申请不适用。

## 收件侧

使用已独立审核的操作工具和原接收器。由发行方在钱包桌面源码根目录核对独立保管的 `operator.sha256` 摘要，再执行 `shasum -a 256 -c scripts/auth-service/client-intake/transfer-current-1219/operator.sha256`。该清单仅覆盖静态操作代码。运行时仍核接收器图、Node、已安装服务、原进程及收件记录目录。

已有接收服务的原用户可在本目录使用以下命令。必须使用其已安装的原 Node，不能用测试包代替。目标位于服务目录之外，父目录是该收件用户独占的 0700 目录。文件包含公开账户资料，不应公开发布或记入日志。

```sh
umask 077
readOriginal() {
  env -i HOME=/var/empty PATH=/usr/bin:/bin "$NODE" --no-addons --no-global-search-paths --disable-sigusr1 capture.mjs "$@"
}
readOriginal capture "$HISTORY_SHA256" "$PACKET" "$PLAN" "$PLAN_SHA256" "$APPLICATION_REFERENCE" "$REVIEW_REFERENCE" "$NEW_FILE"
readOriginal inspect "$HISTORY_SHA256" "$PACKET" "$PLAN" "$PLAN_SHA256" "$APPLICATION_REFERENCE" "$REVIEW_REFERENCE" "$NEW_FILE" "$TRANSFER_SHA256"
```

- `HISTORY_SHA256` 沿用原安装交接，`PLAN` 是 [原登记计划](../enrollment-1219/README.md)，由 root 持有，组为 wheel，模式 0444，单链接。独立保留计划摘要。这里仅核对计划与原申请的关系，不复用原签发窗口。
- `PACKET` 是接收用户持有的 0600 原审核包。工具只按计划中唯一操作 ID 读取服务日志，不枚举记录，不从审核包补日志。
- `APPLICATION_REFERENCE` 来自原 `activation-1219/resume.mjs original`，绑定申请摘要及操作 ID。`REVIEW_REFERENCE` 来自原 `issuer-1219/host.mjs check`，另绑定原包的确切字节，包括当时的公开确认点。同一申请可以有不同审核包，两份引用须分别保留。
- 首次交件只新建 0600 文件，保存两份原始字节和校验信息。成功输出的 `transferSHA256` 应独立保管。冷查仅复核该文件和原输入。任何失败保留文件及未知状态，不覆盖、不重发。

## 发行和服务读取

私人交件不能直接进入 Gateway。独立发行方须按原审核流程单独核准原件与应用登记的对应关系，并将完全相同的交件字节置于 root 所有、组为 wheel、模式 0444 的单链接文件中。所有父目录须由 root 持有，组和其他用户不可写，并通过目录访问控制限制读取范围。工具不执行该交付，也不授权访问。

使用同一已核接收图初始化 `await prepareCurrentTransferReader(receivingRoot)`。原服务应在其受保护且仍有效的启动选择中，唯一匹配当前登记并提供精确五字段 `{transfer,operationId,applicationReference,reviewReference,planSHA256}`。其中 `transfer` 为 SDK 原有 `path,device,inode,uid,gid,mode,bytes,sha256` 引用。查询者、HTTP 输入和交件本身均不能提供该选择。

`hold(selection)` 同步返回冻结句柄。成功的 `current()` 与 `close()` 返回 undefined。文件或选择发生变化会使原句柄失效，关闭后禁止复用。已关闭的句柄可以再次关闭，首次关闭错误会保留。

仅从服务自己的原会话取得 `requestDigest` 和 `sessionBinding`，调用 `linkDATA(requestDigest,sessionBinding)` 获取带独立审核包副本的五字段输入。在同一 issuer owner、原存储、启动引用和受保护选择仍有效时，将它交给 `readCurrentDATA`。原服务仍须完成请求、账户双钥、设备、原 COMPLETE 和撤销检查，返回前再核选择及 `current()`，并在所有退出路径关闭句柄。读取交件本身不证明当前会话有效。

## 隔离回归

在本目录使用已核 Node、冻结接收器和新建的私有 0700 空目录运行。测试仅用公开语法样本和临时文件，包含独立子进程冷查。不会安装服务、登记用户或生成 Root 审核结论。

```sh
umask 077
env -i HOME=/var/empty PATH=/usr/bin:/bin "$NODE" --no-addons --no-global-search-paths --disable-sigusr1 transfer.test.mjs "$RECEIVER" "$WORK"
```
