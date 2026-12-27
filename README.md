# Multi-tenant CRM Builder

为需要管理多家公司、不同销售流程或差异化数据权限的团队提供一套可配置的 CRM。平台负责开通公司和维护模板，企业自己定义业务表、字段、流转规则和工作台。员工打开首页就能处理今天的客户跟进。

[快速启动](#第一次启动) · [产品地图与权限矩阵](docs/product.md) · [架构与数据流](docs/architecture.md) · [真实页面与验收](docs/audits/product-renewal/README.md) · [部署](docs/deployment/internal-trial-runbook.md)

**按身份查功能**　[三种角色与公共账号](docs/product.md#按角色查用户功能表) · [下载用户功能表与验收记录（Excel）](docs/audits/product-renewal/CRM-角色功能与验收.xlsx) · [三角色实测与截图](docs/audits/product-renewal/role-walkthrough.md) · [AI 功能与使用条件](docs/product.md#ai-功能明细) · [模型评测记录](docs/audits/product-renewal/ai-evals.md)

![公司管理员从团队积压查看商机金额、阶段分布和负责人排行](docs/screenshots/admin.png)

打开[百杰 CRM 首页](http://localhost:3000/)，可免登录试用 12 个场景。用[公司模板](http://localhost:3000/#try-template)为新公司准备业务表，或[给商机加一列](http://localhost:3000/#try-design)，看发布后员工能填什么。试着[审批一笔报价](http://localhost:3000/#try-workflow)，再从员工待办找到自动安排的跟进。还有 [9 个 AI 使用示例](http://localhost:3000/#intelligence)与 [8 张工作区实景](http://localhost:3000/#product)。公开试用使用本地合成数据和预设回答，不调用真实模型。

[桌面首页](docs/screenshots/landing.webp) · [手机首页](docs/screenshots/landing-mobile.webp) · [字段发布](docs/screenshots/landing-design.webp) · [字段权限与关联合同](docs/screenshots/landing-tables.webp) · [AI 建表示例](docs/screenshots/landing-builder.webp) · [AI 跟进](docs/screenshots/landing-ai.webp) · [团队商机明细](docs/screenshots/landing-team.webp)

从[登录](docs/screenshots/login.webp)或[手机注册](docs/screenshots/register-mobile.webp)进入个人账号。已有[公司邀请](docs/screenshots/invitations.webp)时，可核对公司、身份和有效期后[确认加入](docs/screenshots/invitation-mobile.webp)。还没收到邀请时，[等待页](docs/screenshots/waiting-mobile.webp)会自动更新。加入多家公司后，可在[我的工作区](docs/screenshots/workspaces.webp)切换公司，在[个人资料](docs/screenshots/profile.webp)分别设置职位。

## 一条业务线如何运转

以销售团队为例，管理员从模板建立线索、跟单和客户表，决定哪些字段只能在建档时填写、哪些信息只允许主管查看。线索审核后可以分配或放入公海。员工领取后安排跟进，完成时把结果记入动态。达到业务条件后，工作流可以创建关联记录。管理员从工作台追查逾期事项，也可以点开指标，核对组成金额的具体商机。

业务命名、动作、截止时间和成交条件由公司配置。已使用模板的公司保留自己的配置，平台发布新版模板不会覆盖其业务数据。

| 角色 | 日常入口 | 操作范围 |
| --- | --- | --- |
| [平台管理员](docs/screenshots/platform.png) | 开通、暂停、首管邀请、模板、运行状态和平台审计 | 处理平台运营。进入公司业务区另需该公司成员身份 |
| [公司管理员](docs/screenshots/designer.png) | 经营工作台、团队、业务表、成员与权限、流程和自动化 | 管理本公司数据。业务表草稿发布后生效，成员授权独立生效 |
| [员工](docs/screenshots/employee.png) | 今日跟进、任务、目标、获授权的业务表和统计 | 按本人、组员和公司授权查看记录，字段可读与可写分别判断 |

## 看得见的数据，能继续处理的工作

![员工工作台把已逾期、今日和近期跟进与任务、目标放在同一屏](docs/screenshots/employee.png)

- **跟进和交接**　从[待办](docs/screenshots/follow-ups.png)进入[记录动态](docs/screenshots/record-detail.png)，跟进结果与原记录关联。公海预览限制沟通历史，领取后重新核验。停用成员前可交接负责记录和未完工作。
- **一张表，多种用法**　[业务表设计器](docs/screenshots/designer.png)管理表单顺序、列表、权限和流程。员工可从[业务列表](docs/screenshots/records.png)搜索、筛选、保存个人视图，在[显示设置](docs/screenshots/record-columns.webp)查找可用列，按授权进行批量操作和导入导出。[后台导入](docs/guides/member-record-transfers.md#后台导入)提交成功后可以关页，重开业务表查看进度和逐行结果。
- **图片和文件列**　给任意业务表[配置附件列](docs/product.md#图片和文件列)，用单图展示封面、多图整理样张、文件名列管理文档。点开图片，左右切图，上下按当前筛选顺序切换记录。
- **文件与知识库**　管理员收录已生效的公司制度。员工可在公司库和[自己的知识库](docs/guides/local-development.md#收录与查找条款)用关键词或合同编号查找条款，点开片段核对版本、章节和 PDF 页码。企业授权后还可[混合检索](docs/guides/local-development.md#可选的语义检索)，用「客户反悔想退钱，这事谁批？」找到退款审批规定。资料管理者选择允许建向量索引的版本。记录附件始终按当前权限读取。
- **带出处的回答**　公司单独授权文字模型后，员工能在助手和「帮我写」里[选择原文提问](docs/guides/local-development.md#查知识库并核对回答)。回答附可点击的文件版本与位置，条款冲突时并列核对。撤回原件后，重开会话会隐藏失效引用。[查看 AI、文件与知识库实景图册](docs/screenshots/ai/README.md)
- **业务中的 AI**　公司开通并授权后，可在[商机表旁](apps/web/src/features/landing/screens/assistant.webp)描述筛选条件、整理沟通或查询自己的跟进。创建跟进需本人确认。管理员可以从业务描述预览表结构，检查草稿与权限后再发布。
- **可追查的指标**　[工作台配置](docs/screenshots/builder.png)支持指标、趋势、状态分布、排行和记录列表。[数据分析](docs/screenshots/statistics.png)复用已发布定义和当前权限。只有联动时段的指标支持上期对比。从[数据分析返回工作台](docs/screenshots/analysis-period.webp)会保留所选时段。可逐页核对匹配记录，每页重新检查权限。在同一标签页打开记录后，返回时保留时段和页码。

![近 30 天预计金额、上期对比、时区与第 2 页商机明细](docs/screenshots/details.png)

截图来自本机运行的 Web、API 和隔离 PostgreSQL，全部使用合成数据。[复现演示](docs/guides/local-development.md#复现产品演示) · [分页样本](docs/audits/product-renewal/README.md#操作结果) · [手机工作台](docs/screenshots/employee-mobile.png) · [手机明细](docs/screenshots/metric-mobile.png) · [指标口径](docs/guides/workbench-sales-metrics.md)

## 技术结构

| 边界 | 职责 |
| --- | --- |
| [Web](apps/web/) | Next.js、React、Ant Design，通过 REST 读取已授权的结构和业务数据 |
| [API](apps/api/) | NestJS 模块化单体。执行权限解析、领域命令、并发控制、审计和定时扫描 |
| [数据库](packages/database/) | Prisma、PostgreSQL 18。受限角色、事务内租户上下文与 RLS，配置发布为不可变快照 |
| [契约](packages/contracts/) 与 [模板](packages/tenant-templates/) | DTO 生成 OpenAPI 和 TypeScript 契约，模板初始化与租户运行数据分开 |
| [部署](deploy/) | Docker Compose、Caddy 和 Redis。[导入 Worker](apps/api/src/import-worker.ts)独立运行，和 API 复用同一镜像与写入规则 |

## 第一次启动

使用 Node.js 24、pnpm 11.19.0 和 Docker Compose。在空白开发环境执行，已有配置先核对数据库目标。

```bash
test -f .env || cp .env.example .env
pnpm install --frozen-lockfile
docker compose up -d --wait
pnpm --filter @crm/contracts --filter @crm/database build
pnpm --filter @crm/database prisma:migrate:deploy
pnpm dev
```

打开 [本地工作区](http://localhost:3000)。首次注册只创建个人账号，按[本地指南](docs/guides/local-development.md)授权平台管理员，或使用独立演示库体验三个角色。不要把示例连接或本地验证码用于生产环境。

## 常用命令

```bash
pnpm lint
pnpm typecheck
pnpm contracts:check
TEST_REDIS_URL=redis://127.0.0.1:6379/13 pnpm test
pnpm build
```

[API E2E 和数据库集成](docs/guides/local-development.md#回归测试)会写入测试数据，使用专用测试库串行执行。[开发接手](HANDOFF.md) · [设计约定](docs/design/README.md) · [架构决策](docs/adr/) · [配置指南](docs/guides/)

## 当前边界与下一步

上线前可用[只读核对工具](docs/guides/offline-tenant-review.md)检查企业副本中的字段映射、历史归属与公海期限。已有[导入与筛选实测](docs/audits/product-renewal/business.md)和[数据库、附件与头像恢复演练](docs/deployment/internal-trial-runbook.md#backup-and-restore-drill)。业务口径、目标容量与恢复时间仍需在企业批准的环境签收。平台操作记录目前聚焦模板应用。AI、邮件、短信与电话保留已有接入，真实供应商送达、计费与可用性需在目标环境单独验证。

[后端可靠性与性能路线图](docs/backend-roadmap.md) · [业务表与文件预览路线图](docs/product.md#业务表路线图) · [助手、资料与电话开发计划](docs/ai-roadmap.md) · [CRM 历史整改与验收](docs/audits/product-renewal/README.md) · [试运行与恢复](docs/deployment/internal-trial-runbook.md) · [正式域名操作记录](docs/deployment/official-domain-runbook.md)
