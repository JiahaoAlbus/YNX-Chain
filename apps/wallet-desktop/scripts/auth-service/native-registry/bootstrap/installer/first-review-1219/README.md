# 首次托管离线复核

在 installer 目录下由未提权的普通用户执行。QA 是原 bootstrap/.qa 的独立目录，包含 joint、installer_02、standalone-01 和 purpose-02。N 为已核对的独立 Node 26.7.0 arm64、OpenSSL 3.6.4。OUT 必须为 QA 外独立私有 0700 目录下的新绝对路径。不要使用系统目录或已有服务目录。

```sh
umask 077
review_wallet() {
  env -i HOME=/var/empty PATH=/usr/bin:/bin "$N" --no-addons --no-global-search-paths --disable-sigusr1 "$@"
}
review_wallet first-review-1219/packet.mjs inspect "$QA" "$OUT"
```

保留命令输出的 manifestSHA256。请用另行传递的原摘要 PIN 在可信的核对环境复核同一输出。打开 START.html 即可离线阅读。程序不使用密钥、管理员凭证或审核决定。inspect 只用原有的 first-operator/plan、isolated-operator/device 及目录检查，读取本机的系统目录元数据。原审核图要求本机目录搜索策略只包含本地目录。若不满足，需由管理员核实目录服务，不改变系统设置。

```sh
review_wallet first-review-1219/packet.mjs verify "$OUT" "$PIN"
review_wallet first-review-1219/packet.test.mjs "$OUT" "$PIN"
```

定向测试仅在 OUT 的私有父目录另建一个不可信反例目录，保留原件。公开包只有 START.html、OPERATIONS.txt、OBSERVATION.json、SHA256SUMS。现场摘要仅有公开固定角色名称、编号、文件摘要、核对时间与分类，禁止加入账号、私有回执、密钥或可执行文件。若目录核查不全或发现冲突，必须先处理原问题。无任何输出可以供签发器当作权限。生产环境更换程序、图、平台和任何审核材料时，原摘要和测试结果均不可代替独立核准。
