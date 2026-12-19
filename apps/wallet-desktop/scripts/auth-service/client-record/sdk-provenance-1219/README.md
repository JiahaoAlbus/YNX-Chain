# SDK9 离线来源复核

从此目录以普通用户执行。只读取指定的工程源和原清单，只使用本机已固定的 macOS arm64 Node 26.7.0 / OpenSSL 3.6.4。不会启动服务、加载原生插件、发起签发、写入应用或生成准入。

    P="$(cd ../.. && pwd -P)"
    N="$P/native-registry/bootstrap/.qa/standalone-01/test/node"
    : "${PREFIX:?设置原审核 prefix.json 的绝对路径}"
    SIX="$P/publisher/issuer/custody/recovery-1219/.qa/service6"
    : "${NINE:?设置 build-nine/wallet-v4 的绝对路径}"
    inspect_sdk9() {
      env -i HOME=/var/empty PATH=/usr/bin:/bin "$N" --no-addons --no-global-search-paths --disable-sigusr1 "$@"
    }
    inspect_sdk9 verify.mjs "$PREFIX" "$SIX" "$NINE"
    inspect_sdk9 verify.test.mjs "$PREFIX" "$SIX" "$NINE" "$P/client-record/selection-owner-1219/.qa/review-01/PREFIX-REVIEW.json"

测试命令最后一项可省略。提供时对比实际发行预备工具的清单摘要。原 SDK 目录的绝对路径写在清单中，搬迁目录会改变清单摘要。不要把本机 .qa 复制到源码库。

**调用方式**　从 verify.mjs 导入异步函数 verifySDK9(prefixFile,service6Root,sdk9Root)。在注册窗口前运行。返回 origin、三阶段原件和计算摘要、两项 journal 及读取器摘要、逐文件 changes、sdk9PrefixInventorySHA256。异常拒绝。该结果仅用于构建来源核对，不授予设备、角色、签名或交易权限。

**核对依据**　原前缀声明 84d489866a37f7bb22a2d378ff001e4ac252d33d，tree 37ff6b11bd3902acd72a0f3db225badd4d244d44。本机两个项目对象库均未找到这项原始提交，故 baseGitObjectVerified 保持 false。程序用原 materialize.mjs 固定的完整 files 摘要 f4eee820…，核对全部 10425 个文件和实际目录集合。配方提交 260b300bf6837aea8fbf91eb66895b75768b875e，tree aea401347492f3a224a40411e40c469a867d299a。已按该提交实际 Git 文件核对 materialize.mjs、commissioning/stage.mjs、retention/stage.mjs、client-scope 的 candidate、compose、wallet-current 及七项 delta。程序固定这 13 项的顺序与联合摘要，不在线取源。

**生成链**　使用上述真实前缀加七项差量计算服务图，对照 verifiedStage 检验的 b1697c15… 原件。当前 SIX 是先前由留存版本恢复、已按完整字节比对的副本，工具不生成或反推该前像。使用 withOriginal 计算原签发记录留存变更并复核中间摘要 18d064ef…，再以同一 SIX 调用原 candidate(context) 重新生成普通 Wallet 的账户只读登记表。核对 verifiedWalletReview 的完整 10427 文件，包含 10419 项未变、6 项修改和 2 项新增，并单独核对原生 journal 文件和读取器。返回配方身份、原始输入与计算后的完整内容摘要。该配方的 Git 目录本身不包含完整依赖，结果不代表已重新编译、签发或装机。
