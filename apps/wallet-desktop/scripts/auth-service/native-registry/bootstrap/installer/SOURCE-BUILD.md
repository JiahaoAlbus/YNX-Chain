# 重新构建独立身份服务运行时

原桌面 SDK 的 @ynx/batch-v01-candidate/src/native.mjs 第 4 到 7 行及其 PROVENANCE.json、发行 README.md 都记录 Node 26.7.0 和 OpenSSL 3.6.4。SDK 的 original-auth-source-issuance-v2.js 以及 original-auth-source-current-v2.js 在打开私钥文件之前也检查相同版本。不能改用官方 Node 二进制内置的 3.5.7 或 portable 后备算法。

## 公开输入

从 [Node 26.7.0](https://nodejs.org/en/blog/release/v26.7.0) 获取 [源码](https://nodejs.org/dist/v26.7.0/node-v26.7.0.tar.xz)。从 [OpenSSL 3.6 历史版本](https://openssl-library.org/source/old/3.6/) 获取 [3.6.4 源码](https://github.com/openssl/openssl/releases/download/openssl-3.6.4/openssl-3.6.4.tar.gz)。两个 SHA256 同时对照了原站 HTTPS 校验清单和本机相应版本的 Homebrew 源配方。已通过下方 OpenPGP 发布签名核验。原编译启动后补做了原始归档的签名核对。这项证据只对应两个原始下载件，不能替代受控重建或签发。

- node-v26.7.0.tar.xz 必须为 e6b182cbeeab032d1082ca4ac4fe15e3a57de691d3bde78ecf8a761fd56ee356
- openssl-3.6.4.tar.gz 必须为 9bffaa1ad1e07b354c21bd3324ec02fa15579f45a7d0494b3e74bc449b7333ef

## 官方签名复核

首次在独立构建机复现时，请先完成以下校验，再解压和编译。使用空的 PUBLIC_PGP 目录下载官方公开记录。Node 使用[当前发布密钥列表](https://github.com/nodejs/release-keys)中 5BE8A3F6C8A5C01D106C0AD820B1A390B168D356 的公钥验签。OpenSSL 使用[官方公布的证书](https://openssl-library.org/source/)中主指纹 B146647E45A7B33947AB226B2A2C87D161692D40 及其签名子键。验证程序不将下载的公钥加入系统、身份服务或 Wallet。请复核当前公钥状态，材料失效时保持拒绝。

    curl -q --proto '=https' -fsSL https://nodejs.org/dist/v26.7.0/SHASUMS256.txt -o "$PUBLIC_PGP/SHASUMS256.txt"
    curl -q --proto '=https' -fsSL https://nodejs.org/dist/v26.7.0/SHASUMS256.txt.sig -o "$PUBLIC_PGP/SHASUMS256.txt.sig"
    curl -q --proto '=https' -fsSL https://raw.githubusercontent.com/nodejs/release-keys/main/keys/5BE8A3F6C8A5C01D106C0AD820B1A390B168D356.asc -o "$PUBLIC_PGP/node-26.asc"
    curl -q --proto '=https' -fsSL https://openssl-library.org/source/pubkeys.asc -o "$PUBLIC_PGP/openssl-public.asc"
    curl -q --proto '=https' -fsSL https://github.com/openssl/openssl/releases/download/openssl-3.6.4/openssl-3.6.4.tar.gz.asc -o "$PUBLIC_PGP/openssl-3.6.4.tar.gz.asc"

本次使用 Go 1.25.7 和已核缓存，不访问系统密钥环或用户凭据。首次在无模块缓存环境配置时，先通过正常受信模块源准备 provenance/go.sum 中列出的四个模块，不得跳过校验。

    (
      cd provenance
      export GOWORK=off GOTOOLCHAIN=local GOPROXY=off GOMAXPROCS=2 CGO_ENABLED=0
      go mod verify &&
      go run -mod=readonly -p=1 . "$SOURCE" "$PUBLIC_PGP" &&
      PUBLIC_PGP="$PUBLIC_PGP" PUBLIC_SOURCES="$SOURCE" go test -mod=readonly -p=1 -count=1 .
    )

Node 验其签署的 SHA256 清单及单一源码选择，OpenSSL 直接验证源码压缩包的脱离签名。实际两项通过，控制中拒绝了错公钥、修改内容及早于签名日期的时间。程序按原签署时刻及当前时间复查同一签名键。当前公开校验输出摘要为 821997747f6fce4223f56c6042e29ad6c1ba63885521c9dd31d0ac524b751117。新公钥导出文件换版后重新独立核对。

## 本机内部验证

此流程不登录凭据、不安装系统程序、不打开钥匙串。公开编译缓存放在外盘。试验所用卷禁用了所有者检查，只能放公开源码和无权威候选。脚本本身不传递环境秘密。SOURCE 为两个只读归档所在的规范目录，OUT 是刚建立的空目录，JOINT 来自上一层 JOINT.md，QA 是当前用户权限 0700 的空白证据目录。以下从本目录运行。

    OUT="$(mktemp -d '/Volumes/西部数据/YNX-large-work/wallet-role-node.XXXXXXXX')"
    env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin /bin/sh build-source.sh "$SOURCE" "$OUT"
    /usr/bin/xcrun clang -arch arm64 -Wall -Wextra -Werror -I"$OUT/openssl-3.6.4/include" check-openssl.c "$OUT/openssl-3.6.4/libssl.a" "$OUT/openssl-3.6.4/libcrypto.a" -o "$OUT/check-openssl"
    otool -L "$OUT/check-openssl"
    env -i "$OUT/check-openssl"
    env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin /bin/sh build-node.sh "$OUT"
    node --no-addons inspect-build.mjs sources "$SOURCE" "$OUT" "$JOINT" "$QA/input.json"
    NODE_QA_OUT="$OUT" node --no-addons --test inspect-build.test.mjs
    node --no-addons inspect-build.mjs probe "$SOURCE" "$OUT" "$JOINT" "$QA/output.json"

OpenSSL no-shared 只在工作目录生成静态库。Node 的 --shared-openssl 参数在 configure.py 中表示采用外部 include 和库目录。此处明确指定 -L、-lssl、-lcrypto，并拒绝同目录动态版。最终必须结合 otool、实际进程加载表、编译头版本、运行版本和模块 ABI 147 共同检查。只有 probe 能验证新可执行文件，不允许把 sources 回执当作它的结果。首次 configure 预检发现中文卷路径在 config.gypi 被编码为 Unicode，现逐值解析后与原 out/node.target.mk 复核。Node Temporal 因未配置 Rust 保持关闭，与现有 Homebrew 版本相同。这个新图的 OpenSSL 编译头与运行时应同时为 3.6.4，旧 Homebrew 是 3.6.3 编译头和 3.6.4 动态运行时。

真实部署前必须在有访问控制的独立构建方核对供应来源、受保护工具链、OpenSSL 配置、受信 CA 和目标服务 TLS，再由原发布者固定最终二进制与服务完整图并审核。审核后的签名会改变文件摘要，需要复算，不能沿用隔离 QA 的输出标识。真实托管服务仍须独立安装和授权。

## 无启动行为的内部候选包

构建结束且 node-archive.sha256 已由原命令落盘后，可以用以下命令代替上方的 probe 单步检查。WORK 必须是有访问控制的 0700 用户目录下的全新绝对路径。脚本先使用原版开发机 Node 将外盘产物复制到受保护的临时目录，然后检查单一 arm64、动态库、实际进程加载表、版本和内存 SQLite，再把通过检查的 Node、两个上游许可证和公开检查结果打入不包含安装脚本的内部复核包。文件权限均为 0444，不可直接执行，目标目录是独立的 RuntimeCandidates 子目录。该包未签名、未安装。它不会写入现役服务，也不能直接作为系统信任的来源。

    env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin /bin/sh finish-runtime.sh "$SOURCE" "$OUT" "$JOINT" "$WORK"

脚本完整解包并检查文件、权限与公开摘要，另用完全相同的解包程序在临时目录单独运行 SDK 双钥密文与跨进程恢复控制。冷读由同一临时主进程提供一次性随机包裹密钥，不能代表真正的系统钥匙串、正式注册或认证。实际部署前须由独立运维审核最终可执行文件与配置、系统依赖和审批原件，复核受保护目录、负责身份和最终运行映像。正式签发会改变字节，必须在签发后单独核对，不能沿用这里的未签结果。
