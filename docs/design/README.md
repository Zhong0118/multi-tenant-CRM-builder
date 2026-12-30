# 百杰 CRM 设计与交互规范

2026-12-29 更新。这里维护公开体验、个人账号与登录后工作区的共同约定。[产品地图](../product.md)定义身份和数据范围，[架构说明](../architecture.md)定义运行边界。本页下半部的历史资料用于追溯设计决策。

## 方向与取舍

用户确认的目标是让三种角色能高效完成各自的工作。桌面优先展示可处理的业务内容，手机能判断状态、完成主要操作。沿用现有 Ant Design 和共享组件，减少装饰、重复卡片与无意义的留白。

下列布局细节和样板由 Agent 根据现有实现和本轮桌面、手机走查归纳。新增页面先选对应的页面类型，业务判断以服务端返回的身份、授权和已发布配置为准。

| 页面类型 | 先回答的问题 | 布局与入口 |
| --- | --- | --- |
| 公开首页与认证 | 可以试什么，怎样开始 | 首页把试用入口放在对应功能旁。明确标注合成演示和 AI 示例。登录、注册、找回密码用单一主表单，切换时保留已验证的邀请去向 |
| 个人账号 | 当前是谁，操作会影响哪些公司 | [AccountShell](../../apps/web/src/components/layout/account-shell.tsx)固定保留我的工作区、公司邀请、个人资料、账号安全。选择公司与邀请使用居中窄面板。资料和安全使用设置宽度，两列在窄屏按阅读顺序堆叠 |
| 平台运营 | 哪些公司需要处理 | [平台导航](../../apps/web/src/components/navigation/platform-navigation.ts)聚合开通、配置与运营。总览区分草稿、运行中、已暂停、已关闭。有数据时进入对应名单，返回保留查询条件。平台身份不提供客户数据 |
| 公司经营 | 哪些指标异常，谁能处理 | [工作区导航](../../apps/web/src/components/navigation/workspace-navigation.ts)分开日常业务和低频配置。管理员先看团队积压，再查已发布指标、来源与明细。表名、列名和状态均来自当前公司 |
| 员工执行 | 今天先联系谁，哪件事逾期 | 跟进、一般任务与目标分别标明口径。客户名打开对应记录，任务名定位到任务，完成动作紧靠目标。先呈现本人待办，经营图表放在后面 |
| 资料阅读与问答 | 找到了什么，依据在哪一版 | [文件与知识库](../screenshots/ai/README.md)宽屏并排显示列表与原文，窄屏点标题阅读。引用显示文件、版本与位置。选段时明确说明哪些内容会发给哪个模型 |

## 品牌与语义角色

[百杰标志](../../apps/web/src/components/brand/logo-mark.tsx)用于品牌识别。[台账插画](../../apps/web/src/components/brand/ledger.webp)用于公开介绍和账号入口。个人账号页使用 [AccountHeader](../../apps/web/src/components/layout/account-header.tsx) 的浅绿格纹和一行范围说明。业务页以白底、细分隔线和紧凑工具条为主，给记录和图表留出空间。

令牌定义见 [globals.css](../../apps/web/src/app/globals.css) 与 [Ant Design 主题](../../apps/web/src/components/theme/workspace-theme.ts)，[主题测试](../../apps/web/src/app/providers.test.ts)核对两处一致性。页面引用语义令牌。

| 用途 | 使用约定 |
| --- | --- |
| 阅读与层级 | `--font-ui` 统一中西文字体。正文用 `--text-primary`，说明用 `--text-secondary`。标题、按钮与短标签末尾不加句号。金额靠右，连续数字等宽，单位随数值显示 |
| 导航与动作 | `--color-primary` 标记主要动作、可进入的指标与焦点。当前项同时有背景和可访问状态。图标沿用 Ant Design Icons，纯图标控件提供可读名称 |
| 状态与危险操作 | 已完成用 `--color-success`，逾期、失败与破坏性确认用 `--color-danger`。状态必须有文字。区分主动停用、尚未启用与加载失败。提示框四边等宽，选中的资料、会话和片段用浅底色与选中状态标明，避免加粗左侧色条 |
| 密度与边界 | 行间用 `--border-hairline`，分组用 `--border-default`。控件用 `--radius-control`，设置分组用 `--radius-reading`。同一组字段共用标签列宽，长内容可换行 |

### 尺寸标尺

新增或改动页面按下表取值，取舍原因与各波次计划见 [UI 升级路线图](../plans/2026-12-29-ui-polish-roadmap.md#4-第-0-波统一标尺)。尚未轮到的旧页面可能还没有对齐。

| 用途 | 取值 |
| --- | --- |
| 字号 | 页标题 20，区块标题 16，正文与行标题 14，说明与表头 13，标签与时间 12。工作台指标 `--font-size-metric`，多指标条 `--font-size-metric-sm`。业务页不小于 12，头像单字除外 |
| 字重 | 只用 400、500、600 |
| 行高 | 纯数据表 `--row-dense`，业务记录 `--row-default`，姓名加副行 `--row-identity`。业务表按密度取紧凑 40、舒适 44、完整 52 |
| 间距 | `--space-*`。控件之间 8，工具条到内容 12，区块之间 24 |
| 三级文字 | 只放在白底上。侧栏灰底和分段控件里用 `--text-secondary`，否则对比度不足 4.5 |
| 手机号 | 不截断、不折行。空间不够时先让出按钮和次数 |

## 可用组件与交互

| 场景 | 入口和规则 |
| --- | --- |
| 页面骨架 | [Page](../../apps/web/src/components/layout/page.tsx) 选用 full（列表、工作台）、settings（设置）、form（单表单）、reading（详情）、editor（设计器）或 bleed（自行管理边距）。[PageHeader](../../apps/web/src/components/layout/page-header.tsx) 放标题与主操作，PageToolbar 放筛选和批量动作 |
| 筛选与表格 | [FilterBar](../../apps/web/src/components/workbench/filter-bar.tsx) 和 [StatusTag](../../apps/web/src/components/workbench/status-tag.tsx) 配合使用。筛选、排序或切换视图时同步处理页码、选择和待确认操作。窄屏优先保留名称、状态与主动作，宽表仅在自身区域滚动 |
| 表单与确认 | PageSection 按任务分组，SettingRow 对齐标签。错误贴近输入项并与输入框关联，提交中防重复，失败保留输入。个人资料可按 Esc 放弃当前字段。撤销会话前显示目标设备、最近使用时间与后果 |
| 分析与下钻 | [工作台时段](../../apps/web/src/features/dashboard/workbench-period.ts) 保留起止时间与工作台，比较开关只作用于分析页。明确时区、单位、字段和是否受时段影响。空值、零值、失权和查询失败分别呈现。无配置时不填演示数字 |
| 状态与恢复 | 整页为空、出错或无权限用 [StatePanel](../../apps/web/src/components/workbench/state-panel.tsx)，页面里某一块没有内容用一行高的 [EmptyState](../../apps/web/src/components/workbench/empty-state.tsx)。复用[路由状态](../../apps/web/src/components/feedback/route-states.tsx)与[弹层宽度](../../apps/web/src/components/feedback/overlay-size.ts)。加载时保留位置，失败给出恢复入口和可用的请求编号。批量结果分成功、失败、跳过 |
| 记录列表 | 标题行、工具行、条件行共三层，说明收进标题旁的提示。行内动作只留「…」，常用动作在标题悬停或聚焦时出现，触屏从「…」进入。卡片标题最多两行，金额或日期作主字段 |
| 边看边写 | 需要对照记录填写的内容用右侧抽屉，遮罩透明。从抽屉进入下一步时在原位覆盖（`push={false}`），不在抽屉上叠弹窗 |
| 统计与话单表 | 通话明细、排行、日月统计和坐席共用行高 40、表头 36 的样式，数字列与表头靠右。整页没有录音或纪要时收窄该列，不隐藏。对比用同色细条，不自动标红。模拟数据在标题旁标明，不逐行重复 |
| 常驻面板 | 电话面板展开时，1200 以上的页面在右侧让出空间，更窄时在页尾留出滚动空间。面板底部动作固定，关闭后焦点回到打开它的按钮 |
| 键盘与移动 | 焦点可见，关闭弹层恢复焦点，异步列表定位到原对象。轻动效限于切换和操作反馈，尊重 prefers-reduced-motion。使用长名称、空数据和受限身份复看桌面及窄屏，检查键盘、触摸和整页横向溢出 |

## 样板页面

[公开首页](../../apps/web/src/features/landing/README.md) · [选择公司](../screenshots/workspaces.webp) · [个人资料](../screenshots/profile.webp) · [平台总览](../screenshots/platform.png) · [管理工作台](../screenshots/admin.png) · [员工工作台](../screenshots/employee.png) · [手机分析](../screenshots/statistics-mobile.webp)

## 不要做

避免把首家公司专有字段、状态或图表固定到平台导航。不要只用颜色表示结果、把不可用项做成可点击按钮，或用隐藏入口代替服务端授权。展示图使用[本地合成数据](../guides/local-development.md#复现产品演示)，避开手机号、密码、令牌和登录设备信息。历史截图与当前产品图分开保存。

## 历史设计与决策

下列材料保留各阶段的设计背景。早期提到“流程待实现”、飞书、电话 Bot、固定菜单或特定技术选型时，先看当前实现与验收范围。

| 材料 | 用途 |
| --- | --- |
| [项目说明](01-项目说明书.md)、[页面列表](02-页面功能列表.md)、[数据模型](03-数据模型定义.md)、[技术栈](05-技术栈规定.md) | 2026-08 初期设计快照，追溯早期目标及约束 |
| [V3 交互](04-交互与样式约束-v3-final.md)、[V3 页面设计](06-页面设计-v3-final.md)、[平台原型](08-超级管理员页面规范.md) | 页面模式和设计演变。V1、V2 保留原路径供旧验收引用 |
| [首家公司模板](07-首家公司业务模板.md)、[配置与运营指南](../guides/) | 区分行业示例和通用机制。落地需要核对实际字段、发布版本与权限 |
| [ADR](../adr/) | 0001 的“配置型平台”仍适用，首期租户不能设计流程的范围已经扩展。0002 至 0004 记录混合模型、邀请和发布快照决策 |
| [历史规格](../superpowers/specs/)、[开发计划](../superpowers/plans/)、[专项计划](../plans/)、[审查记录](../audits/) | 还原问题和证据，日期只代表记录时间。根目录旧打包说明及视觉 QA 也按历史资料阅读 |
