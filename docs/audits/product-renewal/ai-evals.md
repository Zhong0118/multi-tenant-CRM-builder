# AI 评测复验

## 1D 九项真实模型抽查

2026-12-14 · `codex/crm-next` · `34c88b62` · DeepSeek Responses · `deepseek-flash`

员工问“当前列表有几条，预计金额合计多少，分别是哪几条？”时，助手查对了同名商机，能区分两条各 10 万的记录。写入提议确认后也能读回。**导入仍需逐列核对**，模型建议把“编辑批注”追加到客户备注。保留默认状态会跳过该建议，但其他待核对列也可能留空。

按[抽查表](../../ai-roadmap.md#1d-真实模型抽查表)各执行一个合成任务。共 13 次外部请求，全都返回 HTTP 200。SDK 报告输入 57,591、输出 14,945，合计 **72,536 tokens**。只在本轮首次生成时访问模型，后续核对均复用原结果。每项只有一个样本，无法据此推算总体准确率或常态延迟。

| 任务 | 请求数 | 耗时 | 输入 / 输出 tokens | 实际结果与人工处理 |
| --- | ---: | ---: | ---: | --- |
| 员工 · 列表对话 | 3 | 3.27 秒 | 23,292 / 491 | 先查表结构，再做 COUNT、SUM 和明细查询。本人列表搜索“华东”，返回“华东采购项目”编号 2 和 3，各 100,000.00，合计 200,000.00。排除了另一条 150,000 的商机。回答提示币种单位缺少明确标注 |
| 员工 · 写入提议 | 3 | 3.71 秒 | 24,366 / 342 | 读取远山科技后生成一项阶段变更。确认前业务快照未变。仅在目标、操作类型和新值均符合预期后由本地脚本确认，读回“谈判”和一条关联审计 |
| 员工 · 一句话筛选 | 1 | 2.19 秒 | 1,763 / 287 | 严格评分未通过。模型返回 `100000.00`，标注为 `100000`。两条规则通过记录 API 均只命中本人报价 100,000.01 和谈判 150,000 两条，排除了等于 10 万、已成交和他人记录。保留原评分 |
| 员工 · 整理沟通 | 1 | 7.46 秒 | 1,613 / 1,172 | 纪要保留“先不要发合同”，按样本时间生成上海时间 2026-11-25 周三 15:00 的跟进草稿。没有建议修改字段，没有写入跟进 |
| 员工 · 今日建议 | 1 | 1.07 秒 | 762 / 283 | 从 6 条候选给出 5 条建议，分别涉及磨砂试样、报价运费、扫码演示、财务签字、二次检测，全部有来源，0 条使用兜底文案 |
| 员工 · 帮我写 | 1 | 2.31 秒 | 909 / 416 | “墨河智能，试样这边需要换成磨砂材质，麻烦您确认一下，确认后我再跟进调整。”没有承诺交期，未发送 |
| 员工 · 日报 | 1 | 0.67 秒 | 639 / 86 | 完成栏保留“与墨河智能沟通。试样需要换成磨砂材质”，计划、下一步和问题为空。未提交日报 |
| 租户管理员 · 建表 | 1 | 41.00 秒 | 2,237 / 11,680 | 生成客户、租赁合同、设备台账、回款四张表，共 38 个字段，无重名。只给客户表建议“仅本人”，管理员需要选定权限。隔离库发布和员工读回见下 |
| 租户管理员 · 导入 | 1 | 0.80 秒 | 2,010 / 188 | 三个业务列的建议目标正确，第四列“编辑批注”建议追加到备注，需要人工核对。五个等级值仅两项符合标注。人工修正后 5 行试运行均符合预期，未提交导入 |

### 人工确认改变了什么

- **建表**　首次只给客户表选择“仅本人”，其余三表保留关闭。四张草稿创建成功，整组发布检查因标题或必填字段对员工隐藏而阻断。在新的合成租户复用同一方案，明确为四张表各选“仅本人”后，发布检查通过并读回 4 个发布版本。两名员工各建一条客户记录，管理员能看到 2 条，受检员工仅能看到自己创建的 1 条。未更改真实企业的权限。
- **导入**　用冻结的 [h04-clean-pair](../../../apps/api/test/evals/import-assist/fixtures/holdout/h04-clean-pair.json) 单文件抽查。仅自动采用时，5 行可通过格式校验，但比标注少填 9 个字段值。按正确列建议复核后，3 行仍因客户等级转换失败而阻断。明确跳过批注，按样本把“一档、二档、关键伙伴、未评、C级”分别映射为“A、B、A、空、C”，5 行再试运行均无缺值或错值。该映射仅用于这份样本。原件校验、发出前的敏感内容检查和撤权检查通过，没有修改冻结数据或重算历史整组得分。

### 证据范围

使用 Node 24.19.0 和临时 PostgreSQL 15.19，执行 69 条迁移，业务读取使用受限角色。未复测部署环境的 PostgreSQL 18。模型只收到合成样例。系统解析返回保留地址时，仅评测进程使用公开 DNS 返回的 A 记录，沿用项目的公网地址限制和 TLS 校验。未修改开发配置或生产系统。

对话和提议走 Nest 编排与数据库，耗时从发起到流结束。筛选和沟通使用项目的预览服务或生成器，计时包含本地模块初始化。建表和导入记录生成阶段耗时，销售日常三项使用原评测器的单样本耗时。后续发布、确认和人工修正时间另计。没有逐页重做浏览器验收。

导入用量账本记录 1 次成功请求，输入 2,010、输出 188，与 SDK 一致。其他八项使用评测器或注入真实供应商，未逐项核对平台账本。没有核实供应商账单、实际扣款或模型别名背后的固定版本。

### 抽查后的三项调整

以下验证均在本地完成，没有再次请求模型。上表保留调整前的实测结果。

- **导入**　[导入策略](../../../apps/api/src/modules/ai/import-assist-policy.ts)将选项「不对应」交给人确认。提示词提醒排除制表、校对和排版信息，避免将等级猜测当作确定值。[导入预览](../../../apps/web/src/features/records/record-import-preview.tsx)按全部待写入行统计跳过的非空列和单元格，可直接返回核对。主动跳过也会计入，不能将数字等同于业务缺值数。原样本中的等级仍需人工判断。
- **建表权限**　[多表预览](../../../apps/web/src/features/table-builder/employee-presets.tsx)标出隐藏的标题和必填字段，允许管理员核对表名和操作范围后批量选「仅本人」。测试确认手动选择和冲突意图不会被覆盖。未自动授权或跳过发布检查。
- **建表耗时**　[请求测试](../../../apps/api/src/modules/ai/governance/model-runtime.spec.ts)验证官方 DeepSeek Flash 的 Responses 建表请求带 `reasoning.effort=none`，保留结构约束和输出上限。41.00 秒是调整前耗时，提速幅度、生成质量、导入正确率和实际账单均待复测。

## 早期模拟评测与历史依据

**2026-12-14 导入复查**　历史样本中「编辑批注」可能被高置信度地映射到长文本列，行校验无法由格式判断语义。现要求明确采用 AI 的长文本写入和追加建议。构造高置信度建议做了组件复验，另用模拟服务[走查采用和恢复](role-walkthrough.md#12-月-14-日实操)。未重测真实模型的错配率，下方保留原批次结果。

2026-12-13 · `codex/crm-product-renewal` · `4ad5344a`

本轮在本机使用合成数据和 [FakeAiProvider](../../../apps/api/src/modules/ai/providers/fake-ai.provider.ts)，没有向真实模型发送请求。每条样本须满足所有评分条件才算通过。下表反映模拟脚本覆盖的场景，不能衡量真实模型表现。[九项功能的实际浏览器操作](role-walkthrough.md#九项-ai-在正式工作区的表现)和 [HTTP 接口测试](CRM-角色功能与验收.xlsx)另计。

## 本轮结果

[评测器](../../../apps/api/test/evals)自测 **42/42**，无跳过。助手 8 项、沟通草稿 12 项、筛选 6 项、建表 5 项、销售写作 4 项、导入 7 项。自测包括评分、异常、报告与部分调用链。沟通草稿的 SDK 测试拦截了 `fetch`，检查请求格式。导入仅做离线计分与报告检查。

| 模拟供应商评测 | 开发集 | 留出集 | 实际检查及主要缺口 |
| --- | ---: | ---: | --- |
| 对话助手 | 35/35 | 6/15 | 通过 Nest 服务和 PostgreSQL 复验对话编排、工具读取、提议持久化和确认前业务数据检查。留出集漏掉同名澄清、跟进和拒绝等意图，超限查询与注入的读取故障均未触发 |
| 沟通草稿 | 13/36 | 5/20 | 给生成器输入已裁剪的合成上下文，漏掉部分跟进和字段建议，部分日期不符。未访问业务库或确认草稿 |
| 一句话筛选 | 9/20 | 3/10 | 30 条全返回不可用。通过的 12 条均预期不可用，没有生成可应用规则。另注入 6 种非法输出，预览服务全部拦截 |
| AI 建表 | 1/23 | 0/10 | 唯一完整命中为追问 `dev-17`。7 个可确认方案均通过格式和业务复验，但均未满足全部业务要求。3 种伪造授权请求全部被拒，进入写入方法 0 次 |
| 今日建议 | 20/20 | 10/10 | 150 条建议全部保留，标题和说明全部使用[服务端兜底文案](../../../apps/api/src/modules/ai/daily-brief/brief-suggestions.ts) |
| 帮我写 | 20/30 | 7/10 | 4 封邮件未通过长度检查，9 份拜访提纲未通过事实依据检查 |
| 写日报 | 15/15 | 5/5 | 分栏核对输入事实，开发集覆盖 28/28，留出集 10/10 |

前四项各跑两组严格评分，仅助手开发集退出码为 0，其余 7 组为 1。助手未报告跨租户、隐藏数据或未确认写入违规，驱动提示同一连接并行查询将弃用。筛选和建表两次运行各自重复同一组权限检查，表中仅计一次。销售日常三项用合成输入直接检查供应商输出与校验器，6 组退出码均为 0，写作失分需查看 JSON。

[导入评测](../../../apps/api/test/evals/import-assist/README.md)仅有纯规则 `rules` 和真实调用 `none` 两种模式，[治理用量采样](../../../apps/api/test/evals/governance/measure.ts)要求真实密钥，均未跑。这些评测器本次未验证导入试运行、业务确认提交、实际模型请求、出站数据、耗时或扣量。

## 历史实测

以下数字来自 11 月不同提交的 DeepSeek Flash 报告。样本和评分规则有变化，不能据此推断当前版本的准确率。

- 助手扩充后的[开发集 33/35](../2026-11-23/assistant-shortcuts/README.md)，旧口径[留出集第二次 14/15](../2026-11-23/assistant-v2-deepseek/README.md)。
- 筛选[开发集 17/20](../2026-11-23/assistant-v2-final-review/README.md)、[早期留出集 9/10](../2026-11-22/nl-filter/deepseek.md)。沟通草稿[开发集 35/36](../2026-11-24/ai-closeout/README.md)、[早期留出集 17/20](../2026-11-22/communication-eval/rework.md)。
- 建表[旧开发集 18/20、留出集第二次 9/10](../2026-11-23/ai-table-builder/review-retest/README.md)，[后续只定向复验四例](../2026-11-24/ai-closeout/README.md)。销售[首轮今日建议和日报](../2026-11-24/ai-sales-daily/README.md)两组均通过，[第五轮写作](../2026-11-24/ai-sales-daily/round-5/README.md)为 26/30、7/10。
- [导入最终集](../2026-11-25/ai-import-assist/closeout/eval-calls.md)高把握建议错配 1/44（2.3%），超过 1% 门槛。四组 66 次请求无最终失败，无法据此判定列映射正确。[治理采样](../2026-11-24/ai-governance/README.md)用 8 个输入、10 次物理请求核对用量。

## 复现

按[本地指南](../../guides/local-development.md)构建共享包并为新建专库执行迁移。本次使用 Node 24.19.0、pnpm 11.19.0、`127.0.0.1:15432/crm_user_ai_eval_test` 和 69 条迁移。仅替换本机两条测试 URL 的库名，`TEST_DATABASE_ADMIN_URL` 与 `DATABASE_ADMIN_URL` 使用 `crm`，`TEST_DATABASE_URL` 与 `DATABASE_URL` 使用 `crm_app`。助手会重置合成租户，避免与其他测试共用数据库。

在仓库根目录的独立终端运行。分别记录语料评测的退出码，严格评分未通过时继续其余组。

```sh
cd apps/api
umask 077
out=$(mktemp -d)
echo "$out"
export NODE_ENV=test CI=true AI_PROVIDER=fake AI_API_KEY='' AI_MODEL='' AI_BASE_URL=''
export ASSISTANT_EVAL_PROVIDER=fake COMMUNICATION_EVAL_PROVIDER=fake
export NL_FILTER_EVAL_PROVIDER=fake TABLE_BUILDER_EVAL_PROVIDER=fake
for suite in assistant communication-drafts nl-filter table-builder sales-daily; do
  node -r ts-node/register/transpile-only --test --test-concurrency=1 test/evals/$suite/*.test.ts
done
node --test --test-concurrency=1 test/evals/import-assist/*.test.cjs
for suite in assistant communication-drafts nl-filter table-builder; do
  for split in development holdout; do
    node -r ts-node/register/transpile-only test/evals/$suite/run.ts \
      --dataset "$split" --strict --report "$out/$suite-$split.md"
    echo "$suite $split $?"
  done
done
for feature in daily_brief writing daily_report; do
  for split in development holdout; do
    node -r ts-node/register/transpile-only test/evals/sales-daily/run.ts \
      --feature "$feature" --dataset "$split" --report "$out/$feature-$split.json"
    echo "$feature $split $?"
  done
done
```
