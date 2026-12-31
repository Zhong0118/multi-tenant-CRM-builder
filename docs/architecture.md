# 架构与数据流

部署单元包括 Web、API 与独立的导入 Worker。API 和 Worker 共用 PostgreSQL，Redis 用于 API 限流和租约。下文中的模块名对应 [API 领域模块](../apps/api/src/modules/)，Web 功能名对应 [features](../apps/web/src/features/)。

[产品与权限](product.md) · [接手和验证](../HANDOFF.md) · [架构决策](adr/) · [审查证据](audits/product-renewal/baseline.md)

## 进程与依赖

```text
浏览器 → Caddy ┬─ /             → Next.js Web ─┐
              └─ /api/v1/*     ────────────────┴→ NestJS API
                                                       ├─ PostgreSQL 18
                                                       ├─ Redis 限流
                                                       ├─ 附件、工作区原件、头像
                                                       └─ 按部署启用的短信、邮件、AI、电话
离线 Worker → PostgreSQL 18、只读附件卷（导入和本地解析）
可选 ai-worker → PostgreSQL 18、Redis、批准的模型出口、仅 OCR 只读附件卷
构建时  API DTO → OpenAPI → @crm/contracts → Web
运行时  API、Web → @crm/contracts 中的共享校验与类型
维护时  migrate / provision → 管理连接与受限角色授权
```

| 边界 | 入口和职责 | 变更时容易遗漏的约束 |
| --- | --- | --- |
| [Web](../apps/web/src/) | App Router 页面、服务端首屏、客户端 Query 缓存和表单。[服务端和浏览器客户端](../apps/web/src/lib/api/)均走 HTTP | 侧栏按已发布对象生成。服务端也须验证工作空间，缓存键包含租户与查询上下文。仅隐藏按钮无法实现授权 |
| [API](../apps/api/src/bootstrap.ts) | 请求编号、来源校验、会话、DTO 白名单、错误响应、领域服务和仓储 | 活动会话与平台资格、租户资格分开校验。上传、下载、SSE 有独立传输约束。Swagger UI 仅非生产环境开放 |
| [契约](../packages/contracts/) | API 生成 OpenAPI JSON 与 TypeScript，手写协议覆盖组合筛选、视图列、工作台筛选和部分 AI 协议 | HTTP DTO、持久化快照和浏览器编辑态有不同兼容要求。生成文件由 `pnpm contracts:generate` 维护，`contracts:check` 检查漂移 |
| [数据库](../packages/database/) | Prisma 客户端、迁移、SQL 策略、触发器和集成测试 | [Prisma 模型](../packages/database/prisma/schema.prisma)省略了部分手写 SQL 表。关系、附件、工作区文件和导入去重还要看[迁移](../packages/database/prisma/migrations/) |
| [模板](../apps/api/src/modules/business-templates/) | 读取配置、保存草稿、校验并生成模板版本、应用和记录来源 | `packages/tenant-templates` 是预留包。模板内容由 API 和数据库管理。演示脚本及公司名称不参与平台对象识别 |
| [Worker](../apps/api/src/import-worker.ts) | 独立 Node 进程，使用 API 镜像和受限数据库连接。[开发脚本](../apps/worker/package.json)转发到同一入口 | 并行轮询[后台导入](#后台导入)和离线文件解析。公海回收、消息和邮件扫描仍由 API 执行 |

## 身份到数据的权限链

1. [SessionAuthGuard](../apps/api/src/modules/auth/session-auth.guard.ts) 取得会话主体。平台控制器使用 [PlatformAdminGuard](../apps/api/src/common/auth/platform-admin.guard.ts)。工作空间调用由 [WorkspaceGuard](../apps/api/src/common/tenancy/workspace.guard.ts) 用用户和路径代码解析租户、成员、角色，要求两者均为 ACTIVE。[迁移 0081](../packages/database/prisma/migrations/0081_membership_session_cutoff/migration.sql) 在成员从停用恢复时用数据库时间写入 `sessions_valid_after`。该公司只接受严格晚于此时间的会话，工作区列表和成员头像读取也遵守此限制。首次加入和同账号的其他公司不受影响。迁移不追溯此前已经复职的成员。
2. [DatabaseContextRunner](../apps/api/src/infrastructure/database/context-runner.ts) 在事务中用参数化 `set_config(..., true)` 设置 `app.user_id` 和按需设置 `app.tenant_id`。后续 SQL 必须使用同一事务客户端。应用连接用 `crm_app`。管理员连接只用于有授权的迁移、运维和测试准备。
3. PostgreSQL RLS 与复合外键限制租户交叉读写。对象读写再由[有效权限](../apps/api/src/modules/objects/effective-access.ts)组合当前对象发布、成员覆盖和[组长与负责人范围](../apps/api/src/modules/objects/record-read-scope.ts)。列表、导出、聚合复用[读取条件](../apps/api/src/modules/records/record-list-query.ts)。混合范围的查询字段取可见交集，返回值按每条记录的归属裁剪。
4. [平台日志仓储](../apps/api/src/modules/platform-operations/platform-operations.repository.ts) 在分页、计数和分面前限制平台事件，平台首页同样受限。[公司审计](../apps/api/src/modules/platform-operations/company-audit.service.ts) 要求租户管理员和具体租户，并处理 AI 私密请求。两条入口不可复用未经裁剪的查询。现有数据库平台审计策略仍比 REST 可见范围宽。
5. 发布改变默认权限，成员例外和小组关系从新请求起生效。记录写入、直接导入、工作流与关系、附件和跟进操作复用已有成员锁，在取得锁后[复核操作者的角色和会话时间](../apps/api/src/common/tenancy/session-membership.ts)。若请求等待期间操作者被停用又复职，旧会话即使通过了入口校验也不能写入。接收人的截止时间不用于判定操作者会话。AI 确认等写操作也在关键锁后重新核验。多组件报表使用独立事务，不承诺同一时刻的全局快照或能撤销已发送的响应。

## 领域调用与一致性

| 路径 | 状态、持久化与回归依据 |
| --- | --- |
| auth → invitations → memberships | User 与 Tenant 通过 TenantMember 建立多对多关系。邀请接受与名册变更串行处理。离职交接把负责记录与未完工作移交在职管理员，保留完成历史，再停用原成员。临时停用和正式离职按[交接规则](guides/member-record-transfers.md#成员停用离职和复职)分别处理。测试见 member-offboarding、membership-session、work-assignment |
| business-templates → objects → 发布 | 模板版本和对象发布分别记录来源。应用时为目标公司分配对象和字段标识。对象草稿引用字段、默认视图、权限、流程和自动化，发布分析校验依赖，运行时解析不可变快照。停用保留历史，并检查引用和计时器。测试见 workflow-template-inheritance、object-publication、object-lifecycle |
| records → RecordCommand → RecordsStore | 稳定列保留租户、对象、负责人、编号、工作流、版本和删除状态，动态值落 `records.data`。对象内编号与版本约束独立，冲突不能自动覆盖。管理员在[单条建档](../apps/api/src/modules/records/record-pool-placement.ts)、导入和[改派](../apps/api/src/modules/records/record-command.ts)时都按新负责人本人的读写范围校验。导入按批检查接手人，批改按行用保存点隔离失败。测试见 member-group-access、dynamic-records、record-views |
| [查重与合并](../apps/api/src/modules/records/record-duplicates.service.ts) | 只允许公司管理员按当前发布的可查询字段在本表精确匹配。相同值分组按编号生成 n−1 对，分批返回摘要和拦截原因。提交时按成员、业务表、记录顺序加锁，记录按 ID 排序。复验会话、发布、双方版本和匹配值，按服务端记录读取勾选字段，复用更新命令及自动化。更新前后检查[七类关联](guides/member-record-transfers.md#查重与合并)，不迁移历史。软删除凭证和含原因、双方编号和字段名快照（不含匹配值和采用值）的 `record.merged` 审计与更新同事务提交。见 [HTTP 和数据库用例](../apps/api/test/record-recovery.e2e-spec.ts) |
| 删除 → [回收站](../apps/api/src/modules/records/record-recovery.service.ts) | 删除审计绑定发布 ID。恢复仅修改本租户本表仍处于指定删除版本的行。持配置共享锁，复查管理员身份，按 ID 顺序锁行，匹配删除审计、版本和发布时间，检查原归属、待办和附件。删除人和原负责人从本次删除审计关联，交接引起的版本变化仍阻止恢复。可能触发其他记录公海保护的项目单列冲突。恢复自身有规则的受保护记录后，在同一事务中复查关联依据。依据失效保留归属并标记待复核，沿用公海保护审计。清空删除标记、递增版本、逐条写入带原因和原删除审计 ID 的 `record.restored` 同批提交。关联、任务、附件沿用原记录 ID，不重放动作。见 record-recovery |
| [CSV 导出](../apps/api/src/modules/records/records.service.ts) | 事务内按权限取数，释放锁后生成文件，再开事务核对有效权限、发布、视图、记录版本与归属、[原会话](../apps/api/src/common/tenancy/assert-current-session.ts)。失败回滚成功审计。成功时 `record.exported` 的 `stage=generated` 表示允许返回文件，不证明客户端已收取。见 record-export-revocation |
| 列表 → 公海阶段计数 | [列表查询](../apps/api/src/modules/records/records.repository.ts)无筛选时按公海和私有范围分别计数，结合[公海部分索引 0082](../packages/database/prisma/migrations/0082_public_pool_stage_counts/migration.sql)。有筛选时保留单次条件聚合。仅在选定阶段与列表读取范围相同时复用总数。旧记录仍受私域范围限制。见[性能实测](audits/2026-12-27/pool-performance.md) |
| 列表 → 看板和日历 | [分组校验](../apps/api/src/modules/records/record-list-group.ts)复用可查询列集合。[列表查询](../apps/api/src/modules/records/records.repository.ts)在原有可见范围和视图谓词之外叠加分组条件。分组聚合替代普通总数查询，选中值只收窄明细与总数。单选空串参数代表未填写，省略参数代表全部。日期时间按公司时区计算。CSV 复用同一范围，交付前复核日期时间分组的时区。 |
| 公海 → 领取或分配 → 活动与跟进 | [归属策略](../apps/api/src/modules/records/record-ownership.ts)校验动作、版本、阶段、负责人和期限。[锁定逻辑](../apps/api/src/modules/records/record-ownership-locks.ts)按配置咨询锁、成员和用户、对象定义、目标记录的顺序执行。取得成员锁后复查操作者的复职时间界限。运行时读对象用 FOR SHARE，配置写入用 FOR NO KEY UPDATE，领取仍锁定目标记录并核对版本。完成跟进并登记成功联系可在同一事务新增活动、推进阶段并关闭待办。数据库保护触发器可推进记录版本，需回读最终值 |
| workflows / automations → actions → 领域命令 | [Action Engine](../apps/api/src/modules/actions/action-engine.ts)处理创建、更新、分配、建立关系、创建跟进。执行时核验来源、目标、状态和角色，动作整体提交或回滚。员工可经流程向仅有创建权限的表提交记录，归属本人不额外授予读取或改派权。见 action-engine、cross-table-automation。[工作流运行时](../apps/api/src/modules/workflows/workflow-runtime.service.ts)仅对写冲突重试整个事务，最多三次。失败事务之外补记审计仍依赖后续写入可用 |
| [跨表转出](../apps/api/src/modules/automations/automation-runner.ts) | 规则缺省 KEEP。手动转出首次执行时核对预览时的来源表发布版本及处理方式，重放先核对当前权限与幂等结果。MOVE 将目标、关联、执行快照、来源标记及审计同事务提交。[0095](../packages/database/prisma/migrations/0095_automation_source_move/migration.sql) 的复合外键绑定本租户、本记录、本次执行。列表查询及基于该查询的汇总、导出排除已转出记录，详情沿用原权限。管理员按执行 ID 条件恢复并递增版本。重复恢复无副作用。已发布的旧规则和历史数据不变 |
| 工作台 → dashboards → work | 管理员可保存草稿、预览、发布，选择角色默认值。[引擎](../apps/api/src/modules/dashboards/dashboard-engine.ts)按受众和当前权限构造计划，[执行器](../apps/api/src/modules/dashboards/dashboards.repository.ts)在租户事务执行。对比仅适用于绑定时段的指标。下钻要求仍可见的指定工作台、当前发布 ID 和对应组件，复用汇总筛选。状态分布还须传入已发布选项，分组字段由快照确定，翻页位置绑定该选项。日报与团队动态使用员工默认工作台的适用指标 |
| files → attachments | 公司资料按版本和生效范围选择，个人文件仅本人，表和记录附件另查实时授权。元数据与磁盘原件都要恢复。历史数据库原件与磁盘文件可同时存在 |
| 小组 → 主管通话报表 | [小组管理](../apps/api/src/modules/memberships/member-groups.service.ts)在名册锁和版本检查下限制两层。业务表 GROUP 范围、组长与 0080 直属关系各自独立。[0086](../packages/database/prisma/migrations/0086_member_group_hierarchy_and_managers/migration.sql)以同租户复合外键约束父组和主管，触发器记录入组与挂接时间。外呼主管表强制租户 RLS，停用、交接和晋升同步清理授权并更新相关小组版本 |
| 团队范围 → 明细与坐席 | [团队报表](../apps/api/src/modules/integrations/telephony/telephony-reports.ts)在可重复读事务内合并在职直属与分组授权。每条分组路径取最晚生效时间，按员工分别取统计和质检最早有效起点。话单与去重后的成员表按成员、时间连接。质检另经当前记录服务核对记录、号码字段与公海预览限制。只读坐席复用坐席状态计算，响应中不包含绑定、完整手机号或供应商错误 |
| 跟进待办 → 电话外呼 | 连续回访按当前页生成内存队列，每次读取当前记录。拨号请求携带配对的待办 ID 和版本。首次请求在成员、记录和待办加锁后核对权限、归属与状态，沿用原有呼叫幂等键。完成使用独立的跟进更新命令，保留话单结果和任务状态的区别。测试见 telephony、member-groups、call-queue |
| [通话筛选与计数](../apps/api/src/modules/records/record-call-query.ts) | 列表查询在分页前按线路、记录、逐行列权限和当前号码匹配，分组、总数及导出复用谓词。按拨打时间及 ID 取最近一通，只有明确接通和未接通参与历史判定。未关联或换号前的话单留在原历史中。手动结束等待不推断通话结果 |
| 电话记录、纪要与换号历史 | 列表通过 `POST telephony/call-counts` 批量传入同表最多 1000 个记录 ID，租户事务内按当前归属范围、逐行列权限和配置过滤，按当前线路、记录及字段聚合。确认联系复用归属命令。同步纪要在锁内核对主叫、可见字段、记录版本、阶段与纪要，复用记录活动命令写入 `NOTE`，由 0066 触发器更新期限。核验成功的历史号码与绑定同事务写入，[0085](../packages/database/prisma/migrations/0085_telephony_verified_phones/migration.sql) 强制 RLS，快捷项另按当前云升账号与本人过滤 |
| 电话坐席与报表 | [坐席登记命令](../packages/database/prisma/migrations/0084_telephony_self_seat_provision/migration.sql)由非登录角色 `crm_telephony_writer` 持有，仅授予 `crm_app` 执行权。自助换号在供应商请求后重新核对成员、授权和已消费的验证码，登记与本地换绑分事务。[报表](../apps/api/src/modules/integrations/telephony/telephony-reports.ts)在租户事务内按公司时区实时聚合，主管范围与生效时间取交集。管理员 CSV 复用明细权限投影并写入审计。测试见 telephony E2E |
| AI、电话与通知 | AI 在功能开关、用量和用户权限下生成候选，确认前重验并复用领域命令。电话接口校验绑定、套餐和号码字段，回调单独认证并按已有呼叫核对。通知按收件人查询，跳转时重验目标。测试使用假供应商或受控回调，不能代替外部送达、计费和可用性验收 |
| 话单推送与补查 | 仅云升请求及回包按原始 JSON 数字读取长编号。[定时器](../apps/api/src/modules/integrations/telephony/telephony-reconciliation.scheduler.ts)通过 [0094](../packages/database/prisma/migrations/0094_telephony_call_recovery/migration.sql) 的受限函数跨实例跳过已锁行，先推进下次检查时间，只返回公司及通话 ID。进入租户事务核对线路账号，在事务外查话单，再加锁复核。手动操作两次校验当前成员。补查和回调共用通话行锁、首次结果、动态及 0066 计费触发器。详见[匹配规则](integrations/yunsheng-telephony.md#话单推送与录音) |

列表助手在提问和重试时使用 `context.viewId` 标识保存视图，手动改变条件后用 `context.appliedList` 表达已生效的完整条件。`filterDraft` 仅供预览。服务端在租户事务内重新核对视图、字段和成员权限。[搜索与聚合工具](../apps/api/src/modules/ai/tools/list-scope.ts)将同表的模型条件与列表条件交给[记录查询](../apps/api/src/modules/records/record-list-query.ts)分别编译，取交集。模型不能替换关联的视图。客户端传入的页面信息不授予权限。

AI 逐项确认时，[提议服务](../apps/api/src/modules/ai/ai-proposal.service.ts)在持有记录锁的事务内回读命令执行后的版本，连同审计 ID 写入操作结果。版本与预览不同时，[操作仓储](../apps/api/src/modules/ai/ai-operation.repository.ts)只接受同租户、同成员、同一轮提议或同一份草稿、同表同记录、相同发布和初始版本的已成功项所记录的确切版本。每条记录的字段修改在预览时合并，第二次字段修改不能继承前一次的版本。旧操作缺少版本证据时仍判冲突。内部版本不返回客户端。

[模型计量](../apps/api/src/modules/ai/governance/model-meter.ts)按单次请求预留额度。[传输层](../apps/api/src/modules/ai/governance/model-transport.ts)在发送前拒绝地址、拦截非公网解析结果或无法完成 DNS 解析时，账本保留 `unsent` 记录，释放预留，公司和员工的用量均不增加。上游拒绝、重定向或无法确认是否已送达的网络故障保留原结算规则，缺少回执时可能按预留量估算。[本地诊断](guides/local-development.md#模型域名预检)不需要密钥。

表内的测试短名对应 [API E2E](../apps/api/test/)。RLS、触发器、并发和不可变性另见[数据库集成](../packages/database/test/integration/)。

### 后台导入

- 浏览器负责解析、列映射、预检与按归属分组。客户端把同一文件及工作表的稳定批次标识和每次提交尝试的任务标识分开。API 在[任务入口](../apps/api/src/modules/records/record-import-jobs.service.ts)逐批重做预检，校验源行唯一、分片连续、分片内容摘要、发布版本和总数。预检排除项只记行号和状态。整批暂存完成后，显式提交才进入队列。创建和失败重试使用同一成员级事务咨询锁，取锁后按公司、用户和成员统计未过期的在途任务，上限为 5。幂等重放和继续暂停任务不重复占用名额。
- [迁移 0083](../packages/database/prisma/migrations/0083_record_import_jobs/migration.sql)按租户和用户对任务及源行强制 RLS，API 另核对当前成员与业务表。跨租户调度函数只返回身份上下文、任务和租约标识。每次领取一个任务的一批，用 `SKIP LOCKED` 跳过忙任务。成功后将剩余批次重新排到其他已到期任务之后。不同任务轮转，同一租户多个任务仍可能占较多资源。
- [消费者](../apps/api/src/modules/records/record-import-worker.ts)每批获取配置共享锁、任务行锁和成员锁，核对持有者、租约、在职状态、复职截止时间、角色、权限和不可变发布版本。授权以原成员身份和任务创建时间为依据，关页或会话自然过期不影响后台执行。控制和下载另要求当前登录会话。暂停和取消在批次边界生效。
- [同步与后台共用的导入命令](../apps/api/src/modules/records/record-import-command.ts)复用建档、归属、查重、编号与审计。在同一事务中写入行账本、业务记录、逐行结果、任务审计及进度。行账本按租户、对象、成员、文件批次、源行号唯一。当前 Web 和后台启用 `verifyReplay` 核对已有摘要，迁移前无摘要的凭据及未启用该选项的旧同步客户端保留行号去重。
- 处理一行后清空暂存值，取消或确定不能继续的任务清空剩余值。每次轮询顺带清理最多 5 个过期任务及明细，停机期间清理会延后。完成和取消保留 7 天，其他任务以最后进展或控制操作起算 24 小时。成功行账本和审计独立保留。
- 租约 30 秒。异常回滚后按 2 秒、4 秒退避，连续 3 次失败后由原操作人手动重试。权限、归属或发布版本冲突中止，需重新预检。部署和停机见[运维说明](deployment/internal-trial-runbook.md#后台导入进程)，演练见[实测记录](audits/2026-12-27/import-jobs.md)。

### 文件与知识库后台作业

[0087](../packages/database/prisma/migrations/0087_background_jobs/migration.sql) 和[通用作业模块](../apps/api/src/modules/background-jobs/)用于[知识库二期](plans/2026-12-30-knowledge-ai-v2-roadmap.md)。现有离线 Worker 消费 `FILE_PARSE`，没有通用作业对外接口。记录导入仍独立使用 0083。

- 调用方在业务事务中用原始会话时间入队。活动任务按租户、用户、类型和去重键唯一。键只使用业务标识和版本摘要。元信息只允许空对象或数字页码范围，不能传入正文、字节、密钥或提示词。RLS 限当前租户内的发起人或在职公司管理员。状态查询不返回来源、授权或租约令牌，也不授予原件读取权。
- 领取函数跳过已锁行，跨租户仅返回身份和任务头。租约 90 秒，普通处理器每 20 秒续租，解析和索引每秒续租以检查取消或失租。处理前锁定并复核原成员、角色和会话截止时间，事务结束后再执行耗时工作。处理器须响应中止信号，并在读取和外发前检查来源权限、版本与授权。将结果写入放在返回的 `commit(tx)` 内，再次核验业务条件。作业终态更新与业务写入同事务提交，任一失败则一起回滚。失租可能导致重复计算，外部调用需要独立幂等和计量。
- 排队或暂停时可直接取消。运行中的取消请求阻止续租与结果写入，消费者确认取消，崩溃时由后续轮询在租约到期后收尾。默认最多尝试 3 次，重排退避 2、4 秒。暂停后恢复会重置尝试次数，保留原始会话。终态保留 7 天，轮询时每次最多清理 5 条。离线进程串行工作。可选的 [ai-worker](../apps/api/src/ai-worker.ts) 按开关领取 `KNOWLEDGE_EMBED` 和 `FILE_OCR`，使用独立的 Redis 租户锁及 5 秒冷却期，索引单独限频，仍使用相同的公司和个人预算。

### 记录附件字段

- [迁移 0076](../packages/database/prisma/migrations/0076_attachment_fields/migration.sql) 在原附件表增加对象、字段、顺序和缩略图。联合外键约束记录与字段属于同一公司和同一张表。没有字段 ID 的历史附件沿用记录权限。新数据绑定稳定 ID，列名、行序和个人视图不影响归属。
- [记录接口](../apps/api/src/modules/records/records.service.ts)在当前租户事务内按页批量读取元数据，根据每行的本人或组员列权限映射到 `attachmentFields`。公海员工预览不返回字段附件。普通值写入拒绝附件键，记录的 `values`、CSV 和助手记录工具不携带附件元数据。
- [附件接口](../apps/api/src/modules/attachments/attachments.repository.ts)在读写前复查成员、发布版本、记录范围和字段权限。图片先经 sharp 解码生成最长边 160 像素的 WebP，列表按需读取缩略图，预览才取原图，两者均要求登录且禁止缓存。原件沿用数据库或磁盘存储。部署前应用迁移，备份时同时保留数据库和文件卷。
- 单次上传、替换、排序或删除在记录锁下完成。替换必须匹配旧附件 ID，排序必须提交当前单元格完整集合。成功替换后新文件使用新 ID，旧内容与检索块失效，磁盘旧件在提交后清理。失败时回滚文件变更并清理新写入的磁盘文件。记录表单先保存业务记录，再逐件上传，部分成功时只重试余项。
- [文件可见范围](../apps/api/src/modules/files/file-visibility.ts)在搜索、分页和知识库召回前应用当前字段权限。已隐藏或停用字段的附件不会降级成普通附件。
- 普通附件归类调用 `PUT …/records/{recordId}/attachments/{id}/field`。事务内要求普通附件和目标列都可写，只修改同一记录中尚未归类的附件。旧图按需补缩略图，原有私人知识库引用继续按实时权限过滤。
- [文件中心](../apps/api/src/modules/files/files.service.ts)通过 `copyToRecord=true` 在分页前筛选可管理、符合大小限制的有效版本。复制调用 `POST …/files/{id}/copy-to-record`，必须确认共享并指定版本。写入时复查来源、成员、目标列及记录额度，沿用附件存储与失败清理。独立副本不继承知识库收录，审计保留来源文件与版本编号。
- [原件预览](../apps/web/src/features/files/document-preview.tsx)按需请求受保护的下载接口，文件中心指定版本，知识库还要传入对应库。PDF.js 按页绘制。[Worker](../apps/web/src/features/files/preview.worker.ts) 处理 CSV、SheetJS 和 Office 包预检，超过 12 秒或关闭时终止。Office 包上限 1,500 项、单项 12 MiB、展开后总计 32 MiB，预检后重新封装。docx-preview 与 PPTXjs 在惰性文档中生成内容，移除导航并在禁止脚本和外部资源的沙箱内显示。格式和显示上限见[产品规范](product.md#预览原件)。

### 文件正文与版本

工作区版本、记录附件及其独立副本在保存原件的业务事务内登记 `PENDING` 并[入队](../apps/api/src/modules/attachments/parse-queue.ts)。键由不可变来源 ID 和解析器版本组成。图片上传时为 `UNSUPPORTED`。停用时保留待解析状态，不入队、不消费。历史资料由有权管理该版本的成员逐件发起。解析不自动收录，已收录条目重建分块时按下文授权处理。

[解析任务](../apps/api/src/modules/files/file-parse.ts)在准备和提交事务中依次锁定运行配置、原成员及文件或父记录，复用[版本权限](../apps/api/src/modules/files/file-version-access.ts)检查角色、原会话截止时间、发布状态、归属与字段权限。准备时读取数据库原件或受限存储键，释放事务后才访问磁盘、解析和分词。结果与租约终态原子提交，撤回、转交后失权、删除、取消或失租均不能写回。审计只记标识、解析器版本和结果。

[正文提取](../apps/api/src/modules/attachments/file-text.ts)保留严格 UTF-8 TXT、Markdown 和 Poppler 文字 PDF（200 页、5 秒）。Office 和 CSV 每份启动一个空环境 Node 子进程，经标准输入传字节，10 秒超时或中止时强杀。OOXML 先由 yauzl 流式校验 ZIP、本地头、路径、CRC、宏、加密与解压额度，再将已校验内容交给下游。Word 读取固定版 Mammoth 的文档树，升级时回归内部 reader 接口。Excel 复用 Web 的 SheetJS，跳过隐藏表、行列，仅读缓存值。CSV 用 csv-parse，PPTX 用 SAX 按演示关系顺序读取可见页，忽略备注。详见[限制](guides/local-development.md#文件正文)。

[0088](../packages/database/prisma/migrations/0088_document_parse_metadata/migration.sql)在原行存纯文本、解析器版本、可空结构坐标，删除时一并清理。首次失败保留原件与错误，重解析失败保留已有正文、结构和索引。正文或结构变化时，来源触发器跨私人引用轮换 `vector_epoch`、删除可选的向量索引及租约，解析事务重建已有关键词块。触发器无调用参数，不向运行角色返回其他人的收录信息。向量扩展与迁移使用同一迁移角色。

「全部文件」的[搜索](../apps/api/src/modules/files/file-visibility.ts)按可见版本查找字面子串，命中时最多返回 260 字符。打开正文时重新核对版本，响应禁止缓存。知识库另有关键词索引和可选的语义索引。停用方法见[部署手册](deployment/internal-trial-runbook.md#文件解析)。

### 按需识别文字

[内部解析接口](../apps/api/src/modules/attachments/document-parser.ts)统一返回状态、正文、结构、解析器修订和错误。离线解析按文件返回，[Vision 适配器](../apps/api/src/modules/attachments/vision-parser.ts)按页返回。两者共用原件读取、正文更新、审计与分块逻辑。没有外部文档解析服务。

[0093](../packages/database/prisma/migrations/0093_document_ocr_governance/migration.sql)登记 `document_ocr`，不更改已有套餐。版本路径下的 `GET /ocr` 只查公开模型身份与本人作业。确认后的 `POST /ocr` 校验绑定版本、套餐、模型和分配修订的摘要，`PUT /ocr` 按作业 ID 控制暂停、继续和取消。无自动 OCR 路径。模型凭据只在调用时由 ai-worker 解密。[处理器](../apps/api/src/modules/files/ocr-handler.ts)在准备、每秒续租、ModelMeter 预留后的实际发送前和提交时重查成员、原件、记录和字段管理权、套餐、模型与租约。删除、转交、成员停用或角色变化、套餐撤销、模型重分配会撤销活动租约。已经发出的请求仍可能计费。

每次领取最多转写一页。Poppler 仅经管道读写，不继承应用凭据。每页单独预留、限流和结算，不自动重试 SDK 请求。额度不足暂停，429 由队列退避。强制 RLS 的 `document_ocr_pages` 暂存已完成页，限原租户和发起人在运行态读写，终态触发清理。最后一页以换页符拼接正文，更新 `vision-1` 解析结果并在同一事务更新已有分块、按自动授权入队向量索引。中断或失败保留此前可用正文，未收录的文件继续遵守手动收录规则。

### 知识库引用

[迁移 0072](../packages/database/prisma/migrations/0072_file_knowledge/migration.sql)增加 `file_knowledge_entries`。一条收录只关联一个文件版本或记录附件，保存分类和归属。公司库共享当前生效的公司版本，私人引用按租户和用户隔离。复合外键约束租户与来源，唯一键防止重复收录。受限角色的 RLS 只允许本人读写私人引用，写公司库还要有当前公司的有效管理员身份。

[可见性查询](../apps/api/src/modules/files/file-visibility.ts)在同一查询中检查来源、当前版本和收录范围，再计算分类、命中数和片段。公司库始终使用生效版本，即使管理员在文件中心能看到较新的草稿。资料失效或撤权后隐藏引用，来源版本的读取权恢复时才可能重新可见。搜索、正文和下载由服务端分别核验，客户端按工作区、成员、版本和知识库区分查询，失权后清除缓存。已打开页面在重新获取数据时更新，没有权限变更推送。

[收录命令](../apps/api/src/modules/files/files.service.ts)在租户事务内锁定成员和文件或记录，根据来源决定写入公司库或个人库。重复设置同一分类不会追加审计。个人引用沿用私人文件的审计隔离。主助手自动查库与[逐次确认问答](#带出处的知识库问答)分别授权。

### 知识库检索

首次收录时，[切块器](../apps/api/src/modules/files/document-chunks.ts)优先使用 Office 段落、表格行、工作表和幻灯片边界。块的 `location` 记录工作表、原行号、首个可见非空表头行、幻灯片页序或表格序号。其他格式按 PDF 页、Markdown 标题和中文章、节、条组织正文。短段可合并，长段优先按句拆分，保留少量重叠。页和块起始段落从 1 开始，原文位置采用整个已解析版本的 Unicode 码点半开区间 `[start, end)`，含换页符。[阅读器](../apps/web/src/features/files/file-reader.tsx)再换算为当前页的 JavaScript 下标。

[迁移 0073](../packages/database/prisma/migrations/0073_file_search_chunks/migration.sql)为同一租户的每个版本或记录附件存一套块位置、标题和词频。无整段正文副本。受限角色启用强制 RLS，个人文件另限本人。授权读取后在事务外[分词](../apps/api/src/modules/files/lexical-index.ts)，写入前加锁复查来源和管理资格，索引与收录一起提交。多个私人引用可复用同一份业务资料索引。移出、换版和撤权后，旧块不再参与该用户的查询。删除原件时同步清理索引。

中文分词使用 Node 24 内置的 `Intl.Segmenter`，保留带分隔符的编号。词频使用 PostgreSQL [JSONB 与 GIN](https://www.postgresql.org/docs/18/datatype-json.html#JSON-INDEXING) 存取。查询最多取 32 个不同词，无需单独的检索服务。[检索查询](../apps/api/src/modules/files/knowledge-search.ts)在授权版本和当前分类内统计块数、平均长度及各词的文档频率，按块计算 [BM25](https://www.elastic.co/docs/reference/elasticsearch/index-settings/similarity)（`k1=1.2`，`b=0.75`）。每个文件只取最高分块，完整字面匹配优先，再按分值、更新时间和 ID 排序后分页。含数字且由短横线、斜线或下划线分隔的首个编号须完整匹配，其他词参与排序。

精确子串仍需读取候选正文，语料统计也随授权范围增长。大租户启用前需实测耗时、索引体积和备份增长。旧资料可[按版本补建](guides/local-development.md#收录与查找条款)。

### 可选语义检索

[0074](../packages/database/prisma/migrations/0074_embedding_governance/migration.sql)增加两个按输入计费的套餐项，保留既有套餐和文字生成预算。普通安装无需扩展。[可选 SQL](../scripts/deployment/enable-file-vectors.sql)在装有 pgvector 的实例建立公司授权、收录索引和 1,024 维向量三张表，全部强制 RLS。公司授权绑定模型修订、分配版本、切块和输入规则。每份索引绑定收录 ID，私人引用各自授权和删除。

[0089](../packages/database/prisma/migrations/0089_knowledge_automation_consent/migration.sql) 为公司和个人分别保存自动授权，空记录表示关闭。普通库不需要向量表。离线进程通过只返回公开模型标识的函数核对分配，无需密钥。收录、关键词补建和重解析重建分块时，只为发起人可管理、已授权且未排除的有效引用[入队](../apps/api/src/modules/files/embedding-queue.ts)。共享来源的其他私人引用失效后由本人重新发起。手动确认仍绑定单份引用。作业键绑定引用、来源、解析版本、向量代次、模型、公司授权和自动授权代次，手动作业的自动授权代次为空。

1. [后台处理器](../apps/api/src/modules/files/embedding-handler.ts) 领取两分钟索引租约，每次最多取 10 个缺失片段。准备、预算预留后的发送前、提交时均复核原成员和会话、来源可见性、模型与授权。模型调用在事务外执行。保存、最终审计和作业状态原子提交。正常续批清零连续失败次数，租约忙碌只退回本次领取，两者均等 5 秒。上游限流按失败次数退避，额度不足暂停。撤权或取消会作废租约，丢弃迟到结果，已发送的请求可能计费。全部完成后才参与搜索并删除该引用旧模型的索引。
2. [向量服务](../apps/api/src/modules/ai/governance/knowledge-embedding.service.ts)复查平台分配和授权，按企业及个人额度预留并结算。[模型运行模块](../apps/api/src/modules/ai/governance/model-runtime.ts)创建客户端，使用计量通道发送单批请求并校验响应。向量须按输入顺序返回、每行 1,024 维、有限且非零。索引与查询分别记录用量。明文和密钥不进入审计。移出知识库级联删除该引用的索引，删除原件级联清除对应向量。暂停授权保留已建索引。
3. [独立检索](../apps/api/src/modules/files/vector-search.ts)复用原有文件可见性。发送问题前检查当前库和分类中是否有可查索引。返回后重新计算授权来源，按余弦距离取每份资料最相近的片段，再返回前 20 份。结果表示相似度排序，尚无经实测标定的相关性阈值。模型不可用、无可用索引或超额时按同一权限范围回退到关键词检索。普通 GET、切换标签和重获焦点均不触发模型。
4. **混合检索**复用同一个 POST，显式传 `mode: "hybrid"`，省略时兼容原有的仅语义查询。发出请求前在完整输入中识别编号，包括粘贴文件名和第 32 个词后的编号。符合上文编号格式的日期也会触发精确查找，这条路径仅在本地执行关键词检索。其他问题只需为检索词生成一次向量。

两路排名在同一条 SQL 中共享权限、库、分类和有效版本。未建向量的资料仍能通过关键词命中。每个收录只返回一次，完整字面命中优先，其余用加权[倒数排名融合](https://www.elastic.co/docs/reference/elasticsearch/rest-apis/reciprocal-rank-fusion)。排名从 1 开始，得分为 `1/(1+关键词排名) + 2/(1+语义排名)`，语义只取前 5 份，缺席的一项计 0。返回前 20 份和命中方式。完整正文命中直接定位原文，否则取名次较高的片段，同名次优先关键词。语义片段不高亮无关词。当前权重基于[小样本对照](ai-roadmap.md#4d-本地检索对照)，分数不能表示答案可信度。

### 主助手自动查库

[0090](../packages/database/prisma/migrations/0090_assistant_knowledge_access/migration.sql) 为公司授权和成员选择分别启用强制 RLS。两表初始为空，无向量表依赖。管理员通过 `PUT …/ai/knowledge/assistant` 管理公司开关，成员只能管理自己的个人库。公司授权绑定文字模型标识和随机授权 ID，个人选择随该授权级联清除。平台文字模型分配新增、变更或删除时，触发器撤销授权并写入 `file.assistant_access_invalidated`。手动切换分别记录 `file.assistant_access` 和 `file.assistant_personal`。

[0092](../packages/database/prisma/migrations/0092_rerank_governance/migration.sql) 增加平台 `rerank` 用途与依赖 `assistant` 的可选套餐项 `knowledge_rerank`，无需安装向量表。授权页只查询模型公开身份，不解封密钥。启用时在套餐校验持有的平台共享锁内比较页面提交的 `rerankKey`，它绑定供应商、修订、分配版本与模型名。公司授权持久化该标识。首次分配、重新分配或激活新修订会沿用 0090 的撤权审计并级联清理个人选择。平台通过 `DELETE …/ai-models/assignments/rerank` 停用精排，保留问答授权。限制性 RLS 策略仅允许平台管理员删除精排分配。

[只读工具](../apps/api/src/modules/ai/tools/search-knowledge.tool.ts) 仅在启用文件正文、具备 `assistant` 权限且当前文字模型获授权时提供。检索前后和实际外发前复核授权。语义查询沿用向量模型授权与计量。工具结果标为不可信业务资料，命中后该轮禁止继续创建独立保存的提议、追问或草稿。写作路由由专用服务检索，路由模型不接收知识片段和写作正文。

[统一检索](../apps/api/src/modules/files/knowledge-retrieval.service.ts) 在同一次排名中合并公司库和本人选择参与的个人库，在排名前按当前生效版本与可见收录筛选。记录附件还要求记录未入公海且有负责人。默认取 4 份，最多 5 份。完整编号走本地精确匹配。当前模型存在可用索引时用混合检索，缺少扩展、授权、可用索引或语义请求失败时回退关键词。按租户和 `source_id` 重查命中块，保留位置，只扩展同页、同标题、同工作表或幻灯片内的直接邻块。表格按工作表、表格和表头行号补表头。每份最多 3,200 个 Unicode 码点，优先保留命中正文。

工具通过 SSE 报告查阅进度和命中数。命中资料按收录和位置去重并在本轮连续编号，跨分片过滤越界脚标。一般资料在外发前复核后可流式回答。命中任一私人记录附件时，服务端缓冲回答和来源，提交成功后一次返回。提交事务锁定配置、成员、来源文件和附件所属记录，复核授权、收录、版本、列权限、归属和含邻段的内容摘要。校验失败、取消或生成失败时丢弃正文。

[精排服务](../apps/api/src/modules/ai/governance/knowledge-rerank.service.ts) 仅处理主助手与写作的候选。完整编号跳过精排。套餐和授权匹配时，统一检索取原排序的前 12 项，至少两项有可读正文才请求排序。仅发送检索词和每段扩展正文的前 1,024 个 Unicode 码点，保留原元信息和完整扩展正文供最终命中使用。模型请求经过受控 HTTPS 传输、主密钥解封、成员限流、输入额度预占和价格快照，发送前复核套餐、成员、授权、每个来源摘要与分配。6 秒超时，无自动重试。只接受完整、无重复、未越界的索引排列，按相关性降序，同分保持原序，最后截断。未开通、额度不足、超时、上游失败或结果异常时沿用原排序。精排结束后、展示标题前复核最终候选，避免等待期间发生转交或撤回。下游仍按原规则复核来源、缓冲私人附件并保护回答。

[0091](../packages/database/prisma/migrations/0091_protected_knowledge_answers/migration.sql) 将正文和全部来源保存在强制 RLS 的 `protected_knowledge_answers`，通过复合外键绑定会话、助手消息和轮次。普通消息正文和来源留空，后续模型上下文排除受保护回答。回放按页批量复核所有命中，包括模型未引用的资料和旧格式 `sourceSummary`。一份失效即隐藏整条回答、工具摘要和全部来源。公司文件有生效新版时，只有未撤回、未过期、仍收录且符合原版阅读权限的旧版可保留，返回 `latestVersionNumber`。重答以原问题发起新轮次，保留原回答。

[帮我写](../apps/api/src/modules/ai/sales-drafts.service.ts) 和 `draft_writing` 在报价或补充涉及政策等主题时，按当前文字模型授权检索至多三份资料。可用 `knowledgeLibrary` 指定公司库或已开启的个人库。受检片段按事实编号参与校验，授权、版本、位置和内容摘要计入改写依据。外发和返回前复核记录事实与全部来源，结果只展示通过校验的文段所引用的版本。草稿和引用仅随实时响应返回。

### 带出处的知识库问答

以下规则适用于手动选择片段的独立问答。

- **授权**　[迁移 0075](../packages/database/prisma/migrations/0075_knowledge_answer_access/migration.sql)增加强制 RLS 的 `file_answer_access`，默认无授权。[公司授权](../apps/api/src/modules/ai/knowledge-access.ts)需租户管理员确认，独立于向量开关。平台文字模型绑定供应商、修订、分配版本和模型名，环境模型绑定供应商、模型名和服务地址。暂停再开启产生新授权 ID。审计 `file.answer_access` 仅记录开关和模型标识。
- **取证**　[预览与确认](../apps/api/src/modules/ai/knowledge-answer.service.ts)分两次 POST。预览默认复用关键词检索，显式选择混合时单独核对向量授权并按原规则计费。服务端按[当前可读范围](../apps/api/src/modules/files/knowledge-passages.ts)提取命中分块。10 分钟的确认凭据绑定成员、问题、文字模型授权、收录、版本、位置和原文摘要。确认时只接受坐标与凭据，不接受客户端提交的正文。发给文字模型前、回复后再次核对模型、公司授权和所选资料。
- **回答**　[受限选句](../apps/api/src/modules/ai/knowledge-evidence.ts)使用 `assistant` 套餐、预留与结算。独立结构化请求仅携带问题与带序号的原句，无历史消息、业务记录或可调用工具。忽略明显要求改写规则的指令句，模型只返回状态和句子编号。服务端拒绝越界、重复、无证据或单边冲突，把有效索引映射回原句并按纯文本展示。模型仍可能选错句或遗漏条件，重要判断需核对完整原文。
- **会话**　[会话仓库](../apps/api/src/modules/ai/conversation.repository.ts)保留用户输入的问题。助手消息只存状态说明、引用坐标与摘要，不另存标题、片段正文或模型自由文本。普通对话上下文排除知识问答双方消息，失败后不能走普通重试。
- **历史引用**　普通 CRM 回答、工具摘要和批次汇总仍受租户授权版本保护。已完成的知识回答由[原文核验](../apps/api/src/modules/ai/knowledge-evidence.ts)按库批量读取当前成员可见的版本，逐条回答核对收录标识、摘要和句子范围。任一引用失效即隐藏该回答的整组依据。单独一次转交不会清空其他回答，权利恢复后原收录仍有效才可重现。移出再收录会生成新标识。点击来源时文件阅读接口再次核验。暂停文字模型授权只阻止新请求，仍可按原件权限阅读已有引用。

## 维护入口

| 变更 | 先改哪一层 | 一起核对 |
| --- | --- | --- |
| 字段类型 | [object-schema.ts](../apps/api/src/modules/objects/object-schema.ts) 的发布联合、Prisma 枚举、[值引擎](../apps/api/src/modules/records/record-value-engine.ts)穷尽分派 | 标题、默认值、过滤排序、导出与聚合、SQL、模板、编辑器、展示、旧发布读取。发布类型包含 ATTACHMENT，元数据随记录返回，附件内容和写入走独立接口 |
| 视图与筛选 | records 的查询条件、views 的持久化及 [contracts/records](../packages/contracts/src/records/) | 旧视图兼容、隐藏字段、跨组范围，列表与导出结果。工作台时间窗口另用 [dashboard-filter](../packages/contracts/src/dashboards/filter.cts) |
| 指标和图表 | [工作台类型](../apps/api/src/modules/dashboards/dashboard.types.ts)、[定义校验](../apps/api/src/modules/dashboards/dashboard-definition.ts)、查询计划与执行器 | Web 的 Builder、Canvas、Inspector、Renderer 及旧发布结果。指标、状态分布、趋势、排行、清单分别验证零值、缺失、归属、时区和拒绝路径 |
| 流转或自动化 | 动作类型、发布分析、值映射、执行器；自动化编译为动作 | Web 的流程动作编辑器和自动化编辑器保留各自输入方式。补错误回滚、重复执行、版本与审计关联测试 |
| 已有 AI 操作 | 候选校验、预览投影、确认执行、持久化枚举和 [AI 协议](../packages/contracts/src/ai/) | 重新核验权限、幂等、流事件与展示卡片。新增能力需先明确启用范围和回退方式 |

## 运行与交付

- [系统运行中心](../apps/api/src/modules/platform-operations/runtime-signals.ts)沿用平台管理员专属的 `GET /api/v1/platform/runtime-status`。API 只在内存中留存最近 500 次请求的完成时间和耗时，按近 5 分钟样本计算 P95，不记录地址、身份和载荷。排除健康探测、运行状态查询和 OPTIONS。API 只读挂载 Worker 心跳内存卷，不授予跨租户任务查询权。该探测不影响就绪接口。

- [生产 Compose](../deploy/compose.production.yaml) 用 Caddy 暴露入口，Web 与 API 共享来源。数据库与 Redis 留在私有网络。按环境选[正式域名](deployment/official-domain-runbook.md)、[公网 IP](deployment/public-ip-runbook.md)或[内部测试](deployment/internal-test-runbook.md)。`provision` 管运行角色，`migrate` 应用迁移，二者在维护配置中独立执行。
- [回收](../apps/api/src/modules/records/record-pool-scheduler.ts)、[通知](../apps/api/src/modules/notifications/notification-scheduler.ts)和[邮箱](../apps/api/src/modules/mail/mail.module.ts)在 API 进程按分钟触发。[恢复模式](../apps/api/src/config/recovery-mode.ts)暂停这三项任务、启动时头像清理和独立导入消费。该开关不能隔离 HTTP 写入与外部网络。进程内防重入不等价于集群只跑一次。多副本部署须验证数据库锁、去重、租约和积压恢复，不能用 Worker 连通日志推断任务已处理。
- `/api/v1/health` 与 `/api/v1/health/ready` 区分存活与依赖就绪。定位异常先用请求编号关联 HTTP 日志和审计。短信、邮件、模型和电话须分别验收，配置完整不等于调用成功。
- [完整恢复点](../scripts/deployment/recovery-point.mjs)使用同一 PostgreSQL 快照导出数据库并列出有效原件，按版本路径复制附件、工作区文件和头像，逐项校验。独立的[逻辑备份](../scripts/deployment/backup.sh)仅覆盖数据库。两者复用[空库单事务恢复](../scripts/deployment/restore-empty-drill-db.sh)，角色和密钥按[操作手册](deployment/internal-trial-runbook.md#backup-and-restore-drill)分开保管与验证。版本指针回退不会自动撤销数据库迁移，候选 API 须先核对[会话兼容性](deployment/internal-trial-runbook.md#回退前的会话兼容性)。
- [单机自动备份](deployment/disaster-recovery.md#单机自动备份)在应用进程外运行，服务器本地加密并回读验证。异机方案暂缓，启用时由 restic 加密上传、按快照 ID 全量回读并核对原件后，另存可独立取回的验证回执。源库离线时用清单中的 PostgreSQL 集群标识排除原集群。巡检检查服务失败标记、运行中采集进程及上次已验证的快照时间，发出告警和恢复通知，健康时可向外部接收器发送心跳。
