# AI 评测复验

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
