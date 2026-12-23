# Keep the Element entry point on one build

Publish the `index.html` from the same build as its `bundle.js`, `bundle.css`, and theme stylesheets. Keep every hashed asset URL that the generated index references; do not rewrite bundled CSS to an earlier revision during an incremental publish. Relative application URLs, login setup, and user-selected themes do not change.

The build calls `check-static-cohort.py` to reject a mixed entry point or missing entry assets. A server repair can switch just `index.html` when all of the matching assets already exist: verify each asset from the container and HTTPS origin, replace the entry atomically, and reread it from the origin. If verification fails, restore the exact previous entry. Do not restart Element just to update this static file.

2026-12-10：Tavern 网关已移除指向旧构建的脚本预加载，只保留首页的 Matrix 预连接。域名专用配置与 `config.json` 复用同一响应；公网两者均返回 200。真实冷启动验收曾出现 Element 配置报错，因此追加脚本预加载的 HTML 候选已撤回，原静态入口原样恢复；保留网关修复后重新验证，新浏览器可发起单点登录。房间同步和私有媒体的耗时未验收。

网关发布保留了 WeChat 固定路由、主站自动登录和可选设备验证，未重建网关或聊天服务，也未调整登录、房间同步和私有媒体请求的缓存策略。未经核对的路由偏移仍停止发布。

## 首访语言与聊天界面按需加载

Element 叠加层只在无参数的普通 Tavern 首页、浏览器兼容且原生配置允许自动登录时提前执行原生启动判断。若发起单点登录，不初始化语言、主题或房间界面；若发现已有会话、未能发起登录或需展示错误，继续原有渲染流程。登录回调、邀请、深链接和独立应用窗口不走这条提前路径。展示界面时，只有未手选语言才按浏览器语言匹配，`zh-CN` 等地区码匹配 `zh-hans`，原生英文兜底保留。

本地只读核对了锁定源码的叠加结果、TypeScript 语法和启动分支；尚未生成发布构建。验收生产候选须以新浏览器网络记录确认：发起主站登录前无语言包请求；真实回跳、已有会话、错误页及中英切换仍按原流程可用。回退使用上一个同批次静态入口及资源，不更改登录服务。

## 页面先显示，再挂载聊天

HTML 内置原生站点图标和页面标题，不包含账号、房间名或消息。真正渲染时才启动同批次基础样式；直接跳登录时保留这层页头直到浏览器离开。成员、线程和搜索所在的右侧面板在展开时加载。左侧房间列表、聊天消息、登录回跳和加密规则不变。

隔离 Chromium 用真实公网首页响应替换候选 HTML，并阻断应用脚本和聊天样式：两次分别在 1.64 秒和 2.61 秒显示页头，HTML 返回后到出画只用约 20 毫秒。这不是正式构建或登录后可用时间，不能承诺每次两秒。发布验收需分别记录冷、热首帧与会话可用时间，并验证右侧面板首次展开。

## 公开 Matrix 版本探测与首页并行

网关候选只给无参数首页添加 `/_matrix/client/versions` 的匿名预加载，客户端沿用正在进行的同一个发现请求，不提前下载脚本、登录方式或其它资源；带查询参数的入口仍只有原来的预连接。隔离浏览器通过保留真实响应只补这一条头部验证：原生 SSO 仍能发起，版本请求只有一个；包含 `auth_metadata` 的候选会重复发出 404，未纳入。验证上线版本时需等旧的 60 秒边缘首页缓存过期，或仅清理该首页缓存后再测。

## 未登录桌面首页并行发起登录发现

普通桌面首页没有会话或待处理邀请时，入口脚本同时读取站点配置、Matrix 版本、授权能力和登录方式，不等待聊天初始化、房间界面或语言包。仅在四项都符合当前配置时发起原来的 Synapse 单点登录，保留原回跳地址和 homeserver 标记。探测不携带跨域凭据；不匹配、失败或两秒超时均交回原生启动。已有会话、邀请、回跳、深链接和已安装应用不走这条路径。

单次隔离 Chromium 对照：使用真实公网配置和探测响应，将线上入口脚本替换为候选逻辑，并在请求发出时拦截单点登录导航。HTML 响应头至发起登录由 5.35 秒降至 2.10 秒；导航开始至发起登录分别为 7.39 秒、3.94 秒（HTML 边缘缓存分别为 `REVALIDATED`、`HIT`）。候选四个探测在约 1 毫秒内全部发出，回跳地址与原生一致，未请求语言包。此记录不代表正式构建、线上冷启动或登录完成；发布验收仍需在完整静态产物上验证冷启动至发起登录，以及真实回跳和已有会话恢复。

合并验证基础样式延后及匿名版本预加载：隔离 Chromium 保留真实公网配置与 Matrix 响应，替换首入口并拦截实际登录，五次中四次在 HTML 响应头后的 1.37–1.57 秒发出单点登录请求，一次退回原生启动。该结果不能认定为稳定两秒，也没有运行完整 Element 发布构建；发布时仍需验证真实回跳、已有账号及退回路径。

## Build a candidate without touching production

将群提示改为房间说明的版本需在同一发布窗口先更新 Element，再更新角色镜像。成员从房间顶部的信息按钮进入说明；说明根据原有房间设置展示，不改房主写的介绍。旧 Sakana 不支持私下回执，两部分发布之间聊天记忆的个人操作可能暂未确认，不回退到群里发命令。回退先恢复旧角色镜像，再恢复上一套 Element 入口及资源；旧镜像可能恢复发送群提示，保留聊天历史和角色数据。微信桥不需要随此变更重启或迁移。

The entertainment repository uses `main`. In **Actions → Build Tavern Element overlay**, run the workflow on `main` to prepare an Element static candidate. When automatic release is disabled, a push to `main` also prepares a candidate when its build inputs change. Updates to docs alone, the bridge, Synapse, or bot code do not build Element.

The run summary identifies the requested source revision, downloadable candidate, and archive SHA-256. Build inputs are fingerprinted from the tracked overlay and its recipe plus the pinned upstream Element version and revision. The default action links to an identical, unexpired candidate from a successful run of this workflow on the same repository's `main`; it skips the upstream checkout, dependency installation, build and upload. Other branches can build a fresh review candidate but cannot provide reusable artifacts for `main`. Missing, expiring or unverifiable artifacts trigger a fresh build; use the manual **force_rebuild** option to require one. New builds use the pinned Node/pnpm pair and a lockfile-keyed pnpm store cache. The cache is not a release artifact.

When reusing, download the unchanged **tavern-element-web** artifact from the **previous run linked in the summary**, not the current run. The small build-input marker is metadata only, never part of the deployable archive. Confirm the archive digest and review the complete cohort before a separately authorized production publish. A successful build or reuse is not a live deployment or a sign-in test. The project's existing fixed production operations stay in the main PingX repository; do not rerun Matrix initialization, restart services, or change bridge configuration to publish static files.

## `main` 自动发布静态前端

先发布主站仓库的 `Tavern CI deploy` 接收流程，再给多人聊天仓库配置 Actions Secret `TAVERN_WORKFLOW_DISPATCH_TOKEN`。使用专用细粒度令牌，仅授予主站仓库 `Actions: Read and write`；令牌只经 GitHub 的密钥设置页面配置，生产 SSH 凭据仍在主站仓库。目标流程就绪且获准启用后，在多人聊天仓库设置 Actions Variable `TAVERN_AUTO_DEPLOY=true`。

匹配前端文件的 `main` 推送只触发主站流程，主站核对来源和精确提交，由 GitHub runner 构建一次并直传静态包。不会启动 Synapse 邀请模块发布，不重启服务。手动构建候选仍照常；未设置开关时，推送也仍只生成候选。若触发被拒绝，先核对令牌权限、有效期及主站接收流程，不从本机搬运构建产物。

同一 `main` 推送若改到 `synapse-modules/tavern_invites.py`，同一接收流程另外运行邀请模块发布：保留前像，只按既有动作更新该模块并重启 Synapse。单改该模块不构建 Element；同时改两者时分别核验、分别发布，不取消另一项。这个入口不覆盖角色模块、微信桥、机器人或 Synapse 配置。

自动发布保留上一批入口、资源清单和回退记录。源站核对失败会自动恢复；获准手动回退时，用本次主站工作流的发布脚本执行 `python3 -B tavern_ci_deploy.py --rollback-static <运行编号>-<尝试次数>`，只能恢复当前正在使用的发布，不能覆盖更新版本。发布流程核验静态资源和源站入口，不代替真实登录和发消息验收。
