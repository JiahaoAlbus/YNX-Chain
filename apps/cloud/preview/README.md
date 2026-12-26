# YNX Cloud 本机开发版

打开应用，点“进入本机测试空间”。按 ⌘N 创建文件夹，按 ⌘O 选择文件，或拖入后核对目录再确认。方向键移动焦点，Esc 关闭详情，⌘F 搜索。若另一窗口已更改项目，刷新后检查新版本。遇到结果未知时先核对原记录，不要重复提交。

数据保存在本机的 `~/Library/Application Support/YNX Cloud Local Preview-v1`。退出后本机分享链接停止提供服务。单个文件最多 8 MiB，开发空间共用 64 MiB。仅用非隐私测试文件。服务端可读取内容，未做客户端加密。开发版使用独立的本机测试身份和短期会话，不请求真实钱包，不连接正式 LINK 发行链。没有开发者发行签名或公证。

## 从源码构建

需要 Apple Silicon Mac、Xcode 命令行工具、Go 1.25 系列、Node 24 或兼容版本，以及 go.mod 所需依赖。从仓库根目录执行。输出目录必须在仓库外且尚不存在。

```sh
work="$(mktemp -d)"
npm --prefix apps/cloud run preview:mac -- "$work/build"
app="$work/build/dist/YNX Cloud Preview.app"
node apps/cloud/scripts/local-preview-lifecycle.mjs "$app"
```

`build/BUILD-INPUTS.json` 记录本地 Go 文件、工具版本及部分构建输入。包内资源、可执行文件和归档校验值见 `build/dist/BUILD.json`。仅本地 ad hoc 签名。该命令不安装、不替换既有应用。测试使用临时目录，保留失败现场。

有 Chrome 和可解析的 puppeteer-core 时可执行以下集成检查。本轮使用 puppeteer-core 24.10.0。每个场景使用新目录、开发版服务与独立浏览器配置。

```sh
chrome="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
node apps/cloud/scripts/local-preview-journey.mjs "$app" "$chrome" "$work"
node apps/cloud/scripts/local-preview-journey.mjs "$app" "$chrome" "$work" --folders
node apps/cloud/scripts/local-preview-journey.mjs "$app" "$chrome" "$work" --conflicts
node apps/cloud/scripts/local-window-journey.mjs "$work/build/ynx-cloudd" "$work/window"
```

最后一条单独编译 AppKit 测试窗口，使用 WKWebView 与隔离文件输入输出。人工选择和保存面板、真机登录和公网发布仍需分别验收。

## 软件界面约定

依据[用户指定的推文](https://x.com/GaoShanZkk/status/2128040860269076676)选用四个设计参考。以下版本用于设计检查，应用运行时无需下载它们。

- [Hallmark](https://github.com/Nutlope/hallmark/tree/04977e15f3dfd6ee4b74c887dac3eb52665d6c92) 的 app 模式用于文件工作区和静态界面检查。
- [UI UX Pro Max](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill/tree/2f9be02dc029aad58f3d3acb3538c7e2c3ec7846) 用于侧栏、搜索、文件表和详情栏，密度 7、动效 2、变化 3。
- [Taste](https://github.com/Leonxlnx/taste-skill/tree/033b4aa63209158a6a8dd90c8a20bc2e782efbca) 的 directory 布局用于目录层级、列表和检查器。窄窗口在列表和详情间切换，返回时恢复搜索与行焦点。
- [Jakub Krehel 的界面技能](https://github.com/jakubkrehel/skills/tree/2c72762dbc0c87b787ee4ec3e8c9de2579e57c5a) 用于系统字体、键盘焦点、触控尺寸、深色对比和操作文案。

检查长文件名、多语言、空文件夹、配额迟到、取消拖入及旧修订冲突。界面以文件操作为中心，不使用营销首屏。开发版身份和说明仅在打包时加入，禁止合入正式页面。
