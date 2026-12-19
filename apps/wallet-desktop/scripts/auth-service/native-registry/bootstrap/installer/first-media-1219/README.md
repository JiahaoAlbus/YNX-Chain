# Yank 隔离测试网的首次托管介质

此处只在普通开发身份下整理已审过的构建输入。它不进入 Wallet 客户端，不随客户端自动安装，也不包含角色凭据、密钥、账户、数据库、审批或运行选择。

## 生成与独立核对

在本目录使用预先复核的 macOS arm64 独立 Node 26.7.0。QA 是原有的审核输入目录，WORK 是新建在有文件属主保护的本地卷上的 0700 目录。不要使用忽略文件属主的移动介质。路径均为绝对真实路径，输出不得存在。

    umask 077
    verify_first() {
      env -i HOME=/var/empty PATH=/usr/bin:/bin "$QA/standalone-01/test/node" \
        --no-addons --no-global-search-paths --disable-sigusr1 "$@"
    }
    verify_first media.mjs build "$QA/joint" "$QA/installer_02" "$QA/standalone-01" "$WORK/base"
    verify_first media.mjs verify "$WORK/base"

按[Device 增量的步骤](../device-media-1219/README.md)生成 DELTA 和 PROGRAMS。DELTA 是已核介质目录，PROGRAMS 是持有 BUILD.json 和 programs 两项的目录。不要指向单个可执行文件。

    verify_first payload.mjs build "$WORK/base" "$DELTA" "$PROGRAMS" "$WORK/roles"
    verify_first payload.mjs verify "$WORK/roles"
    verify_first payload.test.mjs "$WORK/roles" "$WORK"

这批原料的 MEDIA.json 摘要为 060c94dbf24f6b5f0ddbeae812aced3f5fc42de9b917a332eb5938b225f8fd8b。PAYLOAD.json 摘要为 368d601cbea83b0d1618752eb585717ed38a870c4026b49525e10e3bb97808c6。核对程序在新进程逐件核对五个角色目录中的 52169 份运行依赖和 20 份程序文件。复制和核对不会使文件可执行，重新签发过的程序需重新审核。

## 交给真实保管方之前

- 由实际承担人核对[三角色规范](../first-operator/README.md)、[五角色隔离](../isolated-operator/README.md)及本机角色、组、目录和访问控制。五个服务主体分开运行，不能单靠账户个数证明审批独立。
- 先确认是否已执行过任何一次首次操作。首用、恢复原签发能力与读取旧报告是三种操作。旧状态缺失、版本冲突、写入应答不明时先查原件，禁止补造标记或再次申领。
- 受保护安装后在最终路径核对每个角色的程序、设备号、属主、模式和受审启动材料，按[启动前核对](../launch-review-1219/README.md)及原审批进入。未取得真实批准时不执行首次托管。服务控制权和用户交易批准互不替代。
