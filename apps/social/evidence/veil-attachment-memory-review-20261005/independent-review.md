# Veil attachment 内存边界独立审查与可执行修复方案

日期：2026-10-05。方式：静态源码审查。产品 owner：`/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001`。

更新：最新真实安装结果和 AndroidStore 接线方案见同目录 `android-durable-store-review.md`，其结论优先。最新用户确认 Social 无旧数据：取消迁移、LegacyReader、旧 Olm/Megolm history、旧 API 模型保留及双运行任务；只复用正确新核心。规范的旧历史段落不再作为本次 Social 约束。Chain/Wallet/共享 Auth/公共 DB 不在范围内，未核实 Social 独占测试 state 不清空。

本报告唯一写入审查工作树 `/Users/huangjiahao/.codex/worktrees/4861/YNX Chain/apps/social/evidence/veil-attachment-memory-review-20261005/`。未修改产品源码，未执行测试、adb、构建、部署或旧业务开发。报告不构成生产安全认证。owner 正在取得实际 Android 测试进程限额和调用链，本审查不重复该工作。

## 1. 判断及优先风险

可以在不改变现有密码算法及 VAF2 线格式的前提下，消除媒体路径的两份全量锁定明文及重复复制。安全前提是先建立不可由 JS、网络字段、MIME、长度或存储记录自行选择的用途边界；storage 秘密保持严格策略，不能把所有名为 plaintext 的字节统一降为媒体。

目前不能认定媒体改动足以令 Android 91 cases 通过，也不能认定现有完整会话秘密均在锁定内存内。后续读取真实安装日志已确认同一 Instrumentation 进程 soft=hard=65536 bytes，失败经过 QA Port.write 和 SignalOutbox:72；这是 storage record codec，不是媒体输入。native 内部具体分配点、页大小、基线锁页量、SDK 秘密分配及并发峰值仍未确定。shell 限额没有被当作 app 证据。

| 优先级 | 源码证据 | 风险和修复要求 |
|---|---|---|
| P1：一律取消 plaintext 锁定会降级 storage 秘密 | `VeilAuthorizedDeviceFanoutCheck.java` 的 Port.read/write 用附件 open/seal 包装全部 records；`VeilSignalProtocolStore.java:152` 将 `record.serialize()` 写入 SESSION，身份及各类预密钥也使用同一 record port | `sealImage` 名字不能证明输入是媒体。任何 SESSION、身份私钥、预密钥、KEM 私钥、附件内容密钥、恢复/备份状态都不得走未锁媒体入口。先拆入口，再优化媒体。 |
| P1：大缓冲区重复锁定带来可用性阻断 | `veil_attachment_jni.c:54-59` 先锁 key，再锁整个 sealing body；`veil_attachment.c:58-68` 再锁 state 和整个 snapshot；open 在 `veil_attachment.c:125` 锁整个输出 | sealing 的 native 明文锁定载荷约为 2L，L=25MiB 时仅这两份载荷就约 50MiB，另加 key/state 及实际页级开销。不要提升权限或吞掉锁失败；区分用途并去掉一份 copy。 |
| P1：完整秘密保护的证明缺口 | `VeilAttachmentNative.java:18,35` 返回/克隆 Java key；JNI freshKey 在 `veil_attachment_jni.c:134-139` 返回 key byte[]；Port 长期保存 wrappingKey；store 在 Java 反序列化 record；descriptor 也以 Java byte[] 保存 key | native 副本成功 mlock 不保护原 Java 数组、GC 搬迁/历史副本或上游 SDK 内部状态。短期修复只能声明保留既有 native 严格策略；生产声明必须另外完成受控原生秘密生命周期与 SDK 分配审查。 |
| P1：流式 open 提前交付会破坏现有边界 | `veil_attachment.c:136-147` 验证每帧及最终 TAG_FINAL 后才赋 output；`VeilMatrixAttachmentTransport.java:184-187` 还验证 wire/content digest 和 lease | 即使单帧已认证，也不能在最终结束标记、长度、摘要及授权复查完成前送播放器、文件导出、索引或 UI。使用私有候选缓冲区，成功后一次发布；失败全部擦除。 |
| P2：删快照可能引入输入变更竞态 | `VeilAttachmentOutbox.java:25-39` 对同一 clear 做 digest/seal；Native.java:35 又 clone；C 再 snapshot | 快照同时承担不可变输入语义。优化后 digest 与 seal 必须使用同一份独占快照，不能散步读取可并发修改的 Java 原数组或可被替换的文件。 |
| P2：解锁媒体内存改变本机泄露面 | 当前媒体 native 明文也严格锁定 | 普通可擦除媒体缓冲区可能进入 swap、内存转储或被进程失陷读取；明确这是授权内容的生命周期策略，不能宣称与秘密锁定具有相同防换出保证。如产品要求媒体也不可换出，应继续拒绝，不能静默降级。 |

以上是实现/修复风险，不是已观察到的秘密外泄。已只读 owner 提供的实际安装日志 `android-installed-process-policy.txt`，确认其中记录的限额/调用链/SPQR 90 PASS/fanout FAIL；本审查未复跑，也未将读取日志当作独立执行认证。

## 2. 规范约束与当前调用链

规范第 3.1/3.2/3.3 节要求固定上游密码实现、受控 CryptoEngine、逐设备会话、原子提交及认证失败不污染状态；第 6.2 节要求独立附件密钥及成熟 secretstream、顺序/完整性/结束验证；第 7.3 节要求核心秘密与终端数据保护；第 14.3/15 节禁止以测试绿灯替代产品认证，并要求合成隔离 QA、S04/S05/S08/S09/S11 等边界。相关规范没有将“每份媒体明文都必须 mlock”写成具体实现条件；这不等于授权放松 key/session/storage 秘密。

发送媒体：`VeilMatrixAttachmentTransport.prepare → VeilAttachmentOutbox.prepare → VeilAttachmentNative.key/seal → JNI transform → veil_attachment_seal`。

发送时 caller 的 plaintext、Outbox 的 clear clone、Native 的 snapshot clone、JNI 的锁定 body、C 的锁定 snapshot 可以同时存活；这是 5 份全量明文的静态调用路径，未计上游输入或 SDK 的其他副本。Native 中 secret/context/snapshot 在 try 之前连续分配；若后续 clone 抛 OOM，先前 clone 不进入 finally，这是须同时修复的清理缺口。Outbox 的 context/clear 也有类似连续分配边界。

接收媒体：`VeilMatrixAttachmentRead.readExact → ReceivedDescriptor.open → VeilAttachmentNative.open → JNI transform → veil_attachment_open`。Read 保证有界 exact length/EOF 和反复 admission recheck；descriptor 冻结 wire/context 并验证 AAD、key、wire digest；C 验证全部帧及 FINAL 后返回整份锁定 clear；JNI 复制为 Java byte[]；descriptor 再验证 clear digest 与 lease 后交付。

storage：`VeilSignalProtocolStore.storeSession → saved(SESSION, record.serialize()) → QA Port.write → VeilAttachmentNative.seal`；读反向经过 Port.open 并产生 Java byte[] 和 SDK SessionRecord。Port 也包装 `SOCIAL_IDENTITY/identity`、PREKEY、SIGNED_PREKEY、KEM_PREKEY 等。Session 序列化数据包含持续 ratchet 秘密，绝不能因使用附件 codec 或合成 QA 而按媒体处理。`VeilSignalRecordSnapshot` 的 8MiB image 保留 ratchet records，也是秘密，不能走媒体入口。

AAD 在 native state 内锁定，但 JNI 的 context 使用普通 malloc，Java 中也有 clone。AAD 不是天然密钥，也不是天然公开字段；维持原认证字节和保密元数据边界。本文不建议趁此次修复删除 state 的 AAD 锁定或改变元数据披露规则。

## 3. 最小修复方案：严格默认、显式媒体入口、单份快照

建议 owner 按以下顺序实现；以下接口名称是设计建议，不是已存在 API。

1. 按用途拆分新核心 Java/JNI/C API，例如 `sealStorageSecret/openStorageSecret` 与 `sealAuthorizedMedia/openAuthorizedMedia`。未知用途默认拒绝或进入严格模式，绝不默认媒体。允许重构/移除 prototype 通用 API，不要求维持旧 API 模型；不能只在公共调用上加可由外部传入的 `boolean secret=false`。
2. 媒体入口只接受 CryptoEngine 已核验的媒体 operation/context、活跃 transaction/lease 和受控 owned input。由原生边界生成带用途/操作/代际约束的能力或独占对象，调用者不得从 JS 字符串、MIME 或 wire 自行构造。C 层入口也须明确，不能让绕过 Java 的调用者把 storage secret 指针传进媒体函数。
3. QA Port.read/write 的所有 kind 均显式绑定严格 storage API，包括 OUTBOX；不要只对 SESSION 分类。OUTBOX 同时含 `attachment-v2:*:key`、`signal-content` secret descriptor 和 ciphertext chunks，按 enum OUTBOX 统一放松会泄露内容密钥。未知 kind/id/schema 保持严格或拒绝。
4. 只将 `VeilAttachmentOutbox.prepare` 的实际媒体 clear 和 `ReceivedDescriptor.open` 的最终授权媒体 clear 绑定媒体入口。key、raw/Signal descriptor、record image、backup、预密钥及 session 始终走秘密生命周期。保留原 `tx.checkLive()`、independent admission、commit guards、context/digest 和撤销复查。
5. 在仍需附件 codec 的 native 路径去掉 JNI→C 的重复全量 snapshot。JNI 在校验尺寸后取得唯一 owned body：严格 storage 用显式成功 mlock 的受保护分配；媒体用可擦除、未锁的受控分配。C 内部采用 owned/borrowed-exclusive helper，借用这份独占只读快照进行 push，不复制或再次锁整份 body。明确更新所有当前新核心 C caller 的 ownership，不保留旧兼容任务。安装 record store 则优先切至已有 Keystore sealer，详见更新报告。
6. state 保持显式成功锁定，含 key/stream/AAD；JNI key32 也保持锁定。可进一步让 JNI 直接将 key/AAD 写入已锁 state，减少小秘密副本，但不是解决问题的必要条件；必须先锁定再复制/生成秘密，不能依赖 sodium_malloc 的尽力锁定。
7. open 使用用途决定唯一 native candidate clear 的分配策略：严格 storage 仍锁整份候选，媒体使用可擦除候选。candidate 只在全部帧、FINAL、规范长度及错误检查成功后交给 JNI；descriptor 完成原有摘要和权限复查后才交付给 authorized renderer。禁止借“流式”直接公开早期帧。
8. 每个 owner 明确 capacity、length、用途、allocator/free 函数及释放责任；媒体 ordinary malloc 对应 `sodium_memzero` 后 free，严格 sodium allocation 对应 zero/free。不能沿用现有 `veil_attachment_plaintext_free` 对 malloc buffer 调 sodium_free。所有 OOM、JNI 异常、认证失败、lease loss、取消路径擦除候选且输出为空；部分分配从第一项开始纳入清理作用域。
9. Java 侧第二步去重：Outbox clear 的 digest 与 seal 使用同一独占快照，将当前多层 clone 收敛为一份 Java owned clear 加一份 JNI owned clear；保留防变更安全语义，不要求保留通用 wrapper。若要去掉 Java clear，就由 JNI 获取唯一 native 快照、计算绑定摘要并 seal 后返回公开摘要/密文。不能先对 Java 数组算 digest 再对可变化的另一输入 seal。

优化结果的条件性预算：旧 JNI sealing native 锁定载荷约 `2L + key32 + sizeof(protected_state)`；单快照严格 storage 约 `L + key32 + sizeof(protected_state)`；媒体 native 锁定载荷只随 key/state 及并发数增长，媒体 clear 大小不进入锁定载荷。上述是载荷表达式，不是 VmLck 实测；页舍入、guard/allocator 结构、SDK 秘密及其他并发操作还需计算。

本方案保留 25MiB 媒体上限及 64KiB 线格式分块，不减少 91 checks、不增权限、不忽略 mlock、不将异常转 PASS。严格 storage 的大 record 若仍超过实际进程预算，必须继续失败关闭；不能靠把该 record 改为媒体来通过测试。

## 4. 进一步减少全量媒体 copy 的实现选择

优先先完成上述最小 native 去重，不为解决当前锁失败引入大量新 I/O。后续如要降 RSS，可在保持相同线格式下引入 owned stream：

1. seal 根据已冻结长度和独占输入按原 65536 字节分帧，仍使用 secretstream 的同一 push/tag 规则；密文可以写入原 transaction 的候选 outbox，完成后原子发布。读取来源必须稳定：独占 native snapshot，或 app 私有冻结对象。单有 fd、只读权限或文件 stat 不保证外部不能并发修改；逐块 JNI copy 也不自动等价于原全量不可变 snapshot。
2. 媒体 scratch 可以小于一份全量 clear，并在每块使用后擦除。64KiB 是线格式帧长，不要求把 64KiB 媒体 scratch mlock；不要因此把 key/state 也降级。若仍锁媒体 scratch，页级开销加 state 可能已超过小限额，必须实际预算。
3. open 不必生成第二份全量 native clear：可把已认证帧写入尚未公开的媒体候选 Java buffer，完成后再经原 descriptor 校验后交付。但普通 Java heap 擦除只提供尽力保证，不能宣传防换出或删除 GC 历史副本。优选受控 native media handle/私有 renderer handoff，以明确释放时机。
4. 若使用磁盘 staging，不能向缓存、图库、公开 tmp 或索引写未授权 clear。应只落原附件密文；需要额外暂存时采用成熟加密存储和独立受保护临时 key、取消/崩溃回收，不另手写 cipher。全流验真后再进行受控解码，仍需保证来源不可变与输出原子可见。

这些改动不许可重新加密已经保存的同 operation 密文。Outbox 中原 meta/key/chunks/descriptor 必须保留可恢复，重试读取原 wire；失败不推进 ratchet，不扩大原接收设备集合。避免用“两遍读取可变文件”代替完整验证。

## 5. 全部 key/session/ratchet 秘密保护的额外安全条件

必须区分“没有削弱现有 native mlock 策略”和“所有秘密都受到该保护”。现有 Java key/record byte[] 使后一声明尚无证据；改媒体 allocator 无法补齐。

1. key 改为 CryptoEngine 内部不透明 handle，freshKey 在已锁分配中生成，不返回 Java/JS 原始 key。handle 绑定用途、owner、lease/generation，具有防 stale/use-after-free 机制；使用和释放串行化，close 后拒绝。附件内容密钥仅经已授权逐设备会话分发，storage wrapping key 和媒体 content key 分离用途。
2. strict storage seal/open 在核心内消费/生成 secret record，不把明文 serializedSession、预密钥、identity private pair 或 backup image作为通用 byte[] 返回。若固定 SDK 只能提供完整序列化 byte[]，应承认该桥接不足以证明全程锁定，并审查官方支持的原生 API/受控内存集成；不能假定存在流式 decoder，也不能为通过 QA 手写 libsignal 状态解析器。
3. SDK 的 SessionRecord、identity/KEM/ratchet 工作内存、FFI 临时副本和销毁路径需单独取得证据。附件 state 的锁定不能代表 libsignal/SPQR 内部 state 的锁定。依赖精确版本、SDK 字节、ratchet 更新和已有 wire 均保持不变；原生生命周期改造必须另列实现和验收范围。
4. 若完整 secret record 需要连续解码且超过预算，唯一正确结果是资源拒绝/平台能力未满足。可以在核心内部使用成熟加密 staging 和小块已锁 scratch 处理可流式消费的数据，但最终 decoder 若仍持有整份 plaintext，就仍须对那份内存落实保护；“加密存储 + 流式 I/O”不自动消除解码秘密驻留。
5. 受保护区先成功锁定后装入秘密，按实际页粒度预算并限制同存 secret handles/records。需要池化时采用专用原生 arena、明确页所有权/引用计数，不能 mlock/munlock Java heap 的共享页；不能用 GetPrimitiveArrayCritical 或 DirectByteBuffer 名字冒充无复制、不可换出或已锁证明。
6. 不靠提升 memlock、root/额外 capability、缩小合成会话或移除 32 devices/full64KiB 场景通过。若保留全部 91 checks 后仍被 strict storage 阻断，报告实际 required/capacity/失败阶段及剩余平台 gate，不将结果改成合格。

该部分是生产安全条件，不要求本审查开发或激活新业务。最小修复可以先减少 native copies，但不得因此对全部秘密保护或生产就绪给出认证结论。

## 6. 正确新核心密码及线格式保留项

保留 libsodium 1.0.22 的 XChaCha20-Poly1305 secretstream；不手写 nonce，不变更 keygen、KDF、PQXDH、Triple Ratchet/SPQR、参数或 SDK session bytes。保持 VAF2 magic、version=1、35 字节固定头（原 clear length、frame count、secretstream header）、big-endian frame length、每帧 17 字节 overhead、非末帧 65536 字节 clear 和 TAG_MESSAGE、末帧 TAG_FINAL、1..25MiB、1..400 帧、AAD 的原字节与上限。

线格式保持不要求 fresh seal 的随机密文逐字节相同：每次新 operation 正常生成 fresh header；验证当前新核心固定向量、framing/tag 规则及 encode/decode 即可，不增加新旧运行或迁移验收。当前新核心已提交 outbox 的重试必须逐字节原样，这属于恢复正确性，不是旧数据迁移。

memory purpose 必须是受控本地元数据，不加进 wire，不从收到的 wire 接受“我是媒体”的声明，也不改变正确新核心既有 AAD。未知当前测试记录拒绝，不自动清空；只有确认 Social 独占测试 state 且取得清理授权后，才可执行独占范围内的清理。

## 7. owner 后续验收清单（本审查未执行）

1. 接续 owner 正在取得的 Android 实际失败点与 process evidence：区分 freshKey、JNI key、JNI body、C state、C snapshot/output。失败信息可以添加阶段、用途、请求长度、errno 的数值及页/配额信息，禁止 key/body/AAD/session bytes、secret hashes、内存地址或 descriptor 内容。不得把 shell 限额写成 app 限额，也不得仅凭 payload 算式判断 VmLck。
2. 保留 `EXPECTED_CHECKS=91` 和全部原断言，包括 32 devices/full64KiB、exact retry、late revoke、unknown commit、rollback、partition、atomic ratchet/outbox。先消除媒体与 storage 的错分路径；仅媒体优化不能预告 fanout QA 成功。
3. 附加独立 memory-policy cases，不替换原 91：SESSION、身份/预密钥、descriptor/content key、backup image 和所有 QA Port records 不能进媒体入口；未知用途拒绝。用真实 SDK 序列化的合成 session 验证严格路径，不把字符串 fixture 当 session 证明。
4. 在严格 key/state/body/output 的每个锁失败阶段注入拒绝，要求 typed failure、零输出、无 records/ratchet/outbox 变化、无泄漏及正确释放。媒体 malloc/OOM、JNI Get/SetByteArrayRegion/NewByteArray 失败、部分分配、取消与 lease loss 也覆盖擦除路径。当前 `veil_attachment_memory_check.c` 假定 C seal/open 各两次 allocation/lock；去重后用明确用途和 owner 的新断言覆盖被消除副本，不维持旧 API 兼容任务，也不能简单删除锁失败断言。
5. 当前新核心 codec 固定向量及 encode/decode，边界长度 1、65535、65536、65537、25MiB 及超限拒绝；逐帧篡改/乱序/删帧/截断/缺 FINAL/提前 FINAL/尾随数据、错误 key/AAD、摘要不匹配全部不发布 clear。完整性失败不得出现可见临时媒体。
6. 对 owned input 加输入变更/回调竞态、并发 close、double-free、取消及重试检查；digest/seal 来源一致。秘密 native handle 的寿命和 secret SDK 工作内存需另取得平台证据。
7. 在原 Android 应用/测试进程权限与原全量 QA 下记录 page size、process limit、VmLck/峰值 RSS、allocator 和并发操作峰值；25MiB 媒体 size 增长不应再令 key/state 的锁定需求线性增长，strict record 则仍以其真实秘密驻留预算准入。其他平台分别验收。

验收均为后续方案，未执行或标记通过。保持“未获生产认证、无部署、无旧业务开发”；即使未来 91 cases 通过，也仅是原隔离合成 QA 的对应范围，不证明生产群 E2E、Android 持久化、SPQR 实际 key mixing 或上线激活。

## 8. Read paths 与来源限制

实际读取/搜索来源如下；owner 的动态工作树没有取得不可变 revision/hash，行号对应本次读取时内容，owner 后续修改后应重新对齐。本审查不宣称 snapshot/制品身份认证。目录搜索只用于定位指定边界，未运行源码或测试。

- `/Users/huangjiahao/Downloads/YNX_Chain_Social_Crypto_Core_Rebuild_v2_ZH.txt`：相关关键词检索，95–120、182–240、431–466 行规范正文。
- `/Users/huangjiahao/.codex/memories/MEMORY.md`：crypto/rebuild 关键词及 176–200 行；仅用于既有规划背景，历史记忆没有作为当前实现证据。
- `/Users/huangjiahao/.codex/AGENTS.md`：存在但内容为空；祖先与相关子目录 AGENTS 路径存在性检查未返回其他指令内容。
- `/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001/apps/social/crypto-engine/sodium/veil_attachment.h`：全文。
- `/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001/apps/social/crypto-engine/sodium/veil_attachment.c`：全文。
- `/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001/apps/social/crypto-engine/sodium/veil_attachment_jni.c`：全文。
- `/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001/apps/social/crypto-engine/sodium/veil_attachment_memory_check.c`：全文，只读未执行。
- `/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001/apps/social/crypto-engine/java/com/ynx/social/matrix/VeilAttachmentNative.java`：全文。
- `/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001/apps/social/scripts/veil-libsignal-qa/VeilAuthorizedDeviceFanoutCheck.java`：Port/Device/Fixture、runSynthetic 和 91 cases 相关代码；最初输出有截断，对遗漏的前部定向补读。未执行。
- `/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001/apps/social/crypto-engine/java/com/ynx/social/matrix/VeilAttachmentOutbox.java`：全文。
- `/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001/apps/social/crypto-engine/java/com/ynx/social/matrix/VeilMatrixAttachmentTransport.java`：全文。
- `/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001/apps/social/crypto-engine/java/com/ynx/social/matrix/VeilMatrixAttachmentRead.java`：全文。
- `/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001/apps/social/crypto-engine/java/com/ynx/social/matrix/VeilSignalProtocolStore.java`：全文。
- `/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001/apps/social/crypto-engine/java/com/ynx/social/matrix/VeilSignalRecordSnapshot.java`：全文。
- `/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001/apps/social/modules/native-matrix/android/src/main/java/com/ynx/social/matrix/VeilRecordTransaction.kt`：全文。
- `/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001/apps/social/crypto-engine/java/com/ynx/social/matrix/*.java`：VeilAttachmentNative/CryptoEngine/serializedSession 等关键词搜索，另命中 VeilAuthorizedDeviceFanout、VeilMatrixContextBinding、VeilBackupNative；未对这些搜索命中文件做完整实现审查。
- `/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001/apps/social/modules/native-matrix/`：CryptoEngine/serializedSession/record port 定位搜索及 AGENTS 文件定位；不代表整个模块审查。
- `/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001/apps/social/crypto-engine/sodium/BACKUP_CONSUMER_CONTRACT.md`：memory/CryptoEngine 搜索命中，尤其显式 lock denial、原始 state representation 要求。
- `/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001/apps/social/crypto-engine/swift/README.md`：搜索命中的 native memory/candidate/durable storage 限定；未审查 Swift 实现。
- `/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001/apps/social/crypto-engine/pq-auth/PROTOCOL.md`：搜索命中的资源预算描述；未审查 PQ 协议实现。
- `/Users/huangjiahao/.codex/worktrees/social-wallet-chooser-20261001/apps/social/crypto-engine/SIGNED_DEVICE_ADMISSION.md`：CryptoEngine/locked/mlock/memory 关键词搜索，无命中。

后续读取实际 Android 测试日志及 AndroidStore 来源见更新报告的新增 read paths。没有外部资料检索，没有完整审查 libsignal/ART/libsodium allocator 内部，因此不对这些未读部分的 lock/GC/销毁能力作肯定结论。初始文件定位枚举到既有 evidence 文件名，未读取那些制品内容。尝试定位的 VeilSignalStore.java/VeilRecordTransaction.java/VeilRecordKind.java/VeilRecordPort.kt 不存在，未当作已读证据。
