# Keep the Element entry point on one build

Publish the `index.html` from the same build as its `bundle.js`, `bundle.css`, and theme stylesheets. Keep every hashed asset URL that the generated index references; do not rewrite bundled CSS to an earlier revision during an incremental publish. Relative application URLs, login setup, and user-selected themes do not change.

The build calls `check-static-cohort.py` to reject a mixed entry point or missing entry assets. A server repair can switch just `index.html` when all of the matching assets already exist: verify each asset from the container and HTTPS origin, replace the entry atomically, and reread it from the origin. If verification fails, restore the exact previous entry. Do not restart Element just to update this static file.

2026-12-10：Tavern 网关已移除指向旧构建的脚本预加载，只保留首页的 Matrix 预连接。域名专用配置与 `config.json` 复用同一响应；公网两者均返回 200。真实冷启动验收曾出现 Element 配置报错，因此追加脚本预加载的 HTML 候选已撤回，原静态入口原样恢复；保留网关修复后重新验证，新浏览器可发起单点登录。房间同步和私有媒体的耗时未验收。

网关发布保留了 WeChat 固定路由、主站自动登录和可选设备验证，未重建网关或聊天服务，也未调整登录、房间同步和私有媒体请求的缓存策略。未经核对的路由偏移仍停止发布。

## 首访语言与聊天界面按需加载

Element 叠加层只在无参数的普通 Tavern 首页、浏览器兼容且原生配置允许自动登录时提前执行原生启动判断。若发起单点登录，不初始化语言、主题或房间界面；若发现已有会话、未能发起登录或需展示错误，继续原有渲染流程。登录回调、邀请、深链接和独立应用窗口不走这条提前路径。展示界面时，只有未手选语言才按浏览器语言匹配，`zh-CN` 等地区码匹配 `zh-hans`，原生英文兜底保留。

本地只读核对了锁定源码的叠加结果、TypeScript 语法和启动分支；尚未生成发布构建。验收生产候选须以新浏览器网络记录确认：发起主站登录前无语言包请求；真实回跳、已有会话、错误页及中英切换仍按原流程可用。回退使用上一个同批次静态入口及资源，不更改登录服务。
