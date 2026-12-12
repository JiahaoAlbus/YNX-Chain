# 实际 Android 限额下的 Keystore durable store 接线审查

2026-10-05 更新；本文件对初版报告的失败定位、实施优先级及 Social 旧数据约束作出替代。只读产品源码，只写本 evidence 目录。未执行测试/adb，未修改 owner 的 AndroidStore、VeilTransactionResult 或任何产品文件。未获生产认证，无部署，无旧业务开发。

## 1. 真实证据及准确结论

已读取 owner 的 `apps/social/evidence/veil-device-fanout-20261004/android-installed-process-policy.txt`：同一 Instrumentation 进程 memlock soft=hard=65536 bytes；`VEIL_ATTACHMENT_MEMORY_LOCK_DENIED` 经过 `VeilAttachmentNative.sealImage → transform:38 → seal:25 → VeilAuthorizedDeviceFanoutCheck$Port.write:48 → VeilSignalOutbox.encryptInTransaction:72 → fanout.prepareInTransaction:190`。SPQR 合成诊断保持 `PASS ... messages=90`，fanout/nativeCarrier=FAIL，Instrumentation code=0。不能用 SPQR 或进程结束码代替 fanout PASS。

`VeilSignalOutbox.java:69-72` 对应 `OUTBOX/signal:<operation>` 的 encoded record：92 字节头加实际 SDK ciphertext。这个具体 write 不是附件媒体 clear，也不是 `storeSession`；因此不能声称“已定位 SESSION 的锁失败”。同一个 Port codec 确实也封存身份私钥、serializedSession 与预密钥，故全局取消 codec plaintext mlock 仍会削弱这些秘密。

记录大于 65536 bytes 时，整份额外锁定 body 在该进程限额下不可准入；full64KiB 内容经信封及 SDK 密文、record header 后不能假定仍在 64KiB 内。日志没有给出 native 失败 allocation 或 record length，不能断言究竟 JNI body、C state 或 C snapshot 哪一步失败。只去掉第二份 copy 也不能保证大 row 能通过。媒体分离属于后续附件工作，不是这次 fanout storage 失败的直接修复。

**首选修复：安装 store 路径切至已有 `VeilNativeStore + AndroidVeilRecordSealer`，storage records 不再经过 VeilAttachmentNative；真实授权及 checkpoint producer 接齐后再验收。** 这复用已有成熟 AES-GCM 本地封存，不换 libsignal/secretstream 密码、不自创 cipher、不忽略附件 codec 的 mlock，也不要求扩大权限。Keystore 保护 wrapping key，SQLite 只存封存 records；这不等于全部 ratchet/Java plaintext 都已锁定，秘密驻留 gate 仍须独立处理。

## 2. 已有 store 能力和接线阻断

`VeilNativeStore.kt:36,38-49,153-190,233-259` 已有 app noBackupFilesDir 下 binding 分区 SQLite；records 只存 sealed BLOB；AAD 绑定 owner/device/socialIdentityFingerprint/keyAlias/kind/id；AES-256 Keystore key 必须已登记且要求用户认证；nonce 来自 provider，seal 返回 IV+GCM ciphertext/tag。本地 record sealer 是 AES-GCM，附件 VAF2 是 secretstream，分工原本已存在，不应再借附件 codec 封存安装 store。

store 事务已有 lease、scope.commit、freeze 后的最终 commit guards、外部 anchor 比较/推进、SQLite 原子提交、未知提交恢复拒绝。不要将这些退化成 Map rollback 或 SQL 单条 insert。`VeilNativeAuthority.kt:136-144` 明确 checkpoint 必须经过认证、持久化、单调且在该 SQLite 之外；Keystore 不被假定为单调 counter。当前已搜索路径内未找到该接口的实际生产实现，也未找到该 store 的实际 enrollment/factory。此结论仅限已搜索范围。

`VeilInstalledCoreCheck.java:36-41` 现在跑 cleanup helper、SPQR runSynthetic 和 fanout runSynthetic；`android/app/build.gradle:25-31` stage 两个 synthetic 类到 androidTest。打包了真实类、使用真实 JNI，不代表测试用到了真实 Keystore/SQLite/授权/服务传输。

## 3. owner 可实施的实际安装接线

1. **先真实 QA 账号/设备授权。** 在 Social 独占 QA 应用命名空间使用目标应用 context；通过真实客户端的 native enrollment 取得 binding、已登记 Social identity、独立固定 issuer pin、key alias、当前 revocation generation 和 challenge response。复用 `VeilSignedDeviceGrantVerifier.request/verify → VeilNativeAuthority.admit`。Auth 登录不替代该授权；测试不得直接构造已批准 grant、伪造 verifier、用 runtime 生成 issuer 自签或设置 always-live lease。
2. **接真实 Android Keystore wrapping key。** Enrollment owner 在明确 QA 用户授权及 Android 认证交互下登记符合既有 AES-256/user-auth-required policy 的 Social 专用 alias。Store 只 load 该 alias。不得导出 SecretKey、借 Wallet/Auth key、关闭认证要求或在 read/缺钥异常中自动重建。首次 enrollment 是显式创建新 Social 身份/设备的流程，不是 store 隐式 genesis。记录实际 KeyInfo/provider 能力；不从存在 alias 推导硬件驻留。
3. **提供实际 checkpoint enrollment/producer。** 首次授权初始化空的新核心 DB 与可信 checkpoint 必须由 enrollment 负责，绑定确切 binding 和初始 ciphertext hash；load=null 保持失败关闭。重启读取原 anchor，不从 DB 自签“恢复信任”，不拿 in-memory checkpoint、同 DB revision 或本地未受保护文件冒充防回滚。
4. **将每台设备的 store 交给相同核心操作。** Android storage driver 的 atomic 必须调用 `VeilNativeStore.transaction`，将真正 `VeilNativeTransaction` 直接传入当前 `VeilSignalProtocolStore`、outbox/inbox/fanout。不能由 memoryPort 持有 shadow rows 再最后 flush。read/write/remove/ids 全经真正 tx，SESSION/outbox 在同一事务里更新；不再生成 QA attachment wrappingKey，也不调用 VeilAttachmentNative.seal/open 做 record wrapping。
5. **保留 commit guard 可达性。** `VeilContextAuthority.java:44-46` 会识别真实 VeilNativeTransaction，否则要求 CommitGuardPort。测试需要拦截 fault 时，最安全是 driver 层注册受控 test hook并传原 tx；若用 wrapper，必须实现 CommitGuardPort 并把所有 guard 转发给真实 tx，不能只转发 read/write。freeze 后 guard 不再私读 tx；验证 late revoke/epoch/lease 在最终 commit 处仍回滚。
6. **安装入口调用 durable harness。** 在目标应用拥有的 native factory 中创建 store/authority/lease/checkpoints，androidTest 只负责调用及安全读回；避免从 instrumentation package 创建另一个 DB/alias。新增明确的 installed durable fanout entry，替代把 runSynthetic 标成 installation acceptance 的路径；SPQR90 合成 diagnostic 和局部 cleanup diagnostic 各自保留原标签。不要只改函数名或把 Bundle 的 protectedSession 设为 PASS。
7. **保留原 91 cases 的全部语义。** 将 harness 的 storage 依赖抽成 driver，不把 counters/maps 当业务 source。正向走真实 tx；故障场景在隔离受控 driver 注入，并明确其故障模型。`same(snapshot,rows)` 改为已提交 sealed rows+checkpoint 的读回快照比较，未知提交按原语义保留 original rows，不为了比对重封存。实际 write/commit counters 仅作诊断，不替代 DB readback。原 32 recipients/full64KiB、原始密文重试、撤销、分区、manifest fault、unknown commit 全保留，不能减少 EXPECTED_CHECKS 或用新的较小 fixture 代替。
8. **区分诊断与真实 A/B 用户流。** Parameterized 91 harness 若仍用 synthetic directory/receipts，只能标“installed Keystore/SQLite + synthetic authority fault diagnostics”。在真实 QA 授权后另执行实际客户端 A/B 新协议收发，真实 native route/context/ProtectedAdmission 和服务密文投递读回；通过该用户流才能声称实际接线成功。不得替换为 JNI 消息 demo、测试进程内部 A/B 或 server decrypt。

record sealer 允许沿用已有 AES-GCM storage framing；取消旧 API 模型保持约束，不要求 attachment storage wrapper 与新 Keystore rows 双读/双写。正确新核心 SessionRecord、已提交当前新核心 ciphertext/outbox、SDK 算法和网络新协议保持正确性，不因“无旧数据”删除未知来源的测试 state。

## 4. checkpoint 的可实施条件与离线边界

若现有真实 enrollment/anchor owner 能提供同步、认证、持久化、单调的原生 `load/advance(expected,next)` producer，直接接现有接口，验收 CAS、binding、回滚、断电/提交失败与 reboot。须提供实际能力证据；仅 KeyStore AES/签名保护 AtomicFile 可以提供密文完整性，但不能据此认定攻击者回滚整份 DB+anchor 时仍能检测。

若采用实际服务端只保存 revision+ciphertext digest 的认证 CAS（不存或解密私钥/正文），不得在当前 synchronous SQLite/lease block 中联网。现有 store 注释禁止 network/suspend，且持锁可能阻断授权撤销。该模式需要明确两阶段 commit，不能直接塞一个 HTTP advance 实现：

1. 在本地短事务中生成完整 candidate records 和 intent，冻结 base revision/hash、next revision/hash、operation 与授权 generation。candidate 只以正确 sealer 密文形式持久化，并保留原 committed view；此阶段不公开 candidate 结果或开始传输。
2. 释放 SQLite/authority exclusion 后请求独立认证 anchor 对 expected→next 做 CAS，绑定同一 device/binding/operation。服务只接 checkpoint 元数据，不接秘密 row clear。超时保留 pending intent，状态未知不自动重新 encrypt。
3. 获得可信 CAS receipt 后，在新的短原生事务中重新验证 lease/revocation/context、base 和 exact candidate digest，按 intent 原子发布原 candidate，不重跑 SessionCipher。同步保留确认/恢复凭据；若实际 DB 已提交，读回 exact original result。
4. CAS 成功而本地未提交、receipt 丢失、generation 变更等情况进入明确恢复状态，核对 intent/可信 anchor，不删 original rows、不 reset ratchet、不重加密；撤销后的恢复不向旧设备交付新秘密。

该两阶段状态机需要单独实现和审查，不是已有代码能力。采用在线 anchor 时，离线只能执行其已证明安全的现有读回/待发恢复范围；不能声称任意离线 ratchet 写入同样防回滚。要满足真正离线可写要求，需具有实际防回滚能力的本地 anchor，或另经审查的离线状态协议。不得用无认证的缓存 anchor 绕过该条件；缺 producer 仍为阻断，不以假接口 PASS。

## 5. storage secrets 与媒体 plaintext 的明确分界

| 数据 | 入口和归属 | 允许的内存策略 |
|---|---|---|
| Keystore record wrapping key | Social enrollment/Keystore opaque SecretKey；AndroidVeilRecordSealer | 不导出 Java/JS raw key，不换成附件 codec key；认证失败拒绝 |
| Session/ratchet、identity private pair、预密钥、KEM 私钥、恢复 image | CryptoEngine/SDK secret records → actual native transaction → Keystore sealer | 不按媒体标记；native secret state 的锁定失败仍拒绝；Java/SDK 明文暂存仍需独立生命周期与分配审查 |
| 附件 key、descriptor、signal-content、OUTBOX key row | CryptoEngine secret handle/authorized device session；落盘经同一 record store | 与媒体像素/文件 clear 明确分离；不因 OUTBOX enum 放松 |
| Signal wire/outbox encoded record | 真实 tx，Keystore封存及原 ciphertext重试 | ciphertext不是媒体 clear；不经 attachment codec全量锁定；保留认证元数据隐私与exact retry |
| 已核验授权媒体 clear | 限定 `sealAuthorizedMedia/openAuthorizedMedia`，binding/operation/lease绑定 owned buffer | 可采用明确披露的可擦除媒体缓冲区；全部验真、digest/授权复查后发布；不开放给 storage API调用者 |

换 store 不等于忽略 mlock：attachment 的 key/state 及确实通过其严格秘密入口的对象仍保持显式锁定失败关闭；真正 durable record encryption 由现有 Keystore API完成。不得宣称 Cipher.doFinal 的 clear byte[] 已锁定，也不得拿“native-only Kotlin”冒充 raw secret 全驻原生锁页。

若要求所有 session/ratchet 明文在每一瞬间不可换出，当前 Java record port/SDK 的 byte[] 路径仍未满足证明条件。需要复用上游受支持原生 API，把 serialization/decoder/working state 生命周期纳入受控秘密分配；缺能力就保持该 gate 未满足。AES-GCM at-rest encryption、Keystore 硬件 key 和 SPQR90 PASS 都不能补足这个证明。

## 6. owner 新增失败结果处置的审查边界

当前读取的 `VeilNativeStore.kt:69-109` 已跟踪 uncommittedResult，catch 中 tx.finish 后调用 `VeilTransactionResult.discardFailed`，close 异常加 suppressed；anchorAttempted 后保持 recovery-required。helper 清零 ByteArray 或 close AutoCloseable。此修改值得保留，未提交返回值不会继续交付，也没有删除已提交 rows 或重加密。

`VeilInstalledCoreCheck.java:92-102` 只直接检查 helper 的 ByteArray/null/close/close-throws 分支；该证据应保持 `PASS_LOCAL_DISPOSAL_ONLY`，不计完整 transaction 或 fanout PASS。本审查不改这些产品文件。

还需 owner 验收两个风险：第一，finally 的 `if (!ended) db.endTransaction()` 若再次抛错，可能遮蔽 catch 已保留的主错误/recovery classification；错误处置应保留主错误并将结束事务失败 suppressed，同时保持已提交状态不变。第二，结果处置只覆盖 ByteArray/AutoCloseable；不是这些类型的结果必须证明只含非秘密或明确拥有可处置资源。`PendingCiphertext` 当前未实现 AutoCloseable，不能把 generic helper 视为所有类型的清理证明；Batch/ReceivedAttachment 等由各自 owner 确认 close 幂等、冻结后的秘密清理及 caller 的结果所有权。

故障验收需要从真实 store.transaction 返回 candidate 后，在 guard、anchor、setTransactionSuccessful/endTransaction 等实际边界失败，核对候选 disposed、primary error、DB/anchor 和 exact recovery；单测 helper 不能代替这些过程。

## 7. 当前 Social 范围与交付顺序

最新用户确认 Social 无旧数据，本次方案取消所有 LegacyReader、旧 Olm/Megolm history、迁移、新旧双运行、旧 fallback 和“旧 API 模型不变”任务。继续复用正确新核心及成熟固定依赖，不重选或自创密码。此决定不授权重置 Chain、Wallet、共享 Auth 或公共 DB，也不授权清空未核实独占性的测试 state。

顺序严格为：真实 QA 账号设备授权 → 实际客户端 A/B 新协议收发 → 实际服务密文持久化/传输 → 附件 → 重启/断网恢复 → 新设备授权/旧设备撤销 → 完整 Telegram 式新 UI 接同一路径。UI 不另建 demo backend；无服务端解密、无 JNI substitute、无旧 fallback。必要独立评审、发布 gate 和真实 dot 用户验收继续保留。

本次 owner 实施清单优先是：真实 enrollment/anchor factory、installed durable store driver/guard 接线、保留91断言和 SPQR90独立标签、失败结果实际事务验收；随后媒体限定 API/单份 owned快照。最终结果在获得实际验收前均为待实施/未验证，不预先报 PASS。

## 8. 新增 read paths

下面均以 owner `/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001` 为源码基点；未修改这些文件。

- `/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001/apps/social/evidence/veil-device-fanout-20261004/android-installed-process-policy.txt`：全文日志，只读未执行。
- `/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001/apps/social/modules/native-matrix/android/src/main/java/com/ynx/social/matrix/VeilNativeStore.kt`：全文，包含 owner 新 uncommittedResult 清理。
- `/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001/apps/social/modules/native-matrix/android/src/main/java/com/ynx/social/matrix/VeilNativeAuthority.kt`：全文。
- `/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001/apps/social/modules/native-matrix/android/src/main/java/com/ynx/social/matrix/VeilTransactionResult.kt`：全文。
- `/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001/apps/social/android/app/src/androidTest/java/com/ynx/social/matrix/VeilInstalledCoreCheck.java`：全文。
- `/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001/apps/social/android/app/build.gradle`：1–100 行，kernel flag/androidTest staging。
- `/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001/apps/social/modules/native-matrix/android/veil-kernel.gradle`：cat 读取，输出中部分 dependency 段截断；只依据完整显示的 sourceSets/JNI 与 pinned dependencies。
- `/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001/apps/social/crypto-engine/java/com/ynx/social/matrix/VeilSignalOutbox.java`：全文，核对实际72行 row 类型。
- `/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001/apps/social/crypto-engine/java/com/ynx/social/matrix/VeilContextAuthority.java`：全文。
- `/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001/apps/social/crypto-engine/kotlin/com/ynx/social/matrix/VeilMatrixPipeline.kt`：1–130 行及 store/guard定位搜索。
- `/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001/apps/social/modules/native-matrix/android/src/main/java/com/ynx/social/matrix/VeilSignedDeviceGrantVerifier.kt`：1–150 行及 enrollment定位搜索。
- `/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001/apps/social/modules/native-matrix/android/`、`apps/social/scripts/veil-libsignal-qa/`、`apps/social/crypto-engine/kotlin/`、`apps/social/android/app/src/`：对应 java/kt/gradle/sh 的 record/Keystore/authority/checkpoint/installed入口定位搜索，首轮大输出有截断，关键 store/installed/grant/context 已定向完整或范围读取。MatrixVault.kt 只命中 keygen关键词，未读取实现，不借其 enrollment或key。

未读取 main 独占工作树文件，也未检查最新实际 cleanup安装测试日志；这里对 cleanup 的运行结论保留为 owner 提供的限定说明。读到的是指定 owner 中当时已出现的新清理实现；不代表所有工作树版本一致或完整测试通过。
