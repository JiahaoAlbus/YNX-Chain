# Yank 原申请与登记的短窗口复核

这是上一版 [transfer-install-1219](../transfer-install-1219/README.md) 的普通用户比对入口。它将静态工作提前到原操作方给出本次登记材料之前。同一进程只接收一组原件摘要，输出与原安装器相同的 DATA 报告。它不读取私钥，不产生批准、登记、安装或 current 权限，不运行网关或写入服务目录。

## 审核时序

1. 原审核人员先从可信来源核对本目录 `operator.sha256` 清单的独立摘要。在桌面源码目录核对下列静态文件。原 `transfer-install-1219/operator.sha256` 的摘要仍为 `4a64e5ac282603c092580423e30bd62286aab9cbf485f7e2408d46266c135363`。既有工具、目录位置、原件及文件权限要求全部沿用。
2. 用已安装接收器的固定 Node，以普通审核用户启动一次 `review`，输出定向到私人目录内全新的文件。等到标准错误输出 `READY_FOR_ONE_COMPARISON` 及 `readyAtMs` 才让原有审核流程进入本次有效窗口。此时尚未读取任何登记或批准。
3. 由原持有人按原流程提供真实材料。六项摘要为独立保管的 `PLAN PAIR REG DATA SERVICE READER`，分别对应原计划、当前声明、登记、接收侧交件和两份分别受审的服务与读取源码。原交接目录由六者和固定版本确定，使用原 `prepare.mjs locate` 查找。此处不包含管理服务第三份源码，不接收目录、URL、凭据或代码。
4. 原审核人员单独决定何时交件。向此进程的标准输入写入上述六个 64 位小写 SHA-256，以单个 ASCII 空格分隔，行末一个 LF 后立即关闭输入。总计 390 字节。终端交互时输入整行、回车，再在空行按 Ctrl+D。受控管道同样要求关闭写端。不要预先写入，也不要把六项值附在命令行。
5. 同一进程核对真实原件并关闭全部持有后，只有成功退出才可独立核对并留存报告。报告内容为无换行的规范 JSON。未完成或失败时保留现场，不能使用部分输出、延迟时限、换旧审批或自动重试。原安装者仍须在真实有效期内按原方式复核，安装不由本工具发起。

```sh
umask 077
D=scripts/auth-service/client-intake/transfer-window-1219
/usr/bin/shasum -a 256 -c "$D/operator.sha256"
```

上一步通过且确认目标尚无旧尝试后，由原审核用户在同一目录执行。REPORT 应是本人独占 0700 目录中的全新路径。

```sh
( set -C
  /usr/bin/env -i HOME=/var/empty PATH=/usr/bin:/bin LC_ALL=C TZ=UTC \
    '/Library/Application Support/YNX Wallet QA/Client Intake/node' \
    --no-addons --no-global-search-paths --disable-sigusr1 "$D/window.mjs" review > "$REPORT"
)
```

**窗口始终取更短的一侧。** 当期每个 subject 的 registrationWindow 必须在 READY 时或之后开启，收到输入时已经生效，且总时长至多 30 秒。原接收侧计划是历史依据，不延续其审批。本次各角色和各 subject 的策略快照必须属于同一精确高度。当期登记不能早于历史账户快照，账户代际和双钥须一致。所有当期窗口、签名材料的有效期及原登记有效期都在比对和关闭后继续约束输出。既往不明或已有任一尝试时，使用原工具的 inspect 只读核对，不以缺记录推断未执行。

## 预热与实际检查的边界

- 预热核对接收器图、Gateway 整图 10447 项及其 SDK 10433 项、原 review-01 的 pair-release 和 stage、原读取器与已安装权限。仅预载六个 DATA 校验模块，不接受调用人选择模块或路径。
- `bound-checks.mjs` 保留原文件中未导出的核验函数。预热逐段比对原始代码并核摘要，调用原审核模块提供的 checkRequest 与 matchDevice。没有动态执行源文本或创建源码候选的入口。
- 窗口内重新打开受保护的申请、原审核包、计划、登记、原签名和各角色策略，调用原 SDK 验证 Root、enrollment、finalization profile、原登记和完整设备表。由本次原件重建两项选择内容，在内存中分别逐字节核对已审核来源。返回前再作签名与时效核验。
- 两侧检查静态文件与目录身份，重读实际使用的产品登记表和两份源码并重算摘要。除预载静态模块以外，不跨请求复用审批、状态、签名结论或授权。
- 成功仅代表此组 DATA 在复核时相符。实际运行图、注册、后续 current 租约与撤销仍由原服务独立检查。不能把离线通过当作已启用或已安装。

## 无特权预演和控制

从桌面源码目录，使用独立核对过的原 Node 26.7.0。预演固定读取已有的 issuer-1219/.qa/assembled-02 隔离源码以及同版 current-attachment-01 静态图。WORK 是空的私人 0700 目录。测试本身包含一次预演。

```sh
umask 077
/usr/bin/env -i HOME=/var/empty PATH=/usr/bin:/bin "$NODE" \
  --no-addons --no-global-search-paths --disable-sigusr1 "$D/window.test.mjs" "$WORK"
```

仅需静态计时时，可以用同样的 Node 参数运行 `"$D/window.mjs" rehearse`。结果只有统计和未授权状态，不能交给正式核对分支。计时不含已安装服务的权限逐项复核、正式登记原件和签名验证耗时。
