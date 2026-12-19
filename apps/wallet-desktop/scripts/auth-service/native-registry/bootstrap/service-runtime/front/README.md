# Wallet 身份服务的 HTTPS 前置分流

本目录是原 HTTPS 代理的请求处理组件。仅负责 /v1/auth-identity/source-current。部署方继续持有 TLS，Wallet 和两个 current 服务不取得 TLS 私钥。组件不监听端口，不签发身份，不决定哪个用户有权签名。原 Gateway 仍按独立审核的档案、同一设备和会话状态签署原结果。客户端仍要验证服务器证书、SPKI、签名、时效与原 nonce。

## 从已核源码构建

在 service-runtime 下，NODE 指固定 macOS arm64 Node 26.7.0，SHA256 af2ae32b3a2d58e945a6d7620ee1af5f89826211ffa842c10afacd88a5bf6ffd。SPLIT 指原扩展所得的 Final、Device 两份未登记源码及其 UNREGISTERED.json 的共同父目录。OUT 用新绝对路径，父目录必须为本人独占的 0700。不要把旧角色目录当输出。

```sh
env -i HOME=/var/empty PATH=/usr/bin:/bin "$NODE" --no-addons --no-global-search-paths --disable-sigusr1 front/prepare.mjs "$SPLIT" "$OUT"
env -i HOME=/var/empty PATH=/usr/bin:/bin "$NODE" --no-addons --no-global-search-paths --disable-sigusr1 front/front.test.mjs "$OUT"
```

测试只适用于隔离构建机。它必须先成功独占本机 6439 和 6440 两个空闲端口，任何一个已占用都会在发送前失败，不能在已运行服务上执行。构建读取两边各 10435 文件独立核验，并从同一版本的 live.mjs 提取双角色路由，保留首次 Final 单角色选择器。运行目录内仅保留所需的 15 个文件。无账户、证书、密钥、私有审批、开发目录、测试监听器或签发程序。UNINSTALLED.json 是来源和核对记录，不能作为批准。

## 最小部署步骤

1. 原服务所有人按照上级 launch/README.md 完成独立的档案审核、密钥托管及 current 服务部署。首次仅能使用已登记 Final 的 YNX-WALLET-FINAL-FIRST/v1。已有独立 Device 登记后才可在停旧排空并复核新版本后使用 YNX-WALLET-DEVICE-ROUTES/v1。所有参与实例必须共同固定逐字节相同的 routes.json，保留各自独立的部署决定和后端注册。不得把普通 Wallet 映射到 developer。固定的原请求端点是 https://wallet-auth.ynxweb4.com/v1/auth-identity/source-current。两个角色只允许同一受保护主机上的 127.0.0.1:6439 与 127.0.0.1:6440。部署主机须禁止不受信进程接管这两个后端。签名验证仍由客户端独立完成。
2. 部署者通过独立受信路径取得 release 图摘要、审核的路由原件与摘要、原端点 SPKI SHA256 以及当前公开叶证书的 DER 文件。只核公有材料，不传私钥。执行下面的只读核验。成功只代表材料相符，TLS 提供者还必须核证书链、用途、撤销和域名控制。客户端继续使用原有系统信任与 SPKI 双重校验。

```sh
env -i HOME=/var/empty PATH=/usr/bin:/bin "$NODE" --no-addons --no-global-search-paths --disable-sigusr1 front/inspect.mjs "$OUT" "$GRAPH" "$ROUTES" "$ROUTES_SHA256" "$LEAF_DER" "$SPKI_SHA256"
```

3. 仅原 HTTPS 管理者可审核该程序、固定 Node 和入口服务。确认服务主体使用独立非特权 UID，不得与 481 至 485 的签发和托管角色或 Wallet 用户共用。核验管理员认可的启动身份、程序、UID/GID 与文件 ACL。固定目录为 /Library/Application Support/YNX Wallet QA/CurrentIngress。各级目录必须由 root 持有，组和其他用户不可写，拒绝软链接。节点程序 node 由 root:wheel 以 0555 模式安装。release 内文件、routes.json、ingress-decision.json 必须为 root:wheel 的 0444 单链接文件。管理员在独立审核后提供的 ingress-decision.json 为 SDK 规范 JSON 原文，无尾换行。仅允许 version（YNX-WALLET-CURRENT-INGRESS/v1）、approved（审核结论）、uid（原服务主体）、releaseSHA256、routesSHA256、endpointSPKI 六项。此目录无决定生成器。管理员预先从受信原件复核整个程序和依赖，核验在导入任何代码前完成，不以进程内自查替代。
4. 仅适用于由部署方拥有的同版 Node HTTP/1.1 HTTPS 代理。在它的启动入口代替原单个 request 回调，不可在旧监听器之上再添加一个。禁止代理改写 URL、缓存、转发凭据、记录原查询参数或将 current 回退给其他服务。其他请求仍交给原处理程序。原服务器继续持有 TLS 配置和网络监听权限。使用固定 Node、审定的原代理宿主及清空的环境，禁用附加模块和全局依赖查找。非 Node 代理不能直接安装本组件，也不能通过新增 HTTP 头表示已核 TLS。

```js
const {bindCurrentHandler} = await import('./release/ingress.mjs')
const owner = bindCurrentHandler(originalRequestHandler)
if (owner.startupFailure) reportStartupFailure(owner.startupFailure)
// 将 owner.request 作为原 HTTPS 服务器唯一的请求处理回调。
// 在原服务退出钩子中排空本组件后再停止后端。
await owner.withdraw()
```

5. 仅精确 GET、原主机、原证书 SPKI、原路径和规范参数顺序可达。代理透传原响应字节，上限 393216 字节。前置截止 1800 毫秒，原客户端上限 2000 毫秒。无配置时原路径返回 503。请求不符返回 400，未知摘要返回 404，限流返回 429，上游异常返回 502 或 503，截止返回 504。不能据错误结果认为用户已撤销或已授权。服务撤回、更换路由或审批会失效并排空，恢复必须由原服务重新核验启动。结束前只确认本机连接关闭，后端仍需自行履行原操作的物理完成和封存合同。
6. 上线验证必须用真实受信的已安装客户端及同一审核版本验证两个目标，同时验证撤销、过期和关停。当前隔离测试只覆盖未安装拒绝、公开证书负例、原选择器和本机传输，不证明真实 HTTPS 控制、签发、登记或任何账户权限。
