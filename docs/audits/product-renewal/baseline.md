# 基线复核与证据

复核对象为 `5b3a3e67`（文件中心合入），对照 [2026-11-22 初审](../2026-11-22/architecture-review.md)、[可靠性复核及销售合入后复验](../2026-11-22/architecture-reliability.md)。下表的“已解决”针对原问题，范围以对应实现和测试为限。本轮新增问题和取舍见[整改计划](plan.md)。现行规则见[产品地图](../../product.md)和[架构说明](../../architecture.md)。

## 证据的时间与口径

- 初审基线 `848280b`，销售合入 `7228fc4`，架构可靠性合入 `9cef9ab0`。本次基线已经包含后来的账号、AI、电话、列表、视图和文件工作。用 `git log --first-parent` 与 `git ls-tree -r --name-only` 对照两个提交。未合入的旁支和原工作树未跟踪材料不视为已交付。
- 路由按 `apps/web/src/app/**/page.tsx` 计 52 个文件，含两个兜底和兼容跳转。API 有 53 个 `*.e2e-spec.ts`，数据库有 24 个 `integration/*.test.mjs`，这是测试文件数。是否有可操作的功能需核对导航、守卫、服务逻辑与具体行为断言。
- 新建隔离 PostgreSQL 18.6 容器，使用仓库初始化脚本和独立运行角色，迁移记录 69 条，最后为 0070。public 普通表 78 张含迁移账本，74 张启用 RLS，其中 71 张强制 RLS。email_challenges、login_devices、mail_deliveries 启用但未强制。users、sessions、verification_challenges 和迁移账本未启用。public 策略 154 条。crm_app 的 rolsuper 和 rolbypassrls 都为 false。表数或策略数本身无法证明每一条访问路径已隔离。

```sql
SELECT count(*), count(*) FILTER (WHERE relrowsecurity),
       count(*) FILTER (WHERE relrowsecurity AND relforcerowsecurity)
FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r';
SELECT count(*) FROM pg_policies WHERE schemaname = 'public';
SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'crm_app';
SELECT count(*) FROM _prisma_migrations
WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL;
```

## 原审查逐项复核

| 原编号 | 基线判断 | 复核依据与建议 |
| --- | --- | --- |
| A1、P5 文档 | 部分解决，又有漂移 | 设计索引已指向 V3。交接停在销售合入，旧设计仍将关系与自动化列为未实现。新增权威入口，原始 ADR、历史验收及被引用的旧设计保留 |
| A2、§1.1、§2.6、§3.3 占位 | 部分解决 | `faa6777` 后详情使用 RecordDetailPage，旧抽屉及旧员工权限对照已移除。users、views 和 integrations/telephony 已有真实逻辑。imports 外壳、fields/permissions 的 DTO 占位与 tenant-templates 仍留存。FilterBar 仅页面模式测试引用，executionSummary 仍在公开协议。删除前核对架构测试和消费方 |
| A3、§4.4 lint | 部分解决 | CI 已先构建内部包，再检查 API 生产源和 Web。根 lint 另含测试，不能用其旧报错数推断当前应用质量。此次验证分别记录 |
| A4、B4、§2.2、§5.2 AI 操作 | 部分解决 | contracts 中已有 AI 协议。候选、预览和提交仍分判 operationType，AiProposalService 中还有加锁 SQL。已有记录、活动、跟进命令复用。确认前重验、冲突与重复确认由 ai-proposal、ai-confirmation 保护。未引入处理器注册框架 |
| A5、§1.3 错误翻译 | 已解决 | `infrastructure/database/pool-trigger-error.ts` 按 SQLSTATE 和完整驱动消息识别触发器错误。在事务出口和保存点边界复用，避免基础设施反向导入领域模块 |
| A6、P2 工作台筛选 | 已解决 | API 的 dashboard-definition 和 Web 的 dashboard-types 同用 `@crm/contracts/dashboard-filter`，旧草稿读取与新输入校验有区分。该结论只覆盖筛选形状 |
| A7、§2.5 查询与类型 | 部分解决 | record-list 仍有内联 queryKey，record-api 有批改、导入和活动的手写类型。优先在新增跨页失效或协议变化时统一对应调用 |
| A8、§4.3 字面搜索 | 已解决 | Prisma、工作台与记录 SQL 采用 escapeLikeText 或字面子串。record-filter 及工作台测试覆盖文本查询。普通错误仍包括配置与基础设施异常，接口对外由 ApiExceptionFilter 处理 |
| B1、P1、§2.4、§5.1 动态字段 | 部分解决 | 对象、模板、工作台 DTO 同用 PUBLISHED_FIELD_TYPES。值引擎有 satisfies never，默认值复用 normalizeStaticFieldValue。筛选、分组、标题、导入导出与显示仍需各自声明能力。新增字段的维护路径见架构说明 |
| B2、P3、§3.1 Web 热点 | 部分解决 | `67040b7`、`64d7c925` 后列、布局、选择、导入辅助等分离。设计器发布历史已提取。下表显示主组件依然承担较多交互，优先按独立查询或业务边界提取 |
| B3、P4、§2.3 记录服务 | 部分解决 | `3779170` 抽出读取条件。导入、批改、导出和活动仍在 RecordsService。命令显式调用自动化，仓储同时协调事务、保存点及失败审计。抽离执行器必须保留锁顺序、事务句柄、最终版本和失败审计 |
| B5、§3.2、§4.2 JSON 协议 | 部分解决 | 具名视图、组合条件、工作台筛选和 AI 协议已有共享定义。工作流动作、部分自动化映射与工作台编辑态仍有手写解析。CSV 导出与浏览器解析分开，单个覆盖样例不足以证明所有类型可无损往返 |
| B6、§1.2 模块依赖 | 仍存在 | objects 编译时依赖 actions、workflows、automations，默认值依赖 records。运行时这些模块又依赖发布对象及权限。双向文件依赖中包含类型引用。Nest 可启动，不能由此推定无循环。先保留纯函数，避免为缩短文件引入新包 |
| B7、§4.1 HTTP 验证 | 已接入手动全量 | CI 常规路径跑关键子集，workflow_dispatch 跑全量。HTTP 夹具持有单个 IPv4 监听器。本轮额外修复测试配置载入时机，见下文 |
| B8、§4.1 SQL 测试 | 仍存在 | conversation.repository.spec.ts 仍按字符串分派 SQL。此类测试能查构造条件，不能证明真实锁和隔离。关键变更另跑 E2E 与数据库集成 |

初审 §6 的保留项仍有依据。字段值穷尽分派、五类动作、仓储及时间和 ID 注入、REST、发布快照、RLS、同步事务、Ant Design 与页面局部状态均有实际职责。无需用更换框架来兑现整改单。

### 维护热点

用 TypeScript `createSourceFile` 读取两个提交的目标源码。只计同名顶层函数或类的 `getStart()` 至 `end` 所占行数，包含函数内注释和空行。以下数据用于定位维护范围，不能换算成工时或质量分数。

| 声明 | 848280b | 5b3a3e67 | 说明 |
| --- | ---: | ---: | --- |
| RecordList | 1353 | 1281 | 函数体内 useState 调用由 11 变为 8 |
| ObjectDesigner | 878 | 883 | 主函数两个版本均 17 次 useState、11 次 useMutation |
| MemberTable | 709 | 711 | 仍有独立拆分权限和成员操作的空间 |
| DashboardBuilder | 661 | 661 | 含 20 次 useState，配置与预览仍紧密关联 |
| DashboardCanvas / DashboardRenderer / DashboardWidgetInspector | 85 / 43 / 119 | 85 / 43 / 119 | 主组件长度与整文件长度不同，分别承担布局、分派和属性编辑 |
| RecordsService / PrismaRecordsStore | 936 / 826 | 914 / 810 | 类声明行数，未计类外 SQL 函数 |
| executeActions | 425 | 424 | 保留事务和五类动作语义 |
| AiProposalService | 521 | 853 | 已纳入更多操作校验和沟通草稿执行，继续扩展前需先验证维护成本 |

## 可靠性复核的六组问题

| 2026-11-22 事项 | 5b3a3e67 状态与本轮差异 |
| --- | --- |
| 1. 字段访问与公海 | 已有按记录投影、Object.hasOwn 和本人标题限制。新增发现接手人组权限与本人可写范围混用、员工可读取未领取公海沟通历史。见 `6c8d34d4`、`ffe42718` 的权限回归 |
| 2. 草稿与撤权 | 已按已发布字段和即时成员覆盖分离。0051 修正保护判断。object-publication、member-group-access、record-pool-protection 覆盖。报表在途请求的跨组件原子撤权仍无保证 |
| 3. 批量与失败审计 | 触发器错误翻译与保存点已接入。cross-table-automation 有成功行和失败行同批场景。外部故障导致补记事务自身失败时的持久投递仍待决定 |
| 4. 自动化版本与重复执行 | 手动及字段触发路径有执行记录、版本回读与重复执行测试。记录流程和自动化仍需分别验证，不能由一个成功结果推导全部幂等 |
| 5. 员工导入 | 已与员工新建复用 initialPoolPlacement，record-pool-lifecycle 覆盖并发重试。未自动追补旧记录的期限和阶段 |
| 6. 配置校验与文本搜索 | 工作台解码器、默认值归一化和字面匹配路径保留。分析页继续复用现有配置和服务端查询条件 |

## 本轮新增的边界验证

- **平台审计。** 真实 HTTP 创建带合成隐藏字段的记录。修复前，另一家公司的平台管理员从平台日志收到该字段。原因是 `auditRecord` 为公司审计记录完整值，平台列表直接透出同一份快照。修复 `81c55850` 将运营范围前移到查询，统一分页总数与分面，并去除首管手机号更正的前后值。双身份通过公司审计仍能看到本公司业务，平台入口只看到状态变更和运营原因。0054、0070 的现有 RLS 策略仍负责 AI 与个人文件例外，此次未改线上数据库策略。
- **测试隔离。** 在存在本地 .env 的工作树，HTTP 夹具静态导入会先捕获配置，导致三项假供应商用例报 AI_PROVIDER_UNAVAILABLE。修复 `5b3244ee` 将加载时机移到校验专用测试连接之后。用无效的默认 DATABASE_URL 和禁用的默认 AI_PROVIDER 验证，专用库和假供应商仍正常工作。邮件测试 `3094ea7a` 校验真实 MIME 解析后的段落、收件人和内容，避免绑定一份旧行高。
- **专项结果。** 独立 PG18.6 运行 critical-api、platform-tenants、business-templates、ai-governance-admin、platform-mail、app、isolated-database 共 7 套 40 项通过，Web platform-audit 4 项通过。改用生成契约类型后 critical-api、platform-mail 再跑 14 项通过。此处不累计重复用例，也不代表托管 CI 或外部服务验收。

## 能力状态与文档差异

| 基线分类 | 判断和证据 |
| --- | --- |
| 已实现，有行为验证 | 邀请、激活、动态对象发布、具名视图、权限覆盖、任务与交接、工作流和自动化、文件版本。具体正反例见产品矩阵及所列测试 |
| 已实现，体验不足 | 三种首页优先级相近，个人待办与企业汇总竞争首屏。数字口径、时间比较和返回明细不连贯。改造前屏幕证据单独存放在 [before](before/) |
| 部分实现 | 平台“操作记录”仅能列成功的模板应用。配置就绪不能代表外部服务可用。初版模板的业务名称和验收样表须按租户确认。备份脚本只覆盖数据库 |
| 基线未实现 | statistics 与 import-export 原为无操作占位。工作台配置和表内导入导出已有实现，正确方向是复用这两条路径。通用后台队列、已有租户模板自动升级、飞书与电话 Bot 仍不属于已交付的 CRM 功能 |
| 重复或已移除 | 旧详情抽屉与旧员工权限对照已删除，历史链接保留。重复的设计版本归入历史索引。脚手架包及空导入模块不作为功能入口 |
