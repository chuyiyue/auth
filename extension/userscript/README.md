# auth 验证码填充

同一份 [auth.user.js](./auth.user.js) 可导入 Tampermonkey（油猴）或 ScriptCat（脚本猫）。请选择其中一个管理器启用此脚本。

## 安装与设置

1. 打开 [远程安装链接](https://raw.githubusercontent.com/chuyiyue/auth/feat/auth-workers-v0.1/extension/userscript/auth.user.js)，油猴或脚本猫会自动识别并弹出安装提示。确认安装后，脚本管理器会自动检查并安装后续更新。也可手动下载 `auth.user.js`。在油猴的「管理面板 → 实用工具」或脚本猫的「管理面板 → 导入」中导入文件。也可以在管理器中新建脚本，粘贴文件的全部内容后保存
2. 打开 [auth](https://auth.oonn.me/)，进入「设置 → MCP」，开启访问并创建只覆盖所需数据源和标签的凭据，复制令牌
3. 在脚本管理器菜单中选「auth · MCP 设置」。脚本会在 auth 站点打开设置。填写 MCP 地址（默认 `https://auth.oonn.me/mcp`）和令牌，点「连接测试」，看到成功提示后点「保存」
4. 若浏览器未向脚本管理器授予站点访问权限，请按管理器指引开启脚本权限后刷新页面

## 日常使用

- 当前 HTTPS 站点有可识别的验证码框，且能匹配唯一条目时，输入框旁会显示浮标。点「填充」取当前码、复制并填入输入框。点「×」可在本次页面加载中关闭浮标
- 点浮标的 O 标或在管理器菜单选「auth · 验证码」打开面板。搜索发行方或账号，按数据源或标签筛选。选中条目后点「当前码」或「下一码」复制。面板随后显示预计到期或生效时间
- 自动匹配不到或同一站点有多个账号时，打开面板选定条目，点「绑定域名」。绑定按当前完整主机名保存。重新绑定可替换原条目，「auth · 清除绑定」可清除所有绑定
- 点「刷新」清空本页的元数据缓存并重新查询。计数型 HOTP 的下一码只供预览，复制不会推进计数器

## 权限与适用范围

- `@match https://*/*` 用于识别 HTTPS 顶层页面中的输入框。页面角落不会常驻按钮。无浮标时可用菜单打开面板
- `GM_xmlhttpRequest` 通过 `@connect auth.oonn.me` 访问 auth MCP。地址字段可更改已许可来源的 HTTPS 路径。若自行维护另一台 auth 实例，需在自己的脚本副本中同时修改 `@connect`、`SETTINGS_ORIGIN` 与 `ALLOWED_ORIGINS`；MCP 地址应直达接口
- `GM_getValue` 和 `GM_setValue` 保存配置和绑定，`GM_setClipboard` 写入剪贴板，`GM_registerMenuCommand` 添加操作菜单，`GM_openInTab` 打开 auth 上的令牌设置
- 脚本只在点击填充或复制时向 MCP 请求验证码。脚本存储中没有验证码或 TOTP 密钥。填充后，目标网站可读取其输入框里的验证码
- 自动匹配以 issuer 域名或部分常见后缀下的主域标签为线索。使用自定义发行方名称、子域名或多个账号时可手动绑定。若输入框在 iframe、站点的 Shadow DOM 中，或输入框周围没有安全摆放浮标的空间，可从菜单复制后粘贴
