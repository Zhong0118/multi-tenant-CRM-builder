# 产品地图与权限矩阵

服务对象是有多家独立公司、分工明确、字段和流程经常调整的销售或服务团队。平台维护可复用的配置，公司决定何时启用，员工按自己的工作范围处理记录。一个自然人可以在不同公司承担不同角色。公司之间不共享客户台账。

[架构与数据流](architecture.md) · [领域语言](../CONTEXT.md) · [操作指南](guides/) · [本轮基线与风险](audits/product-renewal/baseline.md)

## 从开通到经营

1. 平台创建空白公司，或在创建时套用已发布模板。邀请可以先于账号存在。首位管理员注册、接受邀请后，平台才能启用公司。
2. 公司管理员检查草稿、默认权限、公海、关系和流转规则，做发布分析。相关对象可按初始化分组共同发布。工作台另行预览、发布并按角色选默认值。
3. 管理员邀请员工、确定分组及例外授权，先用员工身份核对可见表、标题、列和操作范围。员工从工作台进入今日跟进、待联系记录或任务。管理者从团队动态或工作台查看进展。
4. 用销售模板举例，线索经审核后分配或入池，领取后确认联系并建立跟进。配置好的动作可创建跟单、关联来源、安排下一次待办。成交后按规则建立客户，期刊登记和评级可另配对象及管理员流转。模板决定命名、状态、字段映射和成交定义。实际启用前应以该公司的已发布配置和样表验证各步。[首家公司设计原型](design/07-首家公司业务模板.md)没有锁定所有企业的业务规则。
5. 完成跟进可写入沟通结果。管理员复核团队任务、目标与日报，按经营指标返回记录排查异常。离职操作将名下记录和未完工作交给另一位在职管理员，再停用原成员，保留已完成历史。

**配置复用的边界**　从来源公司采集已发布流程、当前公海及适用全员的目标时，保留编辑中模板自己的工作台，跳过人员、成员例外、指定员工目标、业务记录和执行历史。模板版本只初始化符合空白条件的公司。已有公司不会随新版本自动升级，也不会自动合并同名对象。[初始化操作](guides/work-goals-and-workflow-templates.md)

## 如何读矩阵

`P` 表示 `/platform`，`W` 表示 `/workspace/{tenantCode}`，大括号是实际参数。表中动作以通过身份验证、对象处于可用状态、数据版本仍有效为前提。平台身份单独不拥有任何 W 权限。租户管理员和员工单独不拥有任何 P 权限。兼任者进入哪个区域就接受该区域的授权检查。

“证据”列是可复核的实现或行为场景。短名对应 [HTTP E2E](../apps/api/test/) 的 `<短名>.e2e-spec.ts`，Web 名称对应 [页面](../apps/web/src/app/) 或 [功能组件](../apps/web/src/features/)。具体通过范围以相应日期的测试、浏览器记录为准。

### 账号与工作空间

| 页面 | 身份与操作 | 数据范围、限制 | 证据 |
| --- | --- | --- | --- |
| `/` | 访客可切换[八张实景截图](screenshots/landing.webp)，预览[字段权限与关联合同](screenshots/landing-tables.webp)、[行业建表方案](screenshots/landing-builder.webp)，练习导入、公海、跟进和[团队商机核对](screenshots/landing-team.webp) | 只用合成数据。AI 问答与跟进场景共用本页待办，确认后模拟新增，拒绝不新增。重置清空五个试用场景的操作，刷新还原整页。所有公开示例均不调用模型或公司接口 | landing-page、table-preview、builder-preview、ai-follow-up、product-demo |
| `/register`、`/login`、`/forgot-password` | 手机验证注册、登录、找回密码 | 注册创建个人账号。可用的找回方式受短信、邮件和账号验证状态制约 | auth、email-identity |
| `/waiting`、`/invitations/{invitationId}` | 已登录用户查看、接受、拒绝邀请 | 仅匹配当前账号的有效邀请。接受建立成员关系。草稿公司的首位管理员仍需等待平台启用后才能进入配置。已撤销、过期、重复接受不可重复入职 | onboarding、platform-tenants |
| `/workspaces` | 所有已登录用户选择公司 | 一家可用时默认进入。无成员关系的普通账号转等待页。公司未启用或成员已停用时可返回选择页 | Web WorkspacesPage、critical-api |
| `/account/profile`、`/account/security` | 本人维护昵称、头像、各公司职位、密码、邮箱、通知偏好和登录会话 | 个人资料与公司显示名分开。绑定邮箱需验证，撤销会话影响被撤销的登录端 | account-profile、email-identity、auth-persistence |

### 平台管理员

| 页面 | 可执行的操作 | 范围与限制 | 证据 |
| --- | --- | --- | --- |
| P | 查看租户状态、开通事项和近期运营变更，进入公司或服务管理 | 按平台运营数据汇总。运行状态中的数据库、Redis 有实际探测，短信和邮件就绪只代表配置检查 | platform-tenants、platform-mail、RuntimeHealthService |
| P`/tenants`、`/tenants/new`、`/tenants/{id}` | 搜索筛选、建公司、检查配置来源、重邀或更正首管、启停、分配服务 | 首管更正与重邀限草稿。DRAFT → ACTIVE，ACTIVE ↔ SUSPENDED，未关闭状态可转 CLOSED，关闭无恢复入口。激活要求在职管理员 | platform-tenants、business-templates |
| P`/templates`、`/templates/new`、`/templates/{id}` | 创建、编辑、采集流程预览、分析、发布、查版本、应用 | 读取指定来源配置，应用当前发布版本到符合条件的目标。应用记录与草稿在同一事务落库 | business-templates、workflow-template-inheritance |
| P`/jobs` | 查模板应用人、目标、版本和对象数 | 仅成功落库的模板应用记录。没有通用任务排队、失败列表或重试功能 | PlatformOperationsRepository.listOperations |
| P`/audit` | 按公司、动作、对象类型、操作者类型、北京时间筛选平台日志 | 列表、总数、筛选选项同一范围。平台账号授权与邮件测试、服务配置、公司开通/状态/首管变更、模板应用和套餐变更。首管手机号更正只留事件。记录字段、跟进内容及其他业务日志留在公司 | critical-api、platform-tenants |
| P`/settings`、`/settings/ai-models`、`/settings/telephony` | 查运行状态、向本人已验证邮箱发送测试、配置模型和电话线路 | 平台级服务和配置。外部供应商可用性须在目标环境独立验证 | platform-mail、model-configuration、platform-telephony |
| P`/ai-plans`、`/telephony-plans` | 套餐维护、公司额度或分钟分配、使用汇总 | 平台服务范围。模型密钥、回调凭据不进入演示截图 | ai-governance-admin、ai-metering、platform-telephony |

### 租户日常工作

| W 下的页面或入口 | 租户管理员 | 员工 | 数据范围与证据 |
| --- | --- | --- | --- |
| 首页、`/dashboards/{dashboardCode}` | 管理工作台，查看团队和本公司经营结果 | 我的工作台，处理本人跟进、任务、目标及可见组件 | 按角色默认值和已发布受众选择，查不到可用定义时保留业务入口。组件还要通过对象、记录、字段检查。dashboard-sales-metrics、dashboards-leaderboard |
| `/statistics` | 核对经营指标、时段和口径 | 在获准范围内分析 | 复用工作台定义。跟随时段的指标可与紧邻的等长上期比较。可下钻的指标按最近更新时间及记录编号稳定排序，每页至多 20 条，逐页重验当前权限。打开记录后可在同一标签页短时返回原页。数据变化时以重新查询为准。[统计口径](guides/workbench-sales-metrics.md) |
| `/objects/{objectCode}` | 全表、负责人、公海视图，管理共享视图和本人视图 | 在可读范围搜索、筛选、排序、保存本人视图，使用可用的共享视图 | 侧栏动态生成。个人视图仅本人可管理，管理员也不能读取他人个人视图。桌面[显示设置](screenshots/record-columns.webp)可按名称检索已显示和可添加的列，仅限可见业务字段及可用系统列。清空搜索后可调整顺序。record-views、record-filter、record-pagination、record-list |
| `/objects/{objectCode}/new`、列表批量操作 | 新建、指定负责人、批改、删除 | 需对应授权，新建归本人。批改逐条验证，不可删除记录 | 管理员指定新负责人时，对方须在职且能读写归给自己的记录。普通表和公海一致。仅改字段时不追溯重判旧指派。批改最多 100 条，逐行返回冲突或失败。dynamic-records、member-group-access |
| 列表内导入导出、`/import-export` | 选择对象，校验映射、查重、指定归属或按设置导入公海，导出所选范围 | 读且可创建并获导入许可方可导入。读且获导出许可方可导出 | 执行入口在具体表。CSV/XLS/XLSX 前端每文件 10 MB、单表 10,000 行、40 列。按行数和字节分批，API 每次最多 500 行，CSV 导出最多 5,000 行。[独立开关与旧版本规则](guides/member-record-transfers.md) |
| `/objects/{objectCode}/{recordId}` | 查看、编辑、改归属、追加活动、删除允许删除的成员沟通活动 | 查看可读字段、修改可写字段、按权限追加活动 | 公海未领取时员工不可查看沟通历史。删除完成结果对应的活动不重开待办。record-activity-preview、record-pool、follow-up-results |
| 详情中的关系、附件 | 按可见记录关联或解除、管理附件 | 要求对应记录访问及写入权限 | 关系同时检查两端，源记录需可写。组员列可写不自动授予整条记录写权。member-group-access、files |
| 详情中的状态、流程和跨表操作 | 按流程角色执行，查历史及规则结果 | 按允许角色、状态和必填字段执行或预览 | 重新验证源、目标与权限，失败回滚。action-engine、cross-table-automation、critical-api |
| 业务表公海、私域与分配 | 分配、释放、归类旧记录、复核保护、解保释放 | 获准领取、确认联系、释放本人记录 | 领取和分配需读写权限、符合归属条件及当前版本。组长不能代组员领取或变更负责人。record-pool、record-pool-lifecycle |
| `/follow-ups`、详情跟进区 | 安排本人或合格成员的跟进，按记录核对团队跟进 | 安排本人跟进，处理分给自己的待办，可改期、转交、取消、完成 | 个人清单按接手人筛选，仍须可读关联记录，写入和转交再查双方资格。员工在公海预览期间只保留原可读范围内的本人待办状态，隐藏完成结果并禁止操作。work-assignment、follow-up-results |
| `/work` | 管理团队通用任务、本人日报，查看员工日报 | 本人任务、结果、每日目标、本人日报 | 通用任务不依赖业务记录。完成由接手人或管理员执行，管理由创建者或管理员执行，转交限管理员。每人每天一份日报。work-assignment、work-business-metrics |
| `/team` | 查成员动态、日报、业绩，设目标及提醒 | 无团队页权限 | 目标面向全体或指定在职员工，按公司时区计日。work-goals |
| 通知入口 | 查看本人消息、标已读、跳转 | 同左 | 消息归收件人，打开时复查目标访问权。notifications |
| `/files` | 管理公司资料的版本、发布、撤回和业务表资料，访问本人文件 | 提交公司草稿、查看本人草稿及生效版本、按授权查看表和记录附件、管理本人文件 | 个人文件连公司管理员也不可代查。表及记录权限在读取时生效。files |
| `/calls`、记录拨号 | 管理本公司通话记录 | 全局通话列表仅本人，记录内另按可读记录和号码列判断 | 开通或已有历史时出现通话入口。拨打另需套餐、绑定及允许字段。供应商回调需独立认证。telephony |
| `/ai`、沟通、筛选、写作和导入辅助 | 使用已开通能力，管理配置 | 本人会话，按实际授权使用建议或确认提议 | 套餐、公司设置、额度和业务权限共同约束。确认前重验。ai-confirmation、ai-proposal、communication-drafts、filter-preview、import-assist |

### 租户管理与低频设置

下列均限本公司管理员。员工侧栏没有设置入口，直接访问时页面返回不可用状态或 404，服务端仍检查角色。成员页对员工不预取名册，公司审计对非管理员显示拒绝状态。

| W 下的页面 | 操作与生效时间 | 范围与证据 |
| --- | --- | --- |
| `/settings` | 查看成员和配置概况，进入各分区 | 只汇总本公司。Web SettingsOverview |
| `/members`、`/members/{id}/access` | 邀请、重发、撤销、组长与成员维护、在职状态、角色、权限覆盖、交接 | 保留最后一位有效管理员。成员覆盖和组关系变更从新请求生效。onboarding、member-groups、member-group-access、work-assignment |
| `/settings/objects`、`/new` 和 `/{objectId}` 子页 | 建表或从模板初始化、字段、默认列表、员工权限、状态、流程、自动化、发布分析、版本、停用与恢复 | 草稿需发布。停用保留历史及未发布改动，依赖检查可能阻止操作。公海设置独立保存后生效。object-publication、object-lifecycle、workflow-template-inheritance |
| `/settings/relationships` | 盘点关系、跨表规则及配置入口 | 配置跟随源对象发布，运行记录在对应业务对象查看。cross-table-automation |
| `/settings/dashboards/{dashboardCode}` | 新建、设受众、选择数据源与组件、编排、保存、预览、发布、排序、选角色默认值 | 预览按操作者授权，发布后员工仍按自身权限统计。旧 `/settings/dashboard` 跳转到 home 配置。Web dashboard-routes、dashboard-sales-metrics |
| `/settings/ai`、`/settings/daily-brief`、`/settings/objects/ai-builder` | 公司分配、使用与操作记录、关注事项、辅助建表 | 受已开通能力约束。建表确认生成可审查的草稿。ai-governance-admin、daily-brief、ai-table-builder-objects |
| `/settings/telephony` | 选择可拨字段、配置坐席和成员绑定 | 开通公司服务后在设置中显示。telephony |
| `/audit` | 按公司日历、资源及操作者筛选，查业务变更 | 仅当前公司。个人文件及 AI 私密请求另行保护。critical-api、ai-governance-admin、files |

## 三条经常混淆的业务规则

- **谁能看哪一行**　管理员读取本公司的业务对象。员工必须先有对象读取权和可见标题。默认范围为发布配置中的 ALL、OWN 或 NONE。成员覆盖可将组长设为 GROUP，按当前同组负责人解析，失去组长资格后回到 OWN。OWN 看当前负责人，不看创建人。公海另查对象开关和本人标题可见性。
- **谁能改哪一列**　列有 EDIT、CREATE_ONLY、READ_ONLY、HIDDEN。员工系统列只读。普通更新同时服从读、写范围。组长可有独立的组员列配置，须开启修改总开关。混合范围查询只使用共同可见的列。[组员权限示例](guides/group-record-field-access.md)
- **何时回收**　普通未指定负责人、明确入公海是两种状态。启用分阶段公海后，领取或分配通常进入待联系。成功联系进入跟进中，到期按阶段与来源回池。受保护记录没有常规回收期限，解保释放需管理员确认。无阶段旧记录先人工归类，不批量猜测历史期限。

## 统计应回答的问题

“本期新增”用创建时间，“本期成交”用业务确认日期和明确的成交状态。按负责人归属时，转交会改变历史日期的归属结果。状态分布呈现当前存量，漏斗图形本身不能证明历史转化率。日报的共享业务指标来自员工默认工作台，沟通登记、任务完成数和每日目标另有来源。未配置、权限不足、查询失败与真实零值必须分开处理。

当前优势在于同一家公司可以同时维护本人的私域、组员的受限视图、共享公海和管理汇总，且可以在不复制客户资料的情况下复用流程。多公司集中运营并不意味着跨公司经营数据打通。跨租户联合分析、自动升级已使用模板、智能外呼、知识库与 ERP 互通均不作为当前交付能力。
