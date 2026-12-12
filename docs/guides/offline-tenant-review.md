# 上线前核对公司配置与存量归属

`tenant:review` 在**隔离的本机副本**生成单家公司的 JSON 清单。可用来核对发布范围、员工默认权限、跨表映射和公海规则。它不发布、不恢复停用表、不回填负责人，也不推断两条记录之间的关系。

## 用合成数据复现

先按[本地指南](local-development.md#复现产品演示)准备 `crm_showcase`。关闭连到演示库的应用。以下示例使用本机默认 Compose 的 PostgreSQL 和演示口令，复制到新库，已有同名库时停下检查用途。

```bash
docker compose exec -T postgres createdb -U crm -O crm -T crm_showcase crm_review_test
```

确认复制成功后，在仓库根目录执行。公司 UUID 仅用于选择指定的合成公司。报告使用系统临时目录，尽量减少配置外泄。

```bash
(
  set -eu
  umask 077
  export CRM_REVIEW_DATABASE_URL=postgresql://crm_app:crm_app@127.0.0.1:5432/crm_review_test
  CRM_REVIEW_TENANT_ID="$(docker compose exec -T postgres psql -XAt -U crm -d crm_review_test -c "SELECT id FROM tenants WHERE code = 'nebula-demo'")"
  export CRM_REVIEW_TENANT_ID
  report="$(mktemp)"
  pnpm --filter @crm/api --silent tenant:review >"$report"
  printf '报告保存在 %s\n' "$report"
)
```

实际复核只使用获准脱敏的副本和已确认的公司 UUID。命令不读取工作树中的数据库默认连接。它要求非生产环境、`127.0.0.1`、显式端口、`crm_app` 及口令、`crm_test` 或 `crm_…_test` 库名，不接受连接参数和片段。勿将回环地址转发到其他环境。运行中以可重复读、只读事务核验角色和库名，使用事务内租户上下文与 RLS。配置或连接检查失败时退出非零，不使用失败输出进行签收。

## 怎样读报告

- `tenantStatus` 和各表 `status` 分开判断。公司停用或表为 `ARCHIVED` 时，即使有历史发布号，也不能据此恢复使用。`publication: null` 表示没有当前发布。只因停用或恢复增加的版本不计入 `hasUnpublishedChanges`。
- `published` 为发布快照中的属性，`draft` 仅在本报告展示的属性不同时出现。字段用原始键匹配，保留大小写。新增键的 `published` 为空，拟停用或删除键的 `draft` 为空。`employeeDefault` 和字段 `access` 只描述角色默认值，成员例外与小组权限须另行登录验证。已发布字段沿用运行时的默认规则，系统字段只读，历史快照未设置权限的普通字段按可编辑显示。草稿显示保存的字段配置。
- `employeeDefault.canImport` 和 `canExport` 是角色的[导入与导出开关](member-record-transfers.md)，`null` 表示沿用旧规则。两项都要求有读取范围，导入还需要新建权限。
- `workflow` 只展示启用的流程。核对初始状态、终态、允许角色、必填键及动作顺序。跟进动作列出目标记录、标题、期限和执行人来源，关联动作保留左右两端引用的方向和前序动作键。`automations` 包含跨表规则开关、触发方式和目标。`mappings` 的键是目标字段，`SOURCE_FIELD.fieldKey` 是来源键。人员标识、固定值、触发匹配值、相对到期的天数、默认值及显示标签均不输出。只有这些内容变化时，比较列可能相同，必须继续在设计器做发布分析与配置复核。
- `pool` 是副本中的独立配置，按开关和版本判断是否启用。首次联系及跟进时限单位为小时。`POOL_PROTECTION_SOURCE_INVALID` 表示保护来源缺少启用中的已发布流程或对应状态。核对来源对象、状态键和关联证据。
- `records` 只聚合未软删记录。`total` 为总量，`inPool` 已入池，`owned` 有负责人。`legacyUnassigned`、`legacyPool`、`legacyOwned` 分别为无阶段记录中未分配且不在池、已在池、已有负责人的数量。无阶段也可能是普通表或旧模式的正常记录。`inactiveOwner` 统计已有负责人但成员不在职、账号停用或锁定、成员或账号缺失的记录，`expiredCount` 统计有负责人、未受保护、期限不晚于数据库事务时间 `asOf` 的记录。两者可重叠。停用表上的过期日期不等于恢复后会立即回收。副本恢复时间会影响逾期数。
- 报告不含客户字段值、沟通记录、记录标题或账号。对象代码、字段键、经营数量仍是内部信息，按授权保存，勿提交仓库。

## 业务负责人签收

对照[首家公司原始草案](../design/07-首家公司业务模板.md)、[后续停用决定](../superpowers/plans/2026-10-28-company-workflow-rollout.md)与实际脱敏样表逐项签收。早期的线索、跟单、客户、期刊与后续通过、询单、开单不会自动等同。每个环节记录对应的公司、对象代码、源键和目标键、当前发布号、待发布差异、审批角色和业务责任人。保留停用状态，未确认的映射先留空。

在副本按[流程验收](work-goals-and-workflow-templates.md)验证员工越权被拒、审核通过后关联成立、询单未提前保护、确认开单后的期限变化，以及期刊提交和管理员评级。对历史未分配、离职归属、已过期和待复核保护记录分别决定保留或如何交接。变更前记录备份恢复点、回退步骤和授权范围。报告不替代业务签收和恢复演练。

## 验证记录

在本地 PostgreSQL 18.6 演示副本构造了草稿、停用表、权限变化、跨表动作及失效保护来源。客户表 16 条中软删了 1 条，报告计 15 条，其中 13 条有负责人、1 条入池、1 条未分配，已到期 1 条。切换到另一个合成公司只返回其独有的表。命令前后数据库导出内容摘要一致。另有[工具单测](../../apps/api/src/scripts/review-tenant.spec.ts)和[受限角色回归](../../apps/api/test/offline-tenant-review.e2e-spec.ts)。未访问或签收真实公司。
