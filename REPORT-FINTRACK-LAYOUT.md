# onme FinTrack 布局优化报告

基线 origin/feat/auth-workers-v0.1 6daf08f，分支 task/fintrack-layout，合并目标 feat/auth-workers-v0.1（main 是上游跟踪，不合）。
协调员亲自实施：Codex box3 额度耗尽未落地、Grok box1 free 限额、cmd 额度耗尽、dl 登录验证失败。

## 盘点与形态说明
onme 无侧栏：顶栏品牌+菜单、设置页 52px 行是 Roye 既定形态，不另造侧栏。共享层在 web/apps/auth/src/components/auth-workers/ui.tsx（PageShell/Card/SectionHeader/ListRow/Chip）与 design.ts，上游文件零改动。

## 改动
- 面包屑：PageShell 在二级页（backTo 存在）显示父级灰（验证码/设置）› 当前黑，可点回父级；一级页不显示。标题 26px/600，副标题灰一行沿用。
- 分区卡头：SectionHeader 新增 icon/count；全站 20 处分区头加语义图标（云同步/诊断/健康/账号/备份/范围/格式/MCP 凭据·审计·令牌·端点·授权/恢复/同步历史/重建/迁移/WebDAV），MCP 凭据/审计/授权与同步历史加真实计数徽章。
- 条目卡层级：代码卡间距 10/12→16、卡内边距加大（grid 20、large 24/20），固定宽 auto-fill 随容器不变；Card 圆角 16、内边距 24；主区纵向间距 20。
- 标签：标签筛选胶囊加真实计数（全部=条目总数、各标签=含该标签条目数），非点击标签圆角改胶囊 999/高 24，选中胶囊沿用。
- 设置页 52px 行/灰方图标既定口径不变；同步手动规则、单用户保险库、MCP 默认关、重复清理均未触碰（diff 无同步/后端逻辑）。

## 验证
- auth vitest 全量：209 过、2 败（export-backup、extension-cache）；干净基线 stash 对照同 2 败，属既有非回归。
- tsc：报错仅既有 generate.tsx 与未构建 wasm 包，本次文件无报错；eslint 改动文件报错为既有 spread 模式。
- 图标名逐个核对 @hugeicons/core-free-icons@4.4.0 包内存在。
- 生产构建由 deploy workflow 执行（本地缺 Rust wasm 工具链未跑 build:auth）。

## 残留
无侧栏分组/连线（形态既定）；截图待生产部署后 Roye 刷新确认。
