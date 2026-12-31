# auth userscript 交付报告

## 交付

- [安装脚本](./auth.user.js) 与 [安装说明](./README.md)
- [验证码浮标](./otp-float.png)、[浅色面板](./panel-light.png)、[深色面板](./panel-dark.png)
- 源码在 `extension/userscript/`，实现提交为 `0ba4ab6513a525bee744004d7695d2f295263f91`
- GitHub 工作分支为 `task/userscript`，合入目标为 `feat/auth-workers-v0.1`

## 功能

- 识别标准 `autocomplete="one-time-code"`、常见字段属性、数字键盘模式和分格输入。根据绑定或唯一 issuer 匹配定位条目，点击浮标填充并复制，可关闭本页浮标
- 面板可搜索发行方或账号、按数据源及标签筛选、复制当前码或下一码、查看预计到期或生效倒计时、绑定当前主机名
- 首次使用从菜单进入 auth 站点上的 MCP 设置。提供连接测试、配置修改、绑定清理，以及无效令牌、MCP 关闭、网络失败等提示
- 通过 `GM_xmlhttpRequest` 使用 Worker 现有 MCP JSON-RPC。项目的 Worker 实现和文档确认了 `tools/list`、`tools/call` 与 `structuredContent` 的接口格式。条目元数据使用可刷新的本页内存缓存。验证码仅按操作请求，并在输入框或剪贴板中交付

## 验证证据

Chromium 154 无头运行本地测试页面。Playwright 拦截了页面导航，使用测试凭据和模拟 MCP 实现，模拟 GM 请求、存储及剪贴板 API。验证用例如下。

| 用例 | 结果 |
| --- | --- |
| 首次引导、保存、连接测试、401、MCP 关闭、网络失败 | 通过 |
| 唯一发行方匹配、浮标位置及关闭、普通框填充、`input` 和 `change` | 通过 |
| 六格 OTP 逐格填充及前导零 | 通过 |
| 动态插入的 React 18 受控框更新组件 state | 通过 |
| 无匹配时静默、搜索、来源与标签组合筛选 | 通过 |
| 当前码和下一码复制、倒计时、绑定跨导航生效、清除绑定 | 通过 |
| 六次填充或复制各产生一次 `get_code`，其他操作均未取码，GM 持久存储无验证码 | 通过 |
| 脚本语法、元数据授权清单、分发副本一致性及 PNG 文件 | 通过 |

## 安装

选用油猴或脚本猫，导入 [auth.user.js](./auth.user.js)。在 auth 的「设置 → MCP」启用访问并创建凭据。打开管理器菜单「auth · MCP 设置」，用默认地址 `https://auth.oonn.me/mcp` 和所得令牌测试连接，随后保存。匹配不到时从「auth · 验证码」选中条目并绑定域名。完整步骤见 [README](./README.md)。

## 管理器差异与限制

- 使用两边共有的经典 GM API。油猴提供剪贴板回调，脚本猫文档的经典接口没有提供该回调，因此脚本统一使用两参数调用。匿名请求也统一省略 `cookie` 参数。请求使用 `redirect: "error"`，油猴文档标注该选项需要 build 6180 或更新版本，脚本猫标注从 0.17.0 起采用该选项。[油猴文档](https://www.tampermonkey.net/documentation.php?ext=d2&q=GM_xmlhttpRequest) · [脚本猫 API 文档](https://docs.scriptcat.org/docs/dev/api/)
- 管理器兼容性核对覆盖元数据及文档 API。Chromium 行为验证使用 GM 替身，真实管理器中的跨域请求、Origin 处理和系统剪贴板仍待实机验证。验证使用模拟数据和模拟令牌
- 自动匹配只覆盖唯一发行方、域名全称及少数常见域名后缀。多账号、自定义 issuer、部分子域名及非标准控件可使用手动绑定和复制。脚本在顶层页面查找常规 DOM 输入，浮标需有避开控件的空间
- 单次条目查询最多显示 100 项，超出时通过搜索或筛选缩小范围。下一码倒计时为估计值，HOTP 无时间倒计时
- 为避免在第三方站点录入令牌，令牌设置放在 auth 来源。默认配置限制到 auth 来源，自托管来源需要在脚本副本中显式许可
