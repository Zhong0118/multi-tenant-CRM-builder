# 接手与验证

先运行 `git status -sb` 和 `git log -1 --oneline`。不同工作树可能对应不同阶段，先核对分支和未提交工作。启动、演示与部署入口见[项目首页](README.md)。

| 要回答的问题 | 维护位置 |
| --- | --- |
| 这个角色能进入哪里、操作哪类数据、何时生效 | [产品地图与权限矩阵](docs/product.md)、[领域语言](CONTEXT.md) |
| 哪些服务和表参与，写入、事务、发布或统计在哪一层 | [架构与数据流](docs/architecture.md)、[决策记录](docs/adr/) |
| 新页面如何沿用现有布局与反馈 | [设计索引及现行交互约定](docs/design/README.md) |
| 怎样配置模板、组员列、导入导出、经营指标与目标 | [操作指南](docs/guides/) |
| 怎样部署、检查、备份与恢复 | [自动备份、告警与离线恢复](docs/deployment/disaster-recovery.md)、[数据库和文件恢复演练](docs/deployment/internal-trial-runbook.md#backup-and-restore-drill)、[部署脚本](scripts/deployment/)。单独的数据库备份不含磁盘原件和头像 |
| 如何配置封面与附件，后续有哪些视图 | [图片和文件列](docs/product.md#图片和文件列)、[业务表路线图](docs/product.md#业务表路线图) |
| 异机恢复、人员交接、公海并发和后台导入先做什么 | [后端路线图与验收条件](docs/backend-roadmap.md) |
| 接下来怎样完善现有 AI、文件检索和电话 | [分阶段开发计划与验收条件](docs/ai-roadmap.md) |
| 哪些结论有版本和验收范围 | [历史整改计划](docs/audits/product-renewal/plan.md)、[复核基线](docs/audits/product-renewal/baseline.md)、[历次验收](docs/audits/) |

## 本地验证

使用 Node 24 和仓库锁定的 pnpm。安装后先执行 `pnpm --filter @crm/contracts --filter @crm/database build`。按变更运行目标测试，整体验证用 `pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm contracts:check`、`pnpm build`。契约检查会重新生成文件，先确认工作区里是否已有未提交契约修改。

数据库测试使用**专用空测试库**，其中数据会被写入和清理。按[本地开发指南](docs/guides/local-development.md)的连接示例设置 `TEST_DATABASE_ADMIN_URL` 和 `TEST_DATABASE_URL`，两者须指向同一 loopback 主机、端口与测试库，区分 `crm` 和 `crm_app`。为测试库执行迁移后，在同一库上串行运行下列命令。

```bash
pnpm --filter @crm/api test:e2e
pnpm --filter @crm/database test:integration
```

[CI](.github/workflows/ci.yml) 的常规 API E2E 使用 `test:e2e:critical`，手动触发运行全量。涉及租户、字段、归属或发布时，核对对应 HTTP、数据库与浏览器行为。外部短信、邮件、模型、电话和实际生产部署各需单独证据。

## 维护方式

- 修改行为时同步更新受影响的产品规则和回归测试。改变数据流、部署边界或授权机制时更新对应架构章节。只在有新的长期取舍时追加 ADR。
- `docs/superpowers` 与 `docs/plans` 按日期记录当时的设想和步骤，`docs/audits` 记录当时的证据。已有计划不代表已经发布，旧环境与历史授权不沿用。
- 2026-10-08 及以前的交接全文可用 `git show 848280b:HANDOFF.md` 查看。首家公司示例、演示数据和过往交付包说明均不决定通用平台行为。
